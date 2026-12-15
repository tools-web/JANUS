import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarkStore, canMark, markTurn, locateTurn, markedRows, hasMark, MARK_LIMIT,
    MARK_SESSIONS, MARK_KEY, replyQuestions, verifyMarkedTurns } from '../desktop/renderer/src/turn-marks.js';

const item = n => ({ kind: 'user', id: 'u' + n, text: 'chapter ' + n, ts: 1717000000000 + n, files: [], images: [] });
const ignored = [{ ...item(4), parentId: 'sub' }, { ...item(5), step: { index: 0 } },
    { kind: 'assistant', id: 'a1', ts: 1, text: 'assistant reply' }];
function fixture(raw = null) {
    const local = {
        getItem(key) { assert.equal(key, MARK_KEY); return raw; },
        setItem(key, value) { assert.equal(key, MARK_KEY); raw = value; },
        removeItem(key) { assert.equal(key, MARK_KEY); raw = null; },
    };
    return { local, open: () => createMarkStore(local), raw: () => raw };
}
async function make(n) {
    const input = item(n);
    return markTurn('S', [input], input);
}

test('real user messages are identified again after replay, including a changed renderer ID and ordinal', async () => {
    const first = item(1), second = { ...item(2), steer: true };
    assert.equal(canMark(second), true);
    for (const other of [...ignored, { ...item(3), ts: 0 }, { ...item(3), id: '' }]) assert.equal(canMark(other), false);
    const mark = await markTurn('A', [first, ...ignored, second], second);
    assert.equal(mark.turn, 2);
    const shifted = { ...second, id: 'history8' };
    const match = await locateTurn(mark, 'A', [item(10), ...ignored, first, shifted]);
    assert.equal(match.item, shifted);
    assert.equal(match.turn, 3);
    assert.equal(await locateTurn(mark, 'B', [first, shifted]), null);
    assert.equal(await locateTurn(mark, 'A', [first]), null);
    assert.equal(await locateTurn(mark, 'A', [first, { ...shifted, text: 'rewritten' }]), null);
    assert.equal(await locateTurn(mark, 'A', [first, { ...shifted, ts: first.ts }]), null);
    assert.equal(await locateTurn(mark, 'A', [second, shifted]), null);
    await assert.rejects(markTurn('A', [second, shifted], second), /唯一定位/);
    await assert.rejects(markTurn('A', [second], shifted), /唯一定位/);
});

test('the index stores neither message text nor attachment content and no renderer IDs', async () => {
    const source = { ...item(2), id: 'render-current', text: 'private-note',
        files: ['private-folder/file.txt'], images: [{ data: 'private-image' }] };
    const mark = await markTurn('user-01', [source], source);
    const f = fixture();
    f.open().add({ ...mark, text: source.text, files: source.files, images: source.images });
    assert.deepEqual(f.open().read(), [mark]);
    assert.deepEqual(Object.keys(f.open().read()[0]).sort(), ['digest', 'saved', 'sid', 'ts', 'turn']);
    assert.doesNotMatch(f.raw(), /private|render-current|file\.txt/);
    assert.equal(await locateTurn(mark, mark.sid, [{ ...source, files: ['other'] }]), null);
    assert.equal(await locateTurn(mark, mark.sid, [{ ...source, images: [] }]), null);
});

test('answer actions map to the nearest real user turn, ignoring child agents and respecting workflow boundaries', () => {
    const [a,b,c,d,e,f,g,h] = Array.from({ length: 8 }, (_, i) => ({ kind: 'assistant', id: 'r' + i }));
    d.parentId = 'sub';
    const first = item(1), second = item(2);
    const replies = replyQuestions([a, first, b, { kind: 'tool' }, ignored[0], c, d, second, e,
        ignored[1], f, first, { kind: 'workflow' }, g, second, { kind: 'compacted' }, h]);
    assert.equal(replies.get(b), first);
    assert.equal(replies.get(c), first);
    assert.equal(replies.get(e), second);
    for (const other of [a,d,f,g,h]) assert.equal(replies.has(other), false);
});

test('highlight only unambiguous, unchanged questions in this session across verification batches', async () => {
    const items = Array.from({ length: 10 }, (_, i) => item(i + 1));
    const marks = await Promise.all(items.map(i => markTurn('S', items, i)));
    marks[2].sid = 'T';
    items[4].text = 'changed';
    items.push(item(7), item(7));
    const result = await verifyMarkedTurns(marks, 'S', items);
    assert.deepEqual(result.map(r => r.item.id), ['u1','u2','u4','u6','u8','u9','u10']);
    const checking = verifyMarkedTurns(marks, 'S', items);
    items[0].text = 'changed before hashing completed';
    assert.ok(!(await checking).some(r => r.item === items[0]));
    const protecting = markTurn('S', items, items[1]);
    items[1].files.push('new.txt');
    await assert.rejects(protecting, /唯一定位/);
});

test('stale removals never erase a replacement, and deleting a session only forgets its own marks', async () => {
    const f = fixture();
    const first = f.open(), second = f.open();
    const a = await make(1), b = await make(2), c = { ...a, sid: 'T' };
    first.add(a);
    second.add(b);
    assert.deepEqual(first.add(c), [c, b, a]);
    assert.throws(() => second.add(a), /已变化/);
    assert.deepEqual(second.remove(a), [c, b]);
    const replacement = { ...a, saved: a.saved + 1 };
    first.add(replacement);
    assert.throws(() => second.remove(a), /已变化/);
    assert.throws(() => second.replace(a, replacement), /已变化/);
    assert.throws(() => second.replace(replacement, b), /已变化/);
    assert.equal(hasMark(first.read(), replacement), true);
    assert.deepEqual(second.replace(replacement, a), [a, c, b]);
    assert.deepEqual(first.forget('S'), [c]);
    assert.deepEqual(first.forget('S'), [c]);
    assert.deepEqual(second.remove(c), []);
    assert.equal(f.raw(), null);
});

test('missing, archived and managed sessions remain removable without being opened', async () => {
    const a = await make(1);
    const rows = ['A', 'B', 'C', 'D'].map((sid, i) => ({ ...a, sid, turn: i + 1 }));
    const sessions = [
        { id: 'A', title: 'Planning notes', cwd: 'C:\\Work\\Atlas' },
        { id: 'B', title: 'Old notes', cwd: 'C:\\Team\\Atlas', archivedAt: 123 },
        { id: 'C', title: 'Notes', cwd: 'ssh://Test/docs', activity: { managed: true } },
    ];
    assert.deepEqual(markedRows(rows, sessions).map(m => m.reason), ['', '已归档', '从侧栏打开', '会话不可用']);
    assert.equal(markedRows(rows, sessions, 'c:/work/atlas/', 'notes 第1轮').length, 1);
    assert.equal(markedRows(rows, sessions, '', 'Atlas').length, 2);
    assert.equal(markedRows(rows, sessions, 'ssh://test/docs').length, 0);
    assert.equal(markedRows(rows, sessions, 'ssh://Test/docs', '第 3 轮').length, 1);
    assert.equal(markedRows(rows, sessions, '', 'chapter').length, 0);
});

test('malformed storage, full storage and write failures preserve the previous index', async () => {
    const a = await make(1);
    for (const raw of ['{bad', 'false', '{}', '[null]', JSON.stringify([a, a]),
        ...[{ sid: '../other' }, { digest: 'not-a-digest' }, { ts: 0 }, { turn: -2 }].map(extra => JSON.stringify([{ ...a, ...extra }]))]) {
        const f = fixture(raw);
        assert.throws(() => f.open().add(a), /格式异常/);
        assert.equal(f.raw(), raw);
    }
    const f = fixture();
    f.open().add(a);
    const snapshot = f.raw();
    f.local.setItem = () => { throw new Error('storage full'); };
    const b = await make(2);
    assert.throws(() => f.open().add(b), /storage full/);
    assert.equal(f.raw(), snapshot);
    for (const [n, many] of [[MARK_LIMIT, false], [MARK_SESSIONS, true]]) {
        const raw = JSON.stringify(Array.from({ length: n }, (_, i) => ({ ...a, sid: many ? 'sid' + i : 'same', ts: i + 1 })));
        const full = fixture(raw);
        assert.throws(() => full.open().add(a), /最多保留/);
        assert.equal(full.raw(), raw);
    }
});
