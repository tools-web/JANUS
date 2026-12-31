import { h, icon } from './dom.js';
import { errorToast } from './ui.js';

export function button(label, run, variant = '', glyph, title = label) {
    const control = h('button', { type: 'button', class: 'btn sm ' + variant, title, 'aria-label': label,
        onclick: async () => {
            if (control.getAttribute('aria-busy') === 'true') return;
            control.setAttribute('aria-busy', 'true');
            try { await run(control); } catch (e) { errorToast(e); }
            finally { control.removeAttribute('aria-busy'); }
        },
    }, glyph && icon(glyph), h('span', null, label));
    return control;
}

export function pager(page, count, step) {
    const prev = button('上一页', () => step(-1), 'ghost tw-icon', 'left');
    const next = button('下一页', () => step(1), 'ghost tw-icon', 'right');
    prev.disabled = page <= 0;
    next.disabled = page + 1 >= count;
    return h('div', { class: 'tw-pages' }, prev, `${page + 1} / ${count}`, next);
}

export const badge = (text, style = '') => h('span', { class: 'tw-badge ' + style }, text);
