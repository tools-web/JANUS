import test from 'node:test';
import assert from 'node:assert/strict';
import { makeComputerTool } from '../desktop/main/computer.js';

function rig(options = {}) {
    const primary = { id: 1, scaleFactor: 2, bounds: { x: 0, y: 0 }, size: { width: 1280, height: 720 } };
    const second = { id: 2, scaleFactor: 1.5, bounds: { x: -1200, y: -20 }, size: { width: 1200, height: 800 } };
    const screen = { getPrimaryDisplay: () => primary, getAllDisplays: () => [second, primary],
        dipToScreenPoint: p => p.x === 0 ? p : { x: -1800, y: -10 } };
    const events = [];
    const window = { hwnd: 23, pid: 7, title: 'Demo', fg: true };
    const entry = { type: 'Edit', runtimeId: 'rid:7,2', name: 'Name', id: 'entry', enabled: true, focused: true,
        x: 40, y: 100, w: 60, h: 20 };
    const tool = makeComputerTool({
        nut: null, screen, platform: 'win32',
        desktopCapturer: { getSources: async () => { throw new Error('capture failed'); } },
        windowsInput: async action => { events.push(action); return { ok: true }; },
        runUia: async req => {
            if (req.action === 'ui_tree') return { ok: true, window, elements: [{ ...entry }] };
            if (req.action === 'resolve_element') return { ok: true, window, element: { ...entry, clickX: 211, clickY: 161 } };
            if (req.action === 'focus_window') return { ok: true, window, activated: window.fg };
            return { ok: true, windows: [window] };
        }, ...options,
    });
    return { tool, events, entry, window, second, run: (action, rest = {}, ctx = {}) => tool.run({ action, ...rest }, ctx) };
}

test('explicit second monitor uses converted Windows origin, not primary DPI or a stale screen', async () => {
    const { run, events, second } = rig();
    await run('mouse_move', { x: 640, y: 0, display: 1 });
    assert.deepEqual(events[0], { action: 'mouse_move', x: -900, y: -10 });
    await assert.rejects(run('left_click', { x: 0, y: 0, display: 3 }), /显示器/);
    await assert.rejects(run('left_click', { x: 1280, y: 0 }), /坐标/);
    await assert.rejects(run('left_click', { x: 4 }), /同时/);
    second.id = 3;
    await assert.rejects(run('left_click', { x: 4, y: 3 }), /布局/);
    assert.equal(events.length, 1);
});

test('wrong display sources never silently become the target image', async () => {
    const { run } = rig({ desktopCapturer: { getSources: async () => [{ display_id: '1', thumbnail: {} }] } });
    await assert.rejects(run('screenshot', { display: 1 }), /屏幕/);
});

test('fresh hit point and keyboard focus required for typing into a control', async () => {
    const { run, events, entry } = rig();
    await run('ui_tree', { hwnd: 23 });
    await run('type_element', { ref: 1, text: '春天' });
    assert.deepEqual(events, [{ action: 'left_click', x: 211, y: 161, keys: [] }, { action: 'type', text: '春天' }]);
    entry.focused = false;
    await assert.rejects(run('type_element', { ref: 1, text: 'blocked' }), /焦点/);
    assert.equal(events.length, 3);
    entry.runtimeId = 'rid:7,3';
    await assert.rejects(run('click_element', { ref: 1 }), /变化/);
    assert.equal(events.length, 3);
});

test('password, disabled, and vanished controls cannot receive clicks even if their numbers are reused', async () => {
    const { entry, run, events } = rig();
    await run('ui_tree');
    entry.enabled = false;
    await assert.rejects(run('click_element', { ref: 1 }));
    entry.password = true;
    entry.value = 'must-not-disclose';
    assert.doesNotMatch((await run('ui_tree')).content, /must-not-disclose/);
    await assert.rejects(run('click_element', { ref: 1 }));
    await assert.rejects(run('type_element', { ref: 90, text: 'no' }));
    assert.deepEqual(events, []);
});

test('focus is verified and raw keyboard input cannot default to the active JANUS window', async () => {
    const { run, window, events } = rig({ soloWindow: () => ({ isFocused: () => true }) });
    await assert.rejects(run('type', { text: 'no' }), /前台/);
    window.fg = false;
    await assert.rejects(run('focus_window', { hwnd: 23 }), /焦点/);
    await assert.rejects(run('key', { hwnd: 23, text: 'ctrl+s' }), /焦点/);
    window.fg = true;
    await run('key', { hwnd: 23, text: 'ctrl+s' });
    assert.deepEqual(events, [{ action: 'key', keys: [162, 83] }]);
});

test('successful operation is never misreported as a failure when follow-up capture fails', async () => {
    const { run, events } = rig();
    const result = await run('left_click', { x: 6, y: 8, screenshot_after: true, delay_ms: 0 });
    assert.match(result.content, /left_click done/);
    assert.match(result.content, /勿重复执行/);
    assert.equal(events.length, 1);
});

test('explicitly text-only models receive window metadata and UIA instructions without capturing pixels', async () => {
    let captured = false;
    const { run } = rig({ desktopCapturer: { async getSources() { captured = true; } } });
    assert.match((await run('screenshot', {}, { vision: false })).content, /ui_tree/);
    assert.equal(captured, false);
});

test('sequence reports partial completion, and rejects invalid nested steps before the first action', async () => {
    const { run, events } = rig();
    const move = { action: 'mouse_move', x: 1, y: 2, delay_ms: 0 };
    await assert.rejects(run('sequence', { steps: [move, { action: 'sequence' }] }), /未执行/);
    assert.equal(events.length, 0);
    await assert.rejects(run('sequence', { steps: [move, { action: 'click_element', ref: 99 }, move] }), /已完成 1 步/);
    assert.equal(events.length, 1);
});

test('serialized desktop calls respect cancellation while waiting and revoke on disposal', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const first = rig({ windowsInput: async () => { await gate; return { ok: true }; } });
    const { tool, events, run } = rig();
    tool.trustDesktop();
    const current = first.run('left_click');
    const pending = run('type', { text: 'no' });
    tool.dispose();
    release();
    await current;
    await assert.rejects(pending, /Interrupted/);
    assert.equal(tool.isDesktopTrusted(), false);
    assert.equal(events.length, 0);
});
