// Manually saved workflow form values. No session, model, or dispatch dependency.
// The index and the field values form a single encrypted, versioned snapshot.
import { createEncryptedRecords } from './encrypted-records.js';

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
    const records = createEncryptedRecords(options, {
        folder: 'run-presets', name: 'forms.bin', format: 'janus-forms-v1',
        maxEntries: 64, maxBytes: 2 * 1024 * 1024,
        invalid, stale, unavailable, full,
        decryptError: () => new Error('无法解密项目预设，原文件已保留。'),
        decodeEntry(entry) {
            checkScope(entry?.key, entry?.definition);
            const { key, definition, saved } = entry;
            if (!Number.isSafeInteger(saved) || saved < 0) throw invalid();
            return { key, definition, saved, ...selection(entry) };
        },
    });
    return {
        async read(key, definition) {
            checkScope(key, definition);
            const { entries, revision } = await records.read();
            const found = entries.find(e => e.key === key);
            const matches = found?.definition === definition;
            return { revision, count: entries.length, changed: !!found && !matches,
                preset: matches ? { saved: found.saved, ...selection(found) } : null };
        },
        async save(key, definition, revision, form) {
            checkScope(key, definition);
            const value = selection(form);
            const { entries } = await records.read(revision);
            const next = entries.filter(e => e.key !== key);
            next.push({ key, definition, saved: Date.now(), ...value });
            return records.commit(revision, next);
        },
        async remove(key, revision) {
            if (!validKey(key) || !revision) throw invalid();
            const { entries } = await records.read(revision);
            const next = entries.filter(e => e.key !== key);
            if (entries.length === next.length) throw stale();
            return records.commit(revision, next);
        },
        async summary() {
            const { revision, entries } = await records.read();
            return { count: entries.length, revision };
        },
        async clear(revision) {
            if (!validKey(revision)) throw invalid();
            await records.read(revision);
            return records.commit(revision, []);
        },
    };
}
