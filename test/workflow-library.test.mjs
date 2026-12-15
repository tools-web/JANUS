import assert from 'node:assert/strict';
import test from 'node:test';
import { filterWorkflowCatalog, loadPinnedWorkflows, savePinnedWorkflows, togglePinnedWorkflow, WF_PINS_KEY } from '../desktop/renderer/src/workflow-catalog.js';

const fixtures = [
    { id: 'check', name: '文档交付', description: 'review DOCS', scope: 'user', inputs: [{ name: '主题' }],
        steps: [{ title: '核对内容', kind: 'approval' }, { title: '进入分支', kind: 'route' }] },
    { id: 'notes', name: '整理文档', description: '本周', scope: 'builtin', inputs: [],
        steps: [{ title: '核对格式', kind: 'command' }] },
    { id: 'outline', name: '提纲', scope: 'project', inputs: [], steps: [{ title: '检查开头', kind: 'approval' }] },
];
test('each word can match a different visible field without reading prompt or command content', () => {
    const step = { title: 'Proof', get prompt() { assert.fail('read prompt'); }, get command() { assert.fail('read command'); } };
    const data = [...fixtures, { id: 'untouched', name: 'Files', steps: [step] }];
    assert.deepEqual(filterWorkflowCatalog(data, { query: ' 核对   文档 ' }).items, fixtures.slice(0,2));
    assert.deepEqual(filterWorkflowCatalog(data, { query: '核对 docs  文档' }).items, [fixtures[0]]);
    assert.deepEqual(filterWorkflowCatalog(data, { query: 'FILES proof' }).items, [data[3]]);
    assert.equal(filterWorkflowCatalog(data, { query: 'untouched' }).matched, 0);
    assert.equal(filterWorkflowCatalog(data, { query: '主题' }).matched, 0);
});

test('structure, source and favorites intersect and preserve order', () => {
    const choose = (filters, more) => filterWorkflowCatalog(fixtures, { filters, ...more });
    assert.deepEqual(choose(['approval']).items, [fixtures[0],fixtures[2]]);
    assert.deepEqual(choose(['withInput','approval','branch','withoutCommand']).items, [fixtures[0]]);
    assert.deepEqual(choose(['pinned','approval'], { pinned:['outline','check'], source:'user' }).items, [fixtures[0]]);
    assert.deepEqual(choose(['withoutCommand']).counts, { all:2, builtin:0, user:1, project:1 });
    assert.equal(choose(['pinned']).matched, 0);
    assert.equal(choose(['withoutCommand'], { query:'文档 核对', source:'builtin' }).matched, 0);
});

function store(ids) {
    let raw = JSON.stringify(ids);
    return {
        getItem(key) { assert.equal(key,WF_PINS_KEY); return raw; },
        setItem(key,value) { assert.equal(key,WF_PINS_KEY); raw = value; },
    };
}
test('a full collection does not quietly drop another project favorite', () => {
    const ids = Array.from({ length: 50 }, (_, i) => 'doc-' + i);
    const memory = store(ids);
    const pending = togglePinnedWorkflow('new', memory);
    assert.equal(pending.limit,true);
    assert.deepEqual(loadPinnedWorkflows(memory),ids);
    assert.equal(togglePinnedWorkflow('new', memory, { replace: true }).limit, true);
    assert.deepEqual(savePinnedWorkflows(['add', ...ids], memory), ids);
    assert.equal(togglePinnedWorkflow('new', memory, { expected: pending.ids, replace: true }).pinned, true);
    assert.deepEqual(loadPinnedWorkflows(memory), ['new', ...ids.slice(0,49)]);
    const changed = store(ids);
    togglePinnedWorkflow(ids[0],changed);
    assert.match(togglePinnedWorkflow('new', changed, { expected: pending.ids, replace: true }).error, /变化/);
    assert.deepEqual(loadPinnedWorkflows(changed),ids.slice(1));
});

test('a stale button refreshes instead of reversing an edit made in another window', () => {
    const memory = store(['a', 'b']);
    const result = togglePinnedWorkflow('a', memory, { expected: ['b'] });
    assert.match(result.error, /变化/);
    assert.deepEqual(result.ids, ['a', 'b']);
    assert.deepEqual(loadPinnedWorkflows(memory), result.ids);
});

test('malformed and unavailable pin storage cannot be mistaken for successful updates', () => {
    const broken = store(['prior']);
    broken.setItem(WF_PINS_KEY,'corrupt');
    assert.ok(togglePinnedWorkflow('add',broken).error);
    assert.equal(broken.getItem(WF_PINS_KEY),'corrupt');
    const quota = store(['prior']);
    quota.setItem = () => { throw new Error('quota'); };
    assert.ok(togglePinnedWorkflow('add',quota).error);
    assert.deepEqual(loadPinnedWorkflows(quota),['prior']);
    assert.ok(togglePinnedWorkflow('add',null).error);
    assert.ok(togglePinnedWorkflow('add',{ getItem() { throw new Error('read'); } }).error);
});
