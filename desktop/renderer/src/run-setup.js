import { h, icon, locName, modelLabel } from './dom.js';
import { openDialog, toast } from './ui.js';
import { call } from './api.js';
import { createMcpCatalog } from './mcp-catalog.js';
import { isLocalProfile } from './workflow-mode.js';
import { RUN_PROFILES, EFFORT_LABELS, readFavorite, sessionPatch } from './run-policy.js';

const FAVORITE = 'janus.run.favorite.v1';
function loadFavorite() {
    try { return readFavorite(JSON.parse(localStorage.getItem(FAVORITE))); }
    catch { return null; }
}
const permission = key => ({
    plan: '计划模式', ask: '询问权限', edits: '自动编辑', direct: '命令直行', auto: '自动模式', yolo: '跳过权限',
})[key] || '当前权限';

export function openRunSetup({ snapshot, apply, settings, tools }) {
    const before = snapshot();
    const { options, profile, sid, loc, manual } = before;
    const owner = document.activeElement;
    let favorite = loadFavorite();
    let choice = { id: '', manual, noWeb: false, mcpPaused: !!options.mcpPaused,
        mcpExcluded: [...(options.mcpExcluded ?? [])] };
    let saving = false;
    const active = () => body.isConnected && !closed;
    let closed = false;
    const button = (cls, label, click, ...children) => h('button', {
        class: cls, type: 'button', 'aria-label': label, onclick: click,
    }, ...children);
    const applyButton = button('btn primary', '应用运行方案', save, '应用方案');
    const cancel = button('btn', '取消', () => close(), '取消');
    const favoriteButton = button('rs-link', '载入已收藏的方案', () => {
        // A saved profile may narrow tools. Only an explicit uncheck may
        // restore MCP for a session, including when loading a legacy favorite.
        if (favorite) {
            choice = { ...favorite, mcpPaused: choice.mcpPaused || !!favorite.mcpPaused, mcpExcluded: choice.mcpExcluded };
            render();
        }
    }, icon('history'), '载入常用');
    const pin = button('rs-link', '收藏或取消收藏当前方案', () => {
        if (!choice.id) return;
        try {
            if (matchesFavorite()) localStorage.removeItem(FAVORITE);
            else localStorage.setItem(FAVORITE, JSON.stringify(readFavorite(choice)));
            favorite = loadFavorite();
            render();
        } catch { toast('此窗口暂时不能保存常用方案', 'error'); }
    });
    const profiles = RUN_PROFILES.map(p => button('rs-card', p.title + '，' + p.detail,
        () => { choice.id = p.id === choice.id ? '' : p.id; render(); },
        h('span', { class: 'rs-card-head' }, icon(p.icon), p.title, icon('check', 'rs-check')),
        h('span', { class: 'rs-desc' }, p.detail),
        h('span', { class: 'rs-params' }, permission(p.mode), ' · 思考', EFFORT_LABELS[p.effort])));
    const policy = [false, true].map(item => {
        const title = item ? '逐条确认' : '自动接续';
        return button('rs-option', title, () => { choice.manual = item; render(); }, title);
    });
    const noWeb = h('input', { type: 'checkbox', onchange: () => { choice.noWeb = noWeb.checked; render(); } });
    const pauseMcp = h('input', { class: 'rs-pause-mcp', type: 'checkbox',
        onchange: () => { choice.mcpPaused = pauseMcp.checked; render(); } });
    const changes = h('div', { class: 'rs-changes', role: 'status', 'aria-live': 'polite' });
    const note = h('p', { class: 'rs-note' });
    const notice = h('p', { class: 'rs-error', role: 'alert', hidden: true });
    const catalog = createMcpCatalog({
        read: () => call('mcp.status', loc || '', true),
        active, current: () => snapshot().key === before.key,
        selection: {
            keys: () => new Set(choice.mcpExcluded),
            paused: () => choice.mcpPaused,
            locked: () => !!(saving || before.locked || before.mcpLock || choice.mcpPaused),
            change: keys => {
                if (keys.length > 256) return toast('最多排除 256 个服务');
                choice.mcpExcluded = keys;
                render();
            },
        },
    });
    const provider = options.provider || '未选服务';
    const local = isLocalProfile(profile);
    const model = options.model ? modelLabel(options.model) : '未配置模型';
    const project = loc ? locName(loc) : '未选项目';
    const setLink = (name, iconName, action) => button('rs-link', name, () => {
        if (!active() || saving || stale()) return;
        close(); action();
    }, icon(iconName), name);
    const body = h('div', { class: 'run-setup' },
        h('div', { class: 'rs-context' },
            h('span', { title: loc || '' }, icon('folder'), project),
            h('span', { title: provider + ' · ' + (options.model || '') }, icon('spark'), model,
                local ? ' · 本机模型' : '', options.serviceTier === 'priority' ? ' · Fast' : ''),
            h('b', null, sid ? '当前会话' : '下一次新建会话')),
        h('div', { class: 'rs-heading' }, h('b', null, '选择方案'), favoriteButton, pin),
        h('div', { class: 'rs-cards', role: 'group', 'aria-label': '运行方案，再次点击取消选择' }, profiles),
        h('div', { class: 'rs-row' }, h('b', null, '后续消息'), h('div', { class: 'rs-policy', role: 'group', 'aria-label': '消息队列' }, policy)),
        note,
        h('div', { class: 'rs-limits' },
            h('label', { class: 'rs-web' }, noWeb, '关闭网页搜索与抓取', h('small', null, '模型和其他工具仍可联网')),
            h('label', { class: 'rs-web' }, pauseMcp, '暂停 MCP 工具', h('small', null, '只影响此会话，共享服务仍可运行'))),
        changes,
        h('div', { class: 'rs-integrations' }, catalog.toggle,
            setLink('MCP 设置', 'settings', () => settings('mcp')),
            setLink('模型', 'spark', () => settings('providers')),
            setLink('工具管理', 'layers', tools)),
        catalog.panel,
        notice,
        h('footer', null, h('small', null, '不会自动发送消息或改写全局配置'), cancel, applyButton));
    const close = openDialog({ title: '运行方案', wide: true, containKeys: true, body, onClose: () => {
        closed = true;
        if (owner?.isConnected) owner.focus({ preventScroll: true });
    } });
    const dialog = body.closest('.dialog');
    dialog.setAttribute('aria-label', '运行方案');
    function matchesFavorite() {
        return favorite?.id === choice.id && favorite.manual === choice.manual && favorite.noWeb === choice.noWeb &&
            !!favorite.mcpPaused === !!choice.mcpPaused;
    }
    function render() {
        const patch = sessionPatch(options, choice);
        const after = { ...options, ...patch };
        profiles.forEach((el, i) => el.setAttribute('aria-pressed', String(choice.id === RUN_PROFILES[i].id)));
        policy.forEach((el, i) => el.setAttribute('aria-pressed', String(choice.manual === !!i)));
        favoriteButton.hidden = !favorite;
        favoriteButton.title = favorite ? '载入' + RUN_PROFILES.find(p => p.id === favorite.id).title + '，确认后生效' : '';
        pin.disabled = !choice.id;
        pin.setAttribute('aria-pressed', String(matchesFavorite()));
        pin.replaceChildren(icon('pin'), matchesFavorite() ? '取消常用' : '设为常用');
        noWeb.checked = choice.noWeb;
        pauseMcp.checked = choice.mcpPaused;
        catalog.syncSelection();
        const toolsLabel = o => o.mcpPaused ? '暂停' : o.mcpExcluded?.length ? '排除 ' + o.mcpExcluded.length + ' 项' : '按配置';
        note.textContent = choice.manual
            ? '队列保留在本窗口，空输入框按发送键只提交第一条。'
            : '本轮正常结束后，按队列顺序逐条发送。停止或出错时暂停。';
        const effort = o => EFFORT_LABELS[o.effort] || '默认';
        const summary = (label, from, to) => h('span', null, h('small', null, label),
            from !== to ? [h('s', null, from), icon('right')] : null, h('b', null, to));
        changes.replaceChildren(
            summary('权限', permission(options.mode), permission(after.mode)),
            summary('思考请求', effort(options), effort(after)),
            summary('网页', options.web ? '开' : '关', after.web ? '开' : '关'),
            summary('MCP', toolsLabel(options), toolsLabel(after)));
        changes.title = '思考力度的实际支持情况取决于模型和服务商';
        const blocked = before.locked || ((patch.mcpPaused !== undefined || patch.mcpExcluded) && before.mcpLock);
        notice.hidden = !blocked;
        notice.textContent = blocked || '';
        applyButton.disabled = Boolean(blocked || saving || (!Object.keys(patch).length && choice.manual === manual));
        applyButton.textContent = saving ? '正在应用…' : sid ? '应用到当前会话' : '用于新会话';
    }
    function stale() {
        if (snapshot().key === before.key) return false;
        notice.hidden = false;
        notice.textContent = '会话、项目或选项已变化，请关闭后重新打开。';
        return true;
    }
    async function save() {
        if (saving || !active() || applyButton.disabled || stale()) return;
        saving = true;
        const patch = sessionPatch(options, choice);
        const chosen = choice.manual;
        // Preserve the catalog's own pending/disabled state across a failed save.
        catalog.panel.inert = true;
        const controls = [...body.querySelectorAll('button,input')].filter(el => !catalog.panel.contains(el));
        for (const el of controls) el.disabled = true;
        applyButton.textContent = '正在应用…';
        try {
            await apply(before, patch, chosen);
            close();
            toast(sid ? '已更新原会话的运行方案' : '已为下一次新建会话暂存方案', 'info', 2200, 'run-policy');
        } catch (e) {
            if (!active()) return;
            saving = false;
            catalog.panel.inert = false;
            for (const el of controls) el.disabled = false;
            render();
            notice.hidden = false;
            notice.textContent = String(e?.message || '设置未能保存，请重试');
        }
    }
    render();
    profiles[0].focus({ preventScroll: true });
    void catalog.load();
}
