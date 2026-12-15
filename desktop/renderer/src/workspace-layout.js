// Saved widths describe the user's preferred desktop. Project them into the current
// window without writing temporary clamps back to preferences.
const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(value)));
const sizes = {
    sidebar: { min: 180, max: 420, initial: 232 },
    panel: { min: 300, max: 880, initial: 400 },
};

export function fitWorkspace({ width, rails, sidebarOpen, panelOpen, sidebar, panel }) {
    const available = Math.max(0, Math.floor(width - rails));
    const main = 460;
    const sideMin = sidebarOpen ? sizes.sidebar.min : 0;
    // Preserve the positioning mode while closing so a floating pane cannot
    // briefly rejoin the flex row and push the conversation sideways.
    const floating = available < sideMin + main + sizes.panel.min;
    const docked = panelOpen && !floating;
    const sidebarMax = clamp(available - main - (docked ? sizes.panel.min : 0), sizes.sidebar.min, sizes.sidebar.max);
    const sideWidth = clamp(sidebar, sizes.sidebar.min, sidebarMax);
    const panelMax = clamp(floating ? available - 48 : available - main - (sidebarOpen ? sideWidth : 0),
        sizes.panel.min, sizes.panel.max);
    return { sidebar: sideWidth, sidebarMax, panel: clamp(panel, sizes.panel.min, panelMax), panelMax, floating };
}

export function workspaceLayout({ layout, rail, sidebar, panel, prefs, persist, holdReading }) {
    const preferred = {};
    for (const [key, size] of Object.entries(sizes)) {
        const width = prefs[key + 'Width'];
        preferred[key] = Number.isFinite(width) ? clamp(width, size.min, size.max) : size.initial;
    }
    let preview = null, frame = 0, last = null;
    function measure() {
        return fitWorkspace({
            width: layout.clientWidth, rails: rail.el.offsetWidth + panel.railEl.offsetWidth,
            sidebarOpen: !layout.classList.contains('no-sidebar') && !layout.classList.contains('reading-mode') && !layout.classList.contains('narrow-shell'),
            panelOpen: panel.isOpen,
            ...preferred, ...preview,
        });
    }
    function apply() {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        if (preview) holdReading();
        const next = measure();
        if (last?.floating !== next.floating)
            layout.classList.toggle('panel-floating', next.floating);
        for (const [key, pane] of [['sidebar', sidebar], ['panel', panel]]) {
            if (last?.[key] !== next[key])
                layout.style.setProperty('--' + key + '-w', next[key] + 'px');
            if (last?.[key] !== next[key] || last?.[key + 'Max'] !== next[key + 'Max'])
                pane.resizer.setRange(next[key], next[key + 'Max']);
        }
        last = next;
        return next;
    }
    function resize(key, width, save, reason) {
        if (reason === 'cancel') {
            preview = null;
            apply();
            return;
        }
        if (!Number.isFinite(width)) return;
        preview = { [key]: width };
        if (!save) {
            if (!frame) frame = requestAnimationFrame(apply);
            return;
        }
        const actual = apply()[key];
        preview = null;
        // Reset restores the design width even if this window is temporarily too narrow.
        const value = reason === 'reset' ? sizes[key].initial : actual;
        if (preferred[key] === value) return;
        preferred[key] = value;
        persist({ [key + 'Width']: value });
    }

    const observer = new ResizeObserver(() => apply());
    for (const element of [layout, rail.el, panel.railEl]) observer.observe(element);
    apply();
    return { resize, apply };
}
