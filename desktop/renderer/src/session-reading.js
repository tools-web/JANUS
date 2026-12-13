// Reading positions are local to this renderer. Keep IDs and geometry only,
// never transcript text or detached conversation nodes in the session cache.
const blocks = 'p,li,pre,blockquote,table,h1,h2,h3,h4,.bubble';
const visible = element => element?.isConnected && element.getClientRects().length;

function locate(scroller, transcript) {
    const bounds = scroller.getBoundingClientRect();
    const top = bounds.top;
    const fallback = { top: scroller.scrollTop };
    if (!bounds.width || !bounds.height || !transcript.el.isConnected) return fallback;

    // Hit test near the first readable line. Avoid a geometry read per message.
    const x = bounds.left + bounds.width / 2;
    for (const inset of [16, 48, 100, 164]) {
        if (inset >= bounds.height) break;
        const target = document.elementsFromPoint(x, top + inset)
            .find(el => el !== transcript.el && transcript.el.contains(el));
        if (!target) continue;
        const parents = new Set();
        for (let node = target; node && node !== transcript.el; node = node.parentElement) parents.add(node);
        let id, item;
        for (const [key, node] of transcript.els) {
            if (parents.has(node)) { id = key; item = node; break; }
        }
        if (!item) {
            const group = transcript.groupList.find(g => parents.has(g.el));
            if (!group) continue;
            id = group.ids[0];
            item = group.el;
        }
        const block = target.closest(blocks);
        const index = block && item.contains(block) ? Array.prototype.indexOf.call(item.querySelectorAll(blocks), block) : -1;
        const element = index >= 0 ? block : item;
        return { ...fallback, id, index, tag: element.tagName, offset: element.getBoundingClientRect().top - top,
            itemOffset: item.getBoundingClientRect().top - top, group: item === transcript.groups.get(id)?.el };
    }
    return fallback;
}

export function sessionReading({ scroller, transcript, following, setFollowing, goLatest, sync }) {
    const positions = new Map();
    let rendered = null, held = null, resting = null, width = 0, timer = 0, frame = 0;

    function release() {
        held = null;
        clearTimeout(timer);
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
    }
    function detach() {
        release();
        resting = null;
        if (!rendered) return;
        positions.delete(rendered);
        if (!following() && scroller.scrollHeight > scroller.clientHeight) {
            const position = locate(scroller, transcript);
            position.last = transcript.itemList.at(-1)?.id;
            positions.set(rendered, position);
            if (positions.size > 20) positions.delete(positions.keys().next().value);
        }
        rendered = null;
    }
    function restore(position) {
        const group = transcript.groups.get(position.id)?.el;
        let item = position.group ? group : transcript.els.get(position.id);
        if (!visible(item)) item = group;
        if (!visible(item)) {
            scroller.scrollTop = position.top;
            return;
        }
        const block = position.index >= 0 && item.querySelectorAll(blocks)[position.index];
        const match = block && block.tagName === position.tag && visible(block);
        const target = match ? block : item;
        const delta = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
            - (match ? position.offset : position.itemOffset);
        if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
    }
    function settle() {
        if (!held || !rendered || following()) return;
        restore(held);
        sync();
    }
    // Track an anchor only across an explicit reflow. A real gesture immediately
    // releases it, including a wheel event before the next animation frame.
    function hold(position) {
        if (!rendered || following()) return;
        held ??= position || locate(scroller, transcript);
        resting = held;
        clearTimeout(timer);
        timer = setTimeout(release, 350);
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; settle(); });
    }
    function mount(id) {
        rendered = id;
        const position = positions.get(id);
        if (!position) {
            goLatest();
            return;
        }
        positions.delete(id);
        if (position.id && !transcript.els.has(position.id)) transcript.loadOlderUntil(position.id);
        setFollowing(false);
        restore(position);
        if (scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1) {
            goLatest();
            return;
        }
        sync(position.last !== transcript.itemList.at(-1)?.id);
        hold(position);
    }

    // Native window resizing reports its new width after layout. Capture a
    // resting anchor once at scroll end, never while the wheel is moving.
    scroller.addEventListener('scrollend', () => {
        resting = rendered && !following() ? held || locate(scroller, transcript) : null;
    });
    const observer = new ResizeObserver(([entry]) => {
        const next = entry.contentRect.width;
        if (width && next !== width && resting && !following()) hold(resting);
        width = next;
        settle();
    });
    observer.observe(scroller);
    function interrupt() {
        release();
        resting = null;
    }
    for (const event of ['pointerdown', 'wheel', 'touchstart', 'keydown'])
        scroller.addEventListener(event, interrupt, { passive: true, capture: true });
    return { detach, mount, hold, release: interrupt };
}
