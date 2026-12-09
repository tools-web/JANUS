// Read / Write / Edit —— 文件三件套。读写都经过 Host，所以本机和 SSH 服务器上的文件用法一样。
// 安全规则（来自 Claude Code）：编辑前必须读过、读后被外部改过要重读、old_string 必须唯一。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { localHost } from '../host.js';
import { lineDiff } from '../diff.js';
import { eolStyle, lastEol, restoreLineEndings } from '../eol.js';
import { imageType, isBinary, resolvePath, sniffImageType, specialFileMessage, unreadableSpecial } from './fsutil.js';
import { pdfToText } from '../pdf.js';
import { applyAnchorEdit, applyEdit, formatHashline } from './editmatch.js';
import { isOffice, notebookToText, officeToText } from '../office.js';
import { syntaxProblem } from './check.js';
import { formatFileInspection, inspectFileBuffer, makeEvidenceRecord } from '../file-analysis.js';
import { decodeMixed } from '../shell.js';
import { fitImage, fitNote, hasImageFitter, inspectImageIntegrity } from '../image-fit.js';
import { autoTriageFile } from '../ctf-autotriage.js';
import { wslFriendly } from '../wsl-paths.js';
const syntaxWarning = (problem) => `\n\nWarning: after this change the file no longer parses — ${problem}. Fix it now, before doing anything else.`;
/**
 * 2.6.28：没有 BOM 的 UTF-16LE 文本（部分 Windows 工具 / 取证导出的日志）以前被当成二进制拒读、Grep 也搜不到。
 * 特征：大量 00 高字节、几乎没有 00 低字节（ASCII 为主的文本），按 UTF-16LE 解出来 ≥95% 是可打印字符。纯中日韩、没有 ASCII 的不认（太难与二进制区分）。
 */
export function looksUtf16le(buf) {
    const n = Math.min(buf.length, 8192) & ~1;
    if (n < 8)
        return false;
    let zEven = 0, zOdd = 0;
    for (let i = 0; i < n; i += 2) {
        if (buf[i] === 0)
            zEven++;
        if (buf[i + 1] === 0)
            zOdd++;
    }
    const pairs = n / 2;
    if (zEven / pairs > 0.02 || zOdd / pairs < 0.2)
        return false;
    const s = buf.subarray(0, n).toString('utf16le');
    let ok = 0, total = 0;
    for (const ch of s) {
        const c = ch.codePointAt(0);
        total++;
        if (c === 9 || c === 10 || c === 13 || (c >= 0x20 && c < 0x7f) || (c >= 0xa0 && c < 0x2070) || (c >= 0x2100 && c < 0x2c00) || (c >= 0x3000 && c < 0xa000) || (c >= 0xac00 && c < 0xd7a4) || (c >= 0xf900 && c < 0xfb00) || (c >= 0xfe30 && c < 0xfff0))
            ok++;
    }
    return total > 0 && ok / total >= 0.95;
}
export function decodeText(buf) {
    if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf)
        return { text: buf.subarray(3).toString('utf8'), enc: 'utf8bom' };
    // 2.6.28：字节数是奇数的 UTF-16（末尾多一个字节——截断或损坏）照样能读，但不能写回：toString('utf16le') 会悄悄丢掉那个字节，
    // 以前 Edit 写回后文件就少了它（参考 Claude Code 2.1.333 同类修复）
    if (buf[0] === 0xff && buf[1] === 0xfe)
        return { text: buf.subarray(2).toString('utf16le'), enc: (buf.length - 2) % 2 ? 'utf16le-odd' : 'utf16le' };
    if (isBinary(buf) && looksUtf16le(buf))
        return { text: buf.toString('utf16le'), enc: buf.length % 2 ? 'utf16le-odd' : 'utf16le-nobom' };
    if (isBinary(buf))
        return null;
    try {
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), enc: 'utf8' };
    }
    catch { }
    // 不是合法 UTF-8：以前整个文件改按 GB18030——UTF-8 日志里只要被别的程序追加了一行 GBK，本来正确的中文就全成乱码
    // （0.79 实测“用户登录成功”显示成“鐢ㄦ埛鐧诲綍鎴愬姛”）。改为与命令输出相同的逐行判断；两类行都有就标 mixed。
    const m = decodeMixed(buf);
    return { text: m.text, enc: m.utf8 && m.gbk ? 'mixed' : 'gb18030' };
}
function encodeText(text, enc) {
    if (enc === 'utf8bom')
        return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
    if (enc === 'utf16le')
        return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    if (enc === 'utf16le-nobom')
        return Buffer.from(text, 'utf16le');
    if (enc === 'utf16le-odd')
        throw new Error('这个 UTF-16 文件的字节数是奇数（末尾多出 1 个字节，可能被截断或损坏），按 UTF-16 改写会悄悄丢掉那个字节——不改它。需要的话先修复或转换这个文件（比如用 PowerShell 重新导出，或转成 UTF-8）。');
    if (enc === 'gb18030')
        throw new Error('这个文件是 GBK 编码，JANUS 只能修改 UTF-8/UTF-16 文件（避免写坏）。可以先把文件转成 UTF-8。');
    if (enc === 'mixed')
        throw new Error('这个文件里混着 UTF-8 和 GBK 两种编码的行，改了没法按原样写回（会写坏其中一种）。可以先把它统一转成 UTF-8 再改。');
    return Buffer.from(text, 'utf8');
}
const sha256Buf = b => createHash('sha256').update(b).digest('hex');

function buildEditMismatchHint(text, oldS) {
    if (!text || !oldS) return '';
    const fileLines = text.split('\n');
    if (fileLines.length > 1 && fileLines[fileLines.length - 1] === '') fileLines.pop();
    if (!fileLines.length) return '';
    const probeLines = oldS.split('\n').map(l => l.trim()).filter(l => l.length >= 4);
    let centerIdx = -1;
    // Pick longest distinctive line from old_string and locate closest line in file
    const sortedProbes = [...probeLines].sort((a, b) => b.length - a.length);
    for (const p of sortedProbes.slice(0, 4)) {
        const pLow = p.toLowerCase();
        const hit = fileLines.findIndex(fl => fl.toLowerCase().includes(pLow));
        if (hit >= 0) { centerIdx = hit; break; }
    }
    if (centerIdx < 0 && fileLines.length <= 40) {
        centerIdx = Math.floor(fileLines.length / 2);
    }
    if (centerIdx < 0) return '';
    const from = Math.max(0, centerIdx - 6);
    const to = Math.min(fileLines.length, centerIdx + 8);
    const w = String(to).length;
    const snippet = fileLines
        .slice(from, to)
        .map((l, idx) => formatHashline(from + idx + 1, l.length > 240 ? `${l.slice(0, 240)}…` : l, w))
        .join('\n');
    return `\n\nNearest lines in file (with Hashline anchors — you may pass start_anchor/end_anchor or exact text without re-reading):\n${snippet}`;
}
/** 编辑/覆盖已有文件前的检查（2.0.0：若 mtime 因 py_compile / 校验工具变动但文件内容哈希分毫未改，自动续期放行，避免无意义重读） */
function assertFresh(ctx, abs, mtime, currentBuf = null) {
    const seen = ctx.readState.get(abs);
    if (seen === undefined)
        throw new Error('File has not been read yet. Read it first before writing to it.');
    if (Math.abs(seen - mtime) > 1) {
        const prevHash = currentBuf && ctx.readHashes?.get(abs);
        if (prevHash && sha256Buf(currentBuf) === prevHash) {
            ctx.readState.set(abs, mtime);
            return;
        }
        throw new Error('File has been modified since it was read (by the user or a tool). Read it again before editing.');
    }
}

/**
 * 2.6.55：本机会话重开或 CLI --continue / /resume 时，从历史消息（含压缩归档 archived）恢复最近读写过的未外部变更文件 readState。
 * 修复 2.5.0 在会话触碰文件超过 200 个时 `if (seenFiles.size > 200) break;` 首轮即跳出导致恢复 0 个文件的缺陷。
 */
export function restoreReadStateFromMessages(readState, messages, cwd, { maxFiles = 250 } = {}) {
    if (!(readState instanceof Map) || !Array.isArray(messages) || !cwd)
        return 0;
    const seenFiles = new Map();
    let seq = 0;
    for (const msg of messages) {
        seq++;
        if (!Array.isArray(msg?.content))
            continue;
        const ts = Number(msg.ts) || 0;
        for (const blk of msg.content) {
            if (blk?.type === 'tool_use' && (blk.name === 'Read' || blk.name === 'Write' || blk.name === 'Edit') && typeof blk.input?.file_path === 'string' && blk.input.file_path.trim()) {
                const absP = resolvePath(cwd, blk.input.file_path);
                const prev = seenFiles.get(absP);
                seenFiles.set(absP, { ts: Math.max(prev?.ts ?? 0, ts), order: seq });
            }
        }
    }
    const recent = [...seenFiles.entries()]
        .sort((a, b) => (b[1].ts - a[1].ts) || (b[1].order - a[1].order))
        .slice(0, Math.max(1, maxFiles));
    let restored = 0;
    for (const [absP, meta] of recent) {
        try {
            const fst = fs.statSync(absP);
            if (fst.isFile() && (!meta.ts || fst.mtimeMs <= meta.ts + 15_000)) {
                readState.set(absP, fst.mtimeMs);
                restored++;
            }
        }
        catch { }
    }
    return restored;
}
async function write(host, ctx, abs, before, text, enc) {
    const data = encodeText(text, enc);
    ctx.recordChange(abs, before);
    await host.writeFile(abs, data);
    const st = await host.stat(abs);
    if (st) {
        ctx.readState.set(abs, st.mtimeMs);
        ctx.readHashes?.set(abs, sha256Buf(data));
    }
}
/**
 * 文件工具。localRoots：即使在远程服务器上工作，也从本机读取的目录（Skills、自定义 Agent 的说明文件）。
 */
export function makeFileTools(host, localRoots = []) {
    const pathOf = (i, cwd) => host.resolve(cwd, String(i?.file_path ?? ''));
    /** 远程会话里读本机 Skill 文件：路径是本机的绝对路径并且在 localRoots 之内 */
    const localPath = (i) => {
        if (host.kind === 'local')
            return null;
        const raw = String(i?.file_path ?? '');
        if (!path.isAbsolute(raw))
            return null;
        const abs = path.resolve(raw);
        return localRoots.some(r => {
            const rel = path.relative(r, abs);
            return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
        }) ? abs : null;
    };
    const where = host.kind === 'ssh' ? `the remote server ${host.label}` : 'the local filesystem';
    // ───────────────────────── Read ─────────────────────────
    const ReadTool = {
        name: 'Read',
        description: `Read a file from ${where}, or list a directory.
- file_path may be absolute or relative to the working directory.
- Returns up to 2000 lines in cat -n format (line numbers start at 1) — fewer when lines are very wide: it stops at the output limit and says which offset to continue from. Use offset/limit for long files.
- Images (png/jpg/gif/webp) are returned visually. Reading a directory lists its entries.
- PDF files: the text layer is extracted page by page. For long PDFs pass pages (e.g. "1-5", "3", "2,7-9"). For scanned pages without a text layer, use the local OcrRead tool when available; Read does not run OCR automatically.
- Set mode to "analyze" to identify an unfamiliar file by signature, report its SHA-256 and bounded read-only metadata, and list ZIP entry names without extracting or running them.
- When a session evidence store is available, analyze saves a verified evidence record there. Use Evidence to reopen the journal, cite records, retain derived artifacts, and export it. Original input bytes remain unchanged.
- Word / Excel / PowerPoint (.docx, .xlsx, .pptx) are converted to text (headings, lists and tables as Markdown; one table per sheet; one section per slide). Jupyter notebooks (.ipynb) are shown cell by cell with their outputs.
- Read multiple files in parallel by calling this tool several times in one response.
- You must Read a file before modifying it with Edit or Write.`,
        schema: {
            type: 'object',
            properties: {
                file_path: { type: 'string', description: 'Path of the file or directory' },
                offset: { type: 'integer', description: '1-based line number to start reading from' },
                limit: { type: 'integer', description: 'Maximum number of lines to read' },
                pages: { type: 'string', description: 'PDF only: page range to read, e.g. "1-5", "3", "2,7-9"' },
                mode: { type: 'string', enum: ['read', 'analyze'], description: 'Use analyze for safe metadata and magic-byte inspection of an unfamiliar file' },
            },
            required: ['file_path'],
        },
        readOnly: true,
        label: (i, cwd) => (localPath(i) ?? host.display(cwd, pathOf(i, cwd))) + (i.offset ? `:${i.offset}` : '') + (i.pages ? ` p.${i.pages}` : ''),
        ruleArg: (i, cwd) => localPath(i) ?? host.display(cwd, pathOf(i, cwd)),
        paths: (i, cwd) => (localPath(i) ? [] : [pathOf(i, cwd)]),
        async run(input, ctx) {
            const lp = localPath(input);
            const io = lp ? localHost() : host;
            const abs = lp ?? pathOf(input, ctx.cwd);
            // 2.6.4：命名管道先按路径拦（stat 本身也可能在管道上卡住），设备 / FIFO 看 stat
            const pipe = unreadableSpecial(abs, null);
            if (pipe)
                throw new Error(specialFileMessage(abs, pipe));
            const st = await io.stat(abs);
            if (!st)
                throw new Error(`File does not exist: ${abs} (working directory: ${ctx.cwd})`);
            const special = unreadableSpecial(abs, st);
            if (special)
                throw new Error(specialFileMessage(abs, special));
            if (st.isDir) {
                const entries = (await io.readdir(abs)).sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
                const shown = entries.slice(0, 500).map(e => (e.isDir ? `${e.name}/` : e.name));
                const more = entries.length > 500 ? `\n… and ${entries.length - 500} more` : '';
                return { content: `Directory ${abs}:\n${shown.join('\n') || '(empty)'}${more}`, display: `${entries.length} 项` };
            }
            if (input.mode === 'analyze') {
                if (st.size > 100 * 1024 * 1024)
                    throw new Error(`File too large for bounded analysis (${st.size} bytes, max 100MB).`);
                const analyzedBytes = await io.readFile(abs);
                const report = inspectFileBuffer(analyzedBytes, abs);
                const afterBytes = await io.readFile(abs);
                const afterStat = await io.stat(abs);
                const afterHash = createHash('sha256').update(afterBytes).digest('hex');
                if (!afterStat?.isFile || afterStat.size !== st.size || afterStat.mtimeMs !== st.mtimeMs || afterBytes.length !== analyzedBytes.length || afterHash !== report.sha256)
                    throw new Error(`File changed during read-only analysis; evidence was not accepted: ${abs}`);
                const modified = new Date(st.mtimeMs).toISOString();
                const record = makeEvidenceRecord(report, {
                    sourcePath: abs,
                    host: io.label ?? io.kind ?? 'unknown',
                    hostId: io.id ?? io.kind ?? 'unknown',
                    modified,
                    verification: {
                        before: { sha256: report.sha256, size: analyzedBytes.length, modified },
                        after: { sha256: afterHash, size: afterBytes.length, modified: new Date(afterStat.mtimeMs).toISOString() },
                    },
                });
                let persistence = 'Evidence persistence: unavailable in this tool context; the following record has not been saved.';
                if (ctx.evidenceStore) {
                    const saved = await ctx.evidenceStore.appendInspection(record, { signal: ctx.signal });
                    persistence = `Evidence persistence: saved and reopened; record ${saved.id}; chain hash ${saved.hash}.`;
                }
                const content = `${formatFileInspection(report)}\n\n${persistence}\n\nEvidence record (JSON):\n${JSON.stringify(record, null, 2)}`;
                return { content, display: `分析 · ${Math.round(st.size / 1024)}KB` };
            }
            const serveImageBuffer = async (rawBuf, imgType, sniffed = false) => {
                const integrity = inspectImageIntegrity(rawBuf, imgType);
                if (!integrity.ok && (rawBuf.length <= 3.6 * 1024 * 1024 || hasImageFitter())) {
                    ctx.readState.set(abs, st.mtimeMs);
                    const report = inspectFileBuffer(rawBuf, abs);
                    return {
                        content: `[Malformed/corrupted image (${integrity.reason}) — skipped visual upload to prevent API HTTP 400 decode error.]\nTip: For CRC/dimension-tampered PNGs or hidden payloads, run StegoMedia(path="${abs}", repair_out="...") or StegoMedia(path="${abs}", action="polyglot").\n\n${formatFileInspection(report)}`,
                        display: `损坏图片 · 已转结构诊断 (${Math.round(rawBuf.length / 1024)}KB)`,
                    };
                }
                const fit = await fitImage(rawBuf, imgType);
                if (fit.error)
                    throw new Error(`Image too large: ${fit.error}. Resize or crop the region of interest with Python PIL (e.g. save a ≤2000px JPEG/PNG) or run OcrRead on ${abs} instead.`);
                if (!integrity.ok) {
                    ctx.readState.set(abs, st.mtimeMs);
                    const report = inspectFileBuffer(rawBuf, abs);
                    return {
                        content: `[Malformed/corrupted image (${integrity.reason}) — skipped visual upload to prevent API HTTP 400 decode error.]\nTip: For CRC/dimension-tampered PNGs or hidden payloads, run StegoMedia(path="${abs}", repair_out="...") or StegoMedia(path="${abs}", action="polyglot").\n\n${formatFileInspection(report)}`,
                        display: `损坏图片 · 已转结构诊断 (${Math.round(rawBuf.length / 1024)}KB)`,
                    };
                }
                ctx.readState.set(abs, st.mtimeMs);
                return {
                    content: [
                        { type: 'text', text: `Image: ${wslFriendly(abs)}${sniffed ? ` (detected ${imgType} by header magic)` : ''}${fitNote(fit)}` },
                        { type: 'image', source: { type: 'base64', media_type: fit.mediaType, data: fit.data.toString('base64') } },
                    ],
                    display: `图片 ${Math.round(fit.data.length / 1024)}KB${fit.resized ? '（已缩小）' : ''}${fit.polyglot ? '（含隐藏尾载荷）' : ''}`,
                };
            };
            const img = imageType(abs);
            if (img) {
                // Base64 膨胀约 4/3：Claude 量 base64 长度（≤5MB）。1.2.0：先做像素流/CRC完整性预检并剥离 EOI/IEND 后的超大套娃载荷
                if (st.size > 80 * 1024 * 1024)
                    throw new Error(`Image too large (${(st.size / (1024 * 1024)).toFixed(1)}MB). Crop the region of interest with Python PIL or run StegoMedia / OcrRead on ${abs}.`);
                return await serveImageBuffer(await io.readFile(abs), img, false);
            }
            if (/\.pdf$/i.test(abs)) {
                if (st.size > 100 * 1024 * 1024)
                    throw new Error(`PDF too large (${st.size} bytes, max 100MB)`);
                const r = await pdfToText(await io.readFile(abs), { file: abs, pages: input.pages ? String(input.pages) : undefined });
                return { content: r.content, display: `PDF ${r.shown}/${r.total} 页` };
            }
            if (isOffice(abs)) {
                if (st.size > 100 * 1024 * 1024)
                    throw new Error(`File too large (${st.size} bytes, max 100MB)`);
                const r = officeToText(await io.readFile(abs), abs);
                return { content: r.content, display: r.summary };
            }
            if (/\.ipynb$/i.test(abs) && st.size <= 20 * 1024 * 1024) {
                const r = notebookToText((await io.readFile(abs)).toString('utf8'), abs);
                ctx.readState.set(abs, st.mtimeMs);
                return { content: `${r.content}\n\n(Rendered view of the notebook. The file itself is JSON: to change a cell, Edit the JSON text of its "source" lines.)`, display: r.summary };
            }
            if (st.size > 50 * 1024 * 1024)
                throw new Error(`File too large (${st.size} bytes). Use Grep, or Bash with head/tail.`);
            // 0.35 读取去重（参考 HarnessPro 的工具使用策略）：同一范围、文件没改过、上次的结果还完整地留在对话里
            // → 只回一句话，省掉重复内容。坚持再读一次就照常给全文，不会卡住。
            const dk = `${abs}|${Number(input.offset) || 1}|${Number(input.limit) || 2000}`;
            const prev = ctx.readCache?.get(dk);
            if (prev && !prev.stubbed && Math.abs(prev.mtime - st.mtimeMs) <= 1 && ctx.resultAlive?.(prev.callId, prev.len)) {
                prev.stubbed = true;
                ctx.readState.set(abs, st.mtimeMs);
                return { content: `File unchanged since your earlier Read of the same range in this conversation (${abs}). That result is still above — use it instead of re-reading. If you really need the text again, Read it once more and it will be returned in full.`, display: '内容没变（见上文）' };
            }
            const rawBuf = await io.readFile(abs);
            const decoded = decodeText(rawBuf);
            if (!decoded) {
                // 2.6.59：无后缀或错后缀图片（如雕复文件 `flag1`、`jpg`、`png`）按魔数直接走多模态看图；无后缀 PDF 直接抽文本，免报 Cannot read binary file
                const sniffedImg = sniffImageType(rawBuf);
                if (sniffedImg)
                    return await serveImageBuffer(rawBuf, sniffedImg, true);
                if (rawBuf.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
                    const r = await pdfToText(rawBuf, { file: abs, pages: input.pages ? String(input.pages) : undefined });
                    return { content: r.content, display: `PDF ${r.shown}/${r.total} 页` };
                }
                const triage = io.kind === 'local' ? autoTriageFile(abs) : null;
                throw new Error(`Cannot read binary file: ${abs} (${st.size} bytes). ${triage ? `Auto-triage: ${triage}` : 'Use Read(mode="analyze"), BinaryTriage, StegoMedia, or FastScan instead.'}`);
            }
            ctx.readState.set(abs, st.mtimeMs);
            ctx.readHashes?.set(abs, sha256Buf(rawBuf));
            const lines = decoded.text.split(/\r?\n/);
            if (lines.length > 1 && lines[lines.length - 1] === '')
                lines.pop();
            if (!decoded.text)
                return { content: '(empty file)', display: '空文件' };
            const offset = Math.max(1, Number(input.offset) || 1);
            const limit = Math.max(1, Number(input.limit) || 2000);
            if (offset > lines.length)
                throw new Error(`File has only ${lines.length} lines (offset ${offset}).`);
            const slice = lines.slice(offset - 1, offset - 1 + limit);
            const w = String(offset + slice.length - 1).length;
            // 2.6.8：以前只按行数截（2000 行 × 每行最多 2000 字），宽 CSV / 日志一次能回 100 多万字（几十万 token），
            // 再被统一的结果上限从中间切掉 —— 模型看到头尾、以为中间也读过了，也不知道下次从哪行接着读。
            // 现在按这一档的结果上限整行截断，并说清显示到哪一行、从哪继续
            const budget = Math.max(8_000, (Number(ctx.resultCap) || 80_000) - 4_000);
            const parts = [];
            let used = 0;
            for (let i = 0; i < slice.length; i++) {
                const l = slice[i];
                const line = formatHashline(offset + i, l.length > 2000 ? l.slice(0, 2000) + '… [line truncated]' : l, w);
                if (parts.length && used + line.length + 1 > budget)
                    break;
                parts.push(line);
                used += line.length + 1;
            }
            const end = offset + parts.length - 1;
            let out = parts.join('\n');
            if (parts.length < slice.length)
                out += `\n\n(File has ${lines.length} lines; showing ${offset}-${end} — stopped early to stay within the tool output limit (~${Math.round(budget / 1000)}K characters). Continue with offset=${end + 1}, or use Grep to jump to the part you need.)`;
            else if (end < lines.length || offset > 1)
                out += `\n\n(File has ${lines.length} lines; showing ${offset}-${end}.)`;
            if (decoded.enc === 'gb18030')
                out += '\n(Note: file is GBK-encoded; it can be read but not edited.)';
            else if (decoded.enc === 'mixed')
                out += '\n(Note: this file mixes UTF-8 lines and GBK-encoded lines — each line was decoded with its own encoding, so the text above is correct; it can be read but not edited.)';
            else if (decoded.enc === 'utf16le-odd')
                out += '\n(Note: this UTF-16 file has an odd number of bytes — the last byte is a stray / truncated half character. It can be read but not edited, because writing it back as UTF-16 would drop that byte.)';
            else if (decoded.enc === 'utf16le-nobom')
                out += '\n(Note: file is UTF-16LE without a byte-order mark; edits keep that encoding.)';
            if (out.length >= 200 && ctx.callId)
                ctx.readCache?.set(dk, { mtime: st.mtimeMs, callId: ctx.callId, len: out.length, stubbed: false });
            return { content: out, display: `${parts.length} 行${parts.length < slice.length ? "（到输出上限）" : ""}` };
        },
    };
    // ───────────────────────── Write ─────────────────────────
    const WriteTool = {
        name: 'Write',
        description: `Create a new file, completely overwrite an existing one, or atomically append to the end of a file.
- Prefer Edit for changing existing files; use Write for new files, full rewrites, or \`append: true\` for conflict-free appending (e.g. growing knowledge bases, SKILL.md, logs, or writeup indexes without needing to Read the entire file first).
- Overwriting an existing file (\`append\` omitted/false) requires Reading it first. Parent directories are created automatically.
- Don't create documentation/README files unless asked.`,
        schema: {
            type: 'object',
            properties: {
                file_path: { type: 'string', description: 'Path of the file to write' },
                content: { type: 'string', description: 'File content (or text block to append when append is true)' },
                append: { type: 'boolean', description: 'When true, atomically append content to the end of the file (creating it if missing) without requiring a prior Read' },
            },
            required: ['file_path', 'content'],
        },
        readOnly: false,
        label: (i, cwd) => host.display(cwd, pathOf(i, cwd)) + (i?.append ? ' (追加)' : ''),
        ruleArg: (i, cwd) => host.display(cwd, pathOf(i, cwd)),
        paths: (i, cwd) => [pathOf(i, cwd)],
        async run(input, ctx) {
            const abs = pathOf(input, ctx.cwd);
            const isAppend = Boolean(input.append);
            let content = String(input.content ?? '');
            const st = await host.stat(abs);
            if (st?.isDir)
                throw new Error(`${abs} is a directory`);
            const special = unreadableSpecial(abs, st);
            if (special)
                throw new Error(specialFileMessage(abs, special));
            let before = null;
            let oldText = '';
            let enc = 'utf8';
            if (st) {
                before = await host.readFile(abs);
                if (!isAppend)
                    assertFresh(ctx, abs, st.mtimeMs, before);
                const d = decodeText(before);
                if (!d && isAppend)
                    throw new Error('Cannot append text to a binary file.');
                if (d) {
                    oldText = d.text;
                    enc = d.enc;
                }
            }
            // 保持原文件的换行风格。2.10.1：CRLF/LF 混用的文件以前只要有一个 CRLF 就整份改成 CRLF ——
            // 现在覆盖写时内容没变的行保留各自原来的换行，追加的内容跟随文件末尾那一行
            const style = eolStyle(oldText);
            const tailEol = style === 'mixed' ? (lastEol(oldText) ?? '\n') : style === 'crlf' ? '\r\n' : '\n';
            if (style === 'crlf')
                content = content.replace(/\r?\n/g, '\r\n');
            else if (style === 'mixed')
                content = isAppend ? content.replace(/\r?\n/g, tailEol) : restoreLineEndings(oldText, content);
            const nlUnit = tailEol;
            const sep = isAppend && oldText.length > 0 && !oldText.endsWith('\n') && !content.startsWith('\n') && !content.startsWith('\r\n') ? nlUnit : '';
            const finalText = isAppend && st ? `${oldText}${sep}${content}` : content;
            await write(host, ctx, abs, before, finalText, enc);
            const shown = host.display(ctx.cwd, abs);
            ctx.ui.diff(shown, oldText.replace(/\r\n/g, '\n'), finalText.replace(/\r\n/g, '\n'));
            const n = finalText.split('\n').length;
            const addedLines = content ? content.replace(/\r\n/g, '\n').split('\n').length : 0;
            const problem = await syntaxProblem(host, abs, finalText.replace(/\r\n/g, '\n'), st ? oldText.replace(/\r\n/g, '\n') : null);
            if (isAppend && st) {
                return {
                    content: `Appended ${addedLines} lines to ${wslFriendly(abs)} (total ${n} lines)${problem ? syntaxWarning(problem) : ''}`,
                    display: `追加 +${addedLines} 行${problem ? ' · 语法错误' : ''}`,
                };
            }
            return {
                content: `${st ? 'Overwrote' : 'Created'} ${wslFriendly(abs)} (${n} lines)${problem ? syntaxWarning(problem) : ''}`,
                display: `${st ? '已覆盖' : `新建 ${n} 行`}${problem ? ' · 语法错误' : ''}`,
            };
        },
    };
    // ───────────────────────── Edit ─────────────────────────
    const EditTool = {
        name: 'Edit',
        description: `Edit a file using EITHER exact string replacement OR Hashline content-hashed line anchors from Read output.
- Read the file first. Each Read line is formatted as \`line#hash\\tcontent\` (e.g. \`42#a3\\treturn ok;\`).
- Option A — Hashline anchor edit (recommended for larger blocks or avoiding whitespace mismatch): pass \`start_anchor\` (e.g. \`"42#a3"\`), optional inclusive \`end_anchor\` (e.g. \`"55#f1"\`; omit to replace just one line), and \`new_string\` (never include the \`line#hash\\t\` prefix). If any line changed since Read, the hash check rejects the edit safely before touching disk.
- Option B — Exact string edit: pass \`old_string\` (must match uniquely, or set \`replace_all: true\`) and \`new_string\`. To create a new file, use an empty \`old_string\`.
- Multiple atomic edits in one file: pass \`edits: [{old_string, new_string, replace_all?} | {start_anchor, end_anchor?, new_string}, …]\`. Applied in order; all succeed or nothing is written.`,
        schema: {
            type: 'object',
            properties: {
                file_path: { type: 'string', description: 'Path of the file to edit' },
                old_string: { type: 'string', description: 'Exact text to replace (omit when using start_anchor)' },
                new_string: { type: 'string', description: 'Replacement text (must differ from replaced content)' },
                start_anchor: { type: 'string', description: 'Hashline start anchor "line#hash" from Read output (e.g. "42#a3")' },
                end_anchor: { type: 'string', description: 'Optional inclusive Hashline end anchor "line#hash" (defaults to start_anchor)' },
                replace_all: { type: 'boolean', description: 'Replace all occurrences (only for old_string edits; default false)' },
                edits: {
                    type: 'array',
                    description: 'Several edits to this file, applied in order (each item uses old_string/new_string OR start_anchor/end_anchor/new_string)',
                    items: {
                        type: 'object',
                        properties: {
                            old_string: { type: 'string' },
                            new_string: { type: 'string' },
                            start_anchor: { type: 'string' },
                            end_anchor: { type: 'string' },
                            replace_all: { type: 'boolean' },
                        },
                        required: ['new_string'],
                    },
                },
            },
            required: ['file_path'],
        },
        readOnly: false,
        label: (i, cwd) => host.display(cwd, pathOf(i, cwd)) + (Array.isArray(i.edits) && i.edits.length > 1 ? `（${i.edits.length} 处）` : ''),
        ruleArg: (i, cwd) => host.display(cwd, pathOf(i, cwd)),
        paths: (i, cwd) => [pathOf(i, cwd)],
        async run(input, ctx) {
            const abs = pathOf(input, ctx.cwd);
            const nl = (v) => String(v ?? '').replace(/\r\n/g, '\n');
            const multi = Array.isArray(input.edits) && input.edits.length > 0;
            const list = multi
                ? input.edits.map(e => ({
                    oldS: e?.old_string !== undefined ? nl(e.old_string) : undefined,
                    newS: nl(e?.new_string),
                    startAnchor: e?.start_anchor ? String(e.start_anchor).trim() : '',
                    endAnchor: e?.end_anchor ? String(e.end_anchor).trim() : '',
                    all: Boolean(e?.replace_all),
                }))
                : [{
                    oldS: input.old_string !== undefined ? nl(input.old_string) : undefined,
                    newS: nl(input.new_string),
                    startAnchor: input.start_anchor ? String(input.start_anchor).trim() : '',
                    endAnchor: input.end_anchor ? String(input.end_anchor).trim() : '',
                    all: Boolean(input.replace_all),
                }];
            if (!multi && input.old_string === undefined && !input.start_anchor && input.new_string === undefined)
                throw new Error('Provide old_string and new_string, start_anchor and new_string, or an edits array.');
            list.forEach((e, i) => {
                if (e.startAnchor)
                    return;
                if (e.oldS === undefined)
                    throw new Error(`${multi ? `edit #${i + 1}: ` : ''}provide old_string or start_anchor.`);
                if (e.oldS === e.newS)
                    throw new Error(`No changes to make${multi ? ` in edit #${i + 1}` : ''}: old_string and new_string are identical.`);
                if (multi && e.oldS === '')
                    throw new Error(`edit #${i + 1}: old_string must not be empty (to create a file, use a single Edit with an empty old_string, or Write).`);
            });
            const shown = host.display(ctx.cwd, abs);
            const st = await host.stat(abs);
            const special = unreadableSpecial(abs, st);
            if (special)
                throw new Error(specialFileMessage(abs, special));
            if (!st) {
                if (multi || list[0].startAnchor || list[0].oldS !== '')
                    throw new Error(`File does not exist: ${abs}. Use an empty old_string to create it.`);
                const newS = list[0].newS;
                await write(host, ctx, abs, null, newS, 'utf8');
                ctx.ui.diff(shown, '', newS);
                return { content: `Created ${wslFriendly(abs)}`, display: `新建 ${newS.split('\n').length} 行` };
            }
            if (st.isDir)
                throw new Error(`${abs} is a directory`);
            const raw = await host.readFile(abs);
            assertFresh(ctx, abs, st.mtimeMs, raw);
            const d = decodeText(raw);
            if (!d)
                throw new Error('Cannot edit a binary file.');
            const crlf = d.text.includes('\r\n');
            const text = crlf ? d.text.replace(/\r\n/g, '\n') : d.text;
            // 依次应用；任何一处失败都不写文件
            let result = text;
            const done = [];
            for (const [i, e] of list.entries()) {
                let r;
                try {
                    if (e.startAnchor)
                        r = applyAnchorEdit(result, e.startAnchor, e.endAnchor || undefined, e.newS, shown);
                    else if (e.oldS === '') {
                        if (result.trim() !== '')
                            throw new Error('old_string is empty but the file is not. Provide the text to replace.');
                        r = { result: e.newS, count: 1, at: 0, replacement: e.newS };
                    }
                    else
                        r = applyEdit(result, e.oldS, e.newS, e.all, shown);
                }
                catch (err) {
                    const hint = (!e.startAnchor && e.oldS && /old_string not found/i.test(String(err?.message ?? '')))
                        ? buildEditMismatchHint(result, e.oldS)
                        : '';
                    const msg = `${err.message}${hint}`;
                    throw new Error(multi ? `edit #${i + 1} of ${list.length} failed (nothing was written): ${msg}` : msg);
                }
                // 后面的修改可能让前面记下的位置偏移：只用来给模型看片段，偏移一点无妨
                result = r.result;
                done.push({ ...r, newS: e.newS });
            }
            // 2.10.1：CRLF/LF 混用的文件只动改到的行（以前只要有一个 CRLF，整份文件都被改成 CRLF）
            await write(host, ctx, abs, raw, crlf ? restoreLineEndings(d.text, result) : result, d.enc);
            ctx.ui.diff(shown, text, result);
            // 给模型回改动处的片段（带最新 Hashline 锚点，最多 3 处），方便连续编辑无需重读整文件
            const lines = (result.endsWith('\n') ? result.slice(0, -1) : result).split('\n');
            const snippets = done.slice(0, 3).map(r => {
                const at = r.replacement ? Math.max(0, result.indexOf(r.replacement)) : Math.min(r.at ?? 0, result.length);
                const startLine = result.slice(0, at).split('\n').length - 1;
                const from = Math.max(0, startLine - 3);
                const to = Math.min(lines.length, startLine + Math.max(1, r.replacement.split('\n').length) + 3);
                const w = String(to).length;
                return lines.slice(from, to).map((l, i) => formatHashline(from + i + 1, l, w)).join('\n');
            });
            const { added, removed } = lineDiff(text, result);
            const problem = await syntaxProblem(host, abs, result, text);
            const count = done.reduce((n, r) => n + r.count, 0);
            const fuzzy = done.filter(r => r.how);
            const note = fuzzy.length
                ? ` ${multi ? `${fuzzy.length} of the edits` : 'old_string'} did not match exactly; matched ${fuzzy.map(r => r.how).join(' / ')}${fuzzy.some(r => r.replacement !== r.newS) ? ', with new_string adjusted to the file\'s indentation' : ''}. Check the result.`
                : '';
            return {
                // 0.99.8（ZCode edit-tool contract）：干净的编辑明说"不用回读"，省一次 Read
                content: `Edited ${wslFriendly(abs)}${count > 1 ? ` (${count} replacements)` : ''}.${note} Result:\n${snippets.join('\n…\n')}${done.length > 3 ? `\n… (${done.length - 3} more edits)` : ''}${problem ? syntaxWarning(problem) : ''}${!problem && !fuzzy.length ? '\n(File state is current in your context — no need to Read it back.)' : ''}`,
                display: `+${added} -${removed}${fuzzy.length ? ' · 容错匹配' : ''}${problem ? ' · 语法错误' : ''}`,
            };
        },
    };
    return [ReadTool, EditTool, WriteTool];
}
