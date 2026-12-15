// Manually saved workflow form values. No session, model, or dispatch dependency.
// The index and the field values form a single encrypted, versioned snapshot.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { renameAsyncRetry } from '../../src/fsretry.js';
import { withDraftLock } from './draft-lock.js';
import { createLocalBox } from './local-box.js';

const MAX_ENTRIES = 64, MAX_BYTES = 2 * 1024 * 1024, MAX_RECORD = MAX_BYTES + 64 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const validKey = key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);
const invalid = () => new Error('项目预设格式异常，未改动原记录。');
const stale = () => new Error('项目预设已变化，请重新打开后再试。');
const unavailable = () => new Error('本机加密服务不可用，未改动项目预设。');
const full = () => new Error('本机最多保存 64 个项目预设，合计不超过 2 MiB。请先清理不再使用的预设。');

function checkScope(key, definition) {
    if (!validKey(key) || !validKey(definition)) throw invalid();
}
function indices(items, limit, read) {
    if (!Array.isArray(items) || items.length > limit) throw invalid();
    let previous = -1;
    return Array.from(items, item => {
        const index = read(item);
        if (!Number.isSafeInteger(index) || index <= previous || index > 65535) throw invalid();
        previous = index;
        return item;
    });
}
function selection(data) {
    const fields = indices(data?.fields, 128, pair => {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[1] !== 'string' ||
            pair[1].length > 16000 || !pair[1].trim()) throw invalid();
        return pair[0];
    }).map(([index, value]) => [index, value]);
    const pauseBefore = indices(data?.pauseBefore, 1024, n => n);
    if (!fields.length && !pauseBefore.length) throw invalid();
    const value = { fields, pauseBefore };
    if (Buffer.byteLength(JSON.stringify(value)) > 128 * 1024) throw new Error('每个预设最多 128 KiB，请减少选中的输入。');
    return value;
}

export function createRunPresets(options) {
    const { home, storage } = options;
    const box = createLocalBox(options, unavailable);
    const dir = path.join(home, 'run-presets');
    const file = path.join(dir, 'forms.bin');

    async function snapshot() {
        try {
            if (!(await fs.lstat(dir)).isDirectory()) throw invalid();
            const info = await fs.lstat(file);
            if (!info.isFile() || info.nlink !== 1 || !info.size || info.size >= MAX_RECORD) throw invalid();
            const bytes = await fs.readFile(file);
            if (!bytes.length || bytes.length >= MAX_RECORD) throw invalid();
            return { revision: digest(bytes), bytes };
        } catch (error) {
            if (error.code === 'ENOENT') return { revision: '', bytes: null };
            throw error;
        }
    }
    async function check(revision) {
        const row = await snapshot();
        if (row.revision !== revision) throw stale();
        return row;
    }
    async function decode({ bytes }) {
        if (!bytes) return [];
        await box.ready();
        let data;
        try {
            const { result } = await storage.decryptStringAsync(bytes);
            if (typeof result !== 'string' || Buffer.byteLength(result) > MAX_BYTES) throw invalid();
            data = JSON.parse(result);
        } catch { throw new Error('无法解密项目预设，原文件已保留。'); }
        const list = data?.entries;
        if (data?.format !== 'janus-forms-v1' || !Array.isArray(list) || !list.length ||
            list.length > MAX_ENTRIES || new Set(list.map(e => e?.key)).size !== list.length) throw invalid();
        return list.map(entry => {
            checkScope(entry?.key, entry?.definition);
            const { key, definition, saved } = entry;
            if (!Number.isSafeInteger(saved) || saved < 0) throw invalid();
            return { key, definition, saved, ...selection(entry) };
        });
    }
    async function commit(revision, entries) {
        const plain = JSON.stringify({ format: 'janus-forms-v1', entries });
        if (entries.length > MAX_ENTRIES || Buffer.byteLength(plain) > MAX_BYTES) throw full();
        // Keychain prompts must not hold a file lock. Recheck after encryption.
        const bytes = entries.length ? await box.encrypt(plain, MAX_RECORD) : null;
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        if (!(await fs.lstat(dir)).isDirectory()) throw invalid();
        return withDraftLock(dir, async () => {
            await check(revision);
            if (!bytes) {
                await fs.unlink(file);
                return { revision: '', count: 0 };
            }
            const tmp = path.join(dir, randomUUID() + '.tmp');
            const handle = await fs.open(tmp, 'wx', 0o600);
            try {
                try { await handle.writeFile(bytes); await handle.sync(); }
                finally { await handle.close(); }
                await renameAsyncRetry(tmp, file);
            } finally { await fs.unlink(tmp).catch(() => {}); }
            return { revision: digest(bytes), count: entries.length };
        });
    }
    return {
        async read(key, definition) {
            checkScope(key, definition);
            const row = await snapshot();
            const entries = await decode(row);
            const found = entries.find(e => e.key === key);
            const matches = found?.definition === definition;
            await check(row.revision);
            return { revision: row.revision, count: entries.length, changed: !!found && !matches,
                preset: matches ? { saved: found.saved, ...selection(found) } : null };
        },
        async save(key, definition, revision, form) {
            checkScope(key, definition);
            const value = selection(form);
            const entries = await decode(await check(revision));
            const next = entries.filter(e => e.key !== key);
            next.push({ key, definition, saved: Date.now(), ...value });
            return commit(revision, next);
        },
        async remove(key, revision) {
            if (!validKey(key) || !revision) throw invalid();
            const entries = await decode(await check(revision));
            const next = entries.filter(e => e.key !== key);
            if (entries.length === next.length) throw stale();
            return commit(revision, next);
        },
        async summary() {
            const row = await snapshot();
            const count = (await decode(row)).length;
            await check(row.revision);
            return { count, revision: row.revision };
        },
        async clear(revision) {
            if (!validKey(revision)) throw invalid();
            await decode(await check(revision));
            return commit(revision, []);
        },
    };
}
