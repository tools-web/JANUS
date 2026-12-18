import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { Agent } from '../src/agent.js';
import { readRecentAuditEntries } from '../src/audit-ledger.js';
import { Manager, DesktopUI } from '../desktop/main/manager.js';
import { buildItems } from '../desktop/main/transcript.js';
import { makeComputerTool } from '../desktop/main/computer.js';
import { chatInstant, parseInstant, INSTANT_BUSY } from '../desktop/main/freefall-instant.js';
import { subagentTools } from '../src/tools/index.js';

// Isolate the real audit writer even when the test runner inherits a custom home.
const parent = fs.realpathSync(os.tmpdir());
const home = fs.mkdtempSync(path.join(parent, 'janus-instant-chat-'));
const previous = { SOLO_HOME: process.env.SOLO_HOME, SOLO_NO_AUDIT: process.env.SOLO_NO_AUDIT };
process.env.SOLO_HOME = home;
delete process.env.SOLO_NO_AUDIT;
test.after(() => {
    for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    assert.equal(path.dirname(home), parent);
    assert.equal(fs.realpathSync(home), home);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

// The chat/permission/agent chain is real. No model service or desktop API is called.
function fixture(options = {}) {
    const id = randomUUID();
    const env = { id, events: [], saved: [], lookups: [], calls: [], paused: [], ended: [], model: 0, answer: 'yes' };
    const host = { kind: 'local', path, inside: () => true };
    const live = env.live = { id, cwd: import.meta.dirname, host, data: {}, interactive: true,
        attachmentAborts: new Set(), items: [], byId: new Map(), permissions: new Map(), questions: new Map(),
        todos: [], steerItems: [] };
    const manager = env.manager = Object.assign(Object.create(Manager.prototype), {
        live: new Map([[id, live]]), ensure: async () => live, emitState() {}, armQuestionTimer() {}, stateOf: () => ({ title: 'fixture' }),
        save(l) { env.saved.push(structuredClone(l.agent.messages)); },
        hooks: {
            notify() {},
            emit(ev) {
                env.events.push(ev);
                if (ev.type === 'permission' && env.answer)
                    queueMicrotask(() => manager.answerPermission(id, ev.req.pid, env.answer));
            },
        },
    });
    const ui = live.ui = new DesktopUI(live, manager);
    const tool = env.tool = makeComputerTool({ nut: null, screen: {}, desktopCapturer: {}, shell: {}, clipboard: {} });
    tool.instant = text => {
        env.lookups.push(text);
        const parsed = parseInstant(text);
        if (!parsed || env.unbound) return null;
        return env.bound = { ...parsed.action, hwnd: 42, pid: 45, title: 'fixture' };
    };
    tool.run = async (input, ctx) => {
        env.calls.push({ input, ctx });
        return env.perform ? env.perform(ctx) : { content: 'Fixture desktop result.' };
    };
    tool.suspendWatch = signal => env.paused.push(signal);
    tool.endTurn = signal => env.ended.push(signal);
    const hooks = { has: () => false, getSessionId: () => id };
    const agent = live.agent = env.agent = new Agent({
        tools: [tool], mode: 'direct', interactive: true, desktopCommands: true, host, cwd: live.cwd, ui, hooks,
        provider: { r: { name: 'fake', type: 'anthropic', baseURL: 'https://model.invalid', model: 'fake', vision: false } },
        ...options,
    });
    agent.loop = async () => { env.model++; return 'done'; };
    env.send = async (text, opts = {}, attachments = []) => {
        await manager.send(id, text, attachments, { directUser: true, ...opts });
        await manager.whenIdle(id);
    };
    return env;
}

test('an explicit chat command runs without a model key and keeps Computer approval, audit, events and replay', async () => {
    const f = fixture();
    f.answer = 'always';
    f.agent.pendingNotes.push('pending model context');
    f.agent.goal = { status: 'blocked', rounds: 3 };
    await f.send('电脑：向下滚动');
    assert.equal(f.model, 0);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].input, f.bound);
    assert.deepEqual(f.lookups, ['向下滚动']);
    assert.equal(f.calls[0].ctx.turnSignal, f.ended[0]);
    assert.equal(f.calls[0].ctx.signal, f.ended[0]);
    assert.ok(f.ended[0] instanceof AbortSignal);
    assert.deepEqual(f.agent.pendingNotes, ['pending model context']);
    assert.deepEqual(f.agent.goal, { status: 'blocked', rounds: 3 });
    assert.deepEqual(f.saved[0].map(m => m.role), ['user']);
    const messages = f.saved.at(-1);
    assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'user', 'assistant']);
    assert.deepEqual(messages[0].meta, { computerInstant: true });
    assert.equal(messages[1].content[0].id, messages[2].content[0].tool_use_id);
    assert.equal(messages[1].content[0].name, 'Computer');
    const playback = buildItems([], messages, [f.tool], f.live.cwd);
    assert.deepEqual(playback.map(i => i.kind), ['user', 'tool', 'assistant']);
    assert.equal(playback[1].status, 'done');
    assert.equal(playback[1].id, f.live.items[1].id);
    assert.equal(playback[1].output, f.live.items[1].output);
    assert.equal(playback[2].text, f.live.items[2].text);
    assert.equal(f.agent.lastOutcome.status, 'done');
    await f.send('Freefall: next tab');
    assert.equal(f.calls.length, 2);
    assert.equal(f.live.items.filter(i => i.kind === 'tool').at(-1).approval.by, 'session');
    assert.deepEqual(f.paused, [f.ended[0]]);
    assert.equal(f.events.filter(e => e.type === 'permission').length, 1);
    assert.equal(f.events.filter(e => e.type === 'permission-done').length, 1);
    assert.notEqual(f.calls[0].ctx.batch, f.calls[1].ctx.batch);
    assert.deepEqual(readRecentAuditEntries({ sessionId: f.id, tool: 'Computer' }).map(e => e.outcome), ['allow', 'allow']);
    await assert.rejects(f.manager.retry(f.id), /重新发送/);
    assert.equal(f.model, 0);
});

test('a real Freefall ticket survives approval, expires during a delayed prompt and repeats only within one session', async t => {
    const f = fixture();
    let now = 1000, disposed = 0;
    const events = [];
    const win = { hwnd: 89, pid: 95, process: 'notepad', title: 'fixture', fg: true, x: 0, y: 0, w: 700, h: 400 };
    const deps = {
        freefall: true, platform: 'win32', nut: null, screen: {}, desktopCapturer: {}, shell: {}, clipboard: {},
        now: () => now, sleep: async ms => { now += ms; },
        watch: async () => ({ refresh: () => true, dispose: () => { disposed++; } }),
        runUia: async () => ({ ok: true, activated: true, window: { ...win } }),
        observe: async () => ({ window: { ...win }, time: now, signature: 'frame-' + events.length }),
        windowsInput: async input => { events.push(input); return { ok: true }; },
    };
    const tool = makeComputerTool(deps);
    const other = makeComputerTool(deps);
    t.after(() => { tool.dispose(); other.dispose(); });
    f.agent.tools = [tool];
    await tool.run({ action: 'focus_window', hwnd: win.hwnd });
    assert.equal(other.instant('scroll down'), null);
    await f.send('电脑：向下滚动 6 格');
    assert.equal(f.model, 0);
    assert.equal(f.live.items.at(-1).text, f.live.items[1].display);
    assert.match(f.live.items.at(-1).text, /界面已变化/);
    await f.send('Freefall: a little more');
    assert.equal(disposed, 2);
    assert.deepEqual(events.map(e => [e.action, e.hwnd, e.pid, e.direction, e.amount]), [
        ['scroll', 89, 95, 'down', 6], ['scroll', 89, 95, 'down', 3],
    ]);
    now += 15001;
    await assert.rejects(f.send('电脑：再来一点'), /15 秒/);
    assert.equal(f.model, 0);
    f.answer = null;
    const pending = f.send('电脑：下一页');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.live.permissions.size, 1);
    now += 61000;
    f.manager.answerPermission(f.id, [...f.live.permissions.keys()][0], 'yes');
    await pending;
    assert.equal(events.length, 2);
    assert.equal(f.agent.lastOutcome.status, 'halt');
    assert.equal(f.model, 0);
    assert.equal(tool.instant('next tab'), null);
    await assert.rejects(f.send('Freefall: next tab'), /过期/);
    assert.equal(f.model, 0);
});

test('ordinary text, questions, chains and non-chat sources retain the model path', async () => {
    const f = fixture();
    f.agent.provider.r.baseURL = 'http://localhost:50900';
    const text = '电脑：放大';
    for (const s of ['向下滚动', 'Freefall scroll down', '他说电脑：放大', '电脑：放大吗？',
        '电脑：点击保存然后退出', '电脑：下一页\n继续翻页', 'Freefall: copy and zoom in']) await f.send(s);
    f.unbound = true;
    await f.send('帮我看看电脑怎么了');
    f.unbound = false;
    const prior = f.lookups.length;
    for (const opts of [{ directUser: false }, { display: '/expanded' }, { internal: true }, { step: { display: 'test' } }])
        await f.send(text, opts);
    await f.send(text, {}, [{ text: 'attachment' }]);
    assert.equal(f.lookups.length, prior);
    assert.equal(f.model, 13);
    assert.equal(f.calls.length, 0);
});

test('unbound, disabled, remote and busy commands stop before a model or workflow can consume them', async () => {
    const f = fixture();
    f.agent.provider.r.baseURL = 'http://localhost:50900';
    f.unbound = true;
    await assert.rejects(f.send('电脑：放大'), /确认目标窗口/);
    await assert.rejects(f.send('Freefall: again'), /15 秒/);
    f.live.host.kind = 'ssh';
    await assert.rejects(f.send('电脑：放大'), /主会话/);
    f.live.host.kind = 'local';
    f.live.interactive = false;
    await assert.rejects(f.send('电脑：下一页'), /主会话/);
    f.live.interactive = true;
    f.live.data.fgs = {};
    await assert.rejects(f.send('电脑：放大'), /主会话/);
    f.live.data.fgs = undefined;
    f.agent.tools = [];
    await assert.rejects(f.send('电脑：下一页'), /开启电脑操作/);
    f.live.wf = { running: true };
    f.live.questions.set('qid', { view: { qid: 'qid' }, resolve: () => assert.fail('answered workflow') });
    await assert.rejects(f.send('电脑：下一页'), /本轮结束/);
    f.live.wf = undefined;
    f.live.questions.clear();
    f.agent.abort = new AbortController();
    await assert.rejects(f.send('Freefall: next tab'), /本轮结束/);
    assert.equal(await f.manager.steer(f.id, '电脑：下一页'), false);
    assert.equal(f.agent.steerQueue.length, 0);
    assert.equal(f.model, 0);
    assert.deepEqual(f.agent.messages, []);
});

test('busy composer preserves instant commands without steering, auto-queuing or swallowing regular messages', async () => {
    const source = fs.readFileSync(new URL('../desktop/renderer/src/main.js', import.meta.url), 'utf8');
    const first = source.indexOf('const BUILTIN_LOCAL =');
    const last = source.indexOf('\n}', source.indexOf('async function enqueue(', first));
    assert.ok(first > 0 && last > first);
    const saved = [], messages = [], view = { queue: [] };
    const ctx = {
        chatInstant, INSTANT_BUSY, currentView: () => view, S: { views: new Map([['test', view]]) },
        inputOwner: () => ({ key: 'test' }), ensureSession: async () => 'test', busy: () => true,
        preserveUnsent: (_, text) => saved.push(text), errorToast: err => messages.push(err.message),
        draftKey: 'test',
    };
    vm.runInNewContext(source.slice(first, last + 2), ctx);
    for (const text of ['电脑：下一页', 'Freefall: again']) {
        assert.equal(ctx.needsLocalDispatch({ text }), true);
        await ctx.enqueue(text, []);
    }
    assert.deepEqual(saved, ['电脑：下一页', 'Freefall: again']);
    assert.deepEqual(messages, [INSTANT_BUSY, INSTANT_BUSY]);
    assert.equal(ctx.needsLocalDispatch({ text: '电脑：能放大吗？' }), false);
    await ctx.enqueue('电脑：能放大吗？', []);
    assert.deepEqual(view.queue.map(q => q.text), ['电脑：能放大吗？']);
});

test('local actions preserve a prior stop and cannot retry an interrupted desktop sequence', async () => {
    const f = fixture();
    f.live.suppressAutoResume = true;
    f.live.autoTurns = 3;
    f.agent.taskNotes.push('unrelated pending work');
    f.agent.onBackgroundDone = () => f.manager.backgroundDone(f.live);
    await f.send('电脑：复制');
    assert.equal(f.live.suppressAutoResume, true);
    assert.equal(f.live.autoTurns, 3);
    assert.equal(f.model, 0);
    f.agent.messages.push(
        { role: 'user', content: [{ type: 'text', text: '操作窗口' }] },
        { role: 'assistant', content: [{ type: 'tool_use', name: 'Computer',
            input: { action: 'sequence', steps: [{ action: 'ui_tree' }, { action: 'click_element' }] } }] },
        { role: 'user', kind: 'interrupt', content: [] });
    f.agent.rewind = () => assert.fail('rewound an interrupted desktop action');
    await assert.rejects(f.manager.retry(f.id), /已中断/);
    assert.equal(f.model, 0);
});

test('an interrupted observation-only turn can still use ordinary retry', async () => {
    const f = fixture();
    f.agent.messages.push(
        { role: 'user', ts: 1, content: [{ type: 'text', text: '界面上有什么' }] },
        { role: 'assistant', content: [{ type: 'tool_use', name: 'Computer', input: { action: 'ui_tree' } }] },
        { role: 'user', kind: 'interrupt', content: [] });
    f.live.rt = { tools: [f.tool] };
    f.live.setItems = items => { f.live.items = items; };
    f.agent.rewind = async idx => { f.agent.messages.splice(idx); };
    await f.manager.retry(f.id);
    await f.manager.whenIdle(f.id);
    assert.equal(f.model, 1);
    assert.equal(f.calls.length, 0);
});

test('a child cannot inherit Computer through custom tools, a stale reference or an explicit request', async () => {
    const f = fixture({ isSubagent: true });
    const read = { name: 'Read' };
    for (const def of [undefined, {}, { tools: ['Read', 'Computer'] }])
        assert.deepEqual(subagentTools([read, f.tool], def), [read]);
    assert.equal(f.agent.findTool('Computer'), undefined);
    const use = { type: 'tool_use', id: 'child', name: 'Computer', input: { action: 'scroll', direction: 'down' } };
    const result = await f.agent.runOne(use, f.tool, new AbortController().signal, false);
    assert.equal(result.is_error, true);
    assert.match(result.content, /parent agent/);
    assert.equal(f.calls.length, 0);
    assert.equal(f.live.permissions.size, 0);
});

test('permission denial, policy blocks and tool errors never retry through the model', async () => {
    for (const kind of ['deny', 'plan', 'reject', 'hook', 'failed']) {
        const f = fixture();
        if (kind === 'reject') f.answer = 'no';
        if (kind === 'deny') f.agent.deny = ['Computer(desktop)'];
        if (kind === 'plan') f.agent.mode = 'plan';
        if (kind === 'hook') {
            f.agent.hooks.has = name => name === 'PreToolUse';
            f.agent.hooks.run = async () => ({ errors: [], block: 'Fixture refusal' });
        }
        if (kind === 'failed') f.perform = async () => { throw new Error('窗口已变化'); };
        await f.send('电脑：点击预览');
        assert.equal(f.calls.length, kind === 'failed' ? 1 : 0, kind);
        assert.equal(f.model, 0);
        assert.equal(f.ended.length, 1);
        assert.ok(f.agent.messages[2].content[0].is_error, kind);
        assert.notEqual(f.agent.lastOutcome.status, 'done');
        assert.ok(!f.live.items.some(item => item.kind === 'plan'));
        if (kind === 'plan') assert.match(f.live.items.at(-1).text, /计划模式/);
        const audit = readRecentAuditEntries({ sessionId: f.id });
        assert.equal(audit[0].outcome, kind === 'failed' ? 'error' : 'blocked');
    }
});

test('prompt hooks and a tool replacement can stop a prepared command without a model retry', async () => {
    for (const block of [true, false]) {
        const f = fixture();
        f.agent.hooks.has = name => name === 'UserPromptSubmit';
        f.agent.hooks.run = async () => {
            if (!block) f.agent.tools = [{ ...f.tool }];
            return { errors: [], context: [], block: block ? 'Fixture prompt refusal' : undefined };
        };
        await f.send('电脑：复制');
        assert.equal(f.calls.length, 0);
        assert.equal(f.model, 0);
        assert.equal(f.ended.length, 1);
        assert.equal(f.paused.length, 0);
        assert.notEqual(f.agent.lastOutcome.status, 'done');
    }
});

test('stop while waiting for permission or executing cancels the same turn with a paired result', async () => {
    for (const duringRun of [false, true]) {
        const f = fixture();
        if (duringRun) f.perform = ctx => new Promise((_, reject) =>
            ctx.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
        else f.answer = null;
        const done = f.send('Freefall: scroll right');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(f.live.permissions.size, duringRun ? 0 : 1);
        await f.manager.stop(f.id);
        await done;
        assert.equal(f.calls.length, duringRun ? 1 : 0);
        assert.equal(f.agent.lastOutcome.status, 'aborted');
        assert.equal(f.agent.messages.at(-1).kind, 'interrupt');
        assert.equal(f.agent.messages[1].content[0].id, f.agent.messages[2].content[0].tool_use_id);
        assert.equal(f.ended[0].aborted, true);
        assert.equal(f.live.permissions.size, 0);
        assert.equal(f.model, 0);
    }
});

test('visible questions suspend watching before the user can answer, unlike silent or cancelled prompts', async () => {
    const f = fixture();
    const controller = f.agent.abort = new AbortController();
    assert.equal(await f.live.ui.askPermission({ alreadyAllowed: () => true }), 'yes');
    assert.equal(await f.live.ui.askPermission({ signal: AbortSignal.abort() }), 'no');
    await f.live.ui.askQuestion({ question: 'ignored', signal: AbortSignal.abort() });
    assert.equal(f.paused.length, 0);
    const pending = f.live.ui.askQuestion({ question: 'Choose', options: ['A', 'B'], signal: controller.signal });
    assert.deepEqual(f.paused, [controller.signal]);
    const qid = f.events.find(e => e.type === 'question').q.qid;
    f.manager.answerQuestion(f.id, qid, 'B');
    assert.equal(await pending, 'B');
});

test('tool calls in one batch share one marker and separate batches use new markers', async () => {
    const f = fixture();
    f.tool.trustDesktop();
    const use = id => ({ type: 'tool_use', name: 'Computer', id, input: { action: 'scroll', direction: 'down', amount: 1 } });
    const signal = new AbortController().signal;
    await f.agent.runTools([use('a'), use('b')], signal);
    await f.agent.runTools([use('c')], signal);
    const [a, b, c] = f.calls.map(call => call.ctx.batch);
    assert.ok(a && a === b && a !== c);
});
