// 2.6.65：首页草稿期选项暂存（切模型 / 思考力度 / 权限模式 / 联网 / 处理档位时不新建空会话、不丢失已写提示词与附件）

function profileByName(config, name) {
    return (config?.profiles ?? []).find(p => p.name === name) ?? null;
}

export function resolveHomeModelContext(homeOptions, config) {
    const opts = homeOptions && typeof homeOptions === 'object' ? homeOptions : {};
    const provider = opts.provider || config?.provider || '';
    const profile = profileByName(config, provider) ?? profileByName(config, config?.provider);
    const model = opts.model || profile?.model || '';
    return { provider, profile, model };
}

/**
 * 合并首页暂存选项，返回新对象（不原地修改输入）。
 * - 切换服务商且未显式指定 model 时，清除旧的 model 覆写以便采用新服务商默认模型；
 * - 切换服务商或模型后，若新目标未声明支持 Fast，则自动清除 priority 避免建会话时报错；
 * - 其余键值（effort / mode / web / serviceTier / showThinking）按最新选择覆盖。
 */
export function mergeHomeOptions(current, patch, config) {
    const prev = current && typeof current === 'object' ? { ...current } : {};
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = { ...prev };

    const switchingProvider = Object.hasOwn(p, 'provider') && typeof p.provider === 'string' && p.provider.trim();
    const switchingModel = Object.hasOwn(p, 'model') && typeof p.model === 'string' && p.model.trim();

    if (switchingProvider) {
        const nextProv = p.provider.trim();
        next.provider = nextProv;
        if (switchingModel)
            next.model = p.model.trim();
        else if (nextProv !== prev.provider)
            delete next.model;
    }
    else if (switchingModel) {
        next.model = p.model.trim();
    }

    if (Object.hasOwn(p, 'effort'))
        next.effort = p.effort ?? null;
    if (Object.hasOwn(p, 'mode') && typeof p.mode === 'string' && p.mode)
        next.mode = p.mode;
    if (Object.hasOwn(p, 'web'))
        next.web = Boolean(p.web);
    if (p.mcpPaused === true) next.mcpPaused = true;
    else if (p.mcpPaused === false) delete next.mcpPaused;
    if (Array.isArray(p.mcpExcluded)) {
        if (p.mcpExcluded.length) next.mcpExcluded = [...p.mcpExcluded];
        else delete next.mcpExcluded;
    }
    if (Object.hasOwn(p, 'showThinking'))
        next.showThinking = Boolean(p.showThinking);
    if (Object.hasOwn(p, 'serviceTier'))
        next.serviceTier = p.serviceTier === 'priority' ? 'priority' : 'default';

    if ((switchingProvider || switchingModel) && !Object.hasOwn(p, 'serviceTier') && next.serviceTier === 'priority') {
        const { profile } = resolveHomeModelContext(next, config);
        if (!profile?.serviceTierInfo?.fastSupported)
            next.serviceTier = 'default';
    }

    return next;
}

/**
 * 汇总首页（尚无活动会话时）输入框与各菜单应展示的有效选项快照。
 */
export function effectiveHomeOptions(homeOptions, config, prefs) {
    const opts = homeOptions && typeof homeOptions === 'object' ? homeOptions : {};
    const { provider, profile, model } = resolveHomeModelContext(opts, config);
    const effort = Object.hasOwn(opts, 'effort') ? opts.effort : (config?.effort ?? null);
    const mode = opts.mode ?? config?.permissionMode ?? prefs?.defaultMode ?? 'ask';
    const web = Object.hasOwn(opts, 'web') ? Boolean(opts.web) : Boolean(prefs?.web);
    const serviceTier = Object.hasOwn(opts, 'serviceTier') ? opts.serviceTier : (config?.serviceTier ?? 'default');
    const showThinking = Object.hasOwn(opts, 'showThinking') ? Boolean(opts.showThinking) : Boolean(config?.showThinking);
    return {
        provider,
        model,
        effort,
        mode,
        web,
        ...(opts.mcpPaused === true ? { mcpPaused: true } : {}),
        ...(opts.mcpExcluded?.length ? { mcpExcluded: [...opts.mcpExcluded] } : {}),
        serviceTier,
        serviceTierInfo: profile?.serviceTierInfo ?? null,
        showThinking,
    };
}

/** 提取需要下发给新建会话的选项补丁（空对象返回 null）。 */
export function pendingSessionOptions(homeOptions) {
    if (!homeOptions || typeof homeOptions !== 'object')
        return null;
    const out = {};
    for (const k of ['provider', 'model', 'effort', 'mode', 'web', 'serviceTier', 'showThinking']) {
        if (Object.hasOwn(homeOptions, k) && homeOptions[k] !== undefined)
            out[k] = homeOptions[k];
    }
    if (homeOptions.mcpPaused === true) out.mcpPaused = true;
    if (homeOptions.mcpExcluded?.length) out.mcpExcluded = [...homeOptions.mcpExcluded];
    return Object.keys(out).length ? out : null;
}
