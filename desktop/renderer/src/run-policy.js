// @ts-check
/**
 * @typedef {{id: string, manual: boolean, noWeb: boolean, mcpPaused?:boolean, mcpExcluded?:string[]}} Choice
 * @typedef {{mode?: 'plan'|'ask', effort?: 'low'|'medium'|'high', web?: false, mcpPaused?:boolean, mcpExcluded?:string[]}} Patch
 * @typedef {{id:string, title:string, detail:string, icon:string, mode:'plan'|'ask', effort:'low'|'medium'|'high'}} Profile
 * @typedef {{waiting?:boolean, failed?:boolean, turnInterrupted?:boolean, workflow?:{result?:string, phase?:string}}} RunState
 * @typedef {{state:RunState, queue:unknown[], perms:unknown[], questions:unknown[], offline?:unknown, connecting?:boolean}} QueueView
 */
// A profile only changes documented session options. Never replay a provider,
// paid tier, file path, tool grant or a permissive mode from renderer storage.
/** @type {readonly Profile[]} */
export const RUN_PROFILES = [
    { id: 'read', icon: 'book', title: '快速查阅', detail: '梳理资料，回答具体问题', mode: 'plan', effort: 'low' },
    { id: 'review', icon: 'map', title: '深度规划', detail: '比较方案，拆分步骤与风险', mode: 'plan', effort: 'high' },
    { id: 'pair', icon: 'edit', title: '协作执行', detail: '按询问权限模式推进修改', mode: 'ask', effort: 'medium' },
];
export const EFFORT_LABELS = { low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', ultra: 'Ultra' };

/** @param {unknown} value @returns {Choice|null} */
export function readFavorite(value) {
    if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string' ||
        !RUN_PROFILES.some(p => p.id === value.id) ||
        !('manual' in value) || typeof value.manual !== 'boolean' ||
        !('noWeb' in value) || typeof value.noWeb !== 'boolean') return null;
    return { id: value.id, manual: value.manual, noWeb: value.noWeb,
        ...('mcpPaused' in value && value.mcpPaused === true ? { mcpPaused: true } : {}) };
}

/**
 * @param {{mode?:string, effort?:string|null, web?:boolean, mcpPaused?:boolean, mcpExcluded?:string[]}} options
 * @param {Choice} choice
 * @returns {Patch}
 */
export function sessionPatch(options, choice) {
    const profile = RUN_PROFILES.find(p => p.id === choice.id);
    /** @type {Patch} */
    const patch = {};
    if (profile && options.mode !== profile.mode) patch.mode = profile.mode;
    if (profile && options.effort !== profile.effort) patch.effort = profile.effort;
    if (choice.noWeb && options.web) patch.web = false;
    if (typeof choice.mcpPaused === 'boolean' && choice.mcpPaused !== !!options.mcpPaused)
        patch.mcpPaused = choice.mcpPaused;
    if (choice.mcpExcluded) {
        const keys = [...new Set(choice.mcpExcluded)].sort();
        if (JSON.stringify(keys) !== JSON.stringify([...(options.mcpExcluded ?? [])].sort()))
            patch.mcpExcluded = keys;
    }
    return patch;
}

// Treat the busy → idle edge as the sole automatic dequeue point. A stale
// failed workflow must not suppress an unrelated successful chat turn.
/**
 * @param {QueueView} view
 * @param {boolean} wasWorkflow
 * @param {boolean} manual
 * @param {boolean} paused
 * @returns {'empty'|'pause'|'hold'|'send'}
 */
export function queueTransition(view, wasWorkflow, manual, paused) {
    if (!view.queue.length) return 'empty';
    const { state, questions, perms, offline, connecting } = view;
    const wf = state.workflow;
    const completed = wf?.result === 'done' || wf?.phase === 'succeeded';
    if (paused || offline || connecting || state.failed || state.turnInterrupted ||
        wf?.result === 'paused' || (wasWorkflow && !completed) || questions.length || perms.length || state.waiting)
        return 'pause';
    return manual ? 'hold' : 'send';
}
