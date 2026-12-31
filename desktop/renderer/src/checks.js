// This vocabulary is shared by task forms, tool schemas, receipts and the harness.
// A generic static check can be displayed but cannot stand in for a required test.
export const CHECK_LABELS = Object.freeze({ test: '测试', types: '类型检查', lint: '代码规范', build: '构建', check: '静态检查' });
export const TASK_CHECKS = Object.freeze(Object.keys(CHECK_LABELS).filter(k => k !== 'check'));
export const checkNames = checks => checks.map(key => CHECK_LABELS[key] || '检查').join('、');

export function requiredChecks(list = []) {
    if (!Array.isArray(list) || list.some(key => !TASK_CHECKS.includes(key)))
        throw new Error(`验收项只能选择 ${TASK_CHECKS.join(', ')}`);
    return [...new Set(list)];
}
