import test from 'node:test';
import assert from 'node:assert/strict';
import { once, EventEmitter } from 'node:events';
import { pendingInputs } from '../desktop/renderer/src/held-messages.js';
import { createDraftCloseGate } from '../desktop/main/draft-close.js';

function snapshot(partial) {
    return pendingInputs({ views: new Map(), detached: new Map(), drafts: new Map(), editor: {}, ...partial });
}
function windowFixture(timeout) {
    const win = new EventEmitter();
    win.webContents = {
        send: (name, value) => win.emit(name, value),
        isDestroyed: () => false, isCrashed: () => false,
    };
    win.isDestroyed = () => false;
    win.close = () => win.emit('closing');
    const gate = createDraftCloseGate(win, timeout);
    const deferred = () => {
        let stops = 0;
        const status = gate.defer({ preventDefault: () => stops++ });
        assert.equal(stops, status ? 1 : 0);
        return status;
    };
    return { win, gate, deferred };
}

test('unsent items in background views and detached queues are counted once without content', () => {
    const shared = [{ text: 'private' }, { atts: ['private-file'] }];
    const views = new Map([['private-session', { queue: shared }], ['empty', {queue: []}]]);
    const detached = new Map([['private-session', shared], ['next', [{ text: 'private-text' }]]]);
    const state = snapshot({ views, detached });
    assert.deepEqual(state, { queued: 3, attachments: false, saving: false, flushing: false, dirty: false });
    assert.doesNotMatch(JSON.stringify(state), /private/);
    assert.equal(snapshot({}), null);
    assert.equal(snapshot({ views: new Map([['restored', { queue: [], held: 2 }]]) }), null);
});
test('unfinished writes and editor attachments retain an independent veto', () => {
    for (const reason of ['saving','flushing','dirty']) assert.equal(snapshot({[reason]:true})[reason], true);
    for (const editor of [{ atts: ['file'] },{ pendingAttachments: () => 1 }])
        assert.equal(snapshot({ editor }).attachments, true);
    assert.equal(snapshot({ drafts: new Map([['background',{ atts: ['file'] }]]) }).attachments, true);
    assert.equal(snapshot({ drafts: new Map([['ordinary',{ text: 'saved' }]]) }), null);
});
test('close gate uses a single matching receipt and shows only counts and reasons', async () => {
    const { win, gate, deferred } = windowFixture();
    const events = [];
    win.on('solo:event', e => events.push(e));
    assert(deferred()); assert(deferred());
    assert.equal(events.length, 1);
    const { id } = events[0];
    assert.equal(gate.resume('stale', {queued:8}), false);
    const resumed = once(win, 'closing');
    assert(gate.resume(id, { queued: 3, saving: true, dirty: true, attachments: true, text: 'private' }));
    assert.equal(gate.resume(id, { queued:8 }), false);
    await resumed;
    assert.equal(deferred(), false);
    const note = gate.warning();
    assert.match(note,/3 条排队/); assert.match(note,/正在暂存/);
    assert.match(note,/附件/); assert.match(note,/草稿/);
    assert.doesNotMatch(note,/private|8 条/);
    assert.doesNotMatch(gate.warning(),/3 条排队/);
    win.emit('closed');
});
test('timed out receipts cannot change a later prompt and closing cancels pending callbacks', async () => {
    const { win, gate, deferred } = windowFixture(20);
    const event = once(win, 'solo:event'), resumed = once(win, 'closing');
    assert(deferred());
    const [{id}] = await event;
    await resumed;
    assert.equal(deferred(), false);
    assert.equal(gate.resume(id, {queued:5}), false);
    assert.doesNotMatch(gate.warning(),/5 条/);
    const next = once(win, 'solo:event');
    assert(deferred());
    const [active] = await next;
    win.emit('closed');
    assert.equal(gate.resume(active.id, { queued: 9 }), false);
});
