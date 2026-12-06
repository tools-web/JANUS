// 0.80 UI（参考 Agent UI「过程放中间、成果放右侧」+ Manus/Devin 的工作区）：
// 工作台 = 一个「过程」入口（步骤 / 子 Agent / 记录 / 后台 四个子页）+ 若干成果页（比赛 / 证据 / 变更 / 文件 / 探索）。
// 常驻栏只放「过程」+ 最多 3 个现在用得上的成果页：有内容的、本任务类型优先的、或变更 / 文件这类常驻页；其余进「更多」。
// 顺序沿用调用方给的定义顺序（已按任务类型排过），所以同一类任务里位置稳定，只在第一次出现成果时多出一格。
export const PROCESS_TABS = Object.freeze(['tasks', 'agents', 'log', 'bg']);
export const STABLE_OUTCOMES = Object.freeze(['changes', 'files']);
export const MAX_OUTCOMES = 3;
export function isProcessTab(id) { return PROCESS_TABS.includes(id); }
export function workbenchNavigation(definitions, activeId, hiddenIds = [], options = {}) {
    const hidden = new Set(hiddenIds);
    const prefer = new Set(options.prefer ?? []);
    const tabs = definitions.filter(d => Array.isArray(d) && (!hidden.has(d[0]) || d[0] === activeId));
    const process = PROCESS_TABS.map(id => tabs.find(d => d[0] === id)).filter(Boolean);
    const outcomes = tabs.filter(d => !PROCESS_TABS.includes(d[0]));
    const useful = d => Boolean(d[3]) || STABLE_OUTCOMES.includes(d[0]) || prefer.has(d[0]);
    const placed = outcomes.filter(useful).slice(0, MAX_OUTCOMES);
    const entry = process.find(d => d[0] === 'tasks');
    return {
        primary: entry ? [entry, ...placed] : placed,
        secondary: outcomes.filter(d => !placed.includes(d)),
        process,
        active: tabs.find(d => d[0] === activeId) ?? null,
    };
}
/**
 * 自动跟随（像 Manus 的工作区跟着 Agent 走）：会话运行中第一次出现某种成果时，返回该打开的页。
 * prev 为 null 表示第一次看到这条会话——只记基线、不弹，免得打开旧会话就跳面板。
 */
export function autoFollowTarget(prev, next) {
    if (!prev || !next?.running) return null;
    if (!prev.board && next.board) return 'board';
    if (!prev.evidence && next.evidence) return 'evidence';
    if (!prev.edits && next.edits) return 'changes';
    return null;
}
