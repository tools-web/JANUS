// Recovery records carry navigation only. Draft bytes belong to the revisioned
// draft store, never to a second, possibly truncated preferences snapshot.
const validSid = sid => sid === null || (typeof sid === 'string' && sid.length > 0 && sid.length <= 1024);
const fresh = (record, now) => record && validSid(record.sid) && Number.isSafeInteger(record.at)
    && record.at <= now && now - record.at <= 10 * 60_000;

export function restartLocation(sid, version, now = Date.now()) {
    return {sid: validSid(sid) ? sid : null, at: now, reason:'restart', version};
}

// Keep the original record on disk on *any* migration failure. preserveConflict
// is idempotent, including a retry after a successful copy but failed prefs write.
export async function consumeRecovery({saved, crash, files, clear, now = Date.now()}) {
    const r = fresh(crash, now) ? crash : fresh(saved, now) ? saved : null;
    const target = r ? {sid:r.sid, at:r.at, reason:r.reason === 'crash' ? 'crash' : 'restart',
        version:typeof r.version === 'string' ? r.version : null, manual:r.manual === true} : null;
    let legacy = null;
    if (saved) {
        try {
            if (typeof saved.draft === 'string' && saved.draft) {
                if (!validSid(saved.sid)) throw new Error('invalid draft owner');
                const key = saved.sid ?? 'home';
                const records = await files.read();
                if (!Object.hasOwn(records,key) || records[key].text !== saved.draft) {
                    if (!await files.preserveConflict(key,saved.draft)) throw new Error('missing receipt');
                    legacy = 'copy';
                }
            }
            await clear(saved);
        } catch {
            legacy = 'failed';
        }
    }
    return {target,legacy};
}

