// A human-facing projection of visible transcript cards. It has no IPC, file or model access.
import { h } from './dom.js';
import { CODING_WORKFLOW_IDS, FORENSICS_WORKFLOW_IDS, IR_WORKFLOW_IDS, normalizeWorkDomain } from './workspace-mode.js';

const names = { coding: '编程', forensics: '取证', ir: '应急' };
const fileTools = new Set(['Edit','Write','MultiEdit','LocalEdit','LocalWrite','NotebookEdit']);
const shells = new Set(['Bash','PowerShell']);
// Only recognizable direct test invocations; deliberately do not try to interpret arbitrary shell.
const testCommand = /^\s*(?:npm(?:\.cmd)? (?:run )?test|(?:pnpm|yarn) (?:run )?test|node --test|(?:python3? -m )?pytest|python3? -m unittest|cargo test|go test|dotnet test)(?:\s|$)/i;
const done = t => t.status === 'done' && t.approval?.denied !== true;
const rejected = t => t.status === 'denied' || t.approval?.denied === true;
const lastId = cards => cards.findLast(c => typeof c.id === 'string' && c.id)?.id;
function selectedDomain(v, prefs) {
    if (prefs?.workspaceMode === 'chat') return null;
    const id = v?.state?.workflow?.id;
    for (const [d, ids] of [['coding',CODING_WORKFLOW_IDS],['forensics',FORENSICS_WORKFLOW_IDS],['ir',IR_WORKFLOW_IDS]]) {
        if (ids.has(id)) return d;
    }
    if (id) return null; // Never project a different workflow as programming or response.
    const d = normalizeWorkDomain(prefs?.workDomain);
    return Object.hasOwn(names, d) ? d : null;
}

// No transcript text, input paths, labels, test output or evidence contents leave this projection.
export function turnAcceptance(v, prefs) {
    if (!v || !Array.isArray(v.items)) return null;
    const domain = selectedDomain(v, prefs);
    if (!domain) return null;
    const boundary = v.items.findLastIndex(it => it?.kind === 'user' && !it.steer && !it.step && !it.parentId);
    if (boundary < 0) return { domain, title: names[domain], rows: [], hasActivity: false, pills: [],
        scope: '当前可见记录里没有本轮起点，不能归属行动。可加载更早的对话后再看。' };
    const rows = [];
    const pills = [];
    let hasActivity = false;
    // Exclude children from concurrent runs. Session-level notebook and plan entries are not per-turn evidence.
    const tools = v.items.slice(boundary + 1).filter(t => t?.kind === 'tool' && !t.parentId);
    const users = v.items.slice(boundary).filter(t => t?.kind === 'user' && !t.step && !t.parentId);
    const attachments = users.reduce((n, u) => n + (Array.isArray(u.files) ? u.files.length : 0), 0);
    const row = (title, text, cards = []) => rows.push({ title, text, source: lastId(cards) });
    if (domain === 'coding') {
        const writes = tools.filter(t => fileTools.has(t.name)), ok = writes.filter(done);
        const deltas = ok.filter(t => t.diff && Number.isSafeInteger(t.diff.added) && t.diff.added >= 0 &&
            Number.isSafeInteger(t.diff.removed) && t.diff.removed >= 0 && (t.diff.added || t.diff.removed));
        const tests = tools.filter(t => shells.has(t.name) && typeof t.input?.command === 'string' && testCommand.test(t.input.command));
        hasActivity = writes.length > 0 || tests.length > 0;
        if (writes.length) pills.push(`${writes.length} 编辑`);
        if (tests.length) pills.push(`${tests.length} 测试`);
        row('修改记录', writes.length ? '编辑调用 ' + writes.length + ' 次，其中 ' + deltas.length + ' 张已完成卡片附有非空差异。不是独立文件数。' : '本轮没有可见的编辑调用。', deltas.length ? deltas : writes);
        row('测试凭据', tests.length ? '可识别的测试命令 ' + tests.length + ' 次；完成 ' + tests.filter(done).length + '，出错或被拒 ' + tests.filter(t => t.status === 'error' || rejected(t)).length + '。' : '未识别到直接测试命令；复合脚本、外部 CI 可能不在此列。', tests);
        row('验收待核', '核对测试断言、失败数和变更范围。命令卡片完成不代表测试通过。');
    } else if (domain === 'forensics') {
        const reads = tools.filter(t => t.name === 'Read' && t.input?.mode === 'analyze' && done(t));
        const evidence = tools.filter(t => t.name === 'Evidence' && t.input?.action === 'conclusion' && done(t));
        const count = c => evidence.filter(t => t.input?.category === c).length;
        const verify = tools.filter(t => t.name === 'Evidence' && t.input?.action === 'verify');
        hasActivity = attachments > 0 || reads.length > 0 || evidence.length > 0 || verify.length > 0;
        if (reads.length) pills.push(`${reads.length} 分析`);
        if (evidence.length) pills.push(`${evidence.length} 结论`);
        if (verify.length) pills.push(`${verify.length} 复核`);
        row('检材来源', '用户消息含 ' + attachments + ' 个文件附件条目；已完成 ' + reads.length + ' 次分析读取。附件数不等于已保全原件数。', reads.length ? reads : users.filter(u => Array.isArray(u.files) && u.files.length));
        row('证据结论', '已完成的结论登记：观察 ' + count('observation') + '，推断 ' + count('inference') + '，待证假设 ' + count('hypothesis') + '。', evidence);
        const latest = verify.at(-1);
        let receipt;
        if (latest && done(latest) && typeof latest.output === 'string' && latest.output.length <= 12_000) {
            try {
                const r = JSON.parse(latest.output);
                if (r?.chainAndDerivedBytesVerified === true && Number.isSafeInteger(r.count) && r.count >= 0 &&
                    typeof r.headHash === 'string' && /^[a-f0-9]{64}$/i.test(r.headHash) &&
                    Array.isArray(r.originalFilesChecked) && Array.isArray(r.unavailableOriginals) &&
                    r.originalFilesChecked.every(id => typeof id === 'string' && id) &&
                    r.unavailableOriginals.every(entry => entry && typeof entry.id === 'string' && entry.id) &&
                    r.allRecordedOriginalsRechecked === (r.unavailableOriginals.length === 0))
                    receipt = '最近一次工具回报：复核 ' + r.originalFilesChecked.length + ' 个原件，不可用 ' + r.unavailableOriginals.length + ' 个。未重新读取原件。';
            } catch { /* Summarized or truncated terminal output is not a receipt. */ }
        }
        row('原件复核', receipt || (verify.length ? '发现 ' + verify.length + ' 次原件复核调用，最近一次未见可解读的完整回执；请核对原记录。' : '未见原件复核调用。交接前核对原件哈希、来源和证据位置。'), verify);
    } else {
        const observations = tools.filter(t => done(t) && t.name === 'Evidence' && t.input?.action === 'conclusion' && t.input?.category === 'observation');
        const notes = tools.filter(t => done(t) && t.name === 'Notes');
        const approvals = tools.filter(t => t.approval?.by === 'user' && !rejected(t)), denied = tools.filter(rejected);
        hasActivity = observations.length > 0 || notes.length > 0 || approvals.length > 0 || denied.length > 0;
        if (observations.length + notes.length) pills.push(`${observations.length + notes.length} 记录`);
        if (approvals.length) pills.push(`${approvals.length} 审批`);
        if (denied.length) pills.push(`${denied.length} 拦截`);
        row('观察记录', '观察类结论登记 ' + observations.length + ' 次，笔记更新 ' + notes.length + ' 次。记录数量不代表已确认事件。', observations.length ? observations : notes);
        row('权限记录', '可见人工许可 ' + approvals.length + ' 次，被拒工具调用 ' + denied.length + ' 次；工具许可不等于业务处置审批。', tools.filter(t => t.approval?.by === 'user' || rejected(t)));
        row('恢复待核', '请比对处置前后业务健康记录，并由值班人确认恢复；不根据“工具完成”或已勾选任务推断恢复。');
    }
    return { domain, title: names[domain], rows, hasActivity, pills, scope: '仅统计从最近一条主用户消息起可见的直接调用，不含后台子任务或更早轮次。' };
}

export function renderTurnAcceptance(view, prefs, reveal, { requireActivity = false, open = false } = {}) {
    const report = turnAcceptance(view, prefs);
    if (!report || (requireActivity && !report.hasActivity)) return null;
    const status = h('small', { class: 'ta-status', role: 'status' });
    const summaryPills = report.pills?.length
        ? h('span', { class: 'ta-pills' }, ...report.pills.map(p => h('span', { class: 'ta-pill' }, p)))
        : null;
    return h('details', { class: 'panel-section ta-card', 'aria-label': '本轮验收摘要', 'data-turn-acceptance': report.domain, ...(open ? { open: '' } : {}) },
        h('summary', { class: 'ta-sum' }, h('strong', null, report.title + ' · 本轮摘要'), summaryPills),
        h('p', { class: 'field-hint ta-scope' }, report.scope),
        ...report.rows.map(row => h('p', { class: 'ta-row' }, h('strong', null, row.title + '：'), row.text,
            row.source && typeof reveal === 'function' ? h('button', { type: 'button', class: 'btn sm ghost ta-loc',
                'aria-label': '定位' + row.title + '的最近记录', onclick: () => {
                    status.textContent = reveal(row.source) ? '' : '未能定位原记录，可能已被归档。';
                } }, '定位记录') : null)), status);
}
