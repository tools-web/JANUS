import { h, icon } from './dom.js';
import { toast } from './ui.js';

const UNDO_MS = 20_000;
const UNDO_LIMIT = 5;

// The queue array survives a view refresh. Bind UI state to that object, not
// to a session name or to an index that a turn-end event may have consumed.
export function createInputQueue(root, {
    current, busy, paused, manual, toggleManual, sendKey, refresh, edit, hasDraft, focusDraft, hold, saving,
}) {
    const states = new WeakMap();
    const rows = new Map();
    let queue = null, lastHeader = '';
    const title = h('span', { class: 'iq-label' });
    const count = h('span', { class: 'iq-count' });
    const status = h('span', { class: 'iq-status', role: 'status' });
    const toggle = h('button', { class: 'iq-toggle', type: 'button', onclick: collapse },
        icon('down'), title, count);
    const autoBtn = h('button', {
        type: 'button', onclick: () => setManual(false),
        title: '每轮结束后按顺序接续。切换时不会立即发送。',
    }, '自动接续');
    const manualBtn = h('button', {
        type: 'button', onclick: () => setManual(true),
        title: '每次主动发送一条。切换时不会立即发送。',
    }, '逐条确认');
    const policy = h('div', { class: 'iq-policy', role: 'group', 'aria-label': '队列发送方式' }, autoBtn, manualBtn);
    const holdBtn = h('button', { type: 'button', class: 'iq-hold',
        title: '将排队的纯文本暂存在本机，重启后按 F7 取回',
        onclick: () => { const v = liveView(); if (v) hold?.(v); },
    }, icon('archive'), '暂存');
    const undo = h('button', {
        class: 'iq-undo', type: 'button', onclick: restore,
        title: '撤销最近一次移除（队列内 Ctrl+Z）', 'aria-keyshortcuts': 'Control+z',
    }, icon('undo'), '撤销移除');
    const list = h('ol', { class: 'iq-list', 'aria-label': '待发送的消息' });
    const feedback = h('span', { class: 'iq-feedback', role: 'status', 'aria-atomic': 'true' });
    root.classList.add('input-queue');
    root.replaceChildren(h('div', { class: 'iq-header' }, toggle, status, policy, undo, holdBtn), list, feedback);
    root.addEventListener('keydown', onKey);

    function liveView() {
        const v = current();
        return v && v.queue === queue && !saving?.(v.sid) ? v : null;
    }
    function collapse() {
        const v = liveView();
        if (!v || !queue.length) return;
        const state = states.get(queue);
        state.folded = !state.folded;
        render(v);
    }
    function setManual(next) {
        const v = liveView();
        if (!v || !queue.length || manual(v) === next) return;
        toggleManual(v);
        render(v);
    }
    function editItem(item) {
        const v = liveView();
        const index = v ? queue.indexOf(item) : -1;
        if (index < 0) return;
        if (hasDraft()) {
            toast('输入框里还有草稿或附件，请先处理。队列消息已保留。', 'info', 3200, 'queue-edit');
            focusDraft();
            return;
        }
        edit(v, index);
    }
    function move(item, delta) {
        const v = liveView();
        const index = v ? queue.indexOf(item) : -1;
        const next = index + delta;
        if (index < 0 || next < 0 || next >= queue.length) return;
        [queue[index], queue[next]] = [queue[next], item];
        render(v);
        rows.get(item).edit.focus();
        feedback.textContent = `已移到第 ${next + 1} 条，共 ${queue.length} 条`;
    }
    function forget(owner, state) {
        state.removed.length = 0;
        if (queue !== owner) return;
        const focused = document.activeElement === undo;
        const v = liveView();
        if (!v) return;
        render(v);
        if (focused && owner.length) toggle.focus();
        else if (focused) focusDraft();
    }
    function remove(item) {
        const v = liveView();
        const index = v ? queue.indexOf(item) : -1;
        if (index < 0) return;
        const owner = queue;
        const state = states.get(owner);
        state.removed.push({ item, index, after: owner[index + 1], before: owner[index - 1] });
        if (state.removed.length > UNDO_LIMIT) state.removed.shift();
        clearTimeout(state.timer);
        state.timer = setTimeout(() => forget(owner, state), UNDO_MS);
        owner.splice(index, 1);
        refresh(v);
        if (liveView() !== v) return;
        (rows.get(owner[index] ?? owner[index - 1])?.edit ?? undo).focus();
        feedback.textContent = `已移除第 ${index + 1} 条，剩余 ${owner.length} 条。20 秒内可撤销。`;
    }
    function restore() {
        const v = liveView();
        if (!v) return;
        const state = states.get(queue);
        const record = state.removed.pop();
        if (!record) return;
        if (!state.removed.length) clearTimeout(state.timer);
        // Follow surviving neighbours when the head has already been sent.
        const next = queue.indexOf(record.after), prev = queue.indexOf(record.before);
        const index = next >= 0 ? next : prev >= 0 ? prev + 1 : Math.min(record.index, queue.length);
        queue.splice(index, 0, record.item);
        state.folded = false;
        refresh(v);
        if (liveView() !== v) return;
        rows.get(record.item).edit.focus();
        feedback.textContent = `消息已恢复到第 ${index + 1} 条`;
    }
    function onKey(e) {
        if (e.isComposing || e.altKey || e.shiftKey || e.defaultPrevented || !liveView()) return;
        const mod = e.ctrlKey || e.metaKey;
        if (mod && e.key.toLowerCase() === 'z' && !undo.hidden) {
            e.preventDefault();
            if (!e.repeat) restore();
            return;
        }
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        const row = e.target.closest('.iq-row');
        if (!row) return;
        const index = Array.prototype.indexOf.call(list.children, row);
        const delta = e.key === 'ArrowUp' ? -1 : 1;
        if (rows.get(queue[index])?.el !== row) return;
        e.preventDefault();
        if (mod) move(queue[index], delta);
        else rows.get(queue[index + delta])?.edit.focus();
    }

    function makeRow(item) {
        const position = h('span', { class: 'iq-position' });
        const preview = String(item.text || '').slice(0, 300).replace(/\s+/g, ' ').trim();
        const attachments = item.atts?.length;
        const edit = h('button', {
            type: 'button', class: 'iq-edit', onclick: () => editItem(item),
            title: '放回输入框编辑 · ↑ ↓ 选择 · Ctrl + ↑ ↓ 排序',
            'aria-keyshortcuts': 'Control+ArrowUp Control+ArrowDown',
        }, position, h('span', { class: 'iq-preview', dir: 'auto' }, preview || '附件消息'),
        attachments ? h('span', { class: 'iq-files', role: 'img', 'aria-label': `${attachments} 个附件` }, icon('clip'), attachments) : null);
        const button = (label, name, cls, action) =>
            h('button', { class: 'iq-action ' + cls, type: 'button', title: label, 'aria-label': label, onclick: action }, icon(name));
        const up = button('上移', 'up', 'iq-up', () => move(item, -1));
        const down = button('下移', 'up', 'iq-down', () => move(item, 1));
        const removeBtn = button('移出队列', 'x', 'iq-remove', () => remove(item));
        return { el: h('li', { class: 'iq-row' }, edit, up, down, removeBtn), edit, position, up, down };
    }

    function render(v) {
        if (v && v !== current()) return;
        if (queue !== v?.queue) {
            queue = v?.queue;
            lastHeader = '';
            rows.clear();
            list.replaceChildren();
            feedback.textContent = '';
        }
        const n = queue?.length ?? 0;
        const locked = Boolean(v && saving?.(v.sid));
        if (root.inert !== locked) root.inert = locked;
        holdBtn.hidden = !n || !hold;
        let state = states.get(queue);
        if (!n && !state?.removed.length) {
            lastHeader = '';
            if (state) states.delete(queue);
            if (rows.size) {
                rows.clear();
                list.replaceChildren();
            }
            if (!root.hidden) root.hidden = true;
            return;
        }
        if (!state) {
            state = { folded: false, removed: [], timer: 0 };
            states.set(queue, state);
        }
        const waiting = paused(v), one = manual(v), key = sendKey();
        const workflow = v.state?.workflow?.active;
        let mode, hint;
        if (workflow) {
            mode = one || waiting ? '工作流结束后可发送' : '工作流结束后接续';
            hint = '工作流运行期间不能插入消息。';
        } else if (one) {
            mode = `${waiting ? '已暂停 · ' : ''}${key} ${busy(v) ? '补充' : '发送'}一条`;
            hint = `输入框为空时，按 ${key} 只发送首条消息。`;
        } else {
            mode = waiting ? `已暂停 · ${key} 继续` : busy(v) ? '轮末按序发送' : `${key} 开始发送`;
            hint = waiting ? `输入框为空时，按 ${key} 继续发送` : `输入框为空时，按 ${key} 立即发送`;
        }
        if (v.perms?.length || v.questions?.length) mode = '等待回应';
        if (locked) {
            mode = '正在暂存，请稍候…';
            hint = '首次使用本机加密可能需要几秒。请等暂存成功后再退出。';
        }
        // Status ticks also refresh the dock. Leave the list, scroll and focus
        // untouched when the immutable entries and their order haven't changed.
        const header = `${n}:${mode}:${hint}:${one}:${waiting}:${state.folded}:${state.removed.length}`;
        if (header === lastHeader && queue.every((item, i) => rows.get(item)?.el === list.children[i])) return;
        lastHeader = header;
        root.hidden = false;
        root.classList.toggle('iq-paused', waiting);
        list.hidden = !n || state.folded;
        toggle.disabled = !n;
        toggle.setAttribute('aria-expanded', String(!list.hidden));
        toggle.title = n ? `${state.folded ? '展开' : '收起'}队列 · ${hint}` : '';
        title.textContent = n ? '消息队列' : '已移除消息';
        count.hidden = !n;
        count.textContent = n;
        policy.hidden = status.hidden = !n;
        status.textContent = n ? mode : '';
        status.title = hint;
        autoBtn.setAttribute('aria-pressed', String(!one));
        manualBtn.setAttribute('aria-pressed', String(one));
        undo.hidden = !state.removed.length;

        const active = new Set(queue);
        for (const [item, row] of rows) {
            if (active.has(item)) continue;
            row.el.remove();
            rows.delete(item);
        }
        queue.forEach((item, i) => {
            let row = rows.get(item);
            if (!row) {
                row = makeRow(item);
                rows.set(item, row);
            }
            if (row.el !== list.children[i]) list.insertBefore(row.el, list.children[i] ?? null);
            row.up.hidden = row.down.hidden = n < 2;
            row.up.disabled = !i;
            row.down.disabled = i === n - 1;
            if (row.position.textContent !== String(i + 1)) row.position.textContent = i + 1;
        });
    }
    return { render };
}
