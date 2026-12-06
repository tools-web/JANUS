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
export function filterWorkflowCatalog(list, { query = '', source = 'all' } = {}) {
    const catalog = Array.isArray(list) ? list : [];
    const needle = searchableText(query).trim();
    const selectedSource = SOURCES.includes(source) ? source : 'all';
    const counts = { all: 0, builtin: 0, user: 0, project: 0 };
    const items = [];
    for (const workflow of catalog) {
        if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow))
            continue;
        const matches = !needle || [workflow.name, workflow.description,
            ...(Array.isArray(workflow.steps) ? workflow.steps.map(step => step?.title) : []),
        ].some(value => searchableText(value).includes(needle));
        if (!matches)
            continue;
        const origin = workflowSource(workflow);
        counts.all++;
        counts[origin]++;
        if (selectedSource === 'all' || origin === selectedSource)
            items.push(workflow);
    }
    return { items, total: catalog.length, matched: items.length, counts };
}

export const WF_PINS_KEY = 'solo.wfPins';

export function loadPinnedWorkflows(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    try {
        const raw = storage?.getItem?.(WF_PINS_KEY);
        if (!raw)
            return [];
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr))
            return [];
        return [...new Set(arr.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()))];
    }
    catch {
        return [];
    }
}

export function savePinnedWorkflows(ids, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    const clean = [...new Set((Array.isArray(ids) ? ids : []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()))].slice(0, 50);
    try {
        storage?.setItem?.(WF_PINS_KEY, JSON.stringify(clean));
    }
    catch { }
    return clean;
}

export function togglePinnedWorkflow(id, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    const key = typeof id === 'string' ? id.trim() : '';
    const cur = loadPinnedWorkflows(storage);
    if (!key)
        return { pinned: false, ids: cur };
    const exists = cur.includes(key);
    const next = exists ? cur.filter(x => x !== key) : [key, ...cur];
    const saved = savePinnedWorkflows(next, storage);
    return { pinned: !exists, ids: saved };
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
