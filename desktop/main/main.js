// solo 桌面端主进程：窗口、协议、IPC、通知、托盘、代理、定时任务。
import { BrowserWindow, Menu, Notification, Tray, app, dialog, ipcMain, nativeImage, nativeTheme, net, protocol, safeStorage, screen, session as esession, shell, } from 'electron';
import { makeDesktopFetch, makeFreshFetch } from './net-fetch.js';
import { extractAttachmentText } from './desktop-ocr.js';
import { nativeImageFitter } from './image-fitter.js';
import { setImageFitter } from '../../src/image-fit.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PATHS, activeProviderName, defaultContextWindow, defaultVision, modelFamily, resolveProfile, readJSON, writeJSON } from '../../src/config.js';
import { auditAndHealMemory, dreamPrompt, listInstincts, listMemories, loadMemoryIndex, memoryDir, reinforceInstinct, removeInstinct, removeMemory } from '../../src/automem.js';
import { buildProgressSnapshot, progressPrompt, readProgressFile, writeProgressFile } from '../../src/progress.js';
/** 记忆文件名：只允许记忆目录里的 .md 文件 */
function memFile(file) {
    const f = path.basename(String(file));
    if (!/\.md$/i.test(f))
        throw new Error('只能编辑 .md 记忆文件');
    return f;
}
import { createProvider } from '../../src/providers/index.js';
import { listInterruptedSessions, listSessions, loadSession } from '../../src/session.js';
import { consumeRecovery, restartLocation } from './workbench-recovery.js';
import { createDraftFiles } from './draft-files.js';
import { loadSkills, readSkill } from '../../src/prompt.js';
import { archiveImpact, describeSkills } from './skill-index.js';
import { createSkillArchive } from './skill-archive.js';
import { mergeSkillChanges, readSkillSettings } from './skill-changes.js';
import { createQueueShelf } from './queue-shelf.js';
import { createRunPresets } from './run-presets.js';
import { createWorkflowDrafts } from './workflow-drafts.js';
import { mcpServerKey } from './mcp-selection.js';
import { createDraftCloseGate } from './draft-close.js';
import { backgroundLog, listBackground, stopBackground } from '../../src/host.js';
import { sweepTmp } from '../../src/janitor.js';
import { cleanupSnapshots } from '../../src/snapshot.js';
import { closeAllSsh } from '../../src/ssh.js';
import { Manager } from './manager.js';
import { BUILTIN_SCENARIOS, listPlannerTemplates, savePlannerTemplate, removePlannerTemplate } from '../../src/fgs-templates.js';
import { createWorktree, diffForMessage, gitCommitAll, gitFileDiff, gitStatus } from './git.js';
import { loadPrefs, prefsRecovery, rememberProject, savePrefs } from './store.js';
import { BUILTIN_PROMPTS, refreshModelCache, addMcpServer, appendMemory, attachmentsFromPaths, configView, newLocalMode, createSkill, generateSkillFromWork, harnessAdvice, polishChallengeWriteup, writeSkill, modelsFor, skillInvocation, probeProfile, testMcp, testWebSearch, customCommand, diagnostics, generateAgent, generateWorkflow, optimizeWorkflow, getMemory, killAllTerminals, killTerminal, listAgents, listCommands, listSkills, removeAgent, runTerminal, saveAgent, saveConfigInput, saveMemory, searchFiles, terminalHost, testProfile, usageStats, listDir, previewFile, } from './services.js';
import { loadRuns, loadWorkflows } from '../../src/workflow.js';
import { removeWorkflowEdit, saveWorkflowEdit } from './workflow-edits.js';
import { workflowRunSummaries } from '../renderer/src/workflow-history.js';
import { discoverProjectChecks } from '../../src/project-check-discovery.js';
import { inspectSkillsFromGithub, installSkillsFromGithub, listSkillBackups, restorePreviousSkill } from '../../src/skillinstall.js';
import { browseRemote, forgetFingerprint, importSshConfig, isRemoteLoc, parseLoc, removeSshServer, saveSshServer, setHostHooks, sshConfigCandidates, testSshServer, toLoc, } from './hosts.js';
import { Scheduler } from './scheduler.js';
import { makeBrowserTool } from './browser.js';
import { ChromeBridge, makeChromeTool } from './chrome-bridge.js';
import { checkComputerEnv, makeComputerTool } from './computer.js';
import { ForensicsMountManager } from './forensics-mounts.js';
import { configureUtilities, utilityStatus, manuallyPrepare } from '../../src/utility-runtime.js';
import { autoDetectAndSaveForensics, clearToolPathCache, forensicsConfigFile, loadForensicsConfig, resolveDomainTools, resolveForensicsTools, saveForensicsConfig } from '../../src/forensics-env.js';
import { buildInstallPlan, runInstallPlan } from '../../src/tool-installer.js';
import { chooseExistingTool } from './existing-tool.js';
import { nativeStackStatus, runAccelBench } from '../../src/native-accel.js';
import { TEAM_PRESETS } from '../../src/agent-team.js';
import { buildCaseIndex, findCaseIndexes, runChainCheck, searchCaseIndex, syncToCrossCase } from '../../src/forensics-index.js';
import { applyImports, detectImports } from './importer.js';
import { wslBackend } from './wsl.js';
import { makeWslLocalTools } from '../../src/tools/wsl.js';
import { makeWorkflowTool } from '../../src/tools/workflow-tool.js';
import { makeAgentDoctorTool } from '../../src/tools/agent-doctor.js';
import { recommendWorkflows } from '../../src/workflow-router.js';
import { createDocx, createHtmlReport, createXlsx, exportPdfWithChromium, formatSessionReport } from '../../src/document-export.js';
import { createUpdateController, pendingVersion, readDiskVersion, readWindowsProductVersion } from './update-controller.js';
import { auditLedgerDir, readRecentAuditEntries } from '../../src/audit-ledger.js';
import { createAuditHandoff } from './audit-handoff.js';
import { createAuditQuery } from '../../src/audit-query-async.js';
import { verifyAuditLedgerAsync } from '../../src/audit-verify-async.js';
import { auditAgentShield, auditMcpConfig, clearMcpToolPin, listMcpToolPins } from '../../src/mcp-security.js';
import { loadCocLedger, registerCocExhibit, verifyCocLedger } from '../../src/forensics-coc.js';
import { mapAttackToD3fend } from '../../src/ir-d3fend.js';
import { createSentinelApi } from './sentinel-ipc.js';
import { analyzeContextBudget } from '../../src/context-budget.js';
import { DECEPTION_PRESETS, createDeceptionProxyServer, exportNginxDeceptionSnippet, generateOfflineDeceptionDraft, parseDeceptionConfig, scanWorkspaceRoutes, serializeDeceptionYaml, simulateDeception } from '../../src/deception-proxy.js';
import { ADAPTIVE_BENCHMARK_DATASET, advanceAdaptiveRound, buildAdaptiveRuleRefinementPrompt, createAdaptiveDefenseLoop, evaluateWafRuleset, exportModSecurityRules, loadAdaptiveLoop, recordCrossValidation, runShadowValidation, saveAdaptiveLoop, synthesizeWafRuleFromSample } from '../../src/adaptive-waf.js';
import { analyzeSessionTrajectory } from '../../src/trajectory-doctor.js';
import { auditSkills, scanSkillEntries } from '../../src/skill-doctor.js';
import { JAVA_AUDIT_CATEGORIES, discoverJdks, queryJavaCallTrace } from '../../src/java-audit-index.js';
import { buildBlindChallengePrompt, buildUnitAuditPrompt, exportJavaAuditReport, loadJavaAuditState, mergeRootCauseFindings, recordBlindChallenge, recordJavaHypothesis, resetJavaAuditState, resolveJavaGap, scanAndSaveJavaAudit, setJavaHypothesisVerdict, verifyEvidenceAnchor } from '../../src/java-audit-ledger.js';
import { buildMutekiHandoff, collectEnvCockpitSnapshot, convertWindowsWslPath, validateLocalBridgeConfig, validateMutekiHandoff } from '../../src/env-cockpit.js';
import { capabilitySummary, refreshCapabilitySnapshot } from '../../src/capability-fusion.js';
import { CTF_PERSONA_VERSION, buildCtfPersonaPrompt } from '../../src/ctf-persona.js';
import { exportCrsSarifFile, summarizeCrsLedger } from '../../src/crs-ledger.js';
import { BUILTIN_MCP } from '../../src/mcp.js';
import { restoreWindowBounds } from './window-bounds.js';
import { checkLocalProfile, cancelLocalProfileCheck, cancelLocalProfileChecks, strataDetect, strataStatus, startStrata, stopStrata, basaltDetect, basaltStatus, startBasalt, stopBasalt, basaltSnapshot } from './services.js';
import { LOCAL_CONTEXT_ESTIMATE, isManagedLocalIntegration, setLocalEngineStarter } from '../../src/local-provider.js';
import { buildAutonomousPlatformPrompt, buildChallengeDispatchPrompt, crawlCtfPlatform, downloadChallengeAttachments, normalizePlatformUrl, writeTempPlatformCredentials } from '../../src/ctf-crawler.js';
import { buildAiWriteupPrompt, buildBatchWriteupIndexMarkdown, buildChallengeWriteupMarkdown, collectChallengeMaterial, discoverSessionChallenges, sanitizeWriteupFilename } from '../../src/challenge-writeup.js';
import { auditNotesBlindspots } from '../../src/notes.js';
import { addKbEntry, auditGraph, getKbEntry, getReasoningOverview, listGraphCapabilities, listGraphFindings, listKbEntries, listKbTags, recordKbFeedback, renderCommanderHandover, searchKb } from '../../mcp/sapper-kb-lib.mjs';
import { runLocalToolProbe } from '../../src/local-tool-probe.js';
const VERSION = '2.57.0';
/** 2.8.0：双层抗 AI 渗透防御本机回环代理句柄与工作区自适应 WAF 状态路径 */
let deceptionProxy = null;
let deceptionProxyWafLoc = null;
function adaptiveWafStorePath(loc = '') {
    try {
        if (loc && !isRemoteLoc(loc)) {
            const p = parseLoc(loc);
            if (p?.cwd) return path.join(memoryDir(p.cwd), 'adaptive-waf-loop.json');
        }
    }
    catch { /* fallback to home */ }
    return path.join(PATHS.home, 'defense', 'adaptive-waf-loop.json');
}
const CODE_LANG_FILENAME = {
    py: 'snippet.py', python: 'snippet.py', python3: 'snippet.py',
    js: 'snippet.js', javascript: 'snippet.js', mjs: 'snippet.mjs', cjs: 'snippet.cjs',
    ts: 'snippet.ts', typescript: 'snippet.ts', tsx: 'snippet.tsx', jsx: 'snippet.jsx',
    sh: 'script.sh', bash: 'script.sh', zsh: 'script.sh', shell: 'script.sh',
    ps1: 'script.ps1', powershell: 'script.ps1', pwsh: 'script.ps1', bat: 'script.bat', cmd: 'script.cmd',
    c: 'snippet.c', h: 'snippet.h', cpp: 'snippet.cpp', cxx: 'snippet.cpp', cc: 'snippet.cpp', 'c++': 'snippet.cpp', hpp: 'snippet.hpp',
    rs: 'snippet.rs', rust: 'snippet.rs', go: 'snippet.go', golang: 'snippet.go',
    java: 'Main.java', cs: 'Program.cs', csharp: 'Program.cs', php: 'snippet.php', rb: 'snippet.rb', ruby: 'snippet.rb',
    sql: 'query.sql', json: 'data.json', jsonc: 'data.json', yaml: 'config.yml', yml: 'config.yml', toml: 'config.toml',
    xml: 'data.xml', html: 'page.html', htm: 'page.html', css: 'style.css', md: 'note.md', markdown: 'note.md',
    yar: 'rule.yar', yara: 'rule.yar', dockerfile: 'Dockerfile', docker: 'Dockerfile', asm: 'snippet.asm', nasm: 'snippet.asm', sol: 'Contract.sol', solidity: 'Contract.sol',
};
const WP_SENSITIVE_FILE_RE = /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|id_(?:rsa|ed25519|ecdsa|dsa)|[^\\/]*\.(?:pem|key|p12|pfx|jks|kdbx)|credentials?\.json|secrets?\.ya?ml|netrc)$/i;
/** 2.6.67：仅在当前本机工作区边界内安全回读求解脚本源码（拒绝越界、符号链接逃逸、敏感凭据与二进制文件） */
function makeSafeWorkspaceScriptReader(snap) {
    if (!snap || snap.remote || !snap.cwd)
        return null;
    let realRoot = '';
    try {
        realRoot = fs.realpathSync(snap.cwd);
    }
    catch {
        return null;
    }
    const rootLower = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
    return (candidate) => {
        const raw = String(candidate || '').trim();
        if (!raw || WP_SENSITIVE_FILE_RE.test(raw))
            return null;
        try {
            const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(realRoot, raw);
            if (!fs.existsSync(abs))
                return null;
            const real = fs.realpathSync(abs);
            const realCmp = process.platform === 'win32' ? real.toLowerCase() : real;
            if (realCmp !== rootLower && !realCmp.startsWith(rootLower + path.sep))
                return null;
            if (WP_SENSITIVE_FILE_RE.test(real))
                return null;
            const st = fs.statSync(real);
            if (!st.isFile() || st.size === 0 || st.size > 64 * 1024)
                return null;
            const buf = fs.readFileSync(real);
            if (buf.includes(0))
                return null;
            return buf.toString('utf8');
        }
        catch {
            return null;
        }
    };
}
/** 2.6.67：一键保存 WP 时生成不覆盖已有文件的唯一路径 */
function uniqueFilePath(dir, filename) {
    const ext = path.extname(filename);
    const stem = filename.slice(0, filename.length - ext.length);
    let candidate = path.join(dir, filename);
    if (!fs.existsSync(candidate))
        return candidate;
    for (let i = 2; i <= 99; i++) {
        candidate = path.join(dir, `${stem}-${i}${ext}`);
        if (!fs.existsSync(candidate))
            return candidate;
    }
    return path.join(dir, `${stem}-${Date.now()}${ext}`);
}
const previewProfile = process.env.SOLO_PREVIEW_PROFILE === '1';
const auditHandoff = createAuditHandoff(async () => {
    const r = await dialog.showSaveDialog(win, {
        title: '导出筛选结果',
        defaultPath: `solo-review-${new Date().toISOString().slice(0, 10)}.csv`,
        filters: [{ name: 'CSV 表格', extensions: ['csv'] }],
    });
    return r.canceled ? null : r.filePath;
});
const queryAuditLedgerAsync = createAuditQuery();
const activeInstallJobs = new Map();
const ctfCrawlAuthCache = new Map();
let ctfLoginWin = null;
const sentinelApi = createSentinelApi({ testProfile });
const here = path.dirname(fileURLToPath(import.meta.url)); // <app>/desktop/main
const appRoot = path.resolve(here, '..', '..');
const rendererDir = path.join(appRoot, 'desktop', 'renderer');
const iconPath = path.join(appRoot, 'desktop', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
// ── 日志：主进程错误写到 ~/.solo/logs/desktop.log ──
const logDir = path.join(PATHS.home, 'logs');
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, 'desktop.log');
// 0.99.16：日志以前一直追加不设上限（某个错误反复刷就会无限长）：启动时超过 5 MB 就转成 desktop.log.1（只留一份旧的）
try {
    if (fs.statSync(logFile).size > 5 * 1024 * 1024)
        fs.renameSync(logFile, `${logFile}.1`);
}
catch { }
const log = (...a) => {
    try {
        fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${a.map(x => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`);
    }
    catch { }
};
process.on('uncaughtException', e => log('uncaught', e));
process.on('unhandledRejection', e => log('unhandled', e));
if (process.platform === 'win32')
    app.setAppUserModelId('com.solo.agent');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
if (!app.requestSingleInstanceLock()) {
    app.quit();
}
else {
    void start();
}
let win = null;
let draftCloseGate = null;
let tray = null;
let quitting = false;
let prefs = loadPrefs();
configureUtilities(() => prefs.autoUtilities !== false);
function localUtilityPaths() {
    return Object.fromEntries(resolveForensicsTools().filter(t => t.found && t.path).map(t => [t.env, t.path]));
}
if (prefsRecovery())
    log('prefs', `desktop.json ${prefsRecovery().reason}，已用默认设置启动${prefsRecovery().aside ? `；原文件另存为 ${prefsRecovery().aside}` : '；原文件没动'}`);
let manager;
let scheduler;
let modelRefresher = async () => false;
const emit = (ev) => {
    if (win && !win.isDestroyed())
        win.webContents.send('solo:event', ev);
};
// 选了本地模型（Strata / Basalt）却没开服务时，发消息前自动把引擎拉起来（端口取自该服务的地址）
setLocalEngineStarter(profile => {
    let port;
    try { port = Number(new URL(profile.baseURL).port) || undefined; } catch { }
    if (profile?.integration === 'basalt') {
        return startBasalt({ port }, ev => emit({ type: 'basalt.launch', ...ev }));
    }
    return startStrata({ port }, ev => emit({ type: 'strata.launch', ...ev }));
});
// Chrome 控制桥（配套扩展操控用户真实 Chrome）：配对码持久化在 prefs，开关开时才起本地服务
const chromeBridge = new ChromeBridge({ token: prefs.chromeToken || undefined, onStatus: connected => emit({ type: 'chrome', connected }) });
const forensicsMounts = new ForensicsMountManager();
if (!prefs.chromeToken) {
    prefs = { ...prefs, chromeToken: chromeBridge.token };
    savePrefs(prefs);
}
if (prefs.chromeControl)
    chromeBridge.start();
const isDark = () => nativeTheme.shouldUseDarkColors;
let quitDrain;
let quitReady = false;
// Match the active workbench theme without changing the user's preference.
const chrome = () => ({ color: isDark() ? '#08080a' : '#f4f3f1', symbolColor: isDark() ? '#ededef' : '#191a1d' });
function setPrefs(patch) {
    if (previewProfile && patch.launchAtLogin) throw new Error('并排试用版不支持注册开机启动。');
    const previousSource = prefs.updateSource;
    // A failed write must not silently apply the rejected patch in memory
    // or let an unrelated later save persist it.
    const next = { ...prefs, ...patch };
    if (Object.hasOwn(patch ?? {}, 'updateSource'))
        next.updateSourceCleared = !String(patch.updateSource ?? '').trim();
    savePrefs(next);
    prefs = next;
    if (previousSource !== prefs.updateSource) updates.reset();
    if ('chromeControl' in patch)
        prefs.chromeControl ? chromeBridge.start() : chromeBridge.stop();
    if ('computer' in patch || 'browser' in patch || 'chromeControl' in patch)
        manager?.syncExtraTools?.();
    if (patch.theme)
        nativeTheme.themeSource = prefs.theme;
    if (patch.proxy !== undefined)
        void applyProxy();
    if (patch.tray !== undefined)
        syncTray();
    if (patch.launchAtLogin !== undefined && app.isPackaged && !previewProfile)
        app.setLoginItemSettings({ openAtLogin: prefs.launchAtLogin, args: ['--hidden'] });
    return prefs;
}
// 仅提示确实更高的磁盘版本。回退、无效版本不能当作“已更新”。
function diskVersion(file = process.env.SOLO_UPDATE_PROBE || path.join(app.getAppPath(), 'package.json')) {
    return readDiskVersion(file);
}
const pendingUpdate = () => pendingVersion(VERSION, diskVersion());
const updates = createUpdateController({
    version: VERSION, disk: diskVersion, source: () => prefs.updateSource, emit: ev => emit(ev),
    installerVersion: process.platform === 'win32' ? readWindowsProductVersion : null,
    launch: launchUpdate,
});
async function launchUpdate(filePath) {
    if (process.platform !== 'win32') {
        const failure = await shell.openPath(filePath);
        if (failure) throw new Error(failure);
        return;
    }
    const child = spawn(filePath, ['/S', '/waitpid=' + process.pid, '/D=' + path.dirname(process.execPath)], {
        detached: true, stdio: 'ignore', windowsHide: true,
    });
    // Windows 拒绝启动时保留当前窗口，不能先退出工作台。
    await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', resolve);
    });
    child.unref();
    setTimeout(() => {
        restarting = true;
        quitting = true;
        app.quit();
    }, 250);
}
let announcedDiskVersion;
let lastUpdateCheck = 0;
function checkForUpdate() {
    lastUpdateCheck = Date.now();
    const disk = diskVersion();
    if (disk !== announcedDiskVersion) {
        announcedDiskVersion = disk;
        const v = pendingVersion(VERSION, disk);
        emit({ type: 'update-ready', version: v, running: VERSION });
    }
}
/** 重启：去掉开机自启用的 --hidden（不然重启后窗口藏在托盘里），走正常退出流程（会先保存好所有会话） */
let restarting = false;
let relaunchAfterClose = false;
/** 0.89：最近读取的会话（供诊断使用，不代表当前显示位置）和最近几次界面崩溃的时间 */
let lastOpenedSession = null;
let rendererCrashes = [];
function restartApp() {
    relaunchAfterClose = true;
    restarting = true; // 界面上已经确认过，关窗口时不再弹“有会话在运行”的原生对话框
    quitting = true;
    app.quit();
}
/** 正在运行的会话（以主进程为准，界面重启前先问这个） */
const runningTitles = () => [...manager.liveMeta().values()].filter(s => s.running).map(s => s.title || '新会话');
async function applyProxy() {
    // 应用自己的请求 + 内置浏览器，用同一个代理设置
    for (const s of [esession.defaultSession, esession.fromPartition('persist:solo-browser')]) {
        const p = prefs.proxy || 'system';
        if (p === 'direct')
            await s.setProxy({ mode: 'direct' });
        else if (p === 'system')
            await s.setProxy({ mode: 'system' });
        else
            await s.setProxy({ proxyRules: p, proxyBypassRules: '<local>' });
        await s.closeAllConnections();
    }
}
function showWindow() {
    if (!win)
        createWindow();
    if (win.isMinimized())
        win.restore();
    win.show();
    win.focus();
}
function notify(title, body, sid) {
    if (!prefs.notify || (win && win.isFocused() && win.isVisible()))
        return;
    if (Notification.isSupported()) {
        const n = new Notification({ title, body, icon: iconPath });
        n.on('click', () => {
            showWindow();
            if (sid)
                emit({ type: 'focus-session', sid });
        });
        n.show();
    }
    if (process.platform === 'win32' && win)
        win.flashFrame(true);
}
/** 托盘：开启“关闭后留在后台”时，关窗口只是隐藏，定时任务继续运行 */
function syncTray() {
    if (prefs.tray && !tray) {
        const img = nativeImage.createFromPath(path.join(appRoot, 'desktop', 'assets', 'icon.png')).resize({ width: 16, height: 16 });
        tray = new Tray(img);
        tray.setToolTip('JANUS');
        tray.setContextMenu(Menu.buildFromTemplate([
            { label: '打开 JANUS', click: () => showWindow() },
            { type: 'separator' },
            { label: '退出', click: () => ((quitting = true), app.quit()) },
        ]));
        tray.on('click', () => showWindow());
    }
    else if (!prefs.tray && tray) {
        tray.destroy();
        tray = null;
    }
}
/** Windows 上通知需要开始菜单里有带 AppUserModelID 的快捷方式；顺便让 solo 出现在开始菜单 */
function ensureStartMenuShortcut() {
    if (process.platform !== 'win32' || !app.isPackaged || previewProfile)
        return;
    try {
        const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'JANUS.lnk');
        shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'update' : 'create', {
            target: process.execPath, appUserModelId: 'com.solo.agent', description: 'JANUS 桌面助手', icon: iconPath, iconIndex: 0,
        });
    }
    catch (e) {
        log('shortcut', e);
    }
}
let pageFind = null;
// Electron assigns a native ID. The renderer assigns a separate serial BEFORE
// IPC, so replies already queued for delivery can also be rejected by the bar.
function bindPageFind(contents, notify) {
    let active = null;
    const reset = () => { active = null; };
    contents.on('did-navigate', reset);
    contents.on('destroyed', reset);
    contents.on('found-in-page', (_event, result) => {
        if (!active || result.requestId !== active.nativeId || active.finished) return;
        // Chromium searches the query input too. It is the final searchable
        // element; its match must not appear in the count or trap navigation.
        if (!result.finalUpdate) return;
        const total = Math.max(0, result.matches - 1);
        if (total && result.activeMatchOrdinal === result.matches && !active.skipped) {
            active.skipped = true;
            active.nativeId = contents.findInPage(active.text, { forward: active.forward, findNext: false });
            return;
        }
        active.finished = true;
        notify({ type: 'find', requestId: active.requestId, matches: total,
            active: result.activeMatchOrdinal <= total ? result.activeMatchOrdinal : 0 });
    });
    return {
        find(text, forward, next, requestId) {
            // In Electron 44 true STARTS a search. False continues one.
            const start = !next || !active || active.text !== text;
            reset();
            const nativeId = contents.findInPage(text, { forward, findNext: start });
            active = { nativeId, requestId, text, forward, skipped: false, finished: false };
        },
        stop() {
            reset();
            contents.stopFindInPage('clearSelection');
        },
    };
}

function createWindow() {
    const b = restoreWindowBounds(prefs.window, screen.getAllDisplays(), screen.getPrimaryDisplay());
    win = new BrowserWindow({
        width: b.width,
        height: b.height,
        x: b.x,
        y: b.y,
        minWidth: b.minWidth,
        minHeight: b.minHeight,
        show: false,
        title: 'JANUS',
        icon: iconPath,
        backgroundColor: chrome().color,
        titleBarStyle: 'hidden',
        ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 15 } } : { titleBarOverlay: { ...chrome(), height: 44 } }),
        webPreferences: {
            preload: path.join(appRoot, 'desktop', 'preload.cjs'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            spellcheck: false,
        },
    });
    const localCheckOwner = win.webContents;
    if (localCheckOwner?.once) {
        const cancelOwnerChecks = () => cancelLocalProfileChecks(localCheckOwner);
        localCheckOwner.once('destroyed', cancelOwnerChecks);
        localCheckOwner.on('render-process-gone', cancelOwnerChecks);
        localCheckOwner.on('did-start-loading', cancelOwnerChecks);
    }
    win.loadURL('app://solo/index.html');
    win.once('ready-to-show', () => {
        if (b.maximized)
            win?.maximize();
        if (!process.argv.includes('--hidden'))
            win?.show();
    });
    win.on('focus', () => {
        win?.flashFrame(false);
        // 切回 JANUS 时顺便看一眼有没有新版本（最多 20 秒一次）
        if (Date.now() - lastUpdateCheck > 20_000)
            checkForUpdate();
    });
    // 外部链接用系统浏览器打开，窗口本身不跳走
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//.test(url))
            void shell.openExternal(url);
        return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
        if (!url.startsWith('app://')) {
            e.preventDefault();
            if (/^https?:\/\//.test(url))
                void shell.openExternal(url);
        }
    });
    win.webContents.on('before-input-event', (_e, input) => {
        if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) {
            win?.webContents.toggleDevTools();
        }
    });
    // 0.89：界面进程崩溃（例如超长会话把内存撑爆、显卡驱动出错）时自动重新加载，回到崩溃前打开的会话。
    // 会话本身在主进程里跑，不受影响；5 分钟内最多自动恢复 3 次，再崩就停下说明，免得反复崩溃。
    win.webContents.on('render-process-gone', (_e, d) => {
        log('renderer.gone', `${d.reason} ${d.exitCode ?? ''}`);
        if (d.reason === 'clean-exit' || quitting || restarting)
            return;
        const now = Date.now();
        rendererCrashes = rendererCrashes.filter(t => now - t < 5 * 60_000);
        rendererCrashes.push(now);
        // Keep renderer recovery in the surviving main process. Even a full
        // disk or locked preferences file must not prevent a renderer reload.
        const owner = win;
        if (!owner || owner.isDestroyed()) return;
        const manual = rendererCrashes.length > 3;
        const record = owner._rendererRecovery = {
            sid: manual ? null : owner._visibleSession ?? null, at: now, reason:'crash', manual,
        };
        const reload = () => {
            if (win === owner && !owner.isDestroyed() && owner._rendererRecovery === record && !quitting && !restarting)
                owner.webContents.reload();
        };
        if (manual) {
            void dialog.showMessageBox(owner, {
                type:'error', title:'JANUS', message:'界面连续异常退出，已停止自动恢复',
                detail:'可以重新打开首页，避免反复进入出错的会话。请检查最近会话、草稿和任务状态。只能找回最后成功保存的内容，未保存的修改可能丢失。',
                buttons:['重新打开首页','暂不打开'], defaultId:0, cancelId:1,
            }).then(choice => { if (choice?.response === 0) reload(); }).catch(error => log('renderer.recovery',error));
            return;
        }
        setTimeout(reload, 500);
    });
    pageFind = bindPageFind(win.webContents, emit);
    const closeGate = draftCloseGate = createDraftCloseGate(win);
    win.on('close', e => {
        // Remembering window geometry is optional. A locked prefs file or a
        // full disk must not bypass draft flushing and the close confirmation.
        try {
            const bounds = win.getNormalBounds();
            setPrefs({ window: { ...bounds, maximized: win.isMaximized() } });
        } catch (error) { log('window.bounds',error); }
        if (prefs.tray && tray && !quitting) {
            e.preventDefault();
            win.hide();
            return;
        }
        if (closeGate.defer(e)) return;
        const running = [...manager.liveMeta().values()].filter(s => s.running);
        if (running.length && prefs.confirmClose && !restarting) {
            const r = dialog.showMessageBoxSync(win, {
                type: 'question',
                buttons: ['停止并退出', '取消'],
                defaultId: 1,
                cancelId: 1,
                title: 'JANUS',
                message: `还有 ${running.length} 条会话正在运行`,
                detail: '退出会停止它们，已完成的部分会保留。',
            });
            if (r === 1) {
                e.preventDefault();
                quitting = false;
            }
        }
    });
    win.webContents.on('will-prevent-unload', event => {
        const choice = dialog.showMessageBoxSync(win, {
            type: 'warning', buttons: ['返回处理', '仍然离开'], defaultId: 0, cancelId: 0,
            title: 'JANUS · 有未处理的输入',
            message: '离开可能丢失未保存的输入。',
            detail: closeGate.warning(),
        });
        if (choice === 1) event.preventDefault(); // Electron: ignore the renderer veto.
        else { quitting = false; restarting = false; relaunchAfterClose = false; win.show(); }
    });
    win.on('closed', () => {
        // Commit the location only after close actually succeeds. A veto must
        // not make a subsequent ordinary launch look like an update restart.
        if (relaunchAfterClose && win?._restartVersion) {
            try {
                if (prefs.resume?.draft) throw new Error('legacy draft still awaiting recovery');
                const next = {...prefs, resume:restartLocation(win._visibleSession ?? null,win._restartVersion)};
                savePrefs(next);
                prefs = next;
            } catch (error) { log('restart.location',error); }
        }
        pageFind = null;
        draftCloseGate = null;
        win = null;
        if (quitting && !quitReady) setImmediate(() => { if (!quitDrain && quitting) app.quit(); });
    });
}
// ───────────────────────── 编辑器 ─────────────────────────
const EDITORS = [
    { id: 'code', label: 'VS Code', cmd: 'code', remote: true },
    { id: 'cursor', label: 'Cursor', cmd: 'cursor', remote: true },
    { id: 'windsurf', label: 'Windsurf', cmd: 'windsurf', remote: true },
    { id: 'trae', label: 'Trae', cmd: 'trae' },
    { id: 'zed', label: 'Zed', cmd: 'zed' },
    { id: 'subl', label: 'Sublime Text', cmd: 'subl' },
    { id: 'notepad++', label: 'Notepad++', cmd: 'notepad++', winPath: 'C:\\Program Files\\Notepad++\\notepad++.exe' },
];
let editorCache;
function hasCommand(cmd) {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { windowsHide: true, encoding: 'utf8' });
    return r.status === 0 && Boolean(r.stdout?.trim());
}
function availableEditors() {
    editorCache ??= [
        ...EDITORS.filter(e => hasCommand(e.cmd) || (e.winPath && process.platform === 'win32' && fs.existsSync(e.winPath))).map(e => ({ id: e.id, label: e.label })),
        { id: 'system', label: process.platform === 'win32' ? '文件资源管理器' : '系统默认' },
    ];
    return editorCache;
}
/** 用编辑器打开项目；2.7.0 支持显式指定 editorId（用于顶栏文件夹下拉直开）；SSH 项目用 VS Code / Cursor 的 Remote-SSH 打开 */
function openEditor(loc, editorId) {
    const { host, cwd } = parseLoc(loc);
    const explicit = typeof editorId === 'string' && editorId.trim() ? editorId.trim() : '';
    if (explicit === 'system') {
        if (host)
            throw new Error('远程 SSH 目录无法在本地文件资源管理器中打开');
        void shell.openPath(cwd);
        return;
    }
    const want = explicit ? [explicit] : (prefs.editor && prefs.editor !== 'auto' ? [prefs.editor] : EDITORS.map(e => e.id));
    const list = availableEditors().map(e => e.id);
    for (const id of want) {
        const ed = EDITORS.find(e => e.id === id);
        if (!ed || !list.includes(id))
            continue;
        if (host && !ed.remote)
            continue;
        let args = [cwd];
        if (host) {
            const s = manager.cfg.sshServers?.[host];
            const target = s && (s.port ?? 22) === 22 ? `${s.user}@${s.host}` : host;
            args = ['--remote', `ssh-remote+${target}`, cwd];
        }
        const exe = ed.winPath && fs.existsSync(ed.winPath) ? ed.winPath : ed.cmd;
        const p = spawn(exe, args, { shell: process.platform === 'win32' && !ed.winPath, detached: true, stdio: 'ignore', windowsHide: true });
        p.on('error', e => log('editor', e));
        p.unref();
        return;
    }
    if (explicit)
        throw new Error(host ? `编辑器「${explicit}」不支持远程 SSH 目录或未安装` : `未检测到编辑器「${explicit}」`);
    if (host)
        throw new Error('远程项目需要 VS Code、Cursor 或 Windsurf（安装 Remote-SSH 扩展）才能在编辑器里打开');
    void shell.openPath(cwd);
}
/** 2.7.0：在系统外部终端中打开本地工作区目录（Windows Terminal → PowerShell → cmd） */
function openExternalTerminal(loc) {
    const { host, cwd } = parseLoc(loc);
    if (host)
        throw new Error('远程 SSH 目录请使用内置底部终端（Ctrl+`）或 Remote-SSH 编辑器打开');
    if (!cwd || !fs.existsSync(cwd))
        throw new Error(`工作区目录不存在：${cwd || '(空)'}`);
    const launch = (cmd, args, extra = {}) => {
        const p = spawn(cmd, args, { cwd, detached: true, stdio: 'ignore', ...extra });
        p.on('error', e => log('terminal', e));
        p.unref();
    };
    if (process.platform === 'win32') {
        if (hasCommand('wt')) {
            launch('wt.exe', ['-d', cwd]);
            return 'wt';
        }
        if (hasCommand('pwsh')) {
            launch('pwsh.exe', ['-NoExit', '-WorkingDirectory', cwd]);
            return 'pwsh';
        }
        launch('powershell.exe', ['-NoExit', '-Command', `Set-Location -LiteralPath '${cwd.replace(/'/g, "''")}'`]);
        return 'powershell';
    }
    if (process.platform === 'darwin') {
        launch('open', ['-a', 'Terminal', cwd]);
        return 'terminal';
    }
    for (const [bin, args] of [['x-terminal-emulator', ['--working-directory', cwd]], ['gnome-terminal', ['--working-directory', cwd]], ['konsole', ['--workdir', cwd]], ['alacritty', ['--working-directory', cwd]], ['kitty', ['--directory', cwd]]]) {
        if (hasCommand(bin)) {
            launch(bin, args);
            return bin;
        }
    }
    throw new Error('未检测到可用的系统终端程序');
}
// ───────────────────────── 会话列表 ─────────────────────────
function listAll(includeIds = []) {
    const live = manager.liveMeta();
    const out = new Map();
    for (const s of listSessions(undefined, 500, undefined, includeIds)) {
        if (manager.isRemoving?.(s.id))
            continue;
        const meta = { ...s, cwd: toLoc(s.host, s.cwd) };
        const l = live.get(s.id);
        out.set(s.id, l ? { ...meta, ...l, updated: Math.max(s.updated, l.updated) } : meta);
    }
    for (const [id, s] of live)
        if (!out.has(id) && !manager.isRemoving?.(id))
            out.set(id, s);
    return [...out.values()].sort((a, b) => b.updated - a.updated);
}
/** 用当前模型写提交信息 */
async function commitMessage(loc) {
    const { host, cwd } = manager.hostOf(loc);
    const { status, diff, log: recent } = await diffForMessage(host, cwd);
    if (!status)
        throw new Error('没有需要提交的改动');
    const cfg = manager.cfg;
    const r = resolveProfile(cfg, activeProviderName(cfg));
    const prov = createProvider({ ...r, maxTokens: r.type === 'anthropic' ? 4000 : r.maxTokens, webSearch: false });
    const res = await prov.call({ oneShot: true,
        system: 'You write concise, accurate git commit messages. Reply with the commit message only: a subject line under 72 characters, optionally a blank line and a short body. No code fences, no quotes.',
        messages: [{ role: 'user', content: [{ type: 'text', text: `Write a commit message for these changes. Match the language and style of the recent commit subjects if there are any.\n\nRecent commits:\n${recent || '(none)'}\n\ngit status:\n${status}\n\nDiff:\n${diff}` }] }],
        tools: [],
        signal: AbortSignal.timeout(120_000),
    }, { onText() { }, onThinking() { }, onRetry() { } });
    return res.content.filter(b => b.type === 'text').map(b => b.text).join('').replace(/^```\w*\n?|```$/g, '').trim();
}
async function start() {
    await app.whenReady();
    nativeTheme.themeSource = prefs.theme;
    // 用 Chromium 网络栈：跟随系统代理、使用系统证书
    // 0.99.33：redirect: 'manual' 改走 net.request（WebFetch 逐跳检查跳转目标）
    // 0.99.54：多子 Agent 并发触发 ERR_SSL_BAD_RECORD_MAC_ALERT / H2 断流时，自动切隔离网络分区新连接 + Node 原生 OpenSSL 直连兜底
    const nodeFetch = globalThis.fetch;
    // 1.1.2：重试用的隔离分区不再 closeAllConnections（会掐断同分区里别的子 Agent 正在接收的回复，见 net-fetch.js makeFreshFetch）
    globalThis.fetch = makeDesktopFetch(net, {
        nodeFetch,
        freshFetch: makeFreshFetch(esession, () => prefs.proxy),
    });
    // 0.99.34：发给模型的图片太大 / 太宽时缩一缩（附件、Read 读图）
    setImageFitter(nativeImageFitter);
    await applyProxy();
    // SSH：密码用系统加密保存；第一次连接新服务器时弹窗确认指纹
    setHostHooks({
        box: safeStorage.isEncryptionAvailable()
            ? { encrypt: s => safeStorage.encryptString(s).toString('base64'), decrypt: s => safeStorage.decryptString(Buffer.from(s, 'base64')) }
            : null,
        confirmHost: async (info) => {
            if (process.env.SOLO_TRUST_NEW_HOSTS === '1')
                return true; // 只用于自动化测试
            const opts = {
                type: 'question',
                buttons: ['信任并连接', '取消'],
                defaultId: 1,
                cancelId: 1,
                title: 'JANUS',
                message: `第一次连接 ${info.host}:${info.port}`,
                detail: `服务器指纹：\n${info.fingerprint}\n\n确认这是你的服务器后再连接（可以在服务器上运行 ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub 核对）。`,
            };
            const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
            return r.response === 0;
        },
    });
    manager = new Manager({
        workflowResumed: (id, sid, done) => scheduler?.resumed(id, sid, done),
        emit, notify, defaultMode: () => prefs.defaultMode, newLocalMode: () => newLocalMode(manager.cfg), defaultWeb: () => prefs.web, workspaceMode: () => prefs.workspaceMode || 'work', workDomain: () => prefs.workDomain || 'auto', securityScope: () => prefs.securityScope || '',
        extraTools: live => {
            const tools = [];
            const disposers = [];
            tools.push(...makeWslLocalTools(wslBackend, { platform: process.platform, hostKind: live.host?.kind }));
            // 模型认出任务正是某个工作流的活时，可以自动推荐并发起它（新会话里按步骤跑；发起会请用户确认）
            tools.push(makeWorkflowTool({
                list: () => manager.workflowsFor(live.id),
                run: (wfId, inputs) => manager.runWorkflowFrom(live.id, wfId, inputs),
                context: () => ({ workspaceMode: prefs.workspaceMode || 'work', workDomain: prefs.workDomain || 'auto', isLocal: manager.isLocalSession(live.id) }),
            }));
            if (live.host?.kind !== 'ssh') {
                tools.push(makeAgentDoctorTool({
                    getSessionSnapshot: () => manager.sessionSnapshotForDoctor(live.id),
                    pruneSessionTools: () => manager.pruneTools(live.id),
                    reloadSkills: () => manager.reloadSkills(),
                    notifyRuleAdded: (rule) => manager.noteMemory?.(toLoc(undefined, manager.sessionSnapshotForDoctor(live.id)?.cwd || ''), rule),
                }));
            }
            if (prefs.browser) {
                const b = makeBrowserTool({ visible: () => prefs.browserShow, title: live.title });
                tools.push(b);
                disposers.push(() => b.dispose());
            }
            if (prefs.chromeControl) {
                chromeBridge.start();
                tools.push(makeChromeTool(chromeBridge));
            }
            // 电脑操作只在本机桌面有意义：本机会话 + Windows + 设置里开了
            if (prefs.computer && process.platform === 'win32' && live.host?.kind !== 'ssh') {
                const c = makeComputerTool({ freefall:true, soloWindow: () => win,
                    onTakeover: reason => {
                        const current = manager.live.get(live.id);
                        if (!current?.agent?.running || current.agent.findTool('Computer') !== c) return;
                        emit({ type:'computer.takeover', sid:live.id, reason });
                        void manager.stop(live.id).catch(() => {});
                    },
                    screenEnabled: () => Boolean(prefs.computer) && prefs.computerScreenFallback !== false });
                tools.push(c);
                disposers.push(() => c.dispose());
            }
            return { tools, dispose: () => disposers.forEach(d => d()) };
        },
    });
    if (manager.configError)
        log('config', `config.json 读不了（${manager.configError.message}），这次用空配置启动；原文件没动`);
    scheduler = new Scheduler(manager, { emit: fields => emit({ type: 'tasks', ...fields }), notify });
    scheduler.start();
    protocol.handle('app', req => {
        const u = new URL(req.url);
        const file = path.normalize(path.join(rendererDir, decodeURIComponent(u.pathname)));
        if (!file.startsWith(rendererDir))
            return new Response('forbidden', { status: 403 });
        return net.fetch(pathToFileURL(file).toString());
    });
    nativeTheme.on('updated', () => {
        win?.setBackgroundColor(chrome().color);
        if (win && process.platform !== 'darwin')
            win.setTitleBarOverlay(chrome());
        emit({ type: 'theme', dark: isDark() });
    });
    if (process.platform !== 'darwin')
        Menu.setApplicationMenu(null);
    else {
        Menu.setApplicationMenu(Menu.buildFromTemplate([
            { role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
        ]));
    }
    const host = (loc) => manager.hostOf(loc);
    const cfgView = () => configView(manager.cfg);
    const reload = () => {
        manager.reloadConfig();
        return cfgView();
    };
    const skillArchive = createSkillArchive({ home: PATHS.home, sharedHome: path.join(PATHS.home, 'shared'), readSkill });
    const skillSettings = () => readSkillSettings(() => readJSON(PATHS.config, {}));
    const skillCatalog = loc => describeSkills(
        visit => loadSkills(parseLoc(loc).host ? null : loc, [], visit),
        skillSettings().disabledSkills ?? [], skillArchive.origin);
    const movePreview = (file, loc) => archiveImpact(skillArchive.preview(file), file, skillCatalog(loc));
    const draftFiles = createDraftFiles(PATHS.home);
    const localRecords = { home: PATHS.home, storage: safeStorage, userData: app.getPath('userData') };
    const presets = createRunPresets(localRecords);
    const workflowDrafts = createWorkflowDrafts(localRecords);
    const held = createQueueShelf({
        home: PATHS.home, storage: safeStorage, userData: app.getPath('userData'),
        sessionExists: id => !manager.isRemoving(id) && fs.existsSync(path.join(PATHS.sessions, id + '.json')),
    });
    const wfListCache = new Map();
    const cachedWorkflows = (loc) => {
        const dir = loc && !isRemoteLoc(loc) ? loc : null;
        const key = dir || '';
        const now = Date.now();
        const hit = wfListCache.get(key);
        if (hit && now - hit.at < 5_000)
            return hit.list;
        const list = loadWorkflows(dir);
        wfListCache.set(key, { at: now, list });
        return list;
    };
    const api = {
        'session.visible': sid => {
            if (sid !== null && (typeof sid !== 'string' || !sid || sid.length > 1024)) throw new Error('无效会话位置');
            win._visibleSession = sid;
        },
        'app.bootstrap': async () => {
            const owner = win, crash = owner?._rendererRecovery;
            const recovery = await consumeRecovery({saved:prefs.resume, crash, files:draftFiles, clear:record => {
                if (prefs.resume !== record) throw new Error('recovery record changed');
                const next = {...prefs,resume:null};
                savePrefs(next);
                prefs = next;
            }});
            if (owner && owner._rendererRecovery === crash) owner._rendererRecovery = null;
            return {
                recovery, version: VERSION, update: pendingUpdate(), platform: process.platform, prefs, dark: isDark(), dataDir: PATHS.home,
                prefsRecovery: prefsRecovery(),
                configError: manager.configError ?? null,
                needsSetup: manager.needsSetup(),
                defaultCwd: prefs.homeDir && fs.existsSync(prefs.homeDir) ? prefs.homeDir : prefs.lastProject && (isRemoteLoc(prefs.lastProject) || fs.existsSync(prefs.lastProject)) ? prefs.lastProject : os.homedir(),
                user: os.userInfo().username,
            };
        },
        'prefs.set': patch => setPrefs(patch),
        'drafts.read': () => draftFiles.read(),
        'drafts.held.list': () => held.list(),
        'drafts.held.read': (id, revision) => held.read(id, revision),
        'drafts.held.save': (id, revision, texts) => held.save(id, revision, texts),
        'drafts.held.discard': (id, revision, item) => held.discard(id, revision, item),
        'drafts.workflow.list': () => workflowDrafts.list(),
        'drafts.workflow.save': (doc, label, revision) => workflowDrafts.save(doc, label, revision),
        'drafts.workflow.inspect': (key, base, revision) => workflowDrafts.inspect(key, base, revision),
        'drafts.workflow.open': (key, revision) => workflowDrafts.open(key, revision),
        'drafts.workflow.remove': (key, revision) => workflowDrafts.remove(key, revision),
        'forms.read': (key, definition) => presets.read(key, definition),
        'forms.save': (key, definition, revision, form) => presets.save(key, definition, revision, form),
        'forms.remove': (key, revision) => presets.remove(key, revision),
        'forms.summary': () => presets.summary(),
        'forms.clear': revision => presets.clear(revision),
        'drafts.preserveConflict': (key, text) => draftFiles.preserveConflict(key, text),
        'drafts.listConflicts': () => draftFiles.listConflicts(),
        'drafts.readConflict': id => draftFiles.readConflict(id),
        'drafts.deleteConflict': id => draftFiles.deleteConflict(id),
        'drafts.closeReady': (id, summary) => draftCloseGate?.resume(id, summary) ?? false,
        'drafts.write': async changes => {
            const saved = await draftFiles.write(changes);
            // Return only the requested receipts, not every other long draft.
            return Object.fromEntries(changes.filter(({key}) => Object.hasOwn(saved, key))
                .map(({key}) => [key, saved[key]]));
        },
        // The renderer never supplies a path or receives the archive contents.
        // Do not hold the draft lock while the native picker is open.
        'drafts.exportAll': async () => {
            const choice = await dialog.showSaveDialog(win, {
                title:'导出已保存草稿（明文，不覆盖已有文件）',
                defaultPath:'JANUS-已保存草稿.json',
                filters:[{name:'JSON 草稿存档',extensions:['json']}],
            });
            if (choice.canceled || !choice.filePath) return null;
            const result = await draftFiles.exportAll(choice.filePath);
            return {path:choice.filePath,drafts:result.drafts,conflicts:result.conflicts,sha256:result.sha256};
        },
        'drafts.export': async text => {
            if (typeof text !== 'string' || !text) throw new Error('没有可导出的草稿正文');
            const choice = await dialog.showSaveDialog(win, {
                title: '另存草稿（不覆盖已有文件）', defaultPath: 'JANUS-草稿.txt',
                filters: [{ name: '纯文本', extensions: ['txt'] }],
            });
            if (choice.canceled || !choice.filePath) return false;
            // Never replace an existing file or count an incomplete export as a save.
            let created = false;
            try {
                const file = await fs.promises.open(choice.filePath, 'wx', 0o600);
                created = true;
                try { await file.writeFile(text, 'utf8'); await file.sync(); }
                finally { await file.close(); }
                if (await fs.promises.readFile(choice.filePath, 'utf8') !== text)
                    throw new Error('导出内容校验失败');
                return true;
            } catch (e) {
                if (created) await fs.promises.unlink(choice.filePath).catch(() => {});
                if (e.code === 'EEXIST') throw new Error('已有同名文件，请换一个文件名');
                throw e;
            }
        },
        // dryRun：只问有几个会话在跑（界面据此确认一次）；否则直接重启
        'app.restart': (o = {}) => {
            if (o.dryRun) {
                const titles = runningTitles();
                return { running: titles.length, titles };
            }
            if (!o.version || pendingUpdate() !== o.version) throw new Error('更新版本已变化，请重新检查后再重启。');
            if (prefs.resume?.draft) throw new Error('旧版草稿还未安全转存，请先检查磁盘空间和草稿副本。');
            win._restartVersion = o.version;
            setImmediate(restartApp);
            return { restarting: true };
        },
        'chrome.info': () => ({ token: chromeBridge.token, port: chromeBridge.port, connected: chromeBridge.connected(), enabled: Boolean(prefs.chromeControl), extPath: path.join(PATHS.bundled, 'chrome-extension') }),
        'computer.check': () => checkComputerEnv(),
        'utilities.check': () => utilityStatus(localUtilityPaths()),
        'utilities.prepare': id => manuallyPrepare(id, localUtilityPaths()),
        'image.ocr': request => extractAttachmentText(request?.image, nativeImage),
        'project.pick': async () => {
            const r = await dialog.showOpenDialog(win, { title: '选择项目文件夹', properties: ['openDirectory', 'createDirectory'], defaultPath: prefs.lastProject && !isRemoteLoc(prefs.lastProject) ? prefs.lastProject : undefined });
            if (r.canceled || !r.filePaths[0])
                return null;
            setPrefs(rememberProject(prefs, r.filePaths[0]));
            return r.filePaths[0];
        },
        'project.forget': loc => setPrefs({ recentProjects: prefs.recentProjects.filter(x => x !== loc) }),
        // 0.99.11：最近项目的文件夹被移走 / 删掉了，发消息时可以就地重建（只限本机的绝对路径）
        'project.mkdir': loc => {
            if (typeof loc !== 'string' || isRemoteLoc(loc) || !path.isAbsolute(loc))
                throw new Error('只能在本机新建文件夹');
            fs.mkdirSync(loc, { recursive: true });
            setPrefs(rememberProject(prefs, loc));
            return loc;
        },
        'project.worktree': async (loc, branch) => {
            const { host: h, cwd } = host(loc);
            const name = prefs.branchPrefix && !branch.includes('/') ? `${prefs.branchPrefix}${branch}` : branch;
            const dir = toLoc(parseLoc(loc).host, await createWorktree(h, cwd, name));
            setPrefs(rememberProject(prefs, dir));
            return dir;
        },
        'session.list': includeIds => listAll(includeIds),
        'session.create': async (loc, opts) => {
            const id = await manager.create(loc, opts && typeof opts === 'object' ? opts : undefined);
            setPrefs(rememberProject(prefs, loc));
            return id;
        },
        'session.open': id => {
            lastOpenedSession = id;
            return manager.open(id);
        },
        'session.markPreview': mark => manager.previewMark(mark),
        'session.peek': id => {
            lastOpenedSession = id;
            return manager.peek(id);
        },
        'exploration.create': input => manager.explorationCreate(input),
        'exploration.read': id => manager.explorationRead(id),
        'exploration.start': (id, input) => manager.explorationStart(id, input),
        'exploration.resume': (id, input) => manager.explorationStart(id, input),
        'exploration.pause': id => manager.explorationPause(id),
        'exploration.hint': (id, input) => manager.explorationHint(id, input),
        'exploration.confirm': (id, input) => manager.explorationConfirm(id, input),
        'exploration.config': (id, input) => manager.explorationConfig(id, input),
        'exploration.extendLimits': (id, input) => manager.explorationExtendLimits(id, input),
        'exploration.reviewIntent': (id, input) => manager.explorationReviewIntent(id, input),
        'exploration.discussIntent': (id, input) => manager.explorationDiscussIntent(id, input),
        'exploration.spawnChild': (id, input) => manager.explorationSpawnChild(id, input),
        'exploration.retestFinding': (id, input) => manager.explorationRetestFinding(id, input),
        'exploration.frontierRegister': (id, input) => manager.explorationFrontierRegister(id, input),
        'exploration.frontierUpdate': (id, input) => manager.explorationFrontierUpdate(id, input),
        'defense.deception.presets': () => Object.entries(DECEPTION_PRESETS).map(([id, cfg]) => ({
            id,
            name: cfg.name,
            endpointCount: cfg.endpoints.length,
            transformCount: cfg.transforms.length,
            yaml: serializeDeceptionYaml(cfg),
        })),
        'defense.deception.scanDraft': (loc = '') => {
            const parsed = loc ? parseLoc(loc) : null;
            const cwd = parsed && !isRemoteLoc(loc) ? parsed.cwd : '';
            const routes = cwd ? scanWorkspaceRoutes(cwd) : [];
            const projectName = cwd ? path.basename(cwd) : 'workspace';
            const config = generateOfflineDeceptionDraft(routes, { projectName });
            return { routes, config, yaml: serializeDeceptionYaml(config) };
        },
        'defense.deception.simulate': (policy, samples) => {
            const cfg = parseDeceptionConfig(policy);
            return simulateDeception(cfg, samples);
        },
        'defense.deception.exportNginx': (policy, upstream = 'http://127.0.0.1:8080') => {
            const cfg = parseDeceptionConfig(policy);
            return { nginx: exportNginxDeceptionSnippet(cfg, { upstream: String(upstream || 'http://127.0.0.1:8080').trim() }) };
        },
        'defense.deception.status': () => (deceptionProxy
            ? { ...deceptionProxy.status(), wafLinked: Boolean(deceptionProxyWafLoc !== null) }
            : { running: false, host: '127.0.0.1', port: 0, url: '', upstreamUrl: '', policyName: '', endpointCount: 0, transformCount: 0, wafLinked: false, stats: { totalRequests: 0, decoyHits: 0, transformedResponses: 0, wafBlocked: 0, wafShadowHits: 0 }, alerts: [], profiles: [] }),
        'defense.deception.start': async ({ policy, upstreamUrl = '', listenHost = '127.0.0.1', listenPort = 0, loc = '', enableWaf = true } = {}) => {
            const cfg = parseDeceptionConfig(policy || DECEPTION_PRESETS['web-api-labyrinth']);
            if (deceptionProxy) {
                await deceptionProxy.stop().catch(() => { });
                deceptionProxy = null;
            }
            deceptionProxyWafLoc = enableWaf ? String(loc || '') : null;
            const wafEval = enableWaf ? (reqObj => {
                const st = loadAdaptiveLoop(adaptiveWafStorePath(deceptionProxyWafLoc));
                return evaluateWafRuleset(st.activeRules, reqObj);
            }) : null;
            deceptionProxy = createDeceptionProxyServer({
                config: cfg,
                upstreamUrl: String(upstreamUrl || '').trim(),
                listenHost: String(listenHost || '127.0.0.1').trim(),
                listenPort: Number(listenPort || 0),
                evaluateWaf: wafEval,
            });
            await deceptionProxy.start();
            return { ...deceptionProxy.status(), wafLinked: Boolean(enableWaf) };
        },
        'defense.deception.stop': async () => {
            if (deceptionProxy) {
                await deceptionProxy.stop().catch(() => { });
                deceptionProxy = null;
                deceptionProxyWafLoc = null;
            }
            return { running: false };
        },
        'defense.deception.clearAlerts': () => {
            deceptionProxy?.tracker?.clear();
            return { ok: true };
        },
        'defense.waf.state': (loc = '') => {
            const file = adaptiveWafStorePath(loc);
            return {
                storePath: file,
                state: loadAdaptiveLoop(file),
                benchmark: {
                    name: ADAPTIVE_BENCHMARK_DATASET.name,
                    benignCount: ADAPTIVE_BENCHMARK_DATASET.benignSamples.length,
                    attackCount: ADAPTIVE_BENCHMARK_DATASET.attackSamples.length,
                    crossValCount: ADAPTIVE_BENCHMARK_DATASET.crossValAttacks.length,
                },
            };
        },
        'defense.waf.synthesize': (sample, round = 1) => {
            const rule = synthesizeWafRuleFromSample(sample, { round: Number(round) || 1 });
            return { rule, refinementPrompt: buildAdaptiveRuleRefinementPrompt({ bypassSample: sample }) };
        },
        'defense.waf.shadowCheck': (rules, benignSamples, attackSamples) => runShadowValidation(rules, benignSamples, attackSamples),
        'defense.waf.advanceRound': (loc = '', input = {}) => {
            const file = adaptiveWafStorePath(loc);
            const cur = loadAdaptiveLoop(file);
            const res = advanceAdaptiveRound(cur, {
                attackSamples: input.attackSamples ?? [],
                benignSamples: input.benignSamples ?? [],
                candidateRules: input.candidateRules ?? null,
                note: input.note ?? '',
            });
            saveAdaptiveLoop(file, res.state);
            return res;
        },
        'defense.waf.runDemo': (loc = '') => {
            const file = adaptiveWafStorePath(loc);
            let st = createAdaptiveDefenseLoop({ name: 'demo-adaptive-waf' });
            const r1 = advanceAdaptiveRound(st, {
                attackSamples: ADAPTIVE_BENCHMARK_DATASET.attackSamples,
                benignSamples: ADAPTIVE_BENCHMARK_DATASET.benignSamples,
                note: '第 1 轮：合成 7 类漏洞最小虚拟补丁 + 影子模式 0 误报校验',
            });
            st = r1.state;
            const r2 = advanceAdaptiveRound(st, {
                attackSamples: ADAPTIVE_BENCHMARK_DATASET.attackSamples,
                benignSamples: ADAPTIVE_BENCHMARK_DATASET.benignSamples,
                note: '第 2 轮：热生效后全量复测验证（连续零绕过收敛）',
            });
            st = r2.state;
            const xv = recordCrossValidation(st, {
                suiteName: '独立变种载荷交叉验证（模拟第三方框架）',
                attackSamples: ADAPTIVE_BENCHMARK_DATASET.crossValAttacks,
                benignSamples: ADAPTIVE_BENCHMARK_DATASET.benignSamples,
            });
            st = xv.state;
            saveAdaptiveLoop(file, st);
            return { state: st, rounds: [r1.round, r2.round], crossValidation: xv.report };
        },
        'defense.waf.crossValidate': (loc = '', input = {}) => {
            const file = adaptiveWafStorePath(loc);
            const cur = loadAdaptiveLoop(file);
            const res = recordCrossValidation(cur, input);
            saveAdaptiveLoop(file, res.state);
            return res;
        },
        'defense.waf.toggleRule': (loc = '', ruleId = '', mode = 'shadow') => {
            const file = adaptiveWafStorePath(loc);
            const st = loadAdaptiveLoop(file);
            if (mode === 'delete') {
                st.activeRules = st.activeRules.filter(r => r.id !== ruleId);
            }
            else if (['shadow', 'enforce', 'disabled'].includes(mode)) {
                const target = st.activeRules.find(r => r.id === ruleId);
                if (!target) throw new Error(`未找到规则 ${ruleId}`);
                target.mode = mode;
            }
            else {
                throw new Error(`不支持的规则状态：${mode}`);
            }
            st.updatedAt = new Date().toISOString();
            saveAdaptiveLoop(file, st);
            return { state: st };
        },
        'defense.waf.reset': (loc = '') => {
            const file = adaptiveWafStorePath(loc);
            const fresh = createAdaptiveDefenseLoop();
            saveAdaptiveLoop(file, fresh);
            return { state: fresh };
        },
        'defense.waf.exportModsec': (loc = '', { baseRuleId = 990100 } = {}) => {
            const st = loadAdaptiveLoop(adaptiveWafStorePath(loc));
            return { rules: exportModSecurityRules(st.activeRules, { baseRuleId: Number(baseRuleId) || 990100, policyName: st.name }) };
        },
        'exploration.templates.list': loc => ({
            scenarios: BUILTIN_SCENARIOS,
            templates: listPlannerTemplates(PATHS.home),
            agents: loc ? listAgents(loc).map(a => ({ name: a.name, label: a.label || a.name, builtin: Boolean(a.builtin), description: a.description })) : [],
        }),
        'exploration.templates.save': input => savePlannerTemplate(input, PATHS.home),
        'exploration.templates.remove': id => removePlannerTemplate(id, PATHS.home),
        'ocr.review.list': id => manager.ocrReview(id, 'list'),
        'ocr.review.read': (id, input) => manager.ocrReview(id, 'read', input),
        'ocr.review.save': (id, input) => manager.ocrReview(id, 'save', input),
        'session.rename': (id, title) => manager.rename(id, title),
        'session.remove': (id, revision = '') => held.removeSession(id, revision, () => manager.remove(id)),
        'session.archive': (id, on) => manager.archive(id, on),
        'session.pin': (id, on) => manager.pin(id, on),
        'session.fork': (id, ts) => manager.fork(id, ts),
        'session.export': async (id) => {
            const md = await manager.exportMarkdown(id);
            const r = await dialog.showSaveDialog(win, {
                title: '导出会话', defaultPath: `solo-${id}.md`,
                filters: [
                    { name: 'Markdown', extensions: ['md'] },
                    { name: 'PDF', extensions: ['pdf'] },
                    { name: 'Word 文档', extensions: ['docx'] },
                    { name: 'Excel 工作簿', extensions: ['xlsx'] },
                ],
            });
            if (r.canceled || !r.filePath)
                return null;
            const ext = path.extname(r.filePath).toLowerCase();
            if (ext === '.md')
                fs.writeFileSync(r.filePath, md, 'utf8');
            else if (ext === '.pdf')
                await exportPdfWithChromium(md, r.filePath, BrowserWindow);
            else if (ext === '.docx')
                fs.writeFileSync(r.filePath, createDocx(md));
            else if (ext === '.xlsx')
                fs.writeFileSync(r.filePath, createXlsx(md));
            else
                throw new Error('不支持的会话导出格式');
            return r.filePath;
        },
        'session.exportReport': async (id, opts = {}) => {
            const rawMd = await manager.exportMarkdown(id);
            const meta = (await manager.list()).find(s => s.id === id);
            const domain = ['forensics', 'ir', 'security', 'coding', 'daily'].includes(opts.domain)
                ? opts.domain
                : (prefs.workspaceMode === 'chat' ? 'daily' : (prefs.workDomain === 'auto' ? 'coding' : prefs.workDomain));
            const scope = opts.scope === 'conclusions' ? 'conclusions' : 'full';
            const format = ['html', 'docx', 'pdf', 'md', 'xlsx'].includes(opts.format) ? opts.format : 'html';
            const title = String(opts.title || meta?.customTitle || meta?.title || 'JANUS 报告').trim();
            const safeBase = title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || `solo-${id}`;
            const filtersByFmt = {
                html: [{ name: '独立排版 HTML 报告', extensions: ['html'] }],
                docx: [{ name: 'Word 文档（富文本）', extensions: ['docx'] }],
                pdf: [{ name: 'PDF 报告', extensions: ['pdf'] }],
                md: [{ name: 'Markdown 报告', extensions: ['md'] }],
                xlsx: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
            };
            const r = await dialog.showSaveDialog(win, {
                title: '导出专业报告',
                defaultPath: `${safeBase}.${format}`,
                filters: filtersByFmt[format],
            });
            if (r.canceled || !r.filePath)
                return null;
            const formattedMd = formatSessionReport(rawMd, {
                domain,
                scope,
                title,
                cwd: meta?.cwd || '',
                model: meta?.model || '',
            });
            const ext = path.extname(r.filePath).toLowerCase() || `.${format}`;
            let sha256 = '';
            if (ext === '.html') {
                const html = createHtmlReport(formattedMd, { domain, title });
                const buf = Buffer.from(html, 'utf8');
                fs.writeFileSync(r.filePath, buf);
                sha256 = crypto.createHash('sha256').update(buf).digest('hex');
            }
            else if (ext === '.md') {
                const buf = Buffer.from(formattedMd, 'utf8');
                fs.writeFileSync(r.filePath, buf);
                sha256 = crypto.createHash('sha256').update(buf).digest('hex');
            }
            else if (ext === '.pdf') {
                const res = await exportPdfWithChromium(formattedMd, r.filePath, BrowserWindow);
                sha256 = res.sha256;
            }
            else if (ext === '.docx') {
                const buf = createDocx(formattedMd);
                fs.writeFileSync(r.filePath, buf);
                sha256 = crypto.createHash('sha256').update(buf).digest('hex');
            }
            else if (ext === '.xlsx') {
                const buf = createXlsx(formattedMd);
                fs.writeFileSync(r.filePath, buf);
                sha256 = crypto.createHash('sha256').update(buf).digest('hex');
            }
            else {
                throw new Error('不支持的报告导出格式');
            }
            return { path: r.filePath, sha256 };
        },
        // 2.6.67：对话中一键导出某个题目的完整 Writeup（列出题目 / 极速直出 / AI 精修 / 一键保存或另存为多格式）
        'session.wp.list': async (id) => {
            const snap = await manager.writeupSnapshot(id);
            const challenges = discoverSessionChallenges(snap);
            return {
                sessionId: id,
                title: snap.title,
                cwd: snap.cwd,
                remote: Boolean(snap.remote),
                model: snap.model,
                challenges: challenges.map(c => ({
                    id: c.id,
                    topic: c.topic,
                    title: c.title,
                    category: c.category,
                    points: c.points,
                    status: c.status,
                    statusLabel: c.statusLabel,
                    flags: c.flags,
                    isSessionFallback: c.isSessionFallback,
                    stats: c.stats,
                })),
            };
        },
        'session.wp.build': async (id, selector, opts = {}) => {
            const snap = await manager.writeupSnapshot(id);
            const readLocalFile = makeSafeWorkspaceScriptReader(snap);
            const material = collectChallengeMaterial(snap, selector, { readLocalFile });
            if (snap?.cwd && !snap.remote && !isRemoteLoc(snap.cwd) && fs.existsSync(snap.cwd)) {
                try {
                    const normTopic = s => String(s || '').trim().toLowerCase();
                    const keys = new Set([normTopic(material.meta.topic), normTopic(material.meta.title)].filter(Boolean));
                    const matchTopic = item => {
                        const t = normTopic(item?.topic);
                        if (!t) return material.meta.isSessionFallback;
                        return keys.has(t) || [...keys].some(k => k.length >= 3 && (t.includes(k) || k.includes(t)));
                    };
                    const gf = listGraphFindings(snap.cwd).filter(matchTopic);
                    const gc = listGraphCapabilities(snap.cwd).filter(matchTopic);
                    if (gf.length) material.graphFindings = gf;
                    if (gc.length) material.graphCapabilities = gc;
                }
                catch { }
            }
            const markdown = buildChallengeWriteupMarkdown(material, opts);
            return {
                title: material.meta.title,
                topic: material.meta.topic,
                category: material.meta.category,
                points: material.meta.points,
                status: material.meta.status,
                statusLabel: material.meta.statusLabel,
                filename: sanitizeWriteupFilename(material.meta.title, 'md'),
                markdown,
                flags: material.flags,
                stats: {
                    flags: material.flags.length,
                    facts: material.facts.length,
                    steps: material.steps.length,
                    scripts: material.scripts.length,
                },
            };
        },
        'session.wp.polish': async (id, selector, opts = {}) => {
            const snap = await manager.writeupSnapshot(id);
            const readLocalFile = makeSafeWorkspaceScriptReader(snap);
            const material = collectChallengeMaterial(snap, selector, { readLocalFile });
            const draft = typeof opts.draftMarkdown === 'string' && opts.draftMarkdown.trim()
                ? opts.draftMarkdown
                : buildChallengeWriteupMarkdown(material, opts);
            const { system, user } = buildAiWriteupPrompt(material, draft);
            let markdown = await polishChallengeWriteup(system, user);
            // 防呆核验：确保真实 Flag 未被 AI 精修遗漏或改写
            const missingFlags = (material.flags || []).filter(f => f?.value && !markdown.includes(f.value));
            if (missingFlags.length) {
                markdown += `\n\n## 原始 Flag 核验附注\n\n${missingFlags.map(f => '```text\n' + f.value + '\n```').join('\n\n')}\n`;
            }
            return {
                title: material.meta.title,
                filename: sanitizeWriteupFilename(material.meta.title, 'md'),
                markdown,
            };
        },
        'session.wp.save': async (id, opts = {}) => {
            const snap = await manager.writeupSnapshot(id);
            const format = ['md', 'html', 'docx', 'pdf'].includes(opts.format) ? opts.format : 'md';
            const title = String(opts.title || snap.title || '未命名题目').trim();
            let markdown = typeof opts.markdown === 'string' && opts.markdown.trim() ? opts.markdown : '';
            if (!markdown) {
                const readLocalFile = makeSafeWorkspaceScriptReader(snap);
                const material = collectChallengeMaterial(snap, opts.selector || title, { readLocalFile });
                markdown = buildChallengeWriteupMarkdown(material, opts);
            }
            const defaultName = sanitizeWriteupFilename(title, format);
            const baseDir = (!snap.remote && snap.cwd && fs.existsSync(snap.cwd))
                ? snap.cwd
                : app.getPath('downloads');
            let targetPath = '';
            if (opts.quickSave) {
                targetPath = uniqueFilePath(baseDir, defaultName);
            }
            else {
                const filtersByFmt = {
                    md: [{ name: 'Markdown Writeup (.md)', extensions: ['md'] }],
                    html: [{ name: '独立排版 HTML Writeup (.html)', extensions: ['html'] }],
                    docx: [{ name: 'Word 文档 (.docx)', extensions: ['docx'] }],
                    pdf: [{ name: 'PDF 文档 (.pdf)', extensions: ['pdf'] }],
                };
                const r = await dialog.showSaveDialog(win, {
                    title: `导出题目 Writeup — ${title}`,
                    defaultPath: path.join(baseDir, defaultName),
                    filters: filtersByFmt[format],
                });
                if (r.canceled || !r.filePath)
                    return null;
                targetPath = r.filePath;
            }
            const ext = path.extname(targetPath).toLowerCase() || `.${format}`;
            let sha256 = '';
            if (ext === '.md') {
                const buf = Buffer.from(markdown, 'utf8');
                fs.writeFileSync(targetPath, buf);
                sha256 = crypto.createHash('sha256').update(buf).digest('hex');
            }
            else if (ext === '.html') {
                const html = createHtmlReport(markdown, { domain: 'security', title: `${title} Writeup` });
                const buf = Buffer.from(html, 'utf8');
                fs.writeFileSync(targetPath, buf);
                sha256 = crypto.createHash('sha256').update(buf).digest('hex');
            }
            else if (ext === '.docx') {
                const buf = createDocx(markdown);
                fs.writeFileSync(targetPath, buf);
                sha256 = crypto.createHash('sha256').update(buf).digest('hex');
            }
            else if (ext === '.pdf') {
                const res = await exportPdfWithChromium(markdown, targetPath, BrowserWindow);
                sha256 = res.sha256;
            }
            else {
                throw new Error('不支持的 Writeup 导出格式');
            }
            return { path: targetPath, dir: path.dirname(targetPath), sha256, format: ext.slice(1) };
        },
        'session.wp.batchSave': async (id, opts = {}) => {
            const snap = await manager.writeupSnapshot(id);
            const all = discoverSessionChallenges(snap);
            const scope = opts.scope === 'all' ? 'all' : 'solved';
            const targets = scope === 'solved' ? all.filter(c => c.status === 'solved') : all;
            if (!targets.length)
                throw new Error(scope === 'solved' ? '当前会话暂无已解出的题目可批量导出' : '当前会话暂无可导出的题目');
            const baseDir = (!snap.remote && snap.cwd && fs.existsSync(snap.cwd))
                ? snap.cwd
                : app.getPath('downloads');
            let outDir = '';
            if (opts.quickSave) {
                outDir = path.join(baseDir, 'writeups');
            }
            else {
                const r = await dialog.showOpenDialog(win, {
                    title: `选择批量导出 Writeup 的目录（共 ${targets.length} 题）`,
                    defaultPath: baseDir,
                    properties: ['openDirectory', 'createDirectory'],
                });
                if (r.canceled || !r.filePaths?.[0])
                    return null;
                outDir = r.filePaths[0];
            }
            fs.mkdirSync(outDir, { recursive: true });
            const readLocalFile = makeSafeWorkspaceScriptReader(snap);
            const exportedAt = new Date().toISOString();
            const written = [];
            for (const ch of targets) {
                const material = collectChallengeMaterial(snap, ch.id, { readLocalFile, exportedAt });
                const md = buildChallengeWriteupMarkdown(material, {
                    includeScripts: opts.includeScripts !== false,
                    includeCommands: opts.includeCommands !== false,
                    includePitfalls: opts.includePitfalls !== false,
                    includeExcerpts: Boolean(opts.includeExcerpts),
                });
                const preferred = sanitizeWriteupFilename(material.meta.title, 'md');
                const filePath = uniqueFilePath(outDir, preferred);
                fs.writeFileSync(filePath, Buffer.from(md, 'utf8'));
                written.push({
                    title: material.meta.title,
                    category: material.meta.category,
                    points: material.meta.points,
                    status: material.meta.status,
                    statusLabel: material.meta.statusLabel,
                    flag: material.flags?.[0]?.value || '',
                    fileName: path.basename(filePath),
                    path: filePath,
                });
            }
            const indexMd = buildBatchWriteupIndexMarkdown(written, { sessionTitle: snap.title || '', exportedAt });
            const indexPath = path.join(outDir, 'README.md');
            fs.writeFileSync(indexPath, Buffer.from(indexMd, 'utf8'));
            return { dir: outDir, indexPath, count: written.length, files: written };
        },
        'session.markdown': id => manager.exportMarkdown(id),
        'session.search': q => manager.search(q),
        'chat.send': async (id, text, atts) => {
            // 内置提示词命令（/review、/commit、/init）、自定义命令、点名使用的 Skill（/名字、$名字）在这里展开；
            // 界面上显示用户原本输入的内容
            let display;
            if (/^[/$][\w.-]+/.test(text)) {
                const st = await manager.open(id);
                if (st.state.exploration) return manager.send(id, text, atts);
                const m = text.match(/^\/([\w.-]+)\s*([\s\S]*)$/);
                if (m && m[1] === 'dream') {
                    // 内部实现说明
                    const dir = memoryDir(st.state.cwd);
                    const report = auditAndHealMemory(dir);
                    const extra = m[2].trim();
                    display = text;
                    text = extra ? `${dreamPrompt(dir, report)}\n\n额外重点：${extra}` : dreamPrompt(dir, report);
                }
                else if (m && m[1] === 'progress') {
                    // 内部实现说明
                    const dir = memoryDir(st.state.cwd);
                    const live = manager.live.get(id);
                    const ag = live?.agent;
                    const extra = m[2].trim();
                    const snap = buildProgressSnapshot({
                        cwd: st.state.cwd,
                        messages: ag?.messages ?? [],
                        editedFiles: ag?.editedCode ?? [],
                        lastVerifyFailure: ag?.lastVerifyFailure ?? null,
                        archiveFiles: ag?.archiveFiles ?? [],
                        extraFocus: extra,
                    });
                    const saved = writeProgressFile(dir, snap);
                    display = text;
                    text = progressPrompt(saved?.file ?? dir, saved?.content ?? snap, extra);
                }
                else {
                    const body = m ? BUILTIN_PROMPTS[m[1]] ?? customCommand(st.state.cwd, m[1], m[2].trim()) : null;
                    if (m && body) {
                        display = text;
                        text = m[1] in BUILTIN_PROMPTS && m[2].trim() ? `${body}\n\n${m[2].trim()}` : body;
                    }
                    else {
                        const sk = skillInvocation(st.state.cwd, text);
                        if (sk) {
                            display = sk.display;
                            text = sk.text;
                        }
                    }
                }
            }
            await manager.send(id, text, atts, { display, directUser:display === undefined });
        },
        // 运行中插话：/命令 和 Skill 不在这里展开（它们是新的一轮任务），交给界面按普通消息排队
        'chat.steer': (id, text, atts) => (/^[/$][\w.-]+/.test(text) ? false : manager.steer(id, text, atts)),
        'chat.stop': (id, force) => manager.stop(id, { force: Boolean(force) }),
        'chat.stopAgent': (id, callId) => manager.stopAgent(id, callId),
        'chat.stopBackground': id => manager.stopBackgroundAll(id),
        'subagent.list': id => manager.listSubagents(id),
        'subagent.history': (id, ref, fallback) => manager.subagentHistory(id, ref, fallback),
        'subagent.send': (id, ref, text, opts) => manager.chatSubagent(id, ref, text, opts),
        'subagent.stop': (id, ref) => manager.stopAgent(id, ref),
        'subagent.sync': (id, ref, mode, fallback) => manager.syncSubagent(id, ref, mode, fallback),
        'subagent.syncAll': (id, mode) => manager.syncAllSubagents(id, mode),
        'subagent.markdown': (id, ref, fallback) => manager.subagentMarkdown(id, ref, fallback),
        'team.presets': () => TEAM_PRESETS,
        'team.templates': () => manager.listTeamTemplates(),
        'team.saveTemplate': (id, opts) => manager.saveTeamTemplate(id, opts),
        'team.deleteTemplate': tplId => manager.deleteTeamTemplate(tplId),
        'team.get': id => manager.getTeam(id),
        'team.create': (id, opts) => manager.createTeam(id, opts),
        'team.addTask': (id, task) => manager.addTeamTask(id, task),
        'team.updateTask': (id, taskId, patch, expectedVersion) => manager.updateTeamTask(id, taskId, patch, expectedVersion),
        'team.claimTask': (id, taskId, owner, expectedVersion) => manager.claimTeamTask(id, taskId, owner, expectedVersion),
        'team.submitReview': (id, taskId, opts) => manager.submitTeamReview(id, taskId, opts),
        'team.completeTask': (id, taskId, opts) => manager.completeTeamTask(id, taskId, opts),
        'team.rejectTask': (id, taskId, opts) => manager.rejectTeamTask(id, taskId, opts),
        'team.retryTask': (id, taskId, opts) => manager.retryTeamTask(id, taskId, opts),
        'team.deleteTask': (id, taskId) => manager.deleteTeamTask(id, taskId),
        'team.addMember': (id, member) => manager.addTeamMember(id, member),
        'team.updateMember': (id, memberId, patch) => manager.updateTeamMember(id, memberId, patch),
        'team.exportReport': id => manager.exportTeamReport(id),
        'team.sendMessage': (id, msg) => manager.sendTeamMessage(id, msg),
        'team.setAutoAdvance': (id, enabled, opts) => manager.setTeamAutoAdvance(id, enabled, opts),
        'team.planAndRun': (id, opts) => manager.planAndRunTeam(id, opts),
        'team.dispatchReady': (id, opts) => manager.dispatchReadyTeamTasks(id, opts),
        'team.dissolve': (id, reason) => manager.dissolveTeam(id, reason),
        'trajectory.query': (id, filter) => manager.queryTrajectory(id, filter),
        'trajectory.export': (id, format) => manager.exportTrajectory(id, format),
        'trajectory.togglePlugin': (id, pluginId, enabled) => manager.toggleHarnessPlugin(id, pluginId, enabled),
        'trajectory.forkTurn': (id, turnIndex) => manager.forkFromTurn(id, turnIndex),
        'ralph.start': (id, opts) => manager.startRalph(id, opts),
        'ralph.stop': (id, reason) => manager.stopRalph(id, reason),
        'session.deliverables': id => manager.sessionDeliverables(id),
        'session.interrupted': ({ cwd = '', maxAgeHours = 72, limit = 6 } = {}) => {
            const safeHours = Math.max(1, Math.min(720, Number(maxAgeHours) || 72));
            const safeLimit = Math.max(1, Math.min(12, Math.floor(Number(limit) || 6)));
            const liveMeta = manager.liveMeta();
            const filterLoc = String(cwd || '').trim();
            return listInterruptedSessions({ maxAgeMs: safeHours * 3600_000, limit: safeLimit,
                eligible: m => !manager.isRemoving?.(m.id) && !liveMeta.get(m.id)?.running &&
                    (!filterLoc || toLoc(m.host, m.cwd) === filterLoc),
            }).map(row => ({ ...row, loc: toLoc(row.host, row.cwd) }));
        },
        'shield.audit': (loc = '') => {
            const parsed = loc ? parseLoc(String(loc)) : { host: '', cwd: '' };
            const localDir = !parsed.host && parsed.cwd && fs.existsSync(parsed.cwd) ? parsed.cwd : '';
            const rawSkills = [];
            try {
                for (const sk of (listSkills(localDir || undefined) || [])) {
                    if (!sk || sk.source === 'bundled')
                        continue;
                    const fp = sk.file || sk.path || '';
                    let content = typeof sk.content === 'string' ? sk.content : '';
                    if (!content && fp && fs.existsSync(fp)) {
                        try { content = fs.readFileSync(fp, 'utf8'); } catch { content = ''; }
                    }
                    rawSkills.push({ name: sk.name || sk.id || path.basename(fp || 'skill'), content });
                }
            }
            catch { }
            const pinPath = path.join(PATHS.home, 'mcp-tool-pins.json');
            return {
                audit: auditAgentShield({
                    mcpServers: manager.cfg.mcpServers ?? {},
                    hooks: manager.cfg.hooks ?? {},
                    skills: rawSkills,
                }),
                pins: listMcpToolPins(pinPath),
                pinFile: pinPath,
            };
        },
        'shield.clearPin': (serverName = '') => {
            const pinPath = path.join(PATHS.home, 'mcp-tool-pins.json');
            return clearMcpToolPin(serverName, pinPath);
        },
        'instincts.list': (loc = '', opts = {}) => {
            const parsed = loc ? parseLoc(String(loc)) : { host: '', cwd: '' };
            const cwd = parsed.cwd || '';
            if (!cwd)
                return { dir: '', items: [] };
            const dir = memoryDir(cwd);
            return {
                dir,
                cwd,
                items: listInstincts(dir, { includeDemoted: opts?.includeDemoted !== false }),
            };
        },
        'instincts.reinforce': (loc = '', id = '', outcome = 'helped') => {
            const parsed = loc ? parseLoc(String(loc)) : { host: '', cwd: '' };
            if (!parsed.cwd)
                throw new Error('请先选择工作区目录');
            const dir = memoryDir(parsed.cwd);
            const updated = reinforceInstinct(dir, String(id || ''), outcome === 'failed' ? 'failed' : 'helped');
            if (!updated)
                throw new Error('未找到对应的本能记忆条目');
            return updated;
        },
        'instincts.remove': (loc = '', id = '') => {
            const parsed = loc ? parseLoc(String(loc)) : { host: '', cwd: '' };
            if (!parsed.cwd)
                throw new Error('请先选择工作区目录');
            const dir = memoryDir(parsed.cwd);
            return { removed: removeInstinct(dir, String(id || '')) };
        },
        'chat.permission': (id, pid, answer) => manager.answerPermission(id, pid, answer),
        'chat.answer': (id, qid, text) => manager.answerQuestion(id, qid, text),
        // 0.99.7：你碰了提问卡片 → 这一次不再自动继续
        'chat.questionSnooze': (id, qid) => manager.snoozeQuestion(id, qid),
        // 0.99.9：发送前润色草稿（id 为空 = 首页还没开会话）
        'chat.enhance': (id, text, loc) => manager.enhancePrompt(id, text, loc),
        'chat.enhanceCancel': (id, loc) => manager.cancelEnhance(id, loc),
        'chat.rewind': (id, ts, restore) => manager.rewind(id, ts, restore),
        'chat.compact': (id, focus) => manager.compact(id, focus),
        'chat.pruneTools': id => manager.pruneTools(id),
        'chat.continueNew': (id, focus) => manager.continueInNewSession(id, focus),
        'chat.learn': (id, name) => manager.learn(id, name),
        'chat.context': id => manager.contextInfo(id),
        'chat.compactTo': (id, ts) => manager.compactTo(id, ts),
        'chat.goal': (id, goal) => manager.setGoal(id, goal),
        'chat.approvePlan': (id, itemId, mode) => manager.approvePlan(id, itemId, mode),
        'chat.revisePlan': (id, itemId) => manager.revisePlan(id, itemId),
        'chat.options': (id, o) => manager.setOptions(id, o),
        'chat.changes': id => manager.changes(id),
        'chat.revertFile': (id, file) => manager.revertFile(id, file),
        'chat.retry': id => manager.retry(id),
        'git.status': loc => {
            const { host: h, cwd } = host(loc);
            return gitStatus(h, cwd);
        },
        'git.diff': (loc, file) => {
            const { host: h, cwd } = host(loc);
            return gitFileDiff(h, cwd, file);
        },
        'git.message': loc => commitMessage(loc),
        'git.commit': (loc, message) => {
            const { host: h, cwd } = host(loc);
            return gitCommitAll(h, cwd, message);
        },
        'files.search': (loc, q) => {
            const { host: h, cwd } = host(loc);
            return searchFiles(h, cwd, q);
        },
        'files.list': (loc, dir) => {
            const { host: h, cwd } = host(loc);
            return listDir(h, cwd, dir);
        },
        'files.preview': (loc, rel) => {
            const { host: h, cwd } = host(loc);
            return previewFile(h, cwd, rel);
        },
        'files.pick': async (loc) => {
            const r = await dialog.showOpenDialog(win, { title: '添加附件', defaultPath: isRemoteLoc(loc) ? undefined : loc, properties: ['openFile', 'multiSelections'] });
            return r.canceled ? [] : attachmentsFromPaths(loc, r.filePaths);
        },
        'files.fromPaths': (loc, paths) => attachmentsFromPaths(loc, paths),
        'commands.list': loc => listCommands(loc),
        'automem.list': loc => {
            if (!loc)
                return null;
            // 云服务器上的项目：记忆也存在本机（按服务器 + 目录分开）
            const dir = memoryDir(loc);
            return { dir, index: loadMemoryIndex(dir), entries: listMemories(dir) };
        },
        'automem.read': (loc, file) => fs.readFileSync(path.join(memoryDir(loc), memFile(file)), 'utf8'),
        'automem.save': (loc, file, text) => {
            const dir = memoryDir(loc);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, memFile(file)), text);
        },
        'automem.remove': (loc, file) => removeMemory(memoryDir(loc), memFile(file)),
        'automem.heal': loc => (loc ? auditAndHealMemory(memoryDir(loc)) : null),
        'automem.progress': loc => (loc ? { file: path.join(memoryDir(loc), 'PROGRESS.md'), content: readProgressFile(memoryDir(loc)) } : null),
        'accel.status': () => nativeStackStatus(),
        'accel.bench': loc => runAccelBench(loc && !isRemoteLoc(loc) ? loc : undefined),
        'config.get': () => cfgView(),
        'config.modelInfo': (type, baseURL, model, integration, local) => {
            const family = modelFamily(baseURL, model);
            if (isManagedLocalIntegration(integration)) return { family, contextWindow: LOCAL_CONTEXT_ESTIMATE, vision: null, contextSource: 'unknown', visionSource: 'unknown' };
            return { family, contextWindow: defaultContextWindow(type === 'anthropic' ? 'anthropic' : 'openai', model, family, {type, baseURL, integration, local}), vision: defaultVision(family, model) };
        },
        'config.save': input => {
            if (saveConfigInput(input) === false) return reload();
            const v = reload();
            void modelRefresher();
            return v;
        },
        'models.refresh': async () => {
            await modelRefresher(true);
            return cfgView();
        },
        'config.test': p => testProfile(p),
        'models.list': p => modelsFor(p),
        'config.probe': p => probeProfile(p),
        'strata.detect': () => strataDetect(),
        'strata.status': () => strataStatus(),
        'strata.start': opts => startStrata(opts, ev => emit({ type: 'strata.launch', ...ev })),
        'strata.stop': () => stopStrata(ev => emit({ type: 'strata.launch', ...ev })),
        'basalt.detect': () => basaltDetect(),
        'basalt.status': opts => basaltStatus(opts),
        'basalt.start': opts => startBasalt(opts, ev => emit({ type: 'basalt.launch', ...ev })),
        'basalt.stop': () => stopBasalt(ev => emit({ type: 'basalt.launch', ...ev })),
        'websearch.test': q => testWebSearch(q),
        'mcp.test': (c, key) => testMcp(c, key),
        'mcp.add': (name, c, key) => {
            addMcpServer(name, c, key);
            reload();
        },
        'skills.preview': url => inspectSkillsFromGithub(url),
        'skills.install': async (url, commitSha) => {
            const r = await installSkillsFromGithub(url, undefined, { commitSha });
            manager.reloadSkills();
            return r;
        },
        'skills.backups': () => listSkillBackups(),
        'skills.restore': async (name, targetPath) => {
            const normalizePath = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
            const expectedPath = path.join(PATHS.home, 'skills', name);
            if (typeof targetPath !== 'string' || normalizePath(targetPath) !== normalizePath(expectedPath)) {
                throw new Error('Skill 恢复目标不匹配');
            }
            const r = await restorePreviousSkill(name);
            manager.reloadSkills();
            return r;
        },
        'skills.catalog': skillCatalog,
        'skills.archivePreview': movePreview,
        'skills.archived': () => skillArchive.list(),
        'skills.archive': (file, revision, loc, scope) => {
            if (movePreview(file, loc).scope !== scope)
                throw new Error('同名技能的状态已变化。请重新核对后再移出。');
            const id = skillArchive.put(file, revision);
            manager.reloadSkills();
            return id;
        },
        'skills.unarchive': (id, revision) => {
            skillArchive.restore(id, revision);
            manager.reloadSkills();
        },
        'skills.builtins': (loc, changes) => {
            // Re-read the config and resolve names against this project at
            // commit time. Do not rewrite model profiles or refresh providers.
            const raw = skillSettings();
            raw.disabledSkills = mergeSkillChanges(listSkills(loc), raw.disabledSkills ?? [], changes);
            writeJSON(PATHS.config, raw);
            return reload();
        },
        'ssh.save': input => {
            saveSshServer(input);
            return reload();
        },
        'ssh.remove': name => {
            removeSshServer(name);
            return reload();
        },
        'ssh.test': input => testSshServer(input),
        'ssh.browse': (name, dir) => browseRemote(manager.cfg, name, dir),
        'ssh.forget': name => {
            forgetFingerprint(name, manager.cfg);
            return cfgView();
        },
        'ssh.candidates': () => sshConfigCandidates(manager.cfg),
        'ssh.import': names => {
            importSshConfig(names);
            return reload();
        },
        'ssh.pickKey': async () => {
            const r = await dialog.showOpenDialog(win, { title: '选择私钥文件', defaultPath: path.join(os.homedir(), '.ssh'), properties: ['openFile', 'showHiddenFiles'] });
            return r.canceled ? null : r.filePaths[0] ?? null;
        },
        'tasks.list': () => scheduler.list(),
        'tasks.save': t => scheduler.save(t),
        'tasks.remove': id => scheduler.remove(id),
        'tasks.run': id => scheduler.run(id),
        'import.detect': () => detectImports(),
        'import.apply': ids => {
            const done = applyImports(ids);
            manager.reloadConfig();
            return done;
        },
        'mcp.status': async (loc, sessionKeys = false) => {
            const rows = await manager.mcpStatus(loc);
            return sessionKeys === true ? rows.map(row => ({ ...row, sessionKey: mcpServerKey(row.name) })) : rows;
        },
        'mcp.reconnect': () => manager.reconnectMcp(),
        'mcp.trust': loc => manager.trustProject(loc),
        'agents.list': loc => listAgents(loc),
        'agents.save': a => {
            const f = saveAgent(a);
            manager.reloadAgents();
            return f;
        },
        'agents.remove': file => {
            removeAgent(file);
            manager.reloadAgents();
        },
        'agents.generate': desc => generateAgent(desc),
        'workflows.list': loc => loadWorkflows(loc && !isRemoteLoc(loc) ? loc : null, true),
        'workflows.recommend': (loc, query, workspaceMode, isLocal, workDomain) => recommendWorkflows(query, cachedWorkflows(loc), { workspaceMode: workspaceMode || prefs.workspaceMode || 'work', workDomain: workDomain || prefs.workDomain || 'auto', isLocal: Boolean(isLocal), limit: 2 }),
        'workflows.discoverChecks': loc => discoverProjectChecks(loc),
        'workflows.save': (wf, intent, loc) => {
            const result = saveWorkflowEdit(wf, intent, loc && !isRemoteLoc(loc) ? loc : null);
            wfListCache.clear();
            return result;
        },
        'workflows.remove': (id, revision) => {
            removeWorkflowEdit(id, revision);
            wfListCache.clear();
            return true;
        },
        'workflows.generate': (desc, loc) => generateWorkflow(desc, listAgents(loc)),
        'workflows.runs': id => workflowRunSummaries(loadRuns(id)),
        'workflows.optimize': (id, loc) => {
            const wf = loadWorkflows(loc && !isRemoteLoc(loc) ? loc : null).find(w => w.id === id);
            if (!wf)
                throw new Error('工作流不存在（可能已被删除）');
            return optimizeWorkflow(wf, loadRuns(id), listAgents(loc));
        },
        'workflows.run': async (loc, id, inputs, mode, opts) => {
            const wf = loadWorkflows(loc && !isRemoteLoc(loc) ? loc : null).find(w => w.id === id);
            if (!wf)
                throw new Error('工作流不存在（可能已被删除）');
            // 运行对话框里选的服务/模型（不选 = 默认服务）
            const provider = typeof opts?.provider === 'string' && opts.provider.trim() ? opts.provider.trim() : undefined;
            const model = provider && typeof opts?.model === 'string' && opts.model.trim() ? opts.model.trim() : undefined;
            const sid = await manager.runWorkflow(loc, wf, inputs, mode, { provider, model,
                reportTemplateId: opts?.reportTemplateId, pauseBefore: opts?.pauseBefore,
                expectedDefinition: opts?.expectedDefinition, mcpPaused: opts?.mcpPaused === true, mcpExcluded: opts?.mcpExcluded });
            setPrefs(rememberProject(prefs, loc));
            return sid;
        },
        'workflows.stop': sid => manager.stopWorkflow(sid),
        'workflows.pauseAfterStep': (sid, expected, enabled) => manager.pauseAfterStep(sid, expected, enabled),
        'workflows.endCheckpoint': (sid, expected) => manager.endCheckpoint(sid, expected),
        'workflows.resume': (sid, opts) => manager.resumeWorkflow(sid, opts),
        'skills.list': loc => listSkills(loc),
        'skills.create': (name, desc) => {
            const f = createSkill(name, desc);
            manager.reloadSkills();
            return f;
        },
        'skills.draftFromSession': async (sid, name) => {
            const md = await manager.exportMarkdown(sid);
            return await generateSkillFromWork(name, md);
        },
        'harness.advise': (findings, trace, cwd) => harnessAdvice(findings, trace, cwd),
        'skills.writeDraft': (slug, description, body) => {
            const f = writeSkill(slug, description, body);
            manager.reloadSkills();
            return { file: f, slug };
        },
        'memory.get': loc => {
            const { host: h, cwd } = host(loc);
            return getMemory(h, cwd);
        },
        'memory.append': async (loc, text) => {
            const file = loc ? await appendMemory(host(loc).host, host(loc).cwd, text) : await appendMemory(null, '', text);
            manager.noteMemory(loc, text);
            return file;
        },
        'memory.save': (scope, loc, text) => {
            const { host: h, cwd } = host(loc);
            return saveMemory(scope, h, cwd, text);
        },
        'usage.stats': () => usageStats(),
        'diag.run': () => diagnostics({ app: VERSION, electron: process.versions.electron, node: process.versions.node }),
        'wsl.status': () => wslBackend.status(),
        'wsl.analyzeFile': (filePath, requestId) => wslBackend.analyzeFile(filePath, { requestId }),
        'wsl.cancel': requestId => wslBackend.cancel(requestId),
        'forensics.status': (extraDir) => ({
            tools: resolveDomainTools('forensics').tools,
            config: loadForensicsConfig(),
            chain: runChainCheck({ searchDirs: extraDir ? [extraDir] : [] }),
            mounts: forensicsMounts.status(),
        }),
        'tools.domainStatus': (domain) => ({
            ...resolveDomainTools(domain),
            config: loadForensicsConfig(),
        }),
        'tools.autoDetect': (domain) => {
            const detected = autoDetectAndSaveForensics();
            return {
                addedTools: detected.addedTools,
                addedDirs: detected.addedDirs,
                config: detected.config,
                ...resolveDomainTools(domain, detected.config),
            };
        },
        'tools.installPlan': (domain, refresh = false) => {
            if (refresh) clearToolPathCache();
            return buildInstallPlan(domain || 'all', manager.cfg);
        },
        'tools.chooseExisting': id => chooseExistingTool(dialog, win ?? undefined, id),
        'tools.installStart': async (opts = {}) => {
            const jobId = String(opts.jobId || `inst-${Date.now()}`);
            const ac = new AbortController();
            activeInstallJobs.set(jobId, ac);
            try {
                return await runInstallPlan({
                    jobId,
                    domain: opts.domain || 'all',
                    installRoot: opts.installRoot,
                    toolIds: Array.isArray(opts.toolIds) ? opts.toolIds : [],
                    reinstallIds: Array.isArray(opts.reinstallIds) ? opts.reinstallIds : [],
                    enableMcps: Array.isArray(opts.enableMcps) ? opts.enableMcps : [],
                    enableExternalMcps: Array.isArray(opts.enableExternalMcps) ? opts.enableExternalMcps : [],
                    enableSkills: Array.isArray(opts.enableSkills) ? opts.enableSkills : [],
                    signal: ac.signal,
                    onProgress: ev => emit({ type: 'install-progress', ...ev }),
                    applyConfigPatch: async (patch) => {
                        const cur = manager.cfg || {};
                        const input = {};
                        if (patch.builtinMcp)
                            input.builtinMcp = patch.builtinMcp;
                        if (patch.mcpServers && Object.keys(patch.mcpServers).length) {
                            // A settings window may have saved a server since the review opened.
                            if (Object.keys(patch.mcpServers).some(name => Object.hasOwn(cur.mcpServers ?? {}, name)))
                                throw new Error('同名 MCP 已配置，未覆盖。请刷新工具列表后重试。');
                            input.mcpServers = { ...(cur.mcpServers ?? {}), ...patch.mcpServers };
                        }
                        if (Array.isArray(patch.enableSkills) && patch.enableSkills.length) {
                            const enableSet = new Set(patch.enableSkills);
                            input.disabledSkills = (cur.disabledSkills ?? []).filter(s => !enableSet.has(s));
                        }
                        if (Object.keys(input).length) {
                            saveConfigInput(input);
                            reload();
                        }
                    },
                });
            }
            finally {
                activeInstallJobs.delete(jobId);
            }
        },
        'tools.installCancel': (jobId) => {
            const ac = activeInstallJobs.get(String(jobId || ''));
            if (!ac)
                return false;
            ac.abort();
            return true;
        },
        'update.status': async () => ({
            hostVersion: await readWindowsProductVersion(process.execPath),
            ...updates.status(),
            updateSource: prefs.updateSource || '',
            autoCheckUpdate: prefs.autoCheckUpdate !== false,
        }),
        'update.check': src => updates.check(src),
        'update.download': id => updates.download(id),
        'update.cancel': id => updates.cancel(id),
        'update.install': id => updates.install(id),
        'audit.status': async (limit = 40) => ({
            dir: auditLedgerDir(),
            verify: await verifyAuditLedgerAsync(),
            entries: readRecentAuditEntries({ limit: Math.min(200, Math.max(10, Number(limit) || 40)) }),
        }),
        'audit.verify': () => verifyAuditLedgerAsync(),
        'audit.query': (options) => queryAuditLedgerAsync(options),
        'audit.reviewExport': auditHandoff,
        'audit.openDirectory': () => shell.openPath(auditLedgerDir()),
        // Legacy renderer expects a path, not a receipt.
        'audit.exportCsv': async () => (await auditHandoff({ includeDetails: true }))?.path ?? null,
        'forensics.startupCheck': () => {
            const firstRun = !fs.existsSync(forensicsConfigFile());
            const tools = firstRun ? autoDetectAndSaveForensics().tools : resolveForensicsTools();
            const ready = tools.filter(t => t.found);
            const missing = tools.filter(t => !t.found);
            const coreMissing = missing.filter(t => t.tier === 'core').map(t => ({
                id: t.id, label: t.label, domain: t.domain, downloadUrl: t.downloadUrl, downloadLabel: t.downloadLabel,
            }));
            return {
                firstRun,
                readyCount: ready.length,
                totalCount: tools.length,
                missingCount: missing.length,
                coreMissing,
            };
        },
        'forensics.autoDetect': (extraDir) => {
            const detected = autoDetectAndSaveForensics();
            return {
                ...detected,
                tools: resolveDomainTools('forensics', detected.config).tools,
                chain: runChainCheck({ searchDirs: extraDir ? [extraDir] : [] }),
                mounts: forensicsMounts.status(),
            };
        },
        'forensics.saveTools': (patch) => {
            const next = saveForensicsConfig(patch || {});
            clearToolPathCache();
            return { config: next, tools: resolveForensicsTools(next) };
        },
        'forensics.pickFile': async (title, filters) => {
            const r = await dialog.showOpenDialog(win ?? undefined, {
                title: title || '选择文件',
                properties: ['openFile'],
                filters: Array.isArray(filters) && filters.length ? filters : undefined,
            });
            return r.canceled ? null : (r.filePaths[0] ?? null);
        },
        'forensics.pickDir': async (title) => {
            const r = await dialog.showOpenDialog(win ?? undefined, {
                title: title || '选择检材目录',
                properties: ['openDirectory', 'createDirectory'],
            });
            return r.canceled ? null : (r.filePaths[0] ?? null);
        },
        'forensics.chainCheck': (probe, extraDir) => runChainCheck({ searchDirs: extraDir ? [extraDir] : [], probe: probe || '' }),
        'forensics.buildIndex': (caseDir) => {
            const manifest = buildCaseIndex(caseDir);
            const cur = loadForensicsConfig();
            saveForensicsConfig({ indexDirs: [...cur.indexDirs, manifest.caseDir] });
            const cross = syncToCrossCase(manifest.dbPath);
            return { manifest, cross, indexes: findCaseIndexes([manifest.caseDir]) };
        },
        'forensics.searchIndex': (dbPath, query) => searchCaseIndex(dbPath, { query, limit: 20 }),
        'forensics.inspectImage': (imagePath) => forensicsMounts.inspectImage(imagePath),
        'forensics.mountImage': (opts) => forensicsMounts.mountImage(opts),
        'forensics.unmountImage': (id) => ({ ok: forensicsMounts.unmount(id), status: forensicsMounts.status() }),
        'forensics.cocStatus': (caseDir) => loadCocLedger(caseDir || ''),
        'forensics.cocAdd': (opts) => registerCocExhibit(opts || {}),
        'forensics.cocVerify': (caseDir) => verifyCocLedger(caseDir || ''),
        'mcp.securityAudit': () => auditMcpConfig(manager.cfg?.mcpServers || {}),
        'ir.mapD3fend': (query) => mapAttackToD3fend(query || ''),
        'ctf.openBrowserLogin': async (rawUrl) => {
            const target = normalizePlatformUrl(rawUrl).toString();
            if (ctfLoginWin && !ctfLoginWin.isDestroyed()) {
                ctfLoginWin.show();
                ctfLoginWin.focus();
                await ctfLoginWin.loadURL(target);
                return { ok: true, url: target };
            }
            ctfLoginWin = new BrowserWindow({
                width: 1120,
                height: 760,
                title: 'JANUS · CTF 平台登录（登录态自动与内置浏览器共享）',
                icon: iconPath,
                webPreferences: {
                    partition: 'persist:solo-browser',
                    contextIsolation: true,
                    nodeIntegration: false,
                    sandbox: true,
                },
            });
            ctfLoginWin.on('closed', () => { ctfLoginWin = null; });
            await ctfLoginWin.loadURL(target);
            return { ok: true, url: target };
        },
        'ctf.crawl': async (opts = {}) => {
            const target = normalizePlatformUrl(opts.url);
            const authMode = String(opts.authMode || 'credentials').toLowerCase();
            let cookies = opts.cookies;
            if (authMode === 'browser') {
                const ses = esession.fromPartition('persist:solo-browser');
                cookies = await ses.cookies.get({ url: target.origin });
            }
            const res = await crawlCtfPlatform({ ...opts, url: target.toString(), authMode, cookies }, { fetch: makeDesktopFetch() });
            const authId = crypto.randomBytes(8).toString('hex');
            if (res?.ok) {
                ctfCrawlAuthCache.set(authId, {
                    cookieHeader: res.cookieHeader || '',
                    authHeaders: res.authHeaders || {},
                    token: opts.token || '',
                    origin: res.origin || target.origin,
                    at: Date.now(),
                });
                if (ctfCrawlAuthCache.size > 16)
                    ctfCrawlAuthCache.delete(ctfCrawlAuthCache.keys().next().value);
            }
            return {
                ok: Boolean(res?.ok),
                platform: res?.platform || 'generic',
                origin: res?.origin || target.origin,
                authId: res?.ok ? authId : '',
                challenges: Array.isArray(res?.challenges) ? res.challenges : [],
                captchaRequired: Boolean(res?.captchaRequired),
                authFailed: Boolean(res?.authFailed),
                spaHint: Boolean(res?.spaHint),
                message: res?.message || '',
            };
        },
        'ctf.download': async (loc, challenges, authId) => {
            if (!loc || isRemoteLoc(loc) || !path.isAbsolute(loc))
                throw new Error('请先选择一个本机工作区目录再下载题目附件');
            const cached = authId ? ctfCrawlAuthCache.get(String(authId)) : null;
            return await downloadChallengeAttachments(challenges, loc, cached || {}, { fetch: makeDesktopFetch() });
        },
        'ctf.buildDispatch': (challenges, opts = {}) => ({
            prompt: buildChallengeDispatchPrompt(challenges, opts),
        }),
        'ctf.prepareAutonomous': (opts = {}) => {
            const target = normalizePlatformUrl(opts.url);
            let credFilePath = '';
            const hasSecret = Boolean(String(opts.username || '').trim() || String(opts.password || '') || String(opts.cookie || '').trim() || String(opts.token || '').trim());
            if (hasSecret && opts.authMode !== 'browser') {
                credFilePath = writeTempPlatformCredentials({
                    url: target.toString(),
                    platform: opts.platform || 'auto',
                    username: opts.username,
                    password: opts.password,
                    cookie: opts.cookie,
                    token: opts.token,
                });
            }
            const prompt = buildAutonomousPlatformPrompt({
                url: target.toString(),
                platform: opts.platform || 'auto',
                credFilePath,
                useBrowserSession: opts.authMode === 'browser',
                onlyUnsolved: opts.onlyUnsolved !== false,
                autoSubmit: Boolean(opts.autoSubmit),
                extraNote: String(opts.extraNote || '').trim(),
                midSession: Boolean(opts.midSession),
            });
            return { prompt, credFilePath };
        },
        'crs.status': (loc) => {
            const dir = loc && !isRemoteLoc(loc) && fs.existsSync(loc)
                ? loc
                : (prefs.lastProject && !isRemoteLoc(prefs.lastProject) && fs.existsSync(prefs.lastProject) ? prefs.lastProject : '');
            if (!dir) {
                return {
                    workspace: '',
                    counts: { total: 0, candidate: 0, triaged: 0, pov_verified: 0, false_positive: 0, patched: 0, regression_passed: 0 },
                    candidates: [],
                    updatedAt: null,
                };
            }
            return { workspace: dir, ...summarizeCrsLedger(dir) };
        },
        'crs.exportSarif': async (loc, useDialog = false) => {
            const dir = loc && !isRemoteLoc(loc) && fs.existsSync(loc)
                ? loc
                : (prefs.lastProject && !isRemoteLoc(prefs.lastProject) && fs.existsSync(prefs.lastProject) ? prefs.lastProject : '');
            if (!dir) throw new Error('请先打开一个本机项目目录后再导出 SARIF 报告');
            let outPath = '';
            if (useDialog) {
                const r = await dialog.showSaveDialog(win ?? undefined, {
                    title: '导出 OASIS SARIF 2.1.0 漏洞实证报告',
                    defaultPath: path.join(dir, 'crs-report.sarif'),
                    filters: [{ name: 'SARIF 2.1.0 JSON', extensions: ['sarif', 'json'] }],
                });
                if (r.canceled || !r.filePath) return null;
                outPath = r.filePath;
            }
            return exportCrsSarifFile(dir, outPath, { toolVersion: VERSION });
        },
        'harness.trajectoryAudit': (sid) => {
            const cfg = manager.cfg || {};
            let defaultWin = 128_000;
            try {
                const prof = resolveProfile(cfg, activeProviderName(cfg));
                defaultWin = prof?.contextWindow || defaultContextWindow(prof.type || 'openai', prof.model || '', prof.family, prof) || 128_000;
            } catch { }
            const targetId = sid || lastOpenedSession || listAll()[0]?.id || '';
            if (!targetId) {
                return {
                    empty: true,
                    id: '',
                    title: '暂无会话',
                    score: 100,
                    grade: 'A',
                    userTurns: 0,
                    activeTokensEst: 0,
                    contextWindow: defaultWin,
                    activeWindowPct: 0,
                    kvCache: { totalInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, hitRatePct: null },
                    tools: { totalCalls: 0, totalErrors: 0, errorRatePct: 0, retryLoops: 0, bloatedCount: 0, prunableTokensEst: 0, duplicateReads: [], unverifiedEdits: [], topTools: [] },
                    prescriptions: [{ level: 'ok', code: 'NO_SESSION', title: '尚无会话轨迹记录', action: '发起对话或任务后，此处将零开销诊断 KV 前缀缓存复用率、重复全量读文件与可一键裁剪的大体积工具输出。' }],
                };
            }
            const live = manager.live.get(targetId);
            if (live?.agent) {
                const a = live.agent;
                const foldRpt = typeof a.foldReport === 'function' ? a.foldReport() : null;
                const schedRpt = typeof a.schedulerReport === 'function' ? a.schedulerReport() : null;
                const flowRpt = typeof a.flowReport === 'function' ? a.flowReport() : null;
                const reflexRpt = typeof a.reflexionReport === 'function' ? a.reflexionReport() : null;
                const toolSurfRpt = typeof a.toolSurfaceReport === 'function' ? a.toolSurfaceReport() : null;
                const spanRpt = typeof a.spanReport === 'function' ? a.spanReport() : null;
                const budgetRpt = typeof a.budgetReport === 'function' ? a.budgetReport() : null;
                const memRpt = typeof a.memoryReport === 'function' ? a.memoryReport() : null;
                const branchRpt = typeof a.branchReport === 'function' ? a.branchReport() : null;
                const riskRpt = typeof a.riskReport === 'function' ? a.riskReport() : null;
                const salRpt = typeof a.salienceReport === 'function' ? a.salienceReport() : null;
                const specRpt = typeof a.specReport === 'function' ? a.specReport() : null;
                const teamSnap = a.team?.active ? a.team.snapshot() : null;
                return {
                    ...analyzeSessionTrajectory({
                        id: live.id,
                        title: live.data?.customTitle || live.data?.title || '当前活跃会话',
                        model: a.provider?.r?.model || live.data?.model || '',
                        messages: a.messages || [],
                        archived: a.archived || [],
                        usage: a.usage || {},
                        contextWindow: a.provider?.r?.contextWindow || defaultWin,
                        team: teamSnap,
                        toolScheduler: schedRpt,
                        outputFold: foldRpt,
                        flow: flowRpt,
                        reflexion: reflexRpt,
                        toolSurface: toolSurfRpt,
                        spans: spanRpt,
                        budget: budgetRpt,
                        episodicMemory: memRpt,
                        branchSearch: branchRpt,
                        actionRisk: riskRpt,
                        salience: salRpt,
                        specOracle: specRpt,
                    }),
                    cacheDiagnostics: typeof a.cacheReport === 'function' ? a.cacheReport() : null,
                    deadEnds: typeof a.deadEndReport === 'function' ? a.deadEndReport() : null,
                    races: typeof a.raceReport === 'function' ? a.raceReport() : null,
                    outputFold: foldRpt,
                    toolScheduler: schedRpt,
                    flow: flowRpt,
                    reflexion: reflexRpt,
                    toolSurface: toolSurfRpt,
                    spans: spanRpt,
                    budget: budgetRpt,
                    episodicMemory: memRpt,
                    branchSearch: branchRpt,
                    actionRisk: riskRpt,
                    salience: salRpt,
                    specOracle: specRpt,
                };
            }
            const disk = loadSession(targetId);
            if (!disk) {
                return analyzeSessionTrajectory({ id: targetId, title: '会话不存在', contextWindow: defaultWin });
            }
            return analyzeSessionTrajectory({
                id: disk.id,
                title: disk.customTitle || disk.title || '最近存盘会话',
                model: disk.model || '',
                messages: disk.messages || [],
                archived: disk.archived || [],
                usage: disk.usage || {},
                contextWindow: defaultWin,
            });
        },
        'harness.contextBudget': async (loc) => {
            const cfg = manager.cfg || {};
            let prof = null;
            try { prof = resolveProfile(cfg, activeProviderName(cfg)); } catch { }
            const winSize = prof?.contextWindow || (prof ? defaultContextWindow(prof.type || 'openai', prof.model || '', prof.family, prof) : 0) || 128_000;
            const builtinOn = BUILTIN_MCP.filter(b => cfg.builtinMcp?.[b.name]?.enabled ?? b.defaultOn).length;
            const skList = listSkills(loc || '');
            const disabledCount = skList.filter(s => !s.enabled).length;
            const liveTools = [];
            const mcpList = await manager.mcpStatus(loc || '').catch(() => []);
            for (const s of Array.isArray(mcpList) ? mcpList : []) {
                for (const tn of s.tools || []) {
                    liveTools.push({ name: `mcp__${s.name}__${tn}`, description: s.name });
                }
            }
            return analyzeContextBudget({
                contextWindow: winSize,
                systemPrompt: 3200 + (skList.length - disabledCount) * 45,
                toolDefs: liveTools,
                mcpServers: cfg.mcpServers || {},
                builtinMcpEnabledCount: builtinOn,
                disabledSkillsCount: disabledCount,
                totalSkillsCount: skList.length,
            });
        },
        'harness.skillDoctor': (loc = '') => {
            const cfg = manager.cfg || {};
            return auditSkills(scanSkillEntries(loc || '', cfg.disabledSkills ?? []));
        },
        // 2.13.0：Java / Spring / MyBatis 零编译白盒证据审计工作台 IPC（纯本地零额外 LLM 调用）
        'javaAudit.meta': () => ({ categories: JAVA_AUDIT_CATEGORIES, jdks: discoverJdks() }),
        'javaAudit.state': (loc = '') => {
            if (!loc) return { state: null, categories: JAVA_AUDIT_CATEGORIES };
            const state = loadJavaAuditState(loc);
            if (!state) return { state: null, categories: JAVA_AUDIT_CATEGORIES };
            const { methods: _omit, fileHashes: _hashes, ...lean } = state;
            return { state: lean, mergedFindings: mergeRootCauseFindings(state.hypotheses || []), categories: JAVA_AUDIT_CATEGORIES };
        },
        'javaAudit.scan': ({ loc = '', skills = [], incremental = true } = {}) => {
            const state = scanAndSaveJavaAudit(loc, { skills, incremental: incremental !== false });
            const { methods: _omit, fileHashes: _hashes, ...lean } = state;
            return { state: lean, mergedFindings: mergeRootCauseFindings(state.hypotheses || []), categories: JAVA_AUDIT_CATEGORIES };
        },
        'javaAudit.trace': ({ loc = '', target = '', depth = 3, limit = 40 } = {}) => {
            const state = loadJavaAuditState(loc);
            if (!state) throw new Error('请先对该目录执行零编译索引');
            return queryJavaCallTrace(state, target, { depth: Number(depth) || 3, limit: Number(limit) || 40 });
        },
        'javaAudit.verifyAnchor': ({ loc = '', file = '', startLine = 1, endLine, quote = '', sha256 = '' } = {}) => (
            verifyEvidenceAnchor(loc, { file, startLine: Number(startLine), endLine: endLine !== undefined ? Number(endLine) : Number(startLine), quote, sha256 })
        ),
        'javaAudit.recordHypothesis': ({ loc = '', input = {}, strict = true } = {}) => {
            const hyp = recordJavaHypothesis(loc, input, { strict: strict !== false });
            const state = loadJavaAuditState(loc);
            return { hypothesis: hyp, mergedFindings: mergeRootCauseFindings(state?.hypotheses || []) };
        },
        'javaAudit.resolveGap': ({ loc = '', hypId = '', gapId = '', status = 'resolved', reason = '', by = 'reviewer' } = {}) => {
            const hyp = resolveJavaGap(loc, hypId, gapId, { status, reason, by });
            const state = loadJavaAuditState(loc);
            return { hypothesis: hyp, mergedFindings: mergeRootCauseFindings(state?.hypotheses || []) };
        },
        'javaAudit.setVerdict': ({ loc = '', hypId = '', verdict = '', reason = '', by = 'reviewer' } = {}) => {
            const hyp = setJavaHypothesisVerdict(loc, hypId, verdict, { reason, by });
            const state = loadJavaAuditState(loc);
            return { hypothesis: hyp, mergedFindings: mergeRootCauseFindings(state?.hypotheses || []) };
        },
        'javaAudit.recordChallenge': ({ loc = '', hypId = '', payload = {} } = {}) => {
            const hyp = recordBlindChallenge(loc, hypId, payload);
            const state = loadJavaAuditState(loc);
            return { hypothesis: hyp, mergedFindings: mergeRootCauseFindings(state?.hypotheses || []) };
        },
        'javaAudit.unitPrompt': ({ loc = '', unitId = '' } = {}) => {
            const state = loadJavaAuditState(loc);
            const unit = state?.units?.find(u => u.id === unitId);
            if (!unit) throw new Error(`未找到审计单元：${unitId}`);
            return { prompt: buildUnitAuditPrompt(unit) };
        },
        'javaAudit.challengePrompt': ({ loc = '', hypId = '' } = {}) => {
            const state = loadJavaAuditState(loc);
            const hyp = state?.hypotheses?.find(x => x.id === hypId);
            if (!hyp) throw new Error(`未找到假设：${hypId}`);
            return { prompt: buildBlindChallengePrompt(hyp) };
        },
        'javaAudit.exportReport': ({ loc = '', format = 'html', writeToDisk = true } = {}) => {
            const state = loadJavaAuditState(loc);
            if (!state) throw new Error('无审计状态可导出，请先执行零编译索引');
            return exportJavaAuditReport(state, format, { writeToDisk: Boolean(writeToDisk) });
        },
        'javaAudit.discoverJdks': () => ({ jdks: discoverJdks() }),
        'javaAudit.reset': (loc = '') => ({ reset: resetJavaAuditState(loc) }),
        // 2.34.0：本机融合环境驾驶舱（Windows 工具链 × WSL2 联合工具 × 逆向/调试 MCP 本机回环一键桥接）
        'envCockpit.snapshot': async ({ refreshWsl = false } = {}) => collectEnvCockpitSnapshot({
            cfg: manager.cfg || {},
            refreshWsl: Boolean(refreshWsl),
        }),
        'envCockpit.convertPath': ({ input = '', distro = 'Ubuntu-24.04' } = {}) => convertWindowsWslPath(input, distro),
        'envCockpit.wireMcp': ({ name = '', config = null } = {}) => {
            const safeCfg = validateLocalBridgeConfig(String(name).trim(), config);
            addMcpServer(String(name).trim(), safeCfg);
            reload();
            return { ok: true, name: String(name).trim(), config: safeCfg };
        },
        // 2.36.0：Muteki handoff 生成/校验与本机能力融合快照刷新（纯本地无凭据）
        'envCockpit.mutekiHandoff': (input = {}) => {
            const manifest = buildMutekiHandoff(input && typeof input === 'object' ? input : {});
            const validation = validateMutekiHandoff(manifest);
            return { manifest, validation };
        },
        'envCockpit.validateHandoff': ({ manifest = '' } = {}) => validateMutekiHandoff(manifest),
        'envCockpit.refreshCapabilities': async () => {
            const snapshot = await refreshCapabilitySnapshot({ force: false });
            return {
                cached: true,
                cachedAt: new Date(snapshot.at).toISOString(),
                version: snapshot.version,
                domains: snapshot.windows?.counts ?? {},
                summary: capabilitySummary(snapshot),
            };
        },
        // 2.37.0：JANUS 专属 CTF 攻防专家人格预览与状态
        'ctfPersona.preview': ({ isLocal = false } = {}) => ({
            version: CTF_PERSONA_VERSION,
            enabled: manager.cfg?.ctfPersona !== false,
            prompt: buildCtfPersonaPrompt({ isLocal: Boolean(isLocal), platform: process.platform }).trim(),
        }),
        'bg.list': () => listBackground(),
        'bg.stop': id => void stopBackground(id),
        'bg.log': id => backgroundLog(id),
        // 2.6.73：Sapper 离线攻防知识库与零 Token 盲点审计（只读 IPC）
        'sapper.kbTags': () => {
            const tags = listKbTags();
            const total = listKbEntries().length;
            return { total, tags };
        },
        'sapper.kbSearch': ({ query = '', tag = '', limit = 40, includeRetracted = false } = {}) => {
            const q = String(query ?? '').trim();
            const t = String(tag ?? '').trim();
            const inc = Boolean(includeRetracted);
            const items = q
                ? searchKb(q, { tag: t, includeRetracted: inc, limit: Math.max(1, Math.min(60, Number(limit) || 40)) })
                : listKbEntries({ tag: t, includeRetracted: inc }).slice(0, Math.max(1, Math.min(80, Number(limit) || 60)));
            return { items, total: listKbEntries({ includeRetracted: inc }).length };
        },
        'sapper.kbGet': (id) => getKbEntry(id),
        'sapper.kbAdd': (payload = {}) => {
            const p = payload && typeof payload === 'object' ? payload : {};
            return addKbEntry({
                title: p.title,
                description: p.description || '',
                detail: p.detail || '',
                commands: Array.isArray(p.commands) ? p.commands : [],
                tags: Array.isArray(p.tags) ? p.tags : [],
                source: p.source || 'desktop-ui',
                preconditions: Array.isArray(p.preconditions) ? p.preconditions : [],
                provenance: p.verified ? { sourceTask: p.source || 'desktop-ui', verified: true } : { sourceTask: p.source || 'desktop-ui', verified: false },
            });
        },
        'sapper.kbFeedback': (payload = {}) => {
            const p = payload && typeof payload === 'object' ? payload : {};
            return recordKbFeedback(p.id, {
                outcome: p.outcome || '',
                note: p.note || '',
                task: p.task || '',
                retract: Boolean(p.retract),
                retractReason: p.retractReason || '',
            });
        },
        'sapper.reasoning': async ({ sessionId = '', cwd = '' } = {}) => {
            let effectiveCwd = String(cwd || '').trim();
            let remote = false;
            let sessionTitle = '';
            if (sessionId) {
                const snap = await manager.writeupSnapshot(sessionId).catch(() => null);
                if (snap) {
                    sessionTitle = snap.title || '';
                    remote = Boolean(snap.remote);
                    if (!effectiveCwd && snap.cwd) effectiveCwd = snap.cwd;
                }
            }
            const canRead = Boolean(effectiveCwd && !remote && !isRemoteLoc(effectiveCwd) && fs.existsSync(effectiveCwd));
            if (!canRead) {
                return {
                    exists: false,
                    sessionTitle,
                    cwd: '',
                    factCount: 0,
                    intentCount: 0,
                    capabilities: [],
                    findings: [],
                    revisedFacts: [],
                    contradictions: [],
                    schedule: { heuristicOnly: true, caveat: '调度评分仅用于排队启发式与视角配额均衡，不代表漏洞存在概率，也不构成新的有效业务证据。', rankedCount: 0, blockedCount: 0, ranked: [], blocked: [], spentByPerspective: { explore: 0, bizlogic: 0, counter: 0 } },
                    coverage: { perspectiveCounts: { explore: 0, bizlogic: 0, counter: 0 }, uncoveredPerspectives: ['explore', 'bizlogic', 'counter'], principals: [], topicCount: 0, activeCapCount: 0, revokedCapCount: 0, findingStats: { total: 0, verified: 0, pending: 0, notReproduced: 0, invalidated: 0 }, byTopic: [] },
                };
            }
            return { sessionTitle, cwd: effectiveCwd, ...getReasoningOverview(effectiveCwd) };
        },
        'sapper.blindspot': async ({ sessionId = '', cwd = '' } = {}) => {
            let noteItems = [];
            let effectiveCwd = String(cwd || '').trim();
            let sessionTitle = '';
            let remote = false;
            if (sessionId) {
                const snap = await manager.writeupSnapshot(sessionId).catch(() => null);
                if (snap) {
                    sessionTitle = snap.title || '';
                    remote = Boolean(snap.remote);
                    if (!effectiveCwd && snap.cwd) effectiveCwd = snap.cwd;
                    noteItems = Array.isArray(snap.notes)
                        ? snap.notes
                        : (Array.isArray(snap.notes?.items) ? snap.notes.items : []);
                }
            }
            const notesAudit = auditNotesBlindspots({ items: noteItems });
            let graphAudit = { exists: false, store: '', factCount: 0, intentCount: 0, blindspotCount: 0, blindspots: [], transferableIntel: [] };
            let handover = '';
            const canReadLocalGraph = Boolean(effectiveCwd && !remote && !isRemoteLoc(effectiveCwd) && fs.existsSync(effectiveCwd));
            if (canReadLocalGraph) {
                try {
                    graphAudit = auditGraph(effectiveCwd);
                    if (graphAudit.exists) {
                        handover = renderCommanderHandover(effectiveCwd);
                    }
                }
                catch { }
            }
            if (!handover) {
                const statusLabel = { solved: 'SOLVED', flag_open: 'FLAG_OPEN', active: 'ACTIVE', stalled: 'STALLED', noted: 'NOTED' };
                const lines = [
                    `# Sapper Handover (${sessionTitle || '当前会话'})`,
                    `UPDATED: ${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')} | NOTES: ${noteItems.length} | TOPICS: ${notesAudit.summary.topicCount} (SOLVED: ${notesAudit.summary.solvedCount})`,
                    '',
                    '## Allocation',
                    '| topic | status | facts | open | ruled_out | flags |',
                    '| --- | --- | --- | --- | --- | --- |',
                    ...(notesAudit.topics.length
                        ? notesAudit.topics.map(t => `| ${String(t.topic).replace(/\|/g, '/')} | ${statusLabel[t.status] || t.status} | ${t.factCount} | ${t.openCount} | ${t.ruledOutCount} | ${t.flagCount} |`)
                        : ['| (暂无笔记条目) | - | 0 | 0 | 0 | 0 |']),
                ];
                if (notesAudit.transferableIntel.length) {
                    lines.push('', '## Transferable Intel', ...notesAudit.transferableIntel.map(i => `- [${i.kind}] 《${i.topic}》 ${i.text}`));
                }
                if (notesAudit.findings.length) {
                    lines.push('', '## Blindspots', ...notesAudit.findings.map(f => `- [${f.severity.toUpperCase()}] ${f.title}: ${f.detail}`));
                }
                handover = lines.join('\n');
            }
            return {
                sessionTitle,
                cwd: canReadLocalGraph ? effectiveCwd : '',
                noteCount: noteItems.length,
                notesAudit,
                graphAudit,
                handover,
            };
        },
        'term.run': (loc, command) => {
            const { host: h, cwd } = host(loc);
            return runTerminal(terminalHost(h, prefs.terminalShell), cwd, command, emit);
        },
        'term.kill': tid => killTerminal(tid),
        'shell.open': async target => {
            const { host: remoteHost, cwd } = parseLoc(String(target ?? ''));
            if (remoteHost)
                throw new Error('远程 SSH 目录无法在本地文件资源管理器中打开');
            const clean = cwd || String(target ?? '');
            if (!clean || !fs.existsSync(clean))
                throw new Error(`路径不存在：${clean || '(空)'}`);
            const err = await shell.openPath(clean);
            if (err)
                throw new Error(err);
            return true;
        },
        'shell.terminal': loc => openExternalTerminal(loc),
        'file.saveCodeSnippet': async ({ code = '', lang = '', cwd = '' } = {}) => {
            const text = typeof code === 'string' ? code : String(code ?? '');
            const cleanLang = String(lang || '').trim().toLowerCase();
            const defaultName = CODE_LANG_FILENAME[cleanLang] || 'snippet.txt';
            const baseDir = (cwd && !isRemoteLoc(cwd) && fs.existsSync(cwd)) ? cwd : app.getPath('downloads');
            const ext = path.extname(defaultName).replace(/^\./, '');
            const filters = ext
                ? [{ name: `${cleanLang ? cleanLang.toUpperCase() + ' ' : ''}代码文件 (*.${ext})`, extensions: [ext] }, { name: '全部文件', extensions: ['*'] }]
                : [{ name: '全部文件', extensions: ['*'] }];
            const r = await dialog.showSaveDialog(win ?? undefined, {
                title: '保存代码块到文件',
                defaultPath: path.join(baseDir, defaultName),
                filters,
            });
            if (r.canceled || !r.filePath) return null;
            fs.writeFileSync(r.filePath, Buffer.from(text, 'utf8'));
            return { path: r.filePath, dir: path.dirname(r.filePath) };
        },
        'shell.reveal': target => shell.showItemInFolder(target),
        'shell.external': url => {
            if (/^https?:\/\//.test(url))
                void shell.openExternal(url);
        },
        'shell.editor': (loc, editorId) => openEditor(loc, editorId),
        'shell.editors': () => availableEditors(),
        'shell.desktopShortcut': () => {
            if (process.platform !== 'win32')
                throw new Error('只有 Windows 支持');
            const lnk = path.join(app.getPath('desktop'), 'JANUS.lnk');
            shell.writeShortcutLink(lnk, { target: process.execPath, appUserModelId: 'com.solo.agent', icon: iconPath, iconIndex: 0 });
            return lnk;
        },
        'browser.clearData': async () => {
            await esession.fromPartition('persist:solo-browser').clearStorageData();
        },
        ...sentinelApi,
        'win.find': (text, forward, next, requestId) => pageFind?.find(text, forward, next, requestId),
        'win.stopFind': () => pageFind?.stop(),
        'win.zoom': delta => {
            const wc = win.webContents;
            const level = delta === 0 ? 0 : Math.max(-3, Math.min(4, wc.getZoomLevel() + delta));
            wc.setZoomLevel(level);
            return level;
        },
    };
    ipcMain.handle('solo', async (_e, method, ...args) => {
        const localCheck = method === 'config.localCheck' || method === 'config.localCheck.cancel' || method === 'config.localToolProbe';
        const sentinelCall = typeof method === 'string' && method.startsWith('sentinel.');
        const updatePrefs = method === 'prefs.set' && ['updateSource', 'autoCheckUpdate'].some(k => Object.hasOwn(args[0] ?? {}, k));
        if (String(method).startsWith('skills.') || method === 'session.markPreview' || method === 'session.visible' || method === 'session.remove' || method === 'app.bootstrap' || method === 'app.restart' || updatePrefs || String(method).startsWith('update.') || String(method).startsWith('drafts.') || String(method).startsWith('forms.') || method === 'textChat.open' || localCheck || sentinelCall || (typeof method === 'string' && method.startsWith('audit.'))) {
            let localDocument = false;
            try { const u = new URL(_e.senderFrame?.url); localDocument = u.protocol === 'app:' && u.host === 'solo' && u.pathname === '/index.html'; } catch { }
            if (_e.sender !== win?.webContents || _e.senderFrame !== _e.sender.mainFrame || !localDocument)
                throw new Error('此操作只接受当前主窗口请求。');
            if (method === 'textChat.open') return (await import('./text-chat-window.js')).openTextChat(() => cfgView().profiles, args[0]);
            if (method === 'config.localToolProbe') return runLocalToolProbe(args[0] || {});
            if (localCheck) return method === 'config.localCheck'
                ? checkLocalProfile(_e.sender, args[0], args[1])
                : cancelLocalProfileCheck(_e.sender, args[0]);
        }
        const fn = api[method];
        if (!fn)
            throw new Error(`未知方法 ${String(method)}`);
        try {
            return await fn(...args);
        }
        catch (e) {
            log(method, e);
            throw new Error(e?.message ?? String(e));
        }
    });
    ensureStartMenuShortcut();
    syncTray();
    createWindow();
    // 窗口出来以后再在空闲时建搜索索引
    setTimeout(() => manager.warmSearchIndex(), 5000).unref();
    // 0.19.0：后台拉取每个服务的 Key 能用的模型，列表变了就通知界面刷新模型菜单
    const refreshModels = (force = false) => refreshModelCache(manager.cfg, { force }).then(ch => {
        if (ch)
            emit({ type: 'config' });
        return ch;
    }).catch(e => log('models.refresh', e));
    setTimeout(() => void refreshModels(), 3000).unref();
    setInterval(() => void refreshModels(), 6 * 3600_000).unref();
    setInterval(checkForUpdate, 10 * 60_000).unref();
    // 0.93：若配置了在线更新源且启用自动检查，启动 8 秒后静默检查一次远端新版本
    const checkRemoteAuto = () => {
        if (!prefs.updateSource || prefs.autoCheckUpdate === false)
            return;
        void updates.check(undefined, true).catch(e => log('update.autoCheck', e));
    };
    setTimeout(checkRemoteAuto, 8_000).unref();
    setInterval(checkRemoteAuto, 6 * 3600_000).unref();
    // 0.85：~/.solo/tmp 自动清理（启动后 20 秒一次，之后每 12 小时）
    const sweep = () => {
        try {
            const r = sweepTmp();
            if (r.removed)
                log('tmp.sweep', `removed ${r.removed} files, ${Math.round(r.bytes / 1048576)} MB`);
        }
        catch (e) {
            log('tmp.sweep', e);
        }
        // 0.99.16：快照仓库（~/.solo/snapshots）也在这里清：残缺的、30 天没用的、被打断留下的 tmp_pack、超过 1 GB 的（下次重建）
        try {
            const s = cleanupSnapshots();
            if (s.removed.length || s.freed || s.failed.length)
                log('snapshots.sweep', `removed ${s.removed.length} repo(s), freed ${Math.round(s.freed / 1048576)} MB${s.failed.length ? `, could not remove: ${s.failed.join(', ')}` : ''}`);
        }
        catch (e) {
            log('snapshots.sweep', e);
        }
    };
    setTimeout(sweep, 20_000).unref();
    setInterval(sweep, 12 * 3600_000).unref();
    modelRefresher = refreshModels;
    app.on('second-instance', () => showWindow());
    app.on('activate', () => showWindow());
    app.on('before-quit', event => {
        quitting = true;
        if (quitReady) return;
        event.preventDefault();
        // Exit/restart must let beforeunload veto *before* services are torn down.
        // The closed callback resumes quitting only after the window really closed.
        if (win && !win.isDestroyed()) {
            win.close();
            return;
        }
        quitDrain ??= (async () => {
            cancelLocalProfileChecks();
            void sentinelApi['sentinel.mitm.stop']().catch(error => log('sentinel.mitm.stop', error));
            if (deceptionProxy) void deceptionProxy.stop().catch(error => log('defense.deception.stop', error));
            if (basaltSnapshot().ownedPid) void stopBasalt().catch(error => log('basalt.stop', error));
            let quitTimer;
            await Promise.race([
                manager?.closeAll(),
                new Promise(r => { quitTimer = setTimeout(r, 5000); quitTimer.unref?.(); }),
            ]).finally(() => clearTimeout(quitTimer));
            scheduler?.stop();
            killAllTerminals();
            forensicsMounts.unmountAll();
            closeAllSsh();
            if (relaunchAfterClose) app.relaunch({ args: process.argv.slice(1).filter(a => a !== '--hidden') });
            quitReady = true;
            app.quit();
        })().catch(error => { quitDrain = undefined; quitting = false; log('quit.cleanup', error); showWindow(); });
    });
}
app.on('window-all-closed', () => {
    if (prefs.tray && !quitting)
        return;
    app.quit();
});
