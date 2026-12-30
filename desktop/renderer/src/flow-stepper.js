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

const VERIFY_BADGES = {
    unverified: { cls: 'warn', text: '待验收' },
    passed: { cls: 'ok', text: '已验通过' },
    failed: { cls: 'bad', text: '验收未过' },
};

/** 计算某阶段节点状态：'done' | 'active' | 'recovery' | 'pending' */
export function resolveStageState(stageIndex, idx, phase, visitedSet) {
    if (phase === 'complete')
        return idx <= 4 ? 'done' : 'pending';
    if (phase === 'recovery' && idx === 2)
        return 'recovery';
    if (idx === stageIndex)
        return 'active';
    if (idx < stageIndex || visitedSet.has(FLOW_STAGES[idx].id))
        return 'done';
    return 'pending';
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
        const sig = `${phase}|${stageIndex}|${gate}|${files}|${steps}|${running ? 1 : 0}|${alerts.map(a => a.code).join(',')}|${visited.join(',')}`;
        if (sig === lastSig && !el.hidden)
            return;
        lastSig = sig;
        el.hidden = false;
        el.classList.toggle('is-running', Boolean(running));
        el.classList.toggle('is-recovery', phase === 'recovery');
        el.classList.toggle('is-complete', phase === 'complete' && !running);

        const visitedSet = new Set(visited);
        const track = h('span', { class: 'jfs-track' });
        FLOW_STAGES.forEach((st, idx) => {
            const state = resolveStageState(stageIndex, idx, phase, visitedSet);
            if (idx > 0) {
                const lit = idx <= stageIndex || phase === 'complete';
                track.append(h('span', { class: `jfs-conn${lit ? ' lit' : ''}`, 'aria-hidden': 'true' }));
            }
            track.append(
                h('span', { class: `jfs-node is-${state}`, 'data-stage': st.id, 'data-state': state },
                    h('i', { class: 'jfs-dot', 'aria-hidden': 'true' }),
                    h('span', { class: 'jfs-lbl' }, st.label)),
            );
        });

        const meta = h('span', { class: 'jfs-meta' });
        const vb = VERIFY_BADGES[gate];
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
            h('span', null, phase === 'recovery' ? '恢复纠错' : running ? '执行中' : '流水线'));
        el.replaceChildren(lead, track, meta);
        el.title = `当前阶段：${FLOW_STAGES[stageIndex]?.label ?? phase}${flow.nextAction ? `\n建议下一步：${flow.nextAction}` : ''}\n点击查看执行轨迹与诊断（Alt+J）`;
    }

    return { el, update };
}
