// A probe never activates a window or performs input. The default result
// contains no image. Explicit frame requests reuse the verified crop.
import { createHash, randomBytes } from 'node:crypto';
import { inspectImageIntegrity } from '../../src/image-fit.js';

const positive = n => Number.isSafeInteger(n) && n > 0;
const coordinate = n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
const rect = r => !!r && positive(r.w) && positive(r.h) &&
    [r.x, r.y, r.x + r.w, r.y + r.h].every(coordinate);
const sameRect = (a, b) => ['x', 'y', 'w', 'h'].every(k => a[k] === b[k]);
const inside = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
const missing = () => new Error('目标窗口已变化或不可用。');
const ambiguous = () => new Error('匹配到多个窗口，请指定 hwnd。');

function matches(w, target) {
    if (!w) return false;
    if (!target) return w.fg === true && !w.minimized;
    return (!target.pid || target.pid === w.pid) &&
        (target.hwnd ? target.hwnd === w.hwnd : target.title == null || target.title === w.title);
}

function windowInfo(w) {
    if (!rect(w) || !positive(w.hwnd) || !positive(w.pid) || typeof w.fg !== 'boolean' ||
        typeof w.title !== 'string' || typeof w.process !== 'string') throw missing();
    const { hwnd, pid, title, process, fg, x, y, w:width, h } = w;
    return { hwnd, pid, title, process, fg, x, y, w:width, h, minimized:!!w.minimized, maximized:!!w.maximized };
}

// Button captions can also be filenames, account names, or arbitrary page
// text. Only return known commands, never a partial match, edit, ID or value.
const roles = new Set(['Button', 'SplitButton', 'MenuItem', 'CheckBox', 'RadioButton', 'TabItem']);
const captions = new Set([
    '确定','确认','取消','关闭','保存','另存为','打开','新建','编辑','搜索','查找','替换','刷新','返回',
    '后退','前进','下一步','上一步','继续','完成','应用','设置','帮助','菜单','预览','打印','复制','粘贴',
    '撤销','重做','发送','提交','重试','导出','导入','下载','上传','更多','展开','收起','全选','清除',
    'ok','confirm','cancel','close','save','save as','open','new','edit','search','find','replace','refresh',
    'back','forward','next','previous','continue','finish','apply','settings','help','menu','preview','print',
    'copy','paste','undo','redo','send','submit','retry','export','import','download','upload','more','clear',
]);

function summarize(elements, labels) {
    const controls = new Set(), layout = [];
    for (const el of (elements ?? []).slice(0, 40)) {
        if (!el || typeof el.type !== 'string') continue;
        const { type, enabled, focused, x, y, w, h } = el;
        const identity = /^rid:-?\d+(,-?\d+)*$/.test(el.runtimeId) ? el.runtimeId : null;
        let name = '';
        if (labels && roles.has(type) && enabled && !el.password && !el.nameTruncated &&
            typeof el.name === 'string' && captions.has(el.name.toLowerCase())) {
            name = el.name;
            if (controls.size < 6) controls.add(name);
        }
        layout.push([type, identity, !!enabled, !!focused, x, y, w, h, name]);
    }
    return { controls:[...controls], layout };
}

// Same physical, single-monitor containment and inward rounding as
// computer-screen. Never hash the surrounding screen or a partial client.
function monitor(displays, client) {
    const found = displays.filter(d => {
        const bounds = { x:d.physX, y:d.physY, w:d.physW, h:d.physH };
        return rect(bounds) && inside(client, bounds);
    });
    return found.length === 1 ? { ...found[0] } : null;
}

function cropClient(image, d, client) {
    const { width, height } = image.getSize();
    const sx = width / d.physW, sy = height / d.physH;
    if (!positive(width) || !positive(height) || Math.abs(sx / sy - 1) > 0.015) return;
    const x = Math.ceil((client.x - d.physX) * sx), y = Math.ceil((client.y - d.physY) * sy);
    const w = Math.floor((client.x + client.w - d.physX) * sx) - x;
    const h = Math.floor((client.y + client.h - d.physY) * sy) - y;
    if (w < 4 || h < 4 || x < 0 || y < 0 || x + w > width || y + h > height) return;
    const crop = image.crop({ x, y, width:w, height:h });
    const size = crop.getSize();
    if (crop === image || size.width !== w || size.height !== h) return;
    return crop;
}

function tiles(crop) {
    // Retain small glyph changes that disappear in a 16×12 grid of means.
    // Quantize local contrast as well as color, without hashing raw pixels.
    const width = 128, height = 96, stride = width * 4;
    const pixels = crop.resize({ width, height, quality:'good' }).toBitmap();
    if (pixels.length !== stride * height) return;
    const values = Buffer.alloc(width * height);
    let i = 0;
    for (let row = 0; row < height; row += 2) for (let col = 0; col < width; col += 2) {
        let contrast = 0;
        for (let channel = 0; channel < 3; channel++) {
            const p = row * stride + col * 4 + channel;
            const a = pixels[p], b = pixels[p + 4], c = pixels[p + stride], d = pixels[p + stride + 4];
            values[i++] = (a + b + c + d + 32) >> 6;
            contrast = Math.max(contrast, Math.max(a,b,c,d) - Math.min(a,b,c,d));
        }
        values[i++] = contrast >> 4;
    }
    return values;
}

function encodeFrame(crop, display, { x, y, w, h }) {
    if (!Number.isSafeInteger(display) || display < 0) return;
    const size = crop.getSize();
    const scale = Math.min(1, 1100 / Math.max(size.width, size.height));
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    const output = scale < 1 ? crop.resize({width, height, quality:'best'}) : crop;
    const actual = output.getSize();
    if (actual.width !== width || actual.height !== height) return;
    const bytes = output.toJPEG(84);
    // Limit the serialized base64 field, including padding, to 2 MiB.
    if (!Buffer.isBuffer(bytes) || bytes.length < 4 || bytes.readUInt16BE() !== 0xffd8 ||
        4 * Math.ceil(bytes.length / 3) > 2 * 1024 * 1024) return;
    const info = inspectImageIntegrity(bytes, 'image/jpeg');
    if (!info.ok || info.trailingBytes || info.width !== width || info.height !== height) return;
    return { mediaType:'image/jpeg', data:bytes.toString('base64'), rect:{ x, y, w, h }, display, width, height };
}

export function createWindowProbe({ runUia, getDisplays, displayImage, screenEnabled = () => false, now = Date.now }) {
    const key = randomBytes(32);
    return async function observe(target, signal, options = {}) {
        const check = () => signal?.throwIfAborted();
        check();
        if (target != null && ((target.pid != null && (!positive(target.pid) || target.pid > 2147483647)) ||
            (target.hwnd != null && !positive(target.hwnd)) ||
            (!target.hwnd && target.title != null && (typeof target.title !== 'string' || !target.title.trim())) ||
            !(target.hwnd || target.pid || target.title)))
            throw new Error('请指定有效的 hwnd、pid 或完整窗口标题。');
        const labels = options.controls === true, quick = options.quick === true, includeFrame = options.frame === true;
        const geometryOnly = !labels && (quick || (!target && options.visual === false));
        const visual = !quick && options.visual !== false && !!getDisplays && !!displayImage && screenEnabled() === true;
        async function read(request) {
            check();
            let result;
            try { result = await runUia(request, signal, 3500); }
            catch { /* Never forward a native error containing window data. */ }
            check();
            return result?.ok === true ? result : null;
        }
        async function list() {
            for (const all of [false, true]) {
                const res = await read(all ? { action:'list_windows', all:true } : { action:'list_windows' });
                if (!Array.isArray(res?.windows)) throw missing();
                const choices = res.windows.filter(w => matches(w, target));
                if (choices.length > 1) throw ambiguous();
                // The regular list is capped at 50. The complete list omits
                // geometry, which we then get from the bound UIA tree.
                if (!all && (res.truncated || (res.windows.length >= 50 &&
                    (!choices.length || (target && !target.hwnd))))) continue;
                if (!choices.length || res.truncated) throw missing();
                return choices[0];
            }
        }
        async function tree({ hwnd, pid }) {
            const subAction = visual ? (labels ? 'observe' : 'observe_edit') : (labels ? 'observe_controls' : 'observe_state');
            const request = { action:'ui_tree', hwnd, pid, maxElements:40, maxDepth:5, subAction };
            // The subprocess receives a temporary copy through its environment,
            // never argv or an enumerable tool/request field.
            if (!quick) Object.defineProperty(request, 'observeKey', { value:Buffer.from(key) });
            let result;
            try { result = await read(request); }
            finally { request.observeKey?.fill(0); }
            if (result && (!matches(result.window, { hwnd, pid }) || !matches(result.window, target))) throw missing();
            return result;
        }
        // Native UIA already checks unique PID/handle or foreground. Only a
        // title-only search needs our exact match before any controls are read.
        const direct = !geometryOnly && (!!target?.hwnd || !target?.title);
        let info = direct ? await tree(target ?? {}) : null;
        const selected = info?.window ?? await list();
        if (!direct && (!geometryOnly || !rect(selected))) info = await tree(selected);
        const window = windowInfo(info?.window ?? selected);
        const { controls, layout } = summarize(Array.isArray(info?.elements) ? info.elements : [], labels);
        const allowed = () => visual && window.fg && !window.minimized && window.title.length <= 510 &&
            screenEnabled() === true;
        async function area() {
            const { hwnd, pid, title } = window;
            const res = await read({ action:'screen_target', hwnd, pid, title });
            const w = res?.window, c = res?.client;
            if (!w || !matches(w, window) || w.fg !== true || w.minimized || !sameRect(w, window) ||
                (w.title !== undefined && w.title !== title) || (w.process !== undefined && w.process !== window.process) ||
                !rect(c) || !inside(c, window)) return;
            return { ...c };
        }
        async function sample() {
            // Older UIA helpers omit this field. Explicit null is a failed
            // preflight and must never trigger a second attempt to capture.
            const hint = info && Object.hasOwn(info, 'observedClient') ? info.observedClient : await area();
            if (!rect(hint) || !inside(hint, window) || !allowed()) return;
            const client = { ...hint };
            const d = monitor(getDisplays(), client);
            if (!d) return;
            const image = await displayImage(d);
            check();
            if (!allowed()) return;
            const verified = await area();
            if (!verified || !sameRect(client, verified) || !allowed()) return;
            const after = monitor(getDisplays(), client);
            if (!after || ['id','physX','physY','physW','physH','scaleFactor'].some(k => d[k] !== after[k])) return;
            const crop = cropClient(image, d, client);
            if (!crop) return;
            const pixels = tiles(crop);
            if (pixels && includeFrame && d.index === after.index) candidate = { crop, display:d.index, client };
            return pixels;
        }
        let pixels, candidate;
        if (allowed()) {
            try { pixels = await sample(); }
            catch { /* Unavailable or invalid screen data falls back to local UIA. */ }
        }
        check();
        // Only a keyed aggregate, never a control's raw text, reaches this
        // process. It is consumed here and omitted from the observation.
        const tag = !quick && window.fg && !window.minimized && typeof info?.observedText === 'string' &&
            /^[A-Za-z0-9+/]{43}=$/.test(info.observedText) ? info.observedText : null;
        let signature = null;
        if (!geometryOnly && (pixels || layout.length || tag)) {
            const hash = createHash('sha256').update(JSON.stringify([window, layout]));
            if (tag) hash.update(tag);
            if (pixels) hash.update(pixels);
            signature = hash.digest('hex');
        }
        let frame;
        if (candidate && signature !== options.previousSignature && allowed()) {
            try { frame = encodeFrame(candidate.crop, candidate.display, candidate.client); }
            catch { /* Keep the signature. Never retry with the display image. */ }
            check();
        }
        const result = { window, signature, time:now(), controls, visual:!!pixels };
        if (pixels && frame && allowed()) result.frame = frame;
        return result;
    };
}
