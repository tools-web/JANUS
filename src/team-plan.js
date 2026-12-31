// One short-lived index for the board. Tasks are mutable, so no cross-edit cache.
export const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

export function analyzeTasks(tasks) {
    const nodes = new Map();
    for (const task of tasks)
        nodes.set(task.id, { task, children: [], unmet: [], degree: 0, wave: -1, depth: 0, remaining: 0 });
    const waves = [], edges = [], ready = [], fileConflicts = [];
    let frontier = [];
    for (const node of nodes.values()) {
        const { task } = node;
        for (const id of task.blockedBy || []) {
            const parent = nodes.get(id);
            const satisfied = parent?.task.status === 'completed';
            if (!satisfied) node.unmet.push(id);
            if (!parent) continue; // Forward references block dispatch without inventing graph nodes.
            parent.children.push(node);
            node.degree++;
            edges.push({ from: id, to: task.id, satisfied });
        }
        if (!node.degree) frontier.push(node);
        if (task.status === 'pending' && !node.unmet.length) ready.push(task);
    }
    while (frontier.length) {
        const wave = waves.length, next = [], taskIds = [];
        const files = new Map();
        for (const node of frontier) {
            const { task } = node;
            node.wave = wave;
            taskIds.push(task.id);
            for (const child of node.children)
                if (--child.degree === 0) next.push(child);
            if (task.status === 'completed' || !task.files?.length) continue;
            for (const file of task.files) {
                const key = file.toLowerCase();
                const first = files.get(key);
                if (!first) files.set(key, { wave, file, taskIds: [task.id] });
                else {
                    if (first.taskIds.length === 1) fileConflicts.push(first);
                    first.taskIds.push(task.id);
                }
            }
        }
        waves.push({ wave, taskIds });
        frontier = next;
    }
    // Reverse topological order avoids recursion, even for very deep chains.
    for (let i = waves.length - 1; i >= 0; i--) {
        for (const id of waves[i].taskIds) {
            const node = nodes.get(id);
            for (const child of node.children) {
                node.depth = Math.max(node.depth, 1 + child.depth);
                if (child.task.status !== 'completed')
                    node.remaining = Math.max(node.remaining, 1 + child.remaining);
            }
        }
    }
    const criticalPathIds = [], unresolvedIds = [];
    for (const node of nodes.values()) {
        if (node.wave < 0) unresolvedIds.push(node.task.id);
        else if (node.wave + node.depth + 1 === waves.length) criticalPathIds.push(node.task.id);
    }
    ready.sort((a, b) => (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1)
        || nodes.get(b.id).remaining - nodes.get(a.id).remaining || a.createdAt - b.createdAt);
    return { nodes, ready, dag: { waves, edges, criticalPathDepth: waves.length, criticalPathIds, fileConflicts, unresolvedIds } };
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
