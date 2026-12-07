import { S } from './state.js';
import { dateGroup, h, icon, iconBtn, isRemote, locLabel, locName, logo, modelLabel } from './dom.js';
import { showMenu } from './ui.js';
import { WORKSPACE_MODES, normalizeWorkspaceMode } from './workspace-mode.js';
/** 0.40 会话行尾的紧凑时间：9m / 2h / 3d / 2mo */
function shortAge(t) {
    const s = (Date.now() - t) / 1000;
    if (!Number.isFinite(s))
        return '';
    if (s < 60)
        return 'now';
    if (s < 3600)
        return `${Math.floor(s / 60)}m`;
    if (s < 86400)
        return `${Math.floor(s / 3600)}h`;
    if (s < 86400 * 30)
        return `${Math.floor(s / 86400)}d`;
    return `${Math.floor(s / (86400 * 30))}mo`;
}
export function unarchivedWorkspaceSessionIds(sessions, loc, { runningIds, includePinned = false } = {}) {
    const normLoc = (v) => {
        const s = String(v ?? '').trim().replace(/[\\/]+$/, '');
        return /^[a-zA-Z]:/.test(s) ? s.toLowerCase().replace(/\//g, '\\') : s;
    };
    const target = normLoc(loc);
    if (!target)
        return [];
    const running = runningIds instanceof Set ? runningIds : new Set(Array.isArray(runningIds) ? runningIds : []);
    return (Array.isArray(sessions) ? sessions : [])
        .filter(s => s && !s.archivedAt && normLoc(s.cwd) === target && !running.has(s.id) && (includePinned || !s.pinned))
        .map(s => s.id);
}
export function calcSidebarDragWidth({ clientX, leftEdge, viewportWidth, minWidth = 180, maxWidth = 420, minMainWidth = 420 } = {}) {
    const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280;
    const edge = Number.isFinite(leftEdge) && leftEdge >= 0 ? leftEdge : 44;
    const dynamicMax = Math.max(minWidth, Math.min(maxWidth, Math.floor(Math.min(vw * 0.36, vw - edge - minMainWidth))));
    const raw = Math.round(clientX - edge);
    return Math.max(minWidth, Math.min(dynamicMax, raw));
}
/** 2.6.69：侧边栏多关键词空格分词（AND）过滤会话（标题 / 项目 / 模型 / 案件） */
export function filterSidebarSessions(sessions, rawQuery) {
    const list = Array.isArray(sessions) ? sessions : [];
    const tokens = String(rawQuery ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length)
        return list;
    return list.filter(s => {
        const hay = [
            s?.customTitle,
            s?.title,
            s?.cwd,
            s?.cwd ? locName(s.cwd) : '',
            s?.model,
            s?.caseName,
            s?.provider,
        ].filter(Boolean).join('\n').toLowerCase();
        return tokens.every(tok => hay.includes(tok));
    });
}
export class Sidebar {
    el;
    resizer;
    modeSeg = h('div', { class: 'ws-mode-seg no-drag', role: 'tablist', 'aria-label': '工作模式切换' });
    list = h('div', { class: 'side-scroll' });
    nav = h('div', { class: 'side-nav' });
    secBar = h('div', { class: 'side-sec-bar' });
    me = h('button', { class: 'me' });
    // 0.82：磁盘上已经是新版本、正在跑的还是旧的 → 提示重启（hk.restart 负责确认和恢复）
    upd = h('button', { class: 'side-update', hidden: true });
    usageBtn = iconBtn('chart', '用量与花费', () => this.hk.settings('usage'), 'sm side-foot-btn');
    themeBtn = iconBtn('moon', '切换浅色 / 深色主题', () => this.hk.toggleTheme(), 'sm side-foot-btn');
    settingsBtn = iconBtn('settings', '设置（Ctrl+,）', () => this.hk.settings('general'), 'sm side-foot-btn');
    expanded = new Set();
    filter = 'all';
    query = '';
    searchWrap;
    searchInput;
    searchClear;
    searchCount;
    hk;
    constructor(hk) {
        this.hk = hk;
        this.resizer = h('div', {
            class: 'sidebar-resizer no-drag',
            role: 'separator',
            'aria-orientation': 'vertical',
            'aria-label': '调整会话侧栏宽度',
            title: '拖动调整会话侧栏宽度（双击恢复默认）',
        });
        this.resizer.addEventListener('pointerdown', (e) => {
            if (e.button !== 0)
                return;
            e.preventDefault?.();
            let dragging = true;
            let lastW = null;
            const rect = this.el?.getBoundingClientRect?.();
            const leftEdge = rect && Number.isFinite(rect.left) ? rect.left : 44;
            try { this.resizer.setPointerCapture?.(e.pointerId); } catch { }
            this.resizer.classList.add('dragging');
            this.hk?.onResizing?.(true);
            const compute = (x) => calcSidebarDragWidth({ clientX: x, leftEdge, viewportWidth: globalThis.innerWidth || 1280 });
            const move = (ev) => {
                if (!dragging || !Number.isFinite(ev.clientX))
                    return;
                lastW = compute(ev.clientX);
                this.hk?.onResize?.(lastW, false);
            };
            const finish = (ev) => {
                if (!dragging)
                    return;
                dragging = false;
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', finish);
                window.removeEventListener('pointercancel', finish);
                this.resizer.classList.remove('dragging');
                this.hk?.onResizing?.(false);
                const w = ev.type === 'pointerup' && Number.isFinite(ev.clientX) ? compute(ev.clientX) : lastW;
                if (w != null)
                    this.hk?.onResize?.(w, true);
            };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', finish);
            window.addEventListener('pointercancel', finish);
        });
        this.resizer.addEventListener('dblclick', () => this.hk?.onResize?.(232, true));
        this.searchInput = h('input', {
            type: 'text',
            class: 'side-search-inp',
            placeholder: '筛选会话、项目或模型…',
            'aria-label': '快速筛选左侧会话',
            autocomplete: 'off',
            spellcheck: false,
        });
        this.searchCount = h('span', { class: 'side-search-cnt', hidden: true });
        this.searchClear = h('button', {
            type: 'button',
            class: 'side-search-clr',
            hidden: true,
            title: '清空筛选（Esc）',
            'aria-label': '清空会话筛选',
            onclick: () => {
                this.query = '';
                this.searchInput.value = '';
                this.render();
                this.searchInput.focus();
            },
        }, icon('x'));
        this.searchInput.addEventListener('input', () => {
            this.query = this.searchInput.value;
            this.render();
        });
        this.searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.query) {
                e.preventDefault();
                this.query = '';
                this.searchInput.value = '';
                this.render();
            }
        });
        this.searchWrap = h('div', { class: 'side-search', hidden: true },
            icon('search', 'side-search-ic'),
            this.searchInput,
            this.searchCount,
            this.searchClear);
        this.el = h('aside', { class: 'sidebar' },
            this.resizer,
            // 0.99.12：logo、导航、头像 / 用量 / 主题 / 设置都搬到左边的图标栏（rail.js），侧栏只放会话
            h('div', { class: 'side-top drag' },
                h('span', { class: 'side-title' }, '会话'),
                h('span', { class: 'grow' }),
                this.modeSeg,
                iconBtn('sidebar', '隐藏会话列表（Ctrl+B）', () => hk.hide(), 'sm')),
            this.nav,
            this.searchWrap,
            this.secBar,
            this.list,
            h('div', { class: 'side-foot' }, this.upd));
        this.upd.addEventListener('click', () => {
            if (this.upd.dataset.mode === 'remote')
                this.hk.settings?.('about');
            else
                this.hk.restart?.();
        });
        this.me.addEventListener('click', () => this.meMenu(this.me));
    }
    // The on-disk update takes priority, but clearing it must reveal any
    // still-current remote offer (and never revive a withdrawn one).
    setUpdate(version) {
        this.diskUpdate = version;
        this.paintUpdate();
    }
    setRemoteUpdate(version) {
        this.remoteUpdate = version;
        this.paintUpdate();
    }
    paintUpdate() {
        const disk = !!this.diskUpdate;
        const version = this.diskUpdate || this.remoteUpdate;
        this.upd.dataset.mode = disk ? 'disk' : 'remote';
        this.upd.hidden = !version;
        this.upd.replaceChildren();
        this.upd.title = '';
        if (!version) return;
        this.upd.append(icon(disk ? 'refresh' : 'download'),
            h('span', { class: 'su-t' }, (disk ? '磁盘新版 ' : '发现新版 ') + version),
            h('span', { class: 'su-a' }, disk ? '重启' : '去更新'));
        this.upd.title = disk
            ? '运行中 ' + (S.boot?.version || '未知') + '，磁盘业务包 ' + version + '。点击重启，重启后请核对版本。'
            : '更新源提供 JANUS ' + version + '。点击进入「关于与更新」查看校验和安装状态。';
    }
    navItem(ic, label, on, onclick, badge) {
        return h('button', { class: `nav-item ${on ? 'on' : ''}`, onclick }, icon(ic), h('span', { class: 'nl' }, label), badge ? h('span', { class: 'nav-badge' }, badge) : null);
    }
    render() {
        this.hk.afterRender?.();
        const verEl = this.el.querySelector('.brand-ver');
        if (verEl)
            verEl.textContent = S.boot?.version ? `v${S.boot.version}` : '';
        const wmode = normalizeWorkspaceMode(S.prefs?.workspaceMode);
        this.el.dataset.wmode = wmode;
        this.modeSeg.replaceChildren(...WORKSPACE_MODES.map(m => h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': String(m.id === wmode),
            class: `ws-mode-btn m-${m.id}${m.id === wmode ? ' on' : ''}`,
            title: m.title,
            onclick: () => this.hk.setWorkspaceMode?.(m.id),
        }, m.label)));
        const sessions = S.sessions.filter(s => !s.archivedAt);
        const projSet = new Set(S.prefs.recentProjects ?? []);
        for (const s of sessions)
            projSet.add(s.cwd);
        const projCount = projSet.size ? String(projSet.size) : '';
        const onWorkflows = S.screen === 'automation' && S.autoTab !== 'tasks';
        const onTasks = S.screen === 'automation' && S.autoTab === 'tasks';
        this.nav.replaceChildren(
            h('div', { class: 'side-act-row' },
                h('button', { class: 'nav-new', onclick: () => this.hk.newSession(), title: '新建会话（Ctrl+N）' }, icon('compose'), h('span', null, '新建会话'), h('span', { class: 'kbd' }, 'Ctrl N')),
                h('button', { class: 'nav-search-btn', onclick: () => this.hk.search(), title: '搜索会话与命令（Ctrl+K）', 'aria-label': '搜索会话与命令' }, icon('search'))));
        const user = S.boot?.user || 'JANUS';
        const prov = S.config?.provider || '';
        const model = S.config?.profiles.find(p => p.name === prov)?.model;
        const subText = model ? modelLabel(model) : prov || `v${S.boot?.version ?? ''}`;
        this.me.replaceChildren(h('span', { class: 'avatar' }, user.slice(0, 2).toUpperCase()), h('span', { class: 'who' }, h('b', null, user), h('small', { title: subText }, subText)));
        const dark = document.documentElement.dataset.dark === '1';
        this.themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon'));
        this.themeBtn.title = dark ? '切换到浅色主题' : '切换到深色主题';
        this.themeBtn.setAttribute('aria-label', this.themeBtn.title);

        const activeCount = sessions.filter(s => s.running || s.waiting).length;
        const pinnedCount = sessions.filter(s => s.pinned).length;
        if (this.filter === 'active' && !activeCount)
            this.filter = 'all';
        if (this.filter === 'pinned' && !pinnedCount)
            this.filter = 'all';
        const groupByProject = S.prefs.groupBy === 'project';
        const filterChips = (activeCount || pinnedCount)
            ? h('div', { class: 'side-filters', role: 'tablist', 'aria-label': '筛选会话' },
                h('button', { class: `sf-btn${this.filter === 'all' ? ' on' : ''}`, onclick: () => { this.filter = 'all'; this.render(); } }, '全部'),
                activeCount ? h('button', { class: `sf-btn${this.filter === 'active' ? ' on' : ''}`, onclick: () => { this.filter = 'active'; this.render(); } }, `活跃 ${activeCount}`) : null,
                pinnedCount ? h('button', { class: `sf-btn${this.filter === 'pinned' ? ' on' : ''}`, onclick: () => { this.filter = 'pinned'; this.render(); } }, `置顶 ${pinnedCount}`) : null)
            : h('span', { class: 'side-sec-lbl' }, '最近会话', sessions.length ? h('em', null, String(sessions.length)) : null);
        this.secBar.replaceChildren(
            filterChips,
            h('span', { class: 'grow' }),
            h('button', {
                class: 'side-group-btn',
                title: groupByProject ? '当前按项目分组，点击切换为按时间' : '当前按时间分组，点击切换为按项目',
                onclick: () => this.hk.setGroupBy(groupByProject ? 'date' : 'project'),
            }, icon(groupByProject ? 'folder' : 'calendar'), h('span', null, groupByProject ? '项目' : '时间')));

        if (!sessions.length) {
            this.searchWrap.hidden = true;
            this.list.replaceChildren(h('div', { class: 'empty-side' }, '还没有会话。新建一个会话，或者先打开一个项目文件夹。'));
            return;
        }
        const hasQuery = Boolean(this.query.trim());
        this.searchWrap.hidden = sessions.length < 4 && !hasQuery;
        this.searchClear.hidden = !hasQuery;
        const tabFiltered = this.filter === 'active'
            ? sessions.filter(s => s.running || s.waiting)
            : this.filter === 'pinned'
                ? sessions.filter(s => s.pinned)
                : sessions;
        const filtered = hasQuery ? filterSidebarSessions(tabFiltered, this.query) : tabFiltered;
        this.searchCount.hidden = !hasQuery;
        if (hasQuery)
            this.searchCount.textContent = `${filtered.length}/${tabFiltered.length}`;
        if (hasQuery && !filtered.length) {
            this.list.replaceChildren(h('div', { class: 'empty-side side-no-hit' },
                h('p', null, `没有匹配「${this.query.trim()}」的会话`),
                h('button', { type: 'button', class: 'btn sm ghost', onclick: () => {
                    this.query = '';
                    this.searchInput.value = '';
                    this.render();
                    this.searchInput.focus();
                } }, '清除筛选')));
            return;
        }
        // 0.80 UI：「等你处理」置顶成一组（参考 Agent-Autoloop「需要你拍板的才来找你」）——处理完自动回到原来的分组
        const waiting = filtered.filter(s => s.waiting);
        const pinned = this.filter === 'pinned' ? [] : filtered.filter(s => s.pinned && !s.waiting);
        const rest = this.filter === 'pinned' ? filtered.filter(s => !s.waiting) : filtered.filter(s => !s.pinned && !s.waiting);
        if (groupByProject)
            this.renderProjects(rest);
        else
            this.renderDates(rest);
        if (pinned.length) {
            this.list.prepend(h('div', { class: 'sgroup pinned' }, h('div', { class: 'sgroup-h' }, icon('pin'), h('span', { class: 'name' }, '已置顶')), pinned.map(s => this.row(s, true))));
        }
        if (waiting.length) {
            this.list.prepend(h('div', { class: 'sgroup waiting-group' }, h('div', { class: 'sgroup-h' }, icon('alert'), h('span', { class: 'name' }, '等你处理'), h('span', { class: 'sg-n' }, String(waiting.length))), waiting.map(s => this.row(s, true))));
        }
    }
    renderDates(sessions) {
        const groups = new Map();
        for (const s of sessions) {
            const g = dateGroup(s.updated);
            if (!groups.has(g))
                groups.set(g, []);
            groups.get(g).push(s);
        }
        this.list.replaceChildren(...[...groups].map(([name, list]) => {
            const limit = this.expanded.has(name) ? 500 : name === '今天' || name === '昨天' ? 50 : 12;
            return h('div', { class: 'sgroup' }, h('div', { class: 'sgroup-h' }, h('span', { class: 'name' }, name)), list.slice(0, limit).map(s => this.row(s, true)), list.length > limit ? this.more(name, list.length) : null);
        }));
    }
    /** 项目顺序：有会话的按最近活动排，其余按最近打开 */
    renderProjects(sessions) {
        const by = new Map();
        for (const s of sessions) {
            if (!by.has(s.cwd))
                by.set(s.cwd, []);
            by.get(s.cwd).push(s);
        }
        const order = [...by.keys()].sort((a, b) => (by.get(b)[0]?.updated ?? 0) - (by.get(a)[0]?.updated ?? 0));
        for (const r of S.prefs.recentProjects)
            if (!by.has(r))
                order.push(r);
        this.list.replaceChildren(...order.map(loc => {
            const list = by.get(loc) ?? [];
            const limit = this.expanded.has(loc) ? 500 : 6;
            return h('div', { class: 'sgroup' }, h('div', { class: 'sgroup-h', title: locLabel(loc) }, icon(isRemote(loc) ? 'server' : 'folder'), h('span', { class: 'name' }, locName(loc)), iconBtn('plus', '在这个项目里新建会话', () => this.hk.newSession(loc), 'sm'), iconBtn('more', '更多', e => this.projectMenu(e.currentTarget, loc), 'sm')), list.slice(0, limit).map(s => this.row(s, false)), list.length > limit ? this.more(loc, list.length) : null);
        }));
    }
    more(key, n) {
        return h('button', { class: 'show-more', onclick: () => {
                this.expanded.add(key);
                this.render();
            } }, `显示全部 ${n} 条`);
    }
    row(s, showRemote) {
        const state = s.waiting ? 'waiting' : s.running ? 'running' : S.unread.has(s.id) ? 'unread' : '';
        return h('div', {
            class: `srow ${s.id === S.current && S.screen === 'session' ? 'active' : ''} ${state}`,
            role: 'button', tabindex: 0, title: `${s.title}\n${locLabel(s.cwd)}`, 'data-sid': s.id,
            onclick: () => this.hk.open(s.id),
            onkeydown: (e) => e.key === 'Enter' && this.hk.open(s.id),
            oncontextmenu: (e) => {
                e.preventDefault();
                this.sessionMenu({ x: e.clientX, y: e.clientY }, s);
            },
        }, showRemote && isRemote(s.cwd) ? icon('server', 'ic') : s.taskId ? icon('clock', 'ic') : s.workflow ? icon('flow', 'ic') : null, h('span', { class: 'title' }, s.title || '新会话'), h('span', { class: 'dot', title: s.waiting ? '等你处理' : s.running ? '运行中' : state === 'unread' ? '有新结果' : '' }), s.updated ? h('span', { class: 'age' }, shortAge(s.updated)) : null, iconBtn('more', '更多', e => {
            e.stopPropagation();
            this.sessionMenu(e.currentTarget, s);
        }, 'sm more'));
    }
    sessionMenu(at, s) {
        const remote = isRemote(s.cwd);
        showMenu(at, [
            { header: locLabel(s.cwd) },
            { label: s.pinned ? '取消置顶' : '置顶', icon: 'pin', onClick: () => this.hk.pin(s.id) },
            { label: '重命名', icon: 'edit', onClick: () => this.hk.rename(s.id) },
            { label: '分叉为新会话', icon: 'fork', onClick: () => this.hk.fork(s.id) },
            { label: '导出为 Markdown', icon: 'download', onClick: () => this.hk.exportMd(s.id) },
            remote ? { label: '用编辑器打开（Remote-SSH）', icon: 'code', onClick: () => this.hk.editor(s.cwd) } : { label: '在资源管理器中打开项目', icon: 'folder', onClick: () => this.hk.reveal(s.cwd) },
            { sep: true },
            { label: '归档', icon: 'archive', onClick: () => this.hk.archive(s.id) },
            { label: '删除会话', icon: 'trash', danger: true, onClick: () => this.hk.remove(s.id) },
        ], { width: 260 });
    }
    projectMenu(at, loc) {
        const remote = isRemote(loc);
        const items = [
            { header: locLabel(loc) },
            { label: '新建会话', icon: 'plus', onClick: () => this.hk.newSession(loc) },
            { label: '在独立工作树中新建会话…', sub: '新建 Git 分支和工作树，把这次尝试和主分支隔开', icon: 'branch', onClick: () => this.hk.newWorktree(loc) },
            { sep: true },
        ];
        if (!remote)
            items.push({ label: '在资源管理器中打开', icon: 'folder', onClick: () => this.hk.reveal(loc) });
        items.push({ label: remote ? '用编辑器打开（Remote-SSH）' : '用编辑器打开', icon: 'code', onClick: () => this.hk.editor(loc) });
        const runningIds = new Set([...(S.views?.entries?.() ?? [])].filter(([, v]) => v?.busy).map(([id]) => id));
        const archivable = unarchivedWorkspaceSessionIds(S.sessions, loc, { runningIds });
        if (archivable.length && this.hk.archiveWorkspace) {
            items.push({ sep: true }, {
                label: `归档该工作区全部会话（${archivable.length}）`,
                sub: '已置顶与运行中的会话会保留，可在「设置 → 已归档」恢复',
                icon: 'archive',
                onClick: () => this.hk.archiveWorkspace(loc, archivable),
            });
        }
        items.push({ sep: true }, { label: '从列表中移除', icon: 'x', onClick: () => this.hk.forget(loc) });
        showMenu(at, items, { width: 290 });
    }
    groupMenu(at) {
        showMenu(at, [
            { header: '会话分组' },
            { label: '按时间', icon: 'calendar', checked: S.prefs.groupBy !== 'project', onClick: () => this.hk.setGroupBy('date') },
            { label: '按项目', icon: 'folder', checked: S.prefs.groupBy === 'project', onClick: () => this.hk.setGroupBy('project') },
        ], { width: 200 });
    }
    meMenu(anchor = this.me, opts = {}) {
        const dark = document.documentElement.dataset.dark === '1';
        showMenu(anchor, [
            { header: S.boot?.user ?? '' },
            { label: '设置', icon: 'settings', desc: 'Ctrl+,', onClick: () => this.hk.settings('general') },
            { label: '模型服务', icon: 'spark', onClick: () => this.hk.settings('providers') },
            { label: '用量', icon: 'chart', onClick: () => this.hk.settings('usage') },
            { label: '键盘快捷键', icon: 'keyboard', onClick: () => this.hk.settings('shortcuts') },
            { label: dark ? '切换到浅色' : '切换到深色', icon: dark ? 'sun' : 'moon', onClick: () => this.hk.toggleTheme() },
            { sep: true },
            { label: '已归档的会话', icon: 'archive', onClick: () => this.hk.settings('archived') },
            { label: '诊断', icon: 'pulse', onClick: () => this.hk.settings('diag') },
            { label: `关于 JANUS ${S.boot?.version ?? ''}`, icon: 'info', onClick: () => this.hk.settings('about') },
        ], { width: 248, ...opts });
    }
}
