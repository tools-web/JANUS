// @ts-check
/**
 * @typedef {{ id: string, title?: string, cwd?: string, updated?: number, archivedAt?: number,
 *   running?: boolean, waiting?: boolean, pinned?: boolean, workflow?: string, turns?: number }} SessionRow
 * @typedef {'project'|'all'|'active'} SessionFilter
 */

/** @param {SessionRow[]} sessions @param {string} loc @param {SessionFilter} filter */
export function sessionSummary(sessions, loc, filter) {
    const entries = sessions.filter(s => s.id && !s.archivedAt);
    const running = entries.filter(s => s.running && !s.waiting).length;
    const waiting = entries.filter(s => s.waiting).length;
    const rows = entries.filter(s => filter === 'active' ? s.running || s.waiting :
        filter === 'all' || s.cwd === loc);
    rows.sort((a, b) => (filter === 'active' ? Number(!!b.waiting) - Number(!!a.waiting) : 0)
        || (b.updated || 0) - (a.updated || 0));
    return { rows, running, waiting };
}

/** @param {string} draft @param {string} prompt */
export function appendStarter(draft, prompt) {
    if (!draft.trim()) return prompt;
    if (draft.trimEnd().endsWith(prompt.trimEnd())) return draft;
    return draft + (draft.endsWith('\n') ? '\n' : '\n\n') + prompt;
}
