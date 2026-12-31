import { h, icon, ago, locLabel, locName, greeting, isRemote, logo } from './dom.js';
import { loadPinnedWorkflows } from './workflow-catalog.js';
import { sessionSummary } from './start-model.js';
import { isActiveSession, needsAttention } from './inbox-model.js';

const COLLAPSED = 'janus.start.compact.v1';
const FAVORITES = 'janus.start.favorites.v1';
function preference(key, value) {
    try {
        if (value !== undefined) localStorage.setItem(key, value ? '1' : '0');
        return localStorage.getItem(key) === '1';
    } catch { return false; }
}
function action(cls, title, run, ...content) {
    return h('button', { type: 'button', class: 'start-' + cls, title, 'aria-label': title, onclick: run }, ...content);
}
function choices(label, options, choose) {
    const buttons = options.map(([id, title]) => action('choice', title, () => choose(id), title));
    return {
        el: h('div', { class: 'start-choices', role: 'group', 'aria-label': label }, buttons),
        sync: value => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === value))),
    };
}

/**
 * The input editor belongs to the shell. Keep its DOM, attachment list, selection
 * and IME state intact across list refreshes. Fetch pinned templates only after
 * the user asks to see them, never as a precondition to typing the first prompt.
 */
export function createStartWorkspace({ loc, user, chat, domain, modes, cards, guard, editor, recovery, hooks, mcpPaused, mcpExcluded }) {
    let filter = loc ? 'project' : 'all';
    let compact = preference(COLLAPSED);
    let favorites = preference(FAVORITES);
    let sessions = [], lastRows = '', token = 0;
    let loading = false, pinnedList = null, pinKey = '';
    const project = action('project', loc ? locLabel(loc) : '选择项目', () => hooks.project(project),
        icon(loc && isRemote(loc) ? 'server' : 'folder'), h('span', null, loc ? locName(loc) : '选择项目'), icon('down'));
    const domains = !chat && h('div', { class: 'start-domains', role: 'group', 'aria-label': '工作领域' },
        modes.map(mode => {
            const node = action('domain', mode.title, () => {
                if (domain.id !== mode.id) hooks.domain(mode.id);
            }, icon(mode.icon), mode.label);
            node.setAttribute('aria-pressed', String(domain.id === mode.id));
            return node;
        }));
    const list = h('div', { class: 'start-list' });
    const starters = h('div', { class: 'start-list' });
    const filters = choices('选择会话范围', [...(loc ? [['project', '本项目']] : []), ['all', '全部'], ['active', '活跃']], value => {
        filter = value;
        paintSessions();
    });
    const sources = choices('工作流来源', [['suggested', '推荐'], ['favorites', '收藏']], value => {
        favorites = value === 'favorites';
        preference(FAVORITES, favorites);
        paintStarters();
    });
    const active = action('activity', '任务收件箱（F7）', () => hooks.inbox(),
        icon('inbox'), h('span', null, '任务收件箱'), h('kbd', null, 'F7'));
    function activity({ waiting, running }) {
        active.classList.toggle('waiting', !!waiting);
        const label = [waiting && waiting + ' 待处理', running && running + ' 运行中'].filter(Boolean).join(' · ');
        const text = label ? '收件箱 · ' + label : '任务收件箱';
        if (active.querySelector('span').textContent !== text) active.querySelector('span').textContent = text;
        active.setAttribute('aria-label', ['任务收件箱（F7）', label].filter(Boolean).join(' · '));
    }
    const mcpState = h('span', { class: 'start-mcp' });
    function setMcpPaused(on, excluded = 0) {
        mcpState.hidden = !on && !excluded;
        mcpState.textContent = on ? 'MCP 已暂停' : excluded ? `MCP 排除 ${excluded} 项` : '';
    }
    setMcpPaused(mcpPaused, mcpExcluded);
    const expand = action('expand', '显示或收起下方列表', toggleOverview);
    const missions = h('section', { class: 'start-missions', 'aria-label': '快速启动任务' },
        ...(cards || []).slice(0, 4).map(card => {
            const tone = card.tone || (chat ? 'chat' : domain?.id || 'coding');
            return h('button', {
                type: 'button',
                class: `start-mission tone-${tone}`,
                'data-tone': tone,
                title: [card.label, card.sub].filter(Boolean).join(' · '),
                onclick: () => hooks.start(card),
            },
                h('span', { class: 'sm-top' },
                    h('span', { class: 'sm-ic' }, icon(card.icon || 'flow')),
                    h('span', { class: 'sm-go' }, icon(card.prompt ? 'plus' : 'right'))),
                h('b', { class: 'sm-title' }, card.label),
                h('small', { class: 'sm-sub' }, card.sub || ''));
        }));
    const heroSub = h('div', { class: 'start-hero-sub' },
        h('span', { class: 'start-hero-copy' },
            h('span', { class: 'sh-live-dot', 'aria-hidden': 'true' }),
            h('span', null, chat ? '轻量专注对话 · 写作、研读与效率工作台' : (domain?.subtitle || '显式执行状态机 · Reflexion 反思回滚 · 多智能体并行协作'))),
        h('div', { class: 'start-hero-links' },
            !chat && hooks.team && action('hero-chip', '多智能体协作团队工作台（Alt+T）', () => hooks.team(), icon('layers'), h('span', null, '多智能体团队'), h('kbd', null, 'Alt T')),
            hooks.trajectory && action('hero-chip', '执行轨迹、缓存与工具体检（Alt+J）', () => hooks.trajectory(), icon('pulse'), h('span', null, '轨迹体检'), h('kbd', null, 'Alt J'))));
    const archRibbon = h('div', { class: 'start-arch-ribbon', 'aria-label': 'Agent 运行时引擎特性' },
        h('span', { class: 'sar-pill is-accent' }, icon('pulse'), '6 阶段状态机'),
        h('span', { class: 'sar-pill is-ok' }, icon('shield-check'), 'PEVR + 风险门禁'),
        h('span', { class: 'sar-pill is-cyan' }, icon('flow'), 'LATS + 规范预言机'),
        h('span', { class: 'sar-pill is-violet' }, icon('book'), '跨会话记忆 + A2A'),
        hooks.archStudio && h('button', {
            type: 'button',
            class: 'sar-pill is-cta',
            title: '打开 JANUS Architecture Studio 9 节点实时拓扑指挥台（Alt+G）',
            onclick: () => hooks.archStudio(),
        }, icon('spark'), '架构拓扑图', h('kbd', null, 'Alt G')));
    const cockpitTiles = [
        !chat && hooks.team && {
            tone: 'indigo', ic: 'layers', title: '多智能体团队', sub: 'DAG 并行派发 · 写冲突检测', kbd: 'Alt T', run: () => hooks.team(),
        },
        {
            tone: 'cyan', ic: 'sliders', title: '运行方案与模型', sub: '权限护栏 · MCP · 推理档位', kbd: 'F8', run: () => hooks.runSetup?.(),
        },
        hooks.trajectory && {
            tone: 'emerald', ic: 'pulse', title: '架构遥测与体检', sub: '缓存命中 · 燃速 · 反思诊断', kbd: 'Alt J', run: () => hooks.trajectory(),
        },
        hooks.appearance && {
            tone: 'amber', ic: 'palette', title: 'Studio 外观工作室', sub: '4 材质 × 6 强调色 · 即时预览', kbd: 'Alt P', run: (e) => hooks.appearance(e.currentTarget),
        },
    ].filter(Boolean);
    const cockpitBar = h('section', { class: 'start-cockpit-bar', 'aria-label': 'Agent 驾驶舱快捷控制' },
        ...cockpitTiles.map(t => h('button', {
            type: 'button',
            class: `start-cockpit-tile tone-${t.tone}`,
            title: `${t.title} · ${t.sub}`,
            onclick: t.run,
        },
            h('span', { class: 'sct-ic' }, icon(t.ic)),
            h('span', { class: 'sct-copy' }, h('b', null, t.title), h('small', null, t.sub)),
            t.kbd ? h('kbd', { class: 'sct-kbd' }, t.kbd) : null)));
    const heroShell = h('div', { class: 'start-hero-shell' },
        h('header', { class: 'start-head' },
            h('h1', null, logo(), greeting() + (user ? '，' + user : '')), active),
        heroSub,
        archRibbon);
    const overview = h('div', { class: 'start-overview', id: 'start-overview' },
        h('section', { class: 'start-group', 'aria-label': '最近会话' },
            h('div', { class: 'start-group-head' }, h('h2', null, '最近会话'), filters.el),
            list, action('more', '搜索会话与命令', hooks.search, icon('search'), '查找会话', h('kbd', null, 'Ctrl K'))),
        h('section', { class: 'start-group', 'aria-label': '工作流' },
            h('div', { class: 'start-group-head' }, h('h2', null, '工作流'), sources.el),
            starters, action('more', '在工作流库管理收藏和模板', hooks.workflows, icon('flow'), '浏览工作流', icon('right'))));
    expand.setAttribute('aria-controls', overview.id);
    const el = h('div', { class: 'start-workspace' },
        h('div', { class: 'start-inner' },
            heroShell,
            h('section', { class: 'start-compose', 'aria-label': '新会话' },
                h('div', { class: 'start-context' }, project, domains, guard),
                editor,
                h('div', { class: 'start-actions' },
                    action('action', '选择运行方案（F8）', hooks.runSetup, icon('sliders'), '运行方案', h('kbd', null, 'F8'), mcpState),
                    action('action', '填写目标、材料和验收标准，追加到草稿', hooks.brief, icon('edit'), '任务简报'),
                    action('action', '管理本机程序、MCP 和技能', hooks.tools, icon('layers'), '工具管理'),
                    hooks.appearance && action('action', 'Studio 外观工作室（Alt+P）：实时切换材质、强调色、排版与密度', e => hooks.appearance(e.currentTarget), icon('palette'), '外观风格', h('kbd', null, 'Alt P')),
                    !chat && domain.id === 'security' && action('action', '打开赛题中心', hooks.challenge, icon('target'), '赛题中心'),
                    expand)),
            recovery, missions, cockpitBar, overview));

    function toggleOverview() {
        compact = !compact;
        preference(COLLAPSED, compact);
        syncOverview();
    }
    function syncOverview() {
        overview.hidden = compact;
        missions.hidden = compact || !cards?.length;
        cockpitBar.hidden = compact;
        expand.setAttribute('aria-expanded', String(!compact));
        const label = compact ? '展开列表' : '收起列表';
        expand.title = label;
        expand.setAttribute('aria-label', label);
        expand.replaceChildren(h('span', null, label), icon('down'));
        if (!compact) paintStarters();
    }
    function paintSessions() {
        filters.sync(filter);
        const summary = sessionSummary(sessions, loc, filter);
        const rows = summary.rows.slice(0, 4);
        const signature = JSON.stringify([filter, rows.map(x => [x.id, x.title, x.cwd, x.updated, x.running, x.waiting, x.workflow, x.pinned, x.activity])]);
        if (lastRows === signature) return;
        lastRows = signature;
        const focusId = list.contains(document.activeElement) && document.activeElement.dataset.session;
        const content = rows.map(row => {
            const title = row.title || '新会话';
            const state = row.waiting ? '待回应' : row.activity?.refine ? '待细化' : needsAttention(row)
                ? '待复核' : isActiveSession(row) ? '运行中' : row.activity?.outcome === 'failed' ? '失败' : '';
            const project = row.cwd ? locName(row.cwd) : '';
            const detail = [filter !== 'project' && project, row.workflow, row.updated && ago(row.updated)].filter(Boolean).join(' · ');
            const node = action('row', [title, state, row.cwd && locLabel(row.cwd)].filter(Boolean).join(' · '),
                () => hooks.open(row.id), h('span', { class: 'start-symbol' }, icon(row.pinned ? 'pin' : row.workflow ? 'flow' : 'message')),
                h('span', { class: 'start-copy' }, h('b', null, title), detail ? h('small', null, detail) : null),
                state ? h('span', { class: 'start-state' + (needsAttention(row) ? ' waiting' : state === '失败' ? ' failed' : '') }, state) : icon('right', 'start-tail'));
            node.dataset.session = row.id;
            return node;
        });
        list.replaceChildren(...(content.length ? content : [h('p', { class: 'start-empty' },
            filter === 'active' ? '目前没有进行中的会话' : filter === 'project' ? '这个项目还没有会话' : '发送第一条消息后，会话会出现在这里')]));
        if (focusId) (content.find(b => b.dataset.session === focusId) || filters.el.querySelector('[aria-pressed=true]'))?.focus({ preventScroll: true });
    }
    function cardRow(card) {
        return action('row', [card.label, card.sub].filter(Boolean).join(' · '), () => hooks.start(card),
            h('span', { class: 'start-symbol' }, icon(card.icon || 'flow')),
            h('span', { class: 'start-copy' }, h('b', null, card.label), h('small', null, card.sub || '')),
            icon(card.prompt ? 'plus' : 'right', 'start-tail'));
    }
    function paintStarters() {
        sources.sync(favorites ? 'favorites' : 'suggested');
        if (compact) return;
        if (!favorites) {
            starters.replaceChildren(...cards.map(cardRow));
            return;
        }
        const pins = loadPinnedWorkflows();
        pinKey = JSON.stringify(pins);
        if (!pins.length) {
            starters.replaceChildren(h('p', { class: 'start-empty' }, '在工作流库中点星标，常用模板就会显示在这里。'));
            return;
        }
        if (pinnedList) {
            const byId = new Map(pinnedList.map(w => [w.id, w]));
            const rows = pins.map(id => byId.get(id)).filter(Boolean).slice(0, 4);
            starters.replaceChildren(...(rows.length ? rows.map(w => cardRow({
                workflowId: w.id, exact: true, label: w.name, icon: 'star',
                sub: (w.steps?.length ?? 0) + ' 步' + (w.description ? ' · ' + w.description : ''),
            })) : [h('p', { class: 'start-empty' }, '此项目没有可用的已收藏模板')]));
            return;
        }
        starters.replaceChildren(h('p', { class: 'start-empty', role: 'status' }, '读取已收藏工作流…'));
        if (loading) return;
        const request = ++token;
        loading = true;
        const timeout = setTimeout(() => {
            if (!el.isConnected || request !== token) return;
            token++;
            loading = false;
            if (favorites) starters.replaceChildren(action('more', '重新读取收藏', paintStarters, icon('refresh'), '读取超时，重试'));
        }, 12000);
        Promise.resolve().then(() => hooks.templates(loc)).then(items => {
            if (!el.isConnected || request !== token) return;
            loading = false;
            pinnedList = Array.isArray(items) ? items : [];
            if (favorites) paintStarters();
        }).catch(() => {
            if (!el.isConnected || request !== token) return;
            loading = false;
            if (favorites) starters.replaceChildren(action('more', '重新读取收藏', paintStarters, icon('refresh'), '读取失败，重试'));
        }).finally(() => clearTimeout(timeout));
    }

    syncOverview();
    return { el, activity, recovery, setMcpPaused, update(next) {
        sessions = next;
        paintSessions();
        if (favorites && !compact && pinKey !== JSON.stringify(loadPinnedWorkflows())) {
            pinnedList = null;
            paintStarters();
        }
    } };
}
