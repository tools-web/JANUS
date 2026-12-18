import test from 'node:test';
import assert from 'node:assert/strict';
import { activeComputer, computerAction, computerFeedback } from '../desktop/renderer/src/computer-status.js';
import { Transcript } from '../desktop/renderer/src/transcript.js';

const tool = {
    id: 'step', kind: 'tool', name: 'Computer', status: 'running',
    label: 'synthetic-window-title', input: { action: 'type_element', text: 'synthetic-input' },
    output: 'synthetic-screen', images: ['synthetic-screenshot'],
};

test('Computer takeover follows a live desktop step in this turn, including a nested step', () => {
    const parent = { ...tool, id: 'task', name: 'Task' };
    const child = { ...tool, parentId: parent.id };
    const view = { state: { running: true }, items: [{ kind: 'user' }, parent, child, { ...tool, name: 'Read' }] };
    assert.equal(activeComputer(view), child);
    assert.equal(activeComputer({ ...view, state: { workflow: { active: true } } }), child);
    assert.equal(activeComputer({ ...view, items: [tool, { kind: 'user', step: true }] }), tool);
    for (const change of [
        { items: [tool, { kind: 'user' }] }, { items: [{ ...tool, status: 'done' }] },
        { state: { running: false } }, { connecting: true }, { offline: true }, { items: [] },
    ]) assert.equal(activeComputer({ ...view, ...change }), null);
    assert.equal(activeComputer(null), null);
});

test('Computer transcript accepts only known phases, actions and receipts', () => {
    assert.equal(computerAction(tool), '在控件中输入');
    assert.equal(computerAction({ input: { action: '__proto__' } }), '电脑操作');
    const phases = ['正在确认目标窗口', '正在核对点击区域', '正在执行单步操作', '正在等待界面反馈', '用户已接管']
        .map(phase => 'Freefall · ' + phase);
    const progress = ['synthetic-input', ...phases, 'Freefall · synthetic-screen'].join('\r\n');
    assert.equal(computerFeedback({ ...tool, progress }), phases.join('\n'));
    for (const text of ['未检测到变化', '窗口已切换', '界面已变化', '需要重新观察', '已确认目标窗口', '已核对步骤']) {
        const display = 'Freefall · ' + text;
        assert.equal(computerFeedback({ ...tool, status: 'done', display, progress }), display);
    }
    for (const display of ['已打开 synthetic-path', 'Freefall · synthetic-screen',
        'Freefall · 已核对步骤\nsynthetic-input', 'synthetic-window-title', undefined]) {
        assert.equal(computerFeedback({ ...tool, status: 'done', display }), '步骤已结束');
    }
    assert.equal(computerFeedback({ ...tool, status: 'error', display: '已中断' }), '已中断');
    assert.equal(computerFeedback({ ...tool, status: 'denied' }), '已拒绝');
});

test('Computer detail follows toolProgress deltas, then replaces them with the receipt only', t => {
    class Element {
        children = [];
        className = '';
        props = {};
        setAttribute(k, v) { this.props[k] = v; }
        appendChild(c) { this.children.push(c); }
        append(...cs) { this.children.push(...cs); }
        addEventListener() {}
        set textContent(text) { this.children = [text]; }
        get textContent() { return this.children.map(c => c.textContent ?? c).join(''); }
        querySelector(selector) {
            if (this.className.split(' ').includes(selector.slice(1))) return this;
            for (const child of this.children) {
                const hit = child.querySelector?.(selector);
                if (hit) return hit;
            }
            return null;
        }
    }
    const original = { document: globalThis.document, Node: globalThis.Node };
    t.after(() => {
        for (const [key, value] of Object.entries(original)) {
            if (value === undefined) delete globalThis[key];
            else globalThis[key] = value;
        }
    });
    globalThis.Node = Element;
    globalThis.document = {
        documentElement: { dataset: { view: 'normal' } },
        createElement: () => new Element(), createElementNS: () => new Element(), createTextNode: String,
    };
    const view = Object.create(Transcript.prototype);
    const it = { ...tool, progress: 'Freefall · 正在确认目标窗口\n' };
    Object.assign(view, { a: {}, items: new Map([[it.id, it]]), els: new Map(), userOpen: new Map(), pendingOut: new Set() });
    const row = view.renderRow(it);
    view.els.set(it.id, row);
    assert.equal(row.querySelector('.live-out').textContent, 'Freefall · 正在确认目标窗口');
    assert.doesNotMatch(JSON.stringify(row), /synthetic-/);
    it.progress += 'synthetic-screen\nFreefall · 正在等待界面反馈\n';
    view.delta(it.id, 'progress');
    view.flushOut();
    assert.equal(row.querySelector('.live-out').textContent, 'Freefall · 正在确认目标窗口\nFreefall · 正在等待界面反馈');
    const done = { ...it, status: 'done', display: 'Freefall · 未检测到变化' };
    const receipt = view.renderRow(done);
    assert.equal(receipt.querySelector('.computer-receipt').textContent, done.display);
    assert.equal(receipt.querySelector('.live-out'), null);
    const detail = new Element();
    view.fillDetail(detail, done);
    assert.equal(detail.textContent, '电脑操作回执' + done.display);
    for (const item of [receipt, detail, view.subLine(done)]) assert.doesNotMatch(JSON.stringify(item), /synthetic-/);
});
