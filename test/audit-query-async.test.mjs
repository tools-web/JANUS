import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { appendAuditEntry } from '../src/audit-ledger.js';
import { createAuditQuery } from '../src/audit-query-async.js';

test('query worker reads a scoped page without blocking the caller', async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-query-worker-'));
    const old = process.env.SOLO_HOME; process.env.SOLO_HOME = home;
    t.after(() => { if (old === undefined) delete process.env.SOLO_HOME; else process.env.SOLO_HOME = old;
        fs.rmSync(home, { recursive:true, force:true }); });
    appendAuditEntry({ sessionId:'wanted', tool:'Read', now:new Date('2026-11-01') });
    appendAuditEntry({ sessionId:'other', tool:'Write', now:new Date('2026-11-01') });
    const result = await createAuditQuery()( { sessionId:'wanted', limit:25 } );
    assert.equal(result.entries.length, 1); assert.equal(result.entries[0].sessionId, 'wanted');
});

test('query worker has a hard timeout and can retry with a healthy worker', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-query-timeout-'));
    t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
    const script = path.join(dir, 'hang.mjs');
    fs.writeFileSync(script, 'setInterval(() => {}, 1000);');
    // 2.6.22：原来 30ms —— 全量并发跑时 Worker 冷启动（加载 ESM）本身就超过 30ms，健康重试也会被判超时（偶发失败）。
    // 1500ms 仍能证明挂住的 worker 会被硬超时终止，又给健康 worker 冷启动留足余量（产品默认 15s）。
    const query = createAuditQuery(undefined, { timeoutMs:1500, workerURL:pathToFileURL(script) });
    await assert.rejects(query({ limit:1 }), /查询超时/);
    fs.writeFileSync(script, "import { parentPort } from 'node:worker_threads'; parentPort.postMessage({entries:[],nextCursor:null});");
    assert.deepEqual(await query({ limit:1 }), { entries:[], nextCursor:null });
});
