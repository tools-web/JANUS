// 2.46.0：Studio 外观实时工作室浮层（免进设置、实时预览 4 材质 × 6 强调色 × 2 排版 × 2 密度）
import { h, icon } from './dom.js';

export const STUDIO_SURFACES = [
    { id: 'studio', name: 'Studio 层感', short: 'Studio', desc: '曜石深蓝灰 / 雪瓷白 · 点阵星云微光与立体层感' },
    { id: 'aurora', name: '极光深空', short: 'Aurora', desc: '深邃午夜星河 / 霓虹玻璃边框 · 强烈现代工作室氛围' },
    { id: 'obsidian', name: '极简纯黑', short: '纯黑', desc: '纯粹暗黑无装饰，高对比聚焦代码与终端' },
    { id: 'paper', name: '温润书房', short: '书房', desc: '低眩光暖灰纸感，适合长时间长文阅读与写作' },
];

export const STUDIO_ACCENTS = [
    { id: 'deepseek', label: 'DeepSeek 蓝', color: '#3b66f5' },
    { id: 'cyan', label: '青岚青', color: '#087f9b' },
    { id: 'green', label: '翡翠绿', color: '#1d7a5a' },
    { id: 'indigo', label: '星辰靛', color: '#6355e8' },
    { id: 'amber', label: '琥珀金', color: '#b4650c' },
    { id: 'rose', label: '珊瑚绯', color: '#c82d55' },
];

export const STUDIO_CHAT_STYLES = [
    { id: 'cards', label: '卡片层次', desc: '气泡、工具卡与代码块带立体边框层次' },
    { id: 'editorial', label: '杂志极简', desc: '宽松舒朗的文档排版，弱化边框聚焦文字' },
];

export const STUDIO_DENSITIES = [
    { id: 'comfortable', label: '舒展' },
    { id: 'compact', label: '高密专业' },
];

export const STUDIO_FONT_SIZES = [
    { id: 'sm', label: '小号', size: 14 },
    { id: 'md', label: '标准', size: 15 },
    { id: 'lg', label: '大号', size: 16.5 },
];

export const STUDIO_DEFAULTS = {
    theme: 'system',
    surfaceStyle: 'studio',
    accent: 'deepseek',
    chatStyle: 'cards',
    density: 'comfortable',
    fontSize: 15,
};

let activeCleanup = null;
let activeAnchor = null;

export function closeStudioThemePopover(restoreFocus = false) {
    const cleanup = activeCleanup;
    activeCleanup = null;
    const prevAnchor = activeAnchor;
    activeAnchor = null;
    cleanup?.();
    if (restoreFocus && prevAnchor?.isConnected)
        prevAnchor.focus?.({ preventScroll: true });
}

function closestFontId(size) {
    const n = Number(size) || 15;
    return STUDIO_FONT_SIZES.reduce((a, b) => (Math.abs(b.size - n) < Math.abs(a.size - n) ? b : a)).id;
}

/** 打开悬浮式「Studio 外观工作室」面板，支持即时预览与键盘导航 */
export function openStudioThemePopover(anchor, { getPrefs, onApply, onOpenSettings } = {}) {
    if (activeCleanup && anchor && activeAnchor === anchor) {
        closeStudioThemePopover(true);
        return;
    }
    closeStudioThemePopover(false);

    const readPrefs = () => ({ ...STUDIO_DEFAULTS, ...(typeof getPrefs === 'function' ? getPrefs() : {}) });
    let cur = readPrefs();

    const applyPatch = (patch) => {
        cur = { ...cur, ...patch };
        paint();
        void onApply?.(patch);
    };

    const summaryEl = h('span', { class: 'sp-summary' });
    const themeSeg = h('div', { class: 'sp-seg', role: 'radiogroup', 'aria-label': '明暗主题' });
    const surfaceGrid = h('div', { class: 'sp-surf-grid', role: 'radiogroup', 'aria-label': '界面材质' });
    const accentRow = h('div', { class: 'sp-accent-row', role: 'radiogroup', 'aria-label': '强调色' });
    const chatSeg = h('div', { class: 'sp-seg', role: 'radiogroup', 'aria-label': '对话排布' });
    const densitySeg = h('div', { class: 'sp-seg', role: 'radiogroup', 'aria-label': '信息密度' });
    const fontSeg = h('div', { class: 'sp-seg', role: 'radiogroup', 'aria-label': '对话字号' });

    const closeBtn = h('button', {
        type: 'button',
        class: 'icon-btn sm',
        title: '关闭（Esc）',
        'aria-label': '关闭外观工作室',
        onclick: () => closeStudioThemePopover(true),
    }, icon('x'));

    const pop = h('div', {
        class: 'studio-popover',
        role: 'dialog',
        'aria-label': 'Studio 外观工作室',
        tabIndex: -1,
    },
        h('div', { class: 'sp-head' },
            icon('palette', 'sp-head-ic'),
            h('div', { class: 'sp-head-copy' }, h('b', null, 'Studio 外观工作室'), summaryEl),
            closeBtn),
        h('div', { class: 'sp-sec' }, h('div', { class: 'sp-lbl' }, '明暗模式'), themeSeg),
        h('div', { class: 'sp-sec' }, h('div', { class: 'sp-lbl' }, '界面材质'), surfaceGrid),
        h('div', { class: 'sp-sec' }, h('div', { class: 'sp-lbl' }, '强调色'), accentRow),
        h('div', { class: 'sp-split' },
            h('div', { class: 'sp-sec' }, h('div', { class: 'sp-lbl' }, '对话排版'), chatSeg),
            h('div', { class: 'sp-sec' }, h('div', { class: 'sp-lbl' }, '信息密度'), densitySeg)),
        h('div', { class: 'sp-sec' }, h('div', { class: 'sp-lbl' }, '文字大小'), fontSeg),
        h('div', { class: 'sp-foot' },
            h('button', {
                type: 'button',
                class: 'btn sm ghost',
                onclick: () => applyPatch({ ...STUDIO_DEFAULTS }),
            }, icon('refresh'), '恢复默认'),
            h('button', {
                type: 'button',
                class: 'btn sm primary',
                onclick: () => {
                    closeStudioThemePopover(false);
                    onOpenSettings?.();
                },
            }, icon('sliders'), '完整外观设置')));

    function paint() {
        const surfObj = STUDIO_SURFACES.find(s => s.id === (cur.surfaceStyle || 'studio')) || STUDIO_SURFACES[0];
        const accObj = STUDIO_ACCENTS.find(a => a.id === (cur.accent || 'deepseek')) || STUDIO_ACCENTS[0];
        summaryEl.textContent = `${surfObj.short} · ${accObj.label}`;

        themeSeg.replaceChildren(...[
            ['system', '系统', 'monitor'],
            ['light', '浅色', 'sun'],
            ['dark', '深色', 'moon'],
        ].map(([id, label, ic]) => h('button', {
            type: 'button',
            class: (cur.theme || 'system') === id ? 'on' : '',
            role: 'radio',
            'aria-checked': String((cur.theme || 'system') === id),
            onclick: () => applyPatch({ theme: id }),
        }, icon(ic), label)));

        surfaceGrid.replaceChildren(...STUDIO_SURFACES.map(s => {
            const on = (cur.surfaceStyle || 'studio') === s.id;
            return h('button', {
                type: 'button',
                class: `sp-surf-card${on ? ' on' : ''}`,
                role: 'radio',
                'aria-checked': String(on),
                'data-surface': s.id,
                title: s.desc,
                onclick: () => applyPatch({ surfaceStyle: s.id }),
            },
                h('span', { class: `studio-surface-thumb is-${s.id}`, 'aria-hidden': 'true' },
                    h('span', { class: 'st-side' }),
                    h('span', { class: 'st-main' }, h('span', { class: 'st-bar' }), h('span', { class: 'st-card' }))),
                h('span', { class: 'sp-surf-name' }, s.name));
        }));

        accentRow.replaceChildren(...STUDIO_ACCENTS.map(a => {
            const on = (cur.accent || 'deepseek') === a.id;
            return h('button', {
                type: 'button',
                class: `sp-dot-btn${on ? ' on' : ''}`,
                role: 'radio',
                'aria-checked': String(on),
                'aria-label': a.label,
                'data-accent': a.id,
                title: a.label,
                style: `--sw-color:${a.color}`,
                onclick: () => applyPatch({ accent: a.id }),
            }, h('span', { class: 'sp-dot', 'aria-hidden': 'true' }), h('span', { class: 'sp-dot-lbl' }, a.label));
        }));

        chatSeg.replaceChildren(...STUDIO_CHAT_STYLES.map(c => {
            const on = (cur.chatStyle || 'cards') === c.id;
            return h('button', {
                type: 'button',
                class: on ? 'on' : '',
                role: 'radio',
                'aria-checked': String(on),
                title: c.desc,
                onclick: () => applyPatch({ chatStyle: c.id }),
            }, c.label);
        }));

        densitySeg.replaceChildren(...STUDIO_DENSITIES.map(d => {
            const on = (cur.density || 'comfortable') === d.id;
            return h('button', {
                type: 'button',
                class: on ? 'on' : '',
                role: 'radio',
                'aria-checked': String(on),
                onclick: () => applyPatch({ density: d.id }),
            }, d.label);
        }));

        const fId = closestFontId(cur.fontSize);
        fontSeg.replaceChildren(...STUDIO_FONT_SIZES.map(f => {
            const on = fId === f.id;
            return h('button', {
                type: 'button',
                class: on ? 'on' : '',
                role: 'radio',
                'aria-checked': String(on),
                onclick: () => applyPatch({ fontSize: f.size }),
            }, f.label);
        }));
    }

    paint();
    document.body.appendChild(pop);

    // Smart viewport positioning relative to anchor (or bottom-left fallback)
    const position = () => {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const rect = pop.getBoundingClientRect?.() ?? { width: 328, height: 430 };
        const pw = rect.width || 328;
        const ph = rect.height || 430;
        let x = 56;
        let y = Math.max(16, vh - ph - 16);
        if (anchor && typeof anchor.getBoundingClientRect === 'function') {
            const r = anchor.getBoundingClientRect();
            if (r.width || r.height) {
                if (r.left < 90) {
                    x = r.right + 10;
                    y = r.bottom - ph;
                } else {
                    x = r.left;
                    y = r.bottom + 8;
                    if (y + ph > vh - 12) y = r.top - ph - 8;
                }
            }
        }
        x = Math.max(12, Math.min(vw - pw - 12, Math.round(x)));
        y = Math.max(12, Math.min(vh - ph - 12, Math.round(y)));
        pop.style.left = `${x}px`;
        pop.style.top = `${y}px`;
    };
    position();
    pop.focus?.({ preventScroll: true });

    const onDocDown = (e) => {
        if (!pop.contains(e.target) && (!anchor || !anchor.contains?.(e.target)))
            closeStudioThemePopover(false);
    };
    const onKeyDown = (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeStudioThemePopover(true);
        }
    };
    const onResize = () => position();

    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);

    activeAnchor = anchor || null;
    activeCleanup = () => {
        document.removeEventListener('mousedown', onDocDown, true);
        document.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('resize', onResize);
        pop.remove();
    };
    return pop;
}
