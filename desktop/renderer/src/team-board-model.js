/** @typedef {{id:string, title:string, role?:string, owner?:string, status:string, description?:string,
 * files?:string[], deliverables?:string[], blockedBy?:string[], unmetDeps?:string[], resultSummary?:string}} BoardTask */
/** @typedef {{id:string, owner:string, file:string, running:boolean}} Delay */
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
    function columns(filter, query, wave = -1) {
        const subset = wave >= 0 ? new Set(dag.waves[wave]?.taskIds) : filters.find(f => f.id === filter)?.items;
        const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
        /** @type {BoardTask[][]} */
        const cols = [[], [], [], []];
        for (const id of order) {
            const t = byId.get(id);
            if (!t || (subset && !subset.has(id))) continue;
            if (terms.length) {
                if (!search.has(id)) search.set(id, [id, t.title, t.description, t.role, t.owner, t.resultSummary,
                    members.get(t.owner || t.role || ''), t.files, t.deliverables, t.blockedBy].join(' ').toLowerCase());
                if (terms.some(key => !search.get(id).includes(key))) continue;
            }
            const index = t.status === 'pending' ? 0 : t.status === 'in_progress' ? 1 : t.status === 'review' ? 2 : 3;
            cols[index].push(t);
        }
        return cols;
    }
    return { byId, members, eligible, delays, critical, filters, columns };
}
