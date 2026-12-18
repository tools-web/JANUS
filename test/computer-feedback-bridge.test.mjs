import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Agent } from '../src/agent.js';
import { DesktopUI } from '../desktop/main/manager.js';
import { createFreefallLoop } from '../desktop/main/freefall-loop.js';
import { computerStep } from '../desktop/renderer/src/computer-status.js';

function desktop() {
    const events = [];
    const live = { id: 'fixture', items: [], byId: new Map() };
    const ui = new DesktopUI(live, { hooks: { emit: event => events.push(event) } });
    return { ui, live, events };
}

// Use a synthetic tool only. No desktop, provider or filesystem actions.
async function execute(t, run, name = 'Computer') {
    const audit = process.env.SOLO_NO_AUDIT;
    process.env.SOLO_NO_AUDIT = '1';
    t.after(() => {
        if (audit === undefined) delete process.env.SOLO_NO_AUDIT;
        else process.env.SOLO_NO_AUDIT = audit;
    });
    const { ui, live, events } = desktop();
    const ctrl = new AbortController();
    const tool = { name, readOnly: true, schema: { type: 'object', properties: {} },
        run: (_input, ctx) => run(ctx, ctrl) };
    const agent = new Agent({
        provider: { r: { model: 'fixture', contextWindow: 8000 } },
        cwd: import.meta.dirname, host: { kind: 'local', path }, tools: [tool], mode: 'ask', ui,
    });
    agent.permit = async () => ({ ok: true, by: 'test' });
    const result = await agent.runOne({ type: 'tool_use', id: 'step', name, input: {} }, tool, ctrl.signal, false);
    const patch = events.findLast(e => e.type === 'patch' && e.id === 'step')?.patch;
    assert.ok(patch);
    assert.deepEqual(patch.computerFeedback, live.byId.get('step').computerFeedback);
    assert.equal(result.computerFeedback, undefined);
    return { patch, result, events };
}

test('typed Computer errors reach the desktop receipt without copying other object properties', async t => {
    const expected = { reason: 'stale', phase: 'target', targetMs: 345 };
    const { patch, result, events } = await execute(t, ctx => {
        ctx.ui.toolProgress('Freefall · 正在确认目标窗口\n');
        throw Object.assign(new Error('Fixture changed'), {
            computerFeedback: { ...expected, title: 'synthetic-title', label: 'synthetic-text', actionMs: -1 },
        });
    });
    assert.equal(result.is_error, true);
    assert.equal(patch.status, 'error');
    assert.equal(patch.progress, undefined);
    assert.deepEqual(patch.computerFeedback, expected);
    assert.equal(computerStep(patch).steps[0].duration, '345 ms');
    assert.equal(computerStep(patch).tone, 'attention');
    assert.doesNotMatch(JSON.stringify(events), /synthetic-/);
    assert.ok(events.find(e => e.type === 'delta' && e.field === 'progress'));
});

test('an interrupted Computer action preserves valid timings and overrides an older reason', async t => {
    const { patch } = await execute(t, (_ctx, ctrl) => {
        ctrl.abort();
        throw Object.assign(new Error('fixture interrupted'), {
            computerFeedback: { reason: 'blocked', phase: 'action', targetMs: 14, actionMs: 0 },
        });
    });
    assert.equal(patch.display, '已中断');
    assert.deepEqual(patch.computerFeedback, { reason: 'interrupted', phase: 'action', targetMs: 14, actionMs: 0 });
});

test('a native AbortError still carries a Computer interruption without clock data', async t => {
    const { patch } = await execute(t, () => { throw new DOMException('fixture', 'AbortError'); });
    assert.equal(patch.status, 'error');
    assert.equal(patch.display, '已中断');
    assert.deepEqual(patch.computerFeedback, { reason: 'interrupted' });
});

test('a tool returning a failure during cancellation reports interrupted', async t => {
    const { patch } = await execute(t, (_ctx, ctrl) => {
        ctrl.abort();
        return { isError: true, content: 'fixture', computerFeedback: { reason: 'mismatch', phase: 'review', reviewMs: 47 } };
    });
    assert.equal(patch.display, '已中断');
    assert.deepEqual(patch.computerFeedback, { reason: 'interrupted', phase: 'review', reviewMs: 47 });
});

test('a real Freefall verification loop with simulated controls reaches the desktop timeline', async t => {
    let clock = 100;
    const window = { hwnd: 12, pid: 23, process: 'fixture', title: 'synthetic-title', fg: true,
        x: 0, y: 0, w: 600, h: 460 };
    const loop = createFreefallLoop({
        now: () => clock, isSelf: () => false,
        observe: async () => ({ window, controls: [], signature: 'fixture', time: clock += 7 }),
    });
    const sequence = [];
    const { patch, events } = await execute(t, ctx => loop.perform({
        action: 'click_element', hwnd: window.hwnd, pid: window.pid, selector: { name: 'Save' }, expect: { name: 'Done' },
    }, ctx, async step => {
        sequence.push(step.action);
        clock += step.action === 'wait_for' ? 35 : 14;
        return { content: 'done' };
    }));
    assert.deepEqual(sequence, ['click_element', 'wait_for']);
    assert.deepEqual(patch.computerFeedback, {
        reason: 'verified', phase: 'review', targetMs: 7, actionMs: 14, reviewMs: 42,
    });
    assert.equal(computerStep(patch).tone, 'verified');
    assert.ok(events.some(e => e.type === 'delta' && e.delta.includes('正在验证预期结果')));
    assert.doesNotMatch(JSON.stringify(events), /synthetic-title/);
});

test('Computer verification failures pass structured timing fields to the renderer', async t => {
    const receipt = { reason: 'mismatch', phase: 'review', targetMs: 230, actionMs: 18, reviewMs: 750 };
    const { patch } = await execute(t, () => ({
        content: 'checked', isError: true, computerFeedback: { ...receipt, note: 'synthetic-note' },
    }));
    assert.deepEqual(patch.computerFeedback, receipt);
    assert.equal(computerStep(patch).tone, 'attention');
});

test('other tools cannot attach a Computer receipt even if their error advertises one', async t => {
    const { patch } = await execute(t, () => {
        throw Object.assign(new Error('fixture'), { computerFeedback: { reason: 'blocked', phase: 'target' } });
    }, 'Other');
    assert.equal(patch.status, 'error');
    assert.ok(!Object.hasOwn(patch, 'computerFeedback'));
});

test('DesktopUI validates direct tool results, not just errors thrown through the agent', () => {
    let serial = 0;
    function receipt(feedback, name = 'Computer') {
        const { ui, events } = desktop();
        const call = { id: 'test-' + serial++ };
        ui.toolStart(name, 'fixture', call);
        ui.toolEnd(name, { content: 'done', computerFeedback: feedback }, 10, call);
        return events.at(-1).patch.computerFeedback;
    }
    const reasons = ['verified', 'changed', 'unchanged', 'switched', 'mismatch', 'unavailable',
        'stalled', 'stale', 'blocked', 'interrupted'];
    for (const reason of reasons) assert.deepEqual(receipt({ reason, phase: 'review', actionMs: 1.5,
        targetMs: '4', reviewMs: 3600000, raw: 'synthetic' }), { reason, phase: 'review', reviewMs: 3600000 });
    for (const reason of ['synthetic', '__proto__', 0, true, ['stale'], null, undefined])
        assert.equal(receipt({ reason, phase: 'action', actionMs: 12 }), undefined);
    assert.deepEqual(receipt({ reason: 'changed', phase: 'synthetic-window',
        targetMs: Infinity, actionMs: 3600001, reviewMs: NaN }), { reason: 'changed' });
    assert.equal(receipt({ reason: 'blocked' }, 'Other'), undefined);
});
