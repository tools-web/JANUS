// Shared container for deliberately saved local records. Each caller supplies
// its own directory, version marker, capacity limits and strict record reader.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { renameAsyncRetry } from '../../src/fsretry.js';
import { withDraftLock } from './draft-lock.js';
import { createLocalBox } from './local-box.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function createEncryptedRecords(options, {
    folder, name, format, maxBytes, maxEntries, invalid, unavailable, stale, full, decryptError, decodeEntry,
}) {
    const dir = path.join(options.home, folder);
    const file = path.join(dir, name);
    const maxRecord = maxBytes + 64 * 1024;
    const box = createLocalBox(options, unavailable);

    async function snapshot() {
        try {
            if (!(await fs.lstat(dir)).isDirectory()) throw invalid();
            const info = await fs.lstat(file);
            if (!info.isFile() || info.nlink !== 1 || !info.size || info.size >= maxRecord) throw invalid();
            const bytes = await fs.readFile(file);
            if (!bytes.length || bytes.length >= maxRecord) throw invalid();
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
    async function read(...expected) {
        const { bytes, revision } = expected.length ? await check(expected[0]) : await snapshot();
        if (!bytes) return { entries: [], revision };
        await box.ready();
        let data;
        try {
            const { result } = await options.storage.decryptStringAsync(bytes);
            if (typeof result !== 'string' || Buffer.byteLength(result) > maxBytes) throw invalid();
            data = JSON.parse(result);
        } catch { throw decryptError(); }
        const list = data?.entries;
        if (data?.format !== format || !Array.isArray(list) || !list.length ||
            list.length > maxEntries || new Set(list.map(e => e?.key)).size !== list.length) throw invalid();
        const entries = list.map(decodeEntry);
        await check(revision);
        return { revision, entries };
    }
    async function commit(revision, entries) {
        const plain = JSON.stringify({ format, entries });
        if (entries.length > maxEntries || Buffer.byteLength(plain) > maxBytes) throw full();
        // A keychain prompt can take a while. Never hold a lock while prompting.
        const bytes = entries.length ? await box.encrypt(plain, maxRecord) : null;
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
                await renameAsyncRetry(tmp, file, { beforeAttempt: () => check(revision) });
            } finally { await fs.unlink(tmp).catch(() => {}); }
            return { revision: digest(bytes), count: entries.length };
        });
    }
    return { read, commit };
}
