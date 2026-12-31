// One projection for live UI updates and one for a user-requested audit.
// Keep the frequent IPC payload explicit. New report fields (e.g. raw commands,
// memory entries, file names) must never silently leak into the status bar.
const fields = {
    budget: ['remainingPct', 'remainingTokens', 'usedTokens', 'contextWindow', 'avgBurnPerTurn', 'estimatedTurnsRemaining', 'reserveStatus', 'burnSpikes'],
    reflexion: ['critiquesIssued', 'lessonCount', 'rollbackAdvisories'],
    spans: ['totalSpans', 'errorSpans', 'p50Ms', 'p95Ms'],
    toolSurface: ['totalTools', 'mcpCount', 'unusedMcpCount', 'schemaPct', 'status'],
    episodicMemory: ['totalEpisodes', 'verifiedRecipes', 'recallHits', 'storedThisSession'],
    branchSearch: ['complexity', 'activeBranch', 'totalBranches', 'prunedCount', 'backtracks', 'verifiedBranches', 'evaluatorRecommended'],
    actionRisk: ['grade', 'highRiskCount', 'externalOpsCount', 'maxScore', 'totalAssessed', 'tierCounts'],
    salience: ['prunedCalls', 'omittedLines', 'savedTokensEst'],
    specOracle: ['status', 'specId', 'touchedFilesCount', 'scopeDriftCount', 'oracleTotal', 'oraclePassed', 'oracleFailed',
        'repairMultiplier', 'exhausted', 'handoffCount', 'provenanceHash', 'revision', 'checkGate', 'pendingChecks', 'recentChecks', 'passedChecks', 'staleChecks'],
};

export function runtimeReports(agent, { compact = false } = {}) {
    const reports = {
        budget: agent.budgetReport({ history: !compact }), reflexion: agent.reflexionReport(),
        spans: agent.spanReport(), toolSurface: agent.toolSurfaceReport(compact),
        episodicMemory: agent.memoryReport(), branchSearch: agent.branchReport(),
        actionRisk: agent.riskReport(), salience: agent.salienceReport(), specOracle: agent.specReport(),
    };
    if (!compact) return {
        ...reports, outputFold: agent.foldReport(), toolScheduler: agent.schedulerReport(), flow: agent.flowReport(),
    };
    const result = {};
    for (const name in fields) {
        const source = reports[name];
        const target = result[name] = source ? {} : null;
        if (source) for (const key of fields[name]) target[key] = source[key];
    }
    result.spans.alertCount = reports.spans.middleware?.alertCount ?? 0;
    result.spans.slowest = reports.spans.slowest.slice(0, 3).map(({ name, durationMs, status }) => ({ name, durationMs, status }));
    return result;
}
