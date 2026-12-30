import { CONTEXT_OVERFLOW_RE } from './providers/common.js';
import { renderNotes } from './notes.js';
import { renderTrace } from './trace.js';
import {
    auditSummaryEpistemicClaims,
    classifyToolResultEpistemic,
    clipPreservingTail,
    extractEpistemicWarnings,
    extractPinnedConstraints,
    formatPinnedGovernanceBlock,
} from './compaction-guard.js';
export {
    auditSummaryEpistemicClaims,
    classifyToolResultEpistemic,
    clipPreservingTail,
    extractEpistemicWarnings,
    extractPinnedConstraints,
    formatPinnedGovernanceBlock,
};
export const CLEARED_RESULT = '[Old tool result content cleared to save context. Run the tool again if you need this content.]';
/** 清理时原文存了档：占位文字告诉模型去哪个文件、哪一节找回原文（不用重新跑命令） */
export const clearedNote = (file, id, gist) => `[Cleared to save context${gist ? `: ${gist}` : ''}. Full original saved in ${file} under "=== ${id} ===". Recall({id: "${id}"}) brings it back (it also takes pattern / offset / limit), or Grep/Read that file. Don't re-run the tool.]`;
/**
 * 0.99.2：同一批清理里，只有第一条带完整说明（归档路径 + Recall 用法），其余只留提要和 id。
 * 以前每条都带 ~270 字的同样说明，长会话里几百条占位光说明就上万 token、每次请求都重发；
 * 内部实现说明
 * Recall 不指定文件时会在会话里出现过的所有归档里按 id 找，所以省掉路径也取得回来。
 */
export const compactClearedNote = (id, gist) => `[Cleared${gist ? `: ${gist}` : ''} · Recall id "${id}"]`;
/** 0.99.3：一批被清理结果的事实记录（清理时由便宜模型写的，见 agent.js summarizeEvicted） */
export const evictedRecord = (n, summary) => `[Record of the ${n} tool results cleared in this batch, written when they were cleared:\n${summary}\n]`;
const isCleared = (t) => t === CLEARED_RESULT || t.startsWith('[Old tool result cleared to save context.') || t.startsWith('[Cleared to save context') || t.startsWith('[Cleared: ') || t.startsWith('[Cleared · ');
/** 占位文字里出现过的归档文件路径（Recall 按 id 找原文时用；会话重启后内存里的归档列表没了，靠这个找回） */
export function archivePathsIn(messages) {
    const out = [];
    const re = /(?:Full original|Full output) saved in (.+?) under "=== /g;
    for (const m of messages ?? []) {
        if (m?.role !== 'user' || !Array.isArray(m.content))
            continue;
        for (const b of m.content) {
            if (b?.type !== 'tool_result')
                continue;
            const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.filter(x => x?.type === 'text').map(x => x.text).join('\n') : '';
            if (!t.includes(' saved in '))
                continue;
            for (const hit of t.matchAll(re))
                if (!out.includes(hit[1]))
                    out.push(hit[1]);
        }
    }
    return out;
}
const isMasked = (t) => /\[\.\.\.\s*\d+\s*chars masked\b/.test(t);
/** Unicode surrogate-pair safe prefix/suffix slicing (aligned with dsh compaction-tool-result-pruner). */
function safeHead(s, max) {
    if (max <= 0)
        return '';
    if (s.length <= max)
        return s;
    const c = s.charCodeAt(max - 1);
    return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
}
function safeTail(s, max) {
    if (max <= 0)
        return '';
    if (s.length <= max)
        return s;
    let start = s.length - max;
    const c = s.charCodeAt(start);
    if (c >= 0xdc00 && c <= 0xdfff)
        start++;
    return s.slice(start);
}
/** 最近这么多组工具结果保留原样 */
const KEEP_RECENT_GROUPS = 5;
/** 结果短于这么多字的不清（省不了多少） */
const MIN_CLEAR_CHARS = 300;
/** 这些工具的结果可以清（重新调用或 Recall 就能拿回来）；子 Agent 的报告、提问的回答、任务清单不清 */
const CLEARABLE = new Set([
    'Read', 'Bash', 'PowerShell', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'Edit', 'Write', 'Browser', 'Skill', 'TaskOutput',
    'BinaryTriage', 'StegoMedia', 'Pcap', 'Disk', 'Memory', 'FastScan', 'CyberDecode', 'CryptoSolve', 'OcrRead', 'RepoMap', 'SentinelTrafficQuery', 'AgentDoctor',
]);
const resultText = (c) => (typeof c === 'string' ? c : c.filter(b => b.type === 'text').map(b => b.text).join('\n'));
/** 文字的 token 估算：中日韩字符大约一个字一个 token，其余大约 3.5 个字符一个 token */
export function textTokens(s) {
    let cjk = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if ((c >= 0x2e80 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef))
            cjk++;
    }
    return cjk + (s.length - cjk) / 3.5;
}
const LANDMARK_FLAG_RE = /\b[A-Za-z0-9_-]{2,20}\{[\x21-\x7e]{4,160}\}/g;
/** 内部实现说明 */
export function landmark(text) {
    const t = String(text ?? '');
    const lines = t.split('\n');
    const first = lines.find(l => l.trim()) ?? '';
    const bits = [`${lines.length} 行 / ${t.length} 字`];
    const flags = [...new Set(t.match(LANDMARK_FLAG_RE) ?? [])].slice(0, 3);
    if (flags.length)
        bits.push(`flag ${flags.join(' ')}`);
    const paths = [...new Set((t.match(/(?:[A-Za-z]:\\|\/)[\w.\-\/\\]{3,}/g) ?? []))].slice(0, 3);
    if (paths.length)
        bits.push(`路径 ${paths.join(' ')}`);
    const hex = [...new Set((t.match(/\b[0-9a-fA-F]{32,64}\b/g) ?? []))].slice(0, 2);
    if (hex.length)
        bits.push(`hash ${hex.join(' ')}`);
    const m = t.match(/\b\d+\s+(?:match(?:es)?|results?|files?|rows?)\b/i);
    if (m)
        bits.push(m[0]);
    const head = first.replace(/\s+/g, ' ').trim().slice(0, 90);
    return `${head}${head ? ' · ' : ''}${bits.join(' · ')}`;
}
const IMAGE_TOKENS = 1500;
function blockTokens(b) {
    if (b.type === 'text')
        return textTokens(b.text);
    if (b.type === 'tool_result')
        return textTokens(resultText(b.content)) + (typeof b.content === 'string' ? 0 : b.content.filter(x => x.type === 'image').length * IMAGE_TOKENS);
    if (b.type === 'tool_use')
        return textTokens(JSON.stringify(b.input ?? {}));
    if (b.type === 'image')
        return IMAGE_TOKENS;
    if (b.type === 'thinking')
        return textTokens(b.thinking ?? '');
    return 70;
}
/** 粗略估算 token 数（只在没有服务端用量时用：压缩后、切分保留部分时） */
export function estimateTokens(messages) {
    let n = 0;
    for (const m of messages)
        for (const b of m.content)
            n += blockTokens(b);
    return Math.ceil(n);
}
/**
 * 可以清理的较早工具结果（不修改），最近 keep 组保留。
 * 错误结果、带图片的结果、已经清过的不算。
 */
export function clearCandidates(messages, keep = KEEP_RECENT_GROUPS) {
    const names = new Map();
    for (const m of messages)
        if (m.role === 'assistant')
            for (const b of m.content)
                if (b.type === 'tool_use')
                    names.set(b.id, b.name);
    // 一条带工具结果的 user 消息算一组（对应模型一次发出的那批工具调用）
    const groups = [];
    for (const m of messages) {
        if (m.role !== 'user')
            continue;
        const g = [];
        m.content.forEach((b, i) => {
            if (b.type !== 'tool_result' || b.is_error)
                return;
            const name = names.get(b.tool_use_id) ?? '';
            if (!CLEARABLE.has(name) && !name.startsWith('mcp__'))
                return;
            if (typeof b.content !== 'string' && b.content.some(x => x.type === 'image'))
                return;
            const text = resultText(b.content);
            if (isCleared(text) || text.length < MIN_CLEAR_CHARS)
                return;
            g.push({ m, i, id: b.tool_use_id, name, text });
        });
        if (g.length)
            groups.push(g);
    }
    return groups.slice(0, Math.max(0, groups.length - Math.max(1, keep))).flat();
}
/** 清理时存档用的文字：每个结果一节，开头一行是 === 调用 id ===，带上工具名和参数 */
export function archiveText(items, inputs) {
    return items.map(it => `=== ${it.id} ===\n${it.name}(${clip(JSON.stringify(inputs.get(it.id) ?? {}), INPUT_CHARS)})\n\n${it.text}`).join('\n\n');
}
/** 每个工具调用的参数（按 id） */
export function toolInputs(messages) {
    const out = new Map();
    for (const m of messages)
        if (m.role === 'assistant')
            for (const b of m.content)
                if (b.type === 'tool_use')
                    out.set(b.id, b.input);
    return out;
}
/**
 * 把较早的工具结果换成占位文字（原地修改），最近 keep 组保留。返回清了几个、省了多少字。
 * file：原文已经存档的文件（占位文字指向它）；没有就用普通的占位文字。
 */
export function microcompact(messages, keep = KEEP_RECENT_GROUPS, file, items = clearCandidates(messages, keep), summary = '') {
    let cleared = 0;
    let savedChars = 0;
    for (const { m, i, id, text } of items) {
        const b = m.content[i];
        // 这一批的第一条带完整说明，其余只留提要 + id
        let note = file ? (cleared === 0 ? clearedNote(file, id, landmark(text)) : compactClearedNote(id, landmark(text))) : CLEARED_RESULT;
        // 0.99.3：这批的摘要放在第一条（最早被清理的位置）
        if (cleared === 0 && summary)
            note += `\n${evictedRecord(items.length, summary)}`;
        savedChars += text.length - note.length;
        m.content[i] = { ...b, content: note };
        cleared++;
    }
    return { cleared, savedChars };
}
/**
 * 内部实现说明
 * 仅挑出较早且超过 thresholdChars 的大段工具输出（不含已折叠/已清理项），保留首尾关键内容、折叠中间冗余段。
 */
export function maskCandidates(messages, keep = KEEP_RECENT_GROUPS, thresholdChars = 8192) {
    return clearCandidates(messages, keep).filter(it => it.text.length > thresholdChars && !isMasked(it.text));
}
const MIDDLE_SIGNAL_RE = /(?:^|\s)(?:FAIL(?:ED)?\b|✖|✗|Error:|TypeError:|ReferenceError:|SyntaxError:|AssertionError|Traceback \(most recent call last\)|panic:|fatal:|error\[E\d+\]:|SEGFAULT|Segmentation fault|\[\+\]|\[!\]|VULNERABLE\b|Exit code:\s*[1-9])|\b[A-Za-z0-9_-]{2,20}\{[\x21-\x7e]{4,160}\}/;

/** 2.48.0：从即将被 Tier-1 掩码折叠的中间段提取高信号报错/断言/Flag 证据行，防上下文失忆 */
export function extractPreservedMiddleSignals(middle, { maxLines = 8, maxChars = 900 } = {}) {
    if (typeof middle !== 'string' || !middle.trim())
        return '';
    const kept = [];
    const seen = new Set();
    let total = 0;
    for (const raw of middle.split('\n')) {
        const line = raw.trim();
        if (!line || line.length < 4 || !MIDDLE_SIGNAL_RE.test(line))
            continue;
        const clipped = line.length > 160 ? `${line.slice(0, 157)}…` : line;
        if (seen.has(clipped))
            continue;
        if (total + clipped.length + 2 > maxChars && kept.length > 0)
            break;
        seen.add(clipped);
        kept.push(clipped);
        total += clipped.length + 2;
        if (kept.length >= maxLines)
            break;
    }
    return kept.length ? `\n[Preserved key signals from omitted middle:]\n${kept.map(l => `  ${l}`).join('\n')}` : '';
}

/**
 * Tier-1 确定性首尾保留折叠（零模型开销、代理对安全、中间段高价值错误/证据保留、原文可由 Recall 无损回查）。
 */
export function maskObservations(messages, { keep = KEEP_RECENT_GROUPS, thresholdChars = 8192, headChars = 2400, tailChars = 1000, file, items } = {}) {
    const targets = items ?? maskCandidates(messages, keep, thresholdChars);
    let masked = 0;
    let savedChars = 0;
    for (const { m, i, id, text } of targets) {
        if (text.length <= headChars + tailChars + 200)
            continue;
        const head = safeHead(text, headChars);
        const tail = safeTail(text, tailChars);
        const middle = text.slice(head.length, Math.max(head.length, text.length - tail.length));
        const omitted = Math.max(0, middle.length);
        const signals = extractPreservedMiddleSignals(middle);
        // 同一批只有第一条带完整说明（见 compactClearedNote）
        const marker = file
            ? (masked === 0
                ? `\n\n[... ${omitted} chars masked to save context. Full output saved in ${file} under "=== ${id} ===". Use Recall({id: "${id}"}) or Grep/Read to inspect the omitted middle without re-running the tool. ...]${signals}\n\n`
                : `\n\n[... ${omitted} chars masked · Recall id "${id}" ...]${signals}\n\n`)
            : `\n\n[... ${omitted} chars masked to save context ...]${signals}\n\n`;
        const next = head + marker + tail;
        if (next.length >= text.length)
            continue;
        const b = m.content[i];
        savedChars += text.length - next.length;
        m.content[i] = { ...b, content: next };
        masked++;
    }
    return { masked, savedChars };
}
const EVICTED_IMAGE_NOTE = '[Earlier image omitted to save context and session storage; the original image file remains on disk — Read it again if you need to re-inspect it.]';
/**
 * 2026 历史大图淘汰（实测解决长会话 14MB+ base64 PNG 拖慢 checkpoint 存盘与触发 API 载荷超限）：
 * 保留最近 keep 组工具调用里的图片原样不动，将更早 tool_result 中的 base64 图片替换为极短占位文本（保留其旁边的 Image: <path> 路径文本）。
 */
export function evictOldToolImages(messages, keep = 2) {
    const imgGroups = [];
    for (const m of messages) {
        if (m.role !== 'user' || !Array.isArray(m.content))
            continue;
        const hits = [];
        m.content.forEach((b, i) => {
            if (b?.type === 'tool_result' && Array.isArray(b.content) && b.content.some(x => x?.type === 'image'))
                hits.push(i);
        });
        if (hits.length)
            imgGroups.push({ m, hits });
    }
    const old = imgGroups.slice(0, Math.max(0, imgGroups.length - Math.max(0, keep)));
    let evicted = 0;
    let savedChars = 0;
    for (const { m, hits } of old) {
        for (const i of hits) {
            const b = m.content[i];
            const nextContent = b.content.map(x => {
                if (x?.type !== 'image')
                    return x;
                evicted++;
                savedChars += String(x.source?.data ?? x.data ?? '').length;
                return { type: 'text', text: EVICTED_IMAGE_NOTE };
            });
            m.content[i] = { ...b, content: nextContent };
        }
    }
    return { evicted, savedChars };
}

const ARCHIVE_FLAG_PRESERVE_RE = /\b[A-Za-z0-9_-]{2,20}\{[\x21-\x7e]{4,160}\}/g;

function slimSingleText(text, maxChars, headChars, tailChars) {
    if (typeof text !== 'string' || text.length <= maxChars)
        return { text, saved: 0 };
    const head = safeHead(text, headChars);
    const tail = safeTail(text, tailChars);
    const middle = text.slice(head.length, text.length - tail.length);
    const preservedFlags = [...new Set(middle.match(ARCHIVE_FLAG_PRESERVE_RE) ?? [])].slice(0, 24);
    const flagBlock = preservedFlags.length ? `\n[Preserved evidence tokens: ${preservedFlags.join(' | ')}]` : '';
    const omitted = middle.length;
    const next = `${head}\n… [Archived tool output slimmed (${omitted} chars omitted; full raw transcript preserved on disk)]${flagBlock}\n${tail}`;
    if (next.length >= text.length)
        return { text, saved: 0 };
    return { text: next, saved: text.length - next.length };
}

/**
 * 内部实现说明
 * 已进入 archived 的消息永不再发给模型（完整 200KB 原文已先落盘到 compacted-transcript 文件供 Recall/Grep 检索），
 * 但每次 checkpoint 存盘都要对整个 session JSON 执行 JSON.stringify——实测 2,689 条归档会让单会话膨胀到 30MB+。
 * 这里对归档里超长的 tool_result / thinking 块做保首尾 + 保全全部 Flag 实证 token 的无损瘦身，单会话体积直降 70%~85%。
 */
export function slimArchivedToolResults(archived, { maxChars = 8_000, headChars = 3_800, tailChars = 2_800 } = {}) {
    if (!Array.isArray(archived) || !archived.length)
        return { slimmed: 0, savedChars: 0 };
    let slimmed = 0;
    let savedChars = 0;
    for (const m of archived) {
        if (!Array.isArray(m?.content))
            continue;
        for (let i = 0; i < m.content.length; i++) {
            const b = m.content[i];
            if (!b)
                continue;
            if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.length > 4_000) {
                const nextThink = `${b.thinking.slice(0, 1800)}\n… [Archived thinking slimmed (${b.thinking.length - 3000} chars)] …\n${b.thinking.slice(-1200)}`;
                savedChars += b.thinking.length - nextThink.length;
                m.content[i] = { ...b, thinking: nextThink };
                slimmed++;
            }
            else if (b.type === 'tool_result') {
                if (typeof b.content === 'string' && b.content.length > maxChars) {
                    const r = slimSingleText(b.content, maxChars, headChars, tailChars);
                    if (r.saved > 0) {
                        m.content[i] = { ...b, content: r.text };
                        slimmed++;
                        savedChars += r.saved;
                    }
                }
                else if (Array.isArray(b.content)) {
                    let changed = false;
                    const nextArr = b.content.map(part => {
                        if (part?.type === 'text' && typeof part.text === 'string' && part.text.length > maxChars) {
                            const r = slimSingleText(part.text, maxChars, headChars, tailChars);
                            if (r.saved > 0) {
                                changed = true;
                                slimmed++;
                                savedChars += r.saved;
                                return { ...part, text: r.text };
                            }
                        }
                        return part;
                    });
                    if (changed)
                        m.content[i] = { ...b, content: nextArr };
                }
            }
        }
    }
    return { slimmed, savedChars };
}
export const OVERSIZE_IMAGE_NOTE = '[Earlier image removed: the request went over the model service\'s size limit (HTTP 413). If you still need it, Read the file again or ask the user to attach it again.]';
/**
 * 0.99.44：请求体超过服务端 / 中转的大小上限（413）时，去掉“最后一条带图的消息”之前的所有图片
 * （用户贴的、工具截的都算）。改的是历史：图留着，以后每一轮都会再撞一次 413。
 */
export function evictImagesForSize(messages) {
    const hasImage = (m) => Array.isArray(m?.content) && m.content.some(b => b?.type === 'image' || (b?.type === 'tool_result' && Array.isArray(b.content) && b.content.some(x => x?.type === 'image')));
    let last = -1;
    for (let i = messages.length - 1; i >= 0 && last < 0; i--)
        if (hasImage(messages[i]))
            last = i;
    let evicted = 0;
    let savedChars = 0;
    const drop = (x) => {
        evicted++;
        savedChars += String(x.source?.data ?? x.data ?? '').length;
        return { type: 'text', text: OVERSIZE_IMAGE_NOTE };
    };
    for (let i = 0; i < last; i++) {
        const m = messages[i];
        if (!hasImage(m))
            continue;
        m.content = m.content.map(b => b?.type === 'image' ? drop(b)
            : b?.type === 'tool_result' && Array.isArray(b.content) && b.content.some(x => x?.type === 'image')
                ? { ...b, content: b.content.map(x => (x?.type === 'image' ? drop(x) : x)) }
                : b);
    }
    return { evicted, savedChars };
}
// ───────────────────────── CTF：flag 一类的字符串 ─────────────────────────
// 压缩、清理会让模型忘掉中途见过的 flag（摘要也可能抄错一个字符）：由程序从对话里原样收集，压缩后一直带着。
const FLAG_RE = /\b[A-Za-z0-9_]{0,16}(?:flag|ctf|FLAG|CTF|Flag)\{[^{}\s'"`<>]{2,200}\}/g;
/** 占位、示例写法（flag{xxx}、flag{...}），不算 */
const FLAG_JUNK = /\{(x+|\.+|…|\*+|_+|your_?flag|flag|example|test|fake|placeholder|[a-z]?\.\.\.|\$\{?\w*\}?|%s|\w*\(.*)\}$/i;
/** 用户自定义的 flag 格式（0.17）：空格 / 逗号分隔的前缀，如 "HTB, picoCTF"，或一条 /正则/。
 * 内置的 flag{}/ctf{} 不受影响，这里只是额外再认几种。无效的忽略。 */
export function extraFlagRegexes(formats) {
    const res = [];
    for (const raw of String(formats ?? '').split(/[\s,]+/)) {
        const tok = raw.trim();
        if (!tok)
            continue;
        const rx = /^\/(.*)\/([a-z]*)$/.exec(tok);
        try {
            if (rx)
                res.push(new RegExp(rx[1], rx[2].includes('g') ? rx[2] : rx[2] + 'g'));
            else if (/^[A-Za-z0-9_-]{1,24}$/.test(tok))
                res.push(new RegExp(`\\b${tok.replace(/[-]/g, '\\$&')}\\{[^{}\\s'"\`<>]{2,200}\\}`, 'g'));
        }
        catch { }
    }
    return res;
}
/** 消息里出现过的 flag 样式的字符串（接着上一次压缩记下的累积，去重，最多 40 个）。
 * formats：用户自定义的额外格式（见 extraFlagRegexes）。 */
export function findFlags(messages, base = [], formats = '') {
    const out = [...base];
    const res = [FLAG_RE, ...extraFlagRegexes(formats)];
    const add = (t) => {
        for (const re of res)
            for (const m of t.matchAll(re)) {
                const f = m[0];
                if (FLAG_JUNK.test(f) || out.includes(f))
                    continue;
                out.push(f);
            }
    };
    for (const m of messages)
        for (const b of m.content) {
            if (b.type === 'text')
                add(b.text);
            else if (b.type === 'tool_result')
                add(resultText(b.content));
            else if (b.type === 'tool_use')
                add(JSON.stringify(b.input ?? {}));
        }
    return out.slice(-40);
}
/** 把检测到的 flag 和侦查笔记里的 flag 条目合起来，给出每个 flag 的状态：
 * verified（笔记里标 confirmed）/ wrong（ruled_out）/ candidate（只是出现过）。供界面显示。 */
export function flagStatuses(flags, notes) {
    const status = new Map();
    const topic = new Map(); // flag 值 → 它所属题目（来自 Notes 的 topic），界面上标注是哪道题的
    for (const f of flags ?? [])
        status.set(f, 'candidate');
    for (const it of notes?.items ?? []) {
        if (it.kind !== 'flag' && it.kind !== 'answer')
            continue;
        const st = it.status === 'confirmed' ? 'verified' : it.status === 'ruled_out' ? 'wrong' : 'candidate';
        const found = [...String(it.text ?? '').matchAll(FLAG_RE)].map(m => m[0]);
        const keys = found.length ? found : (it.kind === 'flag' ? [String(it.text ?? '').trim()].filter(Boolean) : []);
        for (const k of keys) {
            // confirmed/ruled_out 覆盖 candidate；已 verified 的不被 candidate 盖掉
            if (!status.has(k) || st !== 'candidate' || status.get(k) === 'candidate')
                status.set(k, st);
            // 该 flag 记在某道题（topic）下就记住，confirmed 的 topic 优先于 candidate 的
            if (it.topic && (!topic.has(k) || it.status === 'confirmed'))
                topic.set(k, it.topic);
        }
    }
    return [...status].map(([value, st]) => ({ value, status: st, topic: topic.get(value) || '' }));
}
/** flag 溯源（0.19）：每个 flag 最早在对话里哪种位置出现过。
 * 关键是 inResult —— 有没有在某个工具“结果”里真的出现过（即真从目标 / 命令里跑出来的）。
 * 只在用户的话里、或模型自己写进命令参数里出现、却从没在任何结果里出现过的 flag，
 * 很可能是抄题面或推断所得，并非工具实证结果。 */
export function flagProvenance(messages, flags) {
    const out = new Map();
    for (const f of flags)
        out.set(f, { inResult: false, inUser: false, inInput: false });
    for (const m of messages) {
        for (const b of m.content) {
            let text = '';
            let bucket = '';
            if (b.type === 'tool_result' && !b.is_error) {
                text = resultText(b.content);
                bucket = 'inResult';
            }
            else if (b.type === 'tool_use') {
                text = JSON.stringify(b.input ?? {});
                bucket = 'inInput';
            }
            else if (b.type === 'text') {
                text = b.text;
                bucket = isUserTurn(m) ? 'inUser' : '';
            }
            if (!bucket || !text)
                continue;
            for (const f of flags)
                if (text.includes(f)) {
                    const e = out.get(f);
                    if (e)
                        e[bucket] = true;
                }
        }
    }
    return out;
}
/** 没有任何工具结果佐证、却出现在题面 / 自己写的命令里的 flag（疑似抄题面 / 自己编的） */
export function unobservedFlags(messages, flags) {
    const prov = flagProvenance(messages, flags);
    return flags.filter(f => {
        const e = prov.get(f);
        return e && !e.inResult && (e.inUser || e.inInput);
    });
}
/** 是不是用户发起的一轮（不是工具结果、压缩摘要、打断标记或系统插入的提醒） */
export function isUserTurn(m) {
    return m.role === 'user' && !m.kind && !m.content.some(b => b.type === 'tool_result');
}
// ───────────────────────── 压缩 ─────────────────────────
//
// 内部实现说明
// - 要压缩的部分先转成“文字稿”（工具结果截到 2000 字），作为一条消息交给模型写摘要：
//   请求小、不带工具定义，不会因为历史本身太大而压缩失败
// - 已经有摘要时让模型在旧摘要上更新（增量），多次压缩也不会越传越走样
// - 最近的消息按 token 预算原样保留，可以从一轮中间切开（不拆开工具调用和结果）
// - 读过 / 改过的文件、用户的原话、任务清单由程序直接记下来，不依赖模型转述
const RESULT_CHARS = 2000;
const INPUT_CHARS = 600;
const TEXT_CHARS = 6000;
/** Surrogate-pair safe head clip (aligned with dsh compaction-tool-result-pruner). */
const clip = (s, max) => {
    if (s.length <= max)
        return s;
    let end = max;
    const code = s.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff)
        end--;
    return `${s.slice(0, end)}… [+${s.length - end} chars]`;
};
/** Escape closing reminder tags inside injected context (aligned with dsh runtime-context.ts). */
export function escapeSystemReminder(text) {
    return String(text ?? '').replace(/<\/system-reminder\s*>/gi, tag => `<\\${tag.slice(1)}`);
}
const pathArg = (input) => {
    const i = (input ?? {});
    const p = i.file_path ?? i.notebook_path ?? i.path;
    return typeof p === 'string' && p ? p : undefined;
};
const pushRecent = (list, p) => {
    const i = list.indexOf(p);
    if (i >= 0)
        list.splice(i, 1);
    list.push(p);
};
/** 从消息里找出读过 / 改过的文件（接着上一次压缩记下的继续累积，最近的在后面） */
export function trackFiles(messages, base) {
    const read = [...(base?.read ?? [])];
    const modified = [...(base?.modified ?? [])];
    for (const m of messages) {
        if (m.role !== 'assistant')
            continue;
        for (const b of m.content) {
            if (b.type !== 'tool_use')
                continue;
            const p = pathArg(b.input);
            if (!p)
                continue;
            if (b.name === 'Read')
                pushRecent(read, p);
            else if (b.name === 'Edit' || b.name === 'Write' || b.name === 'NotebookEdit')
                pushRecent(modified, p);
        }
    }
    return { read: read.filter(p => !modified.includes(p)).slice(-40), modified: modified.slice(-40) };
}
/** 用户自己说的话（去掉系统插入的提示），最近的在后面 */
export function userWords(messages) {
    const out = [];
    for (const m of messages) {
        if (!isUserTurn(m))
            continue;
        const text = m.content
            .filter(b => b.type === 'text')
            .map(b => b.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim())
            // 整段方括号包起来的是系统说明（计划模式、撤销提示…），不是用户的话
            .filter(t => t && !/^\[[\s\S]*\]$/.test(t))
            .join('\n')
            .trim();
        if (text)
            out.push(m.meta?.display?.trim() || text);
    }
    return out;
}
/** 保留最近的、总长不超过 maxChars 的若干条（按时间顺序） */
export function keepRecent(list, maxChars, each = 2000) {
    const out = [];
    let used = 0;
    for (let i = list.length - 1; i >= 0; i--) {
        const t = clip(list[i], each);
        if (used + t.length > maxChars)
            break;
        out.unshift(t);
        used += t.length;
    }
    return out;
}
/** 内部实现说明 */
export function serializeTranscript(messages, limits = { result: RESULT_CHARS, text: TEXT_CHARS }) {
    const calls = new Map();
    const out = [];
    for (const m of messages) {
        if (m.role === 'assistant') {
            for (const b of m.content) {
                if (b.type === 'text' && b.text.trim())
                    out.push(`[Assistant]: ${clip(b.text.trim(), limits.text)}`);
                else if (b.type === 'tool_use') {
                    calls.set(b.id, { name: b.name, input: b.input });
                    out.push(`[Tool call] ${b.name}(${clip(JSON.stringify(b.input ?? {}), limits.input ?? INPUT_CHARS)})`);
                }
            }
            continue;
        }
        if (m.kind === 'summary')
            continue;
        if (m.kind === 'interrupt') {
            // 2.6.77：打断时被停下的子 Agent 可以续跑，压缩摘要里也留住它们的 agent_id
            const ids = (m.content ?? []).map(b => b?.type === 'text' ? b.text : '').join('\n').match(/agent_id "[^"\n]{1,80}"/g) ?? [];
            out.push(ids.length
                ? `[The user interrupted the response; stopped sub-agents that can be resumed with Task resume: ${[...new Set(ids.map(s => s.slice(10, -1)))].join(', ')}]`
                : '[The user interrupted the response]');
            continue;
        }
        const who = isUserTurn(m) ? 'User' : m.kind === 'hook' ? 'Hook feedback' : m.kind === 'goal' ? 'Goal check' : m.kind === 'nudge' ? 'Reminder' : m.kind === 'continue' ? 'Continue' : 'Note';
        for (const b of m.content) {
            if (b.type === 'tool_result') {
                const images = typeof b.content === 'string' ? 0 : b.content.filter(x => x.type === 'image').length;
                const raw = resultText(b.content).trim();
                const text = raw + (images ? ` [${images} image(s)]` : '');
                const call = calls.get(b.tool_use_id) ?? { name: '', input: {} };
                const ep = classifyToolResultEpistemic(call.name, call.input, raw, Boolean(b.is_error));
                const body = ep.status === 'confirmed_ok'
                    ? clip(text, limits.result)
                    : clipPreservingTail(text, limits.result);
                out.push(`[${ep.tag} ${call.name}]: ${body}`);
            }
            else if (b.type === 'text' && b.text.trim())
                out.push(`[${who}]: ${clip(b.text.trim(), limits.text)}`);
            else if (b.type === 'image')
                out.push(`[${who} attached an image]`);
        }
    }
    return out.join('\n\n');
}
/** 文字稿装不下时先截得更短，还不够就保留开头（最初的需求）和结尾、省略中间 */
export function fitTranscript(messages, maxChars) {
    let t = serializeTranscript(messages);
    if (t.length <= maxChars)
        return t;
    t = serializeTranscript(messages, { result: 400, text: 2000 });
    if (t.length <= maxChars)
        return t;
    const head = Math.floor(maxChars * 0.25);
    return `${t.slice(0, head)}\n\n[… ${t.length - maxChars} characters from the middle of the conversation omitted …]\n\n${t.slice(t.length - (maxChars - head))}`;
}
/**
 * 压缩时原样保留的尾部从哪里开始：从后往前累计，在 budget 之内能保留的最早位置。
 * 只在用户发起的一轮或 assistant 消息处切开（工具调用和它的结果不会被拆开）；返回 messages.length 表示不保留。
 */
export function tailStart(messages, budget) {
    let size = 0;
    let best = messages.length;
    for (let i = messages.length - 1; i > 0; i--) {
        const m = messages[i];
        if (m.kind === 'summary')
            break;
        size += estimateTokens([m]);
        if (size > budget)
            break;
        if (m.role === 'assistant' || isUserTurn(m))
            best = i;
    }
    return best;
}
/** 最后一次 TodoWrite 的清单（压缩后接着显示给模型） */
export function lastTodos(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m.role !== 'assistant')
            continue;
        for (let j = m.content.length - 1; j >= 0; j--) {
            const b = m.content[j];
            if (b.type !== 'tool_use' || b.name !== 'TodoWrite')
                continue;
            const todos = Array.isArray(b.input?.todos) ? b.input.todos : [];
            if (!todos.length)
                return undefined;
            return todos.map(t => `- [${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '~' : ' '}] ${t.content ?? ''}`).join('\n');
        }
    }
    return undefined;
}
export const SUMMARY_SYSTEM = `You write handoff summaries of coding-agent sessions. Another instance of the agent will continue the work using only your summary plus the most recent messages, so be precise and complete. Reply with the summary only: no preamble, and never call tools.`;
const SUMMARY_TEMPLATE = `Write the summary in the language the user writes in, using exactly this Markdown structure. Keep every section; write "(none)" for an empty one.

## Objective
- What the user wants overall, including any changes of direction.

## User instructions and constraints
- Every explicit requirement, preference, correction or prohibition from the user. Keep security-relevant ones (files or data to avoid, operations not to perform, secret handling) verbatim.

## Key decisions and facts
- Decisions made and why; facts learned about the code, environment or tools that are needed to continue.
- Exact values found so far, copied character for character: flags, keys, passwords, hashes, offsets, addresses, ports, file names, URLs.

## Approaches already tried
- Each approach, command or hypothesis that failed or was ruled out, and why (the error or the evidence), so it is not repeated. Also note what worked.

## Progress
### Done
- Finished work, verified results, changes made.
### In progress
- Current work and partial changes.
### Blocked / open problems
- Failing commands, exact error messages, unknowns.

## Next steps
1. The immediate next action that continues the most recent request (do not invent new or old tangents).

## Relevant files
- \`path\` — what it is / what changed.

Rules:
- Terse bullets, not prose.
- Preserve exact file paths, symbols, commands, error strings, URLs and identifiers.
- Tool results in the conversation are truncated; do not guess their missing parts.
- Epistemic rule: NEVER list a killed, timed-out, interrupted, or non-zero-exit command under "Done" or as "passed/verified" based on partial stdout; put it under "Blocked / open problems" until a clean re-run succeeds.
- Do not mention the summary process or that the conversation was compacted.`;
const MERGE_RULES = `The <prior-summary> covers everything before the <conversation>. Produce ONE new summary that combines both; the prior summary is discarded afterwards, so anything you do not carry over is lost.
- Carry forward objectives, user instructions, decisions and open work from the prior summary even if the conversation does not mention them again. Drop only what is finished and no longer needed.
- The conversation is newer: where they conflict, it wins.
- Move finished work from "In progress" to "Done"; update "Next steps" to the current state.`;
/** 让模型写（或更新）摘要的那条消息 */
export function summaryRequest(transcript, prior, focus) {
    return [
        prior ? `<prior-summary>\n${prior}\n</prior-summary>` : '',
        `<conversation>\n${transcript}\n</conversation>`,
        SUMMARY_TEMPLATE,
        prior ? MERGE_RULES : '',
        focus ? `Pay special attention to: ${focus}` : '',
    ].filter(Boolean).join('\n\n');
}
/**
 * DeepSeek 前缀缓存复用压缩指令：
 * 作为最后一条 user 消息追加在原会话（相同 system + tools + head）末尾，直接命中服务端的 KV Prefix Cache。
 */
export function prefixCompactionRequest(focus) {
    return [
        'You are now acting as a compaction engine for this session. Condense the conversation ABOVE into a structured handoff summary that lets the agent resume seamlessly with no loss of essential context.',
        'Output ONLY the summary text in Markdown — do NOT call any tool or take any other action. If the conversation already contains a prior <summary> block, merge still-valid facts with newer updates into ONE consolidated summary.',
        SUMMARY_TEMPLATE,
        focus ? `Pay special attention to: ${focus}` : '',
    ].filter(Boolean).join('\n\n');
}
/** 只留摘要本身（去掉 <analysis>、<summary> 标签和包住全文的代码块） */
// 内部实现说明
// 以前用非贪婪正则取第一个 <summary>…</summary>。摘要正文里一引用这两个标签（做 Agent / 压缩相关的开发时很常见），
// 要么从引用处截断、后半截丢了，要么没包标签时把引用之前的全部丢了。现在只认独占一行的开始标签、结束取最后一个。
export function formatSummary(text) {
    let s = text.trim();
    const open = s.search(/^[ \t]*<summary>/im);
    if (open >= 0) {
        s = s.slice(open).replace(/^[ \t]*<summary>/i, '');
        const close = s.toLowerCase().lastIndexOf('</summary>');
        if (close >= 0)
            s = s.slice(0, close);
    }
    else {
        const a = s.search(/^[ \t]*<analysis>/im);
        const end = s.toLowerCase().lastIndexOf('</analysis>');
        if (a >= 0 && end > a)
            s = s.slice(0, a) + s.slice(end + '</analysis>'.length);
    }
    s = s.trim().replace(/^```(?:markdown|md)?\n([\s\S]*)\n```$/, '$1');
    return s.replace(/\n{3,}/g, '\n\n').trim();
}
/** 旧摘要消息里的摘要正文（0.99.32 起原文存在 meta.summary；更早的会话从文字里取，结束标签取最后一个） */
export function summaryOf(m) {
    if (m.kind !== 'summary')
        return undefined;
    if (typeof m.meta?.summary === 'string')
        return m.meta.summary;
    const t = m.content.map(b => (b.type === 'text' ? b.text : '')).join('\n');
    const open = t.indexOf('<summary>');
    const close = t.lastIndexOf('</summary>');
    return open >= 0 && close > open ? t.slice(open + '<summary>'.length, close).replace(/^\n/, '').replace(/\n$/, '') : t;
}
/** 2.49.0：将活跃 AgentTeam DAG 与 Ralph 收敛状态浓缩为跨压缩持久化账本（零信息丢失） */
export function formatTeamCompactionBlock(teamSnap) {
    if (!teamSnap || (!teamSnap.active && teamSnap.ralph?.status !== 'active'))
        return '';
    const lines = [];
    if (teamSnap.active) {
        const st = teamSnap.stats || {};
        lines.push(`Team: ${teamSnap.name || '协作团队'} (preset=${teamSnap.preset || 'custom'}, autoAdvance=${teamSnap.autoAdvance ? 'on' : 'off'}, done=${st.completed || 0}/${st.total || 0}, ready=${st.ready || 0}, inProgress=${st.inProgress || 0}, review=${st.review || 0}, failed=${st.failed || 0})`);
        if (teamSnap.goal)
            lines.push(`Goal: ${String(teamSnap.goal).slice(0, 200)}`);
        if (Array.isArray(teamSnap.members) && teamSnap.members.length) {
            lines.push(`Roster: ${teamSnap.members.slice(0, 12).map(m => `${m.id}(${m.agentType}/${m.model})`).join(', ')}`);
        }
        if (Array.isArray(teamSnap.tasks) && teamSnap.tasks.length) {
            lines.push('Tasks:');
            for (const t of teamSnap.tasks.slice(0, 24)) {
                const deps = t.blockedBy?.length ? ` blockedBy=[${t.blockedBy.join(',')}]` : '';
                const fls = t.files?.length ? ` files=[${t.files.slice(0, 4).join(',')}]` : '';
                const tag = t.ready ? 'READY' : t.status;
                const sum = t.resultSummary ? ` — ${String(t.resultSummary).replace(/\s+/g, ' ').slice(0, 100)}` : '';
                lines.push(`  - [${t.id} v${t.version ?? 1} ${tag}] (${t.role || t.agentType || 'worker'}) ${String(t.title || '').slice(0, 80)}${deps}${fls}${sum}`);
            }
        }
    }
    if (teamSnap.ralph && teamSnap.ralph.status === 'active') {
        const r = teamSnap.ralph;
        lines.push(`Active Ralph Loop: round ${r.round || 0}/${r.maxRounds || 5} · goal="${String(r.goal || '').slice(0, 160)}"${r.checkCommand ? ` · check=\`${r.checkCommand}\`` : ''}`);
        if (r.deadEnds?.length)
            lines.push(`Ralph Ruled-Out Dead Ends: ${r.deadEnds.slice(-6).join(' | ')}`);
        if (r.confirmedProgress?.length)
            lines.push(`Ralph Confirmed Progress: ${r.confirmedProgress.slice(-6).join(' | ')}`);
    }
    return lines.length
        ? `Active Multi-Agent Team / Ralph convergence state (kept across compaction; continue using AgentTeam / Task without re-creating the team):\n<team-ledger>\n${lines.join('\n')}\n</team-ledger>`
        : '';
}

export function summaryMessageText(o) {
    const parts = [
        'This session continues from an earlier conversation that was compacted to save context. Summary of the earlier conversation:',
        `<summary>\n${o.summary}\n</summary>`,
    ];
    if (o.epistemicAudit)
        parts.push(o.epistemicAudit);
    if (o.epistemicWarnings?.length) {
        const rows = o.epistemicWarnings.map(w => `- \`${w.tool}\` (${w.command}) — **${w.reason}**${w.tail ? ` · tail: ${w.tail}` : ''}`);
        parts.push(`Unconfirmed / interrupted executions before compaction (partial stdout from these runs is NOT confirmed ground truth; re-run or verify before claiming completion):\n<epistemic-ledger>\n${rows.join('\n')}\n</epistemic-ledger>`);
    }
    const pinnedGov = formatPinnedGovernanceBlock({ pinnedConstraints: o.pinnedConstraints, governance: o.governance });
    if (pinnedGov)
        parts.push(pinnedGov);
    const teamBlock = formatTeamCompactionBlock(o.teamDigest);
    if (teamBlock)
        parts.push(teamBlock);
    if (typeof o.flowHandoff === 'string' && o.flowHandoff.trim())
        parts.push(o.flowHandoff.trim());
    if (typeof o.proceduralLessons === 'string' && o.proceduralLessons.trim())
        parts.push(o.proceduralLessons.trim());
    if (o.flags?.length)
        parts.push(`Flag-like strings that appeared earlier (collected automatically, verbatim; not necessarily correct flags):\n${o.flags.map(f => `- ${f}`).join('\n')}`);
    if (o.deadEnds?.length) {
        const rows = o.deadEnds.map(e => {
            const scope = e.scope ? ` [${e.scope}]` : '';
            const times = (e.attempts ?? 1) > 1 ? ` ×${e.attempts}` : '';
            return `- \`${e.label}\`${scope}${times} → ${e.reason}`;
        });
        parts.push(`Previously failed attempts kept across compaction (do NOT repeat verbatim under the same auth/scope condition; pivot strategy, auth context, or payload):\n<dead-end-ledger>\n${rows.join('\n')}\n</dead-end-ledger>`);
    }
    const notesForView = o.notesView ?? o.notes;
    if (notesForView?.items?.length) {
        const nb = renderNotes(notesForView, 4000);
        if (nb)
            parts.push(`Your investigation notebook (kept across compaction; add to and update it with the Notes tool):\n${nb}`);
    }
    const traceForView = o.traceView ?? o.trace;
    if (traceForView?.items?.length) {
        const tr = renderTrace(traceForView, 3000);
        if (tr)
            parts.push(`Target artifact / trace ledger (kept across compaction; resolve live items and update status with the Trace tool):\n${tr}`);
    }
    if (o.case?.status)
        parts.push(`The active case, read from disk (it is the reliable record of this investigation — continue from its single next step; never retry an approach it lists as failed; re-check dynamic values such as container ids, IPs, ports and mount points; use the Case tool's status / next_show / evidence_list / question_list for details instead of re-reading files):\n${o.case.status}`);
    if (o.records?.length)
        parts.push(`The full record of the compacted conversation (every tool call and its output) is saved in ${o.records.length > 1 ? 'these files, oldest first' : 'this file'}:\n${o.records.map(f => `- ${f}`).join('\n')}\nThe summary leaves out details. When you need an exact value, command or output from earlier, Grep these files instead of guessing or redoing the work.`);
    if (o.userMessages?.length) {
        parts.push(`The user's own messages from that part of the conversation (verbatim, oldest first):\n<user-messages>\n${o.userMessages.map(t => `- ${t.replace(/\n/g, '\n  ')}`).join('\n')}\n</user-messages>`);
    }
    const files = [];
    if (o.files?.modified?.length)
        files.push(`Files you modified: ${o.files.modified.join(', ')}`);
    if (o.files?.read?.length)
        files.push(`Files you read: ${o.files.read.join(', ')}`);
    if (files.length)
        parts.push(`${files.join('\n')}\nTheir contents are no longer in context: Read a file again before editing it or relying on its details.`);
    if (o.todos)
        parts.push(`Task list at that point:\n${o.todos}`);
    if (o.recentKept)
        parts.push('The most recent messages after this summary are kept verbatim.');
    parts.push('Continue from where it left off. If a task was in progress, carry on with the next step without asking the user to repeat anything, and without recapping the summary.');
    return parts.join('\n\n');
}
/**
 * 从会话消息中提炼结构化交接摘要：最近改动的文件路径 + 最后一条助手进度回复。
 * 供「新会话续接 / /handoff」在没有显式案件或笔记时也能无损交接工作现场。
 */
export function extractHandoffContext(messages = [], { maxFiles = 15, maxSummary = 1200 } = {}) {
    const files = [];
    const seen = new Set();
    let lastSummary = '';
    const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'Patch', 'NotebookEdit']);
    for (const m of messages ?? []) {
        if (!m || m.role !== 'assistant')
            continue;
        if (Array.isArray(m.content)) {
            let textBuf = '';
            for (const b of m.content) {
                if (b?.type === 'tool_use' && WRITE_TOOLS.has(b.name)) {
                    const p = b.input?.file_path ?? b.input?.path ?? b.input?.notebook_path;
                    if (typeof p === 'string' && p.trim() && !seen.has(p.trim())) {
                        seen.add(p.trim());
                        files.push(p.trim());
                    }
                }
                else if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
                    textBuf += (textBuf ? '\n' : '') + b.text.trim();
                }
            }
            if (textBuf)
                lastSummary = textBuf;
        }
        else if (typeof m.content === 'string' && m.content.trim()) {
            lastSummary = m.content.trim();
        }
    }
    const modifiedFiles = files.length > maxFiles ? files.slice(files.length - maxFiles) : files;
    if (lastSummary.length > maxSummary)
        lastSummary = `${lastSummary.slice(0, maxSummary)}…`;
    return { modifiedFiles, lastSummary };
}
/**
 * 内部实现说明
 * 与其在长上下文里硬撑，不如带着确定性的状态开一个干净的会话。有案件就以案件为准；没有就用
 * 原始任务、改动文件、最近进展、侦查笔记和任务清单。
 */
export function continuationMessage({ title = '', caseDir, caseStatus, originalTask, notes, trace, todos, modifiedFiles, lastSummary, focus, pinnedConstraints, governance } = {}) {
    const parts = [`读取状态继续（新会话续接${title ? `：${title}` : ''}）。上一条会话的上下文已经很长，这里换一个干净的会话接着做，不要从头重做。`];
    const pinnedGov = formatPinnedGovernanceBlock({ pinnedConstraints, governance });
    if (pinnedGov)
        parts.push(pinnedGov);
    if (caseStatus) {
        parts.push(`当前案件（磁盘上的可靠记录）：\n${caseStatus}`);
        parts.push(`先用 Case 工具 open 这个案件（case: ${JSON.stringify(caseDir)}），再看 status 和 next_show，只执行那一个下一步。errors 里的方案禁止重试；容器 ID、IP、端口、挂载点先重新确认。需要细节时用 evidence_list / question_list 按需查，不要重新通读全部状态文件。`);
    }
    if (originalTask)
        parts.push(`最初的任务（用户原话）：\n${originalTask}`);
    if (Array.isArray(modifiedFiles) && modifiedFiles.length)
        parts.push(`上一条会话改动过的文件：\n${modifiedFiles.map(f => `- ${f}`).join('\n')}`);
    if (notes)
        parts.push(`上一条会话的侦查笔记：\n${notes}`);
    if (trace)
        parts.push(`上一条会话的靶机痕迹台账（收尾前请核对清理）：\n${trace}`);
    if (todos)
        parts.push(`上一条会话的任务清单：\n${todos}`);
    if (lastSummary && !caseStatus)
        parts.push(`上一条会话的最后进展：\n${lastSummary}`);
    if (focus && String(focus).trim())
        parts.push(`用户指定的交接重点 / 下一步：\n${String(focus).trim()}`);
    if (!caseStatus)
        parts.push('照着笔记和任务清单继续下一步；已经排除的思路不要重试，已经确认的事实不用重新验证（除非是会变的值，如容器 ID、IP、端口）。');
    return parts.join('\n\n');
}
// ───────────────────────── 上下文超限 ─────────────────────────
// 0.99.38：规则挪到 providers/common.js（报错层要用它决定不重试），这里沿用
const OVERFLOW_RE = CONTEXT_OVERFLOW_RE;
/** 模型服务返回的“请求太长 / 超出上下文”类错误：可以压缩后重试 */
export function isContextOverflow(err) {
    const msg = String(err?.message ?? err);
    // 限流、余额不足、输出上限设太大，压缩也没用
    if (/rate.?limit|too many requests|quota|insufficient|余额|欠费/i.test(msg) && !/prompt is too long|context/i.test(msg))
        return false;
    if (/max_tokens|max_completion_tokens|output tokens/i.test(msg) && !/prompt|input|context/i.test(msg))
        return false;
    return OVERFLOW_RE.test(msg);
}
/**
 * 服务端过载 / 限流 / 5xx / 连接出错（provider 自己的重试已经用完）：可以换备用模型再试。
 * 认证失败、余额不足、请求本身有问题、上下文超限不算——换模型也没用。
 */
export function isServiceUnavailable(err) {
    const msg = String(err?.message ?? err);
    if (isContextOverflow(err))
        return false;
    if (/\b(400|401|403|404)\b|unauthori[sz]ed|authentication|forbidden|invalid.{0,20}(api.?key|token)|quota|insufficient|billing|余额|欠费|无效的.{0,6}(key|令牌)/i.test(msg))
        return false;
    return /overload|\b(429|5\d\d)\b|rate.?limit|too many requests|busy|capacity|temporarily unavailable|bad gateway|service unavailable|internal server error|gateway time-?out|timed? ?out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|fetch failed|访问量过大|繁忙|过载|限流|稍后再试|\b130[25]\b/i.test(msg);
}
// ───────────────────────── 重复调用（死循环）检测 ─────────────────────────
//
// 重复调用检测（同一调用连续 3 次，或长度 1~5 的循环重复 5 次）：
// 先在结果里提醒模型换思路，还在重复就停下这一轮，交给用户。
const stable = (v) => {
    if (Array.isArray(v))
        return `[${v.map(stable).join(',')}]`;
    if (v && typeof v === 'object')
        return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
    return JSON.stringify(v) ?? 'null';
};
const SHELL_LOOP_NAMES = new Set(['Bash', 'PowerShell', 'LocalBash', 'LocalPowerShell']);
/** 2.6.79：引号外冗余空白归一化，识别仅多打空格的重复 Shell 命令，保留引号内字面量 */
function normalizeUnquotedSpaces(cmd) {
    let out = '';
    let quote = '';
    let pendingSpace = false;
    const s = String(cmd ?? '').trim();
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quote) {
            out += ch;
            if (ch === '\\' && quote === '"' && i + 1 < s.length)
                out += s[++i];
            else if (ch === quote)
                quote = '';
            continue;
        }
        if (ch === '"' || ch === "'") {
            if (pendingSpace) { out += ' '; pendingSpace = false; }
            quote = ch;
            out += ch;
        }
        else if (ch === ' ' || ch === '\t') {
            pendingSpace = true;
        }
        else {
            if (pendingSpace) { out += ' '; pendingSpace = false; }
            out += ch;
        }
    }
    return out;
}
function canonicalLoopInput(name, input) {
    if (SHELL_LOOP_NAMES.has(name) && input && typeof input === 'object' && typeof input.command === 'string') {
        return { ...input, command: normalizeUnquotedSpaces(input.command) };
    }
    return input;
}
export class LoopGuard {
    keys = [];
    names = [];
    editStreakByFile = new Map();
    editWarned = new Set();
    unverifiedEdits = 0;
    multiEditWarned = false;
    readOnlySpin = 0;
    readSpinWarnedAt = 0;
    errorStreak = [];
    reset() {
        this.keys = [];
        this.names = [];
        this.editStreakByFile.clear();
        this.editWarned.clear();
        this.unverifiedEdits = 0;
        this.multiEditWarned = false;
        this.readOnlySpin = 0;
        this.readSpinWarnedAt = 0;
        this.errorStreak = [];
    }
    /** 记下这一步的工具调用，返回是否在原地打转 */
    record(uses) {
        for (const u of uses) {
            this.keys.push(`${u.name}:${stable(canonicalLoopInput(u.name, u.input))}`);
            this.names.push(u.name);
        }
        if (this.keys.length > 60) {
            this.keys = this.keys.slice(-60);
            this.names = this.names.slice(-60);
        }
        let warn = null;
        for (let k = 1; k <= 3; k++) {
            const times = repeats(this.keys, k);
            // 长度 k 的循环里每一项都一样，其实是 k=1 的情况，已经算过
            if (k > 1 && new Set(this.keys.slice(-k)).size === 1)
                continue;
            const name = this.names[this.names.length - 1];
            const stopAt = k === 1 ? 5 : 4;
            if (times >= stopAt)
                return { level: 'stop', name, times, cycle: k, escalation: 3 };
            if (times >= 3 && !warn)
                warn = { level: 'warn', name, times, cycle: k, escalation: times >= stopAt - 1 ? 2 : 1 };
        }
        return warn;
    }
    /** 记录工具执行结果，识别“改同一文件不验证/空转”和“换汤不换药的连续同类报错” */
    recordOutcomes(uses, results) {
        let stopFinding = null;
        let warnFinding = null;
        for (let i = 0; i < uses.length; i++) {
            const u = uses[i];
            const res = results[i];
            if (!u || !res)
                continue;
            if (['Bash', 'PowerShell', 'LocalBash', 'LocalPowerShell'].includes(u.name) && !res.is_error && !u.input?.run_in_background) {
                this.editStreakByFile.clear();
                this.editWarned.clear();
                this.unverifiedEdits = 0;
                this.multiEditWarned = false;
            }
            if (['Edit', 'Write', 'LocalEdit', 'LocalWrite', 'NotebookEdit'].includes(u.name)) {
                this.unverifiedEdits++;
                if (this.unverifiedEdits >= 14)
                    stopFinding = { level: 'stop', reason: 'multi_file_thrash', name: u.name, times: this.unverifiedEdits };
                else if (this.unverifiedEdits >= 8 && !this.multiEditWarned) {
                    this.multiEditWarned = true;
                    warnFinding ??= { level: 'warn', reason: 'multi_file_thrash', name: u.name, times: this.unverifiedEdits };
                }
                const target = pathArg(u.input)?.replace(/\\/g, '/');
                if (target) {
                    const count = (this.editStreakByFile.get(target) ?? 0) + 1;
                    this.editStreakByFile.set(target, count);
                    if (count >= 8)
                        stopFinding = { level: 'stop', reason: 'file_thrash', name: u.name, target, times: count };
                    else if ((count === 5 || count === 7) && !this.editWarned.has(`${target}:${count}`)) {
                        this.editWarned.add(`${target}:${count}`);
                        warnFinding ??= { level: 'warn', reason: 'file_thrash', name: u.name, target, times: count };
                    }
                }
            }
            // 2026 Loop Engineering：连续纯读/搜索空转（不写笔记、不动手、不验证）导致上下文腐化，适时提醒收敛行动
            if (['Read', 'LocalRead', 'Grep', 'Glob', 'RepoMap', 'WebSearch', 'WebFetch'].includes(u.name)) {
                this.readOnlySpin++;
                if ((this.readOnlySpin === 12 || this.readOnlySpin === 18) && this.readSpinWarnedAt !== this.readOnlySpin) {
                    this.readSpinWarnedAt = this.readOnlySpin;
                    warnFinding ??= { level: 'warn', reason: 'read_spin', name: u.name, times: this.readOnlySpin };
                }
            }
            else {
                this.readOnlySpin = 0;
                this.readSpinWarnedAt = 0;
            }
            if (res.is_error) {
                const text = resultText(res.content)
                    .replace(/[A-Za-z]:\\[^\s'"]+|\/[\w./-]+/g, '<path>')
                    .replace(/\b\d+\b/g, '#')
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 120);
                this.errorStreak.push({ name: u.name, sig: text });
                if (this.errorStreak.length > 20)
                    this.errorStreak = this.errorStreak.slice(-20);
            }
            else {
                this.errorStreak = [];
            }
        }
        if (stopFinding)
            return stopFinding;
        const maxSame = (arr) => {
            const counts = new Map();
            let best = 0;
            for (const x of arr) {
                if (!x)
                    continue;
                const n = (counts.get(x) ?? 0) + 1;
                counts.set(x, n);
                if (n > best)
                    best = n;
            }
            return best;
        };
        if (this.errorStreak.length >= 6) {
            const tail = this.errorStreak.slice(-6);
            if (Math.max(maxSame(tail.map(x => x.name)), maxSame(tail.map(x => x.sig))) >= 4)
                return { level: 'stop', reason: 'error_spiral', name: tail.at(-1).name, times: this.errorStreak.length };
        }
        if (this.errorStreak.length === 4) {
            const tail = this.errorStreak;
            if (Math.max(maxSame(tail.map(x => x.name)), maxSame(tail.map(x => x.sig))) >= 3)
                warnFinding ??= { level: 'warn', reason: 'error_spiral', name: tail.at(-1).name, times: this.errorStreak.length };
        }
        return warnFinding;
    }
}
/** 末尾长度为 k 的片段连续重复了几次 */
function repeats(keys, k) {
    if (keys.length < k)
        return 0;
    const cycle = keys.slice(-k);
    let n = 0;
    for (let end = keys.length; end >= k; end -= k) {
        for (let i = 0; i < k; i++)
            if (keys[end - k + i] !== cycle[i])
                return n;
        n++;
    }
    return n;
}
export function loopReminder(v) {
    if (v.reason === 'file_thrash')
        return `<system-reminder>\nYou have modified ${v.target} ${v.times} times in a row without a passing shell verification or test run. Stop patching blindly: re-read the relevant section in full, verify the root cause, and change your approach before editing again (or ask the user if you are stuck).\n</system-reminder>`;
    if (v.reason === 'multi_file_thrash')
        return `<system-reminder>\nYou have made ${v.times} consecutive file edits across files without running a passing build/test/verification command. Pause editing and run the relevant check/test now to verify your changes before making more edits.\n</system-reminder>`;
    if (v.reason === 'read_spin')
        return `<system-reminder>\nYou have made ${v.times} consecutive read/search calls without taking action, recording findings in Notes, or running a check. Avoid analysis paralysis and context rot: synthesize what you have learned so far (record key facts in Notes if needed), then move directly to the next concrete step or report your answer.\n</system-reminder>`;
    if (v.reason === 'error_spiral')
        return `<system-reminder>\n${v.times} consecutive tool calls have failed with recurring errors (latest: ${v.name}). Stop retrying slight variations of the same failing action: inspect the root cause, check prerequisites/paths/arguments, pivot approach, or ask the user.\n</system-reminder>`;
    const what = v.cycle === 1 ? `the exact same ${v.name} call` : `the same sequence of ${v.cycle} tool calls`;
    const finalNote = v.escalation >= 2 ? ' One more identical repeat will halt this turn automatically.' : '';
    return `<system-reminder>\nYou have now made ${what} ${v.times} times in a row with identical arguments. Repeating it will not give a different result.${finalNote} Stop and change approach: re-read the latest results, check your assumptions, try a different tool or command, or ask the user if you are stuck.\n</system-reminder>`;
}
