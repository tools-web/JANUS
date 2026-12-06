// Legacy synchronous store used by older clients. Desktop persistence now uses draft-sync + draft-files.
export const DRAFT_KEY = 'solo.drafts.v1';
export const MAX_DRAFTS = 40;
export const MAX_AGE = 30 * 24 * 3600_000;
export const MAX_LEN = 50_000; // Historical boundary, not a truncation rule.
function storage() {
    try {
        return globalThis.localStorage ?? null;
    }
    catch {
        return null;
    }
}
export function loadDrafts(store = storage()) {
    try {
        const o = JSON.parse(store?.getItem(DRAFT_KEY) || '{}');
        return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
    }
    catch {
        return {};
    }
}
/** 某条会话存着的草稿文字（没有就是空字符串） */
export function draftText(key, store = storage()) {
    const d = loadDrafts(store)[key];
    return typeof d?.text === 'string' ? d.text : '';
}
/**
 * 合并写入：updates 是 { 会话: 文字 }，文字为空字符串就删掉那一条。
 * 只有内容真的变了才更新时间；返回写进去的对象（存不进去时返回 null，不抛错）。
 */
export function saveDrafts(updates, { store = storage(), now = Date.now() } = {}) {
    if (!store)
        return null;
    const all = loadDrafts(store);
    for (const [key, raw] of Object.entries(updates)) {
        const text = typeof raw === 'string' ? raw : '';
        if (!text)
            delete all[key];
        else if (all[key]?.text !== text)
            all[key] = { text, at: now };
    }
    const kept = Object.entries(all)
        .filter(([, d]) => typeof d?.text === 'string' && now - (Number(d.at) || 0) <= MAX_AGE)
        .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
        .slice(0, MAX_DRAFTS);
    const out = Object.fromEntries(kept);
    try {
        store.setItem(DRAFT_KEY, JSON.stringify(out));
        return out;
    }
    catch {
        return null;
    }
}
