// 工作流在「本机模型 / 在线模型」两种方式下的运行说明（纯函数，不碰 DOM，便于测试）。
// 实际执行差异在主进程：本机时步骤带本地守则、并行分支逐个派发、本机子 Agent 一次跑一个；在线时按原样并行。

/** 能直接拿来运行的服务：有 Key（或本机服务不需要 Key）且配了模型 */
export function runnableProfiles(config) {
    return (config?.profiles ?? []).filter(p => (p.hasKey || p.authOptional) && p.model);
}
export function isLocalProfile(p) {
    if (!p)
        return false;
    if (p.integration === 'strata' || p.integration === 'basalt')
        return true;
    const url = String(p.baseURL ?? '').trim();
    return Boolean(p.authOptional && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(url));
}
/** 工作流的“分量”：步骤数、并行分支总数、审查最多轮数 */
export function workflowWeight(w) {
    const steps = Array.isArray(w?.steps) ? w.steps : [];
    let branches = 0, reviewRounds = 0;
    for (const s of steps) {
        if (s.kind === 'parallel')
            branches += Array.isArray(s.branches) ? s.branches.length : 0;
        if (s.kind === 'team')
            branches += Array.isArray(s.tasks) ? s.tasks.length : 0;
        if (s.kind === 'review')
            reviewRounds += Number.isInteger(s.maxRounds) ? s.maxRounds : 3;
    }
    return { steps: steps.length, branches, reviewRounds };
}
/** 本机运行时算“较重”：并行分支多、审查轮数多或步骤很多 */
export function heavyForLocal(w) {
    const { steps, branches, reviewRounds } = workflowWeight(w);
    return branches >= 3 || reviewRounds >= 5 || steps >= 10;
}
/** 主模型在本机时，'fast' 档子 Agent（探索者等）是否也留在本机 */
export function subagentsStayLocal(config) {
    return (config?.localSubagents ?? 'local') !== 'configured' || !String(config?.subagentModel ?? '').trim();
}
/** 运行对话框「模型」一行下面的说明 */
export function runModeHint(w, profile, config) {
    if (!profile)
        return '';
    const { steps, branches, reviewRounds } = workflowWeight(w);
    if (!isLocalProfile(profile)) {
        const isDs = profile.family === 'deepseek' || /deepseek/i.test(String(profile.model ?? ''));
        if (isDs)
            return branches
                ? `DeepSeek Harness 在线模式：${branches} 个并行/团队分支同步推进，主模型统筹 + Flash 并发提速并自动最大化 Prefix Cache 命中。`
                : 'DeepSeek Harness 在线模式：按工作流原样执行，自动保持对话前缀稳定以最大化 KV Cache 命中率。';
        return branches ? `在线模型：${branches} 个并行分支会同时执行（支持高并发子 Agent）。` : '在线模型：按工作流原样执行（支持自由并发子 Agent）。';
    }
    const parts = ['本机模型：每步按本地守则执行（少而准、一步一验），引擎没开会先自动拉起。'];
    if (branches)
        parts.push(subagentsStayLocal(config)
            ? `本地模型不开子 Agent：${branches} 个并行分支和子 Agent 步骤都由主模型自己逐个完成（本机一次只跑一个模型请求）。`
            : `探索类子 Agent 按设置跑在「${String(config.subagentModel).trim()}」上，可以并行（需要联网）。`);
    if (heavyForLocal(w))
        parts.push(`这个工作流较重（${steps} 步${branches ? ` · ${branches} 个并行分支` : ''}${reviewRounds ? ` · 审查最多 ${reviewRounds} 轮` : ''}），本机跑会比较久；改代码类任务可以试「本地模型稳步开发」。`);
    return parts.join('');
}
/** 默认选哪个服务：默认服务能用就用它，否则第一个能用的 */
export function defaultRunProfile(config) {
    const list = runnableProfiles(config);
    return list.find(p => p.name === config?.provider) ?? list[0];
}
/** 工作流库顶部的说明：有本机服务时告诉用户可以在运行时选 */
export function libraryModeNote(config) {
    const list = runnableProfiles(config);
    const local = list.filter(isLocalProfile);
    if (!local.length)
        return '';
    const online = list.filter(p => !isLocalProfile(p));
    const def = defaultRunProfile(config);
    const names = local.map(p => `「${p.name}」`).join('、');
    return online.length
        ? `运行时可以选模型：在线（默认${def && !isLocalProfile(def) ? `「${def.name}」` : `「${online[0].name}」`}）或本机${names}。本机下每步按本地守则执行，并行分支逐个跑；「本地模型稳步开发」专为本机设计。`
        : `当前只有本机模型${names}：每步按本地守则执行，并行分支逐个跑；「本地模型稳步开发」专为本机设计。`;
}
