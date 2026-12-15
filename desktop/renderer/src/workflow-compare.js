import { sameHistoryProject } from './workflow-history.js';

function inventory(steps) {
    const ids = new Map();
    for (const step of steps) {
        if (step.matchable) ids.set(step.id, (ids.get(step.id) ?? 0) + 1);
    }
    return ids;
}

/** Receives two rows from workflowHistory. IDs are local to the selected workflow. */
export function compareWorkflowRuns(base, target) {
    const left = inventory(base.steps), right = inventory(target.steps);
    const ambiguous = step => !step.matchable || left.get(step.id) > 1 || right.get(step.id) > 1;
    const offsets = new Map();
    base.steps.forEach((step, index) => { if (step.matchable) offsets.set(step.id, index); });
    const rows = [];
    // Show in target order, then old-only entries. Never pair duplicate, clipped or missing IDs.
    for (const [index, step] of target.steps.entries()) {
        const prior = offsets.get(step.id);
        const unknown = ambiguous(step);
        if (unknown || prior === undefined) {
            rows.push({ id: step.id, after: step, to: index, kind: unknown ? 'ambiguous' : 'target' });
            continue;
        }
        const before = base.steps[prior];
        const status = before.status !== step.status && before.status !== 'unknown' && step.status !== 'unknown';
        const visits = before.visitsKnown && step.visitsKnown && before.visits !== step.visits;
        const position = index !== prior;
        const incomplete = !before.visitsKnown || !step.visitsKnown || before.status === 'unknown' || step.status === 'unknown';
        const kind = status || visits || position ? 'changed' : incomplete ? 'incomplete' : 'same';
        rows.push({ id: step.id, before, after: step, from: prior, to: index, kind, status, visits, position, incomplete });
    }
    for (const [index, step] of base.steps.entries()) {
        const unknown = ambiguous(step);
        if (!unknown && right.has(step.id)) continue;
        rows.push({ id: step.id, before: step, from: index, kind: unknown ? 'ambiguous' : 'base' });
    }
    const projects = !base.project || !target.project ? 'unknown' :
        sameHistoryProject(base.project, target.project) ? 'same' : 'different';
    const template = !base.definitionHash || !target.definitionHash ? 'unknown' :
        base.definitionHash === target.definitionHash ? 'same' : 'different';
    const sameRun = !!base.sessionId && base.sessionId === target.sessionId && !!base.runStartedAt &&
        base.runStartedAt === target.runStartedAt && template !== 'different';
    const changed = rows.filter(row => row.kind === 'changed').length;
    const unmatched = rows.filter(row => row.kind === 'base' || row.kind === 'target').length;
    const uncertain = rows.filter(row => row.kind === 'ambiguous' || row.kind === 'incomplete').length;
    return { rows, projects, template, sameRun, changed, unmatched, uncertain,
        truncated: base.truncated || target.truncated };
}

export function elapsedLabel(row) {
    if (Number.isSafeInteger(row.durationMs) && row.durationMs >= 0) {
        const ms = row.durationMs;
        if (ms < 1000) return ms + ' 毫秒';
        if (ms < 60000) return Math.floor(ms / 100) / 10 + ' 秒';
        return Math.floor(ms / 60000) + ' 分 ' + Math.floor(ms / 1000) % 60 + ' 秒';
    }
    if (row.minutes === 0) return '不足 0.1 分钟';
    return row.minutes == null ? '未知' : '约 ' + row.minutes + ' 分钟';
}
