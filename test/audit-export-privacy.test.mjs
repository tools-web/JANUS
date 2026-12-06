import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {auditLedgerDir, buildAuditCsv, verifyAuditLedger} from '../src/audit-ledger.js';

test('historical CSV exports redact credentials without rewriting signed source rows', t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-audit-export-'));
    const previous = process.env.SOLO_HOME;
    process.env.SOLO_HOME = home;
    t.after(() => {
        if (previous === undefined) delete process.env.SOLO_HOME;
        else process.env.SOLO_HOME = previous;
        fs.rmSync(home, {recursive:true, force:true});
    });
    const directory = auditLedgerDir();
    assert.ok(directory.startsWith(home + path.sep));
    fs.mkdirSync(directory, {recursive:true});
    const file = path.join(directory, 'ledger-2026-11.jsonl');
    const data = {seq:1, ts:'2026-11-02T00:00:00.000Z', sessionId:'Authorization: Bearer sessionFixture',
        domain:'audit', tool:'https://operator:toolFixture@localhost/tool', outcome:'allow', guard:'Authorization: Bearer ‹redacted 12 chars›',
        durationMs:4, summary:'https://reader:summaryFixture@localhost/resource https://tester:otherFixture@localhost/path'};
    const prevHash = '0'.repeat(64);
    // Preserve the historic signing order, independently of the export implementation.
    const {durationMs, summary, ...head} = data;
    const signed = {...head, summary, durationMs};
    const entryHash = createHash('sha256').update(prevHash + '\n' + JSON.stringify(signed)).digest('hex');
    fs.writeFileSync(file, JSON.stringify({...signed, prevHash, entryHash}) + '\n');
    const before = fs.readFileSync(file);
    for (const includeDetails of [true, false]) {
        const {csv, verified, count, redactedCount} = buildAuditCsv({includeDetails});
        assert.equal(verified, true);
        assert.equal(count, 1);
        assert.equal(redactedCount, includeDetails ? 4 : 1, 'count newly masked values in exported fields only');
        assert.doesNotMatch(csv, /sessionFixture|toolFixture|summaryFixture|otherFixture/);
        assert.ok(csv.includes('Authorization: Bearer ‹redacted 12 chars›'));
        assert.ok(csv.includes('operator:‹redacted 11 chars›@localhost/tool'));
        const header = csv.split('\r\n')[0].split(',');
        assert.equal(header.includes('sessionId'), includeDetails);
        assert.equal(header.includes('summary'), includeDetails);
        assert.equal(csv.includes('Authorization: Bearer ‹redacted 14 chars›'), includeDetails);
        assert.equal(csv.includes('reader:‹redacted 14 chars›@localhost/resource'), includeDetails);
        assert.ok(csv.includes(entryHash));
        assert.deepEqual(fs.readFileSync(file), before);
        assert.equal(verifyAuditLedger(file).ok, true);
    }
    assert.equal(buildAuditCsv({sessionId:'unmatched-fixture'}).redactedCount, 0);
});
