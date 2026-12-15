import { call } from './api.js';
import { h, icon, iconBtn } from './dom.js';
import { confirmDialog, openDialog, toast } from './ui.js';
import { keepWorkflowDraft } from './workflow-drafts-ui.js';
import { createEditHistory, editSummary, referenceWarnings, reorderWorkflow, workflowDraft } from './workflow-edit.js';

export function mountWorkflowEditor({ src, wf, generated, optimized, fromDraft, saved, loc, newId, inputsEl, stepsEl, graph, redraw, refresh, dispose }) {
    const builtin = src?.scope === 'builtin';
    const personal = src?.scope === 'user';
    const project = src?.scope === 'project';
    const mode = personal ? 'edit' : builtin ? 'override' : 'create';
    const incoming = !!(optimized || generated || (src && !personal && !builtin && !project));
    const baseline = optimized?.original ? workflowDraft(optimized.original, newId) : structuredClone(wf);
    const history = createEditHistory(wf, { incoming });
    const name = h('input', { class: 'input', 'aria-label': '工作流名称', value: wf.name, placeholder: '例如：文档交付核对' });
    const desc = h('textarea', { class: 'input wfe-description', 'aria-label': '工作流说明', rows: 1, placeholder: '简述这个流程的用途' });
    desc.value = wf.description;
    const tip = fromDraft ? '这份副本尚未写入个人库。保存会新建个人模板，原模板和草稿保持不变。'
        : builtin ? '保存为个人版本后可从模板菜单恢复默认。'
        : project ? '这是项目模板。保存会在个人库新建副本，项目文件保持原样。'
        : incoming && !optimized ? '保存到个人库。重名时会自动分配新的 ID。' : '';
    const editor = h('div', { class: 'wf-editor', role: 'region', 'aria-label': '工作流内容' },
        tip ? h('div', { class: 'wfe-tip' }, icon('info'), tip) : null,
        optimized ? h('div', { class: 'wf-opt' }, h('b', null, icon('wand'), optimized.runs ? '根据最近 ' + optimized.runs + ' 次运行提出的调整' : 'AI 建议的调整'),
            h('ul', null, (optimized.changes?.length ? optimized.changes : ['没有需要改的地方']).map(c => h('li', null, c)))) : null,
        h('div', { class: 'form-grid' }, h('label', null, '名称'), name, h('label', null, '说明'), desc),
        h('h4', null, '启动输入'), inputsEl, h('h4', null, '步骤'), stepsEl);
    let saving = false, settled = false, asking = false, composing = false, snapshot = null;
    const undo = iconBtn('undo', '撤销', () => travel('undo'));
    const redo = iconBtn('undo', '重做', () => travel('redo'), 'wfe-redo');
    const review = h('button', { class: 'btn sm ghost wfe-review', onclick: reviewChanges }, icon('list'), '查看改动');
    const draft = h('button', { class: 'btn sm ghost wfe-draft', title: '存为工作流草稿 (Ctrl+Shift+S)', onclick: keep },
        icon('archive'), '存草稿');
    const picker = h('select', { class: 'select wfe-jump', 'aria-label': '跳到步骤' });
    const state = h('span', { class: 'wfe-state', role: 'status' });
    const hints = h('button', { class: 'btn sm ghost wfe-hints', hidden: true, title: '定位需要核对的引用' });
    const alert = h('div', { class: 'wfe-alert', role: 'alert', hidden: true });
    const graphBtn = h('button', { class: 'btn sm ghost wfe-graph', 'aria-pressed': 'false', onclick: () => showGraph(!panel.classList.contains('show-graph')) }, icon('flow'), '流程图');
    const save = h('button', { class: 'btn primary wfe-save', title: '保存 (Ctrl+S)', onclick: () => persist(false) },
        fromDraft ? '新建个人模板' : builtin ? '保存为我的版本' : project ? '保存到个人库' : '保存');
    const copy = h('button', { class: 'btn ghost wfe-copy', onclick: () => persist(true), hidden: mode === 'create' }, '另存副本');
    const cancel = h('button', { class: 'btn ghost wfe-cancel', onclick: () => close() }, '取消');
    const panel = h('div', { class: 'wfe-panel' },
        h('div', { class: 'wfe-tools' }, h('div', { class: 'wfe-buttons' }, undo, redo), review, draft, h('span', { class: 'grow' }), picker, graphBtn),
        alert, h('div', { class: 'wf-grid2' }, editor, graph),
        h('div', { class: 'wfe-footer' }, state, hints, h('span', { class: 'grow' }), cancel, copy, save));

    let hintSteps = [], hintAt = 0;
    hints.addEventListener('click', () => {
        if (hintSteps.length) jump(hintSteps[hintAt++ % hintSteps.length]);
    });
    function checkReferences() {
        const warnings = referenceWarnings(wf);
        hintSteps = [...warnings.keys()].sort((a, b) => a - b);
        hintAt = 0;
        hints.hidden = !hintSteps.length;
        hints.replaceChildren(icon('alert'), hintSteps.length + ' 步待核对');
        for (const [i, step] of [...stepsEl.querySelectorAll('.wf-edit-step')].entries()) {
            const note = step.querySelector('.wfe-note');
            const text = [...(warnings.get(i) ?? [])].join(' ');
            if (!text) note?.remove();
            else if (note) note.textContent = text;
            else step.querySelector('.head').after(h('div', { class: 'wfe-note' }, text));
        }
    }

    function showGraph(active) {
        panel.classList.toggle('show-graph', active);
        graphBtn.setAttribute('aria-pressed', String(active));
        graphBtn.replaceChildren(icon(active ? 'edit' : 'flow'), active ? '编辑' : '流程图');
    }
    function jump(i, focus = true) {
        if (panel.classList.contains('show-graph')) showGraph(false);
        const target = stepsEl.children[i];
        if (!target) return;
        if (focus) target.querySelector('.head .input')?.focus({ preventScroll: true });
        const reduced = document.documentElement.dataset.motion === 'reduced'
            || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        target.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'center', inline: 'nearest' });
        target.classList.remove('flash');
        if (!reduced) { void target.offsetWidth; target.classList.add('flash'); }
    }
    function reviewChanges() {
        const items = editSummary(baseline, wf);
        if (!items.length) return toast('和原始内容一致');
        const done = openDialog({
            title: '本次改动', containKeys: true, onClose: () => review.focus(),
            body: h('div', { class: 'wfe-changes' }, items.map(item => h(item.removed ? 'div' : 'button', {
                class: 'wfe-change',
                onclick: item.removed ? undefined : () => {
                    done();
                    if (item.index != null) return jump(item.index);
                    showGraph(false);
                    (item.inputs ? inputsEl.querySelector('input,button') : name)?.focus();
                },
            }, h('span', null, item.label), item.note ? h('small', null, item.note) : null)),
            h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => done() }, '返回编辑'))),
        });
        document.querySelector('.overlay:not(.leaving) .wfe-changes button')?.focus();
    }

    let navigation;
    function paint() {
        const items = wf.steps.map(step => step.title || '未命名步骤');
        const key = JSON.stringify(items);
        if (navigation !== key) {
            picker.replaceChildren(h('option', { value: '' }, items.length + ' 步 · 快速跳转'),
                ...items.map((text, i) => h('option', { value: String(i) }, (i + 1) + '. ' + text)));
            navigation = key;
            // Keep visible route labels in step with title edits without
            // rebuilding fields under a user's caret.
            const titles = new Map(wf.steps.map((step, i) => [step.id, (i + 1) + '. ' + items[i]]));
            for (const option of stepsEl.querySelectorAll('.tgt option')) {
                if (titles.has(option.value)) option.textContent = titles.get(option.value);
            }
        }
        editor.toggleAttribute('data-uncommitted', history.dirty || saving);
        const label = saving ? '保存中…' : snapshot ? '已存草稿' : history.dirty ? '未保存' : !src ? '新工作流' : project ? '项目模板' : builtin ? '内置模板' : '个人模板';
        if (state.textContent !== label) state.textContent = label;
        state.classList.toggle('dirty', history.dirty);
        undo.disabled = !history.canUndo;
        redo.disabled = !history.canRedo;
        review.disabled = !history.dirty || (incoming && !history.canUndo && !optimized);
    }
    function record(field) {
        if (name.value !== wf.name.replace(/[\r\n]/g, '')) wf.name = name.value;
        if (desc.value !== wf.description.replace(/\r\n?/g, '\n')) wf.description = desc.value;
        if (!history.record(wf, field)) return;
        snapshot = null;
        alert.hidden = true;
        paint();
        refresh();
    }
    function travel(direction) {
        if (saving || composing) return;
        const scroll = editor.scrollTop;
        Object.assign(wf, history[direction]());
        snapshot = null;
        name.value = wf.name;
        desc.value = wf.description;
        alert.hidden = true;
        redraw();
        editor.scrollTop = scroll;
        paint();
        if (!panel.contains(document.activeElement) || document.activeElement.disabled)
            (direction === 'undo' ? redo : undo).focus();
    }
    function notice(result) {
        alert.hidden = false;
        alert.replaceChildren(icon('alert'), h('span', null, result.blocked));
        if (result.at != null) alert.append(h('button', { class: 'btn sm', onclick: () => jump(result.at) }, '去调整'));
    }
    function arrange(i, action) {
        const result = reorderWorkflow(wf, i, action, newId());
        if (result.blocked) return notice(result);
        wf.steps = result.steps;
        redraw();
        record();
        jump(result.focus);
        if (result.updated) toast('已同步 ' + result.updated + ' 处步骤引用', 'info', 2700, 'wf-links');
    }
    function beforeClose() {
        if (settled) return true;
        if (asking || saving) return false;
        if (!history.dirty) return true;
        asking = true;
        const opener = document.activeElement;
        void confirmDialog({
            title: snapshot ? '关闭编辑器？' : '放弃未保存的修改？',
            message: snapshot ? '当前内容已存为草稿，尚未写入模板。可从工作流库打开草稿副本。' : '关闭后无法撤销本次编辑。',
            ok: snapshot ? '关闭编辑器' : '放弃修改',
            cancel: '继续编辑', danger: true, defaultCancel: true,
        }).then(yes => {
            asking = false;
            if (yes) { settled = true; close(); }
            else (editor.contains(opener) || panel.contains(opener) ? opener : name).focus({ preventScroll: true });
        });
        return false;
    }
    async function keep() {
        if (saving || asking || composing || settled) return;
        const opener = document.activeElement;
        if (opener?.matches('.wf-input-row > .mono')) opener.blur();
        record();
        asking = true;
        panel.inert = true;
        editor.toggleAttribute('data-uncommitted', true);
        try {
            const savedDraft = await keepWorkflowDraft(structuredClone(wf));
            if (!savedDraft) return;
            snapshot = savedDraft;
            toast('草稿已保存在本机，可从「工作流 → 草稿」打开副本。');
            if (savedDraft.leave) { settled = true; close(); }
        } finally {
            asking = false;
            if (!settled) {
                panel.inert = false;
                paint();
                (panel.contains(opener) && opener.getClientRects().length ? opener : draft).focus({ preventScroll: true });
            }
        }
    }
    async function persist(asCopy) {
        if (saving || asking || composing || settled) return;
        // Ctrl+S does not blur a text field. Commit an in-progress variable
        // rename before validating and serializing the workflow.
        if (document.activeElement?.matches('.wf-input-row > .mono')) document.activeElement.blur();
        if (!name.value.trim()) {
            showGraph(false);
            name.focus();
            toast('请给工作流起个名字');
            return;
        }
        record();
        const data = { ...wf, name: wf.name.trim(), description: wf.description.trim() };
        if (asCopy || project) {
            data.id = wf.id ? wf.id + '-copy' : '';
            if (data.name === src?.name?.trim()) data.name += '（副本）';
        }
        saving = true;
        panel.inert = true;
        paint();
        try {
            const result = await call('workflows.save', data,
                asCopy ? { mode: 'create' } : { mode, revision: src?.revision }, loc);
            if (result?.conflict) {
                alert.hidden = false;
                alert.replaceChildren(icon('alert'), h('span', null, result.message));
                copy.hidden = false;
                return;
            }
            settled = true;
            close();
            toast(result?.created ? '已在个人库新建「' + result.name + '」' : '已保存');
            saved?.();
        } catch (e) {
            alert.hidden = false;
            alert.replaceChildren(icon('alert'), h('span', null, String(e?.message ?? e)));
        } finally {
            saving = false;
            if (!settled) { panel.inert = false; paint(); (copy.hidden ? save : copy).focus(); }
        }
    }

    picker.addEventListener('change', () => {
        if (picker.value !== '') jump(Number(picker.value));
        picker.value = '';
    });
    editor.addEventListener('focusout', () => { composing = false; history.split(); });
    editor.addEventListener('compositionstart', () => { composing = true; });
    editor.addEventListener('compositionend', () => { composing = false; });
    editor.addEventListener('input', e => {
        const separate = ['insertReplacementText', 'insertFromPaste', 'insertFromDrop', 'deleteByCut'].includes(e.inputType);
        record(separate ? null : e.target);
    });
    editor.addEventListener('change', e => record(e.target.matches('.wf-input-row > .mono') ? e.target : null));
    editor.addEventListener('click', () => record());
    panel.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.isComposing || composing || e.keyCode === 229 || e.altKey || !(e.ctrlKey || e.metaKey)) return;
        const key = e.key.toLowerCase();
        if (key === 's') {
            e.preventDefault();
            if (!e.repeat) void (e.shiftKey ? keep() : persist(false));
        } else if (['z', 'y'].includes(key) && !e.target.matches('input,textarea,[contenteditable]')) {
            e.preventDefault();
            travel(key === 'y' || e.shiftKey ? 'redo' : 'undo');
        }
    });
    const title = fromDraft ? '编辑草稿副本' : generated ? '检查 AI 生成的工作流' : optimized ? '检查 AI 优化建议' :
        personal || builtin || project ? '编辑「' + src.name + '」' : src?.id ? '导入工作流' : '新建工作流';
    const close = openDialog({ title, body: panel, wide: true, containKeys: true, beforeClose, onClose: () => {
        editor.removeAttribute('data-uncommitted');
        dispose();
    } });
    const dialog = panel.closest('.dialog');
    dialog.classList.add('xwide', 'wfe');
    dialog.setAttribute('aria-label', title);
    dialog.querySelector('h3').title = title;
    paint();
    name.focus();
    return { arrange, jump, notice, checkReferences };
}
