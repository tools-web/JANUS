// 太长的工具输出存成文件：上下文里只留开头和结尾，模型需要时再用 Grep / Read 去查（参考 opencode 的 truncate）。
// 本机存在 ~/.solo/tool-output（7 天后清理），SSH 会话存在服务器的 /tmp（工具在服务器上运行，也读得到）。
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { safeHead, safeTail } from './text-safe.js';
import { extraFlagRegexes } from './context.js';
const KEEP_HEAD = 12_000;
const KEEP_TAIL = 8_000;
const RETENTION_MS = 7 * 24 * 3600_000;
const DEFAULT_FLAG_RE = /\b(?:flag|ctf|dasctf|buuctf|nssctf|xctf|htb|picoctf|0xgame|uctf|actf|qwb)\{[^{}\r\n]{2,160}\}/i;
const HIGH_SIGNAL_RE = /(?:^|\s)(?:FAIL(?:ED)?\b|✖|ERROR\b|Error:|TypeError:|ReferenceError:|SyntaxError:|AssertionError|Traceback \(most recent call last\)|panic:|fatal:|error\[E\d+\]:|SEGFAULT|Segmentation fault|\[\+\]|VULNERABLE\b|is vulnerable|identified the following injection|Status:\s*(?:200|301|302)\b)/;

/**
 * 2.11.0：超长工具输出被头尾截断前，零成本扫描被折叠的中间段并保真摘录高信号行（Flag 优先，其次报错 / 断言失败 / 漏洞命中），
 * 避免关键线索藏在第 400 行而被省略，省去整轮额外的 Recall / Grep 往返。
 */
export function extractMiddleSignals(middle, { flagFormats = '', maxLines = 12, maxChars = 2400 } = {}) {
    if (!middle || typeof middle !== 'string')
        return '';
    const extraRes = extraFlagRegexes(flagFormats);
    const isFlagLine = line => DEFAULT_FLAG_RE.test(line) || extraRes.some(re => { re.lastIndex = 0; return re.test(line); });
    const flagHits = [];
    const otherHits = [];
    const seen = new Set();
    const lines = middle.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed || trimmed.length < 4)
            continue;
        const clipped = trimmed.length > 200 ? `${trimmed.slice(0, 197)}…` : trimmed;
        if (isFlagLine(clipped)) {
            if (!seen.has(clipped)) {
                seen.add(clipped);
                flagHits.push(`+${i + 1}: ${clipped}`);
            }
            if (flagHits.length >= maxLines)
                break;
        }
        else if (otherHits.length < maxLines && HIGH_SIGNAL_RE.test(clipped)) {
            if (!seen.has(clipped)) {
                seen.add(clipped);
                otherHits.push(`+${i + 1}: ${clipped}`);
            }
        }
    }
    const merged = [...flagHits, ...otherHits].slice(0, maxLines);
    if (!merged.length)
        return '';
    const out = [];
    let used = 0;
    for (const row of merged) {
        if (used + row.length + 1 > maxChars && out.length > 0)
            break;
        out.push(row);
        used += row.length + 1;
    }
    return out.join('\n');
}
let cleaned = false;
function cleanupLocal(dir) {
    if (cleaned)
        return;
    cleaned = true;
    try {
        for (const f of fs.readdirSync(dir)) {
            const p = path.join(dir, f);
            try {
                if (Date.now() - fs.statSync(p).mtimeMs > RETENTION_MS)
                    fs.rmSync(p, { force: true });
            }
            catch { }
        }
    }
    catch { }
}
/**
 * 把一段文字存成文件（本机 ~/.solo/tool-output，SSH 会话是服务器的 /tmp/solo-tool-output），返回文件路径。
 * 模型之后可以用 Read / Grep 去查（压缩、清理旧结果时也用它保存原文，参考“先存盘再摘要”的做法）。
 */
export async function saveText(host, text, prefix) {
    const local = host.kind === 'local';
    const dir = local ? path.join(PATHS.home, 'tool-output') : host.path.join(await host.tmpDir(), 'solo-tool-output');
    const name = `${prefix.replace(/\W+/g, '_')}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.txt`;
    const file = local ? path.join(dir, name) : host.path.join(dir, name);
    await host.writeFile(file, text);
    if (local)
        cleanupLocal(dir);
    return file;
}
/** 存下完整输出，返回给模型看的预览和文件位置；存不下来返回 undefined（调用方自己截断） */
export async function spillOutput(host, text, tool, hint, { flagFormats = '' } = {}) {
    try {
        const file = await saveText(host, text, tool);
        const lines = text.split('\n').length;
        const head = safeHead(text, KEEP_HEAD), tail = safeTail(text, KEEP_TAIL); // 2.6.34：不切开 emoji
        const omittedStart = head.length;
        const omittedEnd = Math.max(omittedStart, text.length - tail.length);
        const omitted = omittedEnd - omittedStart;
        const highlights = omitted > 0 ? extractMiddleSignals(text.slice(omittedStart, omittedEnd), { flagFormats }) : '';
        const midBlock = highlights
            ? `… [${omitted} characters omitted; high-signal lines from omitted middle:] …\n${highlights}\n… [end of omitted-middle highlights] …`
            : `… [${omitted} characters omitted] …`;
        return `${head}\n\n${midBlock}\n\n${tail}\n\n[The output was too long (${text.length} characters, ${lines} lines), so only its beginning and end are shown above. The full output is saved at ${file}. ${hint}]`;
    }
    catch {
        return undefined;
    }
}
