import test from 'node:test';
import assert from 'node:assert/strict';
import { extractUserTurns, resolveActiveTurnId, TurnNavigator } from '../desktop/renderer/src/turn-navigator.js';

function makeFakeDom() {
    class FakeNode {
        constructor(tag) {
            this.tagName = String(tag).toUpperCase();
            this.children = [];
            this.parentNode = null;
            this.attrs = {};
            this.dataset = {};
            this.style = {};
            this.listeners = new Map();
            this.hidden = false;
            this.isConnected = true;
            this._className = '';
            this._classes = new Set();
            this.textContent = '';
            this.scrollHeight = 0;
            this.clientHeight = 0;
        }
        get className() { return this._className; }
        set className(v) {
            this._className = String(v ?? '');
            this._classes = new Set(this._className.split(/\s+/).filter(Boolean));
        }
        classList = {
            toggle: (c, force) => {
                const on = force === undefined ? !this._classes.has(c) : Boolean(force);
                if (on) this._classes.add(c);
                else this._classes.delete(c);
                this._className = [...this._classes].join(' ');
                return on;
            },
            contains: c => this._classes.has(c),
        };
        setAttribute(k, v) {
            this.attrs[k] = String(v);
            if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v);
        }
        getAttribute(k) { return this.attrs[k]; }
        removeAttribute(k) { delete this.attrs[k]; }
        addEventListener(t, fn) {
            if (!this.listeners.has(t)) this.listeners.set(t, []);
            this.listeners.get(t).push(fn);
        }
        dispatch(t, ev = {}) {
            for (const fn of this.listeners.get(t) ?? []) fn(ev);
        }
        appendChild(c) {
            c.parentNode = this;
            this.children.push(c);
            return c;
        }
        replaceChildren(...nodes) {
            this.children = [];
            for (const n of nodes) {
                if (n && typeof n === 'object') this.appendChild(n);
            }
        }
        getBoundingClientRect() {
            return { top: 0, height: 200, left: 0, width: 24 };
        }
    }
    const prevDoc = globalThis.document;
    const prevNode = globalThis.Node;
    globalThis.Node = FakeNode;
    globalThis.document = {
        createElement: tag => new FakeNode(tag),
        createTextNode: text => Object.assign(new FakeNode('#text'), { textContent: String(text) }),
    };
    return () => {
        globalThis.document = prevDoc;
        globalThis.Node = prevNode;
    };
}

test('extractUserTurns keeps real user turns, filters workflow steps and subagents, and formats previews', () => {
    const items = [
        { id: 'u1', kind: 'user', text: '# 第一道题\nFogLamp 网关题', ts: 1700000000000, files: ['雾灯.zip'] },
        { id: 'a1', kind: 'assistant', text: '正在分析…' },
        { id: 's1', kind: 'user', step: { index: 0, total: 3, title: '侦察' }, text: '步骤提示' },
        { id: 'u2', kind: 'user', text: '', files: ['chall.elf', 'libc.so.6'] },
        { id: 'u3', kind: 'user', text: '有了flag直接给我，不要做其他任何事了', steer: true },
        { id: 'sub1', kind: 'user', parentId: 't1', text: '子任务消息' },
    ];
    const turns = extractUserTurns(items);
    assert.equal(turns.length, 3);
    assert.equal(turns[0].id, 'u1');
    assert.equal(turns[0].index, 1);
    assert.match(turns[0].preview, /第一道题 · FogLamp 网关题/);
    assert.equal(turns[0].attCount, 1);
    assert.equal(turns[1].id, 'u2');
    assert.equal(turns[1].preview, '[附件] chall.elf 等 2 个文件');
    assert.equal(turns[2].id, 'u3');
    assert.equal(turns[2].steer, true);
});

test('resolveActiveTurnId tracks top, middle, and bottom scroll positions accurately', () => {
    const turns = [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }];
    const pos = new Map([['u1', 20], ['u2', 640], ['u3', 1420]]);
    assert.equal(resolveActiveTurnId(turns, pos, { scrollTop: 0, clientHeight: 600, scrollHeight: 2200 }), 'u1');
    assert.equal(resolveActiveTurnId(turns, pos, { scrollTop: 550, clientHeight: 600, scrollHeight: 2200 }), 'u2');
    assert.equal(resolveActiveTurnId(turns, pos, { scrollTop: 1590, clientHeight: 600, scrollHeight: 2200 }), 'u3');
});

test('TurnNavigator renders one tick per turn, jumps on click, previews on hover, and hides on home', () => {
    const restore = makeFakeDom();
    try {
        const jumped = [];
        const nav = new TurnNavigator({
            onJump: id => jumped.push(id),
            getScroller: () => ({ scrollTop: 0, clientHeight: 600, scrollHeight: 2000, getBoundingClientRect: () => ({ top: 0 }) }),
            getTurnElement: () => null,
        });
        const view = {
            sid: 'ses-1',
            items: [
                { id: 'u1', kind: 'user', text: '先看第一题', ts: 1700000000000 },
                { id: 'a1', kind: 'assistant', text: '收到' },
                { id: 'u2', kind: 'user', text: '再看第二题', ts: 1700000060000 },
            ],
        };
        nav.update(view, true);
        assert.equal(nav.el.hidden, false);
        assert.equal(nav.railEl.children.length, 2);

        const firstTick = nav.railEl.children[0];
        firstTick.dispatch('pointerenter');
        assert.equal(nav.tipEl.hidden, false);
        assert.equal(nav.tipTextEl.textContent, '先看第一题');

        firstTick.dispatch('click');
        assert.deepEqual(jumped, ['u1']);
        assert.equal(firstTick.classList.contains('on'), true);
        assert.equal(firstTick.getAttribute('aria-current'), 'location');

        nav.update(view, false);
        assert.equal(nav.el.hidden, true);
    }
    finally {
        restore();
    }
});
