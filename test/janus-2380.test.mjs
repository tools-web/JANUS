import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_MODEL, PRESETS, allProfiles } from '../src/config.js';
import { agentDirs, loadMemoryOn, skillDirs } from '../src/prompt.js';
import { localHost } from '../src/host.js';
import {
    HarnessPluginKernel,
    TrajectoryStore,
    advanceRalphState,
    buildRalphHandover,
    buildRalphRoundPrompt,
    buildSubagentForkContext,
    createDefaultHarnessKernel,
    createRalphState,
    estimateDeepSeekCacheSavings,
    isDeepSeekProfile,
    parseRalphVerdict,
    synthesizeTrajectoryFromMessages,
} from '../src/deepseek-harness.js';
import { AgentTeam, TEAM_PRESETS } from '../src/agent-team.js';
import { makeAgentTeamTool } from '../src/tools/agent-team.js';
import { BUILTIN_WORKFLOWS, newRun, normalize, runWorkflow, stepMessage } from '../src/workflow.js';
import { recommendWorkflows } from '../src/workflow-router.js';
import { Agent } from '../src/agent.js';
import { makeTaskTool } from '../src/tools/agent.js';
import { subagentTools } from '../src/tools/index.js';
import { detectImports } from '../desktop/main/importer.js';
import { CODING_WORKFLOW_IDS, FLAG_FIRST_SECURITY_WORKFLOW_IDS } from '../desktop/renderer/src/workspace-mode.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2380-'));

test.after(() => {
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { }
});

test('2.38.0 removes Claude collaboration and makes DeepSeek first-class default', async () => {
    assert.equal(DEFAULT_MODEL, 'deepseek-v4-pro');
    assert.equal(PRESETS[0].group, 'DeepSeek');
    assert.equal(PRESETS[0].name, 'deepseek');
    assert.ok(!PRESETS.some(p => p.group === 'Claude' || /claude/i.test(p.name || '')), 'PRESETS must not include Claude presets');

    const builtins = allProfiles({});
    assert.ok(builtins.deepseek, 'builtin deepseek profile should exist');
    assert.ok(builtins['deepseek-openai'], 'builtin deepseek-openai profile should exist');
    assert.equal(builtins.claude, undefined, 'builtin claude profile must be removed');

    const projDir = fs.mkdtempSync(path.join(scratch, 'proj-'));
    fs.writeFileSync(path.join(projDir, 'CLAUDE.md'), '# should be ignored', 'utf8');
    fs.writeFileSync(path.join(projDir, 'DEEPSEEK.md'), '# deepseek rules', 'utf8');
    fs.writeFileSync(path.join(projDir, 'SOLO.md'), '# solo rules', 'utf8');
    const host = localHost();
    const mem = await loadMemoryOn(host, projDir);
    const loadedNames = mem.map(f => path.basename(f.path));
    assert.ok(!loadedNames.includes('CLAUDE.md'), 'CLAUDE.md must not be loaded');
    assert.ok(loadedNames.includes('DEEPSEEK.md'), 'DEEPSEEK.md should be loaded');
    assert.ok(loadedNames.includes('SOLO.md'), 'SOLO.md should be loaded');

    for (const d of [...skillDirs(projDir), ...agentDirs(projDir)]) {
        assert.ok(!String(d).toLowerCase().includes('.claude'), `must not scan .claude directory: ${d}`);
    }

    const importers = detectImports();
    assert.ok(!importers.some(x => /claude|codex/i.test(x.id || x.source || '')), 'importer must not include Claude Code or Codex');
});

test('2.38.0 DeepSeek Harness TrajectoryStore, HarnessPluginKernel, Ralph loop & subagent_fork', async () => {
    const home = fs.mkdtempSync(path.join(scratch, 'home-'));
    const store = new TrajectoryStore('sid-test-1', { home, persist: true });
    store.append({ type: 'turn.start', actor: 'user', turnIndex: 0, summary: '排查内存泄漏 sk-ant-secret12345678901234567890' });
    store.append({
        type: 'llm.response',
        actor: 'captain',
        summary: 'deepseek-v4-pro response',
        data: { model: 'deepseek-v4-pro', inputTokens: 1000, cacheReadTokens: 9000, outputTokens: 300 },
    });
    store.append({ type: 'tool.end', actor: 'captain', status: 'error', ms: 42, summary: 'Bash failed' });

    // Secret redaction & JSONL reload persistence
    assert.ok(!store.events[0].summary.includes('sk-ant-secret12345678901234567890'));
    const reloaded = TrajectoryStore.load('sid-test-1', { home });
    assert.equal(reloaded.events.length, 3);
    assert.equal(reloaded.stats().avgCacheHitPct, 90);
    assert.equal(reloaded.stats().toolErrors, 1);
    assert.equal(reloaded.query({ status: 'error' }).total, 1);
    assert.match(reloaded.exportMarkdown('Demo'), /前缀缓存命中率: \*\*90%\*\*/);
    assert.equal(reloaded.exportJsonl().trim().split('\n').length, 3);

    // Synthesize fallback from legacy messages
    const synth = synthesizeTrajectoryFromMessages('legacy-1', [
        { role: 'user', content: [{ type: 'text', text: 'hello' }], ts: 1000 },
        { role: 'assistant', model: 'deepseek-v4-pro', content: [{ type: 'tool_use', id: 'c1', name: 'Task', input: { fork_context: true, subagent_type: 'explore', description: 'scan' } }], ts: 2000 },
    ], { input: 200, cacheRead: 800, output: 100 });
    assert.ok(synth.events.some(e => e.type === 'subagent.fork'));
    assert.equal(synth.stats().avgCacheHitPct, 80);

    // Reversible HarnessPluginKernel
    let disposed = false;
    const kernel = createDefaultHarnessKernel({ trajectory: store });
    const unregister = kernel.register({
        id: 'custom-tagger',
        name: '自定义标注插件',
        hooks: { beforeRequest: (p) => ({ ...p, tagged: true }) },
        dispose: () => { disposed = true; },
    });
    const out1 = await kernel.runHook('beforeRequest', { a: 1 });
    assert.equal(out1.tagged, true);
    kernel.setEnabled('custom-tagger', false);
    const out2 = await kernel.runHook('beforeRequest', { a: 2 });
    assert.equal(out2.tagged, undefined);
    unregister();
    assert.equal(disposed, true);
    assert.ok(!kernel.list().some(p => p.id === 'custom-tagger'));

    // Ralph loop handover & verdict parsing
    const ralph = createRalphState({ goal: '让单测全绿', checkCommand: 'npm test', maxRounds: 3 });
    const p1 = buildRalphRoundPrompt(ralph, 1);
    assert.match(p1, /第 1\/3 轮/);
    assert.equal(parseRalphVerdict('done\nRALPH_VERDICT: PASS'), 'PASS');
    assert.equal(parseRalphVerdict('RALPH_VERDICT: CONTINUE'), 'CONTINUE');
    advanceRalphState(ralph, { summary: '第1轮定位到类型问题', passed: false, checkOutput: 'FAIL test/a.mjs', deadEnd: '不要改解析器正则', progress: '已修复 B 模块' });
    assert.equal(ralph.status, 'active');
    const hand = buildRalphHandover(ralph);
    assert.match(hand, /不要改解析器正则/);
    assert.match(hand, /FAIL test\/a\.mjs/);
    advanceRalphState(ralph, { summary: '已修复', passed: true });
    assert.equal(ralph.status, 'converged');

    // subagent_fork context builder & cache savings
    const forkCtx = buildSubagentForkContext({
        messages: [{ role: 'user', content: [{ type: 'text', text: '重构路由模块' }] }],
        notesText: '- 已确认入口在 src/router.js',
        deadEndBrief: '- 避免修改旧缓存键',
        teamSummary: '## 协作团队：全栈工程',
        readFiles: ['src/router.js'],
    });
    assert.match(forkCtx, /<inherited-parent-context>/);
    assert.match(forkCtx, /src\/router\.js/);
    assert.equal(isDeepSeekProfile({ family: 'deepseek', model: 'deepseek-v4-pro' }), true);
    const sav = estimateDeepSeekCacheSavings({ input: 100_000, cacheRead: 900_000 }, 'deepseek-v4-pro');
    assert.equal(sav.hitPct, 90);
    assert.ok(sav.savedUsd > 1.0);
});

test('2.38.0 AgentTeam DAG, cycle detection, CAS optimistic lock, mailbox, review gate & local guardrail', async () => {
    const home = fs.mkdtempSync(path.join(scratch, 'team-'));
    assert.equal(TEAM_PRESETS.length, 4);
    const team = new AgentTeam('sid-team', { home, persist: true });
    team.createTeam({ preset: 'fullstack-dev', goal: '交付新模块' });
    const t1 = team.addTask({ id: 'T1', title: '架构设计', role: 'architect', agentType: 'plan', priority: 'high' });
    const t2 = team.addTask({ id: 'T2', title: '核心实现', role: 'builder-a', agentType: 'worker', blockedBy: ['T1'] });
    const t3 = team.addTask({ id: 'T3', title: '测试验证', role: 'tester', agentType: 'tester', blockedBy: ['T2'] });

    // Cycle detection
    assert.throws(() => team.addTask({ id: 'T4', title: '自环', blockedBy: ['T4'] }), /依赖环/);
    assert.throws(() => team.updateTask('T1', { blockedBy: ['T3'] }), /依赖环/);

    // Only T1 is READY initially
    assert.deepEqual(team.getReadyTasks().map(t => t.id), ['T1']);
    assert.throws(() => team.claimTask('T2', 'builder-a', t2.version), /前置依赖/);

    // CAS optimistic lock
    const claimed = team.claimTask('T1', 'architect', t1.version);
    assert.equal(claimed.status, 'in_progress');
    assert.equal(claimed.version, 2);
    assert.throws(() => team.claimTask('T1', 'builder-a', 1), err => err.code === 'CAS_CONFLICT');

    // Review gate & reject → rework → complete → auto-unblock T2
    team.submitForReview('T1', { actor: 'architect', summary: '接口文档已完成', reviewer: 'reviewer' });
    assert.equal(team.getTask('T1').status, 'review');
    assert.ok(team.readMailbox('reviewer').some(m => m.kind === 'review_request' && m.taskId === 'T1'));

    team.rejectTask('T1', { reviewer: 'reviewer', reason: '补充错误码契约' });
    assert.equal(team.getTask('T1').status, 'pending');
    team.claimTask('T1', 'architect', team.getTask('T1').version);
    const { newlyUnblocked } = team.completeTask('T1', { actor: 'architect', summary: '已补齐契约' });
    assert.deepEqual(newlyUnblocked.map(t => t.id), ['T2']);

    // Mailbox broadcast & read receipt
    team.sendMessage({ from: 'captain', to: 'all', kind: 'handoff', content: 'T1 完成，开始并行实现 T2', taskId: 'T2' });
    const unreadBefore = team.readMailbox('builder-a', { unreadOnly: true });
    assert.ok(unreadBefore.length >= 1);
    team.readMailbox('builder-a', { unreadOnly: true, markAsRead: true });
    assert.equal(team.readMailbox('builder-a', { unreadOnly: true }).length, 0);

    // Persistence reload
    const reloaded = AgentTeam.load('sid-team', { home });
    assert.equal(reloaded.getTask('T1').status, 'completed');
    assert.deepEqual(reloaded.getReadyTasks().map(t => t.id), ['T2']);

    // AgentTeam tool & local single-slot guardrail
    const tool = makeAgentTeamTool(() => reloaded, { isLocal: () => true });
    const statusOut = await tool.run({ action: 'status' }, { actorRole: 'captain' });
    assert.match(statusOut.content, /Local Single-Slot Guardrail/);
    assert.match(statusOut.content, /T2/);

    // Teammate subagents receive AgentTeam tool automatically
    const subAllowed = subagentTools([tool, { name: 'Read' }, { name: 'Task' }], { name: 'worker', tools: ['Read'] });
    assert.ok(subAllowed.some(t => t.name === 'AgentTeam'), 'subagentTools must expose AgentTeam to teammates');
    assert.ok(!subAllowed.some(t => t.name === 'Task'), 'subagentTools must keep Task parent-only');
});

test('2.38.0 workflows support team/ralph steps, forkContext, DeepSeek built-ins & routing', async () => {
    const ids = new Set(BUILTIN_WORKFLOWS.map(w => w.id));
    for (const id of ['deepseek-agent-team', 'ralph-iterative-fix', 'deepseek-deep-architect']) {
        assert.ok(ids.has(id), `BUILTIN_WORKFLOWS missing ${id}`);
        assert.ok(CODING_WORKFLOW_IDS.has(id), `CODING_WORKFLOW_IDS missing ${id}`);
        assert.ok(!FLAG_FIRST_SECURITY_WORKFLOW_IDS.has(id), `Flag-First security view must stay untouched by ${id}`);
    }

    // stepMessage for team (cloud vs local) and parallel forkContext
    const teamWf = BUILTIN_WORKFLOWS.find(w => w.id === 'deepseek-agent-team');
    const cloudMsg = stepMessage(teamWf, teamWf.steps[0], 0, { '任务目标': '构建缓存层' });
    assert.match(cloudMsg.text, /AgentTeam\(action="create_team"/);
    assert.match(cloudMsg.text, /fork_context: true/);
    const localMsg = stepMessage(teamWf, teamWf.steps[0], 0, { '任务目标': '构建缓存层' }, x => x, { selfOnly: true });
    assert.match(localMsg.text, /禁止同时并发派发多个 Task/);

    const archWf = BUILTIN_WORKFLOWS.find(w => w.id === 'deepseek-deep-architect');
    const forkMsg = stepMessage(archWf, archWf.steps[0], 0, { '设计主题': '异步调度器' });
    assert.match(forkMsg.text, /fork_context: true/);

    // End-to-end Ralph workflow convergence on round 2 via deterministic checkCommand
    const ralphWf = normalize({
        id: 'test-ralph',
        name: 'Test Ralph',
        steps: [{ id: 'loop', kind: 'ralph', title: '迭代修复', goal: '修复单测', checkCommand: 'npm test', maxRounds: 4 }],
    });
    const run = newRun(ralphWf, {});
    const sentPrompts = [];
    let checkAttempt = 0;
    const result = await runWorkflow(run, {
        stopped: () => false,
        update: () => { },
        notice: () => { },
        send: async (text) => {
            sentPrompts.push(text);
            return { text: `round ${sentPrompts.length} fix done` };
        },
        run: async () => {
            checkAttempt++;
            return checkAttempt === 1
                ? { code: 1, output: 'AssertionError: expected 2 to equal 3' }
                : { code: 0, output: 'all tests passed' };
        },
    });
    assert.equal(result, 'done');
    assert.equal(sentPrompts.length, 2);
    assert.match(sentPrompts[1], /AssertionError: expected 2 to equal 3/);
    assert.equal(run.ralph.status, 'converged');
    assert.equal(run.ralph.round, 2);

    // Workflow router recommendations
    const recTeam = recommendWorkflows('请组建多智能体协作团队攻坚完成登录模块重构', BUILTIN_WORKFLOWS, { workspaceMode: 'work', isLocal: false });
    assert.equal(recTeam[0]?.id, 'deepseek-agent-team');
    const recRalph = recommendWorkflows('启动 Ralph 持续迭代修复直到测试通过', BUILTIN_WORKFLOWS, { workspaceMode: 'work', isLocal: false });
    assert.equal(recRalph[0]?.id, 'ralph-iterative-fix');
});

test('2.38.0 Agent wires trajectory, subagent_fork & Desktop UI/IPC surfaces cleanly', async () => {
    const taskTool = makeTaskTool([{ name: 'explore', description: 'Explore codebase' }]);
    assert.ok(taskTool.schema.properties.fork_context, 'Task schema must define fork_context');

    let capturedPrompt = '';
    const noopUi = {
        text() { }, thinking() { }, endStream() { }, discardStream() { },
        toolStart() { }, toolEnd() { }, toolProgress() { }, diff() { },
        todos() { }, status() { }, info() { }, warn() { }, error() { },
        askPermission: async () => 'allow',
    };
    const parent = new Agent({
        provider: {
            r: { name: 'deepseek', family: 'deepseek', type: 'openai', model: 'deepseek-v4-pro', contextWindow: 128_000 },
            call: async () => ({ content: [{ type: 'text', text: 'ok' }], stopReason: 'end_turn', usage: { input: 100, cacheRead: 900, output: 50 } }),
        },
        tools: [taskTool],
        system: 'SYS',
        cwd: scratch,
        ui: noopUi,
        mode: 'yolo',
        makeSubagent: () => new Agent({
            provider: {
                r: { name: 'deepseek', family: 'deepseek', type: 'openai', model: 'deepseek-v4.1-flash', contextWindow: 128_000 },
                call: async (req) => {
                    capturedPrompt = req.messages.map(m => m.content.map(b => b.text || '').join('')).join('\n');
                    return { content: [{ type: 'text', text: 'sub done' }], stopReason: 'end_turn', usage: { input: 50, cacheRead: 0, output: 20 } };
                },
            },
            tools: [],
            system: 'SUB',
            cwd: scratch,
            ui: noopUi,
            mode: 'yolo',
            isSubagent: true,
        }),
    });
    await parent.send('分析 src/config.js');
    assert.ok(parent.trajectory.events.some(e => e.type === 'turn.start'));
    assert.ok(parent.trajectory.events.some(e => e.type === 'llm.response'));
    assert.equal(parent.lastCacheSavings.hitPct, 90);

    const subRes = await parent.runSubagent({ prompt: '继续深挖', description: 'deep scan', agentType: 'explore', forkContext: true }, new AbortController().signal, { id: 'tc-1', input: {} });
    assert.equal(subRes.status, 'done');
    assert.match(capturedPrompt, /<inherited-parent-context>/);
    assert.match(capturedPrompt, /分析 src\/config\.js/);
    assert.ok(parent.trajectory.events.some(e => e.type === 'subagent.fork'));

    // Desktop IPC & UI wiring checks
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.version, /^2\.(?:3[89]|[4-9]\d)\.\d+$/);
    const html = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'index.html'), 'utf8');
    assert.match(html, /team-workbench\.css/);
    const mainJs = fs.readFileSync(path.join(ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    for (const ch of ["'team.get'", "'team.create'", "'team.dispatchReady'", "'trajectory.query'", "'trajectory.export'", "'trajectory.forkTurn'", "'ralph.start'"])
        assert.ok(mainJs.includes(ch), `desktop/main/main.js missing IPC channel ${ch}`);
    const rendMain = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'main.js'), 'utf8');
    for (const token of ['openTeamWorkbenchModal', 'teamPill', 'cachePill', "cmd[1] === 'team'", "cmd[1] === 'ralph'", "cmd[1] === 'trajectory'", "e.key.toLowerCase() === 't'", "e.key.toLowerCase() === 'j'"])
        assert.ok(rendMain.includes(token), `desktop/renderer/src/main.js missing ${token}`);
    const settingsJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'settings.js'), 'utf8');
    assert.match(settingsJs, /DeepSeek Harness 深度适配快捷配置/);
    assert.match(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'), /^## 2\.38\.0\b/m);
});
