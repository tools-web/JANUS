import { writingTemplateInfo } from './workflow-catalog.js';
import { call } from './api.js';
import { currentLoc } from './state.js';
import { h, icon } from './dom.js';
import { openDialog } from './ui.js';
import { workflowHistory } from './workflow-history.js';
import { workflowComparison } from './workflow-compare-ui.js';
import { elapsedLabel } from './workflow-compare.js';
const RESULT = { done: '已完成', paused: '等待复核', failed: '失败', stopped: '已停止', cancelled: '已取消', unknown: '未知结果' };
const STATUS = { starting: '启动中', pending: '未开始', running: '运行中', resumed: '断点恢复', waiting: '等待确认', done: '完成', failed: '失败', stopped: '已停止', cancelled: '已取消', skipped: '已跳过', unknown: '未知' };
const UNAVAILABLE = { legacy: '旧记录无关联会话', missing: '未在最近会话列表中找到（可能已删除或不在近期列表）', race: '比赛会话请从原会话列表打开；此处不触发环境恢复' };
/** This dialog only reads summaries. Existing-session loading is a separate explicit click. */
export async function openWorkflowHistory(workflow, hooks, project = currentLoc()) {
    const writing = writingTemplateInfo(workflow);
    const previousFocus = document.activeElement;
    let closed = false, epoch = 0, runs = [], sessions = [], loading = false, opening = false;
    const result = h('select', { class: 'select workflow-history-result', 'aria-label': '运行结果' }, Object.entries({ all: '全部结果', ...RESULT }).map(([value, label]) => h('option', { value }, label)));
    result.value = 'all';
    const scope = h('select', { class: 'select workflow-history-scope', 'aria-label': '记录项目范围' }, h('option', { value: 'current' }, '当前项目'), h('option', { value: 'all' }, '全部项目与旧记录'));
    scope.value = 'current';
    const status = h('p', { class: 'workflow-history-status', role: 'status', 'aria-live': 'polite' }, '正在加载运行记录…');
    const list = h('ol', { class: 'workflow-history-list' });
    const comparison = workflowComparison(list, RESULT, STATUS);
    const error = h('p', { class: 'workflow-history-error', role: 'alert', hidden: true });
    const refresh = h('button', { class: 'btn sm workflow-history-refresh', type: 'button', onclick: () => load() }, icon('refresh'), '刷新');
    const options = () => ({ project, scope: scope.value, result: result.value, workflowId: workflow.id });
    const paint = () => {
        const view = workflowHistory(runs, sessions, options());
        comparison.setRows(view.items);
        status.textContent = `显示 ${view.items.length} / ${view.total} 条最近记录${scope.value === 'current' ? '（当前项目）' : '（全部项目）'}`;
        list.replaceChildren(...view.items.map(row => {
            const open = h('button', { class: 'btn sm workflow-history-open', type: 'button', disabled: !row.canOpen || typeof hooks?.opened !== 'function' }, icon('external'), '打开已有会话');
            open.addEventListener('click', async () => {
                if (closed || opening || open.disabled || !row.canOpen) return;
                opening = true;
                comparison.button.disabled = true;
                open.disabled = refresh.disabled = result.disabled = scope.disabled = true;
                list.inert = true;
                status.textContent = '正在打开已有会话…';
                const ticket = epoch;
                try {
                    const latest = await call('session.list', [row.sessionId]);
                    if (closed || ticket !== epoch) return;
                    // Recheck after click: a stale row must not load a deleted/unknown session.
                    const checked = workflowHistory([row], latest, { scope: 'all', workflowId: workflow.id }).items[0];
                    if (!checked?.canOpen) throw new Error('关联会话当前不可用，请刷新列表或从会话侧栏查找。');
                    if (checked.project !== row.project) throw new Error('会话项目已变化，请刷新列表后再打开。');
                    await hooks.opened(row.sessionId);
                    if (!closed) close();
                }
                catch (e) {
                    if (!closed) { error.hidden = false; error.textContent = e?.message || '无法打开关联会话，请重试。'; paint(); }
                }
                finally {
                    opening = false; list.inert = false;
                    if (!closed) refresh.disabled = result.disabled = scope.disabled = false;
                }
            });
            return h('li', { class: 'workflow-history-row', 'data-result': row.result, ...(row.resumed ? { 'data-resumed': '1' } : {}) },
                h('div', { class: 'workflow-history-head' },
                    h('span', { class: 'workflow-history-head-badges' },
                        h('strong', { class: `workflow-history-badge r-${row.result}` }, RESULT[row.result] ?? RESULT.unknown),
                        row.resumed ? h('span', { class: 'workflow-history-resumed' }, row.resumedFrom !== null ? `从第 ${row.resumedFrom + 1} 步恢复` : '断点恢复') : null),
                    h('time', { datetime: row.at === null ? undefined : new Date(row.at).toISOString() }, row.at === null ? '时间未知' : new Date(row.at).toLocaleString())),
                h('div', { class: 'workflow-history-meta' }, `累计耗时 ${elapsedLabel(row)} · ${writing ? writing.history(row.steps.length) : row.steps.length + ' 个节点'}`, row.truncated ? '（仅显示前 128 个）' : '', row.stoppedAt ? ` · 停在第 ${row.stoppedAt.index + 1} 步（${row.stoppedAt.id}）` : ''),
                h('div', { class: 'workflow-history-project' }, `项目：${row.project || '未知（旧记录或会话未在近期列表）'}`),
                row.steps.length ? h('details', { class: 'workflow-history-steps' }, h('summary', null, '查看节点状态'), h('ul', null, row.steps.map(step => h('li', { 'data-step-status': step.status }, h('span', null, step.id), h('span', { class: `workflow-history-step-state s-${step.status}` }, `${STATUS[step.status] ?? STATUS.unknown} · ${step.visitsKnown ? step.visits + ' 次' : '次数未知'}`))))) : null,
                h('div', { class: 'workflow-history-row-actions' }, open, h('span', { class: 'hint' }, row.unavailable ? UNAVAILABLE[row.unavailable] : '仅打开已有会话，不自动启动或继续工作流')));
        }));
        if (!view.items.length) list.appendChild(h('li', { class: 'workflow-history-empty' }, !view.total ? '暂无运行记录。运行结束后会自动记入这里。' : scope.value === 'current' ? '当前项目下没有匹配记录。可切换“全部项目与旧记录”查看未关联或其他项目的记录。' : '没有匹配的记录，请换一个结果筛选。'));
    };
    const load = async () => {
        if (closed || loading || opening) return;
        loading = true; const ticket = ++epoch;
        refresh.disabled = result.disabled = scope.disabled = true; error.hidden = true;
        status.textContent = '正在加载运行记录…'; list.replaceChildren();
        runs = []; sessions = []; comparison.setRows([]);
        try {
            const incoming = await call('workflows.runs', workflow.id);
            if (closed || ticket !== epoch) return;
            const ids = Array.isArray(incoming) ? incoming.map(row => row?.sessionId).filter(Boolean).slice(-30) : [];
            const metadata = await call('session.list', ids);
            if (!closed && ticket === epoch) { runs = incoming; sessions = metadata; paint(); }
        }
        catch {
            if (!closed && ticket === epoch) { status.textContent = '运行记录加载失败'; error.hidden = false; error.textContent = '暂时无法加载记录或会话索引。请点“刷新”重试；不会执行工作流。'; }
        }
        finally {
            loading = false;
            if (!closed && ticket === epoch) refresh.disabled = result.disabled = scope.disabled = false;
        }
    };
    result.addEventListener('change', paint); scope.addEventListener('change', paint);
    const close = openDialog({ title: `运行记录 · ${workflow.name}`, wide: true, onClose: () => { closed = true; ++epoch; previousFocus?.focus(); }, body: h('div', { class: 'workflow-history' },
        h('p', { class: 'workflow-history-note' }, writing ? '所选模板：' + writing.label + '。下方是运行当时的记录，不会随模板更新。步数相同也不能证明版本相同。仅展示最近 30 条，不显示输入或旧备注。' : '同一工作流 ID 共保留最近 30 条记录，可能来自不同项目或模板版本。历史结果不代表当前工作树已重新验证；此处不展示输入、命令输出或旧备注。'),
        h('p', { class: 'workflow-history-context' }, `当前项目：${project || '未选择（可切换全部项目）'}`),
        h('div', { class: 'workflow-history-controls' }, h('label', null, '项目范围', scope), h('label', null, '运行结果', result), refresh, comparison.button), status, error, list, comparison.panel,
        h('div', { class: 'actions' }, h('button', { class: 'btn ghost workflow-history-close', type: 'button', onclick: () => close() }, '关闭')),
    ) });
    scope.focus();
    await load();
}
