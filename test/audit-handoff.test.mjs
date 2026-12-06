import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { appendAuditEntry, auditLedgerDir, buildAuditCsv, queryAuditPage, verifyAuditLedger } from '../src/audit-ledger.js';
import { createAuditHandoff } from '../desktop/main/audit-handoff.js';

function fixture(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-review-'));
    const old = process.env.SOLO_HOME;
    process.env.SOLO_HOME = home;
    t.after(() => {
        if (old === undefined) delete process.env.SOLO_HOME; else process.env.SOLO_HOME = old;
        fs.rmSync(home, { recursive: true, force: true });
    });
    return home;
}
const put = (ts, sessionId, outcome = 'error', tool = 'Read') =>
    appendAuditEntry({ now: new Date(ts), sessionId, outcome, tool, summary: 'private note' });

test('UTC endpoints straddle month boundary; page and CSV apply the same scope', t => {
    fixture(t);
    const id = 'session-private';
    const a = put('2024-02-29T00:00:00Z', id), b = put('2024-03-01T23:59:59.999Z', id);
    put('2024-02-28T23:59:59.999Z', id); put('2024-03-02T00:00:00Z', id);
    put('2024-03-01', 'other'); put('2024-03-01', id, 'blocked'); put('2024-03-01', id, 'error', 'Write');
    const scope = { fromDay: '2024-02-29', toDay: '2024-03-01', tool: 'ReA', outcome: 'error', sessionId: id };
    const one = queryAuditPage({ ...scope, limit: 1 });
    const two = queryAuditPage({ ...scope, limit: 1, cursor: one.nextCursor });
    assert.deepEqual([one, two].map(p => p.entries[0].entryHash), [b.entryHash, a.entryHash]);
    const packet = buildAuditCsv({ ...scope, includeDetails: false });
    assert.equal(packet.count, 2); assert.equal(packet.truncated, false); assert.equal(packet.verified, true);
    assert.deepEqual(packet.csv.trimEnd().split('\r\n').slice(1).map(s => s.split(',').at(-1)), [b.entryHash, a.entryHash]);
    assert.doesNotMatch(packet.csv, /sessionId|private|summary/);
    assert.equal(verifyAuditLedger().ok, true);
});

test('invalid dates and invalid export options never widen a query', async t => {
    fixture(t);
    for (const bad of ['2025-02-29', '2026-2-01', '2026-11-31', '../test', 123])
        for (const f of [queryAuditPage, buildAuditCsv]) assert.throws(() => f({ fromDay: bad }));
    assert.throws(() => queryAuditPage({ fromDay: '2026-10-02', toDay: '2026-10-01' }));
    const run = createAuditHandoff(() => assert.fail('invalid input reached dialog'));
    for (const bad of [null, [], { includeDetails: 'true' }, { session: 'typo' }, { fromDay: 'bad' }])
        await assert.rejects(run(bad));
});

test('strict directory errors are not shown as zero verified records or a successful export', t => {
    fixture(t); fs.writeFileSync(auditLedgerDir(), 'not a directory');
    for (const f of [queryAuditPage, verifyAuditLedger, buildAuditCsv]) assert.throws(() => f());
});

test('Worker writes private fields only by opt-in, preserves ledger, reports truncation', async t => {
    const dest = path.join(fixture(t), 'review.csv');
    put('2026-11-01', 'secret-session', 'error', '=1+1');
    const run = createAuditHandoff(async () => dest);
    assert.deepEqual(await run({ outcome: 'error' }), { count: 1, truncated: false, verified: true, redactedCount: 0, path: dest });
    const text = fs.readFileSync(dest, 'utf8');
    assert.equal(text.charCodeAt(0), 0xfeff); assert.match(text, /'=1\+1/);
    assert.doesNotMatch(text, /secret-session|private note/);
    await run({ includeDetails: true });
    assert.match(fs.readFileSync(dest, 'utf8'), /secret-session/);
    assert.equal(verifyAuditLedger().ok, true);
    for (let i = 1; i < 5000; i++) put('2026-11-01', 'secret-session', 'error', '=1+1');
    assert.equal((await run()).truncated, false);
    put('2026-11-01', 'secret-session', 'error', '=1+1');
    assert.deepEqual(await run(), { path: dest, count: 5000, truncated: true, redactedCount: 0, verified: true });
    assert.equal(fs.readFileSync(dest, 'utf8').trimEnd().split('\r\n').length, 5001);
});

test('cancel, overlapping dialogs and failed scans leave an existing file unchanged; retry recovers', async t => {
    const dest = path.join(fixture(t), 'existing.csv'); fs.writeFileSync(dest, 'original');
    let done;
    const run = createAuditHandoff(() => new Promise(resolve => { done = resolve; }));
    const first = run(); await assert.rejects(run(), /已有导出/); done(null); assert.equal(await first, null);
    const invalid = run(); done(dest + '.jsonl'); await assert.rejects(invalid, /csv/);
    fs.writeFileSync(auditLedgerDir(), '-');
    const failed = run(); done(dest); await assert.rejects(failed);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'original');
    fs.unlinkSync(auditLedgerDir());
    const noMatch = run(); done(dest); assert.equal((await noMatch).count, 0);
});

test('handoff fails closed on malformed, tampered, oversized or non-file ledger entries', async t => {
    const home = fixture(t), dir = auditLedgerDir(), dest = path.join(home, 'safe.csv');
    fs.writeFileSync(dest, 'keep'); fs.mkdirSync(dir);
    const file = path.join(dir, 'ledger-2026-11.jsonl');
    fs.writeFileSync(file, '{\n');
    const run = createAuditHandoff(async () => dest);
    await assert.rejects(run(), /完整性核验|损坏/); assert.equal(fs.readFileSync(dest, 'utf8'), 'keep');
    fs.writeFileSync(file, 'x'.repeat(1024 * 1024 + 1));
    await assert.rejects(run(), /1 MiB|完整性核验/); assert.equal(fs.readFileSync(dest, 'utf8'), 'keep');
    fs.rmSync(file); fs.mkdirSync(file);
    await assert.rejects(run(), /普通文件/); assert.equal(fs.readFileSync(dest, 'utf8'), 'keep');
});
