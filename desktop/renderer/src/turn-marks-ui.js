import { iconBtn } from './dom.js';
import { call } from './api.js';
import { confirmDialog, errorToast, toast } from './ui.js';
import { canMark, createMarkStore, hasMark, locateTurn, MARK_KEY, markedRows, markTurn,
    replyQuestions, verifyMarkedTurns } from './turn-marks.js';

/** Keep the index independent of the transcript. No message content is
 * requested while rendering the inbox or sorting the session list. */
export function createTurnMarks({ view, sessions, refresh, update, open, jump }) {
    const store = createMarkStore({
        getItem: key => localStorage.getItem(key),
        setItem: (key, value) => localStorage.setItem(key, value),
        removeItem: key => localStorage.removeItem(key),
    });
    let marks = [], snapshotError = '', revision = 0;
    const saving = new Set(), indexes = new WeakMap();
    let verified = new WeakMap();
    let paintRevision = 0;
    function reload() {
        try { marks = store.read(); snapshotError = ''; }
        catch { snapshotError = '回看标记暂时无法读取，原记录已保留。'; }
    }
    reload();
    window.addEventListener('storage', event => {
        if (event.key && event.key !== MARK_KEY) return;
        revision++;
        reload();
        update();
        void refresh().catch(errorToast);
    });
    const get = (sid, ts) => marks.find(m => m.sid === sid && m.ts === ts);
    function paint(button, saved) {
        const title = button.classList.contains('reply-mark')
            ? (saved ? '移除本轮提问的回看标记' : '标记本轮提问，按 F7 回看')
            : (saved ? '移除回看标记' : '标记这轮对话，按 F7 回看');
        button.setAttribute('aria-pressed', String(saved));
        button.setAttribute('aria-label', title);
        button.title = title;
    }
    function commit(next) {
        marks = next;
        snapshotError = '';
        revision++;
        update();
    }
    async function toggle(sid, item, button, source) {
        const v = view();
        if (!v || v.sid !== sid || !button.isConnected || saving.has(item)) return;
        if (source !== item && replyQuestions(v.items).get(source) !== item)
            throw new Error('对话已变化，请从原提问处标记。');
        const old = get(sid, item.ts);
        const before = revision;
        const active = () => button.isConnected && view() === v && v.items.includes(item) && revision === before;
        saving.add(item);
        try {
            const mark = await markTurn(sid, v.items, item);
            if (!active()) return;
            if (old?.digest === mark.digest) {
                commit(store.remove(old));
                toast('已移除回看标记');
                return;
            }
            if (old) {
                const ok = await confirmDialog({ title: '替换已失效的回看标记？',
                    message: '这个时间点的原提问已变化。替换后标记将指向当前提问。', ok: '替换', defaultCancel: true });
                if (!ok || !active()) return;
                if (!await locateTurn(mark, sid, v.items) || !active()) return;
            }
            const next = old ? store.replace(old, mark) : store.add(mark);
            verified.set(item, mark.digest);
            commit(next);
            toast('已标记第 ' + mark.turn + ' 轮，按 F7 在「回看」中打开');
        } finally { saving.delete(item); }
    }
    function button(source) {
        const v = view();
        if (!v?.sid || source.parentId) return null;
        const { sid, items } = v;
        const reply = source.kind === 'assistant';
        let item = source;
        if (reply) {
            let index = indexes.get(items);
            if (!index || index.length !== items.length || index.last !== items.at(-1)) {
                index = { length: items.length, last: items.at(-1), questions: replyQuestions(items) };
                indexes.set(items, index);
            }
            item = index.questions.get(source);
        }
        if (!item || !canMark(item)) return null;
        const b = iconBtn('bookmark', '回看', () => void toggle(sid, item, b, source).catch(errorToast),
            reply ? 'sm reply-mark' : 'sm turn-mark');
        b.dataset.turnTs = String(item.ts);
        const mark = get(sid, item.ts);
        paint(b, !!mark && verified.get(item) === mark.digest);
        return b;
    }
    function paintVisible(root, nav) {
        const v = view(), version = ++paintRevision;
        if (!v) return;
        const local = marks.filter(m => m.sid === v.sid);
        const paintMatched = matched => {
            for (const b of root.querySelectorAll('.turn-mark, .reply-mark')) paint(b, matched.has(Number(b.dataset.turnTs)));
            for (const t of nav.turns) nav.btns.get(t.id)?.classList.toggle('is-marked', matched.has(t.ts));
        };
        if (!local.length) return paintMatched(new Set());
        // Only highlight verified content. A restored session can reuse the
        // timestamp of a now-edited turn. Ignore late work after navigation.
        void verifyMarkedTurns(local, v.sid, v.items).then(matches => {
            if (version !== paintRevision || v !== view()) return;
            verified = new WeakMap(matches.map(m => [m.item, m.digest]));
            paintMatched(new Set(matches.map(m => m.item.ts)));
        }).catch(() => {
            if (version === paintRevision && v === view()) {
                verified = new WeakMap();
                paintMatched(new Set());
            }
        });
    }
    async function visit(mark) {
        const before = revision;
        if (!hasMark(store.read(), mark)) throw new Error('这条回看标记已变化，请重新打开。');
        await open(mark.sid);
        const v = view();
        if (!v || v.sid !== mark.sid || revision !== before) return;
        const match = await locateTurn(mark, v.sid, v.items);
        if (view() !== v || revision !== before || !hasMark(store.read(), mark)) return;
        if (!match || !v.items.includes(match.item)) {
            toast('找不到原提问，可能已编辑或回滚。留在当前会话，可从 F7 移除失效标记。', 'info', 5500);
            return;
        }
        jump(match.item.id);
        toast('回看第 ' + match.turn + ' 轮', 'info', 2300, 'turnjump');
    }
    return {
        button, paintVisible, visit,
        count: sid => marks.filter(m => m.sid === sid).length,
        stamp: sid => marks.filter(m => m.sid === sid).map(m => [m.ts, m.saved, m.digest].join('/')).join(','),
        sessions: () => [...new Set(marks.map(m => m.sid))],
        async preview(mark) {
            if (!hasMark(store.read(), mark)) return null;
            const result = await call('session.markPreview', mark);
            return hasMark(store.read(), mark) ? result : null;
        },
        list: (project, query) => markedRows(marks, sessions(), project, query),
        error: () => snapshotError,
        remove(mark) { commit(store.remove(mark)); },
        forget(sid) {
            try { commit(store.forget(sid)); }
            catch { toast('会话已删除，回看标记尚未清理。可从 F7 手动移除。', 'error'); }
        },
    };
}
