import { h } from './dom.js';
import { call } from './api.js';
import { copyText, errorToast, toast } from './ui.js';

// A failed draft may belong to another session. Let the user rescue that
// exact text instead of mistakenly exporting the currently visible editor.
export function mountDraftNotice(composer, sync, current, retry) {
    const message = h('span', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true',
        style: 'overflow-wrap:anywhere;flex:1 1 160px' });
    const pick = h('select', { 'aria-label': '要另存的草稿', style: 'max-width:150px' });
    const button = (label, action) => h('button', { type: 'button', class: 'btn sm ghost',
        onclick: () => Promise.resolve().then(action).catch(errorToast) }, label);
    const target = () => pick.hidden ? sync.status(current()).key : pick.value;
    const rescue = () => {
        const key = target();
        const value = key === current() ? composer.ta.value : sync.text(key);
        if (!value) throw new Error('这份草稿没有可导出的文字。');
        return value;
    };
    const again = button('重试', retry);
    const copy = button('复制', () => copyText(rescue()));
    const save = button('另存', async () => {
        if (await call('drafts.export', rescue())) toast('已另存纯文本；这不会覆盖原有草稿。');
    });
    const box = h('div', { class: 'draft-save-status',
        title: '仅保存正文，不含附件。最多 40 份；不按 30 天自动删除。升级前的旧草稿文件仍保留，降级前请另存新稿。',
        style: 'display:flex;align-items:center;flex-wrap:wrap;gap:5px;padding:2px 6px;font-size:12px;line-height:1.5' },
        message, pick, again, copy, save);
    composer.el.insertBefore(box, composer.ta);
    const refreshCopies = mountConflictCopies(composer);
    return () => {
        const key = current(), state = sync.status(key);
        refreshCopies(state);
        const warning = state.legacy ? '旧稿恰好达到旧上限，末尾可能不全。' : '';
        const label = state.error ? (state.other ? '其他会话' : '') + '草稿未确认保存 · ' + state.error
            : !state.ready ? '正在读取本机草稿…'
            : state.dirty ? '正在保存草稿（' + state.count + '）…'
            : state.saved ? warning + '正文已保存到本机' : '';
        if (message.textContent !== label) message.textContent = label;
        message.style.color = state.error ? 'var(--danger, #d35032)' : 'inherit';
        box.style.display = label ? 'flex' : 'none';
        const keys = state.unsavedKeys;
        const multiple = !!state.error && keys.length > 1;
        const choices = JSON.stringify([keys, key, state.key]);
        if (multiple && pick.dataset.choices !== choices) {
            const prev = pick.value;
            pick.replaceChildren(...keys.map(k => h('option', { value: k },
                (k === state.key ? '未保存 · ' : '') + (k === key ? '当前会话' : k === 'home' ? '首页' : k))));
            pick.value = keys.includes(prev) ? prev : state.key;
            pick.dataset.choices = choices;
        }
        pick.hidden = !multiple;
        pick.style.display = multiple ? '' : 'none';
        again.style.display = state.error ? '' : 'none';
        // Keep export available for saved v2 drafts, including before downgrade.
        copy.style.display = save.style.display = state.error || state.saved ? '' : 'none';
    };
}

// Recovery copies are separate from the active editor. Ask only for metadata
// until a copy is opened, and invalidate pending reads when the selection changes.
function mountConflictCopies(composer) {
    const show = (el, visible) => { el.hidden = !visible; el.style.display = visible ? '' : 'none'; };
    const button = (suffix, label, fn) => h('button', {
        type: 'button', class: 'btn sm ghost', id: 'draft-conflict-' + suffix,
        onclick: () => { Promise.resolve(fn()).catch(errorToast); }
    }, label);
    const summary = h('span', { 'aria-live': 'polite', style: 'overflow-wrap:anywhere' });
    const pick = h('select', { id: 'draft-conflict-pick', 'aria-label': '选择草稿冲突副本',
        style: 'max-width:100%', onchange: () => resetView() });
    const text = h('pre', { id: 'draft-conflict-text', tabindex: 0, 'aria-label': '只读副本正文',
        style: 'max-height:24vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;margin:4px 0' });
    const note = h('span', { 'aria-live': 'polite', style: 'overflow-wrap:anywhere' });
    const refresh = button('refresh', '刷新副本', () => load());
    const view = button('view', '查看副本', async () => {
        if (shown) { resetView(); return; }
        const id = pick.value, ticket = ++reading;
        if (!id || damaged.has(id) || deleting) return;
        view.disabled = true;
        note.textContent = '正在读取副本…';
        try {
            const value = await call('drafts.readConflict', id);
            if (ticket !== reading || id !== pick.value) return;
            if (typeof value !== 'string') throw new Error('无效副本');
            shown = { id, value };
            text.textContent = value;
            text.scrollTop = 0;
            show(text, true);
            show(actions, true);
            view.textContent = '收起副本';
            note.textContent = '只读，不会替换输入框或自动发送。';
        } catch {
            if (ticket === reading) note.textContent = '无法读取该副本，请刷新列表或检查本机文件。';
        } finally { if (ticket === reading) view.disabled = false; }
    });
    const selected = () => shown && shown.id === pick.value && !deleting ? shown : null;
    const copy = button('copy', '复制副本', async () => {
        const item = selected();
        if (item) await copyText(item.value);
    });
    const save = button('export', '另存副本', async () => {
        const item = selected();
        if (item && await call('drafts.export', item.value)) toast('冲突副本已另存，主稿未改动。');
    });
    const remove = button('delete', '删除副本', () => {
        if (!selected()) return;
        show(confirmBox, true); show(remove, false); cancel.focus();
    });
    const cancel = button('cancel', '保留副本', () => {
        show(confirmBox, false); show(remove, true); remove.focus();
    });
    const confirm = button('confirm', '确认删除', async () => {
        const item = selected();
        if (!item || confirmBox.hidden) return;
        deleting = true;
        pick.disabled = refresh.disabled = view.disabled = cancel.disabled = confirm.disabled = true;
        try {
            const removed = await call('drafts.deleteConflict', item.id);
            toast(removed ? '已删除所选冲突副本，主稿未改动。' : '副本已不存在。');
        } catch (e) {
            errorToast(e);
        } finally {
            deleting = false;
            pick.disabled = refresh.disabled = view.disabled = cancel.disabled = confirm.disabled = false;
            await load();
        }
    });
    const confirmBox = h('span', {}, '仅删除上方这份副本，无法撤销。需要保留请先另存。', cancel, confirm);
    const actions = h('div', {}, copy, save, remove, confirmBox);
    const box = h('div', { id: 'draft-conflicts', style: 'padding:2px 6px;font-size:12px;min-width:0;max-width:100%' },
        summary, refresh, h('div', {}, pick, view), note, text, actions);
    composer.el.insertBefore(box, composer.ta);
    let listing = 0, reading = 0, shown = null, deleting = false;
    const damaged = new Set();
    function resetView() {
        reading++;
        shown = null;
        text.textContent = '';
        show(text, false); show(actions, false); show(confirmBox, false); show(remove, true);
        view.textContent = '查看副本';
        view.disabled = damaged.has(pick.value);
        note.textContent = view.disabled ? '这份副本已损坏，请检查本机文件。可切换到其他副本。' : '';
    }
    async function load() {
        if (deleting) return; // Deletion always ends with a fresh listing.
        const ticket = ++listing, previous = pick.value;
        resetView();
        show(view, false); show(pick, false);
        note.textContent = '';
        try {
            const rows = await call('drafts.listConflicts');
            if (ticket !== listing) return;
            damaged.clear();
            pick.replaceChildren(...rows.map(({id, key, at, length, damaged: bad}) => {
                if (bad) damaged.add(id);
                const label = bad ? '损坏的副本 · ' + id.slice(0, 8)
                    : (key === 'home' ? '首页' : key) + ' · ' + new Date(at).toLocaleString() + ' · ' + length + ' 码元 · ' + id.slice(0, 8);
                return h('option', { value: id }, label);
            }));
            if (rows.some(r => r.id === previous)) pick.value = previous;
            summary.textContent = '本机有 ' + rows.length + ' 份草稿冲突副本（独立于主稿）';
            resetView();
            show(pick, true); show(view, true); show(box, rows.length > 0);
        } catch {
            if (ticket !== listing) return;
            summary.textContent = '未能列出本机草稿冲突副本，请刷新重试。';
            show(box, true);
        }
    }
    show(box, false);
    // A different window may rescue a draft while this one is in the
    // background. Don't collapse a visible preview or interrupt a confirmation.
    const onFocus = () => { if (box.hidden) void load(); };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pagehide', () => {
        window.removeEventListener('focus', onFocus);
        listing++;
        resetView();
    }, { once: true });
    let revision = -1;
    return state => {
        const next = state.conflictRevision ?? 0;
        if (next === revision) return;
        revision = next;
        void load();
    };
}

