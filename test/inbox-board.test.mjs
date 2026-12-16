import test from 'node:test';
import assert from 'node:assert/strict';
import { boardColumns, boardNeighbor } from '../desktop/renderer/src/inbox-board.js';
import { inboxEntries, inboxResults, liveActivity, runActivity } from '../desktop/renderer/src/inbox-model.js';

const buckets = ['waiting', 'running', 'recover', 'finished'];
const row = (bucket, id, managed = false) => Object.freeze({ bucket, id, managed });
const ids = rows => rows.map(r => r.id);
const now = Date.UTC(2026, 11, 16);

test('fixed columns keep incoming priority order, managed rows and empty states', () => {
    const rows = Object.freeze([
        row('finished', 'f'), row('waiting', 'z'), row('recover', 'r'),
        row('waiting', 'locked', true), row('waiting', 'a'),
    ]);
    const expected = [
        { id: 'waiting', total: 3, rows: [rows[1], rows[3], rows[4]] },
        { id: 'running', total: 0, rows: [] },
        { id: 'recover', total: 1, rows: [rows[2]] },
        { id: 'finished', total: 1, rows: [rows[0]] },
    ];
    assert.deepEqual(boardColumns(rows), expected);
    assert.deepEqual(boardColumns([]), buckets.map(id => ({ id, total: 0, rows: [] })));
    for (const column of expected)
        assert.deepEqual(boardColumns(rows, { filter: column.id }), [column]);
});

test('limits apply independently after grouping, with totals before truncation', () => {
    const rows = Object.freeze(Array.from({ length: 17 }, (_, i) =>
        buckets.map(bucket => row(bucket, bucket + i))).flat());
    const limits = Object.freeze({ waiting: 2, running: 15, recover: Number.MAX_SAFE_INTEGER });
    const columns = boardColumns(rows, { limits });
    assert.deepEqual(columns.map(c => c.total), [17, 17, 17, 17]);
    assert.deepEqual(columns.map(c => c.rows.length), [2, 15, 17, 12]);
    assert.deepEqual(ids(columns[0].rows), ['waiting0', 'waiting1']);
    assert.deepEqual(boardColumns(rows, { filter: 'running', limits }), [columns[1]]);
    assert.deepEqual(boardColumns(rows).map(c => c.rows.length), [12, 12, 12, 12]);
    for (const waiting of [0, -1, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '5', true, null]) {
        const [first] = boardColumns(rows, { limits: { waiting } });
        assert.equal(first.rows.length, 12);
        assert.equal(first.rows.at(-1).id, 'waiting11');
        assert.equal(first.total, 17);
    }
});

test('vertical movement stays on visible actionable rows and never wraps', () => {
    const columns = boardColumns([
        row('waiting', 'start', true), row('waiting', 'one'), row('waiting', 'middle', true),
        row('waiting', 'two'), row('waiting', 'last', true), row('waiting', 'hidden'), row('running', 'other'),
    ], { limits: { waiting: 5 } });
    assert.equal(boardNeighbor(columns, 'one', 'ArrowDown'), 'two');
    assert.equal(boardNeighbor(columns, 'two', 'ArrowUp'), 'one');
    assert.equal(boardNeighbor(columns, 'one', 'ArrowUp'), null);
    assert.equal(boardNeighbor(columns, 'two', 'ArrowDown'), null);
    assert.equal(boardNeighbor(columns, 'middle', 'ArrowDown'), null);
    assert.equal(boardNeighbor(columns, 'hidden', 'ArrowRight'), null);
    assert.equal(boardNeighbor(columns, 'missing', 'ArrowLeft'), null);
    assert.equal(boardNeighbor(columns, 'one', 'Enter'), null);
    assert.equal(boardNeighbor([], 'one', 'ArrowDown'), null);
});

test('horizontal movement uses actionable indices, skips unavailable columns and clamps to the last action', () => {
    const rows = [
        row('waiting', 'blocked', true), row('waiting', 'w1'), row('waiting', 'w2'), row('waiting', 'w3'),
        row('running', 'disabled', true), row('running', 'offscreen'),
        row('recover', 'r1'), row('recover', 'managed', true), row('recover', 'r2'), row('finished', 'f1'),
    ];
    const columns = boardColumns(rows, { limits: { running: 1 } });
    for (const column of columns) { Object.freeze(column.rows); Object.freeze(column); }
    Object.freeze(columns);
    assert.equal(boardNeighbor(columns, 'w1', 'ArrowRight'), 'r1');
    assert.equal(boardNeighbor(columns, 'w2', 'ArrowRight'), 'r2');
    assert.equal(boardNeighbor(columns, 'w3', 'ArrowRight'), 'r2');
    assert.equal(boardNeighbor(columns, 'r2', 'ArrowLeft'), 'w2');
    assert.equal(boardNeighbor(columns, 'r2', 'ArrowRight'), 'f1');
    assert.equal(boardNeighbor(columns, 'w1', 'ArrowLeft'), null);
    assert.equal(boardNeighbor(columns, 'f1', 'ArrowRight'), null);
    const sparse = boardColumns(rows.filter(r => r.bucket !== 'running'));
    assert.equal(boardNeighbor(sparse, 'r1', 'ArrowLeft'), 'w1');
    assert.equal(boardNeighbor(boardColumns(rows, { filter: 'recover' }), 'r1', 'ArrowLeft'), null);
});

test('one status follows the visible grid and skips disabled cards without wrapping', () => {
    const columns = boardColumns(Array.from({ length: 11 }, (_, i) => row('running', String(i), i === 1 || i === 4)),
        { filter: 'running' });
    assert.equal(boardNeighbor(columns, '0', 'ArrowRight', 4), '2');
    assert.equal(boardNeighbor(columns, '2', 'ArrowLeft', 4), '0');
    assert.equal(boardNeighbor(columns, '0', 'ArrowDown', 4), '8');
    assert.equal(boardNeighbor(columns, '8', 'ArrowUp', 4), '0');
    assert.equal(boardNeighbor(columns, '3', 'ArrowRight', 4), null);
    assert.equal(boardNeighbor(columns, '8', 'ArrowLeft', 4), null);
    assert.equal(boardNeighbor(columns, '7', 'ArrowDown', 4), null);
    assert.equal(boardNeighbor(columns, '2', 'ArrowDown', 2), '6');
    assert.equal(boardNeighbor(columns, '2', 'ArrowDown', 1), '3');
});

test('progress is one-based and present in both the card data and the accessible detail', () => {
    const steps = [{}, {}, {}];
    const entries = inboxEntries([
        { id: 'first', activity: runActivity({ result: 'paused', steps, index: 0 }) },
        { id: 'last', activity: liveActivity({ workflow: { active: true, steps, index: 2 } }) },
        { id: 'idle', running: true },
    ], { now });
    const [waiting, running] = boardColumns(entries);
    assert.deepEqual(waiting.rows.map(r => [r.step, r.total]), [[1, 3]]);
    assert.match(waiting.rows[0].detail, /第 1\/3 步/);
    const last = running.rows.find(r => r.id === 'last');
    assert.deepEqual([last.step, last.total], [3, 3]);
    assert.match(last.detail, /第 3\/3 步/);
    const idle = running.rows.find(r => r.id === 'idle');
    assert.deepEqual([idle.step, idle.total], [0, 0]);
    assert.doesNotMatch(idle.detail, /第 .* 步/);
});

test('bad persisted progress never creates a bogus step counter or leaks text in the row stamp', () => {
    const bad = [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, '2', 'excluded-body', null, undefined];
    for (const [step, total] of [[4, 3], ...bad.map(n => [n, 3]), ...bad.map(n => [1, n])]) {
        const activity = Object.freeze({ step, total, outcome: 'paused', managed: false });
        const [entry] = inboxEntries([{ id: 'invalid', activity }], { now });
        assert.equal(entry.step, 0);
        assert.equal(entry.total, total === 3 ? 3 : 0);
        assert.doesNotMatch(entry.detail, /第 .* 步/);
        assert.doesNotMatch(JSON.stringify(entry), /excluded-body/);
    }
});

test('invalid permission and question counts cannot create an actionable request or enter the stamp', () => {
    const activity = Object.freeze({ permissions: 'excluded-permission', questions: 'excluded-question' });
    const [entry] = inboxEntries([{ id: 'running', running: true, activity }], { now });
    assert.equal(entry.bucket, 'running');
    assert.doesNotMatch(JSON.stringify(entry), /excluded/);
});

test('invalid background counts, recovery counters and outcomes stay out of labels and stamps', () => {
    const activity = { background: 'excluded-background', outcome: 'excluded-outcome' };
    const interrupted = [{ id: 'a', updated: now, pendingTools: 'excluded-pending' }];
    const entries = inboxEntries([{ id: 'a', activity }, { id: 'b', activity }], { now, interrupted });
    assert.deepEqual(entries.map(r => r.type), ['stopped']);
    assert.doesNotMatch(JSON.stringify(entries), /excluded/);
});

test('project and multi-word search restrict columns before paging without exposing session bodies', () => {
    const cwd = 'D:\\Work\\Atlas';
    const run = { active: true, index: 0, steps: [{ prompt: 'excluded-prompt', command: 'excluded-command' }],
        inputs: { topic: 'excluded-input' }, outputs: ['excluded-output'] };
    const session = (id, fields = {}) => Object.freeze({
        id, title: '文稿 Review', cwd, updated: now, workflow: '交付检查',
        messages: ['excluded-message'], activity: liveActivity({ workflow: run }), ...fields,
    });
    const entries = inboxEntries(Object.freeze([
        session('a'), session('b'), session('wait', { waiting: true }), session('other', { cwd: 'E:/Work/Atlas' }),
        session('wrong-title', { title: '文稿' }), session('wrong-flow', { workflow: '整理提纲' }),
    ]), { now });
    const result = inboxResults(entries, { project: 'd:/work/ATLAS/', query: '  交付  REVIEW  ' });
    const columns = boardColumns(result.rows, { limits: { running: 1 } });
    assert.deepEqual(columns.map(c => c.total), [1, 2, 0, 0]);
    assert.deepEqual(columns.map(c => ids(c.rows)), [['wait'], ['a'], [], []]);
    assert.deepEqual(ids(result.rows), ['wait', 'a', 'b']);
    assert.deepEqual(inboxResults(entries, { query: 'excluded' }).rows, []);
    assert.doesNotMatch(JSON.stringify({ entries, columns }), /excluded/);
});
