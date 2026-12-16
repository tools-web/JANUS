import { ago, h, icon, locName, locParts, isRemote } from './dom.js';
import { confirmDialog, errorToast, openDialog, showMenu, toast } from './ui.js';
import { inboxResults, projectKey } from './inbox-model.js';
import { inboxProjects } from './inbox-projects.js';
import { boardColumns, boardNeighbor, boardPageSize } from './inbox-board.js';
import { boardNodes, isWatched, preferBoard, saveLayout, toggleWatch } from './inbox-board-ui.js';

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
export function openInbox({ project, read, refresh, visit, closed, marks, initial = 'all' }) {
    const opener = document.activeElement;
    let filter = initial === 'board' ? 'all' : initial, selected = '', loading = false, disposed = false, opening = false;
    let board = initial === 'board' || preferBoard(), only = false, limits = {}, columns = [];
    const showingBoard = () => board && filter !== 'marks';
    const actionFor = row => row.managed ? '从侧栏打开' : actions[row.type];
    let projects = [], labels = new Map(), menu, queryRevision = 0;
    const projectTitle = loc => labels.get(projectKey(loc))?.name || projectName(loc);
    let rows = [], limit = 40, signature = '', composing = false;
    const error = h('p', { class: 'ib-error', hidden: true, role: 'alert' });
    const list = h('div', { class: 'ib-list', role: 'group', 'aria-label': '任务列表' });
    const input = h('input', { type: 'search', placeholder: '搜索会话、项目或工作流', spellcheck: false,
        maxLength: 180, 'aria-label': '搜索任务' });
    const scopeLabel = h('span');
    const scope = button('ib-scope', '只看当前项目', () => {
        if (!project && !selected) return chooseProject();
        selectProject(selected ? '' : project);
    }, icon('folder'), scopeLabel);
    const picker = button('ib-projects', '按项目筛选任务与回看标记', chooseProject, icon('down'));
    picker.setAttribute('aria-haspopup', 'menu');
    picker.setAttribute('aria-expanded', 'false');
    const scopeBox = h('div', { class: 'ib-project-filter' }, scope, picker);
    function selectProject(loc) {
        if (disposed) return;
        selected = loc;
        reset();
        input.focus({ preventScroll: true });
    }
    function chooseProject() {
        if (menu?.el.isConnected) return menu.close(true);
        const options = [{ label: '全部项目', icon: 'inbox', checked: !selected, onClick: () => selectProject('') }];
        for (const p of projects) {
            const parts = [p.current && '当前项目', p.waiting && p.waiting + ' 待处理',
                p.running && p.running + ' 运行中', p.recover && p.recover + ' 可恢复',
                p.marks && p.marks + ' 回看'].filter(Boolean);
            options.push({ label: p.name, icon: p.remote ? 'server' : 'folder',
                sub: parts.join(' · ') || (p.total ? '近期结果' : '暂无任务'),
                desc: p.total + ' 项', checked: p.key === projectKey(selected), onClick: () => selectProject(p.cwd) });
        }
        menu = showMenu(picker, options, { width: Math.min(375, window.innerWidth - 24), alignRight: true,
            menuLabel: '筛选收件箱项目' });
        menu.el.classList.add('ib-project-menu');
    }
    const reload = button('ib-icon', '刷新会话状态', () => void load(), icon('refresh'));
    const exit = button('ib-icon', '关闭收件箱（Esc）', () => close(), icon('x'));
    const heading = h('div', { class: 'ib-head' }, h('span', { class: 'ib-symbol' }, icon('inbox')),
        h('h2', null, '任务收件箱'), scopeBox, reload, exit);
    const categories = marks ? [...groups, ['marks', '回看']] : groups;
    const tabs = categories.map(([id, title]) => {
        const b = button('ib-tab', title, () => { filter = id; reset(); }, title, h('span'));
        b.dataset.filter = id;
        return b;
    });
    const switchView = button('ib-switch', '切换到任务看板', () => {
        if (opening || disposed) return;
        board = !board;
        only = false;
        if (!saveLayout(board)) toast('视图偏好仅在本窗口有效');
        reset();
    });
    const watchedCount = h('span');
    const watched = button('ib-only', '仅看本窗口关注的任务', () => {
        if (opening || disposed) return;
        only = !only;
        reset();
    }, icon('star'), h('span', { class: 'ib-only-text' }, '仅看关注'), watchedCount);
    const summary = h('span', { role: 'status', 'aria-live': 'polite' });
    const help = h('span');
    const body = h('div', { class: 'task-inbox' }, heading,
        h('div', { class: 'ib-tools' },
            h('label', { class: 'ib-search' }, icon('search'), input, h('kbd', null, '↑ ↓')),
            watched, switchView),
        h('div', { class: 'ib-tabs', role: 'group', 'aria-label': '筛选状态' }, tabs),
        error, list,
        h('footer', null, summary, help));
    const close = openDialog({ title: '任务收件箱', body, wide: true, containKeys: true, onClose: () => {
        disposed = true;
        menu?.close();
        collapsePreview();
        closed();
        if (!opening && opener?.isConnected) opener.focus({ preventScroll: true });
    } });
    const dialog = body.closest('.dialog');

    function reset() {
        queryRevision++;
        showError('');
        limit = 40;
        limits = {};
        signature = '';
        list.scrollTop = 0;
        for (const deck of list.querySelectorAll('.ib-deck')) deck.scrollTop = 0;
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
        if (opening || disposed || row.managed || row.reason) return;
        opening = true;
        const wanted = queryRevision;
        showError('');
        if (list.contains(document.activeElement)) input.focus({ preventScroll: true });
        list.inert = true;
        reload.disabled = true;
        try {
            // Re-read current metadata across IPC. No auto-reply, auto-grant,
            // background run or workflow continuation from this dialog.
            await refresh(row.bucket === 'recover' || row.type === 'refine' || row.type === 'held');
            if (disposed || wanted !== queryRevision) return;
            if (row.mark) {
                const current = marks.list().find(m => m.key === row.key);
                if (!current || current.reason || current.mark.saved !== row.mark.saved || current.cwd !== row.cwd) {
                    showError('回看标记或会话已变化，请核对列表。');
                    render();
                    return;
                }
                close();
                await marks.visit(row.mark).catch(errorToast);
                return;
            }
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
        const project = projectTitle(row.cwd);
        const action = actionFor(row);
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
        node.dataset.key = row.id;
        node.disabled = row.managed;
        return node;
    }
    let expanded;
    function collapsePreview() {
        if (!expanded) return;
        expanded.control.setAttribute('aria-expanded', 'false');
        expanded.panel.replaceChildren();
        expanded.panel.hidden = true;
        expanded = null;
    }
    async function previewMark(row, control, panel) {
        if (disposed || opening || row.reason) return;
        const wasOpen = control === expanded?.control;
        collapsePreview();
        if (wasOpen) return;
        const ticket = expanded = { control, panel };
        control.setAttribute('aria-expanded', 'true');
        panel.hidden = false;
        panel.textContent = '正在核对提问…';
        try {
            const result = await marks.preview(row.mark);
            if (disposed || expanded !== ticket || !panel.isConnected) return;
            if (!result) {
                panel.textContent = '原提问已变化或无法核对。请打开会话检查。';
                return;
            }
            const details = [(row.mark.turn === result.turn ? '第 ' : '当前第 ') + result.turn + ' 轮', result.attachments ? result.attachments + ' 个附件' : '',
                result.truncated ? '仅显示开头' : ''].filter(Boolean).join(' · ');
            panel.replaceChildren(h('small', null, details),
                h('div', { class: 'ib-preview-text', dir: 'auto' }, result.text || '这轮没有文字内容。'));
        } catch {
            if (expanded === ticket && !disposed) panel.textContent = '无法预览提问，请重新打开会话。';
        } finally {
            if (!disposed && expanded === ticket) panel.scrollIntoView({ block: 'nearest' });
        }
    }
    async function removeMark(row, source) {
        if (disposed || opening) return;
        if (!await confirmDialog({ title: '移除回看标记？', message: '「' + row.title + '」' + row.label + '的标记将被移除。对话内容不变。',
            ok: '移除', defaultCancel: true })) {
            if (!disposed && source.isConnected) source.focus();
            return;
        }
        if (disposed) return;
        try {
            marks.remove(row.mark);
            render();
            input.focus({ preventScroll: true });
            toast('已移除回看标记');
        } catch (e) { showError(e.message); }
    }
    function markNode(row) {
        const details = [projectTitle(row.cwd), row.reason || ago(row.mark.saved) + '标记'].filter(Boolean).join(' · ');
        const name = row.title + ' · ' + row.label;
        const jump = button('ib-row', name + ' · ' + details, () => void open(row),
            h('span', { class: 'ib-symbol' }, icon('bookmark')),
            h('span', { class: 'ib-copy' },
                h('span', { class: 'ib-line' }, h('b', null, row.title), h('small', null, row.label)),
                h('span', { class: 'ib-meta' }, details)),
            h('span', { class: 'ib-end' }, row.reason ? null : '定位提问'));
        jump.dataset.id = row.mark.sid;
        jump.dataset.key = row.key;
        jump.dataset.type = 'mark';
        jump.disabled = !!row.reason;
        const panel = h('div', { class: 'ib-preview', hidden: true, role: 'status', tabindex: '0' });
        const preview = button('ib-icon ib-peek', '预览提问 · ' + name, () => void previewMark(row, preview, panel), icon('eye'));
        preview.dataset.key = row.key;
        preview.disabled = !!row.reason;
        preview.setAttribute('aria-expanded', 'false');
        const remove = button('ib-icon ib-unmark', '移除标记 · ' + name, () => void removeMark(row, remove), icon('x'));
        remove.dataset.key = row.key;
        return h('div', { class: 'ib-mark-row' }, jump, preview, remove, panel);
    }
    function change(id) {
        if (disposed || opening || !showingBoard()) return;
        queryRevision++;
        toggleWatch(id);
        render();
    }
    function more(id, start) {
        if (disposed || opening) return;
        queryRevision++;
        limits[id] = start + boardPageSize;
        render();
        const lane = [...list.querySelectorAll('.ib-lane')].find(el => el.dataset.lane === id);
        const first = lane?.querySelectorAll('.ib-card')[start];
        (first?.querySelector('button:not(:disabled)') ?? input).focus();
    }
    function render(entries = read()) {
        if (disposed || composing) return;
        const reviewing = filter === 'marks';
        const allMarks = marks?.list() ?? [];
        const marked = (selected || input.value) ? marks?.list(selected, input.value) ?? [] : allMarks;
        ({ projects, index: labels } = inboxProjects(entries, allMarks, project, selected));
        const onBoard = showingBoard();
        body.classList.toggle('board-mode', onBoard);
        const title = onBoard ? '任务看板' : '任务收件箱';
        dialog.setAttribute('aria-label', title);
        if (heading.querySelector('h2').textContent !== title) heading.querySelector('h2').textContent = title;
        list.classList.toggle('ib-board', onBoard);
        list.classList.toggle('ib-single', onBoard && filter !== 'all');
        switchView.hidden = reviewing;
        if (switchView.dataset.layout !== String(board)) {
            switchView.dataset.layout = String(board);
            switchView.title = board ? '切换到任务列表' : '切换到任务看板';
            switchView.setAttribute('aria-label', switchView.title);
            switchView.replaceChildren(icon(board ? 'list' : 'layers'), h('span', null, board ? '列表' : '看板'));
        }
        watched.hidden = !onBoard;
        watched.setAttribute('aria-pressed', String(only));
        const followed = onBoard ? entries.filter(r => isWatched(r.id)) : [];
        watchedCount.textContent = onBoard ? inboxResults(followed, {project: selected, query: input.value}).counts.all : '';
        const { counts, rows: next } = inboxResults(onBoard && only ? followed : entries, {
            filter: reviewing ? 'all' : filter, project: selected, query: input.value,
        });
        counts.marks = marked.length;
        input.placeholder = reviewing ? '搜索会话、项目或轮次（如第6轮）' : '搜索会话、项目或工作流';
        input.setAttribute('aria-label', reviewing ? '搜索回看标记' : '搜索任务');
        help.textContent = reviewing ? '选中标记后按空格预览，按 Enter 定位' : '打开会话后再确认操作或继续工作流';
        if (onBoard) help.textContent = '方向键移动 · Enter 打开 · 星标只在本窗口保留';
        list.setAttribute('aria-label', reviewing ? '回看标记' : onBoard ? '任务看板' : '任务列表');
        scopeBox.hidden = !projects.length;
        scopeLabel.textContent = selected || project ? projectTitle(selected || project) : '全部项目';
        scope.setAttribute('aria-pressed', String(!!selected));
        scope.title = selected ? '查看全部项目 · 当前筛选 ' + projectTitle(selected)
            : project ? '只看当前项目 · ' + projectTitle(project) : '选择项目';
        scope.setAttribute('aria-label', scope.title);
        tabs.forEach((tab, i) => {
            const [id, title] = categories[i];
            tab.setAttribute('aria-pressed', String(id === filter));
            tab.setAttribute('aria-label', title + ' ' + counts[id]);
            tab.lastChild.textContent = counts[id];
        });
        rows = reviewing ? marked : next;
        columns = onBoard ? boardColumns(rows, { filter, limits }) : [];
        const visible = onBoard ? columns.flatMap(c => c.rows) : rows.slice(0, limit);
        const key = JSON.stringify([onBoard, only, filter, selected, input.value, rows.length, columns.map(c => c.total),
            visible.map(r => reviewing ? [r.key, r.mark.saved, r.title, projectTitle(r.cwd), r.reason, r.label] :
                [r.stamp, r.title, r.workflow, r.label, r.detail, r.managed, projectTitle(r.cwd), onBoard && isWatched(r.id)])]);
        if (signature === key) return;
        signature = key;
        const previous = document.activeElement;
        const focused = list.contains(previous);
        collapsePreview();
        const offsets = new Map();
        if (onBoard) for (const deck of list.querySelectorAll('.ib-deck'))
            offsets.set(deck.parentElement.dataset.lane, deck.scrollTop);
        const top = list.scrollTop;
        const nodes = onBoard && rows.length ? boardNodes(columns, { open, change, projectTitle, actionFor, more })
            : visible.map(reviewing ? markNode : createRow);
        if (!onBoard && rows.length > limit) nodes.push(button('ib-more', reviewing ? '显示更多标记' : '显示更多任务', () => {
            const first = limit;
            limit += 40;
            render();
            const item = list.children[first];
            (reviewing ? item?.querySelector('button:not(:disabled)') : item)?.focus();
        }, `显示更多 · 还有 ${rows.length - limit} 项`));
        if (!nodes.length) {
            const filtered = input.value.trim() || selected || (!reviewing && filter !== 'all') || (onBoard && only);
            const empty = h('div', { class: 'ib-empty' }, icon(filtered ? 'search' : 'check'),
                h('strong', null, reviewing ? (filtered ? '没有匹配的标记' : '还没有回看标记') :
                    onBoard && only ? '没有符合条件的关注任务' : filtered ? '没有匹配的任务' : '目前没有待处理的任务'),
                h('span', null, onBoard && only ? '取消筛选后，点任务卡上的星标即可关注。' : filtered ? '试试其他状态或项目。' : reviewing ?
                    '点提问旁或回答末尾的书签，下次可以从这里直接回到那一轮。' :
                    '需要你确认的操作、进行中的会话和最近完成的工作流会显示在这里。'),
                filtered && button('ib-more', '清除全部筛选', () => {
                    input.value = ''; filter = reviewing ? 'marks' : 'all'; selected = ''; only = false; reset(); input.focus();
                }, '清除筛选'));
            nodes.push(empty);
        }
        list.replaceChildren(...nodes);
        if (onBoard) {
            list.scrollTop = top;
            for (const deck of list.querySelectorAll('.ib-deck'))
                deck.scrollTop = offsets.get(deck.parentElement.dataset.lane) ?? 0;
        }
        summary.textContent = (selected ? '所选项目' : '全部项目') + ' · ' + rows.length + (reviewing ? ' 个标记' : ' 项');
        if (reviewing && marks.error()) showError(marks.error());
        if (focused && !opening) {
            const selector = previous.classList.contains('ib-watch') ? '.ib-watch' :
                previous.classList.contains('ib-more') ? '.ib-more' :
                previous.classList.contains('ib-unmark') ? '.ib-unmark' :
                previous.classList.contains('ib-peek') ? '.ib-peek' : '.ib-row';
            const match = [...list.querySelectorAll(selector)].find(n => n.dataset.key === previous.dataset.key && !n.disabled);
            (match || input).focus({ preventScroll: true });
            if (onBoard && match) match.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
    }
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; reset(); });
    input.addEventListener('input', () => { if (!composing) reset(); });
    body.addEventListener('keydown', e => {
        if (e.defaultPrevented || composing || e.isComposing || e.keyCode === 229 || opening ||
            e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        if (showingBoard() && e.target.matches?.('.ib-watch, .ib-row') && e.key.startsWith('Arrow')) {
            e.preventDefault();
            const width = columns.length === 1 ? Number(getComputedStyle(list).getPropertyValue('--cols')) : 1;
            const id = boardNeighbor(columns, e.target.dataset.key, e.key, width);
            const match = id && [...list.querySelectorAll('.ib-row')].find(el => el.dataset.key === id);
            const target = match ?? (e.key === 'ArrowUp' ? input : null);
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) return;
        if (e.key === ' ') {
            if (e.target.matches?.('.ib-row[data-type=mark]:not(:disabled)')) {
                e.preventDefault();
                if (!e.repeat) e.target.closest('.ib-mark-row')?.querySelector('.ib-peek')?.click();
            }
            return;
        }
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
