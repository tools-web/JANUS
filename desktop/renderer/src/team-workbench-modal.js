import { call } from './api.js';
import { S } from './state.js';
import { badge, button, pager } from './team-controls.js';
import { deliveryPane } from './team-deliveries.js';
import { boardIndex, hasReceipt } from './team-board-model.js';
import { CHECK_LABELS, TASK_CHECKS, checkNames } from './checks.js';
import { mapPane } from './team-map.js';
import { h, icon } from './dom.js';
import { confirmDialog, copyText, errorToast, openDialog, promptDialog, toast } from './ui.js';

function downloadTextFile(filename, text, mime = 'text/markdown;charset=utf-8') {
    const blob = new Blob([String(text ?? '')], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const MSG_KIND_LABEL = {
    info: '同步',
    handoff: '交接',
    review_request: '复核请求',
    blocker: '阻塞告警',
    finding: '关键发现',
};

const MEMBER_STATUS = {
    idle: ['空闲', 'tw-badge'],
    working: ['执行中', 'tw-badge info'],
    reviewing: ['复核中', 'tw-badge purple'],
    done: ['已完成', 'tw-badge ok'],
    blocked: ['受阻', 'tw-badge err'],
};

function fmtClock(ts) {
    if (!ts) return '—';
    try { return new Date(ts).toTimeString().slice(0, 8); } catch { return '—'; }
}

function evTone(ev) {
    if (ev.status === 'error') return 'err';
    if (ev.status === 'warn') return 'warn';
    if (ev.type?.startsWith('team.')) return 'info';
    if (ev.type?.startsWith('ralph.')) return 'purple';
    if (ev.type?.startsWith('subagent.')) return 'ok';
    return '';
}

// A closed session releases its board. Every read still checks the live team revision.
const boards = new WeakMap();
let activeWorkbench = null;

export function notifyTeamWorkbenchEvent(sid, kind) {
    if (activeWorkbench?.sid === sid) activeWorkbench.scheduleRefresh(kind);
}

export function openTeamWorkbenchModal(initialTab = 'board', opts = {}) {
    const sid = opts.sid || '';
    let ralphGoalDraft = String(opts.ralphGoal || '').trim();
    const onOpenSession = typeof opts.onOpenSession === 'function' ? opts.onOpenSession : null;
    const tabs = [['board', '任务看板', 'layers'], ['deliveries', '交接复核', 'shield-check'],
        ['map', '协作图', 'branch'], ['roster', '队员与邮箱', 'message'], ['trajectory', '轨迹与 Ralph', 'pulse']];
    let activeTab = tabs.some(([id]) => id === initialTab) ? initialTab : 'board';
    let loadSeq = 0, refreshTimer, closeDlg;
    const eventPageSize = 160;
    let eventOffset = 0, throughSeq = 0, resetTimeline = false;
    let trajType = 'all', trajSearch = '', mailFilter = 'all', showAddMember = false;
    let editor = null, teamId, goalDraft = '', cachedTeamData, mailing = false;
    const compact = window.matchMedia('(max-width: 790px), (max-height: 740px)');
    const view = { filter: 'all', query: '', wave: -1, page: 0, highlight: '', collapsed: compact.matches, offsets: [] };
    const drafts = new Map();
    const queueSize = h('b', { class: 'tw-count', 'aria-hidden': 'true' });
    let desk = {}, graph = {}, indexed;
    function indexFor({ team, isLocal }) {
        if (indexed?.team !== team || indexed?.isLocal !== isLocal)
            indexed = { team, isLocal, model: boardIndex(team, isLocal) };
        return indexed.model;
    }
    function follow(id) {
        graph = { id, detail: true };
        switchTab('map');
    }
    function review(id) {
        desk = { id, detail: true };
        switchTab('deliveries');
    }
    const bodyEl = h('div', { class: 'tw-body', role: 'tabpanel', oninput: e => {
        if (e.target.name) drafts.set(e.target.name, e.target.value);
    } });
    let composing = false, refreshPending = false;
    bodyEl.addEventListener('compositionstart', () => { composing = true; });
    bodyEl.addEventListener('compositionend', () => {
        composing = false;
        if (refreshPending) { refreshPending = false; scheduleRefresh('team'); }
    });
    const tabBtns = new Map(tabs.map(([id, label, glyph]) => [id, h('button', {
        type: 'button', role: 'tab', class: 'tw-tab', title: label, 'aria-label': label, onclick: () => switchTab(id),
        onkeydown: e => {
            const delta = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
            if (!delta) return;
            e.preventDefault();
            const current = tabs.findIndex(([key]) => key === activeTab);
            switchTab(tabs[(current + delta + tabs.length) % tabs.length][0]);
        },
    }, icon(glyph), h('span', null, label), id === 'deliveries' && queueSize)]));
    const tabBar = h('div', { class: 'tw-tabs' },
        h('div', { class: 'tw-tablist', role: 'tablist', 'aria-label': '团队工作台' }, ...tabBtns.values()),
        h('span', { class: 'grow' }), button('刷新', () => render(true), 'ghost tw-icon', 'refresh'),
        button('关闭', () => closeDlg(), 'ghost tw-icon', 'x'));

    function switchTab(next) {
        if (next !== activeTab) bodyEl.scrollTop = 0;
        activeTab = next;
        for (const [id, b] of tabBtns) {
            b.classList.toggle('on', id === next);
            b.setAttribute('aria-selected', String(id === next));
            b.tabIndex = id === next ? 0 : -1;
        }
        tabBtns.get(next).focus({ preventScroll: true });
        bodyEl.setAttribute('aria-label', tabBtns.get(next).title);
        void render(loadSeq === 0 && opts.fresh);
    }

    function scheduleRefresh(kind) {
        if (refreshTimer || (kind === 'trajectory' && (activeTab !== 'trajectory' || eventOffset))) return;
        refreshTimer = setTimeout(() => {
            refreshTimer = null;
            if (bodyEl.isConnected) void render(false, true);
        }, 260);
    }

    // Retain the original editor and its CAS version. Never apply old text to a newer version silently.
    function present(...nodes) {
        if (composing) { refreshPending = true; return; }
        const active = document.activeElement;
        const scroll = bodyEl.scrollTop;
        const inner = ['.tw-timeline', '.tw-mailbox', '.tw-dag-waves', '.tw-delivery-queue', '.tw-receipt'].map(selector => {
            const el = bodyEl.querySelector(selector);
            return [selector, el?.scrollLeft, el?.scrollTop];
        });
        const focus = bodyEl.contains(active) && (active.name || active.dataset.focus);
        const start = active.selectionStart, end = active.selectionEnd;
        if (cachedTeamData?.team?.unsaved && activeTab !== 'trajectory')
            nodes.unshift(h('div', { class: 'notice warn', role: 'alert' }, icon('alert'),
                '团队进度未完整保存。请先导出任务报告并检查存储空间，下次写入将重试。'));
        bodyEl.dataset.rendered = activeTab;
        bodyEl.replaceChildren(...nodes.filter(Boolean));
        for (const el of bodyEl.querySelectorAll('[name]'))
            if (drafts.has(el.name)) el.value = drafts.get(el.name);
        if (focus) {
            const target = [...bodyEl.querySelectorAll('[name],[data-focus]')].find(el => (el.name || el.dataset.focus) === focus);
            target?.focus({ preventScroll: true });
            if (start != null) target?.setSelectionRange(start, end);
        }
        bodyEl.scrollTop = scroll;
        for (const [selector, left, top] of inner)
            if (top || left) bodyEl.querySelector(selector)?.scrollTo(left, top);
    }

    async function render(fresh = false, background = false) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
        const seq = ++loadSeq;
        if (!sid) return present(h('div', { class: 'empty' }, '请先打开或新建会话，再使用团队工作台。'));
        try {
            if (activeTab === 'trajectory') return await renderTrajectory(seq);
            const owner = S.views.get(sid);
            const previous = !fresh && boards.get(owner);
            const data = { ...await call('team.get', sid, activeTab, previous?.revision) };
            if (seq !== loadSeq) return;
            if (composing) { refreshPending = true; return; }
            if (data.revision && data.revision === previous?.revision) {
                data.team = previous.team;
                if (background && cachedTeamData?.team === data.team && data.isLocal === cachedTeamData.isLocal
                    && bodyEl.dataset.rendered === activeTab) return;
            }
            if (data.revision && owner) boards.set(owner, data);
            if (!data.team?.active) boards.delete(owner);
            cachedTeamData = data;
            if (teamId !== data.team?.teamId) {
                teamId = data.team?.teamId;
                editor = null;
                goalDraft = '';
                drafts.clear();
                desk = {};
                graph = {};
                Object.assign(view, { filter: 'all', query: '', wave: -1, page: 0, highlight: '', offsets: [] });
            }
            showTeam();
        }
        catch (e) {
            if (seq !== loadSeq) return;
            if (bodyEl.childElementCount) errorToast(e);
            else present(h('div', { class: 'notice warn' }, icon('alert'), String(e?.message ?? e)));
        }
    }

    function acceptSnapshot(result, seq) {
        if (!bodyEl.isConnected) return;
        const team = result?.team ?? result;
        if (!team?.active || !team.stats || team.teamId !== teamId || seq !== loadSeq || activeTab === 'trajectory') return render();
        clearTimeout(refreshTimer);
        refreshTimer = null;
        cachedTeamData = { ...cachedTeamData, team };
        showTeam();
    }

    function showTeam() {
        const { team } = cachedTeamData;
        queueSize.textContent = team?.active && team.stats?.review || '';
        if (activeTab === 'board') return renderBoard(cachedTeamData);
        if (activeTab === 'roster') return renderRoster(cachedTeamData);
        const locate = id => { view.jump = id; switchTab('board'); };
        if (!team?.tasks?.length) return present(h('div', { class: 'tw-empty' }, icon('layers'),
            h('h3', null, '暂无团队任务'), '在任务看板添加任务后，便可以查看依赖和交付记录。',
            button('打开看板', () => switchTab('board'), '', 'layers')));
        const model = indexFor(cachedTeamData);
        present(activeTab === 'map' ? mapPane(team, graph, model, { locate, review })
            : deliveryPane(team, desk, model, { drafts, change, locate, follow }));
    }

    async function change(method, ...args) {
        const seq = ++loadSeq;
        const result = await call(method, sid, ...args);
        await acceptSnapshot(result, seq);
        return result;
    }

    async function confirmRemoval(title, message, action) {
        if (await confirmDialog({ title, message, danger: true, defaultCancel: true, ok: '确认' })) await action();
    }

    function editTask(team, original) {
        if (editor) {
            editor.querySelector('input')?.focus();
            toast('请先保存或取消正在编辑的任务。', 'info');
            return;
        }
        const input = (key, placeholder, value = '') => h('input', {
            class: 'input', 'data-focus': 'editor-' + key, placeholder, value, 'aria-label': placeholder,
        });
        const title = input('title', '任务标题', original?.title);
        title.required = true;
        title.maxLength = 160;
        const select = (name, options, value) => h('select', { class: 'input', 'aria-label': name, 'data-focus': name },
            ...options.map(([id, label]) => h('option', { value: id, selected: id === value }, label)));
        const role = select('负责人', team.members.map(m => [m.id, m.name + ' · ' + m.agentType]), original?.role);
        const priority = select('优先级', [['high', '高'], ['normal', '普通'], ['low', '低']], original?.priority || 'normal');
        const deps = input('deps', '如 T1, T2', original?.blockedBy?.join(', '));
        const files = input('files', '相对路径，用逗号分隔', original?.files?.join(', '));
        const checks = TASK_CHECKS.map(key => h('input', { type: 'checkbox', value: key,
            'data-focus': 'editor-' + key, checked: original?.requiredChecks?.includes(key) }));
        const detail = h('textarea', { class: 'input', 'data-focus': 'editor-detail', rows: 2,
            placeholder: '详细要求与验收标准' }, original?.description || '');
        function close() {
            editor = null;
            renderBoard(cachedTeamData);
        }
        const save = async () => {
            if (!title.value.trim()) { title.focus(); toast('请输入任务标题', 'warn'); return; }
            const spec = { title: title.value.trim(), role: role.value, priority: priority.value,
                agentType: team.members.find(m => m.id === role.value)?.agentType || original?.agentType || 'worker',
                requiredChecks: checks.filter(box => box.checked).map(box => box.value),
                blockedBy: deps.value.split(/[,\s]+/).filter(Boolean),
                files: files.value.split(/[,\n]+/).map(s => s.trim()).filter(Boolean), description: detail.value.trim() };
            const seq = ++loadSeq, savedEditor = editor;
            const updated = original ? await call('team.updateTask', sid, original.id, spec, original.version)
                : await call('team.addTask', sid, spec);
            if (editor !== savedEditor) return render();
            editor = null;
            view.highlight = original?.id || updated.tasks.at(-1)?.id;
            Object.assign(view, { filter: 'all', wave: -1, query: '', offsets: [] });
            toast(original ? '任务已更新' : '已添加任务', 'ok', 1600);
            await acceptSnapshot(updated, seq);
        };
        const field = (label, node) => h('label', null, label, node);
        const saveBtn = button('保存任务', save, 'primary', 'check');
        const conflict = h('div', { class: 'tw-conflict-note', role: 'status', hidden: true });
        const reload = button('载入新版', async () => {
            if (!await confirmDialog({ title: '载入新版任务', message: '将放弃当前草稿，使用任务板上的最新内容。', defaultCancel: true })) return;
            const current = cachedTeamData.team;
            const next = current.tasks.find(t => t.id === original.id);
            if (!next) return close();
            editor = null;
            editTask(current, next);
        }, 'ghost', 'refresh');
        editor = h('div', { class: 'tw-form tw-editor' },
            h('strong', null, original ? `编辑 ${original.id} · v${original.version}` : '新增任务'),
            h('div', { class: 'tw-form-row' }, field('标题', title), field('负责人', role), field('优先级', priority)),
            h('div', { class: 'tw-form-row' }, field('前置任务', deps), field('目标文件', files)),
            field('验收条件', detail),
            h('div', { class: 'tw-required', role: 'group', 'aria-label': '必验项' },
                h('strong', null, icon('shield-check'), '必验项'),
                checks.map(box => field(CHECK_LABELS[box.value], box)),
                h('small', null, '勾选后，缺少最新通过记录的交付将转入人工复核。')),
            conflict, h('div', { class: 'tw-actions' }, button('取消', close, 'ghost'), saveBtn));
        editor.checkVersion = index => {
            if (!original) return;
            const current = index.get(original.id);
            if (current?.version === original.version) return;
            saveBtn.disabled = true;
            conflict.hidden = false;
            conflict.replaceChildren(current ? `此任务已更新至 v${current.version}。草稿已保留，请先复制需要的内容。`
                : '此任务已删除。草稿已保留，请复制需要的内容后取消编辑。');
            if (current && ['pending', 'failed', 'blocked'].includes(current.status)) conflict.append(reload);
        };
        renderBoard(cachedTeamData);
        title.focus({ preventScroll: true });
        editor.scrollIntoView({ block: 'nearest' });
    }

    function renderBoard(data) {
        const { team, presets = [], templates = [], isLocal } = data;
        const nodes = [];
        const start = async options => {
            await call('team.planAndRun', sid, { ...options, autoAdvance: true });
            toast('已通知队长拆解任务并启动第一批', 'ok');
            closeDlg();
        };
        const goal = () => h('input', { class: 'input', 'aria-label': '团队总目标', 'data-focus': 'team-goal',
            placeholder: '输入团队目标，例如优化列表滚动并补齐测试', value: goalDraft || team?.goal || '',
            oninput: e => { goalDraft = e.target.value; } });
        if (!team?.active) {
            const goalInput = goal();
            const card = (p, custom) => {
                const spec = () => ({ preset: custom ? p.preset || 'custom' : p.id, name: p.name,
                    goal: goalInput.value.trim() || (custom ? p.description : '') });
                const create = () => change('team.create', custom ? {
                    ...spec(), members: p.members, tasks: p.tasks || [], autoAdvance: Boolean(p.autoAdvance),
                } : spec());
                const remove = () => confirmRemoval('删除团队模板', `删除「${p.name}」后将无法再用它组建团队。`,
                    async () => { await call('team.deleteTemplate', p.id); await render(); });
                return h('section', { class: 'tw-preset-card' },
                    h('h4', null, p.name, badge(`${p.members.length} 位队员`, 'info')),
                    h('p', null, p.description || '自定义团队模板'),
                    h('div', { class: 'tw-preset-roles' }, ...p.members.map(m => badge(`${m.name} · ${custom ? m.model : m.agentType}`)),
                        custom && p.tasks?.length ? badge(`${p.tasks.length} 项任务`, 'ok') : null),
                    h('div', { class: 'tw-actions' }, custom
                        ? [button('删除', remove, 'ghost', 'trash'), button('从模板组建', create, 'primary', 'play')]
                        : [button('仅建团队', create, 'ghost'), button('组建并自动拆解启动', () => start({ ...spec(), forceCreate: true }), 'primary', 'play')]));
            };
            return present(h('section', { class: 'tw-banner' },
                h('div', { class: 'tw-banner-meta' },
                    h('div', { class: 'tw-banner-title' }, icon('layers'), '组建协作团队', badge(isLocal ? '本机顺序执行' : '可并行执行', 'info')),
                    h('div', { class: 'tw-banner-goal' }, '选择分工方式，或复用保存的团队模板。队长会根据目标拆解任务、安排依赖和复核。'),
                    goalInput)),
                h('div', { class: 'tw-presets' }, presets.map(p => card(p, false))),
                templates.length ? h('strong', null, `我的模板 · ${templates.length}`) : null,
                templates.length ? h('div', { class: 'tw-presets' }, templates.map(p => card(p, true))) : null);
        }

        const { stats, tasks, dag } = team;
        const { byId, members, eligible, delays, critical, filters, columns, status } = indexFor(data);
        const dispatch = async autoAdvance => {
            const res = await call('team.dispatchReady', sid, { autoAdvance });
            toast(`已通知队长${isLocal ? '顺序执行' : '派发'} ${res.count} 项任务`, 'ok');
            closeDlg();
        };
        const saveTemplate = async () => {
            const name = await promptDialog({ title: '保存为团队模板', message: '保存花名册、模型设置和任务依赖，供其他会话复用。',
                placeholder: '模板名称', value: team.name, ok: '保存' });
            if (!name?.trim()) return;
            await call('team.saveTemplate', sid, { name: name.trim(), includeTasks: true });
            toast('团队模板已保存', 'ok');
        };
        const exportReport = async download => {
            const file = await call('team.exportReport', sid);
            if (download) downloadTextFile(file.filename || 'team-report.md', file.content);
            else await copyText(file.content);
            toast(download ? '团队报告已下载' : '团队报告已复制', 'ok');
        };
        const limit = team.dispatch.waveSize;
        const batch = eligible.size > limit ? `${limit} / ${eligible.size}` : eligible.size;
        const launch = button(`${isLocal ? '顺序执行' : '派发'} ${batch} 项`, () => dispatch(false), 'primary', 'play',
            eligible.size ? `本轮执行 ${[...eligible].slice(0, 8).join('、')}` : '暂无可执行任务，请检查依赖和目标文件');
        launch.disabled = !eligible.size;
        nodes.push(h('section', { class: 'tw-banner tw-overview' },
            h('div', { class: 'tw-banner-meta' },
                h('div', { class: 'tw-banner-title' }, team.name, badge(`${team.members.length} 位队员`),
                    badge(isLocal ? '本机顺序执行' : '并行团队', 'info'),
                    team.autoAdvance && badge(`自动 · 第 ${team.autoWaveCount}/${team.maxAutoWaves} 波`, 'purple')),
                team.goal && h('div', { class: 'tw-banner-goal' }, team.goal)),
            h('div', { class: 'tw-meter' },
                h('div', null, h('span', null, `已完成 ${stats.completed} / ${stats.total}`), h('strong', null, `${stats.progressPct}%`)),
                h('div', { class: 'tw-progress', role: 'progressbar', 'aria-label': '团队进度', 'aria-valuenow': stats.progressPct },
                    h('div', { class: 'tw-progress-fill', style: `width:${stats.progressPct}%` }))),
            h('div', { class: 'tw-actions tw-command' }, launch,
                eligible.size > 0 && button('连续派发', () => dispatch(true), '', 'refresh', '全自动跑完可执行批次，遇到复核或阻塞时暂停'),
                button('新增任务', () => editTask(team), '', 'plus'),
                button(team.autoAdvance ? '暂停自动推进' : '开启自动推进',
                    () => change('team.setAutoAdvance', !team.autoAdvance, { resetCount: !team.autoAdvance }), 'ghost', 'zap'),
                h('span', { class: 'grow' }),
                button('存为模板', saveTemplate, 'ghost', 'layers'),
                button('复制报告', () => exportReport(false), 'ghost', 'copy'),
                button('下载报告', () => exportReport(true), 'ghost', 'download'),
                button('解散', () => confirmRemoval('解散团队', `将停止「${team.name}」的团队调度。`,
                    () => change('team.dissolve', '用户在工作台手动解散')), 'ghost', 'x'))));
        if (editor) { editor.checkVersion(byId); nodes.push(editor); }
        if (!tasks.length) {
            const target = goal();
            return present(...nodes, !editor && h('section', { class: 'tw-form' }, h('strong', null, '第一步 · 拆解团队目标'),
                h('div', { class: 'tw-form-row' }, target,
                    button('自动拆解并启动', () => start({ goal: target.value.trim() }), 'primary', 'play'))));
        }

        const cardMap = new Map();
        const pageSize = 8;
        const board = h('div', { class: 'tw-results' });
        const search = h('input', { type: 'search', placeholder: '搜索任务、队员或文件', value: view.query,
            'aria-label': '搜索任务、队员或文件', 'data-focus': 'board-search',
            oninput: () => { view.query = search.value; view.offsets = []; draw(); } });
        const filtersEl = h('div', { class: 'tw-filters', role: 'group', 'aria-label': '任务筛选' });
        function filter(id, wave = -1) {
            Object.assign(view, { filter: id, wave, highlight: '', offsets: [] });
            draw();
        }
        function locate(id) {
            if (!byId.has(id)) return;
            view.highlight = id;
            if (!cardMap.has(id)) {
                view.query = search.value = '';
                Object.assign(view, { filter: 'all', wave: -1, offsets: [] });
                draw(id);
            }
            for (const [key, card] of cardMap) card.classList.toggle('is-highlight', key === id);
            const card = cardMap.get(id);
            card?.focus({ preventScroll: true });
            card?.scrollIntoView({ block: 'center' });
        }
        function taskCard(t) {
            const actions = [];
            const invoke = (action, options) => change(action, t.id, { ...options, expectedVersion: t.version });
            const actor = t.owner || 'captain';
            if (t.status === 'pending' && t.ready && !delays.get(t.id)?.running)
                actions.push(button('认领', () => change('team.claimTask', t.id, t.role || 'captain', t.version), '', null, '按当前版本认领'));
            if (t.assigned) actions.push(button('停止并重置', () => confirmRemoval('停止当前执行',
                `将停止「${t.title}」的执行并重置任务，已写入的文件会保留。`,
                () => invoke('team.retryTask', { reason: '用户停止执行，请检查现有修改后继续。' })), 'ghost'));
            else if (t.status === 'in_progress') {
                const required = t.requiredChecks?.length;
                actions.push(button('提交复核', () => invoke('team.submitReview', { actor, summary: '工作台提交复核' }),
                    required ? 'primary' : '', 'shield-check'));
                if (!required) actions.push(button('完成', () => invoke('team.completeTask', { actor }), 'primary', 'check'));
            }
            if (hasReceipt(t))
                actions.push(button('查看交接', () => review(t.id), t.status === 'review' ? 'primary' : 'ghost', 'shield-check'));
            if (['failed', 'blocked'].includes(t.status)) actions.push(
                button('重试', () => invoke('team.retryTask', { reason: '工作台重试' }), 'primary', 'refresh'),
                button('转入 Ralph 纠错', () => {
                    ralphGoalDraft = `修复团队任务 [${t.id}] ${t.title} ${t.resultSummary?.slice(0, 120) || ''}`;
                    drafts.delete('ralphGoal');
                    switchTab('trajectory');
                }));
            if (['pending', 'failed', 'blocked'].includes(t.status)) actions.push(
                button('编辑', () => editTask(team, t), 'ghost', 'edit'),
                button('删除', () => confirmRemoval(`删除任务 ${t.id}`, `将删除「${t.title}」，同时移除下游任务对它的依赖。`,
                    () => change('team.deleteTask', t.id, t.version)), 'ghost tw-icon', 'trash', '删除任务并清理下游依赖'));
            const delay = delays.get(t.id);
            const paths = (files, done) => files?.length ? h('div', { class: 'tw-task-deps' },
                ...files.map(f => h('span', { class: 'tw-path', title: f }, icon(done ? 'check' : 'file'),
                    h('span', null, String(f).split(/[\\/]/).slice(-2).join('/'))))) : null;
            const note = (text, kind = '') => text && h('div', { class: 'tw-task-desc ' + kind }, text);
            const owner = t.owner || t.role || t.agentType;
            const card = h('article', { class: `tw-task is-${t.status}${eligible.has(t.id) ? ' is-ready' : ''}${delay ? ' is-delayed' : ''}${view.highlight === t.id ? ' is-highlight' : ''}`,
                'data-task-id': t.id, tabindex: -1, 'aria-label': `${t.id} ${t.title}` },
                h('div', { class: 'tw-task-top' }, h('button', { type: 'button', class: 'tw-task-id', onclick: () => follow(t.id),
                    title: '查看协作图', 'aria-label': '查看 ' + t.id + ' 的协作图' }, icon('branch'), t.id), h('span', { class: 'tw-task-ver' }, `v${t.version}`),
                    critical.has(t.id) && h('span', { class: 'tw-star', title: '关键路径', 'aria-label': '关键路径' }, icon('star')),
                    h('span', { class: 'grow' }), badge(...status(t))),
                h('div', { class: 'tw-task-title' }, t.title), note(t.description),
                h('div', { class: 'tw-by' }, icon('user'), members.get(owner) || owner,
                    t.priority !== 'normal' && badge(t.priority === 'high' ? '高优先' : '低优先', t.priority === 'high' ? 'warn' : '')),
                delay && button(`等待 ${delay.owner} 释放 ${delay.file}`, () => locate(delay.owner), 'ghost tw-wait', 'clock'),
                t.requiredChecks?.length ? h('div', { class: 'tw-task-deps' }, icon('shield-check'), '必验 · ' + checkNames(t.requiredChecks)) : null,
                note(t.reviewNote, 'tw-feedback'), note(t.resultSummary),
                t.verification && !t.resultSummary?.includes(t.verification) && note(t.verification, 'tw-verified'),
                paths(t.files, false), paths(t.deliverables, true),
                t.blockedBy?.length ? h('div', { class: 'tw-task-deps' }, icon('link'), ...t.blockedBy.map(id =>
                    byId.has(id) ? button(id, () => locate(id), 'ghost tw-dep', null, byId.get(id).title)
                        : badge(`缺少 ${id}`, 'err'))) : null,
                actions.length ? h('div', { class: 'tw-task-actions' }, actions) : null);
            cardMap.set(t.id, card);
            return card;
        }

        const chips = filters.map(f => {
            const chip = button(f.label, () => filter(f.id), 'ghost tw-chip');
            chip.append(h('b', null, f.items.size));
            chip.dataset.filter = f.id;
            return chip;
        });
        const reset = button('清除筛选', () => { search.value = view.query = ''; filter('all'); }, 'ghost', 'x');
        const scope = h('span', { class: 'tw-scope' });
        filtersEl.append(...chips, scope, reset);
        const resultCount = h('span', { class: 'tw-task-desc', role: 'status' });
        function draw(jump) {
            cardMap.clear();
            const cols = columns(view.filter, view.query, view.wave);
            const total = cols.reduce((n, items) => n + items.length, 0);
            const filtered = view.filter !== 'all' || view.wave >= 0 || !!view.query;
            for (const b of chips) b.setAttribute('aria-pressed', String(view.wave < 0 && b.dataset.filter === view.filter));
            reset.hidden = !filtered;
            scope.textContent = view.wave < 0 ? '' : `第 ${view.wave + 1} 层`;
            resultCount.textContent = filtered ? `匹配 ${total} 项` : '';
            const titles = ['待执行', '执行中', '交叉复核', '已完成与受阻'];
            const sections = cols.map((items, i) => {
                if (filtered && !items.length) return null;
                const pages = Math.ceil(items.length / pageSize);
                const hit = jump ? items.findIndex(t => t.id === jump) : -1;
                const page = hit < 0 ? Math.min(view.offsets[i] || 0, Math.max(0, pages - 1)) : Math.floor(hit / pageSize);
                view.offsets[i] = page;
                const step = delta => { view.offsets[i] += delta; draw(); };
                return h('section', { class: 'tw-col', 'data-stage': i },
                    h('div', { class: 'tw-col-head' }, h('span', null, titles[i]), badge(items.length),
                        pages > 1 && pager(page, pages, step)),
                    items.length ? items.slice(page * pageSize, (page + 1) * pageSize).map(taskCard)
                        : h('div', { class: 'tw-empty' }, '暂无任务'));
            }).filter(Boolean);
            board.replaceChildren(sections.length
                ? h('div', { class: 'tw-kanban', 'data-count': sections.length }, sections)
                : h('div', { class: 'tw-empty' }, '没有匹配的任务。更换关键词或清除筛选。'));
        }
        const map = h('section', { class: 'tw-dag-box' });
        function drawMap() {
            const waves = dag.waves, count = Math.ceil(waves.length / 5);
            view.page = Math.min(view.page, Math.max(0, count - 1));
            const start = view.page * 5;
            const collapse = button(`依赖图 · ${dag.criticalPathDepth} 层 · ${dag.edgeCount ?? dag.edges.length} 条依赖`,
                () => { view.collapsed = !view.collapsed; drawMap(); }, 'ghost', view.collapsed ? 'right' : 'down');
            collapse.setAttribute('aria-expanded', String(!view.collapsed));
            const conflicts = dag.fileConflicts || [];
            map.replaceChildren(h('div', { class: 'tw-dag-head' }, collapse,
                conflicts.length ? h('span', { class: 'tw-conflict-bar', title: conflicts.slice(0, 12).map(c => `${c.file} · ${c.taskIds.join(' / ')}`).join('\n') },
                    icon('alert'), `${conflicts.length} 处文件重叠`) : null,
                h('span', { class: 'grow' }),
                h('span', { class: 'tw-map-hint' }, '按已声明的文件判断 · 点击节点定位'),
                count > 1 && pager(view.page, count, d => { view.page += d; drawMap(); })));
            if (view.collapsed) return;
            const strip = h('div', { class: 'tw-dag-waves' });
            for (const w of waves.slice(start, start + 5)) {
                const wave = button(`第 ${w.wave + 1} 层 · ${w.taskIds.length} 项`, () => filter('all', w.wave), 'ghost tw-dag-wave-lbl');
                const nodes = w.taskIds.slice(0, 4).map(id => {
                    const t = byId.get(id), [text, tone] = status(t);
                    const b = button(t.title, () => locate(id), 'ghost tw-dag-node ' + tone, null, `${id} · ${t.title} · ${text}`);
                    b.prepend(h('b', null, id));
                    b.append(h('small', null, text));
                    b.dataset.node = id;
                    return b;
                });
                if (w.taskIds.length > 4) nodes.push(button(`查看全部 ${w.taskIds.length} 项`, () => wave.click(), 'ghost'));
                strip.append(h('div', { class: 'tw-dag-wave' }, wave, nodes));
            }
            map.append(strip);
        }
        drawMap();
        draw();
        nodes.push(map, h('div', { class: 'tw-tools' }, filtersEl, h('span', { class: 'grow' }), resultCount,
            h('label', { class: 'tw-search' }, icon('search'), search)), board);
        present(...nodes);
        if (view.jump) { locate(view.jump); delete view.jump; }
    }

    function memberForm() {
        const mNameIn = h('input', { name: 'memberName', class: 'input', placeholder: '队员名称，例如列表测试员' });
        const mRoleIn = h('input', { name: 'memberRole', class: 'input', placeholder: '职责，例如验证键盘导航和列表边界' });
        const mAgentSel = h('select', { name: 'memberType', 'aria-label': '队员类型', class: 'input', style: 'max-width:130px' },
            ...['worker', 'explore', 'plan', 'tester', 'reviewer', 'verifier', 'recon', 'solver', 'forensics', 'ir'].map(a => h('option', { value: a }, a)),
        );
        const mModelSel = h('select', { name: 'memberModel', 'aria-label': '队员模型', class: 'input', style: 'max-width:140px' },
            h('option', { value: 'fast' }, '快速模型'),
            h('option', { value: 'inherit' }, '跟随主模型'),
        );
        const resetMember = () => {
            for (const name of ['memberName', 'memberRole', 'memberType', 'memberModel']) drafts.delete(name);
            showAddMember = false;
        };
        return h('div', { class: 'tw-form' },
                h('div', { class: 'tw-form-row' }, mNameIn, mRoleIn, mAgentSel, mModelSel),
                h('div', { style: 'display:flex;justify-content:flex-end;gap:6px' },
                    button('取消', () => { resetMember(); renderRoster(cachedTeamData); }, 'ghost'),
                    button('加入花名册', async () => {
                        const name = mNameIn.value.trim();
                        if (!name) return toast('请输入队员名称', 'warn', 1500);
                        const seq = ++loadSeq;
                        const result = await call('team.addMember', sid, { name, role: mRoleIn.value.trim() || '专职协作队员',
                            agentType: mAgentSel.value, model: mModelSel.value });
                        resetMember();
                        toast(`已新增队员「${name}」`, 'ok', 1600);
                        await acceptSnapshot(result, seq);
                    }, 'primary', 'check'),
                ),
            );
    }

    function renderRoster(data) {
        const team = data.team;
        if (!team?.active) {
            present(h('div', { class: 'empty', style: 'padding:28px;text-align:center' },
                '请先在「任务看板」选择预设组建团队。'));
            return;
        }
        const members = team.members || [];
        const allMsgs = team.messages || [];
        const shownMsgs = mailFilter === 'all' ? allMsgs : allMsgs.filter(m => m.kind === mailFilter);

        const toSel = h('select', { name: 'recipient', 'aria-label': '收件人', class: 'input', style: 'max-width:160px' },
            h('option', { value: 'all' }, '广播全体 (all)'),
            h('option', { value: 'captain' }, '队长 (captain)'),
            ...members.map(m => h('option', { value: m.id }, `${m.name} (${m.id})`)),
        );
        const kindSel = h('select', { name: 'kind', 'aria-label': '消息类型', class: 'input', style: 'max-width:130px' },
            ...Object.entries(MSG_KIND_LABEL).map(([k, lbl]) => h('option', { value: k }, lbl)),
        );
        const msgInput = h('input', { name: 'mail', class: 'input', placeholder: '输入发给队员或队长的交接 / 指示消息…' });
        const send = button('发送', async () => {
            const sent = msgInput.value, content = sent.trim();
            if (!content || mailing) return;
            const seq = ++loadSeq;
            mailing = true;
            try {
                const result = await call('team.sendMessage', sid, { from: 'captain', to: toSel.value, kind: kindSel.value, content });
                if (drafts.get('mail') === sent) drafts.delete('mail');
                await acceptSnapshot(result, seq);
            } finally { mailing = false; }
        }, 'primary', 'send');
        msgInput.addEventListener('keydown', e => {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); send.click(); }
        });

        function setting(m, key, title, choices) {
            const value = m[key];
            if (value && !Object.hasOwn(choices, value)) choices[value] = value;
            const control = h('select', { class: 'input', 'aria-label': m.name + '的' + title, 'data-focus': key + '-' + m.id,
                title: title + '，下次派发时生效', onchange: async () => {
                    control.disabled = true;
                    try { await change('team.updateMember', m.id, { [key]: control.value }); }
                    catch (e) { control.value = value; errorToast(e); }
                    finally { control.disabled = false; }
                },
            }, Object.entries(choices).map(([id, text]) => h('option', { value: id, selected: value === id }, text)));
            return h('label', null, title, control);
        }

        present(
            h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px' },
                h('b', { style: 'font-size:12.5px;color:var(--ink)' }, `团队花名册（${members.length} 名队员）`),
                button('新增队员', () => { showAddMember = !showAddMember; renderRoster(cachedTeamData);
                    bodyEl.querySelector('[name=memberName]')?.focus(); }, '', 'plus'),
            ),
            showAddMember && memberForm(),
            h('div', { class: 'tw-roster', 'data-count': members.length }, ...members.map(m => {
                const [stTxt, stCls] = MEMBER_STATUS[m.status] || MEMBER_STATUS.idle;
                return h('div', { class: 'tw-member' },
                    h('div', { class: 'tw-member-head' },
                        h('span', { class: 'tw-member-name' }, m.name),
                        h('span', { class: stCls }, stTxt),
                    ),
                    h('div', { class: 'tw-member-role' }, m.role),
                    h('div', { class: 'tw-preset-roles' },
                        h('span', { class: 'tw-badge' }, m.agentType),
                        h('span', { class: 'tw-badge ok' }, `已完成 ${m.completedCount || 0}`),
                        m.currentTaskId ? h('span', { class: 'tw-badge purple' }, m.currentTaskId) : null,
                    ),
                    h('div', { class: 'tw-settings' },
                        setting(m, 'model', '模型', { fast: '快速模型', inherit: '跟随主模型' }),
                        setting(m, 'effort', '思考力度', { off: '关闭', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' })),
                );
            })),
            h('div', { class: 'tw-event-row' },
                h('b', null, `队员邮箱 · ${shownMsgs.length} / ${allMsgs.length}`),
                ...[['all', '全部'], ...Object.entries(MSG_KIND_LABEL)].map(([k, lbl]) =>
                    button(lbl, () => { mailFilter = k; renderRoster(cachedTeamData); }, mailFilter === k ? 'primary' : 'ghost')),
            ),
            h('div', { class: 'tw-mailbox' },
                ...(shownMsgs.length
                    ? [...shownMsgs].reverse().map(m =>
                        h('div', { class: 'tw-msg' },
                            h('div', { class: 'tw-msg-meta' },
                                h('span', { class: `tw-badge ${m.kind === 'blocker' ? 'err' : m.kind === 'review_request' ? 'purple' : 'info'}` }, MSG_KIND_LABEL[m.kind] || m.kind),
                                h('b', null, `${m.from} → ${m.to}`),
                                m.taskId ? h('span', { class: 'tw-badge' }, m.taskId) : null,
                                h('span', { class: 'grow' }),
                                h('span', null, fmtClock(m.ts)),
                            ),
                            h('div', { style: 'color:var(--ink-2);line-height:1.45;white-space:pre-wrap' }, m.content),
                        ),
                    )
                    : [h('div', { class: 'tw-task-desc', style: 'text-align:center;padding:18px' }, '当前筛选下暂无消息。任务交接、复核和受阻时会自动通知相关队员。')]),
            ),
            h('div', { class: 'tw-form' },
                h('div', { class: 'tw-form-row' }, toSel, kindSel, msgInput, send),
            ),
        );
    }

    function eventPage(offset = 0, anchor = 0) {
        eventOffset = Math.max(0, offset);
        throughSeq = eventOffset ? anchor : 0;
        resetTimeline = true;
        return render();
    }

    async function exportEvents(format, copy = false) {
        const { content, filename, mime } = await call('trajectory.export', sid, format);
        if (copy) await copyText(content);
        else downloadTextFile(filename, content, mime + ';charset=utf-8');
        toast(copy ? '已复制 Markdown 执行轨迹报告' : '已下载 ' + filename, 'ok', 1800);
    }

    async function renderTrajectory(seq) {
        const res = await call('trajectory.query', sid, {
            type: trajType === 'error' ? '' : trajType,
            status: trajType === 'error' ? 'error' : '',
            search: trajSearch, newestFirst: true, throughSeq, offset: eventOffset, limit: eventPageSize,
        });
        if (seq !== loadSeq) return;
        if (eventOffset && !res.items.length) return eventPage();
        const st = res?.stats || {};
        const cs = res?.cacheSavings || {};
        const cd = res?.cacheDiag || null;
        const an = res?.analytics || null;
        const ralph = res?.ralph || null;
        const plugins = Array.isArray(res?.plugins) ? res.plugins : [];
        const items = Array.isArray(res?.items) ? res.items : [];

        const kpi = (label, value, note) => h('div', { class: 'tw-kpi' },
            h('span', { class: 'tw-kpi-lbl' }, label), h('span', { class: 'tw-kpi-val' }, value),
            h('span', { class: 'tw-kpi-sub' }, note));
        const kpis = h('div', { class: 'tw-kpis' },
            kpi('前缀缓存命中率', cs.totalInputTokens > 0 ? cs.hitPct + '%' : (st.avgCacheHitPct != null ? st.avgCacheHitPct + '%' : '—'),
                cs.savedUsd > 0 ? `估算节省 $${cs.savedUsd.toFixed(4)}` : (res.isDeepSeek ? 'DeepSeek KV Cache' : 'Prefix Cache')),
            kpi('模型调用 / 轨迹事件', `${st.llmCalls || 0} / ${st.totalEvents || 0}`, res.model || '—'),
            kpi('工具执行 / 错误', `${st.toolCalls || 0} / ${st.toolErrors || 0}`, '当前轨迹窗口'),
            kpi('子代理 / 团队事件', `${st.subagents || 0} / ${st.teamEvents || 0}`, '含上下文分叉'),
            kpi('Ralph 迭代状态', ralph ? `${ralph.round}/${ralph.maxRounds}` : '未启动',
                ralph ? ({ active: '迭代中', converged: '已收敛通过', exhausted: '已达上限', stopped: '已停止' }[ralph.status] || ralph.status) : '每轮使用新上下文'),
        );

        const rGoalIn = h('input', { name: 'ralphGoal', 'aria-label': '迭代目标', class: 'input', value: ralphGoalDraft, placeholder: '固定总目标（例：修复所有失败单测直至 npm test 退出码为 0）' });
        const rCmdIn = h('input', { name: 'ralphCommand', 'aria-label': '验收命令', class: 'input mono', placeholder: '确定性验收命令（可选，如 npm test）', style: 'max-width:210px' });
        const rMaxIn = h('input', { name: 'ralphRounds', class: 'input mono', type: 'number', value: '5', min: '1', max: '15', style: 'min-width:64px;max-width:74px', title: '最大迭代轮次', 'aria-label': '最大迭代轮次' });
        const ralphCard = ralph && ralph.status === 'active'
            ? h('div', { class: 'tw-banner' },
                h('div', { class: 'tw-banner-meta' },
                    h('div', { class: 'tw-banner-title' },
                        h('span', { class: 'tw-badge purple' }, `Ralph 迭代中 · 第 ${ralph.round}/${ralph.maxRounds} 轮`),
                        h('span', null, ralph.goal),
                    ),
                    ralph.checkCommand ? h('div', { class: 'tw-banner-goal mono' }, `验收命令：${ralph.checkCommand}`) : null,
                    ralph.deadEnds?.length ? h('div', { class: 'tw-preset-roles', style: 'margin-top:4px' }, ...ralph.deadEnds.slice(-4).map(d => h('span', { class: 'tw-badge err' }, `✗ ${d.slice(0, 48)}`))) : null,
                ),
                button('停止 Ralph', async () => {
                    await call('ralph.stop', sid, '用户在工作台停止');
                    toast('已停止 Ralph 迭代循环', 'info', 1800);
                    await render();
                }, 'ghost', 'stop'),
            )
            : h('div', { class: 'tw-form' },
                h('b', null, 'Ralph 迭代纠错 · 每轮根据交接简报重新执行，按验收结果决定是否继续'),
                h('div', { class: 'tw-form-row' }, rGoalIn, rCmdIn, rMaxIn,
                    button('启动 Ralph', async () => {
                        const goal = rGoalIn.value.trim();
                        if (!goal) return toast('请填写 Ralph 迭代目标', 'warn', 1600);
                        if (!rMaxIn.reportValidity()) return;
                        await call('ralph.start', sid, { goal, checkCommand: rCmdIn.value.trim(),
                            maxRounds: Number(rMaxIn.value) || 5, autoRun: true });
                        toast('已启动 Ralph 迭代纠错第 1 轮', 'ok', 2000);
                        closeDlg?.();
                    }, 'primary', 'play'),
                ),
            );

        const searchIn = h('input', { name: 'searchEvents', type: 'search', class: 'input', value: trajSearch,
            placeholder: '搜索摘要、工具或角色', 'aria-label': '搜索轨迹', style: 'max-width:220px',
            oninput: e => {
                if (e.isComposing) return;
                trajSearch = e.target.value.trim();
                clearTimeout(refreshTimer);
                refreshTimer = setTimeout(() => void eventPage(), 160);
            },
        });
        const filterChips = [
            ['all', '全部'], ['llm', '模型'], ['tool', '工具'], ['subagent', '子代理'], ['team', '团队'], ['ralph', 'Ralph'], ['cache', '缓存断层'], ['error', '仅错误'],
        ];
        const filterBar = h('div', { class: 'tw-event-row' },
            ...filterChips.map(([k, lbl]) => {
                const chip = button(lbl, () => { trajType = k; return eventPage(); }, trajType === k ? 'primary' : 'ghost');
                chip.setAttribute('aria-pressed', String(trajType === k));
                return chip;
            }), searchIn,
        );
        const count = items.length ? `${eventOffset + 1}–${eventOffset + items.length} / ${res.total}` : '0';
        const pager = h('div', { class: 'tw-event-row' },
            h('span', { class: 'tw-task-desc', role: 'status' }, (eventOffset ? '历史 · ' : '最新 · ') + count),
            eventOffset ? button('回到最新', () => eventPage(), 'ghost', 'refresh') : null,
            eventOffset > eventPageSize ? button('较新', () => eventPage(eventOffset - eventPageSize, throughSeq), 'ghost') : null,
            eventOffset + items.length < res.total
                ? button('较早', () => eventPage(eventOffset + eventPageSize, res.throughSeq), 'ghost') : null,
            h('span', { class: 'grow' }),
            button('复制 MD', () => exportEvents('markdown', true), 'ghost', 'copy', '复制当前轨迹窗口的完整报告'),
            button('下载 MD', () => exportEvents('markdown'), 'ghost', 'download', '下载当前轨迹窗口的完整报告'),
            button('下载 JSONL', () => exportEvents('jsonl'), 'ghost', 'code', '下载当前轨迹窗口的全部事件'),
        );

        const timeline = h('div', { class: 'tw-timeline' },
            ...(items.length
                ? items.map(ev =>
                    h('div', { class: 'tw-ev' },
                        h('span', { class: 'tw-ev-seq' }, `#${ev.seq}`),
                        h('span', { class: 'tw-ev-time' }, fmtClock(ev.ts)),
                        h('span', { class: `tw-badge ${evTone(ev)}` }, ev.type),
                        h('span', { class: 'tw-badge' }, ev.actor),
                        h('span', { class: 'tw-ev-sum', title: ev.summary }, ev.summary),
                        ev.ms != null ? h('span', { class: 'tw-task-ver' }, `${ev.ms}ms`) : null,
                        ev.type === 'turn.start' && Number.isInteger(ev.turnIndex)
                            ? button('分叉', async () => {
                                const forked = await call('trajectory.forkTurn', sid, ev.turnIndex);
                                toast('已从该轮分叉创建新会话', 'ok', 1800);
                                closeDlg?.();
                                if (forked?.id) onOpenSession?.(forked.id);
                            }, 'ghost', null, '从这一轮分叉出新会话')
                            : null,
                    ),
                )
                : [h('div', { class: 'tw-task-desc', style: 'text-align:center;padding:18px' }, '当前条件下暂无轨迹事件。')]),
        );

        const pluginBox = plugins.length
            ? h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
                h('b', { style: 'font-size:12px;color:var(--muted)' }, `运行插件 · ${plugins.length} 个模块`),
                h('div', { class: 'tw-plugins' }, ...plugins.map(p =>
                    h('div', { class: 'tw-plugin' },
                        h('div', { style: 'display:flex;flex-direction:column;gap:2px;min-width:0' },
                            h('b', { style: 'font-size:12px;color:var(--ink)' }, p.name),
                            h('small', { style: 'font-size:11px;color:var(--muted)' }, `触发 ${p.calls} 次 · 错误 ${p.errors}`),
                        ),
                        button(p.enabled ? '已启用' : '已停用', async () => {
                            await call('trajectory.togglePlugin', sid, p.id, !p.enabled);
                            await render();
                        }, p.enabled ? 'primary' : 'ghost', null, (p.enabled ? '停用 ' : '启用 ') + p.name),
                    ),
                )),
            )
            : null;

        const cacheDiagCard = cd && cd.hints?.length
            ? h('div', { class: `tw-cache-diag grade-${cd.grade || 'none'}` },
                h('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' },
                    h('b', { style: 'color:var(--ink)' }, 'DeepSeek 前缀缓存健康度诊断'),
                    cd.overallHitPct != null ? h('span', { class: `tw-badge ${cd.grade === 'excellent' ? 'ok' : cd.grade === 'cold' ? 'warn' : 'info'}` }, `综合命中 ${cd.overallHitPct}%`) : null,
                    cd.cacheDrops > 0 ? h('span', { class: 'tw-badge warn' }, `断层 ${cd.cacheDrops} 次`) : null,
                    cd.totalSavedUsd > 0 ? h('span', { class: 'tw-badge ok' }, `累计约省 $${cd.totalSavedUsd.toFixed(4)}`) : null,
                ),
                ...cd.hints.map(tip => h('div', { style: 'color:var(--muted);line-height:1.45' }, `• ${tip}`)),
            )
            : null;

        const analyticsCard = an && (an.tools?.length || an.cacheTrend?.length)
            ? h('div', { class: 'tw-analytics' },
                an.cacheTrend?.length
                    ? h('div', { class: 'tw-an-block' },
                        h('div', { class: 'tw-an-head' },
                            h('b', null, `前缀缓存命中趋势（最近 ${an.cacheTrend.length} 次调用）`),
                            h('span', { class: 'tw-task-ver' }, `累计工具耗时 ${an.totalToolMs || 0}ms`),
                        ),
                        h('div', { class: 'tw-sparkline', title: '每根柱代表一次模型响应的 Prefix Cache 命中率（红框表示单轮骤降 ≥30%）' },
                            ...an.cacheTrend.map(pt => {
                                const tone = pt.drop ? 'is-drop' : pt.hitPct >= 75 ? 'is-ok' : pt.hitPct >= 45 ? 'is-info' : 'is-warn';
                                return h('span', {
                                    class: `tw-spark-bar ${tone}`,
                                    style: `height:${Math.max(10, pt.hitPct)}%`,
                                    title: `#${pt.seq} ${pt.model || 'model'} · 命中 ${pt.hitPct}%${pt.drop ? '（⚠ 缓存断层）' : ''}`,
                                });
                            }),
                        ),
                    )
                    : null,
                an.tools?.length
                    ? h('div', { class: 'tw-an-block' },
                        h('div', { class: 'tw-an-head' }, h('b', null, '工具耗时 & 错误率 Top 5'), h('span', { class: 'tw-task-ver' }, '按累计耗时排序')),
                        h('div', { class: 'tw-preset-roles' }, ...an.tools.slice(0, 5).map(t =>
                            h('span', { class: `tw-badge ${t.errors > 0 ? 'warn' : ''}`, title: `平均 ${t.avgMs}ms · 峰值 ${t.maxMs}ms · 失败 ${t.errors} 次` },
                                `${t.name} ×${t.calls} · ${t.totalMs}ms · 错误率 ${t.errorPct}%`),
                        )),
                    )
                    : null,
                an.actors?.length > 1
                    ? h('div', { class: 'tw-an-block' },
                        h('div', { class: 'tw-an-head' }, h('b', null, '队长与队员的执行记录')),
                        h('div', { class: 'tw-preset-roles' }, ...an.actors.slice(0, 6).map(a =>
                            h('span', { class: 'tw-badge info' },
                                `${a.actor}: ${a.events}事件${a.toolCalls ? `/${a.toolCalls}工具` : ''}${a.cacheHitPct != null ? ` · ${a.cacheHitPct}%缓存` : ''}`),
                        )),
                    )
                    : null,
            )
            : null;

        present(kpis, cacheDiagCard, analyticsCard, ralphCard, filterBar, pager, timeline, pluginBox);
        if (resetTimeline) timeline.scrollTop = 0;
        resetTimeline = false;
    }

    function onLayout() {
        view.collapsed = compact.matches;
        if (activeTab === 'board' && cachedTeamData?.team?.tasks) renderBoard(cachedTeamData);
    }
    compact.addEventListener('change', onLayout);
    const modalRoot = h('div', { class: 'tw-modal' }, tabBar, bodyEl);
    const owner = activeWorkbench = { sid, scheduleRefresh };
    closeDlg = openDialog({
        title: h('span', { class: 'tw-heading' }, icon('layers'), '团队工作台'),
        wide: true, containKeys: true,
        body: modalRoot,
        onClose: () => {
            compact.removeEventListener('change', onLayout);
            if (refreshTimer) clearTimeout(refreshTimer);
            loadSeq++;
            if (activeWorkbench === owner) activeWorkbench = null;
        },
    });
    switchTab(activeTab);
    return closeDlg;
}
