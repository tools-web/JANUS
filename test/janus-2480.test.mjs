import test from 'node:test';
import assert from 'node:assert/strict';

const { KeyPool } = await import('../src/key-pool.js');
const { wrapProviderWithKeyPool } = await import('../src/providers/index.js');
const { extractPreservedMiddleSignals, maskObservations } = await import('../src/context.js');
const { BUILTIN_AGENTS, READ_ONLY_TOOLS } = await import('../src/agents.js');
const { analyzeSessionTrajectory } = await import('../src/trajectory-doctor.js');

test('v2.48.0 KeyPool protects healthy key from concurrent sibling rotation race, honors Retry-After & applies exponential backoff', async () => {
    const keys = [
        'sk-test-alpha-11111111111111111111',
        'sk-test-bravo-22222222222222222222',
        'sk-test-charlie-333333333333333333',
    ];
    let now = 5_000_000;
    const pool = new KeyPool(keys, { now: () => now, defaultCooldownMs: 60_000 });

    // Both sibling sub-agent A and B grab key0 concurrently
    const keyForA = pool.current();
    const keyForB = pool.current();
    assert.equal(keyForA, keys[0]);
    assert.equal(keyForB, keys[0]);

    // Sub-agent B hits 429 first and rotates pool to key1
    const rotB = pool.rotateOnError({ status: 429 }, undefined, keyForB);
    assert.equal(rotB.rotated, true);
    assert.equal(rotB.key, keys[1]);

    // Sub-agent A's delayed 429 for key0 arrives: MUST NOT cool down healthy key1!
    const rotA = pool.rotateOnError({ status: 429 }, undefined, keyForA);
    assert.equal(rotA.rotated, true);
    assert.equal(rotA.key, keys[1], 'must keep healthy key1 active instead of rotating it away');
    const stAfterRace = pool.status();
    assert.equal(stAfterRace[0].cooling, true, 'key0 cooled');
    assert.equal(stAfterRace[1].cooling, false, 'key1 remains healthy and active');
    assert.equal(stAfterRace[1].active, true);

    // Retry-After honoring (e.g., server asks for 95s cooldown)
    const rotRa = pool.rotateOnError({ status: 429, retryAfterMs: 95_000 }, undefined, keys[1]);
    assert.equal(rotRa.cooldownMs, 95_000);
    assert.equal(rotRa.key, keys[2]);

    // Exponential backoff on repeated failures of key2
    const rot1 = pool.rotateOnError({ status: 429 }, undefined, keys[2]);
    assert.equal(rot1.cooldownMs, 60_000);
    now += 61_000;
    const rot2 = pool.rotateOnError({ status: 429 }, undefined, keys[2]);
    assert.equal(rot2.cooldownMs, 120_000, 'second consecutive failure doubles cooldown to 120s');

    // markSuccess increments successes & clears failures
    pool.markSuccess(keys[1]);
    assert.equal(pool.status()[1].successes, 1);
    assert.equal(pool.status()[1].failures, 0);

    // wrapProviderWithKeyPool passes activeKey so concurrent calls never poison healthy sibling key
    const pPool = new KeyPool([keys[0], keys[1]], { now: () => now });
    const seenKeys = [];
    const mockProvider = {
        r: { apiKey: keys[0] },
        async call() {
            const k = this.r.apiKey;
            seenKeys.push(k);
            if (k === keys[0]) {
                const err = new Error('HTTP 429 rate_limit_exceeded');
                err.status = 429;
                throw err;
            }
            return { content: [{ type: 'text', text: 'ok' }], usage: {} };
        },
    };
    wrapProviderWithKeyPool(mockProvider, pPool);
    const out = await mockProvider.call({ messages: [] }, {});
    assert.equal(out.content[0].text, 'ok');
    assert.deepEqual(seenKeys, [keys[0], keys[1]]);
    assert.equal(pPool.status()[1].successes, 1);
});

test('v2.48.0 maskObservations preserves high-signal errors/tracebacks/flags from omitted middle while staying idempotent', () => {
    const filler = 'info: compiling module chunk ok\n'.repeat(180);
    const body = [
        'START LOG\n' + filler.slice(0, 1200),
        'AssertionError: expected 200 to equal 500 at src/orders.js:42',
        'Traceback (most recent call last):',
        '[+] Found secret token: flag{middle_evidence_kept_2480}',
        'Exit code: 1',
        filler,
        'END SUMMARY\n' + filler.slice(0, 600),
    ].join('\n');

    const sigs = extractPreservedMiddleSignals(body);
    assert.match(sigs, /AssertionError: expected 200/);
    assert.match(sigs, /flag\{middle_evidence_kept_2480\}/);

    const messages = [
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: body }] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'echo ok' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok'.repeat(400) }] },
    ];
    const r1 = maskObservations(messages, { keep: 1, thresholdChars: 2048, headChars: 800, tailChars: 400, file: '/tmp/archive.txt' });
    assert.equal(r1.masked, 1);
    assert.ok(r1.savedChars > 3000);
    const maskedText = messages[1].content[0].content;
    assert.match(maskedText, /Preserved key signals from omitted middle/);
    assert.match(maskedText, /AssertionError: expected 200/);
    assert.match(maskedText, /flag\{middle_evidence_kept_2480\}/);

    // Second pass must remain strictly idempotent
    const r2 = maskObservations(messages, { keep: 1, thresholdChars: 2048, headChars: 800, tailChars: 400, file: '/tmp/archive.txt' });
    assert.equal(r2.masked, 0);
});

test('v2.48.0 BUILTIN_AGENTS grant RepoMap to explore/plan/reviewer/tester while preserving read-only parallel safety', () => {
    assert.equal(READ_ONLY_TOOLS.has('RepoMap'), true);
    const byName = new Map(BUILTIN_AGENTS.map(a => [a.name, a]));
    for (const name of ['explore', 'plan', 'reviewer', 'tester']) {
        const def = byName.get(name);
        assert.ok(def?.tools?.includes('RepoMap'), `${name} should include RepoMap`);
    }
    for (const name of ['explore', 'plan']) {
        const def = byName.get(name);
        assert.ok(def.tools.every(t => READ_ONLY_TOOLS.has(t)), `${name} must remain strictly read-only`);
    }
});

test('v2.48.0 trajectory-doctor detects AgentTeam write conflicts, failed tasks, stale locks, slow tools & efficiency stats', () => {
    const now = 10_000_000;
    const report = analyzeSessionTrajectory({
        id: 's-2480',
        title: 'Team Session',
        model: 'deepseek-v4-pro',
        messages: [],
        usage: { input: 5000, cacheRead: 25000, cacheWrite: 0, output: 1200 },
        now,
        team: {
            active: true,
            dag: { fileConflicts: [{ wave: 0, file: 'src/core.js', taskIds: ['T1', 'T2'] }] },
            stats: { failed: 1, total: 3, completed: 0, inProgress: 1 },
            tasks: [
                { id: 'T3', status: 'in_progress', startedAt: now - 35 * 60_000, updatedAt: now - 35 * 60_000 },
            ],
        },
        toolScheduler: {
            dedupedCalls: 4,
            savedTokensEst: 1800,
            slowTools: [{ name: 'Bash', calls: 3, avgMs: 22_500, maxMs: 30_000, totalMs: 67_500 }],
        },
        outputFold: { calls: 2, savedChars: 6000, savedTokensEst: 2000 },
    });

    const codes = new Set(report.prescriptions.map(p => p.code));
    assert.ok(codes.has('TEAM_WRITE_CONFLICT'));
    assert.ok(codes.has('TEAM_FAILED_TASKS'));
    assert.ok(codes.has('TEAM_STALE_LOCK'));
    assert.ok(codes.has('SLOW_TOOL_BOTTLENECK'));
    assert.deepEqual(report.efficiency, {
        dedupedCalls: 4,
        dedupeSavedTokensEst: 1800,
        foldSavedTokensEst: 2000,
    });
});
