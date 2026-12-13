import { h, icon, isRemote, locLabel } from './dom.js';
import { isLocalProfile, workflowWeight } from './workflow-mode.js';

// The launch panel observes the original controls. It cannot dispatch a run,
// read a project, persist a draft or recreate the fields while someone types.
export function createWorkflowLaunch({ workflow, fields, project, template, form, steps, preview, actions, read }) {
    const weight = workflowWeight(workflow);
    const commands = workflow.steps.filter(s => s.kind === 'command').length;
    const approvals = workflow.steps.filter(s => s.kind === 'approval').length;
    const counts = [`${weight.steps} 步`, commands && `${commands} 个命令节点`,
        approvals && `${approvals} 处确认`, weight.branches && `${weight.branches} 个分支`].filter(Boolean);

    const folder = h('span', { class: 'wfl-value' });
    const execution = h('span', { class: 'wfl-value' });
    const completion = h('span', { role: 'status', 'aria-atomic': 'true' });
    const required = fields.filter(f => f.inp.required);
    let target = null, lastEdit = fields[0]?.el ?? project;
    for (const { el } of fields) el.addEventListener('focus', () => { lastEdit = el; });
    function edit() {
        const control = target?.disabled ? lastEdit : target ?? lastEdit;
        if (control.disabled) return;
        control.focus({ preventScroll: true });
        control.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
    const locate = h('button', { type: 'button', class: 'wfl-locate', onclick: edit }, '定位缺项', icon('down'));
    const back = h('button', { type: 'button', class: 'wfl-back', onclick: edit }, icon('edit'), '返回编辑');
    const status = h('div', { class: 'wfl-progress' },
        h('span', { class: 'wfl-step-count' }, `${weight.steps} 步`), completion, locate);
    const overview = h('div', { class: 'wfl-overview' },
        h('div', { class: 'wfl-context' }, icon('folder'), folder),
        h('div', { class: 'wfl-context' }, icon('bot'), execution), status);
    const stage = h('span', { class: 'wfl-stage', role: 'status' });
    const rail = h('aside', { class: 'wfl-rail', 'aria-label': '步骤与检查结果' },
        h('div', { class: 'wfl-review' }, back, preview),
        h('div', { class: 'wfl-counts' }, icon('flow'), counts.join(' · ')), steps);
    const body = h('div', { class: 'workflow-launch' }, overview,
        h('div', { class: 'wfl-content' }, form, rail),
        h('div', { class: 'actions' }, stage, actions));

    function updateLabel(node, text, title = text) {
        // Keep Chromium's native undo grouping intact during field edits.
        if (node.textContent !== text) {
            if (node.firstChild?.nodeType === 3) node.firstChild.data = text;
            else node.textContent = text;
        }
        if (node.title !== title) node.title = title;
    }
    function refresh() {
        const { loc, permission, profile, templateReady } = read();
        const model = profile ? `${isLocalProfile(profile) ? '本机' : '在线'} · ${profile.model}` : '默认服务';
        updateLabel(folder, loc ? `${isRemote(loc) ? '远程' : '本机'} · ${locLabel(loc)}` : '待选择项目', loc || '待选择项目');
        updateLabel(execution, `${permission} · ${model}`, [permission, profile?.name, model].filter(Boolean).join(' · '));

        const missing = required.filter(f => !f.el.value.trim());
        const count = required.length + 1 + Number(Boolean(template));
        const waiting = Boolean(template && !templateReady);
        const pending = missing.length + Number(!loc) + Number(waiting);
        const [control, label] = !loc ? [project, '项目']
            : waiting && !template.disabled ? [template, '报告模板']
            : [missing[0]?.el, missing[0]?.inp.label || missing[0]?.inp.name];
        target = control;
        updateLabel(completion, `必填 ${count - pending} / ${count}`, template ? '包括项目和必选模板' : '包括项目');
        status.classList.toggle('complete', pending === 0);
        if (locate.hidden !== !target) locate.hidden = !target;
        if (target && locate.title !== `定位到「${label}」`) {
            locate.title = `定位到「${label}」`;
            locate.setAttribute('aria-label', locate.title);
        }
    }
    function phase(message = '') {
        locate.disabled = back.disabled = Boolean(message);
        stage.textContent = message;
    }
    function reveal() {
        refresh();
        preview.hidden = false;
        // Keep the error itself visible, including on a short, single-column screen.
        const result = preview.querySelector('.workflow-preflight-issue.error') ?? preview.querySelector('.workflow-preflight-status');
        result?.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    refresh();
    return { body, refresh, phase, reveal };
}
