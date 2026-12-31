// 2.55.0：LATS 有界假设树规划器 · 动态任务复杂度路由 · GAN 式生成/评估分离守卫
// 纯零依赖、零额外 LLM 开销：
// 1. classifyTaskComplexity()：确定性评估任务复杂度（0-100），划分 fast / balanced / deep_reasoning / tree_search 策略与推理档位建议；
// 2. HypothesisTreePlanner：维护有界候选方案假设树（最多 12 节点、深度 ≤4），基于 UCB 风格价值评分挑选分支，
//    当活跃假设连续失败 ≥2 次时自动剪枝死路（pruned）并回溯切换新分支，生成 [Branch Search · BACKTRACK] 结构化指引；
// 3. GAN 式生成/评估分离守卫：连续自改代码 ≥3 次未经过独立测试/复核时，提醒派发独立只读 Evaluator / Verifier 消除自我审查盲区。

export const MAX_BRANCH_NODES = 12;
export const MAX_BRANCH_DEPTH = 4;

const COMPLEX_SIGNALS = [
    { re: /(?:重构|架构|迁移|并发|死锁|内存泄漏|竞争条件|安全审计|漏洞链|逆向|内核|编译器|分布式)/i, weight: 22, tag: '复杂工程/安全域' },
    { re: /(?:refactor|architecture|migration|concurrency|deadlock|race condition|security audit|exploit chain|kernel|compiler)/i, weight: 22, tag: 'complex-domain' },
    { re: /(?:多文件|全量|全站|端到端|闭环|多个模块|同时修改|批量|并行)/i, weight: 16, tag: '跨模块范围' },
    { re: /(?:multi-file|end-to-end|across|all modules|parallel|orchestrat)/i, weight: 16, tag: 'multi-module' },
    { re: /(?:排查|根因|偶发|为什么|找不到|依然失败|反复报错|修复不了)/i, weight: 18, tag: '根因排障' },
    { re: /(?:root cause|flaky|intermittent|still failing|debug|investigate)/i, weight: 18, tag: 'root-cause' },
];

const SIMPLE_SIGNALS = [
    /(?:翻译|润色|总结一下|解释这行|改个错别字|格式化|重命名)/i,
    /(?:translate|typo|rename|format only|explain this line)/i,
];

/** 确定性任务复杂度路由评分（0-100） */
export function classifyTaskComplexity({
    prompt = '',
    fileCount = 0,
    toolErrors = 0,
    modifiedFiles = 0,
} = {}) {
    const text = String(prompt || '').trim();
    let score = 18;
    const reasons = [];

    if (text.length >= 600) {
        score += 18;
        reasons.push('长需求上下文');
    }
    else if (text.length >= 220) {
        score += 10;
    }
    else if (text.length > 0 && text.length < 48 && SIMPLE_SIGNALS.some(r => r.test(text))) {
        score -= 10;
        reasons.push('轻量单步请求');
    }

    const bulletLines = (text.match(/^\s*(?:[-*•]|\d+[.)、])\s+/gm) || []).length;
    if (bulletLines >= 3) {
        score += 14;
        reasons.push(`${bulletLines} 项子目标拆解`);
    }

    const seenTags = new Set();
    for (const sig of COMPLEX_SIGNALS) {
        if (sig.re.test(text) && !seenTags.has(sig.tag)) {
            seenTags.add(sig.tag);
            score += sig.weight;
            reasons.push(sig.tag);
        }
    }

    if (fileCount >= 4 || modifiedFiles >= 4) {
        score += 16;
        reasons.push(`涉及 ${Math.max(fileCount, modifiedFiles)} 个文件`);
    }
    if (toolErrors >= 2) {
        score += Math.min(26, toolErrors * 9);
        reasons.push(`已累计 ${toolErrors} 次失败需分支回溯`);
    }

    score = Math.max(5, Math.min(100, Math.round(score)));
    const tier = score >= 76
        ? 'tree_search'
        : score >= 54
            ? 'deep_reasoning'
            : score >= 28
                ? 'balanced'
                : 'fast';
    const recommendedEffort = tier === 'tree_search'
        ? 'max'
        : tier === 'deep_reasoning'
            ? 'high'
            : tier === 'balanced'
                ? 'medium'
                : 'low';

    return {
        score,
        tier,
        recommendedEffort,
        reasons: reasons.slice(0, 4),
    };
}

export class HypothesisTreePlanner {
    nodes = [];
    activeId = null;
    prunedCount = 0;
    backtracks = 0;
    selfEditChain = 0;
    evaluatorRecommended = false;
    complexity = { score: 20, tier: 'fast', recommendedEffort: 'low', reasons: [] };
    _seq = 0;
    _lastBacktrackAdvisory = '';

    beginTurn({ prompt = '', fileCount = 0, toolErrors = 0, modifiedFiles = 0 } = {}) {
        this.complexity = classifyTaskComplexity({ prompt, fileCount, toolErrors, modifiedFiles });
        this._lastBacktrackAdvisory = '';
        if (!this.nodes.length && prompt && String(prompt).trim()) {
            const label = String(prompt).replace(/\s+/g, ' ').trim().slice(0, 72);
            this.proposeBranch({
                label,
                strategy: this.complexity.tier === 'tree_search' ? 'primary_hypothesis' : 'direct_plan',
                activate: true,
            });
        }
        return this.complexity;
    }

    proposeBranch({ label = '', strategy = 'hypothesis', parentId = null, activate = false } = {}) {
        if (this.nodes.length >= MAX_BRANCH_NODES) {
            // 优先回收最早被剪枝的节点腾出槽位
            const prunedIdx = this.nodes.findIndex(n => n.status === 'pruned');
            if (prunedIdx >= 0)
                this.nodes.splice(prunedIdx, 1);
            else
                return this.getActive();
        }
        const parent = parentId ? this.nodes.find(n => n.id === parentId) : null;
        const depth = parent ? Math.min(MAX_BRANCH_DEPTH, parent.depth + 1) : 0;
        const id = `h${++this._seq}`;
        const node = {
            id,
            parentId: parent ? parent.id : null,
            depth,
            label: String(label || `方案 ${id}`).slice(0, 96),
            strategy: String(strategy || 'hypothesis').slice(0, 40),
            status: activate ? 'active' : 'open',
            visits: 0,
            failures: 0,
            reward: 0,
            lastNote: '',
        };
        if (activate) {
            for (const n of this.nodes) {
                if (n.status === 'active')
                    n.status = 'open';
            }
            this.activeId = id;
        }
        this.nodes.push(node);
        return node;
    }

    getActive() {
        return this.nodes.find(n => n.id === this.activeId) || this.nodes.find(n => n.status === 'active') || null;
    }

    /** UCB1 风格选择价值最高的未剪枝候选分支 */
    selectNextBranch() {
        const totalVisits = Math.max(1, this.nodes.reduce((s, n) => s + n.visits, 0));
        const candidates = this.nodes.filter(n => n.status === 'open' || n.status === 'backtracked');
        if (!candidates.length)
            return null;
        const ucb = (n) => {
            const mean = n.visits > 0 ? n.reward / n.visits : 0.65;
            const explore = Math.sqrt((1.4 * Math.log(totalVisits + 1)) / (n.visits + 1));
            return mean + explore - n.failures * 0.25;
        };
        candidates.sort((a, b) => ucb(b) - ucb(a));
        return candidates[0];
    }

    /** 观察一步工具/验证结果，驱动分支评估、死路剪枝、自动回溯与 GAN 评估分离提醒 */
    observeStep({ toolName = '', isError = false, isVerify = false, isWrite = false, isReview = false, summary = '' } = {}) {
        let active = this.getActive();
        if (!active) {
            active = this.proposeBranch({ label: `${toolName || 'task'} 主方案`, strategy: 'primary', activate: true });
        }
        active.visits++;
        if (summary)
            active.lastNote = String(summary).replace(/\s+/g, ' ').trim().slice(0, 140);

        // GAN 式生成/评估分离计数
        if (isWrite && !isError) {
            this.selfEditChain++;
            if (this.selfEditChain >= 3)
                this.evaluatorRecommended = true;
        }
        else if ((isVerify || isReview) && !isError) {
            this.selfEditChain = 0;
            this.evaluatorRecommended = false;
        }

        let advisory = '';
        if (isError) {
            active.failures++;
            active.reward = Number((active.reward - 0.45).toFixed(2));
            // 动态升级复杂度为 tree_search
            if (active.failures >= 2 && this.complexity.score < 76) {
                this.complexity = {
                    ...this.complexity,
                    score: Math.max(this.complexity.score, 78),
                    tier: 'tree_search',
                    recommendedEffort: 'max',
                    reasons: [...new Set([...this.complexity.reasons, '分支失败触发树搜索回溯'])].slice(0, 4),
                };
            }
            if (active.failures >= 2 && active.status === 'active') {
                active.status = 'pruned';
                this.prunedCount++;
                this.backtracks++;
                let next = this.selectNextBranch();
                if (!next) {
                    next = this.proposeBranch({
                        label: `备选路径 #${this.backtracks + 1}（规避 ${active.id} 失败根因）`,
                        strategy: 'alternative_pivot',
                        parentId: active.parentId,
                        activate: true,
                    });
                }
                else {
                    next.status = 'active';
                    this.activeId = next.id;
                }
                advisory = `[Branch Search · BACKTRACK] Pruned failing hypothesis "${active.label}" (${active.failures} failures${active.lastNote ? `: ${active.lastNote.slice(0, 80)}` : ''}). Switched active branch to ${next.id} ("${next.label}"). Do not repeat the pruned approach; test a distinct root-cause hypothesis or delegate a clean-context verifier.`;
                this._lastBacktrackAdvisory = advisory;
            }
        }
        else if (isVerify) {
            active.reward = Number((active.reward + 1.0).toFixed(2));
            active.status = 'verified';
        }
        else {
            active.reward = Number((active.reward + 0.15).toFixed(2));
        }

        return {
            activeBranch: active,
            pruned: active.status === 'pruned',
            advisory,
            evaluatorRecommended: this.evaluatorRecommended,
        };
    }

    snapshot() {
        const active = this.getActive();
        return {
            complexity: { ...this.complexity },
            activeBranch: active ? { id: active.id, label: active.label, status: active.status, visits: active.visits, failures: active.failures, reward: active.reward } : null,
            totalBranches: this.nodes.length,
            prunedCount: this.prunedCount,
            backtracks: this.backtracks,
            verifiedBranches: this.nodes.filter(n => n.status === 'verified').length,
            selfEditChain: this.selfEditChain,
            evaluatorRecommended: this.evaluatorRecommended,
            branches: this.nodes.slice(-5).map(n => ({
                id: n.id,
                label: n.label,
                status: n.status,
                visits: n.visits,
                failures: n.failures,
                reward: n.reward,
            })),
        };
    }
}
