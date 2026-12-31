/**
 * 2.7.0：交互式子 Agent 直接对话与需求细化（主 Agent 派发 → 用户与子 Agent 直接多轮细化 → 同步回主 Agent）。
 * 纯数据与文本拼装 helpers，零外部依赖，便于单测与跨前后端复用。
 */

export const MAX_CHAT_LOG_LIVE = 240;
export const MAX_CHAT_LOG_PERSISTED = 60;
export const MAX_CHAT_TEXT_LIVE = 24_000;
export const MAX_CHAT_TEXT_PERSISTED = 8_000;
export const MAX_REFINEMENTS_STORED = 24;

export const INTERACTIVE_REFINE_INSTRUCTION = `[Interactive refinement mode enabled]
The main agent delegated this subtask so the user can directly chat with you to refine the requirements before heavy execution.
1. Quickly inspect only essential context (read-only) if needed; do NOT edit/write files or run destructive/mutating commands yet.
2. Restate your understanding of the delegated goal, list concrete scope/design options or open ambiguities, and ask 2-5 concise clarifying questions in the user's language.
3. End your reply clearly inviting the user to confirm or refine the requirements here in your sub-agent chat.`;

function clipText(val, max) {
    const s = typeof val === 'string' ? val : String(val ?? '');
    if (!max || s.length <= max) return s;
    const head = Math.max(64, Math.floor(max * 0.72));
    const tail = Math.max(32, max - head - 24);
    return `${s.slice(0, head)}\n…(已截断 ${s.length - head - tail} 字)…\n${s.slice(-tail)}`;
}

let seq = 0;
export function nextSubChatId(prefix = 'sc') {
    seq = (seq + 1) % 1_000_000;
    return `${prefix}_${Date.now().toString(36)}_${seq.toString(36)}`;
}

export function sanitizeChatEntry(item, maxChars = MAX_CHAT_TEXT_LIVE) {
    if (!item || typeof item !== 'object') return null;
    const kind = String(item.kind || '');
    if (!['delegate', 'user', 'assistant', 'thinking', 'tool', 'notice', 'sync'].includes(kind))
        return null;
    const out = {
        id: typeof item.id === 'string' && item.id ? item.id : nextSubChatId(kind.slice(0, 2)),
        kind,
        ts: Number.isFinite(item.ts) ? item.ts : Date.now(),
    };
    if (typeof item.text === 'string')
        out.text = clipText(item.text, maxChars);
    if (item.steered)
        out.steered = true;
    if (item.refineOnly)
        out.refineOnly = true;
    if (item.done !== undefined)
        out.done = Boolean(item.done);
    if (item.level)
        out.level = String(item.level);
    if (item.mode)
        out.mode = String(item.mode);
    if (kind === 'tool') {
        if (item.toolId) out.toolId = String(item.toolId);
        if (item.name) out.name = String(item.name);
        if (item.label !== undefined) out.label = clipText(String(item.label ?? ''), 400);
        if (item.status) out.status = String(item.status);
        if (item.display !== undefined) out.display = clipText(String(item.display ?? ''), 240);
        if (item.output !== undefined) out.output = clipText(String(item.output ?? ''), Math.min(maxChars, 4000));
        if (Number.isFinite(item.ms)) out.ms = Math.max(0, Math.round(item.ms));
    }
    return out;
}

export function normalizeSubagentChatLog(raw, { maxEntries = MAX_CHAT_LOG_PERSISTED, maxChars = MAX_CHAT_TEXT_PERSISTED } = {}) {
    if (!Array.isArray(raw) || !raw.length) return [];
    const list = [];
    for (const item of raw) {
        const clean = sanitizeChatEntry(item, maxChars);
        if (clean)
            list.push(clean);
    }
    if (list.length <= maxEntries) return list;
    // 尽量保留首条主 Agent 派发记录，方便重启后依然看得到最初分配的需求
    const firstDelegate = list[0]?.kind === 'delegate' ? list[0] : null;
    if (firstDelegate && maxEntries >= 2) return [firstDelegate, ...list.slice(-(maxEntries - 1))];
    return list.slice(-maxEntries);
}

export function appendSubChatEntry(entry, item, maxEntries = MAX_CHAT_LOG_LIVE) {
    entry.chatLog ??= [];
    const clean = sanitizeChatEntry(item, MAX_CHAT_TEXT_LIVE);
    if (!clean) return null;
    entry.chatLog.push(clean);
    if (entry.chatLog.length > maxEntries) {
        const keepFirst = entry.chatLog[0]?.kind === 'delegate' ? entry.chatLog[0] : null;
        const tail = entry.chatLog.slice(-(keepFirst ? maxEntries - 1 : maxEntries));
        entry.chatLog = keepFirst ? [keepFirst, ...tail] : tail;
    }
    return clean;
}

export function formatDirectUserSubagentPrompt(text, { refineOnly = false, isSteer = false } = {}) {
    const body = String(text ?? '').trim();
    const lines = [
        isSteer
            ? '[Direct message from the user while you are running. Treat the user\'s requirement refinements and instructions below as authoritative updates on top of the main agent\'s initial delegation, and adjust your plan immediately:]'
            : '[Direct follow-up message from the user in your sub-agent conversation. Treat the user\'s requirement refinements as authoritative clarifications/overrides on top of the main agent\'s initial delegation. Continue with your retained context and respond directly to the user in their language:]',
    ];
    if (refineOnly) {
        lines.push('[Stage: REQUIREMENT REFINEMENT ONLY — Do NOT modify/write files or run mutating/destructive commands in this turn. Analyze the request, update the concrete requirement spec / plan, ask only essential clarifying questions if anything remains ambiguous, and wait for the user to confirm execution.]');
    }
    lines.push('', body);
    return lines.join('\n');
}

export function recordUserRefinement(entry, text, { refineOnly = false, steered = false } = {}) {
    entry.userRefinements ??= [];
    const clean = clipText(String(text ?? '').trim().replace(/\s+/g, ' '), 600);
    if (clean) {
        entry.userRefinements.push({
            text: clean,
            ts: Date.now(),
            ...(refineOnly ? { refineOnly: true } : {}),
            ...(steered ? { steered: true } : {}),
        });
        if (entry.userRefinements.length > MAX_REFINEMENTS_STORED)
            entry.userRefinements = entry.userRefinements.slice(-MAX_REFINEMENTS_STORED);
    }
    entry.userTurns = (entry.userTurns ?? 0) + 1;
    entry.pendingSync = true;
}

export function buildSubagentCompletionRefinementNote(entry) {
    const turns = Number(entry?.userTurns ?? 0);
    if (turns <= 0) return '';
    const recent = (entry?.userRefinements ?? []).slice(-6);
    const bullets = recent.length
        ? `\nUser's key direct inputs:\n${recent.map((r, i) => `${i + 1}. ${r.text}${r.refineOnly ? ' (refinement discussion)' : ''}`).join('\n')}`
        : '';
    return `\n\n[User direct refinement note: the user directly chatted with this sub-agent (${turns} message${turns > 1 ? 's' : ''}) to refine the delegated requirements. Respect and preserve the user's refined direction reflected in this report instead of reverting to the original unrefined assumptions.${bullets}]`;
}

export function buildSubagentRefinementBrief(info) {
    const id = String(info?.id || 'unknown');
    const type = String(info?.type || 'agent');
    const desc = String(info?.description || '子任务').replace(/[\r\n]+/g, ' ').slice(0, 160);
    const status = String(info?.status || 'done');
    const initial = clipText(String(info?.initialPrompt || '').trim(), 1200);
    const refinements = Array.isArray(info?.userRefinements) ? info.userRefinements.slice(-12) : [];
    const report = clipText(String(info?.result || info?.report || '').trim(), 3600);
    const files = Array.isArray(info?.changedFiles) ? info.changedFiles.filter(Boolean).slice(0, 16) : [];
    const lines = [
        `<subagent-user-refinement agent_id="${id}" type="${type}" status="${status}" task="${desc.replace(/"/g, "'")}">`,
        `用户已直接与子 Agent「${desc}」（${type} · ${id}）对话并细化需求（共 ${Number(info?.userTurns ?? refinements.length)} 轮）。请以用户细化后的需求与子 Agent 最新结论为准，后续如需继续该子任务请使用 Task(resume="${id}")。`,
    ];
    if (initial)
        lines.push('', '### 初始分配需求', initial);
    if (refinements.length) {
        lines.push('', '### 用户细化要点');
        refinements.forEach((r, idx) => {
            const txt = typeof r === 'string' ? r : r?.text;
            if (!txt) return;
            const tag = r?.refineOnly ? ' [仅细化]' : r?.steered ? ' [运行中插话]' : '';
            lines.push(`${idx + 1}. ${txt}${tag}`);
        });
    }
    if (files.length)
        lines.push('', `### 涉及改动文件（${files.length}）`, files.map(f => `- ${f}`).join('\n'));
    if (report)
        lines.push('', '### 子 Agent 最新回复 / 结论', report);
    lines.push('</subagent-user-refinement>');
    return lines.join('\n');
}

/** 2.7.1：合并多个待同步子 Agent 的细化简报，供一键批量同步回主 Agent */
export function buildBatchSubagentRefinementBrief(list = []) {
    const valid = (Array.isArray(list) ? list : []).filter(x => x && x.brief);
    if (!valid.length) return '';
    if (valid.length === 1) return valid[0].brief;
    const header = [
        `<subagent-batch-refinement count="${valid.length}">`,
        `用户已完成与以下 ${valid.length} 个子 Agent 的直接对话与需求细化，请统筹吸纳全部细化结论（如需继续某个子任务请使用对应 agent_id 调用 Task resume）：`,
        ...valid.map((x, i) => `${i + 1}. 「${String(x.description || x.agentId).replace(/[\r\n]+/g, ' ').slice(0, 120)}」（${x.agentId}）`),
        '',
    ];
    return [...header, ...valid.map(x => x.brief), '</subagent-batch-refinement>'].join('\n\n');
}

/** 2.7.1：将单个子 Agent 对话记录导出为结构化 Markdown，便于留档、交接或需求评审 */
export function formatSubagentChatMarkdown(meta = {}, items = []) {
    const desc = String(meta?.description || meta?.id || '子 Agent').trim();
    const lines = [
        `# 子 Agent 需求细化记录 · ${desc}`,
        '',
        `- **agent_id**: \`${meta?.id || '-'}\``,
        `- **角色类型**: \`${meta?.type || 'agent'}\``,
        `- **状态**: \`${meta?.status || 'done'}\``,
        `- **用户细化轮次**: ${Number(meta?.userTurns ?? 0)}`,
    ];
    if (Array.isArray(meta?.changedFiles) && meta.changedFiles.length)
        lines.push(`- **改动文件**: ${meta.changedFiles.map(f => `\`${f}\``).join('、')}`);
    lines.push('');
    for (const it of Array.isArray(items) ? items : []) {
        if (!it || typeof it !== 'object') continue;
        if (it.kind === 'delegate') {
            lines.push('## 主 Agent 分配需求', '', String(it.text || '').trim(), '');
        }
        else if (it.kind === 'user') {
            const tags = [it.steered ? '运行中插话' : '', it.refineOnly ? '仅细化' : ''].filter(Boolean);
            lines.push(`### 你 → 子 Agent${tags.length ? `（${tags.join(' · ')}）` : ''}`, '', String(it.text || '').trim(), '');
        }
        else if (it.kind === 'assistant') {
            lines.push('### 子 Agent 回复', '', String(it.text || '').trim(), '');
        }
        else if (it.kind === 'tool') {
            const st = it.status === 'error' || it.status === 'denied' ? '✗' : it.status === 'running' ? '…' : '✓';
            lines.push(`> [${st}] \`${it.name || 'Tool'}\` ${String(it.label || '').replace(/\s+/g, ' ').slice(0, 140)}${it.display ? ` — ${it.display}` : ''}`, '');
        }
        else if (it.kind === 'sync') {
            lines.push(`---`, `*${it.text || '已同步给主 Agent'}*`, '');
        }
    }
    return lines.join('\n').trim() + '\n';
}

export function reconstructChatLog({ initialPrompt = '', report = '', messages = null, started = Date.now(), finished = Date.now() } = {}) {
    const out = [];
    if (Array.isArray(messages) && messages.length) {
        let sawFirstUser = false;
        const toolIndex = new Map();
        for (const m of messages) {
            const blocks = Array.isArray(m?.content) ? m.content : [];
            const ts = Number.isFinite(m?.ts) ? m.ts : started;
            if (m?.role === 'user') {
                const texts = [];
                for (const b of blocks) {
                    if (b?.type === 'tool_result' && b.tool_use_id) {
                        const row = toolIndex.get(b.tool_use_id);
                        if (row) {
                            row.status = b.is_error ? 'error' : 'done';
                            row.output = clipText(typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? ''), 4000);
                        }
                    }
                    else if (b?.type === 'text' && b.text) {
                        texts.push(b.text);
                    }
                }
                const joined = texts.join('\n').trim();
                if (joined) {
                    if (!sawFirstUser) {
                        sawFirstUser = true;
                        out.push(sanitizeChatEntry({ kind: 'delegate', text: initialPrompt || joined, ts }));
                    }
                    else if (!joined.startsWith('<system-reminder>')) {
                        const cleaned = joined.replace(/^\[Direct (?:message|follow-up message) from the user[^\]]*\]\s*(?:\[Stage:[^\]]*\]\s*)*/i, '').trim();
                        if (cleaned)
                            out.push(sanitizeChatEntry({ kind: 'user', text: cleaned, ts }));
                    }
                }
            }
            else if (m?.role === 'assistant') {
                for (const b of blocks) {
                    if (b?.type === 'thinking' && b.thinking)
                        out.push(sanitizeChatEntry({ kind: 'thinking', text: b.thinking, done: true, ts }));
                    else if (b?.type === 'text' && b.text)
                        out.push(sanitizeChatEntry({ kind: 'assistant', text: b.text, done: true, ts }));
                    else if (b?.type === 'tool_use' && b.id) {
                        const t = sanitizeChatEntry({
                            kind: 'tool',
                            toolId: b.id,
                            name: b.name || 'Tool',
                            label: summarizeToolInput(b.input),
                            status: 'done',
                            ts,
                        });
                        if (t) {
                            toolIndex.set(b.id, t);
                            out.push(t);
                        }
                    }
                }
            }
        }
        return normalizeSubagentChatLog(out.filter(Boolean), { maxEntries: MAX_CHAT_LOG_LIVE, maxChars: MAX_CHAT_TEXT_LIVE });
    }
    if (initialPrompt)
        out.push(sanitizeChatEntry({ kind: 'delegate', text: initialPrompt, ts: started }));
    if (report)
        out.push(sanitizeChatEntry({ kind: 'assistant', text: report, done: true, ts: finished }));
    return out.filter(Boolean);
}

function summarizeToolInput(input) {
    if (!input || typeof input !== 'object') return '';
    for (const k of ['file_path', 'path', 'command', 'pattern', 'query', 'url', 'description']) {
        if (typeof input[k] === 'string' && input[k].trim()) return input[k].trim().slice(0, 160);
    }
    return '';
}

export function fromHistoricalTask(ref, fallback) {
    if (!fallback || typeof fallback !== 'object') return null;
    return {
        id: String(fallback.agentId || ref || fallback.callId || 'subagent'),
        callId: String(fallback.callId || ref || ''),
        type: String(fallback.agentType || 'explore'),
        description: String(fallback.description || '子 Agent'),
        initialPrompt: String(fallback.prompt ?? ''), report: String(fallback.output ?? ''),
        status: fallback.status === 'error' ? 'failed' : (fallback.status || 'done'),
        started: fallback.ts ?? Date.now(), finished: fallback.status === 'running' ? null : fallback.ts ?? Date.now(),
        background: fallback.background, interactiveRefine: fallback.interactiveRefine,
        userTurns: fallback.userTurns, pendingSync: fallback.pendingSync, historicalOnly: true,
    };
}

export function subagentMeta(src, live = true) {
    const callIds = [...new Set([...(src.callIds ?? []), src.callId].filter(Boolean))];
    const log = Array.isArray(src.chatLog) ? src.chatLog : [];
    const lastAssistant = log.findLast(x => x.kind === 'assistant' && x.text);
    const previewSource = lastAssistant?.text || src.result || src.report || src.error || '';
    return {
        id: src.id,
        callId: src.callId || callIds[0] || '',
        callIds,
        type: src.type || 'agent',
        description: src.description || '子 Agent',
        initialPrompt: String(src.initialPrompt ?? ''),
        status: src.status || 'done',
        background: Boolean(src.background),
        interactiveRefine: Boolean(src.interactiveRefine),
        liveStatus: live ? (src.liveStatus || null) : null,
        started: src.started ?? 0,
        finished: src.finished ?? null,
        userTurns: Number(src.userTurns ?? 0),
        pendingSync: Boolean(src.pendingSync),
        changedFiles: [...(src.salvagedFiles ?? src.changedFiles ?? [])].slice(0, 16),
        error: src.error || undefined,
        messageCount: log.length,
        lastPreview: String(previewSource).replace(/\s+/g, ' ').trim().slice(0, 140),
        live,
        ...(src.historicalOnly ? { historicalOnly: true } : {}),
    };
}
