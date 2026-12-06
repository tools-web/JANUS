export function currentRunTool(items) {
    for (let i=items.length-1; i>=0; --i) {
        const it=items[i];
        if (it.kind === 'user') break;
        if (it.kind === 'tool' && it.status === 'running' && !it.parentId) return it;
    }
    return null;
}
// Display-only per-turn telemetry. Never retain model text, tool arguments or outputs.
const MIN = 60_000;
const QUIET = 10 * MIN, LONG = 30 * MIN;
export function recordVisibleUpdate(v, ev, now = Date.now()) {
    if (!v?.state?.running || !Number.isFinite(v.started) || now < v.started) return;
    const item = ev.type === 'item' ? ev.item : v.byId?.get(ev.id);
    let kind;
    if (ev.type === 'delta' && typeof ev.delta === 'string' && ev.delta.length) {
        if (item?.kind === 'assistant' && ev.field === 'text') kind = '回复更新';
        if (item?.kind === 'thinking' && ev.field === 'text') kind = '思考记录更新';
        if (item?.kind === 'tool' && ev.field === 'progress') kind = '工具输出更新';
    } else if (ev.type === 'patch' && item?.kind === 'tool' && ev.patch?.status && ev.patch.status !== item.status) {
        kind = ev.patch.status === 'done' ? '工具完成' : '工具状态更新';
    } else if (ev.type === 'item' && item && !v.byId?.has(item.id)) {
        if (item.kind === 'tool') kind = '工具记录更新';
        if (item.kind === 'assistant' && item.text) kind = '回复更新';
        if (item.kind === 'thinking' && item.text) kind = '思考记录更新';
    }
    if (kind) v.lastVisibleUpdate = { started: v.started, at: now, kind };
}
export function runObservation(v, now = Date.now()) {
    if (!v?.state?.running || v.connecting || v.offline || v.perms?.length || v.questions?.length) return null;
    if (!Number.isFinite(v.started) || v.started <= 0 || !Number.isFinite(now) || now < v.started) return null;
    const total = now - v.started;
    const e = v.lastVisibleUpdate;
    const last = e?.started === v.started && e.at >= v.started && e.at <= now ? e : null;
    const quiet = now - (last?.at ?? v.started);
    if (quiet < QUIET && total < LONG) return null;
    const wf = v.state.workflow;
    const stopped = ['paused','interrupted','aborted','cancelled','canceled','stopped'];
    const hasStop = wf && !wf.active && [wf.phase,wf.status,wf.result].some(x => stopped.includes(String(x || '').toLowerCase()));
    const where = wf?.active ? '会话和工作流均在运行' : hasStop ? '会话仍在运行，工作流已停' : '会话仍在运行';
    const when = quiet < MIN ? '不到 1 分钟前' : Math.floor(quiet / MIN) + ' 分钟前';
    const activity = quiet >= QUIET
        ? '近 ' + Math.floor(quiet / MIN) + ' 分钟未见新输出' + (last ? '（上一条：' + last.kind + '）' : '')
        : '最近：' + last.kind + '（' + when + '）';
    return { text: where + ' · 已观察 ' + Math.floor(total / MIN) + ' 分钟 · ' + activity,
        detail: '计时自本窗口观察到本轮运行起；只统计可见回复、思考和工具记录，不表示某个项目已完成或程序已卡死。' };
}

