// @ts-check
/**
 * @typedef {{id: string, started?: number, index?: number, phase?: string, result?: string, active?: boolean}} Workflow
 * @typedef {{sid: string, state: {workflow?: Workflow | null}}} WorkflowView
 */
/**
 * Identity used while a workflow confirmation is open. A freshly pushed state
 * object can be different without changing the run, step or decision.
 * @param {WorkflowView | null | undefined} view
 */
export function workflowTarget(view) {
    const wf = view?.state.workflow;
    if (!view || !wf?.id) return null;
    return { sid: view.sid, key: JSON.stringify([view.sid, wf.id, wf.started, wf.index, wf.phase, wf.result, !!wf.active]) };
}
