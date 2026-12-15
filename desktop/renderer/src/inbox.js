import { ago, h, icon, locName, locParts, isRemote } from './dom.js';
import { openDialog } from './ui.js';
import { inboxResults } from './inbox-model.js';

const groups = [
    ['all', '全部'], ['waiting', '待处理'], ['running', '运行中'], ['recover', '可恢复'], ['finished', '近期结果'],
];
const actions = { request: '去回应', refine: '去细化', checkpoint: '查看复核点', queue: '看队列', held: '看暂存',
    failed: '查看失败', stopped: '回到会话', running: '看进度', finished: '查看结果' };

function projectName(loc) {
    if (!loc) return '未指定项目';
    try { return (isRemote(loc) ? locParts(loc).host + ' / ' : '') + locName(loc); }
    catch { return '远程项目'; }
}
const button = (cls, title, click, ...children) => h('button', { type: 'button', class: cls,
    title, 'aria-label': title, onclick: click }, ...children);

/** A single compact reminder on Home. Dismissing it only affects this window. */
export function paintReminder(slot, entries, dismissed, show) {
    const candidates = entries.filter(r => (r.bucket === 'waiting' ||
        (r.bucket === 'recover' && Date.now() - r.updated <= 72 * 3600_000)) && !dismissed.has(r.stamp));
    const first = candidates[0];
    const signature = JSON.stringify([first?.title, candidates.map(r => r.stamp)]);
    if (slot.dataset.inbox === signature) return;
    slot.dataset.inbox = signature;
    slot.hidden = !first;
    if (!first) { slot.replaceChildren(); return; }
    const headline = first.label + ' · ' + first.title;
    const waiting = candidates.filter(r => r.bucket === 'waiting').length;
    const recover = candidates.length - waiting;
    const details = [waiting && `${waiting} 待处理`, recover && `${recover} 可恢复`].filter(Boolean).join(' · ');
    const open = button('hrec-open', '在任务收件箱查看' + headline, () => show('all'),
        icon(first.icon), h('b', null, first.label), h('span', null, first.title),
        h('small', null, candidates.length > 1 ? details : projectName(first.cwd)), icon('right'));
    const hide = button('hrec-dismiss', '本次启动收起这些提醒，仍可在收件箱查看', () => {
        for (const r of candidates) dismissed.add(r.stamp);
        paintReminder(slot, entries, dismissed, show);
        slot.closest('.start-workspace')?.querySelector('.start-activity')?.focus({ preventScroll: true });
    }, icon('x'));
    slot.dataset.bucket = first.bucket;
    slot.replaceChildren(open, hide);
}

/** Live, read-only task overview. All decisions stay inside the owning session. */
export function openInbox({ project, read, refresh, visit, closed, initial = 'all' }) {
    const opener = document.activeElement;
    let filter = initial, local = false, loading = false, disposed = false, opening = false;
    let rows = [], limit = 40, signature = '', composing = false;
    const error = h('p', { class: 'ib-error', hidden: true, role: 'alert' });
    const list = h('div', { class: 'ib-list', role: 'group', 'aria-label': '任务列表' });
    const input = h('input', { type: 'search', placeholder: '搜索会话、项目或工作流', spellcheck: false,
        maxLength: 180, 'aria-label': '搜索任务' });
    const scope = button('ib-scope', '只看当前项目', () => { local = !local; reset(); },
        icon('folder'), h('span', null, projectName(project)));
    scope.hidden = !project;
    const reload = button('ib-icon', '刷新会话状态', () => void load(), icon('refresh'));
    const exit = button('ib-icon', '关闭收件箱（Esc）', () => close(), icon('x'));
    const heading = h('div', { class: 'ib-head' }, h('span', { class: 'ib-symbol' }, icon('inbox')),
        h('h2', null, '任务收件箱'), scope, reload, exit);
    const tabs = groups.map(([id, title]) => {
        const b = button('ib-tab', title, () => { filter = id; reset(); }, title, h('span'));
        b.dataset.filter = id;
        return b;
    });
    const summary = h('span', { role: 'status', 'aria-live': 'polite' });
    const body = h('div', { class: 'task-inbox' }, heading,
        h('label', { class: 'ib-search' }, icon('search'), input, h('kbd', null, '↑ ↓')),
        h('div', { class: 'ib-tabs', role: 'group', 'aria-label': '筛选状态' }, tabs),
        error, list,
        h('footer', null, summary, h('span', null, '打开会话后再确认操作或继续工作流')));
    const close = openDialog({ title: '任务收件箱', body, wide: true, containKeys: true, onClose: () => {
        disposed = true;
        closed();
        if (!opening && opener?.isConnected) opener.focus({ preventScroll: true });
    } });
    body.closest('.dialog').setAttribute('aria-label', '任务收件箱');

    function reset() {
        limit = 40;
        list.scrollTop = 0;
        render();
    }
    function showError(message) {
        error.hidden = !message;
        error.textContent = message;
    }
    async function load() {
        if (loading || opening || disposed) return;
        loading = true;
        reload.disabled = true;
        showError('');
        list.setAttribute('aria-busy', 'true');
        try { await refresh(); if (!disposed) { signature = ''; render(); } }
        catch { if (!disposed) showError('部分状态读取失败，已保留上次结果。请刷新重试。'); }
        finally {
            loading = false;
            reload.disabled = opening;
            list.removeAttribute('aria-busy');
        }
    }
    async function open(row) {
        if (opening || disposed || row.managed) return;
        opening = true;
        showError('');
        list.inert = true;
        reload.disabled = true;
        try {
            // Re-read current metadata across IPC. No auto-reply, auto-grant,
            // background run or workflow continuation from this dialog.
            await refresh(row.bucket === 'recover' || row.type === 'refine' || row.type === 'held');
            if (disposed) return;
            const latest = read().find(r => r.id === row.id);
            if (!latest || latest.type !== row.type || latest.cwd !== row.cwd || latest.managed) {
                showError('这项任务的状态已变化，请核对刷新后的列表。');
                render();
                return;
            }
            close();
            await visit(latest);
        } catch {
            if (!disposed) showError('无法核对会话状态，请稍后重试。');
        } finally {
            opening = false;
            list.inert = false;
            reload.disabled = loading;
        }
    }
    function createRow(row) {
        const project = projectName(row.cwd);
        const action = row.managed ? '从侧栏打开' : actions[row.type];
        const details = [project, row.workflow && !row.title.startsWith(row.workflow) && row.workflow, row.detail]
            .filter(Boolean).join(' · ');
        const title = row.managed ? '涉及独立运行环境，请从会话侧栏打开' : [row.label, row.title, details, action].join(' · ');
        const node = button('ib-row', title, () => void open(row),
            h('span', { class: 'ib-symbol' }, icon(row.icon)),
            h('span', { class: 'ib-copy' },
                h('span', { class: 'ib-line' }, h('b', null, row.title), h('small', null, row.label)),
                h('span', { class: 'ib-meta' }, details)),
            h('span', { class: 'ib-end' }, h('span', null, action), row.updated ? h('time', null, ago(row.updated)) : null),
            icon('right', 'ib-arrow'));
        node.dataset.bucket = row.bucket;
        node.dataset.type = row.type;
        node.dataset.id = row.id;
        node.disabled = row.managed;
        return node;
    }
    function render(entries = read()) {
        if (disposed || composing) return;
        const { counts, rows: next } = inboxResults(entries, {
            filter, project: local ? project : '', query: input.value,
        });
        scope.setAttribute('aria-pressed', String(local));
        scope.title = local ? '切换到全部项目' : '只看当前项目 · ' + projectName(project);
        scope.setAttribute('aria-label', scope.title);
        tabs.forEach((tab, i) => {
            const [id, title] = groups[i];
            tab.setAttribute('aria-pressed', String(id === filter));
            tab.setAttribute('aria-label', title + ' ' + counts[id]);
            tab.lastChild.textContent = counts[id];
        });
        rows = next;
        const visible = rows.slice(0, limit);
        const key = JSON.stringify([filter, local, input.value, rows.length,
            visible.map(r => [r.stamp, r.title, r.workflow, r.label, r.detail, r.managed])]);
        if (signature === key) return;
        signature = key;
        const previous = document.activeElement;
        const focused = list.contains(previous);
        const nodes = visible.map(createRow);
        if (rows.length > limit) nodes.push(button('ib-more', '显示更多任务', () => {
            const first = limit;
            limit += 40;
            render();
            list.children[first]?.focus();
        }, `显示更多 · 还有 ${rows.length - limit} 项`));
        if (!nodes.length) {
            const filtered = input.value.trim() || local || filter !== 'all';
            const empty = h('div', { class: 'ib-empty' }, icon(filtered ? 'search' : 'check'),
                h('strong', null, filtered ? '没有匹配的任务' : '目前没有待处理的任务'),
                h('span', null, filtered ? '试试其他状态或项目。' : '需要你确认的操作、进行中的会话和最近完成的工作流会显示在这里。'),
                filtered && button('ib-more', '清除全部筛选', () => {
                    input.value = ''; filter = 'all'; local = false; reset(); input.focus();
                }, '清除筛选'));
            nodes.push(empty);
        }
        list.replaceChildren(...nodes);
        summary.textContent = `${local ? '本项目' : '全部项目'} · ${rows.length} 项`;
        if (focused && !opening) (nodes.find(n => n.dataset.id && n.dataset.id === previous.dataset.id && !n.disabled) || input).focus({ preventScroll: true });
    }
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; reset(); });
    input.addEventListener('input', () => { if (!composing) reset(); });
    body.addEventListener('keydown', e => {
        if (e.defaultPrevented || composing || e.isComposing || e.keyCode === 229 || opening ||
            e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;
        const results = [...list.querySelectorAll('.ib-row:not(:disabled)')];
        const index = results.indexOf(e.target);
        if (!results.length || (index === -1 && e.target !== input)) return;
        if (e.key === 'Enter') {
            if (e.target === input && !e.repeat) { e.preventDefault(); results[0].click(); }
            return;
        }
        e.preventDefault();
        const target = index === -1 ? (e.key === 'ArrowDown' ? results[0] : results.at(-1)) :
            results[index + (e.key === 'ArrowDown' ? 1 : -1)] || input;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest' });
    });
    render();
    input.focus({ preventScroll: true });
    void load();
    return { render, focus: () => input.focus() };
}
