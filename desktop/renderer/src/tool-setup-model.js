// Selection is independent of the visible tab, search results and current scroll position.
export function createSelection(plan, preset = 'missing') {
    const missing = preset === 'missing';
    const all = preset === 'all';
    return {
        tools: new Set(plan.items.filter(item => item.autoInstallable &&
            (all || (!item.found && (missing || (preset === 'core' && item.tier === 'core'))))).map(t => t.id)),
        builtin: new Set(plan.builtinMcps.filter(m => all || (missing && !m.enabled)).map(m => m.name)),
        external: new Set(plan.externalMcps.filter(m => (all || missing) && !m.added).map(m => m.name)),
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
        enableExternalMcps: plan.externalMcps.filter(m => !m.added && selected.external.has(m.name)).map(m => m.name),
        enableSkills: selected.skills ? plan.skills.names : [],
    };
}

export function isSelected(entry, selected) {
    return entry.kind === 'skills' ? selected.skills : selected[entry.kind].has(entry.id);
}

export function selectEntry(entry, selected, value) {
    if (!entry.selectable) return;
    if (entry.kind === 'skills') selected.skills = value;
    else if (value) selected[entry.kind].add(entry.id);
    else selected[entry.kind].delete(entry.id);
}

const normalize = value => value.normalize('NFKC').toLowerCase().replaceAll('\\', '/');
const sources = { config: '配置路径', path: 'PATH', env: '环境变量', auto: '自动识别' };

// Build a search index only when the plan changes. A name can belong to both
// an MCP service and a tool, so the selection identity includes its kind.
export function setupCatalog(plan) {
    const entries = [];
    function add(kind, item, id, title, ready, status, detail, terms, selectable = true) {
        const index = normalize([id, title, status, detail, ...terms].join(' '));
        entries.push({ kind, item, id, title, ready, status, detail, selectable,
            index: index + ' ' + index.replace(/[\s_-]+/g, '') });
    }
    for (const item of plan.items) {
        const status = item.stale && !item.found ? '路径失效' : item.found ? (sources[item.source] || '已就绪')
            : item.path ? '路径失效' : !item.autoInstallable ? '需手动添加' : item.tier === 'core' ? '推荐' : '未识别';
        const detail = item.path || [item.strategy === 'winget' && 'WinGet', item.sizeHint,
            item.manualReason || item.hint || item.installHint || item.cmd].filter(Boolean).join(' · ');
        add('tools', item, item.id, item.label, item.found, status, detail,
            [item.cmd, item.cmd && item.cmd + '.exe', item.id === 'sevenzip' ? '7zz 7zz.exe 7zip' : '', item.strategy, item.domain], item.autoInstallable);
    }
    for (const [kind, label, items, field] of [['builtin', '内置 MCP', plan.builtinMcps, 'enabled'],
        ['external', '外置 MCP', plan.externalMcps, 'added']]) {
        for (const item of items) add(kind, item, item.name, label + ' · ' + item.label, item[field],
            item[field] ? '已配置' : '未配置', item.desc, [], kind !== 'external' || !item.added);
    }
    if (plan.skills?.total) {
        const { total, names, disabledCount } = plan.skills;
        add('skills', plan.skills, 'skills', '模块技能 · ' + total + ' 项', !disabledCount,
            disabledCount ? '待启用 ' + disabledCount : '已启用', '启用此模块的全部配套技能', names);
    }
    return entries;
}

export function visibleEntries(entries, page, { query, filter }, selected) {
    const words = normalize(query).trim().split(/\s+/);
    return entries.filter(entry => {
        if ((entry.kind === 'tools') !== (page === 'tools')) return false;
        if (filter === 'missing' && entry.ready) return false;
        if (filter === 'ready' && !entry.ready) return false;
        if (filter === 'configured' && entry.item.source !== 'config') return false;
        if (filter === 'manual' && (entry.ready || entry.selectable)) return false;
        if (filter === 'selected' && !isSelected(entry, selected)) return false;
        return words.every(word => entry.index.includes(word));
    });
}

// Keep a deliberate reinstall selection, but don't upgrade a missing item
// into a reinstall if a rescan discovers it. Expired entries also drop out.
export function reconcileSelection(plan, previous, entries, selected) {
    const next = createSelection(plan, 'none');
    const ready = new Set(previous.filter(entry => entry.ready).map(entry => entry.kind + ':' + entry.id));
    for (const entry of entries) {
        if (isSelected(entry, selected) && (!entry.ready || ready.has(entry.kind + ':' + entry.id)))
            selectEntry(entry, next, true);
    }
    return next;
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
