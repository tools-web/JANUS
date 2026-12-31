import { workspaceLayout } from './workspace-layout.js';
import { sessionReading } from './session-reading.js';
import { PromptSnapshotReads, addPendingCard } from './prompt-snapshot.js';
import { sessionProgress, mergeLiveProgress } from './session-progress.js';
import { createSessionToolbar } from './session-toolbar.js';
import { call, onEvent } from './api.js';
import { currentRunTool, recordVisibleUpdate, runObservation } from './run-observation.js';
import { activeComputer, computerAction, computerStep } from './computer-status.js';
import { S, currentLoc, currentView, emit, makeView, on } from './state.js';
import { ago, clear, debounce, dismiss, enter, fmtElapsed, fmtTokens, h, icon, iconBtn, isRemote, locLabel, locName, modelLabel } from './dom.js';
import { Transcript, TRANSCRIPT_FILTERS, draftVerb, renderDiff, toolName, toolVerb } from './transcript.js';
import { Composer, MODES } from './composer.js';
import { Sidebar } from './sidebar.js';
import { bindSessionDrawer } from './session-drawer.js';
import { Panel } from './panel.js';
import { Terminal } from './terminal.js';
import { closeSettings, openSettings, settingsOpen, setArchiveActions, setDraftExportPreparation } from './settings-gateway.js';
import { applyAppearance } from './appearance.js';
import { openStudioThemePopover } from './studio-theme-popover.js';
import { createFlowStepper } from './flow-stepper.js';
import { createStudioStatusBar } from './studio-statusbar.js';
import { editInstructions, renderProjects, renderTasks } from './pages.js';
import { loadAgents, renderWorkflows, runDialog } from './workflows.js';
import { workspaceMenu } from './remote.js';
import { confirmDialog, copyText, errorToast, openDialog, promptDialog, showMenu, toast } from './ui.js';
import { goalDialog, parseGoalArg, renderGoalBar } from './goal.js';
import { WORKBENCH_DOMAINS, mergeDomainDraft } from './workbench-domains.js';
import { CHAT_HOME_CARDS, WORK_DOMAIN_MODES, normalizeWorkDomain, normalizeWorkspaceMode } from './workspace-mode.js';
import { openHomeBrief } from './home-brief.js';
import { createStartWorkspace } from './start-workspace.js';
import { appendStarter } from './start-model.js';
import { inboxEntries, inboxSnapshot, liveActivity } from './inbox-model.js';
import { openInbox, paintReminder } from './inbox.js';
import { forgetWatch } from './inbox-board-ui.js';
import { createTurnMarks } from './turn-marks-ui.js';
import { canPauseAfterStep, workflowTarget } from './workflow-target.js';
import { createDraftSync } from './draft-sync.js';
import { mountDraftNotice } from './draft-notice.js';
import { isLocalProfile, subagentsStayLocal } from './workflow-mode.js';
import { writingTemplateInfo, loadPinnedWorkflows, sortWorkflowsWithPins } from './workflow-catalog.js';
import { ExplorationPanel } from './exploration-panel.js';
import { Rail } from './rail.js';
import { createTypingTracker, focusedPermAnswer, permKeyAllowed } from './perm-keys.js';
import { createSentinelHubView } from './sentinel-panel.js';
import { ChatFlagTicker } from './chat-flag-ticker.js';
import { TurnNavigator } from './turn-navigator.js';
import { queueTransition } from './run-policy.js';
import { chatInstant, INSTANT_BUSY } from './freefall-instant.js';
import { createInputQueue } from './input-queue.js';
import { createHeldMessages, pendingInputs } from './held-messages.js';
import { openHeldDialog } from './held-dialog.js';
import { effectiveHomeOptions, mergeHomeOptions, pendingSessionOptions } from './home-options.js';
import { getChallengeHubStatus, onChallengeHubStatus, openChallengeHub } from './challenge-hub.js';
import { openChallengeWriteupModal, quickExportChallengeWp } from './challenge-writeup-modal.js';
import { openSapperKbModal } from './sapper-kb-modal.js';
import { openShortcutsModal } from './shortcuts-modal.js';
import { parseSlashRalphCommand, parseSlashTeamCommand } from './slash-team-parse.js';
import { openDefenseLabModal } from './defense-lab-modal.js';
import { openJavaAuditModal } from './java-audit-modal.js';
import { openEnvCockpitModal } from './env-cockpit-modal.js';
import { openCodecModal } from './codec-modal.js';
import { installMotionPause } from './motion-pause.js';
import { deferredDialogs } from './deferred-dialogs.js';

const dialogs = deferredDialogs(() => JSON.stringify([openSeq, S.screen, S.current, S.homeCwd]), errorToast);
document.addEventListener('keydown', e => { if (e.key === 'Escape') dialogs.cancel(); }, true);
document.addEventListener('pointerdown', dialogs.cancel, true);
let teamView;
const openCommandCenter = dialogs.bind(() => import('./command-center.js'), 'openCommandCenter');
const openToolSetupWizard = dialogs.bind(() => import('./tool-setup-wizard.js'), 'openToolSetupWizard');
const openRunSetup = dialogs.bind(() => import('./run-setup.js'), 'openRunSetup');
const openContextHudModal = dialogs.bind(() => import('./context-hud-modal.js'), 'openContextHudModal');
const openSkillDoctorModal = dialogs.bind(() => import('./context-hud-modal.js'), 'openSkillDoctorModal');
const openArchStudioModal = dialogs.bind(() => import('./arch-studio-modal.js'), 'openArchStudioModal');
const openRuntimeInsightsModal = dialogs.bind(() => import('./runtime-insights-modal.js'), 'openRuntimeInsightsModal');
const openTeamWorkbenchModal = dialogs.bind(async () => teamView ??= await import('./team-workbench-modal.js'), 'openTeamWorkbenchModal');

function openCtfPersonaModal() {
    void call('ctfPersona.preview').then(info => {
        let enabled = info.enabled !== false;
        const statusBadge = h('span', { style: '' });
        const toggleBtn = h('button', { class: 'btn sm', style: 'margin-left:auto' });
        const paint = () => {
            statusBadge.textContent = enabled ? '攻防模式已自动启用' : '已在设置中关闭';
            statusBadge.style.cssText = `padding:2px 8px;border-radius:999px;font-size:11px;border:1px solid ${enabled ? '#3fb950' : '#d29922'};color:${enabled ? '#3fb950' : '#ffa657'}`;
            toggleBtn.textContent = enabled ? '暂时关闭此人格' : '重新启用此人格';
        };
        toggleBtn.onclick = () => void call('config.save', { ctfPersona: !enabled }).then(updated => {
            S.config = updated;
            enabled = updated?.ctfPersona !== false;
            paint();
            toast(enabled ? '已启用 JANUS CTF 攻防专家人格（下次攻防回复立即生效）' : '已关闭 JANUS CTF 攻防专家人格', 'ok');
        }).catch(errorToast);
        paint();
        const body = h('div', { style: 'display:flex;flex-direction:column;gap:8px;min-width:min(760px, 86vw)' },
            h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px' },
                h('strong', null, `JANUS CTF 攻防专家人格（${info.version}）`),
                statusBadge,
                toggleBtn,
                h('button', { class: 'btn sm primary', onClick: () => void copyText(info.prompt).then(() => toast('已复制 CTF 攻防人格正文', 'ok')) }, '复制人格正文'),
            ),
            h('pre', { style: 'margin:0;max-height:58vh;overflow:auto;padding:10px;border-radius:8px;border:1px solid var(--border,#30363d);background:rgba(0,0,0,.22);font-size:11.5px;white-space:pre-wrap;word-break:break-word' }, info.prompt),
        );
        openDialog({
            title: 'JANUS 专属 CTF 攻防专家人格（/persona）',
            message: '仅在 Work 攻防场景（或自动模式识别为攻防时）动态注入，0% 击穿静态前缀缓存，不影响编程 / 取证 / 应急模式',
            wide: true,
            body,
        });
    }).catch(errorToast);
}
const app = document.getElementById('app');
const layout = h('div', { class: 'layout' });
const showSideBtn = iconBtn('sidebar', '显示侧边栏（Ctrl+B）', () => setSidebar(true));
// 侧边栏收起时，顶栏左侧放“显示侧边栏”和“新建会话”
const leadBtns = h('span', { class: 'lead-btns no-drag', hidden: true }, showSideBtn, iconBtn('compose', '新建会话（Ctrl+N）', () => void newSession()));
const titleBtn = h('button', { class: 'ttl no-drag', title: '会话菜单' });
const domainPill = h('button', { class: 'top-domain-pill no-drag', hidden: true });
const wsBtn = h('button', { class: 'ws no-drag' });
const crumbSep = h('span', { class: 'top-crumb-sep no-drag', hidden: true, 'aria-hidden': 'true' }, '/');
// 0.80 UI：点步骤胶囊弹出整份执行计划卡，不用先开工作台
const stepsPill = h('button', { class: 'steps-pill no-drag', hidden: true, onclick: () => planMenu() });
// 2.6.65：赛题投放与平台自动爬题入口（会话顶栏常驻，支持中途加新题与盯新题徽标）
const challengeBadge = h('span', { class: 'chal-badge', hidden: true });
const challengeBtn = h('button', { class: 'pillbtn chal-btn no-drag', hidden: true, title: '投放新题到当前会话，或登录 CTF 平台自动爬题做题（/ctf）', onclick: () => openChallengeHub(challengeHubHooks) }, icon('target'), h('span', { class: 'lbl' }, '加题/爬题'), challengeBadge);
// 2.6.67：对话中一键导出某个题目 WP（Writeup）入口（会话顶栏常驻，不打断运行中的 Agent）
function openOrQuickExportWp(topic = '', quick = false) {
    const sid = currentView()?.sid;
    if (!sid)
        return toast('请先进入一个会话后再导出题目 WP');
    if (quick)
        return void quickExportChallengeWp(sid, topic);
    return openChallengeWriteupModal(sid, { topic });
}
const wpBtn = h('button', {
    class: 'pillbtn wp-btn no-drag',
    hidden: true,
    title: '一键导出当前会话中某个题目的完整 Writeup（/wp；Shift+点击直接保存当前题 .md）',
    onclick: (e) => openOrQuickExportWp('', Boolean(e.shiftKey)),
}, icon('book'), h('span', { class: 'lbl' }, '导出 WP'));
// 2.6.75：离线知识库 / 盲点审计 / 推理验证台顶栏一键入口（Ctrl+Shift+K）
const kbBtn = h('button', {
    class: 'pillbtn kb-btn no-drag',
    hidden: true,
    title: '离线攻防知识库（Ctrl+Shift+K · Shift+点开盲点审计 · Alt+点开推理验证台）',
    onclick: (e) => openSapperModal(e.altKey ? 'reasoning' : e.shiftKey ? 'blindspot' : 'kb'),
}, icon('shield'), h('span', { class: 'lbl' }, '知识库'));
// 0.80 UI：运行状态区——在做什么 · 跑了多久；需要你处理时变琥珀色
const runPill = h('button', { class: 'run-pill no-drag', hidden: true });
// 2.10.4：顶栏运行胶囊里的呼吸点只建一次，每秒只改文字。以前每秒重画整个胶囊，点的动画每秒从头开始
// （1.4 秒一呼吸永远播不完一轮，看着一跳一跳的）；窗口在后台时，新建的点也要等下一轮扫描才会停下
const runPillDot = h('i', { class: 'rp-dot' }), runPillWhat = h('span', { class: 'rp-what' }), runPillT = h('span', { class: 'rp-t' });
const shareBtn = h('button', { class: 'icon-btn sm top-icon no-drag', hidden: true, title: '分享 / 导出会话', 'aria-label': '分享或导出会话' }, icon('share'));
/** 0.20 对话视图：标准 / 详细 / 精简（Ctrl+O 轮换） */
const VIEWS = [
    { id: 'normal', label: '标准', icon: 'list', sub: '步骤多时收起，关键改动展开' },
    { id: 'verbose', label: '详细', icon: 'layers', sub: '全部展开：思考过程、命令输出、子 Agent' },
    { id: 'summary', label: '精简', icon: 'compress', sub: '只看结论：步骤收成一行，隐藏思考和旁白' },
];
const viewBtn = h('button', { class: 'pillbtn view-btn no-drag', hidden: true });
const panelBadge = h('span', { class: 'panel-badge', hidden: true });
const panelBtn = h('button', { class: 'pillbtn panel-toggle no-drag', hidden: true, title: '工作台（Ctrl+J）', 'aria-label': '切换工作台面板', 'aria-pressed': 'false', onclick: () => togglePanel() }, icon('panel'), h('span', { class: 'lbl' }, '工作台'), panelBadge);
const termBtn = iconBtn('terminal', '终端（Ctrl+`）', () => toggleTerminal(), 'sm no-drag top-icon');
termBtn.hidden = true;
termBtn.setAttribute('aria-pressed', 'false');
const topSep = h('span', { class: 'top-sep', hidden: true });
// 2.38.0：多智能体协作团队状态胶囊 + DeepSeek Prefix Cache 实时命中率胶囊
const teamPill = h('button', {
    type: 'button',
    class: 'team-pill no-drag',
    hidden: true,
    title: '打开多智能体协作团队工作台（Alt+T）',
    onclick: () => openTeamWorkbench('board'),
});
const cachePill = h('button', {
    type: 'button',
    class: 'cache-pill no-drag',
    hidden: true,
    title: '打开 DeepSeek Harness 执行轨迹与缓存统计（Alt+J）',
    onclick: () => openTeamWorkbench('trajectory'),
});
// 2.7.0：子 Agent 待细化 / 对话快捷胶囊（有子 Agent 处于 awaiting_user 或运行/待同步时显示）
const subagentsPill = h('button', {
    class: 'pillbtn sc-top-pill no-drag',
    hidden: true,
    title: '打开子 Agent 对话抽屉，直接与子 Agent 对话并细化需求',
    onclick: () => openSubagentChat(),
});
// 2.7.0：顶栏快捷「打开工作区文件夹」分裂按钮（左键直开资源管理器，右侧箭头下拉选终端/编辑器/复制路径）
function zcodeFolderSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ws-folder-svg');
    svg.setAttribute('aria-hidden', 'true');
    const back = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    back.setAttribute('class', 'wf-back');
    back.setAttribute('d', 'M3 6.5A2.5 2.5 0 0 1 5.5 4h4.2c.66 0 1.3.26 1.77.73L12.7 6h5.8A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11z');
    const front = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    front.setAttribute('class', 'wf-front');
    front.setAttribute('d', 'M3 9.5A1.5 1.5 0 0 1 4.5 8h15A1.5 1.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-8z');
    svg.append(back, front);
    return svg;
}
const wsOpenMain = h('button', {
    type: 'button',
    class: 'ws-open-main',
    'aria-label': '打开当前工作区文件夹',
}, zcodeFolderSvg());
const wsOpenDrop = h('button', {
    type: 'button',
    class: 'ws-open-drop',
    title: '更多打开方式（终端 / 编辑器 / 复制路径）',
    'aria-label': '更多工作区打开方式',
    'aria-haspopup': 'menu',
}, icon('down'));
const wsOpenSplit = h('div', { class: 'ws-open-split no-drag', hidden: true, role: 'group', 'aria-label': '打开工作区文件夹' }, wsOpenMain, wsOpenDrop);
let cachedEditors = null;
async function getInstalledEditors() {
    if (cachedEditors)
        return cachedEditors;
    try {
        const list = await call('shell.editors');
        cachedEditors = Array.isArray(list) ? list : [];
    }
    catch {
        cachedEditors = [];
    }
    return cachedEditors;
}
function syncWsOpenSplit(loc, remote = false, isSession = false) {
    const clean = String(loc || '').trim();
    wsOpenSplit.hidden = !clean;
    if (!clean)
        return;
    const label = locLabel(clean);
    wsOpenSplit.classList.toggle('is-remote', Boolean(remote));
    wsOpenMain.title = remote
        ? `用编辑器打开远程工作区（Remote-SSH）\n${label}`
        : `在资源管理器中打开工作区文件夹\n${label}`;
    wsOpenMain.onclick = () => {
        if (remote)
            void act(() => call('shell.editor', clean));
        else
            void call('shell.open', clean).catch(errorToast);
    };
    wsOpenDrop.onclick = async () => {
        const editors = (await getInstalledEditors()).filter(e => e && e.id !== 'system');
        const items = [
            { header: label },
            ...(remote ? [] : [
                { label: '在文件资源管理器中打开', icon: 'folder', onClick: () => void call('shell.open', clean).catch(errorToast) },
                { label: '在外部终端中打开', icon: 'terminal', onClick: () => void act(() => call('shell.terminal', clean)) },
            ]),
            ...(isSession ? [{ label: '打开内置底部终端', icon: 'cmd', desc: 'Ctrl+`', onClick: () => toggleTerminal(true) }] : []),
        ];
        if (editors.length) {
            items.push({ sep: true });
            for (const ed of editors) {
                items.push({
                    label: remote ? `用 ${ed.label} 打开（Remote-SSH）` : `用 ${ed.label} 打开`,
                    icon: 'code',
                    onClick: () => void act(() => call('shell.editor', clean, ed.id)),
                });
            }
        }
        else if (remote) {
            items.push({ label: '用默认编辑器打开（Remote-SSH）', icon: 'code', onClick: () => void act(() => call('shell.editor', clean)) });
        }
        items.push(
            { sep: true },
            {
                label: '复制工作区路径',
                icon: 'copy',
                onClick: () => {
                    copyText(label);
                    toast('已复制工作区路径', 'info', 1600);
                },
            },
            isSession
                ? { label: '在此目录新建会话', icon: 'plus', onClick: () => void newSession(clean) }
                : { label: '切换工作区文件夹…', icon: 'folder2', onClick: () => void pickProject(true) },
        );
        showMenu(toolbarAnchor(wsOpenSplit), items, { width: 290, alignRight: true });
    };
}
const topDock = h('div', { class: 'top-dock no-drag', hidden: true }, shareBtn, termBtn, panelBtn);
// 顶部状态条（只在顶栏保留独有的项目/案件上下文，和输入框重复的字段隐藏）
const EFFORT_LABEL = { low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大' };
const statusBar = h('div', { class: 'statusbar no-drag', hidden: true });
const focusBtn = h('button', {
    type: 'button', class: 'st-focus no-drag', hidden: true, 'aria-pressed': 'false',
    title: '专注模式（F9）', 'aria-label': '专注模式', onclick: () => setFocusMode(!focusMode),
}, icon('eye'), h('span', null, '退出专注'));
const { el: topbar, anchor: toolbarAnchor } = createSessionToolbar({
    leadBtns, wsBtn, crumbSep, titleBtn, domainPill, runPill, statusBar,
    teamPill, cachePill, subagentsPill, stepsPill, challengeBtn, kbBtn, wpBtn, viewBtn,
    focusBtn, topSep, wsOpenSplit, wsOpenMain, wsOpenDrop, topDock, shareBtn, termBtn,
});
const homeLabel = h('span');
const homeTrail = h('div', { class: 'home-trail' }, h('b', null, 'JANUS'), icon('right'), homeLabel);
const homeSearch = h('button', { type: 'button', class: 'home-search no-drag', title: '搜索会话、命令、工作流（Ctrl+K）',
    'aria-label': '搜索会话、命令、工作流', onclick: openSearch },
    icon('search'), h('span', null, '搜索会话、命令、工作流'), h('kbd', null, 'Ctrl K'));
topbar.querySelector('.grow').before(homeTrail);
wsOpenSplit.before(homeSearch);
const scroller = h('div', { class: 'scroller' });
const asksEl = h('div', { class: 'ask-list' });
const queueEl = h('div', { class: 'queue', hidden: true });
const heldCount = h('span');
const heldEl = h('button', { class: 'held-entry', type: 'button', hidden: true,
    onclick: () => showHeld(currentView()) }, icon('archive'), heldCount, icon('right'));
const hintEl = h('div', { class: 'hint' });
const runObservationCopy = h('span', {class:'run-observation-copy',style:'flex:1;min-width:0;overflow-wrap:anywhere;line-height:1.45'});
const runObservationStop = h('button', {type:'button',class:'btn sm ghost run-observation-stop',onclick:() => {
    const v = currentView();
    if (!runObservationEl.hidden && v?.sid === runObservationEl.dataset.sid && busy(v)) stopCurrent();
}}, '停止本轮');
const computerPhase = h('span', { class:'computer-phase', hidden:true });
const runObservationEl = h('div', {class:'offline-bar run-observation',hidden:true,'aria-label':'运行观察'},
    icon('clock', 'run-observation-clock'), icon('monitor', 'computer-indicator'), computerPhase, runObservationCopy,
    h('kbd', { class:'computer-shortcut' }, 'Ctrl+.'), runObservationStop);
// 目标模式：输入框上方的目标栏
const goalEl = h('div', { class: 'goal-bar', hidden: true });
/** 0.86：会话只能看记录（服务器连不上 / 项目目录没了）或正在后台连接时，输入框上方的提示条 */
const offlineEl = h('div', { class: 'offline-bar', hidden: true });
const toBottomBtn = h('button', { type: 'button', class: 'to-bottom no-drag', title: '回到最新消息', tabIndex: -1 },
    icon('arrow-down'), h('span', { class: 'latest-label' }, '回到最新'), h('span', { class: 'fresh-label' }, '有新消息'));
const flowStepper = createFlowStepper({ onInspect: () => openTeamWorkbench('trajectory') });
const studioStatusBar = createStudioStatusBar({
    sendKey: () => S.prefs?.sendKey,
    onContext: () => openContextHud(),
    onArch: () => openArchStudio(),
    onTeam: () => openTeamWorkbench('board'),
    onTrajectory: () => openTeamWorkbench('trajectory'),
    onOps: () => togglePanel('tasks'),
    onAppearance: anchor => openStudioAppearance(anchor),
});
const dockInner = h('div', { class: 'dock-inner' }, toBottomBtn);
const dock = h('div', { class: 'dock' }, dockInner);
const turnMarks = createTurnMarks({
    view: currentView, sessions: () => S.sessions, refresh: refreshSessions,
    update: () => { turnMarks.paintVisible(transcript.el, turnNav); refreshInbox(); },
    open: id => viewingNow(id) ? undefined : openSession(id),
    jump: id => turnNav.jump(id),
});
const transcript = new Transcript({
    turnMark: item => turnMarks.button(item),
    cwd: () => currentView()?.state.cwd,
    editResend: (ts, text) => void editResend(ts, text),
    rewind: ts => void rewind(ts),
    fork: ts => void fork(S.current, ts),
    compactTo: ts => void compactTo(ts),
    undoTurn: ts => void rewind(ts, true),
    showChanges: file => togglePanel('changes', true, file),
    approvePlan: (id, mode) => void act(() => call('chat.approvePlan', S.current, id, mode)),
    revisePlan: id => {
        void call('chat.revisePlan', S.current, id);
        composer.setText('方案需要调整：');
    },
    isRunning: () => busy(currentView()),
    saveCode: async (code, lang) => {
        const res = await call('file.saveCodeSnippet', { code, lang, cwd: currentLoc() }).catch(errorToast);
        if (res?.path) toast(`已保存代码片段：${res.path}`, 'info', 3600);
    },
    sendToTerminal: (code) => {
        toggleTerminal(true);
        const ok = terminal.fillCommand(code);
        toast(ok ? '已填入底部终端（确认无误后按回车运行）' : '代码块中没有可执行的命令行', 'info', 2200);
    },
    quoteReply: (quote) => {
        composer.insert(quote);
        composer.focus();
        toast('已引用到输入框', 'info', 1600);
    },
    stopAgent: callId => S.current && void act(async () => {
        await call('chat.stopAgent', S.current, callId);
        toast('已停止该子 Agent（其余并行子 Agent 继续运行）', 'info', 2200);
    }),
    chatAgent: taskItem => openSubagentChat(taskItem),
    retry: () => S.current && void act(() => call('chat.retry', S.current)),
    recoverError: (actionId) => {
        if (actionId === 'open-providers') return void openSettings('providers');
        if (actionId === 'switch-model') return void composer.modelBtn?.click();
        if (actionId === 'prune') return void send('/prune', []);
        if (actionId === 'compact') return void send('/compact', []);
        if (actionId === 'retry' && S.current && !busy(currentView()))
            return void act(() => call('chat.retry', S.current));
    },
    stopWorkflow: () => stopCurrent(),
    pauseNext: setWorkflowPause,
    endCheckpoint: async run => {
        const target = selectedWorkflow(run);
        if (!target || !await confirmDialog({ title: '结束这次工作流？',
            message: `第 ${run.index + 1} 步和后续步骤将不再执行。已有结果会保留，之后可以用同参数新建一次运行。`,
            ok: '结束本次运行', danger: true, defaultCancel: true })) return;
        if (workflowTarget(currentView())?.key !== target.key) return toast('会话或复核点已变化，请重新核对');
        void act(() => call('workflows.endCheckpoint', target.sid, target.key));
    },
    resumeWorkflow: run => {
        const target = selectedWorkflow(run);
        if (target) resumeSelectedRun(target, {});
    },
    skipWorkflowStep: async run => {
        const target = selectedWorkflow(run);
        if (!target)
            return;
        if (await confirmDialog({ title: '跳过当前步骤？', message: '当前步骤会标记为「跳过」，工作流将从下一步继续运行。', ok: '跳过并继续' }))
            resumeSelectedRun(target, { action: 'skip' });
    },
    runWorkflowFrom: async (i, run) => {
        const target = selectedWorkflow(run);
        if (!target)
            return;
        const stepTitle = currentView()?.state.workflow?.steps?.[i]?.title ?? `第 ${i + 1} 步`;
        const note = await promptDialog({
            title: `从第 ${i + 1} 步「${stepTitle}」重新运行`,
            message: '可选：补充给这一步的额外说明（留空直接按原流程重跑）。',
            placeholder: '例如：换用方案 B，或跳过集成测试只跑单元测试…',
            ok: '开始运行',
            multiline: true,
        });
        if (note === null)
            return;
        resumeSelectedRun(target, { fromIndex: i, ...(note.trim() ? { guidance: note.trim() } : {}) });
    },
    resumeWorkflowWithGuidance: async run => {
        const target = selectedWorkflow(run);
        if (!target)
            return;
        const note = await promptDialog({
            title: '补充说明并继续工作流',
            message: '说明你希望 JANUS 在当前步骤调整什么，提交后立即继续执行。',
            placeholder: '例如：只修复 src/auth.js，不要改数据库脚本…',
            ok: '继续运行',
            multiline: true,
        });
        if (!note?.trim())
            return;
        resumeSelectedRun(target, { guidance: note.trim() });
    },
    rerunWorkflow: async (run) => {
        const loc = currentLoc(), sid = S.current;
        const list = await call('workflows.list', loc).catch(() => []);
        if (currentView()?.sid !== sid || currentLoc() !== loc) return toast('项目或会话已切换，请重新选择');
        const w = list.find(x => x.id === run.id);
        if (!w)
            return toast('找不到对应的工作流模板');
        runDialog(w, wfHooks, loc || undefined, { initialInputs: run.inputs, previousRun: run });
    },
});
function setWorkflowPause(run, enabled) {
    const target = selectedWorkflow(run);
    if (target) void act(() => call('workflows.pauseAfterStep', target.sid, target.key, enabled));
}
function selectedWorkflow(run) {
    const target = workflowTarget(currentView());
    if (target && workflowTarget({ sid: target.sid, state: { workflow: run } })?.key === target.key) return target;
    toast('工作流或步骤已变化，请核对后再继续');
    return null;
}
function resumeSelectedRun(target, options) {
    if (workflowTarget(currentView())?.key !== target.key)
        return toast('工作流或步骤已变化，请核对后再继续');
    void act(() => call('workflows.resume', target.sid, { ...options, expected: target.key }));
}
/** 会话忙：模型在回复，或者工作流在跑 */
function busy(v) {
    return Boolean(v && (v.state.running || v.state.workflow?.active));
}
const stoppingSids = new Set();
function pauseQueueForStop(sid) {
    pausedQueues.add(sid);
    stopEpochs.set(sid, (stopEpochs.get(sid) ?? 0) + 1);
}
function stopCurrent() {
    const v = currentView();
    if (!v)
        return;
    pauseQueueForStop(v.sid);
    const alreadyStopping = stoppingSids.has(v.sid);
    stoppingSids.add(v.sid);
    if (alreadyStopping)
        toast('正在强制中止当前运行和后台任务…', 'info', 2000, 'stop');
    renderDock(v);
    if (v.state.workflow?.active && !alreadyStopping)
        void act(() => call('workflows.stop', v.sid));
    else
        void call('chat.stop', v.sid, alreadyStopping).catch(errorToast);
}
async function stopBackgroundTasks(sid) {
    if (!sid)
        return;
    await act(async () => {
        const r = await call('chat.stopBackground', sid);
        const total = (r?.stoppedAgents ?? 0) + (r?.stoppedCommands ?? 0);
        toast(total ? '已停止后台任务' : '当前没有运行中的后台任务', 'info', 2000, 'stop-bg');
    });
}
const composer = new Composer({
    send: (text, atts) => void send(text, atts),
    enqueue: (text, atts) => void enqueue(text, atts),
    flushQueue: () => void flushQueue(),
    queueLen: () => inputQueue().length,
    queueManual: () => manualQueues.has(draftKey),
    runSetup: showRunSetup,
    editLastQueued: () => editLastQueued(),
    stop: () => stopCurrent(),
    cwd: () => currentLoc(),
    state: () => currentView()?.state ?? null,
    compact: () => void compact(),
    pruneTools: () => void pruneTools(),
    openContextHud: () => openContextHud(),
    continueNew: () => { if (S.current) void continueNew(S.current); },
    setOptions: async (o) => {
        const v = currentView();
        if (!v) {
            // 2.6.65：首页尚未创建会话时仅暂存模型/力度/权限/联网等选项，不新建空会话，完整保留已写提示词与附件
            S.homeOptions = mergeHomeOptions(S.homeOptions, o, S.config);
            composer.sync();
            composer.scheduleWfHint();
            return;
        }
        await call('chat.options', v.sid, o);
    },
    openSettings: page => openSettings(page),
    // 0.99.9：润色草稿（首页还没开会话时 sid 为空，用默认模型、不带上下文）
    enhance: text => call('chat.enhance', S.screen === 'session' ? currentView()?.sid ?? null : null, text, currentLoc()),
    enhanceCancel: () => call('chat.enhanceCancel', S.screen === 'session' ? currentView()?.sid ?? null : null, currentLoc()),
    openWorkflowPicker: () => void openWorkflowPicker(),
    challengeHub: tab => openChallengeHub(challengeHubHooks, tab),
    exportWp: (topic, quick) => openOrQuickExportWp(topic, quick),
    // 0.99.12：目标 / 探索从首页输入框上方挪进「+」菜单，首页和会话里位置一致
    goal: () => goalDialog(currentView()?.state.goal, goalHooks),
    openTeam: (tab = 'board') => openTeamWorkbench(tab),
    canExplore: () => currentWorkspaceMode() !== 'chat',
    explore: () => S.screen === 'session' ? togglePanel('exploration', true) : openHomeExploration(),
    runRecommendedWorkflow: (rec, current) => void runRecommendedWorkflow(rec, current),
    history: () => {
        const out = [];
        for (const it of currentView()?.items ?? []) {
            if (it.kind === 'user' && !it.step && it.text.trim() && out[out.length - 1] !== it.text)
                out.push(it.text);
        }
        return out;
    },
});
/** 0.99.10：打开会话的序号，见 openSession */
let openSeq = 0;
// 每条会话（和首屏）各自保留输入框里没发出的草稿
const drafts = new Map();
let draftKey = 'home';
const pausedQueues = new Set();
// The choice belongs to this window and session. A failed or stopped turn can
// pause an automatic queue without changing the user's delivery preference.
const manualQueues = new Set();
const flushing = new Set();
const hasInputDraft = () => Boolean(composer.ta.value || composer.atts.length || composer.pendingAttachments() ||
    composer.failedAttachments() || composer.mismatchedAttachments());
const heldMessages = createHeldMessages({
    call, current: currentView, confirm: confirmDialog, notify: toast, flushing, paused: pausedQueues,
    changed() {
        const v = currentView();
        if (v) {
            queueView.render(v);
            paintHeld(v);
            composer.updateSend();
        }
        refreshInbox();
    },
});
function paintHeld(v) {
    const record = v && heldMessages.summary(v.sid);
    heldEl.hidden = !record;
    const label = record?.error ? '暂存文件异常' : record ? `本机暂存 · ${record.count} 条` : '';
    if (heldCount.textContent !== label) heldCount.textContent = label;
}
function showHeld(v) {
    if (!v || v !== currentView()) return;
    const summary = heldMessages.summary(v.sid);
    if (summary?.error) return toast('暂存文件异常，已保留原文件，请检查本机数据目录下的 held-queues。');
    if (!summary?.count) return;
    openHeldDialog({ shelf: heldMessages, sid: v.sid, current: currentView,
        hasDraft: () => draftKey !== v.sid || hasInputDraft(),
        fill: text => composer.setText(text, []), focusInput: () => composer.focus(),
    });
}
const queueView = createInputQueue(queueEl, {
    current: currentView, busy,
    paused: v => pausedQueues.has(v.sid),
    manual: v => manualQueues.has(v.sid),
    sendKey: () => S.prefs?.sendKey === 'ctrl-enter' ? 'Ctrl+Enter' : 'Enter',
    toggleManual: v => {
        if (flushing.has(v.sid)) return toast('正在提交队列，请稍后切换');
        setDelivery(v.sid, !manualQueues.has(v.sid));
        renderDock(v);
    },
    refresh: renderDock, edit: editQueued,
    hasDraft: hasInputDraft, saving: heldMessages.saving,
    hold: v => void heldMessages.save(v).catch(errorToast),
    focusDraft: () => composer.ta.focus(),
});
function setDelivery(key, manual) {
    if (manual) manualQueues.add(key);
    else manualQueues.delete(key);
}
function runSnapshot() {
    const v = currentView();
    const sid = v?.sid || null;
    const loc = currentLoc();
    const options = v?.state || effectiveHomeOptions(S.homeOptions, S.config, S.prefs);
    const manual = manualQueues.has(sid || 'home');
    const profile = S.config?.profiles?.find(p => p.name === options.provider);
    const locked = busy(v) || flushing.has(sid) ? '本轮运行中，结束后可以更换方案。'
        : v?.offline || v?.connecting ? '连接会话后可以更换方案。'
        : v?.perms.length || v?.questions.length ? '请先回应正在等待的请求。' : '';
    const mcpLock = options.bgAgents || options.bgCommands ? '后台任务结束后可以调整 MCP。' : '';
    const key = JSON.stringify([S.screen, S.current, openSeq, sid, loc, options.mode, options.web, options.provider,
        options.model, options.effort, options.serviceTier, options.mcpPaused, options.mcpExcluded, manual, locked, mcpLock]);
    return { sid, loc, options, profile, manual, key, locked, mcpLock };
}
function showRunSetup() {
    if (!['home', 'session'].includes(S.screen) || (S.screen === 'session' && !currentView()))
        return toast('请在首页或会话中打开运行方案');
    const v = currentView();
    if (v?.connecting && v.connection) {
        const seq = openSeq, owner = document.activeElement;
        let cancelled = false;
        const cancel = h('button', { type: 'button', class: 'btn', onclick: () => close() }, '取消');
        const close = openDialog({ title: '运行方案', containKeys: true,
            body: h('div', { class: 'rs-connecting' },
                h('p', { role: 'status' }, '正在连接原会话，连接后会显示当前设置。'), cancel),
            onClose: () => {
                cancelled = true;
                if (owner?.isConnected) owner.focus({ preventScroll: true });
            },
        });
        cancel.focus();
        void v.connection.then(() => {
            if (cancelled) return;
            close();
            if (seq === openSeq && currentView()?.sid === v.sid && !currentView()?.connecting) showRunSetup();
        }).catch(error => { if (!cancelled) { close(); errorToast(error); } });
        return;
    }
    openRunSetup({
        snapshot: runSnapshot, settings: openSettings,
        tools: showToolSetup,
        apply: async (before, patch, manual) => {
            if (before.locked || runSnapshot().key !== before.key) throw new Error('当前会话已变化，请重新选择');
            if (before.sid) {
                if (Object.keys(patch).length) await call('chat.options', before.sid, patch);
                setDelivery(before.sid, manual);
                if (currentView()?.sid === before.sid) renderDock(currentView());
            } else {
                S.homeOptions = mergeHomeOptions(S.homeOptions, patch, S.config);
                setDelivery('home', manual);
                startPage?.setMcpPaused(!!S.homeOptions.mcpPaused, S.homeOptions.mcpExcluded?.length);
                composer.sync();
                composer.scheduleWfHint();
            }
        },
    });
}
const stopEpochs = new Map();
const detachedQueues = new Map();
let draftEditRevision = 0;
let draftSync = null, refreshDraftNotice = null;
function collectDrafts() {
    if (!draftSync) return;
    draftSync.stageEditor(draftKey, composer.ta.value);
    for (const [key, d] of drafts) draftSync.stageEditor(key, d?.text ?? '');
}
function persistDrafts(extra = {}) {
    if (!draftSync) return;
    for (const [key, value] of Object.entries(extra)) draftSync.stageEditor(key, value);
    collectDrafts();
    return draftSync.flush();
}
const persistDraftsSoon = debounce(persistDrafts, 1200);
composer.ta.addEventListener('input', () => {
    draftEditRevision++;
    draftSync?.stageEditor(draftKey, composer.ta.value);
    persistDraftsSoon();
});
setInterval(() => persistDrafts(), 2000);
window.addEventListener('pagehide', () => persistDrafts());
async function startDrafts() {
    let paint = () => {};
    draftSync = createDraftSync({
        read: () => call('drafts.read'), write: changes => call('drafts.write', changes),
        preserve: (key, text) => call('drafts.preserveConflict', key, text),
        changed: () => paint(),
    });
    const restore = async () => {
        // A user may start typing or switch sessions while the read is pending.
        collectDrafts();
        if (!await draftSync.load()) return;
        const saved = draftSync.text(draftKey);
        if (saved && !composer.ta.value) composer.restore({ text: saved, atts: composer.atts });
        paint();
        await draftSync.flush();
    };
    paint = refreshDraftNotice = mountDraftNotice(composer, draftSync, () => draftKey, async () => {
        if (!draftSync.status(draftKey).ready) return restore();
        collectDrafts();
        await draftSync.flush(true);
    });
    await restore();
}
function pendingOnExit() {
    const pending = pendingInputs({ views: S.views, detached: detachedQueues, drafts, editor: composer,
        saving: heldMessages.pending(), flushing: flushing.size > 0, dirty: draftSync?.status(draftKey).dirty });
    return document.querySelector('.wf-editor[data-uncommitted]') ? { ...pending, workflowEdit: true } : pending;
}
async function flushForClose(id) {
    try { await persistDrafts(); }
    finally {
        // A failed or late save is still protected by beforeunload. The main
        // process ignores receipts for a previous close or a destroyed window.
        await call('drafts.closeReady', id, pendingOnExit()).catch(() => {});
    }
}
function inputQueue(key = draftKey) {
    const view = S.views.get(key);
    if (view)
        return view.queue;
    if (!detachedQueues.has(key))
        detachedQueues.set(key, []);
    return detachedQueues.get(key);
}
function inputOwner() {
    return { key: draftKey, revision: draftEditRevision, text: composer.ta.value, atts: composer.atts, stopEpoch: stopEpochs.get(draftKey) ?? 0 };
}
function preserveUnsent(owner, text, atts) {
    const active = owner.key === draftKey;
    const unchanged = active && owner.revision === draftEditRevision && owner.text === composer.ta.value && owner.atts === composer.atts;
    if (unchanged && !composer.ta.value.trim() && !composer.atts.length && !composer.pendingAttachments() && !composer.failedAttachments?.()) {
        composer.setText(text, atts);
        return;
    }
    if (!active && !drafts.has(owner.key)) {
        drafts.set(owner.key, { text, atts });
        return;
    }
    // Never overwrite a newer draft. Reuse the existing queue/edit/Up-arrow recovery UI.
    inputQueue(owner.key).unshift({ text, atts });
    pausedQueues.add(owner.key);
    if (active) {
        const view = currentView();
        if (view)
            renderDock(view);
        else
            composer.updateSend();
    }
    toast('未发送的输入已保留在原会话消息队列；可点击队列，或清空输入后按 ↑ 恢复');
}
function swapDraft(next) {
    if (next === draftKey)
        return;
    const originalText = composer.ta.value;
    const d = composer.takeDraft() ?? (originalText ? { text: originalText, atts: [] } : null);
    if (d)
        drafts.set(draftKey, d);
    else
        drafts.delete(draftKey);
    // 切走的这条会话：草稿清空了就把存档也删掉，免得下次打开又“复活”
    const leaving = { [draftKey]: d?.text ?? '' };
    draftKey = next;
    // 这次启动里没碰过的会话：用存在本机的草稿
    const saved = drafts.has(next) ? null : draftSync?.text(next);
    composer.restore(drafts.get(next) ?? (saved ? { text: saved, atts: [] } : undefined));
    drafts.delete(next);
    persistDrafts(leaving);
    refreshDraftNotice?.();
}
const sidebar = new Sidebar({
    afterRender: () => rail.render(),
    open: id => void openSession(id),
    newSession: loc => void newSession(loc),
    newWorktree: loc => void newWorktree(loc),
    pickProject: () => void pickProject(),
    search: () => openSearch(),
    go: screen => go(screen),
    settings: page => openSettings(page),
    rename: id => void rename(id),
    pin: id => void pin(id),
    fork: id => void fork(id),
    exportMd: id => void exportMd(id),
    archive: id => void archive(id),
    archiveWorkspace: (loc, ids) => void archiveWorkspace(loc, ids),
    remove: id => void removeSession(id),
    reveal: loc => void call('shell.open', loc),
    editor: loc => void act(() => call('shell.editor', loc)),
    forget: loc => void act(async () => {
        S.prefs = await call('project.forget', loc);
        renderAll();
    }),
    toggleTheme: () => void act(async () => {
        const dark = document.documentElement.dataset.dark === '1';
        S.prefs = await call('prefs.set', { theme: dark ? 'light' : 'dark' });
    }),
    openAppearance: anchor => openStudioAppearance(anchor),
    hide: () => setSidebar(false),
    restart: () => void restartForUpdate(),
    setGroupBy: g => void act(async () => {
        S.prefs = await call('prefs.set', { groupBy: g });
        sidebar.render();
    }),
    setWorkspaceMode: m => void setWorkspaceMode(m),
    onResize: (w, save, reason) => workspace?.resize('sidebar', w, save, reason),
    onResizing: active => layout.classList.toggle('resizing', Boolean(active)),
});
// 侧栏的构造函数不调 render，所以 rail 放在它后面声明是安全的（afterRender 第一次触发时 rail 已经有了）
// 0.99.12：最左边的常驻图标栏（全局入口），侧栏只放会话
const rail = new Rail({
    toolContext: () => ({
        area: currentWorkspaceMode() === 'chat' ? 'daily' : currentWorkDomain(),
        canConfigure: S.screen === 'home' || !!currentView(),
        paused: !!(currentView()?.state ?? S.homeOptions)?.mcpPaused,
    }),
    runSetup: showRunSetup,
    inbox: () => showInbox(),
    home: () => void newSession(),
    newSession: () => void newSession(),
    toggleSidebar: () => setSidebar(!sidebarShown()),
    sidebarShown: () => sidebarShown(),
    go: screen => go(screen),
    settings: page => openSettings(page),
    toggleTheme: () => void act(async () => {
        const dark = document.documentElement.dataset.dark === '1';
        S.prefs = await call('prefs.set', { theme: dark ? 'light' : 'dark' });
    }),
    setAppearance: patch => void act(async () => {
        S.prefs = await call('prefs.set', patch);
        applyAppearance(S.prefs);
    }),
    openAppearance: anchor => openStudioAppearance(anchor),
    meMenu: anchor => sidebar.meMenu(anchor, { beside: true }),
    toolSetup: showToolSetup,
});
function openStudioAppearance(anchor) {
    openStudioThemePopover(anchor || rail.btns.get('theme'), {
        getPrefs: () => S.prefs ?? {},
        onApply: patch => void act(async () => {
            S.prefs = await call('prefs.set', patch);
            applyAppearance(S.prefs);
        }),
        onOpenSettings: () => openSettings('appearance'),
    });
}
function showToolSetup() {
    const domain = currentWorkDomain();
    return openToolSetupWizard({ domain: currentWorkspaceMode() === 'chat' ? 'daily' : domain === 'auto' ? 'all' : domain });
}
function currentWorkspaceMode() {
    return normalizeWorkspaceMode(S.prefs?.workspaceMode);
}
function currentWorkDomain() {
    return normalizeWorkDomain(S.prefs?.workDomain);
}
function syncComposerModePlaceholder() {
    if (!composer?.ta)
        return;
    if (currentWorkspaceMode() === 'chat') {
        composer.ta.placeholder = '聊聊日常事务、写周报/邮件、总结文档、提炼视频字幕或整理表格…';
        return;
    }
    const meta = WORK_DOMAIN_MODES.find(m => m.id === currentWorkDomain()) ?? WORK_DOMAIN_MODES[0];
    composer.ta.placeholder = meta.placeholder;
}
async function setWorkDomain(domain) {
    const next = normalizeWorkDomain(domain);
    const meta = WORK_DOMAIN_MODES.find(m => m.id === next) ?? WORK_DOMAIN_MODES[0];
    S.prefs = { ...S.prefs, workDomain: next, workspaceMode: 'work' };
    document.documentElement.dataset.wmode = 'work';
    document.documentElement.dataset.wdomain = next;
    syncComposerModePlaceholder();
    syncTopDomainPill();
    sidebar.render();
    if (S.screen === 'home')
        renderHome();
    const extra = next === 'forensics'
        ? '（已开启原始检材只读写保护护栏）'
        : next === 'ir'
            ? '（已开启 NIST 800-61r3 遏制审批与防删日志护栏）'
            : next === 'security'
                ? (S.prefs?.securityScope ? `（RoE 靶标范围：${S.prefs.securityScope}）` : '（可用 /scope 设定授权靶标范围）')
                : '';
    toast(`已切换到 ${meta.tag}${extra}`, 'info', 2200, 'wdomain');
    try {
        S.prefs = await call('prefs.set', { workspaceMode: 'work', workDomain: next });
    }
    catch (e) {
        errorToast(e);
    }
}
async function setSecurityScope(raw) {
    const val = String(raw ?? '').trim();
    const clear = /^(clear|none|off|清空|清除|取消)$/i.test(val);
    const next = clear ? '' : val;
    S.prefs = { ...S.prefs, securityScope: next };
    syncTopDomainPill();
    if (S.screen === 'home')
        renderHome();
    toast(next ? `攻防授权靶标范围（RoE）已设为：${next}` : '已清空攻防授权靶标范围限制', 'info', 2400, 'scope');
    try {
        S.prefs = await call('prefs.set', { securityScope: next });
    }
    catch (e) {
        errorToast(e);
    }
}
async function openSecurityScopeDialog() {
    const cur = S.prefs?.securityScope || '';
    const v = await promptDialog({
        title: '设置攻防授权靶标范围（RoE Scope）',
        message: '填写允许探测/访问的 IP、CIDR 或域名（逗号或空格分隔，如 10.10.0.0/16, *.ctf.local, ctf2.dasctf.com）。留空表示取消范围限制；本机 localhost/127.0.0.1 始终放行。',
        value: cur,
        placeholder: '10.10.0.0/16, *.ctf.local, target.example.com',
        ok: '保存范围',
    });
    if (v === null)
        return;
    await setSecurityScope(v);
}
async function setWorkspaceMode(mode) {
    const next = normalizeWorkspaceMode(mode);
    if (next === currentWorkspaceMode() && document.documentElement.dataset.wmode === next)
        return;
    S.prefs = { ...S.prefs, workspaceMode: next };
    document.documentElement.dataset.wmode = next;
    syncComposerModePlaceholder();
    syncTopDomainPill();
    sidebar.render();
    if (S.screen === 'home')
        renderHome();
    else if (S.screen === 'automation' && S.autoTab !== 'tasks')
        renderAutomation();
    toast(next === 'chat' ? '已切换到 Chat 日常助手模式' : '已切换到 Work 工作台模式', 'info', 1800, 'wmode');
    try {
        S.prefs = await call('prefs.set', { workspaceMode: next });
    }
    catch (e) {
        errorToast(e);
    }
}
const pageHooks = {
    newSession: loc => void newSession(loc),
    openSession: id => void openSession(id),
    newWorktree: loc => void newWorktree(loc),
    pickProject: () => void pickProject(),
    addServer: () => openSettings('connections'),
    editor: loc => void act(() => call('shell.editor', loc)),
    reveal: loc => void call('shell.open', loc),
    forget: loc => void act(async () => {
        S.prefs = await call('project.forget', loc);
        renderAll();
    }),
};
const wfHooks = {
    opened: sid => refreshSessions().then(() => openSession(sid)).catch(errorToast),
    addServer: () => openSettings('connections'),
    openSentinel: tab => go('sentinel', tab),
};
let panel = null;
function syncPanelBtn() {
    const open = Boolean(panel?.isOpen);
    panelBtn.classList.toggle('on', open);
    panelBtn.setAttribute('aria-pressed', String(open));
    panelBadge.hidden = open || !panelBadge.textContent;
}
function compactBadge(text) {
    const s = String(text || '');
    if (!s)
        return '';
    const m = s.match(/^(\d+)\/(\d+)$/);
    if (m && s.length > 6) {
        const a = Number(m[1]), b = Number(m[2]);
        const fmt = n => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n));
        return `${fmt(a)}/${fmt(b)}`;
    }
    return s;
}
function syncPanelBadge(text) {
    const raw = String(text || '');
    panelBadge.textContent = compactBadge(raw);
    panelBadge.title = raw;
    panelBtn.title = raw ? `工作台（Ctrl+J）· ${raw}` : '工作台（Ctrl+J）';
    panelBadge.hidden = Boolean(panel?.isOpen) || !raw;
}
let workspace = null, sessionDrawer = null, focusMode = false, restorePanel = false;
function saveWorkspacePrefs(patch) {
    S.prefs = { ...S.prefs, ...patch };
    void call('prefs.set', patch).catch(errorToast);
}
function setFocusMode(enabled) {
    if (enabled && S.screen !== 'session') return;
    if (focusMode === enabled) return;
    if (enabled) sessionDrawer?.dismiss();
    reading.hold();
    sidebar.resizer.cancelDrag();
    panel.resizer.cancelDrag();
    if (enabled && (panel.el.contains(document.activeElement) || sidebar.el.contains(document.activeElement)))
        focusBtn.focus({ preventScroll: true });
    focusMode = enabled;
    if (enabled) {
        restorePanel = panel.isOpen;
        if (restorePanel) panel.hide({ silent: true });
    } else if (restorePanel && S.screen === 'session') {
        panel.show();
    }
    layout.classList.toggle('panel-open', panel.isOpen);
    syncPanelBtn();
    layout.classList.toggle('reading-mode', enabled);
    focusBtn.setAttribute('aria-pressed', String(enabled));
    focusBtn.title = enabled ? '退出专注，恢复两侧栏（F9）' : '专注模式（F9）';
    workspace?.apply();
    rail.render();
}
let subagentChat;
const showAgentChat = dialogs.bind(async () => {
    const { SubagentChatDrawer, fallbackFromTaskItem } = await import('./subagent-chat.js');
    return { open(sid, ref) {
        subagentChat ??= new SubagentChatDrawer({
            locateTask: id => transcript.reveal(id),
            showChanges: file => togglePanel('changes', true, file),
        });
        if (!ref || typeof ref !== 'object') return subagentChat.open(sid, typeof ref === 'string' ? ref : '');
        const fallback = fallbackFromTaskItem(ref);
        return subagentChat.open(sid, fallback?.agentId || ref.id || '', fallback);
    } };
}, 'open');
function openInsightsModal(tab = 'deliverables') {
    openRuntimeInsightsModal(tab, {
        sid: S.current || '',
        loc: currentLoc() || '',
        showChanges: file => togglePanel('changes', true, file),
    });
}
function openDefenseModal(tab = 'deception') {
    openDefenseLabModal(tab, {
        sid: S.current || '',
        loc: currentLoc() || '',
    });
}
const dismissedRecoveryIds = new Set();
let inbox = null;
let recovered = [], recoveryRevision = 0;
function inboxExtras() {
    const queued = new Map();
    for (const [sid, view] of S.views) if (view.queue?.length) queued.set(sid, view.queue.length);
    for (const [sid, items] of detachedQueues) if (items.length) queued.set(sid, items.length);
    return { interrupted: recovered, unread: S.unread, queued, held: heldMessages.counts() };
}
function refreshInbox() {
    const home = startPage?.el.isConnected;
    const { entries, counts } = inboxSnapshot(S.sessions, inboxExtras(), inbox ? 'all' : home ? 'home' : 'rail');
    rail.setInbox(counts.waiting);
    if (home) {
        startPage.activity(counts);
        paintReminder(startPage.recovery, entries, dismissedRecoveryIds, showInbox);
    }
    inbox?.render(entries);
}
async function refreshRecovery() {
    const rev = ++recoveryRevision;
    const rows = await call('session.interrupted', { maxAgeHours: 72, limit: 12 });
    if (rev !== recoveryRevision) return;
    recovered = Array.isArray(rows) ? rows : [];
    refreshInbox();
}
function showInbox(initial = 'all') {
    if (inbox) return inbox.focus();
    inbox = openInbox({ project: currentLoc(), read: () => inboxEntries(S.sessions, inboxExtras()), initial, marks: turnMarks,
        closed: () => { inbox = null; },
        refresh: async (withRecovery = true) => {
            if (withRecovery) await Promise.all([refreshRecovery(), heldMessages.refresh()]);
            await refreshSessions();
        },
        visit: async row => {
            try {
                await openSession(row.id);
                if (!viewingNow(row.id)) return;
                const v = currentView();
                if (row.type === 'refine') openSubagentChat();
                else if (row.type === 'request' && (v.perms.length || v.questions.length)) {
                    toBottom();
                    dock.querySelector('.ask')?.scrollIntoView({ block: 'nearest' });
                } else if (row.type === 'checkpoint' || (row.bucket === 'recover' && v.state.workflow?.result &&
                    v.state.workflow.result !== 'done')) {
                    revealSessionWorkflow(v);
                } else if (row.type === 'queue') composer.focus();
                else if (row.type === 'held') showHeld(v);
            } catch (error) { errorToast(error); }
        },
    });
}
function openSubagentChat(taskOrRef = null) {
    const sid = S.current;
    if (!sid)
        return toast('请先进入一个会话');
    return void showAgentChat(sid, taskOrRef);
}
function openTeamWorkbench(tab = 'board', extra = {}) {
    const v = currentView();
    openTeamWorkbenchModal(tab, {
        sid: v?.sid || '',
        onOpenSession: sid => void openSession(sid),
        ...extra,
    });
}
function syncTeamAndCachePills(v) {
    const ts = v?.state?.teamSummary;
    if (ts && (ts.active || ts.total > 0 || ts.ralph)) {
        teamPill.hidden = false;
        const working = (ts.inProgress || 0) > 0 || ts.ralph?.status === 'active';
        teamPill.classList.toggle('is-running', working);
        const lbl = ts.active
            ? `团队 ${ts.completed || 0}/${ts.total || 0}${ts.autoAdvance ? ' ⚡' : ''}${ts.fileConflicts ? ' ⚠' : ''}`
            : ts.ralph
                ? `Ralph ${ts.ralph.round}/${ts.ralph.maxRounds}`
                : `团队 ${ts.completed || 0}/${ts.total || 0}`;
        teamPill.replaceChildren(icon('layers'), h('span', null, lbl));
        teamPill.title = `${ts.name || '多智能体团队'} · 完成 ${ts.completed || 0}/${ts.total || 0}${ts.ready ? ` · ${ts.ready} 就绪` : ''}${ts.autoAdvance ? ' · 全自动波次' : ''}${ts.fileConflicts ? ` · ⚠ ${ts.fileConflicts} 处写冲突` : ''}${ts.ralph ? ` · Ralph ${ts.ralph.round}/${ts.ralph.maxRounds}` : ''}（Alt+T）`;
    }
    else {
        teamPill.hidden = true;
    }
    const cs = v?.state?.cacheSavings;
    if (cs && cs.totalInputTokens > 0 && (cs.isDeepSeek || cs.hitPct >= 20)) {
        cachePill.hidden = false;
        cachePill.classList.toggle('is-hot', cs.hitPct >= 60);
        cachePill.replaceChildren(h('span', null, `⚡ 缓存 ${cs.hitPct}%`));
        cachePill.title = `${cs.isDeepSeek ? 'DeepSeek Prefix Cache' : '前缀缓存'} 命中 ${cs.hitPct}%（${(cs.cacheReadTokens || 0).toLocaleString()} tokens${cs.savedUsd > 0 ? ` · 约省 $${cs.savedUsd.toFixed(4)}` : ''}）— 点击查看轨迹时间线（Alt+J）`;
    }
    else {
        cachePill.hidden = true;
    }
    flowStepper.update(v?.state?.flowState, { running: Boolean(v && busy(v)) });
    dock.classList.toggle('is-agent-running', Boolean(v && busy(v)));
    studioStatusBar.update({
        view: v || null,
        running: Boolean(v && busy(v)),
        waiting: Boolean(v?.asks?.size),
        loc: currentLoc(),
        version: S.boot?.version || '',
    });
}
function syncSubagentsPill(v) {
    const sum = v?.state?.subagentsSummary;
    const taskCount = v ? v.items.filter(i => i.kind === 'tool' && i.name === 'Task').length : 0;
    const total = Math.max(sum?.total ?? 0, taskCount);
    if (!total) {
        subagentsPill.hidden = true;
        return;
    }
    const awaiting = sum?.awaitingUser ?? 0;
    const running = sum?.running ?? 0;
    const pendingSync = sum?.pendingSync ?? 0;
    subagentsPill.hidden = false;
    subagentsPill.classList.toggle('is-wait', awaiting > 0);
    subagentsPill.classList.toggle('is-sync', awaiting === 0 && pendingSync > 0);
    const label = awaiting > 0
        ? `${awaiting} 个待细化`
        : running > 0
            ? `子 Agent (${running} 运行)`
            : pendingSync > 0
                ? `子 Agent · 待同步`
                : `子 Agent (${total})`;
    subagentsPill.replaceChildren(
        awaiting > 0 ? h('i', { class: 'sc-top-dot' }) : running > 0 ? h('span', { class: 'spinner' }) : icon('message'),
        h('span', { class: 'lbl' }, label),
    );
    subagentsPill.title = awaiting > 0
        ? `${awaiting} 个子 Agent 正在等你直接对话细化需求，点击立即沟通`
        : `共 ${total} 个子 Agent${running ? `（${running} 个运行中）` : ''}${pendingSync ? `，${pendingSync} 个有未同步细化结果` : ''} — 点击直接对话`;
}
panel = new Panel(() => togglePanel(undefined, false), { mention: p => composer.mention(p), reveal: id => transcript.reveal(id), revealStep: i => transcript.revealStep(i), toggle: tab => togglePanel(tab), openSession: sid => openSession(sid), openChallengeHub: tab => openChallengeHub(challengeHubHooks, tab), exportWp: (topic, quick) => openOrQuickExportWp(topic, quick), chatAgent: taskItem => openSubagentChat(taskItem), openTeam: tab => openTeamWorkbench(tab), openContext: () => openContextHud(), openArch: () => openArchStudio(), openInsights: tab => openInsightsModal(tab), sendCommand: text => void send(text, []), launcher: () => panel.railButton(S.panelTab) ?? panelBtn, onBadgeChange: syncPanelBadge, onResize: (w, save, reason) => workspace?.resize('panel', w, save, reason), onResizing: active => layout.classList.toggle('resizing', Boolean(active)) });
const challengeHubHooks = {
    dispatchToCurrent: async (prompt, atts = []) => {
        await send(prompt, atts);
    },
    dispatchToNewSession: async (prompt, atts = [], title = '') => {
        const loc = currentLoc();
        if (!loc)
            throw new Error('先选择一个项目文件夹');
        const cur = currentView()?.state;
        const inheritOpts = cur
            ? { provider: cur.provider || undefined, model: cur.model || undefined, mode: cur.mode || undefined, effort: cur.effort, web: cur.web, showThinking: cur.showThinking }
            : pendingSessionOptions(S.homeOptions) || undefined;
        const id = await createSessionAt(loc, inheritOpts);
        if (title)
            await call('session.rename', id, title).catch(() => { });
        S.prefs = { ...S.prefs, recentProjects: [loc, ...S.prefs.recentProjects.filter(x => x !== loc)] };
        await openSession(id);
        void refreshSessions();
        toBottom();
        await call('chat.send', id, prompt, atts);
    },
};
function syncChallengeBtn() {
    const st = getChallengeHubStatus();
    const n = st.newCount || st.queuedCount;
    challengeBtn.classList.toggle('watching', st.watchEnabled);
    challengeBtn.classList.toggle('has-new', st.newCount > 0);
    challengeBadge.hidden = !n;
    if (n)
        challengeBadge.textContent = st.newCount > 0 ? `+${st.newCount}` : String(n);
    challengeBtn.title = st.newCount > 0
        ? `发现 ${st.newCount} 道平台新题！点击查看并投入解题（/ctf）`
        : st.watchEnabled
            ? '比赛自动盯新题运行中 · 点击投放新题或查看题单（/ctf）'
            : '投放新题到当前会话，或登录 CTF 平台自动爬题做题（/ctf）';
}
onChallengeHubStatus(syncChallengeBtn);
const terminal = new Terminal(() => currentLoc(), () => toggleTerminal(false), {
    sendToChat: text => {
        composer.insert(text);
        composer.focus();
        toast('已将终端输出填入输入框');
    },
});
const chatFlagTicker = new ChatFlagTicker({ reveal: id => transcript.reveal(id), exportWp: (topic, quick) => openOrQuickExportWp(topic, quick) });
const refreshChatFlagTickerSoon = debounce(() => chatFlagTicker.update(currentView(), S.screen === 'session'), 90);
const turnNav = new TurnNavigator({
    getScroller: () => scroller,
    getTurnElement: id => transcript.els.get(id) ?? null,
    onJump: id => {
        prepareTurnJump();
        stopReturn();
        pinned = false;
        followedTop = null;
        syncToBottom();
        transcript.reveal(id, { block: 'start' });
    },
});
const main = h('div', { class: 'main' }, topbar, chatFlagTicker.el, scroller, turnNav.el, dock, terminal.el);
main.append(studioStatusBar.el);
async function act(fn) {
    try {
        await fn();
    }
    catch (e) {
        errorToast(e);
    }
}
const sidebarShown = () => !focusMode && !layout.classList.contains('no-sidebar');
function setSidebar(show, save = true) {
    reading.hold();
    if (!save && sessionDrawer?.compact) show = false;
    if (focusMode && save) setFocusMode(false);
    if (!show) sidebar.resizer.cancelDrag();
    layout.classList.toggle('no-sidebar', !show);
    sidebar.el.inert = !show;
    // 0.99.12：侧栏收起后左边图标栏还在（新建 / 会话都在上面），顶栏不再补这两个按钮
    leadBtns.hidden = true;
    rail.render();
    workspace?.apply();
    sessionDrawer?.sync(show);
    if (save && !sessionDrawer?.compact) saveWorkspacePrefs({ sidebarHidden: !show });
}
// ───────── 页面切换 ─────────
let tasksRefresh = null;
/** 记下当前显示的是哪个界面；换了界面才返回 true（同一界面里的刷新不重放进场动画） */
let shownKey = '';
function shown(key) {
    const changed = key !== shownKey;
    shownKey = key;
    return changed;
}
/** 内部实现说明 */
let autoTab = 'workflows';
let workflowInitFilter = 'all';
let sentinelInitTab = 'traffic';
let sentinelDispose = null;
function cleanupSentinelView() {
    if (typeof sentinelDispose === 'function') {
        try { sentinelDispose(); } catch { }
        sentinelDispose = null;
    }
}
function go(screen, filter) {
    sessionDrawer?.dismiss();
    cleanupSentinelView();
    if (screen === 'workflows' || screen === 'tasks' || screen === 'sentinel') {
        autoTab = screen;
        if (screen === 'workflows')
            workflowInitFilter = filter || 'all';
        if (screen === 'sentinel')
            sentinelInitTab = filter || 'traffic';
        screen = 'automation';
    }
    S.autoTab = autoTab;
    if (screen === 'session' && !S.current)
        screen = 'home';
    S.screen = screen;
    tasksRefresh = null;
    if (screen === 'home') {
        chatFlagTicker.hide();
        turnNav.hide();
        renderHome();
    }
    else if (screen === 'session')
        renderSession(currentView());
    else if (screen === 'automation') {
        chatFlagTicker.hide();
        turnNav.hide();
        renderAutomation();
    }
    else {
        chatFlagTicker.hide();
        turnNav.hide();
        renderTopForPage('');
        dock.hidden = true;
        const holder = h('div');
        scroller.replaceChildren(holder);
        if (shown('projects'))
            enter(holder);
        renderProjects(holder, pageHooks);
    }
    sidebar.render();
}
function renderAutomation() {
    renderTopForPage('');
    dock.hidden = true;
    const TABS = [['workflows', '工作流', 'flow'], ['tasks', '定时任务', 'clock'], ['sentinel', '全链哨兵', 'shield-check']];
    const ind = h('i', { class: 'atab-ind' });
    const btns = TABS.map(([id, label, ic]) => h('button', { class: 'atab', role: 'tab', 'data-t': id }, icon(ic), h('span', null, label)));
    const bar = h('div', { class: 'atabs', role: 'tablist', 'aria-label': '自动化' }, ind, btns);
    const body = h('div', { class: 'auto-body' });
    const page = h('div', { class: 'auto-page' }, h('div', { class: 'atabs-row' }, bar), body);
    // 指示条滑到选中的标签下面；第一次摆放不播动画
    const place = (animate) => {
        const on = btns.find(b => b.dataset.t === autoTab);
        if (!on)
            return;
        if (!animate)
            ind.style.transition = 'none';
        ind.style.width = `${on.offsetWidth}px`;
        ind.style.transform = `translateX(${on.offsetLeft}px)`;
        if (!animate) {
            void ind.offsetWidth;
            ind.style.transition = '';
        }
    };
    const show = (id, first) => {
        if (!first && id === autoTab)
            return;
        cleanupSentinelView();
        autoTab = id;
        S.autoTab = id;
        tasksRefresh = null;
        for (const b of btns) {
            b.classList.toggle('on', b.dataset.t === id);
            b.setAttribute('aria-selected', String(b.dataset.t === id));
        }
        if (!first)
            sidebar.render();
        place(!first);
        const holder = h('div');
        body.replaceChildren(holder);
        if (!first)
            enter(holder);
        if (id === 'workflows')
            void renderWorkflows(holder, wfHooks, { initialFilter: workflowInitFilter });
        else if (id === 'sentinel')
            sentinelDispose = createSentinelHubView(holder, {
                initialTab: sentinelInitTab,
                projectId: currentLoc() || '',
                onOpenGoal: (_sid, g) => goalDialog(g, goalHooks),
            });
        else
            void renderTasks(holder, pageHooks).then(r => (tasksRefresh = r));
    };
    for (const b of btns)
        b.addEventListener('click', () => show(b.dataset.t));
    scroller.replaceChildren(page);
    if (shown('automation'))
        enter(page);
    show(autoTab, true);
}
function renderAll() {
    sidebar.render();
    if (S.screen === 'projects' || S.screen === 'automation')
        go(S.screen);
}
let startPage = null;
function renderHome() {
    const loc = S.homeCwd || '';
    const wmode = currentWorkspaceMode();
    const wdom = currentWorkDomain();
    const wdomMeta = WORK_DOMAIN_MODES.find(m => m.id === wdom) ?? WORK_DOMAIN_MODES[0];
    const isChat = wmode === 'chat';
    homeLabel.textContent = isChat ? '对话' : '工作台';
    const key = JSON.stringify([loc, wmode, wdom, S.prefs?.securityScope]);
    // Changing a theme, zoom or sidebar preference must not remount the editor
    // or reset focus/filter state. A new project creates a new page owner.
    if (S.screen === 'home' && startPage?.el.isConnected && startPage.key === key) {
        startPage.update(S.sessions);
        composer.sync();
        syncComposerModePlaceholder();
        return;
    }
    S.screen = 'home';
    composer.clearWfHint();
    composer.hidePopup();
    chatFlagTicker.hide();
    turnNav.hide();
    renderTopForPage('');
    dock.hidden = true;
    swapDraft('home');
    const workGuardPill = !isChat && wdom === 'security'
        ? h('button', {
            type: 'button',
            class: `start-guard is-security${S.prefs?.securityScope ? ' armed' : ''}`,
            title: S.prefs?.securityScope ? `当前攻防授权范围（RoE）：${S.prefs.securityScope}（点击修改）` : '点击设定攻防授权靶标范围（RoE Scope）',
            onclick: () => void openSecurityScopeDialog(),
        }, h('i', { class: 'gp-dot' }), icon('shield'), h('span', null, S.prefs?.securityScope ? `RoE: ${S.prefs.securityScope}` : '设 RoE 范围'))
        : !isChat && wdom === 'forensics'
            ? h('span', { class: 'start-guard is-forensics armed', title: '电子取证只读护栏已生效：禁止直接覆写/篡改原始检材文件' }, h('i', { class: 'gp-dot' }), icon('shield-check'), h('span', null, '只读写保护'))
            : !isChat && wdom === 'ir'
                ? h('button', {
                    type: 'button',
                    class: 'start-guard is-ir armed',
                    title: '应急响应遏制护栏已生效（NIST SP 800-61r3）：杀进程 / 防火墙封禁 / 禁用账号 / 停服务 / 重启等高影响动作强制人工审批，严禁清空日志与证据',
                    onclick: () => openSettings('ir'),
                }, h('i', { class: 'gp-dot' }), icon('pulse'), h('span', null, '遏制审批 HITL'))
                : null;
    // 0.99.12：只留项目和领域护栏；工具箱在左边图标栏「扩展」，目标 / 探索在输入框「+」菜单（会话里也一样能用）
    const homeRecoverySlot = h('section', { class: 'home-recovery', hidden: true, 'aria-label': '任务提醒' });
    const page = createStartWorkspace({
        loc, user: S.boot.user?.length <= 16 ? S.boot.user : '',
        chat: isChat, domain: wdomMeta, modes: WORK_DOMAIN_MODES,
        cards: isChat ? CHAT_HOME_CARDS : wdomMeta.cards,
        guard: workGuardPill, editor: composer.el, recovery: homeRecoverySlot, mcpPaused: !!S.homeOptions?.mcpPaused,
        mcpExcluded: S.homeOptions?.mcpExcluded?.length,
        hooks: {
            project: anchor => workspaceMenu(anchor, {
                current: loc,
                pick: l => {
                    if (!anchor.isConnected || l === loc) return;
                    S.homeCwd = l;
                    renderHome();
                    void composer.refreshCommands();
                },
                openFolder: () => void pickProject(true, () => anchor.isConnected && S.screen === 'home' && S.homeCwd === loc),
                addServer: () => openSettings('connections'),
            }),
            domain: next => void setWorkDomain(next),
            inbox: showInbox,
            open: id => void openSession(id),
            runSetup: showRunSetup,
            brief: () => openHomeBrief({ workspaceMode: wmode, workDomain: wdom,
                getInput: () => S.screen === 'home' && draftKey === 'home' ? composer.ta : null }),
            tools: showToolSetup,
            team: () => openTeamWorkbench('board'),
            trajectory: () => openTeamWorkbench('trajectory'),
            archStudio: openArchStudio,
            appearance: anchor => openStudioAppearance(anchor),
            challenge: () => openChallengeHub(challengeHubHooks),
            search: openSearch,
            workflows: () => go('workflows', isChat ? 'chat' : wdom === 'auto' ? 'work' : wdom),
            templates: project => call('workflows.list', project),
            start: card => {
                if (card.workflowId) return void runWorkflowByName(card.workflowId, card.domain, card.exact);
                if (!card.prompt) return;
                composer.setText(appendStarter(composer.ta.value, card.prompt), composer.atts);
                composer.ta.dispatchEvent(new Event('input', { bubbles: true }));
                composer.focus();
            },
        },
    });
    startPage = { ...page, key };
    scroller.replaceChildren(page.el);
    page.update(S.sessions);
    refreshInbox();
    void refreshRecovery().catch(() => {});
    // 回到首页时工作台跟着换成首页状态（不再停留在上一条会话的内容）
    panel.drawTabs();
    if (panel.isOpen)
        void panel.render();
    shown('home');
    studioStatusBar.update({ view: null, loc, version: S.boot?.version || '' });
    composer.sync();
    syncComposerModePlaceholder();
    syncWsOpenSplit(loc, isRemote(loc), false);
    if (composer.ta.value) composer.scheduleWfHint();
    composer.focus();
}
// ───────── 顶栏 ─────────
// Only a displayed page changes the recovery location. A background peek,
// a failed open or a late response must not move it.
let reportedLocation;
function reportLocation(sid) {
    if (reportedLocation === sid) return;
    reportedLocation = sid;
    void call('session.visible',sid).catch(() => {
        if (reportedLocation === sid) reportedLocation = undefined;
    });
}
function renderTopForPage(title) {
    startPage = null;
    reading.detach();
    stopReturn();
    setFocusMode(false);
    focusBtn.hidden = true;
    reportLocation(null);
    refreshPlanMenu(null, null);
    openSeq++;
    statusBar.hidden = true;
    titleBtn.hidden = !title;
    titleBtn.title = title || '';
    titleBtn.replaceChildren(h('span', null, title));
    titleBtn.onclick = null;
    wsBtn.hidden = true;
    crumbSep.hidden = true;
    subagentChat?.onSessionSwitch(null);
    for (const el of [domainPill, teamPill, cachePill, subagentsPill, challengeBtn, kbBtn, wpBtn, stepsPill, viewBtn, shareBtn, runPill, topSep, wsOpenSplit, termBtn, panelBtn, topDock])
        el.hidden = true;
    if (panel.isOpen) {
        panel.hide({ silent: true });
        layout.classList.remove('panel-open');
    }
    workspace?.apply();
    syncPanelBtn();
    syncRunTimer(false);
}
/** 顶栏运行状态：等你确认 / 回答优先；运行中显示当前动作和已运行时间。点一下跳到对应位置 */
function paintRunObservation(v) {
    const computer = activeComputer(v);
    const stopping = stoppingSids.has(v?.sid);
    const step = computer && !stopping ? computerStep(computer) : null;
    const phase = step?.index >= 0 ? (step.index + 1) + '/' + step.steps.length : '';
    computerPhase.hidden = !phase;
    if (computerPhase.textContent !== phase) computerPhase.textContent = phase;
    const info = computer ? {
        text: stopping ? '正在停止电脑操作 · 消息队列已暂停' :
            computerAction(computer) + ' · ' + step.text.replace(/^Freefall · /, ''),
        detail: '接管会中断当前运行并暂停消息队列。在 JANUS 中也可按 Ctrl+.',
    } : runObservation(v);
    runObservationEl.hidden = !info;
    if (!info) return;
    runObservationEl.classList.toggle('computer-active', Boolean(computer));
    runObservationCopy.setAttribute('aria-live', computer ? 'polite' : 'off');
    runObservationStop.title = computer ? info.detail : '';
    runObservationEl.dataset.sid = v.sid;
    runObservationEl.title = info.detail;
    if (runObservationCopy.textContent !== info.text) runObservationCopy.textContent = info.text;
    const label = computer ? (stopping ? '强制停止' : '接管') :
        stopping ? '再次点击强制停止' : v.state.workflow?.active ? '停止工作流' : '停止本轮';
    if (runObservationStop.textContent !== label) runObservationStop.textContent = label;
}
function paintRun(v) {
    paintRunObservation(v);
    const waiting = v ? v.perms.length + v.questions.length : 0;
    runPill.hidden = !waiting && !busy(v);
    if (runPill.hidden)
        return syncRunTimer(false);
    if (waiting) {
        paintRunPill('run-pill no-drag wait', v.perms.length ? '等你确认' : '等你回答', waiting > 1 ? waiting : null);
        runPill.title = '有操作在等你处理——点击跳到输入框上方的确认卡片';
        runPill.onclick = () => toBottom();
    }
    else {
        const cur = currentRunTool(v.items);
        const wf = v.state.workflow?.active ? v.state.workflow : null;
        const wfStep = wf ? wf.steps?.[wf.index] : null;
        const wfPhase = typeof (wf?.phase ?? wf?.status) === 'string' ? String(wf.phase ?? wf.status).trim().toLowerCase() : '';
        const wfResumed = Boolean(wf && (['resumed','resuming'].includes(wfPhase) || ['resumed','resuming'].includes(wfStep?.status)));
        const wfStarting = Boolean(wf && (wfPhase === 'starting' || (!wfResumed && wf.steps?.length && wf.steps.every(s => !s.status || s.status === 'pending' || s.status === 'starting'))));
        // 0.99.8：模型还在写长参数时，顶栏和草稿卡说同一件事
        const wfWhat = wfStarting
            ? '正在启动工作流'
            : wfResumed
                ? `断点恢复${wfStep?.title ? ` · ${wfStep.title}` : ''}`
                : wfStep?.title ? `工作流 · ${wfStep.title}` : '工作流运行中';
        const what = cur ? toolVerb(cur.name) ?? `正在使用${toolName(cur.name)}` : v.draft ? draftVerb(v.draft.name) : wf ? wfWhat : v.state.running ? (v.state.status || '会话运行中') : '工作流运行中';
        paintRunPill('run-pill no-drag', what, v.started ? fmtElapsed(Date.now() - v.started) : null);
        runPill.title = cur?.name === 'Computer' ? computerAction(cur) : cur?.label ? `${what}：${cur.label}` : what;
        runPill.onclick = cur ? () => transcript.reveal(cur.id) : () => toBottom();
    }
    syncRunTimer(!waiting && !document.hidden);
}
function paintRunPill(cls, what, tail) {
    if (runPill.className !== cls)
        runPill.className = cls;
    if (runPill.firstChild !== runPillDot || runPillDot.nextSibling !== runPillWhat)
        clear(runPill, runPillDot, runPillWhat);
    if (runPillWhat.textContent !== what)
        runPillWhat.textContent = what;
    if (tail == null) {
        runPillT.remove();
        return;
    }
    const t = String(tail);
    if (runPillT.textContent !== t)
        runPillT.textContent = t;
    if (runPillWhat.nextSibling !== runPillT)
        runPill.append(runPillT);
}
let runTimer = 0;
function syncRunTimer(on) {
    if (on && !runTimer)
        runTimer = setInterval(() => {
            const v = currentView();
            if (document.hidden || !busy(v) || v.perms.length || v.questions.length)
                return syncRunTimer(false);
            // Elapsed time is the only pill field which changes without an event.
            // Do not search the entire transcript or recreate listeners on a tick.
            if (v.started && runPillT.isConnected) {
                const age = fmtElapsed(Date.now() - v.started);
                if (runPillT.textContent !== age) runPillT.textContent = age;
            }
            paintRunObservation(v);
        }, 1000);
    else if (!on && runTimer) {
        clearInterval(runTimer);
        runTimer = 0;
    }
}
/** 计划卡：订阅当前视图的快照，不把普通会话推进当作恢复工作流。 */
let livePlan = null;
const planIcons = {'完成':'check','进行中':'play','启动中':'play','恢复中':'refresh','等待确认':'pin','失败':'x','已停止':'stop','已取消':'stop','已暂停':'stop','已中断':'stop','已跳过':'right'};
function planItems(p) {
    const details = () => togglePanel('tasks', true);
    return [{header:p.header},
        ...(p.kind === 'activity' ? [{header:p.note}] : []),
        ...p.rows.map(r => ({label:r.text, icon:planIcons[r.word] || 'dot', desc:r.word, onClick:details})),
        ...(p.note && p.kind !== 'activity' ? [{sep:true},{header:p.note}] : []),
        {sep:true}, {label:'在工作台查看过程', icon:'panel', desc:'Ctrl+J', onClick:details}];
}
function refreshPlanMenu(v, p) {
    if (!livePlan) return;
    if (!livePlan.popup.el.isConnected) { livePlan=null; return; }
    if (!p || v.sid!==livePlan.sid) { livePlan.popup.close(); livePlan=null; return; }
    const key = JSON.stringify([p.header,p.rows,p.note]);
    if (key !== livePlan.key) { livePlan.popup.update(planItems(p)); livePlan.key=key; }
}
function planMenu() {
    const v = currentView(), p = v && sessionProgress(v.state, v.items);
    if (!p) return void togglePanel('tasks', true);
    const popup = showMenu(toolbarAnchor(stepsPill), planItems(p), {width:360, alignRight:true});
    livePlan = {sid:v.sid, popup, key:JSON.stringify([p.header,p.rows,p.note])};
}
function syncViewBtn() {
    const cur = VIEWS.find(x => x.id === (S.prefs.view ?? 'normal')) ?? VIEWS[0];
    const flt = TRANSCRIPT_FILTERS.find(f => f.id === transcript.filterMode) ?? TRANSCRIPT_FILTERS[0];
    const lbl = flt.id !== 'all' ? `${cur.label} · ${flt.short}` : cur.label;
    viewBtn.replaceChildren(icon(cur.icon), h('span', { class: 'lbl' }, lbl));
    viewBtn.title = `对话视图：${cur.label}${flt.id !== 'all' ? ` · 筛选：${flt.label}` : ''}（Ctrl+O 轮换视图 / Alt+E 跳报错 / Ctrl+/ 快捷键）`;
    viewBtn.classList.toggle('on', cur.id !== 'normal' || flt.id !== 'all');
}
function jumpTranscriptError(dir = 1) {
    if (S.screen !== 'session') return toast('请先打开一个会话');
    const res = transcript.jumpError(dir);
    if (!res.total) return toast('当前会话没有报错或被拦截记录', 'info', 2200);
    toast(`报错定位：第 ${res.index} / ${res.total} 条（Alt+E 下一条 / Alt+Shift+E 上一条）`, 'info', 2400, 'errjump');
}
function prepareTurnJump() {
    reading.release();
    if (['code', 'errors'].includes(transcript.filterMode)) {
        transcript.setFilter('all');
        syncViewBtn();
    }
}
function jumpTranscriptTurn(dir = 1) {
    if (S.screen !== 'session') return toast('请先打开一个会话');
    prepareTurnJump();
    const res = transcript.jumpTurn(dir);
    if (!res.total) return toast('当前会话还没有用户提问轮次', 'info', 2000);
    toast(`轮次定位：第 ${res.index} / ${res.total} 轮（Alt+↑ / Alt+↓ 切换）`, 'info', 2000, 'turnjump');
}
function toggleAllTranscriptGroups(forceOpen) {
    if (S.screen !== 'session') return toast('请先打开一个会话');
    const anyOpen = transcript.groupList.some(g => g.open) || Boolean(transcript.el.querySelector('.think-card.open, details.notice-bundle[open]'));
    const want = forceOpen !== undefined ? Boolean(forceOpen) : !anyOpen;
    reading.hold();
    const res = transcript.setAllGroupsOpen(want);
    toast(res.changed ? (want ? `已展开 ${res.changed} 组过程、思考或通知` : `已折叠 ${res.changed} 组过程、思考或通知`) : (want ? '所有分组已处于展开状态' : '所有分组已处于折叠状态'), 'info', 2000, 'grpfold');
}
function showShortcuts() {
    openShortcutsModal({
        inbox: () => showInbox(),
        search: () => openSearch(),
        newSession: () => { closeSettings(); void newSession(); },
        find: () => openFind(),
        view: () => void setView(),
        runSetup: showRunSetup,
        focusMode: () => setFocusMode(!focusMode),
        jumpError: () => jumpTranscriptError(1),
        jumpTurn: () => jumpTranscriptTurn(-1),
        toggleGroups: () => toggleAllTranscriptGroups(),
        subagentChat: () => openSubagentChat(),
        teamWorkbench: () => openTeamWorkbench('board'),
        trajectoryWorkbench: () => openTeamWorkbench('trajectory'),
        deliverables: () => openInsightsModal('deliverables'),
        shield: () => openInsightsModal('shield'),
        defenseLab: () => openDefenseModal('deception'),
        instincts: () => openInsightsModal('instincts'),
        panel: () => togglePanel(),
        sidebar: () => setSidebar(!sidebarShown()),
        terminal: () => toggleTerminal(),
        model: () => composer.modelMenu(),
        project: () => void pickProject(S.screen !== 'session'),
        settings: () => openSettings('general'),
        appearanceStudio: () => openStudioAppearance(rail.btns.get('theme')),
        quickWp: () => openOrQuickExportWp('', true),
        contextHud: () => openContextHud(),
        exportWp: () => openOrQuickExportWp('', false),
        challengeHub: () => openChallengeHub(challengeHubHooks, 'drop'),
        sapperKb: () => openSapperModal('kb'),
        sapperBlindspot: () => openSapperModal('blindspot'),
        sapperReasoning: () => openSapperModal('reasoning'),
        prune: () => void pruneTools(),
        compact: () => void compact(),
        diff: () => togglePanel('changes', true),
    });
}
function viewMenu() {
    const cur = S.prefs.view ?? 'normal';
    const curFilter = transcript.filterMode || 'all';
    showMenu(toolbarAnchor(viewBtn), [
        { header: '对话视图' },
        { label: '运行方案…', icon: 'sliders', desc: 'F8', onClick: showRunSetup },
        { label: '专注模式', icon: 'eye', checked: focusMode, desc: 'F9', onClick: () => setFocusMode(!focusMode) },
        ...VIEWS.map(x => ({ label: x.label, sub: x.sub, icon: x.icon, checked: x.id === cur, onClick: () => void setView(x.id) })),
        { sep: true },
        { header: '消息聚焦筛选' },
        ...TRANSCRIPT_FILTERS.map(f => ({
            label: f.label,
            icon: f.id === 'errors' ? 'alert' : f.id === 'code' ? 'code' : f.id === 'answers' ? 'spark' : 'list',
            checked: f.id === curFilter,
            onClick: () => {
                reading.release();
                transcript.setFilter(f.id);
                syncViewBtn();
                toast(f.id === 'all' ? '已恢复显示全部消息' : `对话筛选：${f.label}`, 'info', 2000);
            },
        })),
        { sep: true },
        { label: '跳到下一条报错', icon: 'target', desc: 'Alt+E', onClick: () => jumpTranscriptError(1) },
        { label: '跳到上一轮提问', icon: 'up', desc: 'Alt+↑', onClick: () => jumpTranscriptTurn(-1) },
        { label: '全部折叠 / 展开过程、思考与通知', icon: 'list', desc: 'Alt+C', onClick: () => toggleAllTranscriptGroups() },
        { label: '轮换视图', icon: 'refresh', desc: 'Ctrl+O', onClick: () => void setView() },
        { label: '快捷键与指令速查…', icon: 'book', desc: 'Ctrl+/', onClick: () => showShortcuts() },
    ], { width: 300, alignRight: true });
}
/** 切换对话视图；不传参数时按 标准 → 详细 → 精简 轮换 */
async function setView(view) {
    const cur = S.prefs.view ?? 'normal';
    const next = view ?? VIEWS[(VIEWS.findIndex(x => x.id === cur) + 1) % VIEWS.length].id;
    reading.hold();
    S.prefs = { ...S.prefs, view: next };
    applyAppearance(S.prefs);
    syncViewBtn();
    if (S.screen === 'session') {
        transcript.applyView();
        if (pinned) scheduleFollowBottom();
    }
    if (!view)
        toast(`对话视图：${VIEWS.find(x => x.id === next)?.label}`, 'info', 1600, 'view');
    try {
        S.prefs = await call('prefs.set', { view: next });
    }
    catch (e) {
        errorToast(e);
    }
}
function syncTopDomainPill() {
    if (S.screen !== 'session' || !currentView()) {
        domainPill.hidden = true;
        return;
    }
    const wmode = currentWorkspaceMode();
    const wdom = currentWorkDomain();
    const meta = WORK_DOMAIN_MODES.find(m => m.id === wdom) ?? WORK_DOMAIN_MODES[0];
    const scope = S.prefs?.securityScope?.trim() || '';
    domainPill.hidden = false;
    if (wmode === 'chat') {
        domainPill.title = '当前为 Chat 日常助手模式（点击切换模式或打开效率工具箱）';
        clear(domainPill, h('i', { class: 'tdp-dot' }), h('span', { class: 'tdp-lbl' }, 'Chat 日常'), icon('down'));
    }
    else {
        const guardTag = wdom === 'forensics'
            ? ' · 只读'
            : wdom === 'ir'
                ? ' · 遏制保护'
                : wdom === 'security'
                    ? (scope ? ' · RoE' : '')
                    : '';
        domainPill.title = wdom === 'forensics'
            ? 'Work · 电子取证模式（原始检材只读写保护已生效，点击切换模式或打开工具箱）'
            : wdom === 'ir'
                ? 'Work · 应急响应模式（NIST 800-61r3 遏制前人工审批与防删日志护栏已生效，点击切换模式或打开工具箱）'
                : wdom === 'security'
                    ? (scope ? `Work · 攻防安全模式（RoE 范围：${scope}，点击修改或切换）` : 'Work · 攻防安全模式（点击设定 RoE 靶标范围或切换）')
                    : `${meta.tag}（点击在会话中热切换领域模式）`;
        clear(domainPill, h('i', { class: 'tdp-dot' }), h('span', { class: 'tdp-lbl' }, `${meta.label}${guardTag}`), icon('down'));
    }
    domainPill.onclick = () => {
        const curMode = currentWorkspaceMode();
        const curDom = currentWorkDomain();
        const curScope = S.prefs?.securityScope?.trim() || '';
        const items = [
            { header: '会话内热切换 Work 领域模式（不失效静态缓存）' },
            ...WORK_DOMAIN_MODES.map(m => ({
                label: m.tag,
                icon: m.icon,
                checked: curMode === 'work' && curDom === m.id,
                onClick: () => void setWorkDomain(m.id),
            })),
            { label: 'Chat · 日常助手', icon: 'spark', checked: curMode === 'chat', onClick: () => void setWorkspaceMode('chat') },
            { sep: true },
            { header: '当前方向快捷能力' },
        ];
        if (curMode === 'chat') {
            items.push({ label: '打开 Chat 效率工具箱（MarkItDown / Typst / Whisper）', icon: 'spark', onClick: () => openSettings('daily') });
        }
        else if (curDom === 'security') {
            items.push(
                { label: curScope ? `修改 RoE 授权范围（当前：${curScope}）` : '设置攻防授权靶标范围（RoE Scope）…', icon: 'shield', onClick: () => void openSecurityScopeDialog() },
                { label: '打开攻防安全工具箱（Nmap / Nuclei / SQLMap / Trivy）', icon: 'target', onClick: () => openSettings('security') },
            );
        }
        else if (curDom === 'forensics') {
            items.push(
                { label: '原始检材只读写保护已激活（禁止覆写原件）', icon: 'shield-check', disabled: true, onClick() { } },
                { label: '打开电子取证工具箱（EZTools / 检材检索库 / 挂载）', icon: 'shield', onClick: () => openSettings('forensics') },
            );
        }
        else if (curDom === 'ir') {
            items.push(
                { label: 'NIST 800-61r3 遏制前人工审批护栏已生效', icon: 'pulse', disabled: true, onClick() { } },
                { label: '打开应急响应工具箱（osquery / Sigma / Zircolite / Loki）', icon: 'pulse', onClick: () => openSettings('ir') },
            );
        }
        else {
            items.push(
                { label: '新建隔离 Git Worktree 会话…', icon: 'branch', desc: '/worktree', onClick: () => void newWorktree(currentLoc()) },
                { label: '打开编程开发工具箱（Rust 引擎 / Biome / Semgrep）', icon: 'code', onClick: () => openSettings('coding') },
            );
        }
        showMenu(toolbarAnchor(domainPill), items, { width: 320 });
    };
}
function renderTop(v) {
    const st = v.state;
    titleBtn.hidden = false;
    titleBtn.title = st.title ? `${st.title} · 会话菜单` : '会话菜单';
    titleBtn.replaceChildren(h('span', null, st.title), icon('down'));
    titleBtn.onclick = () => sessionMenu();
    syncTopDomainPill();
    // 工作位置：项目名 / 服务器、分支
    wsBtn.hidden = false;
    crumbSep.hidden = false;
    wsBtn.title = `${locLabel(st.cwd)}${st.remote ? `\n${st.remote.label} · ${st.remote.connected ? '已连接' : '未连接'}` : ''}`;
    clear(wsBtn, st.remote ? h('span', { class: `st ${st.remote.connected ? 'on' : ''}` }) : null, icon(st.remote ? 'server' : 'folder'), h('span', null, st.remote ? `${st.remote.name}:${locName(st.cwd)}` : locName(st.cwd)), st.branch ? h('span', { class: 'br' }, icon('branch'), st.branch) : null);
    wsBtn.onclick = () => wsMenu(st);
    const showSpecialized = currentWorkspaceMode() === 'work' && currentWorkDomain() === 'security';
    challengeBtn.hidden = !showSpecialized;
    syncChallengeBtn();
    kbBtn.hidden = !showSpecialized;
    wpBtn.hidden = !showSpecialized;
    // 进度：使用和菜单相同的来源，不再让暂停快照盖住会话的新计划。
    const progress = sessionProgress(st, v.items);
    refreshPlanMenu(v, progress);
    stepsPill.hidden = !progress;
    const w = progress?.kind === 'workflow' ? progress.wf : null;
    stepsPill.classList.toggle('wf', Boolean(w?.active));
    stepsPill.classList.toggle('wf-resumed', w?.title === '恢复中');
    stepsPill.classList.toggle('wf-failed', w?.title === '失败');
    stepsPill.classList.toggle('wf-stopped', Boolean(w && !w.active && !w.finished && w.title !== '失败'));
    if (progress) {
        const glyph = w ? (w.active ? 'flow' : w.finished ? 'check' : w.title === '失败' ? 'alert' : 'stop') : progress.kind === 'activity' ? 'pulse' : 'list';
        stepsPill.replaceChildren(icon(glyph), h('span', {class:'long'}, progress.label), h('span', {class:'short'}, progress.short),
            ...(progress.total ? [h('span', {class:'mini'}, h('i', {style:`width:${progress.done/progress.total*100}%`}))] : []));
        stepsPill.title = progress.hint;
        stepsPill.setAttribute('aria-label', progress.hint);
    }
    // 联网
    syncSubagentsPill(v);
    syncTeamAndCachePills(v);
    syncWsOpenSplit(st.cwd, Boolean(st.remote), true);
    topDock.hidden = false;
    shareBtn.hidden = false;
    shareBtn.onclick = () => shareMenu(v);
    viewBtn.hidden = false;
    viewBtn.onclick = () => viewMenu();
    syncViewBtn();
    topSep.hidden = false;
    termBtn.hidden = false;
    termBtn.classList.toggle('on', !terminal.el.hidden);
    termBtn.setAttribute('aria-pressed', String(!terminal.el.hidden));
    panelBtn.hidden = false;
    syncPanelBtn();
    // 顶部状态条：模型 · 上下文占用 · 自主度 · 思考力度
    statusBar.hidden = false;
    const modeInfo = MODES.find(m => m.id === st.mode);
    const pct = st.contextWindow ? Math.round(((st.lastContext ?? 0) / st.contextWindow) * 100) : null;
    const effL = st.effort ? (EFFORT_LABEL[st.effort] ?? st.effort) : null;
    statusBar.replaceChildren(...[h('span', { class: 'sb-seg', title: `模型：${st.model ?? '未设置'}` }, icon('spark'), h('span', null, modelLabel(st.model))), pct != null ? h('span', { class: `sb-seg${pct > 70 ? ' hot' : ''}`, title: `上下文 ${fmtTokens(st.lastContext ?? 0)} / ${fmtTokens(st.contextWindow)}（${pct}%）` }, h('i', { class: 'sb-dot' }), h('span', null, `上下文 ${pct}%`)) : null, modeInfo ? h('span', { class: 'sb-seg', title: `自主度：${modeInfo.label}` }, icon(modeInfo.icon), h('span', null, modeInfo.short)) : null, st.caseName ? h('span', { class: 'sb-seg', title: `当前案件：${st.caseDir}` }, icon('target'), h('span', null, `案件 ${st.caseName}`)) : null, effL ? h('span', { class: 'sb-seg', title: `思考力度：${effL}` }, h('span', { class: 'sb-k' }, '思考'), h('span', null, effL)) : null].filter(node => node != null));
}
/** 上下文的组成（/context） */
function wsMenu(st) {
    const remote = Boolean(st.remote);
    showMenu(toolbarAnchor(wsBtn), [
        { header: locLabel(st.cwd) },
        ...(st.remote ? [{ label: st.remote.connected ? `已连接 ${st.remote.label}` : `未连接 ${st.remote.label}`, icon: 'server', disabled: true, onClick() { } }] : []),
        { label: '在这个项目里新建会话', icon: 'plus', onClick: () => void newSession(st.cwd) },
        { label: '编辑项目说明（SOLO.md）…', icon: 'file', onClick: () => void editInstructions(st.cwd) },
        { sep: true },
        ...(remote ? [] : [{ label: '在资源管理器中打开', icon: 'folder', onClick: () => void call('shell.open', st.cwd) }]),
        { label: remote ? '用编辑器打开（Remote-SSH）' : '用编辑器打开', icon: 'code', onClick: () => void act(() => call('shell.editor', st.cwd)) },
        { label: '打开终端', icon: 'terminal', desc: 'Ctrl+`', onClick: () => toggleTerminal(true) },
    ], { width: 290 });
}
function shareMenu(v) {
    showMenu(toolbarAnchor(shareBtn), [
        { label: '复制为 Markdown', icon: 'copy', onClick: () => void act(async () => copyText(await call('session.markdown', v.sid))) },
        { label: '复核此会话的行动…', icon: 'history', onClick: () => openSettings('audit', { sessionId: v.sid }) },
        { label: '导出某个题目 WP…', icon: 'book', onClick: () => openChallengeWriteupModal(v.sid) },
        { label: '导出会话…', icon: 'download', onClick: () => void exportMd(v.sid) },
        { label: '分叉为新会话', icon: 'fork', onClick: () => void fork(v.sid) },
    ], { width: 220 });
}
// ───────── 底部 ─────────
/** 确认改文件时先给你看要改成什么样（Edit：删掉 / 加上的内容；Write：新文件的开头） */
function permPreview(p) {
    const inp = (p.input ?? {});
    const lines = [];
    let truncated = false;
    const edits = p.tool === 'Edit' && Array.isArray(inp.edits) ? inp.edits : null;
    if (edits?.length) {
        // 一次改多处：每处之间空一行
        edits.forEach((e, i) => {
            if (i)
                lines.push({ t: '…', s: '' });
            for (const s of String(e.old_string ?? '').split('\n'))
                lines.push({ t: '-', s });
            for (const s of String(e.new_string ?? '').split('\n'))
                lines.push({ t: '+', s });
        });
    }
    else if (p.tool === 'Edit' && typeof inp.old_string === 'string') {
        for (const s of inp.old_string.split('\n'))
            lines.push({ t: '-', s });
        for (const s of String(inp.new_string ?? '').split('\n'))
            lines.push({ t: '+', s });
    }
    else if (p.tool === 'Write' && typeof inp.content === 'string') {
        const all = inp.content.split('\n');
        truncated = all.length > 40;
        for (const s of all.slice(0, 40))
            lines.push({ t: '+', s });
    }
    else
        return null;
    if (lines.length > 120) {
        lines.length = 120;
        truncated = true;
    }
    const added = lines.filter(l => l.t === '+').length;
    return h('div', { class: 'ask-diff' }, renderDiff({ path: String(inp.file_path ?? ''), added, removed: lines.length - added, lines, truncated }, { head: false }));
}
function renderDock(v) {
    if (v && v === currentView()) {
        paintRun(v);
        flowStepper.update(v.state?.flowState, { running: busy(v) });
        dock.classList.toggle('is-agent-running', Boolean(busy(v)));
        studioStatusBar.update({ view: v, running: busy(v), waiting: Boolean(v.asks?.size), loc: v.state?.cwd || currentLoc(), version: S.boot?.version || '' });
    }
    // 待确认的权限、模型的提问（同一张卡片原地保留：后台子 Agent 刷新状态时，你打到一半的字和焦点不会被冲掉）
    syncAsks(v);
    // 内部实现说明
    renderQueueAndHints(v);
}
/** 0.81：确认 / 提问卡片按 id 复用，只在卡片增减时动 DOM（替换节点会让正在输入的框失焦、内容丢失） */
const askCards = new Map();
const promptReads = new PromptSnapshotReads();
const readPromptSnapshot = (method,sid) => promptReads.read(sid,()=>call(method,sid));
// 只保存当前窗口、同一待答问题的文字。视图被回收时一起释放；授权卡不参与。
const questionDrafts = new WeakMap();
const cardDrafts = new WeakMap();
function reconcileQuestionDrafts(v, previous = v) {
    if (!v) return;
    const old = previous?.sid === v.sid ? questionDrafts.get(previous) : null;
    const drafts = new Map();
    for (const q of v.questions ?? []) {
        // 快照可能只更新倒计时。题干、选项或提示变化则视为新问题。
        const signature = JSON.stringify([q.question, q.options, q.placeholder]);
        const prior = old?.get(q.qid);
        drafts.set(q.qid, prior?.signature === signature ? prior : { signature, text: '' });
    }
    questionDrafts.set(v, drafts);
    return drafts;
}
function syncAsks(v) {
    const drafts = reconcileQuestionDrafts(v);
    const want = [...(v?.perms ?? []).map(p => [`p:${v.sid}:${p.pid}`, () => permCard(v, p)]),
        ...(v?.questions ?? []).map(q => [`q:${v.sid}:${q.qid}`, () => questionCard(v, q), drafts.get(q.qid)])];
    const keys = new Set(want.map(([k]) => k));
    for (const [k, el] of askCards)
        if (!keys.has(k)) {
            el.remove();
            askCards.delete(k);
        }
    let prev = null;
    for (const [k, make, draft] of want) {
        let el = askCards.get(k);
        if (!el || cardDrafts.get(el) !== draft) {
            el?.remove();
            el = make();
            if (draft) {
                cardDrafts.set(el, draft);
                const input = el.querySelector('input');
                input.value = draft.text; // 不触发 input、倒计时暂停、聚焦或提交
                input.addEventListener('input', () => {
                    if (askCards.get(k) === el) draft.text = input.value;
                });
            }
            askCards.set(k, el);
        }
        const slot = prev ? prev.nextSibling : asksEl.firstChild;
        if (el !== slot)
            asksEl.insertBefore(el, slot);
        prev = el;
    }
}
/** 0.99.17：每张确认卡片第一次显示出来的时间（快捷键防误触用；卡片可能从事件或重新同步两条路进来，按显示时间算才准） */
const permShownAt = new Map();
function permCard(v, p) {
    if (!permShownAt.has(`${v.sid}:${p.pid}`))
        permShownAt.set(`${v.sid}:${p.pid}`, Date.now());
    if (permShownAt.size > 500)
        permShownAt.delete(permShownAt.keys().next().value);
    {
        const fb = h('input', { class: 'input', placeholder: '或者告诉 JANUS 该怎么做（回车发送）' });
        const sid = v.sid, pid = p.pid, rule = p.alwaysRule;
        const display = permissionDisplay(p, v.state.remote?.name);
        const computer = p.tool === 'Computer';
        const canRemember = computer ? rule === 'Computer(desktop)' && !v.state.remote
            : typeof rule === 'string' && !!rule.trim();
        let reviewOpen = false;
        const live = () => {
            const current = currentView();
            return S.screen === 'session' && current?.sid === sid && card.isConnected
                && askCards.get(`p:${sid}:${pid}`) === card
                && canRemember && (!computer || !current.state.remote)
                && current.perms.some(x => x.pid === pid && x.tool === p.tool && x.alwaysRule === rule);
        };
        const closeReview = (restoreFocus = false) => {
            if (!reviewOpen) return;
            reviewOpen = false; review.hidden = true;
            delete card.dataset.scopeReview;
            openRule.setAttribute('aria-expanded', 'false');
            if (restoreFocus && card.isConnected) openRule.focus();
        };
        const answer = (a) => {
            submitAskReply('p', sid, pid, card, () => {
                closeReview();
                return call('chat.permission', sid, pid, a);
            });
        };
        const openRule = canRemember ? h('button', { type: 'button', class: 'btn sm', 'data-testid': 'perm-scope-open',
            'aria-expanded': 'false', title: '先查看匹配规则，再确认是否授权本会话',
            onclick: () => {
                if (reviewOpen || card.dataset.permAnswered || !live()
                    || document.querySelector('.ask.perm[data-scope-review="open"]')) return;
                reviewOpen = true; review.hidden = false; card.dataset.scopeReview = 'open';
                openRule.setAttribute('aria-expanded', 'true'); cancel.focus();
            } }, p.canDirect === true ? '按规则允许…' : '本次会话都允许') : null;
        const cancel = canRemember ? h('button', { type: 'button', class: 'btn sm', 'data-testid': 'perm-scope-cancel',
            onclick: () => closeReview(true) }, '取消') : null;
        const confirm = canRemember ? h('button', { type: 'button', class: 'btn sm', 'data-testid': 'perm-scope-confirm',
            onclick: () => {
                if (!reviewOpen || card.dataset.permAnswered || !live()) { closeReview(); return; }
                answer('always');
            } }, '确认本会话规则') : null;
        const review = canRemember ? h('div', { class: 'scope-review', hidden: true, role: 'group', 'aria-label': '核对本会话授权范围', 'data-testid': 'perm-scope-review' },
            h('p', null, computer
                ? '仅限本会话。允许 JANUS 操作本机窗口、截屏、识别屏幕文字和使用鼠标键盘，符合范围的待处理与后续请求将直接执行。关闭「电脑操作」开关即可撤销。截图和识别文字可能发送给模型。直接读取剪贴板、打开或关闭程序的指令仍需确认。点击和组合键也可能改变应用状态。'
                : '仅本会话有效。匹配此规则的待处理和后续请求可能不再逐次询问。'),
            h('pre', { 'data-testid': 'perm-scope-rule' }, display.alwaysRule),
            cancel, confirm) : null;
        fb.addEventListener('keydown', e => {
            if (e.key === 'Enter' && !e.isComposing && fb.value.trim())
                answer({ feedback: fb.value.trim() });
        });
        const verb = p.tool === 'Edit' || p.tool === 'Write' ? '修改文件' : p.tool === 'Bash' || p.tool === 'PowerShell' ? '运行命令' : p.tool === 'WebFetch' ? '访问网页' : p.tool === 'Browser' ? '操作浏览器' : computer ? '操作电脑' : `使用 ${display.tool}`;
        const allowOnce = h('button', { class: 'btn primary sm', 'data-once-answer': 'yes', onclick: () => answer('yes') }, '允许', h('span', { class: 'kbd' }, 'Y'));
        const denyOnce = h('button', { class: 'btn sm ghost', 'data-once-answer': 'no', onclick: () => answer('no') }, '拒绝', h('span', { class: 'kbd' }, 'N'));
        const canDirect = req => !computer && req.canDirect === true && !req.danger;
        const direct = canDirect(p) ? h('button', {
            class: 'btn sm', type: 'button', 'data-testid': 'perm-direct',
            title: '允许当前和排队中的普通本地命令，后续普通命令直接运行。仍保留危险和敏感操作确认。',
            onclick: () => {
                if (currentView()?.perms?.some(req => req.pid === pid && canDirect(req))) answer('direct');
            },
        }, '本会话命令直行') : null;
        const progress = replyProgress();
        const card = h('div', { class: 'ask perm', tabindex: '0', role: 'group',
            'aria-label': '权限确认：' + display.label + '。聚焦卡片后按 Y 允许一次，N 拒绝。',
            'aria-keyshortcuts': 'Y N', 'data-sid': v.sid, 'data-pid': p.pid },
            h('div', { class: 'ask-title' }, icon('shield'), `允许 JANUS ${verb}？`,
                v.state.remote ? h('span', { class: 'badge' }, `在 ${display.remote} 上`) : null),
            h('div', { class: 'ask-label' }, display.label),
            display.note ? h('div', { class: 'ask-note' }, icon('shield-check'), display.note) : null,
            permPreview(display),
            display.danger ? h('div', { class: 'danger' }, icon('alert'), `注意：${display.danger}`) : null,
            display.masked ? h('div', { class: 'ask-mask' }, '已遮盖疑似凭据。执行和规则匹配仍使用原值。') : null,
            h('details', null, h('summary', null, '显示完整输入'), h('pre', null, JSON.stringify(display.input, null, 2))),
            h('div', { class: 'actions' }, allowOnce, openRule, direct, denyOnce,
                h('span', { class: 'rule' }, '聚焦卡片后可按 Y / N。', display.alwaysRule)),
            review, h('div', { class: 'fb' }, fb), progress);
        bindReplyControls(card, `p:${sid}:${pid}`, progress, [allowOnce, denyOnce, openRule, direct, cancel, confirm, fb]);
        return card;
    }
}
// Redact a display copy before splitting edit previews into lines or quoting JSON.
// The renderer cannot import modules outside its app://solo/ root. Cover inline
// shell assignments, including mid-command values and truncated quoted labels.
function permissionDisplay(request, remoteName) {
    let masked = false;
    const hide = () => { masked = true; return '‹已隐藏›'; };
    const name = String.raw`[\w.-]*(?:api[_-]?key|secret(?:[_-]?key)?|token|passw(?:or)?d|pwd|credentials?|private[_-]?key|access[_-]?key(?:[_-]?id)?|auth[_-]?key|authorization|cookie)`;
    const field = new RegExp('^' + name + '$', 'i');
    const prefix = String.raw`(?<![\w.-])(?:["']?${name}["']?[ \t]*[:=][ \t]*|-{1,2}${name}[ \t]+)`;
    const value = String.raw`"(?:[^"\\]|\\.)*(?:"|$)|'[^']*(?:'|$)|(?:\\.|[^\s"'\\;&|<>,)\]}])+`;
    const assignments = new RegExp('(' + prefix + '(?:(?:Bearer|Basic)[ \\t]+)?)(' + value + ')', 'gi');
    function text(s) {
        if (typeof s !== 'string') return '';
        return s.replace(/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g, hide)
            .replace(/(\bhttps?:\/\/[^\s\\/?#@:<>"`]*:)[^\s\\/?#@<>"`]+@/gi, (_, head) => head + hide() + '@')
            .replace(/(["'])([\w.-]+)([ \t]*=[ \t]*)([^"'&;|\r\n]*)\1/g, (all, q, k, op) =>
                field.test(k) ? q + k + op + hide() + q : all)
            .replace(/(["'])(Cookie:[ \t]*)[^"'\r\n]*\1/gi, (_, q, head) => q + head + hide() + q)
            .replace(assignments, (_, head, raw) => {
                const quote = /^["']/.test(raw) ? raw[0] : '';
                return head + quote + hide() + quote;
            })
            .replace(/\b(Bearer[ \t]+)[A-Za-z0-9._~+/-]+=*/gi, (_, head) => head + hide())
            .replace(/\b(?:sk-[\w-]{24,}|gh[pours]_[A-Za-z0-9]{30,}|github_pat_[\w]{40,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g, hide);
    }
    function input(value) {
        if (typeof value === 'string') return text(value);
        if (Array.isArray(value)) return value.map((entry, i) => {
            const prev = value[i - 1];
            return typeof prev === 'string' && prev.startsWith('-') && field.test(prev) ? hide() : input(entry);
        });
        if (value && typeof value === 'object')
            return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k), field.test(k) ? hide() : input(v)]));
        return value;
    }
    return {
        tool: text(request.tool), label: text(request.label || request.tool),
        note: text(request.note), danger: text(request.danger), remote: text(remoteName),
        alwaysRule: text(request.alwaysRule), input: input(request.input), masked,
    };
}
// A pending ID keeps its own manual reply even if the dock is redrawn or the tab is
// left and revisited. No answer is generated here and no choice is reused for another ID.
const repliesInFlight = new Map();
const replyControls = new WeakMap();
function replyProgress() {
    return h('div', {class:'ask-note', hidden:true, role:'status'}, '已选择，正在等待确认…');
}
function bindReplyControls(card, key, progress, controls) {
    const paint = busy => {
        progress.hidden = !busy;
        card.setAttribute('aria-busy', busy ? 'true' : 'false');
        for (const el of controls) if (el) el.disabled=busy;
        if (busy) card.dataset.permAnswered='true'; else delete card.dataset.permAnswered;
    };
    replyControls.set(card,paint);
    paint(repliesInFlight.has(key));
}
function submitAskReply(kind,sid,id,card,send) {
    const key=`${kind}:${sid}:${id}`, v=currentView();
    if (S.screen!=='session' || v?.sid!==sid || !card.isConnected || askCards.get(key)!==card ||
        repliesInFlight.has(key) || !(kind==='p' ? v.perms?.some(r=>r.pid===id) : v.questions?.some(r=>r.qid===id))) return;
    const token={}; repliesInFlight.set(key,token); replyControls.get(card)?.(true);
    void act(async()=>{
        try { await send(); }
        catch(e) {
            if (repliesInFlight.get(key)!==token) return; // already closed, or no longer our attempt
            repliesInFlight.delete(key);
            const mounted=askCards.get(key);
            if (mounted) replyControls.get(mounted)?.(false);
            if (currentView()?.sid===sid) throw e;
        }
    });
}
function questionCard(v, q) {
    {
        const free = h('input', { class: 'input', placeholder: q.placeholder ?? '或者直接写你的回答（回车发送）' });
        const sid=v.sid, qid=q.qid;
        const answer = (t) => submitAskReply('q',sid,qid,card,()=>call('chat.answer',sid,qid,t));
        free.addEventListener('keydown', e => {
            if (e.key === 'Enter' && !e.isComposing && free.value.trim())
                answer(free.value.trim());
        });
        // 内部实现说明
        let pill = null;
        if (q.auto && !q.auto.snoozed) {
            const snooze = () => {
                if (!pill)
                    return;
                pill.remove();
                pill = null;
                void call('chat.questionSnooze', v.sid, q.qid).catch(() => { });
            };
            pill = autoContinuePill(q.auto, snooze);
            free.addEventListener('input', snooze, { once: true });
        }
        const opts = q.options.map((o, i) => h('button', { class: 'opt', onclick: () => answer(o) }, h('span', { class: 'n' }, String(i + 1)), o));
        const progress=replyProgress();
        const card=h('div', { class:'ask', 'data-qid':qid, role:'group', 'aria-label':'任务选择：'+q.question },
            h('div',{class:'ask-title'},icon('info'),h('span',{class:'badge',title:'这是任务选项，不是权限申请'},'任务选择'),q.question,pill),
            h('div',{class:'opts'},opts), h('div',{class:'fb'},free), progress);
        bindReplyControls(card,`q:${sid}:${qid}`,progress,[...opts,free,pill]);
        return card;
    }
}
/** 提问自动继续的倒计时：visibleAt 之前不显示；之后填充按剩余时间收缩，最后一分钟显示秒数 */
function autoContinuePill(auto, onSnooze) {
    const fill = h('span', { class: 'auto-fill' });
    const time = h('span', { class: 'auto-time' });
    const el = h('button', { class: 'auto-pill', type: 'button', hidden: true, title: '5 分钟没人回答，JANUS 会按最佳判断继续。点一下：这次不自动继续，等你回答', onclick: (e) => { e.stopPropagation(); onSnooze(); } }, fill, h('span', { class: 'auto-label' }, '没人回答会自动继续'), time);
    const total = Math.max(1, auto.deadlineAt - auto.visibleAt);
    const tick = () => {
        if (!el.isConnected && el.dataset.started)
            return clearInterval(iv);
        el.dataset.started = '1';
        const now = Date.now();
        if (now < auto.visibleAt) {
            el.hidden = true;
            return;
        }
        el.hidden = false;
        const left = Math.max(0, auto.deadlineAt - now);
        fill.style.width = `${(left / total) * 100}%`;
        time.textContent = left <= 60_000 ? `${Math.ceil(left / 1000)} 秒` : `${Math.ceil(left / 60_000)} 分钟`;
    };
    const iv = setInterval(tick, 1000);
    tick();
    return el;
}
function revealSessionWorkflow(v) {
    if (!v || v !== currentView()) return;
    const card = v.items.find(item => item.kind === 'workflow');
    if (card && transcript.reveal(card.id)) return;
    toast('当前记录里找不到工作流卡片，请重新打开会话');
}
const visibleQueueSizes = new WeakMap();
function renderQueueAndHints(v) {
    queueView.render(v);
    paintHeld(v);
    if (v && (visibleQueueSizes.get(v) ?? 0) !== v.queue.length) {
        visibleQueueSizes.set(v, v.queue.length);
        refreshInbox();
    }
    renderGoalBar(goalEl, v?.state.goal, goalHooks);
    renderOffline(v);
    if (v?.state.workflow?.result === 'paused' && !busy(v) && !v.state.bgAgents && !v.state.bgCommands) {
        const run = v.state.workflow;
        hintEl.replaceChildren(document.createTextNode(`工作流已暂停 · 第 ${run.index + 1} 步尚未执行`),
            h('button', { class: 'hint-review', type: 'button', onclick: () => revealSessionWorkflow(v) }, '查看复核点'));
    }
    else if (canPauseAfterStep(v?.state.workflow)) {
        const run = v.state.workflow;
        hintEl.replaceChildren(document.createTextNode(`正在执行第 ${run.index + 1}/${run.steps.length} 步 · Esc 停止工作流`),
            h('button', { class: 'hint-review', type: 'button', 'aria-pressed': String(!!run.pauseNext),
                title: '当前步骤继续执行，进入下一步前暂停。已选复核点保持不变。',
                onclick: () => setWorkflowPause(run, !run.pauseNext) }, run.pauseNext ? '取消临时暂停' : '本步结束后暂停'));
    }
    else if (!v?.state.running && !v?.state.workflow?.active && (v?.state.bgAgents || v?.state.bgCommands)) {
        const msg = v.state.bgAgents
            ? `${v.state.bgAgents} 个后台子 Agent 运行中，做完后 JANUS 会自动接着处理 · 可以在活动面板里查看`
            : `${v.state.bgCommands} 个后台命令运行中，结束后 JANUS 会看到结果${v.state.autoResume === false ? '（下次发消息时）' : '并自动接着处理'}`;
        hintEl.replaceChildren(document.createTextNode(msg), h('button', { class: 'hint-stop', type: 'button', onclick: () => void stopBackgroundTasks(v.sid) }, '停止后台'));
    }
    else {
        hintEl.textContent = v?.state.workflow?.active
            ? `工作流「${v.state.workflow.name}」运行中 · Esc 停止工作流${v.state.taskId ? ' · 定时任务：需要确认的操作会被自动拒绝' : ''}`
            : v?.state.taskId
                ? '定时任务创建的会话：无人值守运行，需要确认的操作会被自动拒绝'
                : v?.state.running
                    ? `Esc / Ctrl+. 停止${v.state.bgAgents ? ` · ${v.state.bgAgents} 个后台子 Agent 运行中` : ''}${v.state.bgCommands ? ` · ${v.state.bgCommands} 个后台命令运行中` : ''}`
                    : '';
    }
    if (v?.state.mcpPaused)
        hintEl.append(h('button', { type: 'button', class: 'hint-review mcp-indicator',
            title: '当前会话不使用 MCP 工具。按 F8 调整运行方案。', onclick: showRunSetup }, 'MCP 已暂停'));
    else if (v?.state.mcpExcluded?.length)
        hintEl.append(h('button', { type: 'button', class: 'hint-review mcp-indicator',
            title: '按 F8 查看本会话排除的服务。', onclick: showRunSetup }, `MCP 排除 ${v.state.mcpExcluded.length} 项`));
    composer.sync();
}
/** 0.86：只读查看 / 后台连接中的提示条 */
function renderOffline(v) {
    const st = v?.state;
    if (v?.connecting) {
        offlineEl.hidden = false;
        offlineEl.className = 'offline-bar connecting';
        clear(offlineEl, h('i', { class: 'ob-dot' }), h('span', { class: 'ob-t' }, `正在连接 ${st?.remote?.name ?? '服务器'}…记录先给你看着，连上就能接着做`));
        return;
    }
    if (!v?.offline) {
        offlineEl.hidden = true;
        offlineEl.className = 'offline-bar';
        offlineEl.replaceChildren();
        return;
    }
    offlineEl.hidden = false;
    offlineEl.className = 'offline-bar';
    const fingerprint = /指纹变了/.test(v.offline);
    const reason = v.offline.replace(/。.*$/s, '').replace(/（之前 [^）]*）/, '');
    clear(offlineEl, icon('alert'), h('span', { class: 'ob-t', title: v.offline }, h('b', null, '只能看记录'), h('span', null, `${reason}${st?.remote ? ' · 发消息时会再试着连接' : ''}`)), fingerprint ? h('button', { class: 'btn sm', onclick: () => void retrustHost(v) }, '重新确认指纹') : null, h('button', { class: 'btn sm', onclick: () => void reconnect(v.sid) }, st?.remote ? '重新连接' : '重试'));
}
/** 服务器指纹变了（靶机 / 服务器重装后很常见）：确认后忘掉旧指纹再连，连接时仍会弹出新指纹让你核对 */
async function retrustHost(v) {
    const name = v.state.remote?.name;
    if (!name)
        return;
    if (!(await confirmDialog({ title: `重新确认 ${name} 的指纹`, message: '服务器的指纹和上次记下的不一样。通常是靶机或服务器重装了；如果不是你预料中的，可能有人在中间拦截连接，先别继续。\n\n继续会忘掉旧指纹并重新连接，连接时会把新指纹给你核对，确认后才信任。', ok: '忘掉旧指纹并重连' })))
        return;
    try {
        S.config = await call('ssh.forget', name);
    }
    catch (e) {
        return errorToast(e);
    }
    await reconnect(v.sid);
}
/** 会话停在只读查看时，再试一次真正打开（远程会话就是重新连服务器） */
async function reconnect(id) {
    const v = S.views.get(id);
    if (v) {
        v.offline = undefined;
        v.connecting = true;
        if (v === currentView())
            renderDock(v);
    }
    const connection = connectSession(id, Boolean(v));
    if (v) v.connection = connection;
    return connection;
}
/** 状态行：运行中且没有在等你确认时显示 */
function syncStatus(v) {
    transcript.setStatus(v.state.status, v.state.running && !v.perms.length && !v.questions.length, v.started, busy(v));
    if (!v.state.running)
        v.draft = null;
    transcript.setDraft(v.draft ?? null);
}
function renderSession(v) {
    startPage = null;
    reading.detach();
    stopReturn();
    toBottomBtn.classList.remove('fresh');
    S.screen = 'session';
    focusBtn.hidden = false;
    subagentChat?.onSessionSwitch(v.sid);
    const dockWasHidden = dock.hidden;
    dock.hidden = false;
    swapDraft(v.sid);
    reportLocation(v.sid);
    // Leave a mounted editor in the document while the live snapshot catches
    // up with the preview. Detaching it can interrupt selection and composition.
    if (composer.el.parentNode !== dockInner)
        dockInner.replaceChildren(toBottomBtn, asksEl, queueEl, heldEl, goalEl, offlineEl, runObservationEl, flowStepper.el, composer.el, hintEl);
    if (!focusMode && S.prefs.panelOpen && !panel.isOpen && !panel.userClosed?.has(v.sid) && window.innerWidth >= 1024) {
        panel.show();
        layout.classList.add('panel-open');
    }
    renderTop(v);
    chatFlagTicker.update(v, true);
    transcript.reset(v.items, !busy(v) && !v.perms.length && !v.questions.length && !v.connecting);
    turnNav.update(v, true);
    turnMarks.paintVisible(transcript.el, turnNav);
    syncStatus(v);
    transcript.setActions(!busy(v), Boolean(v.state.failed));
    scroller.replaceChildren(transcript.el);
    if (shown(`s:${v.sid}`)) {
        enter(transcript.el, 'fade');
        if (dockWasHidden)
            enter(dock);
    }
    renderDock(v);
    workspace?.apply();
    reading.mount(v.sid);
}
// ───────── 会话操作 ─────────
/** 界面里最多保留的会话视图（每个都带着完整的对话流）；运行中、等确认、有排队消息的不算 */
const MAX_VIEWS = 10;
function pruneViews() {
    let extra = S.views.size - MAX_VIEWS;
    for (const [id, v] of S.views) {
        if (extra <= 0)
            break;
        if (id === S.current || busy(v) || flushing.has(id) || v.queue.length || v.perms.length || v.questions.length)
            continue;
        S.views.delete(id);
        extra--;
    }
}
let sessionListRevision = 0;
async function refreshSessions() {
    const revision = ++sessionListRevision;
    const include = new Set([...heldMessages.counts().keys(), ...turnMarks.sessions()]);
    const sessions = await call('session.list', [...include]);
    if (revision !== sessionListRevision) return;
    S.sessions = sessions;
    sidebar.render();
    startPage?.update(sessions);
    refreshInbox();
}
const refreshSessionsSoon = debounce(() => void refreshSessions(), 150);
/**
 * 0.82：重启到新版本。有会话在跑先问一句；把当前会话和输入框里没发的字记进 prefs，重启后由 resumeAfterRestart 恢复。
 * 主进程走正常退出流程（先保存所有会话）再自动重新打开。
 */
async function restartForUpdate() {
    const expected = S.boot.update;
    // 以主进程的判断为准（侧栏的运行标记可能还没刷新），只在这里确认一次
    const preview = await call('app.restart', { dryRun: true }).catch(errorToast);
    if (!preview) return;
    const { running = 0, titles = [] } = preview;
    const names = titles.slice(0, 3).map(t => `「${t.slice(0, 24)}」`).join('、') + (titles.length > 3 ? ` 等 ${titles.length} 个` : '');
    if (running && !(await confirmDialog({ title: `有 ${running} 个会话正在运行`, message: `${names}还在运行，重启会中断它们。会话内容都会保留，重启后可以让它接着做。现在重启吗？`, ok: '重启' })))
        return;
    // A replacement may have been removed while the confirmation was open.
    const state = await call('update.status').catch(() => null);
    if (!expected || expected !== S.boot.update || state?.diskPending !== expected) {
        toast('磁盘更新状态已变化或无法核对，未重启。请到「关于与更新」查看。');
        return;
    }
    // The close gate flushes all drafts and handles a failed save. Do not
    // create another plaintext, truncated copy in desktop preferences.
    toast('正在重启 JANUS…', 'info', 4000);
    await call('app.restart', {version:expected}).catch(errorToast);
}
/** 重启后回到原位置。正文只由草稿存储恢复；用户已经操作时不再抢走当前页面。 */
async function resumeAfterRestart(startSeq, startEdit) {
    const {target:r,legacy} = S.boot.recovery ?? {};
    if (legacy === 'copy')
        toast('旧版重启时留下的文字已保存在「草稿冲突副本」，可能不完整，未覆盖输入框。', 'info', 12000);
    if (legacy === 'failed')
        toast('旧版恢复记录暂时无法安全转存或清除，原记录已保留。请检查磁盘空间和写入权限，重新打开后再试。', 'error', 15000);
    if (!r) return;
    const untouched = openSeq === startSeq && draftEditRevision === startEdit && S.screen === 'home';
    let location = '';
    if (r.sid && untouched) {
        if (!S.sessions.some(s => s.id === r.sid)) location = '原会话不在列表中，请手动查找。';
        else {
            try { await openSession(r.sid, startEdit); }
            catch { location = '原会话打开失败，请从会话列表重试。'; }
            if (!location && !viewingNow(r.sid)) location = '未切回原会话，已保留当前页面。';
        }
    } else if (r.sid) location = '已保留你当前的页面。';
    if (r.reason === 'crash')
        toast('界面已重新打开。'+location+'请核对草稿和任务状态，尚未保存的修改可能丢失。','info',10000);
    else {
        const version = r.version && r.version !== S.boot.version
            ? '未切换到预期版本 '+r.version+'，当前为 '+S.boot.version+'。'
            : 'JANUS 已重新打开，当前版本 '+S.boot.version+'。';
        toast(version+location,'info',6500);
    }
}
/** 把主进程给的会话内容放进视图缓存（保留排队消息等界面状态） */
function storeView(id, o) {
    const v = makeView(id, o.state, o.items, o.permissions, o.questions);
    const old = S.views.get(id);
    reconcileQuestionDrafts(v, old);
    if (old) {
        v.queue = old.queue;
        v.started = old.started;
        v.lastVisibleUpdate = old.lastVisibleUpdate;
    }
    if (detachedQueues.has(id)) {
        v.queue.push(...detachedQueues.get(id));
        detachedQueues.delete(id);
    }
    if (v.state.running)
        v.started ??= Date.now();
    S.views.delete(id); // 重新插入：Map 的顺序就是最近打开的顺序
    S.views.set(id, v);
    return v;
}
function showView(id, o) {
    // A session can be shown twice (saved preview, then live state). Only the
    // initial navigation should move focus, and never out of a newer overlay.
    const focusEditor = !viewingNow(id) && !sessionDrawer?.open && document.activeElement !== sidebar.searchInput &&
        !document.querySelector('.overlay:not(.leaving), .settings-ov, .menu');
    const v = storeView(id, o);
    pruneViews();
    S.current = id;
    S.homeCwd = o.state.cwd;
    if (S.unread.delete(id)) refreshInbox();
    S.screen = 'session';
    renderSession(v);
    sidebar.render();
    void composer.refreshCommands();
    panel.update();
    if (panel.isOpen)
        void panel.render();
    if (focusEditor) composer.focus();
    return v;
}
const viewingNow = (id) => S.current === id && S.screen === 'session';
/** 会话已被删除：这种打不开就是打不开；其他原因（服务器连不上、项目目录没了）仍然可以只读查看记录 */
const sessionGone = (e) => /会话不存在|会话正在删除|已被删除|晚到加载/.test(String(e?.message ?? e));
const removingSessionIds = new Set();
function sameItemSnapshot(a, b) {
    if (!a || !b || a.id !== b.id || a.kind !== b.kind)
        return false;
    if (a.text !== b.text || a.status !== b.status || a.done !== b.done || a.output !== b.output || a.display !== b.display)
        return false;
    if (a.kind === 'workflow') {
        const ra = a.run, rb = b.run;
        if (ra?.id !== rb?.id || ra?.started !== rb?.started || ra?.phase !== rb?.phase ||
            ra?.steps?.length !== rb?.steps?.length || ra?.steps?.some((s,i) => s.status !== rb.steps[i].status || s.visits !== rb.steps[i].visits || s.note !== rb.steps[i].note) ||
            ra?.active !== rb?.active || ra?.result !== rb?.result || ra?.index !== rb?.index || (ra?.execution?.receipts?.length ?? 0) !== (rb?.execution?.receipts?.length ?? 0))
            return false;
    }
    return true;
}
/**
 * 真正打开会话（远程会话要连服务器）。shown：记录已经先显示出来了。
 * 成功返回 true；失败时会话留在“只能看记录”的状态，提示条里说明原因并可以重连。
 */
async function connectSession(id, shown, stillWanted = () => true) {
    if (removingSessionIds.has(id))
        return false;
    try {
        const before = S.views.get(id)?.state;
        const raw = await readPromptSnapshot('session.open', id);
        const o = mergeLiveProgress(raw, before, S.views.get(id));
        const cur = S.views.get(id);
        if (shown && cur && viewingNow(id) && cur.items.length === o.items.length && cur.items.every((x, i) => sameItemSnapshot(x, o.items[i]))) {
            // 先显示的记录和实时的一致：原地换上实时状态，不重画对话流（你往上翻着看的位置不会被拉回底部）
            cur.state = o.state;
            cur.perms = o.permissions;
            cur.questions = o.questions;
            reconcileQuestionDrafts(cur);
            cur.connecting = false;
            cur.offline = undefined;
            if (cur.state.running)
                cur.started ??= Date.now();
            renderTop(cur);
            syncStatus(cur);
            transcript.setActions(!busy(cur), Boolean(cur.state.failed));
            renderDock(cur);
            panel.update();
            return true;
        }
        // 连接期间切到了别的会话：只更新缓存，不把人拽回来（0.99.10：没先显示过的，也要确认这次点击还是最新的那次）
        if (shown ? viewingNow(id) : stillWanted())
            showView(id, o);
        else
            storeView(id, o);
        return true;
    }
    catch (e) {
        if (sessionGone(e)) {
            if (!removingSessionIds.has(id) && stillWanted())
                errorToast(e);
            void refreshSessions();
            return false;
        }
        let v = shown ? S.views.get(id) : null;
        if (!v) {
            const p = await readPromptSnapshot('session.peek', id).catch(() => null);
            if (!p) {
                if (stillWanted())
                    errorToast(e);
                void refreshSessions();
                return false;
            }
            v = stillWanted() ? showView(id, p) : storeView(id, p);
        }
        v.connecting = false;
        v.offline = String(e?.message ?? e);
        if (v === currentView())
            renderDock(v);
        return false;
    }
}
/**
 * 内部实现说明
 * 只有最新那次点击能把会话显示出来。以前快速连点 A、B 时，A 的记录读得慢、晚到，就会把屏幕又切回 A；
 * 现在晚到的只进缓存，下次点 A 秒开。切到首页 / 其他页面（renderTopForPage）也会让还在路上的打开作废。
 */
async function openSession(id, recoveryEdit = null) {
    sessionDrawer?.dismiss();
    if (removingSessionIds.has(id))
        return;
    const seq = ++openSeq;
    // A slow automatic restore must yield to typing on the home page, even
    // if navigation was still untouched when the request started.
    const latest = () => seq === openSeq && !removingSessionIds.has(id)
        && (recoveryEdit === null || draftEditRevision === recoveryEdit && S.screen === 'home');
    const prev = currentView();
    if (prev && prev.sid !== id && !prev.items.length && !busy(prev) && !prev.queue.length && !flushing.has(prev.sid) && !heldMessages.summary(prev.sid)) {
        // 没说过话的空会话，切走就丢掉
        const dropId = prev.sid;
        S.views.delete(dropId);
        removingSessionIds.add(dropId);
        void call('session.remove', dropId).catch(() => { }).finally(() => removingSessionIds.delete(dropId));
    }
    // 0.92：所有已有会话（本机 & 远程）均先秒开存盘记录，再在后台连接运行时与 MCP（避免离线 MCP 或慢网络卡死在首屏）
    if (S.sessions.some(s => s.id === id)) {
        const before = S.views.get(id)?.state;
        const raw = await readPromptSnapshot('session.peek', id).catch(() => null);
        const quick = mergeLiveProgress(raw, before, S.views.get(id));
        if (!latest()) {
            if (quick && !S.views.has(id))
                storeView(id, quick);
            return;
        }
        if (quick && !quick.offline) {
            showView(id, quick);
            return;
        }
        if (quick) {
            const v = showView(id, quick);
            v.connecting = true;
            renderDock(v);
            v.connection = connectSession(id, true);
            await v.connection;
            return;
        }
    }
    await connectSession(id, false, latest);
}
async function newSession(loc) {
    sessionDrawer?.dismiss();
    openSeq++; // Cancel older peek requests even when reusing the same home page.
    const dir = loc ?? currentLoc();
    if (dir)
        S.homeCwd = dir;
    const prev = currentView();
    if (prev && !prev.items.length && !busy(prev) && !prev.queue.length && !flushing.has(prev.sid) && !heldMessages.summary(prev.sid)) {
        S.views.delete(prev.sid);
        void call('session.remove', prev.sid);
    }
    S.current = null;
    renderHome();
    sidebar.render();
    void composer.refreshCommands();
}
async function ensureSession(opts = {}) {
    const v = currentView();
    if (v)
        return v.sid;
    if (!S.homeCwd)
        throw new Error('先选择一个项目文件夹');
    const origin = openSeq;
    const original = S.homeOptions;
    const pending = pendingSessionOptions(S.homeOptions);
    const manual = manualQueues.has('home');
    const id = await createSessionAt(S.homeCwd, pending || undefined);
    if (openSeq !== origin)
        throw new Error('创建期间工作位置已改变，已取消发送');
    setDelivery(id, manual);
    if (S.homeOptions === original) {
        manualQueues.delete('home');
        if (pending) S.homeOptions = {};
    }
    // 2.6.65：若由首页其他入口（如 /goal）触发建会话且输入框里尚有未发草稿/附件，连同带入新会话，不丢回首页
    const carryHome = draftKey === 'home' && !opts.dropHomeDraft ? composer.takeDraft() : null;
    if (carryHome) {
        drafts.set(id, carryHome);
        drafts.delete('home');
    }
    S.prefs = { ...S.prefs, recentProjects: [S.homeCwd, ...S.prefs.recentProjects.filter(x => x !== S.homeCwd)] };
    await openSession(id);
    void refreshSessions();
    return id;
}
/**
 * 0.99.11：最近项目的文件夹不在了（被移走、改名或删掉；日志里有过 Downloads\didctf 这样的）。
 * 以前只弹一句“目录不存在”，现在问一下：就地新建，还是换一个文件夹。取消就照旧不发，草稿留着。
 */
async function createSessionAt(loc, createOpts) {
    try {
        return await call('session.create', loc, createOpts);
    }
    catch (e) {
        if (isRemote(loc) || !/^目录不存在/.test(String(e?.message ?? '')))
            throw e;
        const pick = await confirmDialog({
            title: '项目文件夹不在了',
            message: `${loc}\n可能被移动、改名或删掉了。你的消息还没有发出去。`,
            choices: [
                { value: 'create', label: '新建这个文件夹', desc: '建一个空文件夹，在里面开始' },
                { value: 'pick', label: '换一个文件夹', desc: '这个路径会从最近项目里去掉' },
            ],
            ok: '继续',
        });
        if (pick === 'create') {
            await call('project.mkdir', loc);
            return await call('session.create', loc, createOpts);
        }
        if (pick === 'pick') {
            const dir = await call('project.pick');
            if (dir) {
                await call('project.forget', loc).catch(() => { });
                S.prefs.recentProjects = [dir, ...S.prefs.recentProjects.filter(x => x !== dir && x !== loc)];
                S.homeCwd = dir;
                return await call('session.create', dir, createOpts);
            }
        }
        throw new Error(`没有发送：项目文件夹不存在（${loc}）`);
    }
}
async function pickProject(stayHome = false, current = () => true) {
    await act(async () => {
        const dir = await call('project.pick');
        if (!dir || !current())
            return;
        S.prefs.recentProjects = [dir, ...S.prefs.recentProjects.filter(x => x !== dir)];
        S.homeCwd = dir;
        if (stayHome || S.screen !== 'session')
            renderHome();
        else
            await newSession(dir);
        void composer.refreshCommands();
    });
}
async function newWorktree(loc, branchArg) {
    if (!loc || isRemote(loc))
        return toast('仅本机 Git 项目支持隔离工作树');
    const branch = (branchArg ?? '').trim() || (await promptDialog({ title: '在独立工作树中新建会话', message: `会新建一个 Git 分支和工作树目录（在项目旁边），这次的改动不会影响当前分支。${S.prefs.branchPrefix ? `\n分支名会加上前缀「${S.prefs.branchPrefix}」。` : ''}`, placeholder: 'feature-login', ok: '创建' }))?.trim();
    if (!branch)
        return;
    await act(async () => {
        const dir = await call('project.worktree', loc, branch);
        toast(`已创建工作树：${locLabel(dir)}`);
        await newSession(dir);
    });
}
const BUILTIN_LOCAL = new Set(['prune', 'compact', 'context', 'handoff', 'lesson', 'worktree', 'diff', 'forensics', 'ir', 'mode', 'scope', 'ctf', 'addchal', 'wp', 'writeup', 'undo', 'clear', 'memory', 'plan', 'agents', 'workflows', 'workflow', 'wf', 'agent', 'goal', 'tries', 'learn']);
// A renderer command or project note must go through the local dispatcher.
function needsLocalDispatch(item) {
    return !!chatInstant(item.text, item.atts) || (!item.atts?.length && /^#\s+[^\n]+$/.test(item.text))
        || BUILTIN_LOCAL.has(/^\/([\w.-]+)/.exec(item.text)?.[1]);
}
/** 内部实现说明 */
async function enqueue(text, atts) {
    const owner = inputOwner();
    try {
        // Don't bind a queued operation to whichever window is active later.
        if (busy(currentView()) && chatInstant(text, atts)) throw new Error(INSTANT_BUSY);
        const id = await ensureSession();
        if (owner.key === 'home')
            owner.key = id;
        const v = S.views.get(id);
        if (!v)
            throw new Error('原会话已关闭，输入尚未发送');
        if (!busy(v) && currentView() === v && !manualQueues.has(id) && !pausedQueues.has(id) &&
            (stopEpochs.get(id) ?? 0) === owner.stopEpoch)
            return void send(text, atts);
        v.queue.push({ text, atts });
        if (id === S.current) {
            renderDock(v);
            toBottom();
        }
    }
    catch (e) {
        errorToast(e);
        preserveUnsent(owner, text, atts);
        if (owner.key === draftKey && /API Key|模型服务/.test(String(e.message)))
            openSettings('providers', String(e.message));
    }
}
/** 点队列里的某一条：从队列移除、放回输入框编辑（改完 Enter 再入队 / 发送） */
function editQueued(v, i) {
    const q = v.queue[i];
    if (!q)
        return;
    if (composer.pendingAttachments() || composer.failedAttachments?.() || composer.mismatchedAttachments?.()) {
        toast('请先处理当前草稿中的附件，再编辑队列消息');
        return;
    }
    v.queue.splice(i, 1);
    renderDock(v);
    composer.setText(q.text, q.atts ?? []);
}
/** 输入框为空时按 ↑ 键取回最后一条排队消息编辑 */
function editLastQueued() {
    const v = currentView();
    if (v && flushing.has(v.sid)) return null;
    const queue = inputQueue();
    if (!queue.length)
        return null;
    if (composer.pendingAttachments() || composer.failedAttachments?.() || composer.mismatchedAttachments?.()) {
        toast('请先处理当前草稿中的附件，再编辑队列消息');
        return null;
    }
    const q = queue.pop();
    if (v)
        renderDock(v);
    else
        composer.updateSend();
    return q;
}
// An explicit send while busy may steer chat. Workflows and pending user
// decisions keep their own ordering. Do not inject input into either one.
async function flushQueue() {
    const v = currentView();
    const key = v?.sid || 'home';
    const queue = inputQueue(key);
    if (!queue.length || flushing.has(key)) return;
    if (v?.state.workflow?.active) return toast('工作流结束后可发送队列消息');
    if (v?.perms.length || v?.questions.length || v?.state.waiting) return toast('请先回应当前请求');
    const epoch = stopEpochs.get(key) ?? 0;
    flushing.add(key);
    try {
        if (!busy(v)) {
            const first = queue.shift();
            if (v) renderDock(v);
            await send(first.text, first.atts);
            return;
        }
        if (needsLocalDispatch(queue[0])) return toast('本地指令需要在本轮结束后单独发送');
        const items = queue.splice(0, manualQueues.has(key) ? 1 : queue.length);
        renderDock(v);
        for (let i = 0; i < items.length; i++) {
            const live = S.views.get(key);
            const it = items[i];
            if (needsLocalDispatch(it) || !live?.state.running || live.state.workflow?.active || live.perms.length || live.questions.length ||
                live.state.waiting || (stopEpochs.get(key) ?? 0) !== epoch ||
                !(await call('chat.steer', key, it.text, it.atts).catch(() => false))) {
                inputQueue(key).unshift(...items.slice(i));
                if (!busy(S.views.get(key))) pausedQueues.add(key);
                if (currentView()?.sid === key) toast('未能插入本轮的消息已留在队首');
                break;
            }
            if ((stopEpochs.get(key) ?? 0) === epoch) pausedQueues.delete(key);
        }
        if (currentView()?.sid === key) toBottom();
    } finally {
        flushing.delete(key);
        if (currentView()?.sid === key) renderDock(currentView());
        else if (draftKey === key) composer.updateSend();
    }
}
async function send(text, atts) {
    persistDraftsSoon(); // 发出去的字从草稿存档里拿掉
    const owner = inputOwner();
    // “# 内容”：快速记到项目说明（SOLO.md）
    const mem = !atts.length && text.match(/^#\s+([^\n]+)$/);
    if (mem) {
        const loc = currentLoc();
        if (!loc) {
            preserveUnsent(owner, text, atts);
            return toast('先选择一个项目，输入已保留');
        }
        try {
            const file = await call('memory.append', loc, mem[1].trim());
            toast(`已记到 ${file.split(/[\\/]/).pop()}：${mem[1].trim().slice(0, 40)}`);
        }
        catch (e) {
            errorToast(e);
            preserveUnsent(owner, text, atts);
        }
        return;
    }
    const cmd = text.match(/^\/([\w.-]+)\s*([\s\S]*)$/);
    if (cmd && BUILTIN_LOCAL.has(cmd[1])) {
        const arg = cmd[2].trim();
        if (cmd[1] === 'clear')
            return void newSession(currentLoc());
        if (cmd[1] === 'memory')
            return openSettings('personal');
        if (cmd[1] === 'agents')
            return openSettings('agents');
        if (cmd[1] === 'workflows')
            return go('workflows');
        if (cmd[1] === 'workflow' || cmd[1] === 'wf')
            return void (arg ? runWorkflowByName(arg) : openWorkflowPicker());
        if (cmd[1] === 'goal')
            return void goalCommand(arg);
        if (cmd[1] === 'agent') {
            const m = arg.match(/^(\S+)\s+([\s\S]+)$/);
            if (!m)
                return toast('用法：/agent 名字 要做的事，例如 /agent reviewer 审查最近的改动');
            if (!S.agents.length)
                await loadAgents();
            const a = S.agents.find(x => x.name === m[1] || x.label === m[1]);
            if (!a)
                return toast(`没有叫「${m[1]}」的子 Agent（/agents 查看）`);
            text = `请用 Task 工具把下面的任务交给子 Agent「${a.name}」完成，然后告诉我结果：\n\n${m[2]}`;
        }
        if (cmd[1] === 'doctor') {
            text = `请立即调用 \`AgentDoctor(action="diagnose")\` 对我当前的 JANUS 运行状态做一次全面体检（包含当前会话轨迹与 KV 缓存命中率、审计账本高频工具报错与慢调用热点、MCP 安全与配置、Rust 加速栈及自定义 Skills / SOLO.md 健康度）：\n1. 若存在冗余超大旧工具输出（prunableTokensEst >= 1500），直接调用 \`AgentDoctor(action="prune_context")\` 释放上下文；\n2. 针对诊断出的高频报错、重复踩坑或缺失经验，主动调用 \`evolve_rule\` 或 \`upsert_skill\`（或直接修复对应项目/脚本问题）完成闭环优化；\n3. 用简洁清晰的条目总结发现的问题与已落实的优化项。${arg ? `\n\n额外重点：${arg}` : ''}`;
        }
        if (cmd[1] === 'learn')
            return void learnCommand(arg);
        if (cmd[1] === 'lesson')
            return void lessonCommand(arg);
        if (cmd[1] === 'handoff') {
            if (!S.current)
                return toast('先选择一个有内容的会话再进行新会话交接');
            return void continueNew(S.current, arg);
        }
        if (cmd[1] === 'worktree')
            return void newWorktree(currentLoc(), arg);
        if (cmd[1] === 'diff') {
            if (!currentView())
                return toast('先打开一个会话再查看改动 Diff');
            return void togglePanel('changes', true, arg || undefined);
        }
        if (cmd[1] === 'forensics')
            return openSettings('forensics');
        if (cmd[1] === 'ir')
            return openSettings('ir');
        if (cmd[1] === 'mode') {
            if (!arg) {
                const curMeta = WORK_DOMAIN_MODES.find(m => m.id === currentWorkDomain()) ?? WORK_DOMAIN_MODES[0];
                const curLabel = currentWorkspaceMode() === 'chat' ? 'Chat · 日常助手' : curMeta.tag;
                return toast(`当前工作模式：${curLabel}；用法：/mode auto | coding | security | forensics | ir（或 编程 / 攻防 / 取证 / 应急 / chat）`, 'info', 3400);
            }
            if (/^(chat|daily|日常|聊天)$/i.test(arg))
                return void setWorkspaceMode('chat');
            return void setWorkDomain(arg);
        }
        if (cmd[1] === 'scope') {
            if (!arg)
                return void openSecurityScopeDialog();
            return void setSecurityScope(arg);
        }
        if (cmd[1] === 'ctf' || cmd[1] === 'addchal') {
            const tab = /^(?:crawl|platform|login|爬题|平台)/i.test(arg) ? 'crawl' : 'drop';
            return void openChallengeHub(challengeHubHooks, tab);
        }
        if (cmd[1] === 'wp' || cmd[1] === 'writeup') {
            const quick = /^(?:--save|-s|save)\s*/i.test(arg);
            const topic = quick ? arg.replace(/^(?:--save|-s|save)\s*/i, '').trim() : arg.trim();
            return void openOrQuickExportWp(topic, quick);
        }
        if (cmd[1] === 'kb' || cmd[1] === 'sapper-kb') {
            return void openSapperModal('kb', arg.trim());
        }
        if (cmd[1] === 'team' || cmd[1] === 'teams' || cmd[1] === 'dag') {
            const v = currentView();
            const parsed = parseSlashTeamCommand(arg, v?.state?.workDomain || S.workDomain || '');
            if (parsed.action === 'open' || !v?.sid)
                return void openTeamWorkbench(parsed.tab || 'board');
            if (parsed.action === 'dispatch') {
                return void call('team.dispatchReady', v.sid, { autoAdvance: parsed.autoAdvance })
                    .then(r => toast(`已派发 ${r.count} 项就绪任务${r.autoAdvance ? '（全自动多波次）' : ''}`, 'ok', 2200))
                    .catch(errorToast);
            }
            if (parsed.action === 'auto') {
                const cur = Boolean(v.state?.teamSummary?.autoAdvance);
                const next = parsed.enabled === null ? !cur : parsed.enabled;
                return void call('team.setAutoAdvance', v.sid, next, { resetCount: next })
                    .then(() => toast(next ? '已开启全自动多波次推进' : '已关闭全自动多波次推进', 'info', 1800))
                    .catch(errorToast);
            }
            if (parsed.action === 'report') {
                return void call('team.exportReport', v.sid)
                    .then(async exp => { await copyText(exp.content); toast('已复制多智能体团队战报（Markdown）', 'ok', 2000); })
                    .catch(errorToast);
            }
            if (parsed.action === 'dissolve') {
                return void call('team.dissolve', v.sid, '通过 /team dissolve 手动解散')
                    .then(() => toast('协作团队已解散', 'info', 1800))
                    .catch(errorToast);
            }
            // /team <目标> 或 /team <preset> <目标>：零弹窗直接建团并启动 AI 自动拆解 DAG
            return void call('team.planAndRun', v.sid, { preset: parsed.preset, goal: parsed.goal, autoAdvance: true })
                .then(() => toast(`已按「${parsed.preset}」组建团队并启动 AI 自动拆解 DAG`, 'ok', 2400))
                .catch(errorToast);
        }
        if (cmd[1] === 'trajectory' || cmd[1] === 'trace-view' || cmd[1] === 'timeline') {
            return void openTeamWorkbench('trajectory');
        }
        if (cmd[1] === 'arch' || cmd[1] === 'architecture' || cmd[1] === 'topology') {
            return void openArchStudio();
        }
        if (cmd[1] === 'ralph') {
            const v = currentView();
            const parsed = parseSlashRalphCommand(arg);
            if (parsed.action === 'open' || !v?.sid)
                return void openTeamWorkbench('trajectory', { ralphGoal: arg.trim() });
            if (parsed.action === 'stop') {
                return void call('ralph.stop', v.sid, '通过 /ralph stop 手动停止')
                    .then(() => toast('已停止 Ralph 迭代纠错循环', 'info', 1800))
                    .catch(errorToast);
            }
            return void call('ralph.start', v.sid, {
                goal: parsed.goal,
                checkCommand: parsed.checkCommand,
                maxRounds: parsed.maxRounds,
                autoRun: true,
            })
                .then(() => toast(`已启动 Ralph 全自主纠错（上限 ${parsed.maxRounds} 轮${parsed.checkCommand ? ` · 验收 ${parsed.checkCommand}` : ''}）`, 'ok', 2400))
                .catch(errorToast);
        }
        if (cmd[1] === 'fork-agent') {
            const taskArg = arg.trim();
            const prompt = taskArg
                ? `请调用 Task 工具并设置 fork_context: true（上下文继承式子代理 subagent_fork）来执行以下子任务：\n${taskArg}`
                : '请调用 Task 工具并设置 fork_context: true（subagent_fork）派生子代理：';
            composer.ta.value = prompt;
            composer.autosize();
            composer.updateSend();
            composer.ta.focus();
            if (taskArg)
                return void send(prompt, []);
            return;
        }
        if (cmd[1] === 'agents' || cmd[1] === 'subagents') {
            return void openSubagentChat(arg.trim() || null);
        }
        if (cmd[1] === 'deliverables' || cmd[1] === 'artifacts') {
            return void openInsightsModal('deliverables');
        }
        if (cmd[1] === 'shield' || cmd[1] === 'pins') {
            return void openInsightsModal('shield');
        }
        if (cmd[1] === 'defense' || cmd[1] === 'deception' || cmd[1] === 'waf' || cmd[1] === 'coverage') {
            const tab = cmd[1] === 'waf' ? 'waf' : cmd[1] === 'coverage' ? 'coverage' : (arg.trim() === 'waf' || arg.trim() === 'coverage' ? arg.trim() : 'deception');
            return void openDefenseModal(tab);
        }
        if (cmd[1] === 'instincts' || cmd[1] === 'instinct') {
            return void openInsightsModal('instincts');
        }
        if (cmd[1] === 'skill-doctor' || cmd[1] === 'skilldoctor') {
            return void openSkillDoctorModal(currentLoc());
        }
        if (cmd[1] === 'java-audit' || cmd[1] === 'javaaudit' || cmd[1] === 'corvus') {
            return void openJavaAuditModal(arg.trim() || currentLoc());
        }
        if (cmd[1] === 'persona' || cmd[1] === 'ctf-persona') {
            return void openCtfPersonaModal();
        }
        if (cmd[1] === 'env' || cmd[1] === 'toolchain' || cmd[1] === 'wsl' || cmd[1] === 'muteki' || cmd[1] === 'fusion') {
            const sub = arg.trim();
            const tab = (cmd[1] === 'muteki' || cmd[1] === 'fusion')
                ? 'muteki'
                : cmd[1] === 'wsl'
                    ? 'wsl'
                    : (['windows', 'wsl', 'muteki'].includes(sub) ? sub : 'overview');
            return void openEnvCockpitModal(tab, {
                fillComposer: (val) => {
                    const cur = composer.ta.value.trim();
                    composer.ta.value = cur ? `${cur}\n${val}` : val;
                    composer.autosize();
                    composer.updateSend();
                    composer.ta.focus();
                },
            });
        }
        if (cmd[1] === 'codec' || cmd[1] === 'cyber' || cmd[1] === 'jwt') {
            return void openCodecModal(arg.trim(), {
                fillComposer: (val) => {
                    const cur = composer.ta.value.trim();
                    composer.ta.value = cur ? `${cur}\n${val}` : val;
                    composer.autosize();
                    composer.updateSend();
                    composer.ta.focus();
                },
            });
        }
        if (cmd[1] === 'race') {
            const target = arg.trim();
            if (!target) {
                toast('用法：/race <靶机 URL / 附件路径 / 题目描述>（多路并行竞速，首旗自动取消冗余轨道）');
                return;
            }
            const groupId = `race-${Date.now().toString(36).slice(-4)}`;
            text = `【极速并发竞速夺旗 · race_group: \`${groupId}\` · 首旗即停】\n\n目标：\n${target}\n\n要求：同一轮回复内并行发出 3 条不同攻击/解题思路的 \`Task\` 调用（全部携带完全相同的 \`race_group: "${groupId}"\` 与 \`win_on: "flag"\`；若已配置多个可用云端模型，可分别为不同轨道指定 \`model\` 异构竞速；若当前为本机单槽模型则直接单流直攻不开子 Agent）。跳过连通性探测、建案与额外复核，任一轨道拿到真实 Flag 后其余轨道会自动取消，立即置顶原样输出真实 Flag 并结束。`;
        }
        if (cmd[1] === 'blindspot' || cmd[1] === 'bs') {
            return void openSapperModal('blindspot');
        }
        if (cmd[1] === 'verify' && !arg.trim()) {
            return void openSapperModal('reasoning');
        }
        if (cmd[1] === 'verify' && arg.trim()) {
            text = `请先加载 \`reasoning-verify\` 技能，对目标发现/结论执行独立三元组复核：${arg.trim()}\n硬性要求：1) 新建不同于原发现意图的独立复核意图；2) 独立采集三条互异且有效的事实——正常基线（baseline）、新鲜复现证明（禁止复用原发现事实自证）、负对照边界（negative control）；3) 调用 \`mcp__sapper-kb__graph_verify_finding\` 落盘结论。`;
        }
        if (cmd[1] === 'bizlogic') {
            const target = arg.trim() || '当前目标系统与接口（见上文）';
            text = `请使用 Task 派出 \`bizlogic\`（业务建模师）对以下目标做角色/租户边界与状态机建模：${target}\n要求：1) 将已验证登录态/角色/租户登记为 \`mcp__sapper-kb__graph_capability\`；2) 梳理对象归属（IDOR/BOLA）与状态跳步/并发幂等不变量；3) 以 \`perspective="bizlogic"\` 提交带停止条件的意图进队列。`;
        }
        if (cmd[1] === 'counter') {
            const target = arg.trim() || '当前主流假设与已排除方向（见上文）';
            text = `请使用 Task 派出只读的 \`counter\`（反向规划师）审视：${target}\n要求：独立提交 2–4 条与主流方向相反的替代假设，每条必须附带显式可证伪条件（\`falsify_condition\`）、负对照实验设计与停止边界，并检查是否存在同上下文矛盾事实或未重核前提。`;
        }
        if (cmd[1] === 'scout') {
            const target = arg.trim() || '当前题目/工作区目标（见上文）';
            text = `请使用 Task 派出 \`scout\`（侦察兵，4 分钟限时摸底，严禁深挖）快速侦察：${target}\n要求：1) 识别指纹、精确版本/端口或附件类型；2) 先调 \`mcp__sapper-kb__kb_search\` 检索离线知识库；3) 将已确认事实写入 \`Notes\` 与 \`graph_fact\`；4) 给出 \`easy / medium / hard\` 定级与下一步最合适的兵种分派建议。`;
        }
        if (cmd[1] === 'legion') {
            const scope = arg.trim() || '当前会话中的全部赛题/目标（见上文）';
            text = `请先加载 \`sapper-commander\` 技能，按 Sapper 军团六大制度协同推进：${scope}\n核心节奏：1) Easy-First 快扫，先并行派 \`scout\`（侦察兵）4 分钟限时定级；2) 按难度逐级分派 \`solver\` / 类别专家 / \`general\`（攻坚将军）；3) 用 \`Notes\` 与 \`mcp__sapper-kb__*\` 三层事实图外置状态（大段输出存 Layer-3 \`doc\` 懒加载）；4) 每获立足点立刻重枚举，并把凭证/手法跨题复用；5) 适时跑 \`graph_audit\` 或派 \`blindspot\`（盲点审计员）复核。`;
        }
        if (cmd[1] === 'tries') {
            const mm = arg.match(/^(\d+)?\s*([\s\S]*)$/);
            const n = Math.min(Math.max(Number(mm?.[1]) || 3, 2), 8);
            const task = (mm?.[2] || '').trim() || '当前这道题（见上文）';
            // 0.91：当前用本地模型（且没设置把子 Agent 交给云端）时不开子 Agent，改成自己一条一条试
            const tryProfile = S.config?.profiles?.find(p => p.name === (currentView()?.state.provider ?? S.homeOptions?.provider ?? S.config?.provider));
            if (isLocalProfile(tryProfile) && subagentsStayLocal(S.config))
                text = `请对下面的任务试 ${n} 条不同的路，再核验结果，不要只走一条路（现在用的是本地模型，不开子 Agent，你自己一条一条试）：\n1. 先想出 ${n} 种互不相同的思路（不同的切入点、工具或假设），一句话各写一条。\n2. 按顺序一条一条试：每条做到有结论（确认 / 推测 / 走不通）就记进 Notes 再换下一条；某条已经确认拿到答案，剩下的就不必都做完。\n3. 挑出最像答案的结果，换个角度自己独立核验——只找证据和反例；flag 必须能从原始数据重新得出或被校验器接受。\n4. 把已确认的结论和证据记进 Notes 笔记本，然后把最终答案告诉我；核验没过就说明卡在哪、下一步怎么办。\n任务：${task}`;
            else
            text = `请对下面的任务并行试解 ${n} 条不同的路，再核验结果，不要只走一条路：\n1. 先想出 ${n} 种互不相同的思路（不同的切入点、工具或假设），一句话各写一条。\n2. 用 Task 在同一条回复里并行派出 ${n} 个子 agent，每个只负责一条思路：CTF 题按思路选 recon / forensics / exploit / crypto，普通任务用 worker。要求每个在报告末尾给出“状态断言”（确认 / 推测 / 未完成）。\n3. 收齐后挑出最像答案的结果，用 Task 再派一个 verifier（核验员）独立核验——它不投票，只找证据和反例；flag 必须能从原始数据重新得出或被校验器接受。\n4. 把已确认的结论和证据记进 Notes 笔记本，然后把最终答案告诉我；核验没过就说明卡在哪、下一步怎么办。\n任务：${task}`;
        }
        if (!currentView())
            return;
        if (cmd[1] === 'prune')
            return void pruneTools();
        if (cmd[1] === 'context')
            return void openContextHud();
        if (cmd[1] === 'compact')
            return void compact(arg);
        if (cmd[1] === 'plan')
            return void act(() => call('chat.options', S.current, { mode: 'plan' }));
        if (cmd[1] === 'undo') {
            const v = currentView();
            const last = [...v.items].reverse().find(i => i.kind === 'user' && i.ts);
            if (!last?.ts)
                return toast('没有可以撤销的内容');
            return void rewind(last.ts, true);
        }
    }
    // Strata 保留图片语义；最终发送前由主进程校验能力并恢复被拒绝的输入。
    if (atts.some(a => a.image)) {
        const st = currentView()?.state;
        const effProv = st?.provider ?? S.homeOptions?.provider ?? S.config?.provider;
        const prof = S.config?.profiles.find(p => p.name === effProv);
        if (prof?.integration === 'strata' || prof?.integration === 'basalt') {
            const eng = prof.integration === 'basalt' ? 'Basalt' : 'Strata';
            if (prof.vision === false)
                toast(`当前 ${eng} 模型被设为不支持图片；图片不会替换成文字。发送被拒绝时会保留草稿和附件，请换模型或开启视觉。`);
            else if (prof.vision !== true)
                toast(`${eng} 图片能力尚未确认，将保留图片原样尝试；服务拒绝时会显示错误，不会静默删图。`);
        }
        else if (prof && !prof.vision)
            toast(`当前模型（${st?.model ?? S.homeOptions?.model ?? prof.model}）不能看图，图片会换成文字说明。需要看图可以换模型，或在 MCP 插件里添加「智谱视觉理解」`);
    }
    try {
        const id = await ensureSession();
        if (owner.key === 'home')
            owner.key = id;
        let v = S.views.get(id);
        if (!v)
            throw new Error('原会话已关闭，输入尚未发送');
        // 只读查看 / 还在连接：先把会话真正打开（连服务器），连不上就把输入留着
        if (v.offline || v.connecting) {
            if (!(await reconnect(id)) || !(v = S.views.get(id)) || v.offline) {
                preserveUnsent(owner, text, atts);
                return toast('会话还打不开（原因见输入框上方），消息没有发出去，已放回输入框');
            }
        }
        if ((stopEpochs.get(id) ?? 0) !== owner.stopEpoch) {
            preserveUnsent(owner, text, atts);
            return toast('已停止，未提交的消息已保留');
        }
        if (v.state.workflow?.active) {
            preserveUnsent(owner, text, atts);
            return toast('工作流正在运行，等它跑完或先停止工作流');
        }
        if (v.state.running) {
            if (chatInstant(text, atts)) throw new Error(INSTANT_BUSY);
            // 运行中：直接插进这一轮，下一步就交给模型；插不进的（/命令、Skill）才排队到这一轮结束
            if (await call('chat.steer', id, text, atts).catch(() => false)) {
                if ((stopEpochs.get(id) ?? 0) === owner.stopEpoch)
                    pausedQueues.delete(id);
                if (viewingNow(id)) toBottom();
                return;
            }
            inputQueue(id).push({ text, atts });
            if (currentView()?.sid === id) renderDock(currentView());
            return;
        }
        if (viewingNow(id)) toBottom();
        await call('chat.send', id, text, atts);
        if ((stopEpochs.get(id) ?? 0) === owner.stopEpoch)
            pausedQueues.delete(id);
    }
    catch (e) {
        errorToast(e);
        preserveUnsent(owner, text, atts);
        if (owner.key === draftKey && /API Key|模型服务/.test(String(e.message)))
            openSettings('providers', String(e.message));
    }
}
/** /workflow 名字：按名字或 id 找工作流，弹出运行对话框 */
async function runWorkflowByName(q, domain, exact = false) {
    const loc = currentLoc();
    const originDraftKey = draftKey, generation = openSeq;
    try {
        const list = await call('workflows.list', loc);
        if (generation !== openSeq || draftKey !== originDraftKey || currentLoc() !== loc) return toast('工作位置已更换，请重新选择工作流');
        const key = q.trim().toLowerCase();
        const w = exact ? list.find(item => item.id === q) : key ? list.find(x => x.id.toLowerCase() === key || x.name.toLowerCase() === key) ?? list.find(x => x.name.toLowerCase().includes(key) || x.id.toLowerCase().includes(key)) : undefined;
        if (!w) {
            if (key)
                toast(`没有找到工作流「${q}」`);
            return go('workflows');
        }
        const checkContext = () => {
            if (generation !== openSeq || draftKey !== originDraftKey) throw new Error('当前会话已切换，请重新打开任务模板');
              if (currentLoc() !== loc) throw new Error('当前项目已切换，请重新打开任务模板');
        };
        if (domain) checkContext();
        runDialog(w, wfHooks, loc || undefined, domain ? {
            domain, checkContext,
            hasAttachments: () => composer.atts.length > 0,
            prepare: (task, selectedLoc) => {
                checkContext();
                if (draftKey !== 'home' && JSON.stringify(selectedLoc) !== JSON.stringify(currentLoc()))
                    throw new Error('项目已改变，请在该项目的新会话中填写任务');
                const draft = mergeDomainDraft({ text: composer.ta.value, atts: composer.atts }, task);
                composer.setText(draft.text, draft.atts);
                if (draftKey === 'home') { S.homeCwd = selectedLoc; renderHome(); }
                toast('任务已填入，草稿和附件已保留；检查后发送');
            },
        } : {});
    }
    catch (e) {
        errorToast(e);
    }
}
async function runRecommendedWorkflow(rec, current = () => true) {
    if (!rec?.id)
        return;
    const loc = currentLoc();
    try {
        const list = await call('workflows.list', loc);
        if (!current()) return;
        const w = list.find(x => x.id === rec.id);
        if (!w)
            return toast(`没有找到工作流「${rec.name || rec.id}」`);
        runDialog(w, wfHooks, loc || undefined, rec.inputs && Object.keys(rec.inputs).length ? { initialInputs: rec.inputs } : {});
    }
    catch (e) {
        errorToast(e);
    }
}
async function openWorkflowPicker() {
    const loc = currentLoc();
    let list = [];
    try {
        list = await call('workflows.list', loc);
    }
    catch (e) {
        return errorToast(e);
    }
    if (!list.length) {
        toast('还没有可用的工作流');
        return go('workflows');
    }
    const pins = loadPinnedWorkflows();
    const pinSet = new Set(pins);
    list = sortWorkflowsWithPins(list, pins);
    const input = h('input', { placeholder: '搜索工作流名称、说明或步骤…' });
    const results = h('div', { class: 'results' });
    let sel = 0;
    let shownList = [];
    const match = (w, q) => {
        if (!q)
            return true;
        const hay = `${w.name} ${w.id} ${w.description ?? ''} ${(w.steps ?? []).map(s => s.title).join(' ')}`.toLowerCase();
        return q.split(/\s+/).every(word => hay.includes(word));
    };
    const draw = () => {
        const q = input.value.trim().toLowerCase();
        shownList = list.filter(w => match(w, q));
        sel = Math.min(sel, Math.max(0, shownList.length - 1));
        results.replaceChildren(...(shownList.length ? shownList.map((w, i) => h('button', {
            class: `res cmd ${i === sel ? 'sel' : ''}`,
            onclick: () => pick(w),
        }, h('div', { class: 't' }, icon(w.icon || 'flow'), h('span', { class: 'l' }, w.name), pinSet.has(w.id) ? h('span', { class: 'wf-pick-star', title: '常用收藏' }, icon('star')) : null, h('span', { class: 'w' }, writingTemplateInfo(w)?.label ?? `${w.steps.length} 步`)), w.description ? h('div', { class: 's' }, w.description) : null)) : [h('div', { class: 'empty', style: 'padding:12px' }, '没有匹配的工作流')]));
        results.querySelector('.res.sel')?.scrollIntoView({ block: 'nearest' });
    };
    const close = () => dismiss(ov);
    const pick = (w) => {
        close();
        runDialog(w, wfHooks, loc || undefined);
    };
    input.addEventListener('input', () => {
        sel = 0;
        draw();
    });
    input.addEventListener('keydown', e => {
        if (e.key === 'Escape')
            close();
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!shownList.length)
                return;
            sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + shownList.length) % shownList.length;
            draw();
        }
        else if (e.key === 'Enter' && !e.isComposing && shownList[sel])
            pick(shownList[sel]);
    });
    const foot = h('div', { class: 'pal-foot' }, h('span', null, h('b', null, '↑↓'), ' 选择'), h('span', null, h('b', null, 'Enter'), ' 填写运行'), h('span', null, h('b', null, 'Esc'), ' 关闭'));
    const ov = h('div', { class: 'overlay', onmousedown: (e) => e.target === ov && close() }, h('div', { class: 'palette' }, h('div', { class: 'pin' }, icon('flow'), input), results, foot));
    document.body.appendChild(ov);
    draw();
    input.focus();
}
/** 回滚到某条消息之前；后面改过文件时问要不要一起还原 */
async function rewind(ts, undoTurn = false) {
    const v = currentView();
    if (!v || busy(v))
        return null;
    const changedAfter = transcript.changeTs.some(t => t >= ts);
    const laterTurns = v.items.filter(i => i.kind === 'user' && (i.ts ?? 0) > ts).length;
    const choice = await confirmDialog({
        title: undoTurn ? '撤销这一轮？' : '回滚到这条消息之前？',
        message: `${laterTurns ? `这一轮和之后的 ${laterTurns} 轮对话会被删除。` : '这一轮对话会被删除。'}消息内容会放回输入框，可以修改后重发。`,
        ok: undoTurn ? '撤销' : '回滚',
        choices: changedAfter
            ? [{ value: 'both', label: '代码和对话一起回滚', desc: 'JANUS 改过的文件恢复原样（包括它运行的命令改动、新建、删除的项目文件）' }, { value: 'chat', label: '只回滚对话', desc: '磁盘上的文件保持现状' }]
            : undefined,
    });
    if (!choice)
        return null;
    const apply = async (restore) => {
        const r = await call('chat.rewind', v.sid, ts, restore);
        composer.setText(r.text, r.images.map((img, i) => ({ name: `图片 ${i + 1}`, image: img })));
        if (r.files.length)
            toast(`已还原 ${r.files.length} 个文件`);
        return r;
    };
    try {
        return await apply(choice !== 'chat');
    }
    catch (e) {
        // 0.99.7：有文件在 solo 改完后又被动过——什么都没写，问要不要只回滚对话
        const msg = String(e?.message ?? e).replace(/^[\s\S]*?Error: (?=这些文件)/, '');
        if (choice !== 'chat' && msg.includes('没有还原任何文件')) {
            const ok = await confirmDialog({ title: '有文件之后被改过，没有还原', message: msg, ok: '只回滚对话（文件保持现状）' });
            if (!ok)
                return null;
            try {
                return await apply(false);
            }
            catch (e2) {
                errorToast(e2);
                return null;
            }
        }
        errorToast(e);
        return null;
    }
}
async function editResend(ts, text) {
    const r = await rewind(ts);
    if (!r)
        return;
    composer.setText('');
    await send(text, r.images.map((image, i) => ({ name: `图片 ${i + 1}`, image })));
}
async function fork(id, ts) {
    await act(async () => {
        const nid = await call('session.fork', id, ts);
        await refreshSessions();
        await openSession(nid);
        toast('已分叉出新会话');
    });
}
/** 新会话续接 / 交接：带着改动文件、最后进展与笔记开一条干净的会话接着做 */
async function continueNew(id, focus) {
    await act(async () => {
        const nid = await call('chat.continueNew', id, focus?.trim() || undefined);
        await refreshSessions();
        await openSession(nid);
        toast('已开干净新会话交接继续');
    });
}
/** /lesson：把一条踩坑经验或项目规范记进 SOLO.md，后续会话自动遵守 */
async function lessonCommand(arg) {
    const loc = currentLoc();
    if (!loc)
        return toast('先选择一个项目');
    let rule = (arg ?? '').trim();
    if (!rule) {
        rule = (await promptDialog({
            title: '记录一条经验到 SOLO.md',
            message: '写下刚才踩过的坑、禁止事项或项目约定，后续对话里 JANUS 会自动读取并遵守。',
            placeholder: '例如：修改 UI 样式时不要动 shell-gradient.css；运行单测请用 node --test',
            ok: '写入 SOLO.md',
            multiline: true,
        }))?.trim() ?? '';
    }
    if (!rule)
        return;
    try {
        const file = await call('memory.append', loc, rule);
        toast(`已记入 ${file.split(/[\\/]/).pop()}：${rule.slice(0, 44)}`);
    }
    catch (e) {
        errorToast(e);
    }
}
async function learnCommand(arg) {
    const v = currentView();
    if (!v)
        return toast('先选择一个会话');
    toast('正在从这次会话提炼技能…');
    try {
        const r = await call('chat.learn', v.sid, arg.trim() || undefined);
        if (r.skipped)
            toast(`没有提炼出可复用的技能：${r.skipped}`);
        else
            toast(`已${r.merged ? '更新' : '学会'}技能「${r.name}」`);
    }
    catch (e) {
        errorToast(e);
    }
}
async function compact(focus) {
    const v = currentView();
    if (!v)
        return;
    if (busy(v))
        return toast('运行中不能压缩');
    if (!(await confirmDialog({ title: '压缩上下文？', message: 'JANUS 会把之前的对话总结成摘要，释放上下文空间。之前的消息仍然可以回看，但不能再回滚到压缩之前。', ok: '压缩' })))
        return;
    await act(() => call('chat.compact', v.sid, focus));
}
function openArchStudio() {
    const v = currentView();
    return openArchStudioModal({
        sid: v?.sid || '',
        liveState: v?.state || null,
        onContext: () => openContextHud(),
        onTeam: () => openTeamWorkbench('board'),
        onAppearance: anchor => openStudioAppearance(anchor),
    });
}
function openContextHud() {
    const v = currentView();
    if (!v) return toast('请先打开一个会话再查看上下文与轨迹体检');
    return openContextHudModal(v.sid, {
        isRunning: () => busy(currentView()),
        pruneTools: () => pruneTools(),
        compact: () => compact(),
        dream: () => act(() => call('chat.send', v.sid, '/dream', [])),
        continueNew: () => continueNew(v.sid),
    });
}
function openSapperModal(tab = 'kb', initialQuery = '') {
    const v = currentView();
    return openSapperKbModal({
        tab,
        query: initialQuery,
        sessionId: v?.sid || '',
        cwd: v?.state.cwd || currentLoc() || '',
        onFillTerminal: (cmd) => {
            toggleTerminal(true);
            const ok = terminal.fillCommand(cmd);
            toast(ok ? '已填入底部终端（确认无误后按回车运行）' : '该命令为空，无法填入终端', 'info', 2200);
        },
        onInsertPrompt: (snippet) => {
            composer.insert(snippet);
            composer.focus();
            toast('已插入知识库参考到输入框', 'info', 1800);
        },
        onSendPrompt: v ? (prompt) => {
            if (busy(v)) {
                composer.insert(prompt);
                composer.focus();
                return toast('当前正在生成中，已将审计指令放入输入框', 'info', 2200);
            }
            void act(() => call('chat.send', v.sid, prompt, []));
        } : undefined,
    });
}
async function pruneTools() {
    const v = currentView();
    if (!v)
        return;
    if (busy(v))
        return toast('运行中不能清理工具输出');
    await act(async () => {
        const r = await call('chat.pruneTools', v.sid);
        if (r?.cleared)
            toast(`已清理 ${r.cleared} 条旧工具输出，释放约 ${fmtTokens(r.saved ?? 0)} tokens`);
        else
            toast('暂无可清理的旧工具输出');
    });
}
const goalHooks = {
    set: async (g) => {
        const id = g ? await ensureSession() : S.current;
        if (!id)
            return;
        if (g)
            toBottom();
        await call('chat.goal', id, g);
    },
    running: () => Boolean(currentView()?.state.running),
};
/** /goal：不带参数打开对话框；/goal clear 取消；/goal 条件 --check 命令 直接设定并开始 */
async function goalCommand(arg) {
    const p = parseGoalArg(arg);
    const cur = currentView()?.state.goal;
    if (p.action === 'dialog')
        return goalDialog(cur, goalHooks);
    if (p.action === 'clear')
        return void act(() => goalHooks.set(null));
    if (!p.goal.text)
        return goalDialog(cur, goalHooks, p.goal);
    try {
        await goalHooks.set(p.goal);
    }
    catch (e) {
        errorToast(e);
        composer.setText(`/goal ${arg}`);
    }
}
/** 压缩到这里：这条消息之前的对话写成摘要，从这条开始原样保留 */
async function compactTo(ts) {
    const v = currentView();
    if (!v)
        return;
    if (busy(v))
        return toast('运行中不能压缩');
    const ok = await confirmDialog({
        title: '压缩到这里？',
        message: '这条消息之前的对话会总结成一份摘要，从这条消息开始的内容原样保留。适合前面在摸索、走了弯路，后面才是正事的会话。之前的消息仍然可以回看，但不能再回滚到这条之前。',
        ok: '压缩',
    });
    if (ok)
        await act(() => call('chat.compactTo', v.sid, ts));
}
async function rename(id) {
    const s = S.sessions.find(x => x.id === id);
    const t = await promptDialog({ title: '重命名会话', value: s?.title ?? '' });
    if (t === null)
        return;
    await act(() => call('session.rename', id, t));
}
async function pin(id) {
    const s = S.sessions.find(x => x.id === id);
    await act(async () => {
        await call('session.pin', id, !s?.pinned);
        await refreshSessions();
    });
}
async function exportMd(id) {
    const meta = S.sessions.find(x => x.id === id);
    const defaultDomain = currentWorkspaceMode() === 'chat'
        ? 'daily'
        : (currentWorkDomain() === 'auto' ? 'coding' : currentWorkDomain());
    let domain = defaultDomain;
    let format = 'html';
    let scope = 'full';
    const titleInp = h('input', {
        class: 'input',
        value: meta?.customTitle || meta?.title || 'JANUS 任务报告',
        placeholder: '输入报告标题',
    });

    const domains = [
        ['ir', '应急响应报告', 'pulse'],
        ['forensics', '电子取证报告', 'shield'],
        ['security', '攻防安全报告', 'target'],
        ['coding', '代码工程审计', 'code'],
        ['daily', '调研与纪要', 'spark'],
    ];
    const formats = [
        ['html', '独立 HTML 报告', '现代排版 + 打印即 PDF + SHA-256 校验章'],
        ['docx', '富文本 Word (.docx)', '支持标题、加粗、表格、代码块与引用'],
        ['pdf', 'PDF 文档 (.pdf)', 'Chromium A4 排版直出'],
        ['md', 'Markdown (.md)', '纯文本结构化报告（含元信息表）'],
        ['xlsx', 'Excel (.xlsx)', '按行结构化表格存档'],
    ];
    const scopes = [
        ['full', '完整过程版（含提问与证据）'],
        ['conclusions', '精简结论版（仅助手关键结论）'],
    ];

    const body = h('div', { class: 'exp-body' });
    let closeDlg = null;

    const renderBody = () => {
        body.replaceChildren(
            h('label', { class: 'fld' }, h('span', null, '报告标题'), titleInp),
            h('div', { class: 'exp-sec' },
                h('div', { class: 'exp-lbl' }, '领域封面模板'),
                h('div', { class: 'exp-seg' },
                    ...domains.map(([val, lbl, ic]) => h('button', {
                        type: 'button',
                        class: `exp-chip${domain === val ? ' on' : ''}`,
                        onclick: () => { domain = val; renderBody(); },
                    }, icon(ic), lbl)))),
            h('div', { class: 'exp-sec' },
                h('div', { class: 'exp-lbl' }, '导出格式'),
                h('div', { class: 'exp-grid' },
                    ...formats.map(([val, lbl, desc]) => h('button', {
                        type: 'button',
                        class: `exp-card${format === val ? ' on' : ''}`,
                        onclick: () => { format = val; renderBody(); },
                    }, h('b', null, lbl), h('small', null, desc))))),
            h('div', { class: 'exp-sec' },
                h('div', { class: 'exp-lbl' }, '内容范围'),
                h('div', { class: 'exp-seg' },
                    ...scopes.map(([val, lbl]) => h('button', {
                        type: 'button',
                        class: `exp-chip${scope === val ? ' on' : ''}`,
                        onclick: () => { scope = val; renderBody(); },
                    }, lbl)))),
            h('div', { class: 'actions', style: 'margin-top:14px' },
                h('button', { type: 'button', class: 'btn ghost', onclick: () => closeDlg?.() }, '取消'),
                h('button', {
                    type: 'button',
                    class: 'btn primary',
                    onclick: async (e) => {
                        const btn = e.currentTarget;
                        btn.disabled = true;
                        try {
                            const res = await call('session.exportReport', id, {
                                domain,
                                format,
                                scope,
                                title: titleInp.value.trim(),
                            });
                            if (res?.path) {
                                closeDlg?.();
                                toast(`报告已导出：${res.path}（SHA-256 ${res.sha256.slice(0, 12)}…）`);
                            }
                        }
                        catch (err) {
                            errorToast(err);
                        }
                        finally {
                            btn.disabled = false;
                        }
                    },
                }, icon('download'), '选择保存位置并导出')));
    };

    renderBody();
    closeDlg = openDialog({
        title: '导出专业报告',
        message: '自动套用领域封面元信息并附加正文 SHA-256 完整性校验章，支持 HTML / 富文本 Word / PDF / Markdown / Excel。',
        wide: true,
        body,
    });
}
function queuedFor(id) {
    return S.views.get(id)?.queue ?? detachedQueues.get(id) ?? [];
}
function canArchive(id) {
    return !queuedFor(id).length && !flushing.has(id);
}
async function archiveOne(id) {
    if (!canArchive(id)) return false;
    await call('session.archive', id, true);
    // A message may have arrived while the IPC request was in flight.
    if (!canArchive(id)) {
        await call('session.archive', id, false);
        return false;
    }
    S.views.delete(id);
    if (S.current === id) {
        S.current = null;
        renderHome();
    }
    return true;
}
async function archive(id) {
    await act(async () => {
        if (!await archiveOne(id)) return toast('还有待发消息，请先暂存或处理队列再归档。');
        toast('已归档（设置 → 已归档 里可以恢复）');
        await refreshSessions();
    });
}
/** 一键归档指定工作区下全部未置顶、未运行的会话 */
async function archiveWorkspace(loc, ids) {
    const candidates = Array.isArray(ids) ? ids.filter(Boolean) : [];
    if (!candidates.length) return;
    const list = candidates.filter(canArchive);
    if (!list.length) return toast('这些会话还有待发消息，请先暂存或处理队列再归档。');
    const label = locLabel(loc);
    if (!(await confirmDialog({
        title: `归档「${label}」的 ${list.length} 个会话？`,
        message: '跳过已置顶、正在运行或有待发消息的会话。已暂存的文本会保留，可在「设置 → 已归档」恢复会话。',
        ok: `归档 ${list.length} 个`,
    })))
        return;
    await act(async () => {
        let done = 0;
        for (const id of list) {
            try {
                if (await archiveOne(id)) done++;
            }
            catch { }
        }
        toast(`已归档「${label}」的 ${done} 个会话` + (done < candidates.length ? `，跳过 ${candidates.length - done} 个` : '') + '（设置 → 已归档 可恢复）');
        await refreshSessions();
    });
}
async function removeSession(id) {
    const s = S.sessions.find(x => x.id === id);
    if (heldMessages.saving(id)) return toast('正在暂存消息，请稍后再删除会话。');
    if (flushing.has(id)) return toast('正在提交队列，请稍后再删除会话。');
    const held = heldMessages.summary(id);
    if (held?.error) return toast('暂存文件异常，已保留会话。请检查本机数据目录下的 held-queues。');
    const queued = queuedFor(id).slice();
    const affected = ['对话记录'];
    const marked = turnMarks.count(id);
    const markStamp = turnMarks.stamp(id);
    if (marked) affected.push(marked + ' 个回看标记');
    if (held?.count) affected.push(`本机暂存的 ${held.count} 条消息`);
    if (queued.length) affected.push(`${queued.length} 条待发消息`);
    const message = affected.join('、') + '会被删除。项目里的文件不受影响。';
    if (!(await confirmDialog({ title: `删除「${s?.title ?? '会话'}」？`, message, ok: '删除', danger: true, defaultCancel: true })))
        return;
    await act(async () => {
        const next = queuedFor(id);
        if (turnMarks.stamp(id) !== markStamp)
            return toast('回看标记已变化，请重新核对后再删除。');
        if (flushing.has(id) || queued.length !== next.length || queued.some((item, i) => item !== next[i]))
            return toast('队列已变化，请重新核对后再删除。');
        removingSessionIds.add(id);
        if (S.current === id) {
            openSeq++;
            S.current = null;
            renderHome();
        }
        try {
            await call('session.remove', id, held?.revision ?? '');
            heldMessages.forget(id);
            turnMarks.forget(id);
            forgetWatch(id);
            detachedQueues.delete(id);
            S.views.delete(id);
        }
        finally {
            removingSessionIds.delete(id);
        }
        await refreshSessions();
    });
}
function sessionMenu() {
    const v = currentView();
    if (!v)
        return;
    const pinnedNow = Boolean(S.sessions.find(x => x.id === v.sid)?.pinned);
    showMenu(titleBtn, [
        { label: pinnedNow ? '取消置顶' : '置顶', icon: 'pin', onClick: () => void pin(v.sid) },
        { label: '重命名', icon: 'edit', onClick: () => void rename(v.sid) },
        { label: '分叉为新会话', icon: 'fork', onClick: () => void fork(v.sid) },
        { label: '复核此会话的行动…', icon: 'history', onClick: () => openSettings('audit', { sessionId: v.sid }) },
        { label: '导出某个题目 WP…', icon: 'book', onClick: () => openChallengeWriteupModal(v.sid) },
        { label: '导出会话…', icon: 'download', onClick: () => void exportMd(v.sid) },
        { label: '压缩上下文', icon: 'zap', onClick: () => void compact() },
        { sep: true },
        { label: '归档', icon: 'archive', onClick: () => void archive(v.sid) },
        { label: '删除会话', icon: 'trash', danger: true, onClick: () => void removeSession(v.sid) },
    ], { width: 220 });
}
function openHomeExploration() {
    const host = h('div', { class: 'exploration-host exploration-dialog-host' });
    let close = () => { };
    let closed = false;
    const openLoc = currentLoc();
    const exp = new ExplorationPanel({
        container: host,
        getContext: () => (closed ? null : { sid: undefined, loc: openLoc, view: null }),
        onOpenSession: async (id) => {
            await refreshSessions();
            await openSession(id);
            close();
            togglePanel('exploration', true);
        },
    });
    close = openDialog({
        title: '深度探索',
        wide: true,
        body: host,
        onClose: () => {
            closed = true;
            exp.destroy();
        },
    });
    exp.update({ sid: undefined, loc: openLoc, view: null, state: null });
}
function togglePanel(tab, force, file) {
    if (S.screen !== 'session') {
        if (tab === 'exploration' && force !== false)
            openHomeExploration();
        else if (force !== false)
            toast('打开一条会话后即可展开工作台', 'info', 2000);
        if (panel.isOpen) {
            panel.hide({ silent: true });
            layout.classList.remove('panel-open');
            syncPanelBtn();
        }
        return;
    }
    reading.hold();
    if (focusMode) {
        setFocusMode(false);
        force ??= true;
    }
    const open = force ?? (!panel.isOpen || (tab !== undefined && tab !== S.panelTab));
    if (open)
        panel.show(tab, file);
    else
        panel.hide();
    layout.classList.toggle('panel-open', panel.isOpen);
    syncPanelBtn();
    workspace?.apply();
    saveWorkspacePrefs({ panelOpen: panel.isOpen });
}
function toggleTerminal(force) {
    const open = force ?? terminal.el.hidden;
    if (open)
        terminal.show();
    else
        terminal.hide();
    termBtn.classList.toggle('on', !terminal.el.hidden);
    termBtn.setAttribute('aria-pressed', String(!terminal.el.hidden));
}
function paletteCommands() {
    const v = currentView();
    const dark = document.documentElement.dataset.dark === '1';
    const list = [
        { label: '新建会话', icon: 'plus', keys: 'Ctrl+N', run: () => void newSession() },
        { label: '回看标记', icon: 'bookmark', hint: '已收藏的对话轮次 · 书签', run: () => showInbox('marks') },
        { label: '任务看板', icon: 'layers', hint: '分栏查看进度、临时关注会话', run: () => showInbox('board') },
        { label: '任务收件箱', icon: 'inbox', keys: 'F7', hint: '待处理、运行中、复核点、恢复与结果', run: () => showInbox() },
        { label: '打开项目文件夹…', icon: 'folder', keys: 'Ctrl+Shift+O', run: () => void pickProject(S.screen !== 'session') },
        ...(['home', 'session'].includes(S.screen) ? [{ label: '运行方案…', icon: 'sliders', keys: 'F8', hint: '计划、协作、权限、队列、MCP', run: showRunSetup }] : []),
        { label: '快速运行工作流…', icon: 'flow', hint: '/wf', run: () => void openWorkflowPicker() },
        { label: '工作流', icon: 'flow', hint: '模板、我的工作流', run: () => go('workflows') },
        { label: '定时任务', icon: 'calendar', run: () => go('tasks') },
        { label: '项目', icon: 'folder', run: () => go('projects') },
        { label: '子 Agent', icon: 'bot', hint: '内置和自定义的子 Agent', run: () => openSettings('agents') },
        { label: '设置', icon: 'settings', keys: 'Ctrl+,', run: () => openSettings('general') },
        { label: '小工具与自动准备', icon: 'cards', hint: '工具箱 · 下载、校验、jq、yq、dasel、shfmt、rg', run: () => openSettings('utilities') },
        { label: '电脑操作与自检', icon: 'monitor', hint: 'Computer · 桌面、键鼠、截图、窗口控件、OCR 文字识别', run: () => openSettings('computer') },
        { label: '模型服务', icon: 'spark', hint: 'API Key、模型', run: () => openSettings('providers') },
        { label: 'SSH 连接', icon: 'server', run: () => openSettings('connections') },
        { label: 'MCP 插件', icon: 'plug', run: () => openSettings('mcp') },
        { label: 'Skills', icon: 'book', run: () => openSettings('skills') },
        { label: '项目说明与记忆', icon: 'user', hint: 'SOLO.md、自定义指令', run: () => openSettings('personal') },
        { label: '记录经验到 SOLO.md…', icon: 'book', hint: '/lesson', run: () => void lessonCommand('') },
        { label: 'Agent 全面自检与自优化…', icon: 'pulse', hint: '/doctor', run: () => void send('/doctor', []) },
        { label: '从当前会话提炼可复用技能…', icon: 'spark', hint: '/learn', run: () => void learnCommand('') },
        { label: '新建隔离 Git Worktree 会话…', icon: 'branch', hint: '/worktree', run: () => void newWorktree(currentLoc()) },
        { label: '一键化安装模块环境（软件 / MCP / Skills）…', icon: 'zap', hint: '选盘符 + 进度条', run: showToolSetup },
        { label: '检查在线更新与自动升级配置…', icon: 'download', hint: 'GitHub / latest.json', run: () => openSettings('about') },
        { label: '行动复核：查看时间线与导出…', icon: 'shield-check', hint: '审计账本 / SHA-256', run: () => openSettings('audit') },
        { label: '编程开发工具箱…', icon: 'code', hint: 'Work 编程', run: () => openSettings('coding') },
        { label: '攻防安全工具箱…', icon: 'target', hint: 'Work 攻防', run: () => openSettings('security') },
        { label: '电子取证与检材检索库…', icon: 'shield', hint: '/forensics · Work 取证', run: () => openSettings('forensics') },
        { label: '应急响应工具箱（IR / SOC）…', icon: 'pulse', hint: '/ir · Work 应急', run: () => openSettings('ir') },
        { label: 'Chat 效率工具箱（日常事务）…', icon: 'spark', hint: 'Chat 日常', run: () => openSettings('daily') },
        { label: currentWorkspaceMode() === 'chat' ? '切换到 Work 工作台模式' : '切换到 Chat 日常助手模式', icon: 'layers', run: () => void setWorkspaceMode(currentWorkspaceMode() === 'chat' ? 'work' : 'chat') },
        ...WORK_DOMAIN_MODES.map(m => ({ label: `Work 领域模式：${m.tag}`, icon: m.icon, hint: `/mode ${m.id}`, run: () => void setWorkDomain(m.id) })),
        { label: '设置攻防授权靶标范围（RoE Scope）…', icon: 'shield', hint: S.prefs?.securityScope || '/scope', run: () => void openSecurityScopeDialog() },
        { label: '赛题投放 / CTF 平台自动爬题…', icon: 'target', hint: '/ctf · 加新题 / 自动登录做题', run: () => openChallengeHub(challengeHubHooks) },
        ...(v ? [
            { label: '多智能体协作团队工作台（共享 DAG · CAS · 邮箱）…', icon: 'layers', keys: 'Alt+T', hint: '/team · 预设组建 / 派发就绪任务', run: () => openTeamWorkbench('board') },
            { label: 'DeepSeek Harness 执行轨迹 · Ralph · 插件内核…', icon: 'pulse', keys: 'Alt+J', hint: '/trajectory · /ralph · 轮次分叉与导出', run: () => openTeamWorkbench('trajectory') },
            { label: 'JANUS Architecture Studio（9 节点运行时拓扑指挥台）…', icon: 'flow', keys: 'Alt+G', hint: '/arch · 实时拓扑 / 规范预言机 / 风险雷达', run: () => openArchStudio() },
            { label: '打开子 Agent 直接对话抽屉（需求细化）…', icon: 'message', keys: 'Alt+A', hint: '/agents · 运行中插话 / 多轮细化', run: () => openSubagentChat() },
            { label: '查看本会话真实交付物核验清单…', icon: 'check', hint: '/deliverables · 零开销磁盘与验证核对', run: () => openInsightsModal('deliverables') },
            { label: '一键导出某个题目 Writeup (WP)…', icon: 'book', hint: '/wp · 选定单题秒出或 AI 精修', run: () => openChallengeWriteupModal(v.sid) },
        ] : []),
        ...(currentLoc() && !isRemote(currentLoc()) ? [
            { label: '在文件资源管理器中打开当前工作区', icon: 'folder', hint: locName(currentLoc()), run: () => void call('shell.open', currentLoc()).catch(errorToast) },
            { label: '在外部系统终端中打开当前工作区', icon: 'terminal', hint: locName(currentLoc()), run: () => void act(() => call('shell.terminal', currentLoc())) },
        ] : []),
        { label: 'AgentShield 安全姿态与 MCP 指纹钉扎…', icon: 'shield-check', hint: '/shield · 0–100 评分与重钉', run: () => openInsightsModal('shield') },
        { label: '双层抗 AI 渗透防御台（欺骗 · 自适应 WAF · 覆盖率）…', icon: 'shield', hint: '/defense · 零 LLM 反代 / ModSecurity', run: () => openDefenseModal('deception') },
        { label: 'Java 白盒代码审计工作台（15 类 · Gap 门禁 · 盲审）…', icon: 'search', hint: '/java-audit · 零编译索引 / SHA-256 锚点', run: () => openJavaAuditModal(currentLoc()) },
        { label: 'JANUS 专属 CTF 攻防专家人格预览与开关…', icon: 'target', hint: '/persona · /ctf-persona · 攻防时按 CTF 工程化模板作答', run: () => openCtfPersonaModal() },
        { label: '本机融合环境驾驶舱（Windows · GPU · WSL2 代理 · 逆向 MCP · Muteki）…', icon: 'terminal', hint: '/env · 120+ 工具链 / 显存建议 / MCP 桥接', run: () => openEnvCockpitModal('overview', { fillComposer: (val) => { const cur = composer.ta.value.trim(); composer.ta.value = cur ? `${cur}\n${val}` : val; composer.autosize(); composer.updateSend(); composer.ta.focus(); } }) },
        { label: 'Muteki 编排清单与 Harness 竞赛镜像工作台…', icon: 'spark', hint: '/muteki · /fusion · Handoff 生成/零密钥校验 / Docker 速查', run: () => openEnvCockpitModal('muteki', { fillComposer: (val) => { const cur = composer.ta.value.trim(); composer.ta.value = cur ? `${cur}\n${val}` : val; composer.autosize(); composer.updateSend(); composer.ta.focus(); } }) },
        { label: '随手编解码、经典密码与熵值工作台（Magic · JWT · XOR · Caesar）…', icon: 'code', hint: '/codec · 0ms 本地零 LLM 编解码与密码分析台', run: () => openCodecModal('', { fillComposer: (val) => { const cur = composer.ta.value.trim(); composer.ta.value = cur ? `${cur}\n${val}` : val; composer.autosize(); composer.updateSend(); composer.ta.focus(); } }) },
        { label: '程序性本能记忆（Instincts）管理…', icon: 'spark', hint: '/instincts · 置信度强化与清理', run: () => openInsightsModal('instincts') },
        { label: '技能库健康体检（Skill Doctor）…', icon: 'check', hint: '/skill-doctor · 缺头/重名/断链/注入静态检查', run: () => openSkillDoctorModal(currentLoc()) },
        { label: 'Sapper 离线攻防知识库…', icon: 'book', hint: '/kb · 70+ 条实战卡与现成命令', run: () => openSapperModal('kb') },
        { label: '盲点审计与跨题情报复用…', icon: 'shield', hint: '/blindspot · 零 Token 体检', run: () => openSapperModal('blindspot') },
        { label: '推理验证与多视角调度台…', icon: 'target', hint: '/verify · 能力依赖与独立复核', run: () => openSapperModal('reasoning') },
        { label: dark ? '切换到浅色主题' : '切换到深色主题', icon: dark ? 'sun' : 'moon', run: () => void act(async () => (S.prefs = await call('prefs.set', { theme: dark ? 'light' : 'dark' }))) },
        { label: 'Studio 外观工作室（材质 / 强调色 / 排版 / 密度）…', icon: 'palette', keys: 'Alt+P', hint: '实时浮层调色盘：Studio · Aurora · 纯黑 · 书房', run: () => openStudioAppearance(rail.btns.get('theme')) },
        ...(S.screen === 'session' ? [{ label: focusMode ? '退出专注模式' : '进入专注模式', icon: 'eye', keys: 'F9', run: () => setFocusMode(!focusMode) }] : []),
        { label: '显示/隐藏侧边栏', icon: 'sidebar', keys: 'Ctrl+B', run: () => setSidebar(!sidebarShown()) },
        { label: '深度探索…', icon: 'map', hint: '目标、步骤与证据', run: () => (S.screen === 'session' ? togglePanel('exploration', true) : openHomeExploration()) },
        { label: '工作台面板', icon: 'panel', keys: 'Ctrl+J', run: () => togglePanel() },
        { label: '终端', icon: 'terminal', keys: 'Ctrl+`', run: () => toggleTerminal() },
        { label: '键盘快捷键', icon: 'keyboard', run: () => openSettings('shortcuts') },
        ...VIEWS.filter(x => x.id !== (S.prefs.view ?? 'normal')).map(x => ({ label: `对话视图：${x.label}`, icon: x.icon, hint: x.sub, keys: 'Ctrl+O', run: () => void setView(x.id) })),
    ];
    if (v) {
        const sid = v.sid;
        const pinnedNow = Boolean(S.sessions.find(x => x.id === sid)?.pinned);
        const modes = [['plan', '计划模式'], ['ask', '逐个确认'], ['direct', '命令直行'], ['edits', '自动接受编辑'], ['auto', '自动模式（AI 审核）'], ['yolo', '跳过权限']];
        list.push(...modes.filter(([m]) => m !== v.state.mode).map(([m, l]) => ({ label: `权限模式：${l}`, icon: 'shield', run: () => void act(() => call('chat.options', sid, { mode: m })) })), { label: v.state.web ? '关闭联网' : '开启联网', icon: 'globe', run: () => void act(() => call('chat.options', sid, { web: !v.state.web })) }, { label: '上下文与轨迹深度体检…', icon: 'pulse', hint: '/context', run: () => void openContextHud() }, { label: '跳到下一条报错', icon: 'alert', hint: 'Alt+E', run: () => jumpTranscriptError(1) }, { label: '快捷键与指令速查…', icon: 'book', hint: 'Ctrl+/', run: () => showShortcuts() }, { label: '清理旧工具输出', icon: 'compress', hint: '/prune', run: () => void pruneTools() }, { label: '压缩上下文', icon: 'zap', hint: '/compact', run: () => void compact() }, { label: '整理并巩固长期记忆（Dream）', icon: 'spark', hint: '/dream', run: () => void act(() => call('chat.send', sid, '/dream', [])) }, { label: '刷新持久化进度账本（Progress）', icon: 'book', hint: '/progress', run: () => void act(() => call('chat.send', sid, '/progress', [])) }, { label: '新会话交接（重置上下文）', icon: 'fork', hint: '/handoff', run: () => void continueNew(sid) }, { label: '查看当前改动 Diff', icon: 'file-edit', hint: '/diff', run: () => togglePanel('changes', true) }, { label: v.state.goal ? '修改目标…' : '设定目标…', icon: 'target', hint: '/goal：做到达成为止', run: () => goalDialog(v.state.goal, goalHooks) }, ...(v.state.goal ? [{ label: '取消目标', icon: 'x', run: () => void act(() => goalHooks.set(null)) }] : []), { label: pinnedNow ? '取消置顶当前会话' : '置顶当前会话', icon: 'pin', run: () => void pin(sid) }, { label: '分叉当前会话', icon: 'fork', run: () => void fork(sid) }, { label: '导出当前会话…', icon: 'download', run: () => void exportMd(sid) }, { label: '重命名当前会话', icon: 'edit', run: () => void rename(sid) });
        if (busy(v))
            list.unshift({ label: v.state.workflow?.active ? '停止工作流' : '停止生成', icon: 'stop', keys: 'Esc', run: () => stopCurrent() });
        else if (v.state.bgAgents || v.state.bgCommands)
            list.unshift({ label: '停止后台任务', icon: 'stop', keys: 'Ctrl+.', run: () => void stopBackgroundTasks(v.sid) });
    }
    return list;
}
function openSearch() {
    openCommandCenter({
        commands: paletteCommands, openSession, bindCommittedSearch,
        openWorkflow: (w, loc) => runDialog(w, wfHooks, loc || undefined),
    });
}
// Invalidate outstanding lookups as soon as composition begins, but never
// search unfinished text. Chromium can emit a final input after compositionend.
function bindCommittedSearch(input, commit, invalidate = () => {}) {
    let composing = false, pending = false, last = input.value;
    const begin = () => {
        if (!pending) invalidate();
        pending = true;
    };
    const finish = () => {
        composing = false;
        if (!pending && input.value === last) return;
        if (!pending) invalidate();
        pending = false;
        last = input.value;
        commit();
    };
    input.addEventListener('compositionstart', () => { composing = true; begin(); });
    input.addEventListener('compositionend', finish);
    input.addEventListener('input', e => {
        if (composing || e.isComposing) begin();
        else finish();
    });
    // Some IMEs omit compositionend when the field loses focus. Reconcile on
    // return, not while a closing dialog is losing focus.
    input.addEventListener('blur', () => { composing = false; });
    input.addEventListener('focus', () => { if (pending && !composing) finish(); });
    return e => composing || pending || !!e?.isComposing || e?.keyCode === 229;
}
let findBar = null;
// Do not reuse a number when the bar is closed and opened again.
let findRequestSerial = 0;
function openFind() {
    if (findBar) {
        const field = findBar.querySelector('input');
        field.focus();
        field.select();
        return;
    }
    const opener = document.activeElement;
    const input = h('input', { placeholder: '在对话中查找', 'aria-label': '在对话中查找' });
    const count = h('span', { class: 'count', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
    const number = h('span', { inert: true });
    count.appendChild(number);
    let caret = null;
    const rememberCaret = () => document.activeElement === input
        ? [input.selectionStart, input.selectionEnd, input.selectionDirection] : null;
    const restoreCaret = saved => {
        if (!saved || findBar !== bar || editing()) return;
        if (document.activeElement === document.body) input.focus({ preventScroll: true });
        if (document.activeElement === input) input.setSelectionRange?.(...saved);
    };
    let activeId = null;
    const showCount = (text, description, busy = false) => {
        count.setAttribute('aria-busy', String(busy));
        count.title = description;
        count.setAttribute('aria-label', description);
        number.textContent = text;
    };
    const reset = () => {
        activeId = null;
        showCount('', '');
    };
    const current = id => findBar === bar && activeId !== null && id === activeId && input.value && !editing();
    const go = async (forward, next) => {
        if (findBar !== bar || !input.value || editing()) return;
        caret = rememberCaret();
        const id = activeId = ++findRequestSerial;
        showCount('', '正在查找', true);
        try {
            // Refocusing the editable field creates a selection that would
            // restart native Find at the caret instead of the current hit.
            if (document.body.moveBefore && document.body.lastChild !== bar) document.body.moveBefore(bar, null);
            if (next) document.getSelection?.()?.removeAllRanges();
            await call('win.find', input.value, forward, next, id);
        } catch {
            if (current(id)) {
                activeId = null;
                showCount('失败', '查找失败，请重试');
            }
        }
    };
    const stop = () => {
        const saved = rememberCaret();
        void call('win.stopFind').then(() => {
            if (!input.value) restoreCaret(saved);
        }).catch(() => {});
    };
    const close = () => {
        if (findBar !== bar) return;
        reset();
        stop();
        tail?.disconnect();
        bar.remove();
        findBar = null;
        if (opener?.isConnected && !opener.closest?.('.leaving')) opener.focus?.({ preventScroll: true });
    };
    const editing = bindCommittedSearch(input, () => {
        if (findBar !== bar) return;
        if (input.value) void go(true, false);
        else stop();
    }, reset);
    input.addEventListener('keydown', e => {
        if (e.defaultPrevented) return;
        if (editing(e)) { e.stopPropagation?.(); return; }
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault?.();
        e.stopPropagation?.();
        if (e.key === 'Escape') close();
        else go(!e.shiftKey, true);
    });
    const bar = h('div', { class: 'findbar' }, input, count, iconBtn('up', '上一个', () => go(false, true)), iconBtn('down', '下一个', () => go(true, true)), iconBtn('x', '关闭', close));
    bar.setCount = (matches, active, id) => {
        if (!current(id)) return;
        const total = Number.isInteger(matches) && matches >= 0 ? matches : null;
        if (total === null) return;
        const position = Number.isInteger(active) && active > 0 && active <= total ? active : 0;
        const text = !total ? '0' : position ? position + '/' + total : String(total);
        const description = !total ? '没有匹配项' : position ? '第 ' + position + ' 项，共 ' + total + ' 项' : '共 ' + total + ' 项';
        showCount(text, description);
        restoreCaret(caret);
    };
    findBar = bar;
    // Keep the editable field last in Chromium's find order. moveBefore
    // preserves focus and the IME when sibling overlays are added.
    document.body.appendChild(bar);
    const tail = document.body.moveBefore && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            if (findBar === bar && bar.parentNode === document.body && document.body.lastChild !== bar)
                document.body.moveBefore(bar, null);
        }) : null;
    tail?.observe(document.body, { childList: true });
    input.focus();
}
// ───────── 事件 ─────────
// 贴底滚动：用户没往上翻时，内容变高（流式输出、卡片展开、输入区变高）都自动滚到底
const reading = sessionReading({
    scroller, transcript, following: () => pinned,
    setFollowing(value) { pinned = value; followedTop = null; },
    goLatest() { toBottom(); scheduleFollowBottom(); },
    sync(fresh) {
        if (fresh) toBottomBtn.classList.add('fresh');
        syncToBottom();
        turnNav.scheduleSyncActive();
    },
});
let pinned = true;
// 内部实现说明
// from several lines above the bottom.
const atBottom = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1;
let returnFrame = 0, followedTop = null;
function stopReturn() {
    if (returnFrame) cancelAnimationFrame(returnFrame);
    returnFrame = 0;
}
function followEnd() {
    scroller.scrollTop = scroller.scrollHeight;
    followedTop = scroller.scrollTop;
}
function toBottom() {
    stopReturn();
    pinned = true;
    followEnd();
    syncToBottom();
    if (typeof turnNav !== 'undefined')
        turnNav.scheduleSyncActive();
}
function syncToBottom() {
    const show = S.screen === 'session' && !pinned && !atBottom();
    toBottomBtn.classList.toggle('show', show);
    toBottomBtn.tabIndex = show ? 0 : -1;
    if (!show)
        toBottomBtn.classList.remove('fresh');
}
toBottomBtn.addEventListener('click', () => {
    if (globalThis.document?.documentElement?.dataset?.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches) return toBottom();
    stopReturn();
    pinned = true;
    syncToBottom();
    const start = scroller.scrollTop, began = performance.now();
    // 内部实现说明
    // 内部实现说明
    const step = now => {
        if (!pinned || S.screen !== 'session') { returnFrame = 0; return; }
        const t = Math.max(0, Math.min(1, (now - began) / 200));
        if (t >= 1) { returnFrame = 0; toBottom(); return; }
        const end = scroller.scrollHeight - scroller.clientHeight;
        scroller.scrollTop = start + (end - start) * (1 - (1 - t) ** 3);
        returnFrame = requestAnimationFrame(step);
    };
    returnFrame = requestAnimationFrame(step);
});
scroller.addEventListener('scroll', () => {
    // A queued event from our own write may arrive after the next chunk grew
    // 内部实现说明
    if (!returnFrame && !(pinned && scroller.scrollTop === followedTop && !atBottom())) {
        pinned = atBottom();
        followedTop = pinned ? scroller.scrollTop : null;
    }
    topbar.classList.toggle('scrolled', scroller.scrollTop > 4);
    syncToBottom();
    if (typeof turnNav !== 'undefined')
        turnNav.scheduleSyncActive();
});
function interruptReturn() {
    if (!returnFrame) return;
    stopReturn();
    pinned = atBottom();
    followedTop = null;
    syncToBottom();
}
scroller.addEventListener('pointerdown', interruptReturn, { passive: true });
scroller.addEventListener('keydown', e => {
    if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) interruptReturn();
});
scroller.addEventListener('wheel', e => {
    if (e.ctrlKey || e.defaultPrevented || e.deltaY >= 0) return;
    // 内部实现说明
    for (let el = e.target; el && el !== scroller; el = el.parentElement) {
        if (el.scrollTop > 0 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return;
    }
    interruptReturn();
    if (scroller.scrollTop > 0) pinned = false;
}, { passive: true });
let followRaf = 0;
let followTimer = 0;
function flushFollowBottom() {
    if (followRaf) {
        cancelAnimationFrame(followRaf);
        followRaf = 0;
    }
    if (followTimer) {
        clearTimeout(followTimer);
        followTimer = 0;
    }
    if (pinned && !returnFrame && S.screen === 'session')
        followEnd();
}
function scheduleFollowBottom() {
    if (!followRaf)
        followRaf = requestAnimationFrame(flushFollowBottom);
    if (!followTimer)
        followTimer = setTimeout(flushFollowBottom, 80);
}
const follow = new ResizeObserver(() => {
    if (S.screen !== 'session') return;
    if (!pinned && atBottom()) {
        pinned = true;
        followedTop = scroller.scrollTop;
        syncToBottom();
    }
    if (pinned && !returnFrame) scheduleFollowBottom();
});
follow.observe(scroller);
follow.observe(transcript.el);
function applyEvent(ev) {
    if (typeof promptReads !== 'undefined')
        promptReads.observe(ev);
    if (ev.type === 'update-ready') {
        S.boot.update = ev.version || null;
        sidebar.setUpdate(S.boot.update);
        rail.setUpdate(Boolean(S.boot.update));
        return;
    }
    if (ev.type === 'remote-update-available')
        return void sidebar.setRemoteUpdate(ev.version);
    if (ev.type === 'sessions')
        return refreshSessionsSoon();
    if (ev.type === 'tasks')
        return void tasksRefresh?.();
    if (ev.type === 'terminal')
        return terminal.onEvent(ev.tid, ev.chunk, ev.exit);
    if (ev.type === 'subagent')
        return subagentChat?.onEvent(ev);
    if (ev.type === 'team' || ev.type === 'trajectory')
        return teamView?.notifyTeamWorkbenchEvent(ev.sid, ev.type);
    if (ev.type === 'computer.takeover') {
        if (!ev.sid || typeof ev.sid !== 'string' || !['escape', 'pointer'].includes(ev.reason)) return;
        // The main process has already requested the stop. Only pause the
        // owning session's pending messages, including an in-flight flush.
        pauseQueueForStop(ev.sid);
        const owner = S.views.get(ev.sid);
        if (busy(owner)) stoppingSids.add(ev.sid);
        const current = currentView()?.sid === ev.sid;
        if (owner && current) renderDock(owner);
        const source = ev.reason === 'escape' ? 'Esc' : '鼠标';
        toast('已通过' + source + '接管电脑，' + (current ? '本会话' : '对应会话') + '的消息队列已暂停。', 'info', 4000, 'computer-takeover');
        return;
    }
    if (ev.type === 'focus-session')
        return void openSession(ev.sid);
    if (ev.type === 'open-settings')
        return openSettings(ev.page);
    if (ev.type === 'theme') {
        document.documentElement.dataset.dark = ev.dark ? '1' : '0';
        return sidebar.render();
    }
    if (ev.type === 'find')
        return findBar?.setCount?.(ev.matches, ev.active, ev.requestId);
    if (ev.type === 'mcp')
        return;
    // 0.19.0：后台拉到新的模型列表后，重新读配置，模型菜单就能看到
    if (ev.type === 'config')
        return void call('config.get').then(c => {
            if (c) {
                S.config = c;
                emit('config');
            }
        }).catch(() => { });
    if (ev.type==='permission-done') repliesInFlight.delete(`p:${ev.sid}:${ev.pid}`);
    if (ev.type==='question-done') repliesInFlight.delete(`q:${ev.sid}:${ev.qid}`);
    const v = S.views.get(ev.sid);
    if (!v) {
        // 没打开过的会话（例如定时任务）在后台完成：侧边栏标记
        if (ev.type === 'state') {
            const prev = S.sessions.find(s => s.id === ev.sid);
            const idle = !ev.state.running && !ev.state.workflow?.active && !ev.state.waiting;
            if (idle && (!prev || prev.running || prev.waiting)) S.unread.add(ev.sid);
            if (prev) updateSidebarRow(ev.state);
            if (!prev || idle) refreshSessionsSoon();
        }
        return;
    }
    const isCur = ev.sid === S.current && S.screen === 'session';
    switch (ev.type) {
        case 'item': {
            const existing = v.byId.get(ev.item.id);
            if (existing) {
                Object.assign(existing, ev.item);
                if (isCur) {
                    transcript.patch(ev.item.id, ev.item);
                    if (typeof chatFlagTicker !== 'undefined')
                        chatFlagTicker.update(v, true);
                    if (ev.item.kind === 'user' && typeof turnNav !== 'undefined') {
                        turnNav.update(v, true);
                        if (turnMarks.count(v.sid)) turnMarks.paintVisible(transcript.el, turnNav);
                    }
                    if (ev.item.kind === 'tool' && ev.item.name === 'Task')
                        syncSubagentsPill(v);
                }
            }
            else {
                v.items.push(ev.item);
                v.byId.set(ev.item.id, ev.item);
                if (isCur) {
                    transcript.add(ev.item);
                    if (typeof chatFlagTicker !== 'undefined')
                        chatFlagTicker.update(v, true);
                    if (ev.item.kind === 'user' && typeof turnNav !== 'undefined') {
                        turnNav.update(v, true);
                        if (turnMarks.count(v.sid)) turnMarks.paintVisible(transcript.el, turnNav);
                    }
                    if (ev.item.kind === 'tool' && ev.item.name === 'Task')
                        syncSubagentsPill(v);
                }
            }
            break;
        }
        case 'patch': {
            const it = v.byId.get(ev.id);
            if (it)
                Object.assign(it, ev.patch);
            if (isCur) {
                transcript.patch(ev.id, ev.patch);
                if (typeof chatFlagTicker !== 'undefined')
                    chatFlagTicker.update(v, true);
                if (it?.name === 'Task' && ('subStatus' in (ev.patch ?? {}) || 'userTurns' in (ev.patch ?? {}) || 'pendingSync' in (ev.patch ?? {}))) {
                    syncSubagentsPill(v);
                    panel.update();
                }
            }
            break;
        }
        case 'delta': {
            const it = v.byId.get(ev.id);
            if (it)
                it[ev.field] = (it[ev.field] ?? '') + ev.delta;
            if (isCur) {
                transcript.delta(ev.id, ev.field);
                if (it?.name === 'Computer' && ev.field === 'progress') paintRunObservation(v);
                if (typeof ev.delta === 'string' && ev.delta.includes('}')) {
                    if (typeof chatFlagTicker !== 'undefined')
                        chatFlagTicker.update(v, true);
                }
                else if (typeof refreshChatFlagTickerSoon === 'function') {
                    refreshChatFlagTickerSoon();
                }
                // 若末帧增量在会话结束事件之后到达，立即同步冲刷，避免等待下一帧或丢末段
                if (!busy(v))
                    transcript.finishStreams?.();
            }
            break;
        }
        // 0.99.8：模型还在写工具参数时的草稿卡（只预览）
        case 'tool-draft': {
            const changed = Boolean(v.draft) !== Boolean(ev.draft) || v.draft?.name !== ev.draft?.name;
            v.draft = ev.draft;
            if (isCur) {
                transcript.setDraft(ev.draft);
                if (changed)
                    paintRun(v);
            }
            break;
        }
        case 'state': {
            const was = busy(v);
            const wasRunning = v.state.running;
            const wasWorkflow = Boolean(v.state.workflow?.active);
            v.state = ev.state;
            v.lastPushedState = ev.state;
            const now = busy(v);
            if (!now)
                stoppingSids.delete(v.sid);
            if (!wasRunning && v.state.running)
                v.started = Date.now();
            else if (!v.state.running)
                v.started = undefined;
            if (isCur) {
                renderTop(v);
                syncStatus(v);
                transcript.setActions(!now, Boolean(v.state.failed));
                renderDock(v);
                if (typeof chatFlagTicker !== 'undefined')
                    chatFlagTicker.update(v, true);
                panel.update();
                if (was && !now)
                    panel.turnEnded();
            }
            else if (was && !now)
                S.unread.add(v.sid);
            if (was && !now && v.queue.length) {
                const action = queueTransition(v, wasWorkflow, manualQueues.has(v.sid),
                    pausedQueues.has(v.sid) || flushing.has(v.sid) || needsLocalDispatch(v.queue[0]));
                if (action === 'pause') {
                    pausedQueues.add(v.sid);
                    if (isCur) renderDock(v);
                } else if (action === 'send' && !flushing.has(v.sid)) {
                    const q = v.queue.shift();
                    flushing.add(v.sid);
                    if (isCur) renderDock(v);
                    void call('chat.send', v.sid, q.text, q.atts).catch(error => {
                        inputQueue(v.sid).unshift(q);
                        pausedQueues.add(v.sid);
                        errorToast(error);
                    }).finally(() => {
                        flushing.delete(v.sid);
                        if (currentView()?.sid === v.sid) renderDock(currentView());
                    });
                }
            }
            updateSidebarRow(v.state);
            break;
        }
        case 'permission':
            if (!addPendingCard(v.perms, ev.req, 'pid')) break;
            if (isCur) {
                renderDock(v);
                syncStatus(v);
                toBottom();
            }
            break;
        case 'permission-done':
            v.perms = v.perms.filter(p => p.pid !== ev.pid);
            if (isCur) {
                renderDock(v);
                syncStatus(v);
            }
            break;
        case 'question':
            if (!addPendingCard(v.questions, ev.q, 'qid')) break;
            if (isCur) {
                renderDock(v);
                syncStatus(v);
                toBottom();
            }
            break;
        case 'question-done':
            v.questions = v.questions.filter(q => q.qid !== ev.qid);
            questionDrafts.get(v)?.delete(ev.qid);
            if (isCur) {
                renderDock(v);
                syncStatus(v);
            }
            break;
        case 'reset': {
            const before = v.state;
            void readPromptSnapshot('session.open', ev.sid).then(raw => {
                if (S.views.get(ev.sid) !== v) return;
                const o = mergeLiveProgress(raw, before, v);
                const nv = makeView(ev.sid, o.state, o.items, o.permissions, o.questions);
                reconcileQuestionDrafts(nv, v);
                nv.queue = v.queue;
                nv.started = v.started;
                nv.lastVisibleUpdate = v.lastVisibleUpdate;
                S.views.set(ev.sid, nv);
                if (ev.sid === S.current && S.screen === 'session')
                    renderSession(nv);
            });
            break;
        }
    }
    if (isCur && v.state.running &&
        ((ev.type === 'item' && ev.item.kind === 'tool') ||
         (ev.type === 'patch' && (ev.patch.status || ev.patch.label) && v.byId.get(ev.id)?.kind === 'tool'))) {
        // Tool start/finish can arrive without a state event. Never infer workflow steps from it.
        paintRun(v);
        if (v.state.workflow && !v.state.workflow.active && !v.state.todos?.length) {
            renderTop(v);
            if (panel.isOpen && S.panelTab === 'tasks') panel.update();
        }
    }
    if (isCur && pinned) {
        if (ev.type === 'state' && !busy(v))
            toBottom();
        else
            scheduleFollowBottom();
    }
    else if (isCur && (ev.type === 'item' || ev.type === 'delta'))
        toBottomBtn.classList.add('fresh');
}
document.addEventListener('visibilitychange', () => {
    if (document.hidden) return syncRunTimer(false);
    if (S.screen === 'session') {
        const current = currentView();
        if (current) paintRun(current);
        transcript.flushPending?.();
        if (pinned)
            flushFollowBottom();
    }
});
window.addEventListener('focus', () => {
    if (S.screen === 'session')
        transcript.flushPending?.();
});
// 2.10.4：窗口不在前台时暂停运行中的循环动画（见 motion-pause.js）
installMotionPause();
function updateSidebarRow(st) {
    const s = S.sessions.find(x => x.id === st.id);
    const running = Boolean(st.running || st.workflow?.active);
    const activity = liveActivity(st);
    if (s && (s.running !== running || s.waiting !== st.waiting || s.title !== st.title ||
        JSON.stringify(s.activity) !== JSON.stringify(activity))) {
        s.running = running;
        s.waiting = st.waiting;
        s.title = st.title;
        s.workflow = st.workflow?.name;
        s.activity = activity;
        sidebar.render();
        if (startPage?.el.isConnected) startPage.update(S.sessions);
        refreshInbox();
    }
}
// ───────── 快捷键 ─────────
const typingTracker = createTypingTracker();
document.addEventListener('keydown', e => {
    if (document.querySelector('.overlay:not(.leaving) :is(.workflow-launch,.run-setup,.ts-dialog)')) return;
    if (sessionDrawer?.handleKey(e)) return;
    const typingBefore = typingTracker.note(e);
    const mod = e.ctrlKey || e.metaKey;
    const inField = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const v = currentView();
    const pendingRule = document.querySelector('.ask.perm[data-scope-review="open"]');
    if (pendingRule && e.key === 'Escape') {
        if (!e.isComposing && e.keyCode !== 229 && !document.querySelector('.overlay, .settings-ov, .dialog, .menu')) {
            e.preventDefault(); pendingRule.querySelector('[data-testid="perm-scope-cancel"]')?.click();
        }
        return;
    }
    if (pendingRule && !mod && !e.altKey && /^[yna]$/i.test(e.key)) return;
    if (e.key === 'F7' && !mod && !e.altKey && !e.shiftKey && !e.isComposing && e.keyCode !== 229 &&
        !e.defaultPrevented && !document.querySelector('.overlay, .settings-ov, .dialog, .menu')) {
        e.preventDefault();
        if (!e.repeat) showInbox();
        return;
    }
    if (e.key === 'F8' && !mod && !e.altKey && !e.shiftKey && !e.isComposing && !e.defaultPrevented &&
        ['home', 'session'].includes(S.screen) && !document.querySelector('.overlay, .settings-ov, .dialog, .menu')) {
        e.preventDefault();
        if (!e.repeat) showRunSetup();
        return;
    }
    if (e.key === 'F9' && !mod && !e.altKey && !e.shiftKey && S.screen === 'session' && !e.isComposing &&
        !e.defaultPrevented && !document.querySelector('.overlay, .settings-ov, .dialog, .menu')) {
        e.preventDefault();
        if (!e.repeat) setFocusMode(!focusMode);
        return;
    }
    if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        closeSettings();
        void newSession();
    }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSapperModal('kb');
    }
    else if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearch();
    }
    else if (mod && e.key === '/') {
        e.preventDefault();
        showShortcuts();
    }
    else if (e.altKey && !mod && e.key.toLowerCase() === 'e' && S.screen === 'session') {
        e.preventDefault();
        jumpTranscriptError(e.shiftKey ? -1 : 1);
    }
    else if (e.altKey && !mod && !inField && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && S.screen === 'session') {
        e.preventDefault();
        jumpTranscriptTurn(e.key === 'ArrowUp' ? -1 : 1);
    }
    else if (e.altKey && !mod && !inField && e.key.toLowerCase() === 'c' && S.screen === 'session') {
        e.preventDefault();
        toggleAllTranscriptGroups();
    }
    else if (e.altKey && !mod && e.key.toLowerCase() === 'a' && S.screen === 'session') {
        e.preventDefault();
        if (subagentChat?.isOpen)
            subagentChat.close();
        else
            openSubagentChat();
    }
    else if (e.altKey && !mod && !e.shiftKey && e.key.toLowerCase() === 't' && ['session', 'home'].includes(S.screen)) {
        e.preventDefault();
        openTeamWorkbench('board');
    }
    else if (e.altKey && !mod && !e.shiftKey && e.key.toLowerCase() === 'j' && ['session', 'home'].includes(S.screen)) {
        e.preventDefault();
        openTeamWorkbench('trajectory');
    }
    else if (e.altKey && !mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        openStudioAppearance(rail.btns.get('theme'));
    }
    else if (e.altKey && !mod && !e.shiftKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        openArchStudio();
    }
    else if (mod && e.key === ',') {
        e.preventDefault();
        if (settingsOpen())
            closeSettings();
        else
            openSettings('general');
    }
    else if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openFind();
    }
    else if (mod && e.key === '`') {
        e.preventDefault();
        toggleTerminal();
    }
    else if (mod && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        togglePanel();
    }
    else if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'm' && !settingsOpen()) {
        // 0.85：快速切换模型（打开输入框里的模型菜单；只用 Ctrl，不占 macOS 的 Cmd+M 最小化）
        e.preventDefault();
        composer.modelMenu();
    }
    else if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebar(!sidebarShown());
    }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void pickProject(S.screen !== 'session');
    }
    else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void setView();
    }
    else if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        void call('win.zoom', 0.5);
    }
    else if (mod && e.key === '-') {
        e.preventDefault();
        void call('win.zoom', -0.5);
    }
    else if (mod && e.key === '0') {
        e.preventDefault();
        void call('win.zoom', 0);
    }
    else if (mod && e.key === '.' && (busy(v) || v?.state.bgAgents || v?.state.bgCommands)) {
        e.preventDefault();
        if (busy(v))
            stopCurrent();
        else
            void stopBackgroundTasks(v.sid);
    }
    else if (e.key === 'Escape' && busy(v) && !document.querySelector('.overlay, .menu, .settings-ov, .dialog') && !inField) {
        stopCurrent();
    }
    else if (!mod && v?.perms.length) {
        // 确认卡片的快捷键（0.99.17：卡片刚冒出来、或者正在打字时不算回答，见 perm-keys.js）
        const p = v.perms[0];
        if (S.screen !== 'session' || document.querySelector('.overlay, .settings-ov, .dialog, .menu')) return;
        const card = askCards.get(`p:${v.sid}:${p.pid}`);
        const a = !card?.dataset.permAnswered && focusedPermAnswer(e, { card, active: document.activeElement, sid: v.sid, pid: p.pid });
        if (a && permKeyAllowed({ shownAt: permShownAt.get(`${v.sid}:${p.pid}`) ?? p.shownAt ?? 0 }, { typingBefore })) {
            e.preventDefault();
            // Share the exact same per-request pending guard with mouse and feedback input.
            card.querySelector(`[data-once-answer="${a}"]`)?.click();
        }

    }
    else if (!inField && !mod && e.key.length === 1 && (S.screen === 'session' || S.screen === 'home') && !document.querySelector('.overlay, .settings-ov, .menu')) {
        composer.focus();
    }
});
// 文件拖到窗口任意位置（会话或首屏）都交给输入框
const canDrop = () => (S.screen === 'session' || S.screen === 'home') && !settingsOpen() && !document.querySelector('.overlay');
let dragDepth = 0;
window.addEventListener('dragenter', e => {
    if (!e.dataTransfer?.types.includes('Files') || !canDrop())
        return;
    dragDepth++;
    composer.el.classList.add('drop');
});
window.addEventListener('dragleave', () => {
    if (dragDepth && --dragDepth === 0)
        composer.el.classList.remove('drop');
});
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
    e.preventDefault();
    dragDepth = 0;
    composer.el.classList.remove('drop');
    if (canDrop() && !composer.el.contains(e.target))
        void composer.dropFiles([...(e.dataTransfer?.files ?? [])]);
});
// ───────── 启动 ─────────
async function boot() {
    S.boot = await call('app.bootstrap');
    S.prefs = S.boot.prefs;
    S.homeCwd = S.boot.defaultCwd;
    const plat = S.boot.platform === 'win32' ? 'win' : S.boot.platform === 'darwin' ? 'mac' : 'linux';
    document.documentElement.classList.add(plat);
    document.documentElement.dataset.dark = S.boot.dark ? '1' : '0';
    document.documentElement.dataset.wmode = currentWorkspaceMode();
    document.documentElement.dataset.wdomain = currentWorkDomain();
    applyAppearance(S.prefs);
    const panelBackdrop = h('div', { class: 'panel-backdrop', 'aria-hidden': 'true',
        onclick: () => togglePanel(undefined, false) });
    layout.append(rail.el, sidebar.el, main, panelBackdrop, panel.el, panel.railEl);
    // 启动时恢复侧边栏 / 面板状态不播放动画
    layout.classList.add('no-anim');
    app.replaceChildren(layout);
    sessionDrawer = bindSessionDrawer({
        layout, rail, sidebar, main, panel, preferOpen: () => !S.prefs.sidebarHidden,
        setVisible: show => setSidebar(show, false),
    });
    workspace = workspaceLayout({ layout, rail, sidebar, panel, prefs: S.prefs,
        persist: saveWorkspacePrefs, holdReading: reading.hold });
    setTimeout(() => layout.classList.remove('no-anim'), 300);
    onEvent(ev => {
        if (ev.type === 'draft-flush-before-close') return void flushForClose(ev.id).catch(errorToast);
        if (ev.sid && (ev.type === 'item' || ev.type === 'patch' || ev.type === 'delta'))
            recordVisibleUpdate(S.views.get(ev.sid), ev);
        return applyEvent(ev);
    });
    let lastView = S.prefs.view ?? 'normal';
    on('prefs', () => {
        reading.hold();
        applyAppearance(S.prefs);
        document.documentElement.dataset.wmode = currentWorkspaceMode();
        document.documentElement.dataset.wdomain = currentWorkDomain();
        syncTopDomainPill();
        sidebar.render();
        if (S.screen === 'home')
            renderHome();
        // 设置页里改了对话视图：顶栏按钮和对话记录跟着变
        if ((S.prefs.view ?? 'normal') !== lastView) {
            lastView = S.prefs.view ?? 'normal';
            syncViewBtn();
            if (S.screen === 'session')
                transcript.applyView();
        }
    });
    on('config', () => {
        composer.sync();
        sidebar.render();
        void loadAgents();
    });
    on('sessions', () => void refreshSessions());
    S.config = await call('config.get').catch(() => null);
    setArchiveActions({
        async list() { await heldMessages.refresh(); await refreshSessions(); return S.sessions; },
        summary: heldMessages.summary, remove: removeSession,
    });
    await heldMessages.refresh().catch(errorToast);
    await refreshSessions();
    setSidebar(!S.prefs.sidebarHidden, false);
    renderHome();
    const recoverySeq = openSeq, recoveryEdit = draftEditRevision;
    await startDrafts();
    setDraftExportPreparation(async () => {
        await persistDrafts();
        const state = draftSync.status(draftKey);
        return state.ready && !state.dirty && S.boot.recovery?.legacy !== 'failed';
    });
    sidebar.setUpdate(S.boot.update);
    rail.setUpdate(Boolean(S.boot.update));
    // 2.6.2：桌面设置文件坏了 / 读不了时用默认设置启动，说一声（原文件另存在哪）
    if (S.boot.prefsRecovery)
        toast(`桌面设置文件${S.boot.prefsRecovery.reason}，这次用默认设置打开。${S.boot.prefsRecovery.aside ? `原文件另存为 ${S.boot.prefsRecovery.aside}` : '原文件没动'}`, 'error', 12000);
    // 2.6.2：config.json 坏了时窗口照常打开，但模型 / MCP / SSH 设置都没加载 —— 说清楚，且原文件不会被覆盖
    const ce = S.boot.configError;
    if (ce)
        toast(`配置文件 ${ce.file} 坏了（${ce.message}），模型、MCP、SSH 设置这次都没加载。原文件没动，也不会被覆盖：用编辑器修好后重启 JANUS${ce.backups?.length ? `，或用同目录的备份 ${ce.backups[0]} 替换它` : ''}。`, 'error', 30000);
    await resumeAfterRestart(recoverySeq, recoveryEdit).catch(errorToast);
    void composer.refreshCommands();
    void loadAgents();
    // Do not spend the start screen on an empty task panel; retain the saved preference.
    if (S.current && S.prefs.panelOpen && !panel.isOpen && !focusMode && window.innerWidth >= 1024)
        togglePanel(undefined, true);
    if (S.boot.needsSetup) {
        openSettings('providers', '欢迎使用 JANUS！先添加一个模型服务（推荐 DeepSeek，也支持智谱 GLM、OpenAI 兼容或本机引擎），保存后就能开始。');
    }
    else if (!S.prefs.forensicsEnvNotified) {
        void call('forensics.startupCheck').then(r => {
            if (!r?.coreMissing?.length)
                return;
            const names = r.coreMissing.slice(0, 3).map(x => x.label).join('、');
            const more = r.coreMissing.length > 3 ? ` 等 ${r.coreMissing.length} 项` : '';
            const card = h('div', { class: 'dfir-env-notice', role: 'status' },
                h('div', { class: 'dfir-en-body' },
                    h('b', null, `工具箱环境自检：已自动就绪 ${r.readyCount}/${r.totalCount} 项工具`),
                    h('small', null, `另有 ${r.coreMissing.length} 项推荐扩展未安装（如 ${names}${more}），可直接添加已有程序，或按需安装。`)),
                h('div', { class: 'dfir-en-acts' },
                    h('button', { class: 'btn sm primary', onclick: () => {
                        card.remove();
                        void call('prefs.set', { forensicsEnvNotified: true }).catch(() => { });
                        void openToolSetupWizard({ domain: 'all' });
                    } }, icon('zap'), '工具与环境'),
                    h('button', { class: 'btn sm', onclick: () => {
                        card.remove();
                        void call('prefs.set', { forensicsEnvNotified: true }).catch(() => { });
                        openSettings('forensics', '已自动探测本机四大方向工具环境：下方与左侧「编程开发 / 攻防安全 / 效率工具箱」中均提供一键安装与官网下载链接。');
                    } }, '查看详情'),
                    h('button', { class: 'btn sm ghost', onclick: () => {
                        card.remove();
                        void call('prefs.set', { forensicsEnvNotified: true }).catch(() => { });
                    } }, '稍后')));
            document.body.appendChild(card);
        }).catch(() => { });
    }
    emit('sessions');
}
window.addEventListener('beforeunload', event => {
    persistDrafts();
    if (pendingOnExit()) {
        event.preventDefault();
        event.returnValue = false;
        return;
    }
    closeSettings();
});
void boot().catch(e => {
    app.replaceChildren(h('div', { class: 'startup-error' }, h('div', null, h('h1', null, 'JANUS 启动失败'), h('p', { class: 'hint' }, String(e?.message ?? e)))));
});
