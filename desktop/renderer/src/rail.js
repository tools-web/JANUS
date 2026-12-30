// 0.99.12 布局重排：最左边常驻的竖向图标栏（像 VS Code / Cursor 的活动栏）。
// 以前「项目 / 工作流 / 定时任务」导航、MCP / Skills / 子 Agent 快捷条、头像 / 用量 / 主题 / 设置都挤在会话侧栏里，
// 会话列表只剩一半高度；现在全局入口都在这一条上，侧栏只放会话。侧栏收起后这条还在，随时点「会话」再展开。
import { S } from './state.js';
import { h, icon, logo } from './dom.js';
import { showMenu } from './ui.js';
export class Rail {
    el;
    hk;
    btns = new Map();
    avatar = h('span', { class: 'rail-avatar' });
    updDot = h('i', { class: 'rail-dot', hidden: true });
    inboxCount = h('span', { class: 'rail-inbox-count', hidden: true });
    constructor(hk) {
        this.hk = hk;
        const b = (id, ic, title, onclick, extra) => {
            const el = h('button', { class: 'rail-btn no-drag', type: 'button', 'data-rail': id, title, 'aria-label': title, onclick }, typeof ic === 'string' ? icon(ic) : ic, ...(extra ? [extra] : []));
            this.btns.set(id, el);
            return el;
        };
        this.el = h('nav', { class: 'rail drag', 'aria-label': '全局导航' },
            h('button', { class: 'rail-logo no-drag', type: 'button', title: '回到 JANUS 首页', 'aria-label': '回到 JANUS 首页', onclick: () => hk.home() }, logo()),
            b('new', 'compose', '新建会话（Ctrl+N）', () => hk.newSession()),
            h('span', { class: 'rail-sep', 'aria-hidden': 'true' }),
            b('sessions', 'list', '会话列表（Ctrl+B 显示 / 隐藏）', () => hk.toggleSidebar()),
            hk.inbox && b('inbox', 'inbox', '任务收件箱（F7）', () => hk.inbox(), this.inboxCount),
            b('projects', 'folder', '项目', () => hk.go('projects')),
            b('workflows', 'flow', '工作流', () => hk.go('workflows')),
            b('tasks', 'clock', '定时任务', () => hk.go('tasks')),
            b('ext', 'plug', '扩展：MCP · Skills · 子 Agent · 工具箱', e => this.extMenu(e.currentTarget)),
            h('span', { class: 'grow' }),
            b('usage', 'chart', '用量与花费', () => hk.settings('usage')),
            b('theme', 'moon', '切换浅色 / 深色主题（右键可切材质与强调色）', () => hk.toggleTheme()),
            b('settings', 'settings', '设置（Ctrl+,）', () => hk.settings('general'), this.updDot),
            b('me', this.avatar, '账号与更多', e => hk.meMenu(e.currentTarget)));
        this.btns.get('ext').setAttribute('aria-haspopup', 'menu');
        this.btns.get('theme').addEventListener('contextmenu', e => {
            e.preventDefault();
            if (typeof this.hk.openAppearance === 'function')
                this.hk.openAppearance(e.currentTarget);
            else
                this.appearanceMenu(e.currentTarget);
        });
    }
    /** 2.45.0：左栏主题按钮右键快捷面板——免进设置即时切换材质、强调色与信息密度 */
    appearanceMenu(anchor) {
        const hk = this.hk;
        const p = S.prefs ?? {};
        const set = (patch) => hk.setAppearance?.(patch);
        const surf = p.surfaceStyle || 'studio';
        const acc = p.accent || 'deepseek';
        const dens = p.density || 'comfortable';
        const items = [
            { header: '界面材质' },
            { label: 'Studio 曜石层感', checked: surf === 'studio', onClick: () => set({ surfaceStyle: 'studio' }) },
            { label: '极光深空 Aurora', checked: surf === 'aurora', onClick: () => set({ surfaceStyle: 'aurora' }) },
            { label: '极简纯黑 Obsidian', checked: surf === 'obsidian', onClick: () => set({ surfaceStyle: 'obsidian' }) },
            { label: '温润书房 Paper', checked: surf === 'paper', onClick: () => set({ surfaceStyle: 'paper' }) },
            { sep: true },
            { header: '强调色' },
            { label: 'DeepSeek 极光蓝', checked: acc === 'deepseek', onClick: () => set({ accent: 'deepseek' }) },
            { label: '青岚青', checked: acc === 'cyan', onClick: () => set({ accent: 'cyan' }) },
            { label: '翡翠绿', checked: acc === 'green', onClick: () => set({ accent: 'green' }) },
            { label: '星辰靛', checked: acc === 'indigo', onClick: () => set({ accent: 'indigo' }) },
            { label: '琥珀金', checked: acc === 'amber', onClick: () => set({ accent: 'amber' }) },
            { label: '珊瑚绯', checked: acc === 'rose', onClick: () => set({ accent: 'rose' }) },
            { sep: true },
            { header: '信息密度' },
            { label: '舒展（默认）', checked: dens === 'comfortable', onClick: () => set({ density: 'comfortable' }) },
            { label: '高密专业', checked: dens === 'compact', onClick: () => set({ density: 'compact' }) },
            { sep: true },
            { label: '打开完整外观设置…', icon: 'sliders', onClick: () => hk.settings('appearance') },
        ];
        showMenu(anchor, items, { width: 220, beside: true, menuLabel: '外观与质感' });
    }
    /** Keep the frequent controls in one place. Changing workspaces only
     * changes the shortcut, never the configured tools or permissions. */
    extMenu(anchor, all = false) {
        const hk = this.hk;
        const { area, canConfigure, paused } = hk.toolContext?.() ?? {};
        const open = (id, label, icon) => ({ label, icon, onClick: () => hk.settings(id) });
        const areas = [
            ['coding', '编程开发', 'code'], ['daily', '日常效率', 'spark'],
            ['security', '攻防安全', 'target'], ['forensics', '电子取证', 'shield'], ['ir', '应急响应', 'pulse'],
        ];
        const current = areas.find(([id]) => id === area);
        const items = all ? [
            { label: '返回扩展', icon: 'left', onClick: () => this.extMenu(anchor) },
            { sep: true }, { header: '工具箱' },
            ...areas.map(([id, label, icon]) => ({ ...open(id, label, icon), checked: area === id })),
            { sep: true }, { header: '更多设置' },
            open('browser', '浏览器', 'globe'), open('computer', '电脑操作', 'monitor'),
            open('sentinel-traffic', '全链哨兵设置', 'layers'),
        ] : [
            { header: '扩展' },
            open('mcp', 'MCP 插件', 'plug'), open('skills', 'Skills 技能库', 'book'), open('agents', '子 Agent', 'bot'),
            ...(canConfigure ? [{ label: paused ? '运行方案 · MCP 已暂停' : '运行方案', icon: 'sliders',
                desc: 'F8', onClick: hk.runSetup }] : []),
            { sep: true }, { header: '工作区' },
            { label: '工具与环境', icon: 'zap', onClick: hk.toolSetup },
            ...(current ? [{ ...open(...current), desc: '当前模式' }] : []),
            { label: '所有工具箱与设置', icon: 'layers', desc: '›', onClick: () => this.extMenu(anchor, true) },
            { sep: true }, open('permissions', '权限与规则', 'shield-check'),
        ];
        showMenu(anchor, items, { width: 254, beside: true, menuLabel: all ? '所有工具箱与设置' : '扩展' });
    }
    /** 有新版本：设置图标上亮一个点（侧栏底部仍有完整提示） */
    setUpdate(on) {
        this.updDot.hidden = !on;
    }
    setInbox(count) {
        const b = this.btns.get('inbox');
        if (!b) return;
        const label = '任务收件箱（F7）' + (count ? ` · ${count} 项待处理` : '');
        if (b.title === label) return;
        b.title = label;
        b.setAttribute('aria-label', label);
        this.inboxCount.hidden = !count;
        this.inboxCount.textContent = count > 99 ? '99+' : String(count);
    }
    render() {
        const onAuto = S.screen === 'automation';
        const active = {
            sessions: Boolean(this.hk.sidebarShown?.()),
            projects: S.screen === 'projects',
            workflows: onAuto && S.autoTab !== 'tasks',
            tasks: onAuto && S.autoTab === 'tasks',
        };
        for (const [id, el] of this.btns) {
            const on = Boolean(active[id]);
            el.classList.toggle('on', on);
            if (id in active)
                el.setAttribute('aria-pressed', String(on));
        }
        const dark = document.documentElement?.dataset?.dark === '1';
        const theme = this.btns.get('theme');
        theme.replaceChildren(icon(dark ? 'sun' : 'moon'));
        theme.title = dark ? '切换到浅色主题' : '切换到深色主题';
        theme.setAttribute('aria-label', theme.title);
        const user = S.boot?.user || 'JANUS';
        this.avatar.textContent = user.slice(0, 2).toUpperCase();
        this.btns.get('me').title = `${user} · 账号与更多${S.boot?.version ? `（JANUS ${S.boot.version}）` : ''}`;
    }
}
