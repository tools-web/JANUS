import { setTimeout as sleep } from 'node:timers/promises';

// Only match UI Automation metadata. Never use the current value of an edit,
// a visual guess, a regular expression, or the first item of an ambiguous list.
function field(value, key, max) {
    if (value === undefined) return;
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f]/.test(value))
        throw new Error(key + ' 需要有效文字，长度上限为 ' + max + '。');
    return value.trim();
}
const identifier = x => Number.isSafeInteger(x) && x > 0;

export function lookupRequest(input) {
    const { hwnd, pid, selector, timeout_ms = 8000 } = input;
    if (input.screen_fallback !== undefined && typeof input.screen_fallback !== 'boolean')
        throw new Error('screen_fallback 需要布尔值。');
    const title = field(input.title, 'title', 510);
    if ((hwnd !== undefined && !identifier(hwnd)) || (pid !== undefined && (!identifier(pid) || pid > 0x7fffffff)) ||
        !(hwnd || pid || title))
        throw new Error('请用 hwnd、pid 或完整 title 指定单个目标窗口。');
    if (!Number.isSafeInteger(timeout_ms) || timeout_ms < 1 || timeout_ms > 30000)
        throw new Error('timeout_ms 须在 1 到 30000 毫秒之间。');
    if (input.ref !== undefined)
        throw new Error('请单独使用控件编号 ref 或窗口与 selector，不要混用。');
    if (input.query !== undefined)
        throw new Error('请用 selector.name 或 selector.id 精确定位控件。query 仅用于 ui_tree。');
    const request = { hwnd, pid, title, timeout: timeout_ms };
    if (input.action === 'wait_for' && selector === undefined) return request;
    if (!selector || typeof selector !== 'object' || Array.isArray(selector) ||
        Object.keys(selector).some(k => !['name', 'id', 'role'].includes(k)))
        throw new Error('selector 只支持 name、id、role。');
    const name = field(selector.name, 'selector.name', 90);
    const id = field(selector.id, 'selector.id', 60);
    const role = field(selector.role, 'selector.role', 48);
    if (!name && !id) throw new Error('selector 必须提供控件名称 name 或 AutomationId 对应的 id。');
    if (role && !/^[a-z]+$/i.test(role)) throw new Error('selector.role 需要 UIA 控件类型，如 Button 或 Edit。');
    if (role?.toLowerCase() === 'text' && input.action !== 'wait_for')
        throw new Error('静态文字仅用于 wait_for，请选择可交互的控件。');
    return { ...request, selector: { name, id, role } };
}

export function matchesWindow(win, target) {
    return !!win && (!target.hwnd || target.hwnd === win.hwnd) && (!target.pid || target.pid === win.pid) &&
        (!target.title || win.title?.trim().toLowerCase() === target.title.toLowerCase());
}

export function matchesControl(el, selector) {
    return !!el && (!selector.id || (!el.idTruncated && el.id === selector.id)) &&
        (!selector.name || (!el.nameTruncated && el.name === selector.name)) &&
        (!selector.role || el.type?.toLowerCase() === selector.role.toLowerCase());
}

// Only these probes are retried. Lock the window identity as soon as the
// requested window exists. A replacement with the same caption cannot take over.
export async function waitForTarget(request, runUia, signal, matchScreen) {
    const { selector, timeout } = request;
    const requireFront = w => {
        if (request.requireForeground && (!w?.fg || w.minimized))
            throw new Error('核对时目标窗口已不在前台。');
    };
    const end = performance.now() + timeout;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeout);
    const stop = AbortSignal.any([signal, deadline.signal]);
    let waiting = '没有找到指定窗口';
    let target, selectedWindow, nativeSeen = false;
    const check = () => {
        if (signal.aborted) throw new Error('Interrupted');
        if (stop.aborted || performance.now() >= end)
            throw new Error('等待超时（' + timeout + ' 毫秒） · ' + waiting + '。请用 list_windows 或 ui_tree 核对目标。');
    };
    const bounded = async read => {
        check();
        // Some UIA providers hang, and an injected adapter may not handle the signal.
        // No mutating request can be reached by a probe that completes late.
        let cancel;
        const stopped = new Promise((_, reject) => {
            cancel = () => reject(new Error('Interrupted'));
            stop.addEventListener('abort', cancel, { once: true });
        });
        let result;
        try {
            result = await Promise.race([stopped, Promise.resolve().then(() => {
                check();
                return read();
            })]);
        } finally {
            stop.removeEventListener('abort', cancel);
        }
        check();
        return result;
    };
    const probe = async params => {
        const result = await bounded(() => runUia(params, stop, Math.max(1, Math.ceil(end - performance.now()))));
        if (result?.ok === false && result.unavailable === true && params.action === 'ui_tree' && matchScreen && !nativeSeen)
            return { window: selectedWindow, elements: [] };
        if (!result?.ok) throw new Error(result?.error || '无法核实目标窗口或控件，请检查 Windows 自动化组件。');
        return result;
    };
    try {
        for (;;) {
            if (!target) {
                const result = await probe({ action: 'list_windows', all: true });
                const found = (result.windows ?? []).filter(win => matchesWindow(win, request));
                if (found.length > 1) throw new Error('有多个匹配窗口，请用 list_windows 中的 hwnd 指定一个窗口。');
                if (result.truncated) throw new Error('窗口列表不完整，无法确认唯一目标。');
                if (found.length) {
                    selectedWindow = found[0];
                    requireFront(selectedWindow);
                    const { hwnd, pid } = found[0];
                    if (!identifier(hwnd) || !identifier(pid)) throw new Error('无法核实窗口句柄与进程。');
                    target = { hwnd, pid, title: request.title };
                    if (!selector) return { target };
                    waiting = '尚未找到匹配控件';
                }
            }
            if (target) {
                const result = await probe({ action: 'ui_tree', hwnd: target.hwnd, pid: target.pid,
                    selector, maxElements: 2, maxDepth: 12 });
                if (!matchesWindow(result.window, target)) throw new Error('目标窗口已经改变，请重新选择。');
                requireFront(result.window);
                if (!Array.isArray(result.elements)) throw new Error('控件树格式无效，无法确认目标。');
                const found = result.elements.filter(el => matchesControl(el, selector));
                if (found.length > 1) throw new Error('有多个匹配控件，请补充 name、id 或 role，或用 ui_tree 核对控件编号。');
                if (result.truncated) throw new Error('控件树不完整，无法确认唯一目标。请用 ui_tree 核对后按编号操作。');
                const el = found[0];
                if (el) nativeSeen = true;
                if (el?.password) throw new Error('密码控件请手动处理。');
                if (result.window.minimized) waiting = '目标窗口已最小化，请先还原窗口';
                else if (el?.enabled === true) return { target, el };
                else if (el) waiting = '控件已禁用或无法核实可用状态';
                else if (!nativeSeen && matchScreen && result.window.fg !== false) {
                    waiting = '控件树未找到目标，正在用本机屏幕文字定位';
                    const pin = result.window.title && result.window.title.length <= 510 ?
                        { ...target, title:result.window.title } : target;
                    const screen = await bounded(() => matchScreen(pin, stop));
                    if (screen) return screen;
                    waiting = '控件和屏幕文字都未匹配，请核对可见文字';
                } else if (matchScreen && result.window.fg === false) {
                    waiting = '请先用 focus_window 将目标窗口切到前台';
                } else waiting = '尚未找到匹配控件';
            }
            await sleep(Math.min(280, Math.max(1, end - performance.now())), undefined, { signal: stop });
        }
    } catch (error) {
        check();
        throw error;
    } finally {
        clearTimeout(timer);
    }
}
