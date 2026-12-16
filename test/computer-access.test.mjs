import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { Agent } from '../src/agent.js';
import { DesktopUI, Manager } from '../desktop/main/manager.js';
import { makeComputerTool } from '../desktop/main/computer.js';

// Exercise the permission bridge with an in-memory tool. Never access a desktop.
const rule = 'Computer(desktop)';
const warning = 'Desktop access';
const once = { ok: true, by: 'user' };
const remembered = { ok: true, by: 'session' };
const click = { action: 'left_click' };
const screen = { action: 'screenshot' };
const clipboard = { action: 'clipboard_get' };
const sequence = (...steps) => ({ action: 'sequence', steps });
function computer() {
    let trusted = false;
    let disposed = false;
    return {
        name: 'Computer', ruleArg: () => 'desktop', sensitive: () => warning, readOnly: false,
        // Deliberately leave the inner actions for the agent's independent check.
        canTrustDesktop: input => !disposed && ['screenshot', 'left_click', 'sequence'].includes(input?.action),
        isDesktopTrusted: () => trusted,
        trustDesktop() { assert.equal(disposed, false); trusted = true; },
        dispose() { disposed = true; trusted = false; },
        run() { assert.fail('permission checks must not execute desktop actions'); },
    };
}
function fixture(options = {}, tool = computer()) {
    const requests = [];
    const agent = new Agent({
        tools: [tool], mode: 'direct', interactive: true, desktopCommands: true,
        host: { kind: 'local', path, inside: (base, file) => !path.relative(base, file).startsWith('..') },
        cwd: import.meta.dirname,
        ui: { askPermission(req) { requests.push(req); return 'always'; } },
        ...options,
    });
    const permit = (input = click, hook, signal) => agent.permit(tool, input, 'demo', hook, signal);
    return { agent, tool, permit, requests };
}

test('only explicit session approval grants desktop access, independent of mode and general rules', async () => {
    for (const mode of ['ask', 'edits', 'direct', 'auto', 'yolo']) {
        const f = fixture({ mode, allow: [rule] });
        f.agent.sessionRules.push(rule);
        assert.deepEqual(await f.permit(screen), once);
        assert.equal(f.requests.length, 1);
        assert.equal(f.requests[0].alwaysRule, rule);
        assert.equal(f.requests[0].danger, warning);
        assert.equal(f.requests[0].canDirect, undefined);
        assert.deepEqual(await f.permit(click), remembered);
        assert.deepEqual(await f.permit(sequence(click, screen)), remembered);
        assert.equal(f.requests.length, 1);
        assert.deepEqual(f.agent.sessionRules, [rule]);
        assert.equal(f.agent.mode, mode);
        f.tool.dispose();
        assert.equal(f.requests[0].alreadyAllowed(), false);
        const other = fixture({ mode });
        assert.deepEqual(await other.permit(), once);
        assert.deepEqual(other.agent.sessionRules, []);
    }
});

test('allowing once stays available for sensitive actions and never creates a grant', async () => {
    const seen = [];
    const f = fixture({ ui: { askPermission(req) { seen.push(req.alwaysRule); return 'yes'; } } });
    for (const input of [screen, click, clipboard, { action: 'open_app' }, { action: 'window_action', window_op: 'close' }])
        assert.deepEqual(await f.permit(input), once);
    assert.deepEqual(seen, [rule, rule, '', '', '']);
    assert.equal(f.tool.isDesktopTrusted(), false);
    assert.deepEqual(f.agent.sessionRules, []);
});

test('the installed Computer policy separates screenshot access from a read-only wait and resets on toggle', async () => {
    const tool = makeComputerTool({ nut: null, screen: {}, desktopCapturer: {}, clipboard: {}, shell: {} });
    const f = fixture({}, tool);
    assert.equal((await f.permit({ action: 'wait' })).ok, true);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(await f.permit({ action: 'wait', screenshot_after: true }), once);
    assert.equal(f.requests[0].alwaysRule, rule);
    assert.deepEqual(await f.permit(sequence({ action: 'focus_window', hwnd: 123 }, click)), remembered);
    assert.deepEqual(await f.permit({ action: 'read_screen' }), remembered);
    for (const step of [clipboard, { action: 'open_app' }, { action: 'window_action', window_op: 'close' }]) {
        assert.equal((await f.permit(sequence(click, step))).ok, false);
        assert.equal(f.requests.at(-1).alwaysRule, '');
    }
    tool.dispose();
    assert.equal(tool.isDesktopTrusted(), false);
    assert.equal(f.requests[0].alreadyAllowed(), false);
    assert.equal((await f.permit()).ok, false);
});

test('sensitive and malformed sequences stay out of the session grant even with a forged always reply', async () => {
    const f = fixture();
    assert.deepEqual(await f.permit(), once);
    for (const input of [clipboard, sequence(), sequence(click, clipboard), sequence(click, null),
        sequence(sequence(click)), sequence({ action: 'open_app' }), sequence({ action: 'window_action', window_op: 'close' })]) {
        assert.equal((await f.permit(input)).ok, false);
        assert.equal(f.requests.at(-1).alwaysRule, '');
        assert.equal(f.requests.at(-1).alreadyAllowed(), false);
    }
    assert.deepEqual(f.agent.sessionRules, []);
});

test('an existing grant cannot override host, role, phase, taint, deny, hooks or unrelated hazards', async () => {
    for (const options of [
        { interactive: false }, { interactive: undefined }, { desktopCommands: false },
        { host: { kind: 'ssh', path } }, { isSubagent: true }, { mode: 'plan' },
        { phasePolicy: { allowedTools: ['Computer'] } }, { deny: [rule] },
    ]) {
        const f = fixture(options);
        f.tool.trustDesktop();
        assert.equal((await f.permit()).ok, false);
        for (const card of f.requests) assert.equal(card.alwaysRule, '');
    }
    for (const change of [
        f => { f.agent.parent = fixture().agent; },
        f => { f.agent.tainted = true; },
        f => { f.tool.paths = () => ['../outside.txt']; },
        f => { f.tool.danger = () => warning; },
        f => { f.tool.danger = () => 'Other danger'; f.agent.mode = 'yolo'; },
    ]) {
        const f = fixture();
        f.tool.trustDesktop();
        change(f);
        assert.equal((await f.permit()).ok, false);
        assert.equal(f.requests[0].alwaysRule, '');
    }
    const f = fixture();
    f.tool.trustDesktop();
    assert.equal((await f.permit(click, 'ask')).ok, false);
    assert.equal(f.requests[0].alwaysRule, '');
});

test('stale and aborted approvals cannot activate an old or replacement tool', async () => {
    for (const expire of [
        f => { f.tool.dispose(); },
        f => { f.agent.tools = [computer()]; },
        f => { f.agent.mode = 'plan'; },
        f => { f.agent.deny.push(rule); },
        f => { f.agent.tainted = true; },
        (_f, controller) => controller.abort(),
    ]) {
        const controller = new AbortController();
        const gate = Promise.withResolvers();
        const f = fixture({ ui: { askPermission: () => gate.promise } });
        const pending = f.permit(screen, undefined, controller.signal);
        expire(f, controller);
        gate.resolve('always');
        assert.equal((await pending).ok, false);
        assert.equal(f.tool.isDesktopTrusted(), false);
        assert.equal(f.agent.tools[0].isDesktopTrusted(), false);
        assert.deepEqual(f.agent.sessionRules, []);
    }
});

test('the desktop queue resolves only other eligible requests for the same tool in the same session', async () => {
    const manager = Object.assign(Object.create(Manager.prototype), {
        live: new Map(), hooks: { emit() {}, notify() {} }, emitState() {},
    });
    const live = { id: 'local', permissions: new Map() };
    const f = fixture({ ui: new DesktopUI(live, manager) });
    live.agent = f.agent;
    manager.live.set(live.id, live);
    const requests = [f.permit(screen), f.permit(click), f.permit(clipboard), f.permit(click, 'ask')];
    const [first, , sensitive, forced] = [...live.permissions.keys()];
    assert.equal(live.permissions.size, 4);
    manager.answerPermission(live.id, first, 'always');
    assert.deepEqual(await requests[0], once);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual([...live.permissions.keys()], [sensitive, forced]);
    assert.deepEqual(await requests[1], once);
    for (const id of [sensitive, forced]) manager.answerPermission(live.id, id, 'no');
    for (const result of await Promise.all(requests.slice(2))) assert.equal(result.ok, false);
    assert.deepEqual(f.agent.sessionRules, []);
});

// Run the real card factory with a minimal DOM, following permission-card.test.mjs.
function renderCard(alwaysRule, remote) {
    const source = readFileSync(new URL('../desktop/renderer/src/main.js', import.meta.url), 'utf8');
    const code = source.slice(source.indexOf('const permShownAt ='), source.indexOf('function questionCard('));
    const req = { pid: 'req', tool: 'Computer', label: '截屏', alwaysRule, danger: warning };
    const view = { sid: 'demo', state: { remote }, perms: [req] };
    const calls = [], askCards = new Map(), buttons = new Map();
    function h(tag, props, ...children) {
        const node = { tag, props, children, dataset: {}, isConnected: true, addEventListener() {},
            focus() {}, setAttribute(name, value) { props[name] = value; } };
        if (tag === 'button') buttons.set(props['data-testid'] ?? props['data-once-answer'], node);
        return node;
    }
    const permCard = vm.runInNewContext(code + '\n;permCard', {
        h, askCards, S: { screen: 'session' }, document: { querySelector: () => null }, currentView: () => view,
        act: fn => fn(), icon: () => null, permPreview: () => null, call: (...args) => calls.push(args),
    });
    const card = permCard(view, req);
    askCards.set('p:demo:req', card);
    return { markup: JSON.stringify(card), calls, req, click: id => buttons.get(id).props.onclick() };
}

test('desktop cards show the limited consent scope, support cancellation, and hide invalid grants', () => {
    for (const card of [renderCard(''), renderCard('Computer(*)'), renderCard(rule, { name: 'ssh' })]) {
        assert.doesNotMatch(card.markup, /perm-scope|perm-direct/);
        card.click('yes');
        assert.deepEqual(card.calls, [['chat.permission', 'demo', 'req', 'yes']]);
    }
    const f = renderCard(rule);
    assert.match(f.markup, /本机窗口.*截屏.*鼠标键盘.*撤销.*读取剪贴板.*打开或关闭程序/);
    f.click('perm-scope-open');
    f.click('perm-scope-cancel');
    assert.deepEqual(f.calls, []);
    f.click('perm-scope-open');
    f.click('perm-scope-confirm');
    assert.deepEqual(f.calls, [['chat.permission', 'demo', 'req', 'always']]);
    const stale = renderCard(rule);
    stale.click('perm-scope-open');
    stale.req.alwaysRule = '';
    stale.click('perm-scope-confirm');
    assert.deepEqual(stale.calls, []);
});
