// All cooperating readers/writers take the same local OS lock. SQLite supplies
// the platform locking, not storage: no schema, rows, journal files or draft data.
// Never unlink this file on unlock: another process may already have opened it.
import { closeSync, openSync } from 'node:fs';
import { lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const unsafe = () => new Error('本机草稿锁文件异常，已停止读写。请另存输入并检查 drafts-v2.lock。');
async function identity(file) {
    const stat = await lstat(file, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size !== 0n) throw unsafe();
    return [stat.dev, stat.ino].join(':');
}

async function prepare(file) {
    try { return await identity(file); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
    // Only open a *new* file ourselves. Closing another descriptor for an
    // existing SQLite lock can release process-wide POSIX record locks.
    try { closeSync(openSync(file, 'wx', 0o600)); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    return identity(file);
}

export async function withDraftLock(dir, fn) {
    // Lazy import keeps unrelated desktop functions usable on hosts without
    // node:sqlite. Never fall back to an unprotected write.
    const { DatabaseSync } = await import('node:sqlite').catch(() => {
        throw new Error('当前运行环境缺少本机草稿锁支持，已停止读写。请先另存输入。');
    });
    const file = path.resolve(dir, 'drafts-v2.lock');
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const id = await prepare(file);
    const deadline = performance.now() + 3000;
    for (let pause = 12; ; pause = Math.min(80, pause * 2)) {
        let db;
        try {
            db = new DatabaseSync(file);
            db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=MEMORY; BEGIN IMMEDIATE');
        } catch (err) {
            db?.close();
            // SQLITE_BUSY / SQLITE_LOCKED, including extended result codes.
            if (err.code !== 'ERR_SQLITE_ERROR' || ![5, 6].includes(err.errcode & 255)) throw err;
            if (performance.now() >= deadline)
                throw new Error('另一进程仍在处理本机草稿，本次尚未读写。请稍后重试或另存当前输入。');
            await delay(pause);
            continue;
        }
        try {
            if (await identity(file) !== id) throw unsafe();
            // Keep application errors outside the contention retry loop. A
            // failed callback might already have committed its index.
            return await fn();
        } finally {
            db.close(); // Rolls back the empty transaction and releases the lock.
        }
    }
}
