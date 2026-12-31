export const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

// The topology is stable until a task or dependency changes. Keep live state on the task.
export function indexTasks(tasks) {
    const nodes = new Map();
    for (const task of tasks)
        nodes.set(task.id, { task, children: [], degree: 0, wave: -1, depth: 0 });
    const levels = [], waves = [], criticalPathIds = [], unresolvedIds = [];
    let frontier = [], edgeCount = 0;
    for (const node of nodes.values()) {
        for (const id of node.task.blockedBy) {
            const parent = nodes.get(id);
            if (!parent) continue;
            parent.children.push(node);
            node.degree++;
            edgeCount++;
        }
        if (!node.degree) frontier.push(node);
    }
    while (frontier.length) {
        const wave = waves.length, next = [], taskIds = [];
        for (const node of frontier) {
            node.wave = wave;
            taskIds.push(node.task.id);
            for (const child of node.children) if (!--child.degree) next.push(child);
        }
        levels.push(frontier);
        waves.push(Object.freeze({ wave, taskIds: Object.freeze(taskIds) }));
        frontier = next;
    }
    for (let i = levels.length - 1; i >= 0; i--)
        for (const node of levels[i])
            for (const child of node.children) node.depth = Math.max(node.depth, child.depth + 1);
    for (const node of nodes.values()) {
        if (node.wave < 0) unresolvedIds.push(node.task.id);
        else if (node.wave + node.depth + 1 === waves.length) criticalPathIds.push(node.task.id);
    }
    const structure = { waves: Object.freeze(waves), criticalPathDepth: waves.length,
        criticalPathIds: Object.freeze(criticalPathIds), unresolvedIds: Object.freeze(unresolvedIds) };
    // Only paths with two or more owners can yield a same-wave conflict.
    const shared = [];
    for (const level of levels) {
        if (level.length < 2) continue;
        const files = new Map();
        for (const { task, wave } of level) for (const file of task.files || []) {
            const key = file.toLowerCase();
            let group = files.get(key);
            if (!group) files.set(key, group = { wave, owners: [] });
            group.owners.push({ task, file });
            if (group.owners.length === 2) shared.push(group);
        }
    }
    return { nodes, shared, structure, edgeCount };
}

// Only direct successors can become ready on a completion. Unknown IDs still block.
export function readyTasks({ nodes }, candidates = nodes.values()) {
    const ready = [];
    for (const node of candidates) {
        const task = node.task;
        if (task.status === 'pending' && task.blockedBy.every(id => nodes.get(id)?.task.status === 'completed'))
            ready.push(node);
    }
    ready.sort((a, b) => (PRIORITY_RANK[a.task.priority] ?? 1) - (PRIORITY_RANK[b.task.priority] ?? 1)
        || b.depth - a.depth || a.task.createdAt - b.task.createdAt);
    return ready.map(node => node.task);
}

export function currentDag({ nodes, shared, structure, edgeCount }, includeEdges = true) {
    const edges = [], fileConflicts = [];
    if (includeEdges) for (const { task } of nodes.values())
        for (const from of task.blockedBy) {
            const parent = nodes.get(from);
            if (parent) edges.push({ from, to: task.id, satisfied: parent.task.status === 'completed' });
        }
    for (const { wave, owners } of shared) {
        const active = owners.filter(({ task }) => task.status !== 'completed');
        if (active.length > 1)
            fileConflicts.push({ wave, file: active[0].file, taskIds: active.map(({ task }) => task.id) });
    }
    return { ...structure, ...(includeEdges ? { edges } : { edgeCount }), fileConflicts };
}

function occupiedFiles(tasks) {
    const owners = new Map();
    for (const task of tasks)
        if (task.status === 'in_progress')
            for (const file of task.files || []) owners.set(file.toLowerCase(), task.id);
    return owners;
}

function fileBlocker(task, owners) {
    for (const file of task.files || []) {
        const owner = owners.get(file.toLowerCase());
        if (owner && owner !== task.id) return { id: task.id, file, owner };
    }
}

export function runningBlocker(task, tasks) {
    if (task.files?.length) return fileBlocker(task, occupiedFiles(tasks));
}

// Topological waves describe the whole graph. A live batch can span several waves.
export function planDispatch(tasks, ready) {
    const running = occupiedFiles(tasks), reserved = new Map();
    const safeBatchIds = [], sequentialIds = [], deferred = [];
    for (const task of ready) {
        const held = fileBlocker(task, running);
        if (!held) sequentialIds.push(task.id);
        const blocker = held || fileBlocker(task, reserved);
        if (blocker) deferred.push({ ...blocker, running: !!held });
        else {
            safeBatchIds.push(task.id);
            for (const file of task.files || []) reserved.set(file.toLowerCase(), task.id);
        }
    }
    return { safeBatchIds, sequentialIds, deferred };
}
