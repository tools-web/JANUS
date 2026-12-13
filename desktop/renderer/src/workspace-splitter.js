import { h } from './dom.js';

// Both panes share one gesture. Layout owns the effective bounds and persistence.
export function createWorkspaceSplitter({ side, pane, calculate, hooks }) {
    const left = side === 'sidebar';
    const direction = left ? 1 : -1;
    const label = left ? '会话侧栏' : '工作台';
    const min = left ? 180 : 300;
    const max = left ? 420 : 880;
    const preferred = left ? 232 : 400;
    const handle = h('div', {
        class: side + '-resizer no-drag', role: 'separator', tabIndex: 0,
        'aria-orientation': 'vertical', 'aria-controls': 'workspace-' + side,
        'aria-label': '调整' + label + '宽度', 'aria-valuemin': min,
        title: '拖动或按左右键调整' + label + '宽度，Shift 加速，Home / End 调至边界，双击或回车恢复默认',
    });
    let current = preferred, limit = max, drag = null, managed = false;
    function announce(width, maximum) {
        if (Number.isFinite(maximum)) limit = Math.max(min, Math.min(max, Math.floor(maximum)));
        if (Number.isFinite(width) && width > 0) current = Math.round(width);
        current = Math.max(min, Math.min(limit, current));
        handle.setAttribute('aria-valuemax', String(limit));
        handle.setAttribute('aria-valuenow', String(current));
        handle.setAttribute('aria-valuetext', current + ' 像素');
    }
    handle.setRange = (width, maximum) => {
        managed = true;
        announce(width, maximum);
    };
    announce(preferred, max);

    function measure(keyboard = false) {
        // Key repeats advance from the last target, even during a width transition.
        const bounds = keyboard && managed ? null : pane()?.getBoundingClientRect?.();
        const viewportWidth = globalThis.innerWidth || 1280;
        const edge = left ? (bounds?.left ?? 44) : (bounds?.right || viewportWidth - 40);
        const width = Math.round(bounds?.width || current);
        // A floating panel has different limits from a docked panel. A layout owner
        // knows the actual room between the rails. Standalone panes use their defaults.
        const constrain = value => managed ? Math.max(min, Math.min(limit, Math.round(value))) : calculate({
            clientX: edge + direction * value, viewportWidth, maxWidth: limit,
            ...(left ? { leftEdge: edge } : { rightEdge: edge }),
        });
        return { width, constrain };
    }
    function apply(width, reason) {
        if (!managed) announce(width, limit);
        hooks?.onResize?.(width, reason !== 'drag' && reason !== 'cancel', reason);
    }
    function samePointer(event) {
        return drag && (event.pointerId == null || event.pointerId === drag.id);
    }
    // Use deltas from the grab point, even when the handle is several pixels wide.
    function widthAt(x) {
        if (!Number.isFinite(x)) return drag.last;
        if (x === drag.x) return drag.width;
        return drag.constrain(drag.width + direction * (x - drag.x));
    }
    function move(event) {
        if (!samePointer(event)) return;
        const value = widthAt(event.clientX);
        if (value === drag.last) return;
        drag.last = value;
        drag.moved = true;
        apply(value, 'drag');
    }
    function finish(commit, x) {
        if (!drag) return;
        const { id, width, moved } = drag;
        const value = commit ? widthAt(x) : width;
        drag = null;
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', release, true);
        window.removeEventListener('pointercancel', abort, true);
        window.removeEventListener('keydown', escape, true);
        window.removeEventListener('blur', cancel);
        window.removeEventListener('pagehide', cancel);
        handle.classList.remove('dragging');
        try { handle.releasePointerCapture?.(id); } catch { /* already released */ }
        hooks?.onResizing?.(false);
        // A simple click must not replace a larger saved preference on a narrow window.
        if (value !== width) apply(value, 'commit');
        else if (moved || !commit) apply(width, 'cancel');
    }
    const cancel = () => finish(false);
    const abort = event => { if (samePointer(event)) cancel(); };
    const release = event => { if (samePointer(event)) finish(true, event.clientX); };
    const escape = event => {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
    };
    handle.cancelDrag = cancel;
    handle.addEventListener('lostpointercapture', abort);
    handle.addEventListener('pointerdown', event => {
        if (drag || event.button !== 0 || event.isPrimary === false || !Number.isFinite(event.clientX)) return;
        event.preventDefault();
        const sizing = measure();
        drag = { ...sizing, last: sizing.width, id: event.pointerId, x: event.clientX };
        try { handle.setPointerCapture?.(event.pointerId); } catch { /* use window events */ }
        handle.classList.add('dragging');
        hooks?.onResizing?.(true);
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', release, true);
        window.addEventListener('pointercancel', abort, true);
        window.addEventListener('keydown', escape, true);
        window.addEventListener('blur', cancel);
        window.addEventListener('pagehide', cancel);
    });
    const reset = () => { if (!drag) apply(preferred, 'reset'); };
    handle.addEventListener('dblclick', reset);
    handle.addEventListener('keydown', event => {
        if (drag || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
        const key = event.key;
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (key === 'Enter') return reset();
        const { width, constrain } = measure(true);
        const step = (event.shiftKey ? 32 : 8) * direction * (key === 'ArrowLeft' ? -1 : 1);
        const value = constrain(key === 'Home' ? min : key === 'End' ? limit : width + step);
        if (value !== width) apply(value, 'keyboard');
    });
    return handle;
}
