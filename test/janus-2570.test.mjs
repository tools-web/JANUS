import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2570-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { SpecContractEngine, createA2AHandoffEnvelope, validateA2AHandoff } = await import('../src/spec-oracle.js');
const { analyzeSessionTrajectory } = await import('../src/trajectory-doctor.js');
const { Agent } = await import('../src/agent.js');

const noopUi = new Proxy({}, { get: () => () => {} });

test('2.57.0 SpecContractEngine enforces scope envelope, computes repair multiplier φ, and detects oracle exhaustion', () => {
    const cwd = path.join(scratch, 'spec-ws');
    fs.mkdirSync(cwd, { recursive: true });
    const eng = new SpecContractEngine({ cwd });
    eng.setSpec({
        objective: 'Refactor payment retry handler',
        allowedFiles: ['src/payment/*'],
        forbiddenFiles: ['src/auth/*'],
        maxRepairRounds: 2,
    });

    const okScope = eng.checkFileScope(path.join(cwd, 'src/payment/retry.js'));
    assert.equal(okScope.ok, true);
    assert.equal(okScope.drift, false);

    const driftForbidden = eng.checkFileScope(path.join(cwd, 'src/auth/login.js'));
    assert.equal(driftForbidden.ok, false);
    assert.equal(driftForbidden.drift, true);
    assert.match(driftForbidden.advisory, /SCOPE_DRIFT/);

    const r1 = eng.recordOracleRun({ command: 'npm test', passed: false, summary: '1 fail' });
    assert.equal(r1.advisory, '');
    const r2 = eng.recordOracleRun({ command: 'npm test', passed: false, summary: 'still failing' });
    assert.match(r2.advisory, /REPAIR_EXHAUSTED/);

    const sum = eng.summary();
    assert.equal(sum.status, 'exhausted');
    assert.equal(sum.scopeDriftCount, 1);
    assert.equal(sum.exhausted, true);
    assert.ok(sum.provenanceHash.length >= 12);

    const doc = analyzeSessionTrajectory({ id: 's-spec', messages: [], specOracle: sum });
    assert.ok(doc.prescriptions.some(p => p.code === 'SPEC_SCOPE_DRIFT'));
    assert.ok(doc.prescriptions.some(p => p.code === 'ORACLE_REPAIR_EXHAUSTED'));
});

test('2.57.0 A2A handoff envelope packages artifacts with SHA-256 digests and blocks multi-hop privilege escalation', () => {
    const env = createA2AHandoffEnvelope({
        sessionId: 'sess-1',
        fromAgent: 'captain',
        toAgent: 'reviewer',
        state: 'submitted',
        objective: 'Audit payment diff',
        scopeLease: { allowedPaths: ['src/payment/*'], readOnly: true, maxSteps: 12 },
        artifacts: [{ name: 'patch.diff', mimeType: 'text/x-diff', summary: '+ retry backoff' }],
    });
    assert.equal(env.protocol, 'janus-a2a/1.0');
    assert.ok(env.provenanceHash.length === 16);
    assert.equal(env.artifacts[0].sha256.length, 16);
    assert.equal(validateA2AHandoff(env).ok, true);

    // Multi-hop escalation attempt: read-only parent lease handing off a writable child envelope must fail validation
    const escalated = createA2AHandoffEnvelope({
        sessionId: 'sess-1',
        fromAgent: 'reviewer',
        toAgent: 'coder',
        state: 'submitted',
        objective: 'Mutate files',
        scopeLease: { allowedPaths: ['src/auth/*'], readOnly: false },
    });
    const check = validateA2AHandoff(escalated, env.scopeLease);
    assert.equal(check.ok, false);
    assert.ok(check.errors.some(e => e.includes('多跳权限扩张')));
    assert.ok(check.errors.some(e => e.includes('越出父边界')));
});

test('2.57.0 Agent wires specOracle & buildA2AHandoff into agentOpsSnapshot and Studio UI v9 Architecture Studio is wired', async () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'agent-2570-'));
    const agent = new Agent({
        provider: {
            r: { name: 'mock', type: 'openai', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com/v1', contextWindow: 128_000 },
            call: async () => ({
                content: [{ type: 'text', text: 'spec ready' }],
                stopReason: 'end_turn',
                usage: { input: 2400, output: 80, cacheRead: 1000 },
            }),
        },
        tools: [],
        system: 'SYS',
        cwd,
        ui: noopUi,
        mode: 'yolo',
    });
    agent.specOracle.setSpec({ objective: 'Verify spec wiring', allowedFiles: ['src/*'] });
    const handoff = agent.buildA2AHandoff({ toAgent: 'verifier', state: 'completed', objective: 'Run tests', scopeLease: { readOnly: true } });
    assert.equal(handoff.protocol, 'janus-a2a/1.0');

    await agent.send('check architecture studio');
    const ops = agent.agentOpsSnapshot();
    assert.equal(ops.specOracle?.handoffCount, 1);
    assert.ok(ops.specOracle?.provenanceHash);

    // Verify Studio UI v9 Architecture Studio wiring
    const archSrc = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/arch-studio-modal.js'), 'utf8');
    assert.match(archSrc, /as-canvas/);
    assert.match(archSrc, /drawTopologySvg/);
    assert.match(archSrc, /JANUS Architecture Studio/);
    const mainSrc = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/main.js'), 'utf8');
    assert.match(mainSrc, /openArchStudioModal/);
    assert.match(mainSrc, /cmd\[1\] === 'arch'/);
    const css = fs.readFileSync(path.join(ROOT, 'desktop/renderer/janus-studio-ui.css'), 'utf8');
    assert.match(css, /\.arch-studio\s*\{/);
    assert.match(css, /\.as-node\.is-selected\s*\{/);
    assert.match(css, /\.wb-rail \.wb-rail-btn\.on::after/);
});
