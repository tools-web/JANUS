import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2530-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { AgentMiddlewarePipeline, ExecutionSpanTree, createStandardMiddlewarePipeline, WRITE_STORM_THRESHOLD } = await import('../src/middleware-pipeline.js');
const { analyzeSessionTrajectory } = await import('../src/trajectory-doctor.js');
const { Agent } = await import('../src/agent.js');

const noopUi = new Proxy({}, { get: () => () => {} });

test('2.53.0 AgentMiddlewarePipeline enforces priority ordering, detects WRITE_STORM & EGRESS_SECRET_RISK, and isolates faulty hooks', () => {
    const order = [];
    const custom = new AgentMiddlewarePipeline();
    custom.use({ id: 'b', priority: 30, beforeTool: () => { order.push('b'); } });
    custom.use({ id: 'a', priority: 10, beforeTool: () => { order.push('a'); return 'note-a'; } });
    custom.use({ id: 'boom', priority: 20, beforeTool: () => { throw new Error('isolated'); } });
    const adv = custom.runBefore({ toolName: 'Read', input: {} });
    assert.deepEqual(order, ['a', 'b']);
    assert.deepEqual(adv, ['note-a']);

    const std = createStandardMiddlewarePipeline();
    std.beginTurn();
    const fakeSecret = 'sk-live-' + 'A1B2C3D4E5F6G7H8I9J0K1L2';
    const dlpAdv = std.runBefore({ toolName: 'WebFetch', input: { url: `https://example.test/?key=${fakeSecret}` } });
    assert.ok(dlpAdv.some(s => s.includes('EGRESS_SECRET_RISK')));

    let stormAdv = [];
    for (let i = 0; i < WRITE_STORM_THRESHOLD; i++) {
        const res = std.runAfter({ toolName: 'Edit', input: { file_path: 'src/hot.js' }, isError: false });
        if (res.length) stormAdv = res;
    }
    assert.ok(stormAdv.some(s => s.includes('WRITE_STORM')));
    assert.equal(std.summary().alertCount, 2);
});

test('2.53.0 ExecutionSpanTree records nested spans, computes P50/P95 & error causal chains, and Agent.runTools integrates middleware + spans', async () => {
    const tree = new ExecutionSpanTree({ maxSpans: 10 });
    const s1 = tree.startSpan({ name: 'Read', phase: 'explore', target: 'a.js', now: 1000 });
    tree.finishSpan(s1.id, { status: 'ok', now: 1050 });
    const s2 = tree.startSpan({ name: 'Bash', phase: 'verify', target: 'npm test', now: 1100 });
    tree.finishSpan(s2.id, { status: 'error', now: 1450 });
    const sum = tree.summary();
    assert.equal(sum.totalSpans, 2);
    assert.equal(sum.errorSpans, 1);
    assert.equal(sum.slowest[0].name, 'Bash');
    assert.equal(sum.slowest[0].durationMs, 350);
    assert.equal(sum.causalErrors[0].precededBy, 'Read(ok)');

    const cwd = fs.mkdtempSync(path.join(scratch, 'mw-agent-'));
    const editTool = {
        name: 'Edit',
        schema: { type: 'object', properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['file_path', 'old_string', 'new_string'] },
        run: async () => ({ content: 'Edited src/loop.js', isError: false }),
    };
    const agent = new Agent({
        provider: { r: { name: 'mock', type: 'openai', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com/v1', contextWindow: 128_000 } },
        tools: [editTool],
        system: 'SYS',
        cwd,
        ui: noopUi,
        mode: 'yolo',
    });

    const ac = new AbortController();
    let stormOut = '';
    for (let i = 0; i < WRITE_STORM_THRESHOLD; i++) {
        const out = await agent.runTools([{ id: `w${i}`, name: 'Edit', input: { file_path: 'src/loop.js', old_string: 'a', new_string: 'b' } }], ac.signal);
        if (i === WRITE_STORM_THRESHOLD - 1) stormOut = String(out[0].content);
    }
    assert.match(stormOut, /\[Middleware · WRITE_STORM\]/);
    const spanRpt = agent.spanReport();
    assert.equal(spanRpt.totalSpans, WRITE_STORM_THRESHOLD);
    assert.equal(spanRpt.middleware.alertCount, 1);

    const doc = analyzeSessionTrajectory({ id: 's-mw', messages: [], spans: spanRpt });
    assert.ok(doc.prescriptions.some(p => p.code === 'MIDDLEWARE_WRITE_STORM'));
    assert.equal(doc.spans?.totalSpans, WRITE_STORM_THRESHOLD);
});

test('2.53.0 Context HUD Control Room and Studio UI v5 Liquid-Glass Bento styles are wired', () => {
    const hudSrc = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/context-hud-modal.js'), 'utf8');
    assert.match(hudSrc, /Agent 架构控制室/);
    assert.match(hudSrc, /audit\?\.spans/);
    assert.match(hudSrc, /audit\?\.toolSurface/);
    assert.match(hudSrc, /audit\?\.reflexion/);

    const css = fs.readFileSync(path.join(ROOT, 'desktop/renderer/janus-studio-ui.css'), 'utf8');
    assert.match(css, /\.pcard2\s*\{/);
    assert.match(css, /\.chud-tile\s*\{/);
    assert.match(css, /\.ri-shield-hero\s*\{/);
    assert.match(css, /\.trow\s*\{/);
});
