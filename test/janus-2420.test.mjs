import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Agent } from '../src/agent.js';
import { AgentTeam } from '../src/agent-team.js';
import { makeAgentTeamTool } from '../src/tools/agent-team.js';
import { makeTaskTool } from '../src/tools/agent.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeSilentUI(notices = []) {
    return {
        text() {}, thinking() {}, endStream() {}, discardStream() {}, status() {},
        info(m) { notices.push(`info:${m}`); },
        warn(m) { notices.push(`warn:${m}`); },
        error(m) { notices.push(`error:${m}`); },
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

test('2.42.0 Agent.pursueTeam autonomously advances multi-wave DAG (Wave 1 -> Wave 2) until all tasks complete', async () => {
    const team = new AgentTeam('autowave-2420', { persist: false });
    team.createTeam({ preset: 'fullstack-dev', goal: '全自动多波次交付', autoAdvance: true, maxAutoWaves: 5 });
    team.addTask({ id: 'T1', title: '接口契约', role: 'architect' });
    team.addTask({ id: 'T2', title: '核心逻辑', role: 'builder-a', blockedBy: ['T1'] });
    team.addTask({ id: 'T3', title: '单元测试', role: 'tester', blockedBy: ['T1'] });

    const notices = [];
    const ui = makeSilentUI(notices);
    const taskTool = makeTaskTool([
        { name: 'plan', description: 'Architect' },
        { name: 'worker', description: 'Builder' },
        { name: 'tester', description: 'Tester' },
    ]);

    // Turn 1: captain executes Wave 1 (T1) and stops to report — pursueTeam should automatically dispatch Wave 2 (T2, T3)!
    const provider = makeScriptedProvider([
        {
            content: [{ type: 'tool_use', id: 'c_t1', name: 'Task', input: { description: '做 T1', prompt: '完成契约', team_task_id: 'T1' } }],
            stopReason: 'tool_use',
            usage: { input: 200, output: 30, cacheRead: 0, cacheWrite: 0 },
        },
        {
            content: [{ type: 'text', text: 'Wave 1 (T1) 已完成，汇报阶段结果。' }],
            stopReason: 'end_turn',
            usage: { input: 220, output: 30, cacheRead: 180, cacheWrite: 0 },
        },
        // Autonomous Wave 2 dispatched by pursueTeam: captain executes T2 & T3 in parallel
        {
            content: [
                { type: 'tool_use', id: 'c_t2', name: 'Task', input: { description: '做 T2', prompt: '实现逻辑', team_task_id: 'T2' } },
                { type: 'tool_use', id: 'c_t3', name: 'Task', input: { description: '做 T3', prompt: '编写单测', team_task_id: 'T3' } },
            ],
            stopReason: 'tool_use',
            usage: { input: 260, output: 45, cacheRead: 220, cacheWrite: 0 },
        },
        {
            content: [{ type: 'text', text: 'Wave 2 (T2, T3) 全部交付完成。' }],
            stopReason: 'end_turn',
            usage: { input: 280, output: 30, cacheRead: 240, cacheWrite: 0 },
        },
    ]);

    const agent = new Agent({
        provider,
        tools: [taskTool],
        system: 'SYS',
        cwd: ROOT,
        ui,
        mode: 'yolo',
        team,
        makeSubagent: () => new Agent({
            provider: makeScriptedProvider([{
                content: [{ type: 'text', text: 'subtask done' }],
                stopReason: 'end_turn',
                usage: { input: 40, output: 15, cacheRead: 0, cacheWrite: 0 },
            }], 'deepseek-v4.1-flash'),
            tools: [],
            system: 'SUB',
            cwd: ROOT,
            ui,
            mode: 'yolo',
            isSubagent: true,
        }),
    });

    await agent.send('启动多波次团队交付');

    const snap = team.snapshot();
    assert.equal(snap.stats.completed, 3);
    assert.equal(snap.stats.progressPct, 100);
    assert.equal(snap.autoAdvance, false, 'autoAdvance auto-clears once all DAG tasks complete');
    assert.equal(snap.autoWaveCount, 1, 'pursueTeam automatically ran Wave 2 after Wave 1 finished');
    assert.ok(notices.some(n => n.includes('全自动推进完成')), 'notifies user upon full DAG convergence');
});

test('2.42.0 Agent.pursueTeam pauses cleanly on review gate and triggers anti-spin stall brake if wave makes zero progress', async () => {
    // 1. Stall brake: READY task never claimed/completed across auto-wave
    const stallTeam = new AgentTeam('stall-2420', { persist: false });
    stallTeam.createTeam({ preset: 'fullstack-dev', autoAdvance: true });
    stallTeam.addTask({ id: 'T1', title: '未推进任务', role: 'builder-a' });
    const stallNotices = [];
    const stallAgent = new Agent({
        provider: makeScriptedProvider([
            { content: [{ type: 'text', text: '我先观望一下。' }], stopReason: 'end_turn', usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 } },
            { content: [{ type: 'text', text: '还是观望一下。' }], stopReason: 'end_turn', usage: { input: 60, output: 10, cacheRead: 40, cacheWrite: 0 } },
        ]),
        tools: [],
        system: 'SYS',
        cwd: ROOT,
        ui: makeSilentUI(stallNotices),
        mode: 'yolo',
        team: stallTeam,
    });
    await stallAgent.send('推进团队');
    assert.equal(stallTeam.state.autoAdvance, false, 'stall brake disables autoAdvance');
    assert.ok(stallNotices.some(n => n.includes('停滞')), 'warns user about stalled wave');

    // 2. Review gate pause: task moves to review -> pursueTeam pauses cleanly for human approval
    const revTeam = new AgentTeam('review-2420', { persist: false });
    revTeam.createTeam({ preset: 'fullstack-dev', autoAdvance: true });
    const t1 = revTeam.addTask({ id: 'T1', title: '待审改动', role: 'builder-a' });
    revTeam.addTask({ id: 'T2', title: '上线部署', role: 'builder-b', blockedBy: ['T1'] });
    revTeam.claimTask('T1', 'builder-a', t1.version);
    revTeam.submitForReview('T1', { actor: 'builder-a', summary: '请审查' });
    const revNotices = [];
    const revAgent = new Agent({
        provider: makeScriptedProvider([
            { content: [{ type: 'text', text: '已送审。' }], stopReason: 'end_turn', usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 } },
        ]),
        tools: [],
        system: 'SYS',
        cwd: ROOT,
        ui: makeSilentUI(revNotices),
        mode: 'yolo',
        team: revTeam,
    });
    await revAgent.send('检查状态');
    assert.equal(revTeam.state.autoAdvance, false);
    assert.ok(revNotices.some(n => n.includes('交叉复核')), 'notifies that auto-wave paused for review');
});

test('2.42.0 buildWaveDispatchPrompt, renderWaveTopologyText & AgentTeam tool set_auto_advance work cleanly', async () => {
    const team = new AgentTeam('prompt-2420', { persist: false });
    const tool = makeAgentTeamTool(() => team);
    await tool.run({ action: 'create_team', preset: 'fullstack-dev', goal: '波次测试', auto_advance: true, max_waves: 6 }, { actorRole: 'captain' });
    assert.equal(team.state.autoAdvance, true);
    assert.equal(team.state.maxAutoWaves, 6);

    team.addTask({ id: 'T1', title: '改 A', role: 'builder-a', files: ['src/shared.js'] });
    team.addTask({ id: 'T2', title: '改 B', role: 'builder-b', files: ['src/shared.js'] });
    team.addTask({ id: 'T3', title: '汇总测试', role: 'tester', blockedBy: ['T1', 'T2'] });

    const wave = team.buildWaveDispatchPrompt({ isLocal: false, waveNumber: 1 });
    assert.equal(wave.ready.length, 2);
    assert.equal(wave.conflicts.length, 1);
    assert.match(wave.prompt, /同波次文件写冲突提醒/);
    assert.match(wave.prompt, /team_task_id/);

    const ascii = team.renderWaveTopologyText();
    assert.match(ascii, /Wave 1:/);
    assert.match(ascii, /Wave 2:/);
    assert.match(ascii, /同波次文件写冲突/);

    const off = await tool.run({ action: 'set_auto_advance', auto_advance: false }, { actorRole: 'captain' });
    assert.match(off.content, /DISABLED/);
    assert.equal(team.state.autoAdvance, false);
});

test('2.42.0 Desktop IPC, Workbench inline CAS editor, docked Team card, CLI /team parity & version 2.42.0', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.version, /^2\.(?:42|4[3-9]|[5-9]\d)\.\d+$/);

    const mainIpc = fs.readFileSync(path.join(ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    assert.ok(mainIpc.includes("'team.setAutoAdvance'"), 'IPC team.setAutoAdvance registered');

    const twJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'team-workbench-modal.js'), 'utf8');
    assert.match(twJs, /team\.setAutoAdvance/, 'Workbench controls auto-wave toggle');
    assert.match(twJs, /team\.updateTask/, 'Workbench supports inline CAS task editor');
    assert.match(twJs, /全自动跑完/, 'Workbench provides 1-click auto-run all waves');
    assert.match(twJs, /\['cache',\s*'缓存断层'\]/, 'Trajectory adds cache-drop filter chip');

    const panelJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'panel.js'), 'utf8');
    assert.match(panelJs, /team\.setAutoAdvance/, 'Docked team card supports stopping auto-wave');
    assert.match(panelJs, /fileConflicts/, 'Docked team card surfaces file conflict count');

    const cliJs = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
    assert.match(cliJs, /renderWaveTopologyText/);
    assert.match(cliJs, /buildWaveDispatchPrompt/);
    assert.match(cliJs, /exportReportMarkdown/);
    assert.match(cliJs, /diagnoseDeepSeekCache/);
});
