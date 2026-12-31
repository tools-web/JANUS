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
