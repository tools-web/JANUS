import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2540-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { AgentBudgetGovernor } = await import('../src/plan-contract.js');
const { analyzeSessionTrajectory } = await import('../src/trajectory-doctor.js');
const { Agent } = await import('../src/agent.js');

const noopUi = new Proxy({}, { get: () => () => {} });

test('2.54.0 AgentBudgetGovernor tracks burn rate, flags BURN_SPIKE & VERIFY_RESERVE_LOW, and evaluates PEVR contracts', () => {
    const gov = new AgentBudgetGovernor({ contextWindow: 100_000, verifyReserveRatio: 0.18 });
    gov.setContract({ goal: 'refactor auth', maxSteps: 20, maxTokens: 90_000, requireVerified: true });

    // Normal turn
    const t1 = gov.observeUsage({ activeContextTokens: 20_000, turnInput: 10_000, turnOutput: 2_000, verificationGate: 'none', modifiedFileCount: 0, totalSteps: 2 });
    assert.equal(t1.burnSpike, false);
    assert.equal(t1.reserveLow, false);
    assert.equal(gov.summary().contract.status, 'satisfied');

    // Huge spike: 40k delta (> 35% of remaining 80k and >= 24k)
    const t2 = gov.observeUsage({ activeContextTokens: 60_000, turnInput: 38_000, turnOutput: 2_000, verificationGate: 'unverified', modifiedFileCount: 2, totalSteps: 6 });
    assert.equal(t2.burnSpike, true);
    assert.equal(gov.summary().burnSpikes, 1);
    assert.equal(gov.summary().contract.status, 'active');
    const docSpike = analyzeSessionTrajectory({ id: 's-fin-spike', messages: [], budget: gov.summary() });
    assert.ok(docSpike.prescriptions.some(p => p.code === 'BUDGET_BURN_SPIKE'));

    // Cross into verify reserve (< 18% remaining) with unverified edits (26k delta is also a second spike)
    const t3 = gov.observeUsage({ activeContextTokens: 86_000, turnInput: 24_000, turnOutput: 2_000, verificationGate: 'unverified', modifiedFileCount: 2, totalSteps: 10 });
    assert.equal(t3.reserveLow, true);
    assert.match(t3.nudge, /VERIFY_RESERVE_LOW/);
    assert.equal(gov.summary().reserveStatus, 'reserve_low');
    assert.equal(gov.summary().contract.status, 'wind_down');

    // Violate maxTokens cap
    gov.observeUsage({ activeContextTokens: 92_000, turnInput: 5_000, turnOutput: 1_000, verificationGate: 'unverified', modifiedFileCount: 2, totalSteps: 12 });
    assert.equal(gov.summary().contract.status, 'violated');

    const doc = analyzeSessionTrajectory({ id: 's-fin', messages: [], budget: gov.summary() });
    assert.ok(doc.prescriptions.some(p => p.code === 'BUDGET_VERIFY_RESERVE_LOW'));
    assert.equal(doc.budget?.burnSpikes, 2);
});

test('2.54.0 Agent exposes budgetReport() across live turns and Studio UI v6 + HUD budget telemetry are wired', async () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'fin-agent-'));
    const agent = new Agent({
        provider: {
            r: { name: 'mock', type: 'openai', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com/v1', contextWindow: 128_000 },
            call: async () => ({
                content: [{ type: 'text', text: 'all done' }],
                stopReason: 'end_turn',
                usage: { input: 6000, output: 400, cacheRead: 2000 },
            }),
        },
        tools: [],
        system: 'SYS',
        cwd,
        ui: noopUi,
        mode: 'yolo',
    });
    await agent.send('check budget');
    const rpt = agent.budgetReport();
    assert.equal(rpt.contextWindow, 128_000);
    assert.equal(rpt.avgBurnPerTurn, 6400);
    assert.equal(rpt.reserveStatus, 'healthy');

    const hudSrc = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/context-hud-modal.js'), 'utf8');
    assert.match(hudSrc, /PEVR 预算守卫/);
    const css = fs.readFileSync(path.join(ROOT, 'desktop/renderer/janus-studio-ui.css'), 'utf8');
    assert.match(css, /\.tw-tabs\s*\{/);
    assert.match(css, /\.input:focus/);
});
