// @ts-check
/**
 * @typedef {{label:string, to?:string}} Route
 * @typedef {{id:string, kind?:string, next?:string, routes?:Route[]}} WorkflowNode
 * @typedef {{steps:WorkflowNode[]}} Workflow
 * @typedef {{from:number, to:number, label?:string}} WorkflowEdge
 * @typedef {{index:number, visit:number, stop:boolean, choice?:number, choiceAt?:number, next?:number}} Visit
 */

/**
 * The runner uses steps.length for completion. An unknown ID falls through
 * to the next step, just as a missing destination does. Prefer the first
 * occurrence for older templates with duplicate IDs.
 * @param {WorkflowNode[]} steps
 */
export function destinationResolver(steps) {
    /** @type {Map<string,number>} */
    const indices = new Map();
    steps.forEach(({ id }, i) => { if (!indices.has(id)) indices.set(id, i); });
    /** @param {string|undefined} target @param {number} from */
    return (target, from) => target === 'end' ? steps.length
        : !target || target === 'next' ? from + 1 : indices.get(target) ?? from + 1;
}

/** The graph and stored edges use -1 for completion.
 * @param {Workflow} workflow @returns {WorkflowEdge[]} */
export function workflowEdges({ steps }) {
    const resolve = destinationResolver(steps);
    /** @param {string|undefined} target @param {number} from */
    const at = (target, from) => {
        const next = resolve(target, from);
        return next === steps.length ? -1 : next;
    };
    /** @type {WorkflowEdge[]} */
    const edges = [];
    steps.forEach((step, from) => {
        if (step.kind === 'route') {
            for (const route of step.routes ?? [])
                edges.push({ from, to: at(route.to, from), label: route.label });
        } else edges.push({ from, to: at(step.next, from) });
    });
    return edges;
}

/**
 * A local preview only. Each manual decision applies to one visit, not to
 * the node forever. A deterministic cycle is reported as soon as it repeats.
 * No command, prompt, input, route condition or attachment is consulted.
 * @param {Workflow} workflow
 * @param {readonly number[]} [decisions]
 * @param {readonly number[]} [pauseBefore]
 */
export function previewRoute({ steps }, decisions = [], pauseBefore = []) {
    const resolve = destinationResolver(steps);
    const stops = new Set(pauseBefore.filter(n => Number.isSafeInteger(n) && n >= 0 && n < steps.length));
    /** @type {Visit[]} */
    const path = [];
    /** @type {Map<number,number>} */
    const visits = new Map();
    const automatic = new Set();
    let cursor = 0, choices = 0, reviews = 0, approvals = 0;
    /** @param {'choice'|'cycle'|'limit'|'incomplete'|'end'} state */
    const result = state => ({
        state, path, cursor, choices, reviews, approvals, distinct: visits.size,
        unvisitedStops: [...stops].filter(i => !visits.has(i)),
    });
    if (!steps.length) return result('incomplete');
    while (cursor < steps.length) {
        if (automatic.has(cursor)) return result('cycle');
        if (path.length >= 256) return result('limit');
        const step = steps[cursor];
        const visit = (visits.get(cursor) ?? 0) + 1;
        visits.set(cursor, visit);
        /** @type {Visit} */
        const item = { index: cursor, visit, stop: stops.has(cursor) };
        path.push(item);
        if (item.stop) reviews++;
        if (step.kind === 'approval') approvals++;
        if (step.kind === 'route') {
            if (!step.routes?.length) return result('incomplete');
            const choice = decisions[choices];
            if (!Number.isSafeInteger(choice) || choice < 0 || choice >= step.routes.length) return result('choice');
            item.choice = choice;
            item.choiceAt = choices++;
            cursor = resolve(step.routes[choice].to, cursor);
            automatic.clear();
        } else {
            automatic.add(cursor);
            cursor = resolve(step.next, cursor);
        }
        item.next = cursor < steps.length ? cursor : -1;
    }
    return result('end');
}
