import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';

import {
    auditJarSinks,
    decompileClass,
    inspectJar,
    parseDexBuffer,
    searchJar,
} from '../mcp/java-decompiler-lib.mjs';
import { autoTriageFile, correlateChallengeFiles } from '../src/ctf-autotriage.js';
import { extractTextToolCalls, parseToolArgs, toolMarkerIndex } from '../src/providers/toolparse.js';
import { AnthropicProvider } from '../src/providers/anthropic.js';
import { cleanShellSnippet, isShellCodeLang, markdown } from '../desktop/renderer/src/markdown.js';
import { formatReplyQuote } from '../desktop/renderer/src/transcript.js';
import { ChatFlagTicker } from '../desktop/renderer/src/chat-flag-ticker.js';

function uleb(n) {
    const out = [];
    let v = n >>> 0;
    do {
        let b = v & 0x7f;
        v >>>= 7;
        if (v !== 0) b |= 0x80;
        out.push(b);
    } while (v !== 0);
    return Buffer.from(out);
}

function buildZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const { name, data } of files) {
        const nameBuf = Buffer.from(name, 'utf8');
        const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
        const comp = zlib.deflateRawSync(raw);
        const local = Buffer.alloc(30 + nameBuf.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(comp.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(local, 30);
        locals.push(local, comp);

        const cd = Buffer.alloc(46 + nameBuf.length);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(comp.length, 20);
        cd.writeUInt32LE(raw.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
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

// Synthesize a minimal valid Android Dalvik DEX 035 binary
function buildSampleDex() {
    const rawStrings = [
        'Lcom/ctf/MainActivity;',      // 0
        'Ljava/lang/Object;',          // 1
        'Ljava/lang/String;',          // 2
        'Ljava/lang/System;',          // 3
        'V',                           // 4
        'Z',                           // 5
        'MainActivity.java',           // 6
        'checkFlag',                   // 7
        'loadLibrary',                 // 8
        'native-check',                // 9
        'onCreate',                    // 10
        'flag{dex_native_mcp_2672}',   // 11
    ];
    // Types: 0=MainActivity, 1=Object, 2=String, 3=System, 4=V, 5=Z
    const typeStrIdxs = [0, 1, 2, 3, 4, 5];
    // Protos:
    //   0: ()V           -> shorty=4('V'), ret=4(V), params=0
    //   1: (String)V     -> shorty=4('V'), ret=4(V), params=typeList([2])
    //   2: (String)Z     -> shorty=5('Z'), ret=5(Z), params=typeList([2])
    // Methods (sorted by class_idx, name_idx):
    //   0: MainActivity.checkFlag(String)Z   -> cls=0, proto=2, name=7
    //   1: MainActivity.onCreate()V          -> cls=0, proto=0, name=10
    //   2: System.loadLibrary(String)V       -> cls=3, proto=1, name=8

    const headerSize = 112;
    const strIdsOff = headerSize;
    const typeIdsOff = strIdsOff + rawStrings.length * 4;
    const protoIdsOff = typeIdsOff + typeStrIdxs.length * 4;
    const methodIdsOff = protoIdsOff + 3 * 12;
    const classDefsOff = methodIdsOff + 3 * 8;
    let cursor = classDefsOff + 1 * 32;

    // Type list for (Ljava/lang/String;) aligned to 4 bytes
    while (cursor % 4 !== 0) cursor++;
    const paramListOff = cursor;
    const paramListBuf = Buffer.alloc(8);
    paramListBuf.writeUInt32LE(1, 0);
    paramListBuf.writeUInt16LE(2, 4); // type 2 = String
    cursor += paramListBuf.length;

    // Code item for onCreate(): const-string v0, #11; const-string v1, #9; invoke-static {v1}, method@2; return-void
    while (cursor % 4 !== 0) cursor++;
    const codeOff = cursor;
    const insns = Buffer.alloc(14);
    // 0: const-string v0, string@11 -> op=0x1a, vAA=0 -> 0x001a, w1=11
    insns.writeUInt16LE(0x001a, 0);
    insns.writeUInt16LE(11, 2);
    // 2: const-string v1, string@9 -> op=0x1a, vAA=1 -> 0x011a, w1=9
    insns.writeUInt16LE(0x011a, 4);
    insns.writeUInt16LE(9, 6);
    // 4: invoke-static {v1}, method@2 -> op=0x71, A=1 -> 0x1071, w1=2, w2=0x0001
    insns.writeUInt16LE(0x1071, 8);
    insns.writeUInt16LE(2, 10);
    insns.writeUInt16LE(0x0001, 12);
    // Wait: add return-void (1 unit = 2 bytes) -> total 8 units (16 bytes)
    const insnsFull = Buffer.concat([insns, Buffer.from([0x0e, 0x00])]);
    const codeItem = Buffer.alloc(16 + insnsFull.length);
    codeItem.writeUInt16LE(2, 0); // registers_size
    codeItem.writeUInt16LE(1, 2); // ins_size
    codeItem.writeUInt16LE(1, 4); // outs_size
    codeItem.writeUInt16LE(0, 6); // tries_size
    codeItem.writeUInt32LE(0, 8); // debug_info_off
    codeItem.writeUInt32LE(insnsFull.length / 2, 12); // insns_size in 16-bit units
    insnsFull.copy(codeItem, 16);
    cursor += codeItem.length;

    // class_data_item: 0 static fields, 0 instance fields, 1 direct method (checkFlag ACC_NATIVE=0x0101), 1 virtual method (onCreate ACC_PUBLIC=0x0001, codeOff)
    const classDataOff = cursor;
    const classDataBuf = Buffer.concat([
        uleb(0), uleb(0), uleb(1), uleb(1),
        uleb(0), uleb(0x0101), uleb(0),         // method 0: public native checkFlag, codeOff=0
        uleb(1), uleb(0x0001), uleb(codeOff),   // method 1: public onCreate, codeOff
    ]);
    cursor += classDataBuf.length;

    // String data section
    const strDataOffsets = [];
    const strChunks = [];
    for (const s of rawStrings) {
        strDataOffsets.push(cursor);
        const sb = Buffer.from(s, 'utf8');
        const chunk = Buffer.concat([uleb(s.length), sb, Buffer.from([0])]);
        strChunks.push(chunk);
        cursor += chunk.length;
    }

    const out = Buffer.alloc(cursor);
    Buffer.from('dex\n035\0', 'ascii').copy(out, 0);
    out.writeUInt32LE(cursor, 32);     // file_size
    out.writeUInt32LE(112, 36);        // header_size
    out.writeUInt32LE(0x12345678, 40); // endian_tag
    out.writeUInt32LE(rawStrings.length, 56);
    out.writeUInt32LE(strIdsOff, 60);
    out.writeUInt32LE(typeStrIdxs.length, 64);
    out.writeUInt32LE(typeIdsOff, 68);
    out.writeUInt32LE(3, 72);
    out.writeUInt32LE(protoIdsOff, 76);
    out.writeUInt32LE(0, 80);
    out.writeUInt32LE(0, 84);
    out.writeUInt32LE(3, 88);
    out.writeUInt32LE(methodIdsOff, 92);
    out.writeUInt32LE(1, 96);
    out.writeUInt32LE(classDefsOff, 100);

    for (let i = 0; i < strDataOffsets.length; i++) out.writeUInt32LE(strDataOffsets[i], strIdsOff + i * 4);
    for (let i = 0; i < typeStrIdxs.length; i++) out.writeUInt32LE(typeStrIdxs[i], typeIdsOff + i * 4);

    // Protos
    const writeProto = (idx, shorty, ret, pOff) => {
        const b = protoIdsOff + idx * 12;
        out.writeUInt32LE(shorty, b);
        out.writeUInt32LE(ret, b + 4);
        out.writeUInt32LE(pOff, b + 8);
    };
    writeProto(0, 4, 4, 0);
    writeProto(1, 4, 4, paramListOff);
    writeProto(2, 5, 5, paramListOff);

    // Methods
    const writeMethod = (idx, cls, proto, name) => {
        const b = methodIdsOff + idx * 8;
        out.writeUInt16LE(cls, b);
        out.writeUInt16LE(proto, b + 2);
        out.writeUInt32LE(name, b + 4);
    };
    writeMethod(0, 0, 2, 7);
    writeMethod(1, 0, 0, 10);
    writeMethod(2, 3, 1, 8);

    // Class def 0: MainActivity extends Object
    out.writeUInt32LE(0, classDefsOff);      // class_idx
    out.writeUInt32LE(0x0001, classDefsOff + 4); // public
    out.writeUInt32LE(1, classDefsOff + 8);  // super=Object
    out.writeUInt32LE(0, classDefsOff + 12); // interfaces_off
    out.writeUInt32LE(6, classDefsOff + 16); // source_file_idx
    out.writeUInt32LE(0, classDefsOff + 20); // annotations_off
    out.writeUInt32LE(classDataOff, classDefsOff + 24);
    out.writeUInt32LE(0, classDefsOff + 28);

    paramListBuf.copy(out, paramListOff);
    codeItem.copy(out, codeOff);
    classDataBuf.copy(out, classDataOff);
    for (let i = 0; i < strChunks.length; i++) strChunks[i].copy(out, strDataOffsets[i]);
    return out;
}

test('2.6.72 Dalvik DEX / APK native MCP decompiler & Pwn ELF+Libc correlation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2672-dex-'));
    try {
        const dexBuf = buildSampleDex();
        const dexPath = path.join(dir, 'classes.dex');
        fs.writeFileSync(dexPath, dexBuf);

        const parsedDex = parseDexBuffer(dexBuf);
        assert.equal(parsedDex.dexVersion, 'DEX 035');
        assert.equal(parsedDex.classes.length, 1);
        assert.equal(parsedDex.classes[0].thisClass, 'com.ctf.MainActivity');

        const apkPath = path.join(dir, 'app.apk');
        fs.writeFileSync(apkPath, buildZip([
            { name: 'AndroidManifest.xml', data: Buffer.from([0x03, 0x00, 0x08, 0x00, 0, 0, 0, 0]) },
            { name: 'classes.dex', data: dexBuf },
            { name: 'lib/arm64-v8a/libnative-check.so', data: Buffer.from('\x7fELF\x02\x01\x01', 'latin1') },
        ]));

        const info = inspectJar(apkPath);
        assert.equal(info.kind, 'apk');
        assert.equal(info.appClassCount, 1);
        assert.equal(info.nativeMethodCount, 1);
        assert.equal(info.nativeLibs.length, 1);

        const audit = auditJarSinks(apkPath);
        assert.ok(audit.sinks.some(s => s.category === 'JNI / Native Method' && s.symbol.includes('checkFlag')));
        assert.ok(audit.sinks.some(s => s.category.includes('JNI / Dynamic Native Load') && s.symbol.includes('System.loadLibrary')));
        assert.ok(audit.flagsAndSecrets.some(x => x.value === 'flag{dex_native_mcp_2672}'));
        assert.deepEqual(audit.nativeLibs, ['lib/arm64-v8a/libnative-check.so']);

        const search = searchJar(apkPath, 'dex_native_mcp');
        assert.ok(search.hits.some(h => h.kind === 'dex-string' && h.match.includes('flag{dex_native_mcp_2672}')));

        const dec = decompileClass(apkPath, { className: 'MainActivity' });
        assert.equal(dec.engine, 'builtin-dex');
        assert.match(dec.source, /native boolean checkFlag\(String\);.*JNI NATIVE METHOD/);
        assert.match(dec.source, /const-string v0, "flag\{dex_native_mcp_2672\}"/);
        assert.match(dec.source, /invoke-static (?:java\.lang\.)?System\.loadLibrary\(String\):void/);

        const dexTriage = autoTriageFile(dexPath);
        assert.match(dexTriage, /java-decompiler/);
        assert.match(dexTriage, /JNI native methods/);

        // Pwn ELF + libc + ld-linux correlation
        const elfHdr = Buffer.alloc(64);
        Buffer.from('\x7fELF\x02\x01\x01', 'latin1').copy(elfHdr, 0);
        elfHdr.writeUInt16LE(3, 16); // ET_DYN PIE executable
        const pwnBin = path.join(dir, 'vuln');
        const libcSo = path.join(dir, 'libc.so.6');
        const ldSo = path.join(dir, 'ld-linux-x86-64.so.2');
        fs.writeFileSync(pwnBin, elfHdr);
        fs.writeFileSync(libcSo, elfHdr);
        fs.writeFileSync(ldSo, elfHdr);
        const pairNote = correlateChallengeFiles([pwnBin, libcSo, ldSo]);
        assert.match(pairNote, /patchelf --set-interpreter \.\/ld-linux-x86-64\.so\.2 --replace-needed libc\.so\.6 \.\/libc\.so\.6 \.\/vuln/);
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('2.6.72 Local models & Anthropic JSON: unquoted JS keys, comments, <|tool_call_start|>, fenced tool_call, and Anthropic JSON fallback', async () => {
    const parsed = parseToolArgs('{ file_path: "C:\\\\Users\\\\ctf\\\\solve.py", offset: 1, // inline comment\n /* block */ limit: 50, }');
    assert.deepEqual(parsed, { file_path: 'C:\\Users\\ctf\\solve.py', offset: 1, limit: 50 });

    const tools = [{ name: 'Read', schema: { type: 'object', properties: { file_path: { type: 'string' } } } }];
    assert.ok(toolMarkerIndex('Let me check:\n```tool_call\n{"name":"Read","arguments":{file_path:"a.txt"}}\n```') > 0);
    const tc1 = extractTextToolCalls('Let me check:\n```tool_call\n{"name":"Read","arguments":{file_path:"a.txt"}}\n```', tools);
    assert.equal(tc1.length, 1);
    assert.deepEqual(tc1[0], { name: 'Read', input: { file_path: 'a.txt' } });

    const tc2 = extractTextToolCalls('<|tool_call_start|>{name: "Read", arguments: {file_path: "b.txt"}}<|tool_call_end|>', tools);
    assert.equal(tc2.length, 1);
    assert.deepEqual(tc2[0], { name: 'Read', input: { file_path: 'b.txt' } });

    // Buffered application/json response on AnthropicProvider
    const srv = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
            id: 'msg_2672',
            type: 'message',
            role: 'assistant',
            content: [
                { type: 'thinking', thinking: 'Checking file first.', signature: 'sig_1' },
                { type: 'text', text: 'Reading target.' },
                { type: 'tool_use', id: 'toolu_2672', name: 'Read', input: { file_path: 'flag.txt' } },
            ],
            stop_reason: 'tool_use',
            usage: { input_tokens: 30, output_tokens: 15, cache_read_input_tokens: 120 },
        }));
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
        const prov = new AnthropicProvider({ name: 'local-anth', type: 'anthropic', baseURL: `http://127.0.0.1:${port}`, apiKey: 'test', model: 'claude-sonnet-5-5' });
        let thought = '', text = '';
        const out = await prov.call({
            system: 'sys',
            messages: [{ role: 'user', content: [{ type: 'text', text: 'read flag' }] }],
            tools,
            maxTokens: 256,
            signal: new AbortController().signal,
        }, { onThinking: s => (thought += s), onText: s => (text += s) });
        assert.equal(thought, 'Checking file first.');
        assert.equal(text, 'Reading target.');
        assert.equal(out.stopReason, 'tool_use');
        assert.equal(out.usage.cacheRead, 120);
        const tu = out.content.find(b => b.type === 'tool_use');
        assert.equal(tu.name, 'Read');
        assert.deepEqual(tu.input, { file_path: 'flag.txt' });
    }
    finally {
        srv.close();
    }
});

test('2.6.72 Coding workflow & UI efficiency: shell-to-terminal button, cleanShellSnippet, quoteReply, and ticker step()', () => {
    assert.equal(isShellCodeLang('bash'), true);
    assert.equal(isShellCodeLang('powershell'), true);
    assert.equal(isShellCodeLang('python'), false);

    assert.equal(cleanShellSnippet('# run check\n$ curl -s \\\n  http://127.0.0.1:8080/api\nPS C:\\work> python solve.py'), 'curl -s http://127.0.0.1:8080/api ; python solve.py');

    const bashHtml = markdown('```bash\n$ id\n```');
    const pyHtml = markdown('```python\nprint(1)\n```');
    assert.match(bashHtml, /data-send-term/);
    assert.doesNotMatch(pyHtml, /data-send-term/);

    assert.equal(formatReplyQuote('Line 1\nLine 2', 'Line 2'), '> Line 2\n\n');

    // ChatFlagTicker step() pauses and scrolls windowEl when multiple flags are present
    const origDoc = globalThis.document;
    const origNode = globalThis.Node;
    class FakeNode { }
    const makeNode = (tag) => {
        const cls = new Set();
        const attrs = new Map();
        return Object.assign(new FakeNode(), {
            tagName: tag.toUpperCase(),
            children: [],
            hidden: false,
            scrollLeft: 0,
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
    };
    globalThis.Node = FakeNode;
    globalThis.document = {
        createElement: makeNode,
        createElementNS: (_ns, tag) => makeNode(tag),
        createTextNode: (t) => Object.assign(new FakeNode(), { textContent: String(t) }),
    };
    try {
        const ticker = new ChatFlagTicker();
        ticker.update({
            sid: 's2',
            items: [{ kind: 'assistant', id: 'a1', text: 'flag{first_flag_1111} and flag{second_flag_2222}' }],
            state: {},
        }, true);
        assert.equal(ticker.staticMode, false);
        assert.equal(ticker.prevBtn.hidden, false);
        assert.equal(ticker.nextBtn.hidden, false);
        ticker.step(1);
        assert.equal(ticker.paused, true);
        assert.equal(ticker.windowEl.scrollLeft, 240);
    }
    finally {
        globalThis.document = origDoc;
        globalThis.Node = origNode;
    }
});
