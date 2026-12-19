import { runHelper } from '../../src/bundled-helper.js';

export function monitors(screen) {
    if (!screen?.getAllDisplays) throw new Error('无法读取显示器，请在本机桌面使用');
    const primary = screen.getPrimaryDisplay();
    const displays = [...screen.getAllDisplays()].sort((a, b) =>
        Number(b.id === primary.id) - Number(a.id === primary.id) || a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
    return displays.map((d, index) => {
        const scale = d.scaleFactor || 1;
        // Windows DIP origins are not local pixel coordinates multiplied by the
        // destination display's DPI. Ask Chromium for the physical desktop point.
        const origin = screen.dipToScreenPoint?.({ x: d.bounds.x, y: d.bounds.y }) ??
            { x: Math.round(d.bounds.x * scale), y: Math.round(d.bounds.y * scale) };
        return { index, id: String(d.id), primary: d.id === primary.id, scaleFactor: scale,
            bounds: d.bounds, workArea: d.workArea, physX: origin.x, physY: origin.y,
            physW: Math.round(d.size.width * scale), physH: Math.round(d.size.height * scale) };
    });
}

export const virtualKeys = {
    Backspace: 8, Tab: 9, Enter: 13, LeftShift: 160, RightShift: 161, LeftControl: 162, RightControl: 163,
    LeftAlt: 164, RightAlt: 165, Pause: 19, CapsLock: 20, Escape: 27, Space: 32, PageUp: 33, PageDown: 34,
    End: 35, Home: 36, Left: 37, Up: 38, Right: 39, Down: 40, Print: 44, Insert: 45, Delete: 46,
    LeftSuper: 91, RightSuper: 92, Menu: 93, Add: 107, NumLock: 144, ScrollLock: 145,
    AudioMute: 173, AudioVolDown: 174, AudioVolUp: 175, AudioPlay: 179, Semicolon: 186,
    Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Grave: 192,
    LeftBracket: 219, Backslash: 220, RightBracket: 221, Quote: 222,
};
for (let i = 0; i < 26; i++) virtualKeys[String.fromCharCode(65 + i)] = 65 + i;
for (let i = 0; i < 10; i++) virtualKeys['Num' + i] = 48 + i;
for (let i = 1; i <= 24; i++) virtualKeys['F' + i] = 111 + i;

export async function windowsInput(request, signal) {
    const data = await runHelper('input', Buffer.from(JSON.stringify(request), 'utf8'), signal);
    let result;
    try { result = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, '')); }
    catch { throw new Error('Windows 输入组件没有返回有效结果，请核对目标窗口'); }
    if (!result?.ok) throw new Error(result?.error || 'Windows 输入失败，请核对目标窗口');
    return result;
}

const common = new Set(['screenshot', 'read_screen', 'list_displays', 'list_windows', 'cursor_position', 'mouse_move',
    'left_click', 'middle_click', 'right_click', 'double_click', 'triple_click', 'left_click_drag',
    'scroll', 'type', 'key', 'wait', 'wait_for', 'focus_window', 'ui_tree', 'read_window', 'click_element', 'type_element']);
export function sessionAction(input) {
    if (input?.action !== 'sequence') return common.has(input?.action);
    return Array.isArray(input.steps) && input.steps.length >= 1 && input.steps.length <= 12 &&
        input.steps.every(step => !['screenshot', 'read_screen'].includes(step?.action) && common.has(step?.action));
}

// One physical desktop, even when several sessions or tool calls are running.
// A waiting operation checks cancellation again before taking the mouse.
let queue = Promise.resolve();
export function withDesktop(operation) {
    const next = queue.then(operation);
    queue = next.catch(() => {});
    return next;
}
