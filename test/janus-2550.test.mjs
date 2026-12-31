import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2550-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { EpisodicMemoryStore, scrubEpisodeText } = await import('../src/episodic-memory.js');
const { HypothesisTreePlanner, classifyTaskComplexity } = await import('../src/branch-search.js');
const { analyzeSessionTrajectory } = await import('../src/trajectory-doctor.js');
const { Agent } = await import('../src/agent.js');

const noopUi = new Proxy({}, { get: () => () => {} });

test('2.55.0 EpisodicMemoryStore scrubs secrets/private paths, persists per-project, and recalls across sessions', () => {
    const projectDir = path.join(scratch, 'proj-alpha');
    fs.mkdirSync(projectDir, { recursive: true });

    const scrubbed = scrubEpisodeText('Token sk-proj-1234567890abcdef failed at C:\\Users\\secretuser\\app\\auth.js with Bearer abcdefghijklmnopqrstuv');
    assert.ok(!scrubbed.includes('sk-proj-1234567890abcdef'));
    assert.ok(!scrubbed.includes('secretuser'));
    assert.ok(!scrubbed.includes('abcdefghijklmnopqrstuv'));
    assert.match(scrubbed, /\[REDACTED_TOKEN\]/);
    assert.match(scrubbed, /<HOME>/);

    // Session 1 records verified test recipe & procedural fix
    const s1 = new EpisodicMemoryStore({ cwd: projectDir });
    const rec1 = s1.recordEpisode({
        kind: 'verify_recipe',
        category: 'verification',
        summary: 'Auth token refresh test suite verification',
        verifyCmd: 'npm test -- test/auth.test.mjs',
        files: ['src/auth.js'],
        confidence: 0.9,
    });
    assert.ok(rec1?.id);
    s1.recordEpisode({
        kind: 'procedural_fix',
        category: 'type_error',
        summary: 'Fix auth jwt expiry comparison bug',
        fix: 'Compare epoch seconds instead of milliseconds in auth.js',
        files: ['src/auth.js'],
        confidence: 0.85,
    });

    // Session 2 (brand new instance) reloads from disk and recalls matching episodes
    const s2 = new EpisodicMemoryStore({ cwd: projectDir });
    const recalled = s2.retrieve({ query: 'debug auth jwt expiry test failure', files: ['auth.js'], limit: 3 });
    assert.ok(recalled.length >= 2);
    const block = s2.formatRetrievalBlock(recalled);
    assert.match(block, /<episodic-memory/);
    assert.match(block, /npm test -- test\/auth\.test\.mjs/);
    assert.equal(s2.summary().totalEpisodes, 2);
    assert.ok(s2.summary().recallHits >= 2);
});

test('2.55.0 HypothesisTreePlanner classifies complexity, prunes failing branches with backtrack, and enforces GAN evaluator guard', () => {
    const simple = classifyTaskComplexity({ prompt: '解释这行代码' });
    assert.equal(simple.tier, 'fast');
    const complex = classifyTaskComplexity({
        prompt: '重构多文件并发架构并排查偶发死锁根因\n1. 分析锁顺序\n2. 改造调度器\n3. 端到端回归测试',
        fileCount: 6,
        toolErrors: 2,
    });
    assert.equal(complex.tier, 'tree_search');
    assert.equal(complex.recommendedEffort, 'max');

    const planner = new HypothesisTreePlanner();
    planner.beginTurn({ prompt: '修复数据库并发死锁' });
    const firstId = planner.getActive().id;

    // 2 consecutive failures prune active branch & auto-backtrack to a distinct alternative
    const r1 = planner.observeStep({ toolName: 'Bash', isError: true, summary: 'deadlock timeout' });
    assert.equal(r1.advisory, '');
    const r2 = planner.observeStep({ toolName: 'Bash', isError: true, summary: 'deadlock timeout again' });
    assert.match(r2.advisory, /\[Branch Search · BACKTRACK\]/);
    assert.equal(planner.snapshot().prunedCount, 1);
    assert.equal(planner.snapshot().backtracks, 1);
    assert.notEqual(planner.getActive().id, firstId);

    // 3 consecutive self-edits without verify/review triggers GAN evaluator guard
    planner.observeStep({ toolName: 'Edit', isWrite: true });
    planner.observeStep({ toolName: 'Edit', isWrite: true });
    const r3 = planner.observeStep({ toolName: 'Edit', isWrite: true });
    assert.equal(r3.evaluatorRecommended, true);

    const doc = analyzeSessionTrajectory({ id: 's-tree', messages: [], branchSearch: planner.snapshot() });
    assert.ok(doc.prescriptions.some(p => p.code === 'HYPOTHESIS_BRANCH_PRUNED'));
    assert.ok(doc.prescriptions.some(p => p.code === 'EVALUATOR_SEPARATION_NEEDED'));

    // Independent verification clears selfEditChain and verifies active branch
    planner.observeStep({ toolName: 'Bash', isVerify: true, isError: false });
    assert.equal(planner.snapshot().evaluatorRecommended, false);
    assert.equal(planner.snapshot().verifiedBranches, 1);
});

test('2.55.0 Agent integrates episodicMemory, branchSearch & agentOpsSnapshot, and Studio UI v7 Ops Cockpit is wired', async () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'agent-2550-'));
    // Pre-seed a project episodic memory so the agent automatically recalls it into the dynamic turn context
    const pre = new EpisodicMemoryStore({ cwd });
    pre.recordEpisode({
        kind: 'verify_recipe',
        category: 'verification',
        summary: 'Run unit check for payment module',
        verifyCmd: 'node --test payment.test.mjs',
        files: ['payment.js'],
    });

    let capturedMsgs = null;
    const agent = new Agent({
        provider: {
            r: { name: 'mock', type: 'openai', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com/v1', contextWindow: 128_000 },
            call: async ({ messages }) => {
                capturedMsgs = messages;
                return {
                    content: [{ type: 'text', text: 'checked payment module' }],
                    stopReason: 'end_turn',
                    usage: { input: 4200, output: 300, cacheRead: 1800 },
                };
            },
        },
        tools: [],
        system: 'SYS',
        cwd,
        ui: noopUi,
        mode: 'yolo',
    });

    await agent.send('please verify payment module tests');
    assert.ok(JSON.stringify(capturedMsgs).includes('<episodic-memory'));
    assert.ok(JSON.stringify(capturedMsgs).includes('node --test payment.test.mjs'));

    const ops = agent.agentOpsSnapshot();
    assert.equal(ops.episodicMemory?.totalEpisodes, 1);
    assert.ok(ops.episodicMemory?.recallHits >= 1);
    assert.ok(ops.branchSearch?.totalBranches >= 1);
    assert.equal(ops.budget?.contextWindow, 128_000);

    // Verify Studio UI v7 desktop wiring
    const cockpitSrc = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/ops-cockpit.js'), 'utf8');
    assert.match(cockpitSrc, /oc-ring-svg/);
    assert.match(cockpitSrc, /PEVR 预算余量/);
    assert.match(cockpitSrc, /LATS 假设树/);
    const panelSrc = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/panel.js'), 'utf8');
    assert.match(panelSrc, /createOpsCockpit/);
    const startSrc = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/start-workspace.js'), 'utf8');
    assert.match(startSrc, /start-hero-shell/);
    assert.match(startSrc, /start-cockpit-bar/);
    const css = fs.readFileSync(path.join(ROOT, 'desktop/renderer/janus-studio-ui.css'), 'utf8');
    assert.match(css, /\.ops-cockpit\s*\{/);
    assert.match(css, /\.oc-ring-arc\s*\{/);
    assert.match(fs.readFileSync(path.join(ROOT, 'desktop/renderer/start-workspace.css'), 'utf8'), /\.start-hero-shell\s*\{/);
});
