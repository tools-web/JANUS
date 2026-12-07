// 2.7.0：交互式子 Agent 直接对话与需求细化 + 仿 ZCode 顶栏快捷打开工作区文件夹
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../src/agent.js';
import { makeTaskTool } from '../src/tools/agent.js';
import { subUI } from '../src/runtime.js';
import {
    INTERACTIVE_REFINE_INSTRUCTION,
    buildSubagentCompletionRefinementNote,
    buildSubagentRefinementBrief,
    formatDirectUserSubagentPrompt,
    normalizeSubagentChatLog,
    reconstructChatLog,
} from '../src/subagent-chat.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2700-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const usage = { input: 10, output: 12, cacheRead: 0, cacheWrite: 0 };
const MAIN_R = { contextWindow: 128_000, model: 'glm-5.4', family: 'glm', name: 'GLM', type: 'anthropic' };
const SUB_R = { contextWindow: 128_000, model: 'deepseek-flash', family: 'deepseek', name: 'Deepseek', type: 'anthropic' };
const quietUi = () => new Proxy({}, { get: () => () => { } });
const msgText = m => (Array.isArray(m?.content) ? m.content : [])
    .map(b => b?.type === 'text' ? b.text : typeof b?.content === 'string' ? b.content : '')
    .join('\n');

test('2.7.0 subUI isolates text/thinking streams into onSubEvent without polluting parent UI', () => {
    const parentCalls = [];
    const subEvents = [];
    const parentUi = {
        text: d => parentCalls.push(['text', d]),
        thinking: d => parentCalls.push(['thinking', d]),
        endStream: () => parentCalls.push(['endStream']),
        toolStart: (n, l, c) => parentCalls.push(['toolStart', n, c.parentId]),
        toolEnd: (n, o, ms, c) => parentCalls.push(['toolEnd', n, c.parentId]),
        toolProgress: (ch, c) => parentCalls.push(['toolProgress', ch, c.parentId]),
        diff: () => { },
        status: t => parentCalls.push(['status', t]),
        info: m => parentCalls.push(['info', m]),
        warn: m => parentCalls.push(['warn', m]),
        error: m => parentCalls.push(['error', m]),
        askPermission: () => Promise.resolve('allow'),
    };
    const ui = subUI(parentUi, { parentId: 'call_42', description: '接口设计', onSubEvent: ev => subEvents.push(ev) });
    ui.thinking('先看路由');
    ui.text('建议支持分页');
    ui.endStream();
    ui.toolStart('Read', 'src/api.js', { id: 't1', input: { path: 'src/api.js' } });
    ui.toolEnd('Read', { content: 'ok', display: '10 行' }, 25, { id: 't1', input: {} });

    assert.equal(parentCalls.filter(c => c[0] === 'text' || c[0] === 'thinking').length, 0, 'main transcript must stay clean');
    assert.deepEqual(subEvents.map(e => e.type), ['thinking', 'text', 'endStream', 'toolStart', 'toolEnd']);
    assert.equal(subEvents[0].delta, '先看路由');
    assert.equal(subEvents[1].delta, '建议支持分页');
    assert.equal(subEvents[3].call.parentId, 'call_42');
});

test('2.7.0 chatWithSubagent steers a running sub-agent live and embeds refinement note in parent report', async () => {
    const taskTool = makeTaskTool([{ name: 'explore', label: '探索员', description: 'Explore' }], 'explore');
    const readTool = { name: 'Read', description: 'read', schema: { type: 'object', properties: {} }, readOnly: true, run: async () => ({ content: 'existing api spec' }) };
    let releaseRead;
    const readStarted = new Promise(r => { releaseRead = r; });
    let resumeTool;
    const toolGate = new Promise(r => { resumeTool = r; });
    const gatedRead = {
        ...readTool,
        async run() {
            releaseRead();
            await toolGate;
            return { content: 'existing api spec' };
        },
    };
    const subSeenPrompts = [];
    const subEvents = [];
    let parentTurn = 0;
    let parentToolResult = '';

    const parent = new Agent({
        provider: {
            r: MAIN_R,
            async call(req) {
                parentTurn++;
                if (parentTurn === 1) {
                    return {
                        stopReason: 'tool_use',
                        usage,
                        content: [{ type: 'tool_use', id: 'task_live_1', name: 'Task', input: { description: '设计导出接口', prompt: '实现一个导出接口', subagent_type: 'explore' } }],
                    };
                }
                const tr = req.messages.flatMap(m => m.content ?? []).find(b => b.type === 'tool_result' && b.tool_use_id === 'task_live_1');
                parentToolResult = String(tr?.content ?? '');
                return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: '收到子 Agent 细化后的结果' }] };
            },
        },
        tools: [taskTool, gatedRead],
        system: 'MAIN',
        cwd: scratch,
        ui: quietUi(),
        mode: 'ask',
        makeSubagent: req => {
            let subCalls = 0;
            return new Agent({
                provider: {
                    r: SUB_R,
                    async call(callReq, cb) {
                        subCalls++;
                        subSeenPrompts.push(callReq.messages.map(msgText).join('\n'));
                        if (subCalls === 1) {
                            cb?.onText?.('先读取接口定义。');
                            return { stopReason: 'tool_use', usage, content: [{ type: 'text', text: '先读取接口定义。' }, { type: 'tool_use', id: 'sr1', name: 'Read', input: {} }] };
                        }
                        const reply = '已按用户细化要求改为 UTF-8 BOM CSV 并隐藏敏感字段。';
                        cb?.onText?.(reply);
                        return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: reply }] };
                    },
                },
                tools: [gatedRead],
                system: 'SUB',
                cwd: scratch,
                ui: subUI(quietUi(), req),
                mode: 'ask',
                isSubagent: true,
            });
        },
    });
    parent.onSubagentEvent = ev => subEvents.push(ev);

    const runPromise = parent.send('派子 Agent 设计导出接口');
    await readStarted;

    // 运行中通过 callId 直接向子 Agent 插话细化需求
    const steered = await parent.chatWithSubagent('task_live_1', '改成导出 UTF-8 BOM CSV，且过滤敏感 token 字段');
    assert.equal(steered.ok, true);
    assert.equal(steered.mode, 'steered');
    assert.equal(steered.userTurns, 1);

    resumeTool();
    await runPromise;

    assert.equal(subSeenPrompts.length, 2);
    assert.match(subSeenPrompts[1], /Direct message from the user while you are running/);
    assert.match(subSeenPrompts[1], /UTF-8 BOM CSV/);
    assert.match(parentToolResult, /已按用户细化要求改为 UTF-8 BOM CSV/);
    assert.match(parentToolResult, /User direct refinement note: the user directly chatted with this sub-agent \(1 message\)/);
    assert.ok(subEvents.some(e => e.kind === 'item' && e.item?.kind === 'user' && e.item?.steered === true));
});

test('2.7.0 interactive_refine pauses in awaiting_user, supports refineOnly + execute chat without waking parent, and syncs brief back', async () => {
    const taskTool = makeTaskTool([{ name: 'explore', label: '探索员', description: 'Explore' }], 'explore');
    let parentCalls = 0;
    const subPromptHistory = [];

    const parent = new Agent({
        provider: {
            r: MAIN_R,
            async call() {
                parentCalls++;
                if (parentCalls === 1) {
                    return {
                        stopReason: 'tool_use',
                        usage,
                        content: [{
                            type: 'tool_use',
                            id: 'task_ref_1',
                            name: 'Task',
                            input: {
                                description: '登录鉴权改造',
                                prompt: '把登录改成 JWT + Refresh Token',
                                subagent_type: 'explore',
                                interactive_refine: true,
                            },
                        }],
                    };
                }
                return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: '已派出子 Agent，请直接点「对话」细化需求。' }] };
            },
        },
        tools: [taskTool],
        system: 'MAIN',
        cwd: scratch,
        ui: quietUi(),
        mode: 'ask',
        makeSubagent: req => new Agent({
            provider: {
                r: SUB_R,
                async call(callReq, cb) {
                    const joined = callReq.messages.map(msgText).join('\n');
                    subPromptHistory.push(joined);
                    const reply = subPromptHistory.length === 1
                        ? '请确认：1) Access Token 有效期？2) Refresh Token 是否需要轮换？'
                        : subPromptHistory.length === 2
                            ? '细化方案已更新：Access 15 分钟，Refresh 7 天单次轮换（尚未改文件，等你确认）。'
                            : '已按确认方案完成 JWT + Refresh Token 轮换实现。';
                    cb?.onText?.(reply);
                    return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: reply }] };
                },
            },
            tools: [],
            system: 'SUB',
            cwd: scratch,
            ui: subUI(quietUi(), req),
            mode: 'ask',
            isSubagent: true,
        }),
    });

    await parent.send('开一个子 Agent 让我细化登录需求');
    assert.equal(parentCalls, 2);

    // Task 工具结果不判错，且子 Agent 进入 awaiting_user
    const tr = parent.messages.flatMap(m => m.content ?? []).find(b => b.type === 'tool_result' && b.tool_use_id === 'task_ref_1');
    assert.notEqual(tr.is_error, true);
    assert.match(String(tr.content), /status: awaiting_user/);
    assert.match(subPromptHistory[0], /Interactive refinement mode enabled/);

    const list = parent.listSubagents();
    assert.equal(list.length, 1);
    assert.equal(list[0].status, 'awaiting_user');
    assert.equal(parent.subagentsSummary().awaitingUser, 1);
    const agentId = list[0].id;
    const parentMsgCountBefore = parent.messages.length;

    // 轮次 1：用户以 refineOnly=true 直接和子 Agent 讨论细化（不唤醒主 Agent）
    const r1 = await parent.chatWithSubagent(agentId, 'Access 15 分钟，Refresh 7 天并启用单次轮换', { refineOnly: true });
    assert.equal(r1.mode, 'resumed');
    await r1.done;
    assert.equal(parentCalls, 2, 'direct sub-agent chat must not wake main agent');
    assert.equal(parent.messages.length, parentMsgCountBefore);
    assert.match(subPromptHistory[1], /REQUIREMENT REFINEMENT ONLY/);
    assert.match(subPromptHistory[1], /把登录改成 JWT \+ Refresh Token/, 'retains original task context');
    assert.equal(parent.listSubagents()[0].status, 'awaiting_user');
    assert.equal(parent.listSubagents()[0].userTurns, 1);
    assert.equal(parent.listSubagents()[0].pendingSync, true);

    // 轮次 2：用户确认执行（refineOnly=false）
    const r2 = await parent.chatWithSubagent(agentId, '确认方案，开始实现', { refineOnly: false });
    await r2.done;
    assert.equal(parent.listSubagents()[0].status, 'done');
    assert.equal(parent.listSubagents()[0].userTurns, 2);
    assert.match(subPromptHistory[2], /Access 15 分钟/, 'retains prior user refinement turn');

    // 导出/导入 subArtifacts（模拟重启 JANUS 后恢复对话历史并继续聊）
    const exported = parent.exportSubArtifacts();
    const freshParent = new Agent({
        provider: { r: MAIN_R, async call() { return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: 'ok' }] }; } },
        tools: [taskTool],
        system: 'MAIN',
        cwd: scratch,
        ui: quietUi(),
        mode: 'ask',
        makeSubagent: req => new Agent({
            provider: {
                r: SUB_R,
                async call(callReq) {
                    const txt = callReq.messages.map(msgText).join('\n');
                    assert.match(txt, /Recovered context from earlier sub-agent/);
                    return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: '重启后已继续补充单测' }] };
                },
            },
            tools: [],
            system: 'SUB',
            cwd: scratch,
            ui: subUI(quietUi(), req),
            mode: 'ask',
            isSubagent: true,
        }),
    });
    freshParent.importSubArtifacts(exported);
    const hist = freshParent.getSubagentHistory(agentId);
    assert.ok(hist);
    assert.equal(hist.meta.userTurns, 2);
    assert.ok(hist.items.some(i => i.kind === 'delegate' && i.text.includes('JWT')));
    assert.ok(hist.items.some(i => i.kind === 'user' && i.text.includes('Access 15 分钟')));
    assert.ok(hist.items.some(i => i.kind === 'assistant' && i.text.includes('完成 JWT')));

    const r3 = await freshParent.chatWithSubagent(agentId, '再补一下过期 Refresh Token 的单测');
    await r3.done;
    assert.equal(freshParent.listSubagents()[0].userTurns, 3);

    // 同步简报回主 Agent 上下文并清除 pendingSync
    const synced = freshParent.markSubagentSynced(agentId, 'note');
    assert.match(synced.brief, /<subagent-user-refinement agent_id="/);
    assert.match(synced.brief, /Access 15 分钟/);
    assert.match(synced.brief, /重启后已继续补充单测/);
    assert.equal(freshParent.listSubagents()[0].pendingSync, false);
    assert.ok(freshParent.pendingNotes.some(n => n.includes(agentId)));
});

test('2.7.0 historical fallback sub-agent history and helper formatting work cleanly', () => {
    const a = new Agent({
        provider: { r: MAIN_R, async call() { return { stopReason: 'end_turn', usage, content: [] }; } },
        tools: [],
        system: 'MAIN',
        cwd: scratch,
        ui: quietUi(),
        mode: 'ask',
    });
    const hist = a.getSubagentHistory('old_call_9', {
        callId: 'old_call_9',
        agentType: 'reviewer',
        description: '旧会话代码审查',
        prompt: '审查 auth.js',
        output: '发现 1 处边界问题',
        status: 'done',
        ts: 1700000000000,
    });
    assert.equal(hist.meta.historicalOnly, true);
    assert.equal(hist.items.length, 2);
    assert.equal(hist.items[0].kind, 'delegate');
    assert.equal(hist.items[1].kind, 'assistant');

    const normalized = normalizeSubagentChatLog([
        { kind: 'delegate', text: 'root task' },
        ...Array.from({ length: 10 }, (_, i) => ({ kind: 'user', text: `turn ${i}` })),
    ], { maxEntries: 4 });
    assert.equal(normalized.length, 4);
    assert.equal(normalized[0].kind, 'delegate', 'preserves initial delegation when trimming');

    assert.match(formatDirectUserSubagentPrompt('改接口', { refineOnly: true }), /REQUIREMENT REFINEMENT ONLY/);
    assert.match(INTERACTIVE_REFINE_INSTRUCTION, /clarifying questions/i);
    assert.equal(buildSubagentCompletionRefinementNote({ userTurns: 0 }), '');
    assert.match(buildSubagentRefinementBrief({ id: 'exp-1', type: 'explore', description: '任务A', userTurns: 1, userRefinements: [{ text: '只要 JSON' }], result: '已改' }), /只要 JSON/);
    const rec = reconstructChatLog({
        initialPrompt: '初稿',
        messages: [
            { role: 'user', content: [{ type: 'text', text: '初稿' }] },
            { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: '答复' }] },
        ],
    });
    assert.deepEqual(rec.map(x => x.kind), ['delegate', 'thinking', 'assistant']);
});

test('2.7.0 wiring: IPC handlers, subagent drawer entries, and ZCode topbar folder split button', () => {
    const mainProc = fs.readFileSync(path.join(ROOT, 'desktop/main/main.js'), 'utf8');
    const manager = fs.readFileSync(path.join(ROOT, 'desktop/main/manager.js'), 'utf8');
    const rendererMain = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/main.js'), 'utf8');
    const transcript = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/transcript.js'), 'utf8');
    const panel = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/panel.js'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'desktop/renderer/zcode-design.css'), 'utf8');
    const drawer = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/subagent-chat.js'), 'utf8');

    for (const ch of ['subagent.list', 'subagent.history', 'subagent.send', 'subagent.stop', 'subagent.sync', 'shell.terminal']) {
        assert.ok(mainProc.includes(`'${ch}'`), `missing IPC handler ${ch}`);
    }
    assert.match(mainProc, /function openEditor\(loc, editorId\)/);
    assert.match(mainProc, /function openExternalTerminal\(loc\)/);
    assert.match(manager, /_makeSubagentEventBridge/);
    assert.match(manager, /async chatSubagent\(/);
    assert.match(manager, /async syncSubagent\(/);

    assert.match(rendererMain, /ws-open-split/);
    assert.match(rendererMain, /zcodeFolderSvg/);
    assert.match(rendererMain, /syncWsOpenSplit/);
    assert.match(rendererMain, /call\('shell\.terminal'/);
    assert.match(rendererMain, /SubagentChatDrawer/);
    assert.match(rendererMain, /ev\.type === 'subagent'/);
    assert.match(transcript, /sc-inline-btn/);
    assert.match(transcript, /this\.a\.chatAgent/);
    assert.match(panel, /this\.hooks\?\.chatAgent/);
    assert.match(drawer, /仅细化需求/);
    assert.match(drawer, /同步并让主 Agent 立即继续/);
    assert.match(css, /\.ws-open-split\s*\{/);
    assert.match(css, /\.sc-drawer\s*\{/);
});
