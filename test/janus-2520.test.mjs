import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2520-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { ReflexionEngine, classifyFailurePattern } = await import('../src/reflexion-engine.js');
const { routeToolsForIntent, analyzeToolSurface, classifyToolGroup } = await import('../src/tool-router.js');
const { summaryMessageText } = await import('../src/context.js');
const { analyzeSessionTrajectory } = await import('../src/trajectory-doctor.js');
const { Agent } = await import('../src/agent.js');

const noopUi = new Proxy({}, { get: () => () => {} });

test('2.52.0 ReflexionEngine categorizes failures, issues rollback advisory on consecutive verify drift, and distills procedural lessons', () => {
    assert.equal(classifyFailurePattern('TypeError: Cannot read properties of undefined').category, 'type_error');
    assert.equal(classifyFailurePattern('ModuleNotFoundError: No module named foo').category, 'missing_module');
    assert.equal(classifyFailurePattern('AssertionError: Expected values to be strictly equal').category, 'assertion_failure');

    const rx = new ReflexionEngine();
    rx.noteSafeCheckpoint({ checkpointId: 'cp-10', turn: 2 });
    rx.noteFileModified('src/a.js');
    rx.noteFileModified('src/b.js');

    // First verify failure -> structured critique, no rollback advisory yet
    const f1 = rx.observe({ toolName: 'Bash', input: { command: 'npm test' }, text: 'AssertionError: 1 !== 2', isError: true, isVerify: true });
    assert.match(f1.critique, /<reflexion-critique category="assertion_failure"/);
    assert.equal(f1.rollbackRecommended, false);

    // Second consecutive verify failure across 2 edited files -> Rollback Advisory pointing to cp-10
    const f2 = rx.observe({ toolName: 'Bash', input: { command: 'npm test' }, text: 'AssertionError: still failing', isError: true, isVerify: true });
    assert.equal(f2.rollbackRecommended, true);
    assert.match(f2.critique, /\[Rollback Advisory\][\s\S]*checkpoint cp-10/);

    // Subsequent passing verify -> distills procedural lesson and resets streak
    const ok = rx.observe({ toolName: 'Bash', input: { command: 'npm test' }, text: 'all 10 tests pass', isError: false, isVerify: true });
    assert.ok(ok.lesson);
    assert.equal(ok.lesson.category, 'assertion_failure');
    assert.equal(rx.summary().lessonCount, 1);
    assert.equal(rx.summary().consecutiveVerifyFailures, 0);

    const lessonsBlock = rx.formatProceduralLessonsBlock();
    assert.match(lessonsBlock, /<procedural-lessons>/);
    const rendered = summaryMessageText({ summary: 'S', proceduralLessons: lessonsBlock });
    assert.match(rendered, /<procedural-lessons>[\s\S]*assertion_failure[\s\S]*<\/procedural-lessons>/);
});

test('2.52.0 ToolIntentRouter ranks relevant tools while keeping core essentials, and trajectory-doctor flags TOOL_OVERLOAD_RISK & rollback advisories', () => {
    assert.equal(classifyToolGroup('Read'), 'core_fs');
    assert.equal(classifyToolGroup('AgentTeam'), 'team_orch');
    assert.equal(classifyToolGroup('mcp__github__create_issue'), 'mcp_ext');

    const tools = [
        { name: 'Read', description: 'read files', schema: { type: 'object' } },
        { name: 'Edit', description: 'edit files', schema: { type: 'object' } },
        { name: 'Bash', description: 'run shell commands', schema: { type: 'object' } },
        { name: 'AgentTeam', description: 'multi-agent DAG collaboration', schema: { type: 'object' } },
        ...Array.from({ length: 28 }, (_, i) => ({
            name: `mcp__vendor__heavy_tool_${i}`,
            description: 'D'.repeat(2600),
            schema: { type: 'object', properties: { q: { type: 'string' } } },
        })),
    ];

    const routed = routeToolsForIntent('请启动多智能体协作团队并行重构代码', tools, { maxRecommended: 12 });
    assert.ok(routed.recommended.some(t => t.name === 'Read'));
    assert.ok(routed.recommended.some(t => t.name === 'AgentTeam'));
    assert.ok(routed.dormant.length > 0);
    assert.ok(routed.savedTokensIfNarrowed > 1000);

    const surf = analyzeToolSurface(tools, { contextWindow: 64_000, usedTools: ['Read'] });
    assert.equal(surf.mcpCount, 28);
    assert.equal(surf.unusedMcpCount, 28);
    assert.equal(surf.status, 'overloaded');

    const doc = analyzeSessionTrajectory({
        id: 's-rx',
        messages: [],
        toolSurface: surf,
        reflexion: { rollbackAdvisories: 1, lessonCount: 2 },
    });
    assert.ok(doc.prescriptions.some(p => p.code === 'TOOL_OVERLOAD_RISK'));
    assert.ok(doc.prescriptions.some(p => p.code === 'REFLEXION_ROLLBACK_ADVISED'));
    assert.equal(doc.toolSurface?.status, 'overloaded');
});

test('2.52.0 Agent.runTools attaches <reflexion-critique> on failing verify & distills lesson on recovery, and Studio UI v4 Command Center is wired', async () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'rx-agent-'));
    let passNow = false;
    const bashTool = {
        name: 'Bash',
        shell: true,
        schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        run: async () => (passNow
            ? { content: 'all tests passed', isError: false }
            : { content: 'TypeError: x is not a function\nExit code: 1', isError: true }),
    };
    const agent = new Agent({
        provider: { r: { name: 'mock', type: 'openai', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com/v1', contextWindow: 128_000 } },
        tools: [bashTool],
        system: 'SYS',
        cwd,
        ui: noopUi,
        mode: 'yolo',
    });

    const ac = new AbortController();
    const failRes = await agent.runTools([{ id: 't1', name: 'Bash', input: { command: 'npm test' } }], ac.signal);
    assert.match(String(failRes[0].content), /<reflexion-critique category="type_error"/);

    passNow = true;
    await agent.runTools([{ id: 't2', name: 'Bash', input: { command: 'npm test' } }], ac.signal);
    assert.equal(agent.reflexionReport().lessonCount, 1);
    assert.equal(agent.toolSurfaceReport().totalTools, 1);

    // Verify Studio UI v4 Command Center & CSS overrides
    const startSrc = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/start-workspace.js'), 'utf8');
    assert.match(startSrc, /start-missions/);
    assert.match(startSrc, /start-hero-sub/);
    const css = fs.readFileSync(path.join(ROOT, 'desktop/renderer/janus-studio-ui.css'), 'utf8');
    assert.match(fs.readFileSync(path.join(ROOT, 'desktop/renderer/start-workspace.css'), 'utf8'), /\.start-mission\s*\{/);
    assert.match(css, /\.msg\.ai::before\s*\{/);
    assert.match(css, /\.sidebar \.nav-new\s*\{[\s\S]*?!important/);
    assert.match(css, /\.ask\s*\{[\s\S]*?!important/);
});
