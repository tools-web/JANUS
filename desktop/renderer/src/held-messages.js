// The only way out of the shelf is a user action in the original session.
// Keeping this controller independent of the send hooks also makes it safe to
// refresh counts from Home before a session has been opened.
// Only counts and flags are sent on close. Include messages in background
// views and those kept during a reconnect, without double-counting a queue.
export function pendingInputs({ views, detached, drafts, editor, saving, flushing, dirty }) {
    const queues = new Set(detached.values());
    for (const view of views.values()) if (view?.queue) queues.add(view.queue);
    let queued = 0;
    for (const queue of queues) queued += queue.length;
    const attachments = !!(editor.atts?.length || editor.pendingAttachments?.() ||
        [...drafts.values()].some(draft => draft?.atts?.length));
    if (!queued && !attachments && !saving && !flushing && !dirty) return null;
    return { queued, attachments, saving: !!saving, flushing: !!flushing, dirty: !!dirty };
}

export function createHeldMessages({ call, current, confirm, notify, changed, flushing, paused }) {
    let records = new Map(), generation = 0;
    const saving = new Set();
    function accept(summary) {
        generation++;
        if (summary.count) records.set(summary.sid, summary);
        else records.delete(summary.sid);
        changed();
    }
    function check(sid, revision) {
        if (current()?.sid !== sid) throw new Error('会话已切换，请回到原会话。');
        if (records.get(sid)?.error) throw new Error('此会话的暂存文件异常，请先检查本机文件。');
        if ((records.get(sid)?.revision ?? '') !== revision) throw new Error('暂存内容已变化，请重新打开。');
    }
    async function refresh() {
        const requested = ++generation;
        const list = await call('drafts.held.list');
        if (generation !== requested) return;
        records = new Map(list.map(row => [row.sid, row]));
        changed();
    }
    async function save(v) {
        if (!v || current()?.queue !== v.queue || saving.has(v.sid)) return;
        const { sid, queue } = v;
        if (flushing.has(sid)) return notify('正在提交队列，请稍后再试');
        const items = queue.filter(item => !item.atts?.length && typeof item.text === 'string' && item.text.trim());
        if (!items.length) return notify('暂存只支持纯文本。带附件的消息会留在当前窗口。');
        const texts = items.map(item => item.text);
        const snapshot = queue.slice();
        const revision = records.get(sid)?.revision ?? '';
        check(sid, revision);
        saving.add(sid);
        flushing.add(sid);
        try {
            changed();
            const remainder = queue.length - items.length;
            const ok = await confirm({
                title: '暂存 ' + items.length + ' 条消息？',
                message: '将纯文本从待发队列移到本机，使用系统账户加密。重开后可按 F7 找回，需手动填入输入框。'
                    + (remainder ? '其余 ' + remainder + ' 条留在当前窗口，队列会暂停。' : ''),
                ok: '移到暂存区', defaultCancel: true,
            });
            if (!ok) return;
            check(sid, revision);
            if (current()?.queue !== queue || queue.length !== snapshot.length || queue.some((item, i) => item !== snapshot[i])
                || items.some((item, i) => item.text !== texts[i] || item.atts?.length))
                throw new Error('待发队列已变化，请重新核对。');
            paused.add(sid);
            const summary = await call('drafts.held.save', sid, revision, texts);
            // Never remove a new message that was appended during a slow write,
            // even if its text is the same. A background view may still own this queue.
            for (const [i, item] of items.entries()) {
                const index = queue.indexOf(item);
                if (index >= 0 && !item.atts?.length && item.text === texts[i]) queue.splice(index, 1);
            }
            accept(summary);
            notify('已在原会话暂存 ' + items.length + ' 条，可按 F7 找回');
        } finally {
            saving.delete(sid);
            flushing.delete(sid);
            changed();
        }
    }
    return {
        save, refresh,
        summary: sid => records.get(sid),
        counts: () => new Map([...records].map(([sid, row]) => [sid, row.count || 0])),
        saving: sid => saving.has(sid),
        pending: () => saving.size > 0,
        forget(sid) { accept({ sid, count: 0 }); },
        async read(sid, revision) {
            check(sid, revision);
            const items = await call('drafts.held.read', sid, revision);
            check(sid, revision);
            return items;
        },
        async discard(sid, revision, id) {
            check(sid, revision);
            const summary = await call('drafts.held.discard', sid, revision, id);
            accept(summary);
        },
    };
}
