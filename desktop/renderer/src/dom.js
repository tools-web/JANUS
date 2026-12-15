export function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
        for (const [k, v] of Object.entries(props)) {
            if (v === undefined || v === null || v === false)
                continue;
            if (k === 'class')
                el.className = String(v);
            else if (k === 'style')
                el.setAttribute('style', String(v));
            else if (k === 'html')
                el.innerHTML = String(v);
            else if (k.startsWith('on') && typeof v === 'function')
                el.addEventListener(k.slice(2).toLowerCase(), v);
            else if (k in el && typeof v !== 'string')
                el[k] = v;
            else
                el.setAttribute(k, v === true ? '' : String(v));
        }
    }
    append(el, children);
    return el;
}
export function append(el, children) {
    for (const c of children) {
        if (c === null || c === undefined || c === false)
            continue;
        if (Array.isArray(c))
            append(el, c);
        else
            el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    }
}
export function clear(el, ...children) {
    el.textContent = '';
    append(el, children);
    return el;
}
// ── 图标（24×24 线条图标） ──
const PATHS = {
    inbox: 'M3 13l3-9h12l3 9v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 13h5l2 3h4l2-3h5',
    pause: 'M8 5v14M16 5v14',
    checkpoint: 'M5 21V4m0 1c5-5 9 5 15 0v10c-6 5-10-5-15 0',
    plus: 'M12 5v14M5 12h14',
    search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-3.5-3.5',
    settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
    folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
    up: 'M12 19V5M5 12l7-7 7 7',
    stop: 'M7 7h10v10H7z',
    clip: 'M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9',
    x: 'M18 6 6 18M6 6l12 12',
    check: 'M20 6 9 17l-5-5',
    down: 'M6 9l6 6 6-6',
    right: 'M9 6l6 6-6 6',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    trash: 'M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3',
    edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    undo: 'M3 7v6h6M3 13a9 9 0 1 0 3-7.7L3 8',
    branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
    terminal: 'M4 17l6-6-6-6M12 19h8',
    panel: 'M3 4h18v16H3zM15 4v16',
    sidebar: 'M3 4h18v16H3zM9 4v16',
    file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6',
    globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
    cards: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
    bot: 'M12 8V4M8 4h8M5 8h14v11H5zM9 13h.01M15 13h.01M2 13h3M19 13h3',
    alert: 'M12 3 2 20h20zM12 10v4M12 17h.01',
    info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01',
    refresh: 'M21 12a9 9 0 0 1-15.4 6.4L3 16M3 12a9 9 0 0 1 15.4-6.4L21 8M21 3v5h-5M3 21v-5h5',
    external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
    fork: 'M6 3v4a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4V3M12 11v10',
    download: 'M12 4v12M6 11l6 6 6-6M4 20h16',
    plug: 'M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4',
    shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z',
    sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
    moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
    book: 'M4 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4zM20 4h-6a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h7z',
    spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
    chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    pulse: 'M3 12h4l3-8 4 16 3-8h4',
    key: 'M15 7a4 4 0 1 0-3.9 5L4 19v2h3v-2h2v-2h2l1.2-1.2A4 4 0 0 0 15 7zM15.5 6.5h.01',
    cmd: 'M4 17l4-4-4-4M10 19h10',
    image: 'M4 5h16v14H4zM4 15l4-4 5 5M14 14l2-2 4 4M15 9h.01',
    eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 3',
    zap: 'M13 2 4 14h7l-1 8 9-12h-7z',
    map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14',
    at: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1',
    code: 'M16 18l6-6-6-6M8 6l-6 6 6 6',
    server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
    history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
    sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4',
    share: 'M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
    keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10',
    archive: 'M3 4h18v4H3zM5 8v11h14V8M10 12h4',
    import: 'M12 3v12M7 10l5 5 5-5M5 21h14',
    left: 'M15 6l-6 6 6 6',
    commit: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM2 12h6M16 12h6',
    calendar: 'M4 6h16v15H4zM4 10h16M8 3v4M16 3v4',
    play: 'M7 4l13 8-13 8z',
    layers: 'M12 3 2 8l10 5 10-5zM2 13l10 5 10-5M2 18l10 5 10-5',
    wand: 'M15 4V2M15 10V8M11 6h2M17 6h2M4 20l11-11M13 4l1 1',
    palette: 'M12 3a9 9 0 1 0 0 18c1 0 1.6-.8 1.6-1.6 0-.5-.2-.8-.5-1.1-.3-.3-.5-.7-.5-1.1 0-.9.7-1.6 1.6-1.6H16a5 5 0 0 0 5-5c0-4.1-4-7.6-9-7.6zM7.5 12h.01M9.5 8h.01M14.5 8h.01',
    hook: 'M12 3v9a4 4 0 1 1-8 0M12 3l3 3M12 3 9 6',
    link: 'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1',
    dot: 'M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
    monitor: 'M3 4h18v12H3zM8 20h8M12 16v4',
    send: 'M12 19V5M5 12l7-7 7 7',
    flow: 'M4 4h6v5H4zM14 15h6v5h-6zM7 9v3a2 2 0 0 0 2 2h5M17 15V9M14 6h6',
    bookmark: 'M6 3h12a1 1 0 0 1 1 1v17l-7-4.8L5 21V4a1 1 0 0 1 1-1Z',
    pin: 'M9 3h6l-1 6 3 3v1H7v-1l3-3zM12 13v8',
    stepper: 'M5 5h.01M5 12h.01M5 19h.01M9 5h10M9 12h10M9 19h10',
    think: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1.1 1.3 1.1 2.2h5c0-.9.5-1.7 1.1-2.2A6 6 0 0 0 12 3z',
    'arrow-down': 'M12 5v14M5 12l7 7 7-7',
    compose: 'M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M17.5 3.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z',
    'file-plus': 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M12 12v6M9 15h6',
    'file-edit': 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4M14 3v6h6M20 9v2M18.4 13.6a1.4 1.4 0 0 1 2 2L15 21l-3 .8.8-3z',
    folder2: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
    target: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM12 11.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6z',
    compress: 'M4 14h6v6M20 10h-6V4M14 10l6.5-6.5M3.5 20.5 10 14',
    'shield-check': 'M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6zM9 11.8l2.2 2.2L15.2 10',
    'shield-alert': 'M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6zM12 8v4.5M12 15.6v.4',
    star: 'M12 3.2l2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
    message: 'M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5z',
};
export function icon(name, cls = '') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', `i ${cls}`);
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', PATHS[name] ?? PATHS.info);
    svg.appendChild(p);
    return svg;
}
export function iconBtn(name, title, onclick, cls = '') {
    return h('button', { class: `icon-btn ${cls}`, title, 'aria-label': title, onclick }, icon(name));
}
/** Brand mark shares the desktop icon crop so the app and home screen stay recognizable. */
export function logo() {
    const img = document.createElement('img');
    img.className = 'brand-mark';
    img.src = '../assets/icon.png';
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    return img;
}
// ── 工作区位置：本机目录或 ssh://服务器/目录 ──
export const isRemote = (loc) => loc.startsWith('ssh://');
export function locParts(loc) {
    const m = loc.match(/^ssh:\/\/([^/]+)(\/.*)?$/);
    return m ? { host: decodeURIComponent(m[1]), path: m[2] || '/' } : { path: loc };
}
/** 项目名（目录名） */
export const locName = (loc) => baseName(locParts(loc).path) || '/';
/** 完整位置（服务器:路径） */
export function locLabel(loc) {
    const p = locParts(loc);
    return p.host ? `${p.host}:${p.path}` : shortPath(p.path);
}
/** 模型名的简短显示：claude-opus-5-5 → Opus 5.5 */
export function modelLabel(m) {
    if (!m)
        return '模型';
    const c = m.match(/^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?(?:-\d{8})?$/);
    if (c)
        return `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? `.${c[3]}` : ''}`;
    return m;
}
/** 会话按日期分组 */
export function dateGroup(t) {
    // 2.6.6：时间缺失 / 坏了别显示“NaN 年 NaN 月”（主进程读会话时已规整，这里兜底）
    t = typeof t === 'number' ? t : typeof t === 'string' ? Date.parse(t) : NaN;
    if (!Number.isFinite(t))
        return '更早';
    const d = new Date(t);
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    if (t >= start)
        return '今天';
    if (t >= start - 86_400_000)
        return '昨天';
    if (t >= start - 6 * 86_400_000)
        return '最近 7 天';
    if (t >= start - 29 * 86_400_000)
        return '最近 30 天';
    return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
}
/** 问候语 */
export function greeting() {
    const h = new Date().getHours();
    return h < 5 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : '晚上好';
}
export function esc(s) {
    return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
export function fmtTokens(n) {
    return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}
export function fmtMs(ms) {
    if (!ms || ms < 1000)
        return '';
    return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}
export function ago(t) {
    const s = (Date.now() - t) / 1000;
    if (!Number.isFinite(s))
        return '';
    if (s < 60)
        return '刚刚';
    if (s < 3600)
        return `${Math.floor(s / 60)} 分钟前`;
    if (s < 86400)
        return `${Math.floor(s / 3600)} 小时前`;
    if (s < 86400 * 7)
        return `${Math.floor(s / 86400)} 天前`;
    return new Date(t).toLocaleDateString();
}
export function baseName(p) {
    return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}
export function shortPath(p) {
    return p.replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~').replace(/^\/(home|Users)\/[^/]+/, '~');
}
export function debounce(fn, ms) {
    let t;
    return (...a) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...a), ms);
    };
}
export function imgSrc(i) {
    return `data:${i.media_type};base64,${i.data}`;
}
export function reducedMotion() {
    const mode = globalThis.document?.documentElement?.dataset?.motion ?? 'system';
    return mode === 'reduced' || (mode === 'system' && !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}
/** 展开 / 收起时平滑地改变高度（代替直接切换 hidden） */
export function slide(el, open) {
    const prev = el._slide;
    prev?.cancel();
    if (reducedMotion() || !el.isConnected) {
        el.hidden = !open;
        return;
    }
    if (open) {
        el.hidden = false;
        const h = el.scrollHeight;
        if (!h)
            return;
        const a = el.animate([{ height: '0px', opacity: 0 }, { height: `${h}px`, opacity: 1 }], { duration: Math.min(320, 160 + h / 6), easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' });
        el._slide = a;
        el.style.overflow = 'hidden';
        a.onfinish = a.oncancel = () => (el.style.overflow = '');
    }
    else {
        if (el.hidden)
            return;
        const h = el.offsetHeight;
        el.style.overflow = 'hidden';
        const a = el.animate([{ height: `${h}px`, opacity: 1 }, { height: '0px', opacity: 0 }], { duration: Math.min(240, 120 + h / 8), easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
        el._slide = a;
        a.onfinish = () => {
            el.hidden = true;
            el.style.overflow = '';
        };
        a.oncancel = () => (el.style.overflow = '');
    }
}
// ───────── 0.25 丝滑：统一的进场 / 退场动效 ─────────
const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';
/** 进场：淡入 + 轻微上移。kind='fade' 只淡入（很长的内容用，避免 transform 影响里面的 sticky 元素） */
export function enter(el, kind = 'rise', delay = 0) {
    if (!el?.animate || reducedMotion())
        return;
    const frames = kind === 'fade' ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }];
    el.animate(frames, { duration: kind === 'fade' ? 220 : 360, delay, easing: EASE_OUT, fill: 'backwards' });
}
/** 一组元素依次进场（错开 step 毫秒，最多错开 max 个） */
export function enterEach(els, step = 40, max = 8) {
    [...els].forEach((el, i) => enter(el, 'rise', Math.min(i, max) * step));
}
/** 退场：加 .leaving 播放淡出（样式表里定义），播完再移除；减少动效时直接移除 */
export function dismiss(el, ms = 170) {
    if (!el?.isConnected)
        return;
    if (reducedMotion()) {
        el.remove();
        return;
    }
    if (el.classList.contains('leaving'))
        return;
    el.classList.add('leaving');
    setTimeout(() => el.remove(), ms);
}
/** 用时：12s / 1m 05s */
export function fmtElapsed(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}
