import { fmtTokens, h, icon } from './dom.js';
import { CHECK_LABELS, phaseTrack, TIER_META, VERIFY_BADGES } from './flow-stepper.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COLLAPSE_KEY = 'janus.opsCockpit.collapsed.v1';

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

    for (const segment of ['track', 'arc']) {
        const circle = document.createElementNS(SVG_NS, 'circle');
        circle.setAttribute('class', 'oc-ring-' + segment);
        circle.setAttribute('cx', '27');
        circle.setAttribute('cy', '27');
        circle.setAttribute('r', String(r));
        if (segment === 'arc') {
            circle.setAttribute('stroke-dasharray', circ.toFixed(2));
            circle.setAttribute('stroke-dashoffset', offset.toFixed(2));
        }
        svg.append(circle);
    }

    return h('div', { class: `oc-gauge is-${tone}`, title: [label, valueText, subText].join(' · ') },
        h('div', { class: 'oc-ring-wrap' },
            svg,
            h('span', { class: 'oc-ring-val mono' }, valueText || `${Math.round(clamped)}%`)),
        h('div', { class: 'oc-gauge-copy' },
            h('span', { class: 'oc-gauge-lbl' }, label),
            h('small', { class: 'oc-gauge-sub' }, subText || '就绪')));
}

function verificationHistory(spec, gate, badge, expanded) {
    if (gate === 'none' || !(spec?.revision || spec?.oracleTotal)) return null;
    const checks = spec.recentChecks ?? [];
    const fresh = gate !== 'unverified' && spec.oracleTotal;
    const stale = spec.staleChecks ? `${spec.staleChecks} 项结果已过期` : '';
    const passed = spec.passedChecks?.map(key => CHECK_LABELS[key] || '检查').join('、');
    const summary = h(checks.length ? 'summary' : 'div', {
        class: `oc-evidence is-${badge.cls}`, 'data-action': 'evidence',
    }, icon(gate === 'passed' ? 'shield-check' : gate === 'failed' ? 'alert' : 'clock'),
    h('b', { role: 'status' }, spec.pendingChecks ? `${spec.pendingChecks} 项待重跑` : badge.text),
    h('span', null, fresh ? `近期通过 ${spec.oraclePassed}/${spec.oracleTotal} 次` : stale || '修改后尚未运行检查'),
    checks.length ? icon('down') : null);
    if (!checks.length) return summary;
    return h('details', { class: 'oc-history', open: expanded }, summary,
        passed && h('div', { class: 'oc-proof' }, icon('check'), '当前通过 · ' + passed),
        stale && fresh && h('div', { class: 'oc-proof' }, icon('clock'), stale + '，未计入验收'),
        h('ol', { 'aria-label': '最近的验收记录，按时间倒序' }, checks.map(run => {
            const current = run.revision === spec.revision;
            const date = new Date(run.at);
            return h('li', { class: current ? '' : 'is-old' },
                h('time', { title: date.toLocaleString() }, date.toTimeString().slice(0, 8)),
                h('strong', null, CHECK_LABELS[run.check] ?? '检查'),
                h('span', null, current ? '当前修改' : '此前版本'),
                h('b', { class: run.passed ? 'is-ok' : 'is-bad' }, run.passed ? '通过' : '失败'));
        })));
}

export function createOpsCockpit({ onContext, onArch, onTeam, onTrajectory } = {}) {
    let collapsed = readCollapsed();
    let lastSig = '', current, historyOpen = false;
    const el = h('section', { class: 'ops-cockpit', 'aria-label': '运行概览', hidden: true });

    function update(state) {
        current = state;
        const { agentOps: ops, flowState: flow, cacheSavings: cache } = state ?? {};
        if (!ops && !flow?.totalSteps && !cache) {
            el.hidden = true;
            lastSig = '';
            historyOpen = false;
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
        const spec = ops?.specOracle;
        const gate = flow?.verificationGate ?? spec?.checkGate ?? 'none';
        const badge = VERIFY_BADGES[gate] ?? VERIFY_BADGES.none;
        const remPct = bg.remainingPct ?? null, cachePct = cache?.hitPct ?? null;
        const pending = state.teamSummary?.active && state.teamSummary.review;
        const headKey = [collapsed, pending, Boolean(state.running), comp.tier, comp.score, comp.reasons, gate, !!flow?.totalSteps];
        const sig = JSON.stringify(collapsed ? headKey : [
            headKey, flow?.phase, flow?.stageIndex, flow?.visited, flow?.modifiedFileCount,
            bg.remainingTokens, remPct, bg.reserveStatus, cachePct, cache?.cacheReadTokens,
            bs.totalBranches, bs.prunedCount, bs.backtracks, bs.verifiedBranches, bs.activeBranch?.label, bs.evaluatorRecommended,
            mem?.totalEpisodes, mem?.recallHits, mem?.verifiedRecipes, rx.lessonCount, rx.rollbackAdvisories,
            sp.totalSpans, sp.p95Ms, sp.alertCount, sp.slowest, ts, rk?.grade, rk?.highRiskCount, rk?.totalAssessed,
            rk?.maxScore, sal?.savedTokensEst, spec?.revision, spec?.oraclePassed, spec?.oracleTotal, spec?.pendingChecks,
            spec?.passedChecks, spec?.staleChecks, spec?.recentChecks,
        ]);
        if (sig === lastSig && !el.hidden)
            return;
        lastSig = sig;
        el.hidden = false;
        el.classList.toggle('is-collapsed', collapsed);
        el.classList.toggle('is-running', Boolean(state.running));

        historyOpen = el.querySelector('.oc-history')?.open ?? historyOpen;
        const focused = el.contains(document.activeElement) ? document.activeElement.dataset.action : null;
        const toggleBtn = h('button', {
            type: 'button',
            class: 'oc-toggle', 'data-action': 'toggle',
            'aria-expanded': String(!collapsed),
            title: collapsed ? '展开运行概览' : '折叠运行概览',
            onclick: () => {
                collapsed = !collapsed;
                saveCollapsed(collapsed);
                lastSig = '';
                update(current);
            },
        }, icon('down'));

        const head = h('div', { class: 'oc-head' },
            h('span', { class: 'oc-brand' },
                h('i', { class: 'oc-pulse', 'aria-hidden': 'true' }),
                h('span', null, '运行概览')),
            (flow?.totalSteps || state.running) && h('span', { class: `oc-tier is-${tierInfo.tone}`, title: (comp.reasons || []).join(' · ') || '动态复杂度路由' }, `${tierInfo.label} · ${comp.score ?? 20}`),
            h('span', { class: 'grow' }),
            h('span', { class: `oc-gate is-${badge.cls}` }, flow?.totalSteps ? badge.text : state.running ? '准备中' : '就绪'),
            toggleBtn);

        if (collapsed) {
            el.replaceChildren(head);
            if (focused) toggleBtn.focus({ preventScroll: true });
            return;
        }

        // 双环形 SVG 仪表：预算余量 + KV 前缀缓存
        const bgTone = remPct == null ? 'muted' : bg.reserveStatus === 'reserve_low' ? 'bad' : bg.reserveStatus === 'caution' ? 'warn' : 'ok';
        const bgSub = bg.remainingTokens == null ? '暂无数据' : `剩余 ${fmtTokens(bg.remainingTokens)}`;
        const cacheTone = cachePct == null ? 'muted' : cachePct >= 60 ? 'ok' : cachePct >= 25 ? 'info' : 'warn';
        const cacheSub = cachePct == null ? '暂无数据' : `复用 ${fmtTokens(cache.cacheReadTokens || 0)}`;
        const pct = n => n == null ? '—' : Math.round(n) + '%';
        const gauges = h('div', { class: 'oc-gauges' },
            svgGauge({ pct: remPct, label: 'PEVR 预算余量', valueText: pct(remPct), subText: bgSub, tone: bgTone }),
            svgGauge({ pct: cachePct, label: 'KV 缓存命中', valueText: pct(cachePct), subText: cacheSub, tone: cacheTone }));
        const pipe = phaseTrack(flow, true);
        const evidence = verificationHistory(spec, gate, badge, historyOpen);

        const tile = (title, val, sub, tone = '') => h('div', {
            class: `oc-tile${tone ? ` is-${tone}` : ''}`, title: [title, val, sub].join(' · '),
        }, h('span', { class: 'oc-tl' }, title), h('strong', { class: 'oc-tv' }, val), h('small', { class: 'oc-ts' }, sub));

        const bsTone = bs.prunedCount > 0 ? 'warn' : bs.evaluatorRecommended ? 'info' : bs.verifiedBranches > 0 ? 'ok' : '';
        const bsVal = flow?.totalSteps ? `${bs.totalBranches ?? 0} 分支${bs.prunedCount ? ` / 已剪 ${bs.prunedCount}` : ''}` : '待开始';
        const bsSub = !flow?.totalSteps ? '运行后更新' : bs.evaluatorRecommended
            ? '建议独立复核'
            : bs.backtracks > 0
                ? `已自动回溯 ${bs.backtracks} 次`
                : (bs.activeBranch?.label ? bs.activeBranch.label.slice(0, 20) : '当前方案');

        const memTone = mem?.recallHits > 0 ? 'ok' : mem?.totalEpisodes > 0 ? 'info' : '';
        const memVal = mem ? `${mem.totalEpisodes} 条经验` : '未启用';
        const memSub = mem
            ? (mem.recallHits > 0 ? `本会话召回 ${mem.recallHits} 次 · 已验证 ${mem.verifiedRecipes}` : `已验证 ${mem.verifiedRecipes} 条`)
            : '独立上下文';

        const spTone = sp.alertCount > 0 || rx.rollbackAdvisories > 0 ? 'warn' : sp.totalSpans > 0 ? 'ok' : '';
        const spVal = sp.totalSpans > 0 ? `P95 ${sp.p95Ms || 0} ms` : '暂无调用';
        const spSub = `经验 ${rx.lessonCount || 0} · 提醒 ${sp.alertCount || 0}`;

        const tsTone = ts.status === 'overloaded' ? 'bad' : ts.status === 'elevated' ? 'warn' : 'ok';
        const tsVal = ts.totalTools ? `${ts.totalTools} 个工具` : '尚未加载';
        const tsSub = ts.totalTools ? `约 ${ts.schemaPct || 0}% · MCP ${ts.mcpCount || 0}` : '按需路由';

        const rkGrade = rk?.grade || 'A_SAFE';
        const rkTone = !rk?.totalAssessed ? '' : rkGrade === 'D_HIGH_BLAST' ? 'bad' : rkGrade === 'C_ELEVATED' ? 'warn' : rkGrade === 'B_MODERATE' ? 'info' : 'ok';
        const rkVal = rk?.totalAssessed ? `${rkGrade.split('_')[0]} 级 · 评估 ${rk.totalAssessed}` : '尚未评估';
        const rkSub = rk?.highRiskCount ? `高影响 ${rk.highRiskCount} 次 · 峰值 ${rk.maxScore}` : (sal?.savedTokensEst ? `约节省 ${fmtTokens(sal.savedTokensEst)}` : rk?.totalAssessed ? '无高影响操作' : '等待工具调用');

        const grid = h('div', { class: 'oc-grid' },
            tile('LATS 假设树', bsVal, bsSub, bsTone),
            tile('跨会话情景记忆', memVal, memSub, memTone),
            tile('工具耗时', spVal, spSub, spTone),
            tile('操作风险', rkVal, rkSub, rkTone),
            tile('工具占用', tsVal, tsSub, tsTone));

        // 最慢 Span 瀑布微条（仅当有耗时记录时渲染）
        const slowest = Array.isArray(sp.slowest) ? sp.slowest.slice(0, 3) : [];
        let spansEl = null;
        if (slowest.length) {
            const maxMs = Math.max(1, ...slowest.map(s => Number(s.durationMs) || 1));
            spansEl = h('div', { class: 'oc-spans' },
                h('div', { class: 'oc-spans-h' }, '耗时最长的调用'),
                ...slowest.map(s => {
                    const pctW = Math.max(6, Math.round(((Number(s.durationMs) || 0) / maxMs) * 100));
                    return h('div', { class: 'oc-span-row' },
                        h('span', { class: 'oc-span-n mono', title: s.name }, s.name),
                        h('div', { class: 'oc-span-bar' }, h('i', { style: `width:${pctW}%` })),
                        h('span', { class: 'oc-span-ms mono' }, `${s.durationMs}ms`));
                }));
        }

        const review = pending && onTeam ? h('button', { type: 'button', class: 'oc-review', 'data-action': 'review',
            onclick: () => onTeam('deliveries') }, icon('shield-check'), `${pending} 项交付待复核`,
            h('span', { class: 'grow' }), '查看交接', icon('right')) : null;
        const actions = h('div', { class: 'oc-actions' }, [
            [onArch, 'flow', '架构图'], [onContext, 'pulse', '上下文'], [onTeam, 'layers', '团队'], [onTrajectory, 'chart', '轨迹'],
        ].map(([run, glyph, label]) => run && h('button', { type: 'button', 'data-action': glyph,
            class: 'oc-act' + (run === onArch ? ' is-primary' : ''), onclick: () => run() }, icon(glyph), label)));

        el.replaceChildren(...[head, gauges, pipe, evidence, review, grid, spansEl, actions].filter(Boolean));
        if (focused) el.querySelector(`[data-action="${focused}"]`)?.focus({ preventScroll: true });
    }

    return { el, update };
}
