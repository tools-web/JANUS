import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(tmpdir(), 'janus-edit-tests-'));
process.env.SOLO_HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { saveWorkflowEdit, removeWorkflowEdit } = await import('../desktop/main/workflow-edits.js');
const { loadWorkflows, fill, stepVars } = await import('../src/workflow.js');
const { reorderWorkflow } = await import('../desktop/renderer/src/workflow-edit.js');
const dir = path.join(home, 'workflows');
const disk = id => path.join(dir, id + '.json');
const text = id => fs.readFileSync(disk(id), 'utf8');
const write = (id, wf) => fs.writeFileSync(disk(id), JSON.stringify(wf));
const get = id => loadWorkflows(null, true).find(w => w.id === id);
const edit = w => ({ mode: 'edit', revision: w.revision });
const create = id => ({
    id, name: '文档校对', inputs: [],
    steps: [{ kind: 'agent', id: 'first', prompt: 'Outline' }, { kind: 'agent', id: 'second', prompt: 'Notes' },
        { kind: 'approval', id: 'check', message: '{{步骤 1}} · {{step2|none}}' }],
});
fs.mkdirSync(dir);

test('the library issues a revision only for interactive edits and excludes it from runs and exports', () => {
    const { id } = saveWorkflowEdit(create('my-docs'));
    const original = get(id);
    assert.match(original.revision, /^[a-f0-9]{64}$/);
    assert.equal(loadWorkflows().find(w => w.id === id).revision, undefined);
    assert.equal(saveWorkflowEdit({ ...original, name: 'Edited' }, edit(original)).id, id);
    assert.equal(get(id).name, 'Edited');
    assert.notEqual(get(id).revision, original.revision);
    assert.doesNotMatch(text(id), /"revision"|"scope"|"path"/);
    assert.equal(saveWorkflowEdit(original, edit(original)).conflict, true);
    assert.equal(get(id).name, 'Edited');
});

test('existing workflow is never overwritten by an import, forged path, malformed file or case-only collision', () => {
    const external = path.join(home, 'outside.json');
    fs.writeFileSync(external, 'outside');
    write('same', create('same'));
    const original = text('same');
    fs.writeFileSync(disk('same-2'), 'unfinished json');
    const imported = { ...create('SAME'), name: 'Import', scope: 'user', path: external, revision: get('same').revision };
    assert.equal(saveWorkflowEdit(imported).id, 'SAME-3');
    assert.equal(fs.readFileSync(external, 'utf8'), 'outside');
    assert.equal(text('same'), original);
    assert.equal(text('same-2'), 'unfinished json');
    assert.equal(get('SAME-3').name, 'Import');
    for (const id of ['../outside','CON','..','.','nul.txt','COM1','foo.']) {
        const saved = saveWorkflowEdit(create(id));
        assert.notEqual(saved.id, id);
        assert.ok(fs.existsSync(disk(saved.id)));
    }
    assert.equal(fs.readFileSync(external, 'utf8'), 'outside');
});

test('renamed files are edited in place by the main process and stale removal is rejected', () => {
    write('on-disk', create('library-id'));
    const original = get('library-id');
    const next = { ...original, name: 'Updated', path: disk('same') };
    assert.equal(saveWorkflowEdit(next, edit(original)).id, 'library-id');
    assert.equal(JSON.parse(text('on-disk')).name, 'Updated');
    assert.ok(!fs.existsSync(disk('library-id')));
    assert.throws(() => removeWorkflowEdit(original.id, original.revision), /未删除/);
    assert.ok(fs.existsSync(disk('on-disk')));
    removeWorkflowEdit(original.id, get(original.id).revision);
    assert.ok(!fs.existsSync(disk('on-disk')));
});

test('external edits, including invisible JSON changes, prompt a conflict and allow a safe copy', () => {
    write('drift', create('drift'));
    const old = get('drift');
    fs.appendFileSync(disk('drift'), '\n ');
    const fresh = text('drift');
    const changed = { ...old, name: 'My version' };
    assert.ok(saveWorkflowEdit(changed, edit(old)).conflict);
    assert.ok(saveWorkflowEdit(changed, { mode: 'edit' }).conflict);
    assert.equal(saveWorkflowEdit(changed, { mode: 'create' }).id, 'drift-2');
    assert.equal(text('drift'), fresh);
    fs.unlinkSync(disk('drift'));
    assert.ok(saveWorkflowEdit(changed, edit(old)).conflict);
    assert.ok(!fs.existsSync(disk('drift')));
});

test('only deliberate built-in customization replaces the library entry and only once', () => {
    const built = loadWorkflows().find(w => w.scope === 'builtin' && w.id.includes('writing')) ?? loadWorkflows()[0];
    const data = create(built.id);
    assert.notEqual(saveWorkflowEdit(data).id, built.id);
    assert.equal(get(built.id).scope, 'builtin');
    assert.equal(saveWorkflowEdit(data, { mode: 'override' }).id, built.id);
    assert.equal(get(built.id).overrides, true);
    assert.ok(saveWorkflowEdit(data, { mode: 'override' }).conflict);
    removeWorkflowEdit(built.id, get(built.id).revision);
    assert.equal(get(built.id).scope, 'builtin');
    assert.ok(saveWorkflowEdit(create('unknown'), { mode: 'override' }).conflict);
});

test('project filenames and paths cannot become write targets', () => {
    const root = path.join(home, 'Atlas');
    const projectFile = path.join(root, '.solo','workflows','publish-docs.json');
    fs.mkdirSync(path.dirname(projectFile), { recursive: true });
    const content = JSON.stringify(create('publish-docs'));
    fs.writeFileSync(projectFile, content);
    const project = loadWorkflows(root, true).find(w => w.path === projectFile);
    assert.equal(project.scope, 'project');
    assert.ok(saveWorkflowEdit(project, { mode: 'edit' }, root).conflict);
    assert.equal(saveWorkflowEdit(project, { mode: 'create' }, root).id, 'publish-docs-2');
    assert.equal(fs.readFileSync(projectFile, 'utf8'), content);
});

test('hard links and failed validation leave the original and any other name intact', () => {
    write('linked', create('linked'));
    const external = path.join(home, 'outside-link.json');
    fs.linkSync(disk('linked'), external);
    const old = get('linked');
    assert.ok(saveWorkflowEdit({ ...old, name: 'Edit' }, edit(old)).conflict);
    assert.throws(() => removeWorkflowEdit(old.id, old.revision), /未删除/);
    assert.equal(fs.readFileSync(external, 'utf8'), text('linked'));
    fs.unlinkSync(external);
    assert.throws(() => saveWorkflowEdit({ ...old, name: '' }, edit(old)), /起个名字/);
    assert.deepEqual(JSON.parse(text('linked')), create('linked'));
    assert.ok(!fs.readdirSync(dir).some(f => f.endsWith('.tmp')));
});

test('sharing violations retry, but an intervening save cancels the next write', t => {
    const rename = fs.renameSync;
    let attempts = 0;
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (++attempts === 1) throw Object.assign(new Error('busy'), { code: 'EPERM' });
        if (attempts === 3) {
            fs.writeFileSync(to, JSON.stringify({ ...create('busy'), name: 'Edited elsewhere' }));
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        }
        return rename(from, to);
    });
    write('busy', create('busy'));
    let original = get('busy');
    assert.equal(saveWorkflowEdit({ ...original, name: 'First' }, edit(original)).id, 'busy');
    assert.equal(attempts, 2);
    original = get('busy');
    assert.ok(saveWorkflowEdit({ ...original, name: 'Second' }, edit(original)).conflict);
    assert.equal(attempts, 3);
    assert.equal(get('busy').name, 'Edited elsewhere');
    assert.ok(!fs.readdirSync(dir).some(f => f.endsWith('.tmp')));
});

test('reordered template round-trips through the real saved definition and runtime interpolation', () => {
    const wf = create('round-trip');
    const { steps } = reorderWorkflow(wf, 1, 'up');
    saveWorkflowEdit({ ...wf, steps });
    const workflow = get(wf.id);
    const outputs = workflow.steps.map(s => ({ first: 'outline', second: 'notes' })[s.id]);
    const values = stepVars({ workflow, outputs, inputs: {} }, 2);
    assert.equal(fill(workflow.steps[2].message, values), 'outline · notes');
});
