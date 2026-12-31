// 2.57.0：JANUS Architecture Studio（可视交互式 Agent 运行时架构拓扑指挥台 · Alt+G / /arch）
// 纯零依赖原生 DOM + 12 栏液态玻璃 Bento + 交互式 9 节点运行时拓扑图（LangGraph Studio × Windsurf × Linear 风格）：
// 1. 9 节点有向执行管线图（点击任意节点实时下钻详情与状态）；
// 2. 规范验收预言机（Spec Oracle φ / 溯源哈希 / A2A 信封）与 LATS 假设树分支视图；
// 3. PEVR 预算燃速火花柱状图与 KV Prefix Cache 命中视图；
// 4. 跨会话情景记忆库与 T0–T3 动作风险分布雷达。
import { call } from './api.js';
import { fmtTokens, h, icon } from './dom.js';
import { openDialog } from './ui.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function buildNodes(data) {
    const fl = data?.flow || {};
    const bg = data?.budget || {};
    const rx = data?.reflexion || {};
    const sp = data?.spans || {};
    const ts = data?.toolSurface || {};
    const em = data?.episodicMemory || {};
    const bs = data?.branchSearch || {};
    const rk = data?.actionRisk || {};
    const sal = data?.salience || {};
    const spec = data?.specOracle || {};
    const comp = bs.complexity || { tier: 'fast', score: 20 };

    return [
        {
            id: 'router', step: '01', row: 0, col: 0,
            title: '意图与复杂度路由',
            badge: `${comp.tier || 'fast'} · ${comp.score ?? 20}`,
            tone: comp.tier === 'tree_search' ? 'warn' : comp.tier === 'deep_reasoning' ? 'accent' : 'ok',
            desc: '确定性评估任务复杂度（0–100），划分 Fast / Balanced / Deep / LATS Tree Search 策略并动态调度工具面。',
            metrics: [
                ['复杂度分值', `${comp.score ?? 20} / 100`],
                ['推荐推理档位', comp.recommendedEffort || 'low'],
                ['挂载工具面', `${ts.totalTools || 0} 项（Schema ~${ts.schemaPct || 0}%）`],
            ],
        },
        {
            id: 'memory', step: '02', row: 0, col: 1,
            title: '跨会话情景记忆',
            badge: `${em.totalEpisodes || 0} 条 · 召回 ${em.recallHits || 0}`,
            tone: (em.recallHits || 0) > 0 ? 'ok' : 'info',
            desc: '按工作区隔离持久化经脱敏清理的验证配方与故障修复经验，新会话按词项+文件名+时间衰减零缓存击穿召回。',
            metrics: [
                ['累计项目经验', `${em.totalEpisodes || 0} 条`],
                ['已验测试配方', `${em.verifiedRecipes || 0} 条`],
                ['本会话召回', `${em.recallHits || 0} 次`],
            ],
        },
        {
            id: 'lats', step: '03', row: 0, col: 2,
            title: 'LATS 假设树规划',
            badge: `${bs.totalBranches || 1} 分支 · 剪 ${bs.prunedCount || 0}`,
            tone: (bs.prunedCount || 0) > 0 ? 'warn' : (bs.verifiedBranches || 0) > 0 ? 'ok' : 'accent',
            desc: '维护有界候选方案假设树（≤12 节点），连续失败自动剪枝死路并按 UCB 评分回溯切换备选方案；内置 GAN 评估分离守卫。',
            metrics: [
                ['总分支 / 已验证', `${bs.totalBranches || 1} / ${bs.verifiedBranches || 0}`],
                ['剪枝 / 回溯次数', `${bs.prunedCount || 0} / ${bs.backtracks || 0}`],
                ['GAN 独立复核', bs.evaluatorRecommended ? '建议触发' : '状态正常'],
            ],
        },
        {
            id: 'spec', step: '04', row: 1, col: 0,
            title: '规范边界 & A2A 信封',
            badge: spec.status === 'verified' ? '已验通过' : spec.status === 'scope_drift' ? '边界漂移' : spec.status === 'exhausted' ? '修复超限' : `A2A ${spec.handoffCount || 0}`,
            tone: spec.exhausted ? 'bad' : (spec.scopeDriftCount || 0) > 0 ? 'warn' : spec.status === 'verified' ? 'ok' : 'info',
            desc: '机读规范文件边界锁定（Scope Envelope）、确定性验收预言机修复乘数 φ 与防多跳提权的 A2A 结构化交接信封协议。',
            metrics: [
                ['Oracle 通过 / 总计', `${spec.oraclePassed || 0} / ${spec.oracleTotal || 0}`],
                ['修复乘数 φ', `${spec.repairMultiplier ?? 1}`],
                ['A2A 交接 / 溯源', `${spec.handoffCount || 0} 次 · #${spec.provenanceHash || 'ready'}`],
            ],
        },
        {
            id: 'risk', step: '05', row: 1, col: 1,
            title: '动作风险门禁 T0–T3',
            badge: rk.grade ? rk.grade.replace('_', ' ') : 'A SAFE',
            tone: rk.grade === 'D_HIGH_BLAST' ? 'bad' : rk.grade === 'C_ELEVATED' ? 'warn' : 'ok',
            desc: '工具执行前确定性评定 T0–T3 风险等级与爆炸半径，拦截预警破坏性 Shell（rm -rf / reset --hard / curl|sh）与越界写入。',
            metrics: [
                ['爆炸半径评级', rk.grade || 'A_SAFE'],
                ['已评估 / 高影响', `${rk.totalAssessed || 0} / ${rk.highRiskCount || 0}`],
                ['峰值风险分', `${rk.maxScore || 0} / 100`],
            ],
        },
        {
            id: 'mw', step: '06', row: 1, col: 2,
            title: '中间件 & 并行调度',
            badge: sp.totalSpans ? `P95 ${sp.p95Ms || 0}ms` : '就绪',
            tone: (sp.alertCount || sp.middleware?.alertCount || 0) > 0 ? 'warn' : 'ok',
            desc: '洋葱模型中间件护栏（高频覆写风暴 WRITE_STORM / 外发凭据 DLP）+ 只读工具同批次并行与幂等去重 + 嵌套 Span 耗时追踪。',
            metrics: [
                ['调用 Span 总数', `${sp.totalSpans || 0} 条`],
                ['P50 / P95 延迟', `${sp.p50Ms || 0}ms / ${sp.p95Ms || 0}ms`],
                ['护栏告警次数', `${sp.alertCount ?? sp.middleware?.alertCount ?? 0} 次`],
            ],
        },
        {
            id: 'salience', step: '07', row: 2, col: 0,
            title: '显著性提纯 Sinks',
            badge: (sal.savedTokensEst || 0) > 0 ? `省 ~${fmtTokens(sal.savedTokensEst)}` : '保真就绪',
            tone: (sal.prunedCalls || 0) > 0 ? 'ok' : 'info',
            desc: '按行评估 Error / Assertion / 栈帧 / Diff / 签名显著性并锚定首尾 Attention Sinks，避免盲目截断丢失中间根因。',
            metrics: [
                ['已提纯超大输出', `${sal.prunedCalls || 0} 次`],
                ['折叠噪声行数', `${sal.omittedLines || 0} 行`],
                ['估算节省 Token', `~${fmtTokens(sal.savedTokensEst || 0)}`],
            ],
        },
        {
            id: 'flow', step: '08', row: 2, col: 1,
            title: '6 阶段执行状态机',
            badge: fl.phase ? `${fl.phase} · ${fl.totalSteps || 0} 步` : 'intake',
            tone: fl.verificationGate === 'failed' ? 'bad' : fl.verificationGate === 'unverified' ? 'warn' : 'ok',
            desc: '确定性管理探索 → 规划 → 实施 → 验收 ⇄ 恢复 → 完成跃迁，内置改后未检（VERIFY_DEBT）与纯读停滞背压护栏。',
            metrics: [
                ['当前阶段 / 总步数', `${fl.phase || 'intake'} / ${fl.totalSteps || 0}`],
                ['已改文件数', `${fl.modifiedFileCount || 0} 个`],
                ['验收门禁状态', fl.verificationGate || 'none'],
            ],
        },
        {
            id: 'budget', step: '09', row: 2, col: 2,
            title: 'Reflexion & PEVR 预算',
            badge: `余 ${Math.round(bg.remainingPct ?? 100)}%`,
            tone: bg.reserveStatus === 'reserve_low' ? 'bad' : bg.reserveStatus === 'caution' ? 'warn' : 'ok',
            desc: '双环反思与检查点回滚建议 + 18% 验收预算预留池与单轮燃速峰值监控，保障长程任务平稳收敛交接。',
            metrics: [
                ['剩余预算 / 续航', `${Math.round(bg.remainingPct ?? 100)}%${bg.estimatedTurnsRemaining != null ? ` (~${bg.estimatedTurnsRemaining} 轮)` : ''}`],
                ['反思 / 蒸馏经验', `${rx.critiquesIssued || 0} 次 / ${rx.lessonCount || 0} 条`],
                ['均耗 Token / 轮', `~${fmtTokens(bg.avgBurnPerTurn || 0)}`],
            ],
        },
    ];
}

function drawTopologySvg(activeIdx) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'as-svg');
    svg.setAttribute('viewBox', '0 0 900 330');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');

    const defs = document.createElementNS(SVG_NS, 'defs');
    const grad = document.createElementNS(SVG_NS, 'linearGradient');
    grad.setAttribute('id', 'as-edge-grad');
    grad.setAttribute('x1', '0%'); grad.setAttribute('y1', '0%');
    grad.setAttribute('x2', '100%'); grad.setAttribute('y2', '100%');
    const s1 = document.createElementNS(SVG_NS, 'stop');
    s1.setAttribute('offset', '0%'); s1.setAttribute('stop-color', '#38bdf8');
    const s2 = document.createElementNS(SVG_NS, 'stop');
    s2.setAttribute('offset', '100%'); s2.setAttribute('stop-color', '#8b5cf6');
    grad.append(s1, s2);
    defs.append(grad);
    svg.append(defs);

    // 3×3 节点中心近似坐标（百分比映射 900×330）
    const pts = [
        [150, 56], [450, 56], [750, 56],
        [150, 165], [450, 165], [750, 165],
        [150, 274], [450, 274], [750, 274],
    ];
    const edges = [
        [0, 1], [1, 2],
        [2, 3, true], // 折返到下一行左端
        [3, 4], [4, 5],
        [5, 6, true],
        [6, 7], [7, 8],
        [8, 2, true], // 闭环反馈边（Reflexion / Budget → Planner）
    ];
    edges.forEach(([a, b, curved]) => {
        const [x1, y1] = pts[a];
        const [x2, y2] = pts[b];
        const path = document.createElementNS(SVG_NS, 'path');
        const d = curved
            ? `M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1 + 52}, ${(x1 + x2) / 2} ${y2 - 52}, ${x2} ${y2}`
            : `M ${x1} ${y1} L ${x2} ${y2}`;
        const lit = a === activeIdx || b === activeIdx;
        path.setAttribute('d', d);
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', lit ? 'url(#as-edge-grad)' : 'rgba(148, 163, 184, 0.24)');
        path.setAttribute('stroke-width', lit ? '2.4' : '1.4');
        if (lit) path.setAttribute('stroke-dasharray', '6 4');
        svg.append(path);
    });
    return svg;
}

export function openArchStudioModal({ sid = '', liveState = null, onContext, onTeam, onAppearance } = {}) {
    let disposed = false;
    let selectedIdx = 0;
    let data = {
        flow: liveState?.flowState || null,
        cache: liveState?.cacheSavings || null,
        ...(liveState?.agentOps || {}),
    };
    let closeDlg = null;

    const root = h('div', { class: 'arch-studio' });

    async function refresh() {
        if (!sid) {
            render();
            return;
        }
        try {
            const audit = await call('harness.trajectoryAudit', sid);
            if (disposed || !audit) return;
            data = {
                ...data,
                flow: audit.flow || data.flow,
                budget: audit.budget || data.budget,
                reflexion: audit.reflexion || data.reflexion,
                spans: audit.spans || data.spans,
                toolSurface: audit.toolSurface || data.toolSurface,
                episodicMemory: audit.episodicMemory || data.episodicMemory,
                branchSearch: audit.branchSearch || data.branchSearch,
                actionRisk: audit.actionRisk || data.actionRisk,
                salience: audit.salience || data.salience,
                specOracle: audit.specOracle || data.specOracle,
                kvCache: audit.kvCache || null,
                score: audit.score,
                grade: audit.grade,
            };
            render();
        }
        catch {
            if (!disposed) render();
        }
    }

    function render() {
        const nodes = buildNodes(data);
        const sel = nodes[selectedIdx] || nodes[0];
        const bs = data.branchSearch || {};
        const spec = data.specOracle || {};
        const bg = data.budget || {};
        const em = data.episodicMemory || {};
        const rk = data.actionRisk || {};
        const kv = data.kvCache || data.cache || {};

        // Tile 1 (Span 8): 9-Node Interactive Runtime Topology Canvas
        const gridNodes = h('div', { class: 'as-node-grid' },
            ...nodes.map((n, idx) => h('button', {
                type: 'button',
                class: `as-node is-${n.tone}${idx === selectedIdx ? ' is-selected' : ''}`,
                onclick: () => {
                    selectedIdx = idx;
                    render();
                },
            },
                h('div', { class: 'as-node-top' },
                    h('span', { class: 'as-node-step mono' }, `NODE ${n.step}`),
                    h('i', { class: `as-dot is-${n.tone}`, 'aria-hidden': 'true' })),
                h('div', { class: 'as-node-title' }, n.title),
                h('div', { class: 'as-node-badge mono' }, n.badge))));

        const inspector = h('div', { class: 'as-inspector' },
            h('div', { class: 'as-insp-head' },
                h('span', { class: `as-dot is-${sel.tone}` }),
                h('b', null, `[${sel.step}] ${sel.title}`),
                h('span', { class: `as-pill is-${sel.tone} mono` }, sel.badge)),
            h('p', { class: 'as-insp-desc' }, sel.desc),
            h('div', { class: 'as-insp-metrics' },
                ...sel.metrics.map(([k, v]) => h('div', { class: 'as-im' },
                    h('span', null, k),
                    h('strong', { class: 'mono' }, v)))));

        const tileTopology = h('section', { class: 'as-card as-span-8' },
            h('div', { class: 'as-card-h' },
                h('span', { class: 'as-card-title' }, h('i', { class: 'as-dot is-ok' }), 'JANUS 运行时架构拓扑 · Runtime Pipeline Graph'),
                h('span', { class: 'as-pill is-accent mono' }, sid ? `活跃会话 · ${data.grade || 'A'} (${data.score ?? 100})` : '架构蓝图模式')),
            h('div', { class: 'as-canvas' }, drawTopologySvg(selectedIdx), gridNodes),
            inspector);

        // Tile 2 (Span 4): Spec Oracle & LATS Hypothesis Branches
        const branches = Array.isArray(bs.branches) && bs.branches.length
            ? bs.branches
            : [{ id: 'h1', label: '主执行路径就绪（等待任务启动）', status: 'active', visits: 0, failures: 0 }];
        const tileBranches = h('section', { class: 'as-card as-span-4' },
            h('div', { class: 'as-card-h' },
                h('span', { class: 'as-card-title' }, icon('flow'), 'LATS 假设树 & 规范预言机'),
                h('span', { class: 'as-pill is-info mono' }, `φ=${spec.repairMultiplier ?? 1}`)),
            h('div', { class: 'as-branch-list' },
                ...branches.slice(0, 4).map(b => h('div', { class: `as-branch is-${b.status}` },
                    h('span', { class: 'as-br-id mono' }, b.id),
                    h('span', { class: 'as-br-lbl', title: b.label }, b.label),
                    h('span', { class: `as-br-st is-${b.status}` }, b.status)))),
            h('div', { class: 'as-spec-foot' },
                h('span', null, `Oracle ${spec.oraclePassed || 0}/${spec.oracleTotal || 0} · 漂移 ${spec.scopeDriftCount || 0}`),
                h('span', { class: 'mono' }, `A2A ${spec.handoffCount || 0} · #${spec.provenanceHash || 'init'}`)));

        // Tile 3 (Span 4): PEVR Budget Velocity & KV Cache
        const remPct = Math.round(bg.remainingPct ?? 100);
        const kvPct = kv.hitRatePct ?? kv.hitPct ?? null;
        const bars = [32, 48, 42, 68, 56, Math.max(18, 100 - remPct)];
        const tileBudget = h('section', { class: 'as-card as-span-4' },
            h('div', { class: 'as-card-h' },
                h('span', { class: 'as-card-title' }, icon('pulse'), 'PEVR 燃速与 KV 缓存'),
                h('span', { class: `as-pill is-${remPct <= 18 ? 'bad' : remPct <= 35 ? 'warn' : 'ok'} mono` }, `余 ${remPct}%`)),
            h('div', { class: 'as-big-row' },
                h('strong', { class: 'as-big mono' }, kvPct == null ? '--%' : `${Math.round(kvPct)}%`),
                h('small', null, `KV 命中 · 均耗 ~${fmtTokens(bg.avgBurnPerTurn || 0)}/轮`)),
            h('div', { class: 'as-spark' }, ...bars.map((v, i) => h('i', { class: i === bars.length - 1 ? 'lit' : '', style: `height:${Math.min(100, Math.max(14, v))}%` }))));

        // Tile 4 (Span 4): Episodic Memory Vault
        const memRecent = Array.isArray(em.recent) ? em.recent : [];
        const tileMemory = h('section', { class: 'as-card as-span-4' },
            h('div', { class: 'as-card-h' },
                h('span', { class: 'as-card-title' }, icon('book'), '跨会话情景记忆库'),
                h('span', { class: 'as-pill is-ok mono' }, `${em.totalEpisodes || 0} 条`)),
            memRecent.length
                ? h('div', { class: 'as-mem-list' }, ...memRecent.slice(0, 3).map(m => h('div', { class: 'as-mem-row' },
                    h('span', { class: 'as-mem-k mono' }, m.kind === 'verify_recipe' ? '配方' : '修复'),
                    h('span', { class: 'as-mem-t', title: m.verifyCmd || m.summary }, m.verifyCmd || m.summary))))
                : h('p', { class: 'as-empty' }, '工作区通过测试门禁或完成故障恢复后，将自动脱敏沉淀跨会话可复用经验。'));

        // Tile 5 (Span 4): Action Risk Radar & Quick Controls
        const tc = rk.tierCounts || { T0_READ: 0, T1_SCOPED_WRITE: 0, T2_EXTERNAL_OR_EXEC: 0, T3_HIGH_BLAST: 0 };
        const tSum = Math.max(1, (tc.T0_READ || 0) + (tc.T1_SCOPED_WRITE || 0) + (tc.T2_EXTERNAL_OR_EXEC || 0) + (tc.T3_HIGH_BLAST || 0));
        const tileRisk = h('section', { class: 'as-card as-span-4' },
            h('div', { class: 'as-card-h' },
                h('span', { class: 'as-card-title' }, icon('shield'), '动作风险 T0–T3 分布'),
                h('span', { class: `as-pill is-${rk.grade === 'D_HIGH_BLAST' ? 'bad' : rk.grade === 'C_ELEVATED' ? 'warn' : 'ok'} mono` }, (rk.grade || 'A_SAFE').replace('_', ' '))),
            h('div', { class: 'as-risk-bar' },
                h('i', { class: 't0', style: `width:${Math.round(((tc.T0_READ || 0) / tSum) * 100)}%`, title: `T0 只读: ${tc.T0_READ || 0}` }),
                h('i', { class: 't1', style: `width:${Math.round(((tc.T1_SCOPED_WRITE || 0) / tSum) * 100)}%`, title: `T1 受限写: ${tc.T1_SCOPED_WRITE || 0}` }),
                h('i', { class: 't2', style: `width:${Math.round(((tc.T2_EXTERNAL_OR_EXEC || 0) / tSum) * 100)}%`, title: `T2 执行/外呼: ${tc.T2_EXTERNAL_OR_EXEC || 0}` }),
                h('i', { class: 't3', style: `width:${Math.round(((tc.T3_HIGH_BLAST || 0) / tSum) * 100)}%`, title: `T3 高影响: ${tc.T3_HIGH_BLAST || 0}` })),
            h('div', { class: 'as-risk-leg mono' },
                h('span', null, `T0:${tc.T0_READ || 0}`),
                h('span', null, `T1:${tc.T1_SCOPED_WRITE || 0}`),
                h('span', null, `T2:${tc.T2_EXTERNAL_OR_EXEC || 0}`),
                h('span', { class: (tc.T3_HIGH_BLAST || 0) > 0 ? 'bad' : '' }, `T3:${tc.T3_HIGH_BLAST || 0}`)),
            h('div', { class: 'as-quick' },
                h('button', { type: 'button', class: 'btn sm', onclick: () => void refresh() }, icon('refresh'), '刷新'),
                onContext && sid && h('button', { type: 'button', class: 'btn sm', onclick: () => { closeDlg?.(); onContext(); } }, icon('pulse'), '控制室'),
                onTeam && h('button', { type: 'button', class: 'btn sm', onclick: () => { closeDlg?.(); onTeam(); } }, icon('layers'), '团队'),
                onAppearance && h('button', { type: 'button', class: 'btn sm', onclick: e => onAppearance(e.currentTarget) }, icon('palette'), '外观')));

        root.replaceChildren(tileTopology, tileBranches, tileBudget, tileMemory, tileRisk);
    }

    render();
    closeDlg = openDialog({
        title: 'JANUS Architecture Studio · 运行时架构拓扑指挥台（Alt+G）',
        message: '9 层 2026 生产级 Agentic Harness 引擎实时可视化：点击任意拓扑节点即可下钻实时指标与护栏状态。',
        wide: true,
        body: root,
        onClose: () => { disposed = true; },
    });
    void refresh();
    return closeDlg;
}
