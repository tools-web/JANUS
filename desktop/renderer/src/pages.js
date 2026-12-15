import { call } from './api.js';
import { S } from './state.js';
import { ago, h, icon, iconBtn, isRemote, locLabel, locName } from './dom.js';
import { confirmDialog, errorToast, openDialog, showMenu, toast } from './ui.js';
import { MODES } from './composer.js';
import { workspaceMenu } from './remote.js';
import { isLocalProfile, runnableProfiles } from './workflow-mode.js';
// ───────────────────────── 项目 ─────────────────────────
export function renderProjects(el, hk) {
    const filter = h('input', { class: 'input', type: 'search', placeholder: '搜索项目…', 'aria-label': '搜索项目' });
    const countBadge = h('span', { class: 'page-count' });
    const grid = h('div', { class: 'cards' });
    const draw = () => {
        const by = new Map();
        for (const s of S.sessions) {
            if (s.archivedAt)
                continue;
            const p = by.get(s.cwd) ?? { count: 0, updated: 0 };
            p.count++;
            p.updated = Math.max(p.updated, s.updated);
            by.set(s.cwd, p);
        }
        for (const r of S.prefs.recentProjects)
            if (!by.has(r))
                by.set(r, { count: 0, updated: 0 });
        const q = filter.value.trim().toLowerCase();
        const list = [...by].filter(([loc]) => !q || loc.toLowerCase().includes(q)).sort((a, b) => b[1].updated - a[1].updated);
        countBadge.textContent = `${list.length} 个项目`;
        grid.replaceChildren(...list.map(([loc, p]) => {
            const remote = isRemote(loc);
            const card = h('div', { class: 'pcard2', role: 'button', tabindex: 0, title: locLabel(loc), onclick: () => hk.newSession(loc) },
                h('div', { class: 'top' },
                    h('span', { class: `pcard-ic${remote ? ' remote' : ''}` }, icon(remote ? 'server' : 'folder')),
                    h('div', { class: 'pcard-head-txt' },
                        h('div', { class: 'pcard-name-row' }, h('b', null, locName(loc)), remote ? h('span', { class: 'badge' }, 'SSH') : null),
                        h('div', { class: 'path' }, locLabel(loc))),
                    iconBtn('more', '更多', e => {
                        e.stopPropagation();
                        projectMenu(e.currentTarget, loc, hk);
                    }, 'sm')),
                h('div', { class: 'pcard-meta' },
                    h('span', null, p.count ? `${p.count} 条会话` : '还没有会话'),
                    p.updated ? h('span', null, `· 最近活动 ${ago(p.updated)}`) : null),
                h('div', { class: 'foot pcard-actions' },
                    h('button', { class: 'btn sm pcard-start', type: 'button', onclick: e => { e.stopPropagation(); hk.newSession(loc); } }, icon('compose'), '新建会话'),
                    h('button', { class: 'btn sm ghost', type: 'button', title: '编辑项目说明（SOLO.md）', onclick: e => { e.stopPropagation(); void editInstructions(loc); } }, icon('file'), 'SOLO.md'),
                    h('span', { class: 'grow' }),
                    iconBtn('code', remote ? '用编辑器打开（Remote-SSH）' : '用编辑器打开', e => { e.stopPropagation(); hk.editor(loc); }, 'sm'),
                    remote ? null : iconBtn('folder', '在资源管理器中打开', e => { e.stopPropagation(); hk.reveal(loc); }, 'sm')));
            return card;
        }));
        if (!list.length)
            grid.append(h('div', { class: 'empty' }, q ? '没有匹配的项目。' : '还没有项目。打开一个本机文件夹，或者连接 SSH 服务器上的目录。'));
    };
    filter.addEventListener('input', draw);
    const add = h('button', { class: 'btn primary' }, icon('plus'), '添加项目');
    add.addEventListener('click', () => workspaceMenu(add, { current: '', pick: loc => hk.newSession(loc), openFolder: () => hk.pickProject(), addServer: () => hk.addServer() }));
    el.replaceChildren(h('div', { class: 'page-view' }, h('div', { class: 'page-head' }, h('div', { class: 'page-head-copy' }, h('div', { class: 'page-head-title' }, h('h1', null, '项目'), countBadge), h('p', { class: 'lead' }, '本机文件夹和 SSH 服务器上的目录都可以作为项目。点一个项目开始新会话。')), h('div', { class: 'page-head-actions' }, h('label', { class: 'page-search-box' }, icon('search'), filter), add)), grid));
    draw();
}
function projectMenu(at, loc, hk) {
    const remote = isRemote(loc);
    showMenu(at, [
        { header: locLabel(loc) },
        { label: '新建会话', icon: 'plus', onClick: () => hk.newSession(loc) },
        { label: '在独立工作树中新建会话…', icon: 'branch', onClick: () => hk.newWorktree(loc) },
        { label: '编辑项目说明（SOLO.md）…', icon: 'file', onClick: () => void editInstructions(loc) },
        { sep: true },
        remote ? { label: '用编辑器打开（Remote-SSH）', icon: 'code', onClick: () => hk.editor(loc) } : { label: '在资源管理器中打开', icon: 'folder', onClick: () => hk.reveal(loc) },
        ...(remote ? [] : [{ label: '用编辑器打开', icon: 'code', onClick: () => hk.editor(loc) }]),
        { sep: true },
        { label: '从列表中移除', icon: 'x', onClick: () => hk.forget(loc) },
    ], { width: 280 });
}
/** 编辑项目根目录的 SOLO.md（SSH 项目直接改服务器上的文件） */
export async function editInstructions(loc) {
    try {
        const m = await call('memory.get', loc);
        const ta = h('textarea', { class: 'textarea', style: 'min-height: 300px', placeholder: '这个项目的构建 / 测试命令、架构、约定……（也可以在会话里输入 /init 让 JANUS 自动生成）' });
        ta.value = m.project;
        const close = openDialog({
            title: `${locName(loc)} 的项目说明`,
            message: `${m.projectPath}\nJANUS 每次在这个项目里开会话都会读它（同目录的 AGENTS.md、CLAUDE.md 也会读）。`,
            wide: true,
            body: h('div', null, ta, h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: () => close() }, '取消'), h('button', { class: 'btn primary', onclick: async () => {
                    try {
                        await call('memory.save', 'project', loc, ta.value);
                        toast('已保存');
                        close();
                    }
                    catch (e) {
                        errorToast(e);
                    }
                } }, '保存'))),
        });
        ta.focus();
    }
    catch (e) {
        errorToast(e);
    }
}
// ───────────────────────── 定时任务 ─────────────────────────
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
export function describeSchedule(s) {
    if (s.kind === 'daily')
        return `每天 ${s.time}`;
    if (s.kind === 'weekly')
        return `每周${s.days.slice().sort().map(d => WEEK[d]).join('、')} ${s.time}`;
    if (s.kind === 'interval')
        return `每 ${s.hours} 小时`;
    return `${new Date(s.at).toLocaleString()}（一次）`;
}
function when(t) {
    if (!t)
        return '—';
    const d = new Date(t);
    const today = new Date();
    const same = d.toDateString() === today.toDateString();
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toDateString() === d.toDateString();
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (t < Date.now())
        return '即将运行';
    return same ? `今天 ${hm}` : tomorrow ? `明天 ${hm}` : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}
export async function renderTasks(el, hk) {
    const list = h('div', { class: 'tlist' });
    const draw = async () => {
        let tasks = [];
        try {
            tasks = await call('tasks.list');
        }
        catch (e) {
            errorToast(e);
        }
        const taskStatusBadge = (t) => {
            const st = typeof t.lastStatus === 'string' ? t.lastStatus.trim().toLowerCase() : '';
            if (st === 'starting') return h('span', { class: 'badge wf-badge-starting' }, '启动中');
            if (st === 'resumed' || st === 'resuming') return h('span', { class: 'badge wf-badge-resumed' }, '断点恢复');
            if (st === 'running') return h('span', { class: 'badge accent' }, '运行中');
            if (st === 'done' || st === 'completed' || st === 'succeeded') return h('span', { class: 'badge green' }, '上次成功');
            if (st === 'error' || st === 'failed') return h('span', { class: 'badge red', title: t.lastError || '' }, '上次失败');
            if (st === 'cancelled' || st === 'canceled') return h('span', { class: 'badge wf-badge-cancelled', title: t.lastError || '' }, '上次已取消');
            if (st === 'stopped' || st === 'aborted') return h('span', { class: 'badge wf-badge-stopped', title: t.lastError || '' }, '上次已停止');
            if (st === 'incomplete') return h('span', { class: 'badge', title: t.lastError || '' }, '上次没做完');
            if (st === 'skipped') return h('span', { class: 'badge', title: t.lastCheckOut ? `前置检查输出：${t.lastCheckOut}` : '前置检查没通过' }, '上次跳过 · 没有新情况');
            return null;
        };
        list.replaceChildren(...tasks.map(t => h('div', { class: 'trow', 'data-task': t.id, ...(t.lastStatus ? { 'data-status': t.lastStatus } : {}) }, h('div', { class: 'body' }, h('div', { class: 'name' }, t.name, !t.enabled ? h('span', { class: 'badge' }, '已暂停') : null, taskStatusBadge(t), t.runCap ? h('span', { class: 'badge', title: t.budgetTokens ? '这个任务自己设定的单次 token 上限' : `按过去 ${Math.min(10, t.runTokens?.length ?? 0)} 次正常运行用量的中位数 × 5 自动设定，到上限就停下、记为没做完` }, `单次上限 ${Math.round(t.runCap / 1000)}k`) : null), t.workflowId
            ? h('div', { class: 'prompt' }, h('span', { class: 'achip ag-purple' }, h('i'), '工作流'), ` ${t.workflowName ?? t.workflowId}${Object.values(t.workflowInputs ?? {}).filter(Boolean).length ? ` · ${Object.values(t.workflowInputs ?? {}).filter(Boolean).join(' / ').slice(0, 80)}` : ''}`)
            : h('div', { class: 'prompt' }, t.prompt), h('div', { class: 'meta' }, h('span', null, icon('calendar'), describeSchedule(t.schedule)), h('span', null, icon(isRemote(t.cwd) ? 'server' : 'folder'), locName(t.cwd)), h('span', null, icon('shield'), MODES.find(m => m.id === t.mode)?.label ?? t.mode), t.provider ? h('span', { title: '这个任务固定在这个模型服务上运行' }, icon('spark'), t.provider) : null, t.check ? h('span', { title: `前置检查：${t.check}\n退出码 0 才叫醒模型` }, icon('zap'), '有前置检查') : null, t.enabled ? h('span', null, icon('clock'), `下次：${when(t.nextRun)}`) : null, t.lastRun ? h('span', null, `上次：${ago(t.lastRun)}`) : null), t.lastError ? h('div', { class: 'prompt', style: 'color: var(--red)' }, t.lastError) : null), h('div', { class: 'side' }, t.lastSession ? h('button', { class: 'btn sm ghost', onclick: () => hk.openSession(t.lastSession) }, '查看结果') : null, h('button', { class: 'btn sm', title: '立即运行一次', onclick: async () => {
                try {
                    const sid = await call('tasks.run', t.id);
                    if (!sid) {
                        toast('前置检查没通过（没有新情况），这次跳过了');
                        void draw();
                        return;
                    }
                    toast('已开始运行');
                    hk.openSession(sid);
                }
                catch (e) {
                    errorToast(e);
                }
            } }, icon('play'), '运行'), iconBtn('more', '更多', e => showMenu(e.currentTarget, [
            { label: '编辑', icon: 'edit', onClick: () => taskForm(t, draw) },
            { label: t.enabled ? '暂停' : '启用', icon: t.enabled ? 'stop' : 'play', onClick: async () => {
                    await call('tasks.save', { ...t, enabled: !t.enabled }).catch(errorToast);
                    void draw();
                } },
            { sep: true },
            { label: '删除', icon: 'trash', danger: true, onClick: async () => {
                    if (!(await confirmDialog({ title: `删除定时任务「${t.name}」？`, ok: '删除', danger: true })))
                        return;
                    await call('tasks.remove', t.id).catch(errorToast);
                    void draw();
                } },
        ], { width: 180 }), 'sm')))));
        if (!tasks.length)
            list.append(h('div', { class: 'empty' }, '还没有定时任务。例如每天早上 9 点让 JANUS 检查依赖更新、跑一遍测试、整理昨天的提交。需保持 JANUS 在后台运行（设置 → 常规 → 关闭后留在后台）。'));
    };
    el.replaceChildren(h('div', { class: 'page-view' }, h('div', { class: 'page-head' }, h('div', { class: 'page-head-copy' }, h('h1', null, '定时任务'), h('p', { class: 'lead' }, '到点自动运行提示词或工作流并通知；无人值守，需确认操作将自动拒绝。')), h('div', { class: 'page-head-actions' }, h('button', { class: 'btn primary', onclick: () => taskForm(null, draw) }, icon('plus'), '新建定时任务'))), list));
    await draw();
    return draw;
}
/** 新建 / 编辑定时任务 */
export function taskForm(t, done) {
    const name = h('input', { class: 'input', value: t?.name ?? '', placeholder: '每日依赖检查' });
    const prompt = h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 110px', placeholder: '检查依赖有没有安全更新；有的话升级并跑测试，测试通过就提交。' });
    prompt.value = t?.prompt ?? '';
    let loc = t?.cwd ?? S.prefs.recentProjects[0] ?? S.homeCwd;
    const locBtn = h('button', { class: 'wspick' });
    const drawLoc = () => locBtn.replaceChildren(icon(isRemote(loc) ? 'server' : 'folder'), h('span', null, loc ? locLabel(loc) : '选择项目…'), icon('down'));
    drawLoc();
    locBtn.addEventListener('click', () => workspaceMenu(locBtn, {
        current: loc,
        pick: l => {
            loc = l;
            drawLoc();
            if (wfs.length)
                void loadWfs();
        },
        openFolder: async () => {
            const dir = await call('project.pick');
            if (dir) {
                loc = dir;
                drawLoc();
                if (wfs.length)
                    void loadWfs();
            }
        },
        addServer: () => toast('先在 设置 → 连接 里添加服务器'),
    }));
    let sched = t?.schedule ?? { kind: 'daily', time: '09:00' };
    const time = h('input', { class: 'input', type: 'time', value: 'time' in sched ? sched.time : '09:00', style: 'width: 120px' });
    const hours = h('input', { class: 'input', type: 'number', min: '0.25', step: '0.25', value: sched.kind === 'interval' ? String(sched.hours) : '4', style: 'width: 100px' });
    const at = h('input', { class: 'input', type: 'datetime-local', style: 'width: 220px' });
    const atDefault = sched.kind === 'once' ? new Date(sched.at) : new Date(Date.now() + 3_600_000);
    at.value = new Date(atDefault.getTime() - atDefault.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    const days = new Set(sched.kind === 'weekly' ? sched.days : [1, 2, 3, 4, 5]);
    const daysEl = h('div', { class: 'days' });
    const drawDays = () => daysEl.replaceChildren(...WEEK.map((w, i) => h('button', { class: days.has(i) ? 'on' : '', onclick: () => {
            if (days.has(i))
                days.delete(i);
            else
                days.add(i);
            drawDays();
        } }, w)));
    drawDays();
    const whenRow = h('div', { style: 'display:flex; gap:8px; align-items:center; flex-wrap:wrap' });
    let kind = sched.kind;
    const drawWhen = () => whenRow.replaceChildren(...(kind === 'daily' ? [time] : kind === 'weekly' ? [daysEl, time] : kind === 'interval' ? [hours, h('span', { style: 'color: var(--muted)' }, '小时一次')] : [at]));
    const kindSeg = h('div', { class: 'seg' });
    const drawKind = () => kindSeg.replaceChildren(...[['daily', '每天'], ['weekly', '每周'], ['interval', '间隔'], ['once', '一次']].map(([k, l]) => h('button', { class: kind === k ? 'on' : '', onclick: () => {
            kind = k;
            drawKind();
            drawWhen();
        } }, l)));
    drawKind();
    drawWhen();
    const mode = h('select', { class: 'select' }, MODES.filter(m => m.id !== 'ask' && m.id !== 'direct').map(m => h('option', { value: m.id }, `${m.label} — ${m.desc}`)));
    mode.value = t?.mode && t.mode !== 'ask' && t.mode !== 'direct' ? t.mode : 'edits';
    // 在哪个模型上跑：默认服务（运行那一刻的），或指定某个服务（含本机模型，引擎没开会先自动拉起）
    const runnable = runnableProfiles(S.config);
    const modelSel = h('select', { class: 'select', 'aria-label': '定时任务使用的模型' },
        h('option', { value: '' }, `默认服务${S.config?.provider ? `（现在是 ${S.config.provider}）` : ''}`),
        runnable.map(p => h('option', { value: p.name }, `${p.name} · ${p.model}${isLocalProfile(p) ? '（本机）' : ''}`)),
        t?.provider && !runnable.some(p => p.name === t.provider) ? h('option', { value: t.provider }, `${t.provider}（已不可用）`) : null);
    modelSel.value = t?.provider ?? '';
    // 前置检查（参考 Agent-Autoloop）：没变化就不叫醒模型
    const check = h('input', { class: 'input', value: t?.check ?? '', placeholder: '可选，例如 python check_new.py', style: 'font-family: var(--mono)' });
    const checkField = h('div', { style: 'display:flex; flex-direction:column; gap:6px' }, check, h('div', { class: 'field-hint' }, '到点先在项目目录里跑这条命令（和 Agent 同一个 shell）：退出码 0 才叫醒模型，输出作为资料附在提示词后；非 0 就跳过这一次，不花 token。适合“有新题 / 新告警才处理”这类轮询。'));
    // 做什么：提示词，或者一个工作流（带输入）
    let what = t?.workflowId ? 'workflow' : 'prompt';
    let wfId = t?.workflowId ?? '';
    const wfInputs = { ...(t?.workflowInputs ?? {}) };
    let wfs = [];
    const wfSel = h('select', { class: 'select' });
    const wfFields = h('div', { class: 'wf-task-inputs' });
    const drawWfFields = () => {
        const w = wfs.find(x => x.id === wfId);
        wfFields.replaceChildren(...(w?.inputs ?? []).map(inp => {
            const el = inp.multiline
                ? h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 70px', placeholder: inp.placeholder ?? inp.label ?? inp.name })
                : h('input', { class: 'input', placeholder: inp.placeholder ?? inp.label ?? inp.name });
            el.value = wfInputs[inp.name] ?? '';
            el.addEventListener('input', () => (wfInputs[inp.name] = el.value));
            return h('div', { class: 'wf-ti' }, h('span', { class: 'lbl' }, inp.label || inp.name), el);
        }));
        if (w)
            wfFields.prepend(h('div', { class: 'field-hint' }, `${w.steps.length} 个步骤：${w.steps.map(x => x.title).join(' → ')}${w.steps.some(x => x.kind === 'approval') ? '。无人值守时“等我确认”的步骤会自动通过' : ''}`));
    };
    const loadWfs = async () => {
        try {
            wfs = await call('workflows.list', loc);
        }
        catch {
            wfs = [];
        }
        if (!wfs.some(w => w.id === wfId))
            wfId = wfs[0]?.id ?? '';
        wfSel.replaceChildren(...wfs.map(w => h('option', { value: w.id }, w.name)));
        wfSel.value = wfId;
        drawWfFields();
    };
    wfSel.addEventListener('change', () => {
        wfId = wfSel.value;
        drawWfFields();
    });
    const whatBody = h('div');
    const whatSeg = h('div', { class: 'seg' });
    const drawWhat = () => {
        whatSeg.replaceChildren(...[['prompt', '写提示词'], ['workflow', '运行工作流']].map(([k, l]) => h('button', { class: what === k ? 'on' : '', onclick: () => {
                what = k;
                drawWhat();
            } }, l)));
        whatBody.replaceChildren(what === 'prompt' ? prompt : h('div', { class: 'wf-task' }, wfSel, wfFields));
        if (what === 'workflow' && !wfs.length)
            void loadWfs();
    };
    drawWhat();
    const close = openDialog({
        title: t ? '编辑定时任务' : '新建定时任务',
        wide: true,
        body: h('div', null, h('div', { class: 'form-grid' }, h('label', null, '名称'), name, h('label', null, '项目'), h('div', null, locBtn), h('label', null, '让 JANUS 做'), h('div', { style: 'display:flex; flex-direction:column; gap:8px' }, whatSeg, whatBody), h('label', null, '频率'), kindSeg, h('label', null, '时间'), whenRow, h('label', null, '前置检查'), checkField, h('label', null, '权限模式'), mode, h('label', null, '模型'), modelSel), h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: () => close() }, '取消'), h('button', { class: 'btn primary', onclick: async () => {
                sched = kind === 'daily' ? { kind, time: time.value } : kind === 'weekly' ? { kind, time: time.value, days: [...days] } : kind === 'interval' ? { kind, hours: Number(hours.value) } : { kind, at: new Date(at.value).getTime() };
                const wf = what === 'workflow' ? wfs.find(w => w.id === wfId) : undefined;
                if (what === 'workflow' && !wf)
                    return errorToast('请选择一个工作流');
                const missing = wf?.inputs.find(i => i.required && !wfInputs[i.name]?.trim());
                if (missing)
                    return errorToast(`请填写「${missing.label || missing.name}」`);
                const input = {
                    id: t?.id, name: name.value || wf?.name || '', cwd: loc, prompt: wf ? '' : prompt.value, schedule: sched, mode: mode.value, provider: modelSel.value, check: check.value, enabled: t?.enabled ?? true,
                    workflowId: wf?.id, workflowName: wf?.name, workflowInputs: wf ? Object.fromEntries(wf.inputs.map(i => [i.name, wfInputs[i.name] ?? ''])) : undefined,
                };
                try {
                    await call('tasks.save', input);
                    toast('已保存');
                    close();
                    done();
                }
                catch (e) {
                    errorToast(e);
                }
            } }, '保存'))),
    });
    name.focus();
}
