import { h, icon, ago, locLabel, locName, greeting, isRemote, logo } from './dom.js';
import { loadPinnedWorkflows } from './workflow-catalog.js';
import { recentSessions } from './start-model.js';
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
    const starters = h('div', { class: 'start-list start-missions', id: 'start-missions' });
    let showAll = false;
    const more = action('choice', '展开推荐工作流', () => { showAll = !showAll; paintStarters(); });
    more.setAttribute('aria-controls', starters.id);
    const filters = choices('选择会话范围', [...(loc ? [['project', '本项目']] : []), ['all', '全部'], ['active', '活跃']], value => {
        filter = value;
        paintSessions();
    });
    const sources = choices('工作流来源', [['suggested', '推荐'], ['favorites', '收藏']], value => {
        favorites = value === 'favorites';
        preference(FAVORITES, favorites);
        paintStarters();
    });
    const buckets = [['waiting', '待处理'], ['running', '运行中'], ['recover', '可恢复']];
    const stats = buckets.map(([key, label]) => action('metric', label, () => hooks.inbox(key),
        h('b', null, '0'), h('span', null, label)));
    function activity(counts) {
        stats.forEach((button, i) => {
            const [key, label] = buckets[i];
            const n = String(counts[key] ?? 0);
            if (button.dataset.count === n) return;
            button.dataset.count = button.firstElementChild.textContent = n;
            button.title = '查看' + label + '任务';
            button.setAttribute('aria-label', `${label} ${n} 项，打开收件箱`);
        });
    }
    const mcpState = h('span', { class: 'start-mcp' });
    function setMcpPaused(on, excluded = 0) {
        mcpState.hidden = !on && !excluded;
        mcpState.textContent = on ? 'MCP 已暂停' : excluded ? `MCP 排除 ${excluded} 项` : '';
    }
    setMcpPaused(mcpPaused, mcpExcluded);
    const expand = action('expand', '显示或收起下方列表', toggleOverview);
    const date = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
    const shortcuts = [
        [hooks.archStudio, 'flow', '架构图', 'Alt G'],
        [!chat && hooks.team, 'layers', '团队看板', 'Alt T'],
        [hooks.trajectory, 'pulse', '运行记录', 'Alt J'],
    ];
    const heroShell = h('header', { class: 'start-hero-shell' },
        h('div', { class: 'start-head' }, logo(),
            h('div', null, h('h1', null, greeting() + (user ? '，' + user : '')),
                h('p', { class: 'start-hero-sub' }, date, h('span', null, chat ? '日常对话' : domain.label + '工作台')))),
        h('div', { class: 'start-cockpit-bar' }, shortcuts.map(([run, glyph, label, key]) =>
            run && action('shortcut', label + '（' + key + '）', run, icon(glyph), label, h('kbd', null, key)))),
        h('section', { class: 'start-task-summary', 'aria-label': '全部项目任务' },
            action('activity', '任务收件箱（F7）', () => hooks.inbox(),
                icon('inbox'), h('b', null, '任务收件箱'), h('kbd', null, 'F7'), icon('right')),
            h('div', { class: 'start-metrics' }, stats)));
    const overview = h('div', { class: 'start-overview', id: 'start-overview' },
        h('section', { class: 'start-group', 'aria-label': '最近会话' },
            h('div', { class: 'start-group-head' }, h('h2', null, '最近会话'), filters.el),
            list, h('div', { class: 'start-footer' },
                action('more', '搜索会话与命令', hooks.search, icon('search'), '查找会话', h('kbd', null, 'Ctrl K')))),
        h('section', { class: 'start-group', 'aria-label': '工作流' },
            h('div', { class: 'start-group-head' }, h('h2', null, '工作流'), sources.el),
            starters, h('div', { class: 'start-footer' },
                action('more', '在工作流库管理收藏和模板', hooks.workflows, icon('flow'), '工作流库', icon('right')), more)));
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
                    hooks.appearance && action('action', '调整外观（Alt+P）', e => hooks.appearance(e.currentTarget), icon('palette'), '外观'),
                    !chat && domain.id === 'security' && action('action', '打开赛题中心', hooks.challenge, icon('target'), '赛题中心'),
                    expand)),
            recovery, overview));

    function toggleOverview() {
        compact = !compact;
        preference(COLLAPSED, compact);
        syncOverview();
    }
    function syncOverview() {
        overview.hidden = compact;
        expand.setAttribute('aria-expanded', String(!compact));
        const label = compact ? '展开列表' : '收起列表';
        expand.title = label;
        expand.setAttribute('aria-label', label);
        expand.replaceChildren(h('span', null, label), icon('down'));
        if (!compact) {
            paintSessions();
            paintStarters();
        }
    }
    function paintSessions() {
        filters.sync(filter);
        const rows = recentSessions(sessions, loc, filter);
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
        if (!content.length) {
            const noActive = filter === 'active';
            const acrossProjects = filter === 'project' && sessions.some(s => s.id && !s.archivedAt);
            const showAll = () => { filter = 'all'; paintSessions(); filters.el.querySelector('[aria-pressed=true]')?.focus(); };
            list.replaceChildren(h('div', { class: 'start-empty' },
                icon(noActive ? 'check' : 'message'), h('b', null, noActive ? '没有进行中的会话' : filter === 'project' ? '此项目暂无会话' : '暂无会话'),
                h('span', null, noActive || acrossProjects ? '也可以继续之前的工作。' : '写下目标和验收条件，稍后可以从这里继续。'),
                noActive || acrossProjects ? action('resume', '查看全部会话', showAll, icon('history'), '查看全部会话')
                    : action('resume', '填写简报并加入草稿', hooks.brief, icon('edit'), '起草第一项任务')));
        } else list.replaceChildren(...content);
        if (focusId) (content.find(b => b.dataset.session === focusId) || filters.el.querySelector('[aria-pressed=true]'))?.focus({ preventScroll: true });
    }
    function cardRow(card) {
        return action('row start-mission', [card.label, card.sub].filter(Boolean).join(' · '), () => hooks.start(card),
            h('span', { class: 'start-symbol' }, icon(card.icon || 'flow')),
            h('span', { class: 'start-copy' }, h('b', null, card.label), h('small', null, card.sub || '')),
            icon(card.prompt ? 'plus' : 'right', 'start-tail'));
    }
    function paintStarters() {
        sources.sync(favorites ? 'favorites' : 'suggested');
        if (compact) return;
        more.hidden = favorites || cards.length <= 4;
        if (!favorites) {
            const label = showAll ? '收起' : `显示全部 ${cards.length} 项`;
            more.title = more.textContent = label;
            more.setAttribute('aria-label', label);
            more.setAttribute('aria-expanded', String(showAll));
            starters.replaceChildren(...(showAll ? cards : cards.slice(0, 4)).map(cardRow));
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
        if (compact) return;
        paintSessions();
        if (favorites && pinKey !== JSON.stringify(loadPinnedWorkflows())) {
            pinnedList = null;
            paintStarters();
        }
    } };
}
