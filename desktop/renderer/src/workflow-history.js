// Read-only display projection. Never expose stored notes, commands, inputs or session titles.
import { projectKey } from './inbox-model.js';
const RESULTS = new Set(['done', 'failed', 'stopped', 'cancelled', 'paused']);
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
const validId = id => typeof id === 'string' && id.length <= 160 && id.trim() && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(id);
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const validTime = n => nonnegative(n) && n <= 8640000000000000;
/** Used at the IPC boundary too. Project each field independently, never forward a stored object. */
export function workflowRunSummaries(runs) {
    return (Array.isArray(runs) ? runs : []).slice(-30).filter(r => r && typeof r === 'object' && !Array.isArray(r)).map(r => {
        const at = validTime(r.at) ? r.at : null;
        const steps = (Array.isArray(r.steps) ? r.steps : []).slice(0, 128).map(step => ({
            id: validId(step?.id) ? step.id : null, status: normalizeStatus(step?.status),
            visits: nonnegative(step?.visits) ? step.visits : null,
        }));
        const index = n => nonnegative(n) && n < steps.length ? n : null;
        const resumedFrom = index(r.resumedFrom);
        return {
            sessionId: safeSessionId(r.sessionId), at, result: normalizeResult(r.result),
            runStartedAt: validTime(r.runStartedAt) && r.runStartedAt > 0 && at !== null && r.runStartedAt <= at ? r.runStartedAt : null,
            durationMs: nonnegative(r.durationMs) ? r.durationMs : null,
            minutes: Number.isFinite(r.minutes) && r.minutes >= 0 ? r.minutes : null,
            definitionHash: typeof r.definitionHash === 'string' && /^[a-f0-9]{64}$/.test(r.definitionHash) ? r.definitionHash : null,
            pausedAt: index(r.pausedAt), resumedFrom,
            resumed: r.resumed === true || resumedFrom !== null || (nonnegative(r.resumeCount) && r.resumeCount > 0),
            steps, truncated: r.truncated === true || (Array.isArray(r.steps) && r.steps.length > steps.length),
        };
    });
}
export function sameHistoryProject(left, right) {
    return typeof left === 'string' && typeof right === 'string' && !!left && !!right &&
        projectKey(left) === projectKey(right);
}
/** Default current-project view excludes records whose project cannot be proven from metadata. */
export function workflowHistory(runs, sessions, { project = '', scope = 'current', result = 'all', workflowId = '' } = {}) {
    const metadata = new Map((Array.isArray(sessions) ? sessions : []).filter(s => s && safeSessionId(s.id) && typeof s.cwd === 'string').map(s => [s.id, s]));
    const entries = workflowRunSummaries(runs).map(r => {
        const { sessionId, resumedFrom, resumed, result: res } = r;
        const session = sessionId ? metadata.get(sessionId) : null;
        const unavailable = !sessionId ? 'legacy' : !session ? 'missing' : workflowId === 'race' ? 'race' : null;
        const steps = r.steps.map(s => ({
            id: s.id ?? '未命名节点', matchable: s.id !== null, status: s.status,
            visits: s.visits ?? 0, visitsKnown: s.visits !== null,
        }));
        const stopStepIdx = res === 'paused' && Number.isSafeInteger(r.pausedAt) && steps[r.pausedAt]?.status === 'waiting'
            ? r.pausedAt : ['failed', 'stopped', 'cancelled'].includes(res)
            ? steps.findIndex(s => s.status === res || (res !== 'failed' && (s.status === 'stopped' || s.status === 'cancelled')))
            : -1;
        return {
            at: r.at, result: res, minutes: r.minutes, durationMs: r.durationMs, runStartedAt: r.runStartedAt,
            definitionHash: r.definitionHash, truncated: r.truncated,
            sessionId, project: session?.cwd || null, canOpen: unavailable === null, unavailable,
            resumed, resumedFrom,
            stoppedAt: stopStepIdx >= 0 ? { index: stopStepIdx, id: steps[stopStepIdx].id, status: steps[stopStepIdx].status } : null,
            steps,
        };
    }).sort((a, b) => (b.at ?? -1) - (a.at ?? -1));
    return { total: entries.length, items: entries.filter(r => (scope === 'all' || sameHistoryProject(r.project, project)) && (result === 'all' || r.result === result)) };
}
