// 电脑操作 v2（Computer 工具）：多屏高分屏精准坐标 + 中文/Unicode 防输入法粘贴 +
// Windows UI Automation 语义控件树 + 窗口管理 + 平滑拖拽/四向滚动/修饰键点击 + 多步连招与自动截屏。
// 本机 Windows 桌面专用（SSH 会话不提供）。截屏用 Electron desktopCapturer；鼠标键盘用 nut.js；
// 窗口与 UI 控件树用内置 Windows UIAutomationClient（computer-uia.ps1）。
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UIA_SCRIPT = path.join(__dirname, 'computer-uia.ps1');

let _electron;
function loadElectron() {
    if (_electron !== undefined)
        return _electron;
    try {
        const require = createRequire(import.meta.url);
        const mod = require('electron');
        _electron = typeof mod === 'object' && mod ? mod : null;
    }
    catch {
        _electron = null;
    }
    return _electron;
}

export const ACTIONS = [
    'screenshot', 'list_displays', 'cursor_position',
    'mouse_move', 'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click',
    'mouse_down', 'mouse_up', 'left_click_drag', 'scroll',
    'type', 'key', 'wait',
    'clipboard_get', 'clipboard_set',
    'list_windows', 'focus_window', 'window_action', 'open_app',
    'ui_tree', 'click_element', 'type_element',
    'sequence',
];
const READ_ONLY = new Set(['cursor_position', 'wait', 'list_displays', 'list_windows']);
const NEEDS_XY = new Set(['mouse_move', 'left_click_drag']);
const MAX_W = 1280; // 全屏截图发给模型的最大宽度（兼顾清晰度与 token 成本）
const MAX_REGION_W = 1280; // 区域高清放大截屏最大宽度
const MAX_SEQ_STEPS = 12;

/** 懒加载 nut.js：装了才返回，没装返回 null */
let _nut;
export function loadNut() {
    if (_nut !== undefined)
        return _nut;
    try {
        const require = createRequire(import.meta.url);
        _nut = require('@nut-tree-fork/nut-js');
    }
    catch {
        _nut = null;
    }
    return _nut;
}

/** 可中断等待：响应 AbortSignal（按 Esc / 停止立刻中止） */
export function abortableSleep(ms, signal) {
    const dur = Math.max(0, Number(ms) || 0);
    if (signal?.aborted)
        return Promise.reject(new Error('Interrupted'));
    if (dur === 0)
        return Promise.resolve();
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(t);
            reject(new Error('Interrupted'));
        };
        const t = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, dur);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/** "ctrl+shift+k" / "Return" / "alt+Tab" / "F12" → { mods:[Key...], key:Key|null } */
export function resolveKeys(spec, Key) {
    const MOD = {
        ctrl: Key.LeftControl, control: Key.LeftControl, lctrl: Key.LeftControl, rctrl: Key.RightControl,
        alt: Key.LeftAlt, option: Key.LeftAlt, lalt: Key.LeftAlt, ralt: Key.RightAlt,
        shift: Key.LeftShift, lshift: Key.LeftShift, rshift: Key.RightShift,
        win: Key.LeftSuper, cmd: Key.LeftSuper, command: Key.LeftSuper, meta: Key.LeftSuper, super: Key.LeftSuper,
    };
    const NAMED = {
        return: Key.Enter, enter: Key.Enter, esc: Key.Escape, escape: Key.Escape,
        tab: Key.Tab, space: Key.Space, ' ': Key.Space,
        backspace: Key.Backspace, bs: Key.Backspace, delete: Key.Delete, del: Key.Delete, insert: Key.Insert, ins: Key.Insert,
        up: Key.Up, down: Key.Down, left: Key.Left, right: Key.Right,
        arrowup: Key.Up, arrowdown: Key.Down, arrowleft: Key.Left, arrowright: Key.Right,
        home: Key.Home, end: Key.End, pageup: Key.PageUp, pagedown: Key.PageDown, pgup: Key.PageUp, pgdn: Key.PageDown,
        capslock: Key.CapsLock, caps: Key.CapsLock, numlock: Key.NumLock, scrolllock: Key.ScrollLock,
        print: Key.Print, printscreen: Key.Print, prtsc: Key.Print, pause: Key.Pause, menu: Key.Menu, apps: Key.Menu,
        minus: Key.Minus, '-': Key.Minus, equal: Key.Equal, equals: Key.Equal, '=': Key.Equal, plus: Key.Add,
        slash: Key.Slash, '/': Key.Slash, backslash: Key.Backslash, '\\': Key.Backslash,
        comma: Key.Comma, ',': Key.Comma, period: Key.Period, dot: Key.Period, '.': Key.Period,
        semicolon: Key.Semicolon, ';': Key.Semicolon, quote: Key.Quote, "'": Key.Quote,
        leftbracket: Key.LeftBracket, '[': Key.LeftBracket, rightbracket: Key.RightBracket, ']': Key.RightBracket,
        grave: Key.Grave, backtick: Key.Grave, '`': Key.Grave,
        mute: Key.AudioMute, audiomute: Key.AudioMute,
        volup: Key.AudioVolUp, volumeup: Key.AudioVolUp,
        voldown: Key.AudioVolDown, volumedown: Key.AudioVolDown,
        play: Key.AudioPlay, audioplay: Key.AudioPlay,
    };
    const mods = [];
    let key = null;
    // 兼容 "+" 本身作为按键，如 "ctrl++" 或 "plus"
    const rawStr = String(spec ?? '').trim();
    const parts = rawStr === '+' ? ['plus'] : rawStr.replace(/\+\+$/, '+plus').split('+');
    for (const raw of parts) {
        const p = raw.trim().toLowerCase();
        if (!p)
            continue;
        if (p in MOD && MOD[p] != null) {
            if (!mods.includes(MOD[p]))
                mods.push(MOD[p]);
            continue;
        }
        if (p in NAMED && NAMED[p] != null)
            key = NAMED[p];
        else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(p))
            key = Key[`F${p.slice(1)}`] ?? null;
        else if (/^[a-z]$/.test(p))
            key = Key[p.toUpperCase()] ?? null;
        else if (/^[0-9]$/.test(p))
            key = Key[`Num${p}`] ?? null;
        else
            key = Key[raw.trim()] ?? null;
    }
    return { mods, key };
}

export function resolveModifiers(list, Key) {
    if (!Array.isArray(list) || !list.length)
        return [];
    const out = [];
    for (const m of list) {
        const { mods } = resolveKeys(String(m), Key);
        for (const k of mods)
            if (!out.includes(k))
                out.push(k);
    }
    return out;
}

/** 含非 ASCII（中文、Emoji 等）、换行、制表符或显式 paste 时，走剪贴板粘贴以避免 IME 吞字/乱码 */
export function shouldUseClipboardPaste(text, paste) {
    if (paste === true)
        return true;
    if (paste === false)
        return false;
    return /[^\x20-\x7E]/.test(String(text ?? ''));
}

/** 截图坐标系 → Windows 物理像素坐标（支持多屏与任意 DPI 缩放） */
export function mapShotToPhysical(x, y, shot) {
    const sx = shot?.scaleX ?? shot?.scale ?? 1;
    const sy = shot?.scaleY ?? shot?.scale ?? 1;
    const ox = shot?.originX ?? 0;
    const oy = shot?.originY ?? 0;
    let px = Math.round(ox + Number(x) * sx);
    let py = Math.round(oy + Number(y) * sy);
    if (shot?.physW > 0 && shot?.physH > 0) {
        px = Math.max(ox, Math.min(ox + shot.physW - 1, px));
        py = Math.max(oy, Math.min(oy + shot.physH - 1, py));
    }
    return { x: px, y: py };
}

/** Windows 物理像素坐标 → 当前截图坐标系 */
export function mapPhysicalToShot(px, py, shot) {
    const sx = shot?.scaleX ?? shot?.scale ?? 1;
    const sy = shot?.scaleY ?? shot?.scale ?? 1;
    const ox = shot?.originX ?? 0;
    const oy = shot?.originY ?? 0;
    return {
        x: Math.round((Number(px) - ox) / (sx || 1)),
        y: Math.round((Number(py) - oy) / (sy || 1)),
    };
}

/** 执行内置 Windows UI Automation PowerShell 辅助脚本（支持超时与 AbortSignal） */
export function runUiaScript(params, signal, timeoutMs = 8000) {
    if (process.platform !== 'win32')
        return Promise.resolve({ ok: false, error: '仅 Windows 支持 UI Automation' });
    if (signal?.aborted)
        return Promise.reject(new Error('Interrupted'));
    const args = ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', UIA_SCRIPT, '-Action', String(params.action)];
    const push = (flag, val) => {
        if (val !== undefined && val !== null && val !== '')
            args.push(flag, String(val));
    };
    push('-SubAction', params.subAction);
    push('-Hwnd', params.hwnd);
    push('-TargetPid', params.pid);
    push('-Title', params.title);
    push('-Query', params.query);
    push('-MaxElements', params.maxElements);
    push('-MaxDepth', params.maxDepth);
    push('-X', params.x);
    push('-Y', params.y);
    push('-W', params.w);
    push('-H', params.h);

    return new Promise((resolve, reject) => {
        let settled = false;
        const child = execFile('powershell.exe', args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
            if (settled)
                return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            const raw = String(stdout ?? '').trim();
            const line = raw.split(/\r?\n/).reverse().find(l => l.trim().startsWith('{'));
            if (line) {
                try {
                    return resolve(JSON.parse(line));
                }
                catch { }
            }
            if (err)
                return resolve({ ok: false, error: err.killed ? 'UI 树读取超时' : String(err.message || err) });
            resolve({ ok: false, error: 'UI Automation 未返回有效结果' });
        });
        const onAbort = () => {
            if (settled)
                return;
            settled = true;
            try { child.kill(); } catch { }
            reject(new Error('Interrupted'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/** 检测当前电脑操控环境（设置页一键自检使用） */
export async function checkComputerEnv(deps = {}) {
    const platform = deps.platform ?? process.platform;
    if (platform !== 'win32')
        return { ok: false, platform, nut: false, uia: false, displays: [], note: '电脑操作目前仅支持 Windows' };
    const nut = deps.nut !== undefined ? deps.nut : loadNut();
    const el = loadElectron();
    const scr = deps.screen ?? el?.screen;
    const runUia = deps.runUia ?? runUiaScript;
    const displays = (() => {
        try {
            const primary = scr.getPrimaryDisplay();
            return scr.getAllDisplays().map((d, index) => ({
                index,
                id: String(d.id),
                primary: d.id === primary.id,
                width: Math.round(d.size.width * d.scaleFactor),
                height: Math.round(d.size.height * d.scaleFactor),
                scaleFactor: d.scaleFactor,
            }));
        }
        catch {
            return [];
        }
    })();
    const uiaRes = await runUia({ action: 'check' }, undefined, 6000).catch(e => ({ ok: false, error: String(e?.message ?? e) }));
    return {
        ok: Boolean(nut),
        platform,
        nut: Boolean(nut),
        uia: Boolean(uiaRes?.ok),
        windowCount: uiaRes?.windowCount ?? 0,
        foreground: uiaRes?.foreground ?? '',
        displays,
        note: !nut ? '缺少 @nut-tree-fork/nut-js 依赖' : uiaRes?.ok ? '鼠标键盘、多屏高分屏截屏与 Windows UI 控件树均就绪' : '鼠标键盘与截屏就绪；UI 控件树辅助暂不可用',
    };
}

export function makeComputerTool(deps = {}) {
    const nut = deps.nut !== undefined ? deps.nut : loadNut();
    const el = loadElectron();
    const scr = deps.screen ?? el?.screen;
    const capturer = deps.desktopCapturer ?? el?.desktopCapturer;
    const clip = deps.clipboard ?? el?.clipboard;
    const sh = deps.shell ?? el?.shell;
    const runUia = deps.runUia ?? runUiaScript;
    const soloWin = deps.soloWindow ?? (() => null);

    let shot = { displayIndex: 0, originX: 0, originY: 0, physW: 0, physH: 0, outW: 0, outH: 0, scaleX: 1, scaleY: 1 };
    let lastUiElements = [];

    const getDisplays = () => {
        const primary = scr.getPrimaryDisplay();
        const all = scr.getAllDisplays();
        // 主显示器固定排在 0 号位，其余按空间顺序排列
        const sorted = [...all].sort((a, b) => (a.id === primary.id ? -1 : b.id === primary.id ? 1 : (a.bounds.x - b.bounds.x) || (a.bounds.y - b.bounds.y)));
        return sorted.map((d, index) => ({
            index,
            id: String(d.id),
            primary: d.id === primary.id,
            scaleFactor: d.scaleFactor || 1,
            bounds: d.bounds,
            workArea: d.workArea,
            physX: Math.round(d.bounds.x * (d.scaleFactor || 1)),
            physY: Math.round(d.bounds.y * (d.scaleFactor || 1)),
            physW: Math.round(d.size.width * (d.scaleFactor || 1)),
            physH: Math.round(d.size.height * (d.scaleFactor || 1)),
        }));
    };

    const pickDisplay = (idx) => {
        const list = getDisplays();
        const i = idx != null && Number.isInteger(Number(idx)) ? Number(idx) : shot.displayIndex ?? 0;
        return list[i] ?? list[0];
    };

    const ensureShot = (displayIdx) => {
        if (!shot.physW || (displayIdx != null && displayIdx !== shot.displayIndex)) {
            const d = pickDisplay(displayIdx);
            const outW = d.physW > MAX_W ? MAX_W : d.physW;
            const outH = Math.max(1, Math.round(d.physH * (outW / d.physW)));
            shot = {
                displayIndex: d.index,
                originX: d.physX,
                originY: d.physY,
                physW: d.physW,
                physH: d.physH,
                outW,
                outH,
                scaleX: d.physW / outW,
                scaleY: d.physH / outH,
            };
        }
        return shot;
    };

    const toReal = (x, y) => mapShotToPhysical(x, y, ensureShot());

    async function captureScreen(opts = {}) {
        const d = pickDisplay(opts.display);
        const sources = await capturer.getSources({ types: ['screen'], thumbnailSize: { width: d.physW, height: d.physH } });
        const src = sources.find(s => String(s.display_id) === d.id) ?? sources[d.index] ?? sources[0];
        if (!src)
            throw new Error('拿不到屏幕画面');
        let fullImg = src.thumbnail;
        const capSz = fullImg.getSize();
        if (!capSz.width || !capSz.height)
            throw new Error('截屏返回了空画面');

        // 更新全屏坐标映射（严格以目标显示器的真实物理分辨率为基准，修正 HiDPI 偏差）
        const fullOutW = d.physW > MAX_W ? MAX_W : d.physW;
        const fullOutH = Math.max(1, Math.round(d.physH * (fullOutW / d.physW)));
        shot = {
            displayIndex: d.index,
            originX: d.physX,
            originY: d.physY,
            physW: d.physW,
            physH: d.physH,
            outW: fullOutW,
            outH: fullOutH,
            scaleX: d.physW / fullOutW,
            scaleY: d.physH / fullOutH,
        };

        // 可选局部高清放大截屏（region 为全屏截图坐标系下的矩形）
        let img = fullImg;
        let regionNote = '';
        let usePng = opts.format === 'png';
        if (opts.region && typeof opts.region === 'object') {
            const rx = Math.max(0, Math.min(fullOutW - 1, Math.round(Number(opts.region.x) || 0)));
            const ry = Math.max(0, Math.min(fullOutH - 1, Math.round(Number(opts.region.y) || 0)));
            const rw = Math.max(16, Math.min(fullOutW - rx, Math.round(Number(opts.region.width) || 320)));
            const rh = Math.max(16, Math.min(fullOutH - ry, Math.round(Number(opts.region.height) || 240)));
            const cropX = Math.max(0, Math.min(capSz.width - 1, Math.round((rx / fullOutW) * capSz.width)));
            const cropY = Math.max(0, Math.min(capSz.height - 1, Math.round((ry / fullOutH) * capSz.height)));
            const cropW = Math.max(1, Math.min(capSz.width - cropX, Math.round((rw / fullOutW) * capSz.width)));
            const cropH = Math.max(1, Math.min(capSz.height - cropY, Math.round((rh / fullOutH) * capSz.height)));
            img = fullImg.crop({ x: cropX, y: cropY, width: cropW, height: cropH });
            const csz = img.getSize();
            if (csz.width > MAX_REGION_W)
                img = img.resize({ width: MAX_REGION_W });
            usePng = opts.format !== 'jpeg';
            regionNote = ` Zoomed crop of region (${rx},${ry} ${rw}×${rh}) in full-screen coordinates (${fullOutW}×${fullOutH}); continue passing full-screen coordinates (x in [${rx}..${rx + rw}], y in [${ry}..${ry + rh}]) when clicking.`;
        }
        else if (capSz.width !== fullOutW || capSz.height !== fullOutH) {
            img = fullImg.resize({ width: fullOutW, height: fullOutH });
        }

        const sz = img.getSize();
        const mediaType = usePng ? 'image/png' : 'image/jpeg';
        const data = usePng ? img.toPNG().toString('base64') : img.toJPEG(86).toString('base64');
        let cursorText = '';
        try {
            if (nut?.mouse) {
                const cp = await cursorPos();
                cursorText = ` Cursor at (${cp.x}, ${cp.y}).`;
            }
        }
        catch { }
        let fgText = '';
        try {
            if (nut?.getActiveWindow) {
                const aw = await nut.getActiveWindow();
                const t = await aw?.getTitle?.();
                if (t)
                    fgText = ` Foreground window: ${JSON.stringify(String(t).slice(0, 80))}.`;
            }
        }
        catch { }
        return {
            mediaType,
            data,
            sz,
            display: d,
            text: `Screenshot of display #${d.index}${d.primary ? ' (primary)' : ''} (${sz.width}×${sz.height}, physical ${d.physW}×${d.physH}, scale ${Math.round(d.scaleFactor * 100)}%).${regionNote}${fgText}${cursorText} Click coordinates are pixels in the full-screen space (${fullOutW}×${fullOutH}).`,
        };
    }

    const { mouse, keyboard, Point, Button, Key } = nut ?? {};
    const moveTo = async (x, y) => {
        const r = toReal(x, y);
        await mouse.setPosition(new Point(r.x, r.y));
        return r;
    };

    async function withModifiers(modList, fn) {
        const mods = resolveModifiers(modList, Key);
        if (!mods.length)
            return await fn();
        await keyboard.pressKey(...mods);
        try {
            return await fn();
        }
        finally {
            try { await keyboard.releaseKey(...[...mods].reverse()); } catch { }
        }
    }

    async function doClick(action, x, y, modifiers) {
        if (x != null && y != null)
            await moveTo(x, y);
        await withModifiers(modifiers, async () => {
            if (action === 'left_click')
                await mouse.leftClick();
            else if (action === 'right_click')
                await mouse.rightClick();
            else if (action === 'middle_click')
                await mouse.click(Button.MIDDLE);
            else if (action === 'double_click')
                await mouse.doubleClick(Button.LEFT);
            else if (action === 'triple_click') {
                await mouse.leftClick();
                await mouse.leftClick();
                await mouse.leftClick();
            }
        });
    }

    async function doDrag(x, y, toX, toY, steps, signal) {
        const start = await moveTo(x, y);
        const end = toReal(toX, toY);
        const n = Math.max(4, Math.min(40, Number(steps) || 12));
        await mouse.pressButton(Button.LEFT);
        try {
            for (let i = 1; i <= n; i++) {
                if (signal?.aborted)
                    throw new Error('Interrupted');
                const t = i / n;
                const ix = Math.round(start.x + (end.x - start.x) * t);
                const iy = Math.round(start.y + (end.y - start.y) * t);
                await mouse.setPosition(new Point(ix, iy));
                await abortableSleep(12, signal);
            }
        }
        finally {
            try { await mouse.releaseButton(Button.LEFT); } catch { }
        }
    }

    async function doScroll(x, y, dir, amount) {
        if (x != null && y != null)
            await moveTo(x, y);
        const n = Math.max(1, Math.min(20, Number(amount) || 3));
        const px = n * 60;
        if (dir === 'up')
            await mouse.scrollUp(px);
        else if (dir === 'left' && typeof mouse.scrollLeft === 'function')
            await mouse.scrollLeft(px);
        else if (dir === 'right' && typeof mouse.scrollRight === 'function')
            await mouse.scrollRight(px);
        else
            await mouse.scrollDown(px);
    }

    async function pressKeySpec(spec, count = 1, signal) {
        const { mods, key } = resolveKeys(spec, Key);
        if (!key && !mods.length)
            throw new Error(`认不出按键：${spec}`);
        const repeat = Math.max(1, Math.min(20, Number(count) || 1));
        for (let i = 0; i < repeat; i++) {
            if (signal?.aborted)
                throw new Error('Interrupted');
            if (mods.length) {
                const seq = [...mods, ...(key ? [key] : [])];
                await keyboard.pressKey(...seq);
                try {
                    await abortableSleep(20, signal);
                }
                finally {
                    try { await keyboard.releaseKey(...[...seq].reverse()); } catch { }
                }
            }
            else {
                await keyboard.type(key);
            }
            if (i + 1 < repeat)
                await abortableSleep(25, signal);
        }
    }

    async function doType(text, opts = {}, signal) {
        const str = String(text ?? '');
        if (!str && !opts.clear)
            throw new Error('type 需要 text');
        if (opts.clear) {
            await pressKeySpec('ctrl+a', 1, signal);
            await pressKeySpec('backspace', 1, signal);
            await abortableSleep(30, signal);
        }
        let method = 'keys';
        if (str) {
            if (shouldUseClipboardPaste(str, opts.paste) && clip) {
                // 备份用户当前剪贴板文本 → 写入目标文本 → Ctrl+V 粘贴 → 恢复原剪贴板
                let prevText = null;
                try { prevText = clip.readText(); } catch { }
                clip.writeText(str);
                try {
                    await abortableSleep(25, signal);
                    await pressKeySpec('ctrl+v', 1, signal);
                    await abortableSleep(60, signal);
                }
                finally {
                    if (prevText !== null) {
                        try { clip.writeText(prevText); } catch { }
                    }
                }
                method = 'paste';
            }
            else {
                await keyboard.type(str);
            }
        }
        if (opts.submit) {
            await abortableSleep(30, signal);
            await pressKeySpec('enter', 1, signal);
        }
        return method;
    }

    async function cursorPos() {
        const p = await mouse.getPosition();
        return mapPhysicalToShot(p.x, p.y, ensureShot());
    }

    async function attachShotIfRequested(base, input, signal) {
        if (!input?.screenshot_after)
            return base;
        const delay = Math.max(0, Math.min(5000, input.delay_ms != null ? Number(input.delay_ms) : 300));
        if (delay > 0)
            await abortableSleep(delay, signal);
        const cap = await captureScreen({ display: input.display, format: input.format });
        const prefix = typeof base.content === 'string' ? base.content : '';
        return {
            content: [
                { type: 'text', text: `${prefix}\n\n${cap.text}`.trim() },
                { type: 'image', source: { type: 'base64', media_type: cap.mediaType, data: cap.data } },
            ],
            display: base.display,
        };
    }

    async function executeOne(input, signal) {
        const a = String(input?.action ?? '');
        if (!ACTIONS.includes(a))
            throw new Error(`Unknown action "${a}". Use one of: ${ACTIONS.join(', ')}`);
        if (signal?.aborted)
            throw new Error('Interrupted');
        if (NEEDS_XY.has(a) && (input.x == null || input.y == null))
            throw new Error(`${a} 需要 x 和 y（先 screenshot 或 ui_tree 获取坐标）`);

        try {
            if (keyboard?.config)
                keyboard.config.autoDelayMs = 2;
        }
        catch { }

        switch (a) {
            case 'list_displays': {
                const list = getDisplays();
                const lines = list.map(d => `[#${d.index}]${d.primary ? ' (primary)' : ''} ${d.physW}×${d.physH} @(${d.physX},${d.physY}) scale=${Math.round(d.scaleFactor * 100)}%`);
                return { content: `Connected displays:\n${lines.join('\n')}`, display: `${list.length} 块屏幕` };
            }
            case 'screenshot': {
                const cap = await captureScreen({ display: input.display, region: input.region, format: input.format });
                return {
                    content: [
                        { type: 'text', text: cap.text },
                        { type: 'image', source: { type: 'base64', media_type: cap.mediaType, data: cap.data } },
                    ],
                    display: input.region ? `局部放大 ${cap.sz.width}×${cap.sz.height}` : `截屏 #${cap.display.index} ${cap.sz.width}×${cap.sz.height}`,
                };
            }
            case 'cursor_position': {
                const p = await cursorPos();
                return { content: `Cursor at (${p.x}, ${p.y}) in display #${shot.displayIndex} screenshot pixels.`, display: `(${p.x}, ${p.y})` };
            }
            case 'mouse_move':
                await moveTo(input.x, input.y);
                return { content: `Moved cursor to (${input.x}, ${input.y}).`, display: `移动到 (${input.x}, ${input.y})` };
            case 'left_click': case 'right_click': case 'middle_click': case 'double_click': case 'triple_click':
                await doClick(a, input.x, input.y, input.modifiers);
                return { content: `${a} done${input.x != null ? ` at (${input.x}, ${input.y})` : ''}${input.modifiers?.length ? ` with [${input.modifiers.join('+')}]` : ''}.`, display: '已点击' };
            case 'mouse_down':
            case 'mouse_up': {
                if (input.x != null && input.y != null)
                    await moveTo(input.x, input.y);
                const btn = input.button === 'right' ? Button.RIGHT : input.button === 'middle' ? Button.MIDDLE : Button.LEFT;
                if (a === 'mouse_down')
                    await mouse.pressButton(btn);
                else
                    await mouse.releaseButton(btn);
                return { content: `${a} (${input.button ?? 'left'}) done.`, display: a === 'mouse_down' ? '已按下' : '已松开' };
            }
            case 'left_click_drag':
                if (input.to_x == null || input.to_y == null)
                    throw new Error('left_click_drag 需要 to_x 和 to_y');
                await doDrag(input.x, input.y, input.to_x, input.to_y, input.steps, signal);
                return { content: `Dragged smoothly from (${input.x}, ${input.y}) to (${input.to_x}, ${input.to_y}).`, display: '已拖拽' };
            case 'scroll': {
                const dir = String(input.direction ?? 'down');
                await doScroll(input.x, input.y, dir, input.amount);
                return { content: `Scrolled ${dir} (amount ${Math.max(1, Math.min(20, Number(input.amount) || 3))}).`, display: '已滚动' };
            }
            case 'type': {
                const method = await doType(input.text, { paste: input.paste, clear: input.clear, submit: input.submit }, signal);
                return { content: `Typed via ${method}${input.submit ? ' and pressed Enter' : ''}.`, display: method === 'paste' ? '已粘贴输入' : '已输入' };
            }
            case 'key': {
                if (!input.text)
                    throw new Error('key 需要 text（如 "Return"、"ctrl+c"、"alt+Tab"）');
                await pressKeySpec(input.text, input.count, signal);
                return { content: `Pressed ${input.text}${input.count > 1 ? ` ×${input.count}` : ''}.`, display: `按键 ${input.text}` };
            }
            case 'wait': {
                const ms = Math.min(10, Math.max(0, Number(input.duration) || 1)) * 1000;
                await abortableSleep(ms, signal);
                return { content: `Waited ${ms / 1000}s.`, display: `等待 ${ms / 1000}s` };
            }
            case 'clipboard_get': {
                const txt = clip?.readText?.() ?? '';
                const capped = txt.length > 8000 ? `${txt.slice(0, 8000)}\n… [剪贴板内容较长，已截断前 8000 字]` : txt;
                return { content: capped || '(剪贴板为空)', display: txt ? `读取 ${txt.length} 字` : '剪贴板为空' };
            }
            case 'clipboard_set': {
                if (input.text == null)
                    throw new Error('clipboard_set 需要 text');
                clip?.writeText?.(String(input.text));
                return { content: `Copied ${String(input.text).length} chars to clipboard.`, display: '已写入剪贴板' };
            }
            case 'list_windows': {
                const s = ensureShot();
                const res = await runUia({ action: 'list_windows' }, signal);
                let wins = Array.isArray(res?.windows) ? res.windows : [];
                if (!wins.length && nut?.getWindows) {
                    const nw = await nut.getWindows().catch(() => []);
                    wins = [];
                    for (const w of nw.slice(0, 40)) {
                        try {
                            const title = (await w.getTitle())?.trim();
                            if (!title)
                                continue;
                            const r = await w.getRegion();
                            wins.push({ title, pid: 0, hwnd: 0, process: '', fg: false, minimized: false, x: r.left, y: r.top, w: r.width, h: r.height });
                        }
                        catch { }
                    }
                }
                if (!wins.length)
                    return { content: '未检测到可见桌面窗口。', display: '0 个窗口' };
                const lines = wins.map((w, i) => {
                    const tl = mapPhysicalToShot(w.x, w.y, s);
                    const br = mapPhysicalToShot(w.x + w.w, w.y + w.h, s);
                    const tags = [w.fg ? 'FOREGROUND' : '', w.minimized ? 'minimized' : '', w.maximized ? 'maximized' : ''].filter(Boolean).join(', ');
                    return `${i + 1}. ${w.title}${w.process ? ` [${w.process}]` : ''}${w.pid ? ` pid=${w.pid}` : ''}${w.hwnd ? ` hwnd=${w.hwnd}` : ''} rect=(${tl.x},${tl.y} ${Math.max(0, br.x - tl.x)}×${Math.max(0, br.y - tl.y)})${tags ? ` (${tags})` : ''}`;
                });
                return { content: `Open windows (${wins.length}):\n${lines.join('\n')}`, display: `${wins.length} 个窗口` };
            }
            case 'focus_window': {
                if (!input.title && !input.pid && !input.hwnd)
                    throw new Error('focus_window 需要 title、pid 或 hwnd');
                const res = await runUia({ action: 'focus_window', title: input.title, pid: input.pid, hwnd: input.hwnd }, signal);
                if (res?.ok)
                    return { content: `Focused window: ${res.window?.title ?? input.title ?? input.hwnd}.`, display: `聚焦 ${String(res.window?.title ?? input.title ?? '').slice(0, 20)}` };
                if (input.title && nut?.getWindows) {
                    const needle = String(input.title).toLowerCase();
                    for (const w of await nut.getWindows().catch(() => [])) {
                        const t = await w.getTitle().catch(() => '');
                        if (t.toLowerCase().includes(needle)) {
                            await w.restore().catch(() => { });
                            await w.focus();
                            return { content: `Focused window: ${t}.`, display: `聚焦 ${t.slice(0, 20)}` };
                        }
                    }
                }
                throw new Error(res?.error || `找不到匹配窗口：${input.title ?? input.pid ?? input.hwnd}`);
            }
            case 'window_action': {
                const op = String(input.window_op ?? '');
                if (op === 'hide_solo' || op === 'show_solo') {
                    const w = soloWin();
                    if (!w || w.isDestroyed?.())
                        return { content: 'JANUS 窗口当前不可操作。', display: op };
                    if (op === 'hide_solo')
                        w.minimize();
                    else {
                        if (w.isMinimized?.())
                            w.restore();
                        w.show();
                    }
                    return { content: op === 'hide_solo' ? 'Minimized solo window so the target desktop app is unobstructed.' : 'Restored solo window.', display: op === 'hide_solo' ? '已最小化 JANUS' : '已恢复 JANUS' };
                }
                if (!['minimize', 'maximize', 'restore', 'close', 'move', 'resize'].includes(op))
                    throw new Error('window_action 需要 window_op：minimize / maximize / restore / close / move / resize / hide_solo / show_solo');
                const s = ensureShot();
                const pt = (input.x != null && input.y != null) ? mapShotToPhysical(input.x, input.y, s) : { x: 0, y: 0 };
                const pw = input.width ? Math.round(Number(input.width) * s.scaleX) : 0;
                const ph = input.height ? Math.round(Number(input.height) * s.scaleY) : 0;
                const res = await runUia({ action: 'window_action', subAction: op, title: input.title, pid: input.pid, hwnd: input.hwnd, x: pt.x, y: pt.y, w: pw, h: ph }, signal);
                if (!res?.ok)
                    throw new Error(res?.error || `窗口操作 ${op} 失败`);
                return { content: `Window action "${op}" applied to "${res.window?.title ?? ''}".`, display: `窗口 ${op}` };
            }
            case 'open_app': {
                const target = String(input.target ?? '').trim();
                if (!target)
                    throw new Error('open_app 需要 target（例如路径、程序名或 ms-settings:display）');
                if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) {
                    await sh.openExternal(target);
                }
                else {
                    const err = await sh.openPath(target);
                    if (err)
                        throw new Error(`无法打开 ${target}：${err}`);
                }
                return { content: `Opened "${target}".`, display: `已打开 ${target.slice(0, 24)}` };
            }
            case 'ui_tree': {
                const s = ensureShot(input.display);
                const res = await runUia({
                    action: 'ui_tree',
                    title: input.title,
                    pid: input.pid,
                    hwnd: input.hwnd,
                    query: input.query,
                    maxElements: Math.max(10, Math.min(200, Number(input.max_elements) || 100)),
                    maxDepth: Math.max(2, Math.min(12, Number(input.max_depth) || 8)),
                }, signal);
                if (!res?.ok)
                    throw new Error(res?.error || '无法读取窗口 UI 控件树');
                const rawEls = Array.isArray(res.elements) ? res.elements : [];
                lastUiElements = rawEls.map((el, i) => {
                    const cxPhys = el.x + el.w / 2;
                    const cyPhys = el.y + el.h / 2;
                    const c = mapPhysicalToShot(cxPhys, cyPhys, s);
                    return {
                        ref: i + 1,
                        type: el.type,
                        name: el.name || '',
                        id: el.id || '',
                        value: el.value || '',
                        enabled: el.enabled !== false,
                        focused: Boolean(el.focused),
                        x: c.x,
                        y: c.y,
                        physCenter: { x: Math.round(cxPhys), y: Math.round(cyPhys) },
                    };
                });
                const lines = lastUiElements.map(e => {
                    const parts = [`[${e.ref}] ${e.type}`];
                    if (e.name)
                        parts.push(JSON.stringify(e.name));
                    if (e.id)
                        parts.push(`#${e.id}`);
                    if (e.value)
                        parts.push(`value=${JSON.stringify(e.value)}`);
                    parts.push(`@(${e.x},${e.y})`);
                    if (e.focused)
                        parts.push('(focused)');
                    if (!e.enabled)
                        parts.push('(disabled)');
                    return parts.join(' ');
                });
                const header = `UI Automation elements for "${res.window?.title ?? ''}"${res.window?.process ? ` [${res.window.process}]` : ''} (${lastUiElements.length} elements, scanned ${res.visited ?? lastUiElements.length}):`;
                return {
                    content: `${header}\n${lines.join('\n') || '(未找到匹配的可交互控件，可改用 screenshot 视觉定位)'}\n\nUse click_element {ref} or type_element {ref, text} for exact pixel-accurate interaction.`,
                    display: `${lastUiElements.length} 个控件`,
                };
            }
            case 'click_element': {
                const ref = Number(input.ref);
                const el = lastUiElements.find(e => e.ref === ref);
                if (!el)
                    throw new Error(`找不到控件 [${ref}]：请先运行 ui_tree 获取最新编号`);
                const kind = input.click_type === 'right' ? 'right_click' : input.click_type === 'double' ? 'double_click' : 'left_click';
                await mouse.setPosition(new Point(el.physCenter.x, el.physCenter.y));
                await doClick(kind, null, null, input.modifiers);
                return { content: `Clicked [${ref}] ${el.type} ${JSON.stringify(el.name)} at (${el.x}, ${el.y}).`, display: `点击 [${ref}] ${el.name.slice(0, 16)}` };
            }
            case 'type_element': {
                const ref = Number(input.ref);
                const el = lastUiElements.find(e => e.ref === ref);
                if (!el)
                    throw new Error(`找不到控件 [${ref}]：请先运行 ui_tree 获取最新编号`);
                await mouse.setPosition(new Point(el.physCenter.x, el.physCenter.y));
                await doClick('left_click', null, null);
                await abortableSleep(45, signal);
                const method = await doType(input.text, { paste: input.paste, clear: input.clear, submit: input.submit }, signal);
                return { content: `Typed into [${ref}] ${el.type} ${JSON.stringify(el.name)} via ${method}${input.submit ? ' and pressed Enter' : ''}.`, display: `输入 [${ref}]` };
            }
            case 'sequence': {
                const steps = Array.isArray(input.steps) ? input.steps : [];
                if (!steps.length)
                    throw new Error('sequence 需要非空的 steps 数组');
                if (steps.length > MAX_SEQ_STEPS)
                    throw new Error(`sequence 最多支持 ${MAX_SEQ_STEPS} 步`);
                const logs = [];
                for (let i = 0; i < steps.length; i++) {
                    if (signal?.aborted)
                        throw new Error('Interrupted');
                    const step = steps[i];
                    if (!step || step.action === 'sequence')
                        throw new Error(`第 ${i + 1} 步无效（不能嵌套 sequence）`);
                    const r = await executeOne(step, signal);
                    logs.push(`${i + 1}. ${step.action}: ${typeof r.content === 'string' ? r.content : r.display}`);
                    if (i + 1 < steps.length && step.action !== 'wait')
                        await abortableSleep(Number(step.delay_ms) || 60, signal);
                }
                return { content: `Executed ${steps.length} step(s):\n${logs.join('\n')}`, display: `连招 ${steps.length} 步` };
            }
        }
    }

    const tool = {
        name: 'Computer',
        description: `Control this Windows desktop with high precision: multi-monitor DPI-aware screenshots + zoomed region crops, Windows UI Automation semantic element tree (ui_tree / click_element / type_element), window management, IME-safe Unicode/Chinese typing, smooth drag, 4-way scroll, clipboard, and batched multi-step sequences.

Recommended workflow:
1. Call list_windows or focus_window to bring the target app in front (use window_action {window_op: "hide_solo"} if solo blocks it).
2. For native Windows apps, dialogs, Electron apps, or menus, call ui_tree first to get exact numbered controls [ref] with pixel-accurate coordinates, then use click_element / type_element.
3. Call screenshot (optionally {display, region: {x,y,width,height}} for crisp 1:1 zoom on tiny text/icons) to visually inspect the desktop.
4. Set screenshot_after: true on click/type/key/sequence to see the updated screen in the same turn and save round-trips.
5. Prefer sequence {steps: [...], screenshot_after: true} for multi-step combos (e.g. click → clear+type → Enter).

Actions:
- screenshot {display?, region?: {x,y,width,height}, format?: "jpeg"|"png"}
- list_displays · cursor_position
- list_windows · focus_window {title?, pid?, hwnd?} · window_action {window_op: "minimize"|"maximize"|"restore"|"close"|"move"|"resize"|"hide_solo"|"show_solo", title?, pid?, hwnd?, x?, y?, width?, height?} · open_app {target}
- ui_tree {title?, pid?, hwnd?, query?, max_elements?, max_depth?} · click_element {ref, click_type?: "left"|"right"|"double", modifiers?, screenshot_after?} · type_element {ref, text, clear?, paste?, submit?, screenshot_after?}
- mouse_move {x, y} · left_click / right_click / middle_click / double_click / triple_click {x?, y?, modifiers?: ["ctrl"|"shift"|"alt"|"win"], screenshot_after?}
- mouse_down / mouse_up {x?, y?, button?: "left"|"right"|"middle"} · left_click_drag {x, y, to_x, to_y, steps?, screenshot_after?}
- scroll {direction: "up"|"down"|"left"|"right", amount?, x?, y?, screenshot_after?}
- type {text, clear?, paste?, submit?, screenshot_after?} (auto-uses clipboard paste for Chinese/Unicode/multiline so IME never corrupts input)
- key {text, count?, screenshot_after?} (e.g. "Return", "ctrl+c", "ctrl+shift+s", "alt+Tab", "F5")
- clipboard_get · clipboard_set {text}
- wait {duration, screenshot_after?} (max 10s, interruptible)
- sequence {steps: [...], screenshot_after?, delay_ms?} (up to 12 atomic steps in one turn)

This is the real desktop, not a sandbox — prefer Bash/file/Browser tools when they fit better, and never type passwords or secrets (ask the user).`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: [...ACTIONS] },
                x: { type: 'integer' }, y: { type: 'integer' },
                to_x: { type: 'integer' }, to_y: { type: 'integer' },
                width: { type: 'integer' }, height: { type: 'integer' },
                display: { type: 'integer', description: 'Monitor index from list_displays (0 = primary)' },
                region: {
                    type: 'object',
                    description: 'Optional crop rectangle in full-screen screenshot pixels for high-res zoom',
                    properties: { x: { type: 'integer' }, y: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' } },
                },
                format: { type: 'string', enum: ['jpeg', 'png'] },
                text: { type: 'string' },
                paste: { type: 'boolean', description: 'Force clipboard paste (auto-enabled for Chinese/Unicode/multiline)' },
                clear: { type: 'boolean', description: 'Select all and clear field before typing' },
                submit: { type: 'boolean', description: 'Press Enter after typing' },
                direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
                amount: { type: 'integer' },
                duration: { type: 'number' },
                count: { type: 'integer' },
                steps: { description: 'Step count for smooth drag (integer), or array of action objects for sequence' },
                modifiers: { type: 'array', items: { type: 'string' }, description: 'Modifier keys held during click, e.g. ["ctrl"]' },
                button: { type: 'string', enum: ['left', 'right', 'middle'] },
                title: { type: 'string' }, pid: { type: 'integer' }, hwnd: { type: 'integer' },
                query: { type: 'string' }, max_elements: { type: 'integer' }, max_depth: { type: 'integer' },
                ref: { type: 'integer', description: 'Control [ref] number from ui_tree' },
                click_type: { type: 'string', enum: ['left', 'right', 'double'] },
                window_op: { type: 'string', enum: ['minimize', 'maximize', 'restore', 'close', 'move', 'resize', 'hide_solo', 'show_solo'] },
                target: { type: 'string', description: 'App path, file path, or URI for open_app' },
                screenshot_after: { type: 'boolean', description: 'Capture and return a fresh screenshot right after this action' },
                delay_ms: { type: 'integer', description: 'Delay before screenshot_after (default 300ms)' },
            },
            required: ['action'],
        },
        readOnly: (i) => READ_ONLY.has(i?.action),
        sensitive: (i) => (READ_ONLY.has(i?.action) ? undefined : '要操作或读取这台电脑的桌面（鼠标 / 键盘 / 截屏 / 窗口控件）'),
        ruleArg: () => 'desktop',
        label(i) {
            const a = String(i?.action ?? '');
            const at = i?.x != null && i?.y != null ? ` (${i.x}, ${i.y})` : '';
            if (a === 'type')
                return `输入 ${JSON.stringify(String(i.text ?? '').slice(0, 40))}${i.submit ? ' ⏎' : ''}`;
            if (a === 'key')
                return `按键 ${i.text}${i.count > 1 ? ` ×${i.count}` : ''}`;
            if (a === 'left_click_drag')
                return `拖拽 (${i.x},${i.y})→(${i.to_x},${i.to_y})`;
            if (a === 'scroll')
                return `滚动${{ up: '向上', down: '向下', left: '向左', right: '向右' }[i.direction] ?? '向下'}${at}`;
            if (a === 'wait')
                return `等待 ${i.duration ?? 1}s`;
            if (a === 'focus_window')
                return `聚焦窗口 ${i.title ?? i.hwnd ?? i.pid ?? ''}`.trim();
            if (a === 'window_action')
                return `窗口 ${i.window_op ?? ''} ${i.title ?? ''}`.trim();
            if (a === 'open_app')
                return `打开 ${String(i.target ?? '').slice(0, 40)}`;
            if (a === 'ui_tree')
                return `读取控件树${i.title ? ` · ${i.title}` : ''}${i.query ? ` (${i.query})` : ''}`;
            if (a === 'click_element')
                return `点击控件 [${i.ref}]`;
            if (a === 'type_element')
                return `控件 [${i.ref}] 输入 ${JSON.stringify(String(i.text ?? '').slice(0, 30))}`;
            if (a === 'sequence')
                return `连续操作 ${Array.isArray(i.steps) ? i.steps.length : 0} 步`;
            if (a === 'screenshot' && i.region)
                return `区域放大截屏 (${i.region.x},${i.region.y})`;
            return ({
                screenshot: '截屏', list_displays: '列出显示器', cursor_position: '读取鼠标位置',
                mouse_move: '移动鼠标', left_click: '左键点击', right_click: '右键点击',
                middle_click: '中键点击', double_click: '双击', triple_click: '三击',
                mouse_down: '按下鼠标', mouse_up: '松开鼠标',
                clipboard_get: '读取剪贴板', clipboard_set: '写入剪贴板', list_windows: '列出窗口',
            }[a] ?? a) + at;
        },
        async run(input, ctx = {}) {
            const platform = deps.platform ?? process.platform;
            if (platform !== 'win32')
                throw new Error('电脑操作目前仅支持 Windows。');
            if (!nut)
                throw new Error('电脑操作需要 nut.js，但没有安装。请在 app 目录运行 npm i @nut-tree-fork/nut-js。');
            const res = await executeOne(input, ctx.signal);
            if (input?.action !== 'screenshot')
                return await attachShotIfRequested(res, input, ctx.signal);
            return res;
        },
        dispose() {
            lastUiElements = [];
        },
    };
    return tool;
}
