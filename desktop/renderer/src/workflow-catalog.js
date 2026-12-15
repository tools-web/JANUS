const SOURCES = ['all', 'builtin', 'user', 'project'];
const searchableText = value => typeof value === 'string' ? value.toLowerCase() : '';
const workflowSource = workflow => workflow.scope === 'builtin' || workflow.scope === 'project' ? workflow.scope : 'user';

// Describe the selected template, never infer a past run's origin from a
// matching name, ID or number of steps. No prompts, paths or input values.
export function writingTemplateInfo(w) {
    if (!w || !(w.id === 'daily-doc-polish' || w.id === 'project-daily-doc-polish' ||
        (w.mode === 'chat' && w.category === 'daily'))) return null;
    const replacement = w.scope === 'user' && w.overrides === true;
    const origin = w.scope === 'builtin' ? '内置模板' : w.scope === 'project' ? '项目模板'
        : w.scope === 'user' ? (replacement ? '个人模板（覆盖内置）' : '个人模板') : '来源未记录';
    const count = Array.isArray(w.steps) ? w.steps.length : 0;
    const label = count ? origin + ' · ' + count + ' 步' : origin;
    const note = replacement ? '更新内置模板不会覆盖你的个人版本。'
        : w.scope === 'project' ? '此模板来自所选项目。' : '';
    const fields = Array.isArray(w.inputs) ? w.inputs.filter(Boolean) : [];
    const required = fields.filter(f => f.required).map(f => f.label || f.name || '未命名字段');
    const optional = fields.length - required.length;
    const inputs = required.length ? '必填：' + required.join('、') + (optional ? ' · 可选 ' + optional + ' 项' : '')
        : optional ? '全部可选 · ' + optional + ' 项' : '';
    return {
        label, note, inputs,
        history(n) {
            if (!n) return '步数未记录 · 来源未记录';
            const comparison = count && count !== n ? '，所选模板 ' + count + ' 步' : '';
            return '记录 ' + n + ' 步' + comparison + ' · 来源未记录';
        },
    };
}

/** Filter visible catalog metadata only; never search prompts, commands or execution data. */
export function filterWorkflowCatalog(list, { query = '', source = 'all', filters = [], pinned = [] } = {}) {
    const catalog = Array.isArray(list) ? list : [];
    const words = searchableText(query).trim().split(/\s+/).filter(Boolean);
    const selected = new Set(filters);
    const stars = new Set(pinned);
    const selectedSource = SOURCES.includes(source) ? source : 'all';
    const counts = { all: 0, builtin: 0, user: 0, project: 0 };
    const items = [];
    for (const workflow of catalog) {
        if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow))
            continue;
        const steps = Array.isArray(workflow.steps) ? workflow.steps : [];
        if (selected.has('pinned') && !stars.has(workflow.id)) continue;
        if (selected.has('approval') && !steps.some(step => step?.kind === 'approval')) continue;
        if (selected.has('branch') && !steps.some(step => step?.kind === 'route')) continue;
        if (selected.has('withoutCommand') && steps.some(step => step?.kind === 'command')) continue;
        if (selected.has('withInput') && !workflow.inputs?.length) continue;
        if (words.length) {
            // Only fields already visible on a card, never executable or user-supplied bodies.
            const text = [workflow.name, workflow.description, ...steps.map(step => step?.title)].map(searchableText);
            if (!words.every(word => text.some(value => value.includes(word)))) continue;
        }
        const origin = workflowSource(workflow);
        counts.all++;
        counts[origin]++;
        if (selectedSource === 'all' || origin === selectedSource)
            items.push(workflow);
    }
    return { items, total: catalog.length, matched: items.length, counts };
}

export const WF_PINS_KEY = 'solo.wfPins';

const pinsLimit = 50;
function pinStorage() {
    try { return globalThis.localStorage; }
    catch { return null; }
}
function readPins(storage) {
    if (!storage?.getItem) throw new Error('无法读取收藏');
    const raw = storage.getItem(WF_PINS_KEY);
    if (raw == null) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr) || arr.some(x => typeof x !== 'string')) throw new Error('收藏记录格式异常');
    return [...new Set(arr.map(x => x.trim()).filter(Boolean))];
}
export function loadPinnedWorkflows(storage = pinStorage()) {
    try { return readPins(storage); }
    catch { return []; }
}

export function savePinnedWorkflows(ids, storage = pinStorage()) {
    if (!Array.isArray(ids)) return loadPinnedWorkflows(storage);
    const clean = [...new Set(ids.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()))];
    if (clean.length > pinsLimit) return loadPinnedWorkflows(storage);
    try { storage.setItem(WF_PINS_KEY, JSON.stringify(clean)); }
    catch { return loadPinnedWorkflows(storage); }
    return clean;
}

export function togglePinnedWorkflow(id, storage = pinStorage(), { expected, replace } = {}) {
    const key = typeof id === 'string' ? id.trim() : '';
    let cur;
    try { cur = readPins(storage); }
    catch { return { error: '无法读取收藏，原有记录未改动。' }; }
    const exists = cur.includes(key);
    if (!key) return { pinned: false, ids: cur };
    if (expected && JSON.stringify(cur) !== JSON.stringify(expected))
        return { error: '收藏已变化，请重新核对。', ids: cur };
    if (!exists && cur.length > pinsLimit) return { error: '现有收藏超过 50 项，请先取消部分收藏。' };
    if (!exists && cur.length >= pinsLimit && !(replace && expected))
        return { limit: true, ids: cur };
    const next = exists ? cur.filter(x => x !== key) : [key, ...cur.slice(0, pinsLimit - 1)];
    try { storage.setItem(WF_PINS_KEY, JSON.stringify(next)); }
    catch { return { error: '无法保存收藏，请检查应用存储空间。' }; }
    return { pinned: !exists, ids: next };
}

export function sortWorkflowsWithPins(list, pinnedIds = []) {
    const catalog = Array.isArray(list) ? list : [];
    const order = new Map((Array.isArray(pinnedIds) ? pinnedIds : []).map((id, idx) => [id, idx]));
    if (!order.size)
        return [...catalog];
    return [...catalog].sort((a, b) => {
        const pa = order.has(a?.id) ? order.get(a.id) : Number.MAX_SAFE_INTEGER;
        const pb = order.has(b?.id) ? order.get(b.id) : Number.MAX_SAFE_INTEGER;
        return pa - pb;
    });
}
