import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SubagentSlots } from '../src/subagent-slots.js';

const home = mkdtempSync(join(tmpdir(), 'janus-board-'));
process.env.SOLO_HOME = home;
process.env.SOLO_NO_AUDIT = '1';
test.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
const { Agent } = await import('../src/agent.js');
const { AgentTeam, listTeamTemplates, saveTeamTemplate } = await import('../src/agent-team.js');
const { TrajectoryStore, analyzeTrajectory, diagnoseDeepSeekCache } = await import('../src/deepseek-harness.js');
const board = () => new AgentTeam('offline', { persist: false });
const task = (id, blockedBy = [], files = []) => ({ id, title: 'Build ' + id, blockedBy, files });

test('batch creation publishes once, rolls back invalid imports and preserves previous disk state', () => {
    const team = new AgentTeam('durable');
    const events = [];
    team.subscribe((ev, snap) => events.push([ev.type, snap.stats.total]));
    const initial = team.createTeam({ tasks: [task('T9', ['T10']), { title: 'First' }] });
    assert.deepEqual(initial.readyTaskIds, ['T10']);
    const raw = readFileSync(team.filePath);
    for (const tasks of [[task('a'), task('a')], [task('a', ['b']), task('b', ['a'])], [task('a'), {}]]) {
        assert.throws(() => team.createTeam({ tasks }));
        assert.deepEqual(team.snapshot(), initial);
        assert.deepEqual(readFileSync(team.filePath), raw);
    }
    assert.deepEqual(AgentTeam.load('durable').snapshot(), initial);
    team.filePath = home; // Renaming a file onto a directory must fail.
    assert.throws(() => team.createTeam({ tasks: [task('other')] }));
    assert.deepEqual(team.snapshot(), initial);
    assert.deepEqual(events, [['team.created', 2]]);
    assert.equal(readdirSync(home).some(name => name.endsWith('.tmp')), false);
});

test('12k nodes and a second ready path use iterative depth, unknown dependencies remain blocked', () => {
    const team = board();
    const chain = Array.from({ length: 12000 }, (_, i) => task('N' + i, i ? ['N' + (i - 1)] : []));
    const snap = team.createTeam({ tasks: [task('Docs'), ...chain, task('Later', ['missing'])] });
    assert.equal(snap.dag.criticalPathDepth, chain.length);
    assert.equal(snap.dag.criticalPathIds.length, chain.length);
    assert.deepEqual(snap.readyTaskIds, ['N0', 'Docs']);
    assert.deepEqual(snap.tasks.at(-1).unmetDeps, ['missing']);
    assert.deepEqual(team.completeTask('N0').newlyUnblocked.map(t => t.id), ['N1']);
    assert.deepEqual(team.completeTask('N0').newlyUnblocked, []);
});

test('live batches detect paths across topology waves and exclude in-progress writes even on local', () => {
    const team = board();
    team.createTeam({ tasks: [task('A', [], ['UI/Index.js']), task('B'),
        task('C', ['B'], ['./ui/lib/../index.js']), task('D', [], ['ui\\index.js']), task('E')] });
    team.completeTask('B');
    const cloud = team.buildWaveDispatchPrompt();
    assert.deepEqual(cloud.dispatchIds, ['A', 'E']);
    assert.deepEqual(cloud.deferredIds, ['C', 'D']);
    assert.doesNotMatch(cloud.prompt, /Build [CD]/);
    assert.equal(team.summary().dispatchable, 2);
    assert.equal(team.summary(true).dispatchable, 4);
    team.claimTask('A', 'builder-a');
    assert.throws(() => team.claimTask('C', 'builder-b'), { code: 'FILE_BUSY' });
    assert.deepEqual(team.buildWaveDispatchPrompt({ isLocal: true }).dispatchIds, ['E']);
    team.completeTask('E');
    assert.equal(team.buildWaveDispatchPrompt(), null);
    assert.equal(team.summary().dispatchable, 0);
    team.completeTask('A');
    assert.equal(team.summary(true).dispatchable, 2);
});

test('dashboard counts all unread messages and invalidates counts on receipts', () => {
    const team = board();
    team.createTeam();
    for (let i = 0; i < 125; i++) team.sendMessage({ from: 'tester', content: 'result ' + i });
    assert.equal(team.summary().unreadForCaptain, 125);
    team.readMailbox('captain', { limit: 40, markAsRead: true });
    assert.equal(team.summary().unreadForCaptain, 85);
});

test('a single permit wakes one eligible waiter and cancellation leaves no queue residue', async () => {
    const slots = new SubagentSlots();
    const signal = new AbortController().signal;
    const local = slots.acquire(true, signal, 2);
    const cloud = slots.acquire(false, signal, 2);
    const nextLocal = slots.acquire(true, signal, 2);
    const ctl = new AbortController();
    const cancelled = slots.acquire(false, ctl.signal, 2);
    const nextCloud = slots.acquire(false, signal, 2);
    ctl.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
    cloud();
    cloud();
    const release = await nextCloud;
    assert.equal(slots.local.size, 1);
    assert.equal(slots.running, 2);
    local();
    (await nextLocal)();
    release();
    assert.equal(slots.running + slots.cloud.size + slots.local.size, 0);
});

function captain(run, tools = []) {
    const options = { cwd: home, system: 'Offline', tools, persistMemory: false, workDomain: () => 'coding',
        ui: new Proxy({}, { get: () => () => {} }),
        provider: { r: { name: 'fixture', model: 'fixture', contextWindow: 128000 } } };
    return new Agent({ ...options, maxParallelAgents: 1, makeSubagent: request => {
        const child = new Agent({ ...options, isSubagent: true });
        child.loop = async signal => {
            const text = await run(request, child.messages[0].content[0].text, signal, child);
            child.messages.push({ role: 'assistant', content: [{ type: 'text', text }] });
            return 'done';
        };
        return child;
    } });
}

function launch(agent, id, options = {}, ctl = new AbortController()) {
    return agent.runSubagent({ prompt: 'Check UI', description: 'Review', teamTaskId: id, ...options },
        ctl.signal, { id: 'call-' + id, input: {} });
}

test('exact roster binding, context isolation, duplicate claims and late results after reassignment', async () => {
    const { promise, resolve } = Promise.withResolvers();
    const calls = [];
    const parent = captain((request, prompt) => { calls.push({ request, prompt }); return promise; });
    const tm = parent.team;
    tm.createTeam({ tasks: [{ ...task('UI'), role: 'builder-b', agentType: 'worker' }, task('UNRELATED')] });
    tm.setMemberStatus('builder-b', { model: 'fixture-b', effort: 'high' });
    await assert.rejects(launch(parent, 'UI', { expectedVersion: 7 }), { code: 'CAS_CONFLICT' });
    assert.equal(calls.length, 0);
    const result = launch(parent, 'UI', { forkContext: true, expectedVersion: 1 });
    assert.equal(tm.getTask('UI').owner, 'builder-b');
    assert.equal(calls[0].request.model, 'fixture-b');
    assert.equal(calls[0].request.effort, 'high');
    assert.match(calls[0].prompt, /Build UI/);
    assert.doesNotMatch(calls[0].prompt, /UNRELATED/);
    await assert.rejects(launch(parent, 'UI'), { code: 'TASK_NOT_CLAIMABLE' });
    assert.deepEqual(tm.reapStaleInProgress(1000, Date.now() + 120000), []);
    tm.retryTask('UI');
    tm.claimTask('UI', 'architect');
    const current = { ...tm.getTask('UI') };
    resolve('old result');
    assert.match((await result).text, /未写回旧结果/);
    assert.deepEqual(tm.getTask('UI'), current);
    assert.equal(calls.length, 1);
});

test('old failures do not mutate recreated IDs, stopped and superseded waiters never call the model', async () => {
    const gate = Promise.withResolvers();
    let calls = 0;
    const parent = captain(() => { calls++; return gate.promise; });
    const tm = parent.team;
    tm.createTeam({ tasks: [task('A'), task('B'), task('C')] });
    const running = launch(parent, 'A');
    const ctl = new AbortController();
    const stopped = launch(parent, 'B', {}, ctl);
    const outdated = launch(parent, 'C');
    ctl.abort();
    await assert.rejects(stopped, /aborted/);
    assert.equal(tm.getTask('B').status, 'pending');
    tm.updateTask('C', { title: 'Revised' });
    tm.deleteTask('A');
    tm.addTask(task('A'));
    tm.claimTask('A', 'builder-a');
    gate.reject(new Error('fixture error'));
    for (const reply of await Promise.all([running, outdated])) {
        assert.equal(reply.status, 'stopped');
        assert.match(reply.text, /未写回旧结果/);
    }
    assert.equal(calls, 1);
    assert.equal(tm.getTask('A').status, 'in_progress');
    assert.equal(tm.getTask('C').status, 'pending');
    assert.equal(parent.subRunning, 0);
});

test('interactive refinement preserves assignment and routes completion to the review gate exactly once', async () => {
    const parent = captain(() => 'UI inspected');
    const tm = parent.team;
    tm.createTeam({ tasks: [task('A'), task('B', ['A'])] });
    const initial = await launch(parent, 'A', { interactiveRefine: true, teamRequireReview: true });
    assert.equal(initial.status, 'awaiting_user');
    const reply = await parent.chatWithSubagent(initial.agentId, 'Proceed');
    await reply.done;
    assert.equal(tm.getTask('A').status, 'review');
    assert.equal(tm.getReadyTasks().length, 0);
    assert.equal(tm.readMailbox('reviewer').length, 1);
    assert.deepEqual(tm.completeTask('A').newlyUnblocked.map(t => t.id), ['B']);
    assert.equal(tm.completeTask('A').newlyUnblocked.length, 0);
    assert.equal(tm.state.members.find(m => m.id === 'builder-a').completedCount, 1);
});

test('child completion uses recorded checks, including failed reruns, stale passes and missing reports', async () => {
    for (const scenario of ['failed', 'outdated', 'empty', 'repaired', 'code']) {
        const parent = captain((_request, _prompt, _signal, child) => {
            if (scenario === 'empty') return '';
            const spec = child.specOracle;
            const check = (command, passed) => spec.recordOracleRun({ command, passed });
            spec.checkFileScope('src/item.js');
            child.editedCode.add('src/item.js');
            if (scenario !== 'code') {
                check('npm test', scenario === 'outdated');
                check('npm run lint', true);
            }
            if (scenario === 'repaired') check('npm test', true);
            if (scenario === 'outdated') spec.checkFileScope('src/item.js');
            return 'Reported success';
        });
        const tm = parent.team;
        tm.createTeam({ tasks: [task('A'), task('B', ['A'])] });
        await launch(parent, 'A');
        const item = tm.getTask('A');
        assert.equal(item.status, scenario === 'repaired' ? 'completed' : 'review');
        assert.equal(tm.summary().ready, scenario === 'repaired' ? 1 : 0);
        assert.ok(item.verification);
        if (scenario !== 'empty') assert.deepEqual(item.deliverables, ['src/item.js']);
        if (scenario === 'failed') assert.match(item.resultSummary, /检查失败/);
    }
});

test('trajectory paging is newest first only on request, anchored and independent of the stats cache', () => {
    const store = new TrajectoryStore('timeline', { persist: false });
    for (let i = 0; i < 350; i++) store.append({ type: 'tool.end', status: i % 10 ? 'ok' : 'error', actor: 'A' });
    const filter = { newestFirst: true, limit: 160 };
    const page = store.query(filter);
    page.stats.actors.push('external');
    assert.deepEqual(store.stats().actors, ['A']);
    assert.equal(store.query().items[0].seq, 1);
    assert.equal(page.items[0].seq, 350);
    store.append({ type: 'llm.response', actor: 'B', status: 'error', summary: '缺少返回内容' });
    const prior = offset => store.query({ ...filter, offset, throughSeq: page.throughSeq });
    assert.equal(prior(160).items[0].seq, 190);
    assert.equal(prior(320).items.at(-1).seq, 1);
    assert.equal(prior(480).items.length, 0);
    assert.equal(store.query({ status: 'error' }).total, 36);
    assert.equal(store.query({ type: 'TOOL', status: 'error' }).total, 35);
    assert.equal(store.query({ search: '返回' }).items[0].seq, 351);
    assert.deepEqual(store.stats().actors, ['A', 'B']);
});

test('JSONL preload reads the recent UTF-8 window, preserves seq and recovers after an interrupted append', () => {
    const log = new TrajectoryStore('recovery');
    log.append({ type: 'test' });
    const summary = '中文轨迹🚀'.repeat(24);
    const lines = Array.from({ length: 3070 }, (_, i) => JSON.stringify({ seq: i + 1, type: 'tool.end', summary }));
    lines.splice(-8, 0, '', '{bad');
    writeFileSync(log.filePath, lines.join('\r\n') + '\r\n{"seq":', 'utf8');
    const loaded = new TrajectoryStore('recovery');
    assert.equal(loaded.events.length, 1200);
    assert.ok(loaded.events.every((e, i) => e.seq === i + 1871 && e.summary === summary));
    assert.equal(loaded.stats().toolCalls, 1200);
    assert.equal(loaded.append({ type: 'team.test' }).seq, 3071);
    assert.equal(loaded.stats().toolCalls, 1199);
    assert.deepEqual(new TrajectoryStore('recovery').events, loaded.events);
});

test('equal-length Chinese names remain distinct across roster and template round trips', () => {
    const team = board();
    team.createTeam();
    team.addMember({ name: '列表检查员', effort: 'xhigh' });
    team.addMember({ name: '文档检查员' });
    team.addTask({ title: '检查文档', role: '文档检查员' });
    for (const name of ['列表验证', '文档验证']) saveTeamTemplate(team.exportAsTemplate({ name }));
    const all = listTeamTemplates();
    assert.equal(all.length, 2);
    const copy = board().createTeam(all[0]);
    assert.equal(copy.members.at(-2).effort, 'xhigh');
    assert.equal(copy.members.at(-1).id, copy.tasks[0].role);
    assert.throws(() => team.createTeam({ members: [{ id: 'A' }, { id: 'A' }] }), /已存在/);
});

test('replacing a board cancels queued and active work, stale manual actions cannot change the replacement', async () => {
    let calls = 0;
    const parent = captain((_r, _p, signal) => new Promise(resolve => {
        calls++;
        signal.addEventListener('abort', () => resolve('obsolete'), { once: true });
    }));
    const team = parent.team;
    team.createTeam({ tasks: [task('A'), task('B')] });
    const jobs = [launch(parent, 'A'), launch(parent, 'B')];
    team.createTeam({ tasks: [task('A')] });
    assert.deepEqual((await Promise.all(jobs)).map(r => r.status), ['stopped', 'stopped']);
    assert.equal(calls, 1);
    assert.equal(parent.subRunning, 0);
    for (const op of ['submitForReview', 'rejectTask', 'completeTask', 'retryTask', 'failTask'])
        assert.throws(() => team[op]('A', { expectedVersion: 2 }), { code: 'CAS_CONFLICT' });
    assert.throws(() => team.deleteTask('A', 2), { code: 'CAS_CONFLICT' });
    assert.equal(team.getTask('A').status, 'pending');
});

test('legacy error flags agree with the filter, summary, timeline and actor stats across a malformed tail', () => {
    const store = new TrajectoryStore('legacy');
    store.append({ type: 'tool.end', data: { isError: true } });
    assert.equal(store.query({ status: 'error' }).total, 1);
    const event = { type: 'tool.end', seq: 11, status: 'ok', data: { isError: true } };
    writeFileSync(store.filePath, JSON.stringify(event) + '\n' + 'x'.repeat(5 * 1024 * 1024), 'utf8');
    const loaded = new TrajectoryStore('legacy');
    assert.equal(loaded.stats().toolErrors, 1);
    assert.equal(loaded.query({ status: 'error' }).items[0].seq, 11);
    assert.equal(loaded.analyze().actors[0].toolErrors, 1);
    loaded.append({ type: 'test' });
    assert.equal(new TrajectoryStore('legacy').events.at(-1).seq, 12);
});

test('single-pass trajectory diagnostics match the CLI for cache changes and missing response data', () => {
    const responses = [85, 42, 45, 100, 0].map(n => ({ type: 'llm.response', data: { inputTokens: 100 - n, cacheReadTokens: n } }));
    responses.push({ type: 'llm.response' }, { type: 'tool.end' });
    const model = 'deepseek-chat', { cacheDiag, ...stats } = analyzeTrajectory(responses, model);
    assert.deepEqual(cacheDiag, diagnoseDeepSeekCache(responses, model));
    assert.deepEqual(stats, analyzeTrajectory(responses));
    assert.equal(cacheDiag.calls, 5);
    assert.equal(cacheDiag.cacheDrops, 2);
});

test('handoff carries current check types to the next worker without commands or output', async () => {
    const prompts = [];
    const parent = captain((_request, prompt, _signal, child) => {
        prompts.push(prompt);
        if (prompts.length === 1) {
            child.specOracle.checkFileScope('src/header.js');
            child.specOracle.recordOracleRun({ check: 'lint', command: 'npm run lint -- private-token', summary: 'private-output', passed: true });
            return 'Lint passed. Tests passed.';
        }
        return 'Read the contract';
    });
    const team = parent.team;
    team.createTeam({ tasks: [task('A'), task('B', ['A'])] });
    await launch(parent, 'A');
    const item = team.getTask('A');
    assert.equal(item.status, 'review');
    assert.deepEqual(item.evidence.passed, ['lint']);
    assert.deepEqual(item.evidence.missing, ['test']);
    assert.equal(item.evidence.revision, 1);
    assert.throws(() => team.completeTask('A', { actor: 'Sam' }), { code: 'REVIEW_NOTE_REQUIRED' });
    assert.equal(team.getReadyTasks().length, 0);
    team.completeTask('A', { actor: item.reviewer, reviewNote: 'Checked layout manually' });
    await launch(parent, 'B');
    assert.match(prompts[1], /lint/);
    assert.match(prompts[1], /缺少测试/);
    assert.match(prompts[1], /Checked layout manually/);
    assert.doesNotMatch(JSON.stringify([team.snapshot(), prompts[1], team.exportReportMarkdown()]), /private-token|private-output/);
});

test('a review cannot be accepted by its submitter or bypassed by finishing a blocked child', () => {
    const team = board();
    team.createTeam({ members: [{ id: 'maker', name: 'Ada' }, { id: 'qa', name: 'Sam', agentType: 'reviewer' }],
        tasks: [task('A'), task('B', ['A'])] });
    team.claimTask('A', 'maker');
    const original = team.submitForReview('A', { actor: 'maker', summary: 'draft', deliverables: ['draft.md'] });
    const submitted = structuredClone(original);
    for (const actor of ['maker', 'Ada']) assert.throws(() => team.completeTask('A', { actor }), { code: 'SELF_REVIEW' });
    assert.throws(() => team.completeTask('B'), { code: 'TASK_BLOCKED' });
    assert.deepEqual(team.getTask('A'), submitted);
    assert.deepEqual(team.getReadyTasks(), []);
    team.rejectTask('A', { reviewer: 'qa', reason: 'Please revise' });
    team.claimTask('A', 'maker');
    team.completeTask('A', { summary: 'revised', deliverables: ['final.md'] });
    assert.deepEqual(team.getTask('A').deliverables, ['final.md']);
    assert.deepEqual(team.getReadyTasks().map(t => t.id), ['B']);
});

test('live assignments cannot finish their own review through AgentTeam or impersonate other workers', async () => {
    const { makeAgentTeamTool } = await import('../src/tools/agent-team.js');
    const team = board();
    team.createTeam({ tasks: [task('A'), task('B', ['A'])] });
    const tool = makeAgentTeamTool(team);
    const assignment = team.beginAssignment(team.getTask('A'), 1, 'builder-a', true);
    const ctx = { teamAssignment: assignment };
    await assert.rejects(tool.run({ action: 'complete_task', task_id: 'A', from: 'reviewer' }, ctx));
    assert.throws(() => team.completeTask('A'), { code: 'ASSIGNMENT_ACTIVE' });
    await tool.run({ action: 'send_message', from: 'reviewer', to: 'captain', content: 'working' }, ctx);
    assert.equal(team.readMailbox('captain')[0].from, 'builder-a');
    team.retryTask('A');
    await assert.rejects(tool.run({ action: 'send_message', to: 'captain', content: 'old result' }, ctx));
    assert.equal(team.readMailbox('captain').length, 1);
});

test('editing cannot silently turn a review or an old report into a new completion', () => {
    const team = board();
    team.createTeam({ tasks: [task('A'), task('B', ['A'])] });
    const pending = team.getTask('A');
    assert.throws(() => team.updateTask('A', { title: 'override', status: 'completed' }));
    assert.equal(pending.title, 'Build A');
    team.claimTask('A', 'builder-a');
    team.submitForReview('A', { actor: 'builder-a', summary: 'Draft' });
    assert.throws(() => team.updateTask('A', { files: ['unrelated.js'] }));
    team.completeTask('A', { actor: 'captain' });
    assert.throws(() => team.updateTask('A', { title: 'New requirement' }));
    assert.equal(team.getTask('A').title, 'Build A');
});

test('a worker crossing declared files submits a review with a safe durable receipt', async () => {
    const parent = captain((_request, _prompt, _signal, child) => {
        const spec = child.specOracle;
        spec.checkFileScope('src/table.js');
        spec.recordOracleRun({ check: 'test', passed: true, command: 'npm test -- some-private-target' });
        return 'Tests passed.';
    });
    const team = parent.team = new AgentTeam('review-proof', { home });
    team.createTeam({ tasks: [task('A', [], ['src/header.js'])] });
    await launch(parent, 'A');
    const copy = AgentTeam.load('review-proof', { home }).getTask('A');
    assert.equal(copy.status, 'review');
    assert.equal(copy.evidence.outside, 1);
    assert.deepEqual(copy.evidence.passed, ['test']);
    assert.doesNotMatch(JSON.stringify(copy), /some-private-target/);
    team.retryTask('A');
    assert.equal(team.getTask('A').evidence, undefined);
    assert.equal(team.getTask('A').resultSummary, '');
});

test('wide joins have bounded briefs, scoped mail and paged access to the last artifact', async () => {
    const { makeAgentTeamTool } = await import('../src/tools/agent-team.js');
    const team = board();
    const ids = Array.from({ length: 64 }, (_, i) => 'source-' + i);
    team.createTeam({ tasks: [...ids.map(id => task(id)), { ...task('join', ids), description: '🔵'.repeat(4700) + 'final instruction' }] });
    for (const id of ids) team.completeTask(id, { summary: 'report '.repeat(80), deliverables: [id + '.json'] });
    team.sendMessage({ to: 'builder-a', taskId: 'join', content: 'important change' });
    for (let i = 0; i < 10; i++) team.sendMessage({ to: 'builder-a', taskId: 'another', content: 'unrelated note' });
    const brief = team.renderTaskAssignmentBrief('join', 'builder-a');
    assert.ok(brief.length <= 6000, 'brief length ' + brief.length);
    assert.ok(brief.isWellFormed());
    assert.match(brief, /source-0.json/);
    assert.match(brief, /important change/);
    assert.match(brief, /status/);
    assert.doesNotMatch(brief, /unrelated note/);
    const tool = makeAgentTeamTool(team);
    let offset = 0, text = '';
    for (let n = 0; n < 12; n++) {
        const { content } = await tool.run({ action: 'status', task_id: 'join', expected_version: 1, offset }, {});
        assert.ok(content.length <= 4800 && content.isWellFormed());
        text += content;
        const next = content.match(/next_offset=(\d+)/);
        if (!next) break;
        assert.ok(+next[1] > offset);
        offset = Number(next[1]);
    }
    assert.match(text, /final instruction/);
    assert.match(text, /source-63/);
    const detail = await tool.run({ action: 'status', task_id: 'source-63' }, {});
    assert.match(detail.content, /source-63.json/);
    team.updateTask('join', { title: 'Changed' });
    await assert.rejects(tool.run({ action: 'status', task_id: 'join', expected_version: 1, offset }, {}), { code: 'CAS_CONFLICT' });
});

test('a bounded fork keeps the latest user constraint even after long tool activity', async () => {
    const { buildSubagentForkContext } = await import('../src/deepseek-harness.js');
    const messages = [{ role: 'user', content: [{ type: 'text', text: 'Keep keyboard shortcuts.' }] }];
    for (let i = 0; i < 20; i++) {
        messages.push({ role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: { value: 'private path' } }] });
        messages.push({ role: 'user', kind: 'tool', content: [{ type: 'tool_result', content: 'private output' }] });
    }
    const fork = buildSubagentForkContext({ messages, notesText: 'abc'.repeat(5000), teamSummary: '📦'.repeat(4000), maxChars: 900 });
    assert.ok(fork.length <= 900, 'fork length ' + fork.length);
    assert.ok(fork.isWellFormed());
    assert.match(fork, /Keep keyboard shortcuts/);
    assert.doesNotMatch(fork, /private/);
    assert.ok(fork.endsWith('</inherited-parent-context>'));
});

test('unlocking direct successors keeps priority and depth across structural revisions', () => {
    const team = board();
    team.createTeam({ tasks: [task('root'), task('mid', ['root']), task('other', ['root']), task('low', ['root'])] });
    team.addTask(task('leaf', ['other']));
    team.updateTask('low', { priority: 'high' });
    team.updateTask('mid', { blockedBy: ['root', 'missing'] });
    assert.deepEqual(team.completeTask('root').newlyUnblocked.map(t => t.id), ['low', 'other']);
    team.addTask(task('missing'));
    assert.deepEqual(team.completeTask('missing').newlyUnblocked.map(t => t.id), ['mid']);
    team.deleteTask('other');
    assert.equal(team.getTask('other'), null);
    assert.equal(team.isTaskReady(team.getTask('leaf')), true);
    team.addTask(task('other', ['leaf']));
    assert.deepEqual(team.completeTask('leaf').newlyUnblocked.map(t => t.id), ['other']);
});

test('review decisions must refer to the same team, task incarnation and displayed version', () => {
    const team = board();
    const submit = () => {
        team.addTask(task('A'));
        team.claimTask('A', 'builder-a');
        const t = team.submitForReview('A', { actor: 'builder-a', summary: 'ready' });
        return { teamId: team.state.teamId, reviewId: t.reviewId, version: t.version };
    };
    team.createTeam();
    const first = submit();
    team.deleteTask('A');
    const second = submit();
    assert.equal(first.version, second.version);
    assert.notEqual(first.reviewId, second.reviewId);
    assert.throws(() => team.completeTask('A', { expectedVersion: first }), { code: 'CAS_CONFLICT' });
    team.dissolveTeam();
    for (const op of ['completeTask', 'rejectTask'])
        assert.throws(() => team[op]('A', { expectedVersion: second }), { code: 'CAS_CONFLICT' });
    team.createTeam();
    const current = submit();
    assert.throws(() => team.rejectTask('A', { expectedVersion: { ...current, teamId: second.teamId } }), { code: 'CAS_CONFLICT' });
    team.completeTask('A', { expectedVersion: current, actor: 'Sam', reviewNote: 'checked' });
    assert.equal(team.getTask('A').approvedBy, 'Sam');
});

test('workbench reads are conditional, exclude unused mail and never reuse stale claims or another team', async () => {
    const tm = board();
    const { parseSlashTeamCommand } = await import('../src/deepseek-harness.js');
    assert.deepEqual(parseSlashTeamCommand('review'), { action: 'open', tab: 'deliveries' });
    tm.createTeam({ tasks: [task('A'), task('B', ['A'])] });
    tm.sendMessage({ to: 'builder-a', content: 'only in roster' });
    const first = tm.readWorkbench('board');
    assert.ok(first.revision);
    assert.equal(first.team.messages, undefined);
    assert.equal(first.team.dag.edges, undefined);
    assert.equal(first.team.dag.edgeCount, 1);
    assert.equal(tm.snapshot().dag.edges.length, 1);
    assert.deepEqual(tm.readWorkbench('deliveries', first.revision), { revision: first.revision });
    const roster = tm.readWorkbench('roster', first.revision);
    assert.equal(roster.team.messages[0].content, 'only in roster');
    assert.equal(roster.team.tasks, undefined);
    tm.claimTask('A', 'builder-a', 1);
    const claim = tm.readWorkbench('board', first.revision);
    assert.equal(claim.team.tasks[0].assigned, false);
    const lease = tm.beginAssignment(tm.getTask('A'), 2, 'builder-a', true);
    const running = tm.readWorkbench('board', claim.revision);
    assert.equal(running.team.tasks[0].assigned, true);
    tm.finishAssignment(lease, { result: 'ready', status: 'done', agent: {} });
    const review = tm.readWorkbench('deliveries', running.revision);
    assert.ok(review.team.tasks[0].reviewId);
    assert.equal(tm.readWorkbench('roster').team.stats.review, 1);
    tm.completeTask('A', { actor: '用户' });
    const done = tm.readWorkbench('board', review.revision);
    assert.deepEqual(done.team.readyTaskIds, ['B']);
    tm.createTeam({ tasks: [task('C')] });
    assert.equal(tm.readWorkbench('board', done.revision).team.tasks[0].id, 'C');
    tm.dissolveTeam();
    assert.equal(tm.readWorkbench('board', done.revision).team.active, false);
});

test('a bound worker receives only its four coordination actions without changing the captain or another session', async () => {
    const { makeAgentTeamTool } = await import('../src/tools/agent-team.js');
    const tool = makeAgentTeamTool(() => parent.team);
    const actions = t => t.schema.properties.action.enum;
    const cost = t => Buffer.byteLength(JSON.stringify([t.name, t.description, t.schema]));
    let worker, observed;
    const parent = captain(async (_req, _prompt, _signal, child) => {
        worker = child.tools.find(t => t.name === 'AgentTeam');
        const ctx = { teamAssignment: child.teamAssignment };
        observed = await worker.run({ action: 'status' }, ctx);
        await worker.run({ action: 'send_message', task_id: 'B', to: 'captain', content: 'ready' }, ctx);
        await worker.run({ action: 'submit_review', task_id: 'A' }, ctx);
        return 'Prepared changelog';
    }, [tool]);
    parent.team.createTeam({ tasks: [task('A'), task('B')] });
    await launch(parent, 'A');
    assert.deepEqual(actions(worker).slice().sort(), ['read_mailbox', 'send_message', 'status', 'submit_review']);
    assert.ok(actions(parent.tools[0]).includes('create_team'));
    assert.ok(cost(worker) < cost(tool) / 3);
    assert.ok(!Object.hasOwn(worker.schema.properties, 'from'));
    assert.doesNotMatch(observed.content, /Build B/);
    assert.match(observed.content, /Build A/);
    assert.equal(parent.team.getTask('A').status, 'review');
    assert.equal(parent.team.readMailbox('captain').find(m => m.content === 'ready').taskId, 'A');
});

test('large fan-out stays discoverable with bounded notices, status pages and wave prompts', async () => {
    const { makeAgentTeamTool } = await import('../src/tools/agent-team.js');
    const tm = board(), tool = makeAgentTeamTool(tm);
    const rows = Array.from({ length: 400 }, (_, i) => ({
        ...task('D' + i, ['root'], [`src/${i}/` + 'a'.repeat(140)]),
        title: 'Presentation '.repeat(12), description: 'Check screen reader output. '.repeat(180),
    }));
    tm.createTeam({ tasks: [task('root'), ...rows] });
    const lease = tm.beginAssignment(tm.getTask('root'), 1, 'builder-a');
    const note = tm.finishAssignment(lease, { status: 'done', result: 'approved interface' });
    assert.ok(note.length <= 1800, 'unbounded notice: ' + note.length);
    assert.match(note, /400.+status/si);
    for (const isLocal of [true, false]) {
        assert.equal(tm.summary(isLocal).ready, rows.length);
        const wave = tm.buildWaveDispatchPrompt({ isLocal });
        assert.equal(wave.dispatchIds.length, tm.summary(isLocal).dispatchable);
        assert.ok(wave.prompt.length < 12000, 'unbounded prompt: ' + wave.prompt.length);
        assert.match(wave.prompt, /status/);
        assert.ok(!wave.prompt.includes('D399'));
    }
    const listed = [];
    for (let offset = 0; offset != null;) {
        const { content } = await tool.run({ action: 'status', offset }, {});
        assert.ok(content.length < 12000);
        listed.push(...[...content.matchAll(/^- \[(D\d+) v1\]/gm)].map(m => m[1]));
        const next = /next_offset=(\d+)/.exec(content);
        if (next) assert.ok(+next[1] > offset);
        offset = next && +next[1];
    }
    assert.deepEqual(listed, rows.map(t => t.id));
    const wave = tm.buildWaveDispatchPrompt();
    const earlier = tm.snapshot();
    for (const id of wave.dispatchIds) tm.completeTask(id);
    assert.match(tm.renderBoardPrompt({ snapshot: earlier }), /\[D0 v1\] \(READY/);
    assert.doesNotMatch(tm.renderBoardPrompt(), /\[D0 v1\] \(READY/);
    assert.equal(tm.buildWaveDispatchPrompt().dispatchIds[0], rows[wave.dispatchIds.length].id);
});

test('a session indexes task cards and child tools once, including replays and reparenting', async () => {
    const { makeView } = await import('../desktop/renderer/src/state.js');
    const { updateViewItem } = await import('../desktop/renderer/src/task-index.js');
    const card = { id: 'a', kind: 'tool', name: 'Task' };
    const child = { id: 'x', kind: 'tool', name: 'Read', parentId: 'a' };
    const v = makeView('one', {}, [card, child, { kind: 'user', id: 'u' }]);
    const other = makeView('two', {}, []);
    assert.equal(v.taskItems.size, 1);
    assert.equal(v.childrenByParent.get('a').get('x'), child);
    updateViewItem(v, { ...card, status: 'done' });
    assert.equal(v.items.length, 3);
    assert.equal(v.taskItems.get('a'), card);
    assert.equal(card.status, 'done');
    updateViewItem(v, { id: 'b', kind: 'tool', name: 'Task' });
    updateViewItem(v, { parentId: 'b', name: 'Task' }, child);
    assert.equal(v.childrenByParent.has('a'), false);
    assert.equal(v.childrenByParent.get('b').get('x'), v.byId.get('x'));
    assert.equal(v.taskItems.size, 3);
    updateViewItem(v, { name: 'Read', parentId: null }, child);
    assert.equal(v.childrenByParent.size, 0);
    assert.deepEqual([...v.taskItems.keys()], ['a', 'b']);
    assert.equal(other.taskItems.size + other.childrenByParent.size, 0);
});

test('shared notes preserve compaction, authors and later edits without diffing an uncontested history', () => {
    const root = captain(() => 'done');
    let serialized = 0;
    const note = text => ({ id: 'layout', kind: 'fact', status: 'open', text });
    const stored = { ...note('first draft'), toJSON() { serialized++; return { ...this }; } };
    const compact = (...items) => ({ kind: 'summary', meta: { compact: { notes: { items } } } });
    root.messages = [compact(note('old')), compact(stored),
        { role: 'assistant', ts: 40, content: [{ type: 'tool_use', name: 'Notes', id: 'edit',
            input: { ops: [{ action: 'update', id: 'layout', text: 'current' }] } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'edit' }] }];
    root._subNotes.set('a', [note('first draft'), note('contrast')]);
    root._subNotes.set('b', { added: [note('spacing')] });
    const result = root.notesState();
    assert.deepEqual(result.items.map(n => [n.id, n.text]), [['layout', 'current'], ['layout~2', 'contrast'], ['layout~3', 'spacing']]);
    assert.equal(stored.text, 'first draft');
    assert.equal(serialized, 0);
    root._subNotes.set('reviewer', { overrides: { layout: { text: 'reviewed' } }, ts: 20 });
    assert.equal(root.notesState().items[0].text, 'current');
    assert.equal(root.notesState('edit').items[0].text, 'reviewed');
    root._subNotes.get('reviewer').ts = 50;
    const child = captain(() => 'done');
    child.parent = root;
    child.subId = 'b';
    child.messages = [compact(note('reviewed'))];
    assert.deepEqual(child.notesState().items.map(n => n.text), ['reviewed', 'contrast']);
    assert.equal(root.notesState(undefined, 'reviewer').items[0].text, 'current');
});

test('durable assignments, review requests and rejections survive an interrupted final write', () => {
    const sid = 'shared-disk';
    const team = new AgentTeam(sid);
    const tasks = Array.from({ length: 128 }, (_, i) => task('D' + i));
    team.createTeam({ tasks });
    const read = () => AgentTeam.load(sid);
    const compare = () => assert.deepEqual(read().snapshot(), team.snapshot());
    const lease = team.beginAssignment(team.getTask('D0'), 1, 'builder-a', true);
    const recovered = read();
    assert.equal(recovered.getTask('D0').status, 'in_progress');
    assert.equal(recovered.snapshot().tasks[0].assigned, false);
    team.finishAssignment(lease, { status: 'done', result: 'Updated docs' });
    compare();
    team.rejectTask('D0', { reviewer: 'reviewer', reason: 'Need a screenshot' });
    compare();
    const changes = team.filePath + '.changes';
    const saved = readFileSync(changes);
    writeFileSync(changes, Buffer.concat([saved, Buffer.from('{"unfinished":')]));
    const next = read();
    assert.deepEqual(next.snapshot(), team.snapshot());
    next.claimTask('D0', 'builder-b');
    next.completeTask('D0');
    assert.deepEqual(read().snapshot(), next.snapshot());
    next.createTeam({ name: 'New iteration', tasks });
    // A crash after publishing the next checkpoint can leave the old journal behind.
    writeFileSync(changes, saved);
    assert.deepEqual(read().snapshot(), next.snapshot());
    assert.equal(read().getTask('D0').version, 1);
});

test('long-running boards checkpoint changes, including mailbox, members and new dependencies', () => {
    const team = new AgentTeam('many-edits');
    team.createTeam({ tasks: Array.from({ length: 128 }, (_, i) => task('D' + i)) });
    for (let i = 0; i < 98; i++) {
        const id = 'D' + i;
        team.claimTask(id, 'builder-a');
        if (i % 5) team.completeTask(id);
        else team.failTask(id, { reason: 'needs docs' });
        if (i === 40) team.addTask(task('Final', ['D97']));
        if (i === 54) team.readMailbox('captain', { markAsRead: true });
        if (i % 13 === 1) assert.deepEqual(AgentTeam.load(team.sid).snapshot(), team.snapshot());
    }
    assert.deepEqual(AgentTeam.load(team.sid).snapshot(), team.snapshot());
    assert.equal(AgentTeam.load(team.sid).isTaskReady(team.getTask('Final')), true);
    const changes = team.filePath + '.changes';
    assert.ok(readFileSync(changes).length < 256 * 1024);
});

test('a disk error surfaces unsaved changes and the next write repairs the complete board', () => {
    const team = new AgentTeam('full-disk');
    team.createTeam({ tasks: [task('A'), task('B')] });
    const original = team.filePath;
    team.filePath = home;
    team.claimTask('A', 'builder-a');
    assert.equal(team.snapshot().unsaved, true);
    assert.equal(team.summary().unsaved, true);
    team.filePath = original;
    team.completeTask('A');
    assert.ok(!team.snapshot().unsaved);
    assert.deepEqual(AgentTeam.load(team.sid).snapshot(), team.snapshot());
});

test('status counts track file moves, finished owners, changed dependencies and deleted tasks', () => {
    const tm = board();
    tm.createTeam({ tasks: [task('A', [], ['File.js']), task('B'), task('C', ['B'], ['file.js']), task('Other', ['x'])] });
    const expected = (conflicts, ready, dependencies) => {
        const status = tm.summary(), snap = tm.snapshot();
        assert.equal(status.fileConflicts, conflicts);
        assert.equal(snap.dag.fileConflicts.length, conflicts);
        assert.equal(status.ready, ready);
        assert.equal(status.waitingDeps, dependencies);
        for (const [key, value] of Object.entries(snap.stats)) assert.equal(status[key], value);
    };
    expected(0, 2, 2);
    tm.updateTask('B', { files: ['file.js'] });
    expected(1, 2, 2);
    tm.completeTask('A');
    expected(0, 1, 2);
    tm.updateTask('C', { blockedBy: [] });
    expected(1, 2, 1);
    tm.deleteTask('B');
    expected(0, 1, 1);
    tm.addTask(task('x'));
    tm.completeTask('x');
    expected(0, 2, 0);
});

test('a missing journal is repaired from the live board before the next transition', () => {
    const team = new AgentTeam('recover-missing');
    team.createTeam({ tasks: Array.from({ length: 64 }, (_, i) => task('R' + i)) });
    team.completeTask('R0');
    rmSync(team.filePath + '.changes');
    team.completeTask('R1');
    assert.deepEqual(AgentTeam.load(team.sid).snapshot(), team.snapshot());
});

test('the first run and a direct continuation both deduct pauses but cap wall time', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    const timer = t.mock.timers;
    let step = 0;
    const seen = [];
    const parent = captain((_req, _prompt, signal, child) => {
        child.beginPause();
        timer.tick(120);
        seen.push(signal.aborted);
        if (++step === 3) {
            timer.tick(180);
            seen.push(signal.aborted);
        }
        child.endPause();
        return 'Ready';
    });
    parent.team.createTeam({ tasks: [task('A')] });
    const first = await launch(parent, 'A', { interactiveRefine: true, timeoutMs: 100 });
    assert.equal(first.status, 'awaiting_user');
    const follow = await parent.chatWithSubagent(first.agentId, 'Keep waiting', { refineOnly: true, timeoutMs: 100 });
    await follow.done;
    assert.equal(parent.subagents.get(first.agentId).status, 'awaiting_user');
    const last = await parent.chatWithSubagent(first.agentId, 'Proceed', { timeoutMs: 100 });
    await last.done;
    assert.deepEqual(seen, [false, false, false, true]);
    assert.equal(parent.subagents.get(first.agentId).status, 'timeout');
    assert.equal(parent.team.getTask('A').status, 'failed');
    assert.equal(parent.subRunning, 0);
});

test('a resumed turn returns the slot and publishes one failure even when its loop throws', async () => {
    let count = 0;
    const parent = captain(() => {
        if (count++) throw Object.assign(new Error('cannot prepare the report'), { status: 400, code: 'BAD_INPUT' });
        return 'Draft';
    });
    parent.team.createTeam({ tasks: [task('A')] });
    const first = await launch(parent, 'A', { interactiveRefine: true });
    const follow = await parent.chatWithSubagent(first.agentId, 'Proceed');
    await follow.done;
    const entry = parent.subagents.get(first.agentId);
    assert.equal(entry.status, 'failed');
    assert.equal(entry.errorMeta?.code, 'BAD_INPUT');
    assert.equal(parent.subRunning, 0);
    assert.equal(parent.team.readMailbox('captain').filter(m => m.kind === 'blocker').length, 1);
    assert.equal(entry.chatLog.filter(item => item.level === 'error').length, 1);
});

test('live and archived copies count once, and a resumed task keeps the same identity in history', async () => {
    const parent = captain(() => 'unused');
    const old = { id: 'one', callId: 'previous', status: 'done', userTurns: 8, pendingSync: true };
    parent.subArtifacts.set('one', old);
    parent.subArtifacts.set('two', { ...old, id: 'two', callId: 'call-2', report: 'second report', started: 1 });
    parent.subagents.set('one', { id: 'one', callId: 'now', callIds: new Set(['previous', 'now']), userTurns: 2,
        status: 'running', started: 2, chatLog: [{ kind: 'assistant', text: 'current' }] });
    assert.deepEqual(parent.subagentsSummary(), { total: 2, running: 1, awaitingUser: 0, pendingSync: 1, totalUserTurns: 10 });
    const items = parent.listSubagents();
    assert.deepEqual(items.map(t => t.id), ['one', 'two']);
    const current = parent.getSubagentHistory('previous');
    assert.equal(current.meta.lastPreview, 'current');
    current.items[0].text = 'mutated';
    assert.equal(parent.listSubagents()[0].lastPreview, 'current');
    assert.equal(parent.getSubagentHistory('call-2').meta.lastPreview, 'second report');
    const { fallbackFromTaskItem, taskAgentId } = await import('../desktop/renderer/src/task-index.js');
    const task = { id: 'call-old', input: { resume: 'kept', prompt: 'Refine', description: 'Older work' },
        output: 'See sibling (agent_id: other)', status: 'error', ts: 500 };
    assert.equal(taskAgentId(task), 'kept');
    assert.equal(taskAgentId({ ...task, agentId: 'explicit' }), 'explicit');
    assert.equal(taskAgentId({ ...task, input: {} }), 'other');
    const fb = fallbackFromTaskItem(task);
    const details = parent.getSubagentHistory(task.id, fb);
    assert.equal(details.meta.id, 'kept');
    assert.equal(details.meta.status, 'failed');
    assert.equal(details.meta.historicalOnly, true);
    assert.equal(parent.buildSubagentSyncBrief(task.id, fb).agentId, 'kept');
});

test('a completed peer check expires before handoff, including while a worker waits for a reply', async () => {
    const parent = captain((_request, _prompt, _signal, child) => {
        if (child.messages.length === 1) child.specOracle.recordOracleRun({ command: 'npm test', check: 'test', passed: true });
        return 'Tests passed.';
    });
    parent.team.createTeam({ tasks: [task('A'), task('B', ['A'])] });
    const first = await launch(parent, 'A', { interactiveRefine: true });
    const waiting = parent.subagents.get(first.agentId);
    assert.deepEqual(waiting.agent.specOracle.passedChecks, ['test']);
    parent.trackOutcome({ name: 'Edit' }, { file_path: 'src/other.js' }, { content: 'ok' }, AbortSignal.timeout(5000));
    const turn = await parent.chatWithSubagent(first.agentId, 'Finish the report');
    await turn.done;
    const receipt = parent.team.getTask('A');
    assert.equal(receipt.status, 'review');
    assert.deepEqual(receipt.evidence.passed, []);
    assert.deepEqual(receipt.evidence.missing, ['test']);
    assert.equal(receipt.evidence.gate, 'unverified');
    assert.deepEqual(receipt.deliverables, []);
    assert.equal(parent.team.summary().ready, 0);
});

test('selected checks must have current receipts even without a success claim, including on manual paths', async () => {
    const parent = captain((_request, prompt, _signal, child) => {
        assert.match(prompt, /Required checks: test, types/);
        child.specOracle.recordOracleRun({ check: 'test', command: 'npm test', passed: true });
        return 'Change ready for review.';
    });
    const tm = parent.team;
    tm.createTeam({ tasks: [{ ...task('A'), requiredChecks: ['test', 'test', 'types'] }, task('B', ['A'])] });
    await launch(parent, 'A');
    const t = tm.getTask('A');
    assert.equal(t.status, 'review');
    assert.deepEqual(t.requiredChecks, ['test', 'types']);
    assert.deepEqual(t.evidence.missing, ['types']);
    assert.equal(t.evidence.needsNote, true);
    assert.throws(() => tm.completeTask('A', { actor: 'builder-b' }), { code: 'REVIEW_NOTE_REQUIRED' });
    tm.rejectTask('A', { reason: 'Verify types' });
    assert.throws(() => tm.completeTask('A'), { code: 'CHECKS_REQUIRED' });
    tm.claimTask('A', 'builder-a');
    assert.throws(() => tm.completeTask('A', { summary: 'All checks passed.' }), { code: 'CHECKS_REQUIRED' });
    tm.submitForReview('A', { summary: 'Manual work' });
    assert.deepEqual(t.evidence.missing, ['test', 'types']);
    assert.throws(() => tm.completeTask('A', { actor: 'builder-a', reviewNote: 'self' }), { code: 'SELF_REVIEW' });
    assert.deepEqual(tm.completeTask('A', { actor: 'builder-b', reviewNote: 'Reviewed offline reports' })
        .newlyUnblocked.map(t => t.id), ['B']);
    assert.deepEqual(t.evidence.passed, []);
    assert.match(tm.exportReportMarkdown(), /Reviewed offline reports/);
});

test('check requirements round trip through tool, edit, template and automatic pass', async () => {
    const { makeAgentTeamTool } = await import('../src/tools/agent-team.js');
    const parent = captain((_r, _p, _s, child) => {
        for (const check of ['test', 'lint']) child.specOracle.recordOracleRun({ command: 'npm run ' + check, check, passed: true });
        return 'Delivered';
    });
    const tm = parent.team, tool = makeAgentTeamTool(tm);
    await tool.run({ action: 'create_team', tasks: [{ id: 'A', title: 'Add readme', required_checks: ['build'] }] }, {});
    assert.deepEqual(tm.getTask('A').requiredChecks, ['build']);
    const before = tm.snapshot();
    assert.throws(() => tm.updateTask('A', { title: 'invalid edit', requiredChecks: ['not-a-command'] }));
    assert.deepEqual(tm.snapshot(), before);
    await tool.run({ action: 'update_task', task_id: 'A', expected_version: 1, required_checks: ['test','lint'] }, {});
    assert.deepEqual(tm.getTask('A').requiredChecks, ['test', 'lint']);
    const tpl = saveTeamTemplate(tm.exportAsTemplate(), home);
    assert.deepEqual(tpl.tasks[0].requiredChecks, ['test', 'lint']);
    await launch(parent, 'A');
    assert.equal(tm.getTask('A').status, 'completed');
    assert.deepEqual(tm.getTask('A').evidence.missing, []);
});

test('map and review reuse board order, missing edges and the live revision, even at wide fan-out', async () => {
    const { boardIndex } = await import('../desktop/renderer/src/team-board-model.js');
    const { parseSlashTeamCommand } = await import('../desktop/renderer/src/slash-team-parse.js');
    const tm = board();
    tm.createTeam({ tasks: [task('A', [], ['ui/view.ts']), task('B', [], ['ui/view.ts']),
        ...Array.from({ length: 4096 }, (_, i) => task('C' + i, i ? ['A'] : ['A', 'B', 'absent']))] });
    const current = tm.readWorkbench('map');
    assert.ok(current.revision);
    assert.deepEqual(tm.readWorkbench('board', current.revision), { revision: current.revision });
    const index = boardIndex(current.team, false);
    const a = index.byId.get('A'), b = index.byId.get('B');
    const next = index.children(a);
    assert.equal(next.length, 4096);
    assert.equal(index.children(a), next, 'changing focus must not scan all tasks again');
    assert.equal(index.children(b)[0], next[0]);
    assert.equal(index.status(next[0])[0], '缺少依赖');
    assert.equal(index.status(b)[0], '等文件');
    assert.equal(boardIndex(current.team, true).status(b)[0], '可执行');
    assert.deepEqual([...index.matching('all', 'Ui/vieW build')], [a, b]);
    assert.deepEqual([...index.matching('attention', '')], [next[0]]);
    assert.equal(index.unlocks(a, next[0]), false);
    assert.equal(index.unlocks(a, next[1]), true);
    for (const word of ['map', '协作图']) assert.deepEqual(parseSlashTeamCommand(word), { action: 'open', tab: 'map' });
});

test('bounded status, member and dispatch prompts match full snapshots across state transitions', async () => {
    const tm = board();
    const tasks = [task('A', [], ['ui/view.js']), task('B', [], ['UI/view.js']),
        ...Array.from({ length: 512 }, (_, i) => task(String(i), i ? [String(i - 1)] : ['A']))];
    tasks[3].requiredChecks = ['lint'];
    tm.createTeam({ tasks });
    const snapshot = tm.snapshot.bind(tm);
    const compare = () => {
        const full = snapshot();
        for (const offset of [undefined, 0, 2, 491, 515]) {
            const opts = { offset, memberId: 'builder-a' };
            assert.equal(tm.renderBoardPrompt(opts), tm.renderBoardPrompt({ ...opts, snapshot: full }));
        }
        for (const isLocal of [true, false])
            assert.deepEqual(tm.buildWaveDispatchPrompt({ isLocal }), tm.buildWaveDispatchPrompt({ isLocal, snapshot: full }));
    };
    tm.snapshot = () => assert.fail('text reads must not build complete cards and DAG edges');
    compare();
    tm.claimTask('A', 'builder-a', 1);
    compare();
    tm.sendMessage({ from: 'captain', to: 'builder-a', content: 'latest changes' });
    compare();
    tm.completeTask('A');
    compare();
    tm.updateTask('B', { title: 'new title', priority: 'high' });
    compare();
    const { makeAgentTeamTool } = await import('../src/tools/agent-team.js');
    const reply = await makeAgentTeamTool(() => tm).run({ action: 'status', offset: 3 }, {});
    assert.match(reply.content, /checks=\[lint\]/);
    tm.snapshot = snapshot;
    tm.createTeam({ tasks: [task('replacement')] });
    compare();
});

test('planning names the available acceptance checks and dispatch reports the whole queue', () => {
    const team = board();
    team.createTeam({ tasks: Array.from({ length: 100 }, (_, i) => task('A' + i)) });
    for (const isLocal of [true, false]) {
        assert.match(team.buildPlanPrompt({ isLocal }), /required_checks.*test.*types.*lint.*build/);
        const wave = team.buildWaveDispatchPrompt({ isLocal });
        assert.equal(wave.readyCount, 100);
        assert.ok(wave.dispatchIds.length < 100);
    }
});

test('a saved board prompt never mixes current recipients, read marks or assignments into the old team', () => {
    const team = board(), memberId = 'builder-a';
    team.createTeam({ tasks: [task('A')] });
    team.sendMessage({ from: 'captain', to: memberId, content: 'original brief' });
    const snapshot = team.snapshot(), compact = team.snapshot({ compact: true });
    const text = team.renderBoardPrompt({ memberId });
    assert.match(text, /original brief/);
    team.readMailbox(memberId, { markAsRead: true });
    team.claimTask('A', memberId);
    team.sendMessage({ from: 'captain', to: memberId, content: 'new brief' });
    assert.match(team.renderBoardPrompt({ memberId }), /new brief/);
    assert.equal(team.renderBoardPrompt({ memberId, snapshot }), text);
    assert.doesNotMatch(team.renderBoardPrompt({ memberId, snapshot: compact }), /brief/);
    team.createTeam({ name: 'new team', tasks: [task('A')] });
    assert.equal(team.renderBoardPrompt({ memberId, snapshot }), text);
});
