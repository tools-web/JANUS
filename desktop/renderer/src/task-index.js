// Share live item references between transcript, task panel and header.
function indexItem(view, item) {
    const { byId, taskItems, childrenByParent } = view;
    byId.set(item.id, item);
    if (item.kind !== 'tool') return;
    if (item.name === 'Task') taskItems.set(item.id, item);
    if (!item.parentId || !item.id) return;
    let children = childrenByParent.get(item.parentId);
    if (!children) childrenByParent.set(item.parentId, children = new Map());
    children.set(item.id, item);
}

export function indexConversation(items) {
    const view = { items, byId: new Map(), taskItems: new Map(), childrenByParent: new Map() };
    for (const item of items) indexItem(view, item);
    return view;
}

export function updateViewItem(view, patch, current = view.byId.get(patch.id)) {
    if (!current) {
        view.items.push(patch);
        indexItem(view, patch);
        return;
    }
    const { parentId, kind, name } = current;
    Object.assign(current, patch);
    if (parentId === current.parentId && kind === current.kind && name === current.name) return;
    if (kind === 'tool' && name === 'Task' && (current.kind !== kind || current.name !== name)) view.taskItems.delete(current.id);
    const children = view.childrenByParent.get(parentId);
    if (children && (parentId !== current.parentId || current.kind !== 'tool')) {
        children.delete(current.id);
        if (!children.size) view.childrenByParent.delete(parentId);
    }
    indexItem(view, current);
}

// The report may quote a sibling. Explicit identity and resume metadata always win.
export function taskAgentId(item) {
    return item.agentId || item.input?.resume || String(item.output ?? '').match(/\bagent_id:\s*([a-z0-9_-]+)/i)?.[1] || '';
}

export function fallbackFromTaskItem(it) {
    if (!it || typeof it !== 'object') return null;
    const inp = it.input ?? {};
    return {
        agentId: taskAgentId(it) || undefined,
        callId: it.id,
        agentType: String(inp.subagent_type || 'explore'),
        description: String(inp.description || it.label || '子 Agent'),
        prompt: String(inp.prompt ?? ''),
        output: String(it.output ?? ''),
        status: it.subStatus || (it.status === 'error' ? 'failed' : it.status || 'done'),
        background: inp.run_in_background === true,
        interactiveRefine: Boolean(it.interactiveRefine || inp.interactive_refine),
        userTurns: Number(it.userTurns ?? 0),
        pendingSync: Boolean(it.pendingSync),
        ts: it.ts ?? Date.now(),
    };
}
