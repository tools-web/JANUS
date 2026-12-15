// @ts-check
import { workflowDefinition } from './workflow-target.js';

/** @typedef {import('./workflow-target.js').Definition} Definition
 * @typedef {{name:string, label?:string, multiline?:boolean}} Field
 * @typedef {[number,string]} Pair
 * @typedef {Pick<Storage,'getItem'|'setItem'|'removeItem'>} Local
 */
const legacyKey = 'solo.wfLastInputs';
const stale = () => new Error('旧输入记录已变化，请重新打开后再试。');

/** @param {string} text */
async function hash(text) {
    const bytes = new TextEncoder().encode(text);
    const result = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2, '0')).join('');
}

/** Paths, labels and template bodies never need to leave the dialog.
 * Use the exact project identifier, including case and remote host.
 * @param {Definition} workflow @param {string} project @param {Field[]} fields */
export async function formScope(workflow, project, fields) {
    if (!project || !workflow.id) throw new Error('请先选择项目。');
    const [key, definition] = await Promise.all([
        hash(JSON.stringify(['launch-v1', project, workflow.scope, workflow.id])),
        hash(JSON.stringify([workflowDefinition(workflow), fields.map(f => [f.name, !!f.multiline])])),
    ]);
    return { key, definition };
}

/** Never silently truncate or coerce a value, including in older records.
 * @param {Field} field @param {unknown} value @returns {value is string} */
export function usableInput(field, value) {
    return typeof value === 'string' && value.length <= 16000 && !!value.trim() &&
        (field.multiline === true || !/[\r\n]/.test(value));
}

/** Re-evaluate on click. Existing text (including just whitespace) and flags
 * always win. Reject stale, malformed and duplicate indices as a unit.
 * @param {Field[]} fields @param {string[]} current @param {number} steps
 * @param {number[]} selected @param {{fields: Pair[], pauseBefore: number[]}} source */
export function formAdditions(fields, current, steps, selected, source) {
    const invalid = () => new Error('工作流已变化，请重新打开运行窗口。');
    if (current.length !== fields.length) throw invalid();
    const used = new Set();
    const values = source.fields.filter(([i, value]) => {
        if (!Number.isSafeInteger(i) || i < 0 || i >= fields.length || used.has(i) ||
            !usableInput(fields[i], value)) throw invalid();
        used.add(i);
        return current[i] === '';
    });
    const previous = new Set(selected), stops = new Set();
    for (const index of source.pauseBefore) {
        if (!Number.isSafeInteger(index) || index < 0 || index >= steps) throw invalid();
        if (!previous.has(index)) stops.add(index);
    }
    return { fields: values, pauseBefore: [...stops].sort((a, b) => a - b) };
}

/**
 * Manual access only. There is no migration, insertion or automatic deletion.
 * The only write this adapter permits is removing a user-confirmed record.
 * @param {Local} storage @param {string} [id] @param {string} [project] @param {Field[]} [fields] */
export function oldFormSnapshot(storage, id, project, fields = []) {
    const raw = storage.getItem(legacyKey);
    /** @type {Record<string,unknown> | null} */
    let map = null;
    try {
        const parsed = JSON.parse(raw ?? '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) map = parsed;
    } catch { /* Keep the original data. Only an explicit clear may remove it. */ }
    const key = id && project ? id + '\0' + project : '';
    const entry = key && map && Object.hasOwn(map, key) ? map[key] : null;
    const found = !!entry && typeof entry === 'object' && !Array.isArray(entry);
    /** @type {Pair[]} */
    const values = [];
    if (found) fields.forEach((field, i) => {
        const value = Object.getOwnPropertyDescriptor(entry, field.name)?.value;
        if (usableInput(field, value)) values.push([i, value]);
    });
    function unchanged() {
        if (storage.getItem(legacyKey) !== raw) throw stale();
    }
    return {
        count: map ? Object.keys(map).length : null, found, fields: values, unchanged,
        remove() {
            unchanged();
            if (!key || !map || !found) throw stale();
            const next = { ...map };
            delete next[key];
            if (Object.keys(next).length) storage.setItem(legacyKey, JSON.stringify(next));
            else storage.removeItem(legacyKey);
        },
        clear() { unchanged(); storage.removeItem(legacyKey); },
    };
}
