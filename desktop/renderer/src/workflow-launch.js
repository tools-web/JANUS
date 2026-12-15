import { h, icon, isRemote, locLabel, locName } from './dom.js';
import { isLocalProfile, workflowWeight } from './workflow-mode.js';
import { supportsCheckpoints, workflowDefinition } from './workflow-target.js';
import { createRoutePreview } from './workflow-route-ui.js';

/** Only the explicit launch selection is sent. Never change a shared template. */
export function createCheckpointPicker(workflow, previous) {
    const choices = new Set(), imported = new Set();
    const buttons = [], controls = [];
    const definition = workflowDefinition(workflow);
    if (!supportsCheckpoints(workflow)) return { controls, options: () => ({}) };
    const steps = workflow.steps;
    if (previous?.id === workflow.id && previous.steps?.length === steps.length &&
        steps.every((s, i) => previous.steps[i].id === s.id && previous.steps[i].kind === s.kind)) {
        for (const i of previous.pauseBefore ?? []) if (Number.isInteger(i) && steps[i]) choices.add(i);
    }
    const label = h('strong', { role: 'status' });
    function sync() {
        label.textContent = choices.size ? `已选 ${choices.size} 个复核点` : '步骤前暂停';
        buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(choices.has(i))));
    }
    function preset(title, predicate) {
        const b = h('button', { type: 'button', class: 'wfl-preset', onclick: () => {
            choices.clear();
            imported.clear();
            steps.forEach((s, i) => { if (predicate(s, i)) choices.add(i); });
            sync();
        } }, title);
        controls.push(b);
        return b;
    }
    const header = h('div', { class: 'wfl-checkpoints' },
        h('div', { class: 'wfl-presets' }, label,
            steps.length > 1 && preset('逐步复核', (_, i) => i > 0),
            steps.some(s => s.kind === 'command') && preset('命令前', s => s.kind === 'command'),
            preset('清空', () => false)),
        h('p', null, '点旗标选择停点。逐步复核从第二步开始。暂停后可从任务收件箱继续。'));
    steps.forEach((step, i) => {
        const title = `第 ${i + 1} 步「${step.title}」执行前暂停`;
        const b = h('button', { type: 'button', class: 'wfl-mark', 'aria-label': title, title,
            onclick: () => {
                imported.delete(i);
                if (choices.has(i)) choices.delete(i); else choices.add(i);
                sync();
            } }, icon('checkpoint'));
        buttons.push(b);
        controls.push(b);
    });
    const selected = () => [...choices].sort((a, b) => a - b);
    const routePreview = steps.length > 1 || steps.some(s => s.next || s.kind === 'route')
        ? createRoutePreview(workflow, buttons, selected) : null;
    if (routePreview) controls.push(routePreview);
    sync();
    function merge(indexes) {
        for (const i of indexes) {
            if (!Number.isSafeInteger(i) || !steps[i] || choices.has(i)) continue;
            choices.add(i);
            imported.add(i);
        }
        sync();
    }
    function switchProject() {
        for (const index of imported) choices.delete(index);
        const removed = imported.size;
        imported.clear();
        sync();
        return removed;
    }
    return { header, buttons, controls, routePreview, merge, switchProject, selected, options: () => ({
        ...(choices.size ? { pauseBefore: selected() } : {}),
        ...(choices.size || workflow.scope === 'project' || workflow.scope === 'user'
            ? { expectedDefinition: definition } : {}),
    }) };
}

// The launch panel observes the original controls. It cannot dispatch a run,
// read a project, persist a draft or recreate the fields while someone types.
export function createWorkflowLaunch({ workflow, fields, project, template, form, steps, checkpoints, routePreview, preview, actions, read }) {
    const weight = workflowWeight(workflow);
    const commands = workflow.steps.filter(s => s.kind === 'command').length;
    const approvals = workflow.steps.filter(s => s.kind === 'approval').length;
    const decisions = workflow.steps.filter(s => s.kind === 'route').length;
    const counts = [`${weight.steps} 步`, commands && `${commands} 个命令节点`,
        approvals && `${approvals} 处确认`, decisions && `${decisions} 个选路节点`,
        weight.branches && `${weight.branches} 个并行分支`].filter(Boolean);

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
    const jump = h('button', { type: 'button', class: 'wfl-step-count',
        title: checkpoints ? '跳到步骤与复核点' : '跳到步骤列表',
        onclick: () => {
            const dest = checkpoints || steps;
            const control = dest.querySelector('button:not(:disabled)') || dest;
            if (control === dest) control.tabIndex = -1;
            control.focus({ preventScroll: true });
            dest.scrollIntoView({ block: 'start', behavior: 'instant' });
        } }, `${weight.steps} 步`, icon('down'));
    const status = h('div', { class: 'wfl-progress' }, jump, completion, locate);
    const overview = h('div', { class: 'wfl-overview' },
        h('div', { class: 'wfl-context' }, icon('folder'), folder),
        h('div', { class: 'wfl-context' }, icon('bot'), execution), status);
    const stage = h('span', { class: 'wfl-stage', role: 'status' });
    const rail = h('aside', { class: 'wfl-rail', 'aria-label': '步骤与检查结果' },
        h('div', { class: 'wfl-review' }, back, preview),
        h('div', { class: 'wfl-counts' }, icon('flow'), h('span', null, counts.join(' · ')), routePreview), checkpoints, steps);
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
        updateLabel(folder, loc ? `${isRemote(loc) ? '远程' : '本机'} · ${locName(loc) || locLabel(loc)}` : '待选择项目', loc || '待选择项目');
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
        jump.disabled = locate.disabled = back.disabled = Boolean(message);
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
