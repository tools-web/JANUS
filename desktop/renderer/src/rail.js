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
            b('projects', 'folder', '项目', () => hk.go('projects')),
            b('workflows', 'flow', '工作流', () => hk.go('workflows')),
            b('tasks', 'clock', '定时任务', () => hk.go('tasks')),
            b('ext', 'plug', '扩展：MCP · Skills · 子 Agent · 工具箱', e => this.extMenu(e.currentTarget)),
            h('span', { class: 'grow' }),
            b('usage', 'chart', '用量与花费', () => hk.settings('usage')),
            b('theme', 'moon', '切换浅色 / 深色主题', () => hk.toggleTheme()),
            b('settings', 'settings', '设置（Ctrl+,）', () => hk.settings('general'), this.updDot),
            b('me', this.avatar, '账号与更多', e => hk.meMenu(e.currentTarget)));
    }
    /** 扩展：低频的配置入口收在一个菜单里（以前常驻在会话侧栏顶上） */
    extMenu(anchor) {
        const hk = this.hk;
        showMenu(anchor, [
            { header: '全链哨兵' },
            { label: '执行与审计 · 流量', icon: 'pulse', desc: 'HTTP 报文检索与导出', onClick: () => hk.settings('sentinel-traffic') },
            { label: 'MITM 与下游代理', icon: 'link', desc: '本机抓包与链式代理', onClick: () => hk.settings('sentinel-mitm') },
            { label: '报告中心与模板', icon: 'file', desc: '强制 HTML 模板预览', onClick: () => hk.settings('sentinel-reports') },
            { label: '漏洞中枢', icon: 'shield-alert', desc: 'PoC 必填 · 评比 · 通知', onClick: () => hk.settings('sentinel-vulns') },
            { label: '持续目标与工作链路', icon: 'branch', desc: 'engineeringRunId ↔ workLinkId', onClick: () => hk.settings('sentinel-worklink') },
            { sep: true },
            { header: '扩展' },
            { label: 'MCP 插件', icon: 'plug', onClick: () => hk.settings('mcp') },
            { label: 'Skills 技能库', icon: 'book', onClick: () => hk.settings('skills') },
            { label: '子 Agent', icon: 'bot', onClick: () => hk.settings('agents') },
            { sep: true },
            { header: '工具箱' },
            { label: '一键安装环境…', icon: 'zap', desc: '软件·MCP·Skills', onClick: () => hk.toolSetup() },
            { label: '编程开发', icon: 'code', onClick: () => hk.settings('coding') },
            { label: '攻防安全', icon: 'target', onClick: () => hk.settings('security') },
            { label: '电子取证', icon: 'shield', onClick: () => hk.settings('forensics') },
            { label: '应急响应', icon: 'pulse', onClick: () => hk.settings('ir') },
            { label: '日常效率', icon: 'spark', onClick: () => hk.settings('daily') },
            { sep: true },
            { label: '浏览器', icon: 'globe', onClick: () => hk.settings('browser') },
            { label: '电脑操作', icon: 'monitor', onClick: () => hk.settings('computer') },
            { label: '权限与规则', icon: 'shield-check', onClick: () => hk.settings('permissions') },
        ], { width: 236, beside: true });
    }
    /** 有新版本：设置图标上亮一个点（侧栏底部仍有完整提示） */
    setUpdate(on) {
        this.updDot.hidden = !on;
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
