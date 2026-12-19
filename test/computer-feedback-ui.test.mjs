import test from 'node:test';
import assert from 'node:assert/strict';
import { activeComputer, computerAction, computerFeedback, computerStep } from '../desktop/renderer/src/computer-status.js';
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

test('each step uses only its own application category, including a switch between applications', () => {
    const categories = [
        ['browser', '浏览器'], ['editor', '编辑器'], ['calculator', '计算器'], ['spreadsheet', '电子表格'],
        ['files', '文件管理器'], ['presentation', '演示文稿'], ['other', '其他应用'],
    ];
    const malicious = { title: 'synthetic-title', app: 'browser', target: 'synthetic-file', action: 'left_click' };
    for (const [app, label] of categories) {
        const item = { ...tool, status: 'done', input: malicious, computerFeedback: { app, reason: 'switched' } };
        assert.equal(computerAction(item), label + ' · 单击');
        assert.equal(computerStep(item).app, label);
        assert.equal(computerStep(item).steps[2].label, '结果待核对');
    }
    for (const app of [undefined, 'synthetic-title', 'Browser', 'browser\nsynthetic', '__proto__', ['files'], {}]) {
        const item = { ...tool, input: malicious, computerFeedback: { app } };
        assert.equal(computerAction(item), '单击');
        assert.equal(computerStep(item).app, undefined);
    }
    assert.equal(computerAction({ ...tool, input: malicious }), '单击');
    assert.equal(computerAction({ ...tool, computerFeedback: Object.create({ app: 'editor' }) }), '在控件中输入');
});

test('read_window shows the safe action label without reproducing window contents', () => {
    const item = { ...tool, input: { action: 'read_window', title: 'synthetic-title' } };
    assert.equal(computerAction(item), '读取窗口文字');
    const done = { ...item, status: 'done', computerFeedback: { app: 'browser' },
        display: 'synthetic-window-text', output: 'synthetic-screen' };
    assert.equal(computerAction(done), '浏览器 · 读取窗口文字');
    assert.equal(computerStep(done).steps.length, 0);
    assert.doesNotMatch(JSON.stringify(computerStep(done)), /synthetic-/);
});

test('the cross-application track distinguishes a planned action, a dispatch and a control check', () => {
    const item = { ...tool, computerFeedback: { app: 'spreadsheet' } };
    const state = (reason, phase) => computerStep({
        ...tool, status: reason === 'verified' || reason === 'changed' ? 'done' : 'error',
        computerFeedback: { app: 'spreadsheet', reason, phase, title: 'synthetic-title' },
        output: '已保存 synthetic-input', display: '已保存 synthetic-file',
    });
    const running = message => computerStep({ ...item, progress: 'Freefall · ' + message + '\n' });
    assert.equal(computerAction(item), '电子表格 · 在控件中输入');
    assert.equal(running('正在确认目标窗口').steps[1].state, 'pending');
    assert.equal(running('正在执行单步操作').steps[1].state, 'running');
    assert.equal(running('正在验证预期结果').steps[1].label, '动作已发出');
    assert.equal(state('stale', 'target').steps[1].label, '尚未执行');
    assert.equal(state('interrupted', 'action').steps[1].label, '执行待核对');
    for (const reason of ['changed', 'unchanged', 'mismatch', 'unavailable', 'interrupted', 'verified']) {
        const model = state(reason, 'review');
        assert.equal(model.steps[1].label, '动作已发出');
        assert.equal(model.steps[2].label, reason === 'verified' ? '已核对控件' : '结果待核对');
        assert.doesNotMatch(JSON.stringify(model), /synthetic|已保存|保存成功/);
    }
    assert.match(state('verified', 'review').hint, /单元格.*保存状态/);
});

test('Computer separates the current stage from earlier progress and distinguishes changed from verified', () => {
    let progress = '';
    for (const [message, index] of [
        ['正在确认目标窗口', 0], ['正在核对点击区域', 0], ['正在执行单步操作', 1],
        ['正在等待界面反馈', 2], ['正在验证预期结果', 2],
    ]) {
        progress += 'Freefall · ' + message + '\n';
        const step = computerStep({ ...tool, progress });
        assert.equal(step.index, index);
        assert.equal(step.steps[index].state, 'running');
        assert.equal(step.steps.filter(s => s.state === 'done').length, index);
        assert.equal(step.text, 'Freefall · ' + message);
    }
    const done = { ...tool, status: 'done', progress, display: 'Freefall · 界面已变化' };
    assert.equal(computerStep(done).tone, 'observed');
    const step = computerStep({ ...done, computerFeedback: {
        reason: 'verified', phase: 'review', targetMs: 0, actionMs: 12, reviewMs: 1289,
    } });
    assert.equal(step.tone, 'verified');
    assert.deepEqual(step.steps.map(s => s.duration), ['0 ms', '12 ms', '1289 ms']);
    assert.ok(!step.hint);
    assert.deepEqual(computerStep({ ...done, display: '3 个窗口' }).steps, []);
    assert.deepEqual(computerStep({ ...tool, progress: '未找到原生控件，正在本机识别窗口文字…' }).steps, []);
    assert.notEqual(computerStep({ ...done, status: 'error', computerFeedback: { reason: 'verified' } }).tone, 'verified');
});

test('Computer recovery explains the blocked phase without trusting arbitrary captions, errors or times', () => {
    for (const reason of ['mismatch', 'stalled', 'stale', 'blocked', 'interrupted', 'unchanged', 'unavailable', 'switched']) {
        const step = computerStep({ ...tool, status: 'error', display: 'synthetic-screen', computerFeedback: {
            reason, phase: 'action', actionMs: -1, targetMs: 'synthetic-input', reviewMs: 142, hint: 'synthetic-hint',
        } });
        assert.equal(step.tone, 'attention');
        assert.ok(step.hint);
        assert.doesNotMatch(JSON.stringify(step), /synthetic-/);
        assert.deepEqual(step.steps.map(s => s.state), ['done', 'attention', 'pending']);
        assert.ok(step.steps.every(s => !s.duration));
    }
    const old = { ...tool, status: 'done', display: 'Freefall · 未检测到变化', output: '动作 1 ms，回看 1 ms' };
    assert.equal(computerStep(old).tone, 'attention');
    assert.ok(computerStep(old).steps.every(s => !s.duration));
    const invalid = computerStep({ ...old, display: undefined, computerFeedback: {reason:'__proto__', phase:'synthetic-phase'} });
    assert.equal(invalid.steps.length, 0);
    assert.equal(invalid.text, '步骤已结束');
});

test('Computer detail follows toolProgress deltas, then shows the receipt and recovery advice', t => {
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
    assert.equal(row.querySelector('.live-out').textContent, 'Freefall · 正在等待界面反馈');
    const track = row.querySelector('.computer-track');
    assert.deepEqual(track.children.map(c => c.props['data-state']), ['done', 'done', 'running']);
    const done = { ...it, status: 'done', display: 'Freefall · 未检测到变化',
        computerFeedback: { reason: 'unchanged', targetMs: 543, actionMs: 111, reviewMs: 1678 } };
    const receipt = view.renderRow(done);
    assert.equal(receipt.querySelector('.computer-receipt').textContent, done.display);
    assert.equal(receipt.querySelector('.computer-times').textContent, '动作 111 ms · 回看 1678 ms');
    assert.ok(receipt.querySelector('.computer-attention'));
    assert.ok(receipt.querySelector('.recovery'));
    assert.equal(receipt.querySelector('.st-ok'), null);
    assert.equal(receipt.querySelector('.live-out'), null);
    const detail = new Element();
    view.fillDetail(detail, done);
    assert.equal(detail.querySelector('.result-label').textContent, done.display);
    assert.match(detail.textContent, /确认目标543 ms.*执行动作111 ms.*回看界面1678 ms/);
    const multi = view.renderRow({ ...done, computerFeedback: { ...done.computerFeedback, app: 'editor' } });
    assert.equal(multi.querySelector('.lbl').textContent, '编辑器 · 在控件中输入');
    assert.match(multi.querySelector('.computer-track').textContent, /动作已发出.*结果待核对/);
    assert.match(multi.querySelector('.recovery').textContent, /文档内容和保存状态/);
    assert.doesNotMatch(JSON.stringify(multi), /synthetic-|已保存/);
    for (const item of [receipt, detail, view.subLine(done)]) assert.doesNotMatch(JSON.stringify(item), /synthetic-/);
});
