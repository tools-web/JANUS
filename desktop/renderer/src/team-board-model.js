/** @typedef {{id:string, title:string, role?:string, owner?:string, status:string, description?:string,
 * files?:string[], deliverables?:string[], blockedBy?:string[], unmetDeps?:string[], resultSummary?:string}} BoardTask */
/** @typedef {{id:string, owner:string, file:string, running:boolean}} Delay */
const stages = new Map([
    ['review', ['待复核', 'purple']], ['completed', ['已完成', 'ok']], ['failed', ['失败', 'err']],
    ['blocked', ['受阻', 'err']], ['pending', ['等依赖', '']], ['in_progress', ['执行中', 'info']],
]);

/** @param {BoardTask} task */
export const hasReceipt = task => stages.has(task.status) && !['pending', 'in_progress'].includes(task.status);

/** @param {{tasks:BoardTask[], readyTaskIds:string[], members:{id:string,name:string}[],
 * dispatch?:{safeBatchIds:string[],sequentialIds:string[],deferred:Delay[]},
 * dag:{waves:{taskIds:string[]}[],criticalPathIds:string[],criticalPathDepth:number}}} team
 * @param {boolean} local */
export function boardIndex(team, local) {
    const { tasks, dispatch, dag } = team;
    const byId = new Map(tasks.map(t => [t.id, t]));
    const members = new Map(team.members.map(m => [m.id, m.name]));
    const eligible = new Set((local ? dispatch?.sequentialIds : dispatch?.safeBatchIds) ?? team.readyTaskIds);
    const delays = new Map(dispatch?.deferred.filter(d => !local || d.running).map(d => [d.id, d]));
    const critical = new Set(dag.criticalPathDepth > 1 ? dag.criticalPathIds : []);
    const waiting = new Set(), attention = new Set();
    for (const t of tasks) {
        if (t.status === 'pending' && t.unmetDeps?.length) waiting.add(t.id);
        if (['failed', 'blocked', 'review'].includes(t.status) || t.unmetDeps?.some(id => !byId.has(id)))
            attention.add(t.id);
    }
    const filters = [
        { id: 'all', label: '全部', items: byId }, { id: 'batch', label: local ? '可顺序执行' : '可派发', items: eligible },
        { id: 'delayed', label: '等文件', items: delays }, { id: 'deps', label: '等依赖', items: waiting },
        { id: 'critical', label: '关键路径', items: critical }, { id: 'attention', label: '待处理', items: attention },
    ];
    const order = new Set([...eligible, ...delays.keys(), ...byId.keys()]);
    const search = new Map();
    /** @param {string} filter @param {string} query @param {number} [wave] */
    function* matching(filter, query, wave = -1) {
        const subset = wave >= 0 ? new Set(dag.waves[wave]?.taskIds) : filters.find(f => f.id === filter)?.items;
        const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
        for (const id of order) {
            const t = byId.get(id);
            if (!t || (subset && !subset.has(id))) continue;
            if (terms.length) {
                if (!search.has(id)) search.set(id, [id, t.title, t.description, t.role, t.owner, t.resultSummary,
                    members.get(t.owner || t.role || ''), t.files, t.deliverables, t.blockedBy].join(' ').toLowerCase());
                if (terms.some(key => !search.get(id).includes(key))) continue;
            }
            yield t;
        }
    }
    /** @param {string} filter @param {string} query @param {number} [wave] */
    function columns(filter, query, wave = -1) {
        /** @type {BoardTask[][]} */
        const cols = [[], [], [], []];
        for (const t of matching(filter, query, wave)) {
            const index = t.status === 'pending' ? 0 : t.status === 'in_progress' ? 1 : t.status === 'review' ? 2 : 3;
            cols[index].push(t);
        }
        return cols;
    }
    /** @param {BoardTask} t */
    function status(t) {
        if (delays.has(t.id)) return ['等文件', 'warn'];
        if (eligible.has(t.id)) return ['可执行', 'ok'];
        if (t.status === 'pending' && t.unmetDeps?.some(id => !byId.has(id))) return ['缺少依赖', 'err'];
        return stages.get(t.status) || [t.status, ''];
    }

    // Build reverse edges once, only when a pane actually follows a dependency.
    /** @type {Map<string, BoardTask[]> | undefined} */
    let links;
    /** @param {BoardTask} t */
    function children(t) {
        if (!links) {
            links = new Map();
            for (const task of tasks) for (const id of task.blockedBy || []) {
                const group = links.get(id);
                if (group) group.push(task);
                else links.set(id, [task]);
            }
        }
        return links.get(t.id) || [];
    }
    /** @param {BoardTask} from @param {BoardTask} to */
    const unlocks = (from, to) => to.status === 'pending' && to.unmetDeps?.length === 1 && to.unmetDeps[0] === from.id;
    return { byId, members, eligible, delays, critical, filters, columns, matching, status, children, unlocks };
}
