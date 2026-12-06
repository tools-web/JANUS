// Solo Desktop 防篡改哈希链行动审计账本（对标 2026 OWASP Agentic Top 10 / DFIR 端点审计实践）。
// 追加写入 ~/.solo/audit/ledger-YYYY-MM.jsonl，每条记录自动经 redactSecrets 脱敏并串联前序 SHA-256 哈希，支持一键验真与 CSV/SIEM 导出。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './redact.js';
import { resolveSoloHome } from './solo-home.js';

const GENESIS_HASH = '0'.repeat(64);
const tailStateCache = new Map(); // filePath -> { seq, hash, stat }

export function auditLedgerDir() {
    const home = resolveSoloHome();
    return path.join(home, 'audit');
}

function currentLedgerFile(now = new Date()) {
    const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    return path.join(auditLedgerDir(), `ledger-${ym}.jsonl`);
}

function canonicalPayload(rec) {
    return JSON.stringify({
        seq: rec.seq,
        ts: rec.ts,
        sessionId: rec.sessionId,
        domain: rec.domain,
        tool: rec.tool,
        outcome: rec.outcome,
        guard: rec.guard,
        summary: rec.summary,
        durationMs: rec.durationMs,
    });
}

function computeEntryHash(prevHash, rec) {
    return crypto.createHash('sha256').update(`${prevHash}\n${canonicalPayload(rec)}`, 'utf8').digest('hex');
}

const READ_BLOCK = 32 * 1024;
const PAGE_SCAN_LINES = 2048;
const MAX_LEDGER_LINE_BYTES = 1024 * 1024;
const ledgerMonth = file => path.basename(file).slice('ledger-'.length, -'.jsonl'.length);

// before 是独占的字节上界。先按 LF 字节分行，再解码完整行；UTF-8 字符可以横跨块。
function* reverseLedgerLines(file, before, requireFinalLF = false) {
    const fd = fs.openSync(file, 'r');
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile()) throw new Error('审计账本不是普通文件');
        const size = stat.size;
        const stop = before ?? size;
        if (stop > size) throw new RangeError('审计游标已失效，请重新查询');
        if (before > 0 && before < size) {
            const prev = Buffer.alloc(1);
            if (fs.readSync(fd, prev, 0, 1, before - 1) !== 1 || prev[0] !== 10)
                throw new RangeError('审计游标不在记录边界，请重新查询');
        }
        if (!stop) return;
        let fragments = [];
        let fragmentBytes = 0;
        function line(head) {
            if (fragmentBytes + head.length > MAX_LEDGER_LINE_BYTES)
                throw new Error('审计记录超过 1 MiB 安全上限');
            if (!fragments.length) return head.toString('utf8');
            fragments.push(head);
            const text = Buffer.concat(fragments.reverse()).toString('utf8');
            fragments = [];
            fragmentBytes = 0;
            return text;
        }
        let end = stop;
        while (end > 0) {
            const start = Math.max(0, end - READ_BLOCK);
            const block = Buffer.allocUnsafe(end - start);
            for (let n = 0; n < block.length;) {
                const count = fs.readSync(fd, block, n, block.length - n, start + n);
                if (!count) throw new Error('审计文件在读取时发生变化，请重新查询');
                n += count;
            }
            if (requireFinalLF && end === stop && block[block.length - 1] !== 10)
                throw new Error('审计尾行缺少换行，拒绝追加');
            let right = block.length;
            while (right > 0) {
                const lf = block.lastIndexOf(10, right - 1);
                if (lf < 0) break;
                const offset = start + lf + 1;
                if (offset < stop) yield { offset, text: line(block.subarray(lf + 1, right)) };
                right = lf;
            }
            if (right) {
                fragmentBytes += right;
                if (fragmentBytes > MAX_LEDGER_LINE_BYTES)
                    throw new Error('审计记录超过 1 MiB 安全上限');
                fragments.push(block.subarray(0, right));
            }
            end = start;
        }
        yield { offset: 0, text: line(Buffer.alloc(0)) };
    } finally {
        fs.closeSync(fd);
    }
}

function readTailState(filePath) {
    let stat;
    try {
        stat = fs.statSync(filePath);
        if (!stat.isFile()) throw new Error('审计账本不是普通文件');
    } catch (err) {
        tailStateCache.delete(filePath);
        if (err.code === 'ENOENT') return { seq: 0, hash: GENESIS_HASH, stat: null };
        throw err;
    }
    const cached = tailStateCache.get(filePath);
    if (cached && ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].every(key => cached.stat[key] === stat[key]))
        return cached;
    tailStateCache.delete(filePath);

    let last;
    let count = 0;
    for (const { text } of reverseLedgerLines(filePath, undefined, true)) {
        if (!text.trim()) continue;
        if (++count !== 1) continue;
        last = JSON.parse(text);
        if (last === null || typeof last !== 'object' || Array.isArray(last))
            throw new Error('审计尾行不是记录对象，拒绝追加');
        // 缺 seq 的旧记录仍按非空行数回退；正常账本只需尾行。
        if (last.seq !== undefined) {
            if (!Number.isSafeInteger(last.seq) || last.seq < 1 || last.seq === Number.MAX_SAFE_INTEGER)
                throw new Error('审计尾行序号无效，拒绝追加');
            break;
        }
    }
    return { seq: last?.seq ?? count, hash: typeof last?.entryHash === 'string' ? last.entryHash : GENESIS_HASH, stat };
}

export function resetAuditLedgerCache() {
    tailStateCache.clear();
}

// 2.6.33：审计台账的 domain 只能是这些规范值。真实台账里出现过 8 条 domain 字段是 workDomain 函数的源码文本
// （`() => normalizeWorkDomain(...)`）——某次把函数当字符串传了进来（多半是跑到半截改好的构建）。台账是防篡改的取证记录，
// 字段必须干净：这里统一在唯一写入口收口，认不出的（函数源码、乱七八糟的串）一律落到 'auto'，不再污染台账。
const AUDIT_DOMAINS = new Set(['auto', 'coding', 'security', 'forensics', 'ir', 'daily']);
export function clampDomain(domain) {
    let v = domain;
    try { if (typeof v === 'function') v = v(); } catch { v = ''; }
    const d = String(v ?? '').trim().toLowerCase();
    return AUDIT_DOMAINS.has(d) ? d : 'auto';
}

// Keep delimiters and line starts intact until all masking has finished. Never sign
// a clipped credential prefix merely because its closing delimiter was past column 320.
function auditSummary(value) {
    const raw = String(value || '');
    if (raw.length > 65536) return '〔摘要过长，已省略〕';
    // Empty lines add no content to the eventual single-line summary. Drop them
    // first so a line-anchored secret rule cannot repeatedly scan a blank tail.
    const nonblank = raw.replace(/^[^\S\r\n\u2028\u2029]*[\r\n\u2028\u2029]+/gm, '');
    const masked = redactSecrets(nonblank, { incompleteKeyText:'〔私钥块不完整，已省略摘要〕' }).text;
    return masked.replace(/\s+/g, ' ').trim()
        .replace(/(\bAuthorization\s*:\s*Bearer\s+)([A-Za-z0-9._~+\/-]{14,}=*)/gi, (_, head, tok) => `${head}‹redacted ${tok.length} chars›`)
        .slice(0, 320);
}
/** 非阻塞追加一条防篡改脱敏审计记录（任何 IO 异常静默降级，绝不中断主对话） */
export function appendAuditEntry({
    sessionId = '',
    domain = 'auto',
    tool = '',
    outcome = 'allow',
    guard = 'none',
    summary = '',
    durationMs = 0,
    now = new Date(),
} = {}) {
    // 防止未指定 SOLO_HOME 的单元测试把测试用假工具调用污染到用户真实 ~/.solo/audit
    if (process.env.NODE_TEST_CONTEXT && !process.env.SOLO_HOME)
        return null;
    try {
        const filePath = currentLedgerFile(now);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const tail = readTailState(filePath);
        const safeSummary = auditSummary(summary);
        const rec = {
            seq: tail.seq + 1,
            ts: now.toISOString(),
            sessionId: String(sessionId || ''),
            domain: clampDomain(domain),
            tool: String(tool || ''),
            outcome: String(outcome || 'allow'),
            guard: String(guard || 'none'),
            summary: safeSummary,
            durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
        };
        const prevHash = tail.hash;
        const entryHash = computeEntryHash(prevHash, rec);
        const full = { ...rec, prevHash, entryHash };
        const line = JSON.stringify(full) + '\n';
        fs.appendFileSync(filePath, line, 'utf8');
        tailStateCache.delete(filePath);
        try {
            const stat = fs.statSync(filePath);
            if (stat.size === (tail.stat?.size ?? 0) + Buffer.byteLength(line) &&
                (!tail.stat || (stat.dev === tail.stat.dev && stat.ino === tail.stat.ino)))
                tailStateCache.set(filePath, { seq: rec.seq, hash: entryHash, stat });
        } catch {
            // 追加已经成功，无法建立缓存不应把它报告成写入失败。
        }
        return full;
    }
    catch {
        return null;
    }
}

export function listAuditLedgerFiles({ strict = false, directory = auditLedgerDir() } = {}) {
    const dir = path.resolve(directory);
    try {
        const rootStat = fs.lstatSync(dir);
        if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
            throw new Error('审计目录必须是本地普通目录，不能是链接或重解析点');
        const root = fs.realpathSync.native(dir);
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter(entry => /^ledger-\d{4}-\d{2}\.jsonl$/i.test(entry.name))
            .map(entry => {
                if (!entry.isFile() || entry.isSymbolicLink())
                    throw new Error('审计账本 ' + entry.name + ' 不是普通文件');
                const file = path.join(dir, entry.name);
                const real = fs.realpathSync.native(file);
                if (path.dirname(real) !== root)
                    throw new Error('审计账本 ' + entry.name + ' 超出所选目录');
                return file;
            })
            .sort();
    }
    catch (error) {
        if (strict && error.code !== 'ENOENT') throw error;
        return [];
    }
}

// All scopes, including handoffs, use inclusive UTC calendar days. Stored ts is UTC ISO.
export function auditScope({ outcome = '', tool = '', sessionId = '', fromDay = '', toDay = '' } = {}) {
    for (const value of [outcome, tool, sessionId, fromDay, toDay])
        if (typeof value !== 'string' || value.length > 512) throw new TypeError('筛选条件必须是 512 字以内的文本');
    for (const day of [fromDay, toDay]) {
        if (!day) continue;
        const stamp = Date.parse(day + 'T00:00:00.000Z');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== day)
            throw new RangeError('请输入有效的 UTC 日期');
    }
    if (fromDay && toDay && fromDay > toDay) throw new RangeError('开始日期不能晚于结束日期');
    return { outcome, tool: tool.trim(), sessionId: sessionId.trim(), fromDay, toDay };
}

function scanRecent({ limit, cursor = null, ...filters }, scanLines, skipUnreadable, directory, failMalformed = false) {
    const { outcome, tool, sessionId, fromDay, toDay } = auditScope(filters);
    const files = listAuditLedgerFiles({ strict: !skipUnreadable, directory }).reverse().filter(file => {
        const month = ledgerMonth(file);
        return (!fromDay || month >= fromDay.slice(0, 7)) && (!toDay || month <= toDay.slice(0, 7));
    });
    let first = 0, before;
    if (cursor !== null) {
        const m = typeof cursor === 'string' && /^(\d{4}-\d{2}):(0|[1-9]\d{0,15})$/.exec(cursor);
        if (!m || !Number.isSafeInteger(Number(m[2]))) throw new TypeError('审计游标格式不正确');
        before = Number(m[2]);
        first = files.findIndex(f => ledgerMonth(f) === m[1]);
        if (first < 0) throw new RangeError('审计游标月份已失效，请重新查询');
    }
    const entries = [];
    const needle = String(tool).toLowerCase();
    let scanned = 0, skippedCorrupt = 0;
    for (let i = first; i < files.length; i++) {
        const file = files[i];
        const month = ledgerMonth(file);
        try {
            for (const { offset, text } of reverseLedgerLines(file, i === first ? before : undefined)) {
                let row;
                if (text.trim()) {
                    try { row = JSON.parse(text); } catch {
                        skippedCorrupt++;
                        if (failMalformed) throw new Error('审计账本包含损坏记录，已停止导出');
                    }
                    if (row !== undefined && (!row || typeof row !== 'object' || Array.isArray(row))) {
                        skippedCorrupt++;
                        if (failMalformed) throw new Error('审计账本包含非对象记录，已停止导出');
                        row = undefined;
                    }
                }
                const day = typeof row?.ts === 'string' ? row.ts.slice(0, 10) : '';
                if (row &&
                    (!(fromDay || toDay) || (day && (!fromDay || day >= fromDay) && (!toDay || day <= toDay))) &&
                    (!outcome || row.outcome === outcome) &&
                    (!sessionId || row.sessionId === sessionId) &&
                    (!needle || String(row.tool || '').toLowerCase().includes(needle)))
                    entries.push(row);
                if (++scanned >= scanLines || entries.length >= limit) {
                    const more = offset > 0 || i + 1 < files.length;
                    return { entries, nextCursor: more ? month + ':' + offset : null,
                        ...(skippedCorrupt ? { skippedCorrupt } : {}) };
                }
            }
        } catch (err) {
            if (!skipUnreadable) throw err;
        }
    }
    return { entries, nextCursor: null, ...(skippedCorrupt ? { skippedCorrupt } : {}) };
}

/** 旧接口保持数组返回值；CSV 默认取 5000 条，不套用交互页上限。 */
export function readRecentAuditEntries({ limit = 100, outcome, tool, sessionId } = {}) {
    if (!(limit > 0)) return [];
    return scanRecent({ limit, outcome, tool, sessionId }, Infinity, true).entries;
}

/** 只读分页。nextCursor 是继续扫描的位置，稀疏筛选时可能返回空页。 */
export function queryAuditPage({ limit = 50, cursor, ...filters } = {}, directory) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200)
        throw new RangeError('审计分页 limit 必须是 1 到 200 的整数');
    return scanRecent({ limit, ...filters, cursor }, PAGE_SCAN_LINES, false, directory);
}

/** 全链 SHA-256 防篡改完整性校验（可验单个文件或全部月度账本） */
export function verifyAuditLedger(singleFile = '', directory) {
    // 按 LF 字节分行后再解码，内存开销与最长单行而非月度文件大小相关。
    function* forwardLines(file) {
        const fd = fs.openSync(file, 'r');
        try {
            const stat = fs.fstatSync(fd);
            if (!stat.isFile()) throw new Error('审计路径不是普通文件');
            const size = stat.size; // 并发追加留给下一次校验。
            let pending = [];
            let pendingBytes = 0;
            let consumed = 0;
            while (consumed < size) {
                const capacity = Math.min(READ_BLOCK, size - consumed);
                const buffer = Buffer.allocUnsafe(capacity);
                const n = fs.readSync(fd, buffer, 0, capacity, consumed);
                if (!n) throw new Error('审计文件在校验时被截断');
                consumed += n;
                const block = buffer.subarray(0, n);
                let start = 0;
                for (let end; (end = block.indexOf(10, start)) !== -1; start = end + 1) {
                    const segment = block.subarray(start, end);
                    if (pending.length) {
                        pending.push(segment);
                        pendingBytes += segment.length;
                        if (pendingBytes > MAX_LEDGER_LINE_BYTES)
                            throw new Error('审计记录超过 1 MiB 安全上限');
                        const line = Buffer.concat(pending).toString('utf8');
                        pending = [];
                        pendingBytes = 0;
                        yield line;
                    } else {
                        yield segment.toString('utf8');
                    }
                }
                if (start < n) {
                    const tail = block.subarray(start);
                    pendingBytes += tail.length;
                    if (pendingBytes > MAX_LEDGER_LINE_BYTES)
                        throw new Error('审计记录超过 1 MiB 安全上限');
                    pending.push(tail);
                }
            }
            if (pending.length) yield Buffer.concat(pending).toString('utf8');
        } finally {
            fs.closeSync(fd);
        }
    }

    const files = singleFile ? [singleFile] : listAuditLedgerFiles({ strict: true, directory });
    const broken = [];
    let totalEntries = 0;
    let blockedCount = 0;
    let errorCount = 0;

    for (const file of files) {
        let expectedPrev = GENESIS_HASH;
        let expectedSeq = 1;
        let line = 0;
        const name = path.basename(file);
        try {
            for (const text of forwardLines(file)) {
                line++;
                if (!text.trim()) continue;
                totalEntries++;
                let row;
                try {
                    row = JSON.parse(text);
                } catch {
                    broken.push({ file: name, line, seq: expectedSeq, reason: 'JSON 语法损坏' });
                    continue;
                }
                if (!row || typeof row !== 'object' || Array.isArray(row)) {
                    broken.push({ file: name, line, seq: expectedSeq, reason: '审计记录必须是 JSON 对象' });
                    continue;
                }
                if (row.outcome === 'blocked') blockedCount++;
                if (row.outcome === 'error') errorCount++;
                if (row.seq !== expectedSeq) {
                    broken.push({ file: name, line, seq: row.seq ?? 0, reason: `序号断层（期望 #${expectedSeq}，实际 #${row.seq}）` });
                }
                if (row.prevHash !== expectedPrev) {
                    broken.push({ file: name, line, seq: row.seq ?? expectedSeq, reason: '前序哈希不匹配（疑似历史行被删改）' });
                }
                const recomputed = computeEntryHash(row.prevHash || '', row);
                if (row.entryHash !== recomputed) {
                    broken.push({ file: name, line, seq: row.seq ?? expectedSeq, reason: '本行 SHA-256 哈希不匹配（内容被篡改）' });
                }
                expectedPrev = typeof row.entryHash === 'string' ? row.entryHash : recomputed;
                expectedSeq = (Number(row.seq) || expectedSeq) + 1;
            }
        } catch (e) {
            broken.push({ file: name, line: 0, seq: 0, reason: `读取失败：${e?.message ?? e}` });
        }
    }

    return {
        ok: broken.length === 0,
        filesChecked: files.length,
        totalEntries,
        blockedCount,
        errorCount,
        broken,
    };
}

// OWASP CSV Formula Injection (CWE-1236) 防护：表格软件会把 = / + / - / @ / Tab / CR 开头的文本单元格当公式执行，
// 导出时统一前置单引号转义为纯文本，绝不修改底层 JSONL 账本数据与哈希链。
const CSV_FORMULA_PREFIX_RE = /^(?:\s*[=+\-@]|[\t\r\n])/u;

function csvCell(v, stats) {
    if (typeof v === 'number' && Number.isFinite(v))
        return String(v);
    // Apply today's rules to historical text before CSV quoting; never rewrite the ledger.
    const masked = redactSecrets(String(v ?? ''), { incompleteKeyText:'〔私钥块不完整，已省略此单元格〕' });
    stats.redactedCount += masked.count;
    let s = masked.text;
    if (s && CSV_FORMULA_PREFIX_RE.test(s))
        s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 导出带 UTF-8 BOM 的审计 CSV（可直接用 Excel 打开或导入 SIEM） */
export function buildAuditCsv({ limit = 5000, includeDetails = true, ...filters } = {}, directory) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new RangeError('导出上限为 1 到 5000 条');
    if (typeof includeDetails !== 'boolean') throw new TypeError('明细选项必须是布尔值');
    const integrity = verifyAuditLedger('', directory);
    if (!integrity.ok) throw new Error('账本完整性核验未通过，已停止导出');
    const { entries } = scanRecent({ ...auditScope(filters), limit: limit + 1 }, Infinity, false, directory, true);
    const rows = entries.slice(0, limit);
    const header = ['seq', 'ts', 'sessionId', 'domain', 'tool', 'outcome', 'guard', 'durationMs', 'summary', 'entryHash']
        .filter(key => includeDetails || (key !== 'sessionId' && key !== 'summary'));
    const stats = { redactedCount: 0 };
    const lines = [header.join(',')];
    for (const r of rows)
        lines.push(header.map(k => csvCell(r[k], stats)).join(','));
    return { csv: '\uFEFF' + lines.join('\r\n') + '\r\n', count: rows.length, redactedCount: stats.redactedCount,
        truncated: entries.length > limit, verified: true };
}

export function exportAuditCsv(options) {
    return buildAuditCsv(options).csv;
}
