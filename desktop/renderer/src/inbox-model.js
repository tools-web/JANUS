// @ts-check
/**
 * @typedef {'waiting'|'running'|'recover'|'finished'} Bucket
 * @typedef {'paused'|'stopped'|'failed'|'done'|'cancelled'|'active'|''} Outcome
 * @typedef {{outcome:Outcome, step:number, total:number, managed:boolean,
 *    live?:boolean, permissions?:number, questions?:number, background?:number, refine?:number, failed?:boolean, stopped?:boolean}} Activity
 * @typedef {{id:string, title?:string, cwd?:string, updated?:number, archivedAt?:number, running?:boolean,
 *    waiting?:boolean, workflow?:string, activity?:Activity}} Meta
 * @typedef {{id:string, updated?:number, reason?:string, awaitingSubagents?:number, pendingTools?:number}} Recovery
 * @typedef {{queued?:Map<string,number>, held?:Map<string,number>, unread?:Set<string>, interrupted?:Recovery[], now?:number}} Extras
 * @typedef {{id:string, title:string, cwd:string, workflow:string, updated:number, type:string, bucket:Bucket,
 *    label:string, detail:string, step:number, total:number, icon:string, rank:number, unread:boolean, managed:boolean, stamp:string}} Entry
 * @typedef {{id?:string, result?:string, index?:number, steps?:unknown[], active?:boolean}} Run
 */
const recent = 72 * 3600_000;
/** @param {number|undefined} n */
const count = n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;

/**
 * Bounded metadata for the session index. Never include step text, commands,
 * feedback, question contents, model outputs, inputs or tool arguments.
 * @param {Run|undefined} run
 * @returns {Activity}
 */
export function runActivity(run) {
    const total = Array.isArray(run?.steps) ? run.steps.length : 0;
    const i = run?.index ?? -1;
    const step = Number.isSafeInteger(i) && i >= 0 && i < total ? i + 1 : 0;
    const result = run?.result;
    const outcome = !total ? '' : run?.active ? 'active'
        : result === 'done' || result === 'failed' || result === 'paused' || result === 'cancelled' ? result : 'stopped';
    return { outcome, step, total, managed: run?.id === 'race' };
}

/**
 * @param {{workflow?:Run, permissionCount?:number, questionCount?:number, failed?:boolean,
 *   turnInterrupted?:boolean, bgAgents?:number, bgCommands?:number, subagentsSummary?:{awaitingUser?:number}}} state
 * @returns {Activity}
 */
export function liveActivity(state) {
    return { ...runActivity(state.workflow), live: true,
        permissions: count(state.permissionCount), questions: count(state.questionCount),
        background: count(state.bgAgents) + count(state.bgCommands),
        refine: count(state.subagentsSummary?.awaitingUser),
        failed: !!state.failed, stopped: !!state.turnInterrupted };
}

/** @param {string} loc */
export function projectKey(loc) {
    if (typeof loc !== 'string' || !loc) return '';
    if (loc.startsWith('ssh://')) return loc;
    const path = loc.replaceAll('\\', '/').replace(/\/+$/, '') || '/';
    return /^[a-z]:(?:\/|$)/i.test(path) || path.startsWith('//') ? path.toLowerCase() : path;
}

/** @param {Meta} session */
export function needsAttention(session) {
    return !!(session.waiting || session.activity?.questions || session.activity?.permissions ||
        session.activity?.refine || (session.activity?.outcome === 'paused' &&
        !session.running && !session.activity.background));
}

/** @param {Meta} session */
export function isActiveSession(session) {
    return !!(session.running || session.activity?.outcome === 'active' || session.activity?.background || needsAttention(session));
}

const emptyActivity = runActivity(undefined);
const emptyCounts = () => ({ all: 0, waiting: 0, running: 0, recover: 0, finished: 0 });

/** @param {Meta[]} sessions @param {Extras} [extras] */
export function inboxEntries(sessions, extras) {
    return inboxSnapshot(sessions, extras).entries;
}

/**
 * All views share a single precedence order. Only the open inbox needs full
 * rows for running and finished tasks. The rail needs no strings or sorting.
 * @param {Meta[]} sessions @param {Extras} [extras] @param {'all'|'home'|'rail'} [scope]
 */
export function inboxSnapshot(sessions, extras = {}, scope = 'all') {
    const counts = emptyCounts();
    const now = extras.now ?? Date.now();
    const recovery = new Map((extras.interrupted ?? []).map(row => [row.id, row]));
    const seen = new Set();
    /** @type {Entry[]} */
    const entries = [];
    for (const s of sessions) {
        if (!s?.id || s.archivedAt || seen.has(s.id)) continue;
        seen.add(s.id);
        const a = s.activity ?? emptyActivity;
        const updated = count(s.updated);
        const history = recovery.get(s.id);
        const interrupted = history && count(history.updated) >= updated && now - count(history.updated) <= recent
            && (!a.live || a.stopped || history.reason === 'active_goal') ? history : null;
        const queued = count(extras.queued?.get(s.id));
        const held = count(extras.held?.get(s.id));
        const unread = !!extras.unread?.has(s.id);
        if (!s.activity && !s.running && !s.waiting && !interrupted && !queued && !held && !unread) continue;
        const permissions = count(a.permissions), questions = count(a.questions);
        const waiting = permissions + questions;
        const background = count(a.background);
        const pendingTools = count(interrupted?.pendingTools);
        const outcome = ['paused', 'stopped', 'failed', 'done', 'cancelled', 'active'].includes(a.outcome) ? a.outcome : '';
        const busy = !!(s.running || background || outcome === 'active');
        const refine = count(a.refine) || (!busy ? count(interrupted?.awaitingSubagents) : 0);
        /** @param {Bucket} bucket @param {string} type @param {string} label @param {string} icon @param {number} rank @param {string} [detail] */
        function add(bucket, type, label, icon, rank, detail = '') {
            counts[bucket]++;
            counts.all++;
            if (scope === 'rail' || (scope === 'home' && bucket !== 'waiting' &&
                !(bucket === 'recover' && now - updated <= recent))) return;
            const total = count(a.total);
            const position = count(a.step) <= total ? count(a.step) : 0;
            const step = position ? '第 ' + position + '/' + total + ' 步' : '';
            const details = [detail, step, queued && `${queued} 条排队`, held && `${held} 条暂存`].filter(Boolean).join(' · ');
            entries.push({ id: s.id, title: s.title || '新会话', cwd: s.cwd || '', workflow: s.workflow || '',
                updated, type, bucket, label, detail: details, step: position, total, icon, rank, unread, managed: a.managed,
                stamp: JSON.stringify([s.id, s.cwd, type, updated, outcome, position, total, permissions, questions, refine, queued, held, background, pendingTools]) });
        }
        if (s.waiting || waiting) {
            const text = [permissions && `${permissions} 项权限`, questions && `${questions} 个问题`].filter(Boolean).join(' · ');
            add('waiting', 'request', permissions ? '待确认' : questions ? '待回答' : '待回应',
                permissions ? 'shield' : 'message', 0, text);
        } else if (refine) {
            add('waiting', 'refine', '待细化', 'bot', 1, `${refine} 个子 Agent`);
        } else if (busy) {
            add('running', 'running', s.running || outcome === 'active' ? '运行中' : '后台运行', 'pulse', 4,
                background ? `${background} 项后台任务` : '');
        } else if (outcome === 'paused') {
            add('waiting', 'checkpoint', '待复核', 'checkpoint', 2, '步骤前暂停');
        } else if (queued) {
            add('waiting', 'queue', '待发送', 'list', 3);
        } else if (held) {
            add('waiting', 'held', '待取回', 'archive', 3);
        } else if (a.failed || outcome === 'failed') {
            add('recover', 'failed', '运行失败', 'alert', 5);
        } else if (outcome === 'stopped' || a.stopped || interrupted) {
            const goal = interrupted?.reason === 'active_goal';
            add('recover', 'stopped', goal ? '目标未完成' : '已中断', goal ? 'target' : 'history', 6,
                pendingTools ? `${pendingTools} 步待核对` : '');
        } else if (unread || ((outcome === 'done' || outcome === 'cancelled') && updated && now - updated <= recent)) {
            const ended = outcome === 'cancelled';
            add('finished', 'finished', unread ? '有新动态' : ended ? '已取消' : '已完成',
                unread ? 'message' : ended ? 'stop' : 'check', unread ? 7 : 8);
        }
    }
    entries.sort((x, y) => x.rank - y.rank || y.updated - x.updated || x.id.localeCompare(y.id));
    return { counts, entries };
}

/** @param {Entry[]} entries @param {{project?:string, query?:string, filter?:Bucket|'all'}} [options] */
export function inboxResults(entries, { project = '', query = '', filter = 'all' } = {}) {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const key = projectKey(project);
    const counts = emptyCounts();
    const rows = entries.filter(row => {
        if (key && projectKey(row.cwd) !== key) return false;
        if (words.length) {
            const haystack = [row.title, row.cwd, row.workflow, row.label, row.detail].join(' ').toLowerCase();
            if (!words.every(word => haystack.includes(word))) return false;
        }
        counts[row.bucket]++;
        counts.all++;
        return filter === 'all' || row.bucket === filter;
    });
    return { counts, rows };
}
