// 首页背景：一片由字符组成的“云”（参考 Claude 桌面端新建会话页）。
// 点一下：落点的字先轻轻亮起、换字，一圈涟漪向外荡开——波峰经过时字符微微外推、变亮、换字，过后回到原位。
// 不挖空、不炸开：字符场始终完整，只是被一道波“拂过”。
// 打开首页时字符从中间往外“解码”浮现；空闲时偶尔有几个字符换字闪一下。
// 性能：字形预渲染成图集，每帧只 drawImage；只在涟漪 / 入场期间逐帧画，安静下来就停（闪烁是每 140ms 局部重画几个格子）。
// 减弱动效时只画一张静态图。
const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.split('');
const CW = 9; // 格宽（CSS px）
const CH = 18; // 行高
const FONT = '12px "Cascadia Mono", "Cascadia Code", "JetBrains Mono", Consolas, monospace';
// 涟漪参数
const SPEED = 0.52; // 波峰扩散速度（px/ms）
const CREST = 34; // 波峰宽度（px）
const PUSH = 7; // 波峰经过时字符外推的最大距离（px）
const REACH = 560; // 涟漪最远传到哪里（px）
const reduced = () => document.documentElement.dataset.motion === 'reduced'
    || (document.documentElement.dataset.motion === 'system' && matchMedia('(prefers-reduced-motion: reduce)').matches);
const rg = () => (Math.random() * GLYPHS.length) | 0;

/** 2D 值噪声（平滑插值），用来生成“云”的形状 */
function makeNoise() {
    const perm = new Uint8Array(512);
    const vals = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
        vals[i] = Math.random();
        perm[i] = i;
    }
    for (let i = 255; i > 0; i--) {
        const j = (Math.random() * (i + 1)) | 0;
        [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    for (let i = 0; i < 256; i++)
        perm[i + 256] = perm[i];
    const v = (x, y) => vals[perm[(x & 255) + perm[y & 255]]];
    const sm = t => t * t * (3 - 2 * t);
    return (x, y) => {
        const xi = Math.floor(x);
        const yi = Math.floor(y);
        const u = sm(x - xi);
        const w = sm(y - yi);
        const a = v(xi, yi), b = v(xi + 1, yi), c = v(xi, yi + 1), d = v(xi + 1, yi + 1);
        return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w;
    };
}
const smoothstep = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};

/** o.enter=false：同一个首页重绘（换项目等）时不再播一遍入场“解码” */
export function mountSplash(host, o = {}) {
    const canvas = document.createElement('canvas');
    canvas.className = 'splash';
    canvas.setAttribute('aria-hidden', 'true');
    host.prepend(canvas);
    const ctx = canvas.getContext('2d');
    const noise = makeNoise();
    let W = 0, H = 0, dpr = 1;
    let cells = [];
    let atlas = null; // 两行字形：第 0 行普通色，第 1 行点缀色
    let maxA = 0.16;
    let raf = 0;
    let ripples = [];
    const t0 = performance.now();
    let entering = !reduced() && o.enter !== false;
    let enterUntil = 0;

    function buildAtlas() {
        const css = getComputedStyle(document.documentElement);
        const ink = css.getPropertyValue('--splash-ink').trim() || '#888';
        const accent = css.getPropertyValue('--accent').trim() || '#4fb38a';
        maxA = Number(css.getPropertyValue('--splash-max')) || 0.16;
        const a = document.createElement('canvas');
        a.width = Math.ceil(GLYPHS.length * CW * dpr);
        a.height = Math.ceil(2 * CH * dpr);
        const g = a.getContext('2d');
        g.scale(dpr, dpr);
        g.font = FONT;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        [ink, accent].forEach((col, row) => {
            g.fillStyle = col;
            GLYPHS.forEach((ch, i) => g.fillText(ch, i * CW + CW / 2, row * CH + CH / 2));
        });
        atlas = a;
    }

    function layout() {
        const r = host.getBoundingClientRect();
        if (!r.width || !r.height)
            return;
        dpr = Math.min(2, window.devicePixelRatio || 1);
        W = r.width;
        H = r.height;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        canvas.style.width = `${W}px`;
        canvas.style.height = `${H}px`;
        buildAtlas();
        const cols = Math.ceil(W / CW);
        const rows = Math.ceil(H / CH);
        const cx = W / 2;
        const cy = H * 0.46;
        const far = Math.hypot(cx, cy) || 1;
        cells = [];
        for (let gy = 0; gy < rows; gy++)
            for (let gx = 0; gx < cols; gx++) {
                const hx = gx * CW;
                const hy = gy * CH;
                // 两层噪声叠出“云”，按到中心的距离轻轻收边；中央主交互区平滑清空，保证文字与输入框对比干净
                const n = noise(hx * 0.0042, hy * 0.0075) * 0.68 + noise(hx * 0.011 + 40, hy * 0.019 + 40) * 0.32;
                const edge = 1 - smoothstep(0.55, 1.05, Math.hypot(hx - cx, (hy - cy) * 1.25) / far);
                const rx = (hx - cx) / 430;
                const ry = (hy - cy) / 315;
                const clear = smoothstep(0.55, 1.35, Math.hypot(rx, ry));
                const base = smoothstep(0.42, 0.78, n) * (0.35 + 0.65 * edge) * clear;
                if (base < 0.04)
                    continue;
                const d = Math.hypot(hx - cx, hy - cy) / far;
                cells.push({ hx, hy, g: rg(), base, born: entering ? d * 420 + Math.random() * 380 : -1 });
            }
        if (entering)
            enterUntil = performance.now() + 1100;
        drawAll(performance.now());
        if (entering)
            kick();
    }

    /** 这一格此刻被涟漪影响多少：返回外推量（px）、方向和亮度 */
    function waveAt(c, now) {
        let push = 0, boost = 0, nx = 0, ny = 0;
        const px = c.hx + CW / 2;
        const py = c.hy + CH / 2;
        for (const r of ripples) {
            const age = now - r.t;
            const rad = age * SPEED;
            const dx = px - r.x;
            const dy = py - r.y;
            const d = Math.hypot(dx, dy) || 1;
            const fade = (1 - rad / REACH) ** 1.6;
            if (fade <= 0)
                continue;
            // 高斯形的波峰；波峰前沿的字被推出去，过后回来
            const k = Math.exp(-(((d - rad) / CREST) ** 2)) * fade;
            // 落点附近在最开始的 220ms 里先亮一下（点击的即时反馈）
            const tap = d < 70 && age < 220 ? (1 - d / 70) * (1 - age / 220) * 0.8 : 0;
            if (k > 0.002) {
                push += k * PUSH;
                nx += (dx / d) * k;
                ny += (dy / d) * k;
            }
            boost = Math.max(boost, k * 0.75, tap);
        }
        const len = Math.hypot(nx, ny) || 1;
        return { ox: (nx / len) * push, oy: (ny / len) * push, boost };
    }

    function drawCell(c, now) {
        let a = c.base * maxA;
        if (c.born >= 0) {
            const age = now - t0 - c.born;
            if (age < 0)
                return;
            if (age < 260)
                a *= age / 260;
            if (age < 200 && Math.random() < 0.5)
                c.g = rg(); // 入场“解码”
        }
        let ox = 0, oy = 0, boost = 0;
        if (ripples.length) {
            const w = waveAt(c, now);
            ox = w.ox;
            oy = w.oy;
            boost = w.boost;
            if (boost > 0.42 && Math.random() < 0.3)
                c.g = rg(); // 波峰经过的字换一换
        }
        const alpha = Math.min(0.9, a + boost * 0.7);
        if (alpha <= 0.003)
            return;
        ctx.globalAlpha = alpha;
        ctx.drawImage(atlas, c.g * CW * dpr, (boost > 0.3 ? CH : 0) * dpr, CW * dpr, CH * dpr, c.hx + ox, c.hy + oy, CW, CH);
    }

    function drawAll(now) {
        if (!atlas)
            return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        for (const c of cells)
            drawCell(c, now);
        ctx.globalAlpha = 1;
    }

    function frame(now) {
        raf = 0;
        ripples = ripples.filter(r => (now - r.t) * SPEED < REACH);
        drawAll(now);
        if (ripples.length || now < enterUntil)
            raf = requestAnimationFrame(frame);
        else {
            entering = false;
            for (const c of cells)
                c.born = -1;
        }
    }
    const kick = () => {
        if (!raf)
            raf = requestAnimationFrame(frame);
    };

    /** 从 (clientX, clientY) 荡开一圈涟漪 */
    function ripple(clientX, clientY) {
        if (reduced())
            return;
        const rect = host.getBoundingClientRect();
        // 同时最多三圈，免得连点时糊成一片
        if (ripples.length >= 3)
            ripples.shift();
        ripples.push({ x: clientX - rect.left, y: clientY - rect.top, t: performance.now() });
        kick();
    }

    // 空闲时偶尔有几个字换字闪一下（局部重画，不整屏刷新）
    const twinkle = setInterval(() => {
        // 首页已经换掉（进了会话 / 别的页面）：自己收摊，不在后台空转
        if (!canvas.isConnected)
            return void api.dispose();
        if (raf || document.hidden || reduced() || !cells.length || !atlas)
            return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const now = performance.now();
        for (let i = 0; i < 14; i++) {
            const c = cells[(Math.random() * cells.length) | 0];
            c.g = rg();
            ctx.clearRect(c.hx, c.hy, CW, CH);
            drawCell(c, now);
        }
        ctx.globalAlpha = 1;
    }, 140);

    // 点在输入框 / 建议 / 最近会话这些交互区上不触发（免得打断操作）；点空白处才荡开
    const onPointerDown = (e) => {
        if (e.button !== 0)
            return;
        if (e.target instanceof Element && e.target.closest('.composer, .suggest, .home-ctx, .home-starters, .home-recent, .wspick, button, a, input, textarea, [contenteditable]'))
            return;
        ripple(e.clientX, e.clientY);
    };
    host.addEventListener('pointerdown', onPointerDown);
    const ro = new ResizeObserver(() => layout());
    ro.observe(host);
    // 主题或强调色切换：重建字形颜色
    const mo = new MutationObserver(() => {
        buildAtlas();
        drawAll(performance.now());
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-dark', 'data-theme', 'data-accent'] });
    layout();

    let disposed = false;
    const api = {
        ripple,
        dispose() {
            if (disposed)
                return;
            disposed = true;
            cancelAnimationFrame(raf);
            clearInterval(twinkle);
            ro.disconnect();
            mo.disconnect();
            host.removeEventListener('pointerdown', onPointerDown);
            canvas.remove();
        },
    };
    return api;
}
