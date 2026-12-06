// Read-only display projection. Never expose stored notes, commands, inputs or session titles.
const RESULTS = new Set(['done', 'failed', 'stopped', 'cancelled']);
const STATUSES = new Set(['starting', 'pending', 'running', 'resumed', 'waiting', 'done', 'failed', 'stopped', 'cancelled', 'skipped']);
const normalizeResult = value => {
    if (typeof value !== 'string') return 'unknown';
    const v = value.trim().toLowerCase();
    if (v === 'canceled' || v === 'cancelled') return 'cancelled';
    if (v === 'aborted') return 'stopped';
    if (v === 'completed' || v === 'succeeded') return 'done';
    if (v === 'error') return 'failed';
    return RESULTS.has(v) ? v : 'unknown';
};
const normalizeStatus = value => {
    if (typeof value !== 'string') return 'unknown';
    const v = value.trim().toLowerCase();
    if (v === 'canceled' || v === 'cancelled') return 'cancelled';
    if (v === 'resuming' || v === 'resumed') return 'resumed';
    if (v === 'error') return 'failed';
    return STATUSES.has(v) ? v : 'unknown';
};
const safeSessionId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
const text = value => typeof value === 'string' ? value.slice(0, 160) : '';
const locKey = value => {
    if (typeof value !== 'string' || !value) return null;
    if (value.startsWith('ssh://')) return value; // Remote path and host identity stay exact.
    const local = value.replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-z]:(?:\/|$)/i.test(local) || local.startsWith('//') ? local.toLowerCase() : local;
};
export function sameHistoryProject(left, right) {
    const a = locKey(left), b = locKey(right);
    return a !== null && b !== null && a === b;
}
/** Default current-project view excludes records whose project cannot be proven from metadata. */
export function workflowHistory(runs, sessions, { project = '', scope = 'current', result = 'all', workflowId = '' } = {}) {
    const metadata = new Map((Array.isArray(sessions) ? sessions : []).filter(s => s && safeSessionId(s.id) && typeof s.cwd === 'string').map(s => [s.id, s]));
    const entries = (Array.isArray(runs) ? runs : []).filter(r => r && typeof r === 'object' && !Array.isArray(r)).slice(-30).map(r => {
        const sessionId = safeSessionId(r.sessionId);
        const session = sessionId ? metadata.get(sessionId) : null;
        const unavailable = !sessionId ? 'legacy' : !session ? 'missing' : workflowId === 'race' ? 'race' : null;
        const steps = (Array.isArray(r.steps) ? r.steps : []).filter(s => s && typeof s === 'object' && !Array.isArray(s)).slice(0, 128).map(s => ({
            id: text(s.id) || '未命名节点', status: normalizeStatus(s.status),
            visits: Number.isSafeInteger(s.visits) && s.visits >= 0 ? s.visits : 0,
        }));
        const resumedFrom = Number.isSafeInteger(r.resumedFrom) && r.resumedFrom >= 0 && r.resumedFrom < steps.length ? r.resumedFrom : null;
        const resumed = Boolean(r.resumed || resumedFrom !== null || (Number.isSafeInteger(r.resumeCount) && r.resumeCount > 0));
        const res = normalizeResult(r.result);
        const stopStepIdx = ['failed', 'stopped', 'cancelled'].includes(res)
            ? steps.findIndex(s => s.status === res || (res !== 'failed' && (s.status === 'stopped' || s.status === 'cancelled')))
            : -1;
        return {
            at: typeof r.at === 'number' && Number.isFinite(r.at) && r.at >= 0 && !Number.isNaN(new Date(r.at).getTime()) ? r.at : null,
            result: res,
            minutes: typeof r.minutes === 'number' && Number.isFinite(r.minutes) && r.minutes >= 0 ? r.minutes : null,
            sessionId, project: session?.cwd || null, canOpen: unavailable === null, unavailable,
            resumed, resumedFrom,
            stoppedAt: stopStepIdx >= 0 ? { index: stopStepIdx, id: steps[stopStepIdx].id, status: steps[stopStepIdx].status } : null,
            steps,
        };
    }).sort((a, b) => (b.at ?? -1) - (a.at ?? -1));
    return { total: entries.length, items: entries.filter(r => (scope === 'all' || sameHistoryProject(r.project, project)) && (result === 'all' || r.result === result)) };
}
