// 2.6.33：审计台账 domain 字段收口。真实台账（ledger-2026-11）里出现过 8 条 domain = workDomain 函数的源码文本，
// 台账是防篡改取证记录，字段必须规范——认不出的一律落 'auto'，且不破坏哈希链。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const parent = fs.realpathSync(os.tmpdir());
const scratch = fs.mkdtempSync(path.join(parent, 'solo-audit-domain-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { appendAuditEntry, clampDomain, readRecentAuditEntries, verifyAuditLedger, resetAuditLedgerCache } = await import('../src/audit-ledger.js');

// 真实台账里实际出现过的那一串（workDomain 函数的源码）
const LEAKED = '() => normalizeWorkDomain(typeof o.workDomain === \'function\' ? o.workDomain() : o.workDomain)';

test('clampDomain: canonical values kept, functions called, junk/source-text → auto', () => {
    for (const d of ['auto', 'coding', 'security', 'forensics', 'ir', 'daily'])
        assert.equal(clampDomain(d), d);
    assert.equal(clampDomain('SECURITY '), 'security', 'trimmed + lowercased');
    assert.equal(clampDomain(() => 'forensics'), 'forensics', 'a function is called');
    assert.equal(clampDomain(() => 'ir'), 'ir');
    assert.equal(clampDomain(LEAKED), 'auto', 'the leaked function source → auto');
    assert.equal(clampDomain('frobnitz'), 'auto', 'unknown token → auto');
    assert.equal(clampDomain(''), 'auto');
    assert.equal(clampDomain(null), 'auto');
    assert.equal(clampDomain(undefined), 'auto');
    assert.equal(clampDomain(() => { throw new Error('boom'); }), 'auto', 'a throwing function → auto, never crashes logging');
    assert.equal(clampDomain({ not: 'a domain' }), 'auto');
});

test('appendAuditEntry: the forensic ledger only ever stores a canonical domain, chain stays valid', () => {
    resetAuditLedgerCache();
    const a = appendAuditEntry({ tool: 'Bash', domain: LEAKED, outcome: 'error', summary: 'x' });
    const b = appendAuditEntry({ tool: 'WebFingerprint', domain: 'security', outcome: 'allow', summary: 'y' });
    const c = appendAuditEntry({ tool: 'Read', domain: () => 'forensics', outcome: 'allow', summary: 'z' });
    const d = appendAuditEntry({ tool: 'Notes', domain: 'daily', outcome: 'allow', summary: 'w' });
    assert.equal(a.domain, 'auto', 'leaked source no longer pollutes the ledger');
    assert.equal(b.domain, 'security');
    assert.equal(c.domain, 'forensics');
    assert.equal(d.domain, 'daily', 'chat sessions keep daily');
    // every recorded domain is canonical
    const entries = readRecentAuditEntries({ limit: 10 });
    const valid = new Set(['auto', 'coding', 'security', 'forensics', 'ir', 'daily']);
    for (const e of entries) assert.ok(valid.has(e.domain), `non-canonical domain leaked: ${JSON.stringify(e.domain)}`);
    // tamper-evident hash chain is intact
    const v = verifyAuditLedger();
    assert.ok(v.ok ?? v.valid ?? (v.verified && !v.broken), `ledger chain should verify: ${JSON.stringify(v).slice(0, 200)}`);
});
