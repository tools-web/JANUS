// 2.6.70：全局快捷键与高频斜杠指令速查面板（Ctrl+/）
import { h, icon } from './dom.js';
import { openDialog } from './ui.js';

export const SHORTCUT_GROUPS = [
    {
        title: '对话与高效导航',
        items: [
            { keys: ['Ctrl', 'K'], label: '命令面板与全局搜索', action: 'search' },
            { keys: ['Alt', '1 / 2 / 3 / 4'], label: '命令面板内切换全部、会话、操作和工作流' },
            { keys: ['Ctrl', 'N'], label: '新建会话', action: 'newSession' },
            { keys: ['Ctrl', 'F'], label: '当前对话内查找文本', action: 'find' },
            { keys: ['Ctrl', 'O'], label: '轮换视图（标准 / 详细 / 精简）', action: 'view' },
            { keys: ['Alt', 'E'], label: '跳到下一条报错（Shift 上一条）', action: 'jumpError' },
            { keys: ['Alt', '↑ / ↓'], label: '在用户提问轮次之间快速跳转', action: 'jumpTurn' },
            { keys: ['Alt', 'C'], label: '一键折叠 / 展开全部过程与思考组', action: 'toggleGroups' },
            { keys: ['Alt', 'A'], label: '打开 / 关闭子 Agent 对话抽屉（需求细化）', action: 'subagentChat' },
            { keys: ['Alt', 'T'], label: '打开多智能体协作团队工作台（共享 DAG / 邮箱）', action: 'teamWorkbench' },
            { keys: ['Alt', 'J'], label: '打开 DeepSeek Harness 执行轨迹 · Ralph · 插件内核', action: 'trajectoryWorkbench' },
            { keys: ['Ctrl', '/'], label: '打开本快捷键速查表' },
        ],
    },
    {
        title: '工作台与面板控制',
        items: [
            { keys: ['F7'], label: '任务收件箱 · 待处理、复核点与恢复', action: 'inbox' },
            { keys: ['F8'], label: '配置运行方案与消息队列', action: 'runSetup' },
            { keys: ['F9'], label: '专注模式 · 临时收起或恢复两侧栏', action: 'focusMode' },
            { keys: ['Ctrl', 'J'], label: '展开 / 收起右侧工作台', action: 'panel' },
            { keys: ['Ctrl', 'B'], label: '展开 / 收起左侧会话栏', action: 'sidebar' },
            { keys: ['Ctrl', '`'], label: '打开 / 收起内嵌终端', action: 'terminal' },
            { keys: ['Ctrl', 'Shift', 'K'], label: '离线知识库 · 盲点审计 · 推理验证台', action: 'sapperKb' },
            { keys: ['Ctrl', 'R'], label: '终端历史命令反向快搜（终端聚焦）' },
            { keys: ['Ctrl', 'M'], label: '快速切换模型 / 服务商', action: 'model' },
            { keys: ['Ctrl', 'Shift', 'O'], label: '切换或打开项目目录', action: 'project' },
            { keys: ['Alt', 'P'], label: '打开 Studio 外观工作室（实时切材质 / 强调色 / 排版 / 密度）', action: 'appearanceStudio' },
            { keys: ['Ctrl', ','], label: '打开 / 关闭设置', action: 'settings' },
        ],
    },
    {
        title: '运行与快捷操作',
        items: [
            { keys: ['Shift', 'Tab'], label: '快速轮换权限模式（输入框聚焦）' },
            { keys: ['Ctrl', '↑ / ↓'], label: '调整待发送消息顺序（队列聚焦）' },
            { keys: ['Ctrl', 'Z'], label: '撤销移除消息（队列聚焦）' },
            { keys: ['Ctrl', 'T'], label: '快速切换思考力度（输入框聚焦）' },
            { keys: ['Ctrl', '.'], label: '停止当前生成或后台子 Agent' },
            { keys: ['Esc'], label: '空闲焦外停止生成 / 清空侧栏筛选' },
            { keys: ['Shift', '点导出 WP'], label: '免弹窗直接保存当前题 WP (.md)', action: 'quickWp' },
            { keys: ['Ctrl', '± / 0'], label: '缩放界面 / 恢复默认比例' },
        ],
    },
    {
        title: '高频斜杠指令（点击直达）',
        items: [
            { keys: ['/team'], label: '多智能体协作团队（/team <目标> 零弹窗自动拆解启动）', action: 'teamWorkbench' },
            { keys: ['/ralph'], label: 'Ralph 全自主多轮纠错（/ralph <目标> --check "npm test"）', action: 'trajectoryWorkbench' },
            { keys: ['/trajectory'], label: '执行轨迹 · 缓存趋势柱图 · 耗时 Top5 · 轮次分叉', action: 'trajectoryWorkbench' },
            { keys: ['/context'], label: '上下文 · KV 缓存 · 轨迹深度体检', action: 'contextHud' },
            { keys: ['/wp'], label: '一键导出单题 / 批量导出全部已解 WP', action: 'exportWp' },
            { keys: ['/ctf'], label: '赛题投放与 CTF 平台自动爬题', action: 'challengeHub' },
            { keys: ['/agents'], label: '打开子 Agent 直接对话抽屉（插话与需求细化）', action: 'subagentChat' },
            { keys: ['/deliverables'], label: '本会话真实交付物清单与磁盘/验证核对', action: 'deliverables' },
            { keys: ['/shield'], label: 'AgentShield 安全姿态评分与 MCP 指纹钉扎', action: 'shield' },
            { keys: ['/defense'], label: '双层抗 AI 渗透防御台（前置欺骗 · 自适应 WAF · 覆盖率）', action: 'defenseLab' },
            { keys: ['/instincts'], label: '查看与管理程序性本能记忆（Instincts）', action: 'instincts' },
            { keys: ['/kb'], label: 'Sapper 离线攻防知识库（70+ 条实战卡）', action: 'sapperKb' },
            { keys: ['/blindspot'], label: '零 Token 盲点审计与跨题凭证复用', action: 'sapperBlindspot' },
            { keys: ['/verify'], label: '推理验证台（能力表 · 调度评分 · 独立复核）', action: 'sapperReasoning' },
            { keys: ['/prune'], label: '零模型消耗清理早期超大工具输出', action: 'prune' },
            { keys: ['/compact'], label: '压缩当前对话历史为结构化摘要', action: 'compact' },
            { keys: ['/diff'], label: '打开右侧「改动」面板审查代码', action: 'diff' },
        ],
    },
];

export function openShortcutsModal(actions = {}) {
    let closeDlg = null;
    const run = (key) => {
        const fn = actions?.[key];
        if (typeof fn !== 'function') return;
        closeDlg?.();
        fn();
    };
    const grid = h('div', { class: 'sc-grid' }, ...SHORTCUT_GROUPS.map(grp =>
        h('section', { class: 'sc-card' },
            h('h4', null, grp.title),
            h('div', { class: 'sc-list' }, ...grp.items.map(it => {
                const clickable = Boolean(it.action && typeof actions?.[it.action] === 'function');
                const keysEl = h('span', { class: 'sc-keys' }, ...it.keys.map(k => h('kbd', null, k)));
                if (clickable) {
                    return h('button', { type: 'button', class: 'sc-row clickable', onclick: () => run(it.action) },
                        h('span', { class: 'sc-lbl' }, it.label), keysEl);
                }
                return h('div', { class: 'sc-row' }, h('span', { class: 'sc-lbl' }, it.label), keysEl);
            })))));
    const foot = h('div', { class: 'actions', style: 'justify-content:flex-end' },
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => closeDlg?.() }, icon('x'), '关闭'));
    closeDlg = openDialog({
        title: '快捷键与高频指令速查',
        message: '带悬停高亮的条目可直接点击执行；在任意界面按 Ctrl+/ 随时呼出。',
        wide: true,
        body: h('div', { class: 'sc-modal' }, grid, foot),
    });
    return closeDlg;
}
