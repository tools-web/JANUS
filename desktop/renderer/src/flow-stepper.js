// 2.51.0：桌面实时 Agent 执行状态机阶段流水线组件（Flow Stepper）
// 消费后端 AgentFlowMachine.snapshot()，以极简磨砂胶囊实时呈现 5 阶段执行进度（探索 → 规划 → 实施 → 验收 → 完成）、
// 确定性验收门禁状态与改动物件数；空会话或零步骤时自动隐藏，零视觉冗余。
import { h, icon } from './dom.js';

export const FLOW_STAGES = Object.freeze([
    { id: 'explore', label: '探索', icon: 'search' },
    { id: 'plan', label: '规划', icon: 'list' },
    { id: 'execute', label: '实施', icon: 'code' },
    { id: 'verify', label: '验收', icon: 'shield-check' },
    { id: 'complete', label: '完成', icon: 'check' },
]);

export const TIER_META = {
    fast: { label: '极速', tone: 'ok' },
    balanced: { label: '均衡', tone: 'info' },
    deep_reasoning: { label: '深度推理', tone: 'accent' },
    tree_search: { label: '树搜索', tone: 'warn' },
};

export const VERIFY_BADGES = {
    none: { cls: 'muted', text: '尚未验收' },
    unverified: { cls: 'warn', text: '待验收' },
    passed: { cls: 'ok', text: '验收通过' },
    failed: { cls: 'bad', text: '验收失败' },
};

/** 计算某阶段节点状态：'done' | 'active' | 'recovery' | 'pending' */
export function resolveStageState(stageIndex, idx, phase, visitedSet) {
    if (phase === 'complete') return idx < FLOW_STAGES.length ? 'done' : 'pending';
    if (idx === 4 || (idx === 3 && stageIndex < 3)) return 'pending';
    if (phase === 'recovery' && idx === 2)
        return 'recovery';
    if (idx === stageIndex)
        return 'active';
    if (idx < stageIndex || visitedSet.has(FLOW_STAGES[idx].id))
        return 'done';
    return 'pending';
}

// Both the conversation and the side panel must agree about which stages
// were actually reached. Finishing a read-only turn never implies a test ran.
export function phaseTrack(flow = {}, compact = false) {
    const { phase, stageIndex = 0, visited = [], verificationGate, totalSteps } = flow ?? {};
    const seen = new Set(visited);
    const cls = compact ? 'oc-pipe' : 'jfs';
    const track = h('span', { class: compact ? cls : 'jfs-track', role: 'list', 'aria-label': '执行阶段' });
    FLOW_STAGES.forEach(({ id, label }, i) => {
        const state = !totalSteps ? 'pending'
            : id === 'verify' && verificationGate === 'failed' ? 'recovery'
            : id === 'verify' && phase === 'complete' && verificationGate !== 'passed' ? 'skipped'
            : resolveStageState(stageIndex, i, phase, seen);
        if (i) {
            const lit = totalSteps && (i <= stageIndex || phase === 'complete');
            track.append(h('span', { class: (compact ? 'oc-pipe-line' : 'jfs-conn') + (lit ? ' lit' : ''), 'aria-hidden': 'true' }));
        }
        track.append(h('span', { class: `${cls}-node is-${state}`, role: 'listitem', 'data-stage': id,
            'data-state': state, 'aria-current': state === 'active' ? 'step' : null },
            h('i', { class: cls + '-dot', 'aria-hidden': 'true' }), h('span', { class: compact ? null : 'jfs-lbl' }, label)));
    });
    return track;
}

export function createFlowStepper({ onInspect } = {}) {
    let lastSig = '';
    const el = h('button', {
        type: 'button',
        class: 'janus-flow-stepper no-drag',
        hidden: true,
        'aria-label': 'Agent 执行阶段流水线（点击查看执行轨迹与诊断）',
        title: 'Agent 显式执行流水线 · 点击打开轨迹与诊断面板（Alt+J）',
        onclick: () => onInspect?.(),
    });

    function update(flow, { running = false } = {}) {
        if (!flow || !Number(flow.totalSteps)) {
            if (!el.hidden) {
                el.hidden = true;
                lastSig = '';
            }
            return;
        }
        const phase = String(flow.phase || 'intake');
        const stageIndex = Number.isInteger(flow.stageIndex) ? flow.stageIndex : 0;
        const gate = String(flow.verificationGate || 'none');
        const files = Number(flow.modifiedFileCount || 0);
        const steps = Number(flow.totalSteps || 0);
        const alerts = Array.isArray(flow.alerts) ? flow.alerts : [];
        const visited = Array.isArray(flow.visited) ? flow.visited : [];
        const sig = `${phase}|${stageIndex}|${gate}|${files}|${steps}|${running ? 1 : 0}|${alerts.map(a => a.code).join(',')}|${visited.join(',')}|${flow.nextAction}`;
        if (sig === lastSig && !el.hidden)
            return;
        lastSig = sig;
        el.hidden = false;
        el.classList.toggle('is-running', Boolean(running));
        el.classList.toggle('is-recovery', phase === 'recovery');
        el.classList.toggle('is-complete', phase === 'complete' && !running);

        const track = phaseTrack(flow);
        const meta = h('span', { class: 'jfs-meta' });
        const vb = gate === 'none' ? null : VERIFY_BADGES[gate];
        if (vb)
            meta.append(h('span', { class: `jfs-pill is-${vb.cls}` }, vb.text));
        if (files > 0)
            meta.append(h('span', { class: 'jfs-chip' }, `${files} 文件`));
        meta.append(h('span', { class: 'jfs-chip muted' }, `${steps} 步`));
        if (alerts.length) {
            const topAlert = alerts[0];
            meta.append(h('span', { class: 'jfs-alert', title: topAlert.message }, icon('alert'), topAlert.code === 'VERIFY_DEBT' ? '待跑检' : topAlert.code === 'EXPLORE_STALL' ? '待收敛' : '复核建议'));
        }

        const lead = h('span', { class: 'jfs-lead' },
            icon(phase === 'recovery' ? 'refresh' : phase === 'complete' ? 'check' : 'pulse'),
            h('span', null, phase === 'recovery' ? '待修复' : running ? '执行中' : '进度'));
        el.replaceChildren(lead, track, meta);
        const label = phase === 'recovery' ? '等待修复' : FLOW_STAGES[stageIndex]?.label ?? phase;
        el.setAttribute('aria-label', [label, vb?.text, `${steps} 步`, '查看运行记录（Alt+J）'].filter(Boolean).join('，'));
        el.title = [label, vb?.text, flow.nextAction, '查看运行记录（Alt+J）'].filter(Boolean).join('\n');
    }

    return { el, update };
}
