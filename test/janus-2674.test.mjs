import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

import {
    BUNDLED_KB_DIR,
    addKbEntry,
    auditGraph,
    getReasoningOverview,
    listKbEntries,
    readGraphDoc,
    recordGraphFact,
    recordKbFeedback,
    registerGraphCapability,
    registerGraphFinding,
    reviseGraphFact,
    scoreGraphIntents,
    searchKb,
    upsertGraphIntent,
    verifyGraphFinding,
} from '../mcp/sapper-kb-lib.mjs';
import {
    buildCoverageMatrix,
    detectContradictoryFacts,
    parseCapabilityRef,
    rankIntentsByValueCost,
} from '../src/reasoning-engine.js';
import { BUILTIN_AGENTS, READ_ONLY_TOOLS } from '../src/agents.js';
import { SHORTCUT_GROUPS } from '../desktop/renderer/src/shortcuts-modal.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function makeTmpDir(prefix = 'janus-2674-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('v2.6.74 revisable facts, capability version gates & downstream invalidation cascade (incl. KB retraction)', () => {
    const ws = makeTmpDir('janus-rev-');
    const userKb = makeTmpDir('janus-rev-kb-');
    try {
        const fAuth = recordGraphFact(ws, {
            title: 'Alice JWT accepted on /api/orders',
            kind: 'cred',
            topic: 'shop-api',
            description: 'Bearer token issued for alice (tenant-a)',
            context: { app: 'shop', principal: 'alice', env: 'staging', tenant: 'tenant-a' },
            data: { endpoint: '/api/orders', allowed: true },
        }).fact;
        assert.equal(fAuth.version, 1);
        assert.equal(fAuth.status, 'valid');

        const cap = registerGraphCapability(ws, {
            name: 'alice-session',
            kind: 'auth',
            topic: 'shop-api',
            principal: 'alice',
            factId: fAuth.id,
            evidence: 'HTTP 200 on /api/me',
        }).capability;
        assert.equal(cap.id, 'c001');
        assert.equal(cap.version, 1);
        assert.equal(cap.factVersion, 1);

        // Link a user KB experience to fAuth so invalidation propagates retraction
        const ukb = addKbEntry({
            title: 'Tenant-A order header bypass pattern',
            description: 'Replay alice JWT with X-Tenant-Id override',
            tags: ['web', 'idor'],
            preconditions: ['Valid tenant-a user JWT'],
            provenance: { sourceTask: 'shop-api', evidenceRefs: [fAuth.id], verified: false },
            userDir: userKb,
        });
        assert.equal(ukb.status, 'candidate');

        const iOrig = upsertGraphIntent(ws, {
            title: 'Check cross-tenant order read',
            topic: 'shop-api',
            perspective: 'bizlogic',
            from: [fAuth.id],
            requires: ['c001@v1'],
            stopCondition: 'Stop after 3 order IDs',
        }).intent;

        const iVerify = upsertGraphIntent(ws, {
            title: 'Independent verifier intent',
            topic: 'shop-api',
            perspective: 'counter',
            falsifyCondition: 'Returns 403 for tenant-b order',
        }).intent;

        const fBase = recordGraphFact(ws, { title: 'Baseline own order 200', kind: 'note', topic: 'shop-api' }).fact;
        const fProof = recordGraphFact(ws, { title: 'Independent cross-tenant 200', kind: 'vuln', topic: 'shop-api', description: 'Read tenant-b order #9901' }).fact;
        const fNeg = recordGraphFact(ws, { title: 'Negative control anon 401', kind: 'note', topic: 'shop-api' }).fact;

        const finding = registerGraphFinding(ws, {
            title: 'Cross-tenant order IDOR',
            topic: 'shop-api',
            severity: 'high',
            originIntentId: iOrig.id,
            originFactId: fAuth.id,
        }).finding;

        verifyGraphFinding(ws, {
            id: finding.id,
            verdict: 'verified',
            verifierIntentId: iVerify.id,
            baselineFactId: fBase.id,
            proofFactId: fProof.id,
            negativeControlFactId: fNeg.id,
        });

        // Revise fAuth -> invalidated: must keep revisionHistory, bump version to 2, revoke c001, flag iOrig & d001, retract ukb001
        const rev = reviseGraphFact(ws, {
            id: fAuth.id,
            status: 'invalidated',
            reason: 'Token rotated and belonged to shared demo tenant',
            userDir: userKb,
        });
        assert.equal(rev.fact.version, 2);
        assert.equal(rev.fact.status, 'invalidated');
        assert.equal(rev.fact.revisionHistory.length, 1);
        assert.equal(rev.fact.revisionHistory[0].version, 1);
        assert.deepEqual(rev.affected.capabilities, ['c001']);
        assert.deepEqual(rev.affected.intents, [iOrig.id]);
        assert.deepEqual(rev.affected.findings, [finding.id]);
        assert.deepEqual(rev.affected.kbRetracted, [ukb.id]);

        // Overview reflects downgraded finding, blocked intent, and revoked capability
        const ov = getReasoningOverview(ws);
        assert.equal(ov.capabilities[0].status, 'revoked');
        assert.equal(ov.findings[0].status, 'needs_evidence');
        assert.equal(ov.findings[0].needsRecheck, true);
        assert.ok(ov.schedule.blocked.some(x => x.id === iOrig.id));

        const audit = auditGraph(ws);
        const kinds = new Set(audit.blindspots.map(b => b.kind));
        assert.ok(kinds.has('recheck_required'));
        assert.ok(kinds.has('blocked_by_capability'));
        assert.ok(kinds.has('unverified_finding'));

        // Retracted KB entry hidden by default, visible when includeRetracted: true
        assert.equal(listKbEntries({ bundledDir: BUNDLED_KB_DIR, userDir: userKb }).some(e => e.id === ukb.id), false);
        assert.equal(listKbEntries({ includeRetracted: true, bundledDir: BUNDLED_KB_DIR, userDir: userKb }).some(e => e.id === ukb.id), true);

        // readGraphDoc also supports d001 and c001
        const capDoc = readGraphDoc(ws, 'c001');
        assert.equal(capDoc.node.id, 'c001');
    }
    finally {
        fs.rmSync(ws, { recursive: true, force: true });
        fs.rmSync(userKb, { recursive: true, force: true });
    }
});

test('v2.6.74 independent verification strictly blocks self-certification and incomplete triads', () => {
    const ws = makeTmpDir('janus-verify-');
    try {
        const fOrig = recordGraphFact(ws, { title: 'Original vuln hint', kind: 'vuln', topic: 'api', description: 'Returned 200 on admin route' }).fact;
        const fBase = recordGraphFact(ws, { title: 'Baseline normal user 200 on self', kind: 'note', topic: 'api' }).fact;
        const fProof = recordGraphFact(ws, { title: 'Fresh repro 200 on admin export', kind: 'vuln', topic: 'api', description: 'Exported records cleanly' }).fact;
        const fNeg = recordGraphFact(ws, { title: 'Negative control invalid token 401', kind: 'note', topic: 'api' }).fact;
        const fBad = recordGraphFact(ws, { title: 'Stale test fact', kind: 'note', topic: 'api' }).fact;
        reviseGraphFact(ws, { id: fBad.id, status: 'invalidated', reason: 'stale environment' });

        const iDiscover = upsertGraphIntent(ws, { title: 'Discover admin route', topic: 'api' }).intent;
        const iVerify = upsertGraphIntent(ws, { title: 'Independent check admin route', topic: 'api', perspective: 'counter' }).intent;

        const d = registerGraphFinding(ws, {
            title: 'Broken function level authorization on /admin/export',
            topic: 'api',
            severity: 'critical',
            originIntentId: iDiscover.id,
            originFactId: fOrig.id,
        }).finding;

        // 1. Same intent blocked
        assert.throws(() => verifyGraphFinding(ws, {
            id: d.id,
            verdict: 'verified',
            verifierIntentId: iDiscover.id,
            baselineFactId: fBase.id,
            proofFactId: fProof.id,
            negativeControlFactId: fNeg.id,
        }), /Self-certification blocked.*verifierIntentId/i);

        // 2. Reusing originFactId as proofFactId blocked
        assert.throws(() => verifyGraphFinding(ws, {
            id: d.id,
            verdict: 'verified',
            verifierIntentId: iVerify.id,
            baselineFactId: fBase.id,
            proofFactId: fOrig.id,
            negativeControlFactId: fNeg.id,
        }), /Self-certification blocked.*proofFactId/i);

        // 3. Missing negative control blocked
        assert.throws(() => verifyGraphFinding(ws, {
            id: d.id,
            verdict: 'verified',
            verifierIntentId: iVerify.id,
            baselineFactId: fBase.id,
            proofFactId: fProof.id,
        }), /negativeControlFactId/i);

        // 4. Duplicate fact IDs blocked
        assert.throws(() => verifyGraphFinding(ws, {
            id: d.id,
            verdict: 'verified',
            verifierIntentId: iVerify.id,
            baselineFactId: fBase.id,
            proofFactId: fProof.id,
            negativeControlFactId: fBase.id,
        }), /distinct/i);

        // 5. Invalidated fact blocked
        assert.throws(() => verifyGraphFinding(ws, {
            id: d.id,
            verdict: 'verified',
            verifierIntentId: iVerify.id,
            baselineFactId: fBase.id,
            proofFactId: fProof.id,
            negativeControlFactId: fBad.id,
        }), /invalidated/i);

        // 6. Valid independent 3-part verification succeeds
        const ok = verifyGraphFinding(ws, {
            id: d.id,
            verdict: 'verified',
            verifierIntentId: iVerify.id,
            baselineFactId: fBase.id,
            proofFactId: fProof.id,
            negativeControlFactId: fNeg.id,
            notes: 'Confirmed across clean session with negative control.',
        });
        assert.equal(ok.finding.status, 'verified');
        assert.equal(ok.finding.verificationHistory.length, 1);
    }
    finally {
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test('v2.6.74 multi-perspective heuristic scoring, contradictions & coverage matrix', () => {
    assert.deepEqual(parseCapabilityRef('c002@v3'), { ref: 'c002', minVersion: 3, raw: 'c002@v3' });

    const nowMs = Date.parse('2026-12-06T12:00:00Z');
    const facts = [
        { id: 'f001', kind: 'service', topic: 'pay', status: 'valid', context: { app: 'pay', principal: 'userA' }, data: { endpoint: '/refund', allowed: 'true' } },
        { id: 'f002', kind: 'service', topic: 'pay', status: 'valid', context: { app: 'pay', principal: 'userA' }, data: { endpoint: '/refund', allowed: 'false' } },
        // Different endpoint should NOT collide with f001
        { id: 'f003', kind: 'service', topic: 'pay', status: 'valid', context: { app: 'pay', principal: 'userA' }, data: { endpoint: '/invoice', allowed: 'false' } },
    ];
    const conflicts = detectContradictoryFacts(facts);
    assert.equal(conflicts.length, 1);
    assert.deepEqual(conflicts[0].ids.sort(), ['f001', 'f002']);

    const intents = [
        // Heavy prior spend on explore
        { id: 'i001', title: 'Done explore 1', topic: 'pay', status: 'done', perspective: 'explore', spentMinutes: 30 },
        { id: 'i002', title: 'Done explore 2', topic: 'pay', status: 'done', perspective: 'explore', spentMinutes: 25 },
        // Candidate over-tried explore intent
        { id: 'i003', title: 'Retry noisy param fuzz', topic: 'pay', status: 'open', perspective: 'explore', from: ['f001'], attempts: 3, spentMinutes: 20, updatedAt: '2026-12-06T11:59:00Z' },
        // Underrepresented counter-hypothesis with falsify condition + wait time
        { id: 'i004', title: 'Test refund idempotency counter-hypothesis', topic: 'pay', status: 'open', perspective: 'counter', from: ['f001'], falsifyCondition: 'Second call returns 409', stopCondition: '2 concurrent requests', updatedAt: '2026-12-06T11:15:00Z' },
        // Blocked by version mismatch
        { id: 'i005', title: 'Old cap check', topic: 'pay', status: 'open', perspective: 'bizlogic', requires: ['c001@v1'] },
    ];
    const capabilities = [
        { id: 'c001', name: 'userA-tok', topic: 'pay', principal: 'userA', version: 2, status: 'active' },
    ];

    const sch = rankIntentsByValueCost({ facts, intents, capabilities, nowMs });
    assert.equal(sch.heuristicOnly, true);
    assert.equal(sch.ranked[0].id, 'i004', 'underrepresented counter intent with falsifyCondition & wait should outrank heavily retried explore');
    assert.ok(sch.ranked[0].factors.some(f => f.code === 'perspective_balance' && f.delta > 0));
    assert.ok(sch.ranked[0].factors.some(f => f.code === 'wait_compensation' && f.delta > 0));
    assert.equal(sch.blocked.length, 1);
    assert.equal(sch.blocked[0].id, 'i005');

    const cov = buildCoverageMatrix({ facts, intents, findings: [], capabilities });
    assert.equal(cov.perspectiveCounts.counter, 1);
    assert.equal(cov.activeCapCount, 1);
    assert.deepEqual(cov.uncoveredPerspectives, []);
});

test('v2.6.74 conditional KB experience feedback downgrades caution and auto-retracts after contradictions', () => {
    const userKb = makeTmpDir('janus-kbfb-');
    try {
        // Bundled entries must stay immutable
        assert.throws(() => recordKbFeedback('kb001', { outcome: 'effective', userDir: userKb }), /ukb001\+/);

        const e = addKbEntry({
            title: 'GraphQL batch alias rate-limit bypass',
            description: 'Send aliased login mutations in one JSON query',
            tags: ['web', 'graphql'],
            preconditions: ['Query batching or aliasing enabled'],
            userDir: userKb,
        });
        assert.equal(e.status, 'candidate');

        const eWarn = recordKbFeedback(e.id, { outcome: 'doubtful', note: 'Blocked by depth limiter on v2', userDir: userKb });
        assert.equal(eWarn.status, 'caution');
        const scoreCaution = searchKb('GraphQL batch alias', { bundledDir: BUNDLED_KB_DIR, userDir: userKb }).find(x => x.id === e.id).score;

        const eRetract = (() => {
            recordKbFeedback(e.id, { outcome: 'contradicted', note: 'Counter increments per alias', userDir: userKb });
            return recordKbFeedback(e.id, { outcome: 'contradicted', note: 'Also fixed in gateway plugin', userDir: userKb });
        })();
        assert.equal(eRetract.status, 'retracted');
        assert.match(eRetract.retractReason, /Auto-retracted/i);

        // Hidden by default, heavily penalized when included
        assert.equal(searchKb('GraphQL batch alias', { bundledDir: BUNDLED_KB_DIR, userDir: userKb }).some(x => x.id === e.id), false);
        const scoreRetracted = searchKb('GraphQL batch alias', { includeRetracted: true, bundledDir: BUNDLED_KB_DIR, userDir: userKb }).find(x => x.id === e.id).score;
        assert.ok(scoreRetracted < scoreCaution);

        // Promote a fresh candidate to active via effective feedback
        const e2 = addKbEntry({
            title: 'GraphQL introspection via newline',
            description: 'Insert newline before __schema',
            tags: ['web', 'graphql'],
            preconditions: ['Regex-based WAF'],
            userDir: userKb,
        });
        const e2Act = recordKbFeedback(e2.id, { outcome: 'effective', task: 'ctf-gql', userDir: userKb });
        assert.equal(e2Act.status, 'active');
    }
    finally {
        fs.rmSync(userKb, { recursive: true, force: true });
    }
});

test('v2.6.74 live MCP server exposes all 17 tools (9 read-only, 8 write) and graph_schedule executes cleanly', async () => {
    const ws = makeTmpDir('janus-mcp17-');
    const serverPath = path.join(ROOT, 'mcp', 'sapper-kb.mjs');
    const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'], cwd: ROOT });
    const rl = readline.createInterface({ input: child.stdout });
    const pending = new Map();
    rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        const slot = pending.get(msg.id);
        if (slot) {
            pending.delete(msg.id);
            clearTimeout(slot.timer);
            slot.resolve(msg);
        }
    });
    const rpc = (id, method, params = {}) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`timeout on ${method}`));
        }, 8000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    try {
        await rpc(1, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'test', version: '1' } });
        const list = await rpc(2, 'tools/list');
        const tools = list.result.tools;
        assert.equal(tools.length, 17, `expected 17 MCP tools, got ${tools.length}`);
        const roCount = tools.filter(t => t.annotations?.readOnlyHint === true).length;
        const rwCount = tools.filter(t => t.annotations?.readOnlyHint === false).length;
        assert.equal(roCount, 9);
        assert.equal(rwCount, 8);

        const sched = await rpc(3, 'tools/call', { name: 'graph_schedule', arguments: { store: ws } });
        const parsed = JSON.parse(sched.result.content[0].text);
        assert.equal(parsed.heuristicOnly, true);
        assert.equal(parsed.rankedCount, 0);
    }
    finally {
        rl.close();
        child.stdin.end();
        child.kill();
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test('v2.6.74 agents, skill, slash commands, AGPL clean-room attribution & README privacy scrub', () => {
    const byName = new Map(BUILTIN_AGENTS.map(a => [a.name, a]));
    assert.ok(byName.get('bizlogic'));
    const counter = byName.get('counter');
    assert.ok(counter);
    for (const tool of counter.tools) {
        assert.equal(READ_ONLY_TOOLS.has(tool), true, `counter tool ${tool} must be read-only`);
    }

    const skillPath = path.join(ROOT, 'skills', 'reasoning-verify', 'SKILL.md');
    assert.equal(fs.existsSync(skillPath), true);
    assert.match(fs.readFileSync(skillPath, 'utf8'), /^---\r?\nname: reasoning-verify/m);

    const servicesSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'main', 'services.js'), 'utf8');
    for (const cmd of ['verify', 'bizlogic', 'counter']) {
        assert.ok(servicesSrc.includes(`name: '${cmd}'`), `missing /${cmd}`);
    }
    const keys = SHORTCUT_GROUPS.flatMap(g => g.items.flatMap(i => i.keys));
    assert.ok(keys.includes('/verify'));

    const sourcesDoc = path.join(ROOT, 'docs', 'agent-integration-sources.md');
    if (fs.existsSync(sourcesDoc)) {
        const text = fs.readFileSync(sourcesDoc, 'utf8');
        assert.match(text, /moyunseclab\/Gatyusha/);
        assert.match(text, /AGPL/);
    }

    // Privacy check on public top-level docs (skipped if running inside local app dir without public docs)
    for (const fn of ['README.md', 'DISCLAIMER.md', 'LICENSE']) {
        const p = path.join(ROOT, fn);
        if (fs.existsSync(p)) {
            assert.equal(/N1tols/i.test(fs.readFileSync(p, 'utf8')), false, `${fn} must not leak username N1tols`);
        }
    }
});
