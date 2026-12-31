// 2.55.0：右栏实时 Agent Operations Console（架构遥测驾驶舱）
// 纯零依赖原生 DOM + 内联 SVG 环形表盘，挂载在工作台「过程」页顶部，实时可视化：
// 1. 双 SVG 环形遥测仪表：PEVR 上下文预算余量 + KV Prefix Cache 命中率；
// 2. 5 阶段显式执行状态机迷你流水线 + 动态复杂度路由档位（Fast / Balanced / Deep / Tree Search）；
// 3. 2×2 架构遥测 Bento 卡片：LATS 假设树分支、跨会话情景记忆、Reflexion 与 Span P95、工具面健康度；
// 4. 最慢 Span 耗时瀑布条与一键直达（/context 控制室 · Alt+T 团队 · Alt+J 轨迹诊断）。
import { fmtTokens, h, icon } from './dom.js';
import { FLOW_STAGES, resolveStageState } from './flow-stepper.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COLLAPSE_KEY = 'janus.opsCockpit.collapsed.v1';

const TIER_META = {
    fast: { label: 'Fast 极速', tone: 'ok' },
    balanced: { label: 'Balanced 均衡', tone: 'info' },
    deep_reasoning: { label: 'Deep 深度推理', tone: 'accent' },
    tree_search: { label: 'LATS 树搜索', tone: 'warn' },
};

const GATE_META = {
    passed: { label: '已验通过', tone: 'ok' },
    failed: { label: '验收未过', tone: 'bad' },
    unverified: { label: '待验收', tone: 'warn' },
    none: { label: '探索中', tone: 'muted' },
};

function readCollapsed() {
    try { return localStorage.getItem(COLLAPSE_KEY) === '1'; }
    catch { return false; }
}
function saveCollapsed(v) {
    try { localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0'); }
    catch { }
}

/** 生成纯原生内联 SVG 发光环形仪表盘（半径 21，周长 131.95） */
function svgGauge({ pct = 0, label = '', valueText = '', subText = '', tone = 'accent' }) {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const r = 21;
    const circ = 2 * Math.PI * r;
    const offset = circ * (1 - clamped / 100);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 54 54');
    svg.setAttribute('class', `oc-ring-svg is-${tone}`);
    svg.setAttribute('aria-hidden', 'true');

    const track = document.createElementNS(SVG_NS, 'circle');
    track.setAttribute('class', 'oc-ring-track');
    track.setAttribute('cx', '27');
    track.setAttribute('cy', '27');
    track.setAttribute('r', String(r));

    const arc = document.createElementNS(SVG_NS, 'circle');
    arc.setAttribute('class', 'oc-ring-arc');
    arc.setAttribute('cx', '27');
    arc.setAttribute('cy', '27');
    arc.setAttribute('r', String(r));
    arc.setAttribute('stroke-dasharray', circ.toFixed(2));
    arc.setAttribute('stroke-dashoffset', offset.toFixed(2));

    svg.append(track, arc);

    return h('div', { class: `oc-gauge is-${tone}` },
        h('div', { class: 'oc-ring-wrap' },
            svg,
            h('span', { class: 'oc-ring-val mono' }, valueText || `${Math.round(clamped)}%`)),
        h('div', { class: 'oc-gauge-copy' },
            h('span', { class: 'oc-gauge-lbl' }, label),
            h('small', { class: 'oc-gauge-sub' }, subText || '就绪')));
}

export function createOpsCockpit({ onContext, onArch, onTeam, onTrajectory } = {}) {
    let collapsed = readCollapsed();
    let lastSig = '';
    const el = h('section', { class: 'ops-cockpit', 'aria-label': 'Agent 实时架构遥测台', hidden: true });

    function update(state) {
        if (!state) {
            if (!el.hidden) {
                el.hidden = true;
                lastSig = '';
            }
            return;
        }
        const ops = state.agentOps || null;
        const flow = state.flowState || null;
        const cache = state.cacheSavings || null;
        const hasSignal = Boolean(ops || flow?.totalSteps || cache);
        if (!hasSignal) {
            if (!el.hidden) {
                el.hidden = true;
                lastSig = '';
            }
            return;
        }

        const bg = ops?.budget || {};
        const rx = ops?.reflexion || {};
        const sp = ops?.spans || {};
        const ts = ops?.toolSurface || {};
        const mem = ops?.episodicMemory || null;
        const bs = ops?.branchSearch || {};
        const rk = ops?.actionRisk || null;
        const sal = ops?.salience || null;
        const comp = bs.complexity || { score: 20, tier: 'fast' };
        const tierInfo = TIER_META[comp.tier] || TIER_META.balanced;
        const gateInfo = GATE_META[flow?.verificationGate || 'none'] || GATE_META.none;

        const remPct = bg.remainingPct != null ? Number(bg.remainingPct) : 100;
        const cachePct = cache?.hitPct != null ? Number(cache.hitPct) : null;

        const sig = JSON.stringify([
            collapsed,
            Boolean(state.running),
            flow?.phase, flow?.stageIndex, flow?.verificationGate, flow?.totalSteps, flow?.modifiedFileCount,
            remPct, bg.usedTokens, bg.estimatedTurnsRemaining, bg.reserveStatus, bg.burnSpikes,
            cachePct, cache?.cacheReadTokens,
            comp.tier, comp.score, bs.totalBranches, bs.prunedCount, bs.backtracks, bs.evaluatorRecommended,
            mem?.totalEpisodes, mem?.recallHits, mem?.verifiedRecipes,
            rx.lessonCount, rx.rollbackAdvisories,
            sp.totalSpans, sp.p95Ms, sp.alertCount, (sp.slowest || []).map(x => `${x.name}:${x.durationMs}`),
            ts.totalTools, ts.schemaPct, ts.status,
            rk?.grade, rk?.highRiskCount, rk?.totalAssessed,
            sal?.prunedCalls, sal?.savedTokensEst,
        ]);
        if (sig === lastSig && !el.hidden)
            return;
        lastSig = sig;
        el.hidden = false;
        el.classList.toggle('is-collapsed', collapsed);
        el.classList.toggle('is-running', Boolean(state.running));

        const toggleBtn = h('button', {
            type: 'button',
            class: 'oc-toggle',
            'aria-expanded': String(!collapsed),
            title: collapsed ? '展开 Agent 架构遥测台' : '折叠 Agent 架构遥测台',
            onclick: () => {
                collapsed = !collapsed;
                saveCollapsed(collapsed);
                lastSig = '';
                update(state);
            },
        }, icon('down'));

        const head = h('div', { class: 'oc-head' },
            h('span', { class: 'oc-brand' },
                h('i', { class: 'oc-pulse', 'aria-hidden': 'true' }),
                h('span', null, 'AGENT OPS')),
            h('span', { class: `oc-tier is-${tierInfo.tone}`, title: (comp.reasons || []).join(' · ') || '动态复杂度路由' }, `${tierInfo.label} · ${comp.score ?? 20}`),
            h('span', { class: 'grow' }),
            h('span', { class: `oc-gate is-${gateInfo.tone}` }, gateInfo.label),
            toggleBtn);

        if (collapsed) {
            el.replaceChildren(head);
            return;
        }

        // 双环形 SVG 仪表：预算余量 + KV 前缀缓存
        const bgTone = bg.reserveStatus === 'reserve_low' ? 'bad' : bg.reserveStatus === 'caution' ? 'warn' : 'ok';
        const bgSub = bg.estimatedTurnsRemaining != null
            ? `剩 ${fmtTokens(bg.remainingTokens || 0)} · ~${bg.estimatedTurnsRemaining} 轮`
            : bg.usedTokens > 0
                ? `已用 ${fmtTokens(bg.usedTokens)}`
                : '18% 验收预留护栏就绪';
        const cacheTone = cachePct == null ? 'muted' : cachePct >= 60 ? 'ok' : cachePct >= 25 ? 'info' : 'warn';
        const cacheSub = cache?.cacheReadTokens > 0
            ? `复用 ${fmtTokens(cache.cacheReadTokens)}${cache.savedUsd > 0 ? ` · 省 $${cache.savedUsd.toFixed(3)}` : ''}`
            : '前缀缓存待预热';

        const gauges = h('div', { class: 'oc-gauges' },
            svgGauge({ pct: remPct, label: 'PEVR 预算余量', valueText: `${Math.round(remPct)}%`, subText: bgSub, tone: bgTone }),
            svgGauge({ pct: cachePct ?? 0, label: 'KV 缓存命中', valueText: cachePct == null ? '--' : `${Math.round(cachePct)}%`, subText: cacheSub, tone: cacheTone }));

        // 5 阶段显式执行流水线迷你图
        const phase = String(flow?.phase || 'intake');
        const stageIdx = Number.isInteger(flow?.stageIndex) ? flow.stageIndex : 0;
        const visitedSet = new Set(Array.isArray(flow?.visited) ? flow.visited : []);
        const pipe = h('div', { class: 'oc-pipe', role: 'list', 'aria-label': '显式执行阶段' });
        FLOW_STAGES.forEach((st, idx) => {
            const stState = flow?.totalSteps ? resolveStageState(stageIdx, idx, phase, visitedSet) : 'pending';
            if (idx > 0) {
                const lit = Boolean(flow?.totalSteps) && (idx <= stageIdx || phase === 'complete');
                pipe.append(h('span', { class: `oc-pipe-line${lit ? ' lit' : ''}`, 'aria-hidden': 'true' }));
            }
            pipe.append(h('span', { class: `oc-pipe-node is-${stState}`, role: 'listitem' },
                h('i', { class: 'oc-pipe-dot', 'aria-hidden': 'true' }),
                h('span', null, st.label)));
        });

        // 2×2 架构遥测 Bento 卡片
        const tile = (title, val, sub, tone = '') => h('div', { class: `oc-tile${tone ? ` is-${tone}` : ''}` },
            h('span', { class: 'oc-tl' }, title),
            h('strong', { class: 'oc-tv mono' }, val),
            h('small', { class: 'oc-ts' }, sub));

        const bsTone = bs.prunedCount > 0 ? 'warn' : bs.evaluatorRecommended ? 'info' : bs.verifiedBranches > 0 ? 'ok' : '';
        const bsVal = `${bs.totalBranches || 1} 分支${bs.prunedCount ? ` / 剪 ${bs.prunedCount}` : ''}`;
        const bsSub = bs.evaluatorRecommended
            ? '建议独立 Evaluator 复核'
            : bs.backtracks > 0
                ? `已自动回溯 ${bs.backtracks} 次`
                : (bs.activeBranch?.label ? bs.activeBranch.label.slice(0, 20) : '线性方案健康');

        const memTone = mem?.recallHits > 0 ? 'ok' : mem?.totalEpisodes > 0 ? 'info' : '';
        const memVal = mem ? `${mem.totalEpisodes} 条经验` : '未启用';
        const memSub = mem
            ? (mem.recallHits > 0 ? `本会话召回 ${mem.recallHits} 次 · 配方 ${mem.verifiedRecipes}` : `已验配方 ${mem.verifiedRecipes} 条`)
            : '子 Agent 隔离上下文';

        const spTone = sp.alertCount > 0 || rx.rollbackAdvisories > 0 ? 'warn' : sp.totalSpans > 0 ? 'ok' : '';
        const spVal = sp.totalSpans > 0 ? `P95 ${sp.p95Ms || 0}ms` : '0 Spans';
        const spSub = `经验 ${rx.lessonCount || 0} · 护栏告警 ${sp.alertCount || 0}`;

        const tsTone = ts.status === 'overloaded' ? 'bad' : ts.status === 'elevated' ? 'warn' : 'ok';
        const tsVal = ts.totalTools ? `${ts.totalTools} 工具` : '就绪';
        const tsSub = ts.totalTools ? `Schema ~${ts.schemaPct || 0}% · MCP ${ts.mcpCount || 0}` : '按需路由';

        const rkGrade = rk?.grade || 'A_SAFE';
        const rkTone = rkGrade === 'D_HIGH_BLAST' ? 'bad' : rkGrade === 'C_ELEVATED' ? 'warn' : rkGrade === 'B_MODERATE' ? 'info' : 'ok';
        const rkVal = rk?.totalAssessed ? `${rkGrade.split('_')[0]} 级 · 评估 ${rk.totalAssessed}` : 'A 级安全';
        const rkSub = rk?.highRiskCount ? `高影响 ${rk.highRiskCount} 次 · 峰值 ${rk.maxScore}` : (sal?.savedTokensEst ? `显著性提纯省 ~${fmtTokens(sal.savedTokensEst)}` : '零高危越界操作');

        const grid = h('div', { class: 'oc-grid' },
            tile('LATS 假设树', bsVal, bsSub, bsTone),
            tile('跨会话情景记忆', memVal, memSub, memTone),
            tile('反思 & Span', spVal, spSub, spTone),
            tile('风险门禁 & 提纯', rkVal, rkSub, rkTone),
            tile('工具面健康度', tsVal, tsSub, tsTone));

        // 最慢 Span 瀑布微条（仅当有耗时记录时渲染）
        const slowest = Array.isArray(sp.slowest) ? sp.slowest.slice(0, 3) : [];
        let spansEl = null;
        if (slowest.length) {
            const maxMs = Math.max(1, ...slowest.map(s => Number(s.durationMs) || 1));
            spansEl = h('div', { class: 'oc-spans' },
                h('div', { class: 'oc-spans-h' }, '热点调用耗时（Top Spans）'),
                ...slowest.map(s => {
                    const pctW = Math.max(6, Math.round(((Number(s.durationMs) || 0) / maxMs) * 100));
                    return h('div', { class: 'oc-span-row' },
                        h('span', { class: 'oc-span-n mono', title: s.target || s.name }, s.name),
                        h('div', { class: 'oc-span-bar' }, h('i', { style: `width:${pctW}%` })),
                        h('span', { class: 'oc-span-ms mono' }, `${s.durationMs}ms`));
                }));
        }

        const actions = h('div', { class: 'oc-actions' },
            onArch && h('button', { type: 'button', class: 'oc-act is-primary', onclick: () => onArch() }, icon('flow'), '拓扑图'),
            onContext && h('button', { type: 'button', class: 'oc-act', onclick: () => onContext() }, icon('pulse'), '控制室'),
            onTeam && h('button', { type: 'button', class: 'oc-act', onclick: () => onTeam() }, icon('layers'), '团队'),
            onTrajectory && h('button', { type: 'button', class: 'oc-act', onclick: () => onTrajectory() }, icon('chart'), '轨迹'));

        el.replaceChildren(head, gauges, pipe, grid, ...(spansEl ? [spansEl] : []), actions);
    }

    return { el, update };
}
