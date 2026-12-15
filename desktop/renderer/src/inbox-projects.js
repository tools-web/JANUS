// @ts-check
import { projectKey } from './inbox-model.js';

/** @typedef {{cwd:string, bucket?:string}} Activity
 * @typedef {{key:string, cwd:string, name:string, current:boolean, remote:boolean,
 *   waiting:number, running:number, recover:number, total:number, marks:number}} Project */

/** @param {string} loc */
function location(loc) {
    const safe = loc.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ');
    const remote = safe.match(/^ssh:\/\/([^/]+)(\/.*)?$/);
    let host = remote?.[1] || '';
    try { host = decodeURIComponent(host).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' '); }
    catch { /* Retain a malformed, but displayable, remote identifier. */ }
    const path = remote ? (remote[2] || '') : safe.replaceAll('\\', '/');
    const parts = path.split('/').filter(Boolean);
    return { parts: parts.length ? parts : ['/'], prefix: host ? host.split('@').at(-1) + ' / ' : '' };
}

/** Split collisions a parent at a time. Only the short label is displayed.
 * Project identity and filtering always use the full, normalized location.
 * @param {Project[]} projects */
function label(projects) {
    let pending = projects.map(project => ({ project, ...location(project.cwd) }));
    const used = new Set();
    for (let depth = 1; pending.length && depth <= 8; depth++) {
        const counts = new Map();
        for (const { project, parts, prefix } of pending) {
            const name = prefix + parts.slice(-depth).join('/');
            project.name = name;
            counts.set(name, (counts.get(name) || 0) + 1);
        }
        pending = pending.filter(({ project }) => {
            if (counts.get(project.name) > 1 || used.has(project.name)) return true;
            used.add(project.name);
            return false;
        });
    }
    // Distinct remote identifiers can have the same display form.
    let n = 1;
    for (const { project } of pending.sort((a, b) => a.project.key.localeCompare(b.project.key))) {
        const base = project.name;
        do { project.name = base + ' · ' + n++; } while (used.has(project.name));
        used.add(project.name);
    }
}

/** Make the picker independent of a transient status or search filter.
 * @param {Activity[]} entries @param {Activity[]} marks @param {string} current @param {string} selected */
export function inboxProjects(entries, marks, current, selected) {
    /** @type {Map<string,Project>} */
    const index = new Map();
    const active = projectKey(current);
    /** @param {string} cwd */
    function add(cwd) {
        const key = projectKey(cwd);
        if (!key) return;
        const known = index.get(key);
        if (known) return known;
        const item = { key, cwd, name: '', current: active === key, remote: cwd.startsWith('ssh://'),
            waiting: 0, running: 0, recover: 0, total: 0, marks: 0 };
        index.set(key, item);
        return item;
    }
    add(current);
    add(selected);
    for (const row of entries) {
        const p = add(row.cwd);
        if (!p) continue;
        p.total++;
        if (row.bucket === 'waiting' || row.bucket === 'running' || row.bucket === 'recover') p[row.bucket]++;
    }
    for (const row of marks) {
        const p = add(row.cwd);
        if (p) p.marks++;
    }
    const projects = [...index.values()];
    label(projects);
    projects.sort((a, b) => Number(b.current) - Number(a.current) || b.waiting - a.waiting ||
        b.running - a.running || b.recover - a.recover || b.marks - a.marks || a.name.localeCompare(b.name));
    return { projects, index };
}
