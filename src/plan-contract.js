// 2.54.0：PEVR 预算感知合约调度器与 FinOps 燃速守卫（Plan-Execute-Verify-Replan Budget Governor）
// 纯零依赖、零 LLM 消耗：
// 1. 追踪每轮实际 Token 消耗速率（tokensPerTurn）、缓存复用折算比与预估剩余可用轮次（estimatedTurnsRemaining）；
// 2. 预留验收预算池（默认 18%）：当剩余上下文预算不足 18% 且代码改动尚未跑通验收门禁时，触发 VERIFY_RESERVE_LOW 收口提醒；
// 3. 检测单轮燃烧异常（BURN_SPIKE：单轮增量超过剩余预算 35% 或 >= 24k tokens）；
// 4. 维护显式结构化执行合约（AgentContract：goal / postconditions / maxSteps / maxTokens），以确定性门禁判定合约是否达成。

export const DEFAULT_VERIFY_RESERVE_RATIO = 0.18;
export const BURN_SPIKE_RATIO = 0.35;
export const BURN_SPIKE_MIN_TOKENS = 24_000;

export class AgentBudgetGovernor {
    contextWindow;
    verifyReserveRatio;
    turnDeltas = [];
    maxTurnHistory = 20;
    lastTotalTokens = 0;
    burnSpikes = 0;
    reserveWarned = false;
    contract = null; // { goal, maxSteps, maxTokens, requireVerified, status }

    constructor({ contextWindow = 128_000, verifyReserveRatio = DEFAULT_VERIFY_RESERVE_RATIO } = {}) {
        this.contextWindow = Math.max(4096, Number(contextWindow) || 128_000);
        this.verifyReserveRatio = Math.max(0.05, Math.min(0.4, Number(verifyReserveRatio) || DEFAULT_VERIFY_RESERVE_RATIO));
    }

    setContextWindow(win) {
        const n = Number(win);
        if (Number.isFinite(n) && n >= 4096)
            this.contextWindow = Math.round(n);
    }

    /** 声明或更新当前任务显式执行合约（PEVR Contract） */
    setContract({ goal = '', maxSteps = 0, maxTokens = 0, requireVerified = true } = {}) {
        this.contract = {
            goal: String(goal || '').slice(0, 200),
            maxSteps: Math.max(0, Number(maxSteps) || 0),
            maxTokens: Math.max(0, Number(maxTokens) || 0),
            requireVerified: Boolean(requireVerified),
            status: 'active',
        };
        return this.contract;
    }

    /**
     * 每轮收到模型 usage 后更新 FinOps 燃速并评估是否触发收口 / 燃烧异常预警。
     * 返回 `{ deltaTokens, remainingTokens, remainingPct, burnSpike, reserveLow, nudge }`。
     */
    observeUsage({ activeContextTokens = 0, turnInput = 0, turnOutput = 0, turnCacheRead = 0, verificationGate = 'none', modifiedFileCount = 0, totalSteps = 0 } = {}) {
        const used = Math.max(0, Number(activeContextTokens) || 0);
        const rawDelta = Math.max(0, (Number(turnInput) || 0) + (Number(turnOutput) || 0));
        const delta = rawDelta > 0 ? rawDelta : Math.max(0, used - this.lastTotalTokens);
        const prevRemaining = Math.max(1, this.contextWindow - this.lastTotalTokens);
        this.lastTotalTokens = used;

        if (delta > 0) {
            this.turnDeltas.push({ delta, cacheRead: Math.max(0, Number(turnCacheRead) || 0), at: Date.now() });
            if (this.turnDeltas.length > this.maxTurnHistory)
                this.turnDeltas.splice(0, this.turnDeltas.length - this.maxTurnHistory);
        }

        const remainingTokens = Math.max(0, this.contextWindow - used);
        const remainingPct = Number(((remainingTokens / Math.max(1, this.contextWindow)) * 100).toFixed(1));
        const burnSpike = delta >= BURN_SPIKE_MIN_TOKENS && (delta / prevRemaining) >= BURN_SPIKE_RATIO;
        if (burnSpike)
            this.burnSpikes++;

        const needsVerify = modifiedFileCount > 0 && verificationGate !== 'passed';
        const reserveLow = remainingTokens / Math.max(1, this.contextWindow) <= this.verifyReserveRatio && needsVerify;

        let nudge = '';
        if (reserveLow && !this.reserveWarned) {
            this.reserveWarned = true;
            nudge = `[Budget Governor · VERIFY_RESERVE_LOW] Only ${remainingPct}% context budget remains (${remainingTokens} tokens) with ${modifiedFileCount} unverified file(s). Freeze new edits now, run your verification check, and prepare a clean handoff or /compact.`;
        }
        else if (!needsVerify) {
            this.reserveWarned = false;
        }

        this._refreshContract({ used, totalSteps, verificationGate, modifiedFileCount, reserveLow });

        return {
            deltaTokens: delta,
            remainingTokens,
            remainingPct,
            burnSpike,
            reserveLow,
            nudge,
        };
    }

    _refreshContract({ used, totalSteps, verificationGate, modifiedFileCount, reserveLow }) {
        if (!this.contract)
            return;
        const c = this.contract;
        if ((c.maxTokens > 0 && used > c.maxTokens) || (c.maxSteps > 0 && totalSteps > c.maxSteps)) {
            c.status = 'violated';
        }
        else if (reserveLow) {
            c.status = 'wind_down';
        }
        else if (!c.requireVerified || modifiedFileCount === 0 || verificationGate === 'passed') {
            c.status = 'satisfied';
        }
        else {
            c.status = 'active';
        }
    }

    summary({ history = false } = {}) {
        const count = this.turnDeltas.length;
        const avgBurnPerTurn = count
            ? Math.round(this.turnDeltas.reduce((s, x) => s + x.delta, 0) / count)
            : 0;
        const remainingTokens = Math.max(0, this.contextWindow - this.lastTotalTokens);
        const remainingPct = Number(((remainingTokens / Math.max(1, this.contextWindow)) * 100).toFixed(1));
        const estimatedTurnsRemaining = avgBurnPerTurn > 0
            ? Math.max(0, Math.floor(remainingTokens / avgBurnPerTurn))
            : null;
        const reserveStatus = remainingPct <= Math.round(this.verifyReserveRatio * 100)
            ? 'reserve_low'
            : remainingPct <= 35
                ? 'caution'
                : 'healthy';
        return {
            contextWindow: this.contextWindow,
            usedTokens: this.lastTotalTokens,
            remainingTokens,
            remainingPct,
            avgBurnPerTurn,
            ...(history && { recentTokens: this.turnDeltas.map(x => x.delta) }),
            estimatedTurnsRemaining,
            burnSpikes: this.burnSpikes,
            reserveStatus,
            contract: this.contract ? { ...this.contract } : null,
        };
    }
}
