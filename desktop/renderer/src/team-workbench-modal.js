/**
 * 2.38.0：多智能体协作团队 & DeepSeek Harness 执行轨迹三标签工作台（零额外模型开销）
 * - board (/team)：预设团队一键组建 + 共享任务 DAG 四列看板 + CAS 乐观锁认领/复核/完成 + 一键派发就绪任务
 * - roster：队员花名册（角色/模型/状态）+ 点对点/广播队员邮箱
 * - trajectory (/trajectory, /ralph)：只追加 JSONL 事件轨迹回放 + DeepSeek KV 缓存节省 KPI + 一键轮次分叉 + Ralph 持久化迭代纠错 + 插件微内核开关
 */
import { call } from './api.js';
import { h, icon } from './dom.js';
import { copyText, errorToast, openDialog, promptDialog, toast } from './ui.js';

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

let activeWorkbench = null;

/** 外部收到实时 team / trajectory 事件时，如果工作台已打开且指向同一会话则轻量刷新 */
export function notifyTeamWorkbenchEvent(sid, kind) {
    if (activeWorkbench && activeWorkbench.sid === sid)
        activeWorkbench.scheduleRefresh(kind);
}

export function openTeamWorkbenchModal(initialTab = 'board', opts = {}) {
    const sid = opts.sid || '';
    let ralphGoalDraft = String(opts.ralphGoal || '').trim();
    const onOpenSession = typeof opts.onOpenSession === 'function' ? opts.onOpenSession : null;
    let activeTab = ['board', 'roster', 'trajectory'].includes(initialTab) ? initialTab : 'board';
    let loadSeq = 0;
    let refreshTimer = null;
    let closeDlg = null;

    // 轨迹筛选状态
    let trajType = 'all';
    let trajSearch = '';
    let mailFilter = 'all';
    let showAddTask = false;
    let showAddMember = false;
    let editingTaskId = '';
    let highlightTaskId = '';
    let cachedTeamData = null;

    const tabs = [
        { id: 'board', label: '共享任务板 · DAG', icon: 'layers' },
        { id: 'roster', label: '队员花名册 & 邮箱', icon: 'message' },
        { id: 'trajectory', label: '执行轨迹 · Ralph · 内核', icon: 'pulse' },
    ];
    const tabBtns = new Map();
    const tabBar = h('div', { class: 'tw-tabs', role: 'tablist' },
        ...tabs.map(t => {
            const b = h('button', {
                type: 'button',
                role: 'tab',
                class: `tw-tab${t.id === activeTab ? ' on' : ''}`,
                'aria-selected': String(t.id === activeTab),
                onclick: () => switchTab(t.id),
            }, icon(t.icon), h('span', null, t.label));
            tabBtns.set(t.id, b);
            return b;
        }),
        h('span', { class: 'grow' }),
        h('button', {
            type: 'button',
            class: 'btn sm ghost',
            title: '刷新数据',
            onclick: () => void render(),
        }, icon('refresh'), '刷新'),
    );
    const bodyEl = h('div', { class: 'tw-body' });

    function switchTab(next) {
        activeTab = next;
        for (const [id, b] of tabBtns) {
            const on = id === next;
            b.classList.toggle('on', on);
            b.setAttribute('aria-selected', String(on));
        }
        void render();
    }

    function scheduleRefresh() {
        if (refreshTimer) return;
        refreshTimer = setTimeout(() => {
            refreshTimer = null;
            if (bodyEl.isConnected) void render();
        }, 260);
    }

    async function render() {
        if (!sid) {
            bodyEl.replaceChildren(h('div', { class: 'empty', style: 'padding:28px;text-align:center' },
                '请先打开或新建一条会话，再使用多智能体协作团队与执行轨迹工作台。'));
            return;
        }
        const seq = ++loadSeq;
        try {
            if (activeTab === 'board')
                await renderBoard(seq);
            else if (activeTab === 'roster')
                await renderRoster(seq);
            else
                await renderTrajectory(seq);
        }
        catch (e) {
            if (seq === loadSeq) {
                bodyEl.replaceChildren(h('div', { class: 'notice warn' }, icon('alert'), h('span', null, String(e?.message ?? e))));
            }
        }
    }

    async function renderBoard(seq) {
        const data = await call('team.get', sid);
        if (seq !== loadSeq) return;
        cachedTeamData = data;
        const team = data?.team;
        const presets = Array.isArray(data?.presets) ? data.presets : [];
        const templates = Array.isArray(data?.templates) ? data.templates : [];
        const isLocal = Boolean(data?.isLocal);
        const nodes = [];

        if (!team?.active) {
            const goalInput = h('input', {
                class: 'input',
                placeholder: '输入团队总目标（可选，例如：为当前项目构建认证中间件、测试与文档）',
                style: 'width:100%',
            });
            nodes.push(
                h('div', { class: 'tw-banner' },
                    h('div', { class: 'tw-banner-meta' },
                        h('div', { class: 'tw-banner-title' },
                            icon('layers'),
                            '一键组建多智能体协作团队',
                            isLocal ? h('span', { class: 'tw-badge warn' }, '本机单槽模式 · 顺序执行') : h('span', { class: 'tw-badge ok' }, '云端并行就绪'),
                        ),
                        h('div', { class: 'tw-banner-goal' },
                            '选择预设拓扑或复用已保存的自定义团队模板：队长负责拆解 DAG 依赖与复核，队员通过乐观锁 CAS 原子认领就绪任务并在邮箱内直接交接。'),
                        h('div', { style: 'margin-top:6px' }, goalInput),
                    ),
                ),
                h('div', { class: 'tw-presets' }, ...presets.map(p =>
                    h('div', { class: 'tw-preset-card' },
                        h('h4', null, p.name, h('span', { class: 'tw-badge info' }, `${p.members.length} 名队员`)),
                        h('p', null, p.description),
                        h('div', { class: 'tw-preset-roles' }, ...p.members.map(m =>
                            h('span', { class: 'tw-badge' }, `${m.name} (${m.agentType})`),
                        )),
                        h('div', { style: 'margin-top:4px;display:flex;justify-content:flex-end;gap:6px' },
                            h('button', {
                                type: 'button',
                                class: 'btn sm ghost',
                                title: '仅创建空团队花名册，后续手动编排 DAG 任务',
                                onclick: async () => {
                                    try {
                                        await call('team.create', sid, {
                                            preset: p.id,
                                            name: p.name,
                                            goal: goalInput.value.trim(),
                                        });
                                        toast(`已组建团队「${p.name}」`, 'ok', 2000);
                                        await render();
                                    }
                                    catch (e) { errorToast(e); }
                                },
                            }, '仅建空团'),
                            h('button', {
                                type: 'button',
                                class: 'btn sm primary',
                                title: '一键组建团队、开启全自动多波次，并让队长立即自动拆解 DAG 与启动 Wave 1',
                                onclick: async () => {
                                    try {
                                        await call('team.planAndRun', sid, {
                                            preset: p.id,
                                            name: p.name,
                                            goal: goalInput.value.trim(),
                                            autoAdvance: true,
                                            forceCreate: true,
                                        });
                                        toast(`已组建「${p.name}」并启动 AI 自动拆解 DAG`, 'ok', 2400);
                                        closeDlg?.();
                                    }
                                    catch (e) { errorToast(e); }
                                },
                            }, icon('play'), '⚡ 组建并自动拆解启动'),
                        ),
                    ),
                )),
            );
            if (templates.length) {
                nodes.push(
                    h('div', { style: 'font-size:12px;font-weight:600;color:var(--ink);margin-top:4px' }, `我的自定义团队模板（${templates.length} 套）`),
                    h('div', { class: 'tw-presets' }, ...templates.map(tpl =>
                        h('div', { class: 'tw-preset-card' },
                            h('h4', null,
                                tpl.name,
                                h('span', { class: 'tw-badge purple' }, `${tpl.members.length} 队员`),
                                tpl.tasks?.length ? h('span', { class: 'tw-badge ok' }, `${tpl.tasks.length} DAG 蓝图`) : null,
                            ),
                            h('p', null, tpl.description || '自定义花名册与 DAG 蓝图模板'),
                            h('div', { class: 'tw-preset-roles' }, ...(tpl.members || []).map(m =>
                                h('span', { class: 'tw-badge' }, `${m.name} · ${m.model === 'fast' ? '⚡fast' : m.model}`),
                            )),
                            h('div', { style: 'margin-top:4px;display:flex;justify-content:flex-end;gap:6px' },
                                h('button', {
                                    type: 'button',
                                    class: 'btn sm ghost',
                                    onclick: async () => {
                                        try {
                                            await call('team.deleteTemplate', tpl.id);
                                            toast(`已删除模板「${tpl.name}」`, 'info', 1600);
                                            await render();
                                        }
                                        catch (e) { errorToast(e); }
                                    },
                                }, icon('x'), '删除'),
                                h('button', {
                                    type: 'button',
                                    class: 'btn sm primary',
                                    onclick: async () => {
                                        try {
                                            await call('team.create', sid, {
                                                preset: tpl.preset || 'custom',
                                                name: tpl.name,
                                                goal: goalInput.value.trim() || tpl.description || '',
                                                members: tpl.members,
                                                tasks: tpl.tasks || [],
                                                autoAdvance: Boolean(tpl.autoAdvance),
                                            });
                                            toast(`已按模板「${tpl.name}」组建团队`, 'ok', 2000);
                                            await render();
                                        }
                                        catch (e) { errorToast(e); }
                                    },
                                }, icon('play'), '从模板组建'),
                            ),
                        ),
                    )),
                );
            }
            bodyEl.replaceChildren(...nodes);
            return;
        }

        const st = team.stats || {};
        nodes.push(
            h('div', { class: 'tw-banner' },
                h('div', { class: 'tw-banner-meta' },
                    h('div', { class: 'tw-banner-title' },
                        icon('layers'),
                        h('span', null, team.name || '协作团队'),
                        h('span', { class: 'tw-badge info' }, team.preset || 'custom'),
                        h('span', { class: 'tw-badge ok' }, `${st.completed || 0}/${st.total || 0} 完成 · ${st.progressPct || 0}%`),
                        st.ready ? h('span', { class: 'tw-badge ok' }, `${st.ready} 就绪`) : null,
                        team.autoAdvance ? h('span', { class: 'tw-badge purple' }, `⚡ 全自动波次 (${team.autoWaveCount || 0}/${team.maxAutoWaves || 10})`) : null,
                        isLocal ? h('span', { class: 'tw-badge warn' }, '本机单槽顺序执行') : null,
                    ),
                    team.goal ? h('div', { class: 'tw-banner-goal' }, `总目标：${team.goal}`) : null,
                    h('div', { class: 'tw-progress' }, h('div', { class: 'tw-progress-fill', style: `width:${st.progressPct || 0}%` })),
                ),
                h('div', { style: 'display:flex;flex-wrap:wrap;gap:6px' },
                    h('button', {
                        type: 'button',
                        class: 'btn sm',
                        onclick: () => { showAddTask = !showAddTask; editingTaskId = ''; void renderBoard(seq); },
                    }, icon('plus'), '新增任务'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm primary',
                        disabled: !st.ready,
                        title: st.ready ? `立即让队长派发本波次 ${st.ready} 项就绪任务` : '当前没有就绪任务',
                        onclick: async () => {
                            try {
                                await call('team.dispatchReady', sid);
                                toast(`已通知队长派发 ${st.ready} 项就绪任务`, 'ok', 2200);
                                closeDlg?.();
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('play'), `派发就绪任务 (${st.ready || 0})`),
                    st.ready
                        ? h('button', {
                            type: 'button',
                            class: 'btn sm',
                            title: '开启全自动波次推进并立即派发，每波完成后自动解锁并执行下一波直至全部完成或待复核',
                            onclick: async () => {
                                try {
                                    await call('team.dispatchReady', sid, { autoAdvance: true });
                                    toast('已开启全自动多波次推进并派发当前波次', 'ok', 2400);
                                    closeDlg?.();
                                }
                                catch (e) { errorToast(e); }
                            },
                        }, icon('refresh'), '全自动跑完')
                        : null,
                    h('button', {
                        type: 'button',
                        class: `btn sm ${team.autoAdvance ? 'primary' : 'ghost'}`,
                        title: team.autoAdvance ? '点击关闭全自动多波次推进' : '开启后，每轮完成都会自动继续派发新解锁的 READY 波次',
                        onclick: async () => {
                            try {
                                await call('team.setAutoAdvance', sid, !team.autoAdvance, { resetCount: !team.autoAdvance });
                                toast(!team.autoAdvance ? '已开启全自动波次推进' : '已关闭全自动波次推进', 'info', 1800);
                                await render();
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, team.autoAdvance ? '停自动波次' : '自动波次:关'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm ghost',
                        title: '将当前团队花名册（含模型/力度分层）与 DAG 蓝图保存为可跨会话复用的模板',
                        onclick: async () => {
                            const tplName = await promptDialog({
                                title: '保存为自定义团队模板',
                                message: '输入模板名称（将保存当前花名册、Pro/Flash 模型分层与任务 DAG 蓝图）：',
                                placeholder: '例如：Go 微服务并发研发小队',
                                value: team.name || '',
                                ok: '保存模板',
                            });
                            if (!tplName || !tplName.trim()) return;
                            try {
                                await call('team.saveTemplate', sid, { name: tplName.trim(), includeTasks: true });
                                toast(`已保存团队模板「${tplName.trim()}」`, 'ok', 2000);
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('layers'), '存为模板'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm ghost',
                        title: '复制完整团队协作战报（Markdown）',
                        onclick: async () => {
                            try {
                                const exp = await call('team.exportReport', sid);
                                await copyText(exp.content);
                                toast('已复制多智能体团队战报（Markdown）', 'ok', 1800);
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('copy'), '复制战报'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm ghost',
                        title: '下载团队协作战报为本地 .md 文件',
                        onclick: async () => {
                            try {
                                const exp = await call('team.exportReport', sid);
                                downloadTextFile(exp.filename || 'team-report.md', exp.content, 'text/markdown;charset=utf-8');
                                toast(`已下载 ${exp.filename || 'team-report.md'}`, 'ok', 1800);
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('download'), '下载 .md'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm ghost',
                        onclick: async () => {
                            try {
                                await call('team.dissolve', sid, '用户在工作台手动解散');
                                toast('协作团队已解散', 'info', 1800);
                                await render();
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('x'), '解散'),
                ),
            ),
        );

        if (showAddTask) {
            const titleIn = h('input', { class: 'input', placeholder: '任务标题（必填），如：实现 JWT 刷新中间件' });
            const roleSel = h('select', { class: 'input' },
                ...(team.members || []).map(m => h('option', { value: m.id }, `${m.name} (${m.agentType})`)),
            );
            const prioSel = h('select', { class: 'input' },
                h('option', { value: 'high' }, '高优先级'),
                h('option', { value: 'normal', selected: true }, '普通优先级'),
                h('option', { value: 'low' }, '低优先级'),
            );
            const depsIn = h('input', { class: 'input mono', placeholder: '前置依赖任务 ID（逗号分隔，如 T1,T2）' });
            const filesIn = h('input', { class: 'input mono', placeholder: '目标改动文件（逗号分隔，可选，用于同波次写冲突检测）' });
            const descIn = h('input', { class: 'input', placeholder: '详细要求与验收标准（可选）', style: 'width:100%' });
            nodes.push(
                h('div', { class: 'tw-form' },
                    h('div', { class: 'tw-form-row' }, titleIn, roleSel, prioSel),
                    h('div', { class: 'tw-form-row' }, depsIn, filesIn),
                    h('div', { class: 'tw-form-row' }, descIn),
                    h('div', { style: 'display:flex;justify-content:flex-end;gap:6px' },
                        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { showAddTask = false; void renderBoard(seq); } }, '取消'),
                        h('button', {
                            type: 'button',
                            class: 'btn sm primary',
                            onclick: async () => {
                                const title = titleIn.value.trim();
                                if (!title) { toast('请填写任务标题', 'warn', 1600); return; }
                                const m = (team.members || []).find(x => x.id === roleSel.value);
                                const blockedBy = depsIn.value.split(/[,\s]+/).map(x => x.trim()).filter(Boolean);
                                const files = filesIn.value.split(/[,\n]+/).map(x => x.trim()).filter(Boolean);
                                try {
                                    await call('team.addTask', sid, {
                                        title,
                                        description: descIn.value.trim(),
                                        role: m?.id || roleSel.value,
                                        agentType: m?.agentType || 'worker',
                                        priority: prioSel.value,
                                        blockedBy,
                                        files,
                                    });
                                    showAddTask = false;
                                    toast('任务节点已加入 DAG', 'ok', 1600);
                                    await render();
                                }
                                catch (e) { errorToast(e); }
                            },
                        }, icon('check'), '加入任务 DAG'),
                    ),
                ),
            );
        }

        const tasks = Array.isArray(team.tasks) ? team.tasks : [];
        if (!tasks.length && !showAddTask) {
            const quickGoalIn = h('input', {
                class: 'input',
                value: team.goal || '',
                placeholder: '输入团队总目标，让队长自动摸清项目、拆解无冲突 DAG 并直接启动 Wave 1…',
            });
            nodes.push(
                h('div', { class: 'tw-form', style: 'border-color:rgba(59,130,246,0.35)' },
                    h('div', { style: 'font-size:12px;font-weight:600;color:var(--ink)' }, '⚡ 任务板尚未拆解 · 一键让队长自动拆解 DAG 并启动'),
                    h('div', { class: 'tw-form-row' },
                        quickGoalIn,
                        h('button', {
                            type: 'button',
                            class: 'btn sm primary',
                            onclick: async () => {
                                try {
                                    await call('team.planAndRun', sid, {
                                        goal: quickGoalIn.value.trim() || team.goal || '',
                                        autoAdvance: true,
                                    });
                                    toast('已通知队长自动拆解 DAG 并启动 Wave 1', 'ok', 2200);
                                    closeDlg?.();
                                }
                                catch (e) { errorToast(e); }
                            },
                        }, icon('play'), '自动拆解并启动'),
                    ),
                ),
            );
        }
        const dag = team.dag;
        if (dag?.waves?.length && tasks.length) {
            const byId = new Map(tasks.map(t => [t.id, t]));
            const waveChildren = [];
            dag.waves.forEach((w, wIdx) => {
                if (wIdx > 0)
                    waveChildren.push(h('div', { class: 'tw-dag-arrow', 'aria-hidden': 'true' }, '→'));
                waveChildren.push(
                    h('div', { class: 'tw-dag-wave' },
                        h('div', { class: 'tw-dag-wave-lbl' }, `Wave ${wIdx + 1}（并行层）`),
                        ...(w.taskIds || []).map(tid => {
                            const t = byId.get(tid);
                            if (!t) return null;
                            const cls = t.ready ? 'is-ready' : `is-${t.status}`;
                            const stBadge = t.status === 'completed' ? '✓' : t.ready ? 'READY' : t.status === 'in_progress' ? '执行中' : t.status === 'review' ? '复核' : t.status === 'failed' ? '阻塞' : '待依赖';
                            return h('button', {
                                type: 'button',
                                class: `tw-dag-node clickable ${cls}`,
                                style: 'text-align:left',
                                title: `${t.id} ${t.title}${t.blockedBy?.length ? ` · 依赖 ${t.blockedBy.join(',')}` : ''}（点击定位到下方任务卡）`,
                                onclick: () => {
                                    highlightTaskId = t.id;
                                    const el = bodyEl.querySelector(`.tw-task[data-task-id="${t.id}"]`);
                                    bodyEl.querySelectorAll('.tw-task.is-highlight').forEach(n => n.classList.remove('is-highlight'));
                                    if (el) {
                                        el.classList.add('is-highlight');
                                        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                    }
                                },
                            },
                                h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:4px' },
                                    h('b', { class: 'mono', style: 'font-size:11px;color:var(--ink)' }, t.id),
                                    h('span', { class: 'tw-task-ver' }, stBadge),
                                ),
                                h('div', { style: 'color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:155px' }, t.title),
                            );
                        }),
                    ),
                );
            });
            const conflicts = Array.isArray(dag.fileConflicts) ? dag.fileConflicts : [];
            nodes.push(
                h('div', { class: 'tw-dag-box' },
                    h('div', { class: 'tw-dag-head' },
                        h('span', null, `DAG 依赖波次拓扑（关键路径 ${dag.criticalPathDepth} 层 · ${dag.edges?.length || 0} 条依赖边）`),
                        conflicts.length
                            ? h('span', { class: 'tw-badge warn' }, `⚠ ${conflicts.length} 处同波次写冲突`)
                            : h('span', { class: 'tw-badge info' }, '同层可并行'),
                    ),
                    conflicts.length
                        ? h('div', { class: 'tw-conflict-bar' },
                            icon('alert'),
                            h('span', null, `同波次目标文件重叠（建议加 blockedBy 串行化）：${conflicts.slice(0, 3).map(c => `Wave ${c.wave + 1} ${c.file} (${c.taskIds.join(' / ')})`).join('；')}`),
                        )
                        : null,
                    h('div', { class: 'tw-dag-waves' }, ...waveChildren),
                ),
            );
        }
        const cols = [
            { title: '待就绪 / 可认领', items: tasks.filter(t => t.status === 'pending') },
            { title: '执行中', items: tasks.filter(t => t.status === 'in_progress') },
            { title: '交叉复核', items: tasks.filter(t => t.status === 'review') },
            { title: '已完成 / 阻塞', items: tasks.filter(t => ['completed', 'failed', 'blocked'].includes(t.status)) },
        ];

        const renderTaskCard = (t) => {
            const acts = [];
            if (t.status === 'pending' && t.ready) {
                acts.push(h('button', {
                    type: 'button',
                    class: 'btn sm',
                    onclick: async () => {
                        try {
                            await call('team.claimTask', sid, t.id, t.role || 'captain', t.version);
                            await render();
                        }
                        catch (e) { errorToast(e); }
                    },
                }, '认领 (CAS)'));
            }
            if (t.status === 'in_progress') {
                acts.push(
                    h('button', {
                        type: 'button',
                        class: 'btn sm',
                        onclick: async () => {
                            try { await call('team.submitReview', sid, t.id, { actor: t.owner || 'captain', summary: '工作台提交复核' }); await render(); }
                            catch (e) { errorToast(e); }
                        },
                    }, '提交复核'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm primary',
                        onclick: async () => {
                            try { await call('team.completeTask', sid, t.id, { actor: t.owner || 'captain' }); await render(); }
                            catch (e) { errorToast(e); }
                        },
                    }, '完成'),
                );
            }
            if (t.status === 'review') {
                acts.push(
                    h('button', {
                        type: 'button',
                        class: 'btn sm primary',
                        onclick: async () => {
                            try { await call('team.completeTask', sid, t.id, { actor: 'reviewer', reviewNote: '复核通过' }); await render(); }
                            catch (e) { errorToast(e); }
                        },
                    }, '放行通过'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm ghost',
                        onclick: async () => {
                            const reason = await promptDialog({
                                title: `退回返工 · ${t.id}`,
                                message: `填写发给 ${t.owner || t.role || '队员'} 的具体修改意见（将在下次派发时自动注入上下文）：`,
                                placeholder: '例如：缺少空令牌边界单测，请补充并通过 npm test',
                                value: t.reviewNote || '',
                                ok: '确认退回',
                            });
                            if (reason === null) return;
                            try {
                                await call('team.rejectTask', sid, t.id, { reviewer: 'reviewer', reason: reason.trim() || '需补充修订' });
                                toast(`已退回 ${t.id} 并邮件通知原负责人`, 'info', 1800);
                                await render();
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, '退回'),
                );
            }
            if (t.status === 'failed' || t.status === 'blocked') {
                acts.push(
                    h('button', {
                        type: 'button',
                        class: 'btn sm primary',
                        onclick: async () => {
                            try { await call('team.retryTask', sid, t.id, { reason: '工作台一键重置重试' }); toast(`已重置 ${t.id} 为待就绪`, 'ok', 1600); await render(); }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('refresh'), '重试'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm',
                        title: '携带当前任务的报错原因一键转入 Ralph 持久化迭代纠错',
                        onclick: () => {
                            ralphGoalDraft = `修复团队任务 [${t.id}] ${t.title}${t.resultSummary ? `（失败原因：${t.resultSummary.slice(0, 120)}）` : ''}`;
                            switchTab('trajectory');
                        },
                    }, '🔁 转入 Ralph 纠错'),
                );
            }
            if (t.status === 'pending' || t.status === 'failed' || t.status === 'blocked') {
                acts.push(
                    h('button', {
                        type: 'button',
                        class: 'btn sm ghost',
                        title: '内联编辑该任务标题、依赖、目标文件与角色（CAS 版本校验）',
                        onclick: () => { editingTaskId = editingTaskId === t.id ? '' : t.id; void renderBoard(seq); },
                    }, editingTaskId === t.id ? '收起编辑' : '编辑'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm ghost',
                        title: '删除该任务节点并自动清理下游依赖',
                        onclick: async () => {
                            try { await call('team.deleteTask', sid, t.id); toast(`已删除任务 ${t.id}`, 'info', 1500); await render(); }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('x'), '删除'),
                );
            }
            let editForm = null;
            if (editingTaskId === t.id) {
                const eTitle = h('input', { class: 'input', value: t.title || '', placeholder: '任务标题' });
                const eRole = h('select', { class: 'input' },
                    ...(team.members || []).map(m => h('option', { value: m.id, selected: m.id === t.role }, `${m.name} (${m.agentType})`)),
                );
                const ePrio = h('select', { class: 'input' },
                    ...[['high', '高'], ['normal', '中'], ['low', '低']].map(([pv, pl]) => h('option', { value: pv, selected: pv === t.priority }, pl)),
                );
                const eDeps = h('input', { class: 'input mono', value: (t.blockedBy || []).join(', '), placeholder: '前置依赖（逗号分隔，如 T1,T2）' });
                const eFiles = h('input', { class: 'input mono', value: (t.files || []).join(', '), placeholder: '目标改动文件（逗号分隔）' });
                const eDesc = h('input', { class: 'input', value: t.description || '', placeholder: '详细要求与验收标准' });
                editForm = h('div', { class: 'tw-form', style: 'margin-top:6px;padding:8px' },
                    h('div', { class: 'tw-form-row' }, eTitle, eRole, ePrio),
                    h('div', { class: 'tw-form-row' }, eDeps, eFiles),
                    h('div', { class: 'tw-form-row' }, eDesc),
                    h('div', { style: 'display:flex;justify-content:flex-end;gap:6px' },
                        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { editingTaskId = ''; void renderBoard(seq); } }, '取消'),
                        h('button', {
                            type: 'button',
                            class: 'btn sm primary',
                            onclick: async () => {
                                const title = eTitle.value.trim();
                                if (!title) { toast('任务标题不能为空', 'warn', 1500); return; }
                                const m = (team.members || []).find(x => x.id === eRole.value);
                                const blockedBy = eDeps.value.split(/[,\s]+/).map(x => x.trim()).filter(Boolean);
                                const files = eFiles.value.split(/[,\n]+/).map(x => x.trim()).filter(Boolean);
                                try {
                                    await call('team.updateTask', sid, t.id, {
                                        title,
                                        description: eDesc.value.trim(),
                                        role: m?.id || eRole.value,
                                        agentType: m?.agentType || t.agentType,
                                        priority: ePrio.value,
                                        blockedBy,
                                        files,
                                    }, t.version);
                                    editingTaskId = '';
                                    toast(`已更新任务 ${t.id}`, 'ok', 1600);
                                    await render();
                                }
                                catch (e) { errorToast(e); }
                            },
                        }, icon('check'), '保存 (CAS)'),
                    ),
                );
            }
            return h('div', { class: `tw-task${t.ready ? ' is-ready' : ''}${t.status === 'failed' ? ' is-failed' : ''}${highlightTaskId === t.id ? ' is-highlight' : ''}`, 'data-task-id': t.id },
                h('div', { class: 'tw-task-top' },
                    h('span', { class: 'tw-task-id' }, t.id),
                    h('span', { class: 'tw-task-ver' }, `v${t.version}`),
                    t.ready ? h('span', { class: 'tw-badge ok' }, 'READY') : null,
                    t.status === 'completed' ? h('span', { class: 'tw-badge ok' }, '✓') : null,
                    t.status === 'failed' ? h('span', { class: 'tw-badge err' }, '阻塞/失败') : null,
                    h('span', { class: 'tw-badge' }, t.role || t.agentType),
                ),
                h('div', { class: 'tw-task-title' }, t.title),
                t.description ? h('div', { class: 'tw-task-desc' }, t.description.slice(0, 120)) : null,
                t.owner ? h('div', { class: 'tw-task-desc' }, `负责人：${t.owner}`) : null,
                t.reviewNote ? h('div', { class: 'tw-task-desc', style: 'color:var(--warn, #f59e0b)' }, `复核意见：${t.reviewNote.slice(0, 120)}`) : null,
                t.resultSummary ? h('div', { class: 'tw-task-desc' }, `摘要：${t.resultSummary.slice(0, 120)}`) : null,
                t.files?.length ? h('div', { class: 'tw-task-deps' }, ...t.files.slice(0, 4).map(f =>
                    h('span', { class: 'tw-badge mono', title: `目标文件：${f}` }, f.split('/').slice(-2).join('/')),
                )) : null,
                t.deliverables?.length ? h('div', { class: 'tw-task-deps' }, ...t.deliverables.slice(0, 4).map(f =>
                    h('span', { class: 'tw-badge ok mono', title: `已交付：${f}` }, `✓ ${String(f).split(/[\\/]/).slice(-2).join('/')}`),
                )) : null,
                t.blockedBy?.length ? h('div', { class: 'tw-task-deps' }, ...t.blockedBy.map(dep =>
                    h('span', { class: `tw-badge ${(t.unmetDeps || []).includes(dep) ? 'warn' : 'ok'}` }, `依赖 ${dep}`),
                )) : null,
                acts.length ? h('div', { class: 'tw-task-actions' }, ...acts) : null,
                editForm,
            );
        };

        nodes.push(
            h('div', { class: 'tw-kanban' }, ...cols.map(col =>
                h('section', { class: 'tw-col' },
                    h('div', { class: 'tw-col-head' }, h('span', null, col.title), h('span', { class: 'tw-badge' }, String(col.items.length))),
                    ...(col.items.length ? col.items.map(renderTaskCard) : [h('div', { class: 'tw-task-desc', style: 'padding:12px 4px;text-align:center' }, '暂无任务')]),
                ),
            )),
        );
        bodyEl.replaceChildren(...nodes);
    }

    async function renderRoster(seq) {
        const data = cachedTeamData || await call('team.get', sid);
        const fresh = await call('team.get', sid);
        if (seq !== loadSeq) return;
        cachedTeamData = fresh || data;
        const team = cachedTeamData?.team;
        if (!team?.active) {
            bodyEl.replaceChildren(h('div', { class: 'empty', style: 'padding:28px;text-align:center' },
                '当前会话尚未组建协作团队。请先在「共享任务板」选择预设一键组建。'));
            return;
        }
        const members = team.members || [];
        const allMsgs = team.messages || [];
        const shownMsgs = mailFilter === 'all' ? allMsgs : allMsgs.filter(m => m.kind === mailFilter);

        const toSel = h('select', { class: 'input', style: 'max-width:160px' },
            h('option', { value: 'all' }, '广播全体 (all)'),
            h('option', { value: 'captain' }, '队长 (captain)'),
            ...members.map(m => h('option', { value: m.id }, `${m.name} (${m.id})`)),
        );
        const kindSel = h('select', { class: 'input', style: 'max-width:130px' },
            ...Object.entries(MSG_KIND_LABEL).map(([k, lbl]) => h('option', { value: k }, lbl)),
        );
        const msgInput = h('input', { class: 'input', placeholder: '输入发给队员或队长的交接 / 指示消息…' });
        const doSend = async () => {
            const content = msgInput.value.trim();
            if (!content) return;
            try {
                await call('team.sendMessage', sid, { from: 'captain', to: toSel.value, kind: kindSel.value, content });
                msgInput.value = '';
                await render();
            }
            catch (e) { errorToast(e); }
        };
        msgInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); void doSend(); } });

        const mNameIn = h('input', { class: 'input', placeholder: '队员名称（如：安全测试员）' });
        const mRoleIn = h('input', { class: 'input', placeholder: '职责描述（如：接口越权与边界压测）' });
        const mAgentSel = h('select', { class: 'input', style: 'max-width:130px' },
            ...['worker', 'explore', 'plan', 'tester', 'reviewer', 'verifier', 'recon', 'solver', 'forensics', 'ir'].map(a => h('option', { value: a }, a)),
        );
        const mModelSel = h('select', { class: 'input', style: 'max-width:140px' },
            h('option', { value: 'fast' }, '快模型分层 (fast)'),
            h('option', { value: 'inherit' }, '与主模型一致 (inherit)'),
        );
        const addMemberBox = showAddMember
            ? h('div', { class: 'tw-form' },
                h('div', { class: 'tw-form-row' }, mNameIn, mRoleIn, mAgentSel, mModelSel),
                h('div', { style: 'display:flex;justify-content:flex-end;gap:6px' },
                    h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { showAddMember = false; void renderRoster(seq); } }, '取消'),
                    h('button', {
                        type: 'button',
                        class: 'btn sm primary',
                        onclick: async () => {
                            const name = mNameIn.value.trim();
                            if (!name) { toast('请输入队员名称', 'warn', 1500); return; }
                            try {
                                await call('team.addMember', sid, {
                                    name,
                                    role: mRoleIn.value.trim() || '专职协作队员',
                                    agentType: mAgentSel.value,
                                    model: mModelSel.value,
                                });
                                showAddMember = false;
                                toast(`已新增队员「${name}」`, 'ok', 1600);
                                await render();
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('check'), '加入花名册'),
                ),
            )
            : null;

        bodyEl.replaceChildren(
            h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px' },
                h('b', { style: 'font-size:12.5px;color:var(--ink)' }, `团队花名册（${members.length} 名队员）`),
                h('button', { type: 'button', class: 'btn sm', onclick: () => { showAddMember = !showAddMember; void renderRoster(seq); } }, icon('plus'), '新增队员'),
            ),
            addMemberBox,
            h('div', { class: 'tw-roster' }, ...members.map(m => {
                const [stTxt, stCls] = MEMBER_STATUS[m.status] || MEMBER_STATUS.idle;
                return h('div', { class: 'tw-member' },
                    h('div', { class: 'tw-member-head' },
                        h('span', { class: 'tw-member-name' }, m.name),
                        h('span', { class: stCls }, stTxt),
                    ),
                    h('div', { class: 'tw-member-role' }, m.role),
                    h('div', { class: 'tw-preset-roles' },
                        h('span', { class: 'tw-badge' }, m.agentType),
                        h('button', {
                            type: 'button',
                            class: 'tw-badge info tw-chip-btn',
                            title: '点击切换模型层级（fast 快模型分层 ↔ inherit 旗舰主模型）',
                            onclick: async () => {
                                const nextModel = m.model === 'fast' ? 'inherit' : 'fast';
                                try {
                                    await call('team.updateMember', sid, m.id, { model: nextModel });
                                    toast(`队员「${m.name}」已切换为 ${nextModel === 'fast' ? '快模型分层 (fast)' : '旗舰主模型 (inherit)'}`, 'ok', 1600);
                                    await render();
                                }
                                catch (e) { errorToast(e); }
                            },
                        }, m.model === 'fast' ? '⚡ 快模型分层' : `★ ${m.model}`),
                        h('button', {
                            type: 'button',
                            class: 'tw-badge tw-chip-btn',
                            title: '点击循环切换思考力度（low → medium → high）',
                            onclick: async () => {
                                const order = ['low', 'medium', 'high'];
                                const nextEff = order[(order.indexOf(m.effort) + 1) % order.length];
                                try {
                                    await call('team.updateMember', sid, m.id, { effort: nextEff });
                                    toast(`队员「${m.name}」思考力度已设为 ${nextEff}`, 'ok', 1500);
                                    await render();
                                }
                                catch (e) { errorToast(e); }
                            },
                        }, `力度:${m.effort || 'medium'}`),
                        h('span', { class: 'tw-badge ok' }, `已完成 ${m.completedCount || 0}`),
                        m.currentTaskId ? h('span', { class: 'tw-badge purple' }, m.currentTaskId) : null,
                    ),
                );
            })),
            h('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' },
                h('b', { style: 'font-size:12.5px;color:var(--ink)' }, `队员邮箱（${allMsgs.length} 条）`),
                ...[['all', '全部'], ...Object.entries(MSG_KIND_LABEL)].map(([k, lbl]) =>
                    h('button', {
                        type: 'button',
                        class: `btn sm ${mailFilter === k ? 'primary' : 'ghost'}`,
                        onclick: () => { mailFilter = k; void renderRoster(seq); },
                    }, lbl),
                ),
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
                    : [h('div', { class: 'tw-task-desc', style: 'text-align:center;padding:18px' }, '邮箱暂无消息；队长与队员在任务交接、复核或受阻时会自动互通。')]),
            ),
            h('div', { class: 'tw-form' },
                h('div', { class: 'tw-form-row' }, toSel, kindSel, msgInput, h('button', { type: 'button', class: 'btn sm primary', onclick: () => void doSend() }, icon('send'), '发送')),
            ),
        );
    }

    async function renderTrajectory(seq) {
        const res = await call('trajectory.query', sid, {
            type: trajType === 'all' ? '' : trajType,
            status: trajType === 'error' ? 'error' : '',
            search: trajSearch,
            limit: 160,
        });
        if (seq !== loadSeq) return;
        const st = res?.stats || {};
        const cs = res?.cacheSavings || {};
        const cd = res?.cacheDiag || null;
        const an = res?.analytics || null;
        const ralph = res?.ralph || null;
        const plugins = Array.isArray(res?.plugins) ? res.plugins : [];
        const items = Array.isArray(res?.items) ? res.items : [];

        const kpis = h('div', { class: 'tw-kpis' },
            h('div', { class: 'tw-kpi' },
                h('span', { class: 'tw-kpi-lbl' }, '前缀缓存命中率'),
                h('span', { class: 'tw-kpi-val' }, cs.totalInputTokens > 0 ? `${cs.hitPct}%` : (st.avgCacheHitPct != null ? `${st.avgCacheHitPct}%` : '—')),
                h('span', { class: 'tw-kpi-sub' }, cs.savedUsd > 0 ? `估算节省 $${cs.savedUsd.toFixed(4)}` : (res?.isDeepSeek ? 'DeepSeek KV Cache' : 'Prefix Cache')),
            ),
            h('div', { class: 'tw-kpi' },
                h('span', { class: 'tw-kpi-lbl' }, '模型调用 / 轨迹事件'),
                h('span', { class: 'tw-kpi-val' }, `${st.llmCalls || 0} / ${st.totalEvents || 0}`),
                h('span', { class: 'tw-kpi-sub' }, res?.model || '—'),
            ),
            h('div', { class: 'tw-kpi' },
                h('span', { class: 'tw-kpi-lbl' }, '工具执行 / 错误'),
                h('span', { class: 'tw-kpi-val' }, `${st.toolCalls || 0} / ${st.toolErrors || 0}`),
                h('span', { class: 'tw-kpi-sub' }, 'Append-Only JSONL'),
            ),
            h('div', { class: 'tw-kpi' },
                h('span', { class: 'tw-kpi-lbl' }, '子代理 / 团队事件'),
                h('span', { class: 'tw-kpi-val' }, `${st.subagents || 0} / ${st.teamEvents || 0}`),
                h('span', { class: 'tw-kpi-sub' }, '含 subagent_fork'),
            ),
            h('div', { class: 'tw-kpi' },
                h('span', { class: 'tw-kpi-lbl' }, 'Ralph 迭代状态'),
                h('span', { class: 'tw-kpi-val' }, ralph ? `${ralph.round}/${ralph.maxRounds}` : '未启动'),
                h('span', { class: 'tw-kpi-sub' }, ralph ? ({ active: '收敛迭代中', converged: '已收敛通过 ✓', exhausted: '已达上限', stopped: '已停止' }[ralph.status] || ralph.status) : '全新上下文闭环'),
            ),
        );

        // Ralph 迭代纠错控制区
        const rGoalIn = h('input', { class: 'input', value: ralphGoalDraft, placeholder: '固定总目标（例：修复所有失败单测直至 npm test 退出码为 0）' });
        const rCmdIn = h('input', { class: 'input mono', placeholder: '确定性验收命令（可选，如 npm test）', style: 'max-width:210px' });
        const rMaxIn = h('input', { class: 'input mono', type: 'number', value: '5', min: '1', max: '15', style: 'max-width:74px', title: '最大迭代轮次' });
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
                h('button', {
                    type: 'button',
                    class: 'btn sm ghost',
                    onclick: async () => {
                        try { await call('ralph.stop', sid, '用户在工作台停止'); toast('已停止 Ralph 迭代循环', 'info', 1800); await render(); }
                        catch (e) { errorToast(e); }
                    },
                }, icon('stop'), '停止 Ralph'),
            )
            : h('div', { class: 'tw-form' },
                h('div', { style: 'font-size:12px;font-weight:600;color:var(--ink)' }, 'Ralph 持久化迭代纠错（固定目标 + 每轮全新干净上下文 + 结构化交接简报）'),
                h('div', { class: 'tw-form-row' },
                    rGoalIn, rCmdIn, rMaxIn,
                    h('button', {
                        type: 'button',
                        class: 'btn sm primary',
                        onclick: async () => {
                            const g = rGoalIn.value.trim();
                            if (!g) { toast('请填写 Ralph 迭代目标', 'warn', 1600); return; }
                            try {
                                await call('ralph.start', sid, {
                                    goal: g,
                                    checkCommand: rCmdIn.value.trim(),
                                    maxRounds: Number(rMaxIn.value) || 5,
                                    autoRun: true,
                                });
                                toast('已启动 Ralph 迭代纠错第 1 轮', 'ok', 2000);
                                closeDlg?.();
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('play'), '启动 Ralph'),
                ),
            );

        // 过滤栏与导出按钮
        const searchIn = h('input', { class: 'input', value: trajSearch, placeholder: '筛选轨迹摘要 / 工具名 / 角色…', style: 'max-width:220px' });
        searchIn.addEventListener('change', () => { trajSearch = searchIn.value.trim(); void renderTrajectory(seq); });
        const filterChips = [
            ['all', '全部'], ['llm', '模型'], ['tool', '工具'], ['subagent', '子代理'], ['team', '团队'], ['ralph', 'Ralph'], ['cache', '缓存断层'], ['error', '仅错误'],
        ];
        const filterBar = h('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' },
            ...filterChips.map(([k, lbl]) => h('button', {
                type: 'button',
                class: `btn sm ${trajType === k ? 'primary' : 'ghost'}`,
                onclick: () => { trajType = k; void renderTrajectory(seq); },
            }, lbl)),
            searchIn,
            h('span', { class: 'grow' }),
            h('button', {
                type: 'button',
                class: 'btn sm ghost',
                onclick: async () => {
                    try {
                        const exp = await call('trajectory.export', sid, 'markdown');
                        await copyText(exp.content);
                        toast('已复制 Markdown 执行轨迹报告', 'ok', 1800);
                    }
                    catch (e) { errorToast(e); }
                },
            }, icon('copy'), '复制 MD'),
            h('button', {
                type: 'button',
                class: 'btn sm ghost',
                title: '下载执行轨迹报告为本地 .md 文件',
                onclick: async () => {
                    try {
                        const exp = await call('trajectory.export', sid, 'markdown');
                        downloadTextFile(exp.filename || 'trajectory.md', exp.content, 'text/markdown;charset=utf-8');
                        toast(`已下载 ${exp.filename || 'trajectory.md'}`, 'ok', 1800);
                    }
                    catch (e) { errorToast(e); }
                },
            }, icon('download'), '下载 MD'),
            h('button', {
                type: 'button',
                class: 'btn sm ghost',
                onclick: async () => {
                    try {
                        const exp = await call('trajectory.export', sid, 'jsonl');
                        downloadTextFile(exp.filename || 'trajectory.jsonl', exp.content, 'application/x-ndjson;charset=utf-8');
                        toast(`已下载 ${exp.filename || 'trajectory.jsonl'}`, 'ok', 1800);
                    }
                    catch (e) { errorToast(e); }
                },
            }, icon('code'), '下载 JSONL'),
        );

        const timeline = h('div', { class: 'tw-timeline' },
            ...(items.length
                ? [...items].reverse().map(ev =>
                    h('div', { class: 'tw-ev' },
                        h('span', { class: 'tw-ev-seq' }, `#${ev.seq}`),
                        h('span', { class: 'tw-ev-time' }, fmtClock(ev.ts)),
                        h('span', { class: `tw-badge ${evTone(ev)}` }, ev.type),
                        h('span', { class: 'tw-badge' }, ev.actor),
                        h('span', { class: 'tw-ev-sum', title: ev.summary }, ev.summary),
                        ev.ms != null ? h('span', { class: 'tw-task-ver' }, `${ev.ms}ms`) : null,
                        ev.type === 'turn.start' && Number.isInteger(ev.turnIndex)
                            ? h('button', {
                                type: 'button',
                                class: 'btn sm ghost',
                                title: '从这一轮分叉出一条新会话，尝试另一条解法路径',
                                onclick: async () => {
                                    try {
                                        const forked = await call('trajectory.forkTurn', sid, ev.turnIndex);
                                        toast('已从该轮分叉创建新会话', 'ok', 1800);
                                        closeDlg?.();
                                        if (forked?.id && onOpenSession)
                                            onOpenSession(forked.id);
                                    }
                                    catch (e) { errorToast(e); }
                                },
                            }, '分叉')
                            : null,
                    ),
                )
                : [h('div', { class: 'tw-task-desc', style: 'text-align:center;padding:18px' }, '当前条件下暂无轨迹事件。')]),
        );

        const pluginBox = plugins.length
            ? h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
                h('b', { style: 'font-size:12px;color:var(--muted)' }, `DeepSeek Harness 可逆插件微内核（${plugins.length} 个已注册模块）`),
                h('div', { class: 'tw-plugins' }, ...plugins.map(p =>
                    h('div', { class: 'tw-plugin' },
                        h('div', { style: 'display:flex;flex-direction:column;gap:2px;min-width:0' },
                            h('b', { style: 'font-size:12px;color:var(--ink)' }, p.name),
                            h('small', { style: 'font-size:11px;color:var(--muted)' }, `触发 ${p.calls} 次 · 错误 ${p.errors}`),
                        ),
                        h('button', {
                            type: 'button',
                            class: `btn sm ${p.enabled ? 'primary' : 'ghost'}`,
                            onclick: async () => {
                                try {
                                    await call('trajectory.togglePlugin', sid, p.id, !p.enabled);
                                    await renderTrajectory(seq);
                                }
                                catch (e) { errorToast(e); }
                            },
                        }, p.enabled ? '已启用' : '已停用'),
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
                        h('div', { class: 'tw-an-head' }, h('b', null, '工具耗时 & 错误率 Top 5')),
                        h('div', { class: 'tw-preset-roles' }, ...an.tools.slice(0, 5).map(t =>
                            h('span', { class: `tw-badge ${t.errors > 0 ? 'warn' : ''}`, title: `平均 ${t.avgMs}ms · 峰值 ${t.maxMs}ms · 累计 ${t.totalMs}ms` },
                                `${t.name} ×${t.calls} · ${t.avgMs}ms${t.errors ? ` (${t.errors}错)` : ''}`),
                        )),
                    )
                    : null,
                an.actors?.length > 1
                    ? h('div', { class: 'tw-an-block' },
                        h('div', { class: 'tw-an-head' }, h('b', null, '执行体分布（Captain / 队员）')),
                        h('div', { class: 'tw-preset-roles' }, ...an.actors.slice(0, 6).map(a =>
                            h('span', { class: 'tw-badge info' },
                                `${a.actor}: ${a.events}事件${a.toolCalls ? `/${a.toolCalls}工具` : ''}${a.cacheHitPct != null ? ` · ${a.cacheHitPct}%缓存` : ''}`),
                        )),
                    )
                    : null,
            )
            : null;

        bodyEl.replaceChildren(kpis, cacheDiagCard, analyticsCard, ralphCard, filterBar, timeline, pluginBox);
    }

    const modalRoot = h('div', { class: 'tw-modal' }, tabBar, bodyEl);
    activeWorkbench = { sid, scheduleRefresh };
    closeDlg = openDialog({
        title: '多智能体协作团队 & DeepSeek Harness 工作台',
        message: '共享任务 DAG · 乐观锁 CAS 认领 · 队员邮箱 · Append-Only 执行轨迹 · Ralph 持久化迭代',
        wide: true,
        body: modalRoot,
        onClose: () => {
            if (refreshTimer) clearTimeout(refreshTimer);
            if (activeWorkbench?.sid === sid) activeWorkbench = null;
        },
    });
    void render();
    return closeDlg;
}
