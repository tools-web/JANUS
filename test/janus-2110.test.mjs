import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2110-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { RaceCoordinator, isPlaceholderFlag, extractRaceFlags, formatRaceLostNote } = await import('../src/race-coordinator.js');
const { PromptCacheTracker, parseCacheTtlMs, anthropicCacheControl, DEFAULT_CACHE_TTL_MS, ONE_HOUR_CACHE_TTL_MS } = await import('../src/prompt-cache-guard.js');
const { DeadEndBuffer, buildDeadEndKey } = await import('../src/dead-end-memory.js');
const { extractMiddleSignals, spillOutput } = await import('../src/spill.js');
const { AnthropicProvider } = await import('../src/providers/anthropic.js');
const { resolveProfile } = await import('../src/config.js');
const { summaryMessageText } = await import('../src/context.js');
const { makeTaskTool } = await import('../src/tools/agent.js');
const { Agent } = await import('../src/agent.js');
const { LocalHost } = await import('../src/host.js');

const noopUi = new Proxy({}, { get: () => () => {} });

test('2.11.0 RaceCoordinator filters placeholder flags, aborts siblings on first real flag / first_done, and cleans up settled group', () => {
    for (const fake of ['flag{}', 'flag{...}', 'flag{example}', 'flag{test_flag}', 'flag{your_flag_here}', 'flag{xxxx}', 'flag{<secret>}']) {
        assert.equal(isPlaceholderFlag(fake), true, `${fake} must be filtered as placeholder`);
    }
    assert.equal(isPlaceholderFlag('flag{real_sqli_9f8a7b6c}'), false);
    assert.deepEqual(extractRaceFlags('hint: flag{example} real: flag{raced_ok_2110}'), ['flag{raced_ok_2110}']);
    assert.deepEqual(extractRaceFlags('found MYCTF{custom_win_42}', 'MYCTF'), ['MYCTF{custom_win_42}']);

    const rc = new RaceCoordinator();
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const ac3 = new AbortController();
    const wins = [];
    rc.register('web1', { id: 'a1', label: 'SQLi track', model: 'model-a', controller: ac1, startedAt: 1000, onWin: w => wins.push(w) });
    rc.register('web1', { id: 'a2', label: 'SSTI track', model: 'model-b', controller: ac2, startedAt: 1000 });

    // Placeholder flag must NOT abort sibling
    assert.equal(rc.checkText('web1', 'a1', 'template uses flag{your_flag_here}', { now: 1500 }), null);
    assert.equal(ac2.signal.aborted, false);

    // Real flag wins immediately and aborts sibling with reason 'race-won'
    const win = rc.checkText('web1', 'a1', 'uid=0\nflag{real_rce_2110}\n', { now: 3500 });
    assert.ok(win);
    assert.equal(win.id, 'a1');
    assert.equal(win.flag, 'flag{real_rce_2110}');
    assert.equal(win.elapsedMs, 2500);
    assert.equal(win.cancelledSiblings, 1);
    assert.equal(ac1.signal.aborted, false);
    assert.equal(ac2.signal.aborted, true);
    assert.equal(ac2.signal.reason, 'race-won');
    assert.equal(wins.length, 1);

    // Late registrant immediately aborted
    const late = rc.register('web1', { id: 'a3', label: 'late', controller: ac3 });
    assert.equal(late.alreadyWon, true);
    assert.equal(ac3.signal.aborted, true);
    assert.equal(rc.winnerIfLost('web1', 'a2')?.id, 'a1');
    assert.equal(rc.winnerIfLost('web1', 'a1'), null);
    assert.match(formatRaceLostNote(win, 'web1'), /SQLi track \(model-a\).*flag\{real_rce_2110\}/);

    // Once all tracks unregister, same race_group name starts cleanly
    rc.unregister('web1', 'a1');
    rc.unregister('web1', 'a2');
    assert.equal(rc.groups.size, 0);

    // first_done mode cancels sibling upon normal completion without requiring a flag
    const d1 = new AbortController();
    const d2 = new AbortController();
    rc.register('refactor', { id: 'r1', label: 'opt1', controller: d1, winOn: 'first_done', startedAt: 100 });
    rc.register('refactor', { id: 'r2', label: 'opt2', controller: d2, winOn: 'first_done', startedAt: 100 });
    assert.equal(rc.checkText('refactor', 'r1', 'flag{ignored_in_first_done}'), null);
    const dw = rc.noteCompleted('refactor', 'r2', { now: 600 });
    assert.equal(dw?.id, 'r2');
    assert.equal(d1.signal.aborted, true);
    assert.equal(rc.summary().completedWins, 2);
});

test('2.11.0 Agent.runSubagent aborts slow sibling immediately when winning racer tool outputs a real flag (isError: false)', async () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'race-agent-'));
    const infoLogs = [];
    let siblingAbortedMidTool = false;

    const fastTool = {
        name: 'Bash',
        shell: true,
        schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        run: async () => 'ok flag{mid_tool_race_win_2110}',
    };
    const slowTool = {
        name: 'Bash',
        shell: true,
        schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        run: async (_inp, ctx) => new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve('too slow'), 10_000);
            const onAbort = () => {
                clearTimeout(timer);
                siblingAbortedMidTool = true;
                reject(new Error('aborted'));
            };
            if (ctx.signal.aborted) return onAbort();
            ctx.signal.addEventListener('abort', onAbort, { once: true });
        }),
    };

    const makeSub = ({ description }) => {
        const isFast = description.includes('fast');
        let step = 0;
        return new Agent({
            provider: {
                r: { name: 'cloud', type: 'openai', model: isFast ? 'model-fast' : 'model-slow', baseURL: 'https://api.example.com/v1', contextWindow: 128_000 },
                call: async () => {
                    step++;
                    if (step === 1) {
                        if (isFast) await new Promise(r => setTimeout(r, 30));
                        return {
                            content: [{ type: 'tool_use', id: isFast ? 'tf' : 'ts', name: 'Bash', input: { command: isFast ? 'cat /flag' : 'sleep 10' } }],
                            stopReason: 'tool_use',
                            usage: { input: 10, output: 10 },
                        };
                    }
                    return {
                        content: [{ type: 'text', text: isFast ? 'flag{mid_tool_race_win_2110}' : 'done' }],
                        stopReason: 'end_turn',
                        usage: { input: 10, output: 10 },
                    };
                },
            },
            tools: [isFast ? fastTool : slowTool],
            system: 'S',
            cwd,
            ui: noopUi,
            mode: 'yolo',
            isSubagent: true,
        });
    };

    const root = new Agent({
        provider: { r: { name: 'cloud', type: 'openai', model: 'main-m', baseURL: 'https://api.example.com/v1', contextWindow: 128_000 } },
        tools: [],
        system: 'S',
        cwd,
        ui: new Proxy({}, { get: (_t, k) => (k === 'info' ? m => infoLogs.push(m) : () => {}) }),
        mode: 'yolo',
        workDomain: () => 'security',
        makeSubagent: makeSub,
    });

    const taskTool = makeTaskTool([{ name: 'web', label: 'Web', description: 'web' }], 'web');
    const ac = new AbortController();
    const [resFast, resSlow] = await Promise.all([
        taskTool.run(
            { description: 'fast exploit', prompt: 'get flag via sqli', subagent_type: 'web', race_group: 'chal-7', model: 'cloud/model-fast' },
            { runSubagent: req => root.runSubagent(req, ac.signal, { id: 'c-fast', input: {} }) },
        ),
        taskTool.run(
            { description: 'slow exploit', prompt: 'get flag via blind brute', subagent_type: 'web', race_group: 'chal-7', model: 'cloud/model-slow' },
            { runSubagent: req => root.runSubagent(req, ac.signal, { id: 'c-slow', input: {} }) },
        ),
    ]);

    assert.equal(siblingAbortedMidTool, true, 'slow sibling must be aborted mid-tool once fast racer emits a real flag');
    assert.equal(resFast.isError, false);
    assert.match(resFast.content, /flag\{mid_tool_race_win_2110\}/);
    assert.equal(resSlow.isError, false, 'race-cancelled sibling must NOT report isError: true');
    assert.match(resSlow.content, /Race "chal-7" won by fast exploit \(model-fast\)/);
    assert.equal(root.raceReport().completedWins, 1);
    assert.equal(root.raceReport().totalCancelledSiblings, 1);
    assert.ok(infoLogs.some(m => m.includes('chal-7') && m.includes('率先夺旗')));
});

test('2.11.0 PromptCacheTracker diagnoses layered cache break causes including exact tool schema diffs and TTL expiry', () => {
    assert.equal(parseCacheTtlMs('5m'), DEFAULT_CACHE_TTL_MS);
    assert.equal(parseCacheTtlMs('1h'), ONE_HOUR_CACHE_TTL_MS);
    assert.equal(parseCacheTtlMs('invalid'), DEFAULT_CACHE_TTL_MS);

    const tracker = new PromptCacheTracker();
    const baseTools = [
        { name: 'Read', description: 'read file', schema: { type: 'object' } },
        { name: 'Bash', description: 'run cmd', schema: { type: 'object' } },
    ];
    const msgs1 = [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }];

    const p1 = tracker.beforeRequest({ model: 'a/claude', effort: 'medium', systemBase: 'SYS', systemSuffix: 'SUF', tools: baseTools, messages: msgs1, now: 0 });
    assert.deepEqual(p1.changed, []);
    tracker.afterResponse({ input: 500, cacheRead: 10_000, cacheWrite: 200 }, p1, 1000);
    assert.equal(tracker.summary(2000).state, 'warm');

    // Pure append within TTL -> zero prefix mutations
    const msgs2 = [...msgs1, { role: 'assistant', content: [{ type: 'text', text: 'hi' }] }, { role: 'user', content: [{ type: 'text', text: 'next' }] }];
    const p2 = tracker.beforeRequest({ model: 'a/claude', effort: 'medium', systemBase: 'SYS', systemSuffix: 'SUF', tools: baseTools, messages: msgs2, now: 10_000 });
    assert.deepEqual(p2.changed, []);
    assert.equal(tracker.afterResponse({ input: 100, cacheRead: 10_500, cacheWrite: 50 }, p2, 11_000), null);

    // Mutate model + add/remove tool after exceeding 5m TTL -> collapse triggers rich diagnosis
    const nextTools = [
        { name: 'Read', description: 'read file v2', schema: { type: 'object' } },
        { name: 'NewMcpTool', description: 'new', schema: { type: 'object' } },
    ];
    const p3 = tracker.beforeRequest({ model: 'b/claude-opus', effort: 'high', systemBase: 'SYS', systemSuffix: 'SUF2', tools: nextTools, messages: msgs2, clearableCount: 3, now: 400_000 });
    assert.equal(p3.ttlExpired, true);
    assert.equal(p3.shouldIdleMicrocompact, true);
    for (const tag of ['ttl_expired', 'model_changed', 'effort_changed', 'tool_schema_changed', 'dynamic_suffix_changed']) {
        assert.ok(p3.changed.includes(tag), `expected ${tag} in ${p3.changed}`);
    }
    const brk = tracker.afterResponse({ input: 10_600, cacheRead: 0, cacheWrite: 10_600 }, p3, 401_000);
    assert.ok(brk);
    assert.equal(brk.lostTokens, 10_500);
    assert.match(brk.diagnosis, /\+NewMcpTool/);
    assert.match(brk.diagnosis, /-Bash/);
    assert.match(brk.diagnosis, /~Read/);
    assert.equal(tracker.summary(402_000).breakCount, 1);

    // Unchanged prefix but upstream drops cacheRead to 0 -> classified as provider_evicted
    const p4 = tracker.beforeRequest({ model: 'b/claude-opus', effort: 'high', systemBase: 'SYS', systemSuffix: 'SUF2', tools: nextTools, messages: msgs2, now: 410_000 });
    tracker.lastCacheRead = 8000;
    const brk2 = tracker.afterResponse({ input: 8000, cacheRead: 0, cacheWrite: 8000 }, p4, 411_000);
    assert.deepEqual(brk2?.causes, ['provider_evicted']);
});

test('2.11.0 Agent runs zero-LLM idle microcompact when cloud cache TTL expires (and never on local runtime)', async () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'idle-mc-'));
    let summarizerCalled = false;
    const makeHistory = () => {
        const msgs = [];
        for (let i = 0; i < 14; i++) {
            msgs.push({ role: 'user', content: [{ type: 'text', text: `step ${i}` }] });
            msgs.push({ role: 'assistant', content: [{ type: 'tool_use', id: `id_${i}`, name: 'Bash', input: { command: `cmd ${i}` } }] });
            msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `id_${i}`, content: 'A'.repeat(4000) }] });
        }
        return msgs;
    };

    const cloudAgent = new Agent({
        provider: {
            r: { name: 'cloud', type: 'anthropic', model: 'claude-sonnet-4-6', baseURL: 'https://api.anthropic.com', contextWindow: 200_000 },
            call: async () => ({ content: [{ type: 'text', text: 'ok' }], stopReason: 'end_turn', usage: { input: 500, cacheRead: 0, cacheWrite: 500, output: 10 } }),
        },
        tools: [],
        system: 'SYS',
        cwd,
        host: LocalHost ? new LocalHost() : undefined,
        ui: noopUi,
        mode: 'yolo',
        makeEvictSummarizer: () => { summarizerCalled = true; return null; },
    });
    cloudAgent.messages = makeHistory();
    cloudAgent.cacheTracker.lastResponseAt = Date.now() - 10 * 60_000; // expired past 5m TTL
    await cloudAgent.send('continue');
    assert.equal(summarizerCalled, false, 'TTL-expired idle microcompact must be zero-LLM');
    assert.equal(cloudAgent.cacheReport().idleMicrocompacts, 1);
    assert.ok(cloudAgent.cacheReport().idleSavedTokens > 1500);

    const localAgent = new Agent({
        provider: {
            r: { name: 'ollama', type: 'openai', model: 'qwen3', baseURL: 'http://127.0.0.1:11434/v1', contextWindow: 128_000 },
            call: async () => ({ content: [{ type: 'text', text: 'ok' }], stopReason: 'end_turn', usage: { input: 500, output: 10 } }),
        },
        tools: [],
        system: 'SYS',
        cwd,
        ui: noopUi,
        mode: 'yolo',
    });
    localAgent.messages = makeHistory();
    localAgent.cacheTracker.lastResponseAt = Date.now() - 10 * 60_000;
    await localAgent.send('continue');
    assert.equal(localAgent.cacheReport().idleMicrocompacts, 0, 'local runtime skips cloud TTL idle microcompact');
});

test('2.11.0 AnthropicProvider emits optional 1h cache_control TTL from resolveProfile and degrades cleanly on 400', () => {
    assert.deepEqual(anthropicCacheControl('5m'), { type: 'ephemeral' });
    assert.deepEqual(anthropicCacheControl('1h'), { type: 'ephemeral', ttl: '1h' });
    assert.deepEqual(anthropicCacheControl('1h', true), { type: 'ephemeral' });

    const prof = resolveProfile({
        providers: {
            ant: { type: 'anthropic', baseURL: 'https://api.anthropic.com', apiKey: 'sk-test', model: 'claude-sonnet-4-6', promptCacheTtl: '1h' },
        },
    }, 'ant');
    assert.equal(prof.promptCacheTtl, '1h');

    const provider = new AnthropicProvider(prof);
    const req = {
        system: 'SYS',
        systemBase: 'BASE',
        systemSuffix: 'SUF',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [{ name: 'Read', description: 'read', schema: { type: 'object' } }],
    };
    const b1 = provider.body(req, false);
    assert.deepEqual(b1.system[0].cache_control, { type: 'ephemeral', ttl: '1h' });
    assert.deepEqual(b1.tools.at(-1).cache_control, { type: 'ephemeral', ttl: '1h' });
    assert.deepEqual(b1.messages[0].content[0].cache_control, { type: 'ephemeral', ttl: '1h' });

    assert.equal(provider.learnFrom('cache_control.ttl: extra inputs are not permitted', b1), true);
    const b2 = provider.body(req, false);
    assert.deepEqual(b2.system[0].cache_control, { type: 'ephemeral' });
    assert.deepEqual(b2.tools.at(-1).cache_control, { type: 'ephemeral' });
    assert.deepEqual(b2.messages[0].content[0].cache_control, { type: 'ephemeral' });
});

test('2.11.0 DeadEndBuffer respects auth scope tags, emits hint on repeat failure, clears on success, and serializes across compaction', () => {
    const kNoAuth = buildDeadEndKey('Bash', { command: 'curl -i http://10.0.0.5:8080/admin' });
    const kAuth = buildDeadEndKey('Bash', { command: 'curl -i -H "Cookie: session=abc" http://10.0.0.5:8080/admin' });
    assert.equal(kNoAuth.scope, 'GET:no-auth');
    assert.equal(kAuth.scope, 'GET:auth');
    assert.notEqual(kNoAuth.key, kAuth.key, 'unauthenticated 403 must not collide with authenticated request');

    const buf = new DeadEndBuffer({ maxEntries: 10 });
    const first = buf.observe({ toolName: 'Bash', input: { command: 'curl -i http://10.0.0.5:8080/admin' }, text: 'HTTP/1.1 403 Forbidden', isError: false, topic: 'web1' });
    assert.equal(first.recorded, true);
    assert.equal(first.repeatHint, '');

    // Benign grep exit 1 is never recorded as a dead end
    const benign = buf.observe({ toolName: 'Bash', input: { command: 'grep foo bar.txt' }, text: 'Exit code: 1', isError: true });
    assert.equal(benign.recorded, false);

    // Repeating same no-auth probe yields 1-line trailing hint
    const second = buf.observe({ toolName: 'Bash', input: { command: 'curl -i http://10.0.0.5:8080/admin' }, text: 'HTTP/1.1 403 Forbidden', isError: false, topic: 'web1' });
    assert.match(second.repeatHint, /\[Dead-End ×2 \[GET:no-auth\]\]/);
    assert.equal(buf.summary().repeatHits, 1);

    // Compaction round-trip & subagent brief
    const meta = buf.toMeta();
    const restored = new DeadEndBuffer();
    restored.restore(meta);
    assert.equal(restored.summary().count, 1);
    assert.match(restored.formatSubagentBrief({ topic: 'web1' }), /GET:no-auth.*HTTP 403/);
    const rendered = summaryMessageText({ summary: 'S', flags: [], deadEnds: meta, userMessages: [], files: { read: [], modified: [] } });
    assert.match(rendered, /<dead-end-ledger>[\s\S]*GET:no-auth[\s\S]*<\/dead-end-ledger>/);

    // Succeeding later clears the dead-end entry
    const ok = buf.observe({ toolName: 'Bash', input: { command: 'curl -i http://10.0.0.5:8080/admin' }, text: 'HTTP/1.1 200 OK\nwelcome', isError: false });
    assert.equal(ok.recorded, false);
    assert.equal(buf.summary().count, 0);
});

test('2.11.0 spillOutput extracts omitted-middle flags (priority) and error highlights while archiving full text', async () => {
    const noiseLine = 'info: scanning ordinary chunk payload padding line 0123456789abcdef\n';
    const headPad = noiseLine.repeat(220); // > 12KB
    const tailPad = noiseLine.repeat(160); // > 8KB
    const middle = [
        noiseLine.repeat(10),
        'error[E0308]: mismatched types expected u32 found String',
        '[+] Parameter id appears to be injectable (time-based blind)',
        'secret decoded: flag{hidden_in_middle_2110}',
        'custom format: ZCTF{middle_custom_99}',
        noiseLine.repeat(10),
    ].join('\n');
    const full = headPad + middle + tailPad;

    const direct = extractMiddleSignals(middle, { flagFormats: 'ZCTF' });
    assert.match(direct, /flag\{hidden_in_middle_2110\}/);
    assert.match(direct, /ZCTF\{middle_custom_99\}/);
    assert.match(direct, /error\[E0308\]/);
    assert.ok(direct.indexOf('flag{hidden_in_middle_2110}') < direct.indexOf('error[E0308]'), 'flags sort ahead of generic errors');

    const preview = await spillOutput(new LocalHost(), full, 'Bash', 'Use Grep.', { flagFormats: 'ZCTF' });
    assert.ok(preview);
    assert.match(preview, /high-signal lines from omitted middle/);
    assert.match(preview, /flag\{hidden_in_middle_2110\}/);
    assert.match(preview, /ZCTF\{middle_custom_99\}/);
    assert.match(preview, /error\[E0308\]/);
    assert.match(preview, /\[\+\] Parameter id appears to be injectable/);
    assert.ok(preview.length < full.length);
});
