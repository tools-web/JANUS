// A profile only changes documented session options. Never replay a provider,
// paid tier, file path, tool grant or a permissive mode from renderer storage.
export const RUN_PROFILES = [
    { id: 'read', icon: 'book', title: '快速查阅', detail: '梳理资料，回答具体问题', mode: 'plan', effort: 'low' },
    { id: 'review', icon: 'map', title: '深度规划', detail: '比较方案，拆分步骤与风险', mode: 'plan', effort: 'high' },
    { id: 'pair', icon: 'edit', title: '协作执行', detail: '按询问权限模式推进修改', mode: 'ask', effort: 'medium' },
];
export const EFFORT_LABELS = { low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', ultra: 'Ultra' };

export function readFavorite(value) {
    if (!value || !RUN_PROFILES.some(p => p.id === value.id) ||
        typeof value.manual !== 'boolean' || typeof value.noWeb !== 'boolean') return null;
    return { id: value.id, manual: value.manual, noWeb: value.noWeb };
}

export function sessionPatch(options, choice) {
    const profile = RUN_PROFILES.find(p => p.id === choice.id);
    const patch = {};
    if (profile && options.mode !== profile.mode) patch.mode = profile.mode;
    if (profile && options.effort !== profile.effort) patch.effort = profile.effort;
    if (choice.noWeb && options.web) patch.web = false;
    return patch;
}

// Treat the busy → idle edge as the sole automatic dequeue point. A stale
// failed workflow must not suppress an unrelated successful chat turn.
export function queueTransition(view, wasWorkflow, manual, paused) {
    if (!view.queue.length) return 'empty';
    const { state, questions, perms, offline, connecting } = view;
    const wf = state.workflow;
    const completed = wf?.result === 'done' || wf?.phase === 'succeeded';
    if (paused || offline || connecting || state.failed || state.turnInterrupted ||
        (wasWorkflow && !completed) || questions.length || perms.length || state.waiting)
        return 'pause';
    return manual ? 'hold' : 'send';
}
