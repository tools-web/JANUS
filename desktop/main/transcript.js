import { lineDiff } from '../../src/diff.js';
import { isUserTurn } from '../../src/agent.js';
import { summaryOf } from '../../src/context.js';
/** 系统附带的说明（撤销提示、计划模式等），不当作用户输入显示 */
export const NOTE = /^(\[(The user |The background sub-agent |The conversation was rolled back|Plan mode is on|Request interrupted|UserPromptSubmit hook\]|SessionStart hook\])|<system-reminder>|<task-notification>)/;
/** 2.6.58：清理原始二进制输出中的 NUL / 控制字符，防止 4000 个 \x00 在会话 JSON 里膨胀 6 倍成 24KB 转义串并污染界面 */
export function sanitizeControlText(text) {
    if (typeof text !== 'string' || !text)
        return text;
    if (!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text))
        return text;
    return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]{4,}/g, m => ` [binary:${m.length}B] `).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '·');
}
const DISPLAY_FLAG_RE = /\b[A-Za-z0-9_-]{2,20}\{[\x21-\x7e]{4,160}\}/g;
function safeSlice(s, n) {
    if (s.length <= n)
        return s;
    const end = s.charCodeAt(n - 1) >= 0xd800 && s.charCodeAt(n - 1) <= 0xdbff ? n - 1 : n;
    return s.slice(0, Math.max(0, end));
}
function trimTextKeepFlags(text, max) {
    const clean = sanitizeControlText(String(text ?? ''));
    if (clean.length <= max)
        return clean;
    const head = safeSlice(clean, max);
    const tail = clean.slice(head.length);
    const flags = [...new Set(tail.match(DISPLAY_FLAG_RE) ?? [])].filter(f => !head.includes(f)).slice(0, 6);
    const flagLine = flags.length ? `\n[保留候选: ${flags.join(' | ')}]` : '';
    return `${head}\n…${flagLine}`;
}
function slimInputObj(input, maxStr) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return input;
    const out = {};
    for (const [k, v] of Object.entries(input)) {
        if (typeof v === 'string' && v.length > maxStr)
            out[k] = `${safeSlice(sanitizeControlText(v), maxStr)}…（共 ${v.length} 字符）`;
        else if (typeof v === 'string')
            out[k] = sanitizeControlText(v);
        else
            out[k] = v;
    }
    return out;
}
export function previewOutput(content, max = 12_000) {
    const images = [];
    let text = '';
    if (typeof content === 'string')
        text = content;
    else if (Array.isArray(content)) {
        for (const c of content) {
            if (c?.type === 'text')
                text += (text ? '\n' : '') + c.text;
            else if (c?.type === 'image' && c.source?.data)
                images.push({ media_type: c.source.media_type, data: c.source.data });
        }
    }
    text = sanitizeControlText(text);
    return { output: text.length > max ? `${safeSlice(text, max)}\n… (共 ${text.length} 字符，已截断显示)` : text, images };
}
export function diffView(path, before, after, maxLines = 800) {
    const d = lineDiff(before.replace(/\r\n/g, '\n'), after.replace(/\r\n/g, '\n'));
    return { path, added: d.added, removed: d.removed, lines: d.lines.slice(0, maxLines), truncated: d.lines.length > maxLines || undefined };
}
/** 参数里的大字段截短，避免把整个文件内容塞进界面状态 */
export function trimInput(input) {
    if (!input || typeof input !== 'object')
        return input;
    const out = {};
    for (const [k, v] of Object.entries(input)) {
        out[k] = typeof v === 'string' && v.length > 4000 ? `${v.slice(0, 4000)}…（共 ${v.length} 字符）` : v;
    }
    return out;
}
/** 用户消息：文字、图片、附带的文件 */
export function userParts(m) {
    const texts = [];
    const images = [];
    const files = [];
    const notes = [];
    for (const b of m.content) {
        if (b.type === 'image')
            images.push({ media_type: b.source.media_type, data: b.source.data });
        if (b.type !== 'text')
            continue;
        const t = b.text;
        const f = t.match(/^<(file|directory) path="([^"]+)">/);
        if (f)
            files.push(f[2]);
        else if (/^\[Image: .+\]$/.test(t) || /^\[.+ is too large to attach/.test(t))
            continue;
        else if (NOTE.test(t))
            notes.push(t);
        else
            texts.push(t);
    }
    return { text: texts.join('\n\n'), images, files, notes };
}
const DENIED = /^(The user rejected|Plan mode is on|This call is blocked|Permission required)/;
function toolLabel(tools, name, input, cwd) {
    const t = tools.find(x => x.name === name);
    try {
        if (t?.label)
            return t.label(input ?? {}, cwd);
    }
    catch { }
    return String(input?.file_path ?? input?.command ?? input?.pattern ?? input?.url ?? input?.description ?? '');
}
export function buildItems(archived, messages, tools, cwd) {
    const items = [];
    const tools_ = new Map();
    let n = 0;
    const id = () => `h${n++}`;
    for (const m of [...archived, ...messages]) {
        if (m.role === 'user') {
            if (m.kind === 'summary') {
                const t = m.content[0]?.text ?? '';
                items.push({ kind: 'compacted', id: id(), summary: summaryOf(m) ?? t }); // 0.99.32：摘要里引用 </summary> 不再截断
                continue;
            }
            if (m.kind === 'interrupt') {
                items.push({ kind: 'notice', id: id(), level: 'warn', text: typeof m.summary === 'string' && m.summary ? m.summary : '已打断' });
                continue;
            }
            if (m.kind === 'task') {
                items.push({ kind: 'notice', id: id(), level: 'info', text: '后台任务的结果到了，JANUS 接着处理' });
                continue;
            }
            if (m.kind === 'goal') {
                const round = (m.content[0]?.text ?? '').match(/continuation (\d+) of (\d+)/);
                items.push({ kind: 'notice', id: id(), level: 'info', text: `目标还没达成，接着做${round ? `（第 ${round[1]}/${round[2]} 轮）` : ''}` });
                continue;
            }
            if (m.kind === 'continue') {
                items.push({ kind: 'notice', id: id(), level: 'info', text: '回复达到输出上限被截断，自动接着写' });
                continue;
            }
            if (m.kind === 'nudge') {
                items.push({ kind: 'notice', id: id(), level: 'info', text: '改了代码还没运行验证，已提醒 JANUS 收尾前先检查一下' });
                continue;
            }
            if (m.kind === 'hook') {
                const t = (m.content[0]?.text ?? '').replace(/^\[[^\]]*\]\n?/, '');
                items.push({ kind: 'notice', id: id(), level: 'info', text: `Stop hook 要求继续：${t.slice(0, 300)}` });
                continue;
            }
            if (!isUserTurn(m)) {
                for (const b of m.content) {
                    if (b.type !== 'tool_result')
                        continue;
                    const it = tools_.get(b.tool_use_id);
                    if (!it)
                        continue;
                    const { output, images } = previewOutput(b.content);
                    delete it.display;
                    it.output = output;
                    if (images.length)
                        it.images = images;
                    it.status = b.is_error ? (DENIED.test(output) ? 'denied' : 'error') : 'done';
                }
                continue;
            }
            const u = userParts(m);
            const step = m.meta?.step;
            items.push({ kind: 'user', id: id(), ts: m.ts, text: step ? step.display : m.meta?.display ?? u.text, images: u.images, files: u.files, notes: u.notes.length ? u.notes : undefined, step });
            continue;
        }
        // assistant
        let textItem;
        for (const b of m.content) {
            if (b.type === 'thinking' && b.thinking) {
                items.push({ kind: 'thinking', id: id(), text: b.thinking, done: true });
                textItem = undefined;
            }
            else if (b.type === 'text' && b.text) {
                if (textItem)
                    textItem.text += b.text;
                else {
                    textItem = { kind: 'assistant', id: id(), text: b.text };
                    items.push(textItem);
                }
            }
            else if (b.type === 'tool_use') {
                textItem = undefined;
                const input = b.input ?? {};
                const it = { kind: 'tool', id: b.id, name: b.name, label: toolLabel(tools, b.name, input, cwd), input: trimInput(input), status: 'error', display: '未完成' };
                if (b.name === 'Edit' && typeof input.old_string === 'string')
                    it.diff = diffView(String(input.file_path), input.old_string, String(input.new_string ?? ''));
                if (b.name === 'Write' && typeof input.content === 'string' && input.content.length < 200_000)
                    it.diff = diffView(String(input.file_path), '', input.content, 400);
                tools_.set(b.id, it);
                items.push(it);
            }
            else if (b.type === 'server_tool_use') {
                textItem = undefined;
                const it = { kind: 'tool', id: b.id, name: 'WebSearch', label: String(b.input?.query ?? ''), input: b.input, status: 'done', display: '联网搜索' };
                tools_.set(b.id, it);
                items.push(it);
            }
            else if (b.type === 'web_search_tool_result') {
                const it = tools_.get(b.tool_use_id);
                if (it && Array.isArray(b.content)) {
                    it.output = b.content.map((r) => `${r.title ?? ''}\n${r.url ?? ''}`).join('\n\n');
                    it.display = `${b.content.length} 个结果`;
                }
            }
        }
    }
    return items;
}
/** 保存用的精简版对话流：去掉图片数据、已完成工具的冗余流式 progress，并对已结束子 Agent 与历史老条目做保 Flag 瘦身（2.6.58） */
export function slimItems(items) {
    const list = Array.isArray(items) ? items : [];
    const recentFloor = Math.max(0, list.length - 300);
    const finishedParents = new Set();
    for (const it of list) {
        if (it?.kind === 'tool' && !it.parentId && it.id && it.status && it.status !== 'running')
            finishedParents.add(it.id);
    }
    return list.map((it, idx) => {
        if (!it || typeof it !== 'object')
            return it;
        const isOld = idx < recentFloor;
        if (it.kind === 'user') {
            const next = { ...it, images: [] };
            if (Array.isArray(next.notes) && next.notes.length) {
                const rawNotes = next.notes;
                const picked = rawNotes.length > 16
                    ? [...rawNotes.slice(0, 2), `…（已省略中间 ${rawNotes.length - 14} 条历史系统通知）…`, ...rawNotes.slice(-12)]
                    : rawNotes;
                next.notes = picked.map(n => trimTextKeepFlags(n, 1200));
            }
            return next;
        }
        if (it.kind === 'thinking') {
            if (isOld && typeof it.text === 'string' && it.text.length > 1200)
                return { ...it, text: trimTextKeepFlags(it.text, 1200) };
            return it;
        }
        if (it.kind === 'tool') {
            const t = { ...it, images: undefined };
            const done = Boolean(t.status && t.status !== 'running');
            const isFinishedChild = Boolean(t.parentId && finishedParents.has(t.parentId));
            // 已完成的工具已有最终 output，流式 progress 完全冗余，直接移除
            if (done) {
                delete t.progress;
            }
            else if (typeof t.progress === 'string') {
                const cleanProg = sanitizeControlText(t.progress);
                t.progress = cleanProg.length > 4000 ? `…${cleanProg.slice(-4000)}` : cleanProg;
            }
            if (done && (isFinishedChild || isOld)) {
                if (typeof t.output === 'string')
                    t.output = trimTextKeepFlags(t.output, isFinishedChild ? 600 : 1200);
                if (t.input && typeof t.input === 'object')
                    t.input = slimInputObj(t.input, 300);
                if (t.diff && Array.isArray(t.diff.lines) && t.diff.lines.length > 0)
                    t.diff = { path: t.diff.path, added: t.diff.added, removed: t.diff.removed, lines: [], truncated: true };
            }
            else {
                if (typeof t.output === 'string')
                    t.output = trimTextKeepFlags(t.output, 4000);
                if (t.diff && Array.isArray(t.diff.lines) && t.diff.lines.length > 300)
                    t.diff = { ...t.diff, lines: t.diff.lines.slice(0, 300), truncated: true };
            }
            return t;
        }
        return it;
    });
}
