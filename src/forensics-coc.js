// ISO/IEC 27037 & SANS DFIR 证据保管链（Chain of Custody, CoC）加密验真引擎
// 零外部依赖：基于流式 SHA-256 为原始检材登记唯一标识、获取时间（UTC）、处置人角色（DEFR/DES）与流转记录，支持分析前后二次哈希校验防篡改。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PATHS } from './config.js';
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

export function loadCocLedger(caseDir = '') {
    const file = cocFilePath(caseDir);
    if (!fs.existsSync(file)) {
        return {
            standard: 'ISO/IEC 27037:2012 & SANS DFIR',
            file,
            createdAt: new Date().toISOString(),
            exhibits: [],
        };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return {
            standard: parsed.standard || 'ISO/IEC 27037:2012 & SANS DFIR',
            file,
            createdAt: parsed.createdAt || new Date().toISOString(),
            exhibits: Array.isArray(parsed.exhibits) ? parsed.exhibits : [],
        };
    }
    catch {
        return { standard: 'ISO/IEC 27037:2012 & SANS DFIR', file, createdAt: new Date().toISOString(), exhibits: [] };
    }
}

function saveCocLedger(ledger) {
    fs.mkdirSync(path.dirname(ledger.file), { recursive: true });
    const payload = {
        standard: ledger.standard,
        createdAt: ledger.createdAt,
        updatedAt: new Date().toISOString(),
        exhibits: ledger.exhibits,
    };
    fs.writeFileSync(ledger.file, JSON.stringify(payload, null, 2), 'utf8');
    return ledger;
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
        ok: tamperedCount === 0 && missingCount === 0,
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
    if (!ledger.exhibits.length)
        return '（尚未登记 ISO/IEC 27037 检材保管链，可使用 `ForensicsIndex(action="coc_add", target="<检材路径>")` 登记）';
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
