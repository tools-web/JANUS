import { createWorkspaceSplitter } from './workspace-splitter.js';
import { answerOutcome, displayFlagLiteral, isFlagContext, projectResultRows } from './result-rows.js';
import { renderTurnAcceptance, turnAcceptance } from './turn-acceptance.js';
import { boardHandoffControl } from './board-handoff.js';
import { downloadWriteup } from './result-writeup.js';
import { ResultTitleStore } from './result-title-store.js';
import { displayTopicResolver } from './result-rows.js';
import { sessionProgress, workflowProgress } from './session-progress.js';
import { call } from './api.js';
import { S, currentLoc, currentView } from './state.js';
import { ago, debounce, enter, h, icon, iconBtn, isRemote, slide } from './dom.js';
import { FlowView, flowEdges } from './flow.js';
import { renderDiff, toolName } from './transcript.js';
import { confirmDialog, errorToast, openDialog, promptDialog, showMenu, toast } from './ui.js';
import { highlight, markdown } from './markdown.js';
import { agentInfo } from './workflows.js';
import { openSettings } from './settings-gateway.js';
import { indexChildrenByParent } from './task-index.js';
import { OcrReviewSection } from './ocr-review.js';
import { domainForWorkflow, orderActivityTabs } from './workbench-domains.js';
import { autoFollowTarget, workbenchNavigation } from './workbench-tabs.js';
import { ExplorationPanel } from './exploration-panel.js';
import { createOpsCockpit } from './ops-cockpit.js';
/** 活动记录里一步的执行依据：[图标, 文字, 样式] */
const NOTE_LABEL = { goal: '目标', answer: '答案', fact: '已确认', hypothesis: '假设', flag: 'flag' };
/** 2.6.71：源码文件预览内按行实时搜词（返回 1-based 命中行号数组） */
export function findMatchingLines(text, query, maxHits = 250) {
    const q = String(query ?? '').trim().toLowerCase();
    if (!q || typeof text !== 'string' || !text)
        return [];
    const lines = text.split('\n');
    const hits = [];
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(q)) {
            hits.push(i + 1);
            if (hits.length >= maxHits)
                break;
        }
    }
    return hits;
}
/** 按题目（topic）分组：每组给出答案和关键证据，顺序按条目第一次出现（和 src/notes.js 的 evidenceBoard 同逻辑）。
 *  2.6.66：solved 只认真拿到结果的答案（answerOutcome）；只有「思路」的题 approach=true，不算已解。 */
function groupEvidence(items, includeOpenTopics = false, flagContext = false) {
    if (!items?.length)
        return [];
    const goals = items.filter(x => x.kind === 'goal');
    const order = [];
    const map = new Map();
    const title = (key) => key || (goals.length === 1 ? goals[0].text : '本次任务');
    for (const x of items) {
        const key = x.topic || '';
        if (!map.has(key)) {
            const g = { key, title: title(key), answers: [], evidence: [], openCount: 0, solved: false, approach: false, hasGoal: false };
            map.set(key, g);
            order.push(g);
        }
        const g = map.get(key);
        if (x.kind === 'goal')
            g.hasGoal = true;
        if (x.kind === 'answer' || x.kind === 'flag') {
            if (x.status !== 'ruled_out')
                g.answers.push(x);
            const outcome = answerOutcome(x, flagContext);
            if (outcome === 'solved')
                g.solved = true;
            else if (outcome === 'approach')
                g.approach = true;
        }
        else if (x.kind === 'fact' && x.status !== 'ruled_out' && x.evidence)
            g.evidence.push(x);
        else if (x.kind === 'hypothesis' && x.status === 'confirmed' && x.evidence)
            g.evidence.push(x);
        else if (x.kind === 'hypothesis' && x.status === 'open')
            g.openCount++;
    }
    return order.filter(g => g.hasGoal || g.answers.length || g.evidence.length || (includeOpenTopics && g.openCount));
}
// Notes and the session plan do not share durable task IDs. Associate a plan item
// only if its entire title identifies exactly one topic. Activity/tool labels and
// a lone remaining topic never prove which item is running.
function boardPlanStates(groups, todos, titleOf) {
    const aliases = new Map(), states = new Map();
    for (const { key } of groups) {
        for (const label of new Set([key, titleOf(key)].map(s => s.trim()))) {
            if (label) aliases.set(label, !aliases.has(label) || aliases.get(label) === key ? key : null);
        }
    }
    for (const todo of todos || []) {
        const key = aliases.get(String(todo.content || '').trim());
        if (!key || !['pending', 'in_progress', 'completed'].includes(todo.status)) continue;
        if (!states.has(key)) states.set(key, new Set());
        states.get(key).add(todo.status);
    }
    return states;
}
/** 这条会话的答案要不要以 flag 为准（比赛 / CTF、AWDP 工作流，或已经出现过真 flag） */
const flagContextOf = (st) => isFlagContext(st, ['ctf', 'awdp'].includes(domainForWorkflow(st?.workflow?.id)?.id));
const META_BOARD_TOPIC_RE = /^(?:总览|概览|汇总|总结|题单|总表|目录|整体进度|全局|比赛总览|任务总览|赛题总览|进度总览|总体|全部题目|全部|overview|summary|general|global|index|meta|all|backlog|status|dashboard|report|triage)$/i;
const boardStatuses = {
    solved: ['已解', 'ok'], candidate: ['候选', 'warn'], solving: ['解题中', 'run'], working: ['计划进行中', 'run'],
    approach: ['有思路', 'idea'], // 2.6.66：记了结论但没拿到 flag / 结果，只算做到这一步
    pausedPlan: ['上次计划在做', ''], planned: ['计划待办', ''], donePlan: ['计划项已完成', ''],
    hypothesis: ['假设待验证', ''], evidence: ['已有记录', ''], unknown: ['未记录进度', ''],
};
const campaignStatuses = new Map([
    ['working', ['已标记在做', 'run']], ['candidate', ['候选', 'warn']],
    ['blocked', ['受阻', 'warn']], ['todo', ['待做', '']], ['result_conflict', ['平台状态冲突，待核对', 'warn']],
]);
const NOTE_STATUS_TEXT = { confirmed: '已确认', ruled_out: '已排除', open: '待验证' };
/** 0.31 自由会话也画流程图：把主 Agent 的实际活动（工具调用、派子 Agent）实时拼成一张流程图。
 *  连续同一个工具合并成一个节点（用 ×N 显示次数，不触发重建），Task 单独成节点，当前步高亮，走过的连线点亮。 */
const trunc = (s, n) => (s && s.length > n ? s.slice(0, n) + '…' : (s || ''));
/** 活动图节点的副标题：操作的目标——路径取文件名（尾部），搜索/命令等取开头，让节点一眼看懂 */
const shortTarget = (s) => {
    const t = String(s ?? '').split('\n')[0].trim();
    if (!t)
        return '';
    if (/^[^\s"'`]*[\\/][^\s"'`]+$/.test(t))
        return t.length > 17 ? '…' + t.slice(-16) : t;
    return trunc(t, 17);
};
const firstLine = (s) => String(s ?? '').split('\n').map(l => l.trim()).find(Boolean) ?? '';
/** 笔记 id 前缀 = 记录它的那次 Notes 调用 id 的后 4 位（和 src/notes.js 的 idPrefix 一致），据此从证据找回原始调用 */
const notePrefix = (callId) => String(callId ?? '').replace(/[^A-Za-z0-9]/g, '').slice(-4).toLowerCase();
/** 内部实现说明 */
const READ_ONLY = new Set(['Read', 'LocalRead', 'Grep', 'Glob', 'RepoMap', 'ForensicsIndex', 'MobileForensics', 'WebFetch', 'WebSearch', 'Recall']);
const WRITES = new Set(['Edit', 'Write', 'MultiEdit', 'LocalEdit', 'LocalWrite', 'NotebookEdit']);
const isShell = (n) => /^(Bash|PowerShell|Shell)$/.test(n);
const fmtSec = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒` : `${Math.round(ms / 1000)} 秒`);
const mostCommon = (arr) => {
    const m = new Map();
    for (const x of arr)
        m.set(x, (m.get(x) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1])[0]?.[0];
};
export function diagnoseTrace(items, cwd) {
    const tools = (items ?? []).filter(i => i.kind === 'tool' && i.status !== 'running' && i.name !== 'TodoWrite' && i.name !== 'Notes' && i.name !== 'Task');
    if (tools.length < 3)
        return [];
    const found = [];
    // ① 重复调用：中间没改过东西，却用同样的参数又调了一次（读同一个文件、同样的搜索、同一条命令）
    const fileOf = (i) => i.input?.file_path ?? i.input?.path ?? '';
    const seen = new Map();
    const reps = new Map();
    for (const i of tools) {
        if (WRITES.has(i.name)) {
            const f = fileOf(i);
            for (const [k, r] of seen)
                if (r.shell || (f && r.file === f))
                    seen.delete(k);
            continue;
        }
        if (!READ_ONLY.has(i.name) && !isShell(i.name))
            continue;
        const k = `${i.name} ${JSON.stringify(i.input ?? i.label ?? '')}`;
        const r = seen.get(k);
        if (r) {
            if (!reps.has(k))
                reps.set(k, [r.first]);
            reps.get(k).push(i);
        }
        else
            seen.set(k, { first: i, file: fileOf(i), shell: isShell(i.name) });
    }
    for (const g of [...reps.values()].sort((a, b) => b.length - a.length).slice(0, 3)) {
        const n = g[0].name;
        found.push({ kind: 'repeat', icon: 'refresh', title: `${toolName(n)} 重复了 ${g.length} 次`, detail: trunc(g[0].label || '', 60), tip: n === 'Read' || n === 'LocalRead' ? '文件中间没改过却又读了一遍——上次读到的内容还在上下文里，可以直接用。' : isShell(n) ? '同一条命令中间没改动又跑了一遍——先看上次的输出再决定下一步。' : '同样的搜索做了不止一次——上次的结果还在，可以直接用。', ids: g.map(i => i.id) });
    }
    // ② 成串失败：同一个工具失败 3 次以上
    const byTool = new Map();
    for (const i of tools.filter(i => i.status === 'error' || i.status === 'denied')) {
        if (!byTool.has(i.name))
            byTool.set(i.name, []);
        byTool.get(i.name).push(i);
    }
    for (const [n, g] of [...byTool].filter(([, g]) => g.length >= 3).sort((a, b) => b[1].length - a[1].length).slice(0, 2)) {
        const why = mostCommon(g.map(i => i.display).filter(Boolean));
        const tip = g.every(i => i.status === 'denied') ? '一直被拒绝 / 拦下——检查权限模式或规则，别反复尝试同一个操作。'
            : READ_ONLY.has(n) || WRITES.has(n) ? `多半是路径不对——当前工作目录是 ${cwd || '（未知）'}，先用查找文件确认真实路径。`
                : isShell(n) ? '同类命令反复失败——先读报错找根因，别换着参数硬试。' : '同一个工具反复失败——先弄清失败原因再继续。';
        found.push({ kind: 'fail', icon: 'x', title: `${toolName(n)} 失败了 ${g.length} 次`, detail: why ? `常见原因：${trunc(why, 40)}` : trunc(g[0].label || '', 60), tip, ids: g.map(i => i.id) });
    }
    // ③ 连续失败：一连串调用都失败，没换思路
    let streak = [], best = [];
    for (const i of tools) {
        if (i.status === 'error' || i.status === 'denied') {
            streak.push(i);
            if (streak.length > best.length)
                best = streak.slice();
        }
        else
            streak = [];
    }
    if (best.length >= 4)
        found.push({ kind: 'fail', icon: 'alert', title: `连续失败 ${best.length} 次`, detail: best.slice(0, 5).map(i => toolName(i.name)).join(' → '), tip: '一连串调用都失败了——停下来找共同原因（工作目录？权限？前提不成立？），换个思路。', ids: best.map(i => i.id) });
    // ④ 慢步骤：单次 20 秒以上
    for (const i of tools.filter(i => (i.ms ?? 0) >= 20000).sort((a, b) => b.ms - a.ms).slice(0, 2)) {
        const n = i.name;
        found.push({ kind: 'slow', icon: 'clock', title: `${toolName(n)} 用了 ${fmtSec(i.ms)}`, detail: trunc(i.label || '', 60), tip: n === 'Glob' || n === 'Grep' ? '搜索范围太大（可能扫了整个用户目录）——缩小路径，或先确认工作目录对不对。' : isShell(n) ? '这条命令跑了很久——长任务可以放后台，或者限制输出 / 加超时。' : '这一步很慢——看看能不能缩小范围或换个更快的办法。', ids: [i.id] });
    }
    // ⑤ 大文件整篇读取过多：浪费上下文窗口（建议先用 RepoMap / Grep 定位行号再分段 Read）
    const heavyReads = tools.filter(i => (i.name === 'Read' || i.name === 'LocalRead') && !i.input?.offset && !i.input?.limit && /\b(\d+)\s*行/.test(String(i.display ?? '')) && Number(/\b(\d+)\s*行/.exec(String(i.display))?.[1]) >= 400);
    if (heavyReads.length >= 3) {
        found.push({ kind: 'repeat', icon: 'map', title: `${heavyReads.length} 次整篇读取大文件（≥400 行）`, detail: heavyReads.slice(0, 3).map(i => trunc(i.label || '', 28)).join(' · '), tip: '大文件反复整篇读入会快速撑爆上下文——建议先用 RepoMap（代码地图）或 Grep 找准行号，再按 offset/limit 分段读取。', ids: heavyReads.map(i => i.id) });
    }
    // ⑥ 修改代码后没有运行命令验证
    const lastWriteIdx = tools.reduce((acc, t, idx) => (WRITES.has(t.name) && t.status === 'done' ? idx : acc), -1);
    if (lastWriteIdx >= 0 && !tools.slice(lastWriteIdx + 1).some(t => isShell(t.name) && t.status === 'done')) {
        const recentWrites = tools.slice(Math.max(0, lastWriteIdx - 2), lastWriteIdx + 1).filter(t => WRITES.has(t.name));
        found.push({ kind: 'fail', icon: 'shield', title: '修改文件后尚未运行验证命令', detail: recentWrites.map(i => trunc(i.label || '', 32)).join(' · '), tip: '改完代码建议跑一次测试、构建或脚本自测，确认改动真正生效且没引入回归。', ids: recentWrites.map(i => i.id) });
    }
    return found;
}
/** 一次工具调用放进步骤列表：连续同一个工具合并成一个节点（×N），Task 每次单独一个节点 */
function pushTool(list, it) {
    const stt = it.status === 'running' ? 'running' : (it.status === 'error' || it.status === 'denied') ? 'failed' : 'done';
    const last = list[list.length - 1];
    if (last && it.name !== 'Task' && last._name === it.name) {
        last.visits++;
        last.ids.push(it.id);
        last.status = stt === 'running' ? 'running' : (last.status === 'failed' || stt === 'failed') ? 'failed' : 'done';
        return;
    }
    const kind = it.name === 'Task'
        ? 'parallel'
        : it.name === 'AgentTeam'
            ? 'team'
            : it.name === 'RalphCheck'
                ? 'ralph'
                : /^(Bash|PowerShell|Shell)$/.test(it.name)
                    ? 'command'
                    : 'agent';
    const nm = toolName(it.name);
    const atype = it.name === 'Task' ? String(it.input?.subagent_type || 'explore') : undefined;
    const ai = atype ? agentInfo(atype) : null;
    list.push({ id: it.id, kind, title: it.name === 'Task' && it.label ? `${nm}：${trunc(it.label, 18)}` : nm, sub: ai?.label ?? shortTarget(it.label), status: stt, visits: 1, ids: [it.id], color: ai?.color, _name: it.name, _agent: ai?.label });
}
const ACTIVITY_FLOW_MAX_TRUNK = 80;
export function activityFlow(items, running) {
    const all = items ?? [];
    const isMain = (i) => i.kind === 'tool' && !i.parentId && i.name !== 'TodoWrite' && i.name !== 'Notes';
    let mainCount = 0;
    for (const i of all)
        if (isMain(i))
            mainCount++;
    if (mainCount < 3)
        return null;
    // 多轮会话：至少两轮都有工具活动时，每一轮前面插一个“你的消息”节点，长会话一眼分得清哪轮做了什么
    let turnsWithWork = 0, curHas = false;
    for (const i of all) {
        if (i.kind === 'user' && !i.step) {
            if (curHas)
                turnsWithWork++;
            curHas = false;
        }
        else if (isMain(i))
            curHas = true;
    }
    if (curHas)
        turnsWithWork++;
    const markTurns = turnsWithWork >= 2;
    const steps = [];
    let pendingTurn = null;
    for (const it of all) {
        if (it.kind === 'user' && !it.step) {
            pendingTurn = markTurns ? it : null;
            continue;
        }
        if (!isMain(it))
            continue;
        if (pendingTurn) {
            steps.push({ id: pendingTurn.id, kind: 'turn', title: trunc(firstLine(pendingTurn.text), 16) || '你的消息', ids: [pendingTurn.id], _name: '' });
            pendingTurn = null;
        }
        pushTool(steps, it);
    }
    // 0.99.28：超长会话把更早的主干步骤折成一个汇总节点（保留最近 80 步），避免流程图膨胀到近千节点卡死渲染进程
    if (steps.length > ACTIVITY_FLOW_MAX_TRUNK) {
        const dropCount = steps.length - ACTIVITY_FLOW_MAX_TRUNK;
        const dropped = steps.splice(0, dropCount);
        const droppedVisits = dropped.reduce((n, s) => n + (s.visits || 1), 0);
        const droppedStatus = dropped.some(s => s.status === 'running') ? 'running' : dropped.some(s => s.status === 'failed') ? 'failed' : 'done';
        steps.unshift({
            id: `${dropped[0].id}:earlier`,
            kind: 'agent',
            title: `… 更早 ${droppedVisits} 步`,
            sub: `已折叠 ${dropped.length} 个节点`,
            status: droppedStatus,
            visits: 1,
            ids: dropped.flatMap(s => s.ids ?? []),
            _name: '',
        });
    }
    // 0.33 子 Agent 的步骤画成侧枝：从 Task 节点分出去，走完汇回主干的下一步（侧枝太长就把中间折成一个“… 还有 N 步”）
    const keptTasks = new Set();
    for (const s of steps)
        if (s._name === 'Task')
            keptTasks.add(s.id);
    const subsOf = new Map();
    if (keptTasks.size) {
        for (const it of all)
            if (it.kind === 'tool' && it.parentId && keptTasks.has(it.parentId) && it.name !== 'TodoWrite' && it.name !== 'Notes') {
                let arr = subsOf.get(it.parentId);
                if (!arr) {
                    arr = [];
                    subsOf.set(it.parentId, arr);
                }
                arr.push(it);
            }
    }
    const trunkN = steps.length;
    for (let t = 0; t < trunkN; t++) {
        const T = steps[t];
        const subs = T._name === 'Task' ? subsOf.get(T.id) : undefined;
        if (!subs?.length)
            continue;
        const br = [];
        for (const it of subs)
            pushTool(br, it);
        if (br.length > 9) {
            const hid = br.splice(4, br.length - 8);
            br.splice(4, 0, { id: `${hid[0].id}:more`, kind: 'agent', title: `… 还有 ${hid.reduce((n, s) => n + s.visits, 0)} 步`, status: hid.some(s => s.status === 'running') ? 'running' : hid.some(s => s.status === 'failed') ? 'failed' : 'done', visits: 1, ids: hid.flatMap(s => s.ids), _name: '' });
        }
        const join = t + 1 < trunkN ? steps[t + 1].id : 'end';
        br.forEach((s, k) => {
            s.next = k + 1 < br.length ? br[k + 1].id : join;
            s.sub ??= T._agent; // 侧枝步骤保留自己的目标副标题；没有就退回子 Agent 名
            s.color ??= T.color; // 侧枝步骤继承这个子 Agent 的专属色
        });
        T.branch = { to: br[0].id, label: T._agent, color: T.color };
        steps.push(...br);
    }
    if (steps.length > trunkN)
        steps[trunkN - 1].next = 'end';
    const out = steps.map(({ _name, _agent, ...s }) => s);
    const idxRun = out.map(s => s.status).lastIndexOf('running');
    const idx = idxRun >= 0 ? idxRun : trunkN - 1;
    // 走过的连线：源步骤已经做完（分出去的侧边只要侧枝开始了就算），通向结束的只在空闲时点亮
    const finished = (s) => Boolean(s) && s.status !== 'running';
    const path = flowEdges(out)
        .filter(e => (e.to < 0 ? !running && finished(out[e.from]) : e.side || finished(out[e.from])))
        .map(e => ({ from: e.from, to: e.to, label: e.label }))
        .sort((a, b) => (a.to === idx) - (b.to === idx));
    return { id: 'activity', isActivity: true, name: '活动流程', steps: out, path, active: Boolean(running) && idxRun >= 0, index: idx };
}
let nbArchOpen = false;
function notebookSection(notes, fresh, jump) {
    const all = notes?.items ?? [];
    if (!all.length)
        return null;
    const items = all.filter(x => !x.arch);
    const archived = all.filter(x => x.arch);
    const order = ['goal', 'flag', 'fact', 'hypothesis'];
    const by = (k) => items.filter(x => x.kind === k);
    const rows = [];
    for (const k of order) {
        const arr = by(k);
        if (!arr.length)
            continue;
        rows.push(h('h5', { class: 'nb-group' }, NOTE_LABEL[k]));
        for (const x of arr)
            rows.push(h('div', { class: `nb-item ${x.status === 'ruled_out' ? 'out' : x.status === 'confirmed' ? 'ok' : ''}${fresh ? fresh(x.id) : ''}` }, h('div', { class: 'nb-text' }, x.text, x.kind !== 'goal' && x.kind !== 'fact' ? h('span', { class: 'nb-badge' }, NOTE_STATUS_TEXT[x.status] ?? x.status) : null, jump ? iconBtn('target', '跳到对话里记录它的地方', () => jump(x.id), 'sm nb-loc') : null), x.evidence ? h('div', { class: 'nb-sub' }, `证据：${x.evidence}`) : null, x.reason ? h('div', { class: 'nb-sub' }, `原因：${x.reason}`) : null));
    }
    // 自动压缩：旧的死路 / 已验证假设被归档成摘要。单独折叠起来，让用户知道压缩发生了、东西没丢
    if (archived.length) {
        const archN = archived.reduce((n, x) => n + (Number((x.text.match(/已归档\s*(\d+)/) ?? [])[1]) || 1), 0);
        const archBody = h('div', { class: 'nb-arch-body', hidden: !nbArchOpen }, ...archived.map(x => h('div', { class: 'nb-item' }, h('div', { class: 'nb-text' }, x.text))));
        const archHead = h('button', { class: `nb-arch-head ${nbArchOpen ? 'open' : ''}`, title: '笔记太多时，旧的死路和已验证的假设会自动压缩归档，重点（目标/答案/证据）不动', onclick: () => {
                nbArchOpen = !nbArchOpen;
                slide(archBody, nbArchOpen);
                archHead.classList.toggle('open', nbArchOpen);
            } }, icon('right', 'chev'), icon('archive'), h('span', null, `已归档 ${archN} 条旧线索`), h('span', { class: 'grow' }), h('span', { class: 'nb-arch-hint' }, '压缩 · 未丢失'));
        rows.push(h('div', { class: 'nb-arch' }, archHead, archBody));
    }
    if (!rows.length)
        return null;
    const count = archived.length ? `${items.length} 条 · 归档 ${archived.length}` : `${items.length} 条`;
    return h('div', { class: 'panel-section' }, h('h4', null, icon('book'), '侦查笔记', h('span', { class: 'grow' }), h('span', { class: 'kbd' }, count)), h('div', { class: 'notebook' }, ...rows));
}

/** 0.17：会话里见过的 flag（verified/wrong/candidate），可一键复制。拿到 flag 是 CTF 的目标，放在任务页最上面。 */
// Never show a delayed copy failure (or its text) in another session or over a newer copy.
let lastCopyRequest = 0;
function copyFlag(text) {
    const request = ++lastCopyRequest, sid = currentView()?.sid, tab = S.panelTab;
    const from = document.activeElement, overlay = document.querySelector('.overlay');
    const current = () => request === lastCopyRequest && currentView()?.sid === sid && S.panelTab === tab;
    const manual = () => {
        if (!current() || document.querySelector('.overlay') !== overlay) return;
        // Don't steal focus if the user has already started typing elsewhere.
        if (document.activeElement !== from && document.activeElement?.matches?.('input,textarea,[contenteditable=true]')) {
            toast('未能复制，请重新点击复制按钮');
            return;
        }
        const field = h('textarea', { class:'input result-manual-copy', rows:5, readonly:'readonly',
            autocomplete:'off', spellcheck:'false', 'aria-label':'待复制原文', style:'width:100%;white-space:pre-wrap;overflow-wrap:anywhere;resize:vertical' });
        field.value = text;
        const close = openDialog({ title:'请手动复制', message:'系统剪贴板不可用。原文已全选，按 Ctrl+C 或右键复制。',
            body:h('div',null,field,h('div',{class:'actions'},h('button',{type:'button',class:'btn',onclick:()=>close()},'关闭'))),
            onClose:()=>{field.value='';if(from?.isConnected)from.focus?.({preventScroll:true});} });
        field.focus({preventScroll:true}); field.select();
    };
    try {
        navigator.clipboard.writeText(text).then(() => { if (current()) toast('已复制'); }, manual);
    } catch { manual(); }
}
// A resize notification arrives *after* layout. Store untransformed positions
// for just one band, not an animation time (which goes stale during playback).
function measureTicker(ticker) {
    const animation=ticker.track.getAnimations?.()[0];
    if (!animation) return null;
    const viewport=ticker.track.parentNode.getBoundingClientRect().width;
    const band=ticker.bands[0].getBoundingClientRect();
    if (!(viewport>0 && band.width>0)) return null;
    const boxes=ticker.items.map(item=>{
        const box=item.nodes[0].getBoundingClientRect();
        return {left:box.left-band.left,right:box.right-band.left};
    });
    return {animation,viewport,width:band.width,boxes};
}
function tickerAnchor(ticker,retained) {
    const layout=ticker.layout ?? measureTicker(ticker);
    if (!layout) return null;
    const {animation,viewport,width,boxes}=layout;
    const {progress}=animation.effect.getComputedTiming();
    if (progress==null) return null;
    for (let band=0;band<2;band++) {
        const offset=(band-progress)*width;
        let lo=0,hi=boxes.length;
        while (lo<hi) {
            const mid=(lo+hi)>>>1;
            if (boxes[mid].right+offset<=0) lo=mid+1;
            else hi=mid;
        }
        for (let i=lo;i<boxes.length;i++) {
            const left=boxes[i].left+offset;
            if (left>=viewport) break;
            const item=ticker.items[i];
            if (!retained || retained.has(item)) return {node:item.nodes[band],left,animation};
        }
    }
    return null;
}
function restoreTickerAnchor(anchor,band) {
    if (!anchor || !anchor.node.isConnected) return;
    const track=band.parentNode;
    if (track.getAnimations()[0]!==anchor.animation) return;
    const width=band.getBoundingClientRect().width;
    const {duration,progress}=anchor.animation.effect.getComputedTiming();
    if (!(width>0 && Number.isFinite(duration) && duration>0 && progress!=null)) return;
    const viewport=track.parentNode.getBoundingClientRect();
    const box=anchor.node.getBoundingClientRect();
    // When shrinking makes the old offset impossible, keep the item readable.
    const left=anchor.left+box.width<=0 || anchor.left>=viewport.width ? 0 : anchor.left;
    const delta=box.left-viewport.left-left;
    if (Math.abs(delta)<0.05) return;
    const phase=progress+delta/width;
    anchor.animation.currentTime=(phase-Math.floor(phase))*duration;
}
function stopTickerLayout(ticker) {
    if (!ticker) return;
    ticker.observer?.disconnect();
    ticker.observer=null;
    ticker.layout=null;
}
function watchTickerLayout(ticker) {
    if (!ticker || ticker.observer || typeof ResizeObserver==='undefined' || !ticker.track.isConnected) return;
    ticker.layout=measureTicker(ticker);
    const observer=new ResizeObserver(()=>{
        if (ticker.observer!==observer) return;
        if (!ticker.track.isConnected) { stopTickerLayout(ticker); return; }
        const anchor=ticker.layout && tickerAnchor(ticker);
        restoreTickerAnchor(anchor,ticker.bands[0]);
        ticker.layout=measureTicker(ticker);
    });
    ticker.stopLayout=()=>stopTickerLayout(ticker);
    ticker.observer=observer;
    observer.observe(ticker.track.parentNode);
    observer.observe(ticker.bands[0]);
}
function createTicker(paused,onPause) {
    const bands=[0,1].map(()=>h('div',{class:'bd-marquee-band'}));
    const track=h('div',{class:'bd-marquee-track','aria-hidden':'true'},...bands);
    const toggle=h('button',{type:'button',class:'btn sm ghost bd-marquee-toggle'});
    const rewind=h('button',{type:'button',class:'btn sm ghost bd-marquee-rewind',title:'从第一条看起，保持当前播放或暂停状态',onclick:()=>{
        const animation=track.getAnimations?.()[0];
        if (animation) animation.currentTime=0;
    }},'回到开头');
    const el=h('section',{class:'bd-marquee','aria-label':'本地结果实时播报，非平台判定'},
        h('div',{class:'bd-marquee-head'},h('b',null,'FLAG 实时播报'),h('div',{class:'bd-marquee-controls'},rewind,toggle)),
        h('div',{class:'bd-marquee-window'},track));
    const setPaused=next=>{
        paused=next;
        el.classList.toggle('paused',paused);
        toggle.setAttribute('aria-pressed',String(paused));
        toggle.setAttribute('aria-label',paused?'继续滚动':'暂停滚动');
        toggle.textContent=paused?'继续滚动':'暂停滚动';
    };
    toggle.addEventListener('click',()=>{setPaused(!paused);onPause(paused);});
    setPaused(paused);
    return {el,track,bands,items:[]};
}
function boardMarquee(entries,paused,onPause,previous) {
    const ticker=previous ?? createTicker(paused,onPause);
    const {items,bands}=ticker;
    const label=status=>status==='verified'?'本地已确认':'未验证';
    const same=(a,b)=>a.title===b.title && a.value===b.value;
    function updateLabel(item,entry) {
        const text=label(entry.status);
        if (item.label===text) return;
        item.label=text;
        for (const badge of item.badges) badge.textContent=text;
    }
    if (entries.length===items.length && entries.every((e,i)=>same(e,items[i]))) {
        entries.forEach((e,i)=>updateLabel(items[i],e));
        return ticker;
    }
    // Match both copies together. Buckets also preserve distinct duplicate rows.
    const key=e=>JSON.stringify([e.title,e.value]), available=new Map();
    for (let i=items.length-1;i>=0;i--) {
        const k=key(items[i]);
        if (!available.has(k)) available.set(k,[]);
        available.get(k).push(items[i]);
    }
    const next=entries.map(e=>{
        const old=available.get(key(e))?.pop();
        if (old) return old;
        const badges=bands.map(()=>h('span',{class:'flag-badge'}));
        const nodes=badges.map(badge=>h('span',{class:'bd-marquee-item'},h('b',null,e.title),' · ',
            h('code',{dir:'auto'},e.value),' · ',badge));
        return {title:e.title,value:e.value,badges,nodes};
    });
    const anchor=tickerAnchor(ticker,new Set(next));
    next.forEach((item,i)=>updateLabel(item,entries[i]));
    bands.forEach((band,i)=>reconcileChildren(band,next.map(item=>item.nodes[i])));
    ticker.items=next;
    const duration=Math.max(36,Math.round(entries.reduce((sum,e)=>sum+18+(e.title.length+e.value.length)*0.6,0)));
    ticker.el.style.setProperty?.('--ticker-time',duration+'s');
    restoreTickerAnchor(anchor,bands[0]);
    ticker.layout=ticker.observer ? measureTicker(ticker) : null;
    return ticker;
}

const hasResultTitle=r=>typeof r?.topic==='string' && r.topic.trim()!=='' && !/^(?:未归档|未归类|未分类|题目未关联|未关联题目)$/.test(r.topic.trim());
function displayRowKey(f, topic=f.topic) {
    return JSON.stringify(!hasResultTitle({topic}) && f.ownershipRef ? [topic,f.value,f.ownershipRef] : [topic,f.value]);
}
function displayOwnershipRef(f){
    try {
        const [ground,challenge,goal]=JSON.parse(f.ownershipRef);
        return [ground&&'赛场 '+ground,challenge&&'题号 '+challenge,goal&&'目标 '+goal].filter(Boolean).join(' · ');
    }catch{return '';}
}
function flagsSection(rows, {rename, save, organize}) {
    if (!rows.length) return null;
    const groups=new Map(), inbox=[];
    for (const item of rows) {
        if(!hasResultTitle(item)){inbox.push(item);continue;}
        const key=item.topic;
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(item);
    }
    const live=rows.filter(f=>hasResultTitle(f)&&f.status!=='wrong');
    const board=h('div',{class:'flags result-list'});
    // Count displayed rows, not redraws, status changes, or local title edits.
    const ids=f=>f.sourceKeys?.length ? f.sourceKeys : [displayRowKey(f)];
    resultUpdates.set(board,{visible:live.map(ids), known:new Set(rows.flatMap(ids)), unread:new Set(), groups, buildGroup});
    function row(f) {
        const wrong=f.status==='wrong', ok=f.status==='verified';
        const label=wrong?'已排除':ok?'本机已确认':'未验证';
        const button=iconBtn('copy','复制 flag',()=>copyFlag(f.value),'sm');
        return h('div',{class:'flag-item'+(wrong?' out':ok?' ok':''),dir:'auto'},
            h('code',{class:'flag-val bd-flag-value',dir:'auto',title:f.value,onclick:wrong?undefined:()=>copyFlag(f.value)},f.value),
            h('div',{class:'result-actions'},
                h('span',{class:'flag-badge',title:'本地记录状态，不代表平台判定'},label),
                wrong?null:button,
                wrong?null:iconBtn('file','保存 WP 草稿',()=>save(f),'sm'),
                iconBtn('edit','标注这条结果的题名',()=>rename(f),'sm')));
    }
    function buildGroup(name,items) {
        const kept=items.filter(f=>f.status!=='wrong'), out=items.filter(f=>f.status==='wrong');
        return h('section',{class:'flag-group','aria-label':name},
            h('h4',{class:'flag-gtitle',dir:'auto'},icon('target'),h('span',{class:'result-topic'},name)),
            ...kept.map(row),
            out.length?h('details',{class:'result-ruled'},h('summary',null,'已排除 '+out.length+' 条（不计入结果）'),...out.map(row)):null);
    }
    const copyable=[...new Set(live.map(f=>f.value))];
    const head=h('div',{class:'flags-head result-head'},icon('target'),h('b',null,'Flag'),
        h('span',{class:'kbd result-total'},live.length+' 个结果'),
        h('button',{type:'button',class:'result-new-count',hidden:true,title:'回到最新结果'}),
        h('span',{class:'grow'}),
        inbox.length?h('button',{type:'button',class:'btn sm ghost result-organize',title:'单独整理缺少可靠题名的记录；原记录不会丢失',onclick:()=>organize(inbox)},'整理题名（'+inbox.length+'）'):null,
        copyable.length>1?iconBtn('copy','复制全部未排除的 flag（仅原值）',()=>copyFlag(copyable.join('\n')),'sm'):null);
    // A persistent live region announces only the count, never the result text.
    const notice=h('span',{class:'result-announcement',role:'status','aria-live':'polite','aria-atomic':'true',
        style:'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap'});
    return h('section',{class:'panel-section result-section','aria-label':'按题目整理的本地结果'},head,notice,board);
}

// 内部实现说明
// and anchor to a visible record rather than to a pixel count before a prepend.
const resultOwner = new WeakMap();
// 内部实现说明
// fresh port; nothing is persisted or shared between Steps and the board.
const resultUpdates = new WeakMap(), observedResultParents = new WeakSet();
function updateNotice(list, next, reading, outer, sid) {
    const state=resultUpdates.get(list), incoming=resultUpdates.get(next);
    if (!state || !incoming) return;
    const section=list.parentNode, button=section.querySelector('.result-new-count');
    const total=section.querySelector('.result-total');
    let count=0;
    const unread=new Set();
    if (reading) {
        for (const ids of incoming.visible) {
            if (!ids.some(id=>state.unread.has(id)) && ids.some(id=>state.known.has(id))) continue;
            count++;
            for (const id of ids) unread.add(id);
        }
        // An excluded row may later be restored; that is not a new arrival.
        for (const id of state.known) incoming.known.add(id);
    }
    incoming.unread=unread;
    resultUpdates.set(list,incoming);
    const notice=section.querySelector('.result-announcement');
    const message=count ? '有 '+count+' 条新结果' : '';
    if (notice.textContent!==message) notice.textContent=message;
    button.hidden=!count;
    total.hidden=!!count;
    button.textContent=count ? '有 '+count+' 条新结果 ↑' : '';
    if (count) button.title='回到最新结果 · 共 '+total.textContent;
    if (count) button.addEventListener('click',()=>{
        if (!button.isConnected || button.hidden) return;
        writeReadingPosition(list,0,0,sid);
        const y=section.getBoundingClientRect?.().top, top=outer?.getBoundingClientRect?.().top;
        if (y<top) writeReadingPosition(outer,outer.scrollTop+y-top,0,sid);
        clearNotice(list);
    });
}
function clearNotice(list) {
    const state=resultUpdates.get(list);
    if (!state?.unread.size) return;
    state.unread.clear();
    list.parentNode.querySelector('.result-announcement').textContent='';
    const button=list.parentNode.querySelector('.result-new-count');
    button.hidden=true;
    button.textContent='';
    list.parentNode.querySelector('.result-total').hidden=false;
}
function clearAtStart(list,outer) {
    if (!resultUpdates.get(list)?.unread.size || list.scrollTop>1 || !list.parentNode) return;
    if (outer?.scrollTop>1 && list.getBoundingClientRect?.().top+1<outer.getBoundingClientRect?.().top) return;
    clearNotice(list);
}
function observeResultStart(list,outer) {
    list.addEventListener('scroll',()=>clearAtStart(list,outer),{passive:true});
    if (!outer || observedResultParents.has(outer)) return;
    observedResultParents.add(outer);
    outer.addEventListener('scroll',()=>clearAtStart(outer.querySelector('.result-list'),outer),{passive:true});
}
// 内部实现说明
// Chromium. Otherwise a long sequence of prepends silently walks the page.
const resultFractions = new WeakMap();
function readingFraction(el, sid, at) {
    const mark=el && resultFractions.get(el);
    return mark && mark.sid===sid && mark.at===at ? mark.rest : 0;
}
function writeReadingPosition(el, target, rest, sid) {
    let mark=resultFractions.get(el);
    if (!mark) {
        mark={}; resultFractions.set(el,mark);
        const clear=()=>{mark.rest=0;};
        for (const type of ['wheel','touchstart','pointerdown','keydown'])
            el.addEventListener(type,clear,{passive:true});
    }
    const desired=target+rest;
    if (el.scrollTop!==desired) el.scrollTop=desired;
    mark.sid=sid; mark.at=el.scrollTop;
    // Reaching the end is a clamp, not a rounding error to replay later.
    mark.rest=Math.abs(desired-mark.at)<=0.75 ? desired-mark.at : 0;
}
// Only touch children that left or changed position. Detaching even briefly
// loses a native text selection, a focused control or a running CSS animation.
function reconcileChildren(parent, children) {
    if (!parent.insertBefore) { parent.replaceChildren(...children); return; }
    const retain=new Set(children);
    for (const n of [...parent.childNodes]) if (!retain.has(n)) n.remove();
    for (let i=0;i<children.length;i++) {
        const n=children[i], before=parent.childNodes[i] ?? null;
        if (before===n) continue;
        if (n.parentNode===parent && parent.moveBefore) parent.moveBefore(n,before);
        else parent.insertBefore(n,before);
    }
}
// Defer building groups until the session and mounted list are known. Compare
// the whole projected record, not just visible text: buttons use its metadata.
// Keep no references to old snapshots or removed groups in the new index.
function mountResultGroups(list, next) {
    const state=resultUpdates.get(next);
    const old=list===next ? null : resultUpdates.get(list)?.mounted;
    const mounted=new Map(), nodes=[];
    for (const [topic,items] of state.groups) {
        const signature=JSON.stringify(items), prior=old?.get(topic);
        let node=prior?.node;
        if (!node || prior.signature!==signature || node.parentNode!==list) {
            const open=node?.querySelector('.result-ruled')?.open;
            node=state.buildGroup(topic,items);
            const details=open && node.querySelector('.result-ruled');
            if (details) details.open=true;
        }
        nodes.push(node);
        mounted.set(topic,{signature,node});
    }
    state.mounted=mounted;
    delete state.groups;
    delete state.buildGroup;
    reconcileChildren(list,nodes);
}
function resultReadKey(el) {
    const value=el.querySelector('.flag-val')?.textContent;
    const topic=el.closest('.flag-group')?.querySelector('.result-topic')?.textContent;
    return {value,key:JSON.stringify([topic,value])};
}
function updateResultRegion(host, children, sid, outer) {
    const previous=host.querySelector('.result-section'), fresh=children.find(n=>n.classList.contains('result-section'));
    const list=previous?.querySelector('.result-list'), next=fresh?.querySelector('.result-list');
    const same=resultOwner.get(host)===sid;
    resultOwner.set(host,sid);
    if (!same || !list || !next || list.parentNode!==previous || next.parentNode!==fresh) {
        host.replaceChildren(...children);
        if (next) { mountResultGroups(next,next); observeResultStart(next,outer); }
        return;
    }
    const top=list.scrollTop, outerTop=outer?.scrollTop;
    const innerRest=readingFraction(list,sid,top), outerRest=readingFraction(outer,sid,outerTop);
    const bounds=list.getBoundingClientRect?.(), outerBounds=outer?.getBoundingClientRect?.();
    const viewportTop=Math.max(bounds?.top??0,outerBounds?.top??0);
    const viewportBottom=Math.min(bounds?.bottom??0,outerBounds?.bottom??Infinity);
    const reading=top>1 || (outerTop>1 && viewportTop>(bounds?.top??0)+1);
    const anchors=[];
    if (reading && bounds && viewportBottom>viewportTop) {
        for (const el of list.querySelectorAll('.flag-item')) {
            const box=el.getBoundingClientRect();
            if (box.height && box.top<viewportBottom && box.bottom>viewportTop)
                anchors.push({...resultReadKey(el),offset:box.top-bounds.top});
        }
    }
    const focus=document.activeElement, focusRow=list.contains(focus) ? focus?.closest?.('.flag-item') : null;
    const focused=focusRow && {key:resultReadKey(focusRow).key,label:focus.getAttribute('title')};
    const noticeFocused=focus?.classList?.contains('result-new-count') && previous.contains(focus);
    // 内部实现说明
    // 内部实现说明
    list.style.overflowAnchor='none';
    mountResultGroups(list,next);
    const notice=previous.querySelector('.result-announcement');
    reconcileChildren(previous,[fresh.querySelector('.result-head'),notice,list]);
    reconcileChildren(host,children.map(n=>n===fresh?previous:n));
    updateNotice(list,next,reading,outer,sid);
    if (noticeFocused) {
        const button=previous.querySelector('.result-new-count');
        if (!button.hidden) button.focus({preventScroll:true});
    }
    const byKey=new Map(), byValue=new Map();
    if (anchors.length || focused) for (const el of list.querySelectorAll('.flag-item')) {
        const {key,value}=resultReadKey(el);
        byKey.set(key,el); byValue.set(value,byValue.has(value)?null:el);
    }
    if (focused?.label && (!list.contains(focus) || document.activeElement!==focus)) {
        const row=byKey.get(focused.key);
        [...(row?.querySelectorAll('button')??[])].find(n=>n.getAttribute('title')===focused.label)?.focus({preventScroll:true});
    }
    if (outer && outerTop != null) {
        if (outer.scrollTop!==outerTop) outer.scrollTop=outerTop;
        if (anchors.length) {
            const shift = list.getBoundingClientRect().top - bounds.top;
            if (Math.abs(shift)>0.001) {
                writeReadingPosition(outer,outer.scrollTop+shift,outerRest,sid);
                if (outer.scrollTop!==outerTop) outer._resultOuterAnchor = {};
            }
        }
    }
    let restored=false;
    for (const a of anchors) {
        const el=byKey.get(a.key) ?? byValue.get(a.value);
        if (!el) continue;
        const box=el.getBoundingClientRect();
        if (!box.height) continue;
        const delta=box.top-list.getBoundingClientRect().top-a.offset;
        if (Math.abs(delta)>0.001) writeReadingPosition(list,list.scrollTop+delta,innerRest,sid);
        restored=true; break;
    }
    if (!restored && list.scrollTop!==top) list.scrollTop=top;
}

function whyOf(i) {
    const a = i.approval;
    if (a?.denied)
        return ['shield-alert', '自动模式拦下', 'blocked'];
    if (i.status === 'denied')
        return ['x', '你拒绝了', 'blocked'];
    switch (a?.by) {
        case 'auto': return ['shield-check', 'AI 审核后放行', 'auto'];
        case 'user': return ['user', '你允许的', ''];
        case 'rule': return ['check', '允许规则', ''];
        case 'session': return ['check', '本次会话允许过', ''];
        case 'mode': return ['sliders', '权限模式放行', ''];
        case 'hook': return ['hook', 'hook 放行', ''];
        default: return ['dot', '', ''];
    }
}
/** 0.40 统一的状态标记：彩色圆点 + 文字（运行中的点会呼吸） */
const ST_TEXT = { starting: '启动中', running: '运行中', resumed: '断点恢复', waiting: '等待确认', done: '完成', error: '失败', failed: '失败', denied: '被拦下', stopped: '已停止', cancelled: '已取消', canceled: '已取消', skipped: '已跳过' };
function statusPill(s, text) {
    return h('span', { class: `stp s-${s}` }, h('i'), text ?? ST_TEXT[s] ?? s);
}
/** 被拦下 / 带可疑内容的步数（记录页的角标） */
const blockedCount = (v) => (v ? v.items.filter(i => i.kind === 'tool' && (i.approval?.denied || i.flag)).length : 0);
export function calcPanelDragWidth({ clientX, rightEdge, viewportWidth, minWidth = 300, maxWidth = 880, minMainWidth = 340 } = {}) {
    const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280;
    const edge = Number.isFinite(rightEdge) && rightEdge > 0 ? rightEdge : vw;
    const dynamicMax = Math.max(minWidth, Math.min(maxWidth, Math.floor(Math.min(vw * 0.68, edge - minMainWidth))));
    const raw = Math.round(edge - clientX);
    return Math.max(minWidth, Math.min(dynamicMax, raw));
}
/** 2.6.70：将单条或全部会话改动格式化为标准 Unified Diff 文本，便于一键复制与 Code Review */
export function formatDiffText(change) {
    if (!change?.diff) return '';
    const rel = String(change.rel || change.path || 'file').replace(/\\/g, '/');
    const aName = change.status === 'added' ? '/dev/null' : `a/${rel}`;
    const bName = change.status === 'deleted' ? '/dev/null' : `b/${rel}`;
    const body = (change.diff.lines || []).map(l => (l.t === '…' ? '@@ ... @@' : `${l.t === '+' || l.t === '-' ? l.t : ' '}${l.s ?? ''}`));
    return [`--- ${aName}`, `+++ ${bName}`, ...body].join('\n');
}
export function formatAllChangesDiff(changes = []) {
    return (Array.isArray(changes) ? changes : []).map(formatDiffText).filter(Boolean).join('\n\n');
}
export class Panel {
    el;
    body = h('div', { class: 'panel-body', id: 'workbench-body', role: 'tabpanel' });
    tabsEl = h('nav', { class: 'panel-tabs workbench-nav', role: 'tablist', 'aria-label': '工作台页面' });
    /** 0.99.12：最右边常驻的竖向图标栏，一页一个图标，点一下打开、再点收起（取代顶栏「工作台」按钮和面板里的两层标签） */
    railEl = h('nav', { class: 'wb-rail', 'aria-label': '工作台', hidden: true });
    railBtns = new Map();
    openFile = null;
    logFilter = 'all';
    scrollPositions = new Map();
    // 0.30 实时更新丝滑：记住已经显示过的证据/笔记 id，实时刷新时只给“刚进来的”轻微高亮
    seenNotes = new Set();
    seenEv = new Set();
    liveRefresh = false;
    timer;
    close;
    commitMsg = '';
    hooks;
    processMeta = [['tasks', '步骤', 'list'], ['agents', '子 Agent', 'bot'], ['log', '记录', 'history'], ['bg', '后台', 'terminal']];
    constructor(close, hooks) {
        this.close = close;
        this.hooks = hooks;
        this.titleEl = h('span', { class: 'panel-title' }, '工作台');
        this.resizer = createWorkspaceSplitter({
            side: 'panel', pane: () => this.el, calculate: calcPanelDragWidth, hooks: this.hooks,
        });
        this.el = h('aside', { class: 'panel closed', id: 'workspace-panel', inert: true }, this.resizer, h('div', { class: 'panel-head drag' }, icon('panel', 'panel-head-ic'), this.titleEl, h('span', { class: 'grow' }), iconBtn('refresh', '刷新', () => {
            this.dirs.clear();
            void this.ocrReview?.refresh(true);
            void this.render();
        }, 'sm'), iconBtn('x', '关闭工作台（Ctrl+J）', () => this.close(), 'sm')), this.tabsEl, this.body);
        this.drawTabs();
        this.onPageHide = () => this.destroy();
        window.addEventListener('pagehide', this.onPageHide, { once: true });
    }
    destroy() {
        this.resizer.cancelDrag();
        this.boardPage?.ticker?.stopLayout?.();
        this.boardPage=null;
        clearInterval(this.timer);
        clearTimeout(this.updateTimer);
        this.updateTimer = 0;
        this.explorationPanel?.destroy();
        this.explorationPanel = null;
        window.removeEventListener('pagehide', this.onPageHide);
    }
    get isOpen() {
        return !this.el.classList.contains('closed');
    }
    show(tab, file) {
        if (tab)
            S.panelTab = tab;
        if (file)
            this.openFile = file;
        this.userClosed?.delete(currentView()?.sid);
        this.el.inert = false;
        this.el.classList.remove('closed');
        clearTimeout(this.updateTimer);
        this.updateTimer = 0;
        void this.render();
    }
    hide(options = {}) {
        const silent = Boolean(options?.silent);
        const restoreFocus = !silent && this.el.contains(document.activeElement);
        // 用户手动关了面板：这条会话里不再自动弹出（切页自动收起不算）
        const sid = currentView()?.sid;
        if (!silent && sid) (this.userClosed ??= new Set()).add(sid);
        this.boardPage?.ticker?.stopLayout?.();
        this.resizer.cancelDrag();
        this.el.inert = true;
        this.el.classList.add('closed');
        clearInterval(this.timer);
        this.drawTabs();
        if (restoreFocus) requestAnimationFrame(() => { if (!this.isOpen) this.hooks?.launcher?.()?.focus({ preventScroll: true }); });
    }
    /** 某页对应的入口按钮：过程子页 →「过程」；成果页 → 自己，不在常驻栏就是「更多」 */
    navButton(id) {
        if (this.navigation?.process.some(d => d[0] === id)) return this.headerBtns.get('tasks');
        const own = this.headerBtns.get(id);
        return own?.isConnected ? own : this.moreHeader;
    }
    /** Stable navigation nodes retain focus while badges and the current pane update. */
    drawTabs() {
        const v = currentView();
        const todos = v?.state.todos ?? [];
        let agents = 0;
        let edits = 0;
        let blocked = 0;
        if (v) {
            for (const i of v.items) {
                if (i.kind !== 'tool')
                    continue;
                if (i.name === 'Task')
                    agents++;
                if (/^(Edit|Write|MultiEdit|LocalEdit|LocalWrite|NotebookEdit)$/.test(i.name) && i.status !== 'running' && i.status !== 'error' && i.status !== 'denied')
                    edits++;
                if (i.approval?.denied || i.flag)
                    blocked++;
            }
        }
        const wf = v?.state.workflow;
        const topics = groupEvidence(v?.state.notes?.items, true, flagContextOf(v?.state));
        const g0 = topics.filter(g => g.hasGoal || g.answers.length || g.evidence.length);
        const chals = topics.filter(x => x.key); // 有题名(topic)的才算比赛题目
        const exp = v?.state.exploration?.status;
        // 0.80 UI：「过程」一个入口（步骤 / 子 Agent / 记录 / 后台）+ 成果页（比赛 → 证据 → 变更 → 文件 → 探索），再按任务类型调整顺序
        const defs = orderActivityTabs([
            ['tasks', '过程', 'list', wf?.active ? `${Math.min(wf.index + 1, wf.steps.length)}/${wf.steps.length}` : todos.length ? `${todos.filter(t => t.status === 'completed').length}/${todos.length}` : ''],
            ['board', '比赛', 'target', v?.state.competition ? `${v.state.competition.solved}/${v.state.competition.discovered}` : chals.length >= 2 ? `${chals.filter(x => x.solved).length}/${chals.length}` : ''],
            ['evidence', '证据', 'clip', g0.length ? (g0.filter(x => x.solved).length ? `${g0.filter(x => x.solved).length}/${g0.length}` : String(g0.length)) : ''],
            ['changes', '变更', 'edit', edits ? String(edits) : ''],
            ['files', '文件', 'folder', ''],
            ['exploration', '探索', 'map', exp === 'awaiting_confirmation' ? '待验' : ''],
            ['agents', '子 Agent', 'bot', agents ? String(agents) : ''],
            ['log', '记录', 'history', blocked ? String(blocked) : ''],
            ['bg', '后台', 'terminal', ''],
        ], wf?.id);
        this.counts = new Map(defs.filter(Array.isArray).map(d => [d[0], String(d[3] ?? '')]));
        const boardHidden = chals.length < 2 && !v?.state.competition && !['ctf', 'awdp'].includes(domainForWorkflow(wf?.id)?.id);
        // 本任务类型优先的页、进行中的探索、首页即使暂时没内容也上常驻栏
        const prefer = [...(domainForWorkflow(wf?.id)?.priority ?? []), ...(!v || (exp && exp !== 'confirmed') ? ['exploration'] : [])];
        this.navigation = workbenchNavigation(defs, S.panelTab, boardHidden ? ['board'] : [], { prefer });
        const inProcess = this.navigation.process.some(d => d[0] === S.panelTab);
        if (inProcess) this.lastProcess = S.panelTab;
        // 自动跟随的基线：第一次见到这条会话时记下已有成果，之后只对“新出现”的成果弹面板
        this.signals = { sid: v?.sid, running: Boolean(v?.state.running), board: !boardHidden && Boolean(defs.find(d => d[0] === 'board')?.[3]), evidence: g0.length > 0, edits: edits > 0 };
        if (v) {
            this.followSeen ??= new Map();
            if (!this.followSeen.has(v.sid)) this.followSeen.set(v.sid, this.signals);
        }
        if (!this.headerBtns) {
            this.headerBtns = new Map();
            for (const [id, label, ic] of defs.filter(Array.isArray)) {
                const lbl = h('span', { class: 'workbench-label' }, label);
                const badge = h('span', { class: 'count', hidden: true });
                const caret = id === 'tasks' ? icon('down', 'caret') : null;
                const b = h('button', {
                    class: 'tab no-drag',
                    'data-tab': id,
                    'aria-label': label,
                    role: 'tab',
                    'aria-controls': 'workbench-body',
                    ...(id === 'tasks' ? { 'aria-haspopup': 'menu' } : {}),
                    onclick: (e) => {
                        if (id === 'tasks' && this.isOpen && this.navigation?.process.some(d => d[0] === S.panelTab))
                            this.showProcessMenu(e.currentTarget);
                        else
                            this.openTab(id === 'tasks' ? this.lastProcess ?? 'tasks' : id);
                    },
                }, icon(ic), lbl, badge, caret);
                b._badge = badge;
                b._labelEl = lbl;
                b._label = label;
                this.headerBtns.set(id, b);
            }
            const moreLabel = h('span', { class: 'workbench-label' }, '更多');
            this.moreHeader = h('button', {
                class: 'tab no-drag',
                'data-workbench-more': '',
                'aria-label': '更多工作台页面',
                'aria-haspopup': 'menu',
                onclick: e => this.showMore(e.currentTarget),
            }, icon('more'), moreLabel, icon('down', 'caret'));
            this.moreHeader._labelEl = moreLabel;
            this.tabsEl.addEventListener('keydown', e => {
                if (e.key === 'ArrowDown' && e.target === this.headerBtns.get('tasks')) {
                    e.preventDefault();
                    this.showProcessMenu(this.headerBtns.get('tasks'));
                    return;
                }
                if (e.key === 'ArrowDown' && e.target === this.moreHeader) {
                    e.preventDefault();
                    this.showMore(this.moreHeader);
                    return;
                }
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
                const buttons = [...this.tabsEl.querySelectorAll('button')].filter(b => !b.hidden);
                const i = buttons.indexOf(document.activeElement);
                if (i < 0) return;
                e.preventDefault();
                const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
                buttons[next]?.focus();
            });
        }
        // 「更多」里没东西就不显示
        const hasMore = this.navigation.secondary.length > 0;
        const orderKey = `${this.navigation.primary.map(d => d[0]).join(',')}|${hasMore}`;
        if (orderKey !== this.railOrder) {
            this.tabsEl.replaceChildren(...this.navigation.primary.map(d => this.headerBtns.get(d[0])), ...(hasMore ? [this.moreHeader] : []));
            this.railOrder = orderKey;
        }
        const subMeta = inProcess ? this.processMeta.find(m => m[0] === S.panelTab) : null;
        const procLabel = subMeta?.[1] ?? '过程';
        const procCount = inProcess
            ? (this.counts.get(S.panelTab) || '')
            : (this.counts.get('tasks') || this.counts.get('agents') || this.counts.get('log') || '');
        for (const d of defs.filter(Array.isArray)) {
            const [id, label, , count] = d;
            const b = this.headerBtns.get(id);
            const showLabel = id === 'tasks' ? procLabel : label;
            const text = id === 'tasks' ? procCount : String(count ?? '');
            const active = this.isOpen && (S.panelTab === id || (id === 'tasks' && inProcess));
            b.classList.toggle('on', active);
            b.setAttribute('aria-selected', String(active));
            b._labelEl.textContent = showLabel;
            b._label = showLabel;
            b.setAttribute('aria-label', id === 'tasks' ? `${showLabel}（点击切换过程页面）` : label);
            b.title = id === 'tasks'
                ? (text ? `${showLabel}（${text}）· 点击切换过程页面` : `${showLabel} · 点击切换过程页面`)
                : (count ? `${label}（${count}）` : label);
            b._badge.hidden = !text;
            if (b._badge.textContent !== text) b._badge.textContent = text;
        }
        const secondary = this.navigation.secondary.find(d => d[0] === S.panelTab);
        this.moreHeader.classList.toggle('on', this.isOpen && Boolean(secondary));
        this.moreHeader._labelEl.textContent = secondary?.[1] ?? '更多';
        this.moreHeader.title = secondary ? `${secondary[1]} · 更多工作台页面` : '更多工作台页面';
        this.moreHeader.setAttribute('aria-label', secondary ? `更多工作台页面，当前：${secondary[1]}` : '更多工作台页面');
        const headLabel = subMeta?.[1] ?? this.navigation.active?.[1] ?? '工作台';
        this.titleEl.textContent = headLabel;
        this.body.setAttribute('aria-label', headLabel);
        this.drawRail(defs, v);
        const summaryBadge = ['board', 'evidence', 'changes', 'tasks', 'agents', 'log'].map(k => this.counts.get(k)).find(Boolean) || '';
        this.hooks?.onBadgeChange?.(summaryBadge);
    }
    /**
     * 0.99.12 竖向图标栏：上面是「过程」四页（步骤 / 子 Agent / 记录 / 后台），分隔线下是现在用得上的成果页
     * （有内容的、变更 / 文件、本任务类型优先的，规则同 workbenchNavigation），其余收进「…」。
     */
    drawRail(defs, v) {
        this.railEl.hidden = !v;
        if (!v)
            return;
        const byId = new Map(defs.filter(Array.isArray).map(d => [d[0], d]));
        const meta = new Map(this.processMeta.map(m => [m[0], m]));
        const process = this.processMeta.map(m => m[0]).filter(id => byId.has(id));
        const outcomes = this.navigation.primary.map(d => d[0]).filter(id => !meta.has(id));
        const more = this.navigation.secondary;
        const key = `${process.join(',')}|${outcomes.join(',')}|${more.length > 0}`;
        const btn = (id) => {
            let b = this.railBtns.get(id);
            if (!b) {
                const d = byId.get(id);
                const [, label, ic] = meta.get(id) ?? d;
                const badge = h('span', { class: 'wb-rail-badge', hidden: true });
                b = h('button', { class: 'wb-rail-btn no-drag', type: 'button', 'data-tab': id, 'aria-label': label, onclick: e => id === 'more' ? this.showMore(e.currentTarget) : this.hooks?.toggle?.(id) }, icon(ic), badge);
                b._badge = badge;
                b._label = label;
                this.railBtns.set(id, b);
            }
            return b;
        };
        if (key !== this.railKey) {
            if (!this.railBtns.has('more'))
                this.railBtns.set('more', Object.assign(h('button', { class: 'wb-rail-btn no-drag', type: 'button', 'aria-label': '更多工作台页面', title: '更多工作台页面', 'aria-haspopup': 'menu', onclick: e => this.showMore(e.currentTarget) }, icon('more')), { _label: '更多' }));
            this.railEl.replaceChildren(...process.map(btn), ...(outcomes.length ? [h('span', { class: 'wb-rail-sep', 'aria-hidden': 'true' }), ...outcomes.map(btn)] : []), ...(more.length ? [this.railBtns.get('more')] : []));
            this.railKey = key;
        }
        for (const id of [...process, ...outcomes]) {
            const b = this.railBtns.get(id);
            const count = this.counts.get(id) || '';
            const on = this.isOpen && S.panelTab === id;
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', String(on));
            b.title = `${b._label}${count ? `（${count}）` : ''} · ${on ? '再点收起' : '打开'}（Ctrl+J）`;
            // 窄栏里只放得下两个字符：长的（如 12/15）换成一个点，完整数字在悬停提示里
            const text = count.length <= 2 ? count : '•';
            b._badge.hidden = !count;
            if (b._badge.textContent !== text)
                b._badge.textContent = text;
        }
        const moreBtn = this.railBtns.get('more');
        moreBtn?.classList.toggle('on', this.isOpen && more.some(d => d[0] === S.panelTab));
    }
    /** 某页在竖向图标栏里的按钮（关面板后把焦点还给它） */
    railButton(id) {
        return (this.railBtns.get(id)?.isConnected ? this.railBtns.get(id) : null) ?? this.railBtns.get('more') ?? null;
    }
    /** Tabs select; closing is explicit, never a second click on the active tab. */
    openTab(id) {
        const wasOpen = this.isOpen;
        if (!wasOpen && this.hooks?.toggle) this.hooks.toggle(id);
        else this.show(id);
        if (!wasOpen) requestAnimationFrame(() => { if (this.isOpen && S.panelTab === id) this.navButton(id)?.focus({ preventScroll: true }); });
    }
    showProcessMenu(anchor) {
        showMenu(anchor, [
            { header: '执行过程' },
            ...this.processMeta.map(([id, label, ic]) => {
                const count = this.counts?.get(id);
                return {
                    label,
                    icon: ic,
                    desc: count || undefined,
                    checked: this.isOpen && S.panelTab === id,
                    onClick: () => {
                        this.openTab(id);
                        requestAnimationFrame(() => {
                            if (this.isOpen && S.panelTab === id)
                                this.headerBtns.get('tasks')?.focus({ preventScroll: true });
                        });
                    },
                };
            }),
        ], { width: 210 });
    }
    showMore(anchor) {
        showMenu(anchor, [{ header: '更多工作台页面' }, ...this.navigation.secondary.map(([id, label, ic, count]) => ({
            label, icon: ic, desc: count || undefined, checked: this.isOpen && S.panelTab === id,
            onClick: () => { this.openTab(id); requestAnimationFrame(() => { if (this.isOpen && S.panelTab === id) this.moreHeader.focus({ preventScroll: true }); }); },
        }))], { width: 220, alignRight: true });
    }

    updateTimer = 0;
    lastUpdateAt = 0;
    lastUpdateSid = '';
    /** 会话状态变化时调用（0.99.28：角标与自动跟随实时生效，重型工作台正文渲染在运行中按 180ms 节流合并） */
    /**
     * 2.10.4：运行中工作台刷新的最小间隔随刷新耗时自适应。
     * 以前固定 180 ms；长会话里一次刷新要 60 ms 时，光工作台就占掉三分之一的界面线程，打字、滚动都会顿。
     * 现在间隔 = 耗时 × 5（刷新最多占约 20%），最少 180 ms、最多 1 s。
     */
    static refreshGap(cost) {
        return Number.isFinite(cost) && cost > 0 ? Math.min(1000, Math.max(180, Math.round(cost * 5))) : 180;
    }
    static smoothCost(prev, cost) {
        if (!Number.isFinite(cost) || cost < 0)
            return prev;
        return Number.isFinite(prev) && prev > 0 ? prev * 0.6 + cost * 0.4 : cost;
    }
    update(immediate = false) {
        this.drawTabs();
        this.follow();
        if (!this.isOpen)
            return;
        if (!['exploration', 'tasks', 'agents', 'log', 'evidence', 'board'].includes(S.panelTab))
            return;
        const v = currentView();
        const sid = v?.sid ?? '';
        const running = Boolean(v?.state?.running || v?.state?.workflow?.active);
        const sidChanged = sid !== this.lastUpdateSid;
        this.lastUpdateSid = sid;
        const flushRender = (tabsReady = false) => {
            this.updateTimer = 0;
            this.lastUpdateAt = Date.now();
            if (this.isOpen && ['exploration', 'tasks', 'agents', 'log', 'evidence', 'board'].includes(S.panelTab)) {
                const t0 = performance.now();
                void this.render(tabsReady);
                this.renderCost = Panel.smoothCost(this.renderCost, performance.now() - t0);
            }
        };
        const elapsed = Date.now() - this.lastUpdateAt;
        const gap = Panel.refreshGap(this.renderCost);
        if (immediate || !running || sidChanged || elapsed >= gap) {
            clearTimeout(this.updateTimer);
            // This synchronous path already drew the tabs above. The full
            // render also refreshes any display-only records for this pane.
            flushRender(true);
            return;
        }
        // During throttling, keep those records current. Delayed renders
        // must recompute navigation because the session may have changed.
        if (S.panelTab === 'tasks' && this.tasksWrap && this.body?.firstChild === this.tasksWrap)
            this.refreshStepsResults(v);
        else if (S.panelTab === 'board') this.refreshBoardResults(v);
        if (!this.updateTimer)
            this.updateTimer = setTimeout(flushRender, gap - elapsed);
    }
    /** 自动跟随：运行中第一次出现比赛 / 证据 / 改动，面板关着、这条会话里没被手动关过、窗口够宽（不盖住对话），就打开到那一页 */
    follow() {
        const sig = this.signals;
        if (!sig?.sid || !this.followSeen) return;
        const prev = this.followSeen.get(sig.sid) ?? null;
        this.followSeen.set(sig.sid, prev ? { ...sig, board: prev.board || sig.board, evidence: prev.evidence || sig.evidence, edits: prev.edits || sig.edits } : sig);
        if (this.followSeen.size > 200) this.followSeen.delete(this.followSeen.keys().next().value);
        const tab = autoFollowTarget(prev, sig);
        if (!tab || this.isOpen || this.userClosed?.has(sig.sid) || !(globalThis.innerWidth >= 1180)) return;
        this.hooks?.toggle?.(tab);
    }
    /** 一轮结束：文件可能有增删改，「文件」页重新读一遍 */
    turnEnded() {
        this.dirs.clear();
        if (this.isOpen && S.panelTab === 'files')
            void this.render();
    }
    async render(tabsReady = false) {
        if (!this.isOpen)
            return;
        if (tabsReady !== true) this.drawTabs();
        clearInterval(this.timer);
        const v = currentView();
        const generation = this.renderGeneration = (this.renderGeneration ?? 0) + 1;
        const tab = S.panelTab, sid = v?.sid, loc = currentLoc();
        if (tab!=='board' || sid!==this.boardPage?.sid) this.boardPage?.ticker?.stopLayout?.();
        if (sid!==this.boardPage?.sid) this.boardPage=null;
        const isCurrent = () => this.isOpen && this.renderGeneration === generation
            && S.panelTab === tab && currentView()?.sid === sid && currentLoc() === loc;
        if (!v && S.panelTab !== 'bg' && S.panelTab !== 'files' && S.panelTab !== 'exploration') {
            this.body.replaceChildren(h('div', { class: 'empty' }, '先打开一条会话。'));
            return;
        }
        // 换了标签 / 会话才淡入；同一页的实时刷新不重放
        const changed = this.shownTab !== S.panelTab || this.shownSid !== v?.sid;
        if (changed && this.shownTab) {
            this.scrollPositions.set(`${this.shownSid ?? 'home'}\0${this.shownTab}`, this.body.scrollTop);
            // Keep UI memory bounded when opening many sessions.
            if (this.scrollPositions.size > 160) this.scrollPositions.delete(this.scrollPositions.keys().next().value);
        }
        if (this.shownSid !== v?.sid) {
            this.seenNotes.clear();
            this.seenEv.clear();
        }
        // 只有同页实时刷新才把“刚进来的”高亮；切标签 / 换会话不高亮（避免一打开就全闪）
        this.liveRefresh = !changed;
        this.shownTab = S.panelTab;
        this.shownSid = v?.sid;
        const capturedResultAnchor = this.body?._resultOuterAnchor;
        const keepScroll = !changed ? this.body.scrollTop : this.scrollPositions.get(`${v?.sid ?? 'home'}\0${S.panelTab}`) ?? 0;
        try {
            if (S.panelTab === 'exploration') {
                this.explorationContainer ??= h('div', { class: 'exploration-host' });
                this.explorationPanel ??= new ExplorationPanel({
                    container: this.explorationContainer,
                    getContext: () => ({ sid: currentView()?.sid, loc: currentLoc(), view: currentView() }),
                    onOpenSession: async id => {
                        await this.hooks.openSession?.(id);
                        if (!this.isOpen || S.panelTab !== 'exploration')
                            this.openTab('exploration');
                    },
                });
                if (this.body.firstElementChild !== this.explorationContainer) this.body.replaceChildren(this.explorationContainer);
                this.explorationPanel.update({ sid: v?.sid, loc, view: v, state: v?.state.exploration ?? null });
            }
            else if (S.panelTab === 'tasks')
                this.tasks();
            else if (S.panelTab === 'changes')
                await this.changes(v.sid, v.state.cwd, isCurrent);
            else if (S.panelTab === 'files')
                await this.files(loc, isCurrent);
            else if (S.panelTab === 'agents')
                this.agents();
            else if (S.panelTab === 'log')
                this.log();
            else if (S.panelTab === 'evidence')
                this.evidence();
            else if (S.panelTab === 'board')
                this.board();
            else {
                await this.background(isCurrent);
                if (!isCurrent()) return;
                this.timer = setInterval(() => void this.background(isCurrent), 3000);
            }
            if (!isCurrent()) return;
            if (changed)
                enter(this.body, 'fade');
            if (this.body.scrollTop !== keepScroll && (changed || capturedResultAnchor === this.body?._resultOuterAnchor))
                this.body.scrollTop = keepScroll;
        }
        catch (e) {
            if (!isCurrent()) return;
            this.body.replaceChildren(h('div', { class: 'empty' }, String(e.message)));
        }
    }
    /** 实时刷新时，第一次出现的条目返回高亮类；切标签 / 换会话不高亮 */
    freshMark(id, set) {
        if (id == null)
            return '';
        const isNew = !set.has(id);
        set.add(id);
        return isNew && this.liveRefresh ? ' just-added' : '';
    }
    /** 过程页内部 1 键切换条：步骤 / 子 Agent / 记录 / 后台（无需先发现隐藏下拉菜单） */
    processSubbar(activeId) {
        return h('div', { class: 'proc-subbar', role: 'tablist', 'aria-label': '执行过程视图' },
            ...this.processMeta.map(([id, label, ic]) => {
                const count = this.counts?.get(id);
                const on = activeId === id;
                return h('button', {
                    class: `psb-btn${on ? ' on' : ''}`,
                    type: 'button',
                    role: 'tab',
                    'aria-selected': String(on),
                    onclick: () => this.openTab(id),
                }, icon(ic), h('span', null, label), count ? h('em', null, count) : null);
            }));
    }
    /** 0.34 效率体检卡片：一行摘要（重复 / 失败 / 慢），点开看每一处和改进提示，点条目跳回对话（再点跳下一处） */
    diagCache = null;
    diagSection(items, cwd) {
        const v = currentView();
        const sid = v?.sid ?? '';
        const running = Boolean(v?.state?.running || v?.state?.workflow?.active);
        const len = items?.length ?? 0;
        const now = Date.now();
        let found;
        if (this.diagCache && this.diagCache.sid === sid && this.diagCache.cwd === cwd
            && (this.diagCache.len === len || (running && now - this.diagCache.at < 2500))) {
            found = this.diagCache.found;
        }
        else {
            found = diagnoseTrace(items, cwd);
            this.diagCache = { sid, cwd, len, at: now, found };
        }
        if (!found.length)
            return null;
        const cnt = (k) => found.filter(f => f.kind === k).length;
        const chips = [['repeat', '重复'], ['fail', '失败'], ['slow', '慢']].filter(([k]) => cnt(k)).map(([k, l]) => h('span', { class: `dg-chip dg-${k}` }, `${l} ${cnt(k)}`));
        const body = h('div', { class: 'dg-body', hidden: !this.diagOpen }, ...found.map(f => {
            let k = 0;
            return h('button', { class: `dg-row dg-${f.kind}`, title: '跳到对话里这一处（再点跳下一处）', onclick: () => {
                    if (!this.hooks.reveal?.(f.ids[k % f.ids.length]))
                        toast('这一处已经不在对话里了（可能被压缩了）', 'info', 2400);
                    k++;
                } }, h('span', { class: 'dg-ic' }, icon(f.icon)), h('span', { class: 'dg-c' }, h('b', null, f.title), f.detail ? h('span', { class: 'dg-d' }, f.detail) : null, h('span', { class: 'dg-tip' }, f.tip)));
        }), h('button', { class: 'btn sm dg-advise', disabled: Boolean(this.diagAdvicePending), title: '把诊断出的问题提炼成后续自动遵循的项目规则', onclick: () => void this.adviseFromDiag(found) }, icon('spark'), '生成改进建议，写进项目说明…'));
        const head = h('button', { class: `dg-head ${this.diagOpen ? 'open' : ''}`, title: '轨迹效率诊断：从本次调用记录中找出可节省的步骤', onclick: () => {
                this.diagOpen = !this.diagOpen;
                slide(body, this.diagOpen);
                head.classList.toggle('open', this.diagOpen);
            } }, icon('right', 'chev'), icon('pulse'), h('span', { class: 'dg-t' }, `效率体检 · ${found.length} 处可改进`), h('span', { class: 'grow' }), ...chips);
        return h('div', { class: 'panel-section dg' }, head, body);
    }
    /** 内部实现说明 */
    async adviseFromDiag(found) {
        if (this.diagAdvicePending)
            return;
        const v = currentView();
        const sid = v?.sid;
        const loc = v?.state?.cwd;
        if (!sid || typeof loc !== 'string' || !loc.trim()) {
            toast('请先打开有项目目录的会话，再生成改进建议。', 'info', 3500);
            return;
        }
        // Bind the source session and opaque project location before any asynchronous work.
        const inScope = () => currentView() === v && S.current === sid && v.state?.cwd === loc;
        let written = 0;
        const stopIfChanged = () => {
            if (inScope())
                return false;
            toast(`会话或项目已切换，已停止后续写入。原项目 ${loc}：已写入 ${written} 条。`, 'info', 6000, 'hadvice');
            return true;
        };
        if (!inScope())
            return;
        this.diagAdvicePending = true;
        try {
            for (const button of this.body?.querySelectorAll('.dg-advise') ?? [])
                button.disabled = true;
            const trace = (v?.items ?? []).filter(i => i.kind === 'tool' && i.name !== 'TodoWrite').slice(-80).map(i => `${i.name} | ${trunc(i.label || '', 80)} | ${i.status}${i.display ? ` (${trunc(i.display, 40)})` : ''} | ${i.ms ?? ''}`);
            toast('正在根据体检结果生成改进建议…', 'info', 60000, 'hadvice');
            const rules = await call('harness.advise', found.map(({ title, detail, tip }) => ({ title, detail, tip })), trace, loc);
            if (stopIfChanged())
                return;
            toast('', 'info', 1, 'hadvice');
            const text = await promptDialog({ title: '把经验写进项目说明', message: `目标项目：${loc}\n根据这次的效率体检总结出下面几条规则，一行一条，可以直接改。确认后会逐条追加到该项目的 SOLO.md；切换会话或项目后将停止写入。`, value: rules.join('\n'), multiline: true, wide: true, rows: 7, ok: '写进项目说明' });
            if (stopIfChanged())
                return;
            const lines = (text ?? '').split(/\r?\n/).map(l => l.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean);
            if (!lines.length)
                return;
            let file;
            for (const l of lines) {
                if (stopIfChanged())
                    return;
                file = await call('memory.append', loc, `${l}（效率体检）`);
                written++;
                // An already sent append can finish; never continue into another session.
                if (stopIfChanged())
                    return;
            }
            toast(`已写进项目说明：${file || loc}（${written} 条）`, 'info', 4500);
        }
        catch (e) {
            toast('', 'info', 1, 'hadvice');
            errorToast(new Error(`项目 ${loc}：已写入 ${written} 条（已确认）。${String(e?.message ?? e)}；如写入失败，请检查该项目说明后再重试。`));
        }
        finally {
            this.diagAdvicePending = false;
            for (const button of this.body?.querySelectorAll('.dg-advise') ?? [])
                button.disabled = false;
        }
    }
    /** 0.32 活动图点节点：跳到对话里那次调用；真实工作流则跳到对应步骤 */
    flowNodeClick(i) {
        if (!this.flowWf)
            return;
        if (!this.flowWf.isActivity) {
            if (!this.hooks.revealStep?.(i))
                toast('这一步还没有在对话中执行', 'info', 2200);
            return;
        }
        const st = this.flowWf.steps[i];
        if (!st?.ids?.length)
            return;
        const k = this.flowJump?.id === st.id ? (this.flowJump.k + 1) % st.ids.length : 0;
        this.flowJump = { id: st.id, k };
        if (!this.hooks.reveal?.(st.ids[k]))
            toast('这一步已经不在对话里了（可能被压缩了）', 'info', 2400);
    }
    /** 0.32 证据 / 笔记：跳到对话里记录它的那次 Notes 调用（子 Agent 记的也能找到） */
    jumpToNote(noteId) {
        const pre = String(noteId ?? '').split('.')[0];
        const src = pre ? (currentView()?.items ?? []).find(x => x.kind === 'tool' && x.name === 'Notes' && notePrefix(x.id) === pre) : undefined;
        if (!src || !this.hooks.reveal?.(src.id))
            toast('这条记录的原始调用已经不在对话里了（可能被压缩归档）', 'info', 2600);
    }
    /** 任务页里的工作流：默认画成流程图（DOM 常驻，状态变化只改样式类，过渡才丝滑），可以切成列表 */
    wfSection(wf, sid, liveState, items) {
        if (!wf)
            return null;
        this.flowWf = wf;
        if (!this.wfSec) {
            this.flowView = new FlowView({ mode: 'panel', onNode: i => this.flowNodeClick(i) });
            this.wfHead = h('h4', { class: 'wf-flow-h' });
            this.wfNote = h('div', { class: 'wf-panel-status', hidden: true });
            this.wfBody = h('div', { class: 'wf-body' });
            this.wfSec = h('div', { class: 'panel-section wf-flow' }, this.wfHead, this.wfNote, this.wfBody);
        }
        const mode = this.wfMode ?? 'flow';
        const steps = Array.isArray(wf.steps) ? wf.steps : [];
        const normSt = s => {
            const v = typeof s === 'string' ? s.trim().toLowerCase() : '';
            if (v === 'canceled') return 'cancelled';
            if (v === 'resuming') return 'resumed';
            if (v === 'error') return 'failed';
            if (v === 'completed' || v === 'succeeded') return 'done';
            return v || 'pending';
        };
        const cp = workflowProgress(wf);
        const tones = {'启动中':'wf-badge-starting','等待确认':'amber','恢复中':'wf-badge-resumed','运行中':'accent','已完成':'green','失败':'red','已取消':'wf-badge-cancelled','已停止':'wf-badge-stopped','已暂停':'wf-badge-stopped','已中断':'wf-badge-stopped'};
        const state = cp ? [tones[cp.title] || '',cp.title] : wf.isActivity && wf.active ? ['accent','运行中'] : ['',steps.length+' 步'];
        const seg = h('div', { class: 'seg wf-mode' }, ...[['flow', '流程图'], ['list', '列表']].map(([id, label]) => h('button', { class: mode === id ? 'on' : '', onclick: () => {
                this.wfMode = id;
                this.tasks();
            } }, label)));
        this.wfHead.replaceChildren(icon('flow'), h('span', { class: 'wf-name' }, wf.name), h('span', { class: `badge ${state[0]}` }, state[1]), h('span', { class: 'grow' }), seg);
        const snapshotLabel = !wf.isActivity && (wf.id === 'daily-doc-polish' || wf.id === 'project-daily-doc-polish')
            ? '会话快照 · ' + (steps.length ? steps.length + ' 步' : '步数未记录') + '（不随模板更新）' : '';
        this.wfNote.hidden = !cp && !snapshotLabel;
        if (cp) {
            const reason = wf.reason || wf.cancelReason || wf.error || wf.steps[wf.index]?.note;
            const live = liveState?.running && !cp.active ? sessionProgress(liveState,items) : null;
            this.wfNote.textContent = [cp.line,cp.step,typeof reason === 'string' && reason.slice(0,180),live?.label,snapshotLabel].filter(Boolean).join(' · ');
        } else this.wfNote.textContent = snapshotLabel;
        if (mode === 'list') {
            this.wfBody.replaceChildren(h('ul', { class: 'todo-list wf-step-list' }, steps.map((x, i) => {
                const xs = normSt(x.status);
                const liCls = xs === 'done' ? 'done'
                    : xs === 'running' || xs === 'waiting' || xs === 'starting' || xs === 'resumed' ? `doing s-${xs}`
                        : xs === 'failed' ? 'fail'
                            : xs === 'cancelled' || xs === 'stopped' ? `stopped s-${xs}`
                                : xs === 'skipped' ? 'skipped' : '';
                const boxIcon = xs === 'done' ? icon('check')
                    : xs === 'failed' ? icon('x')
                        : xs === 'stopped' || xs === 'cancelled' ? icon('stop')
                            : xs === 'waiting' ? icon('pin')
                                : xs === 'skipped' ? icon('right')
                                    : xs === 'resumed' ? icon('refresh') : null;
                const tag = xs === 'cancelled' ? '已取消' : xs === 'stopped' ? '已停止' : xs === 'skipped' ? '已跳过' : xs === 'waiting' ? '待确认' : xs === 'starting' ? '启动中' : xs === 'resumed' ? '断点恢复' : '';
                return h('li', { class: liCls, style: 'cursor: pointer', title: x.note ? `${x.title} · ${x.note}` : '点击跳到对话里这一步', onclick: () => this.flowNodeClick(i) },
                    h('span', { class: 'box' }, boxIcon),
                    h('span', { class: 'wf-li-copy' },
                        `${i + 1}. ${x.title}`,
                        tag ? h('span', { class: `wf-li-tag s-${xs}` }, tag) : null,
                        wf.isActivity && x.sub && x.kind !== 'turn' ? h('span', { class: 'wf-choice' }, ` · ${x.sub}`) : null,
                        x.kind === 'route' && wf.choices?.[i] ? h('span', { class: 'wf-choice' }, `→ ${wf.choices[i]}`) : null,
                        x.visits > 1 ? h('span', { class: 'wf-choice' }, `×${x.visits}`) : null,
                        x.kind === 'agent' && x.agent ? h('span', { class: `achip ag-${agentInfo(x.agent).color}`, style: 'margin-left:6px' }, h('i'), agentInfo(x.agent).label) : null,
                        x.note ? h('span', { class: `wf-li-note s-${xs}` }, ` · ${String(x.note).slice(0, 60)}`) : null));
            })));
        }
        else {
            if (this.wfBody.firstChild !== this.flowView.el)
                this.wfBody.replaceChildren(this.flowView.el);
            this.flowView.set({ ...wf, sid, steps: steps.map(x => ({ ...x, sub: x.sub ?? (x.kind === 'agent' && x.agent ? agentInfo(x.agent).label : undefined), color: x.color ?? (x.kind === 'agent' && x.agent ? agentInfo(x.agent).color : undefined) })) });
        }
        return this.wfSec;
    }
    // This region is independent of the heavy scoreboard. Use only records
    // already present in this view and never infer platform acceptance.
    refreshBoardResults(view) {
        const page = this.boardPage;
        if (!page || page.sid !== view?.sid || this.body.firstChild !== page.root) return;
        const rows = this.displayResults(view).filter(r => r.status !== 'wrong');
        const key = JSON.stringify(rows);
        if (key === page.resultKey) { watchTickerLayout(page.ticker); return; }
        const entries = rows.filter(hasResultTitle).map(r => ({ title: r.topic, value: r.value, status: r.status }));
        const previous = page.ticker?.el.parentNode === page.resultHost ? page.ticker : null;
        if (!entries.length || !previous) stopTickerLayout(page.ticker);
        page.ticker = entries.length ? boardMarquee(entries, page.paused, p => { page.paused = p; }, previous) : null;
        const ticker = page.ticker?.el;
        const list = rows.length ? this.resultSection(rows, page.sid) : null;
        updateResultRegion(page.resultHost, [ticker, list].filter(Boolean), page.sid, this.body);
        watchTickerLayout(page.ticker);
        page.resultKey = key;
    }
    /** 证据板：Agent 记下的关键证据和最终答案，按题目分成可收缩的块（丝滑展开） */
    /** 0.44 比赛看板：把 Notes 里按题（topic）分组的记分板渲染成一屏——状态 / 类别 / 分值 / flag / 谁在做 */
    board() {
        const st = currentView()?.state;
        const campaign = st?.competition;
        const flagCtx = flagContextOf(st);
        const allGroups = groupEvidence(st?.notes?.items, true, flagCtx);
        const topicParts = key => key.match(/^\s*[\[【]\s*([^\]】·|,，\s]+)\s*[·|,，]?\s*(\d+)?\s*[\]】]\s*(.*)$/);
        const titleOf = key => (topicParts(key)?.[3] || key || '未归类').trim();
        // 2.6.60：过滤“总览/汇总/题单”等非具体赛题的元主题，并将无类别前缀的同题名组（如“幽灵立柱”）合并到唯一对应的“[misc] 幽灵立柱”
        const rawGroups = allGroups.filter(g => g.key && !META_BOARD_TOPIC_RE.test(titleOf(g.key)));
        const prefixedByTitle = new Map();
        for (const g of rawGroups) {
            if (!topicParts(g.key))
                continue;
            const tk = titleOf(g.key).toLowerCase();
            prefixedByTitle.set(tk, !prefixedByTitle.has(tk) ? g : null);
        }
        const groups = [];
        for (const g of rawGroups) {
            if (!topicParts(g.key)) {
                const target = prefixedByTitle.get(titleOf(g.key).toLowerCase());
                if (target) {
                    target.answers = [...target.answers, ...g.answers];
                    target.evidence = [...target.evidence, ...g.evidence];
                    target.openCount += g.openCount;
                    target.solved = target.solved || g.solved;
                    target.hasGoal = target.hasGoal || g.hasGoal;
                    continue;
                }
            }
            groups.push(g);
        }
        const view = currentView(), sid = view?.sid;
        if (!this.boardPage || this.boardPage.sid !== sid) {
            this.boardPage?.ticker?.stopLayout?.();
            const content = h('div', { class: 'bd-content' }), resultHost = h('div', { class: 'bd-live-results' });
            const handoff = boardHandoffControl(h, copyFlag, () => this.isOpen && this.boardPage?.handoff === handoff &&
                handoff.el.isConnected && currentView()?.sid === sid && S.panelTab === 'board');
            this.boardPage = { sid, content, resultHost, handoff, root: h('div', { class: 'bd-page' }, resultHost, content, handoff.el), paused: false };
        }
        const page = this.boardPage;
        if (this.body.firstChild !== page.root) this.body.replaceChildren(page.root);
        this.refreshBoardResults(view);
        const planStates = campaign ? null : boardPlanStates(groups, st?.todos, titleOf);
        // 2.6.60：显式关联正在运行中的子 Agent（activeTopics 来自 Agent.subagents 权威登记，不做自由文本猜测）
        const activeByGroup = new Map();
        if (!campaign && st?.running && Array.isArray(st?.activeTopics) && st.activeTopics.length) {
            const titleMap = new Map();
            for (const g of groups) {
                const tk = titleOf(g.key).toLowerCase();
                titleMap.set(tk, !titleMap.has(tk) ? g.key : null);
            }
            for (const at of st.activeTopics) {
                const rawT = String(at?.topic ?? '').trim();
                if (!rawT) continue;
                const exact = groups.find(g => g.key === rawT)?.key;
                const matchedKey = exact || titleMap.get(titleOf(rawT).toLowerCase());
                if (matchedKey && !activeByGroup.has(matchedKey))
                    activeByGroup.set(matchedKey, String(at?.agent || 'agent'));
            }
        }
        const parse = (g) => {
            const m = topicParts(g.key);
            const answers = g.answers.filter(a => a.kind !== 'flag' || displayFlagLiteral(a.text));
            const outcome = new Map(answers.map(a => [a, answerOutcome(a, flagCtx)]));
            const confirmed = answers.find(a => outcome.get(a) === 'solved');
            const cand = answers.find(a => outcome.get(a) === 'candidate');
            const approach = answers.find(a => outcome.get(a) === 'approach');
            const pick = confirmed || cand || approach || g.evidence[0];
            const plan = planStates?.get(g.key);
            const activeAgent = activeByGroup.get(g.key) || '';
            const planWorking = plan?.has('in_progress') === true;
            const working = Boolean(activeAgent) || planWorking;
            const status = confirmed ? 'solved' : cand ? 'candidate' :
                activeAgent ? 'solving' :
                planWorking ? (st.running ? 'working' : 'pausedPlan') :
                approach ? 'approach' :
                g.openCount ? 'hypothesis' : g.evidence.length ? 'evidence' :
                plan?.has('pending') ? 'planned' : plan?.has('completed') ? 'donePlan' : 'unknown';
            const rawBy = activeAgent || pick?.by || '';
            return {
                cat: m ? m[1] : '',
                pts: m && m[2] ? Number(m[2]) : null,
                title: (m && m[3]) || g.key,
                full: g.key,
                evidenceCount: g.evidence.length + g.answers.filter(a => a.evidence).length, openCount: g.openCount, hasApproach: Boolean(approach),
                status, working,
                by: rawBy ? (agentInfo(rawBy)?.label || rawBy) : '',
            };
        };
        const rows = groups.map(parse);
        const rank = { solving: 0, working: 0, candidate: 1, approach: 1, pausedPlan: 2, hypothesis: 2, evidence: 2, planned: 2, donePlan: 2, unknown: 2, solved: 3 };
        if (!campaign) rows.sort((a, b) => (rank[a.status] - rank[b.status]) || ((b.pts || 0) - (a.pts || 0)));
        const unlinked = !campaign && st?.running === true && rows.some(r => r.status !== 'solved') &&
            !rows.some(r => r.status !== 'solved' && r.working);
        const contentKey = JSON.stringify([campaign, rows, unlinked]);
        if (page.contentKey === contentKey) return;
        page.contentKey = contentKey;
        page.handoff.update(rows, campaign);
        if (campaign) {
            const head = h('div', { class: 'bd-head' },
                h('b', null, `平台已解 ${campaign.solved ?? '未知'} / ${campaign.discovered ?? '未知'}`),
                h('span', null, `范围 ${campaign.scope?.length ?? '未知'} · 剩余 ${campaign.remaining ?? '未知'}`),
                h('span', null, campaign.inventoryComplete ? '题单已核对' : '题单待核对'),
                campaign.conflictCount ? h('span', null, `${campaign.conflictCount} 题状态冲突待核对`) : null,
                campaign.pendingSubmissions ? h('span', null, `${campaign.pendingSubmissions} 条提交待核对`) : null,
                campaign.activeEnvironments?.length ? h('span', null, `${campaign.activeEnvironments.length} 个实例待回收`) : null,
                h('span', { class: 'grow' }),
                this.hooks?.openChallengeHub ? h('button', { class: 'btn sm', title: '投放新题或同步 CTF 平台新题', onclick: () => this.hooks.openChallengeHub('drop') }, icon('plus'), '加题 / 爬题') : null,
                h('button', { class: 'btn sm ghost', title: '需要联网；不要粘贴账号口令或私钥', onclick: () => void call('shell.external', 'https://gchq.github.io/CyberChef/') }, icon('external'), 'CyberChef'));
            const pending = (Array.isArray(campaign.next) ? campaign.next : []).filter(Boolean).map(item => {
                const [label, cls] = campaignStatuses.get(item.status) || boardStatuses.unknown;
                return h('div', { class: 'bd-row' },
                    h('span', { class: `bd-st ${cls}`, title: '题目记录的状态，不代表当前会话正在执行此项。' }, label),
                    h('span', { class: 'bd-cat' }, item.category),
                    h('span', { class: 'bd-t' }, item.name),
                    h('span', { class: `bd-p${item.points == null ? ' muted' : ''}`, title: item.points == null ? '平台未提供分值' : '' }, item.points == null ? '—' : String(item.points)), this.hooks?.exportWp ? h('button', { type: 'button', class: 'bd-wp-btn', title: `一键导出「${item.name}」Writeup（Shift+点击直接保存 .md）`, onclick: (e) => { e.stopPropagation(); this.hooks.exportWp(item.name, Boolean(e.shiftKey)); } }, icon('book'), 'WP') : null);
            });
            page.content.replaceChildren(head, h('div', { class: 'bd-list' }, ...pending));
            return;
        }
        if (!groups.length) {
            page.content.replaceChildren(h('div', { class: 'empty' }, '还没有带题名的题目进度。这里不根据本地结果条数推断平台得分。'), this.hooks?.openChallengeHub ? h('div', { style: 'display:flex;justify-content:center;gap:8px;margin-top:8px' }, h('button', { class: 'btn sm primary', onclick: () => this.hooks.openChallengeHub('drop') }, icon('plus'), '投放新题'), h('button', { class: 'btn sm', onclick: () => this.hooks.openChallengeHub('crawl') }, icon('globe'), '平台自动爬题')) : null);
            return;
        }
        const solved = rows.filter(r => r.status === 'solved');
        const pts = solved.reduce((s, r) => s + (r.pts || 0), 0);
        const head = h('div', { class: 'bd-head' }, h('b', {title:'按本地已确认答案计数，不是平台回执'}, `本地已解 ${solved.length} / ${rows.length}`), pts ? h('span', { class: 'bd-pts' }, `${pts} 分`) : null, h('span', { class: 'grow' }), this.hooks?.openChallengeHub ? h('button', { class: 'btn sm', title: '中途来了新题？点此直接投入当前会话或从平台爬取新题', onclick: () => this.hooks.openChallengeHub('drop') }, icon('plus'), '加题 / 爬题') : null);
        const notice = unlinked ? h('small', {class:'bd-head bd-note'}, '会话在运行，但当前活动未关联到具体未解题。') : null;
        const rowEl = (r) => {
            const [stxt, scls] = boardStatuses[r.status];
            const row = h('div', { class: `bd-row ${scls}` }, h('span', { class: `bd-st ${scls}` }, stxt), r.cat ? h('span', { class: 'bd-cat' }, r.cat) : null, h('span', { class: 'bd-t', title: r.full }, r.title), r.pts ? h('span', { class: 'bd-p' }, String(r.pts)) : null, r.by ? h('span', { class: 'bd-by', title: '由 ' + r.by }, r.by) : null, this.hooks?.exportWp ? h('button', { type: 'button', class: 'bd-wp-btn', title: `一键导出「${r.title}」Writeup（Shift+点击直接保存 .md）`, onclick: (e) => { e.stopPropagation(); this.hooks.exportWp(r.full || r.title, Boolean(e.shiftKey)); } }, icon('book'), 'WP') : null);
            return row;
        };
        page.content.replaceChildren(head, ...(notice ? [notice] : []), h('div', { class: 'bd-list' }, ...rows.map(rowEl)));
    }
    evidence() {
        const view = currentView(), st = view?.state;
        if (this.ocrReview?.sid !== view?.sid) this.ocrReview = view?.sid && !st?.remote ? new OcrReviewSection(view.sid) : null;
        const ocr = this.ocrReview?.el;
        void this.ocrReview?.refresh();
        const flagCtx = flagContextOf(st);
        const groups = groupEvidence(st?.notes?.items, false, flagCtx);
        this.evClosed ??= new Map();
        if (!groups.length) {
            this.body.replaceChildren(...[h('div', { class: 'empty' }, 'Agent 调查时记下的关键证据和最终答案会出现在这里。一次给多道题时，会按题目分块，每块有它的答案和关键证据。'), ocr].filter(Boolean));
            return;
        }
        const multi = groups.length > 1;
        const done = groups.filter(g => g.solved).length;
        const byTag = (x) => x.by ? h('span', { class: `ev-by ag-${agentInfo(x.by).color}`, title: `由子 Agent「${agentInfo(x.by).label}」记录` }, icon('bot'), agentInfo(x.by).label) : null;
        const locBtn = (x) => x.id ? iconBtn('target', '跳到对话里记录它的地方', () => this.jumpToNote(x.id), 'sm ev-loc') : null;
        const evRow = (x) => h('div', { class: `ev-item${this.freshMark(x.id, this.seenEv)}` }, h('div', { class: 'ev-dot' }), h('div', { class: 'ev-c' }, h('div', { class: 'ev-t' }, x.text, byTag(x), locBtn(x)), x.evidence ? h('div', { class: 'ev-ev' }, icon('search'), x.evidence) : null));
        const ansRow = (x) => {
            const outcome = answerOutcome(x, flagCtx);
            // 2.6.66：没拿到 flag / 结果的「答案」只是思路，换一种颜色，不和已确认的答案混在一起
            const stt = outcome === 'approach' && x.status !== 'ruled_out' ? ['思路', 'idea'] : x.status === 'confirmed' ? ['已确认', 'ok'] : x.status === 'ruled_out' ? ['已排除', 'out'] : ['待确认', ''];
            return h('div', { class: `ev-ans ${stt[1]}${this.freshMark(x.id, this.seenEv)}` }, h('div', { class: 'ev-ans-top' }, h('span', { class: 'ev-ans-txt', title: '点击复制', onclick: () => copyFlag(x.text) }, x.text), byTag(x), h('span', { class: `ev-st ${stt[1]}` }, stt[0]), locBtn(x), iconBtn('copy', '复制', () => copyFlag(x.text), 'sm')), x.evidence ? h('div', { class: 'ev-ev' }, icon('search'), x.evidence) : null);
        };
        const blocks = groups.map((g, i) => {
            const closed = this.evClosed.has(g.key) ? this.evClosed.get(g.key) : g.solved && multi;
            const body = h('div', { class: 'ev-body', hidden: closed }, g.answers.length ? h('div', { class: 'ev-sec' }, h('h6', null, !g.solved && g.approach ? '目前思路（还没拿到 flag / 结果）' : '最终答案'), ...g.answers.map(ansRow)) : null, g.evidence.length ? h('div', { class: 'ev-sec' }, h('h6', null, '关键证据'), ...g.evidence.map(evRow)) : null, !g.answers.length && g.openCount ? h('div', { class: 'ev-pending' }, `还在调查，${g.openCount} 条假设待验证`) : null);
            const counts = [g.evidence.length ? `${g.evidence.length} 证据` : null, g.answers.length ? `${g.answers.length} 答案` : null].filter(Boolean).join(' · ');
            const head = h('button', { class: `ev-head ${closed ? 'closed' : ''}`, onclick: () => {
                    const nowClosed = !body.hidden;
                    this.evClosed.set(g.key, nowClosed);
                    slide(body, !nowClosed);
                    head.classList.toggle('closed', nowClosed);
                } }, icon('right', 'chev'), h('span', { class: 'ev-ic' }, g.solved ? icon('check') : icon('clip')), h('b', { class: 'ev-title' }, multi ? `${i + 1}. ${g.title}` : g.title), h('span', { class: 'grow' }), g.solved ? h('span', { class: 'ev-badge' }, '已解') : g.approach ? h('span', { class: 'ev-badge idea', title: '记了结论但没拿到 flag / 结果，不算已解' }, '有思路') : null, counts ? h('span', { class: 'ev-n' }, counts) : null, this.hooks?.exportWp ? h('span', { class: 'ev-wp-btn', role: 'button', tabindex: '0', title: `一键导出「${g.title}」Writeup（Shift+点击直接保存 .md）`, onclick: (e) => { e.stopPropagation(); this.hooks.exportWp(g.key || g.title, Boolean(e.shiftKey)); }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); this.hooks.exportWp(g.key || g.title, Boolean(e.shiftKey)); } } }, icon('book'), '导出 WP') : null);
            return h('div', { class: `ev-block ${g.solved ? 'solved' : g.approach ? 'approach' : ''}` }, head, body);
        });
        const allAns = groups.flatMap(g => g.answers.filter(a => a.status !== 'ruled_out' && answerOutcome(a, flagCtx) !== 'approach').map(a => `${g.title}: ${a.text}`)).join('\n');
        this.body.replaceChildren(...[h('div', { class: 'ev-wrap' }, multi ? h('div', { class: 'ev-top' }, h('span', { class: 'ev-top-t' }, icon('clip'), '证据板'), h('span', { class: 'grow' }), allAns ? iconBtn('copy', '复制全部答案（题目: 答案）', () => copyFlag(allAns), 'sm') : null, h('span', { class: 'kbd' }, `${done}/${groups.length} 已解`)) : null, ...blocks), ocr].filter(Boolean));
    }
    // Newly received rows come first so a long result list / ticker doesn't hide them.
    // Repeated snapshots and changes to a status do not reorder existing rows.
    orderResults(rows, sid) {
        const keys = rows.map(f => displayRowKey(f));
        const prior = this.resultOrder?.sid === sid ? this.resultOrder.keys : [];
        const existing = new Set(prior), available = new Map(keys.map((k, i) => [k, rows[i]]));
        const order = [...keys.filter(k => !existing.has(k)), ...prior.filter(k => available.has(k))];
        this.resultOrder = {sid, keys:order};
        return order.map(k => available.get(k));
    }
    // UI-only overrides, scoped by session. Never write flags or inferred topics into a session.
    displayResults(view) {
        const rows=projectResultRows(view?.state, displayTopicResolver(view));
        const sid=view?.sid;
        const store=this.resultTitleStoreFor(sid);
        if(store?.disk.size){
            void store.warm(rows.map(f=>displayRowKey(f)),()=>{
                if(this.resultTitleStore===store && currentView()?.sid===sid)this.update(true);
            });
        }
        if(!store?.labels.size)return this.orderResults(rows,sid);
        const merged=new Map(), order={candidate:0,verified:1,wrong:2};
        for(const f of rows) {
            const sourceKey=displayRowKey(f);
            const topic=store.lookup(sourceKey) ?? f.topic;
            const key=displayRowKey(f,topic);
            const prev=merged.get(key);
            if(!prev) merged.set(key,{...f,topic,sourceKeys:[sourceKey]});
            else {prev.sourceKeys.push(sourceKey); if(order[f.status]>order[prev.status]) prev.status=f.status;}
        }
        return this.orderResults([...merged.values()], sid);
    }
    resultTitleStoreFor(sid) {
        if(!sid)return null;
        if(this.resultTitleStore?.sid!==sid)this.resultTitleStore=new ResultTitleStore(sid);
        return this.resultTitleStore;
    }
    async chooseResultTitle(f,sid) {
        const view=currentView();if(!sid||view?.sid!==sid)return;
        const names=new Set(this.displayResults(view).filter(hasResultTitle).map(r=>r.topic));
        for(const n of view.state?.competition?.next??[])if(hasResultTitle({topic:n?.name}))names.add(n.name);
        for(const g of groupEvidence(view.state?.notes?.items, true))if(g.key && !META_BOARD_TOPIC_RE.test(g.key.replace(/^\s*[\[【][^\]】]+[\]】]\s*/,'').trim()) && hasResultTitle({topic:g.key}))names.add(g.key);
        const input=h('input',{class:'input',placeholder:'选择已有题名，或输入实际题目名',maxlength:200,'aria-label':'实际题名'});
        input.value=hasResultTitle(f)?f.topic:'';
        const select=names.size?h('select',{class:'input','aria-label':'选择已有题目',onchange:()=>{if(select.value)input.value=select.value;}},
            h('option',{value:''},'选择已有题目…'),...[...names].sort().map(n=>h('option',{value:n},n))):null;
        let busy=false;
        const submit=async()=>{
            if(busy)return;
            if(currentView()?.sid!==sid){close();return;}
            const clean=input.value.trim();
            if(!hasResultTitle({topic:clean})||clean.length>200||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(clean)||displayFlagLiteral(clean)||clean.includes(f.value)){
                toast('请填写实际题名，不要填写占位文字或 flag');return;
            }
            busy=true;
            const store=this.resultTitleStoreFor(sid);
            const saved=await store.assign(f.sourceKeys??[displayRowKey(f)],clean);
            close();
            if(currentView()?.sid===sid){this.update(true);toast(saved?'已保存此会话的题名':'已在本窗口归组；本机存储不可用');}
        };
        const close=openDialog({title:'标注题名',message:'只修改本机此会话的显示归属，不改原始记录。',body:h('div',{class:'result-title-editor'},
            select,input,h('div',{class:'actions'},h('button',{type:'button',class:'btn ghost',onclick:()=>close()},'取消'),
                h('button',{type:'button',class:'btn primary',onclick:submit},'保存题名')))});
        input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();void submit();}});
        input.focus();
    }
    resultSection(rows,sid) {
        return flagsSection(rows,{
            organize:inbox=>{
                if(currentView()?.sid!==sid)return;
                const list=h('div',{class:'result-inbox-list',style:'max-height:52vh;overflow:auto'});
                for(const f of inbox)list.append(h('div',{class:'result-inbox-row',style:'display:flex;align-items:center;gap:8px;margin:8px 0'},
                    h('div',{style:'flex:1;min-width:0;overflow-wrap:anywhere'},h('code',{dir:'auto'},f.value),
                        f.ownershipRef?h('div',{class:'result-ref',dir:'auto'},displayOwnershipRef(f)):null),
                    h('span',{class:'flag-badge'},f.status==='wrong'?'已排除':f.status==='verified'?'本机已确认':'未验证'),
                    iconBtn('copy','复制原值',()=>copyFlag(f.value),'sm'),
                    h('button',{type:'button',class:'btn sm ghost',onclick:()=>{close();void this.chooseResultTitle(f,sid);}},'选择题目')));
                const close=openDialog({title:'整理题名',message:'这些记录缺少唯一来源。选择题目后才会出现在对应题名下；这不会修改验证状态。',body:h('div',null,list,
                    h('div',{class:'actions'},h('button',{type:'button',class:'btn ghost',onclick:()=>close()},'关闭')))});
            },
            rename:f=>this.chooseResultTitle(f,sid),
            save: f=> {
                if(currentView()?.sid!==sid) return;
                if (this.hooks?.exportWp) { this.hooks.exportWp(f?.topic || '', false); return; }
                try { downloadWriteup(f); toast('已请求保存 WP 草稿'); }
                catch { toast('无法保存 WP 草稿'); }
            },
        });
    }
    refreshStepsResults(view) {
        if(!this.tasksTop || this.tasksResultSid!==view?.sid) return;
        const rows=this.displayResults(view), key=JSON.stringify(rows);
        if(key===this.tasksResultKey)return;
        this.tasksResultKey=key;
        const section=this.resultSection(rows,view?.sid);
        updateResultRegion(this.tasksTop, section?[section]:[], view?.sid, this.body);
    }
    tasks() {
        const v = currentView();
        const st = v?.state;
        const todos = st?.todos ?? [];
        const wfSec = this.wfSection(st?.workflow ?? activityFlow(v?.items, st?.running), v?.sid, st, v?.items);
        const diagSec = this.diagSection(v?.items, st?.cwd);
        const nbSec = notebookSection(st?.notes, id => this.freshMark(id, this.seenNotes), id => this.jumpToNote(id));
        // 五个固定的格子：过程切页条 + 2.55.0 实时 Agent Ops 遥测驾驶舱 + 顶部 flag + 流程图 + 本轮摘要 + 其余区
        if (!this.tasksWrap) {
            this.tasksSub = h('div');
            this.opsCockpit = createOpsCockpit({
                onContext: () => this.hooks?.openContext?.(),
                onArch: () => this.hooks?.openArch?.(),
                onTeam: (tab = 'board') => this.hooks?.openTeam?.(tab),
                onTrajectory: () => this.hooks?.openTeam?.('trajectory'),
            });
            this.tasksOps = h('div', { class: 'tasks-ops-slot' }, this.opsCockpit.el);
            this.tasksTop = h('div');
            this.tasksWf = h('div');
            this.tasksAccept = h('div');
            this.tasksRest = h('div');
            this.tasksWrap = h('div', { class: 'tasks-wrap' }, this.tasksSub, this.tasksOps, this.tasksTop, this.tasksWf, this.tasksAccept, this.tasksRest);
        }
        this.tasksSub.replaceChildren(this.processSubbar('tasks'));
        this.opsCockpit?.update(st);
        const acceptReport = turnAcceptance(v, S.prefs);
        const acceptKey = acceptReport?.hasActivity ? JSON.stringify([v?.sid, acceptReport.domain, acceptReport.pills, acceptReport.rows]) : '';
        if (this.tasksAcceptKey !== acceptKey) {
            const wasOpen = this.tasksAcceptSid === v?.sid && Boolean(this.tasksAccept.firstChild?.open);
            this.tasksAcceptKey = acceptKey;
            this.tasksAcceptSid = v?.sid;
            const acceptance = acceptKey ? renderTurnAcceptance(v, S.prefs, id => this.hooks?.reveal?.(id), { requireActivity: true, open: wasOpen }) : null;
            this.tasksAccept.replaceChildren(...(acceptance ? [acceptance] : []));
        }
        if (this.body.firstChild !== this.tasksWrap || this.body.childNodes.length !== 1)
            this.body.replaceChildren(this.tasksWrap);
        if (this.tasksResultSid !== v?.sid) {
            this.tasksResultSid = v?.sid;
            this.tasksResultKey = undefined;
        }
        this.refreshStepsResults(v);
        const flagSec = Boolean(this.tasksTop.firstChild);
        if (wfSec) {
            if (this.tasksWf.firstChild !== wfSec)
                this.tasksWf.replaceChildren(wfSec);
        }
        else if (this.tasksWf.firstChild)
            this.tasksWf.replaceChildren();
        if (!todos.length) {
            this.tasksRest.replaceChildren(...(diagSec ? [diagSec] : []), ...(nbSec ? [nbSec] : flagSec || wfSec ? [] : [h('div', { class: 'empty' }, '这条会话还没有任务清单。复杂任务里 JANUS 会自己列出步骤、记录侦查笔记，并在这里更新。')]));
            return;
        }
        const done = todos.filter(t => t.status === 'completed').length;
        this.tasksRest.replaceChildren(...(diagSec ? [diagSec] : []), h('div', { class: 'panel-section' }, h('h4', null, `第 ${Math.min(done + 1, todos.length)} 步，共 ${todos.length} 步`, h('span', { class: 'grow' }), h('span', { class: 'kbd' }, `${done} 已完成`)), h('div', { class: 'todo-strip', style: 'cursor:default; padding:0; margin-bottom:12px' }, h('div', { class: 'bar', style: 'width:100%' }, h('i', { style: `width:${(done / todos.length) * 100}%` }))), h('ul', { class: 'todo-list' }, todos.map(t => h('li', { class: t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'doing' : '' }, h('span', { class: 'box' }, t.status === 'completed' ? icon('check') : null), h('span', null, t.content))))), ...(nbSec ? [nbSec] : []));
    }
    async changes(sid, loc, isCurrent) {
        this.body.replaceChildren(h('div', { class: 'empty' }, h('span', { class: 'spinner' })));
        const [mine, git, deliv] = await Promise.all([
            call('chat.changes', sid),
            call('git.status', loc).catch(() => ({ isRepo: false, files: [] })),
            call('session.deliverables', sid).catch(() => null),
        ]);
        if (!isCurrent()) return;
        const totAdd = mine.reduce((s, c) => s + (c.diff?.added || 0), 0);
        const totDel = mine.reduce((s, c) => s + (c.diff?.removed || 0), 0);
        const sec1 = h('div', { class: 'panel-section' },
            h('h4', null,
                '本会话的修改',
                h('span', { class: 'grow' }),
                mine.length ? h('span', { class: 'dstat chg-tot' }, totAdd ? h('span', { class: 'add' }, `+${totAdd}`) : null, totDel ? h('span', { class: 'del' }, `-${totDel}`) : null) : null,
                mine.length ? h('span', { class: 'kbd' }, `${mine.length} 文件`) : null,
                this.hooks?.openInsights ? h('button', { type: 'button', class: 'btn sm ghost', title: '查看本会话确定性交付物核验清单（/deliverables）', onclick: () => this.hooks.openInsights('deliverables') }, icon('check'), '交付物') : null,
                iconBtn('refresh', '刷新改动列表', () => void this.render(), 'sm')));
        if (deliv && (deliv.totalFiles > 0 || deliv.verifications?.length > 0)) {
            const miss = deliv.missingOnDisk?.length ?? 0;
            const hasChecks = (deliv.verifications?.length ?? 0) > 0;
            const badgeCls = miss ? 'bad' : hasChecks ? (deliv.verifiedAfterLastEdit ? 'ok' : 'warn') : 'muted';
            const badgeTxt = miss
                ? `${miss} 个缺失`
                : hasChecks
                    ? (deliv.verifiedAfterLastEdit ? `已验证 (${deliv.passedChecks}✓)` : `改后未验证`)
                    : '未跑验证';
            sec1.append(h('div', { class: 'ri-inline-strip' },
                icon('check'),
                h('span', { class: 'ri-inline-t' }, `真实产物 ${deliv.totalFiles} 个`),
                h('span', { class: `ri-badge ${badgeCls}` }, badgeTxt),
                h('span', { class: 'grow' }),
                this.hooks?.openInsights ? h('button', { type: 'button', class: 'btn sm ghost', onclick: () => this.hooks.openInsights('deliverables') }, '详情') : null,
            ));
        }
        if (!mine.length)
            sec1.append(h('div', { class: 'empty' }, 'JANUS 在这条会话里还没改过文件。'));
        else {
            const busyNow = Boolean(currentView()?.state?.running);
            sec1.append(h('div', { class: 'chg-toolbar' },
                h('button', {
                    type: 'button',
                    class: 'btn sm',
                    title: '复制本会话全部修改的 Unified Diff 补丁文本',
                    onclick: () => {
                        const patch = formatAllChangesDiff(mine);
                        if (!patch) return toast('当前没有可复制的 Diff 内容');
                        copyText(patch);
                        toast(`已复制 ${mine.length} 个文件的改动 Diff (+${totAdd} / -${totDel})`);
                    },
                }, icon('copy'), '复制全部 Diff'),
                this.hooks?.sendCommand ? h('button', {
                    type: 'button',
                    class: 'btn sm',
                    disabled: busyNow,
                    title: '让 Agent 审查本会话当前改动（/review）',
                    onclick: () => this.hooks.sendCommand('/review'),
                }, icon('search'), 'AI 审查改动') : null,
                this.hooks?.sendCommand ? h('button', {
                    type: 'button',
                    class: 'btn sm',
                    disabled: busyNow,
                    title: '运行项目测试与静态检查以验证当前改动',
                    onclick: () => this.hooks.sendCommand('请运行当前项目的自动化测试与静态检查以验证最近的改动，并简要汇总通过/失败结果。'),
                }, icon('shield-check'), '跑项目测试') : null));
        }
        for (const c of mine)
            sec1.append(this.changeRow(sid, c));
        const sec2 = h('div', { class: 'panel-section' }, h('h4', null, icon('branch'), git.isRepo ? `Git · ${git.branch}` : 'Git', h('span', { class: 'grow' }), git.isRepo && (git.ahead || git.behind) ? h('span', { class: 'kbd' }, `↑${git.ahead} ↓${git.behind}`) : null));
        if (!git.isRepo)
            sec2.append(h('div', { class: 'empty' }, '这个项目不是 Git 仓库。'));
        else if (!git.files.length)
            sec2.append(h('div', { class: 'empty' }, '工作区是干净的。'));
        else
            sec2.append(this.commitBox(loc));
        const base = isRemote(loc) ? loc.replace(/^ssh:\/\/[^/]+/, '') : loc;
        const gitListHost = h('div', { class: 'chg-git-list' });
        const allGitFiles = git.files.slice(0, 300);
        const drawGitFiles = (q = '') => {
            const needle = q.trim().toLowerCase();
            const shown = needle ? allGitFiles.filter(f => f.path.toLowerCase().includes(needle)) : allGitFiles;
            if (needle && !shown.length) {
                gitListHost.replaceChildren(h('div', { class: 'empty' }, `没有匹配「${q.trim()}」的变更文件。`));
                return;
            }
            const nodes = [];
            for (const f of shown) {
                const rel = f.path.startsWith(base) ? f.path.slice(base.length + 1).replace(/\\/g, '/') : f.path;
                const holder = h('div');
                const row = h('div', { class: 'frow', title: f.path, onclick: async () => {
                        if (holder.childElementCount)
                            return holder.replaceChildren();
                        try {
                            holder.replaceChildren(renderDiff(await call('git.diff', loc, f.path), { head: false }));
                        }
                        catch (e) {
                            errorToast(e);
                        }
                    } }, h('span', { class: `st ${f.status[0] === '?' ? 'U' : f.status[0]}` }, f.status === '??' ? 'U' : f.status[0]), h('span', { class: 'p' }, rel));
                nodes.push(row, holder);
            }
            gitListHost.replaceChildren(...nodes);
        };
        if (allGitFiles.length >= 8) {
            const gitFilter = h('input', { type: 'text', class: 'input chg-git-filter', placeholder: `筛选 ${allGitFiles.length} 个 Git 改动文件…`, spellcheck: false });
            gitFilter.addEventListener('input', () => drawGitFiles(gitFilter.value));
            sec2.append(gitFilter);
        }
        if (allGitFiles.length) {
            drawGitFiles('');
            sec2.append(gitListHost);
        }
        this.body.replaceChildren(sec1, sec2);
    }
    /** 提交全部改动：可以让模型写提交信息 */
    commitBox(loc) {
        const ta = h('textarea', { placeholder: '提交信息（可以点「生成」让 JANUS 写）' });
        ta.value = this.commitMsg;
        ta.addEventListener('input', () => (this.commitMsg = ta.value));
        const gen = h('button', { class: 'btn sm ghost', onclick: async () => {
                gen.disabled = true;
                gen.replaceChildren(h('span', { class: 'spinner' }), '生成中');
                try {
                    ta.value = this.commitMsg = await call('git.message', loc);
                }
                catch (e) {
                    errorToast(e);
                }
                finally {
                    gen.disabled = false;
                    gen.replaceChildren(icon('wand'), '生成');
                }
            } }, icon('wand'), '生成');
        const commit = h('button', { class: 'btn sm primary', onclick: async () => {
                if (!ta.value.trim())
                    return errorToast('先写提交信息');
                if (!(await confirmDialog({ title: '提交全部改动？', message: '会把工作区的所有改动（包括新文件）加入暂存区并提交，不会推送。', ok: '提交' })))
                    return;
                try {
                    const sha = await call('git.commit', loc, ta.value);
                    this.commitMsg = '';
                    toast(`已提交 ${sha}`);
                    void this.render();
                }
                catch (e) {
                    errorToast(e);
                }
            } }, icon('commit'), '提交全部');
        return h('div', { class: 'commit' }, ta, h('div', { class: 'row' }, gen, h('span', { class: 'grow' }), commit));
    }
    changeRow(sid, c) {
        const open = this.openFile && (c.rel === this.openFile || c.path.endsWith(this.openFile));
        const holder = h('div', { hidden: !open, style: 'margin: 4px 0 10px' }, renderDiff(c.diff, { head: false }), h('div', { style: 'display:flex; gap:6px; flex-wrap:wrap; margin-top:8px' }, h('button', { type: 'button', class: 'btn sm ghost', title: '复制此文件的 Unified Diff', onclick: () => {
                copyText(formatDiffText(c));
                toast(`已复制 ${c.rel} 的 Diff`);
            } }, icon('copy'), '复制 Diff'), h('button', { class: 'btn sm', onclick: async () => {
                const ok = await confirmDialog({ title: `还原 ${c.rel}？`, message: '这个文件会恢复成本会话修改之前的样子。', ok: '还原', danger: true });
                if (!ok)
                    return;
                try {
                    await call('chat.revertFile', sid, c.path);
                    toast('已还原');
                    void this.render();
                }
                catch (e) {
                    errorToast(e);
                }
            } }, icon('undo'), '还原此文件'), isRemote(currentView()?.state.cwd ?? '') ? null : h('button', { class: 'btn sm ghost', onclick: () => void call('shell.open', c.path) }, icon('external'), '打开')));
        const row = h('div', { class: 'frow', title: c.path, onclick: () => slide(holder, Boolean(holder.hidden)) }, h('span', { class: `st ${c.status}` }, c.status === 'added' ? 'A' : c.status === 'deleted' ? 'D' : 'M'), h('span', { class: 'p' }, c.rel), h('span', { class: 'dstat' }, c.diff.added ? h('span', { class: 'add' }, `+${c.diff.added}`) : null, c.diff.removed ? h('span', { class: 'del' }, `-${c.diff.removed}`) : null));
        if (open)
            setTimeout(() => row.scrollIntoView({ block: 'center' }), 50);
        return h('div', null, row, holder);
    }
    // ── 文件：目录树按需展开（SSH 上也一样），点文件看预览，@ 按钮把路径放进输入框 ──
    fileLoc = '';
    dirs = new Map();
    openDirs = new Set();
    fileView = null;
    fileQuery = '';
    mdSource = false;
    async files(loc, isCurrent) {
        if (loc !== this.fileLoc) {
            this.fileLoc = loc;
            this.dirs.clear();
            this.openDirs.clear();
            this.fileView = null;
            this.fileQuery = '';
        }
        if (!loc) {
            this.body.replaceChildren(h('div', { class: 'empty' }, '先选择一个项目目录。'));
            return;
        }
        if (this.fileView)
            return this.preview(loc, this.fileView, isCurrent);
        const list = h('div', { class: 'ftree' });
        const input = h('input', { class: 'fsearch-input', placeholder: '筛选文件…', spellcheck: false, value: this.fileQuery });
        const search = debounce(() => void this.drawFiles(loc, list), 160);
        input.addEventListener('input', () => {
            this.fileQuery = input.value.trim();
            search();
        });
        input.addEventListener('keydown', e => {
            if (e.key === 'Escape' && input.value) {
                e.stopPropagation();
                input.value = this.fileQuery = '';
                void this.drawFiles(loc, list);
            }
        });
        const name = loc.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || loc;
        this.body.replaceChildren(h('div', { class: 'fbar' }, h('label', { class: 'fsearch' }, icon('search'), input), iconBtn('up', '全部折叠', () => {
            this.openDirs.clear();
            void this.drawFiles(loc, list);
        }, 'sm')), h('div', { class: 'froot', title: loc }, icon('folder'), h('b', null, name), isRemote(loc) ? h('span', { class: 'kbd' }, 'SSH') : null), list);
        await this.drawFiles(loc, list);
    }
    async listing(loc, rel) {
        let l = this.dirs.get(rel);
        if (!l) {
            l = await call('files.list', loc, rel);
            if (loc === this.fileLoc) this.dirs.set(rel, l);
        }
        return l;
    }
    async drawFiles(loc, list) {
        const q = this.fileQuery;
        if (q) {
            const hits = await call('files.search', loc, q);
            if (q !== this.fileQuery || loc !== this.fileLoc)
                return;
            list.replaceChildren(...(hits.length
                ? hits.map(rel => this.fileRow(loc, list, { name: rel.split('/').pop(), rel, dir: false }, 0, rel))
                : [h('div', { class: 'empty' }, '没有匹配的文件。')]));
            return;
        }
        const rows = [];
        const walk = async (rel, depth) => {
            for (const e of await this.listing(loc, rel)) {
                rows.push(this.fileRow(loc, list, e, depth));
                if (e.dir && this.openDirs.has(e.rel))
                    await walk(e.rel, depth + 1);
                if (rows.length > 4000)
                    return;
            }
        };
        await walk('', 0);
        if (loc !== this.fileLoc || this.fileQuery)
            return;
        list.replaceChildren(...(rows.length ? rows : [h('div', { class: 'empty' }, '目录是空的。')]));
    }
    fileRow(loc, list, e, depth, hint) {
        const open = e.dir && this.openDirs.has(e.rel);
        return h('div', { class: `ft-row${e.dir ? ' dir' : ''}${open ? ' open' : ''}`, style: `padding-left:${6 + depth * 14}px`, title: e.rel, onclick: async () => {
                if (!e.dir) {
                    this.fileView = e.rel;
                    this.mdSource = false;
                    return void this.render();
                }
                if (open)
                    this.openDirs.delete(e.rel);
                else
                    this.openDirs.add(e.rel);
                try {
                    await this.drawFiles(loc, list);
                }
                catch (err) {
                    errorToast(err);
                }
            } }, h('span', { class: 'chev' }, e.dir ? icon('right') : null), icon(e.dir ? 'folder' : 'file'), h('span', { class: 'n' }, e.name), hint && hint !== e.name ? h('span', { class: 'hint' }, hint.slice(0, -e.name.length - 1)) : null, h('button', { class: 'ft-at', title: '在输入框里引用（@）', onclick: (ev) => {
                ev.stopPropagation();
                this.hooks.mention(e.rel);
                toast(`已插入 @${e.rel}`);
            } }, icon('at')));
    }
    async preview(loc, rel, isCurrent) {
        this.body.replaceChildren(h('div', { class: 'empty' }, h('span', { class: 'spinner' })));
        let p;
        try {
            p = await call('files.preview', loc, rel);
        }
        catch (e) {
            if (!isCurrent()) return;
            this.fileView = null;
            errorToast(e);
            return this.files(loc, isCurrent);
        }
        if (!isCurrent() || this.fileView !== rel || this.fileLoc !== loc)
            return;
        const slash = rel.lastIndexOf('/');
        const md = p.kind === 'text' && /^(md|markdown|mdx)$/.test(p.lang);
        const kb = p.size < 1024 ? `${p.size} B` : p.size < 1024 * 1024 ? `${(p.size / 1024).toFixed(1)} KB` : `${(p.size / 1024 / 1024).toFixed(1)} MB`;
        const meta = p.kind === 'text' ? `${p.lines} 行 · ${kb}` : p.kind === 'pdf' ? `${p.label ?? `PDF · ${p.pages} 页`} · ${kb}` : kb;
        const back = () => {
            this.fileView = null;
            void this.render();
        };
        const head = h('div', { class: 'fp-head' }, iconBtn('left', '返回文件列表', back, 'sm'), h('div', { class: 'fp-title', title: p.abs }, h('b', null, rel.slice(slash + 1)), slash > 0 ? h('span', null, rel.slice(0, slash)) : null), h('span', { class: 'kbd' }, meta));
        const actions = h('div', { class: 'fp-actions' }, h('button', { class: 'btn sm primary', onclick: () => {
                this.hooks.mention(rel);
                toast(`已插入 @${rel}`);
            } }, icon('at'), '引用'), p.kind === 'text' ? h('button', { type: 'button', class: 'btn sm ghost', title: '复制当前预览源码全文', onclick: () => {
                copyText(p.text);
                toast(`已复制 ${rel.slice(slash + 1)} 源码`);
            } }, icon('copy'), '复制源码') : null, p.kind === 'text' && this.hooks?.sendCommand ? h('button', { type: 'button', class: 'btn sm ghost', title: '让 Agent 审计或解释此文件的核心逻辑与潜在问题', onclick: () => {
                this.hooks.sendCommand(`请阅读并分析 @${rel} 的核心逻辑、关键实现与潜在漏洞或问题。`);
                toast(`已发给 AI 分析 ${rel.slice(slash + 1)}`);
            } }, icon('sparkles'), 'AI 分析') : null, md ? h('button', { class: 'btn sm ghost', onclick: () => {
                this.mdSource = !this.mdSource;
                void this.render();
            } }, icon(this.mdSource ? 'eye' : 'code'), this.mdSource ? '预览' : '源码') : null, h('span', { class: 'grow' }), isRemote(loc) ? null : iconBtn('external', '用默认程序打开', () => void call('shell.open', p.abs), 'sm'), iconBtn('copy', '复制完整路径', () => {
            void navigator.clipboard.writeText(p.abs);
            toast('已复制路径');
        }, 'sm'));
        let findBar = null;
        let content;
        if (p.kind === 'text') {
            if (md && !this.mdSource)
                content = h('div', { class: 'md fp-md', html: markdown(p.text) });
            else {
                const rawLines = p.text.split('\n');
                const n = rawLines.length;
                const lnNodes = [];
                const gut = h('div', { class: 'fp-gut fp-gut-click', title: '点击任意行号在输入框引用 @文件:行号' });
                for (let i = 1; i <= n; i++) {
                    const lineNo = i;
                    const cell = h('button', {
                        type: 'button',
                        class: 'fp-ln',
                        onclick: () => {
                            this.hooks?.mention?.(`${rel}:${lineNo}`);
                            toast(`已插入 @${rel}:${lineNo}`);
                        },
                    }, String(lineNo));
                    lnNodes.push(cell);
                    gut.append(cell);
                }
                const srcWrap = h('div', { class: 'fp-src' }, gut, h('pre', { class: 'fp-code' }, h('code', { html: highlight(p.text, p.lang) })));
                content = srcWrap;
                let hits = [];
                let hitIdx = -1;
                const countEl = h('span', { class: 'fp-find-cnt' }, '');
                const inputEl = h('input', { type: 'text', class: 'input fp-find-in', placeholder: '文件内搜词（Enter 下一个，点行号可 @引用）…', spellcheck: false });
                const focusHit = (nextIdx) => {
                    for (const el of lnNodes) el.classList.remove('hit', 'cur');
                    for (const ln of hits) lnNodes[ln - 1]?.classList.add('hit');
                    if (!hits.length) {
                        hitIdx = -1;
                        countEl.textContent = inputEl.value.trim() ? '0 / 0' : '';
                        return;
                    }
                    hitIdx = ((nextIdx % hits.length) + hits.length) % hits.length;
                    const lineNo = hits[hitIdx];
                    const target = lnNodes[lineNo - 1];
                    target?.classList.add('cur');
                    target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
                    countEl.textContent = `${hitIdx + 1} / ${hits.length} (L${lineNo})`;
                };
                inputEl.addEventListener('input', () => {
                    hits = findMatchingLines(p.text, inputEl.value);
                    focusHit(0);
                });
                inputEl.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter' && hits.length) {
                        ev.preventDefault();
                        focusHit(hitIdx + (ev.shiftKey ? -1 : 1));
                    }
                    else if (ev.key === 'Escape' && inputEl.value) {
                        ev.stopPropagation();
                        inputEl.value = '';
                        hits = [];
                        focusHit(0);
                    }
                });
                findBar = h('div', { class: 'fp-find' },
                    icon('search'),
                    inputEl,
                    countEl,
                    h('button', { type: 'button', class: 'btn sm ghost', title: '上一处匹配', onclick: () => hits.length && focusHit(hitIdx - 1) }, '↑'),
                    h('button', { type: 'button', class: 'btn sm ghost', title: '下一处匹配', onclick: () => hits.length && focusHit(hitIdx + 1) }, '↓'));
            }
            if (p.truncated)
                content = h('div', null, content, h('div', { class: 'empty' }, `只显示前 3000 行（共 ${p.lines} 行）。`));
        }
        else if (p.kind === 'image')
            content = h('div', { class: 'fp-img' }, h('img', { src: p.dataUrl, alt: rel }));
        else if (p.kind === 'pdf')
            content = h('pre', { class: 'fp-pdf' }, p.text);
        else
            content = h('div', { class: 'empty' }, p.kind === 'large' ? '文件太大，不在这里预览。' : '二进制文件，没法预览。', h('br'), '仍然可以用「引用」让 JANUS 去读它。');
        this.body.replaceChildren(...[head, actions, findBar, content].filter(Boolean));
        this.body.scrollTop = 0;
    }
    openAgents = new Set();
    /**
     * 内部实现说明
     * 被拦下或带可疑内容的每一步，以及它凭什么执行——你允许的、规则允许的、权限模式放行的、自动模式 AI 审核的。
     */
    log() {
        const v = currentView();
        const sub = this.processSubbar('log');
        const all = v.items.filter((i) => i.kind === 'tool' && (i.status === 'denied' || Boolean(i.flag) || (Boolean(i.approval) && i.approval.by !== 'readonly' && i.approval.by !== 'memory')));
        if (!all.length) {
            this.body.replaceChildren(sub, h('div', { class: 'empty' }, '这条会话里还没有会改东西的操作。', h('br'), h('br'), '改文件、跑会改东西的命令、联网、调用 MCP 工具时，每一步都会记在这里，并标出它凭什么执行：你允许的、规则允许的、权限模式放行的，还是自动模式由 AI 审核后放行 / 拦下的。'));
            return;
        }
        const autoOk = all.filter(i => i.approval?.by === 'auto' && !i.approval.denied).length;
        const blocked = all.filter(i => i.approval?.denied).length;
        const flagged = all.filter(i => i.flag).length;
        const attention = (i) => i.status === 'denied' || i.status === 'error' || Boolean(i.flag);
        const shown = all.filter(i => this.logFilter === 'all' || (this.logFilter === 'auto' ? i.approval?.by === 'auto' : attention(i)));
        const seg = h('div', { class: 'seg sm' }, [['all', `全部 ${all.length}`], ['auto', `AI 审核 ${autoOk + blocked}`], ['attention', `需要留意 ${all.filter(attention).length}`]].map(([id, label]) => h('button', { class: this.logFilter === id ? 'on' : '', onclick: () => {
                this.logFilter = id;
                this.log();
            } }, label)));
        const head = h('div', { class: 'log-head' }, h('div', { class: 'log-stats' }, autoOk ? h('span', { class: 'badge accent' }, icon('shield-check'), `AI 批准 ${autoOk}`) : null, blocked ? h('span', { class: 'badge amber' }, icon('shield-alert'), `拦下 ${blocked}`) : null, flagged ? h('span', { class: 'badge amber' }, icon('alert'), `可疑内容 ${flagged}`) : null, h('span', { class: 'grow' }), h('button', { class: 'btn sm ghost', onclick: () => this.show('changes') }, icon('undo'), '查看改动 / 撤销')), seg);
        const time = (ts) => (ts ? new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }) : '');
        const rows = [...shown].reverse().map(i => {
            const [ic, who, cls] = whyOf(i);
            return h('button', { class: `log-row ${cls}${i.parentId ? ' sub' : ''}`, title: i.approval?.reason ? `${who}：${i.approval.reason}` : who, onclick: () => {
                    const el = document.querySelector(`.act-row[data-id="${i.id}"]`);
                    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    el?.classList.add('flash');
                    setTimeout(() => el?.classList.remove('flash'), 1200);
                } }, h('span', { class: 'ts' }, time(i.ts)), h('span', { class: 'lw' }, icon(ic)), h('span', { class: 'lt' }, h('span', { class: 'ln' }, h('b', null, toolName(i.name)), h('span', { class: 'll' }, i.label || '')), h('span', { class: 'lm' }, who, i.approval?.reason ? ` · ${i.approval.reason}` : '', i.flag ? h('span', { class: 'lf' }, ` · ${i.flag}`) : null, i.status === 'error' ? h('span', { class: 'lf' }, ` · ${i.display ?? '失败'}`) : null)));
        });
        this.body.replaceChildren(sub, head, h('div', { class: 'log-list' }, rows.length ? rows : h('div', { class: 'empty' }, '没有符合条件的记录')));
    }
    agents() {
        const v = currentView();
        const sub = this.processSubbar('agents');
        const ts = v?.state?.teamSummary;
        const dispatchable = ts?.dispatchable ?? ts?.ready ?? 0;
        const teamDock = h('div', { class: 'panel-team-dock' },
            h('div', { class: 'panel-team-dock-head' },
                icon('layers'),
                h('span', null, ts?.active ? `${ts.name || '多智能体协作团队'} · ${ts.completed || 0}/${ts.total || 0}` : '多智能体协作团队 & Ralph'),
                h('span', { class: 'grow' }),
                ts?.ready ? h('span', { class: 'tw-badge ok' }, `${ts.ready} 就绪`) : null,
                ts?.autoAdvance ? h('span', { class: 'tw-badge purple' }, `⚡ 自动波次`) : null,
                ts?.fileConflicts ? h('span', { class: 'tw-badge warn' }, `⚠ ${ts.fileConflicts} 写冲突`) : null,
                ts?.ralph?.status === 'active' ? h('span', { class: 'tw-badge purple' }, `Ralph ${ts.ralph.round}/${ts.ralph.maxRounds}`) : null,
            ),
            ts?.active && ts.total > 0 ? h('div', { class: 'tw-progress' }, h('div', { class: 'tw-progress-fill', style: `width:${ts.progressPct || 0}%` })) : null,
            h('div', { class: 'panel-team-dock-actions' },
                this.hooks?.openTeam ? h('button', { class: 'btn sm primary', onclick: () => this.hooks.openTeam('board') }, icon('layers'), ts?.active ? 'DAG 任务板' : '组建团队') : null,
                ts?.review ? h('button', { class: 'btn sm', onclick: () => this.hooks?.openTeam?.('deliveries') },
                    icon('shield-check'), `复核 ${ts.review} 项`) : null,
                dispatchable ? h('button', { class: 'btn sm', onclick: async () => { try { const result = await call('team.dispatchReady', v.sid); toast(`已通知队长派发 ${result.count} 项任务`); } catch (e) { errorToast(e); } } }, icon('play'), `派发 (${dispatchable})`) : null,
                dispatchable && !ts?.autoAdvance ? h('button', { class: 'btn sm', title: '开启全自动多波次推进并立即开始执行全部 DAG 波次', onclick: async () => { try { await call('team.dispatchReady', v.sid, { autoAdvance: true }); toast('已启动全自动多波次推进'); } catch (e) { errorToast(e); } } }, icon('refresh'), '全自动') : null,
                ts?.autoAdvance ? h('button', { class: 'btn sm ghost', onclick: async () => { try { await call('team.setAutoAdvance', v.sid, false); toast('已停止全自动波次推进'); } catch (e) { errorToast(e); } } }, '停自动') : null,
                this.hooks?.openTeam ? h('button', { class: 'btn sm ghost', onclick: () => this.hooks.openTeam('trajectory') }, icon('pulse'), '轨迹 / Ralph') : null,
            ),
        );
        const tasks = v.items.filter(i => i.kind === 'tool' && i.name === 'Task');
        if (!tasks.length) {
            this.body.replaceChildren(sub, teamDock, h('div', { class: 'empty' }, '这条会话还没有派出子 Agent。', h('br'), h('br'), '大范围调研、独立的小任务、代码审查时，JANUS 会把事情交给子 Agent（可以几个并行），也可点上方「组建团队」编排共享任务 DAG。'));
            return;
        }
        const childrenByParent = indexChildrenByParent(v.items);
        const running = tasks.filter(t => t.status === 'running').length;
        const failedTasks = tasks.filter(t => t.status === 'error' || t.status === 'stopped' || t.isError);
        const extractResumeId = out => String(out ?? '').match(/\bagent_id:\s*([a-z0-9_-]+)/i)?.[1] || '';
        const dispatchSubagentPrompt = async (promptText, toastMsg) => {
            try {
                if (v.state?.running) {
                    const steered = await call('chat.steer', v.sid, promptText, []);
                    if (steered) {
                        toast(`${toastMsg}（已插话交给当前运行轮次）`);
                        return;
                    }
                }
                await call('chat.send', v.sid, promptText, []);
                toast(toastMsg);
            }
            catch (e) {
                errorToast(e);
            }
        };
        const retryBatch = async () => {
            const lines = failedTasks.slice(-12).map((t, idx) => {
                const inp = t.input ?? {};
                const desc = inp.description || t.label || `子任务 ${idx + 1}`;
                const subType = inp.subagent_type || 'explore';
                const rid = extractResumeId(t.output);
                return rid
                    ? `${idx + 1}. 「${desc}」（类型: ${subType}，可直接 Task resume="${rid}" 续跑）`
                    : `${idx + 1}. 「${desc}」（类型: ${subType}）— 原任务：${String(inp.prompt ?? '').replace(/\s+/g, ' ').slice(0, 220)}`;
            });
            const msg = `请立即错峰恢复并续跑以下 ${lines.length} 个失败/中断的子 Agent（有 agent_id 的优先用 Task resume 续接已有进展，其余重新派发；description 请保留原题名，便于看板归并）：\n${lines.join('\n')}`;
            await dispatchSubagentPrompt(msg, `已发起批量续跑 ${lines.length} 个子 Agent`);
        };
        const head = h('div', { class: 'ag-sum' },
            h('div', { class: 'ag-sum-meta' },
                running ? h('span', { class: 'badge accent' }, h('span', { class: 'spinner' }), `${running} 个运行中`) : null,
                failedTasks.length ? h('span', { class: 'badge amber' }, `${failedTasks.length} 个失败`) : null,
                h('span', { class: 'badge' }, `共 ${tasks.length} 个`)),
            h('div', { class: 'ag-sum-actions' },
                failedTasks.length >= 2 ? h('button', { class: 'btn sm primary', title: '一键将所有失败或中断的子 Agent 重新派发/续跑（优先使用 agent_id 无损续接）', onclick: retryBatch }, icon('zap'), `一键续跑 ${failedTasks.length} 个`) : null,
                h('button', { class: 'btn sm ghost', onclick: () => openSettings('agents') }, icon('bot'), '管理子 Agent')));
        this.body.replaceChildren(sub, teamDock, head, ...[...tasks].reverse().map(t => {
            const input = (t.input ?? {});
            const a = agentInfo(input.subagent_type || 'explore');
            const kids = [...(childrenByParent.get(t.id)?.values() ?? [])];
            const open = this.openAgents.has(t.id);
            const isFailed = t.status === 'error' || t.status === 'stopped' || Boolean(t.isError);
            const resumeId = extractResumeId(t.output);
            const retrySingle = async (ev) => {
                ev?.stopPropagation?.();
                const desc = input.description || t.label || '子 Agent';
                const subType = input.subagent_type || 'explore';
                const msg = resumeId
                    ? `请立即续跑失败的子 Agent「${desc}」：调用 Task(subagent_type="${subType}", resume="${resumeId}", description="${desc}", prompt="继续完成原定任务并汇报结果")。`
                    : `请重新派发刚才失败的子 Agent「${desc}」（subagent_type="${subType}"）：\n${String(input.prompt ?? '').slice(0, 1200)}`;
                await dispatchSubagentPrompt(msg, `已请求续跑「${desc}」`);
            };
            const detail = h('div', { class: 'ag-detail', hidden: !open }, h('div', { class: 'sec' }, `交给${a.label}的任务`), h('div', { class: 'card-text' }, input.prompt ?? ''), kids.length ? h('div', { class: 'sec' }, `过程 · ${kids.length} 步`) : null, h('div', { class: 'substeps' }, kids.map(k => h('div', { class: `sub ${k.status}` }, h('b', null, toolName(k.name)), h('span', { class: 'label' }, k.label)))), t.output ? h('div', { class: 'sec' }, '报告') : null, t.output ? h('div', { class: 'md report', style: 'font-size:13px', html: markdown(t.output) }) : null, h('div', { style: 'display:flex; flex-wrap:wrap; gap:6px; margin-top:8px' }, this.hooks?.chatAgent ? h('button', { class: `btn sm ${t.subStatus === 'awaiting_user' ? 'primary' : ''}`, onclick: (ev) => { ev.stopPropagation(); this.hooks.chatAgent(t); } }, icon('message'), t.subStatus === 'awaiting_user' ? '立即细化需求' : t.status === 'running' ? '对话 / 插话' : t.userTurns ? `继续对话（${t.userTurns} 轮）` : '对话 / 细化需求') : null, h('button', { class: 'btn sm ghost', onclick: () => {
                    const el = document.querySelector(`.act-row[data-id="${t.id}"]`);
                    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    el?.classList.add('flash');
                    setTimeout(() => el?.classList.remove('flash'), 1200);
                } }, icon('right'), '在对话中定位'), isFailed ? h('button', { class: 'btn sm primary', onclick: retrySingle }, icon('refresh'), resumeId ? '断点续跑' : '重新派发') : null));
            const secs = t.ms ? `${Math.max(1, Math.round(t.ms / 1000))} 秒` : '';
            const bg = t.input?.run_in_background === true;
            const subWaiting = t.subStatus === 'awaiting_user';
            const subTurns = Number(t.userTurns ?? 0);
            const openChat = (ev) => {
                ev?.stopPropagation?.();
                this.hooks?.chatAgent?.(t);
            };
            const stopSub = async (ev) => {
                ev?.stopPropagation?.();
                await call('chat.stopAgent', v.sid, t.id);
                toast(bg ? '已停止这个后台子 Agent' : '已停止这个子 Agent（其余并行子 Agent 继续运行）');
            };
            if (t.status === 'running') {
                detail.append(h('div', { style: 'display:flex; gap:6px; margin-top:6px' }, h('button', { class: 'btn sm', onclick: stopSub }, icon('stop'), '停止此子 Agent')));
            }
            const pillNode = subWaiting ? h('span', { class: 'badge sc-pill-wait' }, '待细化') : statusPill(t.status);
            return h('div', { class: `bgrow agrow ${subWaiting ? 'awaiting' : t.status}` }, h('div', { class: 'ag-head', onclick: () => {
                    const open = Boolean(detail.hidden);
                    slide(detail, open);
                    if (open)
                        this.openAgents.add(t.id);
                    else
                        this.openAgents.delete(t.id);
                } }, h('div', { class: 'ag-l1' }, h('b', { class: 'd' }, input.description || t.label || '子 Agent'), pillNode), h('div', { class: 'ag-l2' }, h('span', { class: `achip ag-${a.color}` }, h('i'), a.label), bg ? h('span', { class: 'badge', title: '后台运行：主 Agent 不用等它，做完会自动收到报告' }, '后台') : null, subTurns ? h('span', { class: 'badge', title: `你已直接与该子 Agent 对话 ${subTurns} 轮` }, `已细化 ${subTurns} 轮`) : null, t.pendingSync ? h('span', { class: 'badge sc-pill-wait', title: '有新的细化结果尚未同步给主 Agent' }, '待同步') : null, h('span', { class: 'ag-sub' }, t.status === 'running' && kids.length ? `${toolName(kids[kids.length - 1].name)} ${kids[kids.length - 1].label}` : `${kids.length} 步`), h('span', { class: 'grow' }), secs ? h('span', { class: 'ag-t' }, secs) : null, this.hooks?.chatAgent ? h('button', { class: `btn sm ${subWaiting ? 'sc-btn-wait' : 'ghost'}`, type: 'button', title: t.status === 'running' ? '直接向运行中的子 Agent 插话或细化需求' : '保留原上下文直接与子 Agent 多轮对话细化需求', onclick: openChat }, icon('message'), subWaiting ? '细化' : '对话') : null, isFailed ? h('button', { class: 'btn sm ghost', type: 'button', title: resumeId ? `用 agent_id (${resumeId}) 无损断点续跑` : '重新派发此子 Agent', onclick: retrySingle }, icon('refresh'), '续跑') : null, t.status === 'running' ? h('button', { class: 'btn sm ghost', type: 'button', title: '仅停止这个子 Agent，不影响其他并行子 Agent 和主会话', onclick: stopSub }, icon('stop'), '停止') : null)), detail);
        }));
    }
    async background(isCurrent) {
        const list = await call('bg.list');
        if (!isCurrent())
            return;
        const sub = this.processSubbar?.('bg');
        if (!list.length) {
            this.body.replaceChildren(...(sub ? [sub] : []), h('div', { class: 'empty' }, '没有后台任务。JANUS 启动开发服务器、监听进程这类长时间运行的命令时，会出现在这里（SSH 服务器上的也会）。'));
            return;
        }
        this.body.replaceChildren(...(sub ? [sub] : []), ...list.map(b => {
            const log = h('pre', { hidden: true });
            // 0.40 两行式：上行 命令 ··· 状态；下行 主机 · pid ··· 时间 + 操作
            const st = b.running ? statusPill('running') : statusPill(b.exitCode && b.exitCode !== 0 ? 'error' : 'stopped', `已退出 ${b.exitCode ?? ''}`.trim());
            return h('div', { class: 'bgrow bg2' }, h('div', { class: 'bg-l1' }, h('span', { class: 'cmd', title: b.command }, b.command), st), h('div', { class: 'bg-l2' }, h('span', { class: 'bg-host' }, `${b.host} · pid ${b.pid}`), h('span', { class: 'grow' }), h('span', { class: 'bg-t' }, ago(b.started)), h('button', { class: 'btn sm ghost', onclick: async () => {
                    log.hidden = !log.hidden;
                    if (!log.hidden) {
                        log.textContent = (await call('bg.log', b.id)) || '（暂无输出）';
                        log.scrollTop = log.scrollHeight;
                    }
                } }, '日志'), b.running ? h('button', { class: 'btn sm', onclick: async () => {
                    await call('bg.stop', b.id);
                    void this.render();
                } }, '停止') : null), log);
        }));
    }
}
