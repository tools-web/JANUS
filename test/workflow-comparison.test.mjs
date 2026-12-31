import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workflowHistory, workflowRunSummaries } from '../desktop/renderer/src/workflow-history.js';
import { compareWorkflowRuns, elapsedLabel } from '../desktop/renderer/src/workflow-compare.js';

const home = mkdtempSync(join(tmpdir(), 'janus-run-diff-'));
process.env.SOLO_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { recordRun, loadRuns } = await import('../src/workflow.js');
const sessions = [{ id: 'a', cwd: 'C:/Atlas' }, { id: 'b', cwd: 'c:\\atlas\\' }, { id: 'c', cwd: 'C:/Other' }];
const view = data => workflowHistory(data, sessions, { scope: 'all' }).items;
const step = (id, status = 'done', visits = 1) => ({ id, status, visits });
const row = (steps, extra) => view([{ steps, ...extra }])[0];

test('a resumed snapshot identifies the same run and excludes time spent at a checkpoint', () => {
    const run = {
        workflow: { id: 'docs', name: 'Docs', scope: 'user', steps: [{ id: 'intro' }, { id: 'export' }] },
        inputs: { text: 'private-input' }, started: 1000, finished: 4000, statuses: ['done', 'waiting'],
        index: 1, notes: ['private-note'], visits: [1, 0], path: [{ from: 0, to: 1, label: 'private-route' }], result: 'paused',
    };
    recordRun(run, { sessionId: 'a' });
    recordRun({ ...run, pausedMs: 30000, finished: 36500, statuses: ['done', 'done'], result: 'done', visits: [1, 2], resumedFrom: 1 }, { sessionId: 'a' });
    const data = loadRuns('docs');
    assert.equal(data[0].steps[0].note, 'private-note');
    const summaries = workflowRunSummaries(data);
    assert.deepEqual(workflowRunSummaries(summaries), summaries);
    assert.doesNotMatch(JSON.stringify(summaries), /private-|path|inputs|note/);
    const [target, base] = view(summaries);
    assert.equal(target.durationMs, 5500);
    assert.equal(base.stoppedAt.id, 'export');
    assert.equal(target.resumed, true);
    const diff = compareWorkflowRuns(base, target);
    assert.equal(diff.sameRun, true);
    assert.equal(diff.template, 'same');
    assert.equal(diff.changed, 1);
    assert.equal(diff.rows[1].visits, true);
    assert.equal(diff.rows[1].status, true);
    recordRun({ ...run, workflow: { ...run.workflow, name: 'Revised' }, started: 40000, finished: 41000 }, { sessionId: 'a' });
    const revised = view(loadRuns('docs'))[0];
    assert.equal(compareWorkflowRuns(base, revised).template, 'different');
    assert.equal(compareWorkflowRuns(base, revised).sameRun, false);
});

test('missing metadata is unknown and matching session alone cannot prove continuity', () => {
    const old = row([step('ok')], { at: 5, sessionId: 'a' });
    const target = row([step('ok')], { at: 10, sessionId: 'a', runStartedAt: 2 });
    assert.equal(compareWorkflowRuns(old, target).sameRun, false);
    assert.equal(compareWorkflowRuns(old, target).template, 'unknown');
    assert.equal(compareWorkflowRuns(old, row([], { sessionId: 'b' })).projects, 'same');
    assert.equal(compareWorkflowRuns(old, row([], { sessionId: 'c' })).projects, 'different');
    assert.equal(compareWorkflowRuns(old, row([])).projects, 'unknown');
    assert.equal(compareWorkflowRuns(target, { ...target, runStartedAt: 3 }).sameRun, false);
    assert.equal(compareWorkflowRuns(target, { ...target, sessionId: 'b' }).sameRun, false);
    assert.equal(compareWorkflowRuns({ ...target, definitionHash: 'a'.repeat(64) }, { ...target, definitionHash: 'b'.repeat(64) }).sameRun, false);
});

test('aligns by unique IDs, reports moves, visits and one-sided nodes in both directions', () => {
    const before = row([step('a'), step('b'), step('c'), step('d')]);
    const after = row([step('b'), step('a', 'failed'), step('c', 'done', 3), step('e')]);
    const diff = compareWorkflowRuns(before, after);
    assert.deepEqual(diff.rows.map(s => [s.id, s.kind]), [['b','changed'],['a','changed'],['c','changed'],['e','target'],['d','base']]);
    assert.deepEqual(diff.rows.map(s => s.position), [true, true, false, undefined, undefined]);
    assert.equal(diff.changed, 3);
    assert.equal(diff.unmatched, 2);
    const reversed = compareWorkflowRuns(after, before);
    assert.equal(reversed.rows.find(s => s.id === 'e').kind, 'base');
    assert.equal(reversed.rows.find(s => s.id === 'd').kind, 'target');
    assert.deepEqual(compareWorkflowRuns(before, before).rows.map(s => s.kind), Array(4).fill('same'));
});

test('never pairs a duplicate, a missing ID, control codes, or two IDs sharing a clipped prefix', () => {
    const prefix = 'x'.repeat(160);
    const source = row([step('check'), step('check'), step(prefix + 'a'), null, step('未命名节点'), step('a\nb')]);
    const other = row([step('check'), step(prefix + 'b'), step('未命名节点'), step('   ')]);
    const diff = compareWorkflowRuns(source, other);
    assert.equal(diff.rows.filter(r => r.kind === 'ambiguous').length, 8);
    assert.deepEqual(diff.rows.filter(r => r.before && r.after).map(r => r.id), ['未命名节点']);
    assert.equal(diff.unmatched, 0);
    const partial = compareWorkflowRuns(row([{ id: 'check' }]), row([step('check', 'done', 0)]));
    assert.equal(partial.rows[0].kind, 'incomplete');
    assert.equal(partial.changed, 0);
    assert.equal(partial.uncertain, 1);
});

test('metadata projection rejects nested content, caps inputs and retains pause indexes', () => {
    const invalid = { secret: 'private-value' };
    const entry = {
        sessionId: '../private-value', definitionHash: invalid, at: 22, runStartedAt: 24, durationMs: -1,
        result: 'paused', pausedAt: 1, resumed: invalid, path: invalid, notes: invalid,
        steps: [null, step('two', 'waiting', 0), step(invalid, invalid, invalid), ...Array(128).fill(step('more'))],
    };
    const data = workflowRunSummaries([...Array(31).fill(entry)]);
    assert.equal(data.length, 30);
    assert.equal(data[0].steps.length, 128);
    assert.equal(data[0].truncated, true);
    assert.equal(data[0].runStartedAt, null);
    assert.equal(data[0].durationMs, null);
    assert.equal(data[0].definitionHash, null);
    assert.equal(data[0].resumed, false);
    assert.doesNotMatch(JSON.stringify(data), /private-value|secret/);
    assert.equal(view(data)[0].stoppedAt.index, 1);
    assert.equal(compareWorkflowRuns(view(data)[0], row([])).truncated, true);
    assert.deepEqual(workflowRunSummaries({}), []);
});

test('time labels keep short runs visible and avoid false precision for historical rows', () => {
    assert.equal(elapsedLabel({ durationMs: 870 }), '870 毫秒');
    assert.equal(elapsedLabel({ durationMs: 59990 }), '59.9 秒');
    assert.equal(elapsedLabel({ durationMs: 61303 }), '1 分 1 秒');
    assert.equal(elapsedLabel({ minutes: 0 }), '不足 0.1 分钟');
    assert.equal(elapsedLabel({ minutes: 1.4 }), '约 1.4 分钟');
    assert.equal(elapsedLabel({}), '未知');
});

test('history, the step list and the activity graph agree on legacy run statuses', async () => {
    const { stepStatus } = await import('../desktop/renderer/src/workflow-status.js');
    const aliases = [' completed ', 'SUCCEEDED', 'error', 'canceled', 'resuming', 'skipped', 'invalid'];
    const statuses = ['done', 'done', 'failed', 'cancelled', 'resumed', 'skipped', 'unknown'];
    const [row] = workflowRunSummaries([{ result: 'aborted', steps: aliases.map((status, i) => ({ id: String(i), status })) }]);
    assert.deepEqual(row.steps.map(s => s.status), statuses);
    assert.equal(row.result, 'stopped');
    assert.deepEqual(aliases.map(value => stepStatus(value, 'unknown')), statuses);
    for (const v of [null, {}, 'constructor', 'toString', '']) assert.equal(stepStatus(v), 'pending');
});
