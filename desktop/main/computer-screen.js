// Match only text the caller already supplied. The rest of the image and
// recognized lines stay local and are never included in tool output or errors.
import { ocrBitmap } from './desktop-ocr.js';

const roles = new Set(['button', 'menuitem', 'tabitem', 'listitem', 'treeitem',
    'checkbox', 'radiobutton', 'hyperlink', 'custom', 'text']);
const normalize = s => s.normalize('NFC').trim().replace(/\s+/gu, ' ')
    .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '');
const changed = () => new Error('屏幕目标、位置或焦点已经改变，已停止。请重新核对窗口。');
const invalid = () => new Error('屏幕文字识别结果不完整或位置无效，已停止。');

export function supportsScreen(input) {
    const selector = input?.selector;
    if (input?.screen_fallback === false || !selector?.name || selector.id ||
        input.ref != null || !/[\p{L}\p{N}]/u.test(selector.name)) return false;
    const role = selector.role?.toLowerCase();
    if (input.action === 'type_element') return !role || role === 'edit';
    if (input.action === 'click_element' && (input.modifiers?.length ||
        (input.click_type && input.click_type !== 'left') || role === 'text')) return false;
    return (!role || roles.has(role)) && ['click_element','wait_for'].includes(input.action);
}

// Keep phrases intact. A match in a longer sentence, or the first of several
// identical captions, is not a reliable click target.
export function matchCaption(layout, requested) {
    const { width, height, lines, truncated } = layout ?? {};
    if (truncated || !Array.isArray(lines) || ![width,height].every(v => Number.isSafeInteger(v) && v > 0))
        throw invalid();
    const wanted = normalize(requested);
    let match;
    for (const line of lines) {
        if (!line || !Array.isArray(line.words) || (line.text?.trim() && !line.words.length)) throw invalid();
        const groups = [];
        let prev;
        for (const word of line.words) {
            const { text, x, y, width: w, height: h } = word ?? {};
            if (typeof text !== 'string' || !text.trim() || ![x,y,w,h].every(Number.isFinite) ||
                x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height) throw invalid();
            if (!prev || x - prev.x - prev.width > 1.6 * Math.max(h, prev.height)) groups.push([]);
            groups.at(-1).push(word);
            prev = word;
        }
        for (const group of groups) {
            const label = normalize(group.map(word => word.text).join(' '));
            if (label !== wanted && !(groups.length === 1 && typeof line.text === 'string' &&
                normalize(line.text) === wanted && label.replaceAll(' ', '') === wanted.replaceAll(' ', ''))) continue;
            if (match) throw new Error('屏幕中有多处同名文字，已停止。请指定控件的自动化 ID 或缩小可见范围。');
            const x = Math.min(...group.map(w => w.x)), y = Math.min(...group.map(w => w.y));
            const right = Math.max(...group.map(w => w.x + w.width));
            const bottom = Math.max(...group.map(w => w.y + w.height));
            if (right - x < 3 || bottom - y < 4) throw invalid();
            match = { x, y, width: right - x, height: bottom - y };
        }
    }
    return match;
}

const sameRect = (a,b) => a && b && ['x','y','w','h'].every(k => a[k] === b[k]);
const pointInside = (p,r) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
const rectValid = r => r && [r.x,r.y,r.w,r.h].every(Number.isSafeInteger) && r.w > 0 && r.h > 0;

function screenFor(client, displays, index) {
    // A partial crop could hide another copy of the same label. Reject it.
    const candidates = displays.filter(d => client.x >= d.physX && client.y >= d.physY &&
        client.x + client.w <= d.physX + d.physW && client.y + client.h <= d.physY + d.physH);
    if (candidates.length !== 1 || (index != null && candidates[0].index !== index))
        throw new Error('请把目标窗口完整放在同一块指定屏幕中，再进行文字定位。');
    return candidates[0];
}

function cropClient(image, display, client) {
    const { width, height } = image.getSize();
    const sx = width / display.physW, sy = height / display.physH;
    if (![sx,sy].every(v => Number.isFinite(v) && v > 0) || Math.abs(sx/sy - 1) > 0.015) throw changed();
    const x = Math.ceil((client.x - display.physX) * sx);
    const y = Math.ceil((client.y - display.physY) * sy);
    const w = Math.floor((client.x + client.w - display.physX) * sx) - x;
    const h = Math.floor((client.y + client.h - display.physY) * sy) - y;
    if (w < 4 || h < 4 || x < 0 || y < 0 || x+w > width || y+h > height) throw changed();
    const crop = image.crop({x, y, width:w, height:h});
    const size = crop.getSize();
    if (size.width !== w || size.height !== h) throw changed();
    return { crop, w, h, x: display.physX + x / sx, y: display.physY + y / sy, sx, sy };
}

export async function findOnScreen(input, target, signal, { runUia, getDisplays, displayImage, recognize, enabled }) {
    const typing = input.action === 'type_element';
    function check() {
        signal.throwIfAborted();
        if (!enabled()) throw new Error('已关闭自动识别屏幕文字，操作已停止。');
    }
    async function verify(point) {
        check();
        const result = await runUia({ action:'screen_target', ...target, ...point,
            ...(point && typing ? {subAction:'edit'} : {}) }, signal);
        check();
        if (!result?.ok) throw new Error(result?.error || '请先将目标窗口切到前台并确保没有遮挡。');
        const win = result.window;
        if (!win?.fg || win.minimized || win.hwnd !== target.hwnd || win.pid !== target.pid ||
            !rectValid(result.client) || (point && (point.x !== result.point?.x || point.y !== result.point?.y)))
            throw changed();
        return result;
    }
    const { client } = await verify();
    const display = screenFor(client, getDisplays(), input.display);
    async function capture() {
        check();
        const image = await displayImage(display);
        check();
        const current = screenFor(client, getDisplays(), input.display);
        if (['id','physW','physH','physX','physY','scaleFactor'].some(k => display[k] !== current[k])) throw changed();
        return cropClient(image, display, client);
    }
    async function scan() {
        const frame = await capture();
        // Small UI fonts benefit from upsampling. Stay within the Windows
        // image budget and map word boxes back using the actual output size.
        const scale = Math.min(2, 4096 / Math.max(frame.w, frame.h), Math.sqrt(8_000_000 / (frame.w * frame.h)));
        const image = scale >= 1.2 ? frame.crop.resize({ width:Math.floor(scale*frame.w),
            height:Math.floor(scale*frame.h), quality:'best' }) : frame.crop;
        const layout = await recognize(ocrBitmap(image), signal);
        check();
        const box = matchCaption(layout, input.selector.name);
        if (!box) return;
        const mx = frame.w / layout.width, my = frame.h / layout.height;
        if (Math.abs(mx/my - 1) > 0.02) throw invalid();
        const point = { x: Math.floor(frame.x + (box.x + box.width / 2) * mx / frame.sx),
            y: Math.floor(frame.y + (box.y + box.height / 2) * my / frame.sy) };
        if (!pointInside(point,client)) throw changed();
        const region = {x:Math.floor(box.x*mx), y:Math.floor(box.y*my),
            width:Math.max(1,Math.floor(box.width*mx)), height:Math.max(1,Math.floor(box.height*my))};
        return { point, region, frame };
    }
    const first = await scan();
    if (!first) return;
    const second = await scan();
    if (!second || Math.abs(first.point.x-second.point.x)>2 || Math.abs(first.point.y-second.point.y)>2) throw changed();
    const { point, frame, region } = second;
    const verified = await verify(point);
    if (!sameRect(verified.client,client)) throw changed();
    // The UIA hit test itself takes time. Recheck just the label's pixels
    // after it, before passing the point to the input backend.
    const fresh = await capture();
    if (fresh.w !== frame.w || fresh.h !== frame.h ||
        !frame.crop.crop(region).toPNG().equals(fresh.crop.crop(region).toPNG())) throw changed();
    if (typing) {
        const el = verified.element;
        if (el?.type !== 'Edit' || !el.runtimeId || el.enabled !== true || el.password !== false ||
            !rectValid(el) || !pointInside(point,el)) throw new Error('屏幕文字不在已验证的普通输入框内，已停止输入。');
        return { target, point, el, screen:true };
    }
    return { target, point, screen:true };
}
