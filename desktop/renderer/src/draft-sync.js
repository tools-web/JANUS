// The editor owns desired text. Only a matching main-process receipt advances
// the saved revision. A stale or failed write must never replace the editor.
export function createDraftSync({ read, write, preserve, changed = () => {} }) {
    const earlyConflict = new Set(), uncertain = new Set();
    const disk = new Map(), pending = new Map(), failures = new Map();
    let conflictRevision = 0;
    let ready = false, loading = null, running = null, active = null, readError = '';
    const message = e => String(e?.message || e || '写入失败').slice(0, 220);
    const saved = key => disk.get(key)?.text ?? '';
    const text = key => pending.get(key) ?? saved(key);
    // A textarea exposes CRLF and lone CR as LF even if nobody edited it.
    // Preserve the disk bytes on autosave, switching, or an undo back to that
    // visible text. A genuine edit uses the editor's LF representation.
    function stageEditor(key, value) {
        const raw = saved(key);
        if (raw !== value && raw.includes('\r') && raw.replace(/\r\n?/g, '\n') === value)
            value = raw;
        stage(key, value);
    }
    function stage(key, value) {
        if (typeof value !== 'string') throw new TypeError('草稿必须是文字');
        if (text(key) === value) return;
        // A removal queued during a write must survive until that write returns.
        if (ready && active !== key && !uncertain.has(key) && saved(key) === value) {
            pending.delete(key);
            earlyConflict.delete(key);
            failures.delete(key);
        } else {
            pending.set(key, value);
            if (preserve || !earlyConflict.has(key)) failures.delete(key);
        }
        changed();
    }
    function load() {
        if (ready) return Promise.resolve(true);
        if (loading) return loading;
        loading = Promise.resolve().then(read).then(records => {
            for (const [key, entry] of Object.entries(records)) disk.set(key, entry);
            for (const [key, local] of pending) {
                if (local === saved(key)) pending.delete(key);
                else if (disk.has(key)) {
                    earlyConflict.add(key);
                    if (!preserve) failures.set(key, '读取前已编辑，磁盘上另有草稿。请先另存本次内容，再重新打开。');
                }
            }
            ready = true;
            readError = '';
            return true;
        }).catch(e => {
            readError = '读取失败，已暂停写入：' + message(e);
            return false;
        }).finally(() => { loading = null; changed(); });
        return loading;
    }
    function flush(retry = false) {
        if (retry && ready) {
            for (const key of failures.keys()) if (preserve || !earlyConflict.has(key)) failures.delete(key);
        }
        if (running) return running;
        if (!ready) return Promise.resolve(false);
        running = Promise.resolve().then(async () => {
            for (;;) {
                // Deletions can free a quota slot. An error in one session must
                // not block saving other drafts, or cause an endless retry loop.
                const keys = [...pending.keys()].filter(k => !failures.has(k));
                const key = keys.find(k => pending.get(k) === '') ?? keys[0];
                if (key === undefined) break;
                const value = pending.get(key), expected = disk.get(key)?.revision ?? null;
                active = key;
                try {
                    // The user typed while the initial read was still pending. Never
                    // treat the just-read revision as permission to replace that text.
                    if (earlyConflict.has(key)) {
                        let reason = '读取前已编辑，磁盘原稿未覆盖。';
                        if (value) {
                            try {
                                if (!await preserve(key, value)) throw new Error('缺少回执');
                                reason += '已保留本机冲突副本，可查看或另存。';
                            } catch { reason += '冲突副本保存失败，请立即另存。'; }
                        } else reason += '清空未生效，请重新打开核对。';
                        conflictRevision++;
                        if (pending.get(key) === value) failures.set(key, reason);
                        continue;
                    }
                    const result = await write([{ key, text: value, expected }]);
                    const entry = Object.hasOwn(result, key) ? result[key] : undefined;
                    if (value ? entry?.text !== value || !entry.revision : entry !== undefined)
                        throw new Error('未收到完整保存回执');
                    if (entry) disk.set(key, entry);
                    else disk.delete(key);
                    if (pending.get(key) === value) pending.delete(key);
                    else {
                        const latest = pending.get(key);
                        pending.delete(key);
                        pending.set(key, latest);
                    }
                    uncertain.delete(key);
                    failures.delete(key);
                } catch (e) {
                    // The server may have committed even if its receipt was lost.
                    uncertain.add(key);
                    conflictRevision++;
                    // A failure for A says nothing about B typed while A was in flight.
                    // Blocking B here would leave the newest edit unsaved until manual retry.
                    if (pending.get(key) === value) failures.set(key, message(e));
                } finally {
                    active = null;
                    changed();
                }
            }
        }).finally(() => { running = null; changed(); }).then(() => pending.size === 0);
        return running;
    }
    function status(key) {
        const failed = readError ? (pending.has(key) ? key : pending.keys().next().value)
            : failures.has(key) ? key : failures.keys().next().value;
        return {
            ready, conflictRevision, dirty: pending.size > 0, count: pending.size,
            key: failed ?? key, other: failed !== undefined && failed !== key,
            error: readError || failures.get(failed) || '',
            legacy: !!disk.get(key)?.legacyLimit,
            saved: ready && !pending.has(key) && !!saved(key),
            unsavedKeys: [...pending.keys()],
        };
    }
    return { load, stage, stageEditor, flush, text, status };
}
