import { randomUUID } from 'node:crypto';

// A renderer cannot await disk I/O inside beforeunload. Defer the first close
// long enough to flush, then let the usual synchronous dirty check decide.
// A reply (or a timeout) is *never* a claim that the draft is saved.
export function createDraftCloseGate(window, waitMs = 1800) {
    let pending = null, passOnce = false;
    let input = null;
    function cancel() {
        if (pending) clearTimeout(pending.timer);
        pending = null;
        passOnce = false;
        input = null;
    }
    function resume(id, summary) {
        if (!pending || pending.id !== id) return false;
        input = summary;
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
            input = null;
            const id = randomUUID();
            pending = { id, timer: setTimeout(() => resume(id), waitMs) };
            try { window.webContents.send('solo:event', { type: 'draft-flush-before-close', id }); }
            catch { resume(id); }
        }
        return true;
    }
    function warning() {
        const info = input;
        input = null;
        const notes = [];
        if (info?.workflowEdit === true) notes.push('工作流编辑器中有未保存的修改，退出会丢失这些内容。');
        if (info?.saving === true) notes.push('消息正在暂存，请等到保存成功。');
        else if (info?.flushing === true) notes.push('消息还在提交，请先确认发送结果。');
        if (Number.isSafeInteger(info?.queued) && info.queued > 0)
            notes.push('还有 ' + info.queued + ' 条排队消息，退出会丢失。按 F7 查找会话，可在队列中暂存纯文本。');
        if (info?.attachments === true) notes.push('输入框中的附件只保留在当前窗口。');
        if (info?.dirty === true) notes.push('仍有未保存的草稿，请查看保存状态或另存为文本。');
        return notes.join('\n') || '请返回检查草稿、附件和消息队列。已暂存成功的文本会保留。';
    }
    return { defer, resume, warning };
}
