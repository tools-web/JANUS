import { call } from './api.js';
import { h, icon, locName } from './dom.js';
import { confirmDialog, openDialog, toast } from './ui.js';
import { formScope, formAdditions, oldFormSnapshot, usableInput } from './workflow-form.js';

const btn = (title, css, onclick) => h('button', { class: 'btn sm ' + css, type: 'button', onclick }, title);
const note = text => h('div', { class: 'wfp-note' }, text);
const section = (title, ...nodes) => h('section', { class: 'wfp-group' }, h('h4', null, title), ...nodes);
const confirm = (title, message, ok) => confirmDialog({ title, message, ok, danger: true, defaultCancel: true });

function openSheet(title, trigger, intro, valid = () => true) {
    let closed = false, busy = false;
    const content = h('div', { class: 'wfp-content' });
    const status = h('div', { class: 'wfp-status', role: 'status', 'aria-atomic': 'true' });
    const back = btn('返回', 'wfp-return', () => close());
    const body = h('div', { class: 'wfp-sheet' }, intro, content,
        h('div', { class: 'wfp-footer' }, status, back));
    const close = openDialog({ title, body, containKeys: true, onClose() {
        closed = true;
        if (trigger.isConnected && !trigger.disabled && !trigger.closest('.leaving')) trigger.focus();
    } });
    body.closest('.dialog')?.setAttribute('aria-label', title);
    back.focus();
    const active = () => !closed && valid() && trigger.isConnected;
    const message = text => { status.textContent = text; };
    async function run(label, action) {
        if (!active() || busy) return;
        busy = true;
        message(label);
        const focus = document.activeElement;
        try {
            content.inert = true;
            const success = await action();
            if (success) {
                if (!closed) close();
                toast(success);
            } else if (active()) message('');
        } catch (error) {
            const text = error.message || '操作未完成，请重新打开后重试。';
            if (active()) message(text);
            else toast(text, 'error');
        } finally {
            busy = false;
            content.inert = false;
            if (active() && focus?.isConnected && !focus.disabled) focus.focus({ preventScroll: true });
        }
    }
    return { active, run, content, message };
}

// Only create a text node for a saved value when the user asks to see it.
// Checked by default on reuse only when the destination is still empty.
function selectionList(meta, data, mode, existing = []) {
    const rows = [], options = [];
    const list = h('div', { class: 'wfp-rows' });
    const stops = data.pauseBefore;
    const flags = h('input', { type: 'checkbox', checked: true, class: 'wfp-flags' });
    if (stops.length) rows.push(h('label', { class: 'wfp-row' }, flags, icon('checkpoint'),
        h('span', null, '第 ' + stops.map(i => i + 1).join('、') + ' 步前复核')));
    for (const [index, value] of data.fields) {
        const f = meta[index];
        const blocked = mode !== 'save' && existing[index] !== '';
        const name = f.label || f.name;
        const check = h('input', { type: 'checkbox', disabled: blocked,
            checked: !blocked && mode === 'reuse', class: 'wfp-choice' });
        options.push({ index, check, value });
        const row = h('label', { class: 'wfp-row' }, check, h('span', { dir: 'auto' }, name),
            h('small', null, blocked ? '已有内容，跳过' : value.length + ' 字符'));
        const preview = h('pre', { dir: 'auto', hidden: true, tabindex: '0' });
        const reveal = btn('查看', 'ghost wfp-reveal', () => {
            preview.hidden = !preview.hidden;
            preview.textContent = preview.hidden ? '' : value;
            reveal.textContent = preview.hidden ? '查看' : '收起';
            reveal.setAttribute('aria-expanded', String(!preview.hidden));
            reveal.setAttribute('aria-label', reveal.textContent + '「' + name + '」');
        });
        reveal.setAttribute('aria-expanded', 'false');
        reveal.setAttribute('aria-label', '查看「' + name + '」');
        rows.push(h('div', { class: 'wfp-item' }, row, reveal, preview));
    }
    list.replaceChildren(...rows);
    function selected() {
        return { fields: options.filter(o => !o.check.disabled && o.check.checked).map(o => [o.index, o.value]),
            pauseBefore: flags.checked ? stops : [] };
    }
    function watch(button) {
        const sync = () => {
            const now = selected();
            button.disabled = !(now.fields.length || now.pauseBefore.length);
        };
        list.addEventListener('change', sync);
        sync();
    }
    return { list, selected, watch };
}

// This sheet has access to the form only. It cannot submit a workflow,
// change plugins or permissions, start a session, or dispatch a command.
export function openFormPreset({ workflow, project, trigger, fields, read, valid, apply, canSave }) {
    const intro = h('div', { class: 'wfp-intro' },
        h('strong', { title: project, dir: 'auto' }, icon('folder'), locName(project) || project),
        h('span', { dir: 'auto' }, workflow.name));
    const sheet = openSheet('项目预设', trigger, intro, valid);
    let scope, state;
    const filter = source => {
        const { values, pauseBefore } = read();
        return formAdditions(fields, values, workflow.steps.length, pauseBefore, source);
    };
    function reuse(data, old) {
        const candidate = filter(data);
        if (!data.fields.length && !candidate.pauseBefore.length)
            return [note('这份预设中的复核点均已选中。'), forget(old)];
        const form = selectionList(fields, { fields: data.fields, pauseBefore: candidate.pauseBefore },
            old ? 'legacy' : 'reuse', read().values);
        const use = btn('应用到表单', 'primary wfp-apply', () => void sheet.run('正在核对…', async () => {
            if (old) old.unchanged();
            else {
                const latest = await call('forms.read', scope.key, scope.definition);
                if (state.revision !== latest.revision) throw new Error('项目预设已变化，请重新打开。');
            }
            if (!sheet.active()) return;
            const additions = filter(form.selected());
            if (!additions.fields.length && !additions.pauseBefore.length) throw new Error('没有可填入的空项。');
            apply(additions);
            return '已填入 ' + additions.fields.length + ' 项，新增 ' + additions.pauseBefore.length + ' 个复核点。请核对后再运行。';
        }));
        form.watch(use);
        const retained = data.pauseBefore.length - candidate.pauseBefore.length;
        return [form.list, retained > 0 && note('已保留 ' + retained + ' 个相同的复核点。'),
            h('div', { class: 'wfp-actions' }, use, forget(old))];
    }
    function forget(old) {
        const what = old ? '旧输入' : '项目预设';
        return btn('移除' + what, 'ghost wfp-remove', () => void sheet.run('', async () => {
            if (!await confirm('移除这份' + what + '？', '只移除当前项目中这个工作流的' + what + '。已填内容、会话和运行记录不变。', '移除') || !sheet.active()) return;
            if (old) old.remove();
            else await call('forms.remove', scope.key, state.revision);
            return '已移除' + what;
        }));
    }
    function savePanel() {
        const { values, pauseBefore } = read();
        const available = fields.flatMap((field, i) => usableInput(field, values[i]) ? [[i, values[i]]] : []);
        if (!available.length && !pauseBefore.length)
            return section('保存当前选择', note('先在运行窗口填写常用内容或点旗标，再来选择要保存的项目。'));
        const overwrite = !!(state.preset || state.changed);
        const form = selectionList(fields, { fields: available, pauseBefore }, 'save');
        const save = btn(overwrite ? '替换预设…' : '保存预设', 'primary wfp-save', () => void sheet.run('正在保存…', async () => {
            const data = form.selected();
            if (overwrite && !await confirm('替换这份预设？', '仅保留本次选中的输入和复核点。原预设中没有勾选的内容会被移除。', '替换')) return;
            if (!sheet.active()) return;
            const fresh = read();
            if (data.fields.some(([i, value]) => fresh.values[i] !== value) ||
                data.pauseBefore.some(i => !fresh.pauseBefore.includes(i))) throw new Error('表单已变化，请重新打开预设。');
            await call('forms.save', scope.key, scope.definition, state.revision, data);
            return '项目预设已加密保存在本机';
        }));
        form.watch(save);
        return section('保存当前选择', note('只保存勾选项。输入默认不选，请勿保存密钥或密码。'), form.list,
            h('div', { class: 'wfp-actions' }, save));
    }
    void sheet.run('正在读取…', async () => {
        const panels = [];
        if (canSave) {
            try {
                scope = await formScope(workflow, project, fields);
                if (!sheet.active()) return;
                state = await call('forms.read', scope.key, scope.definition);
                if (!sheet.active()) return;
                if (state.changed) panels.push(section('模板已变化',
                    note('旧预设不再适用，可以移除或用当前选择替换。'), forget(null)));
                if (state.preset) panels.push(section('已保存 · ' + new Date(state.preset.saved).toLocaleDateString(),
                    note('只填空项，保留已有文字和旗标。应用后仍需手动运行。'), ...reuse(state.preset, null)));
                panels.push(savePanel());
            } catch (error) {
                panels.push(section('预设暂不可用', note(error.message || '无法读取项目预设。')));
            }
        }
        try {
            const old = oldFormSnapshot(localStorage, workflow.id, project, fields);
            if (old.found) panels.push(section('旧版上次输入',
                note('同项目、同名工作流的旧记录，无法核验模板版本。请先查看，再勾选要填入的空项。'),
                ...(old.fields.length ? reuse({ fields: old.fields, pauseBefore: [] }, old) :
                    [note('没有匹配的可用字段。'), forget(old)])));
            else if (old.count === null) panels.push(note('旧输入记录格式异常，已原样保留。'));
        } catch { panels.push(note('无法访问旧版输入记录。')); }
        sheet.content.replaceChildren(...panels, canSave
            ? note('每个项目的同一工作流可保存一份预设。本机加密保存，不含模型、权限、插件、报告模板选择和附件。')
            : note('这个工作流没有可复用的项目预设。'));
    });
}

export function openFormStorage(trigger) {
    const sheet = openSheet('工作流表单数据', trigger,
        note('按类别管理此配置下所有项目的记录。这里的操作不会修改模板、会话、运行记录或草稿。'));
    function card(title, detail, count, clear, css) {
        const label = count === null ? '格式异常' : count + ' 份';
        const button = btn('清除全部' + title + '…', 'ghost ' + css, () => void sheet.run('', async () => {
            const question = count === null ? '清除无法读取的' + title + '？' : '清除全部 ' + count + ' 份' + title + '？';
            if (!await confirm(question, '将删除所有项目的' + title + '。此操作无法撤销。', '清除全部') || !sheet.active()) return;
            await clear();
            return '已清除全部' + title;
        }));
        return section(title + ' · ' + label, note(detail), count !== 0 && button);
    }
    void sheet.run('正在统计…', async () => {
        const panels = [];
        try {
            const { count, revision } = await call('forms.summary');
            panels.push(card('项目预设', '仅包含手动保存的输入和复核点，已用本机加密服务保存。', count,
                () => call('forms.clear', revision), 'wfp-clear-presets'));
        } catch (error) { panels.push(section('项目预设暂不可用', note(error.message))); }
        try {
            const old = oldFormSnapshot(localStorage);
            panels.push(card('旧输入', '旧版曾在本机浏览器存储中自动保留未加密的上次输入。现在已停止写入新记录。',
                old.count, old.clear, 'wfp-clear-legacy'));
        } catch { panels.push(note('无法访问旧版输入记录。')); }
        if (sheet.active()) sheet.content.replaceChildren(...panels);
    });
}
