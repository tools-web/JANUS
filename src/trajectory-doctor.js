import { diagnosticList } from './diagnostic-list.js';
/**
 * Solo Desktop 确定性会话轨迹与 KV 前缀缓存效率诊断引擎（Trajectory & KV-Cache Doctor）
 *
 * 零模型推理开销、毫秒级扫描会话历史（messages + archived + usage），量化评估：
 *   1. KV 前缀缓存复用率（Cache Hit Rate）：识别频繁换模或前缀抖动导致的缓存击穿；
 *   2. 上下文膨胀源（Context Rot）：统计仍在活跃上下文中的超大工具回执（可一键无损裁剪释放的 Token 数）；
 *   3. 重复全量读文件反模式（Duplicate Full Reads）：识别未带 offset/limit 反复通读同一文件的行为；
 *   4. 工具报错死循环（Error Retry Loops）与改后未跑检风险（Unverified Code Edits）。
 */

import { classifyFlowTool } from './execution-flow.js';
import { isCodePath } from './harness.js';
import { SpecContractEngine } from './spec-oracle.js';

const READ_TOOLS = new Set(['Read', 'LocalRead']);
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
    if (block?.is_error || block?.isError || (Number.isInteger(block?.exitCode) && block.exitCode !== 0)) return true;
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
    team = null,
    toolScheduler = null,
    outputFold = null,
    flow = null,
    reflexion = null,
    toolSurface = null,
    spans = null,
    budget = null,
    episodicMemory = null,
    branchSearch = null,
    actionRisk = null,
    salience = null,
    specOracle = null,
    now = Date.now(),
} = {}) {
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
    const byTool = Object.create(null);
    const toolUseById = new Map();
    const fullReadCounts = new Map();

    // 追踪连续报错与未验证修改
    let prevFailedTool = '';
    let streak = 0;
    let retryLoops = 0;
    const editedSinceVerify = new Set();
    const evidence = new SpecContractEngine();
    let bloatedCount = 0, prunableChars = 0, activeChars = 0;
    const cutoff = activeMessages.length - 4;

    function started(b) {
        const name = String(b.name || 'unknown'), input = b.input || {};
        toolCallsTotal++;
        byTool[name] = (byTool[name] || 0) + 1;
        if (READ_TOOLS.has(name) && input.offset == null && input.limit == null && input.pages == null) {
            const file = String(input.file_path || input.path || '').trim();
            if (file) fullReadCounts.set(file, (fullReadCounts.get(file) || 0) + 1);
        }
        if (!b.id) return;
        const step = classifyFlowTool(name, input);
        const check = step.kind === 'shell_verify' && step.check;
        toolUseById.set(b.id, { name, file: step.isEdit && step.filePath, check,
            command: check && input.command, epoch: check && evidence.checkEpoch });
    }

    function finished(b) {
        const origin = toolUseById.get(b.tool_use_id);
        toolUseById.delete(b.tool_use_id);
        const failed = isResultError(b);
        if (failed) {
            toolErrorsTotal++;
            const name = origin?.name || 'unknown';
            streak = prevFailedTool === name ? streak + 1 : 1;
            if (streak === 2) retryLoops++;
            prevFailedTool = name;
        } else {
            prevFailedTool = '';
            streak = 0;
        }
        if (!origin || b.background || b.pending) return;
        if (origin.file && !failed) {
            evidence.invalidateRevision();
            if (isCodePath(origin.file)) editedSinceVerify.add(origin.file);
        } else if (origin.check) {
            const { command, check, epoch } = origin;
            const { stale } = evidence.recordOracleRun({ command, check, epoch, passed: !failed, now });
            if (!stale && evidence.checkGate === 'passed') editedSinceVerify.clear();
        }
    }

    // Replay history once. Only active results older than four messages are reclaimable.
    function visit(m, index) {
        const content = m?.content;
        if (m?.role === 'user' && !m.kind && (typeof content === 'string'
            || (Array.isArray(content) && content.some(b => b?.type === 'text')))) userTurns++;
        if (!Array.isArray(content)) {
            if (index >= 0 && typeof content === 'string') activeChars += content.length;
            return;
        }
        for (const b of content) {
            if (b?.type === 'tool_use') started(b);
            else if (b?.type === 'tool_result') finished(b);
            if (index < 0) continue;
            const len = extractTextLen(b?.content ?? b?.text ?? '');
            activeChars += len;
            if (index < cutoff && b?.type === 'tool_result' && len >= BLOATED_RESULT_CHARS) {
                bloatedCount++;
                prunableChars += len - 800;
            }
        }
    }
    if (Array.isArray(archived)) for (const m of archived) visit(m, -1);
    activeMessages.forEach(visit);
    for (const { file } of toolUseById.values()) if (file && isCodePath(file)) editedSinceVerify.add(file);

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

    const { items: prescriptions, add } = diagnosticList();
    if (bloatedCount > 0 && prunableTokensEst >= 1500) {
        add(prunableTokensEst >= 8000 ? 'high' : 'medium', 'PRUNE_TOOL_RESULTS',
            `活跃上下文含 ${bloatedCount} 条早期超大工具输出`,
            `可一键裁剪早期冗余输出，预计释放约 ${prunableTokensEst.toLocaleString()} tokens 且保留最近推理现场。`);
    }
    if (duplicateReads.length > 0) {
        const sample = duplicateReads.slice(0, 3).map(d => `${d.file.split(/[\\/]/).pop()}(×${d.count})`).join('、');
        add(duplicateReads.length >= 3 ? 'medium' : 'low', 'DUPLICATE_FULL_READS',
            `检测到 ${duplicateReads.length} 个文件被重复全量通读`,
            `${sample} 多次未设 offset/limit 全量读取；建议优先用 RepoMap / Grep 定位行号后再分段读取。`);
    }
    if (cacheHitRatePct !== null && totalInput >= 20_000 && userTurns >= 3 && cacheHitRatePct < 40) {
        add(cacheHitRatePct < 20 ? 'high' : 'medium', 'LOW_KV_CACHE_HIT',
            `KV 前缀缓存命中率偏低（${cacheHitRatePct}%）`,
            '同一任务中途频繁切换服务商/模型或改动全局系统提示词会击穿前缀缓存，稳定单模型连续执行可省约 80%~90% 输入成本与首字等待。');
    }
    if (retryLoops > 0) {
        add(retryLoops >= 2 ? 'high' : 'medium', 'ERROR_RETRY_LOOP',
            `出现 ${retryLoops} 次连续工具报错重试环`,
            '同一工具连续失败时建议用 /compact 或切换思路（如用 RepoMap(stacktrace=...) 先精确定位根因），避免盲目撞墙。');
    }
    if (unverifiedEdits.length > 0) {
        add('medium', 'UNVERIFIED_EDITS',
            `${unverifiedEdits.length} 个代码文件修改后尚未见到测试/门禁验证`,
            `涉及 ${unverifiedEdits.slice(0, 3).map(f => f.split(/[\\/]/).pop()).join('、')}，收尾前建议运行单测或静态检查验证闭环。`);
    }
    // 2.48.0：活跃协作团队写冲突 / 失败阻塞 / 孤儿锁诊断与慢工具瓶颈剖析
    if (team?.active) {
        const conflicts = team.dag?.fileConflicts || [];
        if (conflicts.length > 0) {
            add('high', 'TEAM_WRITE_CONFLICT',
                `协作团队存在 ${conflicts.length} 处同波次文件写冲突`,
                `冲突文件：${conflicts.slice(0, 3).map(c => `${c.file}（${c.taskIds.join('/')}）`).join('、')}；请为冲突任务补充 blocked_by 串行化或按安全子集分批派发。`);
        }
        if ((team.stats?.failed || 0) > 0) {
            add('medium', 'TEAM_FAILED_TASKS',
                `协作团队有 ${team.stats.failed} 项失败/阻塞任务待处理`,
                '可在协作团队工作台（Alt+T）一键重试，或点击「🔁 转入 Ralph 纠错」自动收敛修复。');
        }
        const staleLocks = (team.tasks || []).filter(t => t.status === 'in_progress' && (t.updatedAt || t.startedAt) && (now - (t.updatedAt || t.startedAt)) >= 20 * 60_000);
        if (staleLocks.length > 0) {
            add('medium', 'TEAM_STALE_LOCK',
                `检测到 ${staleLocks.length} 项超 20 分钟无心跳的孤儿进行中任务`,
                `任务 ${staleLocks.map(t => t.id).join('、')} 可能因异常中断未释放，可调用 AgentTeam(action="reap_stale") 自动回收。`);
        }
    }
    const slowHit = (toolScheduler?.slowTools || []).find(t => (t.avgMs || 0) >= 15_000 && (t.calls || 0) >= 1);
    if (slowHit) {
        add('low', 'SLOW_TOOL_BOTTLENECK',
            `工具 ${slowHit.name} 平均耗时偏高（${(slowHit.avgMs / 1000).toFixed(1)}s × ${slowHit.calls} 次）`,
            '耗时较长的构建/扫描命令建议使用 run_in_background 后台执行或缩小扫描目录范围。');
    }
    if (flow && typeof flow === 'object') {
        for (const al of flow.alerts || []) {
            if (al.code === 'VERIFY_DEBT') {
                add('medium', 'FLOW_VERIFY_DEBT',
                    al.message,
                    '建议立即运行一次项目测试/构建门禁（或开启 Ralph 验收循环），避免改动累积导致排障范围扩散。');
            }
            else if (al.code === 'EXPLORE_STALL') {
                add('low', 'FLOW_EXPLORE_STALL',
                    al.message,
                    '建议收敛探索范围，先用 TodoWrite 落盘明确计划后再转入实施。');
            }
            else if (al.code === 'INDEPENDENT_REVIEW_NEEDED') {
                add('low', 'FLOW_INDEPENDENT_REVIEW',
                    al.message,
                    '多文件修改完成后派发只读 reviewer / verifier 子 Agent 在独立上下文交叉复核，消除自我审查盲区。');
            }
        }
    }
    if (toolSurface && typeof toolSurface === 'object' && toolSurface.status === 'overloaded') {
        add('medium', 'TOOL_OVERLOAD_RISK',
            `工具定义过载（共 ${toolSurface.totalTools} 项，约占上下文 ${toolSurface.schemaPct}%，其中 ${toolSurface.unusedMcpCount} 项 MCP 未使用）`,
            '按 F8 打开运行方案暂停当前用不到的 MCP 服务器，可显著降低每轮输入 Token 消耗并提升首轮工具命中率。');
    }
    if (reflexion && typeof reflexion === 'object' && (reflexion.rollbackAdvisories || 0) > 0) {
        add('high', 'REFLEXION_ROLLBACK_ADVISED',
            `已触发 ${reflexion.rollbackAdvisories} 次检查点回滚建议（连续验证失败）`,
            '避免在多文件改动上继续叠加猜测补丁；建议点击上一轮用户消息的「回滚」回到最近绿灯检查点后重新切入。');
    }
    if (spans?.middleware?.recentAlerts?.length) {
        const lastAlert = spans.middleware.recentAlerts[spans.middleware.recentAlerts.length - 1];
        add(lastAlert.level || 'medium', `MIDDLEWARE_${lastAlert.code || 'ALERT'}`,
            `中间件护栏触发：${lastAlert.message || lastAlert.code}`,
            lastAlert.code === 'EGRESS_SECRET_RISK'
                ? '请核查外发请求参数中是否误带明文密钥或 Token，改用环境变量或先做脱敏处理。'
                : '对同一文件反复零散修改会拉高失败率与上下文膨胀，建议先整体 Read 后使用单次多处 Edit(edits=[...]) 合并改动。');
    }
    if (budget && typeof budget === 'object') {
        if (budget.reserveStatus === 'reserve_low') {
            add('high', 'BUDGET_VERIFY_RESERVE_LOW',
                `剩余上下文预算紧张（仅剩 ${budget.remainingPct}%，预估还可跑 ${budget.estimatedTurnsRemaining ?? 0} 轮）`,
                '建议冻结新功能改动，立即运行验收测试并执行 /compact 生成结构化交接蓝图。');
        }
        else if ((budget.burnSpikes || 0) > 0) {
            add('low', 'BUDGET_BURN_SPIKE',
                `检测到 ${budget.burnSpikes} 次单轮高 Token 燃烧峰值（均耗 ~${budget.avgBurnPerTurn || 0} tokens/轮）`,
                '避免全量 Read 超大文件或输出未过滤日志；优先使用 RepoMap / Grep / offset+limit 分段读取。');
        }
    }
    if (branchSearch && typeof branchSearch === 'object') {
        if ((branchSearch.prunedCount || 0) > 0) {
            add('medium', 'HYPOTHESIS_BRANCH_PRUNED',
                `LATS 假设树已自动剪枝 ${branchSearch.prunedCount} 条失败分支并回溯 ${branchSearch.backtracks || 0} 次`,
                '建议优先验证当前活跃备选假设，避免重新落入已剪枝方案的同类根因。');
        }
        if (branchSearch.evaluatorRecommended) {
            add('low', 'EVALUATOR_SEPARATION_NEEDED',
                `连续 ${branchSearch.selfEditChain || 3} 次自改代码尚未经过独立验收或只读评审`,
                '建议遵循生成/评估分离原则，运行确定性测试门禁或派发独立只读 reviewer 子 Agent 交叉复核。');
        }
    }
    if (actionRisk && typeof actionRisk === 'object' && (actionRisk.highRiskCount || 0) > 0) {
        const lastHi = actionRisk.recentHighRisk?.[actionRisk.recentHighRisk.length - 1];
        add('high', 'HIGH_BLAST_RADIUS_ACTION',
            `检测到 ${actionRisk.highRiskCount} 次高爆炸半径操作（风险等级 ${actionRisk.grade}）`,
            lastHi ? `最近高危动作：${lastHi.tool}（${lastHi.reason}）；建议优先采用可逆受限方案或在改动前确认检查点。` : '建议复核破坏性或越界写入动作，必要时使用消息检查点回滚。');
    }
    if (specOracle && typeof specOracle === 'object') {
        if ((specOracle.scopeDriftCount || 0) > 0) {
            add('medium', 'SPEC_SCOPE_DRIFT',
                `规范边界检测到 ${specOracle.scopeDriftCount} 次越界文件修改`,
                `越界文件：${(specOracle.recentDrifts || []).map(d => d.file).join('、') || '未命名'}；请收紧编辑范围或显式更新规范边界。`);
        }
        if (specOracle.exhausted) {
            add('high', 'ORACLE_REPAIR_EXHAUSTED',
                `验收预言机已连续失败 ${specOracle.repairRounds} 轮（修复乘数 φ=${specOracle.repairMultiplier}）`,
                '停止增量修补，建议回滚到最近绿灯检查点重新核对规范合约或拆解方案。');
        }
    }
    if (!prescriptions.length) {
        add('ok', 'TRAJECTORY_HEALTHY',
            '当前会话轨迹与缓存复用健康',
            '未发现冗余通读、未裁剪超大输出或死循环重试，上下文信噪比优良。');
    }

    const efficiency = {
        dedupedCalls: Number(toolScheduler?.dedupedCalls || 0),
        dedupeSavedTokensEst: Number(toolScheduler?.savedTokensEst || 0),
        foldSavedTokensEst: Number(outputFold?.savedTokensEst || Math.round((outputFold?.savedChars || 0) / 3)),
    };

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
        efficiency,
        ...(flow ? { flow } : {}),
        ...(reflexion ? { reflexion } : {}),
        ...(toolSurface ? { toolSurface } : {}),
        ...(spans ? { spans } : {}),
        ...(budget ? { budget } : {}),
        ...(episodicMemory ? { episodicMemory } : {}),
        ...(branchSearch ? { branchSearch } : {}),
        ...(actionRisk ? { actionRisk } : {}),
        ...(salience ? { salience } : {}),
        ...(specOracle ? { specOracle } : {}),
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
