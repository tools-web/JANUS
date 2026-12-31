// @ts-check
import { projectKey, isActiveSession, needsAttention } from './inbox-model.js';
/**
 * @typedef {{ id: string, title?: string, cwd?: string, updated?: number, archivedAt?: number,
 *   running?: boolean, waiting?: boolean, pinned?: boolean, workflow?: string, turns?: number }} SessionRow
 * @typedef {'project'|'all'|'active'} SessionFilter
 */

/** @param {SessionRow[]} sessions @param {string} loc @param {SessionFilter} filter */
export function recentSessions(sessions, loc, filter) {
    // Only four rows are visible. An older candidate cannot displace them,
    // so defer even path normalization until the candidate is competitive.
    const key = projectKey(loc), active = filter === 'active';
    /** @type {SessionRow[]} */
    const rows = [];
    /** @param {SessionRow} a @param {SessionRow} b */
    const compare = (a, b) => (active ? Number(needsAttention(b)) - Number(needsAttention(a)) : 0)
        || (b.updated || 0) - (a.updated || 0);
    for (const item of sessions) {
        if (!item.id || item.archivedAt || (active && !isActiveSession(item))) continue;
        if (rows.length === 4 && compare(item, rows[3]) >= 0) continue;
        if (filter === 'project' && item.cwd !== loc && projectKey(item.cwd || '') !== key) continue;
        let i = rows.length;
        while (i && compare(item, rows[i - 1]) < 0) i--;
        rows.splice(i, 0, item);
        if (rows.length > 4) rows.pop();
    }
    return rows;
}

/** @param {string} draft @param {string} prompt */
export function appendStarter(draft, prompt) {
    if (!draft.trim()) return prompt;
    if (draft.trimEnd().endsWith(prompt.trimEnd())) return draft;
    return draft + (draft.endsWith('\n') ? '\n' : '\n\n') + prompt;
}
