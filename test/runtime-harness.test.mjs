import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'janus-eval-'));
process.env.SOLO_HOME = home;
process.env.SOLO_NO_AUDIT = '1';
test.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
const { Agent } = await import('../src/agent.js');
const { isCheckCommand } = await import('../src/execution-flow.js');
const { PromptCacheTracker } = await import('../src/prompt-cache-guard.js');
const { runtimeReports } = await import('../src/runtime-reports.js');
const { workDomainGuide } = await import('../src/work-modes.js');

function fixture(overrides = {}) {
    return new Agent({
        cwd: mkdtempSync(join(home, 'project-')), system: 'Offline test', mode: 'ask', persistMemory: false,
        ui: new Proxy({}, { get: () => () => {} }),
        provider: { r: { name: 'mock', type: 'openai', model: 'fixture', contextWindow: 128000 } },
        tools: [], workDomain: () => 'coding', ...overrides,
    });
}

test('only direct foreground checks provide evidence', () => {
    for (const cmd of ['npm test', 'pnpm run test:ui', 'yarn lint', 'python -m pytest -q', 'py -3.12 -m unittest',
        'node --test test/foo.mjs', 'go test ./...', 'cargo check', 'dotnet build', 'npx tsc --noEmit'])
        assert.ok(isCheckCommand(cmd), cmd);
    for (const cmd of ['git status', 'echo npm test', 'cat test.js', 'npm test || true', 'npm test; echo ok',
        'npm test &', 'npm run test --if-present', 'pytest --collect-only', 'node --test --help', 'npm run testing', 'cargo test --no-run', 'jest --showConfig'])
        assert.equal(isCheckCommand(cmd), false, cmd);
});

test('the local shell carries actual Node syntax failures and passes into the verification gate', async () => {
    const { LocalHost } = await import('../src/host.js');
    const { makeShellTool } = await import('../src/tools/bash.js');
    const a = fixture();
    const host = new LocalHost(process.platform === 'win32' ? 'powershell' : 'bash');
    const tool = makeShellTool(host, a.cwd, { localUtilities: false });
    const input = { command: 'node --check sample.mjs', timeout: 8000 };
    const signal = AbortSignal.timeout(20000);
    for (const [code, expected] of [['export const x = ;', 'failed'], ['export const x = 1;', 'passed']]) {
        writeFileSync(join(a.cwd, 'sample.mjs'), code);
        a.specOracle.checkFileScope('sample.mjs');
        const result = await tool.run(input, { cwd: a.cwd, signal, ui: a.ui });
        assert.equal(result.exitCode, expected === 'passed' ? 0 : 1);
        const step = a.trackOutcome(tool, input, result, signal);
        assert.equal(step.kind, 'shell_verify');
        assert.equal(a.specReport().checkGate, expected);
    }
});

test('real Agent.runTools distinguishes edits, reviews, dispatches, failures, and fresh checks', async () => {
    let outcome;
    // No shell, persistence or model is involved. Every observed result comes from this script.
    const tools = ['Edit', 'Bash', 'Task'].map(name => ({
        name, readOnly: true, shell: name === 'Bash', schema: { type: 'object', properties: {} }, run: async () => outcome,
    }));
    const a = fixture({ tools });
    const signal = new AbortController().signal;
    let turn = 0;
    async function use(name, input, result = {}) {
        outcome = { content: 'ok', isError: false, ...result };
        await a.runTools([{ id: 'call-' + ++turn, name, input }], signal);
    }
    const edit = () => use('Edit', { file_path: 'src/list.js', old_string: 'a', new_string: 'b' });
    const check = (command, result) => use('Bash', { command }, result);
    await edit();
    await check('git status');
    await check('npm test'); // a success-sounding string without an exit code proves nothing
    await check('echo npm test');
    await use('Task', { subagent_type: 'reviewer', description: 'review', prompt: 'review' });
    await use('Bash', { command: 'npm test', run_in_background: true });
    await check('npm test', { background: true });
    assert.equal(a.editedCode.size, 1);
    assert.equal(a.specReport().oracleTotal, 0);
    assert.equal(a.flowReport().verificationGate, 'unverified');
    a.flow.markComplete();
    assert.notEqual(a.flowReport().phase, 'complete');
    const beforeChecks = a.specReport().provenanceHash;
    await check('npm test', { exitCode: 1, content: 'failing assertion' });
    assert.notEqual(a.specReport().provenanceHash, beforeChecks);
    await check('npm run lint', { exitCode: 0 });
    assert.equal(a.lastVerifyFailure?.command, 'npm test');
    const recent = a.agentOpsSnapshot().specOracle.recentChecks;
    assert.deepEqual(recent.map(c => [c.check, c.passed, c.revision]), [['lint', true, 1], ['test', false, 1]]);
    assert.doesNotMatch(JSON.stringify(recent), /npm|failing assertion/);
    recent[0].passed = false;
    assert.ok(a.specReport().recentChecks[0].passed);
    assert.equal(a.specReport().pendingChecks, 1);
    assert.equal(a.flowReport().verificationGate, 'failed');
    assert.equal(a.editedCode.size, 1);
    await check('npm run test', { exitCode: 0 });
    assert.equal(a.specReport().status, 'verified');
    assert.equal(a.flowReport().verificationGate, 'passed');
    assert.equal(a.lastVerifyFailure, null);
    assert.equal(a.editedCode.size, 0);
    await edit();
    assert.equal(a.specReport().checkGate, 'unverified');
    assert.equal(a.agentOpsSnapshot().specOracle.revision, 2);
    await check('npm test', { exitCode: 0 });
    a.flow.markComplete();
    assert.equal(a.flowReport().phase, 'complete');
    assert.equal(a.specReport().oracleTotal, 4);
    await use('Edit', { file_path: 'README.md', old_string: 'a', new_string: 'b' });
    assert.equal(a.flowReport().verificationGate, 'unverified');
    assert.equal(a.specReport().checkGate, a.flowReport().verificationGate);
});

test('cancellation and middleware exceptions close spans without forging a check result', async () => {
    const started = Promise.withResolvers();
    const tool = {
        name: 'Bash', shell: true, readOnly: true, schema: { type: 'object' },
        run() { started.resolve(); return new Promise(() => {}); },
    };
    const a = fixture({ tools: [tool] });
    const run = id => a.runTools([{ id, name: 'Bash', input: { command: 'npm test' } }], a.abort.signal);
    a.abort = new AbortController();
    const pending = run('interrupted');
    await started.promise;
    assert.equal(a.spanReport().activeSpans, 1);
    a.interrupt({ force: true });
    await pending;
    assert.equal(a.spanReport().activeSpans, 0);
    assert.equal(a.specReport().oracleTotal, 0);
    a.abort = new AbortController();
    a.stopRequested = false;
    a.middleware.runBefore = () => { throw Error('fixture pre-hook'); };
    const result = await run('thrown');
    assert.match(JSON.stringify(result), /fixture pre-hook/);
    assert.equal(a.spanReport().activeSpans, 0);
    assert.equal(a.spanReport().errorSpans, 1);
    assert.equal(a.specReport().oracleTotal, 0);
});

test('project discovery returns actual manager-specific suggestions and never executes them', async () => {
    const a = fixture();
    const put = (name, contents) => writeFileSync(join(a.cwd, name), JSON.stringify(contents));
    put('package.json', { scripts: { test: 'ignored', 'lint:ui': 'ignored', start: 'ignored' } });
    assert.deepEqual(await a.projectCheckHints(), []);
    put('pnpm-lock.yaml', {});
    assert.deepEqual(await a.projectCheckHints(), ['pnpm run test', 'pnpm run lint:ui']);
    put('package-lock.json', {});
    assert.deepEqual(await a.projectCheckHints(), []);
    assert.match(workDomainGuide('coding'), /验收标准/);
});

test('cache diagnosis sees edits in the middle, same-size arguments, nested arrays and rewinds', () => {
    const cache = new PromptCacheTracker();
    const s = 'z'.repeat(5000);
    const messages = [
        { role: 'user', content: [{ type: 'text', text: s + 'A' + s }] },
        { role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: { path: 'a.js' } }] },
        { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'text', text: 'before' }] }] },
    ];
    function check(expected) {
        const p = cache.beforeRequest({ messages });
        assert.equal(p.firstDivergedIndex, expected);
        assert.equal(p.changed.includes('history_rewritten'), expected >= 0);
        assert.ok(!JSON.stringify(p).includes('zzzzz'));
        cache.afterResponse({ cacheRead: 5000 }, p);
    }
    check(-1);
    messages[0].ts = 123;
    check(-1);
    messages[0].content[0].text = s + 'B' + s;
    check(0);
    messages[1].content[0].input.path = 'b.js';
    check(1);
    messages[2].content[0].content[0].text = 'edited';
    check(2);
    messages.push({ role: 'user', content: 'next' });
    check(-1);
    messages.length = 2;
    check(2);
    messages.length = 0;
    check(0);
});

test('cache compares against committed responses and keeps large raw strings out of diagnostics', () => {
    const cache = new PromptCacheTracker();
    const m = { role: 'user', content: 'private-note'.repeat(1024) };
    const request = () => cache.beforeRequest({ messages: [m] });
    const start = request();
    cache.afterResponse({ cacheRead: 5000 }, start);
    const text = m.content;
    m.content = text.slice(0, -1) + '!';
    const aborted = request();
    assert.equal(aborted.firstDivergedIndex, 0);
    m.content = text;
    assert.deepEqual(request().changed, []);
    const digest = hash('sha256', text).slice(0, 12);
    m.content = '\0' + text.length + ':' + digest;
    assert.equal(request().firstDivergedIndex, 0);
    assert.doesNotMatch(JSON.stringify([start, aborted, cache]), /private-note/);
});

test('only an explicit diagnostic request includes command targets', () => {
    const a = fixture();
    const { id } = a.spanTree.startSpan({ name: 'Read', target: 'private-filename.txt' });
    a.spanTree.finishSpan(id);
    assert.ok(!JSON.stringify(a.agentOpsSnapshot()).includes('private-filename.txt'));
    assert.equal(runtimeReports(a).spans.slowest[0].target, 'private-filename.txt');
});

test('a scripted coding turn challenges an unsupported pass claim and requires a matching rerun', async () => {
    const commands = [], observed = [];
    let attempt = 0;
    const edit = { file_path: 'src/list.js', old_string: 'slow()', new_string: 'fast()' };
    const tool = (name, input) => ({ type: 'tool_use', id: 'use_' + attempt, name, input });
    const replies = [
        () => tool('Edit', edit),
        () => tool('Bash', { command: 'npm test' }),
        () => tool('Bash', { command: 'npm run lint' }),
        () => ({ type: 'text', text: '测试已通过。' }),
        () => tool('Bash', { command: 'npm run test' }),
        () => ({ type: 'text', text: '回归检查退出码为 0。' }),
    ];
    const a = fixture({
        provider: {
            r: { name: 'mock', type: 'openai', model: 'offline', contextWindow: 128000 },
            async call({ messages }) {
                observed.push(messages.at(-1));
                const block = replies[attempt++]?.() ?? { type: 'text', text: 'No more fixtures.' };
                return { content: [block], stopReason: block.type === 'tool_use' ? 'tool_use' : 'end_turn',
                    usage: { input: 160, output: 32 } };
            },
        },
        tools: ['Edit', 'Bash'].map(name => ({
            name, readOnly: true, shell: name === 'Bash', schema: { type: 'object', properties: {} },
            async run({ command }) {
                if (!command) return { content: 'Saved' };
                commands.push(command);
                return command === 'npm test' ? { content: 'List regression', exitCode: 1 }
                    : { content: 'ok', exitCode: 0 };
            },
        })),
    });
    await a.send('优化列表并验证。');
    assert.equal(observed[4]?.kind, 'nudge');
    assert.match(observed[4].content[0].text, /npm test/);
    assert.deepEqual(commands, ['npm test', 'npm run lint', 'npm run test']);
    assert.equal(attempt, replies.length);
    assert.equal(a.flowReport().verificationGate, 'passed');
    assert.equal(a.flowReport().phase, 'complete');
    assert.equal(a.spanReport().activeSpans, 0);
});

test('pending failures survive log rotation and a new contract starts without previous evidence', () => {
    const spec = fixture().specOracle;
    spec.checkFileScope('a.js');
    for (let i = 0; i < 25; i++) spec.recordOracleRun({ command: 'npm run test:' + i });
    for (let i = 1; i < 25; i++) spec.recordOracleRun({ command: 'npm run test:' + i, passed: true });
    assert.equal(spec.summary().pendingChecks, 1);
    assert.equal(spec.summary().recentChecks.length, 4);
    assert.equal(spec.lastFailure.command, 'npm run test:0');
    assert.equal(spec.checkGate, 'failed');
    spec.setSpec({ objective: 'change b.js' });
    assert.equal(spec.summary().pendingChecks, 0);
    assert.equal(spec.checkGate, 'none');
});

test('live gauges refresh on completion, edits and schema replacement without sharing mutable records', () => {
    const tool = { name: 'mcp__notes__list', schema: { type: 'object' } };
    const a = fixture({ tools: [tool] });
    const spans = a.spanTree;
    for (const n of [20, 5, 30, 1]) spans.finishSpan(spans.startSpan({ now: 0 }).id, { now: n });
    const first = a.spanReport();
    assert.deepEqual([first.p50Ms, first.p95Ms], [5, 20]);
    first.slowest[0].durationMs = -1;
    const { id } = spans.startSpan({ now: 0 });
    assert.equal(a.spanReport().slowest[0].durationMs, 30);
    assert.equal(a.spanReport().activeSpans, 1);
    spans.finishSpan(id, { now: 50, status: 'error' });
    assert.equal(a.spanReport().errorSpans, 1);
    const live = () => a.agentOpsSnapshot().toolSurface;
    const pct = live().schemaPct;
    assert.equal(live().unusedMcpCount, 1);
    a.messages.push({ role: 'assistant', content: [{ type: 'tool_use', name: tool.name }] });
    assert.equal(live().unusedMcpCount, 0);
    a.messages.length = 0;
    tool.schema = { description: 'field'.repeat(2000) };
    assert.ok(live().schemaPct > pct);
    tool.schema.description = '';
    a.toolDefs();
    assert.equal(live().schemaPct, a.toolSurfaceReport().schemaPct);
    assert.equal(live().unusedMcpCount, 1);
});

test('a check that began before a new edit cannot certify the newer revision', async () => {
    const signal = AbortSignal.timeout(5000);
    const shell = { name: 'Bash', shell: true, readOnly: true, schema: { type: 'object', properties: {} },
        async run() {
            edit();
            return { content: 'old copy passed', exitCode: 0 };
        } };
    const a = fixture({ tools: [shell] });
    const edit = () => a.trackOutcome({ name: 'Edit' }, { file_path: 'list.js' }, { content: 'saved' }, signal);
    edit();
    const input = { command: 'npm test' };
    await a.runTools([{ id: 'old-result', name: 'Bash', input }], signal);
    assert.equal(a.specReport().checkGate, 'unverified');
    assert.equal(a.editedCode.size, 1);
    assert.equal(a.specReport().oraclePassed, 0);
    a.trackOutcome(shell, input, { content: 'new copy passed', exitCode: 0 }, signal);
    assert.equal(a.specReport().checkGate, 'passed');
});

test('a lint success cannot support a test claim, even in a mixed Chinese summary', async () => {
    const history = [], commands = [];
    const calls = [
        ['Edit', { file_path: 'view.js', old_string: 'x', new_string: 'y' }],
        ['Bash', { command: 'npm run lint' }], '测试已通过。构建未运行。',
        ['Bash', { command: 'npm test' }], '测试已通过。构建未运行。',
    ];
    const a = fixture({
        provider: { r: { name: 'mock', type: 'openai', model: 'offline', contextWindow: 128000 },
            async call({ messages }) {
                history.push(messages.at(-1));
                const next = calls.shift();
                assert.ok(next);
                const block = typeof next === 'string' ? { type: 'text', text: next }
                    : { type: 'tool_use', name: next[0], input: next[1], id: 'run_' + history.length };
                return { content: [block], stopReason: block.type === 'text' ? 'end_turn' : 'tool_use', usage: { input: 40, output: 8 } };
            } },
        tools: ['Edit', 'Bash'].map(name => ({ name, shell: name === 'Bash', readOnly: true, schema: { type: 'object', properties: {} },
            async run({ command }) {
                if (command) commands.push(command);
                return { content: 'done', exitCode: 0 };
            } })),
    });
    await a.send('调整列表并检查。');
    assert.deepEqual(commands, ['npm run lint', 'npm test']);
    assert.equal(history[3].kind, 'nudge');
    assert.match(history[3].content[0].text, /test/);
    assert.equal(history.length, 5);
});

test('verification categories outlive the display window but expire on edits and new specs', () => {
    const spec = fixture().specOracle;
    const missing = text => spec.missingChecks(text);
    const pass = (check, command) => spec.recordOracleRun({ command, check, passed: true });
    assert.deepEqual(missing('Build passed, tests failed. 仅有示例 `测试通过`。'), ['build']);
    assert.deepEqual(missing('Tests passed. Type checks passed. lint passed.'), ['test', 'types', 'lint']);
    assert.deepEqual(missing('如果测试通过即可提交。没有验证通过的证据。```\nBuild passed\n```'), []);
    pass('test', 'npm test');
    spec.recordOracleRun({ check: 'test', command: 'npm run test:ui' });
    assert.deepEqual(missing('Tests passed.'), ['test']);
    pass('test', 'npm test:ui');
    for (let i = 0; i < 25; i++) pass('lint', 'npm run lint');
    assert.deepEqual(missing('测试全部通过，构建已通过。'), ['build']);
    const epoch = spec.checkEpoch;
    spec.checkFileScope('view.js');
    assert.deepEqual(missing('测试通过，lint 通过'), ['test','lint']);
    pass('build', 'npm run build');
    spec.recordOracleRun({ epoch, command: 'npm test', passed: false });
    assert.equal(spec.checkGate, 'passed');
    assert.equal(spec.lastFailure, null);
    const old = spec.checkEpoch;
    spec.setSpec({ objective: 'New workspace' });
    spec.recordOracleRun({ epoch: old, command: 'npm run build', check: 'build', passed: true });
    assert.equal(spec.checkGate, 'none');
    assert.deepEqual(missing('Build passed'), ['build']);
});

test('shared edits invalidate the parent and concurrent checks, without crediting a sibling for files it never touched', async () => {
    const edit = (agent, file, failed = false) =>
        agent.trackOutcome({ name: 'Edit' }, { file_path: file }, { isError: failed, content: 'fixture' }, signal);
    const signal = AbortSignal.timeout(8000);
    const shell = { name: 'Bash', shell: true, readOnly: true, schema: { type: 'object', properties: {} },
        run: async () => ({ content: 'ok', exitCode: 0 }) };
    const parent = fixture({ tools: [shell] });
    const child = fixture({ cwd: parent.cwd });
    child.parent = parent;
    const check = (agent, id) => agent.runTools([{ id, name: 'Bash', input: { command: 'npm test' } }], signal);
    await check(parent, 'before');
    parent.flow.markComplete();
    edit(child, 'skipped.js', true);
    assert.equal(parent.specReport().checkGate, 'passed');
    edit(child, 'src/view.js');
    assert.equal(parent.specReport().checkGate, 'unverified');
    assert.equal(parent.flowReport().verificationGate, 'unverified');
    assert.notEqual(parent.flowReport().phase, 'complete');
    assert.equal(parent.flowReport().totalSteps, 1, 'shared edit cannot count as another local tool call');
    assert.deepEqual([...parent.editedCode], ['src/view.js']);
    const verifier = fixture({ cwd: parent.cwd, tools: [{ ...shell, run: async () => {
        edit(child, 'src/table.js');
        return { content: 'ok', exitCode: 0 };
    } }] });
    verifier.parent = parent;
    await check(verifier, 'concurrent');
    assert.equal(verifier.specReport().staleChecks, 1);
    assert.equal(verifier.specReport().checkGate, 'unverified');
    assert.equal(verifier.flowReport().verificationGate, 'unverified');
    assert.equal(verifier.specReport().oraclePassed, 0);
    assert.deepEqual([...verifier.specOracle.touchedFiles], []);
    await check(parent, 'after');
    assert.equal(parent.flowReport().verificationGate, 'passed');
    assert.equal(parent.editedCode.size, 0);
    const separate = fixture();
    separate.parent = parent;
    edit(separate, 'src/other.js');
    assert.equal(parent.specReport().checkGate, 'passed');
});

test('compound conclusions require each claimed kind, including Chinese lists and item counts', () => {
    const spec = fixture().specOracle;
    const claims = text => spec.missingChecks(text);
    assert.deepEqual(claims('Tests and build both passed. Type checks, lint and tests passed.'), ['test', 'build', 'types', 'lint']);
    assert.deepEqual(claims('构建、类型检查和测试均已通过。'), ['build', 'types', 'test']);
    assert.deepEqual(claims('8 项测试全部通过，构建未运行。'), ['test']);
    assert.deepEqual(claims('若构建和测试都通过，就提交。If tests and build pass, ship.'), []);
    assert.deepEqual(claims('没有测试通过的记录。构建成功，lint 未执行。'), ['build']);
    assert.deepEqual(claims('跳过了构建，但测试已通过。'), ['test']);
    assert.deepEqual(claims('Do not say "tests passed". 不能说测试通过。'), []);
});

test('a peer edit after verification expires its evidence without copying file ownership', async () => {
    const root = fixture(), signal = AbortSignal.timeout(3000);
    const shell = { name: 'Bash', shell: true, readOnly: true, schema: { type: 'object', properties: {} },
        run: async () => ({ exitCode: 0, content: 'ok' }) };
    const reader = fixture({ cwd: root.cwd, tools: [shell] }), writer = fixture({ cwd: root.cwd });
    reader.parent = writer.parent = root;
    const verify = id => reader.runTools([{ id, name: 'Bash', input: { command: 'npm test' } }], signal);
    await verify('initial');
    writer.trackOutcome({ name: 'Edit' }, { file_path: 'component.js' }, { content: 'ok' }, signal);
    assert.equal(reader.flowReport().verificationGate, 'unverified');
    assert.deepEqual(reader.specOracle.passedChecks, []);
    assert.equal(reader.specReport().revision, 1);
    assert.equal(reader.specOracle.touchedFiles.size, 0);
    assert.equal(writer.specReport().revision, 1);
    assert.equal(root.specReport().revision, 1);
    await verify('recheck');
    assert.deepEqual(reader.specOracle.passedChecks, ['test']);
    assert.equal(root.specOracle.checkGate, 'unverified');
});

test('Studio receives only measured turn deltas on request and no raw usage history on live updates', () => {
    const a = fixture();
    const recent = () => runtimeReports(a).budget.recentTokens;
    assert.deepEqual(recent(), []);
    for (let i = 1; i <= 26; i++) a.budgetGovernor.observeUsage({
        activeContextTokens: i * 30, turnInput: i, turnOutput: 30, turnCacheRead: 8,
    });
    const values = recent();
    assert.deepEqual(values, Array.from({ length: 20 }, (_, i) => i + 37));
    values.pop();
    assert.equal(recent().length, 20);
    assert.equal(Object.hasOwn(a.agentOpsSnapshot().budget, 'recentTokens'), false);
});

test('trajectory replay waits for successful results on the current revision, including archived calls', async () => {
    const { analyzeSessionTrajectory } = await import('../src/trajectory-doctor.js');
    const use = (id, name, input) => ({ role: 'assistant', content: [{ type: 'tool_use', id, name, input }] });
    const done = (id, extra) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done', ...extra }] });
    const run = (command, id = 't', extra) => use(id, 'Bash', { command, ...extra });
    const edit = use('e', 'Edit', { file_path: 'lib/pane.js' });
    const check = run('npm test');
    const replay = (...messages) => analyzeSessionTrajectory({ archived: [edit], messages: [done('e'), ...messages] }).tools.unverifiedEdits;
    const owed = ['lib/pane.js'];
    assert.deepEqual(replay(check), owed);
    for (const props of [{ is_error: true }, { exitCode: 1 }, { content: 'Exit code 1' }, { pending: true }, { background: true }])
        assert.deepEqual(replay(check, done('t', props)), owed);
    for (const attempt of [run('echo npm test'), run('npm test --if-present'), run('npm test', 't', { run_in_background: true }),
        use('t', 'Task', { subagent_type: 'reviewer' })])
        assert.deepEqual(replay(attempt, done('t')), owed);
    const failure = done('t', { is_error: true });
    assert.deepEqual(replay(check, failure, run('npm run lint', 'l'), done('l')), owed);
    assert.deepEqual(replay(check, failure, run('npm run test', 't2'), done('t2')), []);
    assert.deepEqual(replay(check, use('m', 'MultiEdit', { file_path: 'lib/index.ts' }), done('m'), done('t')),
        [...owed, 'lib/index.ts']);
    assert.deepEqual(replay(check, done('t')), []);
    assert.deepEqual(analyzeSessionTrajectory({ messages: [edit, done('e', { is_error: true })] }).tools.unverifiedEdits, []);
});

test('warm cache diagnostics match fresh serialization across structural, metadata, and nested edits', () => {
    const tracker = new PromptCacheTracker();
    let dynamic = 0;
    const body = { a: ['x', { text: 'private-payload', size: 2 }], b: 'foo' };
    const messages = [
        { role: 'user', content: 'a' },
        { role: 'assistant', content: [{ type: 'tool_use', name: 'Write', input: body }] },
        { role: 'user', content: [{ toJSON: () => ({ dynamic }) }] },
        { role: 'user', content: [{ type: 'tool_result', content: Array.from({ length: 200 }, (_, i) => i) }] },
    ];
    const measure = (index = -1) => {
        const pending = tracker.beforeRequest({ messages });
        assert.equal(pending.firstDivergedIndex, index);
        assert.deepEqual(pending.snap.msgHashes, new PromptCacheTracker().beforeRequest({ messages }).snap.msgHashes);
        assert.doesNotMatch(JSON.stringify([tracker, pending]), /private-payload/);
        tracker.afterResponse({ cacheRead: 2048 }, pending);
    };
    measure();
    messages[0].content = ['a']; measure(0);
    messages[0].role = 'assistant'; measure(0);
    messages[0].kind = 'team'; measure(0);
    const saved = body.a;
    delete body.a; body.a = saved; measure(1);
    body.a = { 0: 'x', 1: saved[1] }; measure(1);
    body.a = [saved, []]; measure(1);
    body.a = [[...saved, []]]; measure(1);
    saved[1].size++; measure(1);
    dynamic++; measure(2);
    messages[3].content[0].content[156] = -1; measure(3);
    messages[0] = structuredClone(messages[0]); measure();
});

test('CLI and desktop goal commands agree on quoted checks, limits and an empty command', async () => {
    const { parseGoalArgs, newGoal } = await import('../src/goal.js');
    const { parseGoalArg } = await import('../desktop/renderer/src/goal.js');
    assert.equal(parseGoalArg('').action, 'dialog');
    assert.equal(parseGoalArgs('').action, 'show');
    for (const cmd of ['clear', '结束', 'cancel', 'done']) {
        assert.equal(parseGoalArg(cmd).action, 'clear');
        assert.equal(parseGoalArgs(cmd).action, 'clear');
    }
    for (const args of ['测试通过 --max 5 --check "npm test"', "构建 --check='npm run build' --max=2", '用例', '--check "npm test"']) {
        const { action, ...opts } = parseGoalArgs(args);
        assert.equal(action, 'set');
        assert.deepEqual(parseGoalArg(args).goal, opts);
        assert.equal(newGoal(opts.text, opts).maxRounds, opts.maxRounds ?? 0);
    }
});

test('goal checks run once, preserve output, reject expired passes and never settle a replacement', async () => {
    const { newGoal, runGoalCheck } = await import('../src/goal.js');
    const signal = new AbortController().signal;
    const ok = { all: Buffer.from('all passed\n'), code: 0 };
    const failed = await runGoalCheck({ run: async () => ({ ...ok, timedOut: true }) }, home, 'npm test', signal);
    assert.equal(failed.met, false);
    assert.equal(failed.output, 'all passed');
    for (const cause of ['none', 'edited', 'replaced', 'stopped']) {
        let done, runs = 0;
        const a = fixture({ host: { run: () => { runs++; return new Promise(resolve => { done = resolve; }); } } });
        const goal = newGoal('all checks pass', { check: 'npm test' });
        a.setGoal(goal);
        const first = a.pursueGoal(signal), second = a.pursueGoal(signal);
        assert.equal(runs, 1);
        if (cause === 'edited') a.specOracle.checkFileScope('list.js');
        if (cause === 'replaced') a.setGoal(newGoal('second goal'));
        if (cause === 'stopped') a.stopRequested = true;
        done(ok);
        await Promise.all([first, second]);
        assert.equal(a.goal.status, cause === 'none' ? 'met' : cause === 'edited' ? 'stale' : 'active');
        assert.equal(a.goal.rounds, 0);
        assert.equal(a.messages.length, 0);
        if (cause === 'edited') assert.equal(a.goal.last?.ok, false);
        if (cause === 'replaced' || cause === 'stopped') assert.equal(goal.last, undefined);
    }
});

test('an independent goal decision remains tool-free and cannot certify a concurrent edit', async () => {
    const { newGoal, parseVerdict } = await import('../src/goal.js');
    assert.equal(parseVerdict('maybe {"met":true}'), undefined);
    const a = fixture();
    let calls = 0;
    a.provider.call = async request => {
        calls++;
        assert.deepEqual(request.tools, []);
        assert.ok(request.noServerTools);
        a.specOracle.checkFileScope('list.js');
        return { usage: { input: 20, output: 5, cacheRead: 0, cacheWrite: 0 }, stopReason: 'end_turn',
            content: [{ type: 'text', text: '{"met":true,"reason":"checked"}' }] };
    };
    a.setGoal(newGoal('verify the list'));
    await a.pursueGoal(new AbortController().signal);
    assert.equal(calls, 1);
    assert.equal(a.goal.status, 'stale');
    assert.equal(a.usage.output, 5);
});

test('the live goal loop still continues on failure, settles at the round limit and honors background work', async () => {
    const { newGoal } = await import('../src/goal.js');
    const signal = new AbortController().signal;
    let checks = 0;
    const a = fixture({ host: { run: async () => ({ all: Buffer.from('pending verification'), code: ++checks <= 2 ? 1 : 0 }) } });
    a.onBackgroundDone = () => {};
    a.hasPendingBackgroundWork = () => true;
    a.loop = async () => 'done';
    const start = () => a.setGoal(newGoal('run the suite', { check: 'npm test', maxRounds: 1 }));
    start();
    await a.pursueGoal(signal);
    assert.equal(checks, 0);
    a.hasPendingBackgroundWork = () => false;
    await a.pursueGoal(signal);
    assert.equal(checks, 2);
    assert.equal(a.goal.status, 'exhausted');
    assert.equal(a.goal.rounds, 1);
    assert.equal(a.messages.at(-1).kind, 'goal');
    assert.match(a.messages.at(-1).content[0].text, /pending verification/);
    start();
    await a.pursueGoal(signal);
    assert.equal(a.goal.status, 'met');
    assert.equal(a.goal.rounds, 0);
});
