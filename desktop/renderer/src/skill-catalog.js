// @ts-check
/**
 * @typedef {{name:string, label?:string, description?:string, source:string, origin?:string,
 *    enabled?:boolean, category?:string, backup?:unknown, others?:unknown[], id?:string, occupied?:boolean}} Skill
 * @typedef {{tab?:string, query?:string, source?:string, state?:string, category?:string}} Filters
 */
export const SKILL_SCOPES = new Map([
    ['builtin', '内置'], ['user', '个人'], ['shared', '共享'], ['project', '项目'], ['portable', '便携'],
]);
/** @param {Skill} item */
export const skillScope = item => item.source === 'user' && item.origin === 'shared' ? 'shared' : item.source;

/** @param {Skill} item */
export const scopeName = item => SKILL_SCOPES.get(skillScope(item)) || '其他';

/** Counts refer to the entire tab. Filtering never changes the inventory or
 * the selection. File paths and SKILL.md bodies are not part of the search.
 * @template {Skill} T
 * @param {T[]} items @param {Filters} filters */
export function filterSkills(items, filters = {}) {
    const { tab = 'skills', query = '', source = '', state = '', category = '' } = filters;
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const scopes = new Map(), categories = new Map();
    let enabled = 0, restorable = 0, overlapping = 0;
    const rows = items.filter(item => {
        const scope = skillScope(item);
        scopes.set(scope, (scopes.get(scope) ?? 0) + 1);
        if (item.category) categories.set(item.category, (categories.get(item.category) ?? 0) + 1);
        if (item.enabled) enabled++;
        if (item.backup) restorable++;
        if (item.others?.length) overlapping++;
        if (tab !== 'commands' && source && scope !== source) return false;
        if (tab === 'skills') {
            if (category && category !== item.category) return false;
            if (state === 'enabled' && !item.enabled) return false;
            if (state === 'disabled' && item.enabled) return false;
            if (state === 'backup' && !item.backup) return false;
            if (state === 'overlap' && !item.others?.length) return false;
        }
        if (!terms.length) return true;
        const haystack = ['/' + item.name, item.label, item.description, tab === 'commands' ? '' : scopeName(item)]
            .filter(Boolean).join(' ').toLowerCase();
        return terms.every(word => haystack.includes(word));
    });
    return { rows, enabled, disabled: items.length - enabled, restorable, overlapping, scopes, categories };
}

/** A selection may span filters and pages. Use the full list for review,
 * exclude non-built-ins and skip any switch already in the desired state.
 * @param {Skill[]} items @param {Set<string>} selected @param {boolean} enable */
export function skillChanges(items, selected, enable) {
    return items.filter(s => s.source === 'builtin' && selected.has(s.name) && s.enabled !== enable)
        .map(s => ({ name: s.name, enabled: enable }));
}
