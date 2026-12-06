// 只有明确聚焦当前审批卡片时，单按 Y / N 才能回答。
export const SHOW_GRACE_MS = 700;
export const TYPING_GAP_MS = 600;
/** 记最近一次“打字”（可见字符键、没按修饰键）的时间 */
export function createTypingTracker(now = () => Date.now()) {
    let last = 0;
    return {
        /** 每个 keydown 先调用：返回这次按键之前是否刚在打字，然后记下这次 */
        note(e) {
            const t = now();
            const typingBefore = t - last < TYPING_GAP_MS;
            if (e && !e.ctrlKey && !e.metaKey && !e.altKey && typeof e.key === 'string' && e.key.length === 1)
                last = t;
            return typingBefore;
        },
    };
}
/** 这次按键能不能当成回答卡片：不是刚冒出来的卡片、也不是打字途中 */
export function permKeyAllowed(perm, { typingBefore, now = Date.now() } = {}) {
    if (typingBefore)
        return false;
    const shown = Number(perm?.shownAt) || 0;
    return now - shown >= SHOW_GRACE_MS;
}

export function focusedPermAnswer(e, { card, active, sid, pid }) {
    if (!card || !card.isConnected || card !== active || card !== e.target || card.isContentEditable
        || sid == null || pid == null || card.dataset.sid !== String(sid) || card.dataset.pid !== String(pid)
        || e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229
        || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
    return e.key === 'y' || e.key === 'Y' ? 'yes' : e.key === 'n' || e.key === 'N' ? 'no' : null;
}
