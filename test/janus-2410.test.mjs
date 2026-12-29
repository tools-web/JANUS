import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Agent } from '../src/agent.js';
import { AgentTeam } from '../src/agent-team.js';
import { makeAgentTeamTool } from '../src/tools/agent-team.js';
import { makeTaskTool } from '../src/tools/agent.js';
import { TrajectoryStore, createDefaultHarnessKernel, parseRalphHandoverFields } from '../src/deepseek-harness.js';
import { activityFlow } from '../desktop/renderer/src/panel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeSilentUI() {
    return {
        text() {}, thinking() {}, endStream() {}, discardStream() {}, status() {},
        info() {}, warn() {}, error() {},
        toolStart() {}, toolEnd() {}, toolPatch() {}, toolProgress() {}, diff() {},
        todos() {}, notes() {}, trace() {},
        askPermission: async () => 'allow',
    };
}

function makeScriptedProvider(steps, model = 'deepseek-v4-pro') {
    let i = 0;
    return {
        r: { name: 'deepseek', family: 'deepseek', model, baseURL: 'https://api.deepseek.com/anthropic', contextWindow: 128_000, maxOutput: 8192 },
        async call() {
            const step = steps[Math.min(i++, steps.length - 1)];
            return typeof step === 'function' ? step() : step;
        },
    };
}

test('2.41.0 Task(team_task_id) inherits member tier model, effort & agentType from AgentTeam roster', async () => {
    const team = new AgentTeam('tier-2410', { persist: false });
    team.createTeam({ preset: 'fullstack-dev', goal: '分层调度测试' });
    // builder-a defaults to model='fast', effort='medium', agentType='worker'
    // reviewer defaults to model='inherit', effort='high', agentType='reviewer'
    team.addTask({ id: 'T1', title: '实现核心服务', role: 'builder-a', files: ['src/auth.js'] });
    team.addTask({ id: 'T2', title: '代码安全复核', role: 'reviewer', blockedBy: ['T1'] });

    const spawnedReqs = [];
    const mainProvider = makeScriptedProvider([
        {
            content: [{
                type: 'tool_use',
                id: 'call_t1',
                name: 'Task',
                input: { description: '实现 T1', prompt: '完成 auth.js', team_task_id: 'T1' },
            }],
            stopReason: 'tool_use',
            usage: { input: 200, output: 40, cacheRead: 100, cacheWrite: 0 },
        },
        {
            content: [{
                type: 'tool_use',
                id: 'call_t2',
                name: 'Task',
                input: { description: '复核 T2', prompt: '复核 auth.js', team_task_id: 'T2' },
            }],
            stopReason: 'tool_use',
            usage: { input: 220, output: 40, cacheRead: 160, cacheWrite: 0 },
        },
        {
            content: [{ type: 'text', text: '分层执行全部完成。' }],
            stopReason: 'end_turn',
            usage: { input: 240, output: 30, cacheRead: 180, cacheWrite: 0 },
        },
    ]);

    const taskTool = makeTaskTool([
        { name: 'worker', description: 'Core builder' },
        { name: 'reviewer', description: 'Code reviewer' },
        { name: 'plan', description: 'Architect' },
        { name: 'explore', description: 'Explorer' },
    ]);
    const agent = new Agent({
        provider: mainProvider,
        tools: [taskTool],
        system: 'test',
        cwd: ROOT,
        ui: makeSilentUI(),
        mode: 'yolo',
        team,
        makeSubagent: (req) => {
            spawnedReqs.push({ agentType: req.agentType, model: req.model, effort: req.effort });
            const resolvedModel = req.model === 'fast' ? 'deepseek-v4.1-flash' : 'deepseek-v4-pro';
            return new Agent({
                provider: makeScriptedProvider([{
                    content: [{ type: 'text', text: `completed by ${resolvedModel}` }],
                    stopReason: 'end_turn',
                    usage: { input: 80, output: 20, cacheRead: 0, cacheWrite: 0 },
                }], resolvedModel),
                tools: [],
                system: 'sub',
                cwd: ROOT,
                ui: makeSilentUI(),
                mode: 'yolo',
                isSubagent: true,
                effort: req.effort,
            });
        },
    });

    await agent.send('按花名册自动分层跑完 T1 和 T2');

    assert.equal(spawnedReqs.length, 2);
    assert.equal(spawnedReqs[0].agentType, 'worker');
    assert.equal(spawnedReqs[0].model, 'fast');
    assert.equal(spawnedReqs[0].effort, 'medium');

    assert.equal(spawnedReqs[1].agentType, 'reviewer');
    assert.equal(spawnedReqs[1].model, undefined); // inherit -> keep main Pro model
    assert.equal(spawnedReqs[1].effort, 'high');

    const spawns = agent.trajectory.query({ type: 'subagent.spawn' }).items;
    assert.equal(spawns.length, 2);
    assert.equal(spawns[0].data.teamTaskId, 'T1');
    assert.equal(spawns[0].data.memberTier, 'fast');
    assert.equal(spawns[1].data.teamTaskId, 'T2');
    assert.equal(spawns[1].data.memberEffort, 'high');
});

test('2.41.0 AgentTeam detects parallel wave fileConflicts and exposes add_member/retry/delete/export via tool', async () => {
    const team = new AgentTeam('conflicts-2410', { persist: false });
    const tool = makeAgentTeamTool(() => team);

    await tool.run({ action: 'create_team', preset: 'fullstack-dev', goal: '写冲突检测与工具齐备' }, { actorRole: 'captain' });

    const addMem = await tool.run({
        action: 'add_member',
        member_id: 'sec-qa',
        member_name: '安全压测员',
        role: '并发压测与越权测试',
        agent_type: 'tester',
        model: 'fast',
        effort: 'low',
    }, { actorRole: 'captain' });
    assert.match(addMem.content, /sec-qa/);

    await tool.run({ action: 'add_task', task_id: 'T1', title: '修改认证路由', role: 'builder-a', target_files: ['src/auth.js', 'src/routes.js'] }, { actorRole: 'captain' });
    const addT2 = await tool.run({ action: 'add_task', task_id: 'T2', title: '并行加限流逻辑', role: 'builder-b', target_files: ['./src\\auth.js'] }, { actorRole: 'captain' });
    assert.match(addT2.content, /Parallel File Conflict Warning/);
    assert.match(addT2.display, /写冲突/);

    const dag1 = team.computeDagWaves();
    assert.equal(dag1.fileConflicts.length, 1);
    assert.deepEqual(dag1.fileConflicts[0].taskIds, ['T1', 'T2']);
    assert.match(team.renderBoardPrompt(), /同波次文件写冲突预警/);

    // Serializing T2 behind T1 removes the parallel conflict
    await tool.run({ action: 'update_task', task_id: 'T2', blocked_by: ['T1'] }, { actorRole: 'captain' });
    assert.equal(team.computeDagWaves().fileConflicts.length, 0);

    // Fail -> retry -> delete -> export_report via LLM tool
    const t1v = team.getTask('T1').version;
    await tool.run({ action: 'claim_task', task_id: 'T1', owner: 'builder-a', expected_version: t1v }, { actorRole: 'builder-a' });
    await tool.run({ action: 'fail_task', task_id: 'T1', reason: '临时环境异常' }, { actorRole: 'builder-a' });
    const retried = await tool.run({ action: 'retry_task', task_id: 'T1', reason: '已恢复，重新排入队列' }, { actorRole: 'captain' });
    assert.match(retried.content, /ready=true/);

    const del = await tool.run({ action: 'delete_task', task_id: 'T1' }, { actorRole: 'captain' });
    assert.match(del.content, /Deleted task \[T1\]/);
    assert.equal(team.getTask('T2').blockedBy.length, 0);

    const rep = await tool.run({ action: 'export_report' }, { actorRole: 'captain' });
    assert.match(rep.content, /# 多智能体协作团队战报/);
    assert.match(rep.content, /安全压测员/);
});

test('2.41.0 parseRalphHandoverFields + pursueRalph preserve structured progress/deadEnds & HarnessPluginKernel fires all hooks + cache.drop', async () => {
    const parsed = parseRalphHandoverFields([
        '本轮定位到解析边界。',
        '- **已确认进展**：JWT 签名校验与过期时间已全部通过单测',
        '- **失败路径（如有）**：直接正则替换 Header 会破坏大小写不敏感匹配',
        '- **下一轮唯一优先突破口**：改用 Headers Map 归一键名',
        '- **结论**：`RALPH_VERDICT: CONTINUE`',
    ].join('\n'));
    assert.equal(parsed.verdict, 'CONTINUE');
    assert.match(parsed.progress, /JWT 签名校验/);
    assert.match(parsed.deadEnd, /直接正则替换 Header/);
    assert.match(parsed.nextFocus, /Headers Map/);

    // Verify HarnessPluginKernel built-in deepseek-cache-guard & custom lifecycle hooks
    const traj = new TrajectoryStore('hooks-2410', { persist: false });
    const kernel = createDefaultHarnessKernel({ trajectory: traj });
    const hookTrace = [];
    kernel.register({
        id: 'test-lifecycle-spy',
        name: 'Lifecycle Spy',
        hooks: {
            beforeRequest: (p) => { hookTrace.push(`beforeRequest:${p.model}`); return p; },
            afterResponse: (p) => { hookTrace.push(`afterResponse:${p.model}`); return p; },
            beforeTool: (p) => { hookTrace.push(`beforeTool:${p.toolName}`); return p; },
            afterTool: (p) => { hookTrace.push(`afterTool:${p.toolName}`); return p; },
        },
    });

    const team = new AgentTeam('ralph-2410', { persist: false });
    team.initRalph({ goal: '收敛所有测试', maxRounds: 3 });

    let round = 0;
    const echoTool = {
        name: 'EchoCheck',
        description: 'echo',
        schema: { type: 'object', properties: { msg: { type: 'string' } } },
        readOnly: true,
        run: async (i) => ({ content: String(i.msg || 'ok') }),
    };
    const provider = makeScriptedProvider([
        // Round 1: warm cache 80%, tool call + CONTINUE with structured dead end
        () => ({
            content: [{ type: 'tool_use', id: 'tc1', name: 'EchoCheck', input: { msg: 'probe' } }],
            stopReason: 'tool_use',
            usage: { input: 200, output: 30, cacheRead: 800, cacheWrite: 0 },
        }),
        () => {
            round++;
            return {
                content: [{
                    type: 'text',
                    text: '**已确认进展**：复现失败样例\n**失败路径（如有）**：暴力修改超时阈值无效\n**结论**：RALPH_VERDICT: CONTINUE',
                }],
                stopReason: 'end_turn',
                // Cache drops 80% -> 10% (70pt drop!) -> deepseek-cache-guard should emit cache.drop!
                usage: { input: 900, output: 40, cacheRead: 100, cacheWrite: 0 },
            };
        },
        // Round 2: PASS
        () => {
            round++;
            return {
                content: [{
                    type: 'text',
                    text: '**已确认进展**：根因已修复且回归全绿\n**结论**：RALPH_VERDICT: PASS',
                }],
                stopReason: 'end_turn',
                usage: { input: 150, output: 40, cacheRead: 850, cacheWrite: 0 },
            };
        },
    ]);

    const agent = new Agent({
        provider,
        tools: [echoTool],
        system: 'test',
        cwd: ROOT,
        ui: makeSilentUI(),
        mode: 'yolo',
        team,
        trajectory: traj,
        harnessKernel: kernel,
    });

    await agent.send('开始 Ralph 收敛');

    assert.equal(round, 2);
    assert.equal(team.state.ralph.status, 'converged');
    assert.ok(team.state.ralph.deadEnds.some(d => d.includes('暴力修改超时阈值无效')), 'Ralph should preserve extracted deadEnd');
    assert.ok(team.state.ralph.confirmedProgress.some(p => p.includes('复现失败样例')), 'Ralph should preserve extracted progress');

    assert.ok(hookTrace.some(x => x.startsWith('beforeRequest:')), 'beforeRequest hook fired');
    assert.ok(hookTrace.some(x => x.startsWith('afterResponse:')), 'afterResponse hook fired');
    assert.ok(hookTrace.includes('beforeTool:EchoCheck'), 'beforeTool hook fired');
    assert.ok(hookTrace.includes('afterTool:EchoCheck'), 'afterTool hook fired');

    const drops = traj.query({ type: 'cache.drop' }).items;
    assert.equal(drops.length, 1, 'deepseek-cache-guard emitted cache.drop warning on 80%->10% drop');
    assert.equal(drops[0].data.dropPct, 70);
});

test('2.41.0 Desktop IPC, Team Workbench bugfix/polish, ActivityFlow mapping & version parity', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.version, /^2\.(?:41|4[2-9]|[5-9]\d)\.\d+$/);

    const mainIpc = fs.readFileSync(path.join(ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    assert.ok(mainIpc.includes("'team.updateMember'"), 'IPC team.updateMember registered');

    const twJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'team-workbench-modal.js'), 'utf8');
    assert.match(twJs, /promptDialog/, 'Reject action uses promptDialog for real review feedback');
    assert.match(twJs, /team\.updateMember/, 'Roster supports live member tier/effort toggle');
    assert.match(twJs, /downloadTextFile/, 'Supports direct .md/.jsonl file download');
    assert.match(twJs, /tw-conflict-bar/, 'Renders parallel file-conflict warning bar');
    assert.equal((twJs.match(/导出战报/g) || []).length, 0, 'Duplicate 导出战报 button inside review card removed');

    // ActivityFlow maps AgentTeam -> team and RalphCheck -> ralph
    const flow = activityFlow([
        { id: '1', kind: 'tool', name: 'AgentTeam', label: '组建团队', status: 'done' },
        { id: '2', kind: 'tool', name: 'Read', label: 'src/a.js', status: 'done' },
        { id: '3', kind: 'tool', name: 'RalphCheck', label: 'npm test', status: 'done' },
    ], false);
    assert.ok(flow && flow.steps.length === 3);
    assert.equal(flow.steps[0].kind, 'team');
    assert.equal(flow.steps[2].kind, 'ralph');
});
