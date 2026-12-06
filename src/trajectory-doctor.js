/**
 * Solo Desktop 确定性会话轨迹与 KV 前缀缓存效率诊断引擎（Trajectory & KV-Cache Doctor）
 *
 * 零模型推理开销、毫秒级扫描会话历史（messages + archived + usage），量化评估：
 *   1. KV 前缀缓存复用率（Cache Hit Rate）：识别频繁换模或前缀抖动导致的缓存击穿；
 *   2. 上下文膨胀源（Context Rot）：统计仍在活跃上下文中的超大工具回执（可一键无损裁剪释放的 Token 数）；
 *   3. 重复全量读文件反模式（Duplicate Full Reads）：识别未带 offset/limit 反复通读同一文件的行为；
 *   4. 工具报错死循环（Error Retry Loops）与改后未跑检风险（Unverified Code Edits）。
 */

const EDIT_TOOLS = new Set(['Edit', 'Write', 'LocalEdit', 'LocalWrite']);
const READ_TOOLS = new Set(['Read', 'LocalRead']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'LocalBash', 'LocalPowerShell']);
const VERIFY_CMD_RE = /\b(?:test|pytest|vitest|jest|mocha|cargo\s+(?:test|check)|go\s+test|npm\s+test|pnpm\s+test|node\s+--test|tsc\b|biome\b|oxlint\b|ruff\b|semgrep\b|typos\b|eslint\b|flake8\b|mypy\b)\b/i;
const BLOATED_RESULT_CHARS = 12_000;

function extractTextLen(content) {
    if (typeof content === 'string') return content.length;
    if (!Array.isArray(content)) return 0;
    let total = 0;
    for (const b of content) {
        if (typeof b?.text === 'string') total += b.text.length;
        else if (typeof b?.content === 'string') total += b.content.length;
    }
    return total;
}

function isResultError(block) {
    if (block?.is_error) return true;
    const raw = typeof block?.content === 'string'
        ? block.content
        : Array.isArray(block?.content)
            ? block.content.map(x => x?.text || '').join('\n')
            : '';
    return /^(?:Error:|Command failed|Exit code [1-9]\d*|\[error\])/i.test(raw.trim());
}

export function analyzeSessionTrajectory({
    id = '',
    title = '',
    model = '',
    messages = [],
    archived = [],
    usage = {},
    contextWindow = 128_000,
} = {}) {
    const allMessages = [...(Array.isArray(archived) ? archived : []), ...(Array.isArray(messages) ? messages : [])];
    const activeMessages = Array.isArray(messages) ? messages : [];

    const inRaw = Number(usage?.input) || 0;
    const cacheRead = Number(usage?.cacheRead) || 0;
    const cacheWrite = Number(usage?.cacheWrite) || 0;
    const outTokens = Number(usage?.output) || 0;
    const totalInput = inRaw + cacheRead + cacheWrite;
    const cacheHitRatePct = totalInput > 0 ? Math.round((cacheRead / totalInput) * 100) : null;

    let userTurns = 0;
    let toolCallsTotal = 0;
    let toolErrorsTotal = 0;
    const byTool = {};
    const toolUseById = new Map();
    const fullReadCounts = new Map();

    // 追踪连续报错与未验证修改
    let prevFailedTool = '';
    let streak = 0;
    let retryLoops = 0;
    const editedSinceVerify = new Set();

    for (const m of allMessages) {
        if (m?.role === 'user' && !m?.kind) {
            const hasUserText = Array.isArray(m.content)
                ? m.content.some(b => b?.type === 'text')
                : typeof m?.content === 'string';
            if (hasUserText) userTurns++;
        }
        if (!Array.isArray(m?.content)) continue;

        for (const b of m.content) {
            if (b?.type === 'tool_use') {
                const name = String(b.name || 'unknown');
                toolCallsTotal++;
                byTool[name] = (byTool[name] || 0) + 1;
                if (b.id) toolUseById.set(b.id, { name, input: b.input || {} });

                if (READ_TOOLS.has(name)) {
                    const fp = String(b.input?.file_path || b.input?.path || '').trim();
                    const hasRange = b.input?.offset != null || b.input?.limit != null || b.input?.pages != null;
                    if (fp && !hasRange) {
                        fullReadCounts.set(fp, (fullReadCounts.get(fp) || 0) + 1);
                    }
                } else if (EDIT_TOOLS.has(name)) {
                    const fp = String(b.input?.file_path || b.input?.path || '').trim();
                    if (fp && !/\.(?:md|txt|json|ya?ml)$/i.test(fp)) {
                        editedSinceVerify.add(fp);
                    }
                } else if (SHELL_TOOLS.has(name)) {
                    const cmd = String(b.input?.command || '');
                    if (VERIFY_CMD_RE.test(cmd)) {
                        editedSinceVerify.clear();
                    }
                } else if (name === 'Task') {
                    const sub = String(b.input?.subagent_type || b.input?.agent || '').toLowerCase();
                    if (sub === 'verifier' || sub === 'tester' || sub === 'reviewer') {
                        editedSinceVerify.clear();
                    }
                }
            } else if (b?.type === 'tool_result') {
                const origin = toolUseById.get(b.tool_use_id);
                const tName = origin?.name || 'unknown';
                if (isResultError(b)) {
                    toolErrorsTotal++;
                    if (prevFailedTool === tName) {
                        streak++;
                        if (streak === 2) retryLoops++;
                    } else {
                        prevFailedTool = tName;
                        streak = 1;
                    }
                } else {
                    prevFailedTool = '';
                    streak = 0;
                }
            }
        }
    }

    // 检查活跃 messages（排除最近 4 条消息以保护当前轮工作记忆）中可无损裁剪的大体积工具结果
    let bloatedCount = 0;
    let prunableChars = 0;
    let activeChars = 0;
    const cutoff = Math.max(0, activeMessages.length - 4);
    activeMessages.forEach((m, idx) => {
        if (typeof m?.content === 'string') {
            activeChars += m.content.length;
            return;
        }
        if (!Array.isArray(m?.content)) return;
        for (const b of m.content) {
            const len = extractTextLen(b?.content ?? b?.text ?? '');
            activeChars += len;
            if (idx < cutoff && b?.type === 'tool_result' && len >= BLOATED_RESULT_CHARS) {
                bloatedCount++;
                prunableChars += (len - 800);
            }
        }
    });

    const activeTokensEst = Math.round(activeChars / 3.6);
    const prunableTokensEst = Math.round(prunableChars / 3.6);
    const duplicateReads = [...fullReadCounts.entries()]
        .filter(([, count]) => count >= 2)
        .sort((a, b) => b[1] - a[1])
        .map(([file, count]) => ({ file, count }));

    const unverifiedEdits = [...editedSinceVerify];
    const errorRatePct = toolCallsTotal > 0 ? Math.round((toolErrorsTotal / toolCallsTotal) * 100) : 0;

    // 综合健康评分（100 分制）
    let score = 100;
    if (prunableTokensEst >= 8000) score -= 22;
    else if (prunableTokensEst >= 3000) score -= 12;
    if (duplicateReads.length >= 3) score -= 16;
    else if (duplicateReads.length >= 1) score -= 8;
    if (retryLoops >= 2) score -= 18;
    else if (retryLoops === 1) score -= 9;
    if (cacheHitRatePct !== null && totalInput >= 20_000 && userTurns >= 3) {
        if (cacheHitRatePct < 25) score -= 18;
        else if (cacheHitRatePct < 45) score -= 8;
    }
    if (unverifiedEdits.length > 0) score -= 10;
    score = Math.max(20, Math.min(100, score));
    const grade = score >= 88 ? 'A' : score >= 72 ? 'B' : score >= 55 ? 'C' : 'D';

    const prescriptions = [];
    if (bloatedCount > 0 && prunableTokensEst >= 1500) {
        prescriptions.push({
            level: prunableTokensEst >= 8000 ? 'high' : 'medium',
            code: 'PRUNE_TOOL_RESULTS',
            title: `活跃上下文含 ${bloatedCount} 条早期超大工具输出`,
            action: `可一键裁剪早期冗余输出，预计释放约 ${prunableTokensEst.toLocaleString()} tokens 且保留最近推理现场。`,
        });
    }
    if (duplicateReads.length > 0) {
        const sample = duplicateReads.slice(0, 3).map(d => `${d.file.split(/[\\/]/).pop()}(×${d.count})`).join('、');
        prescriptions.push({
            level: duplicateReads.length >= 3 ? 'medium' : 'low',
            code: 'DUPLICATE_FULL_READS',
            title: `检测到 ${duplicateReads.length} 个文件被重复全量通读`,
            action: `${sample} 多次未设 offset/limit 全量读取；建议优先用 RepoMap / Grep 定位行号后再分段读取。`,
        });
    }
    if (cacheHitRatePct !== null && totalInput >= 20_000 && userTurns >= 3 && cacheHitRatePct < 40) {
        prescriptions.push({
            level: cacheHitRatePct < 20 ? 'high' : 'medium',
            code: 'LOW_KV_CACHE_HIT',
            title: `KV 前缀缓存命中率偏低（${cacheHitRatePct}%）`,
            action: '同一任务中途频繁切换服务商/模型或改动全局系统提示词会击穿前缀缓存，稳定单模型连续执行可省约 80%~90% 输入成本与首字等待。',
        });
    }
    if (retryLoops > 0) {
        prescriptions.push({
            level: retryLoops >= 2 ? 'high' : 'medium',
            code: 'ERROR_RETRY_LOOP',
            title: `出现 ${retryLoops} 次连续工具报错重试环`,
            action: '同一工具连续失败时建议用 /compact 或切换思路（如用 RepoMap(stacktrace=...) 先精确定位根因），避免盲目撞墙。',
        });
    }
    if (unverifiedEdits.length > 0) {
        prescriptions.push({
            level: 'medium',
            code: 'UNVERIFIED_EDITS',
            title: `${unverifiedEdits.length} 个代码文件修改后尚未见到测试/门禁验证`,
            action: `涉及 ${unverifiedEdits.slice(0, 3).map(f => f.split(/[\\/]/).pop()).join('、')}，收尾前建议运行单测或静态检查验证闭环。`,
        });
    }
    if (!prescriptions.length) {
        prescriptions.push({
            level: 'ok',
            code: 'TRAJECTORY_HEALTHY',
            title: '当前会话轨迹与缓存复用健康',
            action: '未发现冗余通读、未裁剪超大输出或死循环重试，上下文信噪比优良。',
        });
    }

    return {
        id,
        title: title || '当前会话',
        model,
        score,
        grade,
        userTurns,
        activeTokensEst,
        contextWindow,
        activeWindowPct: contextWindow > 0 ? Number(((activeTokensEst / contextWindow) * 100).toFixed(1)) : 0,
        kvCache: {
            totalInputTokens: totalInput,
            cacheReadTokens: cacheRead,
            cacheWriteTokens: cacheWrite,
            outputTokens: outTokens,
            hitRatePct: cacheHitRatePct,
        },
        tools: {
            totalCalls: toolCallsTotal,
            totalErrors: toolErrorsTotal,
            errorRatePct,
            retryLoops,
            bloatedCount,
            prunableTokensEst,
            duplicateReads,
            unverifiedEdits,
            topTools: Object.entries(byTool)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 6)
                .map(([name, count]) => ({ name, count })),
        },
        prescriptions,
    };
}
