import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const {
    canonicalReadDedupeKey,
    planReadBatch,
    runWithConcurrency,
    buildDedupedToolResult,
    ToolSchedulerStats,
} = await import('../src/tool-scheduler.js');
const { Agent } = await import('../src/agent.js');
const { AgentTeam } = await import('../src/agent-team.js');
const { makeAgentTeamTool } = await import('../src/tools/agent-team.js');
const { foldShellOutput } = await import('../src/output-fold.js');
const { errorHint } = await import('../src/harness.js');
const { analyzeContextBudget } = await import('../src/context-budget.js');

test('v2.47.0 tool-scheduler deduplicates identical pure read-only calls, respects non-read tools & bounds concurrency', async () => {
    const k1 = canonicalReadDedupeKey('Read', { file_path: 'src\\a.js', limit: 50, offset: 1 });
    const k2 = canonicalReadDedupeKey('Read', { offset: 1, file_path: 'src/a.js/', limit: 50 });
    assert.ok(k1);
    assert.equal(k1, k2);
    assert.equal(canonicalReadDedupeKey('Bash', { command: 'ls' }), null);
    assert.equal(canonicalReadDedupeKey('WebFetch', { url: 'https://example.com' }), null);
    assert.equal(canonicalReadDedupeKey('Read', { __invalid_json: '{bad' }), null);

    const group = [
        { id: 'c1', name: 'Read', input: { file_path: 'src/foo.js' } },
        { id: 'c2', name: 'Grep', input: { pattern: 'bar' } },
        { id: 'c3', name: 'Read', input: { file_path: 'src\\foo.js' } },
    ];
    const plan = planReadBatch(group);
    assert.equal(plan.leaders.length, 2);
    assert.equal(plan.followers.get(2), 0);

    // Bounded concurrency check: peak in-flight must never exceed limit=3
    let inFlight = 0;
    let peak = 0;
    const nums = Array.from({ length: 10 }, (_, i) => i);
    const out = await runWithConcurrency(nums, 3, async (n) => {
        inFlight++;
        if (inFlight > peak) peak = inFlight;
        await new Promise(r => setTimeout(r, 8));
        inFlight--;
        return n * 2;
    });
    assert.deepEqual(out, nums.map(n => n * 2));
    assert.ok(peak <= 3 && peak >= 2, `expected peak concurrency 2..3, got ${peak}`);

    const ded = buildDedupedToolResult(group[2], { type: 'tool_result', tool_use_id: 'c1', content: 'x'.repeat(2000), is_error: false }, 1);
    assert.equal(ded.is_error, false);
    assert.ok(ded.savedChars > 1800);
    assert.match(ded.content, /Deduplicated in batch/);

    const st = new ToolSchedulerStats();
    st.recordBatch(3);
    st.recordExecution('Read', { durationMs: 12, isError: false });
    st.recordDedupe('Read', 1850);
    const sum = st.summary();
    assert.equal(sum.parallelBatches, 1);
    assert.equal(sum.maxBatchSize, 3);
    assert.equal(sum.dedupedCalls, 1);
    assert.equal(sum.savedTokensEst, Math.round(1850 / 3));
});

test('v2.47.0 Agent.runTools coalesces duplicate parallel Read calls and records schedulerReport telemetry', async () => {
    let execCount = 0;
    const bigBody = 'line of source code\n'.repeat(120);
    const readTool = {
        name: 'Read',
        readOnly: true,
        schema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] },
        async run(input) {
            execCount++;
            return { content: `FILE(${input.file_path}):\n${bigBody}` };
        },
    };
    const uiEvents = [];
    const agent = new Agent({
        provider: { r: { name: 'deepseek', model: 'deepseek-v4-pro', family: 'deepseek', contextWindow: 128_000, maxTokens: 8192, baseURL: 'https://api.deepseek.com' } },
        tools: [readTool],
        system: 'sys',
        cwd: ROOT,
        mode: 'auto',
        ui: {
            toolStart: (n, _l, c) => uiEvents.push(['start', n, c?.id]),
            toolEnd: (n, out, _ms, c) => uiEvents.push(['end', n, c?.id, out?.display]),
            warn() {},
            info() {},
            status() {},
        },
    });
    const ac = new AbortController();
    const res = await agent.runTools([
        { id: 'u1', name: 'Read', input: { file_path: 'src/demo.js' } },
        { id: 'u2', name: 'Read', input: { file_path: 'src\\demo.js' } },
        { id: 'u3', name: 'Read', input: { file_path: 'src/other.js' } },
    ], ac.signal);

    assert.equal(execCount, 2, 'duplicate Read in same parallel batch executes only once');
    assert.equal(res.length, 3);
    assert.match(res[0].content, /FILE\(src\/demo\.js\)/);
    assert.match(res[1].content, /Deduplicated in batch/);
    assert.match(res[2].content, /FILE\(src\/other\.js\)/);
    assert.ok(uiEvents.some(e => e[0] === 'end' && e[2] === 'u2' && e[3] === '批次内去重复用'));

    const report = agent.schedulerReport();
    const { runtimeReports } = await import('../src/runtime-reports.js');
    assert.deepEqual(runtimeReports(agent).toolScheduler, report);
    assert.equal(report.parallelBatches, 1);
    assert.equal(report.maxBatchSize, 3);
    assert.equal(report.dedupedCalls, 1);
    assert.ok(report.savedTokensEst > 500);
});

test('v2.47.0 AgentTeam prioritizes critical-path tasks, computes conflict-free batch & reaps stale in_progress locks', async () => {
    const team = new AgentTeam('test-2470', { persist: false });
    team.createTeam({ name: 'CP Team', preset: 'fullstack-dev', goal: 'verify critical path scheduling' });

    // T1 is standalone leaf; T2 -> T3 -> T4 is a 3-wave critical path (all same 'normal' priority)
    team.addTask({ id: 'T1', title: 'Leaf doc tweak', role: 'builder-b', priority: 'normal', targetFiles: ['docs/a.md'] });
    team.addTask({ id: 'T2', title: 'Core schema refactor', role: 'builder-a', priority: 'normal', targetFiles: ['src/core.js'] });
    team.addTask({ id: 'T3', title: 'Service migration', role: 'builder-a', priority: 'normal', blockedBy: ['T2'], targetFiles: ['src/svc.js'] });
    team.addTask({ id: 'T4', title: 'Final verification', role: 'reviewer', priority: 'normal', blockedBy: ['T3'], targetFiles: ['test/svc.test.mjs'] });
    // T5 conflicts with T2 on src/core.js in Wave 0
    team.addTask({ id: 'T5', title: 'Another core.js edit', role: 'builder-b', priority: 'normal', targetFiles: ['src/core.js'] });

    const dag = team.computeDagWaves();
    assert.equal(dag.criticalPathDepth, 3);
    assert.ok(dag.criticalPathIds.includes('T2'));
    assert.ok(dag.criticalPathIds.includes('T3'));
    assert.ok(dag.criticalPathIds.includes('T4'));
    assert.ok(!dag.criticalPathIds.includes('T1'));

    // Ready tasks sort T2 (critical path depth=2) ahead of T1 & T5 (depth=0)
    const ready = team.getReadyTasks();
    assert.equal(ready[0].id, 'T2');

    // buildWaveDispatchPrompt marks critical path and splits conflict-free batch cleanly
    const dispatch = team.buildWaveDispatchPrompt({ isLocal: false, waveNumber: 1 });
    assert.ok(dispatch.prompt.includes('★关键路径'));
    assert.ok(dispatch.safeBatchIds.includes('T2'));
    assert.ok(dispatch.safeBatchIds.includes('T1'));
    assert.deepEqual(dispatch.deferredIds, ['T5']);

    // Claim T2 and simulate 30-minute stale lock -> reapStaleInProgress frees it back to pending
    team.claimTask('T2', 'builder-a');
    const t2 = team.getTask('T2');
    t2.updatedAt = Date.now() - 30 * 60_000;
    const reaped = team.reapStaleInProgress(20 * 60_000);
    assert.equal(reaped.length, 1);
    assert.equal(reaped[0].taskId, 'T2');
    assert.equal(team.getTask('T2').status, 'pending');
    assert.equal(team.getTask('T2').owner, null);

    // AgentTeam tool exposes reap_stale cleanly
    const tool = makeAgentTeamTool(() => team);
    const r = await tool.run({ action: 'reap_stale', stale_minutes: 15 });
    assert.match(r.content, /No stale in_progress tasks/);
});

test('v2.47.0 output-fold v2 collapses internal/vendor stack frames & modern runner noise while preserving user frames & errors', () => {
    const internalFrames = Array.from({ length: 18 }, (_, i) => `    at processTicksAndRejections (node:internal/process/task_queues:${10 + i}:5)`).join('\n');
    const vendorFrames = Array.from({ length: 14 }, (_, i) => `    at runHook (C:\\proj\\node_modules\\vitest\\dist\\chunk-${i}.js:120:9)`).join('\n');
    const raw = [
        'TypeError: Cannot read properties of undefined (reading \'id\')',
        '    at handleOrder (C:\\proj\\src\\orders.js:42:11)',
        internalFrames,
        '    at routerDispatch (C:\\proj\\src\\router.js:88:7)',
        vendorFrames,
        'FAIL test/orders.test.mjs',
        'Exit code: 1',
    ].join('\n');
    const res = foldShellOutput(raw, { command: 'npm test' });
    assert.equal(res.folded, true);
    assert.ok(res.text.includes('TypeError: Cannot read properties of undefined'), 'error headline preserved');
    assert.ok(res.text.includes('at handleOrder (C:\\proj\\src\\orders.js:42:11)'), 'user code frame preserved');
    assert.ok(res.text.includes('at routerDispatch (C:\\proj\\src\\router.js:88:7)'), 'second user code frame preserved');
    assert.ok(res.text.includes('internal/vendor stack frames folded'), 'internal/vendor frames folded');
    assert.ok(res.text.includes('FAIL test/orders.test.mjs'), 'FAIL line preserved');
});

test('v2.47.0 errorHint covers 6 new engineering & multi-agent diagnostics + context-budget & HUD wiring', () => {
    assert.match(errorHint('Bash', "fatal: Unable to create '/repo/.git/index.lock': File exists.", { shell: true }) || '', /index\.lock/);
    assert.match(errorHint('Bash', 'fatal: not a git repository (or any of the parent directories): .git', { shell: true }) || '', /git -C/);
    assert.match(errorHint('Bash', 'Error [ERR_REQUIRE_ESM]: require() of ES Module not supported', { shell: true }) || '', /"type": "module"/);
    assert.match(errorHint('Bash', 'error: externally-managed-environment (PEP 668)', { shell: true }) || '', /uv run/);
    assert.match(errorHint('Bash', 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock', { shell: true }) || '', /Docker daemon/);
    assert.match(errorHint('AgentTeam', 'CAS 认领冲突：任务 T1 已被更新至 v3 (CAS_CONFLICT)') || '', /AgentTeam\(action="status"\)/);

    const budget = analyzeContextBudget({ contextWindow: 128_000, systemPrompt: 'hello', foldSavedTokens: 420, dedupeSavedTokens: 310 });
    assert.equal(budget.foldSavedTokens, 420);
    assert.equal(budget.dedupeSavedTokens, 310);
    assert.match(budget.standard, /JANUS/);

    const mainMain = fs.readFileSync(path.join(ROOT, 'desktop/main/main.js'), 'utf8');
    const hud = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/context-hud-modal.js'), 'utf8');
    assert.match(mainMain, /const reports = runtimeReports\(a\);[\s\S]*?\.\.\.reports,/);
    assert.ok(hud.includes('audit?.toolScheduler'));
});
