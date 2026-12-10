import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';

import {
    auditJarSinks,
    decompileClass,
    inspectJar,
    parseClassBuffer,
    readJarResource,
    searchJar,
} from '../mcp/java-decompiler-lib.mjs';
import { BUILTIN_MCP } from '../src/mcp.js';
import { autoTriageFile } from '../src/ctf-autotriage.js';
import { OpenAIProvider, extractReasoningDelta, mergeToolCallDelta, speedOf } from '../src/providers/openai.js';
import { computeTickerDuration, ChatFlagTicker } from '../desktop/renderer/src/chat-flag-ticker.js';
import { findMatchingLines } from '../desktop/renderer/src/panel.js';
import { collectUserTurnIds, toolName } from '../desktop/renderer/src/transcript.js';
import { SHORTCUT_GROUPS } from '../desktop/renderer/src/shortcuts-modal.js';

// Helper: build a minimal valid ZIP/JAR buffer in pure Node
function buildZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const { name, data, deflate = true } of files) {
        const nameBuf = Buffer.from(name, 'utf8');
        const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
        const comp = deflate ? zlib.deflateRawSync(raw) : raw;
        const method = deflate ? 8 : 0;
        const local = Buffer.alloc(30 + nameBuf.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(0, 14);
        local.writeUInt32LE(comp.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        nameBuf.copy(local, 30);
        locals.push(local, comp);

        const cd = Buffer.alloc(46 + nameBuf.length);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt16LE(method, 10);
        cd.writeUInt32LE(0, 16);
        cd.writeUInt32LE(comp.length, 20);
        cd.writeUInt32LE(raw.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt16LE(0, 30);
        cd.writeUInt16LE(0, 32);
        cd.writeUInt32LE(offset, 42);
        nameBuf.copy(cd, 46);
        centrals.push(cd);

        offset += local.length + comp.length;
    }
    const cdBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cdBuf, eocd]);
}

// Helper: synthesize a valid Java 17 .class file with Runtime.exec call + flag string constant
function buildSampleClass(internalName = 'com/ctf/FlagController') {
    const cp = [];
    const add = (buf) => { cp.push(buf); return cp.length; };
    const utf8 = (s) => {
        const b = Buffer.from(s, 'utf8');
        const h = Buffer.alloc(3);
        h[0] = 1;
        h.writeUInt16BE(b.length, 1);
        return add(Buffer.concat([h, b]));
    };
    const cls = (nameIdx) => { const b = Buffer.alloc(3); b[0] = 7; b.writeUInt16BE(nameIdx, 1); return add(b); };
    const str = (uIdx) => { const b = Buffer.alloc(3); b[0] = 8; b.writeUInt16BE(uIdx, 1); return add(b); };
    const nat = (nIdx, dIdx) => { const b = Buffer.alloc(5); b[0] = 12; b.writeUInt16BE(nIdx, 1); b.writeUInt16BE(dIdx, 3); return add(b); };
    const mref = (cIdx, ntIdx) => { const b = Buffer.alloc(5); b[0] = 10; b.writeUInt16BE(cIdx, 1); b.writeUInt16BE(ntIdx, 3); return add(b); };

    const uThis = utf8(internalName);
    const cThis = cls(uThis);
    const uObj = utf8('java/lang/Object');
    const cObj = cls(uObj);
    const uRun = utf8('java/lang/Runtime');
    const cRun = cls(uRun);
    const uExec = utf8('exec');
    const uExecDesc = utf8('(Ljava/lang/String;)Ljava/lang/Process;');
    const mrExec = mref(cRun, nat(uExec, uExecDesc));
    const uFlag = utf8('flag{jar_mcp_beats_jadx_2671}');
    const sFlag = str(uFlag);
    const uMethod = utf8('runCmd');
    const uMethodDesc = utf8('(Ljava/lang/String;)V');
    const uCode = utf8('Code');
    const uSourceAttr = utf8('SourceFile');
    const uSourceVal = utf8('FlagController.java');

    // Bytecode: ldc sFlag; invokevirtual mrExec; pop; return
    const codeBytes = Buffer.from([0x12, sFlag, 0xb6, (mrExec >> 8) & 0xff, mrExec & 0xff, 0x57, 0xb1]);
    const codeAttrBody = Buffer.alloc(12 + codeBytes.length);
    codeAttrBody.writeUInt16BE(2, 0); // max_stack
    codeAttrBody.writeUInt16BE(2, 2); // max_locals
    codeAttrBody.writeUInt32BE(codeBytes.length, 4);
    codeBytes.copy(codeAttrBody, 8);
    // exception_table_length=0, attributes_count=0 (already zero)

    const codeAttr = Buffer.alloc(6 + codeAttrBody.length);
    codeAttr.writeUInt16BE(uCode, 0);
    codeAttr.writeUInt32BE(codeAttrBody.length, 2);
    codeAttrBody.copy(codeAttr, 6);

    const methodBuf = Buffer.alloc(8);
    methodBuf.writeUInt16BE(0x0001, 0); // public
    methodBuf.writeUInt16BE(uMethod, 2);
    methodBuf.writeUInt16BE(uMethodDesc, 4);
    methodBuf.writeUInt16BE(1, 6); // 1 attr (Code)

    const srcAttr = Buffer.alloc(8);
    srcAttr.writeUInt16BE(uSourceAttr, 0);
    srcAttr.writeUInt32BE(2, 2);
    srcAttr.writeUInt16BE(uSourceVal, 6);

    const hdr = Buffer.alloc(10);
    hdr.writeUInt32BE(0xcafebabe, 0);
    hdr.writeUInt16BE(0, 4);
    hdr.writeUInt16BE(61, 6); // Java 17
    hdr.writeUInt16BE(cp.length + 1, 8);

    const mid = Buffer.alloc(12);
    mid.writeUInt16BE(0x0021, 0); // public super
    mid.writeUInt16BE(cThis, 2);
    mid.writeUInt16BE(cObj, 4);
    mid.writeUInt16BE(0, 6); // interfaces
    mid.writeUInt16BE(0, 8); // fields
    mid.writeUInt16BE(1, 10); // methods

    const tail = Buffer.alloc(2);
    tail.writeUInt16BE(1, 0); // 1 class attr (SourceFile)

    return Buffer.concat([hdr, ...cp, mid, methodBuf, codeAttr, tail, srcAttr]);
}

test('2.6.71 JAR decompiler MCP: inspect, audit sinks, search, read resource, builtin decompile, stdio RPC, and auto-triage', async () => {
    assert.ok(BUILTIN_MCP.some(b => b.name === 'java-decompiler' && b.defaultOn === true));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2671-jar-'));
    try {
        const clsBuf = buildSampleClass('com/ctf/FlagController');
        const vendorCls = buildSampleClass('org/springframework/boot/Dummy');
        const jarPath = path.join(dir, 'challenge-app.jar');
        const zipBuf = buildZip([
            { name: 'META-INF/MANIFEST.MF', data: 'Manifest-Version: 1.0\r\nStart-Class: com.ctf.FlagController\r\nMain-Class: org.springframework.boot.loader.JarLauncher\r\n' },
            { name: 'BOOT-INF/classes/com/ctf/FlagController.class', data: clsBuf },
            { name: 'BOOT-INF/classes/application.yml', data: 'server:\n  port: 8080\njwt:\n  secret: super_hardcoded_secret_2671\n' },
            { name: 'BOOT-INF/lib/fastjson-1.2.68.jar', data: Buffer.from('PK\x05\x06' + '\0'.repeat(18), 'latin1'), deflate: false },
            { name: 'org/springframework/boot/Dummy.class', data: vendorCls },
        ]);
        fs.writeFileSync(jarPath, zipBuf);

        const parsed = parseClassBuffer(clsBuf);
        assert.equal(parsed.thisClass, 'com.ctf.FlagController');
        assert.equal(parsed.javaVersion, 'Java 17');
        assert.ok(parsed.strings.includes('flag{jar_mcp_beats_jadx_2671}'));

        const info = inspectJar(jarPath);
        assert.equal(info.kind, 'spring-boot-jar');
        assert.equal(info.appClassCount, 1);
        assert.equal(info.vendorClassesHidden, 1);
        assert.equal(info.manifest['Start-Class'], 'com.ctf.FlagController');
        assert.ok(info.notableDeps.some(d => d.jar === 'fastjson-1.2.68.jar'));

        const audit = auditJarSinks(jarPath);
        assert.ok(audit.sinks.some(s => s.category.includes('RCE') && s.symbol.includes('Runtime.exec')));
        assert.ok(audit.flagsAndSecrets.some(x => x.kind === 'flag-pattern' && x.value.includes('flag{jar_mcp_beats_jadx_2671}')));
        assert.ok(audit.flagsAndSecrets.some(x => x.kind === 'config' && x.value.includes('super_hardcoded_secret_2671')));

        const hits = searchJar(jarPath, 'super_hardcoded_secret');
        assert.ok(hits.hits.some(h => h.kind === 'resource' && h.entry.endsWith('application.yml')));

        const res = readJarResource(jarPath, 'application.yml');
        assert.match(res.text, /super_hardcoded_secret_2671/);

        const dec = decompileClass(jarPath, { className: 'FlagController', engine: 'builtin' });
        assert.equal(dec.engine, 'builtin');
        assert.equal(dec.className, 'com.ctf.FlagController');
        assert.match(dec.source, /package com\.ctf;/);
        assert.match(dec.source, /void runCmd\(String\)/);
        assert.match(dec.source, /java\.lang\.Runtime\.exec/);
        assert.match(dec.source, /flag\{jar_mcp_beats_jadx_2671\}/);

        // Turn-0 auto-triage must steer directly to java-decompiler MCP and forbid jadx-gui
        const triage = autoTriageFile(jarPath);
        assert.match(triage, /java-decompiler/);
        assert.match(triage, /do NOT launch `jadx`/i);

        // End-to-end stdio JSON-RPC check on mcp/java-decompiler.mjs
        const script = path.resolve(import.meta.dirname, '..', 'mcp', 'java-decompiler.mjs');
        const rpcOut = await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
            const lines = [];
            let buf = '';
            // 2.10.4：10 → 30 秒。这里验证的是往返结果；全量并行测试时（大批进程同时创建、杀毒扫描新文件）起一个 node 子进程就可能要 10 秒以上
            const timer = setTimeout(() => { child.kill(); reject(new Error('MCP stdio timeout')); }, 30_000);
            child.stdout.on('data', chunk => {
                buf += chunk.toString('utf8');
                let idx;
                while ((idx = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, idx).trim();
                    buf = buf.slice(idx + 1);
                    if (line) lines.push(JSON.parse(line));
                    if (lines.length >= 3) {
                        clearTimeout(timer);
                        child.stdin.end();
                        resolve(lines);
                    }
                }
            });
            child.on('error', err => { clearTimeout(timer); reject(err); });
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'jar_decompile', arguments: { path: jarPath, engine: 'builtin' } } }) + '\n');
        });
        assert.equal(rpcOut[0].result.serverInfo.name, 'janus-java-decompiler');
        const toolNames = rpcOut[1].result.tools.map(t => t.name);
        assert.deepEqual(toolNames, ['jar_inspect', 'jar_audit_sinks', 'jar_search', 'jar_decompile', 'jar_read_resource', 'jar_setup_decompiler', 'java_source_index', 'java_call_trace', 'java_verify_anchor', 'java_discover_jdks']);
        const decompileTool = rpcOut[1].result.tools.find(t => t.name === 'jar_decompile');
        assert.equal(decompileTool.annotations.readOnlyHint, true);
        assert.match(rpcOut[2].result.content[0].text, /flag\{jar_mcp_beats_jadx_2671\}/);
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('2.6.71 Flag live ticker: calm readable duration (no 48s cap) and static mode for single flag', () => {
    const one = [{ value: 'flag{single_flag_readable}', topic: 'Web1' }];
    const many = Array.from({ length: 10 }, (_, i) => ({ value: `flag{challenge_number_${i}_0123456789abcdef}`, topic: `Pwn${i}` }));
    const d1 = computeTickerDuration(one);
    const dMany = computeTickerDuration(many);
    assert.ok(d1 >= 36, `single flag duration should be >= 36s, got ${d1}`);
    assert.ok(dMany > 100, `10 flags duration should be > 100s (no 48s speed-up cap), got ${dMany}`);
    assert.equal(computeTickerDuration(many, 2600), 100);

    // Verify ChatFlagTicker enters static mode for 1 flag without needing real browser CSS layout
    const origDoc = globalThis.document;
    const origNode = globalThis.Node;
    class FakeNode { }
    const makeNode = (tag) => {
        const cls = new Set();
        const attrs = new Map();
        const el = Object.assign(new FakeNode(), {
            tagName: tag.toUpperCase(),
            children: [],
            hidden: false,
            textContent: '',
            style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
            classList: {
                add: (...c) => c.forEach(x => cls.add(x)),
                remove: (...c) => c.forEach(x => cls.delete(x)),
                toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))),
                contains: (c) => cls.has(c),
            },
            setAttribute(k, v) { attrs.set(k, String(v)); },
            getAttribute(k) { return attrs.get(k); },
            addEventListener() { },
            append(...nodes) { this.children.push(...nodes); },
            appendChild(n) { this.children.push(n); return n; },
            replaceChildren(...nodes) { this.children = nodes; },
        });
        return el;
    };
    globalThis.Node = FakeNode;
    globalThis.document = {
        createElement: makeNode,
        createElementNS: (_ns, tag) => makeNode(tag),
        createTextNode: (t) => Object.assign(new FakeNode(), { textContent: String(t) }),
    };
    try {
        const ticker = new ChatFlagTicker();
        ticker.update({ sid: 's1', items: [{ kind: 'assistant', id: 'a1', text: 'flag{calm_ticker_test}' }], state: {} }, true);
        assert.equal(ticker.staticMode, true);
        assert.equal(ticker.el.classList.contains('static'), true);
        assert.equal(ticker.pauseBtn.hidden, true);
    }
    finally {
        globalThis.document = origDoc;
        globalThis.Node = origNode;
    }
});

test('2.6.71 Local models: duplicate index:0 parallel tool_calls, reasoning_details, and Ollama/LM Studio speedOf', async () => {
    // Unit checks on helpers
    const calls = [];
    const byIndex = new Map();
    mergeToolCallDelta(calls, byIndex, { index: 0, id: 'call_1', function: { name: 'Read', arguments: '{"file_path":' } });
    mergeToolCallDelta(calls, byIndex, { index: 0, function: { arguments: '"a.py"}' } });
    mergeToolCallDelta(calls, byIndex, { index: 0, id: 'call_2', function: { name: 'Grep', arguments: '{"pattern":"flag"}' } });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].name, 'Read');
    assert.equal(calls[0].args, '{"file_path":"a.py"}');
    assert.equal(calls[1].name, 'Grep');
    assert.equal(calls[1].args, '{"pattern":"flag"}');

    assert.equal(extractReasoningDelta({ reasoning_details: [{ type: 'reasoning.text', text: 'step1 ' }, { summary: 'step2' }] }), 'step1 step2');
    assert.equal(extractReasoningDelta({ thinking: 'deep thought' }), 'deep thought');

    assert.deepEqual(speedOf({ eval_count: 50, eval_duration: 1_000_000_000, prompt_eval_count: 200, prompt_eval_duration: 500_000_000 }, {}), { decodeTps: 50, prefillTps: 400, prompt: 200 });
    assert.deepEqual(speedOf({ tokens_per_second: 74.6 }, {}), { decodeTps: 75 });
    assert.equal(speedOf({ foo: 1 }, {}), null);

    // End-to-end loopback streaming SSE test
    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        send({ choices: [{ index: 0, delta: { reasoning_details: [{ type: 'reasoning.text', text: 'thinking...' }] } }] });
        send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'Read', arguments: '{"file_path":"x.java"}' } }] } }] });
        send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c2', function: { name: 'Read', arguments: '{"file_path":"y.java"}' } }] } }] });
        send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], eval_count: 40, eval_duration: 500_000_000 });
        res.end('data: [DONE]\n\n');
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    try {
        const prov = new OpenAIProvider({ name: 'ollama-local', type: 'openai', baseURL: `http://127.0.0.1:${port}/v1`, model: 'qwen3:8b', authOptional: true });
        let thought = '';
        const out = await prov.call({
            system: 'sys',
            messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
            tools: [{ name: 'Read', description: 'read', schema: { type: 'object', properties: { file_path: { type: 'string' } } } }],
            maxTokens: 256,
            signal: new AbortController().signal,
        }, { onText() { }, onThinking(t) { thought += t; } });
        assert.equal(thought, 'thinking...');
        const toolUses = out.content.filter(b => b.type === 'tool_use');
        assert.equal(toolUses.length, 2);
        assert.equal(toolUses[0].input.file_path, 'x.java');
        assert.equal(toolUses[1].input.file_path, 'y.java');
        assert.equal(out.timings.decodeTps, 80);
    }
    finally {
        server.close();
    }
});

test('2.6.71 Coding workflow & UI efficiency: findMatchingLines, collectUserTurnIds, MCP label, and shortcuts', () => {
    const code = 'line1\nfunction solve() {\n  return FLAG;\n}\n// solve again';
    assert.deepEqual(findMatchingLines(code, 'SOLVE'), [2, 5]);
    assert.deepEqual(findMatchingLines(code, 'solve', 1), [2]);
    assert.deepEqual(findMatchingLines(code, ''), []);

    const turns = collectUserTurnIds([
        { kind: 'user', id: 'u1' },
        { kind: 'assistant', id: 'a1' },
        { kind: 'user', id: 'u2', hidden: true },
        { kind: 'user', id: 'u3', parentId: 'p1' },
        { kind: 'user', id: 'u4' },
    ]);
    assert.deepEqual(turns, ['u1', 'u4']);
    assert.equal(toolName('mcp__java-decompiler__jar_decompile'), 'JAR反编译 · jar_decompile');

    const flat = SHORTCUT_GROUPS.flatMap(g => g.items);
    assert.ok(flat.some(i => i.action === 'jumpTurn'));
    assert.ok(flat.some(i => i.action === 'toggleGroups'));
});
