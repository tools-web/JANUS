import { h, icon } from './dom.js';
import { confirmDialog, openDialog } from './ui.js';

export function openHeldDialog({ shelf, sid, hasDraft, fill, current, focusInput }) {
    const opener = document.activeElement;
    const status = h('p', { class: 'held-note', role: 'status' });
    const list = h('ol', { class: 'held-list', 'aria-label': '本会话暂存的消息' });
    const done = h('button', { type: 'button', class: 'btn', onclick: () => close() }, '关闭');
    const clear = h('button', { type: 'button', class: 'btn ghost held-clear', onclick: () => discard(null) }, '清空暂存');
    const body = h('div', { class: 'held-dialog' },
        h('p', null, '填入时会复制到本会话的空输入框，沿用普通草稿设置。暂存的原文保留到你手动移除或删除会话。'),
        status, list, h('div', { class: 'held-foot' }, clear, done));
    let closed = false, working = false, transferring = false, revision = '';
    const close = openDialog({ title: '暂存消息', body, containKeys: true, onClose() {
        closed = true;
        list.replaceChildren();
        if (!transferring && opener?.isConnected && !opener.closest('.leaving')) opener.focus({ preventScroll: true });
        else if (!transferring && current()?.sid === sid) focusInput();
    } });
    body.closest('.dialog')?.setAttribute('aria-label', '暂存消息');
    done.focus();
    const available = () => !closed && current()?.sid === sid;
    const notice = message => {
        status.textContent = message;
        status.tabIndex = -1;
        status.focus({ preventScroll: true });
    };
    function guard(fn) {
        if (closed || working) return;
        if (!available()) return notice('会话已切换，请关闭并回到原会话。');
        working = true;
        body.setAttribute('aria-busy', 'true');
        void (async () => {
            try { await fn(); }
            catch (e) { if (!closed) notice(String(e?.message || '暂存内容读取失败，请重试。')); }
            finally {
                working = false;
                body.setAttribute('aria-busy', 'false');
            }
        })();
    }
    function copy(id) {
        guard(async () => {
            const blocked = '输入框已有草稿或附件，请先处理。暂存内容已保留。';
            if (hasDraft()) return notice(blocked);
            // Revalidate after the user has spent time reviewing an older dialog.
            const fresh = await shelf.read(sid, revision);
            if (!available()) return;
            if (hasDraft()) return notice(blocked);
            const item = fresh.find(m => m.id === id);
            if (!item) return notice('暂存内容已变化，请重新打开。');
            fill(item.text);
            transferring = true;
            close();
            focusInput();
        });
    }
    function discard(id, index = 0) {
        guard(async () => {
            if (!revision) return;
            const ok = await confirmDialog({
                title: id === null ? '清空本会话的暂存消息？' : '移除这条暂存消息？',
                message: '已填入的草稿和待发队列会保留。移除后无法撤销。',
                ok: id === null ? '清空暂存' : '移除', danger: true, defaultCancel: true,
            });
            if (!ok || !available()) return;
            await shelf.discard(sid, revision, id);
            if (!closed) await render(index);
        });
    }
    async function render(index = 0) {
        const summary = shelf.summary(sid);
        if (!summary?.count) { close(); return; }
        revision = summary.revision;
        status.textContent = '正在读取本机暂存…';
        list.replaceChildren();
        const items = await shelf.read(sid, revision);
        if (!available()) return;
        for (const [i, item] of items.entries()) {
            const stamp = new Date(item.saved).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
            const remove = h('button', { type: 'button', class: 'held-remove', title: '移除这条暂存消息',
                'aria-label': '移除第 ' + (i + 1) + ' 条', onclick: () => discard(item.id, i) }, icon('trash'));
            const insert = h('button', { type: 'button', class: 'held-fill', onclick: () => copy(item.id),
                'aria-label': '将第 ' + (i + 1) + ' 条填入输入框' }, icon('edit'), '填入输入框');
            list.appendChild(h('li', { class: 'held-item' },
                h('div', { class: 'held-meta' }, h('span', null, (i + 1) + ' · ' + stamp), insert, remove),
                h('pre', { dir: 'auto', tabindex: '0' }, item.text)));
        }
        status.textContent = '本机暂存 ' + items.length + ' 条 · 发送前可编辑';
        const buttons = list.querySelectorAll('.held-fill');
        buttons[Math.min(index, buttons.length - 1)]?.focus();
    }
    guard(() => render());
    return close;
}
