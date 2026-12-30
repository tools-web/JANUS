// 2026 Agent Harness Engineering：上下文预算与工具 Schema 开销审计器
// 内部实现说明
// 将上下文视为稀缺注意力预算而非无限缓存，量化静态提示、外置 MCP Schema 与对话历史占比并给出可执行的防 Context Rot 建议。

/** 估算文本 token 数（兼容中英混排） */
export function estimateTokens(text) {
    const s = String(text ?? '');
    if (!s)
        return 0;
    let cjk = 0;
    for (let i = 0; i < s.length; i++) {
        if (s.charCodeAt(i) > 0x2e80)
            cjk++;
    }
    return Math.round(cjk * 0.9 + (s.length - cjk) / 3.6);
}

/**
 * 审计当前配置/会话的上下文预算健康度（Harness Engineering）：
 * - 计算各外置 MCP 服务器的工具 Schema token 占用，定位「Schema 过载」罪魁祸首
 * - 计算静态底座 + 工具定义 + 对话历史占总窗口的比例与 Context Rot 风险等级（A/B/C/D）
 */
export function analyzeContextBudget({
    contextWindow = 128_000,
    systemPrompt = '',
    toolDefs = [],
    messagesTokens = 0,
    mcpServers = {},
    builtinMcpEnabledCount = 0,
    disabledSkillsCount = 0,
    totalSkillsCount = 0,
    foldSavedTokens = 0,
    dedupeSavedTokens = 0,
} = {}) {
    const win = Math.max(8_192, Number(contextWindow) || 128_000);
    const systemTokens = typeof systemPrompt === 'number' ? systemPrompt : estimateTokens(systemPrompt);

    let builtinToolTokens = 0;
    let mcpToolTokens = 0;
    const mcpByServer = new Map();

    for (const def of toolDefs || []) {
        const name = String(def?.name || '');
        const tok = estimateTokens(JSON.stringify({ name, description: def?.description || '', schema: def?.schema || def?.input_schema || {} }));
        if (name.startsWith('mcp__')) {
            mcpToolTokens += tok;
            const srv = name.split('__')[1] || 'unknown';
            const prev = mcpByServer.get(srv) || { server: srv, tools: 0, tokens: 0 };
            prev.tools++;
            prev.tokens += tok;
            mcpByServer.set(srv, prev);
        }
        else {
            builtinToolTokens += tok;
        }
    }

    const activeExternalMcps = Object.entries(mcpServers || {}).filter(([, c]) => c && !c.disabled && (c.command || c.url)).length;
    const totalSchemaTokens = builtinToolTokens + mcpToolTokens;
    const staticOverheadTokens = systemTokens + totalSchemaTokens;
    const usedTokens = staticOverheadTokens + Math.max(0, Number(messagesTokens) || 0);
    const usedPct = Math.min(100, Math.round((usedTokens / win) * 1000) / 10);
    const schemaPct = Math.min(100, Math.round((totalSchemaTokens / win) * 1000) / 10);
    const mcpOverheadList = [...mcpByServer.values()].sort((a, b) => b.tokens - a.tokens);

    const recommendations = [];
    if (usedPct >= 75) {
        recommendations.push({
            level: 'high',
            code: 'CONTEXT_ROT_HIGH',
            title: '上下文已超过 75%，极易发生 Context Rot',
            action: '立即运行 /prune 清理旧工具输出，或 /compact 压缩历史，长任务建议使用 /handoff 新会话接续。',
        });
    }
    else if (usedPct >= 55) {
        recommendations.push({
            level: 'medium',
            code: 'CONTEXT_ROT_WARN',
            title: '上下文占用超过 55%',
            action: '建议用 /prune 裁剪早期大块命令输出，并用 /progress 固化进度到 PROGRESS.md。',
        });
    }

    if (mcpToolTokens >= 8_000 || schemaPct >= 15) {
        const top = mcpOverheadList[0];
        recommendations.push({
            level: 'high',
            code: 'MCP_SCHEMA_OVERLOAD',
            title: `MCP 工具 Schema 占用过高（约 ${mcpToolTokens} tokens）`,
            action: top
                ? `最重服务为 ${top.server}（${top.tools} 个工具 / ~${top.tokens} tokens），建议在「设置 → MCP 插件」停用当前不用的外置 MCP。`
                : '建议按需启用 MCP 服务器，避免启动时全量加载过多外置工具定义。',
        });
    }
    else if (activeExternalMcps >= 6) {
        recommendations.push({
            level: 'medium',
            code: 'MANY_EXTERNAL_MCPS',
            title: `已同时启用 ${activeExternalMcps} 个外置 MCP 服务器`,
            action: '建议：保持活跃外置 MCP ≤ 5 个可显著提升工具选择准确率并降低注意力稀释。',
        });
    }

    const enabledSkills = Math.max(0, (Number(totalSkillsCount) || 0) - (Number(disabledSkillsCount) || 0));
    if (enabledSkills >= 35) {
        recommendations.push({
            level: 'info',
            code: 'MANY_SKILLS',
            title: `已启用 ${enabledSkills} 个 Skills`,
            action: '可在「设置 → Skills」关闭与当前主攻方向无关的技能，保持系统提示精炼。',
        });
    }

    if (!recommendations.length) {
        recommendations.push({
            level: 'ok',
            code: 'HEALTHY',
            title: '上下文注意力预算健康',
            action: '静态提示、MCP Schema 与活跃工具规模均处于高信噪比区间，适合长程复杂任务。',
        });
    }

    const hasHigh = recommendations.some(r => r.level === 'high');
    const hasMed = recommendations.some(r => r.level === 'medium');
    const grade = hasHigh ? (usedPct >= 85 ? 'D' : 'C') : hasMed ? 'B' : 'A';

    return {
        grade,
        contextWindow: win,
        systemTokens,
        builtinToolTokens,
        mcpToolTokens,
        totalSchemaTokens,
        staticOverheadTokens,
        messagesTokens: Math.max(0, Number(messagesTokens) || 0),
        usedTokens,
        usedPct,
        schemaPct,
        activeExternalMcps,
        builtinMcpEnabledCount,
        enabledSkills,
        mcpOverheadList,
        recommendations,
        foldSavedTokens: Math.max(0, Number(foldSavedTokens) || 0),
        dedupeSavedTokens: Math.max(0, Number(dedupeSavedTokens) || 0),
        standard: 'JANUS Context Budget & Harness Engineering Standard',
    };
}
