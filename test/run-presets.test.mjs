import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { createRunPresets } from '../desktop/main/run-presets.js';

const a = 'a'.repeat(64), b = 'b'.repeat(64), version = 'c'.repeat(64);
const form = { fields: [[0, '  文稿\n只保留已选内容  '], [2, '🌿']], pauseBefore: [0, 2] };
async function fixture(t) {
    const home = await fs.mkdtemp(join(tmpdir(), 'janus-forms-'));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const handles = new Map();
    const storage = {
        async isAsyncEncryptionAvailable() { return true; },
        async encryptStringAsync(plain) {
            const id = randomBytes(32);
            handles.set(id.toString('hex'), plain);
            return id;
        },
        async decryptStringAsync(id) { return { result: handles.get(id.toString('hex')) }; },
    };
    const open = (options = {}) => createRunPresets({ home, storage, platform: 'win32', ...options });
    const dir = join(home, 'run-presets');
    return { home, open, storage, handles, dir, file: join(dir, 'forms.bin') };
}

test('manual forms persist only selected indices, text and stops inside one encrypted envelope', async t => {
    const { open, home, handles, dir, file } = await fixture(t);
    assert.deepEqual(await open().read(a, version), { revision: '', preset: null, count: 0, changed: false });
    assert.deepEqual(await fs.readdir(home), []);
    const { revision } = await open().save(a, version, '', { ...form, profile: 'omit-me', attachments: ['omit-me'] });
    assert.match(revision, /^[a-f0-9]{64}$/);
    assert.deepEqual((await fs.readdir(dir)).sort(), ['drafts-v2.lock', 'forms.bin']);
    const bytes = await fs.readFile(file);
    assert.equal(bytes.length, 32);
    const plain = handles.get(bytes.toString('hex'));
    assert.ok(!plain.includes('omit-me'));
    const { preset: { saved, ...actual } } = await open().read(a, version);
    assert.ok(saved > 0);
    assert.deepEqual(actual, form);
    assert.deepEqual(await open().summary(), { count: 1, revision });
    assert.deepEqual(await open().read(b, version), { revision, count: 1, changed: false, preset: null });
    assert.deepEqual(await open().read(a, b), { revision, count: 1, changed: true, preset: null });
    const result = await open().save(a, b, revision, { fields: [], pauseBefore: [3] });
    assert.equal(result.count, 1);
    assert.equal((await open().read(a, version)).preset, null);
    assert.deepEqual((await open().read(a, b)).preset.pauseBefore, [3]);
});

test('two windows cannot overwrite or delete a newer revision, including after a keychain delay', async t => {
    const { open, storage } = await fixture(t);
    const first = await open().save(a, version, '', form);
    let resume, entered;
    const waiting = new Promise(resolve => { entered = resolve; });
    const delay = new Promise(resolve => { resume = resolve; });
    const slow = open({ storage: { ...storage, async encryptStringAsync(s) {
        entered(); await delay; return storage.encryptStringAsync(s);
    } } });
    const pending = slow.save(a, version, first.revision, { ...form, pauseBefore: [1] });
    await waiting;
    const second = await open().save(b, version, first.revision, form);
    resume();
    await assert.rejects(pending, /已变化/);
    await assert.rejects(open().remove(a, first.revision), /已变化/);
    await assert.rejects(open().clear(first.revision), /已变化/);
    assert.deepEqual(await open().summary(), { count: 2, revision: second.revision });
    const third = await open().remove(a, second.revision);
    assert.equal(third.count, 1);
    assert.equal((await open().read(a, version)).preset, null);
    assert.deepEqual((await open().read(b, version)).preset.fields, form.fields);
    assert.deepEqual(await open().clear(third.revision), { count: 0, revision: '' });
    assert.deepEqual(await open().summary(), { count: 0, revision: '' });
});

test('invalid or oversized payloads and missing encryption never produce a plaintext fallback', async t => {
    const { open, home, storage } = await fixture(t);
    for (const fields of [null, [[0, ' ']], [[0, 'a'], [0, 'b']], [[-1, 'text']], [[1, null]],
        [[0, '1', '2']], [[1, 'x'.repeat(16001)]], new Array(2)]) {
        await assert.rejects(open().save(a, version, '', { fields, pauseBefore: [] }), /格式异常/);
    }
    for (const pauseBefore of [[], [-1], [0, 0], [1.5], ['2'], [65536], [3, 1]])
        await assert.rejects(open().save(a, version, '', { fields: [], pauseBefore }), /格式异常/);
    await assert.rejects(open().save(a, version, '', { fields: [0, 1, 2].map(i => [i, '文'.repeat(16000)]), pauseBefore: [] }), /128 KiB/);
    await assert.rejects(open().read('invalid', version), /格式异常/);
    await assert.rejects(open().clear(''), /格式异常/);
    await assert.rejects(open().remove(null, ''), /格式异常/);
    await assert.rejects(open({ platform: 'linux' }).save(a, version, '', form), /加密服务/);
    storage.isAsyncEncryptionAvailable = async () => false;
    await assert.rejects(open().save(a, version, '', form), /加密服务/);
    assert.deepEqual(await fs.readdir(home), []);
});

test('decryption, malformed envelopes and I/O failures retain existing presets', async t => {
    const { open, handles, storage, file, dir } = await fixture(t);
    const { revision } = await open().save(a, version, '', form);
    const bytes = await fs.readFile(file);
    const id = bytes.toString('hex');
    const data = JSON.parse(handles.get(id));
    storage.encryptStringAsync = async () => { throw new Error('unavailable'); };
    await assert.rejects(open().save(a, version, revision, form), /加密服务/);
    handles.set(id, JSON.stringify({ ...data, entries: [...data.entries, ...data.entries] }));
    await assert.rejects(open().read(a, version), /格式异常/);
    handles.clear();
    await assert.rejects(open().remove(a, revision), /解密/);
    await assert.rejects(open().clear(revision), /解密/);
    await fs.link(file, join(dir, 'duplicate.bin'));
    await assert.rejects(open().read(a, version), /格式异常/);
    assert.deepEqual(await fs.readFile(file), bytes);
});

test('capacity does not silently evict another workspace', async t => {
    const { open, handles, file } = await fixture(t);
    const info = await open().save(a, version, '', form);
    const id = (await fs.readFile(file)).toString('hex');
    const data = JSON.parse(handles.get(id));
    data.entries = Array.from({ length: 64 }, (_, i) => ({ ...data.entries[0], key: i.toString(16).padStart(64, '0') }));
    handles.set(id, JSON.stringify(data));
    await assert.rejects(open().save(b, version, info.revision, form), /64 个/);
    assert.equal((await open().summary()).count, 64);
    const next = await open().save(data.entries[3].key, version, info.revision, form);
    assert.equal(next.count, 64);
});
