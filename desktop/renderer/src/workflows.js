import { call } from './api.js';
import { S, currentLoc, currentView } from './state.js';
import { clear, debounce, h, icon, iconBtn, isRemote, locLabel } from './dom.js';
import { confirmDialog, copyText, errorToast, openDialog, promptDialog, showMenu, toast } from './ui.js';
import { workspaceMenu } from './remote.js';
import { FlowView, flowProblems } from './flow.js';
import { prepareDomainTask, templateDomain } from './workbench-domains.js';
import { writingTemplateInfo, filterWorkflowCatalog, loadPinnedWorkflows, sortWorkflowsWithPins, togglePinnedWorkflow } from './workflow-catalog.js';
import { createLibraryControls } from './workflow-library-ui.js';
import { openWorkflowDrafts } from './workflow-drafts-ui.js';
import { openWorkflowHistory } from './workflow-history-ui.js';
import { workflowPreflight } from './workflow-preflight.js';
import { inputReferenceChanges, workflowDraft } from './workflow-edit.js';
import { mountWorkflowEditor } from './workflow-editor-ui.js';
import { openFormPreset } from './workflow-form-ui.js';
import { createCheckpointPicker, createWorkflowLaunch } from './workflow-launch.js';
import { canPauseAfterStep } from './workflow-target.js';
import { defaultRunProfile, isLocalProfile, libraryModeNote, runModeHint, runnableProfiles } from './workflow-mode.js';
import { categoryBadgeInfo, filterSecurityFlagWorkflows, workflowCategory, workflowWorkspaceMode } from './workspace-mode.js';
import { DEFAULT_REPORT_TEMPLATES, SENTINEL_METHODS, normalizeReportTemplates, safeSentinelCall, validateReportTemplateSelection } from './sentinel-ipc.js';

/** 判断工程/报告类工作流是否必须强制选择报告模板（不阻断普通编程/测试与极速夺旗工作流） */
export function requiresReportTemplate(w, options = {}) {
    if (w?.reportTemplate?.required === true || (w?.requiresReportTemplate !== false &&
        w?.inputs?.some(inp => inp.name === 'reportTemplateId' && inp.required === true))) return true;
    if (options?.requireReportTemplate === true || w?.requireReportTemplate === true || w?.requiresReportTemplate === true) return true;
    if (options?.requireReportTemplate === false || w?.requireReportTemplate === false || w?.requiresReportTemplate === false) return false;
    if (w?.kind === 'engineering' || w?.category === 'report') return true;
    const id = String(w?.id ?? '').trim();
    return /(?:^|[-_])(engineering|pentest|redteam|web-audit|ir-report|report)(?:$|[-_])/i.test(id);
}
// ───────────────────────── 子 Agent 显示 ─────────────────────────
const BUILTIN_LABELS = {
    explore: ['探索者', 'blue'], plan: ['规划师', 'purple'], worker: ['执行者', 'green'], reviewer: ['审查员', 'orange'], tester: ['测试员', 'teal'],
    verifier: ['核验员', 'amber'], recon: ['侦察兵', 'blue'], forensics: ['取证员', 'teal'], exploit: ['打点手', 'red'], crypto: ['密码手', 'purple'],
    steady: ['稳健', 'blue'], aggressive: ['激进', 'red'], trick: ['奇技', 'pink'], lateral: ['联想', 'amber'],
    web: ['Web 手', 'orange'], pwn: ['Pwn 手', 'red'], reverse: ['逆向手', 'gray'], blockchain: ['链上手', 'amber'], ai: ['AI 手', 'pink'], misc: ['杂项手', 'green'], solver: ['速解手', 'teal'],
};
/** 子 Agent 的中文名和颜色（自定义 agent 用定义里的 label / color） */
export function agentInfo(name) {
    if (!name || name === 'main')
        return { label: '主 Agent', color: 'gray' };
    const a = S.agents.find(x => x.name === name);
    const b = BUILTIN_LABELS[name];
    return { label: a?.label || b?.[0] || name, color: a?.color || b?.[1] || 'gray' };
}
const BUILTIN_BRIEF = {
    explore: '快速只读调研：在代码库（或网页文档）里找东西在哪、怎么工作，报告带“文件:行号”的事实。默认的子 Agent，用更便宜的子 Agent 模型。',
    plan: '只读调研后给出具体的分步实施方案：改哪些文件、怎么做、有什么风险、怎么验证。不写代码。',
    worker: '完成一个边界清楚的独立改动：改文件、跑命令、用测试或构建验证，最后报告具体改了什么。',
    reviewer: '审查代码改动（默认是未提交的 git diff），找 bug、安全问题、边界情况和可维护性问题，按严重程度给出修改建议。不改文件。',
    tester: '按项目已有的测试约定编写并运行测试，直到通过；报告结果和发现的真实 bug。只改测试文件。',
};
/** 界面上显示的说明：内置的用中文简介，自定义的用它自己的 description */
export function agentBrief(a) {
    return (a.builtin && BUILTIN_BRIEF[a.name]) || a.description;
}
export function agentChip(name, cls = '') {
    const a = agentInfo(name);
    return h('span', { class: `achip ag-${a.color} ${cls}`, title: name && name !== 'main' ? `子 Agent：${name}` : '主 Agent 自己做' }, h('i'), a.label);
}
export async function loadAgents() {
    try {
        S.agents = await call('agents.list', currentLoc());
    }
    catch { }
}
const KIND_LABEL = { agent: 'AI 步骤', parallel: '并行子 Agent', team: '多智能体团队', ralph: 'Ralph 迭代', review: '审查循环', command: '运行命令', approval: '等我确认', route: '分支' };
const KIND_ICON = { agent: 'spark', parallel: 'layers', team: 'layers', ralph: 'refresh', review: 'shield', command: 'terminal', approval: 'pin', route: 'branch' };
/** 「去往」下拉：下一步 / 某一步 / 结束（0.26 流程图） */
function targetSelect(steps, self, value, onChange) {
    const sel = h('select', { class: 'select tgt', 'aria-label': '跳转目标' }, h('option', { value: 'next' }, '下一步（默认）'), ...steps.map((x, j) => (x === self ? null : h('option', { value: x.id }, `${j + 1}. ${x.title || KIND_LABEL[x.kind]}`))), h('option', { value: 'end' }, '结束'));
    sel.value = value && [...sel.options].some(o => o.value === value) ? value : 'next';
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
}
/** AI 优化流程：把运行记录交给模型改进，结果在编辑器里检查后再保存 */
async function optimizeFlow(w, saved) {
    toast('AI 正在根据运行记录优化流程…', 'info', 120000, 'wf-opt');
    try {
        const res = await call('workflows.optimize', w.id, currentLoc());
        toast('优化方案好了，检查后保存', 'info', 2500, 'wf-opt');
        await editWorkflow({ ...res.workflow, id: w.id, scope: w.scope, revision: w.revision, overrides: w.overrides }, saved, false, { ...res, original: w });
    }
    catch (e) {
        toast(String(e?.message ?? e), 'error', 6000, 'wf-opt');
    }
}
function stepWho(s) {
    if (s.kind === 'agent')
        return agentChip(s.agent);
    if (s.kind === 'parallel')
        return h('span', { class: 'achip ag-gray' }, h('i'), `${s.branches.length} 个并行`);
    if (s.kind === 'review')
        return agentChip(s.agent ?? 'reviewer');
    return null;
}
// ───────────────────────── 列表页 ─────────────────────────
export async function renderWorkflows(el, hk, opts = {}) {
    const pinnedGrid = h('div', { class: 'wf-grid' });
    const mine = h('div', { class: 'wf-grid' });
    const builtin = h('div', { class: 'wf-grid' });
    const pinnedHead = h('h2', null, '常用收藏');
    const mineHead = h('h2', null, '我的工作流');
    const builtinHead = h('h2', null, '模板');
    const search = h('input', { class: 'input workflow-catalog-search', type: 'search', placeholder: '搜索名称、说明或步骤…', 'aria-label': '搜索工作流' });
    const sourceOptions = Object.entries({ all: '全部来源', builtin: '内置模板', user: '个人工作流', project: '项目工作流' }).map(([value, label]) => ({ value, label, el: h('option', { value }, label) }));
    const source = h('select', { class: 'select workflow-catalog-source', 'aria-label': '工作流来源' }, sourceOptions.map(o => o.el));
    source.value = 'all';
    const count = h('div', { class: 'workflow-catalog-count', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, '正在加载工作流…');
    const empty = h('div', { class: 'workflow-catalog-empty', hidden: true });
    let showLegacySecurity = false;
    const legacyToggle = h('button', {
        class: 'btn sm ghost workflow-legacy-security-toggle',
        type: 'button',
        hidden: true,
        'aria-pressed': 'false',
        onclick: () => {
            showLegacySecurity = !showLegacySecurity;
            paint();
        },
    }, '显示旧版审计/交付流');
    const root = h('div', { class: 'page-view workflow-library' });
    const reset = h('button', { class: 'btn sm ghost workflow-catalog-clear', type: 'button', disabled: true, onclick: () => {
        search.value = '';
        source.value = 'all';
        modeFilter = 'all';
        showLegacySecurity = false;
        tools.clear();
        syncModePills();
        paint();
        search.focus();
    } }, '清空筛选');
    let list = [], failed = false, loadEpoch = 0;
    let pins = loadPinnedWorkflows();
    const FILTER_PILLS = [
        ['all', '全部'],
        ['work', 'Work 全部'],
        ['coding', '编程'],
        ['security', '攻防'],
        ['forensics', '取证'],
        ['ir', '应急'],
        ['chat', 'Chat 日常'],
    ];
    let modeFilter = FILTER_PILLS.some(([id]) => id === opts?.initialFilter) ? opts.initialFilter : 'all';
    const modePills = FILTER_PILLS.map(([id, label]) => h('button', {
        type: 'button',
        class: `wf-mode-pill m-${id}`,
        onclick: () => {
            modeFilter = id;
            syncModePills();
            paint();
        },
    }, label));
    const syncModePills = () => {
        modePills.forEach((btn, i) => {
            const id = FILTER_PILLS[i][0];
            btn.setAttribute('aria-pressed', String(id === modeFilter));
            btn.className = `wf-mode-pill m-${id}${id === modeFilter ? ' on' : ''}`;
        });
    };
    syncModePills();
    const matchesModeFilter = (w) => {
        if (modeFilter === 'all') return true;
        if (modeFilter === 'work' || modeFilter === 'chat')
            return workflowWorkspaceMode(w) === modeFilter;
        return workflowCategory(w) === modeFilter;
    };
    const flagFirstRank = (w) => (w?.id === 'flag-rush' ? 0 : w?.id === 'race' ? 1 : 2);
    const paint = () => {
        const result = filterWorkflowCatalog(list, {
            query: search.value, source: source.value, pinned: pins, filters: tools.selected,
        });
        const rawModeItems = result.items.filter(matchesModeFilter);
        const modeItems = filterSecurityFlagWorkflows(rawModeItems, { showLegacy: showLegacySecurity, query: search.value });
        const hiddenLegacy = rawModeItems.length - modeItems.length;
        const pinSet = new Set(pins);
        const pinnedItems = sortWorkflowsWithPins(modeItems.filter(w => pinSet.has(w.id)), pins);
        const own = modeItems.filter(w => !pinSet.has(w.id) && w.scope !== 'builtin');
        const tpl = modeItems
            .filter(w => !pinSet.has(w.id) && w.scope === 'builtin')
            .sort((a, b) => flagFirstRank(a) - flagFirstRank(b));
        pinnedHead.hidden = !pinnedItems.length;
        pinnedGrid.hidden = !pinnedItems.length;
        mineHead.hidden = !own.length;
        mine.hidden = !own.length;
        builtinHead.hidden = !tpl.length;
        builtin.hidden = !tpl.length;
        pinnedGrid.replaceChildren(...pinnedItems.map(w => card(w, true)));
        mine.replaceChildren(...own.map(w => card(w, false)));
        builtin.replaceChildren(...tpl.map(w => card(w, false)));
        for (const option of sourceOptions)
            option.el.textContent = `${option.label}（${result.counts[option.value]}）`;
        const canToggleLegacy = !search.value.trim() && (hiddenLegacy > 0 || showLegacySecurity);
        legacyToggle.hidden = !canToggleLegacy;
        legacyToggle.setAttribute('aria-pressed', String(showLegacySecurity));
        legacyToggle.textContent = showLegacySecurity ? '收起旧版审计/交付流' : `显示其余 ${hiddenLegacy} 个旧版/审计流`;
        sentinelBar.hidden = modeFilter === 'security' && !showLegacySecurity && !activeGoal;
        details.hidden = sentinelBar.hidden && !modeNote;
        summary.textContent = activeGoal ? '持续目标进行中' : !modeNote ? '工作链路与报告中心'
            : sentinelBar.hidden ? '本机模型运行说明' : '本机模型运行说明与更多入口';
        count.textContent = failed ? '工作流加载失败' : '显示 ' + modeItems.length + ' / ' + result.total + ' 个工作流';
        count.setAttribute('title', hiddenLegacy ? '已折叠 ' + hiddenLegacy + ' 个旧版流程，可在筛选中展开' : count.textContent);
        reset.disabled = !search.value && source.value === 'all' && modeFilter === 'all' && !showLegacySecurity && !tools.selected.size;
        reset.hidden = reset.disabled;
        tools.sync({
            category: modeFilter === 'all' ? '' : FILTER_PILLS.find(([id]) => id === modeFilter)?.[1],
            legacyShown: showLegacySecurity,
        });
        if (!failed && !modeItems.length && tools.selected.has('pinned') && !pins.length) {
            empty.hidden = false;
            empty.textContent = '还没有收藏的工作流。取消「仅收藏」，点击模板旁的星标即可收藏。';
            return;
        }
        empty.hidden = Boolean(modeItems.length);
        empty.textContent = failed ? '暂时无法加载工作流，请稍后重新打开此页。' : result.total ? '没有匹配的工作流。试试其他关键词或清空筛选。' : '还没有工作流，可以新建一个或用 AI 生成。';
    };
    source.addEventListener('change', paint);
    const tools = createLibraryControls({ root, search, source, modes: modePills, legacy: legacyToggle, reset, count, update: paint });
    const draw = async () => {
        const epoch = ++loadEpoch;
        await loadAgents();
        try {
            const next = await call('workflows.list', currentLoc());
            if (epoch !== loadEpoch) return;
            list = next;
            failed = false;
        }
        catch (e) {
            if (epoch !== loadEpoch) return;
            list = [];
            failed = true;
            errorToast(e);
        }
        pins = loadPinnedWorkflows();
        paint();
    };
    const hasLocal = runnableProfiles(S.config).some(isLocalProfile);
    const card = (w, isPinned = false) => {
        const writing = writingTemplateInfo(w);
        const MAX_STEPS = 4;
        const shownSteps = w.steps.slice(0, MAX_STEPS);
        const extraSteps = w.steps.slice(MAX_STEPS);
        const pinBtn = h('button', {
            class: `icon-btn sm wf-pin-btn${isPinned ? ' pinned' : ''}`,
            type: 'button',
            title: isPinned ? '取消收藏常用工作流' : '收藏到常用工作流（/wf 中置顶）',
            'aria-label': isPinned ? `取消收藏工作流：${w.name}` : `收藏工作流：${w.name}`,
            'aria-pressed': String(isPinned),
            onclick: async () => {
                let res = togglePinnedWorkflow(w.id, undefined, { expected: pins });
                if (res.limit) {
                    const last = list.find(item => item.id === res.ids.at(-1));
                    const target = last ? '「' + last.name + '」' : '最早收藏的模板';
                    if (!await confirmDialog({
                        title: '收藏已满，替换最早一项？',
                        message: '最多收藏 50 项。继续会取消对' + target + '的收藏，模板本身会保留。',
                        ok: '替换收藏', defaultCancel: true,
                    })) return pinBtn.focus();
                    res = togglePinnedWorkflow(w.id, undefined, { expected: res.ids, replace: true });
                }
                if (!res.ids) { toast(res.error, 'error'); return pinBtn.focus(); }
                pins = res.ids;
                paint();
                // Repainting moves the card and replaces the focused button.
                const focus = el.querySelector(`.wf-card[data-wf="${CSS.escape(w.id)}"] .wf-pin-btn`);
                (focus ?? search).focus();
                if (res.error) { toast(res.error, 'error'); return; }
                toast(res.pinned ? `已收藏「${w.name}」（/wf 将置顶显示）` : `已取消收藏「${w.name}」`);
            },
        }, icon('star'));
        const cardAttrs = { class: 'wf-card', 'data-wf': w.id };
        if (writing) cardAttrs['data-writing'] = '1';
        if (isPinned)
            cardAttrs['data-pinned'] = '1';
        const wfCat = workflowCategory(w);
        const catBadge = categoryBadgeInfo(wfCat);
        return h('div', cardAttrs,
            h('div', { class: 'top' }, h('span', { class: 'wf-ic' }, icon(w.icon || 'flow')),
                h('b', { title: w.name }, w.name), h('span', { class: 'grow' }), pinBtn, iconBtn('more', '更多', e => showMenu(e.currentTarget, [
                { label: w.scope === 'builtin' ? '编辑（保存为我的版本）' : '编辑', icon: 'edit', onClick: () => editWorkflow(w, draw) },
                { label: 'AI 优化流程…', icon: 'wand', onClick: () => void optimizeFlow(w, draw) },
                { label: '复制为新工作流', icon: 'copy', onClick: () => editWorkflow({ ...structuredClone(w), id: '', name: `${w.name}（副本）`, scope: undefined, overrides: undefined }, draw) },
                { label: '导出 JSON', icon: 'download', onClick: () => {
                    const { scope: _s, path: _p, overrides: _o, revision: _r, ...clean } = w;
                    void copyText(JSON.stringify(clean, null, 2)).catch(errorToast);
                } },
                ...(w.scope === 'user' ? [{ sep: true }, {
                        label: w.overrides ? '恢复为默认模板' : '删除', icon: w.overrides ? 'undo' : 'trash', danger: !w.overrides, onClick: async () => {
                            if (!(await confirmDialog({ title: w.overrides ? `恢复「${w.name}」为默认模板？` : `删除工作流「${w.name}」？`, ...(writing && w.overrides ? { message: '恢复会删除这个个人版本。若要保留，请取消并先复制为新工作流。' } : {}), ok: w.overrides ? '恢复' : '删除', danger: !w.overrides })))
                                return;
                            await call('workflows.remove', w.id, w.revision).catch(errorToast);
                            void draw();
                        },
                    }] : []),
            ], { width: 220 }), 'sm')),
            h('div', { class: 'wlib-tags' }, h('span', { class: `badge ${catBadge.cls}` }, catBadge.label), w.steps.some(x => x.kind === 'route' || x.next) ? h('span', { class: 'badge flowb' }, icon('branch'), '流程图') : null, hasLocal && w.id === 'local-steady' && w.scope === 'builtin' ? h('span', { class: 'badge accent', title: '为本机模型设计：每步上下文小、一步一验' }, '本机推荐') : null, writing ? null : w.scope === 'project' ? h('span', { class: 'badge' }, '项目') : w.overrides ? h('span', { class: 'badge' }, '已修改') : null,
                h('span', { class: 'wlib-steps' }, w.steps.length + ' 步'),
                w.steps.some(s => s.kind === 'approval') ? h('span', { class: 'wlib-type' }, '需确认') : null,
                w.steps.some(s => s.kind === 'command') ? h('span', { class: 'wlib-type' }, '含命令') : null),
            writing ? h('div', { class: 'field-hint wf-template-source', title: writing.note || writing.label }, writing.label) : null,
            h('div', { class: 'desc', title: w.description }, w.description || '　'),
            h('div', { class: 'wf-steps' },
                ...shownSteps.map((s, i) => h('span', { class: `wf-step k-${s.kind}`, title: s.title }, h('span', { class: 'n' }, String(i + 1)), s.title, s.kind === 'agent' && s.agent ? h('em', null, agentInfo(s.agent).label) : s.kind === 'parallel' ? h('em', null, `×${s.branches.length}`) : s.kind === 'approval' ? h('em', null, '确认') : s.kind === 'command' ? h('em', null, '命令') : s.kind === 'review' ? h('em', null, `审查×${s.maxRounds ?? 3}`) : null)),
                extraSteps.length ? h('span', { class: 'wf-step wf-step-more', title: extraSteps.map((s, j) => `${MAX_STEPS + j + 1}. ${s.title}`).join('\n') }, `+${extraSteps.length} 步`) : null),
            writing && writing.inputs ? h('div', { class: 'wf-inputs-hint', title: writing.inputs }, writing.inputs)
                : w.inputs.length ? h('div', { class: 'wf-inputs-hint', title: `需要填写：${w.inputs.map(i => i.label || i.name).join('、')}` }, `需填写：${w.inputs.map(i => i.label || i.name).join(' · ')}`) : null,
            h('div', { class: 'foot' }, h('button', { class: 'btn sm wf-run-btn', onclick: () => runDialog(w, hk) }, icon('play'), '运行'), h('button', { class: 'btn sm ghost workflow-history-button', type: 'button', onclick: () => openWorkflowHistory(w, hk) }, icon('history'), '运行记录'),
                h('span', { class: 'grow' }),
                iconBtn('edit', '编辑工作流', () => editWorkflow(w, draw), 'sm wlib-edit')));
    };
    const gen = h('button', { class: 'btn', onclick: () => void generate() }, icon('wand'), '用 AI 生成');
    const importWorkflow = async () => {
        const raw = await promptDialog({
            title: '导入工作流 JSON',
            message: '粘贴从「导出 JSON」或别人分享的工作流 JSON，将在编辑器中打开供检查并保存。',
            placeholder: '{\n  "name": "我的工作流",\n  "steps": [...]\n}',
            ok: '在编辑器中打开',
            multiline: true,
            wide: true,
            rows: 8,
        });
        if (!raw?.trim())
            return;
        try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.steps))
                throw new Error('格式不对：缺少 steps 数组');
            await editWorkflow({ ...parsed, id: String(parsed.id || ''), scope: undefined, path: undefined, overrides: undefined }, draw);
        }
        catch (e) {
            errorToast(e);
        }
    };
    const generate = async () => {
        const desc = await promptDialog({ title: '用 AI 生成工作流', message: '描述你想要的流程，比如：“每次改完后端接口：先写测试，再跑测试，失败了自动修，最后审查一遍并更新接口文档”。', placeholder: '描述这个流程要做什么…', ok: '生成', multiline: true });
        if (!desc?.trim())
            return;
        gen.disabled = true;
        clear(gen, h('span', { class: 'spinner' }), '生成中…');
        try {
            const wf = await call('workflows.generate', desc, currentLoc());
            await editWorkflow({ ...wf, scope: undefined, revision: undefined }, draw, true);
        }
        catch (e) {
            errorToast(e);
        }
        finally {
            gen.disabled = false;
            clear(gen, icon('wand'), '用 AI 生成');
        }
    };
    const modeNote = libraryModeNote(S.config);
    const activeGoal = currentView?.()?.state?.goal ?? null;
    const sentinelBar = h('div', { class: 'sn-inline-section', 'data-testid': 'workflow-sentinel-summary' },
        h('div', { class: 'sn-inline-copy' },
            h('strong', null, activeGoal ? `持续目标进行中：${activeGoal.text || activeGoal.objective || '已设定目标'}` : '持续目标与工程工作链路'),
            h('small', null, activeGoal
                ? `状态：${activeGoal.status || 'active'} · 轮次 ${activeGoal.rounds ?? 0}${activeGoal.maxRounds ? `/${activeGoal.maxRounds}` : ''} · 工程任务支持 engineeringRunId ↔ workLinkId 追踪`
                : '查看持续目标运行态、追踪工程任务所属工作链路，或前往报告中心配置强制 HTML 模板。')),
        h('div', { class: 'sn-actions-row' },
            h('button', { type: 'button', class: 'btn sm', onclick: () => hk?.openSentinel?.('worklinks') }, icon('branch'), '工作链路'),
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => hk?.openSentinel?.('reports') }, icon('file'), '报告中心')));
    const summary = h('summary');
    const details = h('details', { class: 'wlib-context', open: Boolean(activeGoal) }, summary,
        modeNote ? h('p', { class: 'workflow-mode-note' }, icon('server'), h('span', null, modeNote)) : null, sentinelBar);
    root.replaceChildren(
        h('div', { class: 'page-head' },
            h('div', { class: 'page-head-copy' }, h('h1', null, '工作流'), h('p', { class: 'lead' }, '多步骤开发与排查模板，支持并行子 Agent、确认节点与命令验收。')),
            h('div', { class: 'page-head-actions' },
                h('button', { class: 'btn wlib-drafts', onclick: e => openWorkflowDrafts(e.currentTarget,
                    doc => editWorkflow(doc, draw, false, null, true)) }, icon('archive'), '草稿'),
                h('button', { class: 'btn', onclick: () => void importWorkflow() }, icon('import'), '导入'), gen,
                h('button', { class: 'btn primary', onclick: () => editWorkflow(null, draw) }, icon('plus'), '新建工作流'))),
        tools.controls, details,
        empty, pinnedHead, pinnedGrid, mineHead, mine, builtinHead, builtin);
    el.replaceChildren(root);
    await draw();
    return draw;
}
// ───────────────────────── 运行 ─────────────────────────
// Unsubmitted daily text belongs to this renderer only. Saved form presets are explicit and separate.
function makeDailyDraftStore(limit = 8, ttl = 30 * 60 * 1000) {
    const entries = new Map();
    function remove(key, expected) {
        const entry = entries.get(key);
        if (!entry || (expected && entry !== expected)) return;
        clearTimeout(entry.timer);
        entries.delete(key);
        return entry;
    }
    return {
        take(key) {
            const entry = remove(key);
            if (entry && Date.now() < entry.until) return entry.value;
        },
        put(key, value) {
            remove(key);
            if (!value.values.some(s => s.trim())) return;
            while (entries.size >= limit) remove(entries.keys().next().value);
            const entry = { value, until: Date.now() + ttl };
            entry.timer = setTimeout(() => remove(key, entry), ttl);
            entries.set(key, entry);
            return entry;
        },
        // A late success must not discard a more recent edit under the same key.
        forget(key, entry) { if (entry) remove(key, entry); },
    };
}
const dailyDrafts = makeDailyDraftStore();

function dailyDraftScope(w, options, session) {
    if (w.scope !== 'builtin' || w.mode !== 'chat' || options.initialInputs || options.prepare ||
        options.domain || !['daily-doc-polish', 'daily-plan-text'].includes(w.id)) return null;
    const schema = w.inputs.map(f => [f.name, !!f.multiline, !!f.required]);
    return loc => JSON.stringify([session ?? null, loc, w.id, schema]);
}

function bindDailyDraft(keyFor, loc, fields, invalidate, busy) {
    if (!keyFor || !fields.length) return null;
    let key = keyFor(loc), active = 0, undo = null, saved, accepted = false;
    const status = h('span', { role: 'status' });
    const clearBtn = h('button', { type: 'button', class: 'btn sm ghost daily-draft-clear' }, '清空草稿');
    const undoBtn = h('button', { type: 'button', class: 'btn sm ghost daily-draft-undo',
        'aria-keyshortcuts': 'Control+Z Meta+Z', title: '继续编辑或关闭前可撤销（Ctrl+Z 或 ⌘Z）' }, '撤销');
    const hint = '本窗口草稿';
    const lifetime = h('span', { class: 'daily-draft-retention' },
        '最多暂存 8 份，关闭表单后保留 30 分钟。刷新或退出即清除。');
    const bar = h('div', { class: 'daily-draft field-hint' }, status, clearBtn, undoBtn, lifetime);
    function paint(message) {
        if (status.textContent !== message) {
            // Replacing the text node during input splits Chromium's native undo group.
            if (status.firstChild?.nodeType === 3) status.firstChild.data = message;
            else status.textContent = message;
        }
        clearBtn.hidden = !fields.some(f => f.el.value.length);
        undoBtn.hidden = !undo;
    }
    // The user may be editing the short second field while reading a long first one.
    // 内部实现说明
    function snapshot() {
        return { values: fields.map(f => f.el.value), active,
            views: fields.map(({ el }) => ({
                start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection,
                top: el.scrollTop, left: el.scrollLeft,
            })) };
    }
    function restoreScroll(data) {
        if (!data) return;
        fields.forEach(({ el }, i) => {
            el.scrollTop = data.views[i].top;
            el.scrollLeft = data.views[i].left;
        });
    }
    function show(data) {
        active = data?.active ?? 0;
        fields.forEach(({ el }, i) => {
            el.value = data?.values[i] ?? '';
            const view = data?.views[i];
            if (view) el.setSelectionRange(view.start, view.end, view.direction);
        });
        restoreScroll(data);
    }
    function focus(data) {
        fields[active].el.focus();
        // Setting a selection before mounting the dialog, or focusing a field,
        // 内部实现说明
        restoreScroll(data);
    }
    function restore(message) {
        const data = dailyDrafts.take(key);
        undo = null;
        show(data);
        paint(data ? '已恢复草稿' : message);
        return data;
    }
    fields.forEach(({ el }, i) => {
        el.addEventListener('keydown', onUndoKey);
        el.addEventListener('focus', () => { active = i; });
        el.addEventListener('input', () => { undo = null; paint(hint); });
    });
    clearBtn.addEventListener('click', () => {
        if (busy()) return;
        undo = snapshot();
        show(null);
        invalidate();
        paint('已清空 · Ctrl+Z 恢复');
        focus();
    });
    function undoChange() {
        if (busy() || !undo) return;
        const previous = undo;
        undo = null;
        show(previous);
        invalidate();
        paint('已撤销');
        focus(previous);
    }
    // Only own the one pending whole-form change. Typing invalidates it;
    // ordinary native editing, redo and IME composition must retain their keys.
    function onUndoKey(e) {
        if (!undo || busy() || e.defaultPrevented || e.isComposing || e.keyCode === 229 ||
            e.shiftKey || e.altKey || !(e.ctrlKey || e.metaKey) || (e.ctrlKey && e.metaKey) ||
            (e.key !== 'z' && e.key !== 'Z')) return;
        e.preventDefault();
        e.stopPropagation();
        undoChange();
    }
    undoBtn.addEventListener('click', undoChange);
    bar.addEventListener('keydown', onUndoKey);
    let initial = restore(hint);
    return {
        bar,
        focus() { focus(initial); initial = null; },
        onUndoKey,
        beforeFill() { undo = snapshot(); },
        afterFill() { paint('已填入 · Ctrl+Z'); },
        switchProject(next) {
            if (next === loc) return;
            const current = snapshot();
            const unassigned = !loc;
            if (!unassigned) dailyDrafts.put(key, current);
            loc = next;
            key = keyFor(loc);
            // Chromium can undo into the previous project when both values
            // match (even two blanks). Detaching ends the native edit history;
            // reinsert the same controls so labels and listeners stay intact.
            for (const { el } of fields) {
                const { parentNode, nextSibling } = el;
                if (!parentNode) continue;
                el.remove();
                parentNode.insertBefore(el, nextSibling);
            }
            const restored = restore('已切换项目');
            if (unassigned && current.values.some(s => s.trim())) {
                // First folder choice belongs to this new form. Preserve both
                // texts if that folder already has an unfinished draft.
                undo = restored || null;
                show(current);
                paint(undo ? '撤销可找回该项目的原草稿' : hint);
            }
        },
        close() { if (!accepted) saved = dailyDrafts.put(key, snapshot()); },
        submitted() { accepted = true; dailyDrafts.forget(key, saved); },
        disable(value) { clearBtn.disabled = undoBtn.disabled = value; },
    };
}

export function runDialog(w, hk, presetLoc, options = {}) {
    const catalogTrigger = document.activeElement?.closest?.('.wf-card .wf-run-btn');
    const domain = templateDomain(w, options.domain);
    let submitting = false, closed = false, dispatched = false;
    let loc = presetLoc ?? currentLoc() ?? S.prefs.recentProjects[0] ?? '';
    const originalLoc = loc;
    const excluded = [...((currentView()?.state ?? S.homeOptions)?.mcpExcluded ?? [])];
    const mcpPaused = h('input', { type: 'checkbox', class: 'wfl-pause-mcp',
        checked: !!(currentView()?.state ?? S.homeOptions)?.mcpPaused,
        onchange: () => invalidatePreview() });
    const writing = writingTemplateInfo(w);
    const sourceNote = writing ? h('p', { class: 'field-hint wf-template-source', role: 'status' }) : null;
    const locBtn = h('button', { class: 'wspick', type: 'button' });
    const drawLoc = () => {
        if (sourceNote) sourceNote.textContent = loc === originalLoc
            ? ['所选模板：' + writing.label, writing.note].filter(Boolean).join('。')
            : '打开时的模板：' + writing.label + '。项目已切换，新项目的同名模板可能不同。';
        const label = loc ? locLabel(loc) : '选择项目…';
        const compact = label.length > 46 ? label.slice(0, 14) + '…' + label.slice(-30) : label;
        locBtn.replaceChildren(icon(isRemote(loc) ? 'server' : 'folder'), h('span', { dir: 'auto' }, compact), icon('down'));
        locBtn.setAttribute('aria-label', label);
        locBtn.title = loc || '选择项目';
        if (presetButton) presetButton.hidden = !loc;
    };
    let presetButton = null;
    let projectMenu;
    const openProject = (start = 'first') => workspaceMenu(locBtn, {
        current: loc,
        formPicker: start,
        pick: selectProject,
        openFolder: async () => {
            const dir = await call('project.pick');
            if (dir) selectProject(dir);
        },
        addServer: () => hk.addServer(),
    });
    const needTemplate = requiresReportTemplate(w, options);
    // The validated selector owns reportTemplateId. Never submit a second,
    // independently edited text field for the same workflow input.
    const declarations = domain ? domain.fields.map(f => ({ ...f, multiline: true })) : w.inputs;
    const fields = declarations.filter(inp => !needTemplate || inp.name !== 'reportTemplateId').map((inp, i) => {
        const inputId = `workflow-run-${i}`;
        const el = inp.multiline
            ? h('textarea', { id: inputId, class: 'textarea', style: 'font-family: var(--font); min-height: 74px', placeholder: inp.placeholder ?? '', maxLength: 16000 })
            : h('input', { id: inputId, class: 'input', placeholder: inp.placeholder ?? '', maxLength: 16000 });
        el.setAttribute('aria-required', String(Boolean(inp.required)));
        if (options.initialInputs && typeof options.initialInputs[inp.name] === 'string')
            el.value = options.initialInputs[inp.name];
        return { inp, el, inputId };
    });
    const draft = bindDailyDraft(dailyDraftScope(w, options, S.screen === 'session' ? S.current : null), loc, fields,
        invalidatePreview, () => submitting || closed);
    locBtn.addEventListener('click', () => {
        if (projectMenu?.el.isConnected) projectMenu.close(true);
        else projectMenu = openProject();
    });
    locBtn.setAttribute('aria-haspopup', 'menu');
    locBtn.setAttribute('aria-expanded', 'false');
    locBtn.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey ||
            (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
        e.preventDefault();
        e.stopPropagation();
        projectMenu = openProject(e.key === 'ArrowUp' ? 'last' : 'first');
    });
    const checkpoints = createCheckpointPicker(w, options.previousRun);
    const fromPreset = new Map();
    function applyPreset({ fields: additions, pauseBefore }) {
        if (additions.length) draft?.beforeFill();
        for (const [index, value] of additions) {
            const { el } = fields[index];
            el.value = value;
            if (!draft) fromPreset.set(el, value);
            if (el === commandField) {
                commandEditSeq++;
                appliedCheck = null;
                invalidateDiscovery('已从表单填入，旧发现结果已清除。请核对内容。');
            }
        }
        checkpoints.merge?.(pauseBefore);
        invalidatePreview();
        if (additions.length) draft?.afterFill();
    }
    if (!domain && (checkpoints.header || fields.length)) {
        const canSave = !!checkpoints.header;
        presetButton = h('button', {
            class: 'btn sm ghost wfp-open', type: 'button', 'aria-haspopup': 'dialog',
            title: canSave ? '选择要保存或取回的输入和复核点' : '查看本项目旧版输入',
            onclick: () => {
                if (closed || submitting || !loc) return;
                const project = loc;
                openFormPreset({ workflow: w, project, trigger: presetButton, canSave,
                    fields: fields.map(f => f.inp), valid: () => !closed && !submitting && loc === project,
                    read: () => ({ values: fields.map(f => f.el.value), pauseBefore: checkpoints.selected?.() ?? [] }),
                    apply: applyPreset });
            },
        }, icon(canSave ? 'pin' : 'history'), canSave ? '项目预设' : '旧版输入');
        if (draft) presetButton.addEventListener('keydown', draft.onUndoKey);
    }
    drawLoc();
    // Discovery is a read-only convenience for this exact built-in input, not a new runner.
    const commandField = w.id === 'verified-change' && w.scope === 'builtin'
        ? fields.find(f => f.inp.name === '检查命令')?.el : null;
    let discoverySeq = 0, commandEditSeq = 0, appliedCheck = null;
    const discoveryBody = commandField ? h('div', { class: 'workflow-check-body' }) : null;
    const discover = commandField ? h('button', { class: 'btn workflow-check-discover', type: 'button', onclick: discoverChecks }, '从项目发现') : null;
    const discovery = commandField ? h('section', { class: 'workflow-check-discovery', 'aria-label': '项目检查命令发现' },
        discover, h('p', { class: 'field-hint' }, '仅显式读取本机项目根目录的 package.json 和锁文件信息，不运行、不安装、不调用模型。脚本名不代表安全；脚本及 pre/post 生命周期钩子可能修改文件或联网。'), discoveryBody) : null;
    function discoveryMessage(message, error = false) {
        discoveryBody?.replaceChildren(h('p', { class: 'workflow-check-status', role: error ? 'alert' : 'status' }, message));
    }
    function invalidateDiscovery(message) {
        discoverySeq++;
        if (discover) discover.disabled = submitting;
        discoveryMessage(message);
    }
    function selectProject(nextLoc) {
        if (submitting || closed || nextLoc === loc) return;
        draft?.switchProject(nextLoc);
        let removed = checkpoints.switchProject?.() ?? 0;
        // Project presets must not follow a folder switch. Keep deliberate edits.
        for (const [el, value] of fromPreset) {
            if (el.value !== value) continue;
            el.value = '';
            const { parentNode, nextSibling } = el;
            if (parentNode) { el.remove(); parentNode.insertBefore(el, nextSibling); }
            removed++;
        }
        fromPreset.clear();
        if (removed) toast('项目已切换，已移除原项目预设自动填入的内容。');
        // Never carry an unchanged auto-filled command into another project.
        if (appliedCheck && commandField?.value === appliedCheck.command) commandField.value = '';
        appliedCheck = null;
        invalidateDiscovery('项目已变化，发现结果已清除；未手改的自动填入命令也已清除。请重新发现。');
        loc = nextLoc;
        drawLoc();
        drawMode();
        if (needTemplate) void loadTemplates();
        invalidatePreview();
    }
    commandField?.addEventListener('input', () => {
        commandEditSeq++;
        appliedCheck = null;
        invalidateDiscovery('命令已手工编辑，旧发现结果已清除。手输内容不会被自动覆盖。');
    });
    const checkSnapshot = (r, name, manager) => JSON.stringify({
        status: r.status, project: r.project, hash: r.packageSha256, manager: r.manager, evidence: r.evidence,
        check: r.checks?.find(c => c.name === name), selectedManager: manager,
    });
    async function discoverChecks() {
        if (submitting || closed) return;
        const seq = ++discoverySeq, requestLoc = loc, edit = commandEditSeq;
        const current = () => !closed && !submitting && seq === discoverySeq && requestLoc === loc && edit === commandEditSeq;
        discover.disabled = true;
        discoveryMessage('正在读取项目检查脚本（不执行）…');
        try {
            if (!requestLoc) throw new Error('先选择一个项目');
            const r = await call('workflows.discoverChecks', requestLoc);
            if (!current()) return;
            discover.textContent = '重新发现';
            if (!['ready', 'needs-manager'].includes(r.status) || !r.checks?.length) {
                discoveryMessage(r.reason || '当前项目没有可发现的检查脚本。你仍可手工填写命令。', r.status === 'unavailable');
                return;
            }
            const scripts = h('select', { class: 'select workflow-check-script', 'aria-label': '选择检查脚本' },
                h('option', { value: '' }, '请选择脚本，不会自动选择'), r.checks.map(c => h('option', { value: c.name }, c.name)));
            scripts.value = '';
            const managers = h('select', { class: 'select workflow-check-manager', 'aria-label': '选择包管理器' },
                h('option', { value: '' }, '请选择包管理器'), ['npm', 'pnpm', 'yarn', 'bun'].map(m => h('option', { value: m }, m)));
            managers.value = r.status === 'ready' ? r.manager ?? '' : '';
            managers.disabled = r.status === 'ready';
            const body = h('pre', { class: 'workflow-check-script-body' });
            const command = h('pre', { class: 'workflow-check-command' });
            const replace = h('input', { type: 'checkbox', class: 'workflow-check-replace' });
            const replacement = h('label', { class: 'workflow-check-replacement' }, replace, '确认替换当前已有检查命令（不会修改需求）');
            const apply = h('button', { class: 'btn workflow-check-apply', type: 'button', onclick: () => {
                if (!current()) return;
                const selected = r.checks.find(c => c.name === scripts.value), value = selected?.commands?.[managers.value];
                if (!value || (commandField.value && !replace.checked)) return;
                commandField.value = value;
                appliedCheck = { loc, name: selected.name, manager: managers.value, command: value, snapshot: checkSnapshot(r, selected.name, managers.value) };
                invalidatePreview();
                invalidateDiscovery('已填入检查命令。尚未执行；开始运行前会再次核对发现快照。你仍可手工编辑。');
                commandField.focus();
            } }, '填入检查命令');
            const update = () => {
                const selected = r.checks.find(c => c.name === scripts.value), value = selected?.commands?.[managers.value];
                body.textContent = selected?.script ?? '先选择一个脚本以查看真实内容。';
                command.textContent = value ?? '选择脚本和包管理器后显示将填入的命令。';
                replacement.hidden = !commandField.value;
                apply.disabled = !value || Boolean(commandField.value && !replace.checked);
            };
            for (const control of [scripts, managers, replace]) control.addEventListener('change', update);
            update();
            discoveryBody.replaceChildren(...[
                h('p', { class: 'workflow-check-status', role: 'status' }, r.status === 'ready' ? '已发现脚本，请选择后填入（未执行）。' : '包管理器未知或存在冲突，必须手动选择；不会猜测默认管理器。'),
                h('p', { class: 'workflow-check-source' }, `项目：${r.project}\n依据：${r.evidence.join('；') || '无唯一依据'}\npackage.json SHA-256：${r.packageSha256}\n这是读取时快照；项目变化后请重新发现。`),
                r.warnings.length ? h('p', { class: 'workflow-check-warning' }, r.warnings.join('\n')) : null,
                h('label', null, '检查脚本', scripts), h('label', null, '包管理器', managers),
                h('span', { class: 'field-hint' }, '脚本正文（只展示，不执行）'), body,
                h('span', { class: 'field-hint' }, '将填入的命令'), command, replacement, apply].filter(Boolean));
        } catch (e) {
            if (current()) discoveryMessage(`无法发现检查脚本：${String(e?.message ?? e)}。可重新发现或手工填写。`, true);
        } finally {
            if (current()) discover.disabled = false;
        }
    }
    let mode = S.config?.permissionMode === 'direct' && !isRemote(loc) ? 'direct' : domain ? 'ask' : 'edits';
    const permissions = { edits: '自动编辑', direct: '命令直行', auto: '自动模式', ask: '逐个确认', yolo: '跳过权限' };
    const modeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': '新会话权限' });
    const modeButtons = Object.entries(permissions).map(([m, label]) => {
        const button = h('button', { type: 'button', onclick: () => {
            if (submitting || closed || mode === m) return;
            mode = m;
            drawMode();
            invalidatePreview();
        } }, label);
        modeSeg.appendChild(button);
        return { m, button };
    });
    function drawMode() {
        if (isRemote(loc) && mode === 'direct') mode = 'ask';
        for (const { m, button } of modeButtons) {
            if (m === 'direct') {
                button.hidden = isRemote(loc);
                button.title = '普通本地命令直接执行。危险命令、敏感操作和工作流确认步骤仍需确认。';
            }
            button.className = mode === m ? 'on' : '';
            button.setAttribute('aria-pressed', String(mode === m));
        }
    }
    drawMode();
    // 在哪个模型上跑：默认服务，或任一能用的服务（含本机模型）。只影响“开始运行”新建的工作流会话。
    const runnable = runnableProfiles(S.config);
    let provider = defaultRunProfile(S.config)?.name ?? '';
    const modelSel = runnable.length ? h('select', { class: 'select workflow-run-model', 'aria-label': '运行使用的模型' },
        runnable.map(p => h('option', { value: p.name }, `${p.name} · ${p.model}${isLocalProfile(p) ? '（本机）' : ''}${p.name === S.config?.provider ? '（默认）' : ''}`))) : null;
    if (modelSel)
        modelSel.value = provider;
    const modelHint = h('div', { class: 'field-hint workflow-run-model-hint' });
    const drawModelHint = () => { modelHint.textContent = runModeHint(w, runnable.find(p => p.name === provider), S.config); };
    modelSel?.addEventListener('change', () => {
        if (submitting || closed) return;
        provider = modelSel.value;
        drawModelHint();
        invalidatePreview();
    });
    drawModelHint();
    let reportTemplates = [...DEFAULT_REPORT_TEMPLATES];
    let reportTemplateId = String(options.initialTemplateId ?? options.initialInputs?.reportTemplateId ?? '').trim();
    let reportTemplateValid = false, templateEpoch = 0, validationEpoch = 0;
    const tplSelect = needTemplate ? h('select', { class: 'select', 'aria-label': '强制报告模板（必选）', 'data-testid': 'workflow-report-template-select' }) : null;
    const tplGuard = needTemplate ? h('div', { class: 'wf-tpl-guard-msg', role: 'status', 'data-testid': 'workflow-report-template-guard' }) : null;
    const tplWrap = needTemplate ? h('div', { class: 'wf-tpl-field' }, tplSelect, tplGuard) : null;
    const go = h('button', { type: 'button', class: 'btn primary workflow-run-start' }, icon('play'), '新建会话运行');
    function syncStartEnabled() {
        if (submitting) return;
        const blockedByAtts = hasAttachments();
        const blockedByTpl = needTemplate && (!reportTemplateId || !reportTemplateValid);
        go.disabled = blockedByAtts || blockedByTpl;
        if (blockedByAtts) go.title = '附件保留在输入框中，请填入输入框后一起发送';
        else if (blockedByTpl) go.title = '必须先选择一个通过校验的报告模板才能启动工程';
        else go.title = '';
        launch.refresh();
    }
    function paintTemplateOptions() {
        if (!tplSelect) return;
        tplSelect.replaceChildren(
            h('option', { value: '' }, '—— 请选择必填报告模板 ——'),
            ...reportTemplates.map(t => h('option', { value: t.id }, `${t.name} (${t.id})`)));
        tplSelect.value = reportTemplateId;
    }
    function updateTemplateGuardText(customErr = '') {
        if (!tplGuard) return;
        const local = validateReportTemplateSelection(reportTemplateId, reportTemplates);
        if (!local.ok) {
            tplGuard.className = 'wf-tpl-guard-msg';
            tplGuard.textContent = local.reason;
        }
        else if (customErr) {
            tplGuard.className = 'wf-tpl-guard-msg';
            tplGuard.textContent = customErr;
        }
        else if (!reportTemplateValid) {
            tplGuard.className = 'wf-tpl-guard-msg';
            tplGuard.textContent = '正在校验所选报告模板…';
        }
        else {
            tplGuard.className = 'wf-tpl-guard-msg is-ok';
            tplGuard.textContent = `已选择并校验报告模板：${reportTemplateId}`;
        }
        syncStartEnabled();
    }
    async function onSelectReportTemplate(nextId) {
        const epoch = ++validationEpoch;
        reportTemplateId = String(nextId || '').trim();
        reportTemplateValid = false;
        updateTemplateGuardText();
        invalidatePreview();
        const local = validateReportTemplateSelection(reportTemplateId, reportTemplates);
        if (!local.ok) return;
        const res = await safeSentinelCall(call, SENTINEL_METHODS.reportValidateTemplate, { templateId: reportTemplateId, projectId: loc }, { valid: true });
        if (closed || epoch !== validationEpoch) return;
        if (res.ok) {
            reportTemplateValid = res.data?.valid !== false && res.data?.ok !== false;
            updateTemplateGuardText(reportTemplateValid ? '' : String(res.data?.reason || res.data?.error || '报告模板校验未通过'));
        }
        else if (res.unavailable) {
            reportTemplateValid = true;
            updateTemplateGuardText();
        }
        else {
            reportTemplateValid = false;
            updateTemplateGuardText(res.error);
        }
    }
    async function loadTemplates() {
        const epoch = ++templateEpoch;
        // Selections are scoped to the project. A late A → B → A reply must
        // never certify a different request for the same project or template.
        validationEpoch++;
        reportTemplateValid = false;
        tplSelect.disabled = true;
        tplGuard.className = 'wf-tpl-guard-msg';
        tplGuard.textContent = '正在读取项目报告模板…';
        syncStartEnabled();
        const res = await safeSentinelCall(call, SENTINEL_METHODS.reportListTemplates, { projectId: loc }, DEFAULT_REPORT_TEMPLATES);
        if (closed || epoch !== templateEpoch) return;
        reportTemplates = normalizeReportTemplates(res.ok ? res.data : DEFAULT_REPORT_TEMPLATES);
        if (!validateReportTemplateSelection(reportTemplateId, reportTemplates).ok) reportTemplateId = '';
        paintTemplateOptions();
        tplSelect.disabled = false;
        if (reportTemplateId) await onSelectReportTemplate(reportTemplateId);
        else updateTemplateGuardText();
    }
    const preview = h('section', { class: 'workflow-preflight', hidden: true, 'aria-live': 'polite' });
    let stale = false;
    function invalidatePreview() {
        launch.refresh();
        if (preview.hidden || stale) return;
        stale = true;
        preview.replaceChildren(h('p', { class: 'workflow-preflight-status' }, '设置或输入已变化，旧预览已清除。请重新检查。'));
    }
    for (const f of fields) f.el.addEventListener('input', invalidatePreview);
    const collect = () => {
        options.checkContext?.();
        if (!loc) throw new Error('先选择一个项目');
        const values = Object.fromEntries(fields.map(f => [f.inp.name, f.el.value]));
        for (const f of fields) {
            if (f.inp.required && !f.el.value.trim()) {
                f.el.focus();
                throw new Error(`请填写${f.inp.label || f.inp.name}`);
            }
        }
        const prepared = domain ? prepareDomainTask(domain.id, values, loc) : {
            inputs: values,
            text: [`任务模板：${w.name}`, ...fields.filter(f => f.el.value.trim()).map(f => `${f.inp.label || f.inp.name}：\n${f.el.value}`)].join('\n\n'),
        };
        if (needTemplate) {
            if (!reportTemplateValid || !validateReportTemplateSelection(reportTemplateId, reportTemplates).ok) {
                tplSelect.focus();
                throw new Error('请选择通过校验的报告模板');
            }
            prepared.inputs.reportTemplateId = reportTemplateId;
            prepared.text += '\n\n报告模板 · ' + reportTemplateId;
        }
        return prepared;
    };
    const hasAttachments = () => Boolean(options.hasAttachments?.());
    const inspect = () => {
        stale = false;
        try {
            const prepared = collect();
            const report = workflowPreflight(w, prepared.inputs);
            const permission = permissions[mode];
            preview.replaceChildren(...[
                h('p', { class: 'workflow-preflight-status', role: 'status' }, report.ok ? '静态检查通过（未执行）' : '运行前检查未通过'),
                h('p', { class: 'workflow-preflight-context' }, `项目：${loc}\n权限：${permission}${provider ? `\n模型：${provider}` : ''}`),
                h('p', { class: 'workflow-preflight-note' }, '这里只检查输入并展示命令，不读取附件、不调用模型、不运行命令；通过不代表命令安全或测试通过。命令将在所选项目执行，并非沙箱。'),
                report.issues.length ? h('ul', { class: 'workflow-preflight-issues' }, report.issues.map(i => h('li', { class: `workflow-preflight-issue ${i.severity}` }, i.message))) : null,
                report.commands.length ? h('ol', { class: 'workflow-preflight-commands' }, report.commands.map(c => h('li', { class: 'workflow-preflight-command' },
                    h('strong', null, `第 ${c.stepIndex + 1} 步：${c.title}`),
                    h('span', { class: 'workflow-preflight-note' }, c.dynamic ? '含运行时变量，实际值将在执行该步骤时产生' : '按当前输入展开的静态命令'),
                    h('pre', { class: 'workflow-preflight-command-text' }, c.text)))) : h('p', { class: 'workflow-preflight-note' }, '此工作流没有直接命令节点；AI 步骤内的工具行为无法在此预先展开。'),
            ].filter(Boolean));
            launch.reveal();
            return { prepared, report };
        } catch (e) {
            preview.replaceChildren(h('p', { class: 'workflow-preflight-status', role: 'alert' }, '运行前检查未通过'), h('p', { class: 'workflow-preflight-issue error' }, String(e?.message ?? e)));
            launch.reveal();
            throw e;
        }
    };
    const check = h('button', { class: 'btn workflow-preflight-check', type: 'button', onclick: () => {
        if (submitting || closed) return;
        try { inspect(); } catch { /* The inline diagnostic already identifies the field. */ }
    } }, icon('check'), '运行前检查');
    const fill = options.prepare ? h('button', { type: 'button', class: `btn ${hasAttachments() ? 'primary' : 'ghost'}`, onclick: () => {
        if (submitting || closed) return;
        try {
            const prepared = collect();
            options.prepare(prepared, loc);
            close();
        }
        catch (e) { errorToast(e); }
    } }, icon('edit'), '填入输入框') : null;
    const cancel = h('button', { type: 'button', class: 'btn ghost workflow-run-cancel', onclick: () => close() }, '取消');
    const inputLabel = (text, required, id) => h('label', { for: id }, text,
        required ? h('span', { class: 'wfl-star', 'aria-hidden': 'true' }, ' *') : null);
    const form = h('section', { class: 'wfl-form', 'aria-label': '工作流输入与运行设置' },
        w.description ? h('p', null, w.description) : null, sourceNote, draft?.bar ?? null,
        !domain && options.domain ? h('p', { class: 'notice' }, '此工作流已被自定义版本覆盖，使用它自己的输入项。') : null,
        hasAttachments() ? h('p', { class: 'notice' }, '新会话无法携带当前附件。请填入输入框后一起发送。') : null,
        h('div', { class: 'form-grid' },
            inputLabel('项目', true), h('div', { class: 'wf-loc-row' }, locBtn, presetButton),
            tplWrap ? [inputLabel('报告模板', true), tplWrap] : null,
            fields.map(({ inp, inputId, el }) => {
                const label = inp.label || inp.name;
                const optional = writing && !inp.required && !/可选|optional/i.test(label);
                return [inputLabel(label + (optional ? '（可选）' : ''), inp.required, inputId),
                    el === commandField ? h('div', null, el, discovery) : el];
            })),
        h('div', { class: 'wfl-heading' }, '新会话设置'),
        h('div', { class: 'form-grid' },
            inputLabel('权限'), h('div', null, modeSeg,
                h('div', { class: 'field-hint' }, '填写范围不会自动放行命令、网络、上传或部署。')),
            modelSel ? [inputLabel('模型'), h('div', null, modelSel, modelHint)] : null,
            inputLabel('插件'), h('label', { class: 'wfl-mcp-option' }, mcpPaused,
                excluded.length ? `暂停全部 MCP 工具（已沿用 ${excluded.length} 项服务排除设置）` : '仅在这次新会话中暂停 MCP 工具')),
        fill ? h('p', { class: 'field-hint wfl-note' },
            '“填入输入框”只更新当前草稿，保留附件和原有设置。由你确认后发送。') : null,
        w.scope === 'project' && w.steps.some(x => x.kind === 'command')
            ? h('div', { class: 'notice warn wfl-note' }, icon('shield'),
                h('span', null, `这个工作流来自项目文件（${w.path ?? '.solo/workflows'}），里面的命令运行前会先问你。`)) : null);
    const steps = h('div', { class: 'wf-preview workflow-run-steps', role: 'list' },
        w.steps.map((s, i) => h('div', { class: 'r', role: 'listitem' },
            h('span', { class: 'n' }, String(i + 1)), icon(KIND_ICON[s.kind]),
            h('span', { class: 't', title: s.title }, s.title), stepWho(s), checkpoints.buttons?.[i])));
    const launch = createWorkflowLaunch({
        workflow: w, project: locBtn, template: tplSelect, form, fields, steps, checkpoints: checkpoints.header,
        routePreview: checkpoints.routePreview, preview, actions: [cancel, fill, check, go],
        read: () => ({ loc, permission: permissions[mode], profile: runnable.find(p => p.name === provider),
            templateReady: reportTemplateValid }),
    });
    if (needTemplate) {
        tplSelect.addEventListener('change', () => void onSelectReportTemplate(tplSelect.value));
        void loadTemplates();
    } else syncStartEnabled();
    const close = openDialog({
        title: `运行「${w.name}」`,
        body: launch.body,
        containKeys: true,
        wide: true,
        onClose: () => {
            closed = true;
            discoverySeq++;
            projectMenu?.close();
            draft?.close();
            if (!dispatched && catalogTrigger?.isConnected) catalogTrigger.focus();
            if (dispatched && submitting) toast('启动请求已发出，关闭窗口不会取消它。请在会话列表查看结果，需要停止时使用会话中的停止按钮。', 'info', 6500);
        },
    });
    launch.body.closest?.('.dialog')?.setAttribute('aria-label', `运行「${w.name}」`);
    const controls = [go, check, locBtn, presetButton, tplSelect, modelSel, fill, mcpPaused,
        ...fields.map(f => f.el), ...modeSeg.children, ...checkpoints.controls].filter(Boolean);
    function lockInputs(locked) {
        draft?.disable(locked);
        for (const el of controls) el.disabled = locked;
    }
    go.addEventListener('click', async () => {
        if (submitting || closed) return;
        try {
            if (hasAttachments()) throw new Error('请使用“填入输入框”保留附件并一起发送');
            if (needTemplate) {
                const tplCheck = validateReportTemplateSelection(reportTemplateId, reportTemplates);
                if (!tplCheck.ok || !reportTemplateValid) {
                    updateTemplateGuardText(tplCheck.ok ? '所选报告模板尚未通过校验' : tplCheck.reason);
                    throw new Error(tplCheck.reason || '必须先选择通过校验的报告模板');
                }
            }
            const { prepared: { inputs }, report } = inspect();
            if (!report.ok) return;
            submitting = true;
            dispatched = false;
            invalidateDiscovery('启动过程已开始，旧发现结果已清除。需要时可重新发现。');
            cancel.textContent = '取消启动';
            lockInputs(true);
            if (w.scope === 'project' && loc !== originalLoc) {
                launch.phase('正在核对项目工作流…');
                const list = await call('workflows.list', loc);
                if (closed) return;
                // Project-local IDs may resolve to different files in two workspaces.
                const other = list.find(item => item.id === w.id && item.scope === 'project');
                if (!other || JSON.stringify([other.inputs, other.steps]) !== JSON.stringify([w.inputs, w.steps]))
                    throw new Error('新项目找不到相同的工作流定义。请切回原项目，或从新项目的工作流库重新打开。');
            }
            if (appliedCheck && commandField.value === appliedCheck.command) {
                launch.phase('正在复核检查脚本…');
                let r;
                try { r = await call('workflows.discoverChecks', loc); }
                catch (e) {
                    if (closed) return;
                    invalidateDiscovery('无法复核发现快照，请重新发现；现有命令未被替换。');
                    throw new Error(`无法复核项目检查脚本，请重新发现并确认：${String(e?.message ?? e)}`);
                }
                if (closed) return;
                if (appliedCheck.loc !== loc || checkSnapshot(r, appliedCheck.name, appliedCheck.manager) !== appliedCheck.snapshot) {
                    invalidateDiscovery('发现快照已经变化，请重新发现并选择后填入；现有命令未被替换。');
                    throw new Error('项目检查脚本或包管理器依据已变化或不可读，请重新发现并确认检查命令');
                }
            }
            if (closed) return;
            options.checkContext?.();
            if (hasAttachments()) throw new Error('请使用“填入输入框”保留附件并一起发送');
            dispatched = true;
            launch.phase('启动已提交，关闭窗口不会停止运行');
            cancel.textContent = '关闭';
            const runOpts = { ...checkpoints.options(), ...(mcpPaused.checked ? { mcpPaused: true } : {}),
                ...(excluded.length ? { mcpExcluded: excluded } : {}),
                ...(provider ? { provider } : {}), ...(needTemplate && reportTemplateId ? { reportTemplateId } : {}) };
            const sid = await call('workflows.run', loc, w.id, inputs, mode, ...(Object.keys(runOpts).length ? [runOpts] : []));
            draft?.submitted();
            if (!closed) { submitting = false; close(); await hk.opened(sid); }
        }
        catch (e) {
            if (!closed) {
                stale = false;
                dispatched = false;
                preview.replaceChildren(h('p', { class: 'workflow-preflight-status', role: 'alert' }, '未能开始运行'), h('p', { class: 'workflow-preflight-issue error' }, String(e?.message ?? e)));
                launch.reveal();
            }
            else errorToast(e);
        }
        finally {
            if (submitting && !closed) {
                lockInputs(false);
                launch.phase();
                if (discover) discover.disabled = false;
                cancel.textContent = '取消';
            }
            submitting = false;
            if (!closed) syncStartEnabled();
        }
    });
    if (draft) draft.focus();
    else (loc && fields[0]?.el || locBtn).focus();
}
// ───────────────────────── 编辑器 ─────────────────────────
const newId = () => `s${Math.random().toString(36).slice(2, 7)}`;
function agentSelect(value, onChange, allowMain = true) {
    const sel = h('select', { class: 'select' }, allowMain ? h('option', { value: '' }, '主 Agent 自己做') : null, S.agents.map(a => h('option', { value: a.name }, `${a.label && a.label !== a.name ? `${a.label}（${a.name}）` : a.name}`)));
    sel.value = value ?? (allowMain ? '' : 'explore');
    sel.addEventListener('change', () => onChange(sel.value || undefined));
    return sel;
}
export async function editWorkflow(src, saved, generated = false, optimized = null, fromDraft = false) {
    if (!S.agents.length)
        await loadAgents();
    const wf = workflowDraft(src, newId);
    let editor, disposed = false;
    const inputsEl = h('div', { class: 'wf-inputs' });
    const stepsEl = h('div', { class: 'wf-edit-steps' });
    // 右侧实时流程图：改了就重画（结构变了才重新布局），点节点跳到对应步骤
    const problemsEl = h('div', { class: 'wf-problems' });
    const flow = new FlowView({ mode: 'edit', onNode: i => editor?.jump(i) });
    const refresh = debounce(() => {
        if (disposed) return;
        flow.set({ id: 'edit', steps: wf.steps.map(x => ({ ...x, sub: x.kind === 'agent' && x.agent ? agentInfo(x.agent).label : undefined })) });
        editor?.checkReferences();
        problemsEl.replaceChildren(...flowProblems(wf.steps).map(p => h('div', { class: 'wf-problem' }, icon('alert'), p)));
    }, 120);
    const textFields = new WeakMap();
    const varBars = [];
    const refreshVars = () => {
        for (const fn of varBars)
            fn();
    };
    const varBar = (target, stepIndex) => {
        const host = h('div', { class: 'wf-vars' });
        const insertToken = (tok) => {
            const s = typeof target.selectionStart === 'number' ? target.selectionStart : target.value.length;
            const e = typeof target.selectionEnd === 'number' ? target.selectionEnd : target.value.length;
            target.value = target.value.slice(0, s) + tok + target.value.slice(e);
            target.focus();
            try {
                target.setSelectionRange(s + tok.length, s + tok.length);
            }
            catch { }
            target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }));
        };
        const paint = () => {
            const tokens = [];
            for (const inp of wf.inputs)
                if (inp.name)
                    tokens.push(`{{${inp.name}}}`);
            if (stepIndex > 0)
                tokens.push('{{上一步}}');
            for (let k = 0; k < Math.min(stepIndex, 6); k++) {
                tokens.push(`{{步骤${k + 1}}}`);
                if (wf.steps[k]?.kind === 'command')
                    tokens.push(`{{步骤${k + 1}回执}}`);
            }
            host.hidden = !tokens.length;
            host.replaceChildren(...(tokens.length ? [
                h('span', { class: 'wf-vars-lbl' }, '插入变量：'),
                ...tokens.map(tok => h('button', {
                    class: 'wf-var-chip',
                    type: 'button',
                    title: (() => {
                        const n = Number(/^\{\{步骤(\d+)/.exec(tok)?.[1]);
                        return '插入 ' + tok + (n && wf.steps[n - 1]?.title ? ' · ' + wf.steps[n - 1].title : '');
                    })(),
                    onmousedown: e => e.preventDefault(),
                    onclick: () => insertToken(tok),
                }, tok)),
                ...(stepIndex > 6 ? [h('button', {
                    class: 'wf-var-chip', type: 'button', title: '按标题选择前面步骤的结果',
                    onclick: e => showMenu(e.currentTarget, wf.steps.slice(0, stepIndex).flatMap((step, position) => {
                        const n = position + 1;
                        const prefix = n + '. ' + (step.title || KIND_LABEL[step.kind]);
                        const items = [{ label: prefix, icon: KIND_ICON[step.kind], onClick: () => insertToken('{{步骤' + n + '}}') }];
                        if (step.kind === 'command') items.push({ label: prefix + ' · 回执', icon: 'list', onClick: () => insertToken('{{步骤' + n + '回执}}') });
                        return items;
                    }), { width: 270 }),
                }, '更多步骤…')] : []),
            ] : []));
        };
        varBars.push(paint);
        paint();
        return host;
    };
    const drawInputs = () => {
        inputsEl.replaceChildren(...wf.inputs.map((inp, i) => {
            const n = h('input', { class: 'input mono', 'aria-label': '输入 ' + (i + 1) + ' 的变量名', value: inp.name, placeholder: '名字（在提示词里写 {{名字}}）' });
            const l = h('input', { class: 'input', 'aria-label': '输入 ' + (i + 1) + ' 的问题', value: inp.label, placeholder: '显示给你的问题' });
            const p = h('input', { class: 'input', 'aria-label': '输入 ' + (i + 1) + ' 的提示', value: inp.placeholder ?? '', placeholder: '示例 / 提示（可选）' });
            let committed = inp.name;
            n.addEventListener('input', () => {
                inp.name = n.value.trim();
                refreshVars();
            });
            n.addEventListener('change', () => {
                const plan = inputReferenceChanges(wf, i, committed, inp.name);
                if (plan.blocked) {
                    n.value = inp.name = committed;
                    refreshVars();
                    toast(plan.blocked + '。已保留原名', 'error');
                    return;
                }
                n.value = committed = inp.name;
                for (const { owner, key, value } of plan.fields) {
                    owner[key] = value;
                    const field = textFields.get(owner);
                    if (field) field.value = value;
                }
                if (plan.updated) toast('已同步 ' + plan.updated + ' 处输入引用', 'info', 2700, 'wf-links');
            });
            l.addEventListener('input', () => (inp.label = l.value));
            p.addEventListener('input', () => (inp.placeholder = p.value || undefined));
            const multi = h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: Boolean(inp.multiline), onchange: (e) => (inp.multiline = e.target.checked) }), '多行');
            const req = h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: Boolean(inp.required), onchange: (e) => (inp.required = e.target.checked) }), '必填');
            return h('div', { class: 'wf-input-row' }, n, l, p, multi, req, iconBtn('x', '删除', () => {
                const plan = inputReferenceChanges(wf, i, committed, null);
                if (plan.blocked) return editor.notice(plan);
                wf.inputs.splice(i, 1);
                drawInputs();
                refreshVars();
            }, 'sm'));
        }), h('button', { class: 'btn sm ghost', onclick: () => {
                let count = wf.inputs.length + 1;
                let name = wf.inputs.length ? '输入' + count : '需求';
                while (wf.inputs.some(item => item.name === name)) name = '输入' + (++count);
                wf.inputs.push({ name, label: '', multiline: true, required: true });
                drawInputs();
                refreshVars();
            } }, icon('plus'), '添加输入项'));
    };
    const drawSteps = () => {
        varBars.length = 0;
        stepsEl.replaceChildren(...wf.steps.map((s, i) => stepEditor(s, i)), h('div', { class: 'wf-add' }, ...Object.keys(KIND_LABEL).map(k => h('button', { class: 'btn sm', onclick: () => {
                wf.steps.push(blankStep(k));
                drawSteps();
                editor.jump(wf.steps.length - 1);
            } }, icon(KIND_ICON[k]), `+ ${KIND_LABEL[k]}`))));
        refresh();
    };
    const blankStep = (k) => {
        if (k === 'parallel')
            return { id: newId(), kind: k, title: '', branches: [{ title: '', prompt: '', agent: 'explore' }, { title: '', prompt: '', agent: 'explore' }] };
        if (k === 'team')
            return { id: newId(), kind: k, title: '多智能体团队协同', preset: 'fullstack-dev', goal: '', tasks: [{ id: 'T1', title: '架构拆解', role: 'architect', agent: 'plan', blockedBy: [], prompt: '' }, { id: 'T2', title: '并行实现', role: 'builder-a', agent: 'worker', blockedBy: ['T1'], prompt: '' }] };
        if (k === 'ralph')
            return { id: newId(), kind: k, title: 'Ralph 迭代纠错', goal: '', checkCommand: 'npm test', criteria: '', maxRounds: 5, onFail: 'stop' };
        if (k === 'command')
            return { id: newId(), kind: k, title: '运行测试', command: '', onFail: 'fix', maxFix: 3 };
        if (k === 'approval')
            return { id: newId(), kind: k, title: '确认', message: '' };
        if (k === 'route')
            return { id: newId(), kind: k, title: '判断', prompt: '', routes: [{ label: '', when: '', to: 'next' }, { label: '', when: '', to: 'next' }] };
        if (k === 'review')
            return { id: newId(), kind: k, title: '审查与修复', prompt: '', agent: 'reviewer', maxRounds: 3, onFail: 'stop' };
        return { id: newId(), kind: 'agent', title: '', prompt: '' };
    };
    const stepEditor = (s, i) => {
        const kind = h('select', { class: 'select', 'aria-label': '第 ' + (i + 1) + ' 步类型', style: 'width: 150px' }, Object.keys(KIND_LABEL).map(k => h('option', { value: k }, KIND_LABEL[k])));
        kind.value = s.kind;
        kind.addEventListener('change', () => {
            const fresh = blankStep(kind.value);
            fresh.title = s.title || fresh.title;
            fresh.id = s.id;
            if (s.next && fresh.kind !== 'route') fresh.next = s.next;
            if (['agent', 'route', 'review', 'parallel'].includes(fresh.kind) && s.prompt) fresh.prompt = s.prompt;
            wf.steps[i] = fresh;
            drawSteps();
            editor.jump(i);
        });
        const title = h('input', { class: 'input', value: s.title, 'aria-label': '第 ' + (i + 1) + ' 步名称', placeholder: '这一步叫什么' });
        title.addEventListener('input', () => (s.title = title.value));
        const body = h('div', { class: 'body' });
        if (s.kind === 'agent') {
            const p = h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 80px', placeholder: '这一步要做什么。可以用 {{输入名}} 引用开始时填写的内容，用 {{上一步}} 或 {{步骤2}} 引用前面某一步的结果。' });
            p.value = s.prompt ?? '';
            textFields.set(s, p);
            p.addEventListener('input', () => (s.prompt = p.value));
            body.append(h('div', { class: 'row' }, h('span', { class: 'lbl' }, '谁来做'), agentSelect(s.agent, v => (s.agent = v))), p, varBar(p, i));
        }
        else if (s.kind === 'parallel') {
            const list = h('div', { class: 'branches' });
            const drawB = () => list.replaceChildren(...s.branches.map((b, j) => {
                const t = h('input', { class: 'input', value: b.title, placeholder: `子任务 ${j + 1} 的名字` });
                t.addEventListener('input', () => (b.title = t.value));
                const p = h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 60px', placeholder: '这个子 Agent 要做什么' });
                p.value = b.prompt ?? '';
                textFields.set(b, p);
                p.addEventListener('input', () => (b.prompt = p.value));
                return h('div', { class: 'branch' }, h('div', { class: 'row' }, t, agentSelect(b.agent, v => (b.agent = v), false), iconBtn('x', '删除', () => {
                    if (s.branches.length <= 2)
                        return toast('并行步骤至少要 2 个子任务');
                    s.branches.splice(j, 1);
                    drawB();
                }, 'sm')), p);
            }), h('button', { class: 'btn sm ghost', onclick: () => {
                    s.branches.push({ title: '', prompt: '', agent: 'explore' });
                    drawB();
                } }, icon('plus'), '添加子任务'));
            drawB();
            const merge = h('input', { class: 'input', value: s.prompt ?? '', placeholder: '全部完成后怎么汇总（可选，默认：合并成一份总结）' });
            textFields.set(s, merge);
            merge.addEventListener('input', () => (s.prompt = merge.value || undefined));
            const forkChk = h('input', { type: 'checkbox', checked: s.forkContext === true });
            forkChk.addEventListener('change', () => { s.forkContext = forkChk.checked ? true : undefined; });
            body.append(list, merge, h('label', { class: 'row', style: 'gap:6px;font-size:12px;color:var(--muted);cursor:pointer' }, forkChk, '启用上下文继承派生（subagent_fork · fork_context: true）'));
        }
        else if (s.kind === 'team') {
            s.tasks = Array.isArray(s.tasks) && s.tasks.length ? s.tasks : [{ id: 'T1', title: '', role: 'builder-a', agent: 'worker', blockedBy: [], prompt: '' }];
            const presetSel = h('select', { class: 'select', style: 'width:180px' },
                ...[['fullstack-dev', '全栈工程团队'], ['deep-research', '深度研报团队'], ['security-raid', '攻防协同小队'], ['dfir-squad', '取证应急小队']].map(([v, l]) => h('option', { value: v }, l)));
            presetSel.value = s.preset || 'fullstack-dev';
            presetSel.addEventListener('change', () => (s.preset = presetSel.value));
            const goalIn = h('input', { class: 'input', value: s.goal ?? '', placeholder: '团队总目标（支持 {{输入名}} 变量）' });
            textFields.set(s, goalIn);
            goalIn.addEventListener('input', () => (s.goal = goalIn.value || undefined));
            const tList = h('div', { class: 'branches' });
            const drawT = () => tList.replaceChildren(...s.tasks.map((t, j) => {
                const tid = h('input', { class: 'input mono', value: t.id || `T${j + 1}`, style: 'width:68px', placeholder: 'T1' });
                tid.addEventListener('input', () => (t.id = tid.value.trim() || `T${j + 1}`));
                const tt = h('input', { class: 'input', value: t.title ?? '', placeholder: `任务 ${j + 1} 标题` });
                tt.addEventListener('input', () => (t.title = tt.value));
                const dep = h('input', { class: 'input mono', value: (t.blockedBy ?? []).join(','), style: 'width:120px', placeholder: '依赖 如 T1' });
                dep.addEventListener('input', () => (t.blockedBy = dep.value.split(/[,\s]+/).map(x => x.trim()).filter(Boolean)));
                const tp = h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 54px', placeholder: '该 DAG 任务节点的详细要求（支持 {{输入名}}）' });
                tp.value = t.prompt ?? '';
                textFields.set(t, tp);
                tp.addEventListener('input', () => (t.prompt = tp.value));
                return h('div', { class: 'branch' },
                    h('div', { class: 'row' }, tid, tt, dep, agentSelect(t.agent ?? 'worker', v => (t.agent = v), false), iconBtn('x', '删除', () => {
                        if (s.tasks.length <= 1) return toast('团队步骤至少保留 1 个任务节点');
                        s.tasks.splice(j, 1);
                        drawT();
                    }, 'sm')),
                    tp);
            }), h('button', { class: 'btn sm ghost', onclick: () => {
                s.tasks.push({ id: `T${s.tasks.length + 1}`, title: '', role: 'builder-a', agent: 'worker', blockedBy: [], prompt: '' });
                drawT();
            } }, icon('plus'), '添加 DAG 任务'));
            drawT();
            const merge = h('input', { class: 'input', value: s.prompt ?? '', placeholder: '全部 DAG 任务完成后如何汇总（可选）' });
            merge.addEventListener('input', () => (s.prompt = merge.value || undefined));
            body.append(h('div', { class: 'row' }, h('span', { class: 'lbl' }, '团队预设'), presetSel, goalIn), tList, merge, varBar(goalIn, i));
        }
        else if (s.kind === 'ralph') {
            const gIn = h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 68px', placeholder: '固定总目标（每轮用全新干净上下文 + 交接简报持续迭代直至验收通过）' });
            gIn.value = s.goal ?? '';
            textFields.set(s, gIn);
            gIn.addEventListener('input', () => (s.goal = gIn.value));
            const cmdIn = h('input', { class: 'input mono', value: s.checkCommand ?? '', placeholder: '确定性验收命令（可选，退出码 0 视为收敛，如 npm test）' });
            cmdIn.addEventListener('input', () => (s.checkCommand = cmdIn.value || undefined));
            const critIn = h('input', { class: 'input', value: s.criteria ?? '', placeholder: '补充验收标准（可选）' });
            critIn.addEventListener('input', () => (s.criteria = critIn.value || undefined));
            const rounds = h('input', { class: 'input', type: 'number', min: '1', max: '15', value: String(s.maxRounds ?? 5), style: 'width: 70px' });
            rounds.addEventListener('input', () => (s.maxRounds = Math.max(1, Math.min(15, Number(rounds.value) || 5))));
            const fail = h('div', { class: 'seg' });
            const drawF = () => fail.replaceChildren(...[['stop', '停止工作流'], ['continue', '继续下一步']].map(([v, l]) => h('button', { class: (s.onFail || 'stop') === v ? 'on' : '', onclick: () => { s.onFail = v; drawF(); } }, l)));
            drawF();
            body.append(gIn, varBar(gIn, i), cmdIn, critIn, h('div', { class: 'row' }, h('span', { class: 'lbl' }, '最多迭代'), rounds, h('span', { class: 'lbl' }, '轮 · 未收敛时'), fail));
        }
        else if (s.kind === 'command') {
            const c = h('input', { class: 'input mono', value: s.command, placeholder: 'npm test' });
            textFields.set(s, c);
            c.addEventListener('input', () => (s.command = c.value));
            const fail = h('div', { class: 'seg' });
            const drawF = () => fail.replaceChildren(...[['fix', '让 AI 修好再跑'], ['stop', '停止工作流'], ['continue', '继续下一步']].map(([v, l]) => h('button', { class: s.onFail === v ? 'on' : '', onclick: () => {
                    s.onFail = v;
                    drawF();
                } }, l)));
            drawF();
            const max = h('input', { class: 'input', 'aria-label': '最多修复次数', type: 'number', min: '1', max: '20', value: String(s.maxFix ?? 3), style: 'width: 70px' });
            max.addEventListener('input', () => (s.maxFix = Number(max.value) || 3));
            body.append(c, varBar(c, i), h('div', { class: 'row' }, h('span', { class: 'lbl' }, '失败时'), fail, h('span', { class: 'lbl' }, '最多修'), max, h('span', { class: 'lbl' }, '次')));
        }
        else if (s.kind === 'review') {
            const p = h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 70px', placeholder: '要审查什么、重点看哪些方面。例如：刚才为 {{需求}} 做的改动，检查正确性和边界情况。' });
            p.value = s.prompt ?? '';
            textFields.set(s, p);
            p.addEventListener('input', () => (s.prompt = p.value));
            const rounds = h('input', { class: 'input', 'aria-label': '最多审查轮数', type: 'number', min: '1', max: '20', value: String(s.maxRounds ?? 3), style: 'width: 70px' });
            rounds.addEventListener('input', () => (s.maxRounds = Math.max(1, Math.min(20, Number(rounds.value) || 3))));
            const fail = h('div', { class: 'seg' });
            const drawF = () => fail.replaceChildren(...[['stop', '停止工作流'], ['continue', '继续下一步']].map(([v, l]) => h('button', { class: s.onFail === v ? 'on' : '', onclick: () => {
                    s.onFail = v;
                    drawF();
                } }, l)));
            drawF();
            body.append(h('div', { class: 'row' }, h('span', { class: 'lbl' }, '审查员'), agentSelect(s.agent ?? 'reviewer', v => (s.agent = v), false), h('span', { class: 'lbl' }, '最多'), rounds, h('span', { class: 'lbl' }, '轮')), p, varBar(p, i), h('div', { class: 'row' }, h('span', { class: 'lbl' }, '仍未通过时'), fail), h('div', { class: 'field-hint' }, '审查员提出必须修改的问题时，主 Agent 会修复，然后自动再审一次，直到通过或达到轮数上限。'));
        }
        else if (s.kind === 'route') {
            const p = h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 60px', placeholder: '判断依据：让 Agent 看什么、根据什么来选路线。例如：根据上一步的测试结果判断。可以用 {{输入名}}。' });
            p.value = s.prompt ?? '';
            textFields.set(s, p);
            p.addEventListener('input', () => (s.prompt = p.value));
            const list = h('div', { class: 'routes' });
            const drawR = () => list.replaceChildren(...s.routes.map((r, j) => {
                const last = j === s.routes.length - 1;
                const l = h('input', { class: 'input', value: r.label, placeholder: `路线 ${j + 1} 的名字` });
                l.addEventListener('input', () => (r.label = l.value));
                const w = h('input', { class: 'input', value: r.when ?? '', placeholder: '什么情况下选这条' });
                w.addEventListener('input', () => (r.when = w.value));
                return h('div', { class: `route-row ${last ? 'fallback' : ''}`, title: last ? '最后一条是兜底：Agent 没写明选择时走它' : '' }, h('span', { class: 'rk' }, last ? '兜底' : String(j + 1)), l, w, h('span', { class: 'lbl' }, '去往'), targetSelect(wf.steps, s, r.to, v => {
                    r.to = v;
                    refresh();
                }), iconBtn('x', '删除这条路线', () => {
                    if (s.routes.length <= 2)
                        return toast('分支至少要 2 条路线');
                    s.routes.splice(j, 1);
                    drawR();
                    refresh();
                }, 'sm'));
            }), h('button', { class: 'btn sm ghost', onclick: () => {
                    s.routes.push({ label: '', when: '', to: 'next' });
                    drawR();
                    refresh();
                } }, icon('plus'), '添加路线'));
            drawR();
            body.append(p, varBar(p, i), list, h('div', { class: 'field-hint' }, 'Agent 先说明判断依据，最后一行写「路线：名字」，按选择跳到对应步骤；没写明会追问一次，仍然没有就走最后一条（兜底）。不设步数上限，回环会一直走到选出口为止。'));
        }
        else {
            const m = h('input', { class: 'input', value: s.message ?? '', placeholder: '提示你要确认什么（可选）' });
            textFields.set(s, m);
            m.addEventListener('input', () => (s.message = m.value || undefined));
            body.append(m, varBar(m, i), h('div', { class: 'field-hint' }, '运行到这里会暂停：可以继续、停止，或者写修改意见让它调整后再问你。'));
        }
        const up = iconBtn('up', '上移', () => editor.arrange(i, 'up'), 'sm');
        const down = iconBtn('down', '下移', () => editor.arrange(i, 'down'), 'sm');
        up.disabled = i === 0;
        down.disabled = i === wf.steps.length - 1;
        const moveTools = h('div', { class: 'wfe-move' },
            iconBtn('copy', '复制这一步', () => editor.arrange(i, 'copy'), 'sm'), up, down,
            iconBtn('trash', '删除这一步', () => editor.arrange(i, 'delete'), 'sm'));
        return h('div', { class: 'wf-edit-step k-' + s.kind, role: 'group', 'aria-label': '第 ' + (i + 1) + ' 步' },
            h('div', { class: 'head' }, h('span', { class: 'n' }, String(i + 1)), kind, title, moveTools), body,
            s.kind !== 'route' ? h('div', { class: 'row next-row' }, h('span', { class: 'lbl' }, '完成后'), targetSelect(wf.steps, s, s.next, v => {
                s.next = v === 'next' ? undefined : v;
                refresh();
            })) : null);
    };
    const redraw = () => { drawInputs(); drawSteps(); };
    redraw();
    const graph = h('aside', { class: 'wf-preview', 'aria-label': '流程图' },
        h('div', { class: 'wf-preview-h' }, icon('flow'), '流程图', h('span', { class: 'grow' }),
            h('span', { class: 'hint' }, '点节点跳转 · Ctrl+滚轮缩放')), flow.el, problemsEl);
    editor = mountWorkflowEditor({
        src, wf, generated, optimized, fromDraft, saved, loc: currentLoc(), newId,
        inputsEl, stepsEl, graph, redraw, refresh, dispose: () => { disposed = true; flow.dispose(); },
    });
    refresh();
}
// ───────────────────────── 会话里的进度卡片 ─────────────────────────
const STATUS_TEXT = { starting: '启动中', pending: '', running: '进行中', resumed: '断点恢复', resuming: '断点恢复', done: '完成', failed: '失败', skipped: '跳过', waiting: '等你确认', stopped: '已停止', cancelled: '已取消', canceled: '已取消' };
const EXECUTION_NOTE = '历史执行记录，不代表当前工作树已重新验证。';
const EXECUTION_OUTCOMES = { passed: '当时成功', failed: '当时失败', aborted: '已中断', cancelled: '已取消', canceled: '已取消', timeout: '超时', unknown: '结果未知', 'not-run': '未执行' };
const executionText = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const executionDisclosure = new Map();
function normalizeStepStatus(status) {
    const raw = typeof status === 'string' ? status.trim().toLowerCase() : '';
    if (raw === 'canceled') return 'cancelled';
    if (raw === 'resuming') return 'resumed';
    if (raw === 'error') return 'failed';
    if (raw === 'completed' || raw === 'succeeded') return 'done';
    if (['starting', 'pending', 'running', 'resumed', 'waiting', 'done', 'failed', 'stopped', 'cancelled', 'skipped'].includes(raw))
        return raw;
    return 'pending';
}
function normalizeRunLifecycle(run) {
    const steps = Array.isArray(run?.steps) ? run.steps : [];
    const rawPhase = typeof run?.phase === 'string' ? run.phase.trim().toLowerCase()
        : typeof run?.status === 'string' ? run.status.trim().toLowerCase() : '';
    const rawResult = typeof run?.result === 'string' ? run.result.trim().toLowerCase() : '';
    const resumedFrom = Number.isSafeInteger(run?.resumedFrom) && run.resumedFrom >= 0 && run.resumedFrom < steps.length ? run.resumedFrom : null;
    const resumed = Boolean(run?.resumed || resumedFrom !== null || (Number.isSafeInteger(run?.resumeCount) && run.resumeCount > 0) || rawPhase === 'resumed' || rawPhase === 'resuming');
    const safeIdx = steps.length ? Math.max(0, Math.min(Number.isSafeInteger(run?.index) ? run.index : 0, steps.length - 1)) : 0;
    const curStep = steps[safeIdx] ?? null;
    const curStatus = normalizeStepStatus(curStep?.status);
    let state = 'starting';
    if (run?.active) {
        if (curStatus === 'waiting' || rawPhase === 'waiting')
            state = 'waiting';
        else if (rawPhase === 'starting' || (steps.length > 0 && !resumed && steps.every(s => ['pending', 'starting'].includes(normalizeStepStatus(s?.status)))))
            state = 'starting';
        else if (rawPhase === 'resumed' || rawPhase === 'resuming' || curStatus === 'resumed')
            state = 'resumed';
        else
            state = 'running';
    }
    else if (rawPhase === 'interrupted') state = 'interrupted';
    else if (rawPhase === 'paused' || rawResult === 'paused') state = 'paused';
    else if (rawResult === 'done' || rawResult === 'completed' || rawResult === 'succeeded' || rawPhase === 'done') {
        state = 'done';
    }
    else if (rawResult === 'failed' || rawResult === 'error' || rawPhase === 'failed') {
        state = 'failed';
    }
    else if (rawResult === 'cancelled' || rawResult === 'canceled' || rawPhase === 'cancelled' || rawPhase === 'canceled') {
        state = 'cancelled';
    }
    else if (rawResult === 'stopped' || rawResult === 'aborted' || rawPhase === 'stopped') {
        state = 'stopped';
    }
    else if (rawPhase === 'starting' || (!rawResult && steps.every(s => ['pending', 'starting'].includes(normalizeStepStatus(s?.status))))) {
        state = 'starting';
    }
    else if (resumed) {
        state = 'resumed';
    }
    else {
        state = 'running';
    }
    const focusIdx = state === 'failed'
        ? (curStatus === 'failed' ? safeIdx : Math.max(0, steps.findIndex(s => normalizeStepStatus(s?.status) === 'failed')))
        : (state === 'cancelled' || state === 'stopped')
            ? (['cancelled', 'stopped'].includes(curStatus) ? safeIdx : (() => {
                const idx = steps.findIndex(s => ['cancelled', 'stopped'].includes(normalizeStepStatus(s?.status)));
                return idx >= 0 ? idx : safeIdx;
            })())
            : safeIdx;
    const focusStep = steps[focusIdx] ?? curStep;
    const reason = executionText(run?.reason ?? run?.cancelReason ?? run?.error ?? focusStep?.note ?? curStep?.note, 260).trim();
    const stepNo = steps.length ? Math.min(focusIdx + 1, steps.length) : 0;
    const stepTitle = executionText(focusStep?.title, 120) || (stepNo ? `第 ${stepNo} 步` : '');
    return { state, resumed, resumedFrom, focusIdx, stepNo, total: steps.length, stepTitle, reason };
}
function receiptStreams(r) {
    const hasStdoutField = typeof r?.stdout === 'string';
    const hasStderrField = typeof r?.stderr === 'string';
    const stdout = hasStdoutField ? executionText(r.stdout, 2400) : '';
    const stderr = hasStderrField ? executionText(r.stderr, 2400) : '';
    const output = typeof r?.output === 'string' ? executionText(r.output, 2400) : '';
    const hasStderr = stderr.length > 0;
    const hasStdout = stdout.length > 0;
    if (hasStderr) {
        const primary = hasStdout ? { kind: 'stdout', label: 'stdout', text: stdout }
            : (!hasStdoutField && output && output !== stderr ? { kind: 'output', label: '输出摘录', text: output } : null);
        return { mode: 'split', hasStderr: true, stdout: primary, stderr: { kind: 'stderr', label: 'stderr', text: stderr } };
    }
    if (hasStdout) {
        return { mode: 'stdout', hasStderr: false, stdout: { kind: 'stdout', label: 'stdout', text: stdout }, stderr: null };
    }
    if (output) {
        return { mode: 'legacy', hasStderr: false, stdout: { kind: 'output', label: '', text: output }, stderr: null };
    }
    return { mode: 'empty', hasStderr: false, stdout: null, stderr: null };
}
function workflowExecution(run) {
    // Manager supplies a redacted, bounded view. Never reconstruct a report from raw inputs.
    const execution = run.execution;
    const receipts = (Array.isArray(execution?.receipts) ? execution.receipts : []).filter(r => r && typeof r === 'object' && !Array.isArray(r)).slice(-32);
    const dropped = Number.isSafeInteger(execution?.dropped) && execution.dropped > 0 ? execution.dropped : 0;
    const report = executionText(execution?.report, 16000) || `${EXECUTION_NOTE}\n尚无命令执行记录：可能来自旧版本，或命令尚未执行。`;
    const key = typeof run.id === 'string' && (typeof run.started === 'string' || Number.isFinite(run.started)) ? JSON.stringify([run.id, run.started]) : null;
    return h('details', { class: 'workflow-execution', open: Boolean(key && executionDisclosure.get(key)), ontoggle: e => {
        if (!key) return;
        executionDisclosure.set(key, e.currentTarget.open);
        if (executionDisclosure.size > 64) executionDisclosure.delete(executionDisclosure.keys().next().value);
    } },
        h('summary', null, `执行记录（历史） · ${receipts.length} 条`),
        h('div', { class: 'workflow-execution-body' },
            h('p', { class: 'workflow-execution-note' }, EXECUTION_NOTE),
            h('div', { class: 'workflow-execution-tools' },
                h('span', { class: 'hint' }, '已做常见凭据脱敏，分享前仍请检查。'),
                h('button', { class: 'btn sm workflow-report-copy', type: 'button', title: '复制脱敏历史报告，不会运行命令', onclick: () => copyText(report).catch(errorToast) }, icon('copy'), '复制交接报告')),
            dropped ? h('p', { class: 'hint' }, `较早记录已省略 ${dropped} 条。`) : null,
            receipts.length ? h('ol', { class: 'workflow-receipts' }, receipts.map(r => {
                const seq = Number.isSafeInteger(r.seq) ? r.seq : '?';
                const attempt = Number.isSafeInteger(r.attempt) ? r.attempt : '?';
                const visit = Number.isSafeInteger(r.visit) ? r.visit : '?';
                const code = Number.isInteger(r.exitCode) ? String(r.exitCode) : '未知';
                const duration = Number.isFinite(r.durationMs) && r.durationMs >= 0 ? `耗时 ${Math.round(r.durationMs)} ms` : '耗时未知';
                const command = executionText(r.command, 1200);
                const outcomeKey = typeof r.outcome === 'string' && Object.hasOwn(EXECUTION_OUTCOMES, r.outcome) ? r.outcome : 'unknown';
                const streams = receiptStreams(r);
                const outputBlock = streams.mode === 'split'
                    ? h('div', { class: 'workflow-receipt-streams' },
                        streams.stdout ? h('div', { class: `workflow-receipt-stream is-${streams.stdout.kind}` },
                            h('div', { class: 'workflow-receipt-stream-label' }, streams.stdout.label),
                            h('pre', { class: 'workflow-receipt-output workflow-receipt-stdout' }, streams.stdout.text)) : null,
                        h('div', { class: 'workflow-receipt-stream is-stderr' },
                            h('div', { class: 'workflow-receipt-stream-label' }, icon('alert'), 'stderr'),
                            h('pre', { class: 'workflow-receipt-output workflow-receipt-stderr' }, streams.stderr.text)))
                    : streams.mode === 'stdout'
                        ? h('div', { class: 'workflow-receipt-streams single' },
                            h('div', { class: 'workflow-receipt-stream is-stdout' },
                                h('div', { class: 'workflow-receipt-stream-label' }, 'stdout'),
                                h('pre', { class: 'workflow-receipt-output workflow-receipt-stdout' }, streams.stdout.text)))
                        : streams.mode === 'legacy'
                            ? h('pre', { class: 'workflow-receipt-output' }, streams.stdout.text)
                            : h('p', { class: 'hint' }, '无输出摘录');
                return h('li', { class: 'workflow-receipt', 'data-outcome': outcomeKey, ...(streams.hasStderr ? { 'data-has-stderr': '1' } : {}) },
                    h('div', { class: 'workflow-receipt-head' }, h('b', null, `#${seq} ${executionText(r.stepTitle, 240) || '命令步骤'}`), h('span', { class: `workflow-receipt-outcome o-${outcomeKey}` }, EXECUTION_OUTCOMES[outcomeKey])),
                    h('div', { class: 'workflow-receipt-meta' }, `第 ${visit} 次到达 · 尝试 ${attempt} · 退出码：${code} · ${duration}`, streams.hasStderr ? ' · 含 stderr' : '', r.redacted ? ' · 已脱敏' : '', r.truncated ? ' · 已截断' : ''),
                    command ? h('pre', { class: 'workflow-receipt-command' }, command) : null,
                    outputBlock);
            })) : h('p', { class: 'workflow-execution-empty' }, '尚无命令执行记录：可能来自旧版本，或命令尚未执行。')));
}
const fmtDur = (ms) => {
    if (!Number.isFinite(ms) || ms < 0)
        return '';
    if (ms < 1000)
        return '<1s';
    const s = Math.round(ms / 1000);
    if (s < 60)
        return `${s}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${s % 60}s`;
};
function stepStatusIcon(status, index) {
    if (status === 'running' || status === 'starting')
        return h('span', { class: 'spinner' });
    if (status === 'resumed')
        return icon('refresh');
    if (status === 'done')
        return icon('check');
    if (status === 'failed')
        return icon('x');
    if (status === 'waiting')
        return icon('pin');
    if (status === 'stopped' || status === 'cancelled')
        return icon('stop');
    if (status === 'skipped')
        return icon('right');
    return h('span', { class: 'num' }, String(index + 1));
}
function workflowStatusBanner(life) {
    const stepRef = life.total ? `第 ${life.stepNo}/${life.total} 步${life.stepTitle ? ` · ${life.stepTitle}` : ''}` : '';
    const resumeTag = life.resumed
        ? (life.resumedFrom !== null ? `从第 ${life.resumedFrom + 1} 步断点恢复` : '断点恢复执行')
        : '';
    if (life.state === 'starting') {
        return h('div', { class: 'wf-status-banner s-starting', role: 'status' },
            icon('play'),
            h('div', { class: 'wf-sb-copy' },
                h('b', null, '正在启动工作流'),
                stepRef ? h('span', null, `准备执行 ${stepRef}`) : null));
    }
    if (life.state === 'resumed') {
        return h('div', { class: 'wf-status-banner s-resumed', role: 'status' },
            icon('refresh'),
            h('div', { class: 'wf-sb-copy' },
                h('b', null, resumeTag || '断点恢复中'),
                stepRef ? h('span', null, `当前步骤：${stepRef}${life.reason ? ` · ${life.reason}` : ''}`) : null));
    }
    if (life.state === 'waiting') {
        return h('div', { class: 'wf-status-banner s-waiting', role: 'status' },
            icon('pin'),
            h('div', { class: 'wf-sb-copy' },
                h('b', null, `等待确认 · ${stepRef || '当前步骤'}`),
                life.reason ? h('span', null, life.reason) : h('span', null, '请在下方确认卡片选择继续、停止或补充修改意见')));
    }
    if (life.state === 'running') {
        return h('div', { class: 'wf-status-banner s-running', role: 'status' },
            icon('pulse'),
            h('div', { class: 'wf-sb-copy' },
                h('b', null, `运行中 · ${stepRef || '执行中'}`),
                life.reason ? h('span', null, life.reason) : null));
    }
    if (life.state === 'failed') {
        return h('div', { class: 'wf-status-banner s-failed', role: 'status' },
            icon('alert'),
            h('div', { class: 'wf-sb-copy' },
                h('b', null, `在${stepRef ? ` ${stepRef} ` : '当前步骤'}失败`),
                h('span', null, life.reason || '步骤执行失败，可查看下方命令回执或点击“重试这一步并继续”')));
    }
    if (life.state === 'paused' || life.state === 'interrupted')
        return h('div', {class:'wf-status-banner s-stopped',role:'status'}, icon('stop'),
            h('div', {class:'wf-sb-copy'}, h('b', null, (life.state === 'paused' ? '已暂停' : '已中断') + (stepRef ? ' · '+stepRef : '')),
                h('span', null, life.reason || '此卡保留工作流停点，普通对话的进度见顶栏。')));
    if (life.state === 'cancelled' || life.state === 'stopped') {
        const label = life.state === 'cancelled' ? '已取消' : '已停止';
        return h('div', { class: `wf-status-banner s-${life.state}`, role: 'status' },
            icon('stop'),
            h('div', { class: 'wf-sb-copy' },
                h('b', null, `${label}${stepRef ? ` · 停在 ${stepRef}` : ''}`),
                h('span', null, life.reason || '此卡保留工作流停点。普通对话的进度见顶栏；要恢复此工作流，请点“从这一步继续”。')));
    }
    if (life.state === 'done' && resumeTag) {
        return h('div', { class: 'wf-status-banner s-done', role: 'status' },
            icon('check'),
            h('div', { class: 'wf-sb-copy' },
                h('b', null, '已完成'),
                h('span', null, `${resumeTag}后顺利跑完全部步骤`)));
    }
    return null;
}
export function workflowCard(run, a) {
    const steps = Array.isArray(run?.steps) ? run.steps : [];
    const done = steps.filter(s => normalizeStepStatus(s?.status) === 'done').length;
    const skipped = steps.filter(s => normalizeStepStatus(s?.status) === 'skipped').length;
    const life = normalizeRunLifecycle(run);
    const stepPos = steps.length ? `第 ${Math.min((Number.isSafeInteger(run?.index) ? run.index : 0) + 1, steps.length)}/${steps.length} 步` : '';
    const badge = life.state === 'starting'
        ? h('span', { class: 'badge wf-badge-starting' }, h('span', { class: 'spinner' }), '启动中')
        : life.state === 'resumed'
            ? h('span', { class: 'badge wf-badge-resumed' }, h('span', { class: 'spinner' }), `断点恢复${stepPos ? ` · ${stepPos}` : ''}`)
            : life.state === 'waiting'
                ? h('span', { class: 'badge amber' }, icon('pin'), `等待确认${stepPos ? ` · ${stepPos}` : ''}`)
                : run.active
                    ? h('span', { class: 'badge accent' }, h('span', { class: 'spinner' }), stepPos || '运行中')
                    : life.state === 'done'
                        ? h('span', { class: 'badge green' }, icon('check'), '已完成')
                        : life.state === 'failed'
                            ? h('span', { class: 'badge red' }, icon('x'), '失败')
                            : life.state === 'cancelled'
                                ? h('span', { class: 'badge wf-badge-cancelled' }, icon('stop'), '已取消')
                                : ['stopped','paused','interrupted'].includes(life.state)
                                    ? h('span', { class: 'badge wf-badge-stopped' }, icon('stop'), {stopped:'已停止',paused:'已暂停',interrupted:'已中断'}[life.state])
                                    : null;
    const inputs = Object.entries(run.inputs ?? {}).filter(([, v]) => typeof v === 'string' && v.trim());
    const totalMs = run.finished && run.started ? Math.max(0, run.finished - run.started - (run.pausedMs || 0)) : null;
    const banner = workflowStatusBanner(life);
    const checkpoint = !run.active && life.state === 'paused' && run.result === 'paused' && steps[run.index]?.status === 'waiting';
    const canResume = checkpoint || (!run.active && (['failed', 'stopped', 'cancelled'].includes(life.state) || (['paused','interrupted'].includes(life.state) && ['stopped','aborted','failed','cancelled','canceled'].includes(run.result))));
    const current = steps[run.index];
    const canPause = a.pauseNext && canPauseAfterStep(run);
    return h('div', { class: `card wfrun ${run.active ? 'active' : ''}`, 'data-wf-state': life.state, ...(life.resumed ? { 'data-wf-resumed': '1' } : {}) },
        h('div', { class: 'card-title' }, icon('flow'), h('span', null, `工作流 · ${run.name}`), h('span', { class: 'grow' }), badge),
        inputs.length ? h('div', { class: 'wf-in' }, inputs.map(([k, v]) => h('div', null, h('b', null, `${k}：`), v.length > 160 ? `${v.slice(0, 160)}…` : v))) : null,
        banner,
        h('div', { class: 'wf-track' }, steps.map((s, i) => {
            const st = normalizeStepStatus(s?.status);
            const visits = Number.isSafeInteger(s?.visits) && s.visits > 1 ? s.visits : 0;
            const noteText = typeof s?.note === 'string' && s.note.trim() ? s.note.trim() : '';
            const statusLabel = STATUS_TEXT[st] || '';
            return h('div', { class: `wf-t s-${st} ${i === run.index && run.active ? 'cur' : ''}`, 'data-step-status': st },
                h('span', { class: 'st' }, stepStatusIcon(st, i)),
                run.pauseBefore?.includes(i) ? icon('checkpoint', 'wf-checkpoint-mark') : null,
                a.jumpStep ? h('button', { class: 't clickable', type: 'button', title: s.title + ' · 跳到对话中的这一步',
                    'aria-label': '跳到第 ' + (i + 1) + ' 步 ' + s.title, onclick: () => a.jumpStep(i) }, s.title)
                    : h('span', { class: 't', title: s.title }, s.title),
                s.kind === 'agent' && s.agent ? agentChip(s.agent) : s.kind === 'parallel' ? h('span', { class: 'achip ag-gray' }, h('i'), (s.branches ?? []).join(' · ') || '并行') : s.kind === 'team' ? h('span', { class: 'achip ag-blue' }, h('i'), `团队 · ${(s.tasks ?? []).length || 1}任务`) : s.kind === 'ralph' ? h('span', { class: 'achip ag-purple' }, h('i'), `Ralph ×${s.maxRounds ?? 5}`) : s.kind === 'command' ? h('span', { class: 'achip ag-gray' }, h('i'), '命令') : s.kind === 'approval' ? h('span', { class: 'achip ag-gray' }, h('i'), '确认') : s.kind === 'review' ? agentChip(s.agent ?? 'reviewer') : null,
                visits ? h('span', { class: 'wf-visits', title: `已执行 ${visits} 次` }, `×${visits}`) : null,
                h('span', { class: 'grow' }),
                s.durationMs ? h('span', { class: 'wf-dur' }, fmtDur(s.durationMs)) : null,
                noteText ? h('span', { class: 'note', title: noteText }, noteText.slice(0, 60)) : statusLabel ? h('span', { class: 'note' }, statusLabel) : null,
                !run.active && !checkpoint && run.result !== 'cancelled' && a.runFrom ? h('button', { class: 'btn sm ghost wf-step-jump', type: 'button', title: '从这一步重新运行', 'aria-label': '从第 ' + (i + 1) + ' 步重新运行', onclick: e => { e?.stopPropagation?.(); if (!a.running()) a.runFrom(i); } }, icon('play'), h('span', null, '从这步跑')) : null);
        })),
        workflowExecution(run),
        h('div', { class: 'actions' },
            canPause ? h('button', { class: 'btn sm wf-pause-next', type: 'button', 'aria-pressed': String(!!run.pauseNext),
                title: '本步照常执行，到达下一个节点后暂停。原有复核点保持不变。',
                onclick: () => a.pauseNext(!run.pauseNext) }, icon('pause'), run.pauseNext ? '取消临时暂停' : '本步结束后暂停') : null,
            run.active ? h('button', { class: 'btn sm', onclick: () => a.stop() }, icon('stop'), '停止工作流') : null,
            canResume ? h('button', { class: 'btn sm primary', onclick: () => !a.running() && a.resume() }, icon('play'), life.state === 'failed' ? '重试这一步并继续' : '从这一步继续') : null,
            canResume && a.resumeWithGuidance && (!checkpoint || !['command', 'approval'].includes(current.kind)) ? h('button', { class: 'btn sm', type: 'button', onclick: () => !a.running() && a.resumeWithGuidance() }, icon('edit'), '补充说明并继续') : null,
            canResume && !checkpoint && a.skip && run.index < steps.length - 1 ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => !a.running() && a.skip() }, icon('right'), '跳过此步') : null,
            checkpoint && a.endCheckpoint ? h('button', { class: 'btn sm ghost wf-end-checkpoint', type: 'button',
                onclick: () => !a.running() && a.endCheckpoint() }, icon('stop'), '结束本次运行') : null,
            !run.active && a.rerun ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => a.rerun() }, icon('refresh'), '用同参数再跑') : null,
            h('span', { class: 'grow' }),
            h('span', { class: 'hint' }, `${done}/${steps.length} 步完成${skipped ? ` · 跳过 ${skipped}` : ''}${totalMs ? ` · 共 ${fmtDur(totalMs)}` : ''}`)));
}
