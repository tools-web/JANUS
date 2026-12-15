// The same session list is docked on desktop and temporarily disclosed in
// small windows. No second search model, selection or stored width is needed.
export function bindSessionDrawer({ layout, rail, sidebar, main, panel, preferOpen, setVisible }) {
    const document = layout.ownerDocument;
    const media = document.defaultView.matchMedia('(max-width: 740px)');
    const trigger = rail.btns.get('sessions');
    const backdrop = document.createElement('div');
    backdrop.className = 'sessions-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    layout.append(backdrop);
    trigger.setAttribute('aria-controls', sidebar.el.id);
    sidebar.el.setAttribute('aria-label', '会话列表');
    let open = false, restore = null;

    function sync(visible) {
        trigger.setAttribute('aria-expanded', String(visible));
        const next = media.matches && visible;
        if (open === next) return;
        open = next;
        layout.classList.toggle('sessions-open', open);
        if (open) {
            restore = document.activeElement;
            const input = sidebar.searchInput;
            const focus = input?.getClientRects().length ? input : sidebar.el.querySelector('.side-top button');
            focus?.focus({ preventScroll: true });
        } else {
            const origin = restore;
            restore = null;
            if (media.matches && (sidebar.el.contains(document.activeElement) || document.activeElement === document.body)) {
                const target = origin?.isConnected && origin.getClientRects().length ? origin : trigger;
                target.focus({ preventScroll: true });
            }
        }
    }
    function dismiss() {
        if (open) setVisible(false);
    }
    function resize() {
        const wasInside = sidebar.el.contains(document.activeElement);
        layout.classList.toggle('narrow-shell', media.matches);
        setVisible(!media.matches && preferOpen());
        if (wasInside && layout.classList.contains('no-sidebar')) trigger.focus({ preventScroll: true });
    }
    layout.classList.toggle('narrow-shell', media.matches);
    media.addEventListener('change', resize);
    backdrop.addEventListener('click', dismiss);
    // A non-modal disclosure. Let keyboard users reach the rail and main
    // content normally, then put the list away without stealing that focus.
    layout.addEventListener('focusin', e => {
        if (!open || trigger.contains(e.target)) return;
        if ([rail.el, main, panel.el, panel.railEl].some(el => el.contains(e.target))) dismiss();
    });
    rail.el.addEventListener('click', e => { if (!trigger.contains(e.target)) dismiss(); }, true);
    function handleKey(e) {
        if (!open || document.querySelector('.menu,.overlay:not(.leaving),.settings-ov')) return false;
        if (e.isComposing || e.keyCode === 229 || sidebar.composing) return true;
        if (e.key === 'Escape' && !e.defaultPrevented) {
            e.preventDefault();
            if (!e.repeat) dismiss();
            return true;
        }
        if (e.key === 'F7' || e.key === 'F8' || (e.ctrlKey || e.metaKey) && ['k','n',','].includes(e.key.toLowerCase())) dismiss();
        return false;
    }
    return { get compact() { return media.matches; }, get open() { return open; }, sync, dismiss, handleKey };
}
