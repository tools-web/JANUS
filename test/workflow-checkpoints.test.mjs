import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkpointPlan, workflowDefinition, workflowTarget } from '../desktop/renderer/src/workflow-target.js';
import { workflowHistory } from '../desktop/renderer/src/workflow-history.js';
import { queueTransition } from '../desktop/renderer/src/run-policy.js';

const home = mkdtempSync(join(tmpdir(), 'janus-checkpoint-'));
const oldHome = process.env.SOLO_HOME;
process.env.SOLO_HOME = home;
after(() => {
    if (oldHome === undefined) delete process.env.SOLO_HOME; else process.env.SOLO_HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
});
const { newRun, runWorkflow, prepareWorkflowResume, recordRun, loadRuns } = await import('../src/workflow.js');
const { saveSession, loadSession } = await import('../src/session.js');
const { Manager } = await import('../desktop/main/manager.js');
const task = id => ({ id, title: id, kind: 'agent', prompt: id });
const command = { id: 'check', title: '核对', kind: 'command', command: 'fixture-only' };
const wf = { id: 'review-flow', name: '复核示例', inputs: [], scope: 'user', steps: [task('plan'), command, task('explain')] };
function driver(extra = {}) {
    const events = [], saved = [];
    return {
        events, saved, stopped: () => false, update: run => saved.push(structuredClone(run)),
        send: async (text, meta) => { events.push(['text', meta.index, text]); return { text: 'ok' }; },
        run: async cmd => { events.push(['command', cmd]); return { code: 0, output: 'ready' }; },
        approve: async () => { events.push(['approval']); return 'continue'; },
        ...extra,
    };
}

test('checkpoint plan is opt-in, sorted, tied to the reviewed definition and rejects malformed input', () => {
    assert.equal(Object.hasOwn(newRun(wf, {}), 'pauseBefore'), false);
    const pauseBefore = [2, 0];
    const run = newRun(wf, {}, { expectedDefinition: workflowDefinition(wf), pauseBefore });
    pauseBefore.pop();
    assert.deepEqual(run.pauseBefore, [0, 2]);
    assert.equal(run.expectedDefinition, undefined);
    for (const invalid of [[-1], [2, 2], [3], [0.1], ['0'], [null], '1', false, null, Array(1)])
        assert.throws(() => checkpointPlan(wf, invalid), /暂停/);
    for (const other of [{ id: 'race' }, { fcsScenario: {} }, { id: 'sentinel-fixture' }])
        assert.throws(() => checkpointPlan({ ...wf, ...other }, [1]), /暂停/);
    const changed = { ...wf, steps: [task('plan'), { ...command, command: 'changed' }, task('explain')] };
    assert.throws(() => newRun(changed, {}, { expectedDefinition: workflowDefinition(wf), pauseBefore: [1] }), /定义已变化/);
});

test('durable pause comes before the command and survives JSON storage without running it on reopen', async () => {
    const run = newRun(wf, {}, { pauseBefore: [1, 2] });
    const first = driver();
    assert.equal(await runWorkflow(run, first), 'paused');
    assert.equal(first.events.length, 1);
    assert.equal(run.index, 1);
    assert.deepEqual(run.statuses, ['done', 'waiting', 'pending']);
    assert.deepEqual(run.visits, [1]);
    assert.equal(run.execution, undefined);
    assert.equal(first.saved.at(-1).result, 'paused');
    saveSession({ id: 'checkpoint-1', messages: [], cwd: home, workflow: run });
    const restored = loadSession('checkpoint-1').workflow;
    const next = driver();
    assert.equal(await runWorkflow(restored, next), 'paused');
    assert.deepEqual(next.events, []);
    assert.deepEqual(next.saved, []);
    for (const opts of [{ action: 'skip' }, { fromIndex: 2 }])
        assert.throws(() => prepareWorkflowResume(restored, opts), /复核点/);
    next.continueCheckpoint = true;
    assert.equal(await runWorkflow(restored, next), 'paused');
    assert.deepEqual(next.events, [['command', 'fixture-only']]);
    assert.equal(restored.execution.receipts.length, 1);
    assert.equal(restored.index, 2);
    prepareWorkflowResume(restored, { guidance: '请用简短的中文说明' });
    assert.equal(await runWorkflow(restored, next), 'done');
    assert.deepEqual(restored.visits, [1, 1, 1]);
    assert.equal(restored.pendingGuidance, undefined);
    assert.match(next.events.at(-1)[2], /请用简短的中文说明/);
    assert.equal(restored.execution.receipts.length, 1);
});

test('a loop re-enters its checkpoint and continuation does not approve an approval step', async () => {
    const run = newRun({ ...wf, steps: [{ id: 'gate', title: '确认', kind: 'approval' },
        { ...task('work'), next: 'gate' }] }, {}, { pauseBefore: [0] });
    const d = driver();
    assert.equal(await runWorkflow(run, d), 'paused');
    assert.equal(d.events.length, 0);
    d.continueCheckpoint = true;
    assert.equal(await runWorkflow(run, d), 'paused');
    assert.deepEqual(d.events.map(row => row[0]), ['approval', 'text']);
    assert.deepEqual(run.visits, [1, 1]);
    assert.equal(run.index, 0);
    assert.equal(run.path.length, 2);
    d.approve = async () => 'stop';
    assert.equal(await runWorkflow(run, d), 'stopped');
    assert.deepEqual(run.visits, [2, 1]);
});

test('a requested stop wins over a pending checkpoint and a failed step never starts the next command', async () => {
    const paused = newRun(wf, {}, { pauseBefore: [0] });
    assert.equal(await runWorkflow(paused, driver({ stopped: () => true })), 'stopped');
    const run = newRun(wf, {}, { pauseBefore: [1] });
    const d = driver({ send: async () => { run.pauseNext = true; return { error: 'fixture failure' }; } });
    assert.equal(await runWorkflow(run, d), 'failed');
    assert.equal(run.pauseNext, undefined);
    assert.equal(run.index, 0);
    assert.deepEqual(d.events, []);
});

test('temporary pause follows the selected graph edge once, even when the next index is not adjacent', async () => {
    const run = newRun({ ...wf, steps: [{ ...task('first'), next: 'third' }, command, task('third'), task('last')] }, {});
    const d = driver({ send: async (_text, meta) => {
        if (meta.index === 0) run.pauseNext = true;
        return { text: 'done' };
    } });
    assert.equal(await runWorkflow(run, d), 'paused');
    assert.equal(run.index, 2);
    assert.equal(run.pauseNext, undefined);
    assert.equal(run.visits[2], undefined);
    d.continueCheckpoint = true;
    assert.equal(await runWorkflow(run, d), 'done');
    assert.equal(run.visits[2], 1);
    assert.equal(run.visits[3], 1);
    assert.deepEqual(d.events, []);
});

test('workflow history reports a pause and subsequent resume without counting review time', async () => {
    const run = newRun(wf, {}, { pauseBefore: [1] });
    await runWorkflow(run, driver());
    recordRun(run, { sessionId: 's1' });
    run.finished -= 600_000; run.started -= 600_000;
    run.resumedFrom = run.index;
    await runWorkflow(run, driver({ continueCheckpoint: true }));
    recordRun(run, { sessionId: 's1' });
    const history = workflowHistory(loadRuns(wf.id), [{ id: 's1', cwd: home }], { project: home });
    const paused = history.items.find(row => row.result === 'paused');
    assert.equal(paused.stoppedAt.index, 1);
    const done = history.items.find(row => row.result === 'done');
    assert.equal(done.resumedFrom, 1);
    assert.ok(done.minutes < 1);
    assert.ok(!JSON.stringify(history).includes('fixture-only'));
});

test('manager rejects delayed clicks, including an old visit to the same step, and rolls back failed pause writes', async () => {
    const run = newRun(wf, {});
    run.statuses[0] = 'running'; run.visits[0] = 1;
    const l = { id: 's', interactive: true, data: { workflow: run }, items: [],
        wf: { running: true, phase: 'running' }, attachmentAborts: new Set() };
    const manager = Object.assign(Object.create(Manager.prototype), { live: new Map([['s', l]]),
        ensure: async () => l, save() {}, emitState() {}, isBusy: () => false, startWorkflow: () => assert.fail('stale resume') });
    const key = () => workflowTarget({ sid: l.id, state: { workflow: manager.wfView(l) } }).key;
    const old = key();
    run.visits[0]++;
    assert.throws(() => manager.pauseAfterStep('s', old, true), /已变化/);
    const valid = key();
    manager.save = () => { throw new Error('fixture storage'); };
    assert.throws(() => manager.pauseAfterStep('s', valid, true), /storage/);
    assert.equal(run.pauseNext, undefined);
    manager.save = () => {};
    manager.pauseAfterStep('s', valid, true);
    assert.equal(run.pauseNext, true);
    assert.throws(() => manager.pauseAfterStep('s', valid, false), /已变化/);
    manager.pauseAfterStep('s', key(), false);
    assert.equal(run.pauseNext, false);
    run.result = 'paused'; run.statuses[0] = 'waiting'; l.wf = { running: false, phase: 'paused' };
    const earlierRun = key();
    run.revision = 2;
    await assert.rejects(manager.resumeWorkflow('s', { expected: earlierRun }), /已变化/);
    await assert.rejects(manager.resumeWorkflow('s'), /已变化/);
});

test('an unrelated chat turn ending while a checkpoint is open cannot drain the queue', () => {
    const view = { state: { workflow: { result: 'paused' } }, questions: [], perms: [], queue: [{}] };
    assert.equal(queueTransition(view, false, false, false), 'pause');
    assert.equal(queueTransition(view, true, false, false), 'pause');
    view.state.workflow.result = 'done';
    assert.equal(queueTransition(view, true, false, false), 'send');
});

test('ending at a checkpoint is final, fails closed on a stale click or write failure, and never invokes the next node', async () => {
    const run = newRun({ ...wf, id: 'exit-example' }, {}, { pauseBefore: [0] });
    const d = driver();
    assert.equal(await runWorkflow(run, d), 'paused');
    const l = { id: 'close', interactive: true, data: { workflow: run }, items: [],
        permissions: new Map(), questions: new Map(), agent: { backgroundAgents: [], bgWatch: new Map() } };
    const manager = Object.assign(Object.create(Manager.prototype), { live: new Map([[l.id, l]]), ensure: async () => l,
        sessionData: (_, patch) => ({ id: l.id, messages: [], ...patch }), saveSessionData: saveSession, emitState() {}, hooks: { emit() {} } });
    const key = workflowTarget({ sid: l.id, state: { workflow: manager.wfView(l) } }).key;
    assert.throws(() => manager.endCheckpoint(l.id, 'stale'), /变化/);
    l.questions.set('one', {});
    assert.throws(() => manager.endCheckpoint(l.id, key), /忙碌/);
    l.questions.clear();
    manager.saveSessionData = () => { throw new Error('fixture storage'); };
    assert.throws(() => manager.endCheckpoint(l.id, key), /storage/);
    assert.equal(l.data.workflow.result, 'paused');
    manager.saveSessionData = saveSession;
    manager.endCheckpoint(l.id, key);
    assert.equal(loadSession(l.id).workflow.result, 'cancelled');
    assert.equal(manager.wfView(l).phase, 'cancelled');
    assert.equal(loadRuns('exit-example').at(-1).result, 'cancelled');
    assert.throws(() => manager.endCheckpoint(l.id, key), /变化/);
    await assert.rejects(manager.resumeWorkflow(l.id), /已结束/);
    assert.equal(await runWorkflow(l.data.workflow, d), 'cancelled');
    assert.deepEqual(d.events, []);
});
