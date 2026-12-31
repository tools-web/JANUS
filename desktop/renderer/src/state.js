import { indexConversation } from './task-index.js';

export const S = {
    boot: null,
    prefs: null,
    sessions: [],
    current: null,
    screen: 'home',
    /** 没有选中会话时，首屏用的项目位置（loc） */
    homeCwd: '',
    /** 2.6.65：首屏草稿期暂存的选项（切模型 / 思考力度 / 权限模式 / 联网时不提前建会话、不丢失草稿与附件） */
    homeOptions: {},
    views: new Map(),
    config: null,
    panelTab: 'tasks',
    /** 在后台完成、还没看过的会话 */
    unread: new Set(),
    /** 子 Agent 列表（内置 + 自定义），显示中文名和颜色用 */
    agents: [],
};
export function makeView(sid, state, items, perms = [], questions = []) {
    return { sid, state, ...indexConversation(items), perms, questions, queue: [] };
}
export const currentView = () => (S.screen === 'session' && S.current ? S.views.get(S.current) ?? null : null);
/** 当前的工作位置：打开的会话的项目，否则首屏选中的项目 */
export const currentLoc = () => currentView()?.state.cwd ?? S.homeCwd;
const subs = new Map();
export function on(t, f) {
    if (!subs.has(t))
        subs.set(t, new Set());
    subs.get(t).add(f);
}
export function emit(t) {
    for (const f of subs.get(t) ?? [])
        f();
}
