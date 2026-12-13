// Selection is independent of the visible tab, search results and current scroll position.
export function createSelection(plan, preset = 'missing') {
    const missing = preset === 'missing';
    const all = preset === 'all';
    return {
        tools: new Set(plan.items.filter(item => item.autoInstallable &&
            (all || (!item.found && (missing || (preset === 'core' && item.tier === 'core'))))).map(t => t.id)),
        builtin: new Set(plan.builtinMcps.filter(m => all || (missing && !m.enabled)).map(m => m.name)),
        external: new Set(plan.externalMcps.filter(m => all || (missing && !m.added)).map(m => m.name)),
        skills: Boolean(plan.skills?.total && (all || (missing && plan.skills.disabledCount))),
    };
}

export function installRequest(plan, selected, installRoot) {
    const tools = plan.items.filter(t => t.autoInstallable && selected.tools.has(t.id));
    return {
        domain: plan.domain, installRoot: installRoot.trim(),
        toolIds: tools.map(t => t.id),
        reinstallIds: tools.filter(t => t.found).map(t => t.id),
        enableMcps: [...selected.builtin],
        enableExternalMcps: [...selected.external],
        enableSkills: selected.skills ? plan.skills.names : [],
    };
}

export function matchesTool(item, query, filter, selected) {
    if (filter === 'missing' && item.found) return false;
    if (filter === 'ready' && !item.found) return false;
    if (filter === 'selected' && !selected.tools.has(item.id)) return false;
    const haystack = [item.label, item.id, item.cmd, item.path].join(' ').toLowerCase();
    return query.trim().toLowerCase().split(/\s+/).every(word => haystack.includes(word));
}

export function queueItems(plan, request) {
    const items = new Map();
    const add = (id, label, detail, downloadUrl) =>
        items.set(id, { id, label, detail, downloadUrl, status: 'pending' });
    for (const id of request.toolIds) {
        const item = plan.items.find(t => t.id === id);
        add(id, item.label, item.strategy === 'winget' ? '由 WinGet 管理安装位置' : item.cmd, item.downloadUrl);
    }
    if (request.enableMcps.length) add('__mcp__', '内置 MCP', request.enableMcps.join('、'));
    if (request.enableExternalMcps.length) add('__ext_mcp__', '外置 MCP', request.enableExternalMcps.join('、'));
    if (request.enableSkills.length) add('__skills__', '模块技能', request.enableSkills.length + ' 项');
    return items;
}

export function progressUpdate(previous, event) {
    const item = { ...previous, id: event.itemId,
        label: previous?.label || event.itemLabel || event.itemId,
        status: event.itemStatus || previous?.status || 'running' };
    if (event.downloadUrl) item.downloadUrl = event.downloadUrl;
    if (item.status === 'downloading') {
        // itemPercent includes extraction and installation. Only byte counts describe this transfer.
        const mb = bytes => (bytes / 1048576).toFixed(1) + ' MB';
        const got = Math.max(0, Number(event.downloadedBytes) || 0);
        const total = Number(event.totalBytes);
        item.detail = total > 0 ? mb(got) + ' / ' + mb(total) : '已下载 ' + mb(got);
        item.transfer = total > 0 ? Math.min(100, Math.floor(100 * got / total)) : null;
    } else {
        item.detail = event.error || event.path || (previous?.status === 'downloading' ? '' : item.detail);
        item.transfer = null;
    }
    return item;
}

export function finishQueue(items, result) {
    for (const { id, path } of result.installed || []) {
        const row = items.get(id);
        if (row) Object.assign(row, { status: 'done', detail: path });
    }
    for (const failure of result.failed || []) {
        const row = items.get(failure.id) || {};
        if (row.linked) continue;
        // A native picker opened while the job was running may still hold this row.
        items.set(failure.id, Object.assign(row, failure, { status: 'error', detail: failure.error }));
    }
    for (const item of items.values()) {
        if (!['done', 'error', 'cancelled'].includes(item.status))
            Object.assign(item, { status: result.cancelled ? 'cancelled' : 'skipped', detail: '' });
    }
}
