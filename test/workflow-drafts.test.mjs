import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { createWorkflowDrafts } from '../desktop/main/workflow-drafts.js';

// Only opaque handles go to disk. Reopening the store exercises the same
// revision and decoding paths without using the desktop profile or keychain.
async function fixture(t) {
    const home = await fs.mkdtemp(join(tmpdir(), 'janus-workflow-drafts-'));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const handles = new Map();
    const storage = {
        async isAsyncEncryptionAvailable() { return true; },
        async encryptStringAsync(text) {
            const id = randomBytes(32);
            handles.set(id.toString('hex'), text);
            return id;
        },
        async decryptStringAsync(id) { return { result: handles.get(id.toString('hex')) }; },
    };
    const connect = overrides => createWorkflowDrafts({ home, storage: { ...storage, ...overrides }, platform: 'win32' });
    const dir = join(home, 'workflow-drafts');
    return { home, dir, file: join(dir, 'drafts.bin'), handles, storage, connect, drafts: connect() };
}

const unfinished = {
    name: '', description: '  保留换行\n与空格  ', inputs: [{ name: '', label: '' }],
    steps: [{ id: 'first', kind: 'agent', title: '', prompt: '' }],
};

const document = {
    name: '  核对文稿  ', description: 'hidden-description', mode: 'work', category: 'daily', icon: 'file',
    requiresReportTemplate: true, reportTemplate: { required: true, recommended: 'hidden-report', scope: 'report' },
    fcsScenario: 'editorial',
    inputs: [{ name: 'hidden-name', label: 'hidden-label', placeholder: 'hidden-example', required: false, multiline: true }],
    steps: [
        { id: 'start', kind: 'agent', title: '起草', agent: 'hidden-author', prompt: '  hidden-body\n{{上一步}}  ' },
        { id: 'split', kind: 'parallel', title: '分组', race: 'first_done', prompt: 'hidden-merge',
            branches: [{ title: 'hidden-branch', agent: 'hidden-reader', prompt: 'hidden-notes' }, { title: '', prompt: '' }] },
        { id: 'route', kind: 'route', title: '分流', prompt: 'hidden-route',
            routes: [{ label: 'hidden-choice', when: 'hidden-condition', to: 'confirm' }, { label: '', when: '', to: 'end' }] },
        { id: 'confirm', kind: 'approval', title: '确认', message: 'hidden-message', next: 'review' },
        { id: 'check', kind: 'command', title: '检查', command: 'hidden-command', onFail: 'fix', maxFix: 0, timeout: 15 },
        { id: 'review', kind: 'review', title: '复核', prompt: 'hidden-review', agent: 'hidden-reader',
            maxRounds: 2, onFail: 'continue', next: 'end' },
    ],
};

test('unfinished drafts survive reopening, each as a fresh editable copy', async t => {
    const { connect, drafts, home, file } = await fixture(t);
    const empty = { items: [], revision: '', limit: 40 };
    assert.deepEqual(await drafts.list(), empty);
    assert.deepEqual(await fs.readdir(home), []);
    const first = await drafts.save(unfinished, '', '');
    const second = await drafts.save(unfinished, '', first.revision);
    assert.notEqual(first.item.key, second.item.key);
    assert.deepEqual((await connect().list()).items, [second.item, first.item]);
    const { id, ...copy } = await connect().open(first.item.key, second.revision);
    assert.ok(id);
    assert.deepEqual(copy, unfinished);
    copy.steps[0].prompt = 'edited';
    const { id: other, ...again } = await drafts.open(first.item.key, second.revision);
    assert.notEqual(id, other);
    assert.deepEqual(again, unfinished);
    const kept = await drafts.remove(second.item.key, second.revision);
    assert.deepEqual((await connect().list()).items, [first.item]);
    assert.deepEqual(await drafts.remove(first.item.key, kept.revision), { revision: '', count: 0 });
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    assert.deepEqual(await connect().list(), empty);
});

test('saving retains six step kinds, template settings and literal text but discards ownership and run data', async t => {
    const { drafts, connect, dir, file, handles } = await fixture(t);
    const source = structuredClone(document);
    Object.assign(source, { id: 'omit-source', revision: 'omit-revision', path: 'omit-path', scope: 'project',
        overrides: true, outputs: ['omit-output'], session: 'omit-session', usage: { value: 'omit-usage' } });
    source.inputs[0].value = 'omit-input';
    source.steps[0].command = 'omit-unused';
    source.steps[1].branches[0].output = 'omit-result';
    source.steps[2].routes[0].choice = 'omit-choice';
    const { item, revision } = await drafts.save(source, '  第一稿  ', '');
    assert.match(revision, /^[a-f0-9]{64}$/);
    assert.ok(item.saved > 0);
    assert.deepEqual(item, { key: item.key, saved: item.saved, name: '核对文稿', label: '第一稿',
        inputs: 1, steps: 6, approvals: 1, commands: 1 });
    const bytes = await fs.readFile(file);
    assert.equal(bytes.length, 32);
    assert.deepEqual((await fs.readdir(dir)).sort(), ['drafts-v2.lock', 'drafts.bin']);
    const plain = handles.get(bytes.toString('hex'));
    assert.doesNotMatch(plain, /omit-/);
    assert.deepEqual(JSON.parse(plain).entries[0].doc, document);
    const { id, ...restored } = await connect().open(item.key, revision);
    assert.notEqual(id, source.id);
    assert.deepEqual(restored, document);
});

test('imported null optional fields stay unset and finite numeric strings reopen as numbers', async t => {
    const { drafts, connect } = await fixture(t);
    const source = {
        name: '草稿', description: null, reportTemplate: null, requiresReportTemplate: null,
        inputs: [{ name: '主题', placeholder: null, multiline: false, required: null }],
        steps: [
            { id: 'check', kind: 'command', command: '', maxFix: '0', timeout: ' 15 ', onFail: null },
            { id: 'review', kind: 'review', agent: null, maxRounds: '3', next: null },
            { id: 'confirm', kind: 'approval', message: null },
        ],
    };
    const { item, revision } = await drafts.save(source, '', '');
    const { id, ...copy } = await connect().open(item.key, revision);
    assert.deepEqual(copy, {
        name: '草稿', inputs: [{ name: '主题', multiline: false }],
        steps: [
            { id: 'check', kind: 'command', command: '', maxFix: 0, timeout: 15 },
            { id: 'review', kind: 'review', maxRounds: 3 },
            { id: 'confirm', kind: 'approval' },
        ],
    });
    for (const timeout of [' ', '2s', 'NaN', '1e400']) {
        const steps = [{ ...source.steps[0], timeout }];
        await assert.rejects(drafts.save({ ...source, steps }, '', revision), /格式异常/);
    }
    assert.equal((await drafts.list()).revision, revision);
});

test('the ir category survives draft recovery and the normal personal template validator', async t => {
    const { drafts, connect, home } = await fixture(t);
    const previous = process.env.SOLO_HOME;
    process.env.SOLO_HOME = home;
    try {
        const { normalize } = await import('../src/workflow.js');
        const source = { name: '应急记录核对', category: 'ir', inputs: [],
            steps: [{ id: 'confirm', kind: 'approval', title: '核对时间线', message: '请核对事件时间。' }] };
        const { item, revision } = await drafts.save(source, '应急', '');
        const restored = await connect().open(item.key, revision);
        assert.equal(restored.category, 'ir');
        assert.equal(normalize(restored).category, 'ir');
    } finally {
        if (previous === undefined) delete process.env.SOLO_HOME;
        else process.env.SOLO_HOME = previous;
    }
});

test('preview and comparison align by step identity and expose only headings, counts and change labels', async t => {
    const { drafts } = await fixture(t);
    const a = await drafts.save(document, '初稿', '');
    const changed = structuredClone(document);
    changed.description = 'hidden-new';
    changed.reportTemplate.required = false;
    changed.inputs[0].required = true;
    const [start, split, route, confirm, check] = changed.steps;
    start.prompt = 'hidden-replacement';
    split.branches[0].title = 'hidden-alternative';
    route.routes[0].to = 'end';
    confirm.message = 'hidden-alternative';
    check.command = 'hidden-alternative';
    changed.steps = [split, start, route, confirm, check, { id: 'new', kind: 'approval', title: '复核', message: 'hidden-add' }];
    const b = await drafts.save(changed, '修订稿', a.revision);
    const preview = await drafts.inspect(a.item.key, null, b.revision);
    assert.deepEqual(preview.changes, []);
    assert.ok(preview.steps.every(s => !s.notes.length));
    const diff = await drafts.inspect(b.item.key, a.item.key, b.revision);
    assert.deepEqual(diff.changes, ['名称或说明', '启动输入', '模板设置']);
    assert.deepEqual(diff.steps.map(s => s.notes), [
        ['原第 2 步', '并行任务'], ['原第 1 步', '提示词'], ['分支设置'], ['确认文字'], ['命令'], ['新增'], ['已删除'],
    ]);
    assert.deepEqual(diff.steps.at(-1), { index: 6, title: '复核', kind: 'review', notes: ['已删除'], removed: true });
    assert.doesNotMatch(JSON.stringify([a, b, await drafts.list(), preview, diff]), /hidden-/);
    await assert.rejects(drafts.inspect(b.item.key, b.item.key, b.revision), /格式异常/);
    await assert.rejects(drafts.inspect(b.item.key, randomUUID(), b.revision), /已变化/);
});

test('stale reads, comparisons, saves and deletes cannot target a changed collection', async t => {
    const { drafts, connect } = await fixture(t);
    const a = await drafts.save(unfinished, '一', '');
    const b = await connect().save(document, '二', a.revision);
    await assert.rejects(drafts.open(a.item.key, a.revision), /已变化/);
    await assert.rejects(drafts.inspect(a.item.key, null, a.revision), /已变化/);
    await assert.rejects(drafts.save(document, '三', a.revision), /已变化/);
    await assert.rejects(drafts.remove(a.item.key, a.revision), /已变化/);
    assert.deepEqual(await drafts.list(), { items: [b.item, a.item], revision: b.revision, limit: 40 });
});

test('a competing edit during a keychain request invalidates both reads and writes', async t => {
    const { drafts, storage, connect } = await fixture(t);
    const a = await drafts.save(unfinished, '一', '');
    const slow = connect({
        async decryptStringAsync(id) {
            await drafts.save(document, '二', a.revision);
            return storage.decryptStringAsync(id);
        },
    });
    await assert.rejects(slow.open(a.item.key, a.revision), /已变化/);
    const b = await drafts.list();
    const writer = connect({
        async encryptStringAsync(text) {
            await drafts.remove(a.item.key, b.revision);
            return storage.encryptStringAsync(text);
        },
    });
    await assert.rejects(writer.save(unfinished, '三', b.revision), /已变化/);
    assert.deepEqual((await drafts.list()).items, [b.items[0]]);
});

test('EPERM retries only while the target still matches the expected draft revision', async t => {
    const { drafts, dir, file, connect } = await fixture(t);
    const first = await drafts.save(unfinished, '一', '');
    const external = await fs.readFile(file);
    const rename = fs.rename;
    let attempts = 0;
    t.mock.method(fs, 'rename', async (from, to) => {
        if (to !== file) return rename(from, to);
        attempts++;
        // Simulate another app restoring an earlier valid file during a sharing violation.
        if (attempts === 3) await fs.writeFile(to, external);
        if (attempts === 1 || attempts === 3) throw Object.assign(new Error('busy'), { code: 'EPERM' });
        return rename(from, to);
    });
    const second = await drafts.save(document, '二', first.revision);
    assert.equal(attempts, 2);
    await assert.rejects(drafts.save(document, '三', second.revision), /已变化/);
    assert.equal(attempts, 3);
    assert.deepEqual(await fs.readFile(file), external);
    assert.deepEqual((await connect().list()).items, [first.item]);
    assert.ok(!(await fs.readdir(dir)).some(name => name.endsWith('.tmp')));
});

test('missing encryption never writes plaintext and invalid encrypted records remain recoverable', async t => {
    const { drafts, home, file, connect, handles } = await fixture(t);
    const offline = connect({ async isAsyncEncryptionAvailable() { return false; } });
    await assert.rejects(offline.save(document, '一', ''), /加密服务/);
    assert.deepEqual(await fs.readdir(home), []);
    const { item, revision } = await drafts.save(document, '一', '');
    const bytes = await fs.readFile(file);
    const handle = bytes.toString('hex');
    const plain = handles.get(handle);
    await assert.rejects(offline.list(), /加密服务/);
    const broken = connect({ async encryptStringAsync() { throw Error('hidden-error'); } });
    await assert.rejects(broken.save(document, '二', revision), /加密服务/);
    const data = JSON.parse(plain);
    handles.set(handle, JSON.stringify({ ...data, entries: [...data.entries, ...data.entries] }));
    await assert.rejects(drafts.list(), /格式异常/);
    handles.set(handle, '{');
    await assert.rejects(drafts.remove(item.key, revision), /解密/);
    await assert.rejects(drafts.save(document, '二', revision), /解密/);
    assert.deepEqual(await fs.readFile(file), bytes);
    handles.set(handle, plain);
    assert.deepEqual((await connect().list()).items, [item]);
});

test('invalid identities, nested fields and oversized arrays fail before writing', async t => {
    const { drafts, home } = await fixture(t);
    const s = unfinished.steps[0];
    for (const steps of [[], [null], [s, s], [{ ...s, id: 'next' }], [{ ...s, id: 'end' }], [{ ...s, kind: 'constructor' }],
        [{ ...s, kind: 'command', maxFix: NaN }], [{ ...s, kind: 'route', routes: [{ label: 1 }] }],
        [{ ...s, kind: 'parallel', branches: new Array(129).fill({}) }],
        Array.from({ length: 257 }, (_, i) => ({ ...s, id: 's' + i }))])
        await assert.rejects(drafts.save({ ...unfinished, steps }, '', ''), /格式异常/);
    for (const inputs of [null, new Array(1), [{ required: 'yes' }], new Array(129).fill({})])
        await assert.rejects(drafts.save({ ...unfinished, inputs }, '', ''), /格式异常/);
    await assert.rejects(drafts.save(unfinished, '文'.repeat(81), ''), /格式异常/);
    await assert.rejects(drafts.save(unfinished, '', 'invalid'), /格式异常/);
    assert.deepEqual(await fs.readdir(home), []);
});

test('40 drafts fit and the next save cannot evict the oldest one', async t => {
    const { drafts } = await fixture(t);
    let revision = '';
    const items = [];
    for (let i = 1; i <= 40; i++) {
        const result = await drafts.save(unfinished, String(i), revision);
        revision = result.revision;
        items.unshift(result.item);
    }
    await assert.rejects(drafts.save(unfinished, '41', revision), /40 份/);
    assert.deepEqual(await drafts.list(), { items, limit: 40, revision });
});

test('both the per-draft and aggregate limits count UTF-8 bytes and preserve earlier drafts', async t => {
    const { drafts, file, handles } = await fixture(t);
    const doc = { ...unfinished, description: '文' };
    doc.description += 'x'.repeat(256 * 1024 - Buffer.byteLength(JSON.stringify(doc)));
    const first = await drafts.save(doc, '文'.repeat(80), '');
    await assert.rejects(drafts.save({ ...doc, description: doc.description + 'x' }, '', first.revision), /256 KiB/);
    const handle = (await fs.readFile(file)).toString('hex');
    const data = JSON.parse(handles.get(handle));
    data.entries = Array.from({ length: 15 }, () => ({ ...data.entries[0], key: randomUUID() }));
    handles.set(handle, JSON.stringify(data));
    const before = await drafts.list();
    assert.equal(before.items.length, 15);
    await assert.rejects(drafts.save(doc, '', first.revision), /4 MiB/);
    assert.deepEqual(await drafts.list(), before);
});
