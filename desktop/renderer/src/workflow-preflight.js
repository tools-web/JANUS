// Shared, side-effect-free startup diagnostics. No shell, filesystem, model or network access.
// Keep the same single-pass placeholder grammar as workflow.fill; user values are never rescanned.
const variables = () => /\{\{\s*([^}|]+?)\s*(?:\|([^}]*))?\}\}/g;
const compact = name => name.replace(/\s+/g, '');
const runtimeName = name => /^(?:prev|上一步|step\d+|步骤\d+|step\d+Receipt|步骤\d+回执)$/.test(compact(name));
/** Shared lookup for preview and fill. Empty text wins; only null/undefined falls back to the space-free alias. */
export function workflowInputValue(inputs, rawName) {
    const name = rawName.trim();
    for (const key of new Set([name, compact(name)])) {
        const descriptor = Object.getOwnPropertyDescriptor(inputs, key);
        if (!descriptor) continue;
        if (!Object.hasOwn(descriptor, 'value')) throw new Error(`工作流变量「${name}」不能使用访问器`);
        const value = descriptor.value;
        if (value == null) continue;
        if (typeof value !== 'string') throw new Error(`工作流变量「${name}」必须是文字`);
        return value;
    }
    return undefined;
}
// Reordering and preflight must agree on precisely which fields are interpolated.
export const workflowFields = step => {
    if (step.kind === 'command') return [[step, 'command']];
    if (step.kind === 'approval') return [[step, 'message']];
    if (step.kind === 'parallel') return [[step, 'prompt'], ...(step.branches ?? []).map((b, i) => [b, 'prompt', 'branches[' + i + '].prompt'])];
    if (step.kind === 'team') return [[step, 'goal'], [step, 'prompt'], ...(step.tasks ?? []).map((t, i) => [t, 'prompt', 'tasks[' + i + '].prompt'])];
    if (step.kind === 'ralph') return [[step, 'goal'], [step, 'checkCommand'], [step, 'criteria']];
    return [[step, 'prompt']];
};
export { variables as workflowVariables, runtimeName as workflowRuntimeName };

/** Only static startup validation. A passing report does not establish command safety or successful execution. */
export function workflowPreflight(workflow, inputs) {
    const issues = [], commands = [];
    const issue = (severity, code, message, context = {}) => issues.push({ severity, code, message, ...context });
    const validInputs = inputs !== null && typeof inputs === 'object' && !Array.isArray(inputs) &&
        (Object.getPrototypeOf(inputs) === Object.prototype || Object.getPrototypeOf(inputs) === null);
    if (!validInputs) issue('error', 'input-container', '工作流输入必须是文字字段对象');
    const values = validInputs ? inputs : Object.create(null);
    // stepVars copies input fields, so even an unused accessor must not reach it.
    for (const key of Reflect.ownKeys(values)) {
        const name = String(key);
        const descriptor = Object.getOwnPropertyDescriptor(values, key);
        if (!Object.hasOwn(descriptor, 'value')) issue('error', 'input-accessor', `输入「${name}」不能使用访问器`, { name });
        else if (descriptor.value != null && typeof descriptor.value !== 'string') issue('error', 'input-type', `输入「${name}」必须是文字`, { name });
    }
    const declarations = workflow.inputs ?? [];
    const names = new Set(declarations.map(i => i.name));
    for (const input of declarations) {
        const descriptor = Object.getOwnPropertyDescriptor(values, input.name);
        const value = descriptor?.value;
        if (descriptor && (!Object.hasOwn(descriptor, 'value') || typeof value !== 'string')) {
            issue('error', 'input-type', `「${input.label || input.name}」必须是文字`, { name: input.name });
        } else if (input.required && !value?.trim()) {
            issue('error', 'required-input', `请填写「${input.label || input.name}」`, { name: input.name });
        }
    }
    for (const [stepIndex, step] of workflow.steps.entries()) {
        const context = { stepIndex, stepId: step.id, stepTitle: step.title };
        for (const [owner, key, field = key] of workflowFields(step)) {
            const source = owner[key];
            if (typeof source !== 'string') continue;
            let dynamic = false;
            const seen = new Set();
            const text = source.replace(variables(), (_match, rawName, rawDefault) => {
                const name = rawName.trim(), short = compact(name), fallback = (rawDefault ?? '').trim();
                if (runtimeName(name)) { dynamic = true; return `（运行时：${name}）`; }
                const known = names.has(name) || names.has(short);
                // Diagnostics never read arbitrary inherited/accessor input values.
                let filled = '';
                try { filled = workflowInputValue(values, name)?.trim() ?? ''; }
                catch (e) { issue('error', 'input-value', e.message, { ...context, field, name }); }
                // Defaults belong to each occurrence; deduplicate only an emitted diagnostic.
                if (!known && !fallback && !seen.has(`unknown-variable:${name}`)) {
                    seen.add(`unknown-variable:${name}`);
                    issue('error', 'unknown-variable', `第 ${stepIndex + 1} 步「${step.title}」的 ${field} 引用了未声明变量「${name}」`, { ...context, field, name });
                } else if (known && !filled && !fallback && !declarations.find(i => i.name === name || i.name === short)?.required && !seen.has(`empty-optional:${name}`)) {
                    seen.add(`empty-optional:${name}`);
                    issue('warning', 'empty-optional', `第 ${stepIndex + 1} 步「${step.title}」的可选输入「${name}」为空，运行时将显示未填写`, { ...context, field, name });
                }
                return filled || fallback || `（未填写${name}）`;
            });
            if (field === 'command') commands.push({ ...context, title: step.title, text, dynamic });
        }
    }
    return { ok: !issues.some(i => i.severity === 'error'), issues, commands };
}

export function assertWorkflowPreflight(workflow, inputs) {
    const report = workflowPreflight(workflow, inputs);
    if (!report.ok) {
        const error = new Error(`工作流运行前检查未通过：\n${report.issues.filter(i => i.severity === 'error').map(i => i.message).join('\n')}`);
        error.code = 'WORKFLOW_PREFLIGHT';
        throw error;
    }
    return report;
}
