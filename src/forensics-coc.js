// ISO/IEC 27037 & SANS DFIR 证据保管链（Chain of Custody, CoC）加密验真引擎
// 零外部依赖：基于流式 SHA-256 为原始检材登记唯一标识、获取时间（UTC）、处置人角色（DEFR/DES）与流转记录，支持分析前后二次哈希校验防篡改。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PATHS } from './config.js';
import { renameSyncRetry } from './fsretry.js';
import { INDEX_DIR_NAME } from './forensics-index.js';

export const COC_FILE_NAME = 'chain-of-custody.json';

/** 流式计算任意大小文件的 SHA-256（不会爆内存） */
export function hashFileSha256(filePath) {
    const stat = fs.statSync(filePath);
    if (!stat.isFile())
        throw new Error(`不是普通文件，无法计算证据哈希：${filePath}`);
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(1024 * 1024);
    try {
        let n;
        while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0)
            hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
    finally {
        fs.closeSync(fd);
    }
    return { sha256: hash.digest('hex'), sizeBytes: stat.size, mtimeIso: stat.mtime.toISOString() };
}

/** 定位案件保管链文件：默认放在 <caseDir>/.solo-index/chain-of-custody.json；未传目录时放 ~/.solo/forensics/chain-of-custody.json */
export function cocFilePath(caseDir = '') {
    const clean = String(caseDir || '').trim();
    if (clean) {
        if (clean.endsWith('.json'))
            return path.resolve(clean);
        const base = path.basename(clean) === INDEX_DIR_NAME ? clean : path.join(clean, INDEX_DIR_NAME);
        return path.join(path.resolve(base), COC_FILE_NAME);
    }
    return path.join(PATHS.home, 'forensics', COC_FILE_NAME);
}

const STANDARD = 'ISO/IEC 27037:2012 & SANS DFIR';
// Internal only; not serialized into the ledger or sent over Electron IPC.
const revisions = new WeakMap();
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function validExhibit(ex) {
    return ex && typeof ex === 'object' &&
        typeof ex.filePath === 'string' && ex.filePath.trim() !== '' &&
        typeof ex.acquisitionSha256 === 'string' && /^[a-f0-9]{64}$/i.test(ex.acquisitionSha256) &&
        (ex.events === undefined || Array.isArray(ex.events));
}
export function loadCocLedger(caseDir = '') {
    const file = cocFilePath(caseDir);
    const base = { standard: STANDARD, file, createdAt: new Date().toISOString(), exhibits: [] };
    let raw;
    try {
        raw = fs.readFileSync(file);
    } catch (e) {
        if (e.code === 'ENOENT') {
            const ledger = { ...base, ledgerState: 'missing', reason: '尚未建立保管链账本；没有核验任何检材。' };
            revisions.set(ledger, null);
            return ledger;
        }
        return { ...base, ledgerState: 'unreadable', reason: '无法读取保管链账本；请检查路径与访问权限。未执行核验。' };
    }
    let data;
    try { data = JSON.parse(raw.toString('utf8')); } catch { /* invalid JSON stays distinct from a missing ledger */ }
    if (!data || !Array.isArray(data.exhibits) || !data.exhibits.every(validExhibit)) {
        return { ...base, ledgerState: 'invalid', reason: '保管链账本损坏或结构无效；未执行核验。请保留原文件并从可信副本恢复。' };
    }
    const ledger = { standard: data.standard || STANDARD, file, createdAt: data.createdAt || base.createdAt,
        exhibits: data.exhibits, ledgerState: data.exhibits.length ? 'ready' : 'empty',
        reason: data.exhibits.length ? '' : '账本已建立但无已登记检材；没有核验任何检材。' };
    revisions.set(ledger, digest(raw));
    return ledger;
}

function saveCocLedger(ledger) {
    if (!revisions.has(ledger)) throw new Error(ledger.reason || '保管链账本不可写。');
    fs.mkdirSync(path.dirname(ledger.file), { recursive: true });
    const payload = { standard: ledger.standard, createdAt: ledger.createdAt, updatedAt: new Date().toISOString(), exhibits: ledger.exhibits };
    const tmp = ledger.file + '.' + crypto.randomUUID() + '.tmp';
    let owned = false;
    try {
        const fd = fs.openSync(tmp, 'wx', 0o600);
        owned = true;
        try {
            fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        // Re-check after hashing possibly large evidence; never replace changes already on disk.
        let current = null;
        try { current = digest(fs.readFileSync(ledger.file)); }
        catch (e) { if (e.code !== 'ENOENT') throw e; }
        if (current !== revisions.get(ledger)) throw new Error('保管链账本已发生变化，未覆盖；请重新读取后重试。');
        renameSyncRetry(tmp, ledger.file);
        owned = false;
    } finally {
        if (owned) fs.unlinkSync(tmp);
    }
}

/**
 * 按 ISO/IEC 27037 登记一份原始检材（计算获取时 SHA-256、大小、UTC 时间、处理人角色与采集方式）。
 * 若同一路径已登记则追加保管流转事件，绝不覆写原始 acquisitionSha256。
 */
export function registerCocExhibit({
    caseDir = '',
    filePath,
    exhibitId = '',
    handler = '',
    role = 'DES',
    method = 'Read-Only Acquisition',
    note = '',
} = {}) {
    const absPath = path.resolve(String(filePath || ''));
    if (!fs.existsSync(absPath))
        throw new Error(`检材文件不存在：${absPath}`);
    const ledger = loadCocLedger(caseDir);
    if (!revisions.has(ledger)) throw new Error(ledger.reason);
    const { sha256, sizeBytes, mtimeIso } = hashFileSha256(absPath);
    const now = new Date().toISOString();
    const who = String(handler || os.userInfo?.().username || 'analyst').trim();
    const roleTag = /^(DEFR|DES)$/i.test(role) ? role.toUpperCase() : 'DES';

    const existing = ledger.exhibits.find(e => path.resolve(e.filePath).toLowerCase() === absPath.toLowerCase());
    if (existing) {
        const intact = existing.acquisitionSha256 === sha256;
        existing.events = Array.isArray(existing.events) ? existing.events : [];
        existing.events.push({
            at: now,
            action: 'custody_transfer_or_check',
            handler: who,
            role: roleTag,
            sha256,
            intact,
            note: note || method,
        });
        saveCocLedger(ledger);
        return { ledgerFile: ledger.file, exhibit: existing, created: false, intact };
    }

    const id = String(exhibitId || `EX-${String(ledger.exhibits.length + 1).padStart(3, '0')}`).trim();
    const exhibit = {
        exhibitId: id,
        name: path.basename(absPath),
        filePath: absPath,
        sizeBytes,
        mtimeIso,
        acquisitionSha256: sha256,
        acquiredAt: now,
        acquiredBy: who,
        role: roleTag,
        method: String(method || 'Read-Only Acquisition').trim(),
        note: String(note || '').trim(),
        events: [
            {
                at: now,
                action: 'acquired',
                handler: who,
                role: roleTag,
                sha256,
                intact: true,
                note: note || method,
            },
        ],
    };
    ledger.exhibits.push(exhibit);
    saveCocLedger(ledger);
    return { ledgerFile: ledger.file, exhibit, created: true, intact: true };
}

/**
 * 对保管链中的全部（或指定）检材重新计算 SHA-256 并比对初始 acquisitionSha256，
 * 追加验真事件并输出 VERIFIED / TAMPERED / MISSING 结论。
 */
export function verifyCocLedger(caseDir = '', { handler = '', recordEvent = true } = {}) {
    const ledger = loadCocLedger(caseDir);
    const now = new Date().toISOString();
    const who = String(handler || os.userInfo?.().username || 'analyst').trim();
    const results = [];
    let verifiedCount = 0;
    let tamperedCount = 0;
    let missingCount = 0;

    for (const ex of ledger.exhibits) {
        if (!fs.existsSync(ex.filePath)) {
            missingCount++;
            results.push({
                exhibitId: ex.exhibitId,
                name: ex.name,
                filePath: ex.filePath,
                status: 'MISSING',
                expectedSha256: ex.acquisitionSha256,
                actualSha256: '',
            });
            continue;
        }
        const cur = hashFileSha256(ex.filePath);
        const ok = cur.sha256 === ex.acquisitionSha256;
        if (ok) verifiedCount++;
        else tamperedCount++;
        if (recordEvent) {
            ex.events = Array.isArray(ex.events) ? ex.events : [];
            ex.events.push({
                at: now,
                action: 'reverify',
                handler: who,
                role: ex.role || 'DES',
                sha256: cur.sha256,
                intact: ok,
                note: ok ? 'Pre/Post-analysis SHA-256 matched' : 'HASH MISMATCH DETECTED',
            });
        }
        results.push({
            exhibitId: ex.exhibitId,
            name: ex.name,
            filePath: ex.filePath,
            status: ok ? 'VERIFIED' : 'TAMPERED',
            expectedSha256: ex.acquisitionSha256,
            actualSha256: cur.sha256,
            sizeBytes: cur.sizeBytes,
        });
    }
    if (recordEvent && ledger.exhibits.length)
        saveCocLedger(ledger);
    return {
        ok: ledger.ledgerState === 'ready' && verifiedCount > 0 && tamperedCount === 0 && missingCount === 0,
        ledgerState: ledger.ledgerState,
        reason: ledger.reason,
        standard: ledger.standard,
        ledgerFile: ledger.file,
        checkedAt: now,
        total: ledger.exhibits.length,
        verifiedCount,
        tamperedCount,
        missingCount,
        results,
    };
}

/** 格式化为可直接贴入取证报告的 ISO/IEC 27037 Markdown 保管链表格 */
export function formatCocMarkdown(caseDir = '') {
    const ledger = loadCocLedger(caseDir);
    if (!ledger.exhibits.length) return ledger.reason;
    const lines = [
        `### ISO/IEC 27037 证据保管链（Chain of Custody）`,
        '',
        '| 编号 | 检材名 | 大小 | 初始 SHA-256 | 登记时间 (UTC) | 经手人 (角色) | 最近状态 |',
        '| --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (const ex of ledger.exhibits) {
        const last = (ex.events || []).at(-1);
        const st = last ? (last.intact ? '✓ 完整未篡改' : '✕ 哈希异常') : '已登记';
        lines.push(`| ${ex.exhibitId} | ${ex.name} | ${ex.sizeBytes} B | \`${ex.acquisitionSha256.slice(0, 16)}…\` | ${ex.acquiredAt} | ${ex.acquiredBy} (${ex.role}) | ${st} |`);
    }
    return lines.join('\n');
}
