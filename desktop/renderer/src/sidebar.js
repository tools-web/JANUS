import { createWorkspaceSplitter } from './workspace-splitter.js';
import { S } from './state.js';
import { h, icon, iconBtn, isRemote, locLabel, locName } from './dom.js';
import { showMenu } from './ui.js';
import { WORKSPACE_MODES, normalizeWorkspaceMode } from './workspace-mode.js';
import { SidebarList, sessionGroups } from './sidebar-list.js';
import { isActiveSession } from './inbox-model.js';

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
    modeSeg = h('div', { class: 'ws-mode-seg no-drag', role: 'group', 'aria-label': '工作模式切换' });
    list = h('div', { class: 'side-scroll', 'aria-label': '会话列表', role: 'navigation' });
    nav = h('div', { class: 'side-nav' });
    secBar = h('div', { class: 'side-sec-bar' });
    me = h('button', { class: 'me' });
    // 0.82：磁盘上已经是新版本、正在跑的还是旧的 → 提示重启（hk.restart 负责确认和恢复）
    upd = h('button', { class: 'side-update', hidden: true });
    searchFrame = null;
    composing = false;
    lastFilter = '';
    lastQuery = '';
    filters = new Map();
    filter = 'all';
    query = '';
    searchWrap;
    searchInput;
    searchClear;
    searchCount;
    hk;
    constructor(hk) {
        this.hk = hk;
        this.resizer = createWorkspaceSplitter({
            side: 'sidebar', pane: () => this.el, calculate: calcSidebarDragWidth, hooks: this.hk,
        });
        this.searchInput = h('input', {
            type: 'text',
            class: 'side-search-inp',
            placeholder: '筛选会话或项目…',
            'aria-label': '快速筛选左侧会话',
            autocomplete: 'off',
            spellcheck: false,
        });
        this.searchCount = h('span', { class: 'side-search-cnt', hidden: true, role: 'status' });
        this.searchClear = h('button', {
            type: 'button',
            class: 'side-search-clr',
            hidden: true,
            title: '清空筛选（Esc）',
            'aria-label': '清空会话筛选',
            onclick: () => this.clearSearch(),
        }, icon('x'));
        this.searchInput.addEventListener('compositionstart', () => { this.composing = true; });
        this.searchInput.addEventListener('compositionend', () => {
            this.composing = false;
            this.scheduleSearch();
        });
        this.searchInput.addEventListener('input', e => {
            if (!this.composing && !e.isComposing) this.scheduleSearch();
        });
        this.searchInput.addEventListener('keydown', e => {
            if (this.composing || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.key === 'Escape' && this.searchInput.value) {
                e.preventDefault();
                e.stopPropagation();
                this.clearSearch();
            } else if (e.key === 'ArrowDown' || (e.key === 'Enter' && this.searchInput.value.trim())) {
                e.preventDefault();
                e.stopPropagation();
                this.applySearch();
                const first = this.list.querySelector('.srow-open');
                if (e.key === 'ArrowDown') first?.focus();
                else if (!e.repeat) first?.click();
            }
        });
        this.searchWrap = h('div', { class: 'side-search', hidden: true },
            icon('search', 'side-search-ic'),
            this.searchInput,
            this.searchCount,
            this.searchClear);
        this.initControls();
        this.sessionList = new SidebarList(this.list, {
            open: id => this.hk.open(id),
            menu: (anchor, session) => this.sessionMenu(anchor, session),
            newSession: loc => this.hk.newSession(loc),
            projectMenu: (anchor, loc) => this.projectMenu(anchor, loc),
            refresh: () => this.renderSessions(),
            focusSearch: () => this.searchInput.focus(),
        });
        this.el = h('aside', { class: 'sidebar', id: 'workspace-sidebar' },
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
    initControls() {
        for (const mode of WORKSPACE_MODES) {
            this.modeSeg.append(h('button', {
                type: 'button', class: 'ws-mode-btn m-' + mode.id, title: mode.title,
                onclick: () => this.hk.setWorkspaceMode?.(mode.id),
            }, mode.label));
        }
        this.nav.append(h('div', { class: 'side-act-row' },
            h('button', { class: 'nav-new', onclick: () => this.hk.newSession(), title: '新建会话（Ctrl+N）' },
                icon('compose'), h('span', null, '新建会话'), h('span', { class: 'kbd' }, 'Ctrl N')),
            h('button', { class: 'nav-search-btn', onclick: () => this.hk.search(),
                title: '搜索会话与命令（Ctrl+K）', 'aria-label': '搜索会话与命令' }, icon('search'))));
        const filters = h('div', { class: 'side-filters', role: 'group', 'aria-label': '筛选会话' });
        for (const [key, label] of [['all', '全部'], ['active', '活跃'], ['pinned', '置顶']]) {
            const count = h('span', { class: 'sf-count' });
            const btn = h('button', { type: 'button', class: 'sf-btn', onclick: () => {
                if (this.filter !== key) {
                    this.filter = key;
                    this.renderSessions();
                }
            } }, label, count);
            filters.append(btn);
            this.filters.set(key, { btn, count, label });
        }
        this.groupBtn = h('button', { class: 'side-group-btn', type: 'button',
            onclick: () => this.hk.setGroupBy(this.byProject ? 'date' : 'project') });
        this.secBar.append(filters, h('span', { class: 'grow' }), this.groupBtn);
        this.empty = h('div', { class: 'empty-side side-welcome' },
            icon('folder'), h('strong', null, '从项目开始'),
            h('span', null, '打开文件夹后，这里的会话可以按项目归类。'),
            h('button', { type: 'button', onclick: () => this.hk.pickProject() }, icon('plus'), '打开文件夹'));
        this.noHitLabel = h('p');
        this.noHit = h('div', { class: 'empty-side side-no-hit' }, this.noHitLabel,
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => this.clearSearch() }, '清除筛选'));
    }
    scheduleSearch() {
        if (this.searchFrame != null) return;
        this.searchFrame = requestAnimationFrame(() => {
            this.searchFrame = null;
            if (!this.composing) this.applySearch();
        });
    }
    applySearch() {
        if (this.searchFrame != null) cancelAnimationFrame(this.searchFrame);
        this.searchFrame = null;
        if (this.query === this.searchInput.value) return;
        this.query = this.searchInput.value;
        this.renderSessions();
    }
    clearSearch() {
        this.searchInput.value = '';
        this.applySearch();
        this.searchInput.focus();
    }
    render() {
        this.hk.afterRender?.();
        const mode = normalizeWorkspaceMode(S.prefs?.workspaceMode);
        if (mode !== this.el.dataset.wmode) {
            this.el.dataset.wmode = mode;
            WORKSPACE_MODES.forEach(({ id }, index) => {
                const btn = this.modeSeg.children[index];
                btn.classList.toggle('on', id === mode);
                btn.setAttribute('aria-pressed', String(id === mode));
            });
        }
        this.renderSessions();
    }
    renderSessions() {
        const sessions = S.sessions.filter(s => !s.archivedAt);
        const counts = { all: sessions.length, active: 0, pinned: 0 };
        for (const s of sessions) {
            if (isActiveSession(s)) counts.active++;
            if (s.pinned) counts.pinned++;
        }
        if (!counts[this.filter]) this.filter = 'all';
        for (const [key, { btn, count, label }] of this.filters) {
            const n = String(counts[key]);
            if (count.textContent !== n) {
                count.textContent = n;
                btn.title = label + '会话 · ' + n;
                btn.hidden = key !== 'all' && !counts[key];
            }
            if (this.filter !== this.lastFilter) {
                btn.classList.toggle('on', this.filter === key);
                btn.setAttribute('aria-pressed', String(this.filter === key));
            }
        }
        const byProject = S.prefs.groupBy === 'project';
        const query = this.query.trim();
        const reset = this.byProject !== byProject || this.lastFilter !== this.filter || this.lastQuery !== query;
        if (this.byProject !== byProject) {
            this.byProject = byProject;
            this.groupBtn.title = byProject ? '按项目分组，切换为按时间' : '按时间分组，切换为按项目';
            this.groupBtn.setAttribute('aria-label', this.groupBtn.title);
            this.groupBtn.replaceChildren(icon(byProject ? 'folder' : 'calendar'), h('span', null, byProject ? '项目' : '时间'));
        }
        this.lastQuery = query;
        this.lastFilter = this.filter;
        const scoped = this.filter === 'active' ? sessions.filter(isActiveSession)
            : this.filter === 'pinned' ? sessions.filter(s => s.pinned) : sessions;
        const visible = query ? filterSidebarSessions(scoped, query) : scoped;
        this.searchWrap.hidden = !sessions.length && !query;
        this.searchClear.hidden = !this.query;
        this.searchCount.hidden = !query;
        const count = visible.length + '/' + scoped.length;
        if (query && this.searchCount.textContent !== count) this.searchCount.textContent = count;
        const empty = !sessions.length ? this.empty : !visible.length ? this.noHit : null;
        if (empty === this.noHit) this.noHitLabel.textContent = '没有匹配「' + query + '」的会话';
        const groups = empty ? [] : sessionGroups(visible, {
            filter: this.filter, byProject,
            recent: !query && this.filter === 'all' ? S.prefs.recentProjects ?? [] : [],
        });
        this.sessionList.render(groups, {
            current: S.screen === 'session' ? S.current : null, unread: S.unread, reset, empty,
        });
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
            { label: 'Studio 外观工作室…', icon: 'palette', desc: 'Alt+P', onClick: () => (this.hk.openAppearance ? this.hk.openAppearance(anchor) : this.hk.settings('appearance')) },
            { label: dark ? '切换到浅色' : '切换到深色', icon: dark ? 'sun' : 'moon', onClick: () => this.hk.toggleTheme() },
            { sep: true },
            { label: '已归档的会话', icon: 'archive', onClick: () => this.hk.settings('archived') },
            { label: '诊断', icon: 'pulse', onClick: () => this.hk.settings('diag') },
            { label: `关于 JANUS ${S.boot?.version ?? ''}`, icon: 'info', onClick: () => this.hk.settings('about') },
        ], { width: 248, ...opts });
    }
}
