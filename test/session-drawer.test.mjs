import test from 'node:test';
import assert from 'node:assert/strict';
import { bindSessionDrawer } from '../desktop/renderer/src/session-drawer.js';

function harness(preferOpen = true) {
    const classes = new Set();
    const target = () => {
        const handlers = {};
        return {
            addEventListener(name, fn) { handlers[name] = fn; },
            fire(name, item) { handlers[name]({ target: item }); },
            contains(node) { return node === this || node?.parent === this; },
            setAttribute(key, value) { this[key] = value; },
            getClientRects() { return this.hidden ? [] : [{}]; },
            focus() { doc.activeElement = this; },
            isConnected: true,
        };
    };
    const media = { ...target(), matches: false };
    const doc = { body: target(), createElement: target, querySelector() { return this.modal; },
        defaultView: { matchMedia(query) { assert.equal(query, '(max-width: 740px)'); return media; } } };
    const layout = { ...target(), ownerDocument: doc, append(el) { this.backdrop = el; }, classList: {
        toggle(key, yes) { if (yes) classes.add(key); else classes.delete(key); },
        contains(key) { return classes.has(key); },
    } };
    const trigger = target(), editor = target(), search = target(), main = target();
    editor.parent = main;
    const sidebar = { el: { ...target(), id: 'session-list' }, searchInput: search };
    search.parent = sidebar.el;
    const rail = { el: target(), btns: new Map([['sessions', trigger]]) };
    const panel = { el: target(), railEl: target() };
    const setVisible = show => { layout.classList.toggle('no-sidebar', !show); drawer.sync(show); };
    const drawer = bindSessionDrawer({ layout, rail, sidebar, main, panel, preferOpen: () => preferOpen, setVisible });
    const compact = on => { media.matches = on; media.fire('change'); };
    editor.focus();
    return { layout, doc, trigger, editor, search, drawer, compact, setVisible, panel, sidebar };
}

test('resize keeps the desktop preference, closes an open drawer and preserves focus when possible', () => {
    for (const visible of [true, false]) {
        const { layout, doc, trigger, editor, search, drawer, compact, setVisible } = harness(visible);
        compact(true);
        assert.equal(trigger['aria-controls'], 'session-list');
        assert.equal(trigger['aria-expanded'], 'false');
        setVisible(true);
        assert.equal(doc.activeElement, search);
        assert.equal(drawer.open, true);
        layout.backdrop.fire('click');
        assert.equal(doc.activeElement, editor);
        setVisible(true);
        compact(false);
        assert.equal(drawer.open, false);
        assert.equal(trigger['aria-expanded'], String(visible));
        assert.equal(doc.activeElement, visible ? search : trigger);
    }
});

test('Escape respects composition, other dialogs and repeated keys before returning to the opener', () => {
    const { doc, drawer, compact, setVisible, editor, sidebar, trigger } = harness();
    const key = { key: 'Escape', preventDefault() { this.prevented = true; } };
    compact(true);
    setVisible(true);
    for (const props of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }]) {
        drawer.handleKey({ ...key, ...props });
        assert.ok(drawer.open);
    }
    sidebar.composing = true;
    drawer.handleKey(key);
    sidebar.composing = false;
    doc.modal = true;
    assert.equal(drawer.handleKey(key), false);
    assert.ok(drawer.open);
    doc.modal = false;
    editor.isConnected = false;
    assert.equal(drawer.handleKey(key), true);
    assert.ok(key.prevented);
    assert.equal(doc.activeElement, trigger);
    assert.equal(drawer.open, false);
});

test('moving keyboard focus to another pane closes the list without stealing focus', () => {
    const { layout, doc, panel, drawer, compact, setVisible } = harness();
    compact(true);
    setVisible(true);
    panel.el.focus();
    layout.fire('focusin', panel.el);
    assert.equal(drawer.open, false);
    assert.equal(doc.activeElement, panel.el);
    setVisible(true);
    assert.equal(drawer.handleKey({ key: 'F7' }), false);
    assert.equal(drawer.open, false);
});
