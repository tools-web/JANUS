import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inboxEntries, inboxResults, isActiveSession, liveActivity, needsAttention, projectKey, runActivity }
    from '../desktop/renderer/src/inbox-model.js';
import { canPauseAfterStep } from '../desktop/renderer/src/workflow-target.js';

const now = Date.UTC(2026, 11, 15, 8);
const hours = 3600_000;
const steps = [{ id: 'one', kind: 'approval' }, { id: 'two', kind: 'command', command: 'excluded-step-content' },
    { id: 'three', kind: 'agent' }];
const run = (result, extra = {}) => ({ result, index: 1, steps, ...extra });
const meta = (id, fields = {}) => ({ id, title: '项目 ' + id, cwd: 'C:\\Desk\\Atlas', updated: now - 100, ...fields });
const saved = (id, result, fields) => meta(id, { activity: runActivity(run(result)), ...fields });
const live = (id, fields) => meta(id, { activity: liveActivity(fields) });
const ids = list => list.map(row => row.id);

test('inbox shows one decision per session, prioritizes replies, and keeps queued items visible', () => {
    const rows = [
        saved('error', 'failed'), saved('ended', 'done'), meta('hidden', { archivedAt: now, waiting: true }),
        saved('gate', 'paused'), live('bg', { bgCommands: 2 }), meta('queue'),
        live('confirm', { permissionCount: 2, questionCount: 1, workflow: run('paused') }),
        meta('confirm', { updated: now - 1000 }), meta('idle'),
        live('refine', { subagentsSummary: { awaitingUser: 3 } }),
    ];
    const entries = inboxEntries(rows, { now, queued: new Map([['gate', 1], ['queue', 2], ['confirm', 3]]) });
    assert.deepEqual(ids(entries), ['confirm', 'refine', 'gate', 'queue', 'bg', 'error', 'ended']);
    assert.equal(entries[0].detail, '2 项权限 · 1 个问题 · 第 2/3 步 · 3 条排队');
    assert.equal(entries[2].type, 'checkpoint');
    assert.match(entries[2].detail, /1 条排队/);
    assert.deepEqual(inboxResults(entries).counts, { all: 7, waiting: 4, running: 1, recover: 1, finished: 1 });
    assert.ok(needsAttention(rows[6]));
    assert.ok(isActiveSession(rows[4]));
    assert.ok(!needsAttention(rows[4]));
    assert.ok(!isActiveSession(rows[0]));
});

test('background work takes precedence over a paused card and an old outcome cannot hide a new active run', () => {
    const rows = [
        live('busy', { bgAgents: 1, workflow: run('paused') }),
        live('current', { workflow: run('failed', { active: true }) }),
        live('answer', { questionCount: 1, bgCommands: 1 }),
    ];
    const entries = inboxEntries(rows, { now });
    assert.deepEqual(entries.map(r => [r.id, r.type]), [['answer', 'request'], ['busy', 'running'], ['current', 'running']]);
    assert.ok(!needsAttention(rows[0]) && isActiveSession(rows[1]));
});

test('inbox indexing handles Windows, UNC, POSIX and SSH projects without treating separate locations as one', () => {
    assert.equal(projectKey('C:\\Desk\\Atlas\\'), projectKey('c:/desk/ATLAS'));
    assert.equal(projectKey('\\\\Host\\Share\\'), projectKey('//host/share'));
    assert.notEqual(projectKey('/Tmp'), projectKey('/tmp'));
    assert.notEqual(projectKey('ssh://lab/Tmp'), projectKey('ssh://lab/tmp'));
    assert.notEqual(projectKey('ssh://lab/Tmp'), projectKey('/Tmp'));
    assert.equal(projectKey('ssh://%E4/root'), 'ssh://%E4/root');
    const entries = inboxEntries([
        saved('one', 'paused', { workflow: '交付检查' }),
        saved('two', 'failed', { workflow: '交付检查' }),
        saved('three', 'done', { workflow: '交付检查', cwd: 'ssh://lab/Atlas' }),
    ], { now });
    const data = inboxResults(entries, { project: 'c:/DESK/atlas/', filter: 'recover', query: '  AtLas  检查 ' });
    assert.deepEqual(ids(data.rows), ['two']);
    assert.deepEqual(data.counts, { all: 2, waiting: 1, recover: 1, running: 0, finished: 0 });
    assert.deepEqual(ids(inboxResults(entries, { query: '复核 One' }).rows), ['one']);
});

test('stale recovery snapshots, repaired live sessions, old results and unread messages do not conflict', () => {
    const rows = [
        meta('changed'), live('repaired', {}), live('goal', {}), meta('persisted'),
        saved('old', 'done', { updated: now - 73 * hours }),
        meta('expired', { updated: now - 74 * hours }), meta('new'), meta('stopped'),
    ];
    const interrupted = [
        { id: 'changed', updated: now - 200 }, { id: 'repaired', updated: now },
        { id: 'goal', updated: now, reason: 'active_goal' },
        { id: 'persisted', updated: now, awaitingSubagents: 2 },
        { id: 'expired', updated: now - 74 * hours },
        { id: 'stopped', updated: now, pendingTools: 3 },
    ];
    const list = inboxEntries(rows, { now, interrupted, unread: new Set(['new']) });
    assert.deepEqual(ids(list), ['persisted', 'goal', 'stopped', 'new']);
    assert.equal(list[1].label, '目标未完成');
    assert.equal(list[2].detail, '3 步待核对');
    assert.equal(list[3].label, '有新动态');
});

test('only scalar status and counts cross the index and inbox boundary', () => {
    const state = { workflow: run('paused', { inputs: { name: 'excluded-input' }, outputs: ['excluded-body'] }),
        permissionCount: -1, questionCount: 1.1, bgCommands: Infinity, details: 'excluded-request' };
    const activity = liveActivity(state);
    assert.equal(activity.background + activity.questions + activity.permissions, 0);
    const entries = inboxEntries([meta('read', { activity, messages: ['excluded-message'] })], { now });
    assert.doesNotMatch(JSON.stringify({ activity, entries }), /excluded/);
    assert.equal(runActivity(run('done', { index: 300 })).step, 0);
    assert.equal(runActivity(run('stopped', { id: 'race' })).managed, true);
    assert.equal(runActivity(undefined).outcome, '');
});

test('temporary pauses are only offered with a next node, for interactive unmanaged workflows', () => {
    const running = { id: 'plain', active: true, phase: 'running', index: 0, steps: [{ status: 'waiting' }, {}] };
    assert.ok(canPauseAfterStep(running));
    for (const change of [{ scheduled: true }, { managedEnvironment: true }, { id: 'race' }, { id: 'sentinel-managed' }, { active: false }, { phase: 'stopping' },
        { result: 'paused' }, { steps: [{ status: 'running' }] }, { steps: [{ status: 'running', next: 'end' }, {}] }])
        assert.equal(canPauseAfterStep({ ...running, ...change }), false);
    assert.ok(canPauseAfterStep({ ...running, steps: [{ status: 'running', next: 'start' }] }));
});

const home = fs.mkdtempSync(join(tmpdir(), 'janus-inbox-'));
const prior = process.env.SOLO_HOME;
process.env.SOLO_HOME = home;
after(() => {
    if (prior === undefined) delete process.env.SOLO_HOME; else process.env.SOLO_HOME = prior;
    fs.rmSync(home, { recursive: true, force: true });
});
const { listSessions, listInterruptedSessions, saveSession, saveSessionAsync } = await import('../src/session.js');
const dir = join(home, 'sessions');
const interruptedDoc = { id: '20261215-090000-index', messages: [{ role: 'assistant',
    content: [{ type: 'tool_use', input: { note: 'excluded-tool-argument' } }] }], cwd: 'C:\\Demo', title: 'test', updated: now };

test('older indexes migrate once, refreshes use summaries and edits invalidate them', async t => {
    fs.mkdirSync(dir, { recursive: true });
    const name = interruptedDoc.id + '.json';
    const file = join(dir, name);
    fs.writeFileSync(file, JSON.stringify(interruptedDoc));
    const { mtimeMs, size } = fs.statSync(file);
    fs.writeFileSync(join(home, 'sessions-index.json'), JSON.stringify({ [name]: {
        mtimeMs, size, meta: { id: interruptedDoc.id, updated: now, title: 'test', cwd: interruptedDoc.cwd },
    } }));
    const read = fs.readFileSync;
    let reads = 0;
    t.mock.method(fs, 'readFileSync', function (p, ...args) {
        if (p === file) reads++;
        return read.call(fs, p, ...args);
    });
    assert.deepEqual(listInterruptedSessions({ now, eligible: () => false }), []);
    assert.deepEqual(listInterruptedSessions({ now: now + 90 * hours }), []);
    assert.equal(reads, 0);
    const rows = listInterruptedSessions({ now });
    assert.equal(rows[0].reason, 'pending_tool_use');
    assert.equal(rows[0].pendingTools, 1);
    assert.doesNotMatch(JSON.stringify(rows), /excluded/);
    assert.deepEqual(listInterruptedSessions({ now }), rows);
    assert.equal(reads, 1);
    fs.writeFileSync(file, JSON.stringify({ ...interruptedDoc, messages: [] }));
    assert.deepEqual(listInterruptedSessions({ now }), []);
    assert.equal(reads, 2);
    saveSession(interruptedDoc);
    assert.equal(listInterruptedSessions()[0].pendingTools, 1);
    await saveSessionAsync({ ...interruptedDoc, messages: [{ role: 'user', content: [{ type: 'text', text: 'ready' }] }] });
    assert.deepEqual(listInterruptedSessions(), []);
    assert.equal(reads, 2);
});

test('a command-only paused workflow survives index projection without commands or inputs', () => {
    const id = '20261215-100000-inbox';
    saveSession({ id, cwd: 'C:\\Demo', messages: [], workflow: {
        workflow: { name: '交付核对', id: 'doc', inputs: [], steps }, statuses: ['done', 'waiting', 'pending'],
        started: now, result: 'paused', index: 1, inputs: { note: 'excluded-input' },
    } });
    const row = listSessions().find(r => r.id === id);
    assert.equal(row.workflow, '交付核对');
    assert.equal(row.activity.outcome, 'paused');
    assert.equal(row.activity.step, 2);
    assert.doesNotMatch(JSON.stringify(row), /excluded/);
    assert.equal(inboxEntries([row])[0].type, 'checkpoint');
});

test('older sessions with held messages stay reachable without scanning every conversation body', () => {
    const archived = '20230101-000000-old';
    const sample = { cwd: 'C:/Fixture', messages: [{ role: 'user', content: [{ type:'text', text:'check' }] }] };
    saveSession({ ...sample, id: archived });
    for (let n = 0; n < 310; n++) saveSession({ ...sample, id: '20271231-100001-' + n });
    const recent = listSessions(undefined,500);
    assert.equal(recent.length,300);
    assert.ok(!recent.some(s=>s.id===archived));
    const include = [archived,archived,undefined,{},'../not-a-session','missing'];
    const expanded = listSessions(undefined,500,undefined,include);
    assert.equal(expanded.length,301);
    assert.equal(expanded.filter(s=>s.id===archived).length,1);
    assert.equal(inboxEntries(expanded,{held:new Map([[archived,1]])})[0].id,archived);
    assert.equal(listSessions('C:/Other',500,undefined,include).length,0);
});
