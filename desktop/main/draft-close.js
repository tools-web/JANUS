import { randomUUID } from 'node:crypto';

// A renderer cannot await disk I/O inside beforeunload. Defer the first close
// long enough to flush, then let the usual synchronous dirty check decide.
// A reply (or a timeout) is *never* a claim that the draft is saved.
export function createDraftCloseGate(window, waitMs = 1800) {
    let pending = null, passOnce = false;
    function cancel() {
        if (pending) clearTimeout(pending.timer);
        pending = null;
        passOnce = false;
    }
    function resume(id) {
        if (!pending || pending.id !== id) return false;
        clearTimeout(pending.timer);
        pending = null;
        // Leave the current IPC handler before asking Electron to close again.
        passOnce = true;
        setImmediate(() => {
            if (passOnce && !window.isDestroyed()) window.close();
        });
        return true;
    }
    window.once('closed', cancel);
    function defer(event) {
        if (passOnce) {
            passOnce = false;
            return false;
        }
        if (window.webContents.isDestroyed() || window.webContents.isCrashed()) return false;
        event.preventDefault();
        if (!pending) {
            const id = randomUUID();
            pending = { id, timer: setTimeout(() => resume(id), waitMs) };
            try { window.webContents.send('solo:event', { type: 'draft-flush-before-close', id }); }
            catch { resume(id); }
        }
        return true;
    }
    return { defer, resume };
}
