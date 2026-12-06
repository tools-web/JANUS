import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clearSharedKeyPools, createProvider, wrapProviderWithKeyPool } from '../src/providers/index.js';
import { KeyPool } from '../src/key-pool.js';
import { autoTriageFile, autoTriageForTask, inspectWasmHeader, matchSapperKbHints } from '../src/ctf-autotriage.js';
import { buildChallengeWriteupMarkdown } from '../src/challenge-writeup.js';
import { findHistoryMatch, formatTerminalFixPrompt } from '../desktop/renderer/src/terminal.js';
import { SHORTCUT_GROUPS } from '../desktop/renderer/src/shortcuts-modal.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function makeTmpDir(prefix = 'janus-2675-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildMinimalWasm() {
    const sec = (id, body) => Buffer.concat([Buffer.from([id, body.length]), body]);
    const str = (s) => {
        const b = Buffer.from(s, 'utf8');
        return Buffer.concat([Buffer.from([b.length]), b]);
    };
    // Custom section "name"
    const customSec = sec(0, Buffer.concat([str('name'), Buffer.from([0x00])]));
    // Type section: 1 func type () -> ()
    const typeSec = sec(1, Buffer.from([0x01, 0x60, 0x00, 0x00]));
    // Import section: 1 import env.log func 0
    const importSec = sec(2, Buffer.concat([Buffer.from([0x01]), str('env'), str('log'), Buffer.from([0x00, 0x00])]));
    // Function section: 2 defined functions
    const funcSec = sec(3, Buffer.from([0x02, 0x00, 0x00]));
    // Export section: 2 exports (check_flag func, memory mem)
    const expSec = sec(7, Buffer.concat([
        Buffer.from([0x02]),
        str('check_flag'), Buffer.from([0x00, 0x01]),
        str('memory'), Buffer.from([0x02, 0x00]),
    ]));
    // Data section: 1 data segment
    const dataSec = sec(11, Buffer.from([0x01, 0x00, 0x41, 0x00, 0x0b, 0x04, 0x66, 0x6c, 0x61, 0x67]));
    return Buffer.concat([
        Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
        customSec, typeSec, importSec, funcSec, expSec, dataSec,
    ]);
}

test('v2.6.75 multi-key pool wired into createProvider & wrapProviderWithKeyPool', async () => {
    clearSharedKeyPools();
    const k1 = 'sk-proj-alphaSECRET1111';
    const k2 = 'sk-proj-bravoSECRET2222';
    const k3 = 'sk-proj-charlieSECRET3333';

    // 1. Single-key profile must NOT attach keyPool
    const single = createProvider({ type: 'openai', baseURL: 'https://api.example.com/v1', apiKey: k1, model: 'gpt-4o' });
    assert.equal(single.keyPool, undefined);
    assert.equal(single.r.apiKey, k1);

    // 2. Local runtime ignores comma-separated keys
    const localProv = createProvider({ type: 'openai', baseURL: 'http://127.0.0.1:11434/v1', apiKey: `${k1},${k2}`, model: 'qwen3' });
    assert.equal(localProv.keyPool, undefined);

    // 3. Multi-key profile initializes p.r.apiKey to a single key without mutating caller spec
    const origSpec = { type: 'openai', baseURL: 'https://api.example.com/v1', apiKey: `${k1}, ${k2}; ${k3}`, model: 'gpt-4o' };
    const multi = createProvider(origSpec);
    assert.ok(multi.keyPool instanceof KeyPool);
    assert.equal(multi.keyPool.size, 3);
    assert.equal(multi.r.apiKey, k1);
    assert.equal(origSpec.apiKey, `${k1}, ${k2}; ${k3}`);

    // 4. Rotation on 429 & 402 succeeds on 3rd key with strictly masked retry messages
    const seenKeys = [];
    const retryMsgs = [];
    const fakeProv = {
        r: { apiKey: k1 },
        async call() {
            seenKeys.push(this.r.apiKey);
            if (this.r.apiKey === k1) {
                const e = new Error('Too Many Requests');
                e.status = 429;
                throw e;
            }
            if (this.r.apiKey === k2) {
                const e = new Error('Insufficient quota');
                e.status = 402;
                throw e;
            }
            return { content: [{ type: 'text', text: 'OK' }] };
        },
    };
    wrapProviderWithKeyPool(fakeProv, multi.keyPool);
    const res = await fakeProv.call({}, { onRetry: (_a, _w, msg) => retryMsgs.push(msg) });
    assert.equal(res.content[0].text, 'OK');
    assert.deepEqual(seenKeys, [k1, k2, k3]);
    assert.equal(retryMsgs.length, 2);
    for (const msg of retryMsgs) {
        assert.equal(msg.includes(k1) || msg.includes(k2) || msg.includes(k3), false, 'raw key must never appear in retry status');
        assert.match(msg, /sk-proj-\*\*\*\d{4}/);
    }

    // 5. Shared cooldown persists across a new createProvider() for same profile keys
    const multi2 = createProvider(origSpec);
    assert.equal(multi2.r.apiKey, k3, 'subsequent provider should immediately start on healthy key 3');

    // 6. Never rotate after partial output has already streamed
    const poolStream = new KeyPool([k1, k2]);
    let calls = 0;
    const streamProv = {
        r: { apiKey: k1 },
        async call(_req, h) {
            calls++;
            h.onText('partial output');
            const e = new Error('rate limited mid-stream');
            e.status = 429;
            throw e;
        },
    };
    wrapProviderWithKeyPool(streamProv, poolStream);
    await assert.rejects(() => streamProv.call({}, { onText() {} }), /rate limited mid-stream/);
    assert.equal(calls, 1);

    // 7. Anthropic provider also receives keyPool wrapping
    const anth = createProvider({ type: 'anthropic', baseURL: 'https://api.anthropic.com', apiKey: `${k1}\n${k2}`, model: 'claude-sonnet-4-6' });
    assert.ok(anth.keyPool instanceof KeyPool);
    assert.equal(anth.r.apiKey, k1);
    clearSharedKeyPools();
});

test('v2.6.75 Turn-0 auto-triage: WebAssembly (.wasm), SQLite 3 (+wal/freelist), .eml & sapper-kb auto-match', () => {
    const dir = makeTmpDir('janus-triage-');
    try {
        // 1. WASM binary
        const wasmBuf = buildMinimalWasm();
        const meta = inspectWasmHeader(wasmBuf);
        assert.equal(meta.version, 1);
        assert.equal(meta.imports, 1);
        assert.equal(meta.funcs, 2);
        assert.equal(meta.dataSegs, 1);
        assert.ok(meta.exports.includes('check_flag()'));
        assert.ok(meta.customSections.includes('name'));
        const wasmPath = path.join(dir, 'chall.wasm');
        fs.writeFileSync(wasmPath, wasmBuf);
        const wasmLine = autoTriageFile(wasmPath);
        assert.match(wasmLine, /WebAssembly/);
        assert.match(wasmLine, /check_flag\(\)/);
        assert.match(wasmLine, /wasm2wat/);

        // 2. SQLite 3 header + companion -wal
        const dbBuf = Buffer.alloc(4096, 0);
        Buffer.from('SQLite format 3\0', 'ascii').copy(dbBuf, 0);
        dbBuf.writeUInt16BE(4096, 16);
        dbBuf.writeUInt32BE(3, 36); // 3 freelist (deleted) pages
        Buffer.from('CREATE TABLE secrets(id INT, flag TEXT);', 'ascii').copy(dbBuf, 200);
        const dbPath = path.join(dir, 'vault.sqlite');
        fs.writeFileSync(dbPath, dbBuf);
        fs.writeFileSync(`${dbPath}-wal`, Buffer.from('wal-dummy'));
        const dbLine = autoTriageFile(dbPath);
        assert.match(dbLine, /SQLite3 DB/);
        assert.match(dbLine, /tables: secrets/);
        assert.match(dbLine, /3 freelist \(deleted!\) pages/);
        assert.match(dbLine, /companion -wal present/);

        // 3. EML email forensics
        const emlPath = path.join(dir, 'phish.eml');
        fs.writeFileSync(emlPath, [
            'From: "HR" <spoof@evil.example>',
            'To: victim@corp.example',
            'Subject: Urgent Invoice Verification',
            'Authentication-Results: mx.corp; spf=fail smtp.mailfrom=evil.example',
            'MIME-Version: 1.0',
            'Content-Type: multipart/mixed; boundary="b1"',
            '',
            '--b1',
            'Content-Disposition: attachment; filename="invoice.zip"',
            'Content-Transfer-Encoding: base64',
            '',
            'UEsDBBQ=',
            '--b1--',
        ].join('\r\n'));
        const emlLine = autoTriageFile(emlPath);
        assert.match(emlLine, /Email \.eml/);
        assert.match(emlLine, /invoice\.zip/);
        assert.match(emlLine, /SPF\/DKIM\/DMARC FAIL/);

        // 4. Offline sapper-kb auto-match
        const kbHits = matchSapperKbHints({ prompt: 'Target runs Flask Jinja2 SSTI and Redis on 6379' });
        assert.ok(kbHits.length >= 1, 'should match offline sapper-kb entry for SSTI/Redis');

        const block = autoTriageForTask({
            prompt: `Analyze ${wasmPath} and solve Flask Jinja2 SSTI bypass`,
            cwd: dir,
            agentType: 'scout',
        });
        assert.match(block, /<auto-triage>/);
        assert.match(block, /WebAssembly/);
        assert.match(block, /Offline `sapper-kb` matches/);
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('v2.6.75 terminal failure diagnosis prompt & Ctrl+R reverse history search', () => {
    const pErr = formatTerminalFixPrompt('npm test', 1, 'AssertionError: expected 1 to equal 2');
    assert.match(pErr, /退出码 1/);
    assert.match(pErr, /`npm test`/);
    assert.match(pErr, /AssertionError/);

    const big = 'x'.repeat(6000) + 'TAIL_ERR';
    const pClip = formatTerminalFixPrompt('pytest', 2, big, 200);
    assert.ok(pClip.includes('已截取末尾 200 字符'));
    assert.ok(pClip.includes('TAIL_ERR'));

    const pOk = formatTerminalFixPrompt('ls', 0, 'a.txt');
    assert.match(pOk, /帮我看看这段终端输出/);

    const hist = ['git status', 'node --test test/a.test.mjs', 'npm run build', 'node --test test/b.test.mjs'];
    assert.equal(findHistoryMatch(hist, 'NODE --TEST', 0), 1);
    assert.equal(findHistoryMatch(hist, 'node --test', 2), 3);
    assert.equal(findHistoryMatch(hist, 'node --test', 4), 1); // wraps around
    assert.equal(findHistoryMatch(hist, 'nonexistent', 0), -1);
});

test('v2.6.75 single-challenge WP export integrates .janus-graph findings triad when present', () => {
    const baseMaterial = {
        meta: {
            title: 'shop-api',
            topic: 'shop-api',
            category: 'Web',
            points: 300,
            status: 'solved',
            statusLabel: '已解出',
            exportedAt: '2026-12-06T20:00:00Z',
            sessionTitle: 'Demo',
            attachments: [],
        },
        goals: [],
        facts: [{ text: 'Found IDOR on /api/orders' }],
        hypotheses: [],
        ruledOut: [],
        ruledOutFlags: [],
        flags: [{ value: 'flag{idor_verified_demo}', status: 'verified' }],
        answers: [],
        steps: [],
        scripts: [],
        taskSummaries: [],
        userExcerpts: [],
        assistantExcerpts: [],
    };
    const plain = buildChallengeWriteupMarkdown(baseMaterial);
    assert.equal(plain.includes('推理图独立复核与能力证据'), false);

    const withGraph = buildChallengeWriteupMarkdown({
        ...baseMaterial,
        graphFindings: [{
            id: 'd001',
            severity: 'high',
            status: 'verified',
            title: 'Cross-tenant order read',
            verification: { baselineFactId: 'f002', proofFactId: 'f003', negativeControlFactId: 'f004' },
        }],
        graphCapabilities: [{
            id: 'c001',
            name: 'alice-jwt',
            kind: 'auth',
            version: 2,
            principal: 'alice',
            status: 'active',
            factId: 'f001',
        }],
    });
    assert.match(withGraph, /推理图独立复核与能力证据/);
    assert.match(withGraph, /`f002 \/ f003 \/ f004`/);
    assert.match(withGraph, /`c001@v2` \*\*alice-jwt\*\*/);
});

test('v2.6.75 desktop IPC, topbar kbBtn & shortcut registrations', () => {
    const mainIpc = fs.readFileSync(path.join(ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    assert.ok(mainIpc.includes("'sapper.kbAdd':"));
    assert.ok(mainIpc.includes("'sapper.kbFeedback':"));

    const rendererMain = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'main.js'), 'utf8');
    assert.ok(rendererMain.includes('const kbBtn ='));
    assert.ok(rendererMain.includes("e.shiftKey && e.key.toLowerCase() === 'k'"));

    const flatKeys = SHORTCUT_GROUPS.flatMap(g => g.items.map(it => it.keys.join('+')));
    assert.ok(flatKeys.includes('Ctrl+Shift+K'));
    assert.ok(flatKeys.includes('Ctrl+R'));
});
