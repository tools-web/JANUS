// 2.56.0：全局底部 AI Pulse 遥测状态栏（Linear × Cursor × Windsurf 级 IDE 底部控制条）
// 常驻于主列底部，零额外 IPC 轮询，直接消费当前会话实时状态：
// 1. 左侧：呼吸脉动状态点（就绪 / 执行中 / 待确认）+ 5 阶段流水线阶段徽章 + 动态复杂度档位；
// 2. 中部：内联 PEVR 上下文余量进度条（点击直开 /context 控制室）+ KV 前缀缓存命中率 + 动作风险护盾 + 情景记忆/显著性提纯节省；
// 3. 右侧：一键直达多智能体团队（Alt+T）、右栏 Agent Ops 遥测台（Ctrl+J）与 Studio 外观工作室（Alt+P）。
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

const TIER_SHORT = {
    fast: 'Fast',
    balanced: 'Balanced',
    deep_reasoning: 'Deep',
    tree_search: 'LATS',
};

export function createStudioStatusBar({ onContext, onArch, onTeam, onTrajectory, onOps, onAppearance } = {}) {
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
        const usedPct = remPct != null ? 100 - remPct : null;
        const cachePct = cache?.hitPct != null ? Math.round(cache.hitPct) : null;
        const riskGrade = rk?.grade || 'A_SAFE';
        const model = String(st?.model || '').split('/').pop() || '';
        const proj = loc ? locName(loc) : (st?.cwd ? locName(st.cwd) : '');

        const sig = JSON.stringify([
            mode, phase, comp?.tier, remPct, bg?.reserveStatus, cachePct, riskGrade, rk?.highRiskCount,
            mem?.totalEpisodes, mem?.recallHits, sal?.savedTokensEst, model, proj, version,
        ]);
        if (sig === lastSig && el.childNodes.length)
            return;
        lastSig = sig;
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
                class: `ssb-chip is-phase${phase === 'recovery' ? ' is-warn' : phase === 'complete' ? ' is-ok' : ''}`,
                title: '当前显式执行状态机阶段 · 点击打开 Agent Ops 遥测台（Ctrl+J）',
                onclick: () => onOps?.(),
            }, icon('pulse'), h('span', null, PHASE_LABEL[phase] || phase)));
        }
        if (comp?.tier && view) {
            left.append(h('span', { class: `ssb-tag is-${comp.tier === 'tree_search' ? 'warn' : comp.tier === 'deep_reasoning' ? 'accent' : 'muted'}`, title: `动态复杂度路由：${comp.score ?? 20}/100` }, TIER_SHORT[comp.tier] || comp.tier));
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
                    class: `ssb-chip ssb-meter-btn is-${bgTone}`,
                    title: `PEVR 上下文预算余量 ${remPct}%（已用 ${fmtTokens(bg.usedTokens || 0)}）· 点击打开 /context 控制室`,
                    onclick: () => onContext?.(),
                },
                    h('span', { class: 'ssb-meter', 'aria-hidden': 'true' },
                        h('i', { style: `width:${Math.max(4, usedPct)}%` })),
                    h('span', { class: 'mono' }, `余 ${remPct}%`)));
            }
            if (cachePct != null) {
                mid.append(h('button', {
                    type: 'button',
                    class: `ssb-chip${cachePct >= 60 ? ' is-ok' : ''}`,
                    title: `Prefix Cache 命中 ${cachePct}% · 点击打开轨迹诊断（Alt+J）`,
                    onclick: () => onTrajectory?.(),
                }, h('span', { class: 'mono' }, `⚡ KV ${cachePct}%`)));
            }
            if (rk && rk.totalAssessed > 0) {
                const rm = RISK_META[riskGrade] || RISK_META.A_SAFE;
                mid.append(h('button', {
                    type: 'button',
                    class: `ssb-chip is-${rm.tone}`,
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
            mid.append(h('span', { class: 'ssb-muted ssb-hide-sm' }, '状态机 · PEVR 预算 · LATS 假设树 · 情景记忆 · 风险门禁'));
        }

        const right = h('div', { class: 'ssb-group ssb-right' });
        if (model) {
            right.append(h('span', { class: 'ssb-muted mono ssb-hide-md', title: `当前模型：${st?.model || model}` }, model));
        }
        if (onArch) {
            right.append(h('button', { type: 'button', class: 'ssb-btn is-arch', title: '打开 JANUS Architecture Studio 拓扑指挥台（Alt+G）', onclick: () => onArch() }, icon('flow'), h('span', null, '架构图')));
        }
        if (onTeam) {
            right.append(h('button', { type: 'button', class: 'ssb-btn', title: '多智能体协作团队（Alt+T）', onclick: () => onTeam() }, icon('layers'), h('span', null, '团队')));
        }
        if (onOps && view) {
            right.append(h('button', { type: 'button', class: 'ssb-btn', title: '切换右栏 Agent Ops 遥测台（Ctrl+J）', onclick: () => onOps() }, icon('panel'), h('span', null, '遥测')));
        }
        if (onAppearance) {
            right.append(h('button', { type: 'button', class: 'ssb-btn', title: 'Studio 外观工作室（Alt+P）', onclick: e => onAppearance(e.currentTarget) }, icon('palette'), h('span', null, '外观')));
        }

        el.replaceChildren(left, mid, right);
    }

    return { el, update };
}
