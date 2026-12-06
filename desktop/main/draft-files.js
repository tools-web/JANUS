// 草稿只由 Electron 主进程写。正文先落盘，原子替换索引才算提交。
// 旧 drafts.json 仅作首次迁移输入；新索引存在时即使为空，也不能重新导入旧稿。
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { withDraftLock } from './draft-lock.js';
import { renameAsyncRetry } from '../../src/fsretry.js';

const INLINE = 50_000, SINGLE = 4 * 1024 * 1024, TOTAL = 16 * 1024 * 1024;
const MAX_COUNT = 40, queues = new Map();
const digest = s => createHash('sha256').update(s).digest('hex');
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const invalid = () => new Error('草稿文件不完整或格式不兼容，未覆盖。请另存当前输入并检查本机草稿文件。');
const validKey = k => typeof k === 'string' && k.length > 0 && k.length <= 1024;

// 同一个 home 的多个窗口共用一个读改写队列。失败只影响本次调用。
function serial(home, fn) {
    const key = process.platform === 'win32' ? home.toLowerCase() : home;
    const next = (queues.get(key) || Promise.resolve()).then(() => withDraftLock(home, fn));
    const end = () => { if (queues.get(key) === tail) queues.delete(key); };
    const tail = next.then(end, end);
    queues.set(key, tail);
    return next;
}

async function present(file) {
    try { await fs.lstat(file); return true; }
    catch (err) { if (err.code === 'ENOENT') return false; throw err; }
}

async function readJSON(file, optional = false) {
    let stat;
    try { stat = await fs.lstat(file); }
    catch (err) { if (optional && err.code === 'ENOENT') return undefined; throw err; }
    // JSON 最坏情况每个码元可编码为六字节 \uXXXX。不要解析异常庞大的文件。
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw invalid();
    const bytes = await fs.readFile(file);
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw invalid(); }
}

async function atomic(file, value) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
        try {
            await handle.writeFile(JSON.stringify(value), 'utf8');
            await handle.sync();
        } finally { await handle.close(); }
        await renameAsyncRetry(tmp, file);
    } catch (err) {
        await fs.unlink(tmp).catch(() => {});
        throw err;
    }
}

function validateSize(records) {
    if (records.size > MAX_COUNT)
        throw new Error('最多保存 40 份草稿。请先另存并清空不再需要的草稿，然后重试。');
    let total = 0;
    for (const { text } of records.values()) {
        if (text.length > SINGLE || (total += text.length) > TOTAL)
            throw new Error('草稿超出本机存储上限（单份 4,194,304、合计 16,777,216 个 UTF-16 码元）。请先另存，减少内容后重试。');
    }
}

// Write outside the live store. Resolve parent aliases (including Windows
// junctions) before checking containment; never use a session key as a path.
async function exportPath(dir, file) {
    if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.json' ||
        (process.platform === 'win32' && (/^\\\\[?.]\\/.test(file) || file.slice(path.parse(file).root.length).includes(':'))))
        throw new Error('请选择新的 .json 文件。');
    const parent = await fs.realpath(path.dirname(file));
    const relative = path.relative(await fs.realpath(dir), parent);
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
        throw new Error('请选择 JANUS 个人资料目录之外的位置，避免改动本机数据。');
    return path.join(parent, path.basename(file));
}

// Serialize one entry at a time: escaping an entire full store in a single
// JSON.stringify can temporarily multiply its memory footprint. Hash the JSON
// string, not raw UTF-8 text (which silently replaces lone UTF-16 surrogates).
async function publishExport(file, snapshot) {
    const tmp = path.join(path.dirname(file), '.janus-export-' + randomUUID() + '.tmp');
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
        const expected = createHash('sha256');
        const write = async chunk => {
            await handle.writeFile(chunk, 'utf8');
            expected.update(chunk);
        };
        try {
            const { drafts, conflicts, ...header } = snapshot;
            await write(JSON.stringify(header).slice(0, -1));
            for (const [name, rows] of [['drafts',drafts],['conflicts',conflicts]]) {
                await write(',\n"' + name + '":[');
                for (const [i, row] of rows.entries()) {
                    const sha256 = digest(JSON.stringify(row.text));
                    await write((i ? ',\n' : '\n') + JSON.stringify({...row,sha256}));
                }
                await write('\n]');
            }
            await write('\n}\n');
            await handle.sync();
        } finally { await handle.close(); }
        const check = createHash('sha256');
        const reader = await fs.open(tmp, 'r');
        try {
            for await (const chunk of reader.createReadStream({autoClose:false})) check.update(chunk);
        } finally { await reader.close(); }
        const sha256 = check.digest('hex');
        if (sha256 !== expected.digest('hex')) throw new Error('导出文件回读校验失败，未发布。');
        // A same-directory hard link publishes the verified bytes in one step
        // without replacing even a concurrently created destination.
        try { await fs.link(tmp, file); }
        catch (err) {
            if (err.code === 'EEXIST') throw new Error('文件已存在，未覆盖。请另选文件名。');
            throw new Error('无法安全创建导出文件（' + err.code + '）。请检查权限并选择支持硬链接的位置，例如本机 NTFS 磁盘。');
        }
        return {drafts:snapshot.drafts.length, conflicts:snapshot.conflicts.length, sha256};
    } finally {
        await fs.unlink(tmp).catch(err => {
            throw new Error('请检查目标文件。明文临时文件未能清理（' + err.code + '）：' + tmp);
        });
    }
}

export function createDraftFiles(home) {
    const dir = path.resolve(home);
    const index = path.join(dir, 'drafts-v2.json');
    // 仅凭索引不存在，无法区分从未迁移和已迁移后索引丢失。
    // 标记只表示“必须有索引”，不含正文；中途断电留下单独标记时宁可停止，也不复活旧稿。
    const guard = path.join(dir, 'drafts-v2.required');
    // 文件名只来自本地 UUID，不使用会话名或来自 IPC 的路径。
    const blob = id => path.join(dir, 'draft-v2-' + id + '.json');
    const remove = id => fs.unlink(blob(id)).catch(() => { /* 已提交时，清理失败不能误报保存失败 */ });

    // Immutable local recovery copies are independent of the primary index:
    // never promote a losing edit, and never discard another conflict to make room.
    // Hash the exact serialized record, including a nonce so a stale delete cannot
    // remove a newly rescued copy even if the user typed the identical text again.
    const conflictPath = id => {
        if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw invalid();
        return path.join(dir, 'draft-conflict-' + id + '.json');
    };
    async function conflictIds(strict = false) {
        return (await fs.readdir(dir)).flatMap(name => {
            const match = /^draft-conflict-([a-f0-9]{64})\.json$/.exec(name);
            if (strict && !match && /^draft-conflict-.*\.json$/i.test(name)) throw invalid();
            return match ? [match[1]] : [];
        });
    }
    async function conflict(id) {
        const row = await readJSON(conflictPath(id));
        if (!object(row) || row.version !== 1 || !validKey(row.key) ||
            typeof row.text !== 'string' || !row.text || row.text.length > SINGLE ||
            !Number.isSafeInteger(row.at) || digest(JSON.stringify(row)) !== id)
            throw new Error('冲突副本校验失败。请检查本机文件。');
        return row;
    }
    async function listConflicts() {
        const result = [];
        for (const id of await conflictIds()) {
            try {
                const { key, at, text } = await conflict(id);
                result.push({ id, key, at, length: text.length });
            } catch {
                result.push({ id, key: '损坏的副本', at: 0, length: 0, damaged: true });
            }
        }
        return result.sort((a,b) => b.at - a.at || a.id.localeCompare(b.id));
    }
    async function rescue(key, text) {
        if (!validKey(key) || typeof text !== 'string' || !text || text.length > SINGLE) throw invalid();
        const ids = await conflictIds();
        let total = text.length;
        for (const id of ids) {
            // A damaged copy must not hide healthy ones. Charge its full slot
            // conservatively; never evict or overwrite even an unreadable file.
            let row;
            try { row = await conflict(id); }
            catch { total += SINGLE; continue; }
            if (row.key === key && row.text === text) return id;
            total += row.text.length;
        }
        if (ids.length >= MAX_COUNT || total > TOTAL)
            throw new Error('冲突副本空间已满，请先另存，再清理已确认的副本。');
        const row = { version: 1, nonce: randomUUID(), at: Date.now(), key, text };
        const id = digest(JSON.stringify(row));
        await atomic(conflictPath(id), row);
        return id;
    }
    async function rejectConflict(key, text) {
        const reason = '另一窗口已修改这份草稿，未覆盖。';
        if (!text) throw new Error(reason + '清空操作未生效，请重新打开核对。');
        try { await rescue(key, text); }
        catch {
            throw new Error(reason + '冲突副本保存失败，请立即另存当前输入，并检查磁盘或副本容量。');
        }
        throw new Error(reason + '本次文字已单独保留为本机冲突副本，可查看或另存。');
    }

    async function load({readOnly = false} = {}) {
        const legacy = !await present(index);
        const guarded = await present(guard);
        if (legacy && guarded)
            throw new Error('草稿索引缺失，迁移可能中断或文件已丢失。已停止读写，不会重新导入旧稿。请先另存当前输入，恢复完整索引后重试。');
        // 已有的早期 v2 安装首次打开时补标记，先于解析，因此损坏的索引也不会被误判为初次使用。
        if (!readOnly && !legacy && !guarded) await atomic(guard, { version: 2 });
        const saved = legacy ? undefined : await readJSON(index);
        if (!legacy && (!object(saved) || saved.version !== 2)) throw invalid();
        const data = legacy ? await readJSON(path.join(dir, 'drafts.json'), true) : saved.records;
        if (!(legacy && data === undefined) && !object(data)) throw invalid();
        const records = new Map(), refs = new Map();
        let total = 0;
        for (const [key, row] of Object.entries(data || {})) {
            if (!validKey(key) || !object(row) || !Number.isFinite(row.at)) throw invalid();
            let text = row.text, revision = row.revision;
            if (!legacy && !(typeof revision === 'string' &&
                /^(?:[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(revision))) throw invalid();
            if (!legacy && Object.hasOwn(row, 'sha256')) {
                if (text !== undefined || refs.has(revision)) throw invalid();
                text = await readJSON(blob(revision));
                if (typeof text !== 'string' || digest(JSON.stringify(text)) !== row.sha256) throw invalid();
                refs.set(revision, row.sha256);
            }
            if (typeof text !== 'string' || text.length > SINGLE || (total += text.length) > TOTAL) throw invalid();
            if (legacy) revision = digest(JSON.stringify([key, row.at, text]));
            const record = { text, at: row.at, revision };
            if (legacy ? text.length === INLINE : row.legacyLimit === true) record.legacyLimit = true;
            records.set(key, record);
        }
        return { records, refs, legacy };
    }

    async function snapshot() {
        const {records, legacy} = await load({readOnly:true});
        const drafts = Array.from(records, ([key,row]) => ({key, ...row, legacyLimit:!!row.legacyLimit}));
        const conflicts = [];
        let total = 0;
        for (const id of await conflictIds(true)) {
            const {key,at,text} = await conflict(id);
            if ((total += text.length) > TOTAL || conflicts.length >= MAX_COUNT) throw invalid();
            conflicts.push({key,at,id,text});
        }
        return {format:'janus-drafts', version:1, exportedAt:Date.now(), source:legacy ? 'legacy' : 'v2', drafts, conflicts};
    }

    async function commit(changes) {
        if (!Array.isArray(changes)) throw invalid();
        const { records, refs, legacy } = await load();
        const seen = new Set(), now = Date.now();
        let changed = false;
        for (const change of changes) {
            if (!object(change)) throw invalid();
            const { key, text, expected } = change;
            if (!validKey(key) || seen.has(key) || typeof text !== 'string' ||
                !(expected === null || typeof expected === 'string')) throw invalid();
            seen.add(key);
            const old = records.get(key);
            // 回执丢失后的同值重试是幂等的。只有空字符串删除；纯空白也是原文。
            if (old ? text !== '' && old.text === text : text === '') continue;
            if ((old?.revision ?? null) !== expected) await rejectConflict(key, text);
            if (text === '') records.delete(key);
            else records.set(key, { text, at: now, revision: randomUUID() });
            changed = true;
        }
        const result = Object.fromEntries(records);
        if (!changed && !(legacy && changes.length && records.size)) return result;
        // 旧的 30 天和第 41 份淘汰会丢掉唯一原稿。保留旧稿，超量明确拒绝整批。
        validateSize(records);
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        const rows = [], created = [], obsolete = new Set(refs.keys());
        try {
            for (const [key, { text, ...meta }] of records) {
                if (text.length <= INLINE) {
                    rows.push([key, { ...meta, text }]);
                    continue;
                }
                const id = meta.revision;
                let sha256 = refs.get(id);
                if (!sha256) {
                    sha256 = digest(JSON.stringify(text));
                    await atomic(blob(id), text);
                    created.push(id);
                }
                obsolete.delete(id);
                rows.push([key, { ...meta, sha256 }]);
            }
            // 先提交标记，再提交首份索引，避免成功落盘的索引处于没有标记的状态。
            if (legacy) await atomic(guard, { version: 2 });
            try {
                await atomic(index, { version: 2, records: Object.fromEntries(rows) });
            } catch (err) {
                // 只有本次创建标记且确认首次提交失败、索引仍不存在时才撤销标记。
                // 无法确认或清理失败时保留标记，下一次读写明确报错而非无声回退。
                if (legacy && !await present(index).catch(() => true))
                    await fs.unlink(guard).catch(() => {});
                throw err;
            }
        } catch (err) {
            await Promise.all(created.map(remove));
            throw err;
        }
        // 只清理上个已提交索引引用且本次不用的文件；绝不遍历用户目录删除。
        await Promise.all([...obsolete].map(remove));
        return result;
    }
    return {
        async exportAll(filePath) {
            // Snapshot both groups under one lock. Slow export I/O must not
            // block new edits or cause other windows to time out acquiring it.
            const data = await serial(dir, snapshot);
            return publishExport(await exportPath(dir, filePath), data);
        },
        read: () => serial(dir, async () => Object.fromEntries((await load()).records)),
        write: changes => serial(dir, () => commit(changes)),
        preserveConflict: (key, text) => serial(dir, () => rescue(key, text)),
        listConflicts: () => serial(dir, listConflicts),
        readConflict: id => serial(dir, async () => (await conflict(id)).text),
        deleteConflict: id => serial(dir, async () => {
            await conflict(id);
            await fs.unlink(conflictPath(id));
            return true;
        }),
    };
}
