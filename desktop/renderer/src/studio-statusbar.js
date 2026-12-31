// One status bar shared by the start page and the session editor.
import { TIER_META } from './flow-stepper.js';
import { fmtTokens, h, icon, locName } from './dom.js';

const PHASE_LABEL = {
    intake: '就绪',
    explore: '探索',
    plan: '规划',
    execute: '实施',
    verify: '验收',
    recovery: '纠错',
    complete: '完成',
};

const RISK_META = {
    A_SAFE: { label: '风险 A · 安全', tone: 'ok' },
    B_MODERATE: { label: '风险 B · 常规', tone: 'info' },
    C_ELEVATED: { label: '风险 C · 留意', tone: 'warn' },
    D_HIGH_BLAST: { label: '风险 D · 高影响', tone: 'bad' },
};

export function createStudioStatusBar({ sendKey, onContext, onArch, onTeam, onTrajectory, onOps, onAppearance } = {}) {
    let lastSig = '';
    const el = h('footer', { class: 'studio-statusbar no-drag', role: 'status', 'aria-label': 'JANUS 实时遥测状态栏' });

    function update({ view = null, running = false, waiting = false, loc = '', version = '' } = {}) {
        const st = view?.state || null;
        const ops = st?.agentOps || null;
        const flow = st?.flowState || null;
        const cache = st?.cacheSavings || null;
        const bg = ops?.budget || null;
        const rk = ops?.actionRisk || null;
        const mem = ops?.episodicMemory || null;
        const sal = ops?.salience || null;
        const comp = ops?.branchSearch?.complexity || null;

        const mode = view ? (waiting ? 'waiting' : running ? 'running' : 'ready') : 'home';
        const phase = flow?.totalSteps ? String(flow.phase || 'explore') : '';
        const remPct = bg?.remainingPct != null ? Math.max(0, Math.min(100, Math.round(bg.remainingPct))) : null;
        const cachePct = cache?.hitPct != null ? Math.round(cache.hitPct) : null;
        const riskGrade = rk?.grade || 'A_SAFE';
        const model = String(st?.model || '').split('/').pop() || '';
        const proj = loc ? locName(loc) : (st?.cwd ? locName(st.cwd) : '');

        const ctrlEnter = !view && sendKey?.() === 'ctrl-enter';
        const sig = JSON.stringify([ctrlEnter,
            mode, phase, comp?.tier, comp?.score, remPct, bg?.usedTokens, bg?.reserveStatus, cachePct, riskGrade,
            rk?.totalAssessed, rk?.highRiskCount, sal?.prunedCalls, st?.model,
            mem?.totalEpisodes, mem?.recallHits, sal?.savedTokensEst, proj, version,
        ]);
        if (sig === lastSig && el.childNodes.length)
            return;
        lastSig = sig;
        const focused = el.contains(document.activeElement) && document.activeElement.dataset.action;
        el.dataset.state = mode;

        const left = h('div', { class: 'ssb-group ssb-left' });
        const pulseText = mode === 'waiting'
            ? '等待确认'
            : mode === 'running'
                ? 'Agent 运行中'
                : mode === 'home'
                    ? `JANUS${version ? ` v${version}` : ''} 就绪`
                    : 'Agent 就绪';
        left.append(
            h('span', { class: `ssb-status is-${mode}` },
                h('i', { class: 'ssb-dot', 'aria-hidden': 'true' }),
                h('span', null, pulseText)),
        );
        if (phase) {
            left.append(h('button', {
                type: 'button',
                'data-action': 'phase', class: `ssb-chip is-phase${phase === 'recovery' ? ' is-warn' : phase === 'complete' ? ' is-ok' : ''}`,
                title: '当前阶段 · 查看运行详情（Ctrl+J）',
                onclick: () => onOps?.(),
            }, icon('pulse'), h('span', null, PHASE_LABEL[phase] || phase)));
        }
        if (comp?.tier && view) {
            left.append(h('span', { class: `ssb-tag is-${comp.tier === 'tree_search' ? 'warn' : comp.tier === 'deep_reasoning' ? 'accent' : 'muted'}`, title: `动态复杂度路由：${comp.score ?? 20}/100` }, TIER_META[comp.tier]?.label || comp.tier));
        }
        if (proj) {
            left.append(h('span', { class: 'ssb-muted ssb-hide-sm', title: proj }, icon('folder'), h('span', null, proj)));
        }

        const mid = h('div', { class: 'ssb-group ssb-mid' });
        if (view) {
            if (remPct != null) {
                const bgTone = bg.reserveStatus === 'reserve_low' ? 'bad' : bg.reserveStatus === 'caution' ? 'warn' : 'ok';
                mid.append(h('button', {
                    type: 'button',
                    'data-action': 'budget', class: `ssb-chip ssb-meter-btn is-${bgTone}`,
                    title: `上下文剩余 ${remPct}%（已用 ${fmtTokens(bg.usedTokens || 0)}）· 点击打开 /context 控制室`,
                    onclick: () => onContext?.(),
                },
                    h('span', { class: 'ssb-meter', 'aria-hidden': 'true' },
                        h('i', { style: `width:${remPct}%` })),
                    h('span', { class: 'mono' }, `余 ${remPct}%`)));
            }
            if (cachePct != null) {
                mid.append(h('button', {
                    type: 'button',
                    'data-action': 'cache', class: `ssb-chip${cachePct >= 60 ? ' is-ok' : ''}`,
                    title: `上下文缓存命中 ${cachePct}% · 点击打开轨迹诊断（Alt+J）`,
                    onclick: () => onTrajectory?.(),
                }, h('span', { class: 'mono' }, `缓存 ${cachePct}%`)));
            }
            if (rk && rk.totalAssessed > 0) {
                const rm = RISK_META[riskGrade] || RISK_META.A_SAFE;
                mid.append(h('button', {
                    type: 'button',
                    'data-action': 'risk', 'aria-label': rm.label, class: `ssb-chip ssb-risk is-${rm.tone}`,
                    title: `动作风险护盾：已评估 ${rk.totalAssessed} 次工具调用 · 高影响 ${rk.highRiskCount || 0} 次`,
                    onclick: () => onContext?.(),
                }, icon('shield'), h('span', null, rm.label)));
            }
            if (mem && (mem.totalEpisodes > 0 || mem.recallHits > 0)) {
                mid.append(h('span', { class: 'ssb-muted ssb-hide-md', title: `跨会话项目情景记忆：${mem.totalEpisodes} 条 · 本会话召回 ${mem.recallHits} 次` },
                    icon('book'), h('span', { class: 'mono' }, `记忆 ${mem.totalEpisodes}`)));
            }
            if (sal && sal.savedTokensEst > 0) {
                mid.append(h('span', { class: 'ssb-muted ssb-hide-md', title: `显著性上下文提纯已压缩 ${sal.prunedCalls} 次大输出，约省 ${fmtTokens(sal.savedTokensEst)} tokens` },
                    h('span', { class: 'mono' }, `提纯省 ~${fmtTokens(sal.savedTokensEst)}`)));
            }
        }
        else {
            mid.append(h('span', { class: 'ssb-muted ssb-hide-sm' },
                ctrlEnter ? 'Ctrl + Enter 发送 · Enter 换行' : 'Enter 发送 · Shift + Enter 换行'));
        }

        const right = h('div', { class: 'ssb-group ssb-right' });
        if (model) {
            right.append(h('span', { class: 'ssb-muted mono ssb-hide-md', title: `当前模型：${st?.model || model}` }, model));
        }
        const actions = [
            [onArch, 'flow', '架构图', 'Alt+G'], [onTeam, 'layers', '团队', 'Alt+T'],
            [view && onOps, 'panel', '遥测', 'Ctrl+J'], [onAppearance, 'palette', '外观', 'Alt+P'],
        ];
        for (const [run, glyph, label, key] of actions) {
            if (run) right.append(h('button', {
                type: 'button', class: glyph === 'flow' ? 'ssb-btn is-arch' : 'ssb-btn',
                'aria-label': label, 'data-action': glyph, title: `${label}（${key}）`,
                onclick: glyph === 'palette' ? e => onAppearance(e.currentTarget) : () => run(),
            }, icon(glyph), h('span', null, label)));
        }
        el.replaceChildren(left, mid, right);
        if (focused) el.querySelector(`[data-action="${focused}"]`)?.focus({ preventScroll: true });
    }

    return { el, update };
}
