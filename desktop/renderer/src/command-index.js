// @ts-check
// This index lives for the lifetime of one command center. Its callers supply
// only visible metadata, never workflow bodies or the contents of messages.

/** @typedef {'commands'|'sessions'|'workflows'} Category */
/**
 * @typedef {object} SearchEntry
 * @property {string} key
 * @property {Category} category
 * @property {string} title
 * @property {string} [description]
 * @property {string} [badge]
 * @property {string} [icon]
 * @property {string} [project]
 * @property {string} [keywords]
 * @property {() => unknown} select
 */
/** @typedef {SearchEntry & { primary: string, haystack: string }} IndexedEntry */

/** @param {string} value */
function normalize(value) {
    return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** @param {SearchEntry} entry @returns {IndexedEntry} */
export function indexEntry(entry) {
    const primary = normalize(entry.title);
    const haystack = normalize([primary, entry.description, entry.keywords, entry.badge].join(' '));
    return { ...entry, primary, haystack };
}

/**
 * Match all words across displayed fields. Preserve recent sessions and the
 * pinned workflow order when scores tie. Do not match arbitrary subsequences
 * of long hints, which can surface surprising actions for a short query.
 * @param {IndexedEntry[]} entries
 * @param {string} text
 * @param {string} [project] Optional exact workspace for session entries.
 */
export function searchEntries(entries, text, project = '') {
    const q = normalize(text);
    const words = q.split(' ').filter(Boolean);
    const matches = [];
    for (const item of entries) {
        if (project && item.project !== project) continue;
        if (!words.every(word => item.haystack.includes(word))) continue;
        const score = !q ? 0
            : item.primary === q || normalize(item.badge || '') === q ? 5
            : item.primary.startsWith(q) ? 4
            : item.primary.includes(q) ? 3
            : words.every(word => item.primary.includes(word)) ? 2 : 1;
        matches.push({ item, score });
    }
    if (q) matches.sort((a, b) => b.score - a.score);
    return matches.map(({ item }) => item);
}

/**
 * The main process searches full history. Trust its hits even when the snippet
 * omits part of the query. Keep local title matches first, and one hit per ID.
 * @param {IndexedEntry[]} titles
 * @param {IndexedEntry[]} history
 * @param {string} [project]
 */
export function mergeHistory(titles, history, project = '') {
    const distinct = new Map();
    for (const hit of history) {
        if ((!project || hit.project === project) && !distinct.has(hit.key)) distinct.set(hit.key, hit);
    }
    const result = titles.map(row => {
        const hit = distinct.get(row.key);
        distinct.delete(row.key);
        return hit?.description ? { ...row, description: hit.description } : row;
    });
    return result.concat([...distinct.values()]);
}
