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

function captain(run) {
    const options = { cwd: home, system: 'Offline', tools: [], persistMemory: false, workDomain: () => 'coding',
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
