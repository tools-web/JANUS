export function addChildToIndex(index, item) {
    if (item.kind !== 'tool' || !item.parentId || !item.id)
        return;
    let children = index.get(item.parentId);
    if (!children) {
        children = new Map();
        index.set(item.parentId, children);
    }
    children.set(item.id, item);
}

export function indexChildrenByParent(items) {
    const index = new Map();
    for (const item of items)
        addChildToIndex(index, item);
    return index;
}
