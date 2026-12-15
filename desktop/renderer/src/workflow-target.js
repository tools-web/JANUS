// @ts-check
/**
 * @typedef {{id: string, started?: number, index?: number, phase?: string, result?: string, active?: boolean,
 *   revision?: number, scheduled?:boolean, managedEnvironment?:boolean,
 *   steps?: {visits?: number, status?:string, next?:string, kind?:string}[], pauseNext?: boolean}} Workflow
 * @typedef {{sid: string, state: {workflow?: Workflow | null}}} WorkflowView
 * @typedef {{id:string, name?:string, scope?:string, inputs?:unknown[], steps:unknown[], fcsScenario?:unknown}} Definition
 */
/** Compare the exact template shown in the dialog with the one loaded at dispatch.
 * Never store this transient string in the session, logs or workflow history.
 * @param {Definition} template */
export function workflowDefinition(template) {
    return JSON.stringify([template.id, template.scope, template.name, template.inputs, template.steps]);
}

/** @param {Definition} template */
export function supportsCheckpoints(template) {
    // External environment lifetimes are managed separately.
    return !!template.steps.length && !template.fcsScenario && !managedId(template.id);
}
/** @param {string} id */
function managedId(id) { return id === 'race' || id.startsWith('sentinel-'); }
/** A one-off pause needs another reachable step. Keep the dock, card and
 * main process in sync even for a graph whose last node links backwards.
 * @param {Workflow | null | undefined} run */
export function canPauseAfterStep(run) {
    if (!run?.active || run.phase !== 'running' || run.result || run.scheduled || run.managedEnvironment ||
        !run.id || managedId(run.id)) return false;
    const index = run.index ?? -1;
    const current = run.steps?.[index];
    if (!current || (current.status !== 'running' && current.status !== 'waiting') || current.next === 'end') return false;
    return index < (run.steps?.length ?? 0) - 1 || current.kind === 'route' || !!(current.next && current.next !== 'next');
}

/** @param {Definition} template @param {unknown} value */
export function checkpointPlan(template, value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > template.steps.length || (value.length && !supportsCheckpoints(template)))
        throw new Error('此工作流的暂停设置无效，请重新打开运行窗口');
    /** @type {Set<number>} */
    const indexes = new Set();
    for (const i of value) {
        if (!Number.isSafeInteger(i) || i < 0 || i >= template.steps.length || indexes.has(i))
            throw new Error('暂停步骤已变化，请重新选择');
        indexes.add(i);
    }
    return [...indexes].sort((a, b) => a - b);
}
/**
 * Identity used while a workflow confirmation is open. A freshly pushed state
 * object can be different without changing the run, step or decision.
 * @param {WorkflowView | null | undefined} view
 */
export function workflowTarget(view) {
    const wf = view?.state.workflow;
    if (!view || !wf?.id) return null;
    const visit = wf.steps?.[wf.index ?? 0]?.visits;
    return { sid: view.sid, key: JSON.stringify([view.sid, wf.id, wf.started, wf.index, wf.phase, wf.result,
        !!wf.active, wf.revision ?? 0, visit ?? 0, !!wf.pauseNext]) };
}
