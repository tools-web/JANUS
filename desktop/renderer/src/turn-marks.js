// @ts-check
import { projectKey } from './inbox-model.js';

/**
 * Renderer IDs change on replay. Keep a locator and an exact-match check,
 * never the text, attachment names, session titles or project paths.
 * @typedef {{kind:string, id?:string, ts?:number, step?:unknown, parentId?:string, text?:string,
 *   files?:unknown[], images?:unknown[]}} Item
 * @typedef {{sid:string, ts:number, turn:number, digest:string, saved:number}} Mark
 * @typedef {{id:string, title?:string, cwd?:string, workflow?:string, archivedAt?:number,
 *   activity?:{managed?:boolean}}} Session
 * @typedef {Pick<Storage,'getItem'|'setItem'|'removeItem'>} Store
 */
export const MARK_KEY = 'janus.turnMarks.v1';
export const MARK_LIMIT = 128, MARK_SESSIONS = 64;
const damaged = () => new Error('回看标记格式异常，已保留原记录。');
const changed = () => new Error('标记已变化，请刷新后再试。');
/** @param {unknown} n */
const natural = n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
/** @param {string} id */
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(id);
/** @param {Item} item */
export const isUserTurn = item => item?.kind === 'user' && !item.step && !item.parentId && !!item.id;
/** @param {Item} item */
export const canMark = item => isUserTurn(item) && natural(item.ts);

/** Associate an answer with the nearest genuine question in the same chat.
 * Do not carry a question through workflow steps or compaction boundaries.
 * @param {Item[]} items */
export function replyQuestions(items) {
    /** @type {WeakMap<Item,Item>} */
    const replies = new WeakMap();
    let question = null;
    for (const item of items) {
        if (item.parentId) continue;
        if (item.kind === 'user') question = canMark(item) ? item : null;
        else if (item.kind === 'workflow' || item.kind === 'compacted') question = null;
        else if (item.kind === 'assistant' && question) replies.set(item, question);
    }
    return replies;
}

/** @param {string} sid @param {Item} item @param {number} ts @param {number} turn */
async function fingerprint(sid, item, ts, turn) {
    const text = item.text, files = JSON.stringify(item.files ?? []), images = item.images?.length ?? 0;
    const bytes = new TextEncoder().encode(JSON.stringify([sid, ts, text ?? '', item.files ?? [], images]));
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    if (item.ts !== ts || text !== item.text || files !== JSON.stringify(item.files ?? []) ||
        images !== (item.images?.length ?? 0) || !isUserTurn(item)) return null;
    const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    return { item, digest, turn };
}

/** @param {string} sid @param {Item[]} items @param {number} ts */
async function anchor(sid, items, ts) {
    if (!validId(sid) || !natural(ts)) return null;
    let current = 0, turn = 0, item = null;
    for (const candidate of items) {
        if (!isUserTurn(candidate)) continue;
        current++;
        if (candidate.ts !== ts) continue;
        if (item) return null;
        item = candidate;
        turn = current;
    }
    return item ? fingerprint(sid, item, ts, turn) : null;
}

/** One pass over the transcript. Hash only marked questions, with bounded
 * concurrency even if all 128 marks point into a single long conversation.
 * @param {Mark[]} marks @param {string} sid @param {Item[]} items */
export async function verifyMarkedTurns(marks, sid, items) {
    const hashes = new Map(marks.filter(m => m.sid === sid).map(m => [m.ts, m.digest]));
    /** @type {Map<number,Item|null>} */
    const candidates = new Map();
    for (const item of items) {
        if (!isUserTurn(item) || !item.ts || !hashes.has(item.ts)) continue;
        candidates.set(item.ts, candidates.has(item.ts) ? null : item);
    }
    const pairs = [...candidates];
    const matches = [];
    for (let i = 0; i < pairs.length; i += 4) {
        const batch = await Promise.all(pairs.slice(i, i + 4).map(([ts, item]) =>
            item && fingerprint(sid, item, ts, 0)));
        for (const match of batch) {
            if (match?.item.ts && hashes.get(match.item.ts) === match.digest)
                matches.push({ item: match.item, digest: match.digest });
        }
    }
    return matches;
}

/** @param {string} sid @param {Item[]} items @param {Item} item @returns {Promise<Mark>} */
export async function markTurn(sid, items, item) {
    const result = await anchor(sid, items, item.ts ?? 0);
    if (!result || result.item !== item) throw new Error('无法唯一定位这条提问，请重新打开会话。');
    return { sid, ts: item.ts ?? 0, turn: result.turn, digest: result.digest, saved: Date.now() };
}

/** A missing, ambiguous or edited turn never falls back to the old ordinal.
 * @param {Mark} mark @param {string} sid @param {Item[]} items */
export async function locateTurn(mark, sid, items) {
    if (mark.sid !== sid) return null;
    const result = await anchor(sid, items, mark.ts);
    return result?.digest === mark.digest ? result : null;
}

/** @param {unknown} input @returns {Mark[]} */
function validate(input) {
    if (!Array.isArray(input) || input.length > MARK_LIMIT) throw damaged();
    const keys = new Set(), sessions = new Set();
    const marks = Array.from(input, m => {
        if (!validId(m?.sid) || !natural(m.ts) || !natural(m.turn) || !natural(m.saved) ||
            typeof m.digest !== 'string' || !/^[a-f0-9]{64}$/.test(m.digest)) throw damaged();
        const key = m.sid + '/' + m.ts;
        if (keys.has(key)) throw damaged();
        keys.add(key);
        sessions.add(m.sid);
        const { sid, ts, turn, saved, digest } = m;
        return { sid, ts, turn, saved, digest };
    });
    if (sessions.size > MARK_SESSIONS) throw damaged();
    return marks;
}

/** @param {Mark[]} marks @param {Mark} other */
export function hasMark(marks, other) {
    return marks.some(m => m.sid === other.sid && m.ts === other.ts &&
        m.digest === other.digest && m.saved === other.saved);
}

/** Read again before each mutation. Only update the view after a successful write.
 * @param {Store} storage */
export function createMarkStore(storage) {
    function read() {
        const raw = storage.getItem(MARK_KEY);
        if (raw === null) return [];
        try { return validate(JSON.parse(raw)); }
        catch { throw damaged(); }
    }
    /** @param {Mark[]} marks */
    function write(marks) {
        const next = validate(marks);
        if (next.length) storage.setItem(MARK_KEY, JSON.stringify(next));
        else storage.removeItem(MARK_KEY);
        return next;
    }
    return {
        read,
        /** @param {Mark} mark */
        add(mark) {
            const current = read();
            if (current.some(m => m.sid === mark.sid && m.ts === mark.ts)) throw changed();
            if (current.length >= MARK_LIMIT || new Set([...current.map(m => m.sid), mark.sid]).size > MARK_SESSIONS)
                throw new Error('回看最多保留 128 个标记、64 个会话。请在 F7 的「回看」中移除部分标记。');
            return write([mark, ...current]);
        },
        /** @param {Mark} mark */
        remove(mark) {
            const current = read();
            if (!hasMark(current, mark)) throw changed();
            return write(current.filter(m => m.sid !== mark.sid || m.ts !== mark.ts));
        },
        /** @param {Mark} old @param {Mark} replacement */
        replace(old, replacement) {
            const current = read();
            if (old.sid !== replacement.sid || old.ts !== replacement.ts || !hasMark(current, old)) throw changed();
            return write([replacement, ...current.filter(m => m.sid !== old.sid || m.ts !== old.ts)]);
        },
        /** @param {string} sid */
        forget(sid) {
            const current = read();
            return current.some(m => m.sid === sid) ? write(current.filter(m => m.sid !== sid)) : current;
        },
    };
}

/** Reading this list does not open a session or read messages.
 * @param {Mark[]} marks @param {Session[]} sessions @param {string} [project] @param {string} [query] */
export function markedRows(marks, sessions, project = '', query = '') {
    const sessionsById = new Map(sessions.map(s => [s.id, s]));
    const scope = projectKey(project);
    const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return marks.flatMap(mark => {
        const session = sessionsById.get(mark.sid);
        const cwd = session?.cwd || '';
        if (scope && scope !== projectKey(cwd)) return [];
        const title = session?.title || (session ? '新会话' : '找不到原会话');
        const reason = !session ? '会话不可用' : session.archivedAt ? '已归档' :
            session.activity?.managed ? '从侧栏打开' : '';
        const label = '第 ' + mark.turn + ' 轮';
        const text = [title, cwd, session?.workflow, label, label.replaceAll(' ', ''), reason].join(' ').toLowerCase();
        if (!words.every(w => text.includes(w))) return [];
        return [{ mark, title, cwd, reason, label, key: mark.sid + '/' + mark.ts }];
    });
}
