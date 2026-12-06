// 2.6.16 痕迹台账：授权 AWD / 渗透 / 红队作业里，在目标上留下的每一处痕迹（投放的文件、写入的测试数据、新建的账号 / 配置 /
// 计划任务等）边做边登记，收尾时按主机列出清理清单。参考公众号文章「artex 二开 · 痕迹清理」案例四：清理完全依赖登记，
// 没登记就无从清。与 Notes 一样不单独存盘——由对话里的 Trace 调用按顺序重放得出，压缩时整份写进摘要 meta，之后接着重放。
// 安全姿态：这只是台账与人工清理清单；solo 不会自动改动远程靶机。clean / keep 只是登记处置结果，真正的删除由模型 / 人用别的工具做。
export const TRACE_KINDS = ['file', 'data', 'account', 'config', 'service', 'other'];
export const TRACE_STATUS = ['live', 'cleaned', 'kept', 'failed'];
const MAX_ITEMS = 240;
const HOST_CHARS = 120;
const LOC_CHARS = 400;
const TEXT_CHARS = 300;
export const VIEW_CHARS = 2000;
export const emptyTrace = () => ({ items: [] });
const clip = (s, n) => {
    const t = String(s ?? '').replace(/\s+\n/g, '\n').trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
};
export function idPrefix(callId) {
    const s = String(callId ?? '').replace(/[^A-Za-z0-9]/g, '');
    return (s.slice(-4) || Math.random().toString(36).slice(2, 6)).toLowerCase();
}
/**
 * 把一次 Trace 调用的操作作用到台账上（不改原对象）。
 * drop:   { action:'drop', host, loc, kind, purpose?, used? }   登记一处新痕迹（status=live）
 * clean:  { action:'clean', id, how? }                          标记已清理（真正的删除你用别的工具做了，这里只记结果）
 * keep:   { action:'keep', id, reason? }                        标记有意保留（如 webshell / 立足点，收尾时不清）
 * fail:   { action:'fail', id, reason? }                        清理失败 / 需人工处理
 * update: { action:'update', id, status?, loc?, purpose?, used?, note? }
 */
export function applyTraceOps(state, ops, callId) {
    let items = (state?.items ?? []).map(x => ({ ...x }));
    const added = [];
    const errors = [];
    const pre = idPrefix(callId);
    let k = 0;
    const findMatches = (op) => {
        const wantId = String(op.id ?? '').trim();
        let hits = wantId ? items.filter(x => x.id === wantId) : [];
        if (!hits.length && op.host && (op.loc !== undefined || op.location !== undefined)) {
            const wantHost = clip(op.host, HOST_CHARS).toLowerCase();
            const wantLoc = clip(op.loc ?? op.location, LOC_CHARS).toLowerCase();
            if (wantHost && wantLoc) {
                const byLoc = items.filter(x => x.host.toLowerCase() === wantHost && x.loc.toLowerCase() === wantLoc);
                const liveOnly = byLoc.filter(x => x.status === 'live');
                hits = liveOnly.length ? liveOnly : byLoc;
            }
        }
        if (!hits.length && wantId.includes('.') && op.host) {
            const suf = '.' + wantId.split('.').pop();
            const wantHost = clip(op.host, HOST_CHARS).toLowerCase();
            const cands = items.filter(x => x.host.toLowerCase() === wantHost && x.id.endsWith(suf));
            if (cands.length === 1)
                hits = cands;
        }
        return hits;
    };
    const mark = (op, status, noteKey) => {
        const hits = findMatches(op);
        if (!hits.length) {
            errors.push(`no trace item with id "${op.id}"`);
            return;
        }
        const note = clip(op[noteKey] ?? op.how ?? op.reason ?? op.note, TEXT_CHARS);
        for (const it of hits) {
            it.status = status;
            if (note)
                it.note = note;
        }
    };
    for (const op of Array.isArray(ops) ? ops : []) {
        const action = op?.action ?? (op?.id ? 'update' : 'drop');
        if (action === 'drop') {
            const host = clip(op.host, HOST_CHARS);
            const loc = clip(op.loc ?? op.location, LOC_CHARS);
            const kind = TRACE_KINDS.includes(op.kind) ? op.kind : 'other';
            if (!host || !loc) {
                errors.push('drop needs host and loc (where on the target the artifact is)');
                continue;
            }
            let id = `${pre}.${++k}`;
            while (items.some(x => x.id === id))
                id = `${pre}.${++k}`;
            items.push({ id, host, loc, kind, status: 'live', used: Boolean(op.used), ...(op.purpose ? { purpose: clip(op.purpose, TEXT_CHARS) } : {}) });
            added.push(id);
        }
        else if (action === 'clean')
            mark(op, 'cleaned', 'how');
        else if (action === 'keep')
            mark(op, 'kept', 'reason');
        else if (action === 'fail')
            mark(op, 'failed', 'reason');
        else if (action === 'update') {
            const hits = findMatches(op);
            if (!hits.length) {
                errors.push(`no trace item with id "${op.id}"`);
                continue;
            }
            if (op.status !== undefined && !TRACE_STATUS.includes(op.status)) {
                errors.push(`status must be ${TRACE_STATUS.join(' | ')}`);
                continue;
            }
            for (const it of hits) {
                if (op.status !== undefined)
                    it.status = op.status;
                if (op.loc !== undefined || op.location !== undefined)
                    it.loc = clip(op.loc ?? op.location, LOC_CHARS);
                if (op.kind !== undefined && TRACE_KINDS.includes(op.kind))
                    it.kind = op.kind;
                if (op.purpose !== undefined)
                    it.purpose = clip(op.purpose, TEXT_CHARS) || undefined;
                if (op.used !== undefined)
                    it.used = Boolean(op.used);
                if (op.note !== undefined)
                    it.note = clip(op.note, TEXT_CHARS) || undefined;
            }
        }
        else
            errors.push(`unknown action "${action}" (use drop / clean / keep / fail / update)`);
    }
    // 硬上限兜底：先丢最早的已清理 / 保留项（它们已经有结论），live 项尽量留着
    while (items.length > MAX_ITEMS) {
        const i = items.findIndex(x => x.status === 'cleaned' || x.status === 'kept');
        items.splice(i >= 0 ? i : 0, 1);
    }
    return { state: { items }, added, errors };
}
/** 在给定初始台账上按顺序应用 messages[start..] 里已完成且未报错的 Trace 调用 */
export function replayTraceCalls(initial, messages, { start = 0, skip, onTouch } = {}) {
    let state = { items: (initial?.items ?? []).map(x => ({ ...x })) };
    const done = new Set();
    const failed = new Set();
    for (let i = start; i < messages.length; i++)
        if (messages[i]?.role === 'user' && Array.isArray(messages[i].content))
            for (const b of messages[i].content)
                if (b?.type === 'tool_result') {
                    done.add(b.tool_use_id);
                    if (b.is_error)
                        failed.add(b.tool_use_id);
                }
    for (let i = start; i < messages.length; i++) {
        const m = messages[i];
        if (m?.role !== 'assistant' || !Array.isArray(m.content))
            continue;
        for (const b of m.content) {
            if (b?.type === 'tool_use' && b.name === 'Trace' && b.id !== skip && done.has(b.id) && !failed.has(b.id)) {
                const beforeById = onTouch ? new Map(state.items.map(x => [x.id, JSON.stringify(x)])) : null;
                state = applyTraceOps(state, b.input?.ops, b.id).state;
                if (beforeById) {
                    const ts = Number(m.ts) || (i + 1);
                    for (const x of state.items) {
                        if (beforeById.has(x.id) && beforeById.get(x.id) !== JSON.stringify(x))
                            onTouch(x.id, ts);
                    }
                }
            }
        }
    }
    return state;
}
/** 从对话重放出当前台账：从最近一条压缩摘要里存的台账开始，按顺序应用之后每次成功的 Trace 调用。skip：不算正在执行的那次。 */
export function traceFromMessages(messages, skip) {
    let start = 0;
    let state = emptyTrace();
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].kind === 'summary') {
            state = messages[i].meta?.compact?.trace ?? emptyTrace();
            start = i + 1;
            break;
        }
    }
    return replayTraceCalls(state, messages, { start, skip });
}
/** 还没处理的痕迹（status=live）：收尾提醒用 */
export function liveTraces(state) {
    return (state?.items ?? []).filter(x => x.status === 'live');
}
/** 收尾前还有未处理痕迹时的提醒文字（放进 system-reminder） */
export function traceCleanupReminder(live) {
    const show = live.slice(0, 12);
    const list = show.map(x => `- [${x.id}] ${x.host} ${x.loc}${x.purpose ? ` — ${x.purpose}` : ''}${x.by ? ` (by ${x.by})` : ''}${x.used === false ? ' (not used yet)' : ''}`).join('\n');
    const more = live.length > show.length ? `\n… (+${live.length - show.length} more)` : '';
    return `Before you finish: you registered ${live.length} artifact(s) on the target(s) in the Trace ledger that are still marked "live" (not yet cleaned or kept). For authorized red-team / AWD work, resolve each one before ending — actually remove it with your tools and mark it clean (say how), or keep it if it is an intentionally-retained foothold / evidence, or fail if it needs manual handling. solo never mutates a remote target on its own. Still live:\n${list}${more}\nIf cleanup is genuinely out of scope for this task, say so explicitly and leave them for the user.`;
}
const STATUS_LABEL = { live: '待清', cleaned: '已清', kept: '保留', failed: '清理失败' };
const KIND_LABEL = { file: '文件', data: '数据', account: '账号', config: '配置', service: '服务', other: '其他' };
/** 台账的文字版（给模型 / 人看）：按主机分组，先列待清 / 清理失败，再列保留 / 已清；顶上一行计数 */
export function renderTrace(state, maxChars = VIEW_CHARS) {
    const items = state?.items ?? [];
    if (!items.length)
        return '';
    const count = (s) => items.filter(x => x.status === s).length;
    const head = `痕迹台账：投放 ${items.length} · 待清 ${count('live')} · 已清 ${count('cleaned')} · 保留 ${count('kept')} · 清理失败 ${count('failed')}`;
    const byHost = new Map();
    for (const x of items) {
        if (!byHost.has(x.host))
            byHost.set(x.host, []);
        byHost.get(x.host).push(x);
    }
    const order = { live: 0, failed: 1, kept: 2, cleaned: 3 };
    const line = (x) => `  - [${x.id}] (${KIND_LABEL[x.kind] ?? x.kind}·${STATUS_LABEL[x.status] ?? x.status}${x.by ? `·${x.by}` : ''})${x.used ? '' : ' 未用完'} ${x.loc}${x.purpose ? ` — ${x.purpose}` : ''}${x.note ? ` 〔${x.note}〕` : ''}`;
    const blocks = [];
    for (const [host, arr] of byHost) {
        arr.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
        blocks.push(`主机 ${host}：\n${arr.map(line).join('\n')}`);
    }
    let out = `${head}\n\n${blocks.join('\n\n')}`;
    if (out.length > maxChars)
        out = `${out.slice(0, maxChars)}…`;
    return out;
}
