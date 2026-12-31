// 2.57.0：JANUS Architecture Studio（可视交互式 Agent 运行时架构拓扑指挥台 · Alt+G / /arch）
// 纯零依赖原生 DOM + 12 栏液态玻璃 Bento + 交互式 9 节点运行时拓扑图（LangGraph Studio × Windsurf × Linear 风格）：
// 1. 9 节点有向执行管线图（点击任意节点实时下钻详情与状态）；
// 2. 规范验收预言机（Spec Oracle φ / 溯源哈希 / A2A 信封）与 LATS 假设树分支视图；
// 3. PEVR 预算燃速火花柱状图与 KV Prefix Cache 命中视图；
// 4. 跨会话情景记忆库与 T0–T3 动作风险分布雷达。
import { call } from './api.js';
import { fmtTokens, h, icon, iconBtn, svg } from './dom.js';
import { CHECK_LABELS } from './checks.js';
import { openDialog } from './ui.js';

// The grid order is also the keyboard order and the order of the first eight edges.
const gradeTone = risk => !risk.grade ? 'info' : risk.grade === 'D_HIGH_BLAST' ? 'bad' : risk.grade === 'C_ELEVATED' ? 'warn' : 'ok';
const reserveTone = bg => bg.remainingPct == null ? 'info'
    : bg.reserveStatus === 'reserve_low' ? 'bad' : bg.reserveStatus === 'caution' ? 'warn' : 'ok';
const remaining = bg => bg.remainingPct == null ? '暂无记录' : `剩余 ${Math.round(bg.remainingPct)}%`;
const tokens = count => count == null ? '—' : fmtTokens(count);
const percent = value => value == null ? '—' : Math.round(value) + '%';

function buildNodes(data) {
    const fl = data.flow || {}, bg = data.budget || {}, rx = data.reflexion || {}, sp = data.spans || {};
    const ts = data.toolSurface || {}, em = data.episodicMemory || {}, bs = data.branchSearch || {};
    const rk = data.actionRisk || {}, sal = data.salience || {}, spec = data.specOracle || {};
    const comp = bs.complexity || {}, alerts = sp.alertCount ?? sp.middleware?.alertCount;
    const gate = spec.checkGate || fl.verificationGate;
    const validation = { failed: '检查失败', passed: '已验证', unverified: '改动待复测', none: '暂无验证' };
    const node = (title, badge, tone, desc, metrics) => ({ title, badge, tone, desc, metrics });
    return [
        node('任务路由', comp.tier ? `${comp.tier} · ${comp.score ?? '—'}` : '等待评估',
            comp.tier === 'tree_search' ? 'warn' : comp.tier === 'deep_reasoning' ? 'accent' : 'info',
            '根据任务复杂度选择推理强度与可用工具。工具定义本身也会占用上下文。',
            [['复杂度', comp.score == null ? '—' : comp.score + ' / 100'], ['推荐强度', comp.recommendedEffort],
                ['可用工具 / 定义占比', `${ts.totalTools ?? '—'} / ${percent(ts.schemaPct)}`]]),
        node('跨会话记忆', `${em.totalEpisodes ?? 0} 条 · 召回 ${em.recallHits ?? 0}`, em.recallHits ? 'ok' : 'info',
            '按工作区保留经过验证的检查方式与修复记录，后续任务可按关键词和文件名召回。',
            [['项目经验', em.totalEpisodes], ['已验证配方', em.verifiedRecipes], ['本次召回', em.recallHits]]),
        node('方案分支 · LATS', `${bs.totalBranches ?? 0} 条 · 剪枝 ${bs.prunedCount ?? 0}`, bs.prunedCount ? 'warn' : 'accent',
            '并列跟踪候选方案。遇到持续失败的分支时可回溯，选择其他方案继续验证。',
            [['已验证 / 总分支', `${bs.verifiedBranches ?? 0} / ${bs.totalBranches ?? 0}`],
                ['剪枝 / 回溯', `${bs.prunedCount ?? 0} / ${bs.backtracks ?? 0}`], ['独立复核', bs.evaluatorRecommended ? '建议复核' : '—']]),
        node('验收与交接', spec.exhausted ? '修复超限' : spec.scopeDriftCount ? '超出范围' : validation[gate] || '暂无验证',
            spec.exhausted || gate === 'failed' ? 'bad' : spec.scopeDriftCount || gate === 'unverified' ? 'warn' : gate === 'passed' ? 'ok' : 'info',
            '只接受当前工作区版本的检查。同一目录里的队员再改文件后，先前通过的结果需要重新验证。',
            [['累计通过 / 运行', `${spec.oraclePassed ?? 0} / ${spec.oracleTotal ?? 0}`], ['修复乘数 φ', spec.repairMultiplier],
                ['超出范围 / A2A 交接', `${spec.scopeDriftCount ?? 0} / ${spec.handoffCount ?? 0}`]]),
        node('动作分级 · T0–T3', rk.grade?.replaceAll('_', ' ') || '暂无记录', gradeTone(rk),
            '按操作影响范围统计只读、写入、外部执行和高影响动作。',
            [['风险等级', rk.grade], ['已评估 / 高影响', `${rk.totalAssessed ?? 0} / ${rk.highRiskCount ?? 0}`], ['最高分', rk.maxScore]]),
        node('并行调度与耗时', sp.totalSpans ? `P95 ${sp.p95Ms} ms` : '暂无记录', alerts ? 'warn' : 'info',
            '跟踪工具调用和中间件耗时。对比中位数与 P95，可以判断延迟是否集中在少数调用。',
            [['调用跨度', sp.totalSpans], ['P50 / P95（毫秒）', sp.totalSpans ? `${sp.p50Ms} / ${sp.p95Ms}` : '—'], ['告警', alerts]]),
        node('工具输出压缩', sal.savedTokensEst ? `约省 ${tokens(sal.savedTokensEst)}` : '尚未压缩', sal.prunedCalls ? 'ok' : 'info',
            '长输出优先保留错误、断言、代码差异和首尾信息。节省的 Token 数为估算值。',
            [['压缩次数', sal.prunedCalls], ['折叠行数', sal.omittedLines], ['节省 Token', tokens(sal.savedTokensEst)]]),
        node('执行流程', fl.phase ? `${fl.phase} · ${fl.totalSteps ?? 0} 步` : '等待任务',
            fl.verificationGate === 'failed' ? 'bad' : fl.verificationGate === 'unverified' ? 'warn' : 'info',
            '跟踪探索、规划、实施、验收、恢复和完成。改动后尚未验证时，流程会提示先补齐检查。',
            [['阶段 / 步数', `${fl.phase || '—'} / ${fl.totalSteps ?? 0}`], ['修改文件', fl.modifiedFileCount], ['验收状态', validation[fl.verificationGate]]]),
        node('复盘与预算', remaining(bg), reserveTone(bg),
            '根据最近轮次的实际消耗估算剩余轮数，留出验证和交接空间。上下文压缩和缓存会影响估算。',
            [['预算 / 预计剩余轮数', `${percent(bg.remainingPct)} / ${bg.estimatedTurnsRemaining ?? '—'}`],
                ['复盘 / 经验', `${rx.critiquesIssued ?? 0} / ${rx.lessonCount ?? 0}`], ['每轮平均 Token', tokens(bg.avgBurnPerTurn)]]),
    ];
}

const box = (cls, ...children) => h('div', { class: 'as-' + cls }, children);
const pill = (tone, label) => h('span', { class: `as-pill is-${tone} mono` }, label);
const dot = tone => h('i', { class: 'as-dot is-' + tone, 'aria-hidden': 'true' });
const empty = text => h('p', { class: 'as-empty' }, text);
const tile = (glyph, title, mark, ...content) => h('section', { class: 'as-card as-span-' + (glyph ? 4 : 8) },
    box('card-h', h('span', { class: 'as-card-title' }, glyph ? icon(glyph) : dot('accent'), title), mark), content);

function drawTopologySvg(count) {
    const gradient = svg('linearGradient', { id: 'as-edge-grad', x2: '100%', y2: '100%' },
        svg('stop', { offset: '0%', 'stop-color': '#38bdf8' }), svg('stop', { offset: '100%', 'stop-color': '#8b5cf6' }));
    const edges = [], point = i => [150 + i % 3 * 300, 55 + Math.floor(i / 3) * 110];
    for (let from = 0; from < count; from++) {
        const to = from === count - 1 ? 2 : from + 1; // Feedback from the budget to the planner.
        const [x, y] = point(from), [u, v] = point(to), cx = (x + u) / 2;
        const route = y === v ? 'L' : `C ${cx} ${y + 52}, ${cx} ${v - 52},`;
        edges.push(svg('path', { d: `M ${x} ${y} ${route} ${u} ${v}`, 'data-from': from, 'data-to': to }));
    }
    return svg('svg', { class: 'as-svg', viewBox: '0 0 900 330', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
        svg('defs', {}, gradient), ...edges);
}

function topology(nodes, index, mark, remember) {
    const graph = drawTopologySvg(nodes.length);
    const inspector = h('div', { class: 'as-inspector', 'aria-live': 'polite' });
    const step = i => String(i + 1).padStart(2, '0');
    const controls = nodes.map((n, i) => h('button', {
        type: 'button', class: 'as-node is-' + n.tone, title: n.title + ' · ' + n.badge,
        onclick: () => choose(i), onkeydown(e) {
            const delta = { ArrowDown: 3, ArrowUp: -3, ArrowLeft: -1, ArrowRight: 1 }[e.key];
            if (!delta || !controls[i + delta]) return;
            e.preventDefault();
            controls[i + delta].focus();
            choose(i + delta);
        },
    }, box('node-top', h('span', { class: 'as-node-step mono' }, 'NODE ' + step(i)), dot(n.tone)),
    box('node-title', n.title), box('node-badge mono', n.badge)));

    function choose(i) {
        remember(i);
        const n = nodes[i];
        controls.forEach((el, j) => {
            el.classList.toggle('is-selected', i === j);
            el.setAttribute('aria-pressed', String(i === j));
        });
        for (const path of graph.children) if (path.localName === 'path')
            path.classList.toggle('lit', Number(path.dataset.from) === i || Number(path.dataset.to) === i);
        inspector.replaceChildren(
            box('insp-head', dot(n.tone), h('b', null, `${step(i)} · ${n.title}`), pill(n.tone, n.badge)),
            h('p', { class: 'as-insp-desc' }, n.desc),
            box('insp-metrics', n.metrics.map(([key, value]) => box('im', h('span', null, key), h('strong', { class: 'mono' }, value ?? '—')))));
    }
    choose(index);
    return tile(null, 'JANUS 运行时架构', mark,
        h('div', { class: 'as-canvas', role: 'group', 'aria-label': '运行时节点' }, graph, box('node-grid', controls)), inspector);
}

function branches(bs, spec) {
    const checks = spec.recentChecks || [];
    const status = { active: '进行中', verified: '已验证', pruned: '已剪枝', candidate: '候选' };
    const list = (bs.branches || []).slice(0, 4).map(b => box('branch is-' + b.status,
        h('span', { class: 'as-br-id mono' }, b.id), h('span', { class: 'as-br-lbl', title: b.label }, b.label),
        h('span', { class: 'as-br-st is-' + b.status }, status[b.status] || b.status)));
    return tile('flow', '方案与验收', pill('info', `φ ${spec.repairMultiplier ?? '—'}`),
        box('branch-list', list.length ? list : empty('任务产生候选方案后，在这里查看各分支进度。')),
        box('spec-foot', `累计通过 ${spec.oraclePassed ?? 0}/${spec.oracleTotal ?? 0} · 范围偏移 ${spec.scopeDriftCount ?? 0}`,
            h('span', { class: 'mono', title: spec.provenanceHash }, `A2A ${spec.handoffCount || 0}${spec.provenanceHash ? ' · #' + spec.provenanceHash.slice(0, 8) : ''}`)),
        box('branch-list', h('strong', null, '最近检查'),
            checks.length ? checks.map(c => {
                const expired = c.revision !== spec.revision;
                return box('branch', h('span', { class: 'as-br-lbl' }, CHECK_LABELS[c.check] || '检查'),
                    h('span', { class: 'mono' }, 'r' + c.revision),
                    expired ? pill('warn', '已过期') : c.passed ? pill('ok', '通过') : pill('bad', '失败'));
            }) : empty('暂无检查记录。')));
}

function usage(bg, kv) {
    const bars = bg.recentTokens || [], peak = Math.max(1, ...bars);
    const caption = bars.length ? `近 ${bars.length} 轮消耗 · 峰值 ${tokens(peak)} Token` : '暂无消耗记录';
    return tile('pulse', '预算与 KV 缓存', pill(reserveTone(bg), remaining(bg)),
        box('big-row', h('strong', { class: 'as-big mono' }, percent(kv.hitRatePct ?? kv.hitPct)),
            h('small', null, `缓存命中 · 平均 ${tokens(bg.avgBurnPerTurn)} Token / 轮`)),
        h('div', { class: 'as-spark', role: 'img', 'aria-label': caption },
            bars.map((value, i) => h('i', { class: i === bars.length - 1 ? 'lit' : '', title: `${value} Token`,
                style: `height:${value / peak * 100}%` }))), empty(caption));
}

function memory(em) {
    const recent = (em.recent || []).slice(0, 3);
    return tile('book', '跨会话记忆', pill('ok', `${em.totalEpisodes ?? 0} 条`),
        recent.length ? box('mem-list', recent.map(m => box('mem-row',
            h('span', { class: 'as-mem-k mono' }, m.kind === 'verify_recipe' ? '配方' : '修复'),
            h('span', { class: 'as-mem-t', title: m.verifyCmd || m.summary }, m.verifyCmd || m.summary))))
            : empty('暂无记录。这里显示当前工作区已保存的验证方式和修复经验。'));
}

function risk(rk, quick) {
    const tiers = [['T0_READ', '只读'], ['T1_SCOPED_WRITE', '受限写入'], ['T2_EXTERNAL_OR_EXEC', '执行或外呼'], ['T3_HIGH_BLAST', '高影响']];
    const counts = tiers.map(([key]) => rk.tierCounts?.[key] ?? 0);
    return tile('shield', '动作分布', pill(gradeTone(rk), rk.grade?.replaceAll('_', ' ') || '暂无评级'),
        box('risk-bar', counts.map((count, i) => count > 0 && h('i', { class: 't' + i, style: `flex:${count}`,
            title: `T${i} ${tiers[i][1]} · ${count}` }))),
        box('risk-leg mono', counts.map((count, i) => h('span', { class: i === 3 && count ? 'bad' : '', title: tiers[i][1] }, `T${i} · ${count}`))), quick);
}

export function openArchStudioModal({ sid = '', liveState, onContext, onTeam, onAppearance } = {}) {
    const root = h('div', { class: 'arch-studio' });
    const live = { flow: liveState?.flowState, kvCache: liveState?.cacheSavings, ...liveState?.agentOps };
    let selected = 0, close, data = live, generation = 0;

    function render(error = false) {
        const scored = data.grade && (data.userTurns || data.tools?.totalCalls);
        const status = !sid ? '架构预览' : error ? '刷新失败 · 保留上次记录'
            : scored ? `轨迹 ${data.grade} · ${data.score} 分` : '暂无轨迹评分';
        const quick = box('quick', [
            ['refresh', '刷新', refresh], ['pulse', '控制室', sid && onContext], ['layers', '团队', onTeam], ['palette', '外观', onAppearance],
        ].map(([glyph, label, run]) => run && h('button', { type: 'button', class: 'btn sm', onclick: e => {
            if (glyph === 'palette') return run(e.currentTarget);
            if (run !== refresh) close();
            run();
        } }, icon(glyph), label)));
        const focused = root.contains(document.activeElement);
        root.replaceChildren(
            topology(buildNodes(data), selected, pill(error ? 'warn' : 'accent', status), i => { selected = i; }),
            branches(data.branchSearch || {}, data.specOracle || {}), usage(data.budget || {}, data.kvCache || {}),
            memory(data.episodicMemory || {}), risk(data.actionRisk || {}, quick));
        if (focused) root.querySelector('.is-selected').focus({ preventScroll: true });
    }

    async function refresh() {
        if (!sid) return;
        const request = ++generation;
        try {
            const audit = await call('harness.trajectoryAudit', sid);
            if (request !== generation) return;
            if (!audit || audit.empty) return render(true);
            data = { ...live, ...audit };
            render();
        } catch {
            if (request === generation) render(true);
        }
    }
    render();
    close = openDialog({
        title: h('span', { class: 'as-heading' }, 'JANUS Architecture Studio · 运行时架构', iconBtn('x', '关闭', () => close())),
        message: '点击节点或使用方向键查看执行指标。刷新可获取当前会话的最新记录。',
        wide: true, body: root, onClose: () => { generation++; },
    });
    void refresh();
    return close;
}
