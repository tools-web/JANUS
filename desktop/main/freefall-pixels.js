// Compare only the proposed click or drag neighbourhood, in the same
// full-screen coordinate system shown to the model. Keep short-lived tile
// checksums, never the full screenshot or recoverable image data.
const grid = 8;
const stale = () => new Error('Freefall · 画面、显示器或落点已变化，未操作。请重新截取目标区域，再根据新画面定位。');

function tiles(image, geometry) {
    const { outW:width, outH:height } = geometry;
    const size = image.getSize();
    const bitmap = (width === size.width && height === size.height ? image :
        image.resize({width,height})).toBitmap();
    if (bitmap.length !== width * height * 4) throw stale();
    const stride = Math.ceil(width / grid);
    const sums = new Uint32Array(stride * Math.ceil(height / grid));
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const cell = Math.floor(y / grid) * stride + Math.floor(x / grid);
        sums[cell] = Math.imul(sums[cell] ^ bitmap.readUInt32LE((y * width + x) * 4), 16777619);
    }
    return { stride, sums };
}

export function createPixelGuard({ now = Date.now, capture }) {
    let reference;
    return {
        clear() { reference = null; },
        bind(w) {
            if (reference && !reference.region && w?.fg && w.pid && w.hwnd)
                reference.target = { hwnd:w.hwnd, pid:w.pid, process:w.process, display:reference.geometry.displayIndex };
        },
        scope() { return reference && now() - reference.time < 60000 ? reference.target : null; },
        remember(image, geometry, region) {
            reference = null;
            if (!image?.toBitmap) return;
            try { reference = { geometry, region, time:now(), ...tiles(image, geometry) }; }
            catch { /* A display without a reliable pixel mapping cannot accept raw input. */ }
        },
        async check(input, geometry, signal) {
            const saved = reference;
            if (!saved || now() - saved.time > 60000 ||
                ['id','originX','originY','physW','physH','outW','outH','displayIndex'].some(k => saved.geometry[k] !== geometry[k]))
                throw stale();
            const { outW, outH } = geometry;
            const {x,y} = input;
            const tx = input.action === 'left_click_drag' ? input.to_x : x;
            const ty = input.action === 'left_click_drag' ? input.to_y : y;
            const r = saved.region ?? { x:0, y:0, width:outW, height:outH };
            if (![x,y,tx,ty].every(Number.isInteger) || Math.min(x,tx) < r.x || Math.min(y,ty) < r.y ||
                Math.max(x,tx) >= Math.min(outW, r.x + r.width) || Math.max(y,ty) >= Math.min(outH, r.y + r.height))
                throw stale();
            signal.throwIfAborted();
            const image = await capture(geometry.displayIndex);
            signal.throwIfAborted();
            const { sums, stride } = tiles(image, geometry);
            const left = Math.floor(Math.max(0, Math.min(x,tx) - 8) / grid);
            const top = Math.floor(Math.max(0, Math.min(y,ty) - 8) / grid);
            const right = Math.floor(Math.min(outW - 1, Math.max(x,tx) + 8) / grid);
            const bottom = Math.floor(Math.min(outH - 1, Math.max(y,ty) + 8) / grid);
            for (let j = top; j <= bottom; j++) for (let i = left; i <= right; i++)
                if (saved.sums[j * stride + i] !== sums[j * stride + i]) {
                    reference = null;
                    throw stale();
                }
        },
    };
}
