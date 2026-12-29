import { workflowFields, workflowRuntimeName, workflowVariables } from './workflow-preflight.js';
import { workflowEdges } from './workflow-graph.js';

const compact = s => s.replace(/\s+/g, '');
function resultReference(raw) {
    const name = compact(raw);
    const receipt = /^(?:步骤(\d+)回执|step(\d+)Receipt)$/.exec(name);
    const output = /^(?:步骤|step)([1-9]\d*)$/.exec(name);
    if (!receipt && !output) return null;
    return { index: Number(output?.[1] ?? receipt[1] ?? receipt[2]) - 1, receipt: !!receipt };
}

// Assign stable identities to incomplete imported JSON without altering the source.
// Do not normalize prompts here. Partially written fields must remain editable.
export function workflowDraft(source, newId) {
    const raw = structuredClone(source ?? {});
    const { path, scope, overrides, revision, ...wf } = raw;
    wf.id = String(wf.id ?? '');
    wf.name = String(wf.name ?? '');
    wf.description = String(wf.description ?? '');
    wf.inputs = Array.isArray(wf.inputs) ? wf.inputs.map(i => ({ ...i, name: String(i?.name ?? ''), label: String(i?.label ?? '') })) : [];
    const ids = new Set(['next', 'end', '']);
    wf.steps = (wf.steps?.length ? wf.steps : [{}]).map((rawStep, index) => {
        const step = { ...rawStep };
        step.id = String(step.id || 's' + (index + 1));
        if (ids.has(step.id)) step.id = newId();
        ids.add(step.id);
        if (!['agent', 'approval', 'command', 'parallel', 'route', 'review', 'team', 'ralph'].includes(step.kind)) step.kind = 'agent';
        step.title = String(step.title ?? '');
        if (step.kind === 'parallel' || step.kind === 'route') {
            const key = step.kind === 'route' ? 'routes' : 'branches';
            step[key] = Array.isArray(step[key]) ? step[key].map(v => ({ ...v })) : [];
            while (step[key].length < 2) step[key].push({});
        }
        return step;
    });
    return wf;
}

/** Build a new draft or return a blocker. Every match is resolved against the
 * same pre-edit order, including tokens inside the newly duplicated step. */
export function reorderWorkflow(wf, index, action, copyId) {
    const next = structuredClone(wf.steps);
    if (!next[index]) throw new Error('步骤已变化，请重新选择');
    let focus = index;
    if (action === 'delete') {
        if (next.length === 1) return { blocked: '至少要有一个步骤' };
        next.splice(index, 1);
        focus = Math.min(index, next.length - 1);
    } else if (action === 'copy') {
        if (!copyId || next.some(step => step.id === copyId)) throw new Error('副本需要独立的步骤 ID');
        next.splice(index + 1, 0, { ...structuredClone(next[index]), id: copyId });
        focus++;
    } else {
        const to = index + (action === 'up' ? -1 : action === 'down' ? 1 : 0);
        if (!next[to] || to === index) return { blocked: '步骤已经在边界' };
        [next[index], next[to]] = [next[to], next[index]];
        focus = to;
    }
    const positions = new Map(next.map((step, i) => [step.id, i]));
    const names = new Set(wf.inputs.map(input => input.name.trim()));
    const isInput = raw => names.has(raw.trim()) || names.has(compact(raw));
    const blockers = new Map();
    let updated = 0;
    for (const step of next) {
        const removed = action === 'delete' ? wf.steps[index].id : null;
        if (removed && (step.next === removed || step.routes?.some(route => route.to === removed))) {
            blockers.set(step.id, '跳转目标');
        }
        for (const [owner, key] of workflowFields(step)) {
            if (typeof owner[key] !== 'string') continue;
            owner[key] = owner[key].replace(workflowVariables(), (token, raw) => {
                const ref = resultReference(raw);
                if (!ref || !wf.steps[ref.index]) return token;
                const to = positions.get(wf.steps[ref.index].id);
                if (to === ref.index) return token;
                if (to === undefined) {
                    blockers.set(step.id, '步骤引用');
                    return token;
                }
                const replaceNumber = text => text.replace(/\d(?:\s*\d)*/, () => String(to + 1));
                // A user-named input can shadow an empty result at runtime. Do
                // not guess which source they meant. Receipts are reserved.
                if (!ref.receipt && (isInput(raw) || isInput(replaceNumber(raw)))) {
                    blockers.set(step.id, '与步骤编号重名的输入');
                    return token;
                }
                updated++;
                return replaceNumber(token);
            });
        }
    }
    if (blockers.size) {
        const first = [...blockers.keys()][0];
        const at = Math.max(0, wf.steps.findIndex(step => step.id === first));
        const other = blockers.size > 1 ? '，另有 ' + (blockers.size - 1) + ' 步受影响' : '';
        return { at, blocked: '请先调整第 ' + (at + 1) + ' 步的' + blockers.get(first) + other };
    }
    return { steps: next, focus, updated };
}

/** Can any route arrive at a reader before producing the requested result?
 * Stop traversing each path at the producer. This handles joins, cycles,
 * backwards edges and repeated visits without making a model decision. */
export function referenceWarnings(wf) {
    const edges = wf.steps.map(() => []);
    for (const { from, to } of workflowEdges(wf)) if (to >= 0) edges[from].push(to);
    const inputs = new Set(wf.inputs.map(input => input.name));
    const readers = new Map(), warnings = new Map();
    const warn = (i, text) => {
        if (!warnings.has(i)) warnings.set(i, new Set());
        warnings.get(i).add(text);
    };
    for (const [i, step] of wf.steps.entries()) {
        for (const [owner, key] of workflowFields(step)) {
            if (typeof owner[key] !== 'string') continue;
            for (const [, name, fallback] of owner[key].matchAll(workflowVariables())) {
                const ref = resultReference(name);
                if (!ref || (!ref.receipt && (inputs.has(name.trim()) || inputs.has(compact(name))))) continue;
                if (!wf.steps[ref.index]) {
                    warn(i, '引用的步骤编号超出当前流程。');
                } else if (ref.receipt && wf.steps[ref.index].kind !== 'command') {
                    warn(i, '第 ' + (ref.index + 1) + ' 步没有命令回执。');
                } else if (ref.receipt || !fallback?.trim()) {
                    if (!readers.has(ref.index)) readers.set(ref.index, new Set());
                    readers.get(ref.index).add(i);
                }
            }
        }
    }
    for (const [source, targets] of readers) {
        const reachable = new Set([0]);
        for (const i of reachable) {
            if (targets.has(i)) warn(i, source === i ? '首次运行时还没有这一步的结果。'
                : '某条路线可能在第 ' + (source + 1) + ' 步产生结果前就到达此处，请核对引用。');
            if (i !== source) for (const to of edges[i]) reachable.add(to);
        }
    }
    return warnings;
}

/** Plan a committed input rename (or deletion when next is null). The text
 * field may already contain the new spelling. Resolve matches using the names
 * that were in effect before typing, just as workflowInputValue does. */
export function inputReferenceChanges(wf, index, oldName, next) {
    const names = wf.inputs.map((input, i) => i === index ? oldName : input.name.trim());
    const fields = [];
    if (next === oldName) return { fields, updated: 0 };
    if (next !== null) {
        if (!next || /[{}|]/.test(next)) return { blocked: '请输入有效的变量名，不能包含大括号或竖线' };
        if (workflowRuntimeName(next)) return { blocked: '这个名字已用于步骤结果，请换一个变量名' };
        if (names.some((name, i) => i !== index && name === next)) return { blocked: '变量名已存在，请换一个名字' };
    }
    if (!oldName || workflowRuntimeName(oldName) || names.indexOf(oldName) !== names.lastIndexOf(oldName))
        return { fields, updated: 0 };
    let updated = 0;
    for (const [at, step] of wf.steps.entries()) {
        for (const [owner, key] of workflowFields(step)) {
            if (typeof owner[key] !== 'string') continue;
            const value = owner[key].replace(workflowVariables(), (token, name) => {
                const raw = name.trim();
                if (workflowRuntimeName(raw) || (names.includes(raw) ? raw : compact(raw)) !== oldName) return token;
                updated++;
                return token.replace(raw, () => next ?? '');
            });
            if (value === owner[key]) continue;
            if (next === null) return { blocked: '第 ' + (at + 1) + ' 步仍在使用这个输入，请先调整引用', at };
            fields.push({ owner, key, value });
        }
    }
    return { fields, updated };
}

// History lives exactly as long as the open editor. Never use localStorage
// for prompts or command text. Coalesce contiguous changes to a single field.
export function createEditHistory(initial, { limit = 40, budget = 3_000_000, incoming = false } = {}) {
    const origin = JSON.stringify(initial);
    let entries = [origin], cursor = 0, group = null, size = origin.length;
    const read = () => JSON.parse(entries[cursor]);
    return {
        get dirty() { return incoming || entries[cursor] !== origin; },
        get canUndo() { return cursor > 0; },
        get canRedo() { return cursor < entries.length - 1; },
        split() { group = null; },
        record(value, field = null) {
            const text = JSON.stringify(value);
            if (text === entries[cursor]) return false;
            for (const old of entries.splice(cursor + 1)) size -= old.length;
            if (field && field === group && cursor > 0) {
                size -= entries.pop().length;
                cursor--;
            }
            if (text !== entries[cursor]) {
                entries.push(text);
                cursor++;
                size += text.length;
                group = field;
            } else group = null;
            while (cursor > 0 && (cursor > limit || size > budget)) {
                size -= entries.shift().length;
                cursor--;
            }
            return true;
        },
        undo() { group = null; if (cursor > 0) cursor--; return read(); },
        redo() { group = null; if (cursor < entries.length - 1) cursor++; return read(); },
    };
}

/** Structural summary only. There is no reason to repeat prompt text, input
 * values or commands in a review list. */
export function editSummary(base, wf) {
    const items = [];
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (base.name !== wf.name || base.description !== wf.description) items.push({ label: '名称或说明已调整' });
    if (!same(base.inputs, wf.inputs)) items.push({ label: '启动输入已调整', inputs: true });
    const prior = new Map(base.steps.map((step, i) => [step.id, { step, i }]));
    wf.steps.forEach((step, i) => {
        const old = prior.get(step.id);
        const changes = [];
        if (!old) changes.push('新增');
        else {
            if (old.i !== i) changes.push('原第 ' + (old.i + 1) + ' 步');
            if (old.step.kind !== step.kind) changes.push('类型变化');
            else if (!same(old.step, step)) changes.push('已编辑');
            prior.delete(step.id);
        }
        if (changes.length) items.push({ label: (i + 1) + '. ' + (step.title || '未命名步骤'), note: changes.join(' · '), index: i });
    });
    for (const { step, i } of prior.values()) items.push({ label: (i + 1) + '. ' + (step.title || '未命名步骤'), note: '已删除', removed: true });
    return items;
}
