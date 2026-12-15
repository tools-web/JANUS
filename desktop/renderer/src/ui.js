// 弹层：提示、确认框、输入框、菜单、图片查看
import { dismiss, h, icon } from './dom.js';
let toastBox = null;
/** key：同一类提示只保留最新一条（例如连按 Ctrl+O 切换视图） */
export function toast(msg, kind = 'info', ms = 3200, key) {
    toastBox ??= document.body.appendChild(h('div', { class: 'toasts', role: 'status' }));
    if (key)
        for (const old of toastBox.querySelectorAll(`.toast[data-key="${key}"]`))
            old.remove();
    const t = h('div', { class: `toast ${kind}`, 'data-key': key }, msg);
    toastBox.appendChild(t);
    setTimeout(() => {
        t.classList.add('out');
        setTimeout(() => t.remove(), 220);
    }, kind === 'error' ? ms * 2 : ms);
}
export function errorToast(e) {
    toast(e instanceof Error ? e.message : String(e), 'error');
}
function overlay(onClose) {
    const o = h('div', { class: 'overlay' });
    o.addEventListener('mousedown', e => {
        if (e.target === o)
            onClose();
    });
    return o;
}
/** 确认框；带 choices 时返回选中的值，取消返回 null */
export function confirmDialog(o) {
    return new Promise(resolve => {
        let picked = o.choices?.[0]?.value ?? 'ok', settled = false;
        const done = (v) => {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', key, true);
            dismiss(ov);
            resolve(v);
        };
        const key = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                done(null);
            }
            else if (o.defaultCancel && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault(); e.stopImmediatePropagation();
                if (e.repeat || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
                if (e.target !== document.activeElement) return;
                if (e.target === cancelBtn) done(null);
                else if (e.target === okBtn) done(picked);
            }
            else if (o.defaultCancel && e.key === 'Tab') {
                e.preventDefault();
                (document.activeElement === cancelBtn ? okBtn : cancelBtn).focus();
            }
            else if (!o.defaultCancel && e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) {
                e.preventDefault();
                done(picked);
            }
        };
        const choiceEls = (o.choices ?? []).map(c => {
            const el = h('label', { class: `choice ${c.value === picked ? 'on' : ''}` }, h('input', { type: 'radio', name: 'c', checked: c.value === picked, onchange: () => {
                    picked = c.value;
                    choiceEls.forEach(x => x.classList.toggle('on', x === el));
                } }), h('div', null, c.label, c.desc ? h('small', null, c.desc) : null));
            return el;
        });
        const ov = overlay(() => done(null));
        const okBtn = h('button', { class: `btn ${o.danger ? 'danger' : 'primary'}`, onclick: () => done(picked) }, o.ok ?? '确定');
        const cancelBtn = h('button', { class: 'btn ghost', onclick: () => done(null) }, o.cancel ?? '取消');
        ov.appendChild(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': o.defaultCancel ? o.title : undefined }, h('h3', null, o.title), o.message ? h('p', null, o.message) : null, choiceEls, h('div', { class: 'actions' }, cancelBtn, okBtn)));
        document.body.appendChild(ov);
        document.addEventListener('keydown', key, true);
        (o.defaultCancel ? cancelBtn : okBtn).focus();
    });
}
// A parent registers its document capture listener before its children.
// Ignore exiting layers so a second key can act on the newly exposed dialog.
function topDialogLayer() {
    const layers = document.querySelectorAll('.overlay');
    for (let i = layers.length - 1; i >= 0; i--)
        if (!layers[i].classList.contains('leaving')) return layers[i];
    return null;
}
function dialogComposition(root) {
    // Some IMEs report only keyCode 229 or only composition events.
    let composing = null;
    const clear = e => { if (composing === e.target) composing = null; };
    root.addEventListener('compositionstart', e => { composing = e.target; }, true);
    root.addEventListener('compositionend', clear, true);
    root.addEventListener('blur', clear, true);
    return e => e.isComposing || e.keyCode === 229 || (composing && composing === e.target);
}
export function promptDialog(o) {
    return new Promise(resolve => {
        const input = o.multiline
            ? h('textarea', { class: 'textarea', placeholder: o.placeholder ?? '', rows: o.rows ?? 4, style: 'font-family: var(--font)' })
            : h('input', { class: 'input', placeholder: o.placeholder ?? '' });
        input.value = o.value ?? '';
        const opener = document.activeElement;
        let settled = false;
        const done = (v) => {
            if (settled) return;
            settled = true;
            dismiss(ov);
            if (opener?.isConnected && topDialogLayer()?.contains(opener))
                opener.focus({ preventScroll: true });
            resolve(v);
        };
        const ov = overlay(() => done(null));
        const composing = dialogComposition(ov);
        ov.addEventListener('keydown', e => {
            if (e.key !== 'Escape' && e.key !== 'Enter') return;
            if (composing(e)) {
                e.stopPropagation(); // Leave candidate selection/cancellation to the IME.
                return;
            }
            if (e.defaultPrevented || topDialogLayer() !== ov || document.querySelector('.menu')) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                done(null);
            }
            else if (e.target === input && (!o.multiline || e.ctrlKey)) {
                e.preventDefault();
                e.stopPropagation();
                done(input.value);
            }
        });
        ov.appendChild(h('div', { class: `dialog${o.wide ? ' wide' : ''}`, role: 'dialog' }, h('h3', null, o.title), o.message ? h('p', null, o.message) : null, input, h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: () => done(null) }, '取消'), h('button', { class: 'btn primary', onclick: () => done(input.value) }, o.ok ?? '确定'))));
        document.body.appendChild(ov);
        input.focus();
        if (input instanceof HTMLInputElement)
            input.select();
    });
}
/** 存成技能前的预览：显示 AI 总结出的 SKILL.md，可改名字 / 何时使用 / 正文，确认返回 {slug, description, body}，取消返回 null */
export function skillPreviewDialog(draft) {
    return new Promise(resolve => {
        const name = h('input', { class: 'input', value: draft.slug ?? '', placeholder: 'kebab-case-id' });
        const desc = h('input', { class: 'input', value: draft.description ?? '', placeholder: '什么时候用这个技能（AI 靠它决定何时加载）' });
        const body = h('textarea', { class: 'textarea skill-body', spellcheck: 'false' });
        body.value = draft.body ?? '';
        const done = (v) => {
            document.removeEventListener('keydown', key, true);
            dismiss(ov);
            resolve(v);
        };
        const key = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                done(null);
            }
        };
        const save = () => {
            const slug = name.value.trim().toLowerCase().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
            if (!slug) {
                name.focus();
                return;
            }
            done({ slug, description: desc.value.trim(), body: body.value });
        };
        const ov = overlay(() => done(null));
        ov.appendChild(h('div', { class: 'dialog wide', role: 'dialog', 'aria-modal': 'true' }, h('h3', null, icon('book'), '存成技能'), h('p', null, '把这次会话的做法总结成了一个可复用的技能。确认内容后保存，下次遇到同类任务 agent 会自动加载。'), h('label', { class: 'fld' }, h('span', null, '名称'), name), h('label', { class: 'fld' }, h('span', null, '何时使用'), desc), h('label', { class: 'fld fld-grow' }, h('span', null, '技能内容（Markdown）'), body), h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: () => done(null) }, '取消'), h('button', { class: 'btn primary', onclick: save }, '保存技能'))));
        document.body.appendChild(ov);
        document.addEventListener('keydown', key, true);
        name.focus();
        name.select();
    });
}
let openMenu = null;
export function closeMenu() {
    openMenu?.close();
}
// Menus with embedded editors or coordinates instead of a trigger retain
// their own keyboard rules. Simple anchored lists can opt into managed focus.
function pickerStep(buttons, current, key) {
    const enabled = buttons.filter(b => !b.disabled);
    if (!enabled.length) return null;
    const i = enabled.indexOf(current);
    if (key === 'Home') return enabled[0];
    if (key === 'End') return enabled[enabled.length - 1];
    if (key === 'ArrowDown') return enabled[(i + 1) % enabled.length];
    if (key === 'ArrowUp') return enabled[i <= 0 ? enabled.length - 1 : i - 1];
    return null;
}
function pickerTabTarget(anchor, backwards) {
    const dialog = anchor.closest('[role="dialog"]');
    if (!dialog) return null;
    const controls = [...dialog.querySelectorAll('button, input, textarea, select, a[href], [tabindex]')]
        .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') &&
            el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
    const i = controls.indexOf(anchor);
    return i < 0 ? null : controls[(i + (backwards ? -1 : 1) + controls.length) % controls.length];
}
/** 在锚点附近弹出菜单（键盘上下选择、回车确认、Esc 关闭） */
export function showMenu(anchor, items, opts = {}) {
    closeMenu();
    const buttons = [];
    const el = h('div', { class: 'menu', role: 'menu' });
    const picker = !!(opts.formPicker || opts.menuLabel) && anchor instanceof Element;
    if (picker) {
        anchor.setAttribute('aria-expanded', 'true');
        if (opts.formPicker) el.classList.add('daily-project-menu');
        el.setAttribute('aria-label', opts.menuLabel || '选择项目');
    }
    if (opts.width)
        el.style.width = `${opts.width}px`;
    let sel = -1;
    // Keep the popover itself, scroll position and keyboard focus across live plan updates.
    const update = items => {
        const focusIndex = buttons.indexOf(document.activeElement), scroll = el.scrollTop;
        const wasFooter = focusIndex >= 0 && focusIndex === buttons.length - 1;
        buttons.length = 0;
        el.replaceChildren();
        for (const it of items) {
            if ('sep' in it)
                el.appendChild(h('div', { class: 'sep' }));
            else if ('node' in it)
                el.appendChild(it.node);
            else if ('header' in it)
                el.appendChild(h('div', { class: 'mh' }, it.header));
            else {
                const b = h('button', { class: `mi ${it.danger ? 'danger' : ''}`, role: 'menuitem', disabled: it.disabled, onclick: () => {
                        close(picker);
                        it.onClick();
                    } }, it.icon ? icon(it.icon) : null, it.sub ? h('span', { class: 'stack' }, h('span', { class: it.mono ? 'mono-label' : '' }, it.label), h('small', null, it.sub)) : h('span', { class: it.mono ? 'mono-label' : '' }, it.label), it.desc ? h('span', { class: 'd' }, it.desc) : null, it.checked ? h('span', { class: 'check' }, icon('check')) : null);
                if (picker) b.tabIndex = -1;
                buttons.push(b);
                el.appendChild(b);
            }
        }
        sel = focusIndex < 0 ? -1 : wasFooter ? buttons.length-1 : Math.min(focusIndex, buttons.length-1);
        if (sel >= 0) { buttons[sel].classList.add('sel'); buttons[sel].focus({preventScroll:true}); }
        el.scrollTop = scroll;
    };
    update(items);
    document.body.appendChild(el);
    const r = anchor instanceof Element ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
    // 顶部 48px 是标题栏（Windows 的窗口按钮在右上角），菜单不压上去
    const topMin = 48;
    el.style.maxHeight = `${window.innerHeight - topMin - 8}px`;
    const mw = el.offsetWidth;
    const mh = el.offsetHeight;
    // 右侧放不下时与锚点右对齐（比如输入框右下角的模型按钮）
    const alignRight = opts.alignRight || r.left + mw > window.innerWidth - 8;
    let x = alignRight ? r.right - mw : r.left;
    let y = opts.above ? r.top - mh - 6 : r.bottom + 6;
    // 0.99.12：左侧图标栏的菜单从按钮右边弹出，不盖住图标栏
    if (opts.beside) {
        x = r.right + 8;
        y = Math.max(topMin, Math.min(r.top, window.innerHeight - mh - 8));
    }
    if (y + mh > window.innerHeight - 8)
        y = r.top - mh - 6;
    if (y < topMin)
        y = Math.min(topMin, window.innerHeight - mh - 8);
    el.style.left = `${Math.max(8, x)}px`;
    el.style.top = `${y}px`;
    // 动画从锚点方向展开
    const up = y < r.top;
    el.classList.toggle('up', up);
    el.style.transformOrigin = `${alignRight ? 'right' : 'left'} ${up ? 'bottom' : 'top'}`;
    const move = key => {
        const next = pickerStep(buttons, document.activeElement, key);
        if (!next) return;
        sel = buttons.indexOf(next);
        buttons.forEach(b => b.classList.toggle('sel', b === next));
        next.focus();
    };
    const key = (e) => {
        if (picker) {
            if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return;
            if (!['Escape', 'Tab', 'Home', 'End', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape') close(true);
            else if (e.key === 'Tab') {
                const target = pickerTabTarget(anchor, e.shiftKey);
                close(!target);
                target?.focus();
            } else move(e.key);
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
        }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
            buttons.forEach((b, i) => b.classList.toggle('sel', i === sel));
            buttons[sel]?.focus();
        }
    };
    const outside = (e) => {
        if (!el.contains(e.target) && !(picker && anchor.contains(e.target)))
            close();
    };
    let closed = false;
    const close = (restore = false) => {
        if (closed) return;
        closed = true;
        if (picker) {
            document.removeEventListener('focusin', outside, true);
            anchor.setAttribute('aria-expanded', 'false');
        }
        el.remove();
        document.removeEventListener('keydown', key, true);
        document.removeEventListener('mousedown', outside, true);
        if (openMenu?.el === el)
            openMenu = null;
        // Return before running the action so any newly opened dialog owns focus.
        if (picker && restore && anchor.isConnected && !anchor.disabled) anchor.focus();
    };
    if (picker) {
        document.addEventListener('mousedown', outside, true);
        document.addEventListener('focusin', outside, true);
    } else setTimeout(() => { if (!closed) document.addEventListener('mousedown', outside, true); });
    document.addEventListener('keydown', key, true);
    const menu = openMenu = { el, close, update };
    if (picker) move(opts.formPicker === 'last' ? 'End' : 'Home');
    return menu;
}
export function viewImage(src) {
    const v = h('div', { class: 'viewer', onclick: () => dismiss(v) }, h('img', { src, alt: '' }));
    document.body.appendChild(v);
    const key = (e) => {
        if (e.key === 'Escape') {
            dismiss(v);
            document.removeEventListener('keydown', key);
        }
    };
    document.addEventListener('keydown', key);
}
export async function copyText(text) {
    await navigator.clipboard.writeText(text);
    toast('已复制');
}
/** 自定义内容的对话框；返回关闭函数。Esc / 点遮罩关闭 */
export function openDialog(o) {
    let closed = false;
    const close = () => {
        if (closed || o.beforeClose?.() === false) return;
        closed = true;
        document.removeEventListener('keydown', key, true);
        dismiss(ov);
        o.onClose?.();
    };
    const key = (e) => {
        if (e.key !== 'Escape' && !(o.containKeys && e.key === 'Tab')) return;
        if (e.defaultPrevented || composing(e) || topDialogLayer() !== ov || document.querySelector('.menu')) return;
        if (e.key === 'Escape') {
            e.stopPropagation();
            close();
        } else if (o.containKeys && e.key === 'Tab') {
            const items = [...ov.querySelectorAll('button,input,select,textarea,a[href],summary,[tabindex]')]
                .filter(el => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length);
            const i = items.indexOf(document.activeElement);
            if (i < 0 || (e.shiftKey ? i === 0 : i === items.length - 1)) {
                e.preventDefault();
                (e.shiftKey ? items.at(-1) : items[0])?.focus();
            }
        }
    };
    const ov = overlay(close);
    const composing = dialogComposition(ov);
    if (o.containKeys) {
        // Preserve native text editing and stop workbench shortcuts (e.g.
        // Ctrl+N) from moving the session while this form owns the keyboard.
        ov.addEventListener('keydown', e => e.stopPropagation());
    }
    ov.appendChild(h('div', { class: `dialog ${o.wide ? 'wide' : ''}`, role: 'dialog', 'aria-modal': 'true' }, h('h3', null, o.title), o.message ? h('p', null, o.message) : null, o.body));
    document.body.appendChild(ov);
    document.addEventListener('keydown', key, true);
    return close;
}
