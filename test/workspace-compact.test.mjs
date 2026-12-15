import assert from 'node:assert/strict';
import test from 'node:test';
import { restoreWindowBounds } from '../desktop/main/window-bounds.js';
import { fitWorkspace } from '../desktop/renderer/src/workspace-layout.js';

const screen = (width, height, x = 0) => ({ workArea: { width, height, x, y: 0 } });
const hd = screen(1920, 1040);

test('a narrow saved window stays next to other apps after restart, on either screen', () => {
    const left = screen(1366, 728, -1366);
    for (const x of [1310, -610]) {
        const position = Object.freeze({ x, y: 24, width: 610, height: 640, maximized: false });
        assert.deepEqual(restoreWindowBounds(position, [left, hd], hd), {
            ...position, minWidth: 560, minHeight: 600,
        });
    }
    const normal = restoreWindowBounds(undefined, [hd], hd);
    assert.deepEqual([normal.width, normal.height], [1320, 860]);
});

test('minimum size and title bar still fit tiny screens or a disconnected monitor', () => {
    const small = screen(510, 480);
    const position = { x: -1500, y: -90, width: 620, height: 680 };
    assert.deepEqual(restoreWindowBounds(position, [small], small), {
        x: 0, y: 0, width: 510, height: 480, minWidth: 510, minHeight: 480, maximized: false,
    });
    const clamped = restoreWindowBounds({ x: 1800, y: -30, width: 200, height: 300 }, [hd], hd);
    assert.deepEqual([clamped.x, clamped.y, clamped.width, clamped.height], [1360, 0, 560, 600]);
});

test('a floating panel leaves the main column intact and the preferred widths recover on a wide screen', () => {
    const prefs = Object.freeze({ rails: 84, sidebar: 305, panel: 485, panelOpen: true });
    for (const width of [560, 600, 680, 740]) {
        const result = fitWorkspace({ ...prefs, width, sidebarOpen: false });
        assert.equal(result.floating, true);
        assert.ok(result.panel <= width - prefs.rails - 48);
    }
    const desktop = fitWorkspace({ ...prefs, width: 1450, sidebarOpen: true });
    assert.equal(desktop.floating, false);
    assert.deepEqual([desktop.sidebar, desktop.panel], [prefs.sidebar, prefs.panel]);
});
