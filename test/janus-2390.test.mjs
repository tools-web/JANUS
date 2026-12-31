import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Agent } from '../src/agent.js';
import { AgentTeam } from '../src/agent-team.js';
import { diagnoseDeepSeekCache } from '../src/deepseek-harness.js';
import { errorFromProvider } from '../src/providers/common.js';
import { WORK_DOMAIN_MODES } from '../desktop/renderer/src/workspace-mode.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2390-'));

test.after(() => {
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { }
});

test('2.39.0 Agent.pursueRalph autonomously converges across multiple rounds with structured handover', async () => {
    let callCount = 0;
    const seenPrompts = [];
    const notices = [];
    const noopUi = {
        text() { }, thinking() { }, endStream() { }, discardStream() { },
        toolStart() { }, toolEnd() { }, toolProgress() { }, diff() { },
        todos() { }, status() { },
        info(m) { notices.push(String(m)); },
        warn(m) { notices.push(String(m)); },
        error() { },
        askPermission: async () => 'allow',
    };
    const agent = new Agent({
        provider: {
            r: { name: 'deepseek', family: 'deepseek', type: 'openai', model: 'deepseek-v4-pro', contextWindow: 128_000 },
            call: async (req) => {
                callCount++;
                const lastUser = [...req.messages].reverse().find(m => m.role === 'user');
                seenPrompts.push(lastUser?.content?.map(b => b.text || '').join('\n') || '');
                if (callCount === 1) {
                    return { content: [{ type: 'text', text: '第 1 轮定位到边界条件错误，还需修复。\nRALPH_VERDICT: CONTINUE' }], stopReason: 'end_turn', usage: { input: 100, cacheRead: 200, output: 40 } };
                }
                return { content: [{ type: 'text', text: '第 2 轮已修复并验证全部用例通过。\nRALPH_VERDICT: PASS' }], stopReason: 'end_turn', usage: { input: 80, cacheRead: 400, output: 30 } };
            },
        },
        tools: [],
        system: 'SYS',
        cwd: scratch,
        ui: noopUi,
        mode: 'yolo',
    });

    const { nextPrompt } = agent.team.initRalph({ goal: '修复全部边界单测', maxRounds: 4 });
    await agent.send(nextPrompt);

    assert.equal(callCount, 2, 'pursueRalph must autonomously run round 2 until verdict PASS');
    assert.equal(agent.team.state.ralph.status, 'converged');
    assert.equal(agent.team.state.ralph.round, 2);
    assert.match(seenPrompts[1], /上一轮交接简报（第 1\/4 轮）/);
    assert.ok(notices.some(n => /已收敛完成/.test(n)));
});

test('2.39.0 AgentTeam.computeDagWaves computes topological waves, edges & critical path depth', () => {
    const team = new AgentTeam('dag-wave-test', { persist: false });
    team.createTeam({ preset: 'fullstack-dev', goal: 'DAG 测试' });
    team.addTask({ id: 'T1', title: '架构', role: 'architect' });
    team.addTask({ id: 'T2', title: '后端', role: 'builder-a', blockedBy: ['T1'] });
    team.addTask({ id: 'T3', title: '前端', role: 'builder-b', blockedBy: ['T1'] });
    team.addTask({ id: 'T4', title: '集成测试', role: 'tester', blockedBy: ['T2', 'T3'] });

    const snap = team.snapshot();
    assert.equal(snap.dag.criticalPathDepth, 3);
    assert.deepEqual(snap.dag.waves.map(w => w.taskIds), [['T1'], ['T2', 'T3'], ['T4']]);
    assert.equal(snap.dag.edges.length, 4);
    assert.equal(snap.dag.edges.every(e => e.satisfied === false), true);

    team.claimTask('T1', 'architect', 1);
    team.completeTask('T1', { actor: 'architect' });
    const snap2 = team.snapshot();
    const t1Edges = snap2.dag.edges.filter(e => e.from === 'T1');
    assert.equal(t1Edges.every(e => e.satisfied === true), true);
});

test('2.39.0 diagnoseDeepSeekCache detects hit rate, cache drops, USD savings & actionable tips', () => {
    const diag = diagnoseDeepSeekCache([
        { type: 'llm.response', data: { model: 'deepseek-v4-pro', inputTokens: 1000, cacheReadTokens: 9000 } }, // 90%
        { type: 'llm.response', data: { model: 'deepseek-v4-pro', inputTokens: 8000, cacheReadTokens: 2000 } }, // 20% -> drop!
        { type: 'llm.response', data: { model: 'deepseek-v4-pro', inputTokens: 1000, cacheReadTokens: 9000 } }, // 90%
    ], 'deepseek-v4-pro');

    assert.equal(diag.calls, 3);
    assert.equal(diag.overallHitPct, 67);
    assert.equal(diag.latestHitPct, 90);
    assert.equal(diag.cacheDrops, 1);
    assert.equal(diag.grade, 'good');
    assert.ok(diag.totalSavedUsd > 0);
    assert.ok(diag.hints.some(h => /断层/.test(h)));
});

test('2.39.0 DeepSeek business error diagnostics handle 402 balance, 422 reasoning_content & 503 overload', () => {
    const e402 = errorFromProvider({ message: 'Insufficient Balance on DeepSeek' }, 402);
    assert.equal(e402.retryable, false);
    assert.equal(e402.category, 'balance');
    assert.match(e402.message, /platform\.deepseek\.com\/top_up/);

    const e422 = errorFromProvider({ message: 'Missing reasoning_content field in assistant message' }, 422);
    assert.equal(e422.retryable, false);
    assert.match(e422.message, /reasoning_content/);

    const e503 = errorFromProvider({ message: 'DeepSeek server is busy' }, 503);
    assert.equal(e503.retryable, true);
    assert.match(e503.message, /高负载繁忙/);
});

test('2.39.0 Workflow editor, DAG UI, docked Team panel, coding cards & CLI commands are wired', async () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.version, /^2\.(?:39|[4-9]\d)\.\d+$/);

    const wfJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'workflows.js'), 'utf8');
    const { FLOW_KIND } = await import('../desktop/renderer/src/flow.js');
    assert.deepEqual(FLOW_KIND.team, ['layers', '多智能体团队']);
    assert.deepEqual(FLOW_KIND.ralph, ['refresh', 'Ralph 迭代']);
    assert.match(wfJs, /editableKinds\.map/);
    assert.match(wfJs, /fork_context: true/);

    const twJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'team-workbench-modal.js'), 'utf8');
    assert.match(twJs, /tw-dag-box/);
    assert.match(twJs, /tw-cache-diag/);

    const panelJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'panel.js'), 'utf8');
    assert.match(panelJs, /panel-team-dock/);
    assert.match(panelJs, /openTeam/);

    const codingMode = WORK_DOMAIN_MODES.find(m => m.id === 'coding');
    assert.ok(codingMode.cards.some(c => c.workflowId === 'deepseek-agent-team'));
    assert.ok(codingMode.cards.some(c => c.workflowId === 'ralph-iterative-fix'));

    const cliJs = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
    assert.match(cliJs, /const VERSION = '2\.(?:39|[4-9]\d)\.\d+';/);
    assert.match(cliJs, /case 'team':/);
    assert.match(cliJs, /case 'ralph':/);
    assert.match(cliJs, /case 'trajectory':/);
});
