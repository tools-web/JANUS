import test from 'node:test';
import assert from 'node:assert/strict';
import { formAdditions, formScope, oldFormSnapshot, usableInput } from '../desktop/renderer/src/workflow-form.js';

const fields = [{ name: 'description', multiline: true }, { name: 'tone' }, { name: 'length' }];
const workflow = { scope: 'user', id: 'doc', name: '编辑', inputs: fields,
    steps: [{ id: 's1', kind: 'agent', title: '润色', prompt: 'revise' }] };

test('form identity separates project, scope, input schema and exact template revisions without persisting paths', async () => {
    const path = 'C:\\Projects\\Docs';
    const first = await formScope(workflow, path, fields);
    assert.match(first.key, /^[a-f0-9]{64}$/);
    assert.match(first.definition, /^[a-f0-9]{64}$/);
    assert.deepEqual(await formScope(structuredClone(workflow), path, fields), first);
    for (const other of [path.toLowerCase(), path + '2', 'ssh://abc/docs', 'ssh://def/docs'])
        assert.notEqual((await formScope(workflow, other, fields)).key, first.key);
    for (const changed of [{ scope: 'project' }, { id: 'doc-new' }])
        assert.notEqual((await formScope({ ...workflow, ...changed }, path, fields)).key, first.key);
    for (const changed of [{ name: '审阅' }, { steps: [{ ...workflow.steps[0], prompt: 'review' }] },
        { inputs: fields.slice(1) }]) {
        const next = await formScope({ ...workflow, ...changed }, path, fields);
        assert.equal(next.key, first.key);
        assert.notEqual(next.definition, first.definition);
    }
    assert.notEqual((await formScope(workflow, path, [...fields].reverse())).definition, first.definition);
    await assert.rejects(formScope(workflow, '', fields), /先选择项目/);
});

test('applying a preset is additive and keeps the latest text, spaces and selected flag order intact', () => {
    const current = ['', 'newer', ' '], selected = [2, 0];
    const source = { fields: [[0, 'many\nlines'], [1, 'old'], [2, 'replace?']], pauseBefore: [0, 1, 3] };
    const copy = structuredClone(source);
    assert.deepEqual(formAdditions(fields, current, 4, selected, source), {
        fields: [[0, 'many\nlines']], pauseBefore: [1, 3],
    });
    assert.deepEqual(source, copy);
    assert.deepEqual(current, ['', 'newer', ' ']);
    assert.deepEqual(selected, [2, 0]);
    for (const patch of [{ fields: [[3, 'bad']] }, { fields: [[0, 'a'], [0, 'b']] },
        { fields: [[1, 'a\nb']] }, { pauseBefore: [4] }, { pauseBefore: [-1] }])
        assert.throws(() => formAdditions(fields, current, 4, selected, { ...source, ...patch }), /已变化/);
    assert.equal(usableInput(fields[0], 'a'.repeat(16000)), true);
    assert.equal(usableInput(fields[0], 'a'.repeat(16001)), false);
    assert.equal(usableInput(fields[1], '\n'), false);
});

function fixture(data) {
    let value = data, changes = 0;
    const check = key => assert.equal(key, 'solo.wfLastInputs');
    return {
        getItem(key) { check(key); return value; },
        setItem(key, text) { check(key); changes++; value = text; },
        removeItem(key) { check(key); changes++; value = null; },
        read: () => value,
        changes: () => changes,
    };
}
test('legacy values are read only on demand, selected by own name, and erased only at the requested scope', () => {
    const a = 'doc\0A', b = 'doc\0B';
    const data = { [a]: { description: 'draft', tone: 'one\ntwo', hiddenInput: 'ignored' }, [b]: { description: 'other' } };
    const store = fixture(JSON.stringify(data));
    const first = oldFormSnapshot(store, 'doc', 'A', [...fields, { name: 'toString' }]);
    assert.deepEqual(first.fields, [[0, 'draft']]);
    assert.equal(first.count, 2);
    assert.equal(store.changes(), 0);
    assert.equal(oldFormSnapshot(store, 'doc', 'C', fields).found, false);
    first.remove();
    assert.equal(store.changes(), 1);
    assert.deepEqual(JSON.parse(store.read()), { [b]: data[b] });
    assert.throws(first.clear, /已变化/);
    assert.throws(first.unchanged, /已变化/);
    assert.throws(first.remove, /已变化/);
    oldFormSnapshot(store, 'doc', 'B', fields).remove();
    assert.equal(store.read(), null);
});

test('malformed legacy data survives reads and cannot be silently replaced during cleanup', () => {
    for (const raw of ['{oops', 'null', '[]']) {
        const store = fixture(raw);
        const state = oldFormSnapshot(store, 'doc', 'A', fields);
        assert.equal(state.count, null);
        assert.equal(state.found, false);
        assert.throws(state.remove, /已变化/);
        assert.equal(store.read(), raw);
        assert.equal(store.changes(), 0);
        state.clear();
        assert.equal(store.read(), null);
    }
});
