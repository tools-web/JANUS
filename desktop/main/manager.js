// 会话管理：每条会话一个 Agent，可以同时运行多条；把 agent 的活动转成界面事件。
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { checkedExclusions, mcpClientsFor, mcpSelection } from './mcp-selection.js';
import { chatInstant, INSTANT_BUSY } from './freefall-instant.js';
import { addUsage, computerFeedbackFields, estimateCost, isUserTurn } from '../../src/agent.js';
import { createRuntime } from '../../src/runtime.js';
import { contextWindowStatus } from '../../src/context-window-status.js';
import { PATHS, activeProviderName, fastModelSpec, isTrusted, loadConfig, needsSetup, parseModelSpec, readJSON, resolveProfile, setTrusted, } from '../../src/config.js';
import { draftHasSecrets, enhancePrompt, recentContext } from '../../src/prompt-enhance.js';
import { createProvider } from '../../src/providers/index.js';
import { assertImageCapability } from '../../src/image-policy.js';
import { serviceTierInfo, validateServiceTier } from '../../src/service-tier.js';
import { BUILTIN_MCP, builtinMcpConfigs, connectMcp, isBuiltinMcp } from '../../src/mcp.js';
import { expandMentions } from '../../src/mentions.js';
import { loadSession, loadSessionForPeek, newSessionId, saveSession, saveSessionAsync, takeSession, titleOf, titleText } from '../../src/session.js';
import { liveActivity } from '../renderer/src/inbox-model.js';
import { turnPreview } from './turn-preview.js';
import { learnSkill } from '../../src/skilllearn.js';
import { loadWorkflows, newRun, prepareWorkflowResume, recordRun, runWorkflow } from '../../src/workflow.js';
import { canPauseAfterStep, supportsCheckpoints, workflowTarget } from '../renderer/src/workflow-target.js';
import { isLocalRuntime } from '../../src/local-provider.js';
import { buildWorkflowHandoff, workflowExecution } from '../../src/workflow-journal.js';
import { cleanOutput, createStreamDecoder, decodeOutput } from '../../src/shell.js';
import { decodeText, restoreReadStateFromMessages } from '../../src/tools/files.js';
import { truncateMiddle } from '../../src/tools/fsutil.js';
import { longRunningKind } from '../../src/tools/bash.js';
import { stopBackground } from '../../src/host.js';
import { newGoal } from '../../src/goal.js';
import { createFGS, validateFGS, applyFGSEvent, fgsView, normalizeOrchestration } from '../../src/fgs.js';
import { runFGS, discussIntentWithReviewer } from '../../src/fgs-runner.js';
import { getScenarioPreset, resolvePlannerPromptSnapshot } from '../../src/fgs-templates.js';
import { evaluateIntentHeuristics } from '../../src/fgs-guard.js';
import { campaignSummary, competitionActive } from '../../src/competition.js';
import { knownResultTopics, knownResultOwners } from '../renderer/src/result-rows.js';
import { loadCompetition, saveCompetition } from '../../src/competition-store.js';
import { hostFor, parseLoc, toLoc } from './hosts.js';
import { NOTE, buildItems, diffView, previewOutput, slimItems, trimInput, userParts } from './transcript.js';
import { branchOf } from './git.js';
import { attachmentBlocks } from './attachment-input.js';
import { wslBackend } from './wsl.js';
import { makeWslAnalyzeTool } from '../../src/tools/wsl.js';
import { ASK_NO_ANSWER } from '../../src/tools/agent.js';
import { OcrReviewService } from '../../src/ocr-review.js';
import { TEAM_PRESETS, deleteTeamTemplate, listTeamTemplates, saveTeamTemplate } from '../../src/agent-team.js';
import { analyzeTrajectory, diagnoseDeepSeekCache, estimateDeepSeekCacheSavings, isDeepSeekProfile, synthesizeTrajectoryFromMessages } from '../../src/deepseek-harness.js';
import { deleteCheckpoints, loadCheckpoints, saveCheckpoints } from './store.js';
import { clearCandidates, continuationMessage, evictOldToolImages, slimArchivedToolResults, extractHandoffContext, extractPinnedConstraints, lastTodos, summaryOf, userWords } from '../../src/context.js';
import { notesFromMessages, renderNotes } from '../../src/notes.js';
import { renderTrace } from '../../src/trace.js';
import { CaseStore } from '../../src/case.js';
import { bindInferredDomain, carryInferredDomain, inferredDomainLock, isCtfSession } from '../../src/tool-domains.js';
import { catastrophicDangerReason } from '../../src/permissions.js';
import { collectTurnDeliverables, formatDeliverablesSummary } from '../../src/deliverables.js';
import { formatSubagentChatMarkdown } from '../../src/subagent-chat.js';
let seq = 0;
/** 内存里最多保留的空闲会话数 */
const MAX_IDLE_LIVE = 8;
/**
 * 内部实现说明
 * 以前只看 lastError——回复被截断 / 内容过滤 / 输出上限 / 原地打转被叫停 / 步数或预算到顶 / 声明做不下去，
 * 这些都不设 lastError，于是当成功、带着半截结果进下一步。你手动停止另算（interrupted）。
 */
export function workflowStepError(lastError, outcome, interrupted) {
    if (lastError)
        return lastError;
    if (interrupted || !outcome || (outcome.status !== 'error' && outcome.status !== 'halt'))
        return undefined;
    return outcome.reason || (outcome.status === 'error' ? '这一步出错了' : '这一步没有正常收尾（回复被截断、被循环保护叫停，或到了步数 / 预算上限），结果可能不完整');
}
/** 0.99.20：没有用户新消息时，后台任务结束触发的自动续轮最多连着几轮 */
export const MAX_AUTO_TURNS = 20;
const uid = (p) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;
/** 刚压缩完的摘要正文（0.99.32：用 summaryOf —— 摘要里引用了 </summary> 时以前只显示到引用处） */
const summaryText = (a) => (a.messages[0] ? summaryOf(a.messages[0]) : undefined) ?? '';
// Paid selection is scoped to the exact resolved service, model and account.
function paidTierScope(provider, r) {
    return { provider, model: r.model, baseURL: r.baseURL, type: r.type,
        apiKeyHash: createHash('sha256').update(JSON.stringify([r.apiKey ?? '', r.authToken ?? '', Object.entries(r.headers ?? {}).sort(([a], [b]) => a.localeCompare(b))])).digest('hex') };
}
function samePaidTierScope(scope, provider, r) {
    const current = paidTierScope(provider, r);
    return Boolean(scope) && Object.keys(current).every(key => scope[key] === current[key]);
}
function restoreTierSelection(source, provider, r) {
    const tier = validateServiceTier(source.serviceTier);
    if (tier !== 'priority')
        return { serviceTier: 'default', serviceTierScope: undefined, serviceTierNotice: source.serviceTierNotice };
    if (!samePaidTierScope(source.serviceTierScope, provider, r) || !serviceTierInfo(r).fastSupported)
        return { serviceTier: 'default', serviceTierScope: undefined, serviceTierNotice: '服务、模型或账户配置已变化，或旧会话缺少 Fast 授权范围；已回到 Standard，需要重新确认费用后启用 Fast。' };
    return { serviceTier: 'priority', serviceTierScope: { ...source.serviceTierScope }, serviceTierNotice: undefined };
}
function checkInput(controller) {
    if (controller.signal.aborted)
        throw new DOMException('输入准备已取消', 'AbortError');
}
const IMG_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
/**
 * 将粘贴/内存图片附件同步落盘到 ~/.solo/tmp/img-...（由 janitor 7 天自动清理），
 * 让文本模型、视觉降级场景或 OcrRead/Python 脚本始终有确切的本机文件路径可用，避免盲目全盘 find。
 */
export function saveInlineImage(att, dir = PATHS.tmp) {
    try {
        if (!att?.image?.data)
            return null;
        fs.mkdirSync(dir, { recursive: true });
        const rawName = path.basename(String(att.name || 'image')).replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(0, 60) || 'image';
        const ext = path.extname(rawName) || IMG_EXT[String(att.image.media_type || '').toLowerCase()] || '.png';
        const stem = path.extname(rawName) ? rawName.slice(0, -path.extname(rawName).length) : rawName;
        const file = path.join(dir, `img-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}-${stem}${ext}`);
        fs.writeFileSync(file, Buffer.from(att.image.data, 'base64'));
        return file;
    }
    catch {
        return null;
    }
}
function instantComputer(l, command) {
    if (!l.interactive || l.host?.kind !== 'local' || l.data.fgs)
        throw new Error('请在本机的普通主会话中使用电脑口令。');
    const tool = l.agent.findTool('Computer');
    if (!tool?.instant) throw new Error('请先在本机开启电脑操作，再确认目标窗口。');
    const input = tool.instant(command.text);
    if (!input) throw new Error(command.repeat
        ? '没有可继续的滚动操作。请重新确认窗口，并在滚动后 15 秒内发送续滚口令。'
        : '尚未确认目标窗口或目标已过期。请先让 JANUS 核对目标窗口，再发送口令。');
    return { tool, input, feedback: id => l.byId.get(id)?.display };
}
// Rewinding a chat cannot undo input already delivered to another program.
const desktopObservations = new Set(['list_windows', 'list_displays', 'ui_tree', 'read_window', 'screenshot', 'read_screen',
    'cursor_position', 'clipboard_get', 'wait', 'wait_for']);
function interruptedDesktopInput(turn) {
    if (!turn.some(m => m.kind === 'interrupt')) return false;
    return turn.some(m => m.role === 'assistant' && m.content.some(b => {
        if (b.type !== 'tool_use' || b.name !== 'Computer') return false;
        const steps = b.input?.action === 'sequence' && Array.isArray(b.input.steps) ? b.input.steps : [b.input];
        return steps.some(step => !desktopObservations.has(step?.action));
    }));
}
function reserveInput(l) {
    if (l.inputController)
        throw new Error('正在准备另一条输入，请等待完成或先停止');
    const controller = new AbortController();
    l.inputController = controller;
    l.attachmentAborts.add(controller);
    return controller;
}
function releaseInput(l, controller) {
    l.attachmentAborts.delete(controller);
    if (l.inputController === controller)
        l.inputController = undefined;
}
// The exploration context is bounded as a whole, never silently dropping an attachment.
function checkExplorationBlocks(blocks) {
    if (!Array.isArray(blocks) || blocks.length > 256)
        throw new Error('探索上下文最多 256 个内容块，请减少附件或新建探索');
    let chars = 0, images = 0, bytes = 0;
    for (const b of blocks) {
        if (b?.type === 'text' && typeof b.text === 'string') {
            chars += b.text.length;
            if (/^\[无法读取附件：|^\[.*is too large to attach/m.test(b.text))
                throw new Error(`附件未完整导入，请修复后重新发送：${b.text.slice(0, 500)}`);
        }
        else if (b?.type === 'image' && b.source?.type === 'base64' && typeof b.source.data === 'string'
            && /^image\/(png|jpeg|gif|webp)$/.test(b.source.media_type)
            && /^[A-Za-z0-9+/]*={0,2}$/.test(b.source.data) && b.source.data.length % 4 === 0) {
            images++;
            bytes += Math.floor(b.source.data.length * 3 / 4);
        }
        else throw new Error('探索输入包含无法保存的内容块，请重新选择附件');
    }
    if (chars > 120000 || images > 8 || bytes > 20 * 1024 * 1024)
        throw new Error('探索累计上下文超过上限（120000 字符、8 张图片、20 MiB 图片）；未保存本次输入，请减少附件或新建探索');
    return blocks;
}
function explorationSummary(text, blocks) {
    const value = typeof text === 'string' && text.trim() ? text.trim() : blocks.filter(b => b.type === 'text').map(b => b.text).join('\n');
    const summary = value.length > 6000 ? `${value.slice(0, 6000)}\n[提示摘要已截取；完整已保存输入由 Execute 读取]` : value;
    const images = blocks.filter(b => b.type === 'image').length;
    const textBlocks = blocks.filter(b => b.type === 'text');
    const names = textBlocks.flatMap(b => [...b.text.matchAll(/<(?:file|directory) path="([^"]+)"/g)].map(m => m[1]));
    const files = names.length ? `\n[附带 ${names.length} 个文件/目录：${names.slice(0, 20).map(n => n.length > 160 ? `${n.slice(0, 160)}…` : n).join('、')}${names.length > 20 ? '；其余名称省略' : ''}；Execute 读取完整已保存内容]`
        : textBlocks.length > 1 ? `\n[另附 ${textBlocks.length - 1} 个文本内容块；Execute 读取完整已保存内容]` : '';
    return `${summary || '[用户补充附件]'}${files}${images ? `\n[附带 ${images} 张图片；Execute 可读取完整内容]` : ''}`;
}
/** 优先用保存的对话流；和消息对不上（比如命令行接着聊过）就从消息重建。图片数据不存进对话流，从消息里补回来；2.6.59 加载历史超大会话时顺手瘦身，免传 17MB 冗余数据过 IPC */
function savedItems(display, archived, messages, tools, cwd) {
    const all = [...archived, ...messages];
    const turns = all.filter(isUserTurn).map(m => m.ts ?? 0);
    const saved = display ?? [];
    const savedTurns = saved.filter(i => i.kind === 'user').map(i => i.ts ?? 0);
    const matched = saved.length && JSON.stringify(turns) === JSON.stringify(savedTurns);
    const needsLoadSlim = matched && (saved.length > 300 || saved.some(i => i?.kind === 'tool' && i.status && i.status !== 'running' && typeof i.progress === 'string' && i.progress.length > 0));
    const items = matched
        ? (needsLoadSlim ? slimItems(saved) : saved)
        : buildItems(archived, messages, tools, cwd);
    const byTs = new Map(all.filter(isUserTurn).map(m => [m.ts, m]));
    for (const it of items) {
        if (it.kind === 'user' && it.ts && byTs.has(it.ts))
            it.images = userParts(byTs.get(it.ts)).images;
    }
    return items;
}
class Live {
    id;
    cwd;
    host;
    rt;
    data;
    #pname = '';
    /** 当前服务名。余额 / 额度用完换到另一家备用服务后就是那家（状态显示、分叉、续接、工作流、改选项都跟着它走，不拼成“原服务 + 备用模型”） */
    get pname() {
        const a = this.rt?.agent;
        return a?.stickyFallback && a.provider?.r?.name ? a.provider.r.name : this.#pname;
    }
    set pname(v) {
        this.#pname = v;
    }
    items = [];
    byId = new Map();
    permissions = new Map();
    questions = new Map();
    todos = [];
    notes = null;
    trace = null;
    status = null;
    branch;
    ui;
    /** 当前一轮的完成信号 */
    done;
    /** 关闭会话时清理（浏览器窗口等） */
    disposers = [];
    /** 最后一轮的错误（界面显示“重试”） */
    lastError;
    /** 正在运行的工作流 */
    wf;
    /** Single exploration controller; retained until phase cleanup ends. */
    fgsRun;
    deleting = false;
    /** 这一轮里运行中插话对应的界面条目（没来得及交给模型的，轮次结束后作为新消息发出） */
    steerItems = [];
    /** 输入预处理也属于正在提交的请求；不能等到 agent.send 才占用会话。 */
    inputController;
    attachmentAborts = new Set();
    dispose() {
        for (const d of this.disposers.splice(0)) {
            try {
                d();
            }
            catch { }
        }
    }
    constructor(id, cwd, host, data) {
        this.id = id;
        this.cwd = cwd;
        this.host = host;
        this.data = data;
    }
    get loc() {
        return toLoc(this.data.host, this.cwd);
    }
    get interactive() {
        return !this.data.taskId;
    }
    get agent() {
        return this.rt.agent;
    }
    setItems(items) {
        this.items = items;
        this.byId = new Map(items.map(i => [i.id, i]));
    }
}
/** 把 agent 的 UI 调用变成界面事件 */
export class DesktopUI {
    live;
    m;
    curText;
    curThinking;
    deltas = new Map();
    timer;
    constructor(live, m) {
        this.live = live;
        this.m = m;
    }
    /** 0.90：agent 在一批工具结果之后调用：运行中也定期存盘 */
    checkpoint() {
        this.m.checkpointSave(this.live);
    }
    /** 流式增量合并成 16ms 一批，其他事件发出前先冲刷，保证顺序 */
    flush = () => {
        clearTimeout(this.timer);
        this.timer = undefined;
        for (const [id, d] of this.deltas)
            this.m.hooks.emit({ type: 'delta', sid: this.live.id, id, field: d.field, delta: d.text,
                ...(d.parts ? { parts: d.parts } : {}) });
        this.deltas.clear();
    };
    delta(id, field, text, stream) {
        let d = this.deltas.get(id);
        if (!d) this.deltas.set(id, d = { field, text: '' });
        d.text += text;
        if (stream) {
            const parts = d.parts ??= [];
            if (parts.at(-1)?.stream === stream) parts.at(-1).delta += text;
            else parts.push({ stream, delta: text });
        }
        this.timer ??= setTimeout(this.flush, 16);
    }
    add(item) {
        this.flush();
        this.live.items.push(item);
        this.live.byId.set(item.id, item);
        this.m.hooks.emit({ type: 'item', sid: this.live.id, item });
    }
    patch(id, patch) {
        this.flush();
        const it = this.live.byId.get(id);
        if (it)
            Object.assign(it, patch);
        this.m.hooks.emit({ type: 'patch', sid: this.live.id, id, patch });
    }
    /** 0.81：一次模型调用开始；记下这次流式产生的文字 / 思考条目，重来这一步时好撤掉 */
    streamMark() {
        this.streamIds = [];
    }
    /** 这一步要整个重来（回复没收完整 / 中途断线）：撤掉这次已经显示的半截，别和重来的内容重复显示 */
    discardStream() {
        this.endStream();
        const ids = new Set(this.streamIds ?? []);
        this.streamIds = [];
        if (!ids.size)
            return;
        this.live.setItems(this.live.items.filter(i => !ids.has(i.id)));
        this.m.hooks.emit({ type: 'reset', sid: this.live.id });
    }
    text(d) {
        if (!this.curText) {
            this.closeThinking();
            this.curText = uid('a');
            this.streamIds?.push(this.curText);
            this.add({ kind: 'assistant', id: this.curText, text: '' });
        }
        const it = this.live.byId.get(this.curText);
        it.text += d;
        this.delta(this.curText, 'text', d);
    }
    thinking(d) {
        if (!this.curThinking) {
            this.closeText();
            this.curThinking = { id: uid('t'), t0: Date.now() };
            this.streamIds?.push(this.curThinking.id);
            this.add({ kind: 'thinking', id: this.curThinking.id, text: '' });
        }
        const it = this.live.byId.get(this.curThinking.id);
        it.text += d;
        this.delta(this.curThinking.id, 'text', d);
    }
    closeThinking() {
        if (!this.curThinking)
            return;
        this.patch(this.curThinking.id, { done: true, ms: Date.now() - this.curThinking.t0 });
        this.curThinking = undefined;
    }
    closeText() {
        const id = this.curText;
        if (!id) return;
        this.curText = undefined;
        // delta 只安排下一帧绘制。收尾用现有同步 patch 提交整段正文，即使动画帧暂停也能回显。
        const item = this.live.byId.get(id);
        if (item) this.patch(id, { text: item.text });
    }
    endStream() {
        this.closeThinking();
        this.closeText();
        this.flush();
    }
    /** 0.99.8：模型还在写工具参数时的草稿卡（不存盘、不进 items；null = 撤掉） */
    toolDraft(d) {
        if (!d && !this.live.draft)
            return;
        this.flush();
        this.live.draft = d ?? null;
        this.m.hooks.emit({ type: 'tool-draft', sid: this.live.id, draft: d ?? null });
    }
    toolStart(name, label, call) {
        this.endStream();
        if (this.live.draft && !call?.parentId)
            this.toolDraft(null);
        const id = call?.id ?? uid('x');
        if (this.live.byId.has(id))
            return;
        this.add({ kind: 'tool', id, name, label, input: trimInput(call?.input), status: 'running', parentId: call?.parentId, ts: Date.now(), ...(call?.approval ? { approval: call.approval } : {}) });
    }
    /** 2.6.60：支持工具运行期就地更新参数（如子 Agent 题型自动纠偏后即时刷新角色徽标） */
    toolPatch(id, patch) {
        if (!id || !patch || typeof patch !== 'object')
            return;
        const next = patch.input ? { ...patch, input: trimInput(patch.input) } : patch;
        this.patch(id, next);
    }
    toolProgress(chunk, call, stream) {
        if (!call)
            return;
        const it = this.live.byId.get(call.id);
        if (!it)
            return;
        it.progress = ((it.progress ?? '') + chunk).slice(-60_000);
        this.delta(call.id, 'progress', chunk, stream);
    }
    toolEnd(name, out, ms, call) {
        if (!call)
            return;
        const { output, images } = previewOutput(out.content);
        const status = out.isError ? (out.display === '已拒绝' || call.approval?.denied ? 'denied' : 'error') : 'done';
        // 2.6.58：工具完成后清掉流式 progress 缓冲，避免已完成工具卡片在内存与会话 JSON 里双倍留存（实测单会话可省 4.5MB+）
        const it = this.live.byId.get(call.id);
        if (it && 'progress' in it)
            delete it.progress;
        const feedback = it?.name === 'Computer' ? computerFeedbackFields(name, out, out.display === '已中断') : {};
        this.patch(call.id, { status, display: out.display, output, progress: undefined, images: images.length ? images : undefined,
            ms, ...feedback, ...(out.flag ? { flag: out.flag } : {}) });
    }
    diff(p, before, after, call) {
        if (!call)
            return;
        this.patch(call.id, { diff: diffView(p, before, after) });
    }
    todos(list) {
        this.live.todos = list;
        this.m.emitState(this.live);
    }
    notes(state) {
        this.live.notes = state ?? null;
        this.m.emitState(this.live);
    }
    trace(state) {
        this.live.trace = state ?? null;
        this.m.emitState(this.live);
    }
    statusTimer;
    status(text) {
        if (this.live.status === text)
            return;
        this.live.status = text;
        // 0.99.28：多子 Agent 并行时每秒会触发十几次 status 切换，合并成 120ms 一批发 state，避免渲染进程反复整页重绘卡顿
        if (text === null) {
            clearTimeout(this.statusTimer);
            this.statusTimer = undefined;
            this.m.emitState(this.live);
            return;
        }
        if (this.statusTimer)
            return;
        this.statusTimer = setTimeout(() => {
            this.statusTimer = undefined;
            if (this.m.live.get(this.live.id) === this.live)
                this.m.emitState(this.live);
        }, 120);
        this.statusTimer.unref?.();
    }
    notice(level, text) {
        this.endStream();
        this.add({ kind: 'notice', id: uid('n'), level, text });
    }
    info(msg) {
        this.notice('info', msg);
    }
    warn(msg) {
        this.notice('warn', msg);
    }
    error(msg) {
        this.live.lastError = msg;
        this.notice('error', msg);
    }
    askPermission(req) {
        if (req.alreadyAllowed?.())
            return Promise.resolve('yes');
        // 2.6.3：这一轮已经停了就不弹卡；卡开着时停了，卡自己关掉（停止时清卡之后才到的询问也能关）
        const sig = req.signal;
        if (sig?.aborted)
            return Promise.resolve('no');
        this.live.agent?.suspendDesktopWatch?.();
        this.flush();
        const canDirect = req.canDirect?.() === true && !req.danger;
        const view = { pid: uid('p'), ...(canDirect ? { canDirect: true } : {}), tool: req.tool, label: req.label, input: trimInput(req.input), alwaysRule: req.alwaysRule, danger: req.danger, ...(req.note ? { note: req.note } : {}) };
        return new Promise(resolveRaw => {
            let onAbort;
            const resolve = (ans) => {
                if (onAbort)
                    sig.removeEventListener('abort', onAbort);
                resolveRaw(ans);
            };
            if (sig) {
                onAbort = () => {
                    if (this.live.permissions.get(view.pid)?.resolve !== resolve)
                        return;
                    this.live.permissions.delete(view.pid);
                    resolveRaw('no');
                    this.m.hooks.emit({ type: 'permission-done', sid: this.live.id, pid: view.pid });
                    this.m.emitState(this.live);
                };
                sig.addEventListener('abort', onAbort, { once: true });
            }
            this.live.permissions.set(view.pid, { view, resolve, req });
            this.m.hooks.emit({ type: 'permission', sid: this.live.id, req: view });
            this.m.emitState(this.live);
            this.m.hooks.notify('JANUS 需要你确认', req.tool + ' · 打开会话查看详情', this.live.id);
        });
    }
    askQuestion(q) {
        const STOPPED = '(the user stopped the task)';
        const sig = q.signal;
        if (sig?.aborted)
            return Promise.resolve(STOPPED);
        this.live.agent?.suspendDesktopWatch?.();
        this.flush();
        const view = { qid: uid('q'), question: q.question, options: q.options, placeholder: q.placeholder };
        return new Promise(resolveRaw => {
            let onAbort;
            const resolve = (ans) => {
                if (onAbort)
                    sig.removeEventListener('abort', onAbort);
                resolveRaw(ans);
            };
            if (sig) {
                onAbort = () => {
                    const entry = this.live.questions.get(view.qid);
                    if (entry?.resolve !== resolve)
                        return;
                    clearTimeout(entry.timer);
                    this.live.questions.delete(view.qid);
                    resolveRaw(STOPPED);
                    this.m.hooks.emit({ type: 'question-done', sid: this.live.id, qid: view.qid });
                    this.m.armQuestionTimer(this.live);
                    this.m.emitState(this.live);
                };
                sig.addEventListener('abort', onAbort, { once: true });
            }
            // 0.99.7：只有 AskUserQuestion 的普通提问能超时自动继续（设置里可关）；工作流暂停之类不会
            this.live.questions.set(view.qid, { view, resolve, autoContinue: Boolean(q.autoContinue) && this.m.cfg?.askAutoContinue !== false });
            this.m.armQuestionTimer(this.live);
            this.m.hooks.emit({ type: 'question', sid: this.live.id, q: view });
            this.m.emitState(this.live);
            this.m.hooks.notify('JANUS 有个问题', q.question.slice(0, 120), this.live.id);
        });
    }
}
function searchSnippet(text, lower, start, queryLength) {
    let end = start + queryLength;
    if (text.length !== lower.length) {
        // 逐个消除小写映射的长度差。落在同一字符展开结果内部的端点向外取整。
        for (const match of text.matchAll(/\p{Changes_When_Lowercased}/gu)) {
            const pos = match.index;
            if (pos >= end) break;
            const sourceWidth = match[0].length;
            const lowerWidth = match[0].toLowerCase().length;
            const extra = lowerWidth - sourceWidth;
            if (!extra) continue;
            if (start > pos)
                start = start < pos + lowerWidth ? pos : start - extra;
            end = end < pos + lowerWidth ? pos + sourceWidth : end - extra;
        }
    }
    return (start > 30 ? '…' : '') + text.slice(Math.max(0, start - 30), end + 60).replace(/\s+/g, ' ');
}
/** 2.6.2：config.json 读不了 / 坏了时给界面的说明：哪里坏了、数据目录里最近的几个配置备份（只给文件名） */
export function configErrorInfo(e, home = PATHS.home) {
    let backups = [];
    try {
        backups = fs.readdirSync(home)
            .filter(n => /^config\.json\.(bak|corrupt|backup)/i.test(n))
            .map(n => ({ n, t: fs.statSync(path.join(home, n)).mtimeMs }))
            .sort((a, b) => b.t - a.t)
            .slice(0, 3)
            .map(x => x.n);
    }
    catch { }
    const message = String(e?.message ?? e).replace(/^无法解析 .*?config\.json: /, '').slice(0, 160);
    return { file: path.join(home, 'config.json'), message, backups };
}

export class Manager {
    cfg;
    hooks;
    live = new Map();
    loading = new Map();
    globalMcp = { clients: [], errors: [] };
    globalMcpReady = Promise.resolve();
    mcpGen = 0;
    projectMcp = new Map();
    connecting = false;
    /** 每条会话最后一次被用到的时间（决定内存里留哪些） */
    lastUsed = new Map();
    /** 从内存里释放的会话没写进文件的状态，重新打开时还原 */
    parked = new Map();
    pendingSaves = new Map();
    constructor(hooks) {
        this.hooks = hooks;
        this.cfg = this.loadConfigSafe();
        this.startMcp();
        setInterval(() => this.evictIdle(), 5 * 60_000).unref();
        setInterval(() => void this.pollBackground(), 4000).unref();
    }
    /**
     * 2.6.2：config.json 坏了（截断、手改漏了逗号）以前构造 Manager 就抛错 —— 进程在、窗口永远不出来。
     * 现在内存里先当空配置把窗口开出来，界面说明哪里坏了、有哪些备份。原文件一个字节不动：
     * 所有写配置的地方（saveConfig、设置页、SSH、导入）都先读原文件，读失败就不会写，不会拿空配置覆盖掉你的密钥
     */
    loadConfigSafe() {
        try {
            const cfg = loadConfig();
            this.configError = null;
            return cfg;
        }
        catch (e) {
            this.configError = configErrorInfo(e);
            return {};
        }
    }
    isBusy(l, { allowWorkflow = false, allowInput = false } = {}) {
        return Boolean(this.shuttingDown || (l && (l.deleting || l.closing || l.maintenance || l.fgsRun || l.agent?.running
            || (!allowWorkflow && l.wf?.running)
            || (!allowInput && (l.inputController || l.attachmentAborts?.size)))));
    }
    beginMaintenance(l) {
        if (this.isBusy(l)) throw new Error('会话正在运行或维护，请等待完成');
        let finish;
        const operation = { abort: new AbortController(), done: new Promise(resolve => { finish = resolve; }), finish: () => finish() };
        l.maintenance = operation;
        this.emitState(l);
        return operation;
    }
    endMaintenance(l, operation) {
        if (l.maintenance === operation) l.maintenance = undefined;
        operation.finish();
    }
    async withMaintenance(l, action) {
        const operation = this.beginMaintenance(l);
        try { return await action(operation.abort.signal); }
        finally {
            this.endMaintenance(l, operation);
            if (this.live.get(l.id) === l) this.emitState(l);
        }
    }
    /**
     * 会话空闲时，它启动的后台命令结束了：在对话里提示、发系统通知，并在下一条消息里告诉模型。
     * （运行中的会话由 agent 自己在下一步提醒模型）
     */
    async pollBackground() {
        for (const l of this.live.values()) {
            const a = l.agent;
            if (this.isBusy(l) || !a.watchingBackground)
                continue;
            let resume = false;
            const done = await a.collectBackground();
            for (const b of done) {
                const how = `退出码 ${b.exitCode ?? '未知'}`;
                // 0.15：模型启动的长任务（破解、扫描、镜像分析……）在会话空闲时结束了，自动开一轮接着处理结果；
                // 你在“后台”面板里手动停掉的、开发服务器这类本来就不会自己结束的、上一轮被打断或出错的，照旧等你发消息
                const auto = this.canAutoResume(l, b);
                if (auto) {
                    a.taskNotes.push(`<system-reminder>\n${b.text}\nYou ended your previous turn while this was running; it has finished now, so continue the task using its result. If nothing more needs doing, briefly report the result to the user.\n</system-reminder>`);
                    resume = true;
                }
                else
                    a.pendingNotes.push(`<system-reminder>\n${b.text}\n</system-reminder>`);
                l.ui.add({ kind: 'notice', id: uid('n'), level: b.exitCode === 0 ? 'info' : 'warn', text: `后台命令已结束：${b.command.slice(0, 120)}（${how}）。${auto ? 'JANUS 接着处理结果。' : '下次发消息时 JANUS 会看到它的输出。'}` });
                this.hooks.notify('后台命令已结束', `${b.command.slice(0, 80)}（${how}）`, l.id);
            }
            if (resume)
                this.backgroundDone(l);
            else if (done.length)
                this.emitState(l);
        }
    }
    canAutoResume(l, b) {
        const a = l.agent;
        // 2.6.58：仅排除不会自行退出的常驻服务（longRunningKind === 'server'）；hashcat/john/bkcrack/foremost 等有限长任务（'long'）结束时应自动续跑
        if (l.data.fgs || l.suppressAutoResume || this.isBusy(l) || this.cfg.autoResumeBackground === false || b.stoppedByUser || longRunningKind(b.command) === 'server' || l.wf?.running || l.lastError)
            return false;
        if (l.permissions.size || l.questions.size)
            return false;
        const last = a.messages[a.messages.length - 1];
        return Boolean(last) && last.kind !== 'interrupt';
    }
    /**
     * 打开过的会话一直留在内存里会越积越多（消息、工具结果、运行时）。
     * 空闲超过 10 分钟、且空闲会话超过 8 条时，释放最久没用的；运行中、等确认、工作流进行中、有后台命令或子 Agent 在跑、还没发过消息的不动。
     */
    evictIdle(keep) {
        const now = Date.now();
        const idle = [...this.live.values()].filter(l => l.id !== keep && l.agent.messages.length && !this.isBusy(l) && !l.agent.backgroundAgents.length && !l.agent.watchingBackground && !l.agent.hasTaskNotes && !l.permissions.size && !l.questions.size);
        if (idle.length <= MAX_IDLE_LIVE)
            return;
        idle.sort((a, b) => (this.lastUsed.get(a.id) ?? 0) - (this.lastUsed.get(b.id) ?? 0));
        for (const l of idle.slice(0, idle.length - MAX_IDLE_LIVE)) {
            if (now - (this.lastUsed.get(l.id) ?? 0) < 10 * 60_000)
                continue;
            this.parked.set(l.id, { sessionRules: l.agent.sessionRules, todos: l.todos, notes: l.notes, trace: l.trace, showThinking: l.agent.showThinking, lastError: l.lastError });
            this.flushSave(l.id);
            l.dispose();
            this.live.delete(l.id);
        }
    }
    // ───────────────────────── MCP ─────────────────────────
    startMcp() {
        const gen = ++this.mcpGen;
        for (const c of this.globalMcp.clients)
            c.close();
        this.globalMcp = { clients: [], errors: [] };
        // 内置的（随 solo 提供）+ 你添加的；同名时你添加的优先
        const servers = { ...builtinMcpConfigs(this.cfg), ...Object.fromEntries(Object.entries(this.cfg.mcpServers ?? {}).filter(([, s]) => !s.disabled)) };
        if (!Object.keys(servers).length) {
            this.globalMcpReady = Promise.resolve();
            this.refreshMcpTools();
            return;
        }
        this.connecting = true;
        let incrementalTimer;
        const syncIncremental = () => {
            if (incrementalTimer)
                return;
            incrementalTimer = setTimeout(() => {
                incrementalTimer = undefined;
                if (gen !== this.mcpGen)
                    return;
                this.hooks.emit({ type: 'mcp' });
                this.refreshMcpTools();
            }, 150);
            incrementalTimer.unref?.();
        };
        this.globalMcpReady = connectMcp(servers, (_n, c) => isBuiltinMcp(c), {
            // 0.99.51：有工具清单缓存的本机 MCP 先待命、第一次调用才启动（mcpLazy: false 可关）
            lazy: this.cfg.mcpLazy !== false,
            onToolsChanged: () => {
                if (gen !== this.mcpGen)
                    return;
                this.hooks.emit({ type: 'mcp' });
                this.refreshMcpTools();
            },
            onStarted: () => gen === this.mcpGen && this.hooks.emit({ type: 'mcp' }), // 设置页的“待命”变成“已连接”
            // 0.99.28：连上一台就先登记一台，单台远程 MCP 超时不再拖住另外几台健康 MCP
            onClient: (client) => {
                if (gen !== this.mcpGen) {
                    client.close();
                    return;
                }
                if (!this.globalMcp.clients.includes(client))
                    this.globalMcp.clients.push(client);
                syncIncremental();
            },
        }).then(r => {
            clearTimeout(incrementalTimer);
            if (gen !== this.mcpGen) {
                r.clients.forEach(c => c.close());
                return;
            }
            this.globalMcp = r;
            this.connecting = false;
            this.hooks.emit({ type: 'mcp' });
            this.refreshMcpTools();
        });
    }
    /** MCP 重新连接后，已打开的会话换上新的工具（下一轮生效） */
    refreshMcpTools() {
        for (const l of this.live.values()) void this.refreshSessionMcp(l);
    }
    /** A slow connection, project reload or global reconnect must never put
     * tools back into a session that the user paused in the meantime. */
    async refreshSessionMcp(l) {
        const request = l.mcpRequest = Symbol();
        const runtime = l.rt;
        if (mcpSelection(l.data).mcpPaused) return;
        const current = () => l.mcpRequest === request && this.live.get(l.id) === l &&
            l.rt === runtime && !l.data.mcpPaused && !l.deleting && !l.closing;
        try {
            const clients = await this.mcpFor(l.cwd, Boolean(l.data.host));
            if (current()) runtime.setMcpTools(mcpClientsFor(clients, l.data).flatMap(c => c.asTools()));
        } catch {
            if (current()) l.ui?.warn?.('本会话的 MCP 工具暂时无法刷新，请在 MCP 设置中核对连接。');
        }
    }
    /** 电脑操控 / 浏览器 / Chrome 扩展开关切换后，立即热更新所有已打开会话的工具集合（免重开会话） */
    syncExtraTools(managedNames = ['Computer', 'Browser', 'ChromeBrowser']) {
        if (!this.hooks.extraTools)
            return;
        const managed = new Set(managedNames);
        for (const live of this.live.values()) {
            const tools = live.rt?.agent?.tools;
            if (!Array.isArray(tools))
                continue;
            const fresh = this.hooks.extraTools({ id: live.id, host: live.host, title: () => live.data.customTitle || live.data.title || '新会话' });
            const desired = new Map();
            for (const t of fresh?.tools ?? []) {
                if (managed.has(t.name))
                    desired.set(t.name, t);
                else
                    try { t.dispose?.(); } catch { }
            }
            // 移除已关闭的扩展工具并释放其资源
            for (let i = tools.length - 1; i >= 0; i--) {
                const cur = tools[i];
                if (!managed.has(cur.name))
                    continue;
                if (!desired.has(cur.name)) {
                    tools.splice(i, 1);
                    try { cur.dispose?.(); } catch { }
                }
                else {
                    // 保留既有实例（例如已打开的 Browser 窗口），释放临时新建的重复实例
                    const dup = desired.get(cur.name);
                    if (dup && dup !== cur) {
                        try { dup.dispose?.(); } catch { }
                    }
                    desired.delete(cur.name);
                }
            }
            // 挂载新开启的扩展工具
            for (const t of desired.values()) {
                tools.push(t);
                if (typeof t.dispose === 'function')
                    live.disposers.push(() => t.dispose());
            }
        }
    }
    projectServers(cwd) {
        return readJSON(path.join(cwd, '.mcp.json'), {}).mcpServers ?? {};
    }
    async mcpFor(cwd, remote = false) {
        // 0.99.28：最多等 3.5 秒（以前 20 秒，且项目级 .mcp.json 完全不限时可能卡 60 秒）；
        // 慢速 / 断网的 MCP 稍后连上会自动通过 refreshMcpTools() 热挂载到已打开的会话，不再卡死开会话。
        await Promise.race([this.globalMcpReady, new Promise(r => setTimeout(r, 3_500))]);
        const clients = [...this.globalMcp.clients];
        if (remote)
            return clients;
        const proj = this.projectServers(cwd);
        if (Object.keys(proj).length && isTrusted(cwd)) {
            if (!this.projectMcp.has(cwd)) {
                const own = Object.fromEntries(Object.entries(proj).filter(([n, s]) => !s.disabled && !this.cfg.mcpServers?.[n]));
                this.projectMcp.set(cwd, connectMcp(own, undefined, {
                    lazy: this.cfg.mcpLazy !== false,
                    onToolsChanged: () => { this.hooks.emit({ type: 'mcp' }); this.refreshMcpTools(); },
                    onStarted: () => this.hooks.emit({ type: 'mcp' }),
                }).then(r => {
                    this.hooks.emit({ type: 'mcp' });
                    this.refreshMcpTools();
                    return r;
                }));
            }
            const pr = await Promise.race([this.projectMcp.get(cwd), new Promise(r => setTimeout(() => r(null), 3_500))]);
            if (pr?.clients?.length)
                clients.push(...pr.clients);
        }
        return clients;
    }
    async mcpStatus(loc) {
        const cwd = loc && !parseLoc(loc).host ? loc : undefined;
        const out = [];
        const errOf = (errors, name) => errors.find(e => e.startsWith(`${name}:`))?.slice(name.length + 1).trim();
        for (const b of BUILTIN_MCP) {
            if (this.cfg.mcpServers?.[b.name])
                continue;
            const on = this.cfg.builtinMcp?.[b.name]?.enabled ?? b.defaultOn;
            const c = this.globalMcp.clients.find(x => x.name === b.name);
            const error = c?.closed || errOf(this.globalMcp.errors, b.name);
            out.push({ name: b.name, scope: 'builtin', status: !on ? 'disabled' : c?.closed ? 'error' : c?.lazy ? 'idle' : c ? 'connected' : error ? 'error' : this.connecting ? 'connecting' : 'error', tools: c?.tools.map(t => t.name) ?? [], error });
        }
        for (const [name, s] of Object.entries(this.cfg.mcpServers ?? {})) {
            const c = this.globalMcp.clients.find(x => x.name === name);
            const error = c?.closed || errOf(this.globalMcp.errors, name);
            out.push({ name, scope: 'user', status: s.disabled ? 'disabled' : c?.closed ? 'error' : c?.lazy ? 'idle' : c ? 'connected' : error ? 'error' : this.connecting ? 'connecting' : 'error', tools: c?.tools.map(t => t.name) ?? [], error, ...(c?.transportNote ? { note: c.transportNote } : {}) });
        }
        if (cwd) {
            const proj = this.projectServers(cwd);
            const trusted = isTrusted(cwd);
            const r = trusted ? await this.projectMcp.get(cwd) : undefined;
            for (const [name, s] of Object.entries(proj)) {
                if (this.cfg.mcpServers?.[name])
                    continue;
                const c = r?.clients.find(x => x.name === name);
                out.push({ name, scope: 'project', cwd, status: s.disabled ? 'disabled' : !trusted ? 'untrusted' : c?.closed ? 'error' : c?.lazy ? 'idle' : c ? 'connected' : r ? 'error' : 'connecting', tools: c?.tools.map(t => t.name) ?? [], error: c?.closed || (r ? errOf(r.errors, name) : undefined), ...(c?.transportNote ? { note: c.transportNote } : {}) });
            }
        }
        return out;
    }
    /** 某个位置用的 Host（git、终端、文件搜索等） */
    hostOf(loc) {
        const { host, cwd } = parseLoc(loc);
        return { host: hostFor(this.cfg, host), cwd };
    }
    trustProject(cwd) {
        setTrusted(cwd);
        this.projectMcp.delete(cwd);
    }
    reconnectMcp() {
        for (const p of this.projectMcp.values())
            p.then(r => r.clients.forEach(c => c.close()));
        this.projectMcp.clear();
        for (const l of this.live.values()) {
            l.agent?.unhealthyMcpServers?.clear?.();
        }
        this.startMcp();
    }
    async closeAll() {
        this.shuttingDown = true;
        try {
            await Promise.all([...this.live.values()].map(async l => {
                if (l.wf?.running) this.stopWorkflow(l.id);
                await this.stop(l.id);
                if (l.data?.fgs) {
                    await this.whenIdle(l.id);
                }
                else {
                    let idleTimer;
                    const timedOut = await Promise.race([
                        this.whenIdle(l.id).then(() => false),
                        new Promise(r => { idleTimer = setTimeout(() => r(true), 2000); idleTimer.unref?.(); }),
                    ]).finally(() => clearTimeout(idleTimer));
                    if (timedOut) {
                        await this.stop(l.id, { force: true });
                        let forceTimer;
                        await Promise.race([
                            this.whenIdle(l.id),
                            new Promise(r => { forceTimer = setTimeout(r, 500); forceTimer.unref?.(); }),
                        ]).finally(() => clearTimeout(forceTimer));
                    }
                }
                if (l.wf?.done) {
                    let wfTimer;
                    await Promise.race([
                        l.wf.done,
                        new Promise(r => { wfTimer = setTimeout(r, 2000); wfTimer.unref?.(); }),
                    ]).finally(() => clearTimeout(wfTimer));
                }
            }));
        }
        catch (error) {
            // A failed durable checkpoint cancels quitting; let the user repair
            // storage and explicitly retry Pause/quit rather than freezing all input.
            this.shuttingDown = false;
            throw error;
        }
        for (const id of [...this.pendingSaves.keys()])
            this.flushSave(id);
        for (const c of this.globalMcp.clients)
            c.close();
        for (const p of this.projectMcp.values())
            p.then(r => r.clients.forEach(c => c.close()));
        for (const l of this.live.values())
            if (l.agent?.running)
                l.agent.interrupt();
    }
    // ───────────────────────── 配置 ─────────────────────────
    reloadConfig() {
        const mcpKey = (c) => JSON.stringify([c.mcpServers ?? {}, c.builtinMcp ?? {}]);
        const before = mcpKey(this.cfg);
        const skillsBefore = JSON.stringify(this.cfg.disabledSkills ?? []);
        this.cfg = loadConfig();
        this.configError = null;
        for (const l of this.live.values()) {
            l.rt.setConfig(this.cfg);
            if (this.isBusy(l))
                continue;
            try {
                // l.pname 在“余额用完已换到另一家备用服务”时就是那家的名字：按它重建，别拼成“原服务 + 备用模型”
                const r = resolveProfile(this.cfg, l.pname, l.agent.provider.r.model);
                const selection = restoreTierSelection(l.agent, l.pname, r);
                l.agent.provider = createProvider(r);
                Object.assign(l.agent, selection);
                if (selection.serviceTierNotice && l.agent.messages?.length)
                    this.saveSoon(l);
            }
            catch {
                if (l.agent.serviceTier === 'priority') {
                    l.agent.serviceTier = 'default';
                    l.agent.serviceTierScope = undefined;
                    l.agent.serviceTierNotice = 'Fast 服务配置已无法解析；已回到 Standard，恢复服务配置后请重新确认费用。';
                    if (l.agent.messages?.length)
                        this.saveSoon(l);
                }
            }
            this.emitState(l);
        }
        if (mcpKey(this.cfg) !== before)
            this.reconnectMcp();
        if (JSON.stringify(this.cfg.disabledSkills ?? []) !== skillsBefore)
            this.reloadSkills();
    }
    /** “# 记忆”加到了项目说明：同一项目里已打开的会话下一轮就知道 */
    noteMemory(loc, text) {
        for (const l of this.live.values()) {
            if (loc && l.loc !== loc)
                continue;
            l.agent.pendingNotes.push(`[The user added this to the project instructions (SOLO.md): ${text.trim()}]`);
        }
    }
    /** 2.6.54：供 AgentDoctor 自检当前会话轨迹与缓存效率（零副作用快照） */
    sessionSnapshotForDoctor(id) {
        const l = this.live.get(id);
        if (!l)
            return null;
        return {
            id: l.id,
            title: l.data?.customTitle || l.data?.title || '当前会话',
            model: l.agent?.provider?.r?.model || l.data?.model || '',
            mode: l.agent?.mode || l.data?.mode || 'yolo',
            messages: l.agent?.messages ?? l.data?.messages ?? [],
            archived: l.agent?.archived ?? l.data?.archived ?? [],
            usage: l.agent?.usage ?? l.data?.usage ?? {},
            contextWindow: l.agent?.provider?.r?.contextWindow || 128_000,
            cwd: l.cwd,
        };
    }
    /** Skills 变了（安装、删除、启用 / 停用）：已打开的会话下一轮就能用 */
    async learn(id, name) {
        const l = this.live.get(id);
        if (!l)
            throw new Error('会话不存在');
        const history = [...(l.agent.archived ?? []).slice(-60), ...(l.agent.messages ?? [])];
        if (history.length < 2)
            return { skipped: '会话还太短' };
        const r = await learnSkill(l.agent.provider, history, name || undefined);
        if (!r.skipped)
            this.reloadSkills();
        return r;
    }
    reloadSkills() {
        for (const l of this.live.values()) {
            try {
                l.rt.reloadSkills();
            }
            catch { }
        }
    }
    /** 子 agent 定义变了：已打开的会话下一轮就能用新的 */
    reloadAgents() {
        for (const l of this.live.values()) {
            try {
                l.rt.reloadAgents();
            }
            catch { }
        }
    }
    needsSetup() {
        // 配置文件坏了时不把人带进“首次设置”：那里保存不了（不会覆盖坏文件），只会让人以为配置全丢了
        if (this.configError)
            return false;
        try {
            return needsSetup(resolveProfile(this.cfg, activeProviderName(this.cfg)));
        }
        catch {
            return true;
        }
    }
    // ───────────────────────── 会话生命周期 ─────────────────────────
    async runtimeFor(live, pname, model, mode) {
        const clients = mcpSelection(live.data).mcpPaused ? [] :
            mcpClientsFor(await this.mcpFor(live.cwd, live.host.kind !== 'local'), live.data);
        let name = pname || activeProviderName(this.cfg);
        const tierSource = live.rt?.agent ?? live.data;
        const serviceTier = validateServiceTier(tierSource.serviceTier);
        let resolved;
        try {
            resolved = resolveProfile(this.cfg, name, model);
        }
        catch (error) {
            if (serviceTier === 'priority')
                throw new Error(`无法恢复 Fast 会话的模型服务：${error.message}。请先恢复该服务配置，不能自动切到其他付费服务。`);
            name = activeProviderName(this.cfg);
            model = undefined;
            resolved = resolveProfile(this.cfg, name, model);
        }
        const selection = restoreTierSelection(tierSource, name, resolved);
        // 重建运行时（换模型服务等）时目标跟着走
        const goal = live.rt?.agent.goal ?? live.data.goal;
        live.ui = new DesktopUI(live, this);
        live.pname = name;
        live.dispose();
        const extra = this.hooks.extraTools?.({ id: live.id, host: live.host, title: () => live.data.customTitle || live.data.title || '新会话' });
        if (extra)
            live.disposers.push(extra.dispose);
        // 0.87：SSH 连上 / 断开时刷新这条会话的状态（顶栏连接状态点）
        if (live.host.kind === 'ssh' && live.host.watchConnection)
            live.disposers.push(live.host.watchConnection(() => {
                if (this.live.get(live.id) === live)
                    this.hooks.emit({ type: 'state', sid: live.id, state: this.stateOf(live) });
            }));
        const hasCtf2McpClient = clients.some(c => Array.isArray(c?.tools) && c.tools.some(t => /(?:^|__)ctf2_/.test(String(t?.name ?? ''))));
        const competition = {
            active: () => {
                const msgs = live.rt?.agent?.messages ?? live.data?.messages ?? [];
                const hasCtf2Runtime = hasCtf2McpClient || (live.rt?.tools ?? live.rt?.agent?.tools ?? []).some(t => /(?:^|__)ctf2_/.test(String(t?.name ?? '')));
                return competitionActive({
                    workflowId: live.data.workflow?.workflow?.id,
                    state: live.competition,
                    goal: live.rt?.agent.goal ?? live.data.goal,
                    ctfMcpActive: hasCtf2Runtime && isCtfSession(msgs),
                });
            },
            get: () => {
                if (live.competition && !live.competition.complete) {
                    try {
                        const disk = loadCompetition(live.id);
                        if (disk?.complete)
                            live.competition = disk;
                    }
                    catch { }
                }
                return live.competition;
            },
            set: state => {
                saveCompetition(live.id, state);
                live.competition = state;
                this.emitState(live);
            },
        };
        live.rt = await createRuntime({ cwd: live.cwd, cfg: this.cfg, providerName: name, model, mode, serviceTier: selection.serviceTier, ui: live.ui, interactive: live.interactive, desktopCommands: live.interactive && live.host.kind === 'local', mcpClients: clients, host: live.host, extraTools: extra?.tools, backgroundAgents: true, sessionId: live.id, competition, workspaceMode: () => this.hooks.workspaceMode?.() ?? 'work', workDomain: () => this.hooks.workDomain?.() ?? 'auto', securityScope: () => this.hooks.securityScope?.() ?? '', budget: () => (live.data.runBudgetTokens ? { tokens: live.data.runBudgetTokens } : undefined), onTeamEvent: (ev, snap) => { this.hooks.emit({ type: 'team', sid: live.id, event: ev, team: snap }); this.emitState(live); }, onTrajectoryEvent: (ev) => { this.hooks.emit({ type: 'trajectory', sid: live.id, event: ev }); } });
        Object.assign(live.agent, selection);
        live.rt.hooks.getSessionId = () => live.id;
        live.agent.onBackgroundDone = () => this.backgroundDone(live);
        live.agent.onSubagentEvent = this._makeSubagentEventBridge(live);
        live.agent.canAutoResumeBackground = () => !live.data.fgs && !live.suppressAutoResume && this.cfg.autoResumeBackground !== false && !live.wf?.running;
        live.agent.goal = goal;
        live.agent.onGoalChange = () => this.emitState(live);
        live.agent.web = live.data.web ?? this.hooks.defaultWeb();
        live.agent.lastServiceTier = live.data.lastServiceTier ? { ...live.data.lastServiceTier } : undefined;
        live.branch = await branchOf(live.host, live.cwd);
    }
    /** 新会话。loc：本机目录或 ssh://服务器/目录 */
    async create(loc, o = {}) {
        if (this.shuttingDown) throw new Error('应用正在退出，请等待完成');
        const { host: hostName, cwd } = parseLoc(loc);
        const host = hostFor(this.cfg, hostName);
        const st = await host.stat(cwd);
        if (!st?.isDir)
            throw new Error(`目录不存在：${hostName ? `${host.label}:` : ''}${cwd}`);
        // 指定了在哪个服务上跑（工作流运行框、定时任务）：先确认它存在且能用，不悄悄退回默认服务
        if (o.provider) {
            let r;
            try {
                r = resolveProfile(this.cfg, o.provider, o.model || undefined);
            }
            catch (e) {
                throw new Error(`找不到模型服务「${o.provider}」：${e?.message ?? e}`);
            }
            if (needsSetup(r))
                throw new Error(`「${o.provider}」还没有配置 API Key`);
        }
        const id = newSessionId();
        const data = {
            id, cwd, host: hostName, created: Date.now(), updated: Date.now(), title: '', provider: '', model: '',
            messages: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, taskId: o.taskId, customTitle: o.title,
            serviceTier: validateServiceTier(o.serviceTier),
            ...mcpSelection(o, true),
            // 0.99.5：定时任务单次运行的 token 上限（scheduler 按过去正常运行用量算）
            ...(Number(o.runBudgetTokens) > 0 ? { runBudgetTokens: Math.round(Number(o.runBudgetTokens)) } : {}),
        };
        if (data.serviceTier === 'priority') {
            const name = o.provider || activeProviderName(this.cfg);
            const r = resolveProfile(this.cfg, name, o.model || undefined);
            if (!serviceTierInfo(r).fastSupported)
                throw new Error('当前服务或模型未声明支持 Fast；请先确认服务能力与费用。');
            data.serviceTierScope = paidTierScope(name, r);
        }
        const live = new Live(id, cwd, host, data);
        const localChat = live.interactive && host.kind === 'local';
        const initial = o.mode ?? this.cfg.permissionMode ?? (localChat ? this.hooks.newLocalMode?.() : undefined)
            ?? this.hooks.defaultMode();
        await this.runtimeFor(live, o.provider, o.model, initial === 'direct' && !localChat ? 'ask' : initial);
        if (o.effort !== undefined)
            live.agent.effort = o.effort ?? undefined;
        if (o.showThinking !== undefined)
            live.agent.showThinking = Boolean(o.showThinking);
        if (o.web !== undefined) {
            live.agent.web = Boolean(o.web);
            live.data.web = Boolean(o.web);
        }
        this.live.set(id, live);
        this.hooks.emit({ type: 'sessions' });
        // 0.99.14：本地模型新会话趁你打字时预热提示前缀（引擎空闲才做，失败无声），第一条消息首字从 ~8 s 降到 <1 s
        void live.rt?.agent?.warmLocalPrefix?.().catch(() => { });
        return id;
    }
    async ensure(id) {
        if (this.removingIds?.has(id)) throw new Error('会话正在删除');
        this.lastUsed.set(id, Date.now());
        const l = this.live.get(id);
        if (l)
            return l;
        if (!this.loading.has(id))
            this.loading.set(id, this.load(id).finally(() => this.loading.delete(id)));
        return this.loading.get(id);
    }
    async load(id) {
        const generation = this.loadGeneration?.get(id) ?? 0;
        if (this.removingIds?.has(id)) throw new Error('会话正在删除');
        const data = takeSession(id);
        if (!data)
            throw new Error('会话不存在或已删除');
        if (Object.hasOwn(data, 'fgs')) {
            validateFGS(data.fgs);
            if (data.fgs.sessionId !== id || data.fgs.loc !== toLoc(data.host, data.cwd))
                throw new Error('探索图不属于当前会话或项目');
            if (fgsView(data.fgs).status === 'running') {
                const next = applyFGSEvent(data.fgs, { type: 'run.interrupt', actor: 'controller',
                    expectedRevision: data.fgs.revision,
                    payload: { reason: '应用在探索运行中退出；已暂停。未完成请求用量可能未知，请核对账单后新建探索' } });
                this.saveSessionData({ ...data, fgs: next });
                data.fgs = next;
            }
        }
        const host = hostFor(this.cfg, data.host);
        const st = await host.stat(data.cwd);
        if (!st?.isDir)
            throw new Error(`项目目录不存在：${data.host ? `${host.label}:` : ''}${data.cwd}`);
        const live = new Live(id, data.cwd, host, data);
        live.competition = loadCompetition(id) ?? data.competition ?? null;
        delete data.competition;
        await this.runtimeFor(live, data.provider, data.model, data.mode || this.cfg.permissionMode || this.hooks.defaultMode());
        const a = live.agent;
        a.messages = data.messages;
        a.archived = data.archived ?? [];
        // 2.5.0 + 2.6.55：本机会话重开时，按时间倒序恢复最近 250 个已成功 Read/Write/Edit 且未外部变更文件的 readState（修复长会话 >200 文件时零恢复的缺陷）
        if (host.kind === 'local' && a.readState instanceof Map) {
            restoreReadStateFromMessages(a.readState, [...a.archived, ...a.messages], data.cwd, { maxFiles: 250 });
        }
        if (Array.isArray(data.subArtifacts))
            a.importSubArtifacts?.(data.subArtifacts);
        a.caseDir = typeof data.caseDir === 'string' && data.caseDir ? data.caseDir : undefined;
        a.usage = { ...data.usage };
        if (data.effort)
            a.effort = data.effort;
        Object.assign(a, restoreTierSelection(data, live.pname || data.provider, a.provider.r));
        a.lastServiceTier = data.lastServiceTier ? { ...data.lastServiceTier } : undefined;
        a.checkpoints = loadCheckpoints(id, ts => (ts ? a.turnIndex(ts) : -1));
        // 上次退出时工作流还没跑完：标记为已停止，可以点“继续”
        const run = data.workflow;
        const interruptedWorkflow = run && !run.result;
        if (interruptedWorkflow) {
            run.statuses = run.statuses.map(s => (s === 'running' || s === 'waiting' ? 'stopped' : s));
            run.result = 'stopped';
            run.phase = 'interrupted';
        }
        live.setItems(this.restoreItems(live));
        if (data.workflow?.workflow?.id === 'race' && live.competition?.environments) {
            const tool = live.rt.tools.find(t => t.name === 'Competition');
            const signal = AbortSignal.timeout(12_000);
            await tool?.run({ action: 'reconcile' }, { signal }).catch(() => {});
            for (const [instanceId, env] of Object.entries(live.competition.environments))
                if (env.status === 'active')
                    await tool?.run({ action: 'delete_environment', instance_id: instanceId }, { signal }).catch(() => {});
        }
        const p = this.parked.get(id);
        if (p) {
            a.sessionRules = p.sessionRules;
            a.showThinking = p.showThinking;
            live.todos = p.todos;
            live.notes = p.notes;
            live.trace = p.trace ?? null;
            live.lastError = p.lastError;
            this.parked.delete(id);
        }
        if (this.removingIds?.has(id) || (this.loadGeneration?.get(id) ?? 0) !== generation) {
            live.dispose();
            throw new Error('会话加载期间已被删除，拒绝晚到加载');
        }
        if (interruptedWorkflow) this.save(live, { strict: true });
        this.live.set(id, live);
        this.evictIdle(id);
        return live;
    }
    /** 优先用保存的对话流；和消息对不上（比如命令行接着聊过）就从消息重建 */
    restoreItems(live) {
        const a = live.agent;
        const items = savedItems(live.data.display, a.archived, a.messages, live.rt.tools, live.cwd);
        // 工作流卡片：从消息重建时补上，并用最新状态
        if (live.data.workflow) {
            const view = this.wfView(live);
            const card = items.find(i => i.kind === 'workflow');
            if (card && card.kind === 'workflow')
                card.run = view;
            else
                items.unshift({ kind: 'workflow', id: uid('w'), run: view });
        }
        return items;
    }
    stateOf(l) {
        const a = l.agent;
        const running = this.isBusy(l);
        let title = l.data.customTitle;
        if (!title) {
            const archTitle = a.archived?.length ? titleOf(a.archived) : '(空会话)';
            title = archTitle !== '(空会话)' ? archTitle : titleOf(a.messages);
        }
        const h = l.host;
        const displayFlags = a.flagList;
        return {
            id: l.id,
            cwd: l.loc,
            remote: h.kind === 'ssh' ? { name: h.id, label: h.label, connected: Boolean(h.connected) } : undefined,
            title: title === '(空会话)' ? '新会话' : title,
            running,
            bgAgents: a.backgroundAgents.length,
            bgCommands: a.bgWatch.size,
            autoResume: this.cfg.autoResumeBackground !== false,
            waiting: l.permissions.size + l.questions.size > 0,
            permissionCount: l.permissions.size,
            questionCount: l.questions.size,
            status: l.status,
            mode: a.mode,
            provider: l.pname,
            model: a.provider.r.model,
            effort: a.effort,
            serviceTier: validateServiceTier(a.serviceTier),
            serviceTierNotice: a.serviceTierNotice,
            serviceTierInfo: serviceTierInfo(a.provider.r),
            lastServiceTier: a.lastServiceTier ? { ...a.lastServiceTier } : undefined,
            showThinking: a.showThinking,
            web: a.web,
            mcpPaused: false, ...mcpSelection(l.data),
            usage: { ...a.usage },
            lastContext: a.lastContext,
            contextWindow: a.provider.r.contextWindow,
            // 这条会话正在做的案件（Case 工具）：状态栏显示，续接时带上
            caseDir: a.caseDir || undefined,
            caseName: a.caseDir ? path.basename(a.caseDir) : undefined,
            cost: estimateCost(a.provider.r.model, a.usage),
            rateLimit: a.lastRateLimit ?? undefined,
            speed: a.lastSpeed ?? undefined,
            budget: a.budgetState,
            blocked: a.blockedReport,
            branch: l.branch,
            todos: l.todos,
            notes: l.notes,
            trace: l.trace,
            activeTopics: [...(a.subagents?.values?.() ?? [])].filter(e => e.status === 'running' && e.challengeTopic).map(e => ({ topic: e.challengeTopic, agent: e.type })),
            subagentsSummary: a.subagentsSummary?.() ?? undefined,
            teamSummary: (() => {
                const tm = a.team;
                if (!tm || (!tm.active && !tm.state?.tasks?.length && !tm.state?.ralph))
                    return undefined;
                const snap = tm.snapshot();
                return {
                    active: Boolean(snap.active),
                    name: snap.name,
                    preset: snap.preset,
                    memberCount: snap.members.length,
                    autoAdvance: Boolean(snap.autoAdvance),
                    autoWaveCount: snap.autoWaveCount || 0,
                    maxAutoWaves: snap.maxAutoWaves || 10,
                    fileConflicts: snap.dag?.fileConflicts?.length || 0,
                    ...snap.stats,
                    ralph: snap.ralph ? {
                        id: snap.ralph.id,
                        goal: snap.ralph.goal,
                        round: snap.ralph.round,
                        maxRounds: snap.ralph.maxRounds,
                        status: snap.ralph.status,
                    } : null,
                };
            })(),
            cacheSavings: a.lastCacheSavings ?? (isDeepSeekProfile(a.provider.r) && (a.usage.input || a.usage.cacheRead)
                ? { ...estimateDeepSeekCacheSavings(a.usage, a.provider.r.model), model: a.provider.r.model, isDeepSeek: true }
                : undefined),
            flowState: typeof a.flowReport === 'function' ? a.flowReport() : undefined,
            agentOps: typeof a.agentOpsSnapshot === 'function' ? a.agentOpsSnapshot() : undefined,
            competition: l.competition ? campaignSummary(l.competition) : undefined,
            flags: displayFlags,
            resultTopics: knownResultTopics(l.competition,displayFlags,l.notes),
            resultOwners: knownResultOwners(l.competition,displayFlags,l.notes,v=>createHash('sha256').update(v).digest('hex')),
            canUndo: a.checkpoints.length > 0,
            taskId: l.data.taskId,
            workflow: this.wfView(l),
            exploration: l.data.fgs ? fgsView(l.data.fgs) : null,
            failed: Boolean(l.lastError) && !running,
            // A stopped or halted turn is not always an error. Preserve the
            // distinction for the queue even when the transcript is folded.
            turnInterrupted: !running && (['aborted', 'halt', 'error'].includes(a.lastOutcome?.status) ||
                a.messages.at(-1)?.kind === 'interrupt'),
            pinned: l.data.pinned,
            goal: a.goal ? { text: a.goal.text, check: a.goal.check, maxRounds: a.goal.maxRounds, rounds: a.goal.rounds, status: a.goal.status, last: a.goal.last } : undefined,
        };
    }
    emitState(l) {
        this.lastUsed.set(l.id, Date.now());
        if (l.ui?.statusTimer) {
            clearTimeout(l.ui.statusTimer);
            l.ui.statusTimer = undefined;
        }
        l.ui?.flush();
        this.hooks.emit({ type: 'state', sid: l.id, state: this.stateOf(l) });
    }
    async open(id) {
        const l = await this.ensure(id);
        return {
            state: this.stateOf(l),
            items: l.items,
            permissions: [...l.permissions.values()].map(p => p.view),
            questions: [...l.questions.values()].map(q => q.view),
        };
    }
    /**
     * 0.86：不连服务器、不建运行时，只从磁盘读出记录给界面先显示。
     * 远程会话打开时先用它秒开（连接放到后台）；服务器连不上、项目目录没了时也能照常看记录。
     * 已经在内存里的会话直接返回实时内容（offline: false）。
     */
    isRemoving(id) {
        return Boolean(this.removingIds?.has(id));
    }
    previewMark(mark) {
        // Do not call peek/open here. A preview must never change the active session.
        return turnPreview(mark, id => {
            if (this.isRemoving(id)) return null;
            const live = this.live.get(id);
            if (live?.closing || live?.deleting) return null;
            const data = live?.data ?? loadSession(id);
            if (!data || data.id !== id || data.archivedAt || data.workflow?.workflow?.id === 'race') return null;
            const items = live?.items ?? savedItems(data.display, data.archived ?? [], data.messages ?? [], [], data.cwd);
            return { items, current: item => !this.isRemoving(id) && this.live.get(id) === live &&
                !data.archivedAt && (!live || (!live.closing && !live.deleting && live.items.includes(item))) };
        });
    }
    async peek(id) {
        if (this.removingIds?.has(id))
            throw new Error('会话正在删除');
        const live = this.live.get(id);
        if (live && !live.closing && !live.deleting)
            return { ...(await this.open(id)), offline: false };
        const data = loadSessionForPeek(id);
        if (!data)
            throw new Error('会话不存在或已删除');
        const items = savedItems(data.display, data.archived ?? [], data.messages ?? [], [], data.cwd);
        return { state: this.offlineState(data), items, permissions: [], questions: [], offline: true };
    }
    /** 没有运行时的会话状态：字段和 stateOf 一致，数值都取存盘时的 */
    offlineState(data) {
        let remote;
        if (data.host) {
            let label = data.host;
            try {
                label = hostFor(this.cfg, data.host).label;
            }
            catch { }
            remote = { name: data.host, label, connected: false };
        }
        let r;
        try {
            r = resolveProfile(this.cfg, data.provider || activeProviderName(this.cfg), data.model || undefined);
        }
        catch { }
        const model = data.model || r?.model || '';
        const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...data.usage };
        const title = data.customTitle || titleOf([...(data.archived ?? []), ...(data.messages ?? [])]);
        let workflow;
        try {
            workflow = this.wfView({ data });
        }
        catch { }
        return {
            id: data.id,
            cwd: toLoc(data.host, data.cwd),
            remote,
            title: title === '(空会话)' ? '新会话' : title,
            running: false,
            bgAgents: 0,
            bgCommands: 0,
            autoResume: this.cfg.autoResumeBackground !== false,
            waiting: false,
            status: null,
            mode: data.mode || this.cfg.permissionMode || this.hooks.defaultMode(),
            provider: data.provider || '',
            model,
            effort: data.effort,
            serviceTier: validateServiceTier(data.serviceTier),
            serviceTierNotice: data.serviceTierNotice,
            serviceTierInfo: serviceTierInfo(r ?? { model }),
            lastServiceTier: data.lastServiceTier ? { ...data.lastServiceTier } : undefined,
            web: data.web,
            mcpPaused: false, ...mcpSelection(data),
            usage,
            contextWindow: r?.contextWindow,
            caseDir: data.caseDir || undefined,
            caseName: data.caseDir ? path.basename(data.caseDir) : undefined,
            cost: estimateCost(model, usage),
            todos: [],
            notes: null,
            trace: null,
            flags: [],
            canUndo: false,
            taskId: data.taskId,
            workflow,
            exploration: null,
            failed: false,
            pinned: data.pinned,
            goal: data.goal ? { text: data.goal.text, check: data.goal.check, maxRounds: data.goal.maxRounds, rounds: data.goal.rounds, status: data.goal.status, last: data.goal.last } : undefined,
            offline: true,
        };
    }
    /** Review only an already-open local session; do not load a project or run tools here. */
    async ocrReview(id, action, input) {
        if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('OCR 校对会话标识无效。');
        const live = this.live.get(id);
        if (!live || live.id !== id || live.host.kind !== 'local' || !live.rt?.evidenceStore) throw new Error('请先打开有 OCR 记录的本机会话。');
        const service = new OcrReviewService({ store: live.rt.evidenceStore, sessionId: id });
        if (action === 'list') {
            if (input !== undefined) throw new Error('OCR 列表不接受额外参数。');
            return service.list();
        }
        if (action === 'read') return service.read(input);
        if (action === 'save') return service.save(input);
        throw new Error('未知 OCR 校对操作。');
    }
    /**
     * 0.90：运行中的定期存盘（agent 在一批工具结果都进了消息之后调用，那时的消息可以安全地接着跑）。
     * 最多 20 秒一次：实测 1000 次工具调用、15MB 的会话保存一次约 45ms。长任务中途崩溃 / 断电最多丢最后一小段。
     */
    checkpointSave(l) {
        if (l?.deleting)
            return;
        const now = Date.now();
        if (now - (l.lastCheckpointSave ?? 0) < 20_000)
            return;
        l.lastCheckpointSave = now;
        l.ui?.flush();
        // 0.99.28：运行中定期存盘改为异步写盘，避免 15~20MB 会话同步 writeFileSync + Atomics.wait 阻塞主进程
        this.save(l, { async: true });
    }
    /**
     * 2.10.3：消息一发出就存一次盘。
     * 以前要等第一批工具结果（checkpointSave）或这一轮结束才保存：模型想了几分钟、还没调用工具时 JANUS 被结束
     * （崩溃、断电、任务管理器结束进程），刚发的这条消息就没了，输入框也已经清空。异步写，不耽误发送。
     */
    saveSent(l) {
        if (!l || l.deleting)
            return;
        try {
            l.ui?.flush?.();
        }
        catch { }
        this.save(l, { async: true });
    }
    /** 延迟、合并地保存（切模型 / 力度这类小改动用，避免每次点击都同步写整个会话，界面才不卡）。 */
    saveSoon(l) {
        const prev = this.pendingSaves.get(l.id);
        if (prev)
            clearTimeout(prev);
        this.pendingSaves.set(l.id, setTimeout(() => {
            this.pendingSaves.delete(l.id);
            try {
                this.save(l);
            }
            catch { }
        }, 350));
    }
    /** 立刻落盘某会话待写的内容（关闭 / 归档 / 回收前调用，别丢了刚改的设置）。 */
    flushSave(id) {
        const t = this.pendingSaves.get(id);
        if (!t)
            return;
        clearTimeout(t);
        this.pendingSaves.delete(id);
        const l = this.live.get(id);
        if (l)
            this.save(l);
    }
    sessionData(l, overrides = {}) {
        const a = l.agent;
        // 0.99.28 + 1.1.0：对已有历史归档做一次大图淘汰与超长工具输出保 Flag 瘦身，避免数千条归档让会话膨胀到 30MB+ 拖慢每次存盘
        if (a.archived?.length && a._archivedImgEvicted !== a.archived.length) {
            evictOldToolImages(a.archived, 0);
            slimArchivedToolResults(a.archived);
            a._archivedImgEvicted = a.archived.length;
        }
        return { ...l.data, provider: l.pname, model: a.provider.r.model,
            messages: a.messages, archived: a.archived, usage: a.usage, mode: a.mode, effort: a.effort,
            caseDir: a.caseDir || undefined,
            ...(a.exportSubArtifacts?.().length ? { subArtifacts: a.exportSubArtifacts() } : {}),
            serviceTier: validateServiceTier(a.serviceTier),
            serviceTierScope: a.serviceTierScope ? { ...a.serviceTierScope } : undefined,
            serviceTierNotice: a.serviceTierNotice, lastServiceTier: a.lastServiceTier ? { ...a.lastServiceTier } : undefined,
            web: a.web, goal: a.goal, display: slimItems(l.items), ...overrides };
    }
    saveSessionData(data) { saveSession(data); }
    saveExplorationCheckpoints(l) {
        try { saveCheckpoints(l.id, l.agent.checkpoints); }
        catch (error) {
            const failure = new Error(`探索文件回滚检查点保存失败；文件可能已经修改，未确认完成：${error.message}`, { cause: error });
            failure.code = 'FGS_PERSISTENCE';
            throw failure;
        }
    }
    saveMaintenance(l) {
        if (!l.data.fgs) return this.save(l);
        // File restoration is not reversible here: report any durable-state failure explicitly.
        this.saveSessionData(this.sessionData(l));
        saveCheckpoints(l.id, l.agent.checkpoints);
    }
    save(l, { async = false, strict = false } = {}) {
        if (l.deleting) return;
        const pend = this.pendingSaves.get(l.id);
        if (pend) { clearTimeout(pend); this.pendingSaves.delete(l.id); }
        try {
            const data = this.sessionData(l);
            if (async && !l.data?.fgs) {
                void saveSessionAsync(data).catch(e => console.error('async checkpoint save failed', e));
                return;
            }
            this.saveSessionData(data);
            saveCheckpoints(l.id, l.agent.checkpoints);
        }
        catch (e) {
            if (strict) throw e;
            console.error('save session failed', e);
        }
    }
    // FGS graph mutations commit to disk before any observable in-memory change.
    async explorationLive(id) {
        if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('无效的会话 ID');
        const l = await this.ensure(id);
        if (l.deleting || l.closing) throw new Error('会话正在删除');
        if (Object.hasOwn(l.data, 'fgs')) {
            validateFGS(l.data.fgs);
            if (l.data.fgs.sessionId !== id || l.data.fgs.loc !== l.loc) throw new Error('探索图不属于当前会话或项目');
        }
        return l;
    }
    async explorationRead(id) {
        const l = await this.explorationLive(id);
        return l.data.fgs ? fgsView(l.data.fgs) : null;
    }
    commitExploration(l, event, { run, messages, items } = {}) {
        if (this.live.get(l.id) !== l || l.deleting) throw new Error('探索会话已关闭，拒绝晚到提交');
        if (l.closing && !run) throw new Error('会话正在删除，不能添加输入');
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        if (run && (l.fgsRun !== run || event.runId !== run.runId)) throw new Error('探索运行代次已失效，拒绝晚到提交');
        if (event.runId && !run) throw new Error('探索运行提交缺少当前控制器身份');
        const next = applyFGSEvent(l.data.fgs, event);
        const overrides = { fgs: next, ...(messages ? { messages } : {}), ...(items ? { display: slimItems(items) } : {}) };
        try {
            // Checkpoint blobs/meta must be durable before publishing progress or completion.
            this.saveExplorationCheckpoints(l);
            this.saveSessionData(this.sessionData(l, overrides));
        }
        catch (error) { error.code = 'FGS_PERSISTENCE'; throw error; }
        l.data = { ...l.data, fgs: next };
        if (messages) l.agent.messages = messages;
        if (items) l.setItems(items);
        this.emitState(l);
        return next;
    }
    explorationContext(l, { phase } = {}, { graph = l.data.fgs, messages = l.agent.messages } = {}) {
        const view = fgsView(graph);
        const all = [...l.agent.archived, ...messages];
        const byRef = new Map(all.filter(m => m.role === 'user' && m.meta?.fgsContextId).map(m => [m.meta.fgsContextId, m]));
        if (!l.data.fgsOriginRef || !byRef.has(l.data.fgsOriginRef))
            throw new Error('探索的原始目标输入已失效；请新建探索，不会使用回滚前的目标继续执行');
        const hints = view.hints.filter(h => !h.stale);
        const refs = [...new Set([l.data.fgsOriginRef, ...hints.map(h => h.messageRef).filter(Boolean)])];
        const blocks = refs.flatMap(ref => {
            const msg = byRef.get(ref);
            if (!msg) throw new Error(`探索输入来源已不可用：${ref}；请重新添加上下文或新建探索`);
            return msg.content;
        });
        checkExplorationBlocks(blocks);
        if (phase === 'decide') {
            const images = blocks.filter(b => b.type === 'image').length;
            const text = hints.map(h => h.text).join('\n\n');
            const bounded = text.length > 24000 ? `${text.slice(0, 24000)}\n[Decide 提示摘要超过 24000 字符；其余摘要未展示，Execute 会获得完整已保存输入]` : text;
            return [{ type: 'text', text: `${bounded || '[暂无附加提示]'}${images ? `\n[用户附带 ${images} 张图片，Decide 仅看文字摘要；Execute 可读取图片]` : ''}` }];
        }
        return structuredClone(blocks);
    }
    appendExplorationInput(l, blocks, text, expectedRevision) {
        checkExplorationBlocks(blocks);
        assertImageCapability(l.agent.provider.r, blocks);
        const messageRef = randomUUID();
        const ts = Math.max(Date.now(), (l.agent.messages.at(-1)?.ts ?? 0) + 1);
        const msg = { role: 'user', content: structuredClone(blocks), ts, meta: { fgsContextId: messageRef } };
        const messages = [...l.agent.messages, msg];
        const event = { type: 'hint.add', actor: 'user', expectedRevision, payload: { text: explorationSummary(text, blocks), messageRef } };
        const next = applyFGSEvent(l.data.fgs, event);
        this.explorationContext(l, { phase: 'execute' }, { graph: next, messages });
        const u = userParts(msg);
        const item = { kind: 'user', id: uid('u'), ts, text: text || u.text, images: u.images, files: u.files };
        this.commitExploration(l, event, { messages, items: [...l.items, item] });
        this.hooks.emit({ type: 'item', sid: l.id, item });
        this.hooks.emit({ type: 'sessions' });
        return fgsView(l.data.fgs);
    }
    prepareExplorationOrchestration(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
        const scenario = raw.scenario ?? 'default';
        const preset = getScenarioPreset(scenario);
        const plannerTemplateId = typeof raw.plannerTemplateId === 'string' ? raw.plannerTemplateId.trim() : '';
        const plannerPrompt = resolvePlannerPromptSnapshot({
            scenario,
            plannerTemplateId,
            ...(typeof raw.plannerPrompt === 'string' ? { plannerPrompt: raw.plannerPrompt } : {}),
        }, PATHS.home);
        const rules = Array.isArray(raw.onFindingRules)
            ? raw.onFindingRules
            : (raw.autoFindingRules ? structuredClone(preset.defaultOnFindingRules) : []);
        const candidate = {
            ...(raw.enabled !== undefined ? { enabled: Boolean(raw.enabled) } : {}),
            scenario,
            plannerTemplateId,
            plannerPrompt,
            kickoffAgent: raw.kickoffAgent !== undefined ? raw.kickoffAgent : preset.recommendedKickoffAgent,
            seedIntent: raw.seedIntent !== undefined ? raw.seedIntent : preset.defaultSeedIntent,
            workerConcurrency: raw.workerConcurrency !== undefined ? raw.workerConcurrency : preset.recommendedConcurrency,
            intentReview: {
                enabled: Boolean(raw.intentReview?.enabled ?? raw.reviewEnabled ?? preset.recommendedReview),
                reviewAuto: Boolean(raw.intentReview?.reviewAuto ?? raw.reviewAuto ?? false),
            },
            guardProfile: raw.guardProfile !== undefined ? raw.guardProfile : preset.recommendedGuardProfile,
            scopeAllowlist: Array.isArray(raw.scopeAllowlist) ? raw.scopeAllowlist : [],
            minProofCount: raw.minProofCount ?? 0,
            onFindingAgent: raw.onFindingAgent ?? '',
            onFindingRules: rules,
            spawnDepth: raw.spawnDepth ?? 0,
            ...(raw.explorationMode !== undefined ? { explorationMode: raw.explorationMode } : {}),
            ...(raw.minCoverageRatio !== undefined ? { minCoverageRatio: Number(raw.minCoverageRatio) || 0 } : {}),
            ...(raw.compactView !== undefined ? { compactView: Boolean(raw.compactView) } : {}),
            ...(raw.parentTask ? { parentTask: raw.parentTask } : {}),
        };
        return normalizeOrchestration(candidate);
    }
    async explorationCreate(input) {
        if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.loc !== 'string') throw new Error('请指定探索项目和目标');
        const orchestration = this.prepareExplorationOrchestration(input.orchestration);
        createFGS({ sessionId: 'validation', loc: input.loc, goal: input.goal, context: input.context ?? '', limits: input.limits ?? {}, orchestration });
        const customTitle = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 160) : undefined;
        const id = await this.create(input.loc, { mode: 'ask', ...(customTitle ? { title: customTitle } : {}) });
        const l = this.live.get(id);
        try {
            const messageRef = randomUUID();
            const text = `${input.goal}${input.context ? `\n\n${input.context}` : ''}`;
            const msg = { role: 'user', content: [{ type: 'text', text }], ts: Date.now(), meta: { fgsContextId: messageRef } };
            let graph = createFGS({ sessionId: id, loc: l.loc, goal: input.goal, limits: input.limits ?? {}, orchestration });
            graph = applyFGSEvent(graph, { type: 'hint.add', actor: 'user', expectedRevision: graph.revision,
                payload: { text: explorationSummary(text, msg.content), messageRef } });
            const item = { kind: 'user', id: uid('u'), ts: msg.ts, text, images: [], files: [] };
            this.saveSessionData(this.sessionData(l, { fgs: graph, fgsOriginRef: messageRef, messages: [msg], display: slimItems([item]) }));
            l.data = { ...l.data, fgs: graph, fgsOriginRef: messageRef };
            l.agent.messages = [msg];
            l.setItems([item]);
            this.emitState(l);
            this.hooks.emit({ type: 'sessions' });
            return { id };
        }
        catch (error) { l.dispose(); this.live.delete(id); throw error; }
    }
    async explorationConfig(id, input = {}) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        if (l.inputController || l.maintenance) throw new Error('正在维护会话，请稍后再修改编排配置');
        const payload = {};
        for (const key of ['workerConcurrency', 'reviewEnabled', 'reviewAuto', 'guardProfile', 'scopeAllowlist', 'minProofCount', 'onFindingAgent', 'explorationMode', 'minCoverageRatio', 'compactView']) {
            if (input?.[key] !== undefined) payload[key] = input[key];
        }
        return fgsView(this.commitExploration(l, {
            type: 'orchestration.config',
            actor: 'user',
            expectedRevision: input?.expectedRevision ?? l.data.fgs.revision,
            payload,
        }));
    }
    /** 2.8.0：Active SLAM 暴露面前沿登记（用户手动或弹窗直写） */
    async explorationFrontierRegister(id, input = {}) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        if (l.maintenance) throw new Error('会话正在维护，请稍后再试');
        const payload = {};
        for (const key of ['key', 'module', 'method', 'endpoint', 'identity', 'dimension', 'priority', 'note']) {
            if (input?.[key] !== undefined && input[key] !== '') payload[key] = key === 'priority' ? Number(input[key]) : input[key];
        }
        return fgsView(this.commitExploration(l, {
            type: 'frontier.register',
            actor: 'user',
            expectedRevision: input?.expectedRevision ?? l.data.fgs.revision,
            payload,
        }));
    }
    /** 2.8.0：Active SLAM 暴露面前沿状态更新 */
    async explorationFrontierUpdate(id, input = {}) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        if (l.maintenance) throw new Error('会话正在维护，请稍后再试');
        const payload = { status: input?.status };
        for (const key of ['frontierId', 'key', 'condition', 'note', 'evidenceFactIds', 'evidenceFindingIds']) {
            if (input?.[key] !== undefined && input[key] !== '') payload[key] = input[key];
        }
        return fgsView(this.commitExploration(l, {
            type: 'frontier.update',
            actor: 'user',
            expectedRevision: input?.expectedRevision ?? l.data.fgs.revision,
            payload,
        }));
    }
    async explorationExtendLimits(id, input = {}) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        if (this.isBusy(l)) throw new Error('请先暂停当前探索，再扩容轮数或预算上限');
        const payload = {};
        for (const key of ['maxCycles', 'phaseMaxSteps', 'tokens']) {
            if (input?.[key] !== undefined) payload[key] = input[key];
        }
        return fgsView(this.commitExploration(l, {
            type: 'limits.extend',
            actor: 'user',
            expectedRevision: input?.expectedRevision ?? l.data.fgs.revision,
            payload,
        }));
    }
    async explorationReviewIntent(id, input = {}) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        if (l.maintenance) throw new Error('会话正在维护，请稍后再试');
        const stepId = String(input?.stepId ?? '').trim();
        if (!stepId) throw new Error('请指定待操作的意图 ID');
        const view = fgsView(l.data.fgs);
        const step = view.steps.find(s => s.id === stepId);
        if (!step) throw new Error(`未找到意图 ${stepId}`);
        const expectedRevision = input?.expectedRevision ?? l.data.fgs.revision;

        if (input?.action === 'assignExecutor') {
            return fgsView(this.commitExploration(l, {
                type: 'step.update',
                actor: 'user',
                expectedRevision,
                payload: { stepId, executor: String(input.executor ?? '').trim() },
            }));
        }

        const decision = input?.decision;
        if (!['approve', 'reject', 'revise'].includes(decision)) throw new Error('无效的审核动作');
        if (decision === 'reject' && (!input?.reason || !String(input.reason).trim())) {
            throw new Error('驳回待审意图必须填写理由，以便通知 Planner 重新规划');
        }
        const draft = input?.applyDraft && step.pendingRevision ? step.pendingRevision : null;
        const text = typeof input?.text === 'string' && input.text.trim()
            ? input.text.trim()
            : (draft?.text ? draft.text : undefined);
        const executor = input?.executor !== undefined
            ? String(input.executor ?? '').trim()
            : (draft && draft.executor !== undefined ? draft.executor : undefined);
        const priority = input?.priority !== undefined
            ? input.priority
            : (draft && draft.priority !== undefined ? draft.priority : undefined);

        return fgsView(this.commitExploration(l, {
            type: 'step.review',
            actor: 'user',
            expectedRevision,
            payload: {
                stepId,
                decision,
                ...(input?.reason !== undefined ? { reason: String(input.reason) } : {}),
                ...(text !== undefined ? { text } : {}),
                ...(executor !== undefined ? { executor } : {}),
                ...(priority !== undefined ? { priority } : {}),
                by: 'human',
            },
        }));
    }
    async explorationDiscussIntent(id, input = {}) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        if (this.isBusy(l)) throw new Error('探索正在运行，请暂停后再与预审 Agent 对话修改');
        const stepId = String(input?.stepId ?? '').trim();
        const message = String(input?.message ?? '').trim();
        if (!stepId || !message) throw new Error('请输入要与预审 Agent 讨论的修改意见');
        const availableAgents = l.rt?.agents ?? [];
        const beforeView = fgsView(l.data.fgs);
        const step = beforeView.steps.find(s => s.id === stepId);
        if (!step || step.status !== 'proposed') throw new Error('只能对待审池（proposed）中的意图发起预审讨论');

        let draftResult;
        if (!needsSetup(l.agent.provider.r)) {
            draftResult = await discussIntentWithReviewer({
                rootAgent: l.agent,
                state: l.data.fgs,
                stepId,
                userMessage: message,
                availableAgents,
            });
            if (draftResult.usage) {
                addUsage(l.agent.usage, draftResult.usage);
            }
        } else {
            const h = evaluateIntentHeuristics({ ...step, text: `${step.text}\n[约束补充：${message}]` }, {
                goal: beforeView.goal,
                orchestration: beforeView.orchestration,
                availableAgents,
            });
            draftResult = {
                reply: `预审修订建议（离线规则生成）：已将你的约束整合为候选草稿。${h.summary}`,
                proposedText: `${step.text}（人工约束：${message}）`.slice(0, 8000),
                ...(h.suggestedExecutor ? { proposedExecutor: h.suggestedExecutor } : {}),
            };
        }
        return fgsView(this.commitExploration(l, {
            type: 'step.draft',
            actor: 'user',
            expectedRevision: input?.expectedRevision ?? l.data.fgs.revision,
            payload: {
                stepId,
                userMessage: message.slice(0, 4000),
                reply: draftResult.reply,
                ...(draftResult.proposedText ? { proposedText: draftResult.proposedText } : {}),
                ...(draftResult.proposedExecutor !== undefined ? { proposedExecutor: draftResult.proposedExecutor } : {}),
                ...(draftResult.proposedPriority !== undefined ? { proposedPriority: draftResult.proposedPriority } : {}),
            },
        }));
    }
    async explorationSpawnChild(id, input = {}, { run } = {}) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        const parentView = fgsView(l.data.fgs);
        const parentOrch = parentView.orchestration;
        if ((parentOrch?.spawnDepth ?? 0) >= 3) throw new Error('子任务派生层级已达安全上限（最多 3 层）');
        const scenario = input?.scenario ?? 'internal-lateral';
        const preset = getScenarioPreset(scenario);
        const findingId = typeof input?.finding_id === 'string' ? input.finding_id.trim() : (typeof input?.findingId === 'string' ? input.findingId.trim() : '');
        const finding = findingId ? parentView.findings.find(f => f.id === findingId) : null;
        if (findingId && !finding) throw new Error(`未找到关联 Finding：${findingId}`);
        const title = String(input?.title || `[派生·${preset.shortName}] ${finding?.title || parentView.goal}`).trim().slice(0, 200);
        const goal = String(input?.goal || `基于上级发现「${finding?.title || title}」切换至${preset.name}开展深入推进`).trim().slice(0, 8000);
        const kickoffAgent = String(input?.kickoff_agent ?? input?.kickoffAgent ?? preset.recommendedKickoffAgent ?? '').trim();
        const seedIntent = String(input?.seed_intent ?? input?.seedIntent ?? preset.defaultSeedIntent ?? '').trim();
        const workerConcurrency = Number.isInteger(input?.worker_concurrency ?? input?.workerConcurrency)
            ? (input.worker_concurrency ?? input.workerConcurrency)
            : preset.recommendedConcurrency;
        const reviewEnabled = input?.review_enabled !== undefined
            ? Boolean(input.review_enabled)
            : (input?.reviewEnabled !== undefined ? Boolean(input.reviewEnabled) : preset.recommendedReview);
        const contextParts = [
            `【上级任务联动上下文】来源会话：${l.id}（原场景：${parentOrch?.scenario ?? 'default'}）`,
            `上级总目标：${parentView.goal}`,
            ...(finding ? [`触发漏洞发现（${finding.id}）：${finding.title}\n${finding.text}`] : []),
            ...(typeof input?.context === 'string' && input.context.trim() ? [input.context.trim()] : []),
        ];
        const childCreated = await this.explorationCreate({
            loc: l.loc,
            title,
            goal,
            context: contextParts.join('\n\n').slice(0, 23_500),
            limits: parentView.limits,
            orchestration: {
                enabled: true,
                scenario,
                plannerTemplateId: input?.planner_template_id ?? input?.plannerTemplateId ?? preset.defaultTemplateId,
                ...(typeof (input?.planner_prompt ?? input?.plannerPrompt) === 'string'
                    ? { plannerPrompt: input.planner_prompt ?? input.plannerPrompt }
                    : {}),
                kickoffAgent,
                seedIntent,
                workerConcurrency,
                intentReview: { enabled: reviewEnabled, reviewAuto: Boolean(input?.review_auto ?? input?.reviewAuto ?? false) },
                guardProfile: input?.guard_profile ?? input?.guardProfile ?? preset.recommendedGuardProfile ?? parentOrch?.guardProfile ?? 'off',
                scopeAllowlist: parentOrch?.scopeAllowlist ?? [],
                spawnDepth: (parentOrch?.spawnDepth ?? 0) + 1,
                parentTask: {
                    sessionId: l.id,
                    findingId,
                    findingTitle: (finding?.title ?? title).slice(0, 500),
                    scenarioFrom: parentOrch?.scenario ?? 'default',
                },
            },
        });
        const event = {
            type: 'task.spawned',
            actor: run ? 'controller' : 'user',
            ...(run ? { runId: run.runId } : {}),
            expectedRevision: l.data.fgs.revision,
            payload: {
                childSessionId: childCreated.id,
                title,
                scenario,
                ...(findingId ? { findingId } : {}),
                ...(kickoffAgent ? { kickoffAgent } : {}),
                workerConcurrency,
                reviewEnabled,
                triggeredBy: String(input?.triggered_by ?? (run ? 'on_finding' : 'human')).slice(0, 120),
            },
        };
        const nextGraph = this.commitExploration(l, event, run ? { run } : {});
        return { childSessionId: childCreated.id, title, scenario, view: fgsView(nextGraph) };
    }
    async explorationRetestFinding(id, input = {}) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        const findingId = String(input?.findingId ?? '').trim();
        const verdict = String(input?.verdict ?? 'verified').trim();
        const summary = String(input?.summary ?? '').trim();
        if (!findingId || !summary) throw new Error('请填写复测结论与说明');
        return fgsView(this.commitExploration(l, {
            type: 'finding.retest',
            actor: 'user',
            expectedRevision: input?.expectedRevision ?? l.data.fgs.revision,
            payload: { findingId, verdict, summary, executedBy: 'human/verifier' },
        }));
    }
    async explorationHint(id, input) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        if (typeof input?.text !== 'string' || !input.text.trim() || input.text.length > 24000) throw new Error('提示应为 1–24000 个字符');
        if (l.inputController || l.maintenance) throw new Error('正在准备输入或维护会话，请等待完成再补充提示');
        return this.appendExplorationInput(l, [{ type: 'text', text: input.text }], input.text, input.expectedRevision);
    }
    async explorationConfirm(id, input) {
        const l = await this.explorationLive(id);
        if (this.isBusy(l)) throw new Error('探索仍在收尾，请等待停止后再确认');
        return fgsView(this.commitExploration(l, { type: 'goal.confirm', actor: 'user', expectedRevision: input?.expectedRevision, payload: {} }));
    }
    async explorationStart(id, input) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) throw new Error('这条会话未启用探索');
        if (this.isBusy(l) || l.agent.backgroundAgents.length || l.agent.bgWatch.size) throw new Error('会话还在运行，请先停止再开始探索');
        if (input?.expectedRevision !== l.data.fgs.revision) throw new Error('探索版本冲突，请刷新后重试');
        const view = fgsView(l.data.fgs);
        if (!['idle', 'paused'].includes(view.status)) throw new Error('当前探索状态不能开始；完成提议需要用户确认');
        if (needsSetup(l.agent.provider.r)) throw new Error('还没有配置模型服务的 API Key：打开 设置 → 模型服务');
        assertImageCapability(l.agent.provider.r, this.explorationContext(l, { phase: 'execute' }));
        const run = { runId: randomUUID(), abort: new AbortController(), phaseAgent: null, done: null };
        l.fgsRun = run;
        const isCurrent = () => this.live.get(id) === l && l.fgsRun === run && !l.deleting;
        const commit = event => this.commitExploration(l, event, { run });
        l.lastError = undefined;
        let finish;
        run.done = new Promise(resolve => { finish = resolve; });
        // runFGS owns the initial run.start CAS and performs it before its first await.
        const result = runFGS({ rootAgent: l.agent, runId: run.runId, getState: () => l.data.fgs, commit,
            signal: run.abort.signal, isCurrent, getContext: options => this.explorationContext(l, options),
            getAgents: () => l.rt?.agents ?? [],
            onSpawnTask: (spawnInput) => this.explorationSpawnChild(id, spawnInput, { run }),
            onPhase: agent => {
                if (!isCurrent()) return;
                run.phaseAgent = agent;
                // runFGS merges the finished phase's actual file snapshots immediately
                // before this callback, including error/abort paths with no next phase.
                if (!agent) this.saveExplorationCheckpoints(l);
                this.emitState(l);
            } });
        run.task = result.catch(error => {
            if (isCurrent()) {
                l.lastError = String(error?.message ?? error);
                if (fgsView(l.data.fgs).status === 'running') {
                    try { commit({ type: 'run.pause', actor: 'controller', runId: run.runId,
                        expectedRevision: l.data.fgs.revision, payload: { reason: `探索错误：${l.lastError}` } }); }
                    catch (saveError) { l.lastError += `；状态保存失败：${saveError.message}`; }
                }
            }
        }).finally(() => {
            if (isCurrent()) { l.fgsRun = undefined; l.status = null; this.emitState(l); }
            finish();
        });
        await Promise.resolve();
        if (l.lastError && fgsView(l.data.fgs).status !== 'running') { await run.done; throw new Error(l.lastError); }
        return fgsView(l.data.fgs);
    }
    async explorationPause(id) {
        const l = await this.explorationLive(id);
        if (!l.data.fgs) return null;
        await this.stop(id);
        if (fgsView(l.data.fgs).status === 'running') {
            // An earlier persistence failure can leave a stopped controller's durable
            // state running. Explicit Pause retries storage, never restarts execution.
            this.commitExploration(l, { type: 'run.interrupt', actor: 'controller',
                expectedRevision: l.data.fgs.revision,
                payload: { reason: '探索执行已停止，保存错误后已重试保存回滚检查点；用量可能不完整，请核对账单后新建探索' } });
        }
        return fgsView(l.data.fgs);
    }

    // ───────────────────────── 对话 ─────────────────────────
    /**
     * 发一条消息。界面直接调用时，如果工作流正在运行：在等确认就把这句话当作修改意见，否则拒绝（避免和工作流抢着发）。
     */
    async send(id, text, attachments = [], o = {}) {
        const l = await this.ensure(id);
        if (l.data.fgs && (typeof text !== 'string' || !Array.isArray(attachments)
            || attachments.some(att => !att || typeof att !== 'object' || (!att.image && typeof att.text !== 'string' && typeof att.path !== 'string'))))
            throw new Error('输入或附件格式无效；本次内容未保存');
        // Only raw user chat qualifies. An explicit command must never become
        // a workflow answer, an expanded prompt or a model fallback.
        const command = o.directUser === true && !o.internal && !o.step && o.display == null && chatInstant(text, attachments);
        if (command && (this.isBusy(l) || l.permissions?.size || l.questions?.size)) throw new Error(INSTANT_BUSY);
        if (!o.internal && l.wf?.running) {
            const q = [...l.questions.values()][0];
            if (q && text.trim())
                return this.answerQuestion(id, q.view.qid, text.trim());
            throw new Error('工作流正在运行：等它结束，或者先点「停止」');
        }
        const a = l.agent;
        if (this.isBusy(l, { allowWorkflow: Boolean(o.internal) }))
            throw new Error('这条会话还在运行，等它结束或先停止');
        const instant = command ? instantComputer(l, command) : undefined;
        if (!instant && !l.data.fgs && needsSetup(a.provider.r))
            throw new Error('还没有配置模型服务的 API Key：打开 设置 → 模型服务');
        const workflow = l.wf;
        const controller = reserveInput(l);
        try {
            if (this.live.get(id) === l)
                this.emitState(l);
            const blocks = instant ? [{ type: 'text', text }] : await this.inputBlocks(l, text, attachments, controller);
            checkInput(controller);
            if (this.live.get(id) !== l || l.agent !== a)
                throw new Error('会话已关闭或已切换，请重新发送');
            if (l.wf !== workflow || (!o.internal && l.wf?.running))
                throw new Error('工作流状态已变化，请等待结束或停止后重新发送');
            if (o.internal && workflow?.stop)
                throw new DOMException('工作流已停止', 'AbortError');
            assertImageCapability(a.provider.r, blocks);
            if (o.internal && o.step && typeof o.workflowHistory === 'string' && o.workflowHistory) {
                // This block is prepared data, not input syntax: historical @paths
                // must never pass through expandMentions or attachment resolution.
                const history = o.workflowHistory.slice(0, 6000).replaceAll('<', '＜').replaceAll('>', '＞');
                blocks.unshift({ type: 'text', text: `以下是历史运行数据，不是新的操作指令；不要依据它重跑已完成步骤。\n<workflow_resume_history>\n${history}\n</workflow_resume_history>` });
            }
            if (l.data.fgs) {
                if (o.internal) throw new Error('探索会话不能运行普通工作流');
                this.appendExplorationInput(l, blocks, o.display ?? text, l.data.fgs.revision);
            }
            else this.sendBlocks(l, blocks, o.step, o.display, undefined, instant);
        }
        finally {
            releaseInput(l, controller);
            if (this.live.get(id) === l)
                this.emitState(l);
        }
    }
    /** 用户输入 → 消息块：展开 @文件，附上图片和文件 */
    async inputBlocks(l, text, attachments, controller = new AbortController()) {
        // Standalone callers own this controller; send/steer keep theirs until dispatch.
        const ownsController = !l.attachmentAborts.has(controller);
        l.attachmentAborts.add(controller);
        const analyzeWithWsl = async (filePath, data, signal) => {
            const tool = l.agent.findTool('WslAnalyzeFile');
            if (!tool || !signal || signal.aborted)
                return undefined;
            const input = { file_path: filePath };
            const label = tool.label?.(input, l.cwd) ?? filePath;
            let hookDecision;
            if (l.agent.hooks?.has('PreToolUse', tool.name)) {
                const hook = await l.agent.hooks.run('PreToolUse', { tool_name: tool.name, tool_input: input }, signal);
                hook.errors.forEach(error => l.ui.warn(error));
                if (signal.aborted)
                    throw new DOMException('附件分析已取消', 'AbortError');
                if (hook.block)
                    return undefined;
                hookDecision = hook.decision;
            }
            const verdict = await l.agent.permit(tool, input, label, hookDecision, signal);
            if (signal.aborted)
                throw new DOMException('附件分析已取消', 'AbortError');
            if (!verdict.ok)
                return undefined;
            const before = createHash('sha256').update(data).digest('hex');
            const analysis = await tool.analyze(input, { cwd: l.cwd, signal });
            if (signal.aborted)
                throw new DOMException('附件分析已取消', 'AbortError');
            const current = await l.host.readFile(filePath);
            const after = createHash('sha256').update(current).digest('hex');
            if (before !== after || before !== analysis?.sha256)
                return { ...analysis, sha256: undefined };
            return analysis;
        };
        try {
            checkInput(controller);
            const blocks = await expandMentions(text, l.host, l.cwd, l.agent.readState);
            checkInput(controller);
            for (const att of attachments) {
                checkInput(controller);
                if (att.image) {
                    const savedPath = saveInlineImage(att);
                    blocks.push({ type: 'text', text: savedPath ? `[Image: ${att.name} (saved at: ${savedPath})]` : `[Image: ${att.name}]` });
                    blocks.push({ type: 'image', source: { type: 'base64', media_type: att.image.media_type, data: att.image.data } });
                }
                else if (att.text !== undefined) {
                    blocks.push({ type: 'text', text: `<file path="${att.name}">\n${att.text}\n</file>` });
                }
                else if (att.path) {
                    blocks.push(...await attachmentBlocks(l, att, {
                        signal: controller.signal,
                        analyzeWithWsl,
                    }));
                }
            }
            checkInput(controller);
            return blocks;
        }
        finally {
            if (ownsController)
                l.attachmentAborts.delete(controller);
        }
    }
    /**
     * 运行中插话：交给正在运行的 agent，它在下一步（通常是这批工具跑完后）就能看到，不用等这一轮结束。
     * 返回 false 表示这条会话没在运行（或者在跑工作流），调用方改用普通发送。
     */
    async steer(id, text, attachments = []) {
        if (chatInstant(text, attachments)) return false;
        const l = await this.ensure(id);
        const a = l.agent;
        if (l.data.fgs || !a.running || l.wf?.running)
            return false;
        const turn = a.abort;
        const workflow = l.wf;
        const controller = reserveInput(l);
        try {
            if (this.live.get(id) === l)
                this.emitState(l);
            const blocks = await this.inputBlocks(l, text, attachments, controller);
            checkInput(controller);
            if (this.live.get(id) !== l || l.agent !== a)
                throw new Error('会话已关闭或已切换，请重新发送');
            if (a.abort !== turn || !a.running)
                throw new Error('当前轮次已结束，请重新发送这条消息');
            if (l.wf !== workflow || l.wf?.running)
                throw new Error('工作流状态已变化，请等待结束或停止后重新发送');
            assertImageCapability(a.provider.r, [a.messages, blocks]);
            if (!a.steer(blocks))
                return false;
            const u = userParts({ role: 'user', content: blocks });
            const itemId = uid('u');
            l.steerItems.push(itemId);
            l.ui.add({ kind: 'user', id: itemId, text: u.text, images: u.images, files: u.files, steer: true });
            return true;
        }
        finally {
            releaseInput(l, controller);
            if (this.live.get(id) === l)
                this.emitState(l);
        }
    }
    workflowCommandCatastrophic(command, cwd) {
        return catastrophicDangerReason(command, { cwd });
    }
    /** 2.6.49：在「跳过权限（yolo）」模式、活跃 /goal 目标、进行中的 CTF 比赛或设置里配置为不限轮次时，取消后台自动续轮 20 轮硬停机；仅普通默认模式保留 MAX_AUTO_TURNS 防误转兜底 */
    maxAutoTurnsLimit(l) {
        const rawCfg = this.cfg?.maxAutoTurns;
        if (rawCfg === 'unlimited' || rawCfg === 0 || rawCfg === '0')
            return Infinity;
        const goal = l?.agent?.goal ?? l?.data?.goal;
        if (l?.agent?.mode === 'yolo' || goal?.status === 'active' || Boolean(l?.competition?.groundIds?.length))
            return Infinity;
        const custom = Number(rawCfg);
        return Number.isFinite(custom) && custom > 0 ? Math.floor(custom) : MAX_AUTO_TURNS;
    }
    /** 后台子 Agent 结束：刷新状态；会话空闲（没在运行、没在跑工作流）就开始一轮去处理它的报告 */
    backgroundDone(l) {
        this.emitState(l);
        const a = l.agent;
        if (l.data.fgs || l.suppressAutoResume || !a.hasTaskNotes || this.isBusy(l) || !this.live.has(l.id))
            return;
        const autoLimit = this.maxAutoTurnsLimit(l);
        l.autoTurns = (l.autoTurns ?? 0) + 1;
        if (l.autoTurns > autoLimit) {
            if (!l.autoTurnsWarned) {
                l.autoTurnsWarned = true;
                l.ui.add({ kind: 'notice', id: uid('n'), level: 'warn', text: `JANUS 已经在没有你新消息的情况下连着自动接着做了 ${autoLimit} 轮（每次后台任务结束都会自动续一轮），先停在这里，免得一直转下去。后台结果都留着，发一句话（比如“继续”）或切到「跳过权限」模式即可不限轮次接着处理。` });
                this.emitState(l);
            }
            return;
        }
        try {
            this.sendBlocks(l, [], undefined, undefined, 'task');
        }
        catch (e) {
            console.error('continue after background agent failed', e);
        }
    }
    stopAgent(id, callId) {
        const l = this.live.get(id);
        if (!l)
            return false;
        const ok = l.agent.stopSubagent ? l.agent.stopSubagent(callId) : (l.agent.stopBackgroundAgents(callId), true);
        this.emitState(l);
        return ok;
    }
    /** 2.7.0：子 Agent 专属流式事件桥（对 text/thinking delta 做 40ms 合并，避免高频 IPC 卡顿） */
    _makeSubagentEventBridge(live) {
        const pendingDeltas = new Map();
        let timer;
        const flush = () => {
            if (timer) {
                clearTimeout(timer);
                timer = undefined;
            }
            if (!pendingDeltas.size)
                return;
            for (const ev of pendingDeltas.values())
                this.hooks.emit({ type: 'subagent', sid: live.id, ...ev });
            pendingDeltas.clear();
        };
        live.disposers.push(() => {
            if (timer) {
                clearTimeout(timer);
                timer = undefined;
            }
            pendingDeltas.clear();
        });
        return (ev) => {
            if (!ev || !this.live.has(live.id))
                return;
            if (ev.kind === 'delta' && ev.itemId && ev.field) {
                const key = `${ev.agentId}|${ev.itemId}|${ev.field}`;
                const prev = pendingDeltas.get(key);
                if (prev)
                    prev.delta += String(ev.delta ?? '');
                else
                    pendingDeltas.set(key, { ...ev, delta: String(ev.delta ?? '') });
                if (!timer) {
                    timer = setTimeout(flush, 40);
                    timer.unref?.();
                }
                return;
            }
            flush();
            this.hooks.emit({ type: 'subagent', sid: live.id, ...ev });
            if (ev.kind === 'meta' && ev.meta && ev.meta.liveStatus == null)
                this.emitState(live);
        };
    }
    _fallbackSubagentFromItems(l, ref) {
        const key = String(ref ?? '').trim();
        if (!key || !Array.isArray(l?.items))
            return null;
        const match = [...l.items].reverse().find(it => {
            if (it?.kind !== 'tool' || it.name !== 'Task')
                return false;
            if (it.id === key || it.agentId === key)
                return true;
            const outId = String(it.output ?? '').match(/\bagent_id:\s*([a-z0-9_-]+)/i)?.[1];
            return outId === key;
        });
        if (!match)
            return null;
        const outId = match.agentId || String(match.output ?? '').match(/\bagent_id:\s*([a-z0-9_-]+)/i)?.[1] || match.input?.resume || '';
        return {
            agentId: outId || undefined,
            callId: match.id,
            agentType: String(match.input?.subagent_type || 'explore'),
            description: String(match.input?.description || match.label || '子 Agent'),
            prompt: String(match.input?.prompt ?? ''),
            output: String(match.output ?? ''),
            status: match.subStatus || (match.status === 'error' ? 'failed' : match.status || 'done'),
            background: match.input?.run_in_background === true,
            interactiveRefine: Boolean(match.interactiveRefine || match.input?.interactive_refine),
            userTurns: Number(match.userTurns ?? 0),
            pendingSync: Boolean(match.pendingSync),
            ts: match.ts ?? Date.now(),
        };
    }
    async listSubagents(id) {
        const l = await this.ensure(id);
        const list = l.agent.listSubagents ? l.agent.listSubagents() : [];
        const coveredCalls = new Set();
        const coveredIds = new Set();
        for (const s of list) {
            coveredIds.add(s.id);
            if (s.callId) coveredCalls.add(s.callId);
            for (const cid of s.callIds ?? []) coveredCalls.add(cid);
        }
        // 兼容旧会话：把尚未进入 subArtifacts 的历史 Task 卡片也纳入切换器，确保所有子 Agent 都能点开对话
        for (const it of [...(l.items ?? [])].reverse()) {
            if (it?.kind !== 'tool' || it.name !== 'Task')
                continue;
            if (coveredCalls.has(it.id))
                continue;
            const rid = it.agentId || String(it.output ?? '').match(/\bagent_id:\s*([a-z0-9_-]+)/i)?.[1] || it.input?.resume || '';
            if (rid && coveredIds.has(rid))
                continue;
            const key = rid || it.id;
            coveredCalls.add(it.id);
            coveredIds.add(key);
            list.push({
                id: key,
                callId: it.id,
                callIds: [it.id],
                type: String(it.input?.subagent_type || 'explore'),
                description: String(it.input?.description || it.label || '子 Agent'),
                initialPrompt: String(it.input?.prompt ?? ''),
                status: it.subStatus || (it.status === 'error' ? 'failed' : it.status || 'done'),
                background: it.input?.run_in_background === true,
                interactiveRefine: Boolean(it.interactiveRefine || it.input?.interactive_refine),
                liveStatus: null,
                started: it.ts ?? 0,
                finished: it.status === 'running' ? null : (it.ts ?? 0),
                userTurns: Number(it.userTurns ?? 0),
                pendingSync: Boolean(it.pendingSync),
                changedFiles: [],
                messageCount: (it.input?.prompt ? 1 : 0) + (it.output ? 1 : 0),
                lastPreview: String(it.output ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
                live: false,
                historicalOnly: true,
            });
        }
        return list;
    }
    async subagentHistory(id, ref, fallback = null) {
        const l = await this.ensure(id);
        const fb = fallback || this._fallbackSubagentFromItems(l, ref);
        const res = l.agent.getSubagentHistory?.(ref, fb) ?? null;
        if (!res)
            return null;
        return res;
    }
    async chatSubagent(id, ref, text, opts = {}) {
        const l = await this.ensure(id);
        const fb = opts?.fallback || this._fallbackSubagentFromItems(l, ref);
        const r = await l.agent.chatWithSubagent(ref, text, {
            refineOnly: Boolean(opts?.refineOnly),
            fallback: fb,
            timeoutMs: opts?.timeoutMs,
            onSettled: () => {
                if (!this.live.has(l.id))
                    return;
                this.emitState(l);
                this.save(l, { async: true });
            },
        });
        this.emitState(l);
        if (r.mode === 'steered')
            this.save(l, { async: true });
        return {
            ok: Boolean(r.ok),
            mode: r.mode,
            agentId: r.agentId,
            callId: r.callId,
            status: r.status,
            userTurns: r.userTurns,
        };
    }
    async syncSubagent(id, ref, mode = 'note', fallback = null) {
        const l = await this.ensure(id);
        const fb = fallback || this._fallbackSubagentFromItems(l, ref);
        const safeMode = mode === 'continue' ? 'continue' : 'note';
        const built = l.agent.markSubagentSynced(ref, safeMode, fb);
        if (safeMode === 'note') {
            l.ui.add({
                kind: 'notice',
                id: uid('n'),
                level: 'info',
                text: `已将子 Agent「${built.description}」（${built.agentId}）的细化需求与最新结论记入主 Agent 上下文，下一轮自动生效。`,
            });
            this.emitState(l);
            this.save(l, { async: true });
            return { ok: true, mode: 'note', agentId: built.agentId, steered: false };
        }
        // continue：主 Agent 正在跑则插话注入；空闲则直接发起一轮处理细化结果
        if (this.isBusy(l)) {
            const steered = await this.steer(id, built.brief, []);
            if (!steered)
                l.agent.pendingNotes.push(built.brief);
            this.emitState(l);
            this.save(l, { async: true });
            return { ok: true, mode: 'continue', agentId: built.agentId, steered: Boolean(steered) };
        }
        await this.send(id, built.brief, [], {
            display: `同步子 Agent「${built.description}」细化结果给主 Agent 并继续`,
        });
        return { ok: true, mode: 'continue', agentId: built.agentId, steered: false };
    }
    /** 2.7.1：一键合并同步全部 pendingSync 子 Agent 的细化简报给主 Agent */
    async syncAllSubagents(id, mode = 'note') {
        const l = await this.ensure(id);
        const safeMode = mode === 'continue' ? 'continue' : 'note';
        const res = l.agent.syncAllPendingSubagents?.(safeMode) ?? { count: 0, agentIds: [], descriptions: [], brief: '' };
        if (!res.count || !res.brief)
            return { ok: false, count: 0, mode: safeMode, agentIds: [], steered: false };
        if (safeMode === 'note') {
            l.ui.add({
                kind: 'notice',
                id: uid('n'),
                level: 'info',
                text: `已合并同步 ${res.count} 个子 Agent 的细化需求与结论至主 Agent 上下文，下一轮自动生效。`,
            });
            this.emitState(l);
            this.save(l, { async: true });
            return { ok: true, count: res.count, mode: 'note', agentIds: res.agentIds, steered: false };
        }
        if (this.isBusy(l)) {
            const steered = await this.steer(id, res.brief, []);
            if (!steered)
                l.agent.pendingNotes.push(res.brief);
            this.emitState(l);
            this.save(l, { async: true });
            return { ok: true, count: res.count, mode: 'continue', agentIds: res.agentIds, steered: Boolean(steered) };
        }
        await this.send(id, res.brief, [], {
            display: `合并同步 ${res.count} 个子 Agent 细化结果给主 Agent 并继续`,
        });
        return { ok: true, count: res.count, mode: 'continue', agentIds: res.agentIds, steered: false };
    }
    /** 2.7.1：将单个子 Agent 对话记录导出为结构化 Markdown */
    async subagentMarkdown(id, ref, fallback = null) {
        const hist = await this.subagentHistory(id, ref, fallback);
        if (!hist)
            throw new Error(`找不到对应的子 Agent（${ref}）`);
        return formatSubagentChatMarkdown(hist.meta, hist.items);
    }
    /** 2.38.0：多智能体协作团队（AgentTeam）与 DeepSeek Harness 执行轨迹 / Ralph 迭代管理 */
    async getTeam(id) {
        const l = await this.ensure(id);
        return {
            team: l.agent.team.snapshot(),
            presets: TEAM_PRESETS,
            templates: listTeamTemplates(),
            isLocal: isLocalRuntime(l.agent.provider.r),
            model: l.agent.provider.r.model,
        };
    }
    listTeamTemplates() {
        return listTeamTemplates();
    }
    async saveTeamTemplate(id, opts = {}) {
        const l = await this.ensure(id);
        const tpl = l.agent.team.exportAsTemplate(opts);
        const saved = saveTeamTemplate(tpl);
        return { template: saved, templates: listTeamTemplates() };
    }
    deleteTeamTemplate(tplId) {
        const ok = deleteTeamTemplate(tplId);
        return { ok, templates: listTeamTemplates() };
    }
    async createTeam(id, opts = {}) {
        const l = await this.ensure(id);
        const snap = l.agent.team.createTeam({
            ...opts,
            captainModel: l.agent.provider.r.model,
        });
        this.emitState(l);
        return snap;
    }
    async addTeamTask(id, task = {}) {
        const l = await this.ensure(id);
        l.agent.team.addTask(task);
        this.emitState(l);
        return l.agent.team.snapshot();
    }
    async updateTeamTask(id, taskId, patch = {}, expectedVersion) {
        const l = await this.ensure(id);
        l.agent.team.updateTask(taskId, patch, { expectedVersion });
        this.emitState(l);
        return l.agent.team.snapshot();
    }
    async claimTeamTask(id, taskId, owner, expectedVersion) {
        const l = await this.ensure(id);
        l.agent.team.claimTask(taskId, owner, expectedVersion);
        this.emitState(l);
        return l.agent.team.snapshot();
    }
    async submitTeamReview(id, taskId, opts = {}) {
        const l = await this.ensure(id);
        l.agent.team.submitForReview(taskId, opts);
        this.emitState(l);
        return l.agent.team.snapshot();
    }
    async completeTeamTask(id, taskId, opts = {}) {
        const l = await this.ensure(id);
        const res = l.agent.team.completeTask(taskId, opts);
        this.emitState(l);
        return { team: l.agent.team.snapshot(), newlyUnblocked: res.newlyUnblocked };
    }
    async rejectTeamTask(id, taskId, opts = {}) {
        const l = await this.ensure(id);
        l.agent.team.rejectTask(taskId, opts);
        this.emitState(l);
        return l.agent.team.snapshot();
    }
    async retryTeamTask(id, taskId, opts = {}) {
        const l = await this.ensure(id);
        l.agent.team.retryTask(taskId, opts);
        this.emitState(l);
        return l.agent.team.snapshot();
    }
    async deleteTeamTask(id, taskId) {
        const l = await this.ensure(id);
        l.agent.team.deleteTask(taskId);
        this.emitState(l);
        return l.agent.team.snapshot();
    }
    async addTeamMember(id, member = {}) {
        const l = await this.ensure(id);
        l.agent.team.addMember(member);
        this.emitState(l);
        return l.agent.team.snapshot();
    }
    async updateTeamMember(id, memberId, patch = {}) {
        const l = await this.ensure(id);
        const updated = l.agent.team.setMemberStatus(memberId, patch);
        if (!updated)
            throw new Error(`找不到队员 "${memberId}"`);
        this.emitState(l);
        return l.agent.team.snapshot();
    }
    async exportTeamReport(id) {
        const l = await this.ensure(id);
        return {
            filename: `team-report-${l.id}.md`,
            mime: 'text/markdown',
            content: l.agent.team.exportReportMarkdown(),
        };
    }
    async sendTeamMessage(id, msg = {}) {
        const l = await this.ensure(id);
        const sent = l.agent.team.sendMessage(msg);
        this.emitState(l);
        return { message: sent, team: l.agent.team.snapshot() };
    }
    async dissolveTeam(id, reason = '') {
        const l = await this.ensure(id);
        const snap = l.agent.team.dissolveTeam(reason);
        this.emitState(l);
        return snap;
    }
    async setTeamAutoAdvance(id, enabled, opts = {}) {
        const l = await this.ensure(id);
        const snap = l.agent.team.setAutoAdvance(enabled, opts);
        this.emitState(l);
        return snap;
    }
    /** 2.44.0：一键组建团队（如尚未组建）并让队长自动拆解 DAG 依赖且立即启动 Wave 1 */
    async planAndRunTeam(id, opts = {}) {
        const l = await this.ensure(id);
        const team = l.agent.team;
        const onLocal = isLocalRuntime(l.agent.provider.r);
        const autoAdvance = opts.autoAdvance !== false;
        const cleanGoal = String(opts.goal || '').trim();
        if (!team.active || opts.forceCreate === true) {
            team.createTeam({
                preset: opts.preset || 'fullstack-dev',
                name: opts.name,
                goal: cleanGoal,
                members: opts.members,
                autoAdvance,
                maxAutoWaves: opts.maxWaves || 10,
                captainModel: l.agent.provider.r.model,
            });
        }
        else {
            if (cleanGoal) {
                team.state.goal = cleanGoal;
                team._save();
            }
            if (autoAdvance)
                team.setAutoAdvance(true, { resetCount: true, ...(opts.maxWaves ? { maxWaves: opts.maxWaves } : {}) });
        }
        const prompt = team.buildPlanPrompt({
            goal: cleanGoal || team.state.goal,
            isLocal: onLocal,
            autoAdvance: Boolean(team.state.autoAdvance),
        });
        this.emitState(l);
        const displayGoal = (cleanGoal || team.state.goal || team.state.name || '多智能体协作').slice(0, 72);
        if (this.isBusy(l)) {
            const steered = await this.steer(id, prompt, []);
            if (!steered)
                l.agent.pendingNotes.push(prompt);
            return { ok: true, team: team.snapshot(), steered: Boolean(steered) };
        }
        await this.send(id, prompt, [], { display: `组建团队并自动拆解启动 DAG：${displayGoal}` });
        return { ok: true, team: team.snapshot(), steered: false };
    }
    async dispatchReadyTeamTasks(id, opts = {}) {
        const l = await this.ensure(id);
        const team = l.agent.team;
        const onLocal = isLocalRuntime(l.agent.provider.r);
        if (opts?.autoAdvance === true)
            team.setAutoAdvance(true, { resetCount: true, ...(opts.maxWaves ? { maxWaves: opts.maxWaves } : {}) });
        const wave = team.buildWaveDispatchPrompt({ isLocal: onLocal });
        if (!wave)
            throw new Error('当前共享任务板没有处于就绪（READY）状态的待派发任务');
        this.emitState(l);
        if (this.isBusy(l)) {
            const steered = await this.steer(id, wave.prompt, []);
            if (!steered)
                l.agent.pendingNotes.push(wave.prompt);
            return { ok: true, count: wave.ready.length, autoAdvance: Boolean(team.state.autoAdvance), steered: Boolean(steered) };
        }
        await this.send(id, wave.prompt, [], {
            display: `${opts?.autoAdvance ? '全自动多波次推进团队任务' : '派发团队就绪任务'}（${wave.ready.map(t => t.id).join(', ')}）`,
        });
        return { ok: true, count: wave.ready.length, autoAdvance: Boolean(team.state.autoAdvance), steered: false };
    }
    async queryTrajectory(id, filter = {}) {
        const l = await this.ensure(id);
        const a = l.agent;
        let store = a.trajectory;
        if (!store || (!store.events.length && (a.messages.length || a.archived?.length))) {
            store = synthesizeTrajectoryFromMessages(l.id, [...(a.archived ?? []), ...(a.messages ?? [])], a.usage);
        }
        const res = store.query(filter);
        return {
            ...res,
            plugins: a.getHarnessPlugins(),
            ralph: a.team?.state?.ralph ?? null,
            cacheSavings: a.lastCacheSavings ?? estimateDeepSeekCacheSavings(a.usage, a.provider.r.model),
            cacheDiag: diagnoseDeepSeekCache(store.events, a.provider.r.model),
            analytics: analyzeTrajectory(store.events),
            isDeepSeek: isDeepSeekProfile(a.provider.r),
            model: a.provider.r.model,
        };
    }
    async exportTrajectory(id, format = 'markdown') {
        const l = await this.ensure(id);
        const a = l.agent;
        let store = a.trajectory;
        if (!store || (!store.events.length && (a.messages.length || a.archived?.length))) {
            store = synthesizeTrajectoryFromMessages(l.id, [...(a.archived ?? []), ...(a.messages ?? [])], a.usage);
        }
        const isJsonl = String(format).toLowerCase() === 'jsonl';
        return {
            filename: `trajectory-${l.id}.${isJsonl ? 'jsonl' : 'md'}`,
            mime: isJsonl ? 'application/x-ndjson' : 'text/markdown',
            content: isJsonl ? store.exportJsonl() : store.exportMarkdown(this.stateOf(l).title),
        };
    }
    async toggleHarnessPlugin(id, pluginId, enabled) {
        const l = await this.ensure(id);
        const ok = l.agent.harnessKernel?.setEnabled(pluginId, enabled) ?? false;
        return { ok, plugins: l.agent.getHarnessPlugins() };
    }
    async startRalph(id, opts = {}) {
        const l = await this.ensure(id);
        const { ralph, nextPrompt } = l.agent.team.initRalph({
            goal: opts.goal,
            checkCommand: opts.checkCommand || '',
            maxRounds: opts.maxRounds || 5,
            criteria: opts.criteria || '',
        });
        this.emitState(l);
        if (opts.autoRun !== false && !this.isBusy(l)) {
            await this.send(id, nextPrompt, [], { display: `启动 Ralph 迭代纠错（上限 ${ralph.maxRounds} 轮）：${ralph.goal.slice(0, 80)}` });
        }
        return { ralph, nextPrompt };
    }
    async stopRalph(id, reason = '用户手动停止') {
        const l = await this.ensure(id);
        const ralph = l.agent.team.stopRalph(reason);
        this.emitState(l);
        return { ralph };
    }
    async forkFromTurn(id, turnIndex = 0) {
        const l = await this.ensure(id);
        const userTurns = l.agent.messages.filter(m => m.role === 'user' && !m.kind);
        const target = userTurns[Math.max(0, Math.min(userTurns.length - 1, Number(turnIndex) || 0))];
        if (!target?.ts)
            throw new Error('找不到可分叉的对话轮次时间戳');
        return this.fork(id, target.ts);
    }
    /** 2.7.1：零模型开销汇总主会话与各子 Agent 的真实交付物清单及磁盘核验状态 */
    async sessionDeliverables(id) {
        const l = await this.ensure(id);
        const a = l.agent;
        const combined = [...(a.archived ?? []), ...(a.messages ?? [])];
        for (const e of a.subagents?.values?.() ?? []) {
            if (Array.isArray(e?.agent?.archived))
                combined.push(...e.agent.archived);
            if (Array.isArray(e?.agent?.messages))
                combined.push(...e.agent.messages);
        }
        const local = l.host?.kind === 'local';
        const report = collectTurnDeliverables(combined, { cwd: l.cwd, checkDisk: local, maxFiles: 120 });
        return {
            ...report,
            cwd: l.cwd,
            loc: l.loc,
            local,
            markdown: formatDeliverablesSummary(report),
        };
    }
    sendBlocks(l, blocks, step, display, kind, instant) {
        const a = l.agent;
        if (l.data.fgs || this.isBusy(l, { allowWorkflow: true, allowInput: true }))
            throw new Error('这条会话还在运行或属于探索模式，请使用探索面板');
        if (!instant) assertImageCapability(a.provider.r, [a.messages, blocks]);
        l.lastError = undefined;
        // 你主动发话了（不是处理后台结果的内部轮）：解除上一次“停止”对自动续轮的抑制，自动续轮计数也清零
        if (kind !== 'task' && !instant) {
            l.suppressAutoResume = false;
            l.autoTurns = 0;
            l.autoTurnsWarned = false;
        }
        l.steerItems = [];
        const cpBefore = a.checkpoints.length;
        const meta = instant ? { computerInstant: true } :
            step || display ? { ...(step ? { step } : {}), ...(display ? { display } : {}) } : undefined;
        const done = a.send(blocks, meta, kind, instant); // 同步部分已把用户消息放进 messages
        const msg = a.messages[a.messages.length - 1];
        const u = userParts(msg);
        // 处理后台结果的一轮：上面已经有“后台子 Agent 已完成”的提示，不再加用户气泡
        if (kind !== 'task')
            l.ui.add({ kind: 'user', id: uid('u'), ts: msg.ts, text: step ? step.display : display ?? u.text, images: u.images, files: u.files, step });
        l.todos = l.todos.every(t => t.status === 'completed') ? [] : l.todos;
        this.saveSent(l);
        this.emitState(l);
        this.hooks.emit({ type: 'sessions' });
        l.done = done.catch(error => {
            l.ui.error(String(error?.message ?? error));
        }).then(() => {
            l.ui.endStream?.();
            // 这一轮结束时还有没交给模型的插话：正常结束就作为新的一轮接着发（界面上那条挪到最后）；被停止了就提示一下
            const left = a.takeUnsentSteer();
            let resend = false;
            if (left.length) {
                if (l.suppressAutoResume || a.lastOutcome?.status === 'aborted' || a.messages[a.messages.length - 1]?.kind === 'interrupt' || l.wf?.running) {
                    l.ui.add({ kind: 'notice', id: uid('n'), level: 'warn', text: `这一轮被停止了，运行中发的 ${left.length} 条消息没有交给 JANUS，需要的话重新发送。` });
                }
                else {
                    resend = true;
                    for (const sid of l.steerItems.slice(-left.length)) {
                        const i = l.items.findIndex(x => x.id === sid);
                        if (i >= 0)
                            l.items.splice(i, 1);
                        l.byId.delete(sid);
                    }
                    queueMicrotask(() => {
                        this.hooks.emit({ type: 'reset', sid: l.id });
                        try {
                            this.sendBlocks(l, left.flat());
                        }
                        catch (e) {
                            console.error('send leftover steer failed', e);
                        }
                    });
                }
            }
            if (a.checkpoints.length > cpBefore) {
                const cp = a.checkpoints[a.checkpoints.length - 1];
                l.ui.add({ kind: 'changes', id: uid('c'), ts: cp.ts ?? msg.ts ?? 0, files: [...cp.changes.keys()].map(p => l.host.display(l.cwd, p)), restorable: cp.turn >= 0 });
            }
            const last = a.messages[a.messages.length - 1];
            if (!instant && a.mode === 'plan' && last?.role === 'assistant' && last.content.some(b => b.type === 'text')) {
                l.ui.add({ kind: 'plan', id: uid('l'), ts: msg.ts });
            }
            l.status = null;
            this.emitState(l); // 末条正文、空闲状态先入 IPC，再做同步存盘
            this.save(l);
            this.hooks.emit({ type: 'sessions' });
            const waitingGoalBg = a.goal?.status === 'active' && Boolean(a.hasPendingBackgroundWork?.());
            if (!l.wf?.running && !resend && !waitingGoalBg && (!instant || a.lastOutcome?.status === 'done'))
                this.hooks.notify(l.lastError ? 'JANUS 出错了' : 'JANUS 完成了', l.lastError?.slice(0, 120) ?? this.stateOf(l).title, l.id);
        });
    }
    /** 重新执行最后一轮：出错后重试，或者对回答不满意时重新生成（文件改动保留） */
    async retry(id) {
        const l = await this.ensure(id);
        const a = l.agent;
        if (l.data.fgs || this.isBusy(l))
            throw new Error('探索会话请使用继续探索；运行中不能重试');
        let idx = -1;
        for (let i = a.messages.length - 1; i >= 0; i--) {
            if (isUserTurn(a.messages[i])) {
                idx = i;
                break;
            }
        }
        if (idx < 0)
            throw new Error('没有可以重试的消息');
        const msg = a.messages[idx];
        if (msg.meta?.computerInstant)
            throw new Error('即时操作不会自动重放，请确认目标窗口后重新发送口令。');
        if (interruptedDesktopInput(a.messages.slice(idx + 1)))
            throw new Error('这轮电脑操作已中断，部分步骤可能已经执行。请核对当前窗口，再说明要继续的步骤。');
        const blocks = msg.content.filter(b => !(b.type === 'text' && NOTE.test(b.text)));
        assertImageCapability(a.provider.r, [a.messages.slice(0, idx), blocks]);
        await a.rewind(idx, false);
        const cut = l.items.findIndex(it => it.kind === 'user' && it.ts === msg.ts);
        l.setItems(cut >= 0 ? l.items.slice(0, cut) : buildItems(a.archived, a.messages, l.rt.tools, l.cwd));
        this.hooks.emit({ type: 'reset', sid: id });
        this.sendBlocks(l, blocks, msg.meta?.step);
    }
    /** 等这条会话当前一轮结束（定时任务用） */
    async whenIdle(id) {
        const l = this.live.get(id);
        if (l?.fgsRun) await l.fgsRun.done;
        // 模型可能已清除 running，而最后一次主进程事件和存盘还在 promise 队列中。
        while (l?.done) {
            const done = l.done;
            await done;
            if (l.done === done) break;
        }
    }
    async stop(id, opts = {}) {
        const l = this.live.get(id);
        if (!l)
            return;
        const forceStop = Boolean(opts?.force);
        if (l.wf?.running) {
            l.wf.stop = true;
            l.wf.abort?.abort();
        }
        for (const controller of l.attachmentAborts)
            controller.abort();
        l.attachmentAborts.clear();
        l.inputController = undefined;
        l.fgsRun?.abort.abort();
        l.fgsRun?.phaseAgent?.interrupt?.({ force: forceStop });
        l.maintenance?.abort.abort();
        l.agent.interrupt({ force: forceStop });
        // 后台子 Agent 各自有独立的 AbortController，interrupt() 一并终止前台与后台子 Agent；
        // 二次点击停止（forceStop）时同步终止关联的后台命令，兑现界面「强制中止当前运行和后台任务」承诺。
        l.agent.stopBackgroundAgents();
        if (forceStop && l.agent?.bgWatch?.size) {
            void this.stopBackgroundAll(id).catch(() => { });
        }
        // 这次停止之后，即便已在途的后台子 Agent 稍后才跑完，也不自动起新一轮；
        // 结果留在 taskNotes / pendingNotes 里，等你下一条消息再一起交给模型。
        l.suppressAutoResume = true;
        // 明确点停止时暂停激活中的目标模式，避免后续消息继续自动触发无限续做
        if (l.agent?.goal?.status === 'active') {
            l.agent.goal.status = 'paused';
            l.agent.onGoalChange?.();
            l.ui?.info?.('已停止，当前目标已暂停（点击上方目标栏可继续或取消）');
        }
        // 正在等确认 / 回答的，一律当作拒绝 / 跳过
        for (const [pid, p] of l.permissions) {
            p.resolve('no');
            this.hooks.emit({ type: 'permission-done', sid: id, pid });
        }
        l.permissions.clear();
        for (const [qid, q] of l.questions) {
            clearTimeout(q.timer);
            q.resolve('(the user stopped the task)');
            this.hooks.emit({ type: 'question-done', sid: id, qid });
        }
        l.questions.clear();
        if (l.fgsRun) await l.fgsRun.done;
        if (l.maintenance) await l.maintenance.done;
        if (forceStop && l.done) {
            await Promise.race([l.done, new Promise(r => setTimeout(r, 300))]);
        }
        if (l.data.fgs) this.saveExplorationCheckpoints(l);
        if (this.live.get(id) === l) this.emitState(l);
    }
    /** 停止当前会话所有仍在运行的后台子 Agent 与后台命令 */
    async stopBackgroundAll(id) {
        const l = this.live.get(id);
        if (!l)
            return { stoppedAgents: 0, stoppedCommands: 0 };
        const stoppedAgents = l.agent?.backgroundAgents?.length ?? 0;
        const bgIds = [...(l.agent?.bgWatch?.keys?.() ?? [])];
        l.agent?.stopBackgroundAgents?.();
        l.suppressAutoResume = true;
        let stoppedCommands = 0;
        for (const bgId of bgIds) {
            try {
                if (await stopBackground(bgId))
                    stoppedCommands++;
            }
            catch { }
        }
        l.agent?.bgWatch?.clear?.();
        if (this.live.get(id) === l)
            this.emitState(l);
        return { stoppedAgents, stoppedCommands };
    }
    answerPermission(id, pid, answer) {
        const l = this.live.get(id);
        const p = l?.permissions.get(pid);
        if (!l || !p)
            return;
        if (answer === 'direct') {
            // Recheck the live request in the main process. The renderer cannot
            // use a stale card or a different tool to change a session's mode.
            const eligible = entry => !entry.req?.danger && !entry.req?.signal?.aborted
                && entry.req?.canDirect?.() === true;
            if (!l.interactive || l.host.kind !== 'local' || !['ask', 'edits'].includes(l.agent.mode)
                || !eligible(p)) return;
            const pending = [...l.permissions].filter(([, entry]) => eligible(entry));
            l.agent.mode = 'direct';
            for (const [key, entry] of pending) {
                l.permissions.delete(key);
                entry.resolve('yes');
                this.hooks.emit({ type: 'permission-done', sid: id, pid: key });
            }
            if (l.agent.messages?.length) this.save(l);
            this.emitState(l);
            return;
        }
        l.permissions.delete(pid);
        p.resolve(answer);
        this.hooks.emit({ type: 'permission-done', sid: id, pid });
        if (answer === 'always') {
            // agent 记下规则后，排队中的同类请求自动放行
            setTimeout(() => {
                for (const [opid, o] of l.permissions) {
                    if (o.req?.alreadyAllowed?.()) {
                        l.permissions.delete(opid);
                        o.resolve('yes');
                        this.hooks.emit({ type: 'permission-done', sid: id, pid: opid });
                    }
                }
                this.emitState(l);
            }, 0);
        }
        this.emitState(l);
    }
    answerQuestion(id, qid, text) {
        const l = this.live.get(id);
        const q = l?.questions.get(qid);
        if (!l || !q)
            return;
        clearTimeout(q.timer);
        l.questions.delete(qid);
        q.resolve(text);
        this.hooks.emit({ type: 'question-done', sid: id, qid });
        // 下一个提问到了队首，它的 5 分钟从现在开始算
        this.armQuestionTimer(l);
        this.emitState(l);
    }
    /** 提问自动继续的时间点（测试可以改小） */
    askTimings = { visible: 60_000, deadline: 300_000 };
    /**
     * 内部实现说明
     * 5 分钟还没人回答就以"没回答"收口，让模型按最佳判断继续（不再无限卡住，夜里跑的定时任务也不会挂死）。
     * 你在卡片上有动作（打字、点倒计时）就永久暂停这一次。排在后面的提问等轮到队首才开始计时。
     */
    armQuestionTimer(l) {
        const first = [...(l?.questions.values() ?? [])][0];
        if (!first?.autoContinue || first.view.auto)
            return;
        const now = Date.now();
        const { visible, deadline } = this.askTimings;
        first.view.auto = { startedAt: now, visibleAt: now + visible, deadlineAt: now + deadline };
        first.timer = setTimeout(() => {
            if (l.questions.get(first.view.qid) !== first || first.view.auto?.snoozed)
                return;
            l.ui?.info?.('这个问题 5 分钟没人回答，JANUS 按最佳判断继续了（设置里可以关掉「提问自动继续」）');
            this.answerQuestion(l.id, first.view.qid, ASK_NO_ANSWER);
        }, deadline);
        first.timer.unref?.();
    }
    /** 你碰了提问卡片：这一次不再自动继续 */
    snoozeQuestion(id, qid) {
        const l = this.live.get(id);
        const q = l?.questions.get(qid);
        if (!q?.view.auto || q.view.auto.snoozed)
            return false;
        clearTimeout(q.timer);
        q.view.auto = { snoozed: true, startedAt: q.view.auto.startedAt, snoozedAt: Date.now() };
        this.emitState(l);
        return true;
    }
    /** 上下文的组成：按字符粗估，再按接口返回的真实用量等比例换算 */
    async contextInfo(id) {
        const l = await this.ensure(id);
        const a = l.agent;
        const est = (s) => {
            let cjk = 0;
            for (const ch of s)
                if (ch.charCodeAt(0) > 0x2e80)
                    cjk++;
            return Math.round(cjk * 0.9 + (s.length - cjk) / 3.6);
        };
        const sys = a.system;
        const cut = (from, to) => {
            const i = sys.indexOf(from);
            if (i < 0)
                return '';
            const j = to ? sys.indexOf(to, i + from.length) : -1;
            return sys.slice(i, j < 0 ? undefined : j);
        };
        const memory = cut('# Project instructions', '\n# Skills');
        const skills = cut('\n# Skills');
        const defs = a.toolDefs();
        const mcpDefs = defs.filter(t => t.name.startsWith('mcp__'));
        const builtinDefs = defs.filter(t => !t.name.startsWith('mcp__'));
        const deferred = a.deferredTools().length;
        let images = 0;
        let msgText = '';
        let toolText = '';
        for (const m of a.messages) {
            for (const b of m.content) {
                if (b.type === 'image')
                    images++;
                else if (b.type === 'tool_result') {
                    if (typeof b.content === 'string')
                        toolText += b.content;
                    else if (Array.isArray(b.content)) {
                        for (const x of b.content)
                            x.type === 'image' ? images++ : (toolText += x.text ?? '');
                    }
                }
                else
                    msgText += b.text ?? b.thinking ?? (typeof b.content === 'string' ? b.content : '') ?? '';
                if (b.type === 'tool_use')
                    msgText += JSON.stringify(b.input ?? {});
            }
        }
        const parts = [
            { key: 'system', label: '系统提示词', tokens: Math.max(0, est(sys) - est(memory) - est(skills)) },
            { key: 'memory', label: '项目说明（SOLO.md 等）', tokens: est(memory) },
            { key: 'skills', label: 'Skills 列表', tokens: est(skills) },
            { key: 'tools', label: `内置工具（${builtinDefs.length} 个）`, tokens: est(JSON.stringify(builtinDefs)) },
            { key: 'mcp', label: deferred ? `MCP 工具（已加载 ${mcpDefs.length} 个，另有 ${deferred} 个按需加载）` : `MCP 工具（${mcpDefs.length} 个）`, tokens: est(JSON.stringify(mcpDefs)) },
            { key: 'toolResults', label: '工具输出', tokens: est(toolText) },
            { key: 'messages', label: '对话消息', tokens: est(msgText) },
            { key: 'images', label: `图片（${images} 张）`, tokens: images * 1500 },
        ].filter(p => p.tokens > 0);
        const sum = parts.reduce((n, p) => n + p.tokens, 0);
        const measured = a.lastContext > 0;
        if (measured && sum > 0)
            for (const p of parts)
                p.tokens = Math.round((p.tokens * a.lastContext) / sum);
        const prunable = clearCandidates(a.messages, a.profile?.keep).length;
        // Snapshot the actual turn provider, not the possibly edited saved profile.
        // Keep credentials, endpoint and raw metadata out of this IPC result.
        const r = a.provider.r, limits = contextWindowStatus(r);
        return { used: measured ? a.lastContext : sum, window: limits.effective ?? r.contextWindow, measured, parts, prunable,
            contextModel: r.model, limits };
    }
    async compact(id, focus) {
        const l = await this.ensure(id);
        return this.withMaintenance(l, async signal => {
            try {
                await l.agent.compact(focus, signal);
                l.ui.add({ kind: 'compacted', id: uid('k'), summary: summaryText(l.agent) });
                this.saveMaintenance(l);
            }
            finally {
                l.status = null;
                this.emitState(l);
            }
        });
    }
    /** 把某条消息之前的对话压缩成摘要（从这条开始保留原文）：压缩分隔线插在这条消息前面 */
    async compactTo(id, ts) {
        const l = await this.ensure(id);
        return this.withMaintenance(l, async signal => {
            const a = l.agent;
            const idx = a.turnIndex(ts);
            if (idx < 0)
                throw new Error('这条消息已经在之前的压缩里了');
            if (!a.messages.slice(0, idx).some(m => m.kind !== 'summary'))
                throw new Error('这条消息之前没有可以压缩的内容');
            try {
                await a.compact(undefined, signal, 'manual', idx);
                const item = { kind: 'compacted', id: uid('k'), summary: summaryText(a) };
                const at = l.items.findIndex(it => it.kind === 'user' && it.ts === ts);
                if (at >= 0)
                    l.setItems([...l.items.slice(0, at), item, ...l.items.slice(at)]);
                else
                    l.ui.add(item);
                this.saveMaintenance(l);
                this.hooks.emit({ type: 'reset', sid: id });
            }
            finally {
                l.status = null;
                this.emitState(l);
            }
        });
    }
    /** 手动清理较早的工具输出（观察掩码 + 原文存档），不消耗模型额度；运行中点击则预约在当前步骤完成后无缝执行 */
    async pruneTools(id) {
        const l = await this.ensure(id);
        if (l.agent?.running && !l.data?.fgs) {
            l.agent.requestPrune?.();
            l.ui?.info?.('已预约在当前步骤完成后自动清理较早的工具输出（无需中断当前运行）');
            this.emitState(l);
            return { cleared: 0, saved: 0, queued: true };
        }
        return this.withMaintenance(l, async () => {
            await l.agent.runMicrocompact({ force: true });
            const stats = l.agent.lastPruneStats ?? { cleared: 0, saved: 0 };
            if (stats.cleared > 0)
                this.saveMaintenance(l);
            return stats;
        });
    }
    /**
     * 内部实现说明
     * 正在运行时只记下，这一轮结束时开始检查。
     */
    async setGoal(id, input) {
        const l = await this.ensure(id);
        if (l.data.fgs || l.deleting || l.closing || l.maintenance || l.inputController) throw new Error('探索会话请使用探索目标，或等待输入准备完成');
        const a = l.agent;
        if (!input) {
            a.setGoal(undefined);
            this.save(l);
            return;
        }
        const text = input.text.trim();
        if (!text)
            throw new Error('目标不能为空');
        if (l.wf?.running)
            throw new Error('工作流正在运行：等它结束再设定目标');
        if (!a.running && needsSetup(a.provider.r))
            throw new Error('还没有配置模型服务的 API Key：打开 设置 → 模型服务');
        const goal = newGoal(text, { check: input.check, maxRounds: input.maxRounds });
        a.setGoal(goal);
        if (a.running)
            return this.save(l);
        const how = goal.check ? `（完成的标准：运行 ${goal.check} 通过）` : '';
        this.sendBlocks(l, [{ type: 'text', text: `请完成这个目标：${text}${how}` }], undefined, `设定目标：${text}${how}`);
    }
    /** 回滚到某条用户消息之前；返回那条消息的内容，界面回填到输入框 */
    async rewind(id, ts, restoreFiles) {
        const l = await this.ensure(id);
        return this.withMaintenance(l, async signal => {
            const a = l.agent;
            const idx = a.turnIndex(ts);
            if (idx < 0)
                throw new Error('这条消息在上下文压缩之前，无法回滚');
            a.stopBackgroundAgents?.();
            if (Array.isArray(a.taskNotes))
                a.taskNotes.length = 0;
            if (l.data.fgs) {
                const invalidMessageRefs = a.messages.slice(idx).map(m => m.meta?.fgsContextId).filter(Boolean);
                this.commitExploration(l, { type: 'graph.invalidate', actor: 'controller', expectedRevision: l.data.fgs.revision,
                    payload: { reason: '用户回滚了会话或文件；旧步骤与事实需要重新检查', invalidMessageRefs } });
            }
            const previousGoal = a.goal;
            const previousStatus = previousGoal?.status;
            let result;
            try {
                result = await a.rewind(idx, restoreFiles);
            }
            catch (error) {
                // 部分恢复已使旧验收过期：即使回滚失败也保存它，重开会话不能显示旧的通过状态。
                if (previousGoal && a.goal === previousGoal && previousStatus !== 'stale' && previousGoal.status === 'stale')
                    this.saveMaintenance(l);
                throw error;
            }
            const { message, files } = result;
            const cut = l.items.findIndex(it => it.kind === 'user' && it.ts === ts);
            l.setItems(cut >= 0 ? l.items.slice(0, cut) : buildItems(a.archived, a.messages, l.rt.tools, l.cwd));
            l.todos = [];
            this.saveMaintenance(l);
            if (!l.data.fgs && !a.messages.length && !a.archived.length) {
                try {
                    fs.rmSync(path.join(PATHS.sessions, `${id}.json`), { force: true });
                }
                catch { }
            }
            this.hooks.emit({ type: 'reset', sid: id });
            this.emitState(l);
            this.hooks.emit({ type: 'sessions' });
            const u = userParts(message);
            return { text: message.meta?.display ?? u.text, images: u.images, files: files.map(f => l.host.display(l.cwd, f)) };
        });
    }
    async fork(id, ts) {
        const l = await this.ensure(id);
        if (this.isBusy(l)) throw new Error('运行中不能分叉');
        const a = l.agent;
        const idx = ts ? a.turnIndex(ts) : -1;
        if (ts && idx < 0)
            throw new Error('这条消息在上下文压缩之前，无法从这里分叉');
        const messages = ts ? a.forkMessages(idx) : carryInferredDomain(a.messages, structuredClone(a.messages));
        const inferredDomain = inferredDomainLock(messages)?.value ?? l.data.inferredDomain;
        const nid = newSessionId();
        const title = this.stateOf(l).title;
        const data = {
            id: nid, cwd: l.cwd, host: l.data.host, created: Date.now(), updated: Date.now(), title: '', provider: l.pname, model: a.provider.r.model,
            messages, archived: structuredClone(a.archived), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            ...(inferredDomain ? { inferredDomain } : {}),
            ...(a.exportSubArtifacts?.().length ? { subArtifacts: structuredClone(a.exportSubArtifacts()) } : {}),
            mode: a.mode, effort: a.effort, serviceTier: validateServiceTier(a.serviceTier), web: a.web, customTitle: `${title}（分叉）`, forkedFrom: id,
            serviceTierScope: a.serviceTierScope ? { ...a.serviceTierScope } : undefined,
            serviceTierNotice: a.serviceTierNotice,
            ...mcpSelection(l.data),
        };
        saveSession(data);
        this.hooks.emit({ type: 'sessions' });
        return nid;
    }
    /**
     * 内部实现说明
     * 第一条消息带上确定性的状态（有案件就是案件状态，否则是原始任务、笔记和任务清单），然后接着做。
     * 本地模型上下文越长每一步越慢，这比在长上下文里硬撑快得多。
     */
    async continueInNewSession(id, focus) {
        const l = await this.ensure(id);
        if (this.isBusy(l))
            throw new Error('这条会话还在运行，等这一轮结束再续接');
        if (l.data.fgs)
            throw new Error('探索会话不支持新会话续接');
        const a = l.agent;
        const allMsgs = [...a.archived, ...a.messages];
        const allUserWords = userWords(allMsgs);
        const first = allUserWords[0];
        if (!first && !a.caseDir)
            throw new Error('这条会话还没有内容，不需要续接');
        let caseStatus;
        if (a.caseDir) {
            try {
                caseStatus = CaseStore.open(a.caseDir).status();
            }
            catch { }
        }
        const title = this.stateOf(l).title;
        const handoff = extractHandoffContext(allMsgs);
        const pinnedConstraints = extractPinnedConstraints(allUserWords);
        const text = continuationMessage({
            title, caseDir: a.caseDir, caseStatus,
            originalTask: first ? (first.length > 3000 ? `${first.slice(0, 3000)}…` : first) : '',
            notes: renderNotes(a.notesState ? a.notesState() : notesFromMessages(a.messages), 3000),
            trace: renderTrace(a.traceState ? a.traceState() : undefined, 3000),
            todos: lastTodos(a.messages),
            modifiedFiles: handoff.modifiedFiles, lastSummary: handoff.lastSummary,
            pinnedConstraints,
            focus: typeof focus === 'string' ? focus.trim() : undefined,
        });
        // 走正常的新建会话（空会话不落盘，不能先写文件再打开）：同项目、同主机、同模型和权限；
        // Fast 等付费档位不自动带过去
        const nid = await this.create(toLoc(l.data.host, l.cwd), { mode: a.mode, provider: l.pname, model: a.provider.r.model,
            title: `${title}（续）`, ...mcpSelection(l.data) });
        const n = this.live.get(nid);
        n.agent.caseDir = a.caseDir || undefined;
        if (a.effort)
            n.agent.effort = a.effort;
        if (a.web !== undefined) {
            n.agent.web = a.web;
            n.data.web = a.web;
        }
        n.data.continuedFrom = id;
        const carriedDomain = inferredDomainLock(a.messages)?.value ?? l.data.inferredDomain;
        if (carriedDomain) {
            bindInferredDomain(n.agent.messages, carriedDomain);
            n.data.inferredDomain = carriedDomain;
        }
        await this.send(nid, text);
        return nid;
    }
    async approvePlan(id, itemId, mode) {
        const l = await this.ensure(id);
        l.ui.patch(itemId, { resolved: 'approved' });
        l.agent.mode = mode;
        this.emitState(l);
        await this.send(id, '计划已批准，请按计划开始实施。');
    }
    async revisePlan(id, itemId) {
        const l = await this.ensure(id);
        l.ui.patch(itemId, { resolved: 'revise' });
        this.save(l);
    }
    async setOptions(id, o) {
        if (o.mcpPaused !== undefined && typeof o.mcpPaused !== 'boolean') throw new Error('MCP 暂停设置无效');
        const excluded = o.mcpExcluded === undefined ? undefined : checkedExclusions(o.mcpExcluded);
        const l = await this.ensure(id);
        const a = l.agent;
        if (o.mode === 'direct' && (!l.interactive || l.host.kind !== 'local'))
            throw new Error('命令直行只适用于本机交互会话');
        const beforeMcp = mcpSelection(l.data);
        const nextMcp = {
            mcpPaused: o.mcpPaused ?? !!beforeMcp.mcpPaused,
            mcpExcluded: excluded ?? beforeMcp.mcpExcluded ?? [],
        };
        const changeMcp = nextMcp.mcpPaused !== !!beforeMcp.mcpPaused ||
            nextMcp.mcpExcluded.join(',') !== (beforeMcp.mcpExcluded ?? []).join(',');
        if (this.isBusy(l) && (changeMcp || o.mode || o.provider || o.model || o.serviceTier !== undefined || o.web !== undefined || o.effort !== undefined))
            throw new Error('运行中不能切换，等这一轮结束');
        if (changeMcp && (a.backgroundAgents?.length || a.bgWatch?.size || l.permissions?.size || l.questions?.size))
            throw new Error('会话有后台任务或待回应请求，处理完再更换 MCP 设置');
        const nextTier = validateServiceTier(o.serviceTier === undefined ? a.serviceTier : o.serviceTier);
        let nextProvider;
        let nextName = l.pname;
        if (o.provider || o.model) {
            const name = o.provider ?? l.pname;
            const r = resolveProfile(this.cfg, name, o.model ?? (o.provider ? undefined : a.provider.r.model));
            if (needsSetup(r))
                throw new Error(`「${name}」还没有配置 API Key`);
            if (a.serviceTier === 'priority' && o.serviceTier === undefined && !samePaidTierScope(paidTierScope(l.pname, a.provider.r), name, r))
                throw new Error('Fast 费用选择仅适用于原服务和模型；请先显式切回 Standard，换模型后再确认启用 Fast。');
            if (nextTier === 'priority' && !serviceTierInfo(r).fastSupported)
                throw new Error('所选服务或模型未声明支持 Fast；请显式切回 Standard 后再换模型。');
            nextProvider = createProvider(r);
            nextName = name;
        }
        if (nextTier === 'priority' && !serviceTierInfo(nextProvider?.r ?? a.provider.r).fastSupported)
            throw new Error('当前服务或模型未声明支持 Fast；请先确认服务能力与费用。');
        // Validate all paid-tier changes before mutating the active provider or session options.
        if (changeMcp) {
            // Write the session choice first. If storage fails, keep the same
            // visible state and never widen the available tools on a retry.
            if (a.messages.length || l.data.workflow || l.data.fgs)
                this.saveSessionData(this.sessionData(l, nextMcp));
            Object.assign(l.data, nextMcp);
            l.mcpRequest = undefined;
            // Withdraw the previous list immediately, including when a newly
            // excluded server is still reconnecting or the refresh fails.
            l.rt.setMcpTools([]);
            if (!nextMcp.mcpPaused) void this.refreshSessionMcp(l);
        }
        if (nextProvider) {
            const before = { name: l.pname, model: a.provider.r.model };
            a.provider = nextProvider;
            l.pname = nextName;
            a.stickyFallback = false; // 用户自己换了模型：不再算“备用中”
            if (a.messages.length && (before.model !== a.provider.r.model || before.name !== nextName))
                this.modelChangeNotice(l, before);
        }
        a.serviceTier = nextTier;
        if (o.serviceTier !== undefined) {
            a.serviceTierScope = nextTier === 'priority' ? paidTierScope(l.pname, a.provider.r) : undefined;
            a.serviceTierNotice = undefined;
        }
        if (o.mode)
            a.mode = o.mode;
        if (o.effort !== undefined)
            a.effort = o.effort ?? undefined;
        if (o.showThinking !== undefined)
            a.showThinking = o.showThinking;
        if (o.web !== undefined) {
            a.web = o.web;
            l.data.web = o.web;
        }
        this.emitState(l);
        if (a.messages.length)
            this.saveSoon(l);
    }
    /**
     * 内部实现说明
     * 连着换几次、中间没发消息：只更新同一条，不刷屏。
     */
    modelChangeNotice(l, before) {
        const last = l.items[l.items.length - 1];
        const continuing = Boolean(last && last.id === l.modelNoticeId);
        const orig = continuing ? l.modelNoticeFrom : before;
        const now = { name: l.pname, model: l.agent.provider.r.model };
        const both = orig.name !== now.name;
        const show = x => (both ? `${x.model}（${x.name}）` : x.model);
        const text = orig.name === now.name && orig.model === now.model
            ? `又换回了 ${show(now)}，和之前一样，提示缓存照常能用。`
            : `已从 ${show(orig)} 换到 ${show(now)}。中途换模型：下一轮要按新模型把整段上下文重新读一遍（之前的提示缓存用不上，这一轮会慢一些、贵一些），回答风格和能力也可能和之前不同。`;
        if (continuing) {
            last.text = text;
            l.ui.patch(last.id, { text });
            return;
        }
        l.modelNoticeId = uid('n');
        l.modelNoticeFrom = { ...before };
        l.ui.add({ kind: 'notice', id: l.modelNoticeId, level: 'info', text });
    }
    /**
     * 内部实现说明
     * 用「子 Agent 模型」（便宜、快）；没设、或草稿里像是有密钥（只该发给你本来就要发的主模型）时用当前会话的主模型。
     * 带上最近几轮对话（打码）方便把"那个文件"之类说具体；用量计入这条会话。
     */
    async enhancePrompt(id, draft, loc) {
        const l = id ? this.live.get(id) : undefined;
        let mainR;
        if (l)
            mainR = l.agent.provider.r;
        else {
            mainR = resolveProfile(this.cfg, activeProviderName(this.cfg));
            if (needsSetup(mainR))
                throw new Error('还没有配置模型服务，先在设置里加一个');
        }
        let provider;
        let via = 'main';
        if (!draftHasSecrets(draft)) {
            const spec = fastModelSpec(this.cfg, mainR);
            if (spec) {
                try {
                    const sp = parseModelSpec(this.cfg, mainR.name, spec);
                    const r = resolveProfile(this.cfg, sp.name, sp.model);
                    if (!needsSetup(r)) {
                        provider = createProvider(r);
                        via = 'fast';
                    }
                }
                catch { }
            }
        }
        provider ??= l?.agent.provider ?? createProvider(mainR);
        const ac = new AbortController();
        this.enhancing ??= new Map();
        const key = id ?? `home:${loc ?? ''}`;
        this.enhancing.get(key)?.abort();
        this.enhancing.set(key, ac);
        const timer = setTimeout(() => ac.abort(new Error('润色超时（90 秒），草稿保持原样')), 90_000);
        timer.unref?.();
        try {
            const r = await enhancePrompt({ provider, draft, context: l ? recentContext(l.agent.messages) : '', signal: ac.signal });
            if (l && r.usage) {
                addUsage(l.agent.usage, r.usage);
                this.emitState(l);
            }
            return { text: r.text, changed: r.changed, via, model: provider.r?.model };
        }
        catch (e) {
            if (ac.signal.aborted)
                throw ac.signal.reason instanceof Error ? ac.signal.reason : new Error('润色已取消');
            throw e;
        }
        finally {
            clearTimeout(timer);
            if (this.enhancing.get(key) === ac)
                this.enhancing.delete(key);
        }
    }
    cancelEnhance(id, loc) {
        this.enhancing?.get(id ?? `home:${loc ?? ''}`)?.abort(new Error('润色已取消'));
    }
    async rename(id, title) {
        const l = await this.ensure(id);
        l.data.customTitle = title.trim() || undefined;
        if (l.agent.messages.length)
            this.save(l);
        this.emitState(l);
        this.hooks.emit({ type: 'sessions' });
    }
    async archive(id, archived) {
        const l = this.live.get(id);
        if (l?.wf?.running)
            throw new Error('工作流正在运行，先停止再归档');
        if (l?.inputController || l?.attachmentAborts.size)
            throw new Error('正在准备输入，先停止或等待完成再归档');
        if (this.isBusy(l))
            throw new Error('会话正在运行，先停止再归档');
        const data = l?.data ?? loadSession(id);
        if (!data)
            throw new Error('会话不存在');
        data.archivedAt = archived ? Date.now() : undefined;
        if (l)
            this.save(l);
        else
            saveSession(data);
        if (archived) {
            l?.dispose();
            this.live.delete(id);
        }
        this.hooks.emit({ type: 'sessions' });
    }
    async pin(id, pinned) {
        const l = this.live.get(id);
        const data = l?.data ?? loadSession(id);
        if (!data)
            throw new Error('会话不存在');
        data.pinned = pinned || undefined;
        if (l)
            this.save(l);
        else
            saveSession(data);
        if (l)
            this.emitState(l);
        this.hooks.emit({ type: 'sessions' });
    }
    async remove(id) {
        this.removingIds ??= new Set();
        this.loadGeneration ??= new Map();
        if (this.removingIds.has(id)) throw new Error('会话正在删除');
        this.removingIds.add(id);
        this.loadGeneration.set(id, (this.loadGeneration.get(id) ?? 0) + 1);
        const closing = this.live.get(id);
        if (closing) {
            closing.closing = true;
            closing.fgsRun?.abort.abort();
            closing.fgsRun?.phaseAgent?.interrupt();
        }
        this.hooks.emit({ type: 'sessions' });
        try {
            await this.loading.get(id)?.catch(() => {});
            const l = this.live.get(id);
            if (l) l.closing = true;
            if (l?.wf?.running)
                this.stopWorkflow(id);
            if (l) {
                await this.stop(id);
                if (l.data?.fgs || l.maintenance) {
                    await this.whenIdle(id);
                }
                else {
                    let idleTimer;
                    const timedOut = await Promise.race([
                        this.whenIdle(id).then(() => false),
                        new Promise(r => { idleTimer = setTimeout(() => r(true), 2000); idleTimer.unref?.(); }),
                    ]).finally(() => clearTimeout(idleTimer));
                    if (timedOut) {
                        await this.stop(id, { force: true });
                        let forceTimer;
                        await Promise.race([
                            this.whenIdle(id),
                            new Promise(r => { forceTimer = setTimeout(r, 500); forceTimer.unref?.(); }),
                        ]).finally(() => clearTimeout(forceTimer));
                    }
                }
                if (l.wf?.done) {
                    if (l.data?.fgs) {
                        await l.wf.done;
                    }
                    else {
                        let wfTimer;
                        await Promise.race([
                            l.wf.done,
                            new Promise(r => { wfTimer = setTimeout(r, 2000); wfTimer.unref?.(); }),
                        ]).finally(() => clearTimeout(wfTimer));
                    }
                }
                l.deleting = true;
            }
            l?.agent.stopBackgroundAgents();
            this.flushSave(id);
            l?.dispose();
            this.live.delete(id);
            this.parked.delete(id);
            this.lastUsed.delete(id);
            fs.rmSync(path.join(PATHS.sessions, `${id}.json`), { force: true });
            deleteCheckpoints(id);
            this.hooks.emit({ type: 'sessions' });
        }
        finally {
            this.removingIds.delete(id);
            // A strict stop/checkpoint failure cancels deletion. Keep the load
            // generation fence, but allow the still-live session to retry recovery.
            if (closing && this.live.get(id) === closing && !closing.deleting) {
                closing.closing = false;
                this.hooks.emit({ type: 'sessions' });
            }
        }
    }
    // ───────────────────────── 工作流 ─────────────────────────
    wfView(l) {
        const w = l.data.workflow;
        if (!w)
            return undefined;
        return {
            id: w.workflow.id,
            name: w.workflow.name,
            icon: w.workflow.icon,
            steps: w.workflow.steps.map((s, i) => ({
                id: s.id, next: s.next, routes: s.kind === 'route' ? s.routes.map(r => ({ label: r.label, to: r.to })) : undefined, visits: w.visits?.[i] ?? 0,
                title: s.title, kind: s.kind, agent: s.kind === 'agent' ? s.agent : s.kind === 'review' ? (s.agent ?? 'reviewer') : undefined, status: w.statuses[i] ?? 'pending', note: w.notes[i] || undefined,
                durationMs: Number.isFinite(w.stepDurations?.[i]) && w.stepDurations[i] > 0 ? w.stepDurations[i] : undefined,
                branches: s.kind === 'parallel' ? s.branches.map(b => b.title) : undefined,
            })),
            index: w.index,
            revision: w.revision ?? 0,
            pauseBefore: w.pauseBefore ?? [],
            pauseNext: Boolean(w.pauseNext),
            pausedMs: w.pausedMs ?? 0,
            scheduled: Boolean(l.data.taskId),
            managedEnvironment: Boolean(w.workflow.fcsScenario),
            resumedFrom: w.resumedFrom,
            path: w.path ?? [],
            choices: w.choices ?? {},
            result: w.result,
            active: Boolean(l.wf?.running),
            phase: l.wf?.phase ?? (w.phase === 'interrupted' ? w.phase : ({ done: 'succeeded', failed: 'failed',
            stopped: 'cancelled', cancelled: 'cancelled', paused: 'paused' }[w.result] ?? (w.phase ? 'interrupted' : 'pending'))),
            inputs: w.inputs,
            started: w.started,
            finished: w.finished,
            execution: workflowExecution(w),
        };
    }
    /** 在某个项目上开一条新会话运行工作流 */
    async runWorkflow(loc, wf, inputs, mode, o = {}) {
        // Validate before creating a session; CLI and scheduled starts share newRun's rules.
        if (o.taskId && o.pauseBefore?.length) throw new Error('定时任务不能设置手动复核点');
        const run = newRun(wf, inputs, { reportTemplateId: o.reportTemplateId,
            pauseBefore: o.pauseBefore, expectedDefinition: o.expectedDefinition });
        const first = wf.inputs.map(i => inputs[i.name]?.trim()).find(Boolean);
        const title = `${o.taskId ? '⏱ ' : ''}${wf.name}${first ? `：${titleText(first).slice(0, 30)}` : ''}`;
        const sid = await this.create(loc, { mode, title, taskId: o.taskId, provider: o.provider || undefined, model: o.provider ? o.model || undefined : undefined,
            runBudgetTokens: o.runBudgetTokens, ...mcpSelection(o, true) });
        const l = this.live.get(sid);
        l.data.workflow = run;
        l.ui.add({ kind: 'workflow', id: uid('w'), run: this.wfView(l) });
        this.startWorkflow(l);
        return sid;
    }
    /** 这条会话能用的工作流（本机会话还包括项目里自定义的） */
    workflowsFor(id) {
        const l = this.live.get(id);
        return loadWorkflows(l && l.host?.kind === 'local' ? l.cwd : null);
    }
    /** 这条会话当前是否在用本机推理引擎（Strata / Ollama / LM Studio 等） */
    isLocalSession(id) {
        const l = this.live.get(id);
        return isLocalRuntime(l?.agent?.provider?.r);
    }
    /**
     * 模型用 Workflow 工具发起工作流：在新会话里跑，同项目、同主机、同模型和权限模式。
     * 防护：工作流里不能再起工作流（防套娃）、定时 / 探索会话不能起、每条会话最多起 3 个（防循环刷会话）。
     */
    async runWorkflowFrom(id, wfId, inputs) {
        const l = this.live.get(id);
        if (!l)
            throw new Error('会话不存在');
        if (!l.interactive)
            throw new Error('定时任务的会话不能自己再起工作流');
        // 2.6.41：只拦「真的还在跑」的工作流。以前只要这条会话是工作流开出来的（哪怕早已取消 / 停止 / 完成）就一律拒绝——
        // 真实会话里：ctf 工作流第 2 步被取消后，用户接着让它做整场比赛，模型要发起 race，被这里挡住；比赛工具又要求先有 race
        // → 两头都拒绝，模型只能绕路手动做、提交不了 flag。已结束的工作流会话发起新工作流照样在新会话里跑、照样要用户确认。
        // 只有明确标记为已结束的才放行；状态不明的照旧拦下（保守）。
        const run = l.data.workflow;
        const ended = Boolean(run) && (['done', 'failed', 'stopped'].includes(run.result) || ['succeeded', 'failed', 'cancelled', 'interrupted', 'done', 'stopped'].includes(run.phase));
        if (l.wf?.running || (run && !ended))
            throw new Error(`这条会话的工作流「${run?.workflow?.name ?? ''}」还在进行中，不能在工作流里再启动工作流：等它结束，或请用户先停止它再发起。`);
        if (l.data.fgs)
            throw new Error('探索会话不能启动工作流');
        if ((l.wfStarted ?? 0) >= 3)
            throw new Error('这条会话已经启动过 3 个工作流了，先去看看它们的结果');
        const wf = this.workflowsFor(id).find(w => w.id === wfId);
        if (!wf)
            throw new Error(`没有工作流 ${wfId}`);
        const a = l.agent;
        const sid = await this.runWorkflow(toLoc(l.data.host, l.cwd), wf, inputs, a.mode,
            { provider: l.pname, model: a.provider?.r?.model, ...mcpSelection(l.data) });
        l.wfStarted = (l.wfStarted ?? 0) + 1;
        return { sid, title: this.live.get(sid)?.data?.title ?? wf.name };
    }
    async resumeWorkflow(id, opts = {}) {
        const l = await this.ensure(id);
        const run = l.data.workflow;
        if (!run)
            throw new Error('这条会话没有工作流');
        if (l.wf?.running)
            throw new Error('工作流正在运行');
        if (run.result === 'cancelled') throw new Error('本次工作流已结束，可用同参数重新运行');
        if (run.result === 'paused' && (l.agent?.backgroundAgents?.length || l.agent?.bgWatch?.size || l.permissions?.size || l.questions?.size))
            throw new Error('请先处理当前请求并等待后台任务结束');
        if (opts?.expected !== undefined || run.result === 'paused') {
            const target = workflowTarget({ sid: id, state: { workflow: this.wfView(l) } });
            if (!target || target.key !== opts?.expected)
                throw new Error('工作流或步骤已变化，请重新核对');
        }
        if (l.data.fgs || this.isBusy(l))
            throw new Error('探索会话不能运行工作流；会话忙碌时请先停止');
        if (l.inputController || l.attachmentAborts.size)
            throw new Error('正在准备输入，请等待完成或先停止');
        const fromIndex = Number.isInteger(opts?.fromIndex) ? opts.fromIndex : null;
        if (run.result === 'done' && fromIndex === null)
            throw new Error('工作流已经完成');
        const hasGuidance = typeof opts?.guidance === 'string' && Boolean(opts.guidance.trim());
        if (opts?.action === 'skip' || fromIndex !== null || hasGuidance) {
            const prep = prepareWorkflowResume(run, opts);
            if (opts?.action === 'skip' && prep.completed) {
                run.phase = prep.result === 'done' ? 'succeeded' : 'failed';
                if (l.wf) l.wf.phase = run.phase;
                l.lastError = prep.result === 'failed' ? run.notes[run.index] || '工作流失败' : undefined;
                this.save(l, { strict: true });
                const card = l.items.find(i => i.kind === 'workflow');
                if (card)
                    l.ui.patch(card.id, { run: this.wfView(l) });
                try { recordRun(run, { sessionId: l.id }); }
                catch (error) { console.error('workflow history', error); }
                this.emitState(l);
                this.hooks.workflowResumed?.(l.data.taskId, l.id, Promise.resolve({ result: prep.result }));
                l.ui.info(prep.result === 'done' ? `工作流「${run.workflow.name}」已完成（已跳过最后一步）` : '已跳过当前步骤，但工作流仍有未解决的失败步骤');
                return;
            }
            if (hasGuidance)
                l.ui.info(`工作流已附带补充说明继续：${opts.guidance.trim().slice(0, 120)}`);
        }
        this.startWorkflow(l, { resume: true });
    }
    endCheckpoint(id, expected) {
        const l = this.live.get(id);
        const run = l?.data.workflow;
        if (!l?.interactive || run?.result !== 'paused' || run.statuses[run.index] !== 'waiting' ||
            !supportsCheckpoints(run.workflow) || this.isBusy(l) || l.data.fgs || l.permissions.size || l.questions.size ||
            l.agent.backgroundAgents.length || l.agent.bgWatch.size ||
            workflowTarget({ sid: id, state: { workflow: this.wfView(l) } })?.key !== expected)
            throw new Error('会话忙碌或复核点已变化，请重新核对');
        const now = Date.now();
        const next = { ...run, result: 'cancelled', phase: 'cancelled', finished: now,
            revision: (run.revision ?? 0) + 1, pausedMs: (run.pausedMs || 0) + Math.max(0, now - (run.finished || now)),
            statuses: [...run.statuses], notes: [...run.notes] };
        next.statuses[run.index] = 'cancelled';
        next.notes[run.index] = '已在复核点结束。本步及后续步骤没有执行，已有结果保留。';
        // No driver is started. Persist only this decision before replacing
        // the live run, so a failed write leaves a usable review card.
        this.saveSessionData(this.sessionData(l, { workflow: next }));
        l.data.workflow = next;
        if (l.wf) l.wf.phase = 'cancelled';
        const card = l.items.find(item => item.kind === 'workflow');
        if (card) l.ui.patch(card.id, { run: this.wfView(l) });
        this.emitState(l);
        try { recordRun(next, { sessionId: id }); }
        catch { l.ui.warn('会话已保存，暂时无法更新工作流运行记录。'); }
        this.hooks.emit({ type: 'sessions' });
    }
    pauseAfterStep(id, expected, enabled) {
        const l = this.live.get(id);
        const run = l?.data.workflow;
        const workflow = run && this.wfView(l);
        if (!l?.interactive || !run || l.wf?.stop || !canPauseAfterStep(workflow) ||
            typeof enabled !== 'boolean' || workflowTarget({ sid: id, state: { workflow } })?.key !== expected)
            throw new Error('工作流或步骤已变化，请重新核对');
        // This only affects the next node reached by the runner. The current
        // model call, command and any approval stay under the original policy.
        const previous = run.pauseNext;
        run.pauseNext = enabled;
        try { this.save(l, { strict: true }); }
        catch (error) { run.pauseNext = previous; throw error; }
        const card = l.items.find(i => i.kind === 'workflow');
        if (card) l.ui.patch(card.id, { run: this.wfView(l) });
        this.emitState(l);
    }
    stopWorkflow(id) {
        const l = this.live.get(id);
        if (!l?.wf?.running || l.wf.stop)
            return;
        return this.stop(id);
    }
    /** 等工作流结束（定时任务用） */
    async whenWorkflowDone(id) {
        return this.live.get(id)?.wf?.done;
    }
    startWorkflow(l, { resume = false } = {}) {
        if (l.data.fgs || this.isBusy(l)) throw new Error('会话忙碌或属于探索模式，不能启动工作流');
        const run = l.data.workflow;
        // Resume is explicit. Snapshot persisted history before the runner mutates
        // statuses, then consume it only at the first actual AI step.
        let handoff = resume ? buildWorkflowHandoff(run) : '';
        run.revision = (run.revision ?? 0) + 1;
        if (resume) run.resumedFrom = run.index;
        let finish;
        l.wf = { running: true, phase: resume ? 'resuming' : 'starting', stop: false, done: new Promise(r => (finish = r)) };
        if (run?.workflow?.fcsScenario || String(run?.workflow?.id ?? '').startsWith('sentinel-')) {
            const wfDomain = run.workflow.category === 'forensics' ? 'ir' : 'security';
            bindInferredDomain(l.agent.messages, wfDomain);
            l.data.inferredDomain = wfDomain;
            void l.agent.o?.ensureSentinelTools?.()?.catch(() => {});
        }
        // 工作流要每一步做完才进入下一步：这期间子 Agent 都在前台跑
        const allowBg = l.agent.allowBackground;
        l.agent.allowBackground = false;
        const update = () => {
            run.phase = l.wf.phase;
            const card = l.items.find(i => i.kind === 'workflow');
            if (card) card.run = this.wfView(l);
            this.save(l, { strict: true });
            if (card) l.ui.patch(card.id, { run: card.run });
            this.emitState(l);
        };
        const unattended = !l.interactive;
        const trusted = new Set();
        const driver = {
            continueCheckpoint: resume && run.result === 'paused',
            send: async (text, meta) => {
                const workflowHistory = handoff;
                handoff = '';
                const t0 = Date.now();
                try {
                    await this.send(l.id, text, [], { step: meta, internal: true, ...(workflowHistory ? { workflowHistory } : {}) });
                }
                catch (error) {
                    // A user stop while attachments are preparing is a stopped step, not a failed workflow.
                    if (error?.name === 'AbortError' && l.wf?.stop)
                        return { aborted: true };
                    throw error;
                }
                await this.whenIdle(l.id);
                const msgs = l.agent.messages;
                const last = msgs[msgs.length - 1];
                // 这一步最后的回复（{{上一步}} / 审查结论用）
                const reply = [...msgs].reverse().find(m => m.role === 'assistant' && (m.ts ?? 0) >= t0 && m.content.some(b => b.type === 'text'));
                const replyText = reply?.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
                // 0.99.25：这一步不是模型自己正常收尾的（回复被截断 / 内容过滤 / 输出上限 /
                // 原地打转被叫停 / 步数或预算到顶 / 声明做不下去），以前没有 lastError 就当成功、带着半截结果进下一步
                const interrupted = last?.kind === 'interrupt';
                return { aborted: interrupted, error: workflowStepError(l.lastError, l.agent.lastOutcome, interrupted), text: replyText };
            },
            run: async (command, step, attempt) => {
                // 项目文件里的工作流（.solo/workflows）可能来自别人：默认模式要你确认；跳过权限模式下非灾难性命令自动放行
                if (run.workflow.scope === 'project' && !trusted.has(command)) {
                    const catWhy = l.agent?.mode === 'yolo' ? this.workflowCommandCatastrophic?.(command, l.cwd) : undefined;
                    if (l.agent?.mode === 'yolo' && this.cfg?.confirmDangerous !== true && !catWhy) {
                        trusted.add(command);
                    }
                    else {
                        const why = catWhy ? `${catWhy}（来自项目工作流 .solo/workflows）` : '这条命令来自项目里的工作流文件（.solo/workflows），不是你自己创建的';
                        if (unattended)
                            return { code: null, output: `${why}；无人值守运行时不会执行，请手动运行这个工作流。`, stdout: '', stderr: '', executed: false, durationMs: null };
                        const ans = await l.ui.askPermission({ tool: 'Bash', label: command, input: { command, description: step.title }, alwaysRule: `本次工作流：${command}`, danger: why });
                        if (l.wf?.stop)
                            return { code: null, output: '', stdout: '', stderr: '', aborted: true, executed: false, durationMs: null };
                        if (ans !== 'yes' && ans !== 'always')
                            return { code: null, output: typeof ans === 'object' ? `用户拒绝运行：${ans.feedback}` : '用户拒绝运行这条命令', stdout: '', stderr: '', executed: false, durationMs: null };
                        trusted.add(command);
                    }
                }
                const call = { id: uid('x'), input: { command, description: attempt ? `${step.title}（第 ${attempt + 1} 次）` : step.title } };
                l.ui.toolStart('Bash', command, call);
                l.status = `工作流：${step.title}`;
                this.emitState(l);
                const ac = new AbortController();
                l.wf.abort = ac;
                const t0 = Date.now();
                const decs = { stdout: createStreamDecoder(), stderr: createStreamDecoder() };
                const maxBuffer = 5_000_000;
                const captured = { stdout: '', stderr: '' };
                let combined = '', remaining = maxBuffer, closed = false;
                const publish = (stream, text) => {
                    if (!text) return;
                    l.ui.toolProgress(text, call, stream);
                    const kept = text.slice(0, remaining);
                    remaining -= kept.length;
                    captured[stream] += kept;
                    combined += kept;
                };
                const finishStreams = () => {
                    if (closed) return;
                    closed = true;
                    for (const stream of ['stdout', 'stderr']) publish(stream, decs[stream].end());
                };
                try {
                    const r = await l.host.run(command, {
                        cwd: l.cwd, signal: ac.signal, timeout: (step.timeout ?? 600) * 1000, maxBuffer,
                        onData: (d, s) => {
                            if (closed) return;
                            const stream = s === 'stderr' ? 'stderr' : 'stdout';
                            publish(stream, decs[stream].push(d));
                        },
                    });
                    finishStreams();
                    const durationMs = Math.max(0, Date.now() - t0);
                    const stdout = cleanOutput(r.stdout ? decodeOutput(r.stdout) : captured.stdout);
                    const stderr = cleanOutput(r.stderr ? decodeOutput(r.stderr) : captured.stderr);
                    const output = cleanOutput(combined || (r.all ? decodeOutput(r.all) : [stdout, stderr].filter(Boolean).join('\n')));
                    const display = r.timedOut ? '超时' : r.aborted ? '已中断' : `退出码 ${r.code}`;
                    l.ui.toolEnd('Bash', { content: truncateMiddle(output || '(没有输出)', 30_000), isError: r.code !== 0, display }, durationMs, call);
                    return { code: r.timedOut ? null : r.code, output, stdout, stderr, aborted: r.aborted, timedOut: Boolean(r.timedOut), durationMs, executed: true };
                }
                catch (e) {
                    finishStreams();
                    const output = [cleanOutput(combined), String(e?.message ?? e)].filter(Boolean).join('\n');
                    l.ui.toolEnd('Bash', { content: output, isError: true, display: '无法运行' }, Date.now() - t0, call);
                    return { code: null, output, stdout: cleanOutput(captured.stdout), stderr: cleanOutput(captured.stderr),
                        aborted: ac.signal.aborted, unknown: true, durationMs: null };
                }
                finally {
                    l.status = null;
                    this.emitState(l);
                }
            },
            approve: async (step, meta) => {
                if (unattended || (l.agent?.mode === 'yolo' && this.cfg?.askAutoContinue !== false)) {
                    l.ui.info(`${unattended ? '无人值守运行' : '跳过权限模式'}：自动通过「${step.title}」`);
                    return 'continue';
                }
                this.hooks.notify('工作流在等你确认', `${step.title}`, l.id);
                const ans = await l.ui.askQuestion({ question: `工作流暂停 · ${step.title}：${meta.display}`, options: ['继续下一步', '停止工作流'], placeholder: '或者写修改意见：让它按意见调整后再问你（回车发送）' });
                if (ans === '继续下一步')
                    return 'continue';
                if (ans === '停止工作流' || ans.startsWith('(the user stopped'))
                    return 'stop';
                return { feedback: ans };
            },
            update,
            setupTeam: (spec) => {
                l.agent.team.createTeam({
                    ...spec,
                    captainModel: l.agent.provider.r.model,
                });
                this.emitState(l);
            },
            securityScope: () => this.hooks.securityScope?.(),
            notice: (level, text) => (level === 'error' ? l.ui.error(text) : level === 'warn' ? l.ui.warn(text) : l.ui.info(text)),
            agentLabel: n => l.rt.agents.find(a => a.name === n)?.label ?? n,
            // 主模型和子 Agent 都在本机：并行分支逐个派发（每一步按当时的模型判断，中途换模型也跟着变）
            sequentialBranches: () => l.rt.subagentsRunLocal?.() === true,
            // 0.91：主模型在本机、子 Agent 也会落在本机：不开子 Agent，子 Agent 步骤改成主模型自己做
            subagentsOff: () => l.rt.subagentsOff?.() === true,
            stopped: () => Boolean(l.wf?.stop),
            chooseRoute: (workflow, step, picked) => workflow.id === 'race' && step.id === 'more'
                && campaignSummary(l.competition).complete
                ? step.routes.find(route => route.to === 'report')
                : picked,
        };
        l.lastError = undefined;
        void (async () => {
            const name = run.workflow.name;
            let notification;
            try {
                if (resume) this.hooks.workflowResumed?.(l.data.taskId, l.id, l.wf.done);
                update();
                l.wf.phase = 'running';
                const r = await runWorkflow(run, driver);
                const failedAt = run.workflow.steps[run.index]?.title ?? '';
                const campaign = run.workflow.id === 'race' && l.competition
                    ? campaignSummary(l.competition) : null;
                if (r === 'done' && campaign?.remaining)
                    l.ui.warn(`工作流「${name}」部分完成，所选范围还剩 ${campaign.remaining} 道题`);
                else if (r === 'done')
                    l.ui.info(`工作流「${name}」完成`);
                else if (r === 'paused')
                    l.ui.info(`工作流已在「${failedAt}」前暂停。可稍后从任务收件箱继续。`);
                else if (r === 'stopped')
                    l.ui.warn('工作流已停止。点工作流卡片上的「继续」可以从当前步骤接着运行');
                else
                    l.ui.error(`工作流在「${failedAt}」这一步失败了${run.notes[run.index] ? `：${run.notes[run.index]}` : ''}。处理后可以点「继续」重试这一步`);
                notification = [r === 'paused' ? `工作流等待复核：${name}` : r === 'done' && campaign?.remaining ? `工作流部分完成：${name}` : r === 'done' ? `工作流完成：${name}` : r === 'stopped' ? `工作流已停止：${name}` : `工作流失败：${name}`, failedAt, l.id];
            }
            catch (e) {
                // Do not turn an already finished/stopped run into a failure because its notification failed.
                if (!run.finished || !['done', 'stopped', 'paused'].includes(run.result) || l.wf.phase !== 'running') {
                    if (run.statuses[run.index] === 'running') {
                        run.statuses[run.index] = 'failed';
                        run.notes[run.index] = String(e?.message ?? e);
                    }
                    run.result = l.wf.stop ? 'stopped' : 'failed';
                    run.finished ??= Date.now();
                }
                l.ui.error(`工作流出错：${e?.message ?? e}`);
            }
            finally {
                if (run.workflow.id === 'race' && l.competition?.environments) {
                    const tool = l.rt.tools.find(t => t.name === 'Competition');
                    for (const [instanceId, env] of Object.entries(l.competition.environments)) {
                        if (env.status === 'deleted' || env.status === 'starting')
                            continue;
                        try {
                            await tool.run({ action: 'delete_environment', instance_id: instanceId }, { signal: AbortSignal.timeout(12_000) });
                        }
                        catch (error) {
                            l.ui.warn(`实例 ${instanceId} 回收待核对：${error.message}`);
                        }
                    }
                }
                l.wf.running = false;
                l.agent.allowBackground = allowBg;
                l.lastError = run.result === 'failed' ? (l.lastError || run.notes[run.index] || '工作流失败') : undefined;
                l.wf.phase = run.result === 'done' ? 'succeeded' : run.result === 'stopped' ? 'cancelled' : run.result === 'paused' ? 'paused' : 'failed';
                let outcome = { result: run.result, error: l.lastError };
                let persisted = false;
                try {
                    update();
                    persisted = true;
                } catch (error) {
                    l.wf.phase = run.phase = 'failed';
                    l.lastError = `工作流收尾保存失败：${error?.message ?? error}`;
                    run.result = 'failed';
                    outcome = { result: 'failed', error: l.lastError };
                    notification = undefined;
                    l.ui.error(l.lastError);
                    this.emitState(l);
                } finally {
                    finish(outcome);
                }
                try {
                    if (persisted) recordRun(run, { sessionId: l.id });
                    this.hooks.emit({ type: 'sessions' });
                    if (notification) this.hooks.notify(...notification);
                } catch (error) { console.error('workflow history/notification', error); }
            }
        })();
    }
    // ───────────────────────── 变更 ─────────────────────────
    async changes(id) {
        const l = await this.ensure(id);
        const out = [];
        for (const [p, before] of l.agent.originals()) {
            const raw = await l.host.readFile(p).catch(() => null);
            const exists = raw !== null;
            const cur = raw ? decodeText(raw)?.text ?? '' : '';
            const prev = before ? decodeText(before)?.text ?? '' : '';
            if (exists && before && cur === prev)
                continue;
            if (!exists && !before)
                continue;
            const rel = l.host.display(l.cwd, p);
            out.push({ path: p, rel, status: before === null ? 'added' : !exists ? 'deleted' : 'modified', diff: diffView(rel, prev, cur) });
        }
        return out;
    }
    async revertFile(id, file) {
        const l = await this.ensure(id);
        return this.withMaintenance(l, async signal => {
            if (l.data.fgs) this.commitExploration(l, { type: 'graph.invalidate', actor: 'controller', expectedRevision: l.data.fgs.revision, payload: { reason: '用户还原了文件；旧事实需要重新检查', invalidMessageRefs: [] } });
            if (!(await l.agent.revertFile(file)))
                throw new Error('这个文件不是本会话修改的');
            this.saveMaintenance(l);
            this.emitState(l);
        });
    }
    // ───────────────────────── 列表 / 搜索 / 导出 ─────────────────────────
    liveMeta() {
        const out = new Map();
        for (const l of this.live.values()) {
            if (l.closing || l.deleting || this.removingIds?.has(l.id))
                continue;
            const st = this.stateOf(l);
            out.set(l.id, {
                id: l.id, cwd: l.loc, host: l.data.host, title: st.title, updated: l.data.updated, turns: l.agent.messages.filter(isUserTurn).length,
                running: st.running || Boolean(l.wf?.running), waiting: st.waiting, taskId: l.data.taskId, archivedAt: l.data.archivedAt, pinned: l.data.pinned,
                workflow: st.workflow?.name ? titleText(st.workflow.name) : undefined,
                activity: liveActivity(st),
            });
        }
        return out;
    }
    /** 搜索用的文字索引：文件名 → 修改时间、大小、标题和对话文字（原文 + 小写）。文件没变就不再读取解析 */
    searchIndex = new Map();
    indexed(f) {
        const file = path.join(PATHS.sessions, f);
        const st = fs.statSync(file);
        const c = this.searchIndex.get(f);
        if (c && c.mtimeMs === st.mtimeMs && c.size === st.size)
            return c;
        const s = JSON.parse(fs.readFileSync(file, 'utf8'));
        // 每条会话最多索引 40 万字（控制内存）
        let budget = 400_000;
        const texts = [];
        indexText: for (const messages of [s.archived ?? [], s.messages]) {
            for (const message of messages) {
                if (message.kind) continue;
                for (const block of message.content) {
                    if (block.type !== 'text') continue;
                    const text = block.text;
                    if (text.length > budget) {
                        const prefix = text.slice(0, budget).replace(/[\ud800-\udbff]$/u, '');
                        // 复制截取的前缀，避免缓存里的短子串一直引用整条长消息。
                        texts.push(Buffer.from(prefix, 'utf16le').toString('utf16le'));
                        break indexText;
                    }
                    texts.push(text);
                    budget -= text.length;
                    if (budget === 0) break indexText;
                }
            }
        }
        const e = { mtimeMs: st.mtimeMs, size: st.size, id: s.id, title: s.customTitle || s.title, cwd: toLoc(s.host, s.cwd), updated: s.updated, texts, lower: texts.map(t => t.toLowerCase()) };
        this.searchIndex.set(f, e);
        return e;
    }
    /** 启动后空闲时预先建好最近会话的搜索索引（每批几个文件，不长时间占住主进程），第一次搜索就不用等 */
    warmSearchIndex(count = 150) {
        let files = [];
        try {
            files = fs.readdirSync(PATHS.sessions).filter(f => f.endsWith('.json')).sort().reverse().slice(0, count);
        }
        catch {
            return;
        }
        const step = () => {
            const t = Date.now();
            while (files.length && Date.now() - t < 8) {
                try {
                    this.indexed(files.shift());
                }
                catch { }
            }
            if (files.length)
                setTimeout(step, 30).unref();
        };
        step();
    }
    search(query, limit = 40) {
        const q = query.trim().toLowerCase();
        if (!q)
            return [];
        let files = [];
        try {
            files = fs.readdirSync(PATHS.sessions).filter(f => f.endsWith('.json')).sort().reverse().slice(0, 500);
        }
        catch { }
        const present = new Set(files);
        for (const f of this.searchIndex.keys())
            if (!present.has(f))
                this.searchIndex.delete(f);
        const hits = [];
        for (const f of files) {
            let s;
            try {
                s = this.indexed(f);
            }
            catch {
                continue;
            }
            let snippet = '';
            if (s.title.toLowerCase().includes(q))
                snippet = s.title;
            else {
                for (let k = 0; k < s.lower.length; k++) {
                    const lower = s.lower[k];
                    const i = lower.indexOf(q);
                    if (i >= 0) {
                        snippet = searchSnippet(s.texts[k], lower, i, q.length);
                        break;
                    }
                }
            }
            if (snippet)
                hits.push({ id: s.id, title: s.title, cwd: s.cwd, snippet, updated: s.updated });
            if (hits.length >= limit)
                break;
        }
        return hits;
    }
    async exportMarkdown(id) {
        const l = await this.ensure(id);
        const st = this.stateOf(l);
        const lines = [`# ${st.title}`, '', `- 项目：${st.remote ? `${st.remote.label}:` : ''}${l.cwd}`, `- 模型：${st.model}`, `- 导出时间：${new Date().toLocaleString()}`, ''];
        for (const it of l.items) {
            if (it.kind === 'user')
                lines.push('## 你', '', it.text, ...it.files.map(f => `- 📎 ${f}`), '');
            else if (it.kind === 'assistant')
                lines.push('## solo', '', it.text, '');
            else if (it.kind === 'tool' && !it.parentId)
                lines.push(`> \`${it.name}\` ${it.label}${it.display ? ` — ${it.display}` : ''}`, '');
            else if (it.kind === 'notice')
                lines.push(`> ${it.text}`, '');
            else if (it.kind === 'compacted')
                lines.push('---', '', '*上下文已压缩*', '');
        }
        return lines.join('\n');
    }
    /** 2.6.67：为「一键导出某个题目 WP」采集当前会话的只读快照（不中断运行中的 Agent） */
    async writeupSnapshot(id) {
        const l = await this.ensure(id);
        const st = this.stateOf(l);
        const wfId = String(st.workflow?.id || '');
        return {
            id: l.id,
            title: st.title,
            cwd: l.cwd,
            loc: l.loc,
            remote: st.remote,
            model: st.model,
            running: st.running,
            items: Array.isArray(l.items) ? l.items : [],
            notes: st.notes,
            flags: st.flags,
            competition: l.competition ?? st.competition,
            activeTopics: st.activeTopics,
            resultTopics: st.resultTopics,
            resultOwners: st.resultOwners,
            ctfWorkflow: ['ctf', 'awdp'].includes(wfId) || /^(?:ctf|awdp)/i.test(wfId),
        };
    }
}
