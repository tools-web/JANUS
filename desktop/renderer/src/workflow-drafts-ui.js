import { call } from './api.js';
import { h, icon, iconBtn } from './dom.js';
import { confirmDialog, openDialog } from './ui.js';

const titleOf = item => item.name || '未命名工作流';
const kind = { agent: 'AI 步骤', approval: '确认', command: '命令', parallel: '并行', review: '审查', route: '分支' };
const savedAt = item => new Date(item.saved).toLocaleString('zh-CN', { hour12: false });
const reason = err => String(err?.message ?? err);

function present(title, body, options) {
    const close = openDialog({ title, body, wide: true, containKeys: true, ...options });
    const dialog = body.closest('.dialog');
    dialog.classList.add('wfd-window');
    dialog.setAttribute('aria-label', title);
    return close;
}

// The editor is kept intact until the encrypted write is acknowledged.
export function keepWorkflowDraft(doc) {
    return new Promise(resolve => {
        let writing = false, alive = true, answer = null, revision;
        const label = h('input', { class: 'input', maxlength: 80, autocomplete: 'off', placeholder: '例如：等同事确认标题' });
        const leave = h('input', { type: 'checkbox' });
        const status = h('div', { class: 'wfd-status', role: 'status' });
        const retry = h('button', { class: 'btn sm', hidden: true, onclick: load }, '刷新');
        const cancel = h('button', { class: 'btn ghost', onclick: () => close() }, '取消');
        const save = h('button', { class: 'btn primary', disabled: true, onclick: commit }, '保存草稿');
        const body = h('div', { class: 'wfd-save' },
            h('p', { class: 'wfd-summary' }, titleOf(doc), ' · ' + doc.steps.length + ' 步'),
            h('p', null, '每次保存都会新增一份。步骤正文和命令随草稿在本机加密保存。不会运行流程，也不会更改原模板。'),
            h('label', { class: 'wfd-caption' }, '版本备注（选填）', label),
            h('label', { class: 'wfd-check' }, leave, '保存后关闭编辑器'),
            h('div', { class: 'wfd-line' }, status, retry),
            h('div', { class: 'wfd-actions' }, cancel, save));
        const close = present('存为工作流草稿', body, {
            beforeClose: () => !writing,
            onClose: () => { alive = false; resolve(answer); },
        });
        function problem(err) {
            save.disabled = true;
            retry.hidden = false;
            status.textContent = reason(err);
            status.classList.add('problem');
            retry.focus();
        }
        async function load() {
            retry.hidden = true;
            save.disabled = true;
            status.classList.remove('problem');
            status.textContent = '正在检查草稿…';
            try {
                const data = await call('drafts.workflow.list');
                if (!alive) return;
                revision = data.revision;
                if (data.items.length >= data.limit) throw new Error('草稿已满。请在工作流库的「草稿」里删除不再需要的版本。');
                status.textContent = '已有 ' + data.items.length + ' / ' + data.limit + ' 份 · 每份最多 256 KiB，合计 4 MiB';
                save.disabled = false;
            } catch (err) { if (alive) problem(err); }
        }
        async function commit() {
            if (!alive || writing || save.disabled) return;
            writing = true;
            label.disabled = leave.disabled = cancel.disabled = save.disabled = true;
            status.textContent = '正在加密保存…';
            try {
                await call('drafts.workflow.save', doc, label.value, revision);
                answer = { leave: leave.checked };
            } catch (err) { problem(err); }
            finally {
                writing = false;
                label.disabled = leave.disabled = cancel.disabled = false;
            }
            if (answer) close();
        }
        label.focus();
        void load();
    });
}

export function openWorkflowDrafts(opener, edit) {
    let alive = true, busy = false, opened = false, generation = 0, items = [], revision = '', selected = null;
    const desktop = window.matchMedia('(min-width: 721px)');
    const filter = h('input', { type: 'search', class: 'input', placeholder: '搜索名称或备注', 'aria-label': '搜索草稿', autocomplete: 'off' });
    const count = h('span', { class: 'wfd-count', role: 'status' });
    const list = h('div', { class: 'wfd-list', role: 'group', 'aria-label': '草稿版本' });
    const heading = h('div', { class: 'wfd-heading' });
    const base = h('select', { class: 'select', 'aria-label': '选择比较基准' });
    const changesOnly = h('input', { type: 'checkbox', checked: true });
    const changes = h('label', { class: 'wfd-check', hidden: true }, changesOnly, '只看变化');
    const steps = h('div', { class: 'wfd-steps', tabindex: 0, role: 'region', 'aria-label': '草稿步骤' });
    const status = h('div', { class: 'wfd-status', role: 'status', hidden: true });
    const refresh = iconBtn('refresh', '刷新草稿', () => void load());
    const quit = iconBtn('x', '关闭草稿', () => close());
    const back = h('button', { class: 'btn sm ghost wfd-back', onclick: toList }, '返回列表');
    const remove = h('button', { class: 'btn ghost wfd-remove', onclick: discard }, icon('trash'), '删除');
    const resume = h('button', { class: 'btn primary wfd-resume', onclick: reopen }, icon('edit'), '打开副本');
    const body = h('div', { class: 'wfd-library' },
        h('div', { class: 'wfd-head' }, back, h('strong', null, '工作流草稿'), count, h('span', { class: 'grow' }), refresh, quit),
        status,
        h('div', { class: 'wfd-body' },
            h('section', { class: 'wfd-nav' }, filter, list),
            h('section', { class: 'wfd-detail' }, heading,
                h('div', { class: 'wfd-compare' }, base, changes), steps,
                h('div', { class: 'wfd-foot' }, h('p', null, '副本只在编辑器中打开。保存时会新建个人模板，草稿仍保留。'),
                    h('div', { class: 'wfd-actions' }, remove, h('span', { class: 'grow' }), resume)))));
    const close = present('工作流草稿', body, {
        beforeClose: () => !busy,
        onClose() {
            alive = false;
            generation++;
            desktop.removeEventListener('change', adapt);
            if (!opened && opener.isConnected) opener.focus({ preventScroll: true });
        },
    });
    // CSS may already have hidden the focused element by the time the width changes.
    let lastFocus;
    body.addEventListener('focusin', e => { lastFocus = e.target; });
    function adapt() {
        if (!alive || busy || refresh.disabled) return;
        if (desktop.matches) {
            if (lastFocus === back) toList();
        } else if (lastFocus?.closest('.wfd-nav')) {
            body.classList.remove('show-detail');
            if (lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
        } else if (lastFocus?.closest('.wfd-detail') && selected) {
            body.classList.add('show-detail');
            if (lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
        }
    }
    desktop.addEventListener('change', adapt);
    function error(err) {
        status.textContent = reason(err);
        status.hidden = false;
        refresh.focus();
    }
    function lock(on) {
        busy = on;
        body.inert = on;
    }
    function toList() {
        body.classList.remove('show-detail');
        (list.querySelector('[aria-pressed=true]') ?? filter).focus();
    }
    function paintSteps(data) {
        const comparing = !!base.value;
        const rows = data.steps.filter(row => !comparing || !changesOnly.checked || row.notes.length);
        const notes = comparing ? h('div', { class: 'wfd-diff', role: 'status' },
            data.changes.length ? data.changes.join('、') + '已调整。' : '',
            '按步骤 ID 对齐，显示所选草稿相对基准的变化。') : null;
        const result = rows.map(row => h('div', { class: 'wfd-step' + (row.removed ? ' removed' : '') },
            h('span', { class: 'wfd-no' }, row.index),
            h('div', null, h('span', null, row.title || '未命名步骤'),
                row.notes.length ? h('small', null, row.notes.join(' · ')) : null),
            h('span', { class: 'wfd-kind' }, kind[row.kind])));
        steps.replaceChildren(...[notes, ...result].filter(Boolean));
        if (!rows.length) steps.append(h('p', null, '步骤没有变化。'));
        steps.scrollTop = 0;
    }
    async function inspect() {
        const seq = ++generation;
        changesOnly.onchange = null;
        changes.hidden = !base.value;
        steps.textContent = '正在读取步骤…';
        status.hidden = true;
        try {
            const result = await call('drafts.workflow.inspect', selected.key, base.value || null, revision);
            if (seq !== generation || !alive) return;
            changesOnly.onchange = () => paintSteps(result);
            paintSteps(result);
        } catch (err) {
            if (seq !== generation || !alive) return;
            steps.textContent = '未能读取这份草稿。';
            error(err);
        }
    }
    function choose(item, explicit) {
        selected = item;
        body.classList.toggle('empty', !item);
        for (const child of list.children)
            if (child.dataset.key) child.setAttribute('aria-pressed', String(child.dataset.key === item?.key));
        if (!item) {
            generation++;
            body.classList.remove('show-detail');
            changesOnly.onchange = null;
            heading.replaceChildren();
            base.replaceChildren();
            steps.replaceChildren();
            return;
        }
        heading.replaceChildren(h('h4', null, titleOf(item)), item.label ? h('p', null, item.label) : h('span'),
            h('small', null, savedAt(item) + ' · ' + item.steps + ' 步 · ' + item.inputs + ' 个输入 · ' +
                item.approvals + ' 次确认 · ' + item.commands + ' 个命令步骤'));
        base.replaceChildren(h('option', { value: '' }, '步骤概览'),
            ...items.filter(v => v.key !== item.key).map(v => h('option', { value: v.key },
                '对比 ' + (v.label || titleOf(v)) + ' · ' + savedAt(v))));
        base.disabled = items.length < 2;
        changesOnly.checked = true;
        changesOnly.onchange = null;
        if (explicit) {
            body.classList.add('show-detail');
            if (!desktop.matches) back.focus();
        }
        void inspect();
    }
    function filterList() {
        if (filter.disabled) return;
        const query = filter.value.trim().toLowerCase();
        const visible = items.filter(v => (titleOf(v) + ' ' + v.label).toLowerCase().includes(query));
        list.replaceChildren(...visible.map(item => h('button', {
            type: 'button', class: 'wfd-entry', 'data-key': item.key, onclick: () => choose(item, true),
        }, h('strong', null, titleOf(item)), item.label ? h('span', null, item.label) : null,
        h('small', null, savedAt(item) + ' · ' + item.steps + ' 步'))));
        if (!visible.length) list.append(h('p', { class: 'wfd-none' }, items.length ? '没有匹配的草稿。' : '还没有草稿。在工作流编辑器里点「存草稿」，或按 Ctrl+Shift+S。'));
        choose(visible.find(v => v.key === selected?.key) ?? visible[0], false);
    }
    async function load() {
        if (busy) return;
        const seq = ++generation;
        const content = body.querySelector('.wfd-body');
        content.inert = true;
        status.hidden = true;
        count.textContent = '正在读取…';
        refresh.disabled = true;
        try {
            const data = await call('drafts.workflow.list');
            if (!alive || seq !== generation) return;
            items = data.items;
            revision = data.revision;
            filter.disabled = false;
            count.textContent = items.length + ' / ' + data.limit;
            filterList();
        } catch (err) {
            if (!alive || seq !== generation) return;
            items = [];
            filter.disabled = true;
            revision = '';
            choose(null);
            list.replaceChildren();
            count.textContent = '读取失败';
            error(err);
        } finally {
            content.inert = false;
            refresh.disabled = false;
            if (alive && !status.hidden) refresh.focus();
            else if (alive && !body.classList.contains('show-detail')) filter.focus();
            else if (alive) (desktop.matches ? filter : back).focus();
        }
    }
    async function reopen() {
        if (!selected || busy) return;
        lock(true);
        try {
            const copy = await call('drafts.workflow.open', selected.key, revision);
            await edit(copy);
            opened = true;
            lock(false);
            close();
        } catch (err) { lock(false); error(err); }
    }
    async function discard() {
        if (!selected || busy) return;
        const item = selected;
        lock(true);
        const yes = await confirmDialog({
            title: '删除这份草稿？', ok: '删除草稿', defaultCancel: true, danger: true,
            message: (item.label || titleOf(item)) + ' · ' + savedAt(item) + '。删除后无法恢复，个人模板与其他草稿仍保留。',
        });
        if (!yes) { lock(false); remove.focus(); return; }
        try {
            await call('drafts.workflow.remove', item.key, revision);
            lock(false);
            body.classList.remove('show-detail');
            await load();
            if (alive && status.hidden) filter.focus();
        } catch (err) { lock(false); error(err); }
    }
    base.addEventListener('change', () => {
        body.classList.add('show-detail');
        base.focus({ preventScroll: true });
        void inspect();
    });
    filter.addEventListener('input', e => { if (!e.isComposing) filterList(); });
    filter.addEventListener('compositionend', filterList);
    filter.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown' && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            list.querySelector('button')?.focus();
        }
    });
    quit.focus();
    void load();
}
