import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLocalToolProbeUrl, runLocalToolProbe } from '../src/local-tool-probe.js';
import { buildBatchWriteupIndexMarkdown } from '../src/challenge-writeup.js';
import { boardHandoffControl } from '../desktop/renderer/src/board-handoff.js';
import { renderTurnAcceptance, turnAcceptance } from '../desktop/renderer/src/turn-acceptance.js';

test('resolveLocalToolProbeUrl normalizes loopback hosts and rejects remote/unsafe URLs', () => {
    assert.equal(resolveLocalToolProbeUrl('http://127.0.0.1:1234/v1'), 'http://127.0.0.1:1234/v1/chat/completions');
    assert.equal(resolveLocalToolProbeUrl('http://localhost:11434'), 'http://127.0.0.1:11434/v1/chat/completions');
    assert.equal(resolveLocalToolProbeUrl('http://[::1]:8080/v1/chat/completions'), 'http://[::1]:8080/v1/chat/completions');
    assert.throws(() => resolveLocalToolProbeUrl('https://127.0.0.1:1234/v1'), /HTTP 环回/);
    assert.throws(() => resolveLocalToolProbeUrl('http://example.com:1234/v1'), /仅允许本机环回/);
    assert.throws(() => resolveLocalToolProbeUrl('http://127.0.0.1/v1'), /端口号/);
    assert.throws(() => resolveLocalToolProbeUrl('http://user:pass@127.0.0.1:1234/v1'), /凭据/);
});

test('runLocalToolProbe completes 3-stage receipt check via mock transport with zero real network calls', async () => {
    let calls = 0;
    const mockTransport = async (endpoint, body) => {
        calls++;
        assert.equal(endpoint.toString(), 'http://127.0.0.1:1234/v1/chat/completions');
        assert.equal(body.model, 'qwen2.5-coder:7b');
        if (calls === 1) {
            return {
                status: 200,
                data: {
                    choices: [{
                        finish_reason: 'tool_calls',
                        message: {
                            role: 'assistant',
                            content: null,
                            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'probe_receipt', arguments: '{}' } }],
                        },
                    }],
                },
            };
        }
        const toolMsg = body.messages.find(m => m.role === 'tool');
        const { receipt } = JSON.parse(toolMsg.content);
        return {
            status: 200,
            data: {
                choices: [{
                    finish_reason: 'stop',
                    message: { role: 'assistant', content: receipt },
                }],
            },
        };
    };
    const res = await runLocalToolProbe(
        { baseURL: 'http://localhost:1234/v1', model: 'qwen2.5-coder:7b' },
        { transport: mockTransport },
    );
    assert.equal(res.ok, true);
    assert.equal(res.report.auto.outcome, 'valid_call');
    assert.equal(res.report.named, null);
    assert.equal(res.report.readback.outcome, 'receipt_matched');
    assert.equal(res.report.requests, 2);
    assert.match(res.summary, /准确回显随机回执/u);
});

test('buildBatchWriteupIndexMarkdown generates clean table with links, scores, and flags', () => {
    const md = buildBatchWriteupIndexMarkdown([
        { title: '星图', category: 'Misc', points: 200, status: 'solved', statusLabel: '已解', flag: 'DEMO{star_map}', fileName: 'WP-星图.md' },
        { title: '雨夜', category: 'Rev', points: null, status: 'approach', statusLabel: '有思路', flag: '', fileName: 'WP-雨夜.md' },
    ], { sessionTitle: '2026 校赛', exportedAt: '2026-12-06T08:00:00Z' });
    assert.match(md, /# 2026 校赛 · Writeup 合集/);
    assert.match(md, /收录题目：2 题（已解 1 题）/);
    assert.match(md, /\| 星图 \| Misc \| 200 \| 已解 \| `DEMO\{star_map\}` \| \[WP-星图\.md\]\(\.\/WP-/);
    assert.match(md, /\| 雨夜 \| Rev \| — \| 有思路 \| — \|/);
});

test('boardHandoffControl stays hidden on empty board and appears once challenges or campaign exist', () => {
    const h = (tag, props, ...children) => ({ tag, props: props || {}, children, hidden: Boolean(props?.hidden), checked: false, open: false, value: '' });
    const ctrl = boardHandoffControl(h, () => {}, () => true);
    assert.equal(ctrl.el.hidden, true);
    ctrl.update([], null);
    assert.equal(ctrl.el.hidden, true);
    ctrl.update([{ title: '星图', status: 'solved' }], null);
    assert.equal(ctrl.el.hidden, false);
    ctrl.update([], { solved: 0, discovered: 1, remaining: 1 });
    assert.equal(ctrl.el.hidden, false);
});

test('turnAcceptance reports hasActivity and renderTurnAcceptance suppresses empty Q&A noise when requireActivity=true', t => {
    const node = globalThis.Node, doc = globalThis.document;
    t.after(() => {
        if (node === undefined) delete globalThis.Node; else globalThis.Node = node;
        if (doc === undefined) delete globalThis.document; else globalThis.document = doc;
    });
    class N {
        constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.listeners = {}; }
        appendChild(n) { this.kids.push(n); }
        setAttribute(k, v) { this.attrs[k] = v; }
        addEventListener(k, v) { this.listeners[k] = v; }
    }
    globalThis.Node = N;
    globalThis.document = { createElement: tag => new N(tag), createTextNode: text => Object.assign(new N('text'), { text }) };

    const emptyView = { sid: 's1', state: {}, items: [{ kind: 'user', id: 'u1', text: 'hello' }] };
    assert.equal(turnAcceptance(emptyView, { workDomain: 'coding' }).hasActivity, false);
    assert.equal(renderTurnAcceptance(emptyView, { workDomain: 'coding' }, () => true, { requireActivity: true }), null);

    const activeView = {
        sid: 's1',
        state: {},
        items: [
            { kind: 'user', id: 'u1', text: 'fix bug' },
            { kind: 'tool', id: 't1', name: 'Edit', status: 'done', diff: { added: 3, removed: 1 } },
        ],
    };
    const report = turnAcceptance(activeView, { workDomain: 'coding' });
    assert.equal(report.hasActivity, true);
    assert.deepEqual(report.pills, ['1 编辑']);
    const card = renderTurnAcceptance(activeView, { workDomain: 'coding' }, () => true, { requireActivity: true });
    assert.equal(card.tag, 'details');
    assert.equal(card.attrs['data-turn-acceptance'], 'coding');
});
