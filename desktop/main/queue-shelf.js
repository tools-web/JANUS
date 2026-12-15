// An explicit local holding area for unsent text. This store has no dependency
// on chat dispatch. Opening the inbox reads counts without touching the keychain.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { renameAsyncRetry } from '../../src/fsretry.js';
import { withDraftLock } from './draft-lock.js';

const MAX_SESSIONS = 64, MAX_ITEMS = 30, MAX_BYTES = 256 * 1024;
const MAX_RECORD = MAX_BYTES + 32 * 1024;
const validId = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(s);
const validText = s => typeof s === 'string' && s.length <= MAX_BYTES && s.trim().length > 0;
const stale = () => new Error('暂存内容已变化，请刷新后再试。');
const invalid = () => new Error('暂存文件异常，已保留原文件。');
const unavailable = () => new Error('本机加密服务不可用，暂存内容未更改。');
const limit = () => new Error('每个会话最多暂存 30 条纯文本，合计不超过 256 KiB。请先取回部分消息。');
const versionOf = b => createHash('sha256').update(b).digest('hex');
const checkSize = text => {
    if (Buffer.byteLength(text) > MAX_BYTES) throw limit();
};

// On Windows a fresh Chromium profile can encrypt before its first Local State
// write. A crash in this interval loses the ability to read a just-saved file
// (electron/electron#55978). Observe file metadata only, never inspect keys.
export async function awaitProfileState(userData, timeout = 15_000) {
    const file = path.join(userData, 'Local State');
    const until = performance.now() + timeout;
    for (;;) {
        try {
            const stat = await fs.lstat(file);
            if (stat.isFile() && stat.size > 0) return;
        } catch (e) {
            if (e.code !== 'ENOENT') throw unavailable();
        }
        if (performance.now() >= until) throw new Error('系统尚未完成首次加密设置，消息仍在队列中，请稍后重试。');
        await delay(120);
    }
}

export function createQueueShelf({ home, storage, sessionExists, platform = process.platform, userData }) {
    const dir = path.join(home, 'held-queues');
    const pending = new Map();
    const file = sid => path.join(dir, 'q-' + sid + '.bin');

    function validate(sid) {
        if (!validId(sid)) throw new Error('无效的会话。');
    }
    function checkSession(sid) {
        if (!sessionExists(sid)) throw new Error('原会话已关闭或尚未保存，无法暂存。');
    }
    async function directory(create = false) {
        if (create) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        try {
            if (!(await fs.lstat(dir)).isDirectory()) throw invalid();
            return true;
        } catch (error) {
            if (error.code === 'ENOENT' && !create) return false;
            throw error;
        }
    }
    async function snapshot(sid) {
        try {
            const info = await fs.lstat(file(sid));
            if (!info.isFile() || info.nlink !== 1 || info.size < 2 || info.size > MAX_RECORD) throw invalid();
            const bytes = await fs.readFile(file(sid));
            if (!bytes[0] || bytes[0] > MAX_ITEMS || bytes.length > MAX_RECORD) throw invalid();
            return { sid, count: bytes[0], revision: versionOf(bytes), bytes };
        } catch (error) {
            if (error.code === 'ENOENT') return { sid, count: 0, revision: '', bytes: null };
            throw error;
        }
    }
    const meta = ({ sid, count, revision }) => ({ sid, count, revision });
    async function current(sid, revision) {
        const value = await snapshot(sid);
        if (value.revision !== revision) throw stale();
        return value;
    }
    async function ready() {
        try {
            if (platform === 'linux' && !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']
                .includes(storage.getSelectedStorageBackend?.())) throw unavailable();
            if (await storage.isAsyncEncryptionAvailable()) return;
        } catch { /* No plaintext fallback. */ }
        throw unavailable();
    }
    async function decode(record) {
        if (!record.bytes) return [];
        await ready();
        let data;
        try {
            const { result } = await storage.decryptStringAsync(record.bytes.subarray(1));
            data = JSON.parse(result);
        } catch { throw new Error('当前系统账户无法解密这些消息。原文件已保留。'); }
        const items = data?.items;
        if (data?.version !== 1 || data.sid !== record.sid || !Array.isArray(items) ||
            items.length !== record.count || items.some(m => !validId(m?.id) || !validText(m.text) ||
                !Number.isSafeInteger(m.saved) || m.saved < 0) || new Set(items.map(m => m.id)).size !== items.length)
            throw invalid();
        return items.map(({ id, text, saved }) => ({ id, text, saved }));
    }
    async function seal(sid, items) {
        const plain = JSON.stringify({ version: 1, sid, items });
        checkSize(plain);
        await ready();
        let cipher;
        try { cipher = await storage.encryptStringAsync(plain); } catch { throw unavailable(); }
        if (!Buffer.isBuffer(cipher) || !cipher.length || cipher.length >= MAX_RECORD) throw unavailable();
        if (platform === 'win32' && userData) await awaitProfileState(userData);
        // Only the item count is outside the protected envelope. Check it on read.
        return Buffer.concat([Buffer.from([items.length]), cipher]);
    }
    // Serialize local mutations, including session deletion, but never keep a
    // file lock while awaiting an OS prompt or stopping a running session.
    async function serial(sid, fn) {
        validate(sid);
        const job = (pending.get(sid) ?? Promise.resolve()).catch(() => {}).then(fn);
        pending.set(sid, job);
        try { return await job; }
        finally { if (pending.get(sid) === job) pending.delete(sid); }
    }
    async function names() {
        return (await fs.readdir(dir)).filter(n => n.startsWith('q-') && n.endsWith('.bin') && validId(n.slice(2, -4)));
    }
    async function commit(record, items) {
        const { sid, revision } = record;
        const bytes = items.length ? await seal(sid, items) : null;
        return withDraftLock(dir, async () => {
            await current(sid, revision);
            if (!bytes) {
                if (revision) await fs.unlink(file(sid));
                return { sid, count: 0, revision: '' };
            }
            if (!revision && (await names()).length >= MAX_SESSIONS)
                throw new Error('暂存区已满，请先清理其他会话的暂存消息。');
            checkSession(sid);
            const tmp = path.join(dir, randomUUID() + '.tmp');
            const handle = await fs.open(tmp, 'wx', 0o600);
            try {
                try { await handle.writeFile(bytes); await handle.sync(); }
                finally { await handle.close(); }
                checkSession(sid);
                await renameAsyncRetry(tmp, file(sid));
            } finally { await fs.unlink(tmp).catch(() => {}); }
            return { sid, count: items.length, revision: versionOf(bytes) };
        });
    }
    return {
        async list() {
            if (!await directory()) return [];
            const out = [];
            for (const name of await names()) {
                const sid = name.slice(2, -4);
                try {
                    const row = await snapshot(sid);
                    if (row.count) out.push(meta(row));
                } catch { out.push({ sid, error: true }); }
            }
            return out;
        },
        async read(sid, revision) {
            validate(sid);
            checkSession(sid);
            await directory();
            const row = await current(sid, revision);
            const items = await decode(row);
            checkSession(sid);
            await current(sid, revision);
            return items;
        },
        save(sid, revision, texts) {
            return serial(sid, async () => {
                if (!Array.isArray(texts) || !texts.length || texts.length > MAX_ITEMS ||
                    !Array.from(texts).every(validText)) throw limit();
                checkSize(JSON.stringify(texts));
                checkSession(sid);
                await directory(true);
                const row = await current(sid, revision);
                if (row.count + texts.length > MAX_ITEMS) throw limit();
                const items = await decode(row);
                for (const text of texts) items.push({ id: randomUUID(), text, saved: Date.now() });
                return commit(row, items);
            });
        },
        discard(sid, revision, id) {
            return serial(sid, async () => {
                await directory();
                const row = await current(sid, revision);
                if (!row.count) throw stale();
                if (id === null) return commit(row, []);
                const items = await decode(row);
                if (!items.some(m => m.id === id)) throw stale();
                return commit(row, items.filter(m => m.id !== id));
            });
        },
        removeSession(sid, revision, remove) {
            return serial(sid, async () => {
                await directory();
                const row = await current(sid, revision);
                const result = await remove();
                if (row.count) await commit(row, []);
                return result;
            });
        },
    };
}
