import { h, icon } from './dom.js';

let groupId = 0;

/**
 * Build the shared editor once. The composer owns the real controls, listeners,
 * drafts and popup anchors. A width change must never replace those nodes.
 * @param {import('./composer.js').Composer} editor
 * @returns {HTMLElement}
 */
export function createComposerLayout(editor) {
    const { ta, plusBtn, modeBtn, webBtn, compBtn, enhanceBtn, ringBtn, modelBtn, stopBtn, sendBtn } = editor;
    plusBtn.setAttribute('aria-label', '添加文件、引用或命令');
    webBtn.setAttribute('aria-label', '网页搜索与抓取');
    compBtn.setAttribute('aria-label', '电脑操作');
    for (const button of [plusBtn, modeBtn, ringBtn, modelBtn]) button.setAttribute('aria-haspopup', 'menu');

    // Only secondary actions collapse. Keep the menu anchors outside the
    // disclosure so a focus change cannot move the menu that was just opened.
    const id = 'composer-tools-' + ++groupId;
    const tools = h('div', { class: 'cm-tools', id, role: 'group', 'aria-label': '输入工具' },
        webBtn, compBtn, enhanceBtn);
    const more = h('button', {
        class: 'icon-btn cm-more', type: 'button', 'aria-controls': id, 'aria-expanded': 'false',
        title: '更多输入工具', 'aria-label': '更多输入工具',
    }, icon('more'));
    const group = h('div', { class: 'cm-access' }, more, tools);
    const expanded = () => more.getAttribute('aria-expanded') === 'true';
    /** @param {boolean} visible */
    const show = visible => more.setAttribute('aria-expanded', String(visible));
    more.addEventListener('click', () => show(!expanded()));
    group.addEventListener('focusout', e => {
        if (expanded() && (!(e.relatedTarget instanceof Node) || !group.contains(e.relatedTarget))) show(false);
    });
    group.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === 'Escape' && expanded()) {
            // Esc dismisses this disclosure first, without stopping the agent.
            e.preventDefault();
            e.stopPropagation();
            show(false);
            more.focus({ preventScroll: true });
        } else if (e.key === 'ArrowDown' && e.target === more) {
            e.preventDefault();
            show(true);
            const first = tools.querySelector('button:enabled:not([hidden])');
            if (first instanceof HTMLButtonElement) first.focus({ preventScroll: true });
        }
    });

    const bar = h('div', { class: 'cbar cm-bar', role: 'group', 'aria-label': '消息操作' },
        plusBtn, modeBtn, group,
        h('div', { class: 'cm-runtime', role: 'group', 'aria-label': '上下文与模型' }, ringBtn, modelBtn),
        stopBtn, sendBtn);
    // Draft conflict/recovery notices insert immediately before the textarea.
    const root = h('div', { class: 'composer compose-frame' }, editor.wfHintEl, editor.enhanceNote, editor.triageBarEl, editor.inputTriageEl,
        editor.attsEl, editor.attachmentStatus, ta, bar);

    // The same editor moves between home and chat, and wraps again when a
    // splitter moves. Ignore height notifications from autosize itself.
    let width = 0;
    const observer = new ResizeObserver(([entry]) => {
        const next = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
        if (!next || width === next) return;
        width = next;
        if (ta.value) {
            editor.autosizeMaxed = false;
            editor.scheduleAutosize();
        }
    });
    observer.observe(ta, { box: 'border-box' });
    return root;
}
