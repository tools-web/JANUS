import { call } from './api.js';
import { ago, dismiss, h, icon, isRemote, locLabel, locName, locParts } from './dom.js';
import { S, currentLoc } from './state.js';
import { errorToast, toast } from './ui.js';
import { loadPinnedWorkflows, sortWorkflowsWithPins, writingTemplateInfo } from './workflow-catalog.js';
import { indexEntry, mergeHistory, searchEntries } from './command-index.js';

const categories = { all: '全部', sessions: '会话', commands: '操作', workflows: '工作流' };
const sections = ['sessions', 'commands', 'workflows'];
const previewSize = { sessions: 5, commands: 7, workflows: 5 };
let serial = 0;

function locationName(loc) {
    if (!loc) return '';
    try {
        return isRemote(loc) ? locParts(loc).host + ' / ' + locName(loc) : locName(loc);
    } catch { return '远程项目'; }
}

/**
 * @typedef {{label:string, icon?:string, keys?:string, hint?:string, run:() => unknown}} PaletteCommand
 * @typedef {{id:string, name:string, scope:string, icon?:string, description?:string, steps?:unknown[]}} Workflow
 * @param {{
 *   commands: () => PaletteCommand[],
 *   openSession: (id:string) => unknown,
 *   openWorkflow: (workflow: Workflow, loc: string) => unknown,
 *   bindCommittedSearch: (input:HTMLInputElement, commit:()=>void, invalidate:()=>void) => (e?:KeyboardEvent)=>boolean
 * }} hooks
 */
export function openCommandCenter({ commands, openSession, openWorkflow, bindCommittedSearch }) {
    const active = document.querySelector('.session-palette:not(.leaving) input');
    if (active) { active.focus(); return; }
    const opener = document.activeElement;
    const loc = currentLoc() || '', sid = S.current, screen = S.screen;
    const project = locationName(loc);
    const listId = 'command-results-' + ++serial;
    let category = 'all', closed = false, projectOnly = false, revision = 0, timer;
    let history = [], workflows = [], rows = [], elements = [], selected = -1;
    let workflowState = '正在读取工作流…', historyState = '';

    const commandRows = commands().map((command, index) => indexEntry({
        key: 'cmd-' + index, category: 'commands', icon: command.icon || 'cmd', title: command.label,
        description: command.hint, badge: command.keys,
        select: () => {
            // A mode or stop action can disappear while the dialog is open.
            // Resolve its current callback, never execute a replacement by index.
            const live = commands().find(c => c.label === command.label && c.keys === command.keys && c.icon === command.icon);
            if (!live) return toast('操作状态已变化，请重新打开命令面板');
            return live.run();
        },
    }));
    const sessionEntry = s => {
        const title = typeof s.title === 'string' && s.title || '新会话';
        const cwd = typeof s.cwd === 'string' ? s.cwd : '';
        const folder = locationName(cwd);
        return indexEntry({
            category: 'sessions', key: 'session-' + s.id, title, project: cwd,
            icon: s.pinned ? 'pin' : isRemote(cwd) ? 'server' : 'history',
            description: typeof s.snippet === 'string' && s.snippet !== title ? s.snippet : '',
            badge: [folder, ago(s.updated)].filter(Boolean).join(' · '),
            select: () => openSession(s.id),
        });
    };
    const sessionRows = S.sessions.filter(s => !s.archivedAt).map(sessionEntry);
    const input = h('input', { role: 'combobox', autocomplete: 'off', spellcheck: false,
        'aria-label': '搜索会话、操作和工作流', 'aria-controls': listId, 'aria-expanded': 'true',
        'aria-autocomplete': 'list', placeholder: '搜索会话、操作或工作流…' });
    const list = h('div', { class: 'cc-list', id: listId, role: 'listbox', 'aria-label': '搜索结果' });
    const feedback = h('span', { class: 'cc-feedback', role: 'status', 'aria-live': 'polite' });
    const tabs = Object.keys(categories).map((key, i) => h('button', {
        class: 'cc-tab', type: 'button', title: categories[key] + ' · Alt+' + (i + 1),
        'aria-keyshortcuts': 'Alt+' + (i + 1), onclick: () => switchTo(key),
    }, categories[key], key !== 'all' ? h('span', { class: 'cc-count' }) : null));
    const local = h('button', {
        class: 'cc-project', type: 'button', hidden: true, 'aria-pressed': 'false',
        title: '仅查看当前项目会话 · ' + project, onclick: () => {
            if (editing()) return;
            projectOnly = !projectOnly;
            local.setAttribute('aria-pressed', String(projectOnly));
            render(true);
            input.focus();
        },
    }, icon('folder'), '当前项目');
    const closeBtn = h('button', { class: 'cc-close', type: 'button', title: '关闭（Esc）',
        'aria-label': '关闭命令面板', onclick: () => close() }, icon('x'));
    const dialog = h('div', { class: 'cc-window', role: 'dialog', 'aria-label': '命令面板', 'aria-modal': 'true' },
        h('div', { class: 'cc-field' }, icon('search'), input, closeBtn),
        h('div', { class: 'cc-tabs', role: 'group', 'aria-label': '搜索范围' }, tabs, local),
        list,
        h('div', { class: 'cc-footer' }, feedback,
            h('span', { class: 'cc-switch' }, h('kbd', null, 'Alt 1–4'), ' 切换'),
            h('span', null, h('kbd', null, '↑ ↓'), ' 选择'),
            h('span', null, h('kbd', null, 'Enter'), ' 打开')));
    const overlay = h('div', { class: 'overlay session-palette', onmousedown: e => {
        if (e.target === overlay) { e.preventDefault(); close(); }
    } }, dialog);

    function current() { return !closed && overlay.isConnected; }
    function close(restore = true) {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        dismiss(overlay);
        if (restore && opener?.isConnected && !opener.closest('.leaving')) opener.focus({ preventScroll: true });
    }
    async function pick(item) {
        if (!current() || editing() || !item || !rows.includes(item)) return;
        if (item.category !== 'sessions' && (sid !== S.current || screen !== S.screen || loc !== (currentLoc() || ''))) {
            close();
            return toast('会话或项目已切换，请重新打开命令面板');
        }
        close(false);
        try { await item.select(); } catch (error) { errorToast(error); }
    }
    function select(index, reveal = true) {
        elements[selected]?.setAttribute('aria-selected', 'false');
        selected = index;
        const el = elements[index];
        if (!el) return input.removeAttribute('aria-activedescendant');
        el.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', el.id);
        if (reveal) el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
    // Reuse immutable rows between incremental searches. Keep the identifier
    // tied to the entry, not its rank, so late responses do not steal focus.
    let nextOption = 0;
    const nodes = new WeakMap();
    function row(item) {
        const known = nodes.get(item);
        if (known) return known;
        const label = item.title, sub = item.description;
        let title = label;
        if (item.project) {
            try { title += '\n' + locLabel(item.project); } catch { /* malformed legacy location */ }
        }
        if (sub) title += '\n' + sub;
        const element = h('div', { class: 'cc-result', role: 'option', 'aria-selected': 'false',
            id: listId + '-' + (++nextOption), title, onmousedown: e => e.preventDefault(), onclick: () => void pick(item) },
            h('span', { class: 'cc-symbol' }, icon(item.icon)),
            h('span', { class: 'cc-copy' }, h('span', { class: 'cc-label', dir: 'auto' }, label),
                sub ? h('small', { dir: 'auto' }, sub) : null),
            item.badge ? h(item.category === 'commands' ? 'kbd' : 'span', { class: 'cc-badge' }, item.badge) : null);
        nodes.set(item, element);
        return element;
    }
    function render(reset = false) {
        if (!current() || editing()) return;
        const text = input.value.trim();
        const scope = category === 'sessions' && projectOnly ? loc : '';
        const groups = {
            sessions: mergeHistory(searchEntries(sessionRows, text, scope), history, scope),
            commands: searchEntries(commandRows, text),
            workflows: searchEntries(workflows, text),
        };
        tabs.forEach((tab, i) => {
            const key = Object.keys(categories)[i];
            tab.setAttribute('aria-pressed', String(key === category));
            if (key !== 'all') tab.lastElementChild.textContent = groups[key].length;
        });
        local.hidden = category !== 'sessions' || !loc;
        const previous = reset ? null : rows[selected]?.key;
        const scroll = reset ? 0 : list.scrollTop;
        const oldTop = previous ? elements[selected].getBoundingClientRect().top : null;
        const bounds = previous ? list.getBoundingClientRect() : null;
        elements[selected]?.setAttribute('aria-selected', 'false');
        const content = [];
        rows = []; elements = [];
        // Keep the keyboard cursor on the same object when a delayed response
        // inserts results before it. A category tab shows its complete list.
        const order = category !== 'all' ? [category] : text ? ['commands', 'sessions', 'workflows'] : sections;
        for (const key of order) {
            const items = groups[key];
            if (!items.length) continue;
            const preview = category === 'all' ? items.slice(0, previewSize[key]) : items;
            const heading = key === 'sessions' && !text ? '最近会话' : categories[key];
            if (category === 'all') content.push(h('div', { class: 'cc-heading', role: 'presentation' }, heading,
                preview.length < items.length ? h('span', null, '显示前 ' + preview.length + ' 项') : null));
            for (const item of preview) {
                const element = row(item);
                rows.push(item); elements.push(element); content.push(element);
            }
        }
        const pending = (category === 'all' || category === 'sessions') && historyState
            || (category === 'all' || category === 'workflows') && workflowState;
        if (!rows.length) content.push(h('div', { class: 'cc-empty', role: 'presentation' },
            icon('search'), pending || (scope ? '当前项目没有匹配的会话' : '没有匹配结果，试试其他关键词或分类')));
        list.replaceChildren(...content);
        list.scrollTop = scroll;
        const position = previous ? rows.findIndex(item => item.key === previous) : -1;
        select(rows.length ? Math.max(0, position) : -1, false);
        if (position !== -1 && oldTop >= bounds.top && oldTop < bounds.bottom)
            list.scrollTop += elements[position].getBoundingClientRect().top - oldTop;
        feedback.textContent = pending || (category === 'all' ? '分类可查看全部结果' : rows.length + ' 项结果');
    }

    function invalidate() {
        ++revision;
        clearTimeout(timer);
    }
    function query() {
        const q = input.value.trim(), token = revision;
        history = [];
        const deep = q && (category === 'all' || category === 'sessions');
        historyState = deep ? '正在搜索对话记录…' : '';
        render(true);
        if (!deep) return;
        const valid = () => current() && token === revision && !editing() && input.value.trim() === q;
        timer = setTimeout(async () => {
            if (!valid()) return;
            try {
                const more = await call('session.search', q);
                if (!valid()) return;
                history = more.filter(s => s?.id).map(sessionEntry);
                historyState = '';
            } catch {
                if (!valid()) return;
                historyState = '正文检索暂不可用，已保留标题结果';
            }
            render();
        }, 220);
    }
    function switchTo(key) {
        if (editing()) return;
        if (key !== category) {
            category = key;
            invalidate();
            query();
        }
        input.focus();
    }
    const editing = bindCommittedSearch(input, query, invalidate);
    overlay.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.defaultPrevented || closed || editing(e)) return;
        const mod = e.ctrlKey || e.metaKey;
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); input.focus(); }
        else if (e.altKey && /^[1-4]$/.test(e.key)) {
            e.preventDefault();
            switchTo(Object.keys(categories)[Number(e.key) - 1]);
        } else if (e.key === 'Tab') {
            const controls = [input, ...tabs, local, closeBtn].filter(el => !el.hidden);
            const i = controls.indexOf(document.activeElement);
            e.preventDefault();
            controls[(i + (e.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
        } else if (e.target === input) {
            const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 6, PageUp: -6 }[e.key];
            if (step && rows.length) {
                e.preventDefault();
                select(Math.max(0, Math.min(rows.length - 1, selected + step)));
            } else if (e.key === 'Enter') {
                e.preventDefault();
                if (!e.repeat) void pick(rows[selected]);
            }
        }
    });
    document.body.appendChild(overlay);
    query();
    input.focus();
    void call('workflows.list', loc).then(list => {
        if (!current()) return;
        const pins = loadPinnedWorkflows();
        workflows = sortWorkflowsWithPins(list, pins).map((w, i) => {
            const info = writingTemplateInfo(w);
            const source = { builtin: '内置', user: '个人', project: '项目' }[w.scope] || '模板';
            return indexEntry({
                category: 'workflows', key: 'wf-' + i, title: w.name || w.id,
                description: w.description, keywords: ['运行工作流', w.id, info?.label].join(' '),
                icon: pins.includes(w.id) ? 'pin' : w.icon || 'flow',
                badge: info?.label || source + (w.steps?.length ? ' · ' + w.steps.length + ' 步' : ''),
                select: () => openWorkflow(w, loc),
            });
        });
        workflowState = '';
        render();
    }).catch(() => {
        if (!current()) return;
        workflowState = '工作流暂不可用';
        render();
    });
}
