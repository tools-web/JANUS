import { dateGroup, h, icon, iconBtn, isRemote, locLabel, locName } from './dom.js';
import { needsAttention, isActiveSession } from './inbox-model.js';

const PAGE = 50;

// Group keys include the type so a folder name cannot collide with a date or a pinned group.
export function sessionGroups(sessions, { byProject, filter, recent = [] }) {
    const waiting = [], pinned = [], regular = new Map();
    for (const session of sessions) {
        if (needsAttention(session)) waiting.push(session);
        else if (session.pinned && filter !== 'pinned') pinned.push(session);
        else {
            const key = byProject ? session.cwd || '' : dateGroup(session.updated);
            if (!regular.has(key)) regular.set(key, []);
            regular.get(key).push(session);
        }
    }
    const groups = [];
    if (waiting.length) groups.push({ key: 'waiting', name: '等你处理', glyph: 'alert', items: waiting });
    if (pinned.length) groups.push({ key: 'pinned', name: '已置顶', glyph: 'pin', items: pinned });
    if (byProject) {
        const sorted = [...regular.keys()].sort((a, b) =>
            (regular.get(b)[0].updated || 0) - (regular.get(a)[0].updated || 0));
        for (const loc of new Set([...sorted, ...recent])) {
            groups.push({ key: 'project:' + loc, loc, name: loc ? locName(loc) : '未指定项目',
                glyph: isRemote(loc || '') ? 'server' : 'folder', items: regular.get(loc) || [], limit: 6 });
        }
    } else {
        for (const [name, items] of regular) {
            groups.push({ key: 'date:' + name, name, items, limit: ['今天', '昨天'].includes(name) ? PAGE : 12 });
        }
    }
    return groups;
}

function shortAge(t, now) {
    const seconds = (now - (typeof t === 'string' ? Date.parse(t) : t)) / 1000;
    if (!t || !Number.isFinite(seconds)) return '';
    if (seconds < 60) return '刚刚';
    if (seconds < 3600) return Math.floor(seconds / 60) + 'm';
    if (seconds < 86400) return Math.floor(seconds / 3600) + 'h';
    if (seconds < 86400 * 30) return Math.floor(seconds / 86400) + 'd';
    return Math.floor(seconds / (86400 * 30)) + 'mo';
}

function textIfChanged(el, value) {
    if (el.textContent !== value) el.textContent = value;
}

// Avoid detaching live controls or restarting their animations on ordinary status updates.
function reconcile(parent, next) {
    const children = parent.children;
    if (children.length === next.length && next.every((el, i) => children[i] === el)) return;
    const keep = new Set(next);
    for (const child of [...children]) if (!keep.has(child)) child.remove();
    let cursor = parent.firstElementChild;
    for (const el of next) {
        if (el === cursor) cursor = cursor.nextElementSibling;
        else if (el.isConnected && parent.isConnected && parent.moveBefore) parent.moveBefore(el, cursor);
        else parent.insertBefore(el, cursor);
    }
}

function createRow(id, hooks) {
    const title = h('span', { class: 'title' });
    const dot = h('span', { class: 'dot', 'aria-hidden': 'true' });
    const age = h('span', { class: 'age', 'aria-hidden': 'true' });
    const open = h('button', { class: 'srow-open', type: 'button', onclick: () => hooks.open(id) }, title, dot, age);
    const more = iconBtn('more', '更多', e => hooks.menu(e.currentTarget, row.session), 'sm more');
    const el = h('div', { class: 'srow', 'data-sid': id,
        oncontextmenu: e => {
            e.preventDefault();
            hooks.menu({ x: e.clientX, y: e.clientY }, row.session);
        },
    }, open, more);
    const row = { el, open, title, dot, age, more };
    return row;
}

function paintRow(row, s, showRemote, active, unread, now) {
    const status = needsAttention(s) ? 'waiting' : isActiveSession(s) ? 'running' : unread ? 'unread' : '';
    const state = status === 'waiting' ? (s.activity?.outcome === 'paused' && !s.waiting ? '工作流等待复核' : '等你处理')
        : status === 'running' ? '运行中' : status === 'unread' ? '有新结果' : '';
    const glyph = showRemote && isRemote(s.cwd || '') ? 'server' : s.taskId ? 'clock' : s.workflow ? 'flow' : '';
    if (row.glyph !== glyph) {
        row.icon?.remove();
        row.glyph = glyph;
        row.icon = glyph ? icon(glyph, 'ic') : null;
        if (row.icon) row.open.prepend(row.icon);
    }
    const name = s.title || '新会话';
    const classes = ['srow', active && 'active', status].filter(Boolean).join(' ');
    if (row.el.className !== classes) row.el.className = classes;
    if (row.active !== active) {
        row.active = active;
        if (active) row.open.setAttribute('aria-current', 'page');
        else row.open.removeAttribute('aria-current');
    }
    if (row.name !== name || row.cwd !== s.cwd || row.status !== status || row.state !== state) {
        row.state = state;
        row.name = name;
        row.cwd = s.cwd;
        row.status = status;
        row.open.title = s.cwd ? name + '\n' + locLabel(s.cwd) : name;
        row.open.setAttribute('aria-label', state ? name + ' · ' + state : name);
        row.more.setAttribute('aria-label', name + ' · 更多操作');
        row.dot.title = state;
        textIfChanged(row.title, name);
    }
    textIfChanged(row.age, shortAge(s.updated, now));
    row.session = s; // menu actions must use the most recent metadata, including pin changes.
}

export class SidebarList {
    groups = new Map();
    rows = new Map();
    limits = new Map();
    constructor(list, hooks) {
        this.list = list;
        this.hooks = hooks;
        list.addEventListener('keydown', event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
                !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            const current = event.target.closest('.srow-open');
            if (!current) return;
            event.preventDefault();
            const buttons = [...list.querySelectorAll('.srow-open')];
            const index = buttons.indexOf(current);
            if (event.key === 'ArrowUp' && !index) return hooks.focusSearch();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
                : index + (event.key === 'ArrowDown' ? 1 : -1);
            buttons[next]?.focus();
        });
    }
    createGroup({ key, name, glyph, loc }) {
        const count = h('span', { class: 'sg-n' });
        const head = h('div', { class: 'sgroup-h', title: loc ? locLabel(loc) : name },
            glyph && icon(glyph), h('span', { class: 'name' }, name), count);
        if (loc) head.append(
            iconBtn('plus', '在这个项目里新建会话', () => this.hooks.newSession(loc), 'sm'),
            iconBtn('more', '项目操作', e => this.hooks.projectMenu(e.currentTarget, loc), 'sm'));
        const cls = key === 'waiting' ? ' waiting-group' : key === 'pinned' ? ' pinned' : '';
        const el = h('div', { class: 'sgroup' + cls, role: 'group', 'aria-label': name }, head);
        const more = h('button', { class: 'show-more', type: 'button', onclick: () => {
            const previous = group.limit;
            const focused = document.activeElement === more;
            this.limits.set(key, previous + PAGE);
            this.hooks.refresh();
            if (focused) el.children[previous + 1]?.querySelector('.srow-open')?.focus();
        } });
        const group = { el, head, count, more };
        return group;
    }
    render(groups, { current, unread, reset, empty }) {
        const focused = document.activeElement;
        const focusInside = this.list.contains(focused);
        const nextRows = new Map(), nextGroups = new Map();
        const now = Date.now();
        if (reset) this.limits.clear();
        for (const spec of groups) {
            const { key, items } = spec;
            const group = this.groups.get(key) || this.createGroup(spec);
            nextGroups.set(key, group);
            textIfChanged(group.count, items.length ? String(items.length) : '');
            group.limit = this.limits.get(key) ?? spec.limit ?? items.length;
            const children = [group.head];
            const visible = items.slice(0, group.limit);
            // Keep the current thread visible when opened from global search, without
            // forcing all preceding pages of an old project into the DOM.
            if (current && items.length > group.limit) {
                const activeIndex = items.findIndex(s => s.id === current);
                if (activeIndex >= group.limit) visible.push(items[activeIndex]);
            }
            for (const session of visible) {
                const row = this.rows.get(session.id) || createRow(session.id, this.hooks);
                paintRow(row, session, !spec.loc, session.id === current, unread.has(session.id), now);
                nextRows.set(session.id, row);
                children.push(row.el);
            }
            const remaining = items.length - visible.length;
            if (remaining > 0) {
                textIfChanged(group.more, '显示更多 · 还剩 ' + remaining + ' 条');
                children.push(group.more);
            }
            reconcile(group.el, children);
        }
        reconcile(this.list, empty ? [empty] : [...nextGroups.values()].map(group => group.el));
        this.rows = nextRows;
        this.groups = nextGroups;
        if (reset) this.list.scrollTop = 0;
        if (focusInside && focused.isConnected && document.activeElement !== focused)
            focused.focus({ preventScroll: true });
    }
}
