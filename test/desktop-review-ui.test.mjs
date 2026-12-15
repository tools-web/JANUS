import test from 'node:test';
import assert from 'node:assert/strict';

// Only the DOM operations used to construct simple buttons. Browser layout,
// focus and keyboard navigation are checked in the packaged desktop app.
class Element {
    constructor(tag) {
        this.tagName = tag;
        this.attributes = new Map();
        this.children = [];
        this.listeners = {};
    }
    getAttribute(key) { return this.attributes.get(key); }
    setAttribute(key, value) { this.attributes.set(key, String(value)); }
    addEventListener(event, listener) { this.listeners[event] = listener; }
    appendChild(child) { this.children.push(child); }
    click() { if (!this.disabled) this.listeners.click?.({ currentTarget: this }); }
}
async function render(t) {
    const doc = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
        createTextNode: text => Object.assign(new Element('text'), { textContent: text }) };
    for (const [key, value] of Object.entries({ document: doc, Node: Element })) {
        const before = Object.getOwnPropertyDescriptor(globalThis, key);
        t.after(() => { if (before) Object.defineProperty(globalThis, key, before); else delete globalThis[key]; });
        globalThis[key] = value;
    }
    return { Rail: (await import('../desktop/renderer/src/rail.js')).Rail,
        picker: (await import('../desktop/renderer/src/workflow-launch.js')).createCheckpointPicker };
}

test('the rail presents one labeled F7 entry after sessions, with a bounded badge and full accessible count', async t => {
    const { Rail } = await render(t);
    let opens = 0;
    const rail = new Rail({ inbox() { opens++; } });
    const buttons = rail.el.children.filter(e => e.getAttribute('data-rail'));
    assert.deepEqual(buttons.map(b => b.getAttribute('data-rail')),
        ['new', 'sessions', 'inbox', 'projects', 'workflows', 'tasks', 'ext', 'usage', 'theme', 'settings', 'me']);
    assert.ok(buttons.every(b => b.getAttribute('aria-label')));
    const inbox = buttons[2];
    rail.setInbox(112);
    assert.match(inbox.getAttribute('aria-label'), /F7.*112/);
    assert.equal(rail.inboxCount.textContent, '99+');
    inbox.click();
    assert.equal(opens, 1);
    rail.setInbox(0);
    assert.equal(rail.inboxCount.hidden, true);
    assert.ok(!new Rail({}).btns.has('inbox'));
});

test('picker changes only the pending run, retains compatible stops, and omits controls for managed workflows', async t => {
    const { picker } = await render(t);
    const steps = ['agent', 'approval', 'command'].map((kind, i) => ({ id: 's' + i, title: 'step ' + i, kind }));
    const wf = { id: 'draft', steps, scope: 'user' };
    const copy = structuredClone(wf);
    const first = picker(wf);
    assert.equal(first.options().pauseBefore, undefined);
    assert.match(first.buttons[1].getAttribute('aria-label'), /第 2 步/);
    first.buttons[1].click();
    assert.equal(first.buttons[1].getAttribute('aria-pressed'), 'true');
    assert.deepEqual(first.options().pauseBefore, [1]);
    first.controls[0].click();
    assert.deepEqual(first.options().pauseBefore, [1, 2]);
    first.controls[1].click();
    assert.deepEqual(first.options().pauseBefore, [2]);
    const old = { id: wf.id, steps, pauseBefore: [2, 1, 1, -1, 100] };
    assert.deepEqual(picker(wf, old).options().pauseBefore, [1, 2]);
    assert.equal(picker(wf, { ...old, steps: [...steps].reverse() }).options().pauseBefore, undefined);
    first.controls[2].click();
    assert.equal(first.options().pauseBefore, undefined);
    assert.deepEqual(wf, copy);
    assert.deepEqual(picker({ ...wf, fcsScenario: 'external' }).controls, []);
});

test('the route preview is a non-submit control and project changes discard only imported stops', async t => {
    const { picker } = await render(t);
    const steps = ['agent', 'approval', 'agent'].map((kind, i) => ({ id: 's' + i, title: 'step ' + i, kind }));
    const wf = { id: 'writing', steps, scope: 'user' };
    const selection = picker(wf);
    assert.equal(selection.routePreview.getAttribute('type'), 'button');
    assert.equal(selection.routePreview.getAttribute('aria-haspopup'), 'dialog');
    assert.ok(selection.controls.includes(selection.routePreview));
    selection.buttons[0].click();
    selection.merge([0, 1, 2, 8, -1, 1]);
    assert.deepEqual(selection.selected(), [0, 1, 2]);
    // A manual change now owns this flag, even after toggling twice.
    selection.buttons[2].click();
    selection.buttons[2].click();
    assert.equal(selection.switchProject(), 1);
    assert.deepEqual(selection.options().pauseBefore, [0, 2]);
    selection.merge([1]);
    selection.controls[0].click();
    assert.equal(selection.switchProject(), 0);
    assert.deepEqual(selection.selected(), [1, 2]);
    assert.equal(picker({ ...wf, steps: [steps[0]] }).routePreview, null);
    assert.equal(picker({ ...wf, id: 'race' }).routePreview, undefined);
});
