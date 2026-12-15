import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditHistory, editSummary, inputReferenceChanges, referenceWarnings, reorderWorkflow, workflowDraft } from '../desktop/renderer/src/workflow-edit.js';

const simple = (id, prompt = '') => ({ id, title: id, kind: 'agent', prompt });
const flow = (extra = []) => ({ inputs: [], steps: [simple('a'), simple('b'), ...extra] });

test('moving swaps numbered references simultaneously, including whitespace, receipts, and defaults', () => {
    const source = flow([
        { id: 'check', kind: 'approval', message: '核对 {{步骤 1}}，{{ step2 | 第 2 项 }}。{{prev}} {{上一步}}' },
        { id: 'receipt', kind: 'command', command: '{{步骤1 回执}} {{step2Receipt}} {{step1|2}}' },
        { id: 'merge', kind: 'parallel', prompt: '{{step2}}', branches: [{ prompt: '{{步骤1}}' }, { prompt: '{{上一步}}' }] },
        { id: 'choose', kind: 'route', prompt: '{{ step 1 }}', routes: [{ label: '{{step1}}', when: '{{step2}}', to: 'b' }] },
        { id: 'final', kind: 'review', prompt: '{{step2}}' },
    ]);
    const original = structuredClone(source);
    const { steps, updated, focus } = reorderWorkflow(source, 1, 'up');
    assert.equal(steps[2].message, '核对 {{步骤 2}}，{{ step1 | 第 2 项 }}。{{prev}} {{上一步}}');
    assert.equal(steps[3].command, '{{步骤2 回执}} {{step1Receipt}} {{step2|2}}');
    assert.equal(steps[4].prompt, '{{step1}}');
    assert.deepEqual(steps[4].branches.map(b => b.prompt), ['{{步骤2}}', '{{上一步}}']);
    assert.equal(steps[5].prompt, '{{ step 2 }}');
    assert.deepEqual(steps[5].routes, source.steps[5].routes);
    assert.equal(steps[6].prompt, '{{step1}}');
    assert.equal(focus, 0);
    assert.equal(updated, 9);
    assert.deepEqual(source, original);
    assert.deepEqual(reorderWorkflow({ ...source, steps }, 0, 'down').steps, original.steps);
});

test('copy and delete shift references to later steps, not other text or out-of-range variables', () => {
    const source = flow([simple('end-note', '{{step2|第 2 次}} {{step12}} {{step01}} {{notes2}} {{步骤2回执}}')]);
    const copy = reorderWorkflow(source, 0, 'copy', 'clone');
    assert.deepEqual(copy.steps.map(s => s.id), ['a','clone','b','end-note']);
    assert.equal(copy.steps.at(-1).prompt, '{{step3|第 2 次}} {{step12}} {{step01}} {{notes2}} {{步骤3回执}}');
    assert.deepEqual(reorderWorkflow({ ...source, steps: copy.steps }, 1, 'delete').steps, source.steps);
    const wf = { inputs: [], steps: [...Array.from({ length: 12 }, (_, i) => simple('s' + i)), simple('finish', '{{step 1 2 | 12 }} {{步骤9}}')] };
    assert.equal(reorderWorkflow(wf, 0, 'copy', 'extra').steps.at(-1).prompt, '{{step 13 | 12 }} {{步骤10}}');
});

test('deleting a referenced destination is blocked before the old ordinal can silently rebind', () => {
    for (const dependent of [simple('c', '{{step2 | none}}'), { ...simple('c'), next: 'b' },
        { ...simple('c'), kind: 'route', routes: [{ to: 'b' }] }, simple('c', '{{步骤2回执}}')]) {
        const source = flow([dependent]);
        const r = reorderWorkflow(source, 1, 'delete');
        assert.equal(r.at, 2);
        assert.ok(r.blocked && !r.steps);
        assert.equal(source.steps.length, 3);
    }
    assert.ok(reorderWorkflow({ steps: [simple('a')] }, 0, 'delete').blocked);
    assert.ok(reorderWorkflow(flow(), 0, 'up').blocked);
    assert.throws(() => reorderWorkflow(flow(), 1, 'copy', 'a'));
});

test('preserve ambiguous input names, including collisions introduced by the new number', () => {
    for (const name of ['step1', 'step 1', 'step2', 'step 2']) {
        const wf = { ...flow([simple('c', '{{ step 1 }}')]), inputs: [{ name }] };
        assert.match(reorderWorkflow(wf, 1, 'up').blocked, /重名/);
    }
    const wf = { ...flow([simple('c', '{{步骤1回执}}')]), inputs: [{ name: '步骤1回执' }] };
    assert.equal(reorderWorkflow(wf, 1, 'up').steps[2].prompt, '{{步骤2回执}}');
});

test('imports have editable defaults, unique IDs, and no trusted file metadata', () => {
    let ids = 0;
    const raw = { path: 'outside.json', revision: 'untrusted', scope: 'user', overrides: true, steps: [
        simple('same'), simple('same'), { kind: 'route' }, { kind: 'parallel' },
    ] };
    const draft = workflowDraft(raw, () => 'id-' + ids++);
    assert.deepEqual(draft.inputs, []);
    assert.equal(new Set(draft.steps.map(s => s.id)).size, 4);
    for (const key of ['path','scope','overrides','revision']) assert.ok(!(key in draft));
    assert.equal(draft.steps[2].routes.length, 2);
    assert.equal(draft.steps[3].branches.length, 2);
    assert.equal(raw.steps[1].id, 'same');
});

test('input rename plans update interpolated values in one pass, and keep labels, fallback and literal text', () => {
    const wf = flow([
        { id: 'c', kind: 'parallel', prompt: '{{ 主题 | 主题 }}', branches: [{ title: '{{主题}}', prompt: '{{主 题}} {{上一步}}' }] },
        { id: 'd', kind: 'route', prompt: '主题 {{主题}}', routes: [{ label: '{{主题}}', when: '{{主题}}' }] },
        { id: 'e', kind: 'approval', message: '{{主题}}' },
    ]);
    wf.inputs = [{ name: '新名称' }];
    const { fields, updated } = inputReferenceChanges(wf, 0, '主题', '新名称');
    assert.equal(updated, 4);
    assert.deepEqual(fields.map(f => f.value), ['{{ 新名称 | 主题 }}', '{{新名称}} {{上一步}}', '主题 {{新名称}}', '{{新名称}}']);
    assert.equal(wf.steps[2].prompt, '{{ 主题 | 主题 }}');
    assert.equal(inputReferenceChanges(wf, 0, '主题', null).at, 2);
    wf.inputs.push({ name: '主 题' });
    assert.equal(inputReferenceChanges(wf, 0, '主题', '新名称').updated, 3);
    for (const invalid of ['主 题', 'step2', '上一步', '', '|', '}}'])
        assert.ok(inputReferenceChanges(wf, 0, '主题', invalid).blocked);
    assert.equal(inputReferenceChanges(wf, 0, '上一步', '普通输入').updated, 0);
});

test('missing imported step identities match the runtime fallback and preserve explicit targets', () => {
    const wf = workflowDraft({ steps: [{ next: 's2' }, { prompt: 'Hello' }] }, () => 'generated');
    assert.equal(wf.steps[0].next, wf.steps[1].id);
    assert.equal(wf.steps[0].id, 's1');
});

test('route checks recognize joins, fallbacks, cycles and a later numbered producer that actually runs first', () => {
    const wf = { inputs: [], steps: [
        { kind: 'route', id: 'choice', routes: [{ to: 'collect' }, { to: 'skip' }] },
        { ...simple('collect'), next: 'finish' },
        { ...simple('skip'), next: 'finish' },
        { ...simple('finish', '{{step2}} {{step3|unneeded}} {{step2}}'), next: 'choice' },
    ] };
    const issues = referenceWarnings(wf);
    assert.equal(issues.size, 1);
    assert.equal(issues.get(3).size, 1);
    assert.match([...issues.get(3)][0], /第 2 步/);
    wf.steps[2].next = 'collect';
    assert.equal(referenceWarnings(wf).size, 0);
    const backward = { inputs: [], steps: [
        { ...simple('launch'), next: 'get' },
        { ...simple('reader', '{{step3}}'), next: 'end' },
        { ...simple('get'), next: 'reader' },
    ] };
    assert.equal(referenceWarnings(backward).size, 0);
});

test('reference hints distinguish missing results, own results, invalid receipt sources and input names', () => {
    const wf = flow([simple('c', '{{步骤20}} {{step3}} {{step1Receipt}} {{step4}}')]);
    wf.inputs = [{ name: 'step4' }];
    const issues = [...referenceWarnings(wf).get(2)];
    assert.equal(issues.length, 3);
    assert.match(issues.join(' '), /命令回执/);
    assert.match(issues.join(' '), /超出/);
    assert.match(issues.join(' '), /首次/);
    assert.equal(referenceWarnings({ inputs: [], steps: [] }).size, 0);
});

test('history groups typing by field, supports structural undo and invalidates divergent redo', () => {
    const wf = flow();
    const h = createEditHistory(wf);
    assert.equal(h.dirty, false);
    for (const name of ['a','ab','abc']) h.record({ ...wf, name }, 'name');
    const moved = { name: 'abc', inputs: [], steps: reorderWorkflow(wf, 1, 'up').steps };
    h.record(moved);
    assert.equal(h.undo().name, 'abc');
    assert.deepEqual(h.undo(), wf);
    assert.equal(h.dirty, false);
    assert.equal(h.canRedo, true);
    assert.equal(h.redo().name, 'abc');
    h.record({ ...wf, name: 'new' });
    assert.equal(h.canRedo, false);
    assert.equal(h.undo().name, 'abc');
    assert.deepEqual(h.redo().steps, wf.steps);
    assert.equal(createEditHistory(wf, { incoming: true }).dirty, true);
});

test('bounded history drops older snapshots while the original dirty comparison survives', () => {
    const h = createEditHistory({ n: 0 }, { limit: 2 });
    for (let n = 1; n <= 5; n++) h.record({ n });
    h.undo();
    assert.equal(h.undo().n, 3);
    assert.ok(h.dirty && !h.canUndo);
    const big = createEditHistory({ n: '' }, { budget: 32 });
    big.record({ n: 'x'.repeat(60) });
    assert.ok(!big.canUndo && big.dirty);
});

test('review distinguishes moves, edits, copies and deletions without displaying private text', () => {
    const before = flow([simple('c')]);
    const after = { inputs: [{ name: 'private-field' }], steps: [simple('b','private-data'), simple('x'), simple('a')] };
    const summary = editSummary(before, after);
    assert.equal(summary.length, 5);
    assert.match(summary[1].note, /原第 2 步.*已编辑/);
    assert.equal(summary[2].note, '新增');
    assert.ok(summary.at(-1).removed);
    assert.doesNotMatch(JSON.stringify(summary), /private/);
});
