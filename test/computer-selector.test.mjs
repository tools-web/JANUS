import test from 'node:test';
import assert from 'node:assert/strict';
import { makeComputerTool } from '../desktop/main/computer.js';
import { lookupRequest, matchesControl } from '../desktop/main/computer-selector.js';

const primary = { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0 }, size: { width: 800, height: 600 } };
const screen = { getPrimaryDisplay: () => primary, getAllDisplays: () => [primary] };
const wait = { action: 'wait_for', title: 'Editor', selector: { name: '保存', role: 'Button' } };
const click = { ...wait, action: 'click_element' };
const type = { action: 'type_element', hwnd: 21, selector: { id: 'field' }, text: '样例' };

function harness() {
    const input = [], probes = [];
    const win = { title: 'Editor', pid: 31, hwnd: 21, fg: true };
    const button = { id: 'save', name: '保存', type: 'Button', runtimeId: 'rid:1', enabled: true,
        x: 20, y: 30, w: 80, h: 30, clickX: 60, clickY: 45 };
    const edit = { ...button, id: 'field', type: 'Edit', name: '文件名', runtimeId: 'rid:2', focused: true };
    const api = {
        list_windows: () => ({ ok: true, windows: [win] }),
        ui_tree: () => ({ ok: true, window: win, elements: [button, edit] }),
        resolve_element: req => ({ ok: true, window: win, element: req.runtimeId === button.runtimeId ? button : edit }),
    };
    const tool = makeComputerTool({
        nut: null, platform: 'win32', screen,
        windowsInput: async event => { input.push(event); return { ok: true }; },
        runUia: async (req, signal) => { probes.push(req); return api[req.action](req, signal); },
    });
    return { win, button, edit, input, probes, api, tool };
}

test('a passive wait uses exact window captions and never focuses or captures the desktop', async () => {
    const { api, tool, input, probes, win } = harness();
    api.list_windows = () => ({ ok: true, windows: [{ ...win, hwnd: 22, title: 'Editor preview' }, win] });
    assert.ok(tool.schema.properties.action.enum.includes('wait_for'));
    assert.equal(tool.readOnly(wait), false);
    assert.ok(tool.sensitive(wait));
    assert.equal(tool.canTrustDesktop(wait), true);
    assert.equal(tool.canTrustDesktop({ action: 'sequence', steps: [wait, click] }), true);
    assert.equal(tool.canTrustDesktop({ action: 'sequence', steps: [wait, { action: 'open_app' }] }), false);
    const reply = await tool.run({ action: 'wait_for', title: 'EDITOR' });
    assert.match(reply.content, /窗口已就绪.*hwnd=21 pid=31/);
    assert.deepEqual(probes.map(p => p.action), ['list_windows']);
    assert.deepEqual(input, []);
    tool.dispose();
    assert.equal(tool.canTrustDesktop(wait), false);
});

test('delayed windows and disabled buttons are polled without returning edit values or sending input', async () => {
    const { api, tool, button, win, probes, input } = harness();
    let windows = 0, scans = 0;
    api.list_windows = () => ({ ok: true, windows: ++windows > 1 ? [win] : [] });
    api.ui_tree = req => {
        assert.equal(req.hwnd, win.hwnd);
        assert.equal(req.pid, win.pid);
        return { ok: true, window: win, elements: [{ ...button, value: 'excluded', enabled: ++scans > 1 }] };
    };
    const reply = await tool.run(wait, { vision: false });
    assert.match(reply.content, /控件已就绪.*role=Button/);
    assert.doesNotMatch(JSON.stringify(reply), /excluded/);
    assert.deepEqual(probes.map(p => p.action), ['list_windows', 'list_windows', 'ui_tree', 'ui_tree']);
    assert.deepEqual(input, []);
});

test('a selector click uses the latest verified point and preserves existing UI tree references', async () => {
    const { tool, input, api, button, win, edit } = harness();
    await tool.run({ action: 'ui_tree', hwnd: 21 });
    api.resolve_element = req => ({
        ok: true, window: win, element: req.runtimeId === button.runtimeId ? { ...button, clickX: 411, clickY: 222 } : edit,
    });
    await tool.run(click);
    await tool.run({ action: 'type_element', ref: 2, text: '草稿' });
    assert.deepEqual(input, [
        { action: 'left_click', x: 411, y: 222, keys: [] },
        { action: 'left_click', x: 60, y: 45, keys: [] },
        { action: 'type', text: '草稿' },
    ]);
});

test('name and ID are exact and never match a truncated prefix or a field value', () => {
    const { selector } = lookupRequest({ ...wait, selector: { name: 'Hello', id: 'save', role: 'button' } });
    const el = { name: 'Hello', id: 'save', type: 'Button', value: 'Hello' };
    assert.equal(matchesControl(el, selector), true);
    for (const patch of [{ name: 'hello' }, { name: 'Hello world' }, { name: '' }, { id: 'Save' },
        { nameTruncated: true }, { idTruncated: true }, { type: 'Edit' }])
        assert.equal(matchesControl({ ...el, ...patch }, selector), false);
});

test('malformed selectors fail before the first step of a sequence', async () => {
    const { tool, input, probes } = harness();
    for (const bad of [{ ...wait, title: undefined }, { ...click, ref: 2 }, { ...wait, timeout_ms: 0 },
        { ...wait, timeout_ms: 30001 }, { ...wait, timeout_ms: '1000' }, { ...wait, hwnd: -1 },
        { ...wait, query: 'foo' }, { ...wait, pid: 1.2 }, { ...type, text: null },
        ...[{}, { role: 'Button' }, { id: '' }, { name: 'a', regex: true }, { name: 'a', role: 'Text' }, null]
            .map(selector => ({ ...click, selector }))]) {
        await assert.rejects(tool.run({ action: 'sequence', steps: [{ action: 'left_click' }, bad] }), /未执行任何步骤/);
    }
    assert.deepEqual(input, []);
    assert.deepEqual(probes, []);
});

test('ambiguous windows, duplicate names and incomplete trees fail closed, even if only one match is enabled', async () => {
    const { api, tool, win, button, input } = harness();
    api.list_windows = () => ({ ok: true, windows: [win, { ...win, hwnd: 1 }] });
    await assert.rejects(tool.run(click), /多个匹配窗口/);
    api.ui_tree = () => ({ ok: true, window: win, elements: [button, { ...button, id: 'other', enabled: false }] });
    const exact = { ...click, hwnd: win.hwnd };
    await assert.rejects(tool.run(exact), /多个匹配控件/);
    api.ui_tree = () => ({ ok: true, window: win, truncated: true, elements: [button] });
    await assert.rejects(tool.run(exact), /不完整/);
    assert.deepEqual(input, []);
});

test('identity, name, password, disabled and foreground are rechecked before the click', async () => {
    const { api, tool, win, button, input } = harness();
    for (const patch of [{ window: { ...win, pid: 44 } }, { window: { ...win, title: 'Other' } },
        { window: { ...win, fg: false } }, { ok: false, error: '被遮挡' },
        ...[{ runtimeId: 'rid:3' }, { name: '其他' }, { password: true }, { enabled: false }]
            .map(props => ({ element: { ...button, ...props } }))]) {
        api.resolve_element = () => ({ ok: true, window: win, element: button, ...patch });
        await assert.rejects(tool.run(click), /窗口|遮挡/);
    }
    api.ui_tree = () => ({ ok: true, window: { ...win, hwnd: 22 }, elements: [button] });
    await assert.rejects(tool.run(click), /窗口已经改变/);
    assert.deepEqual(input, []);
});

test('type by ID verifies the same focused edit, and stops after a click if focus was lost', async () => {
    const { tool, api, win, input, edit } = harness();
    await tool.run(type);
    assert.deepEqual(input.map(e => e.action), ['left_click', 'type']);
    for (const patch of [{ window: { ...win, pid: 42 } }, { element: { ...edit, focused: false } },
        { element: { ...edit, id: 'another' } }, { element: { ...edit, password: true } }]) {
        api.resolve_element = req => ({ ok: true, window: win, element: edit, ...(req.focus ? {} : patch) });
        input.length = 0;
        await assert.rejects(tool.run(type), /已点击.*停止输入/);
        assert.deepEqual(input.map(e => e.action), ['left_click']);
    }
});

test('a timed out wait reports disabled controls and never replays the previous step', async () => {
    const { tool, button, input } = harness();
    button.enabled = false;
    await assert.rejects(tool.run({ action: 'sequence', steps: [
        { action: 'left_click', x: 5, y: 5, delay_ms: 0 }, { ...wait, timeout_ms: 75 }, click,
    ] }), /已完成 1 步.*勿重放.*超时.*禁用/);
    assert.deepEqual(input.map(e => e.action), ['left_click']);
});

test('cancellation and timeout release the desktop queue even with a stalled probe', async () => {
    const { api, tool, input } = harness();
    let started;
    const entered = new Promise(resolve => { started = resolve; });
    api.ui_tree = () => { started(); return new Promise(() => {}); };
    const controller = new AbortController();
    const pending = tool.run(click, { signal: controller.signal });
    await entered;
    controller.abort();
    await assert.rejects(pending, /Interrupted/);
    await assert.rejects(tool.run({ ...click, timeout_ms: 75 }), /等待超时/);
    assert.deepEqual(input, []);
    await tool.run({ action: 'wait_for', hwnd: 21 });
});
