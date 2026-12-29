import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Agent } from '../src/agent.js';
import { AgentTeam } from '../src/agent-team.js';
import { makeTaskTool } from '../src/tools/agent.js';
import { FLOW_KIND } from '../desktop/renderer/src/flow.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2400-'));

test.after(() => {
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { }
});

const noopUi = {
    text() { }, thinking() { }, endStream() { }, discardStream() { },
    toolStart() { }, toolEnd() { }, toolProgress() { }, diff() { },
    todos() { }, status() { }, info() { }, warn() { }, error() { },
    askPermission: async () => 'allow',
};

test('2.40.0 Task(team_task_id) auto-claims via CAS, injects upstream outputs, auto-completes & unblocks downstream DAG waves', async () => {
    const taskTool = makeTaskTool([{ name: 'worker', description: 'Build module' }, { name: 'plan', description: 'Design' }]);
    assert.ok(taskTool.schema.properties.team_task_id, 'Task schema must define team_task_id');
    assert.ok(taskTool.schema.properties.team_require_review, 'Task schema must define team_require_review');

    const capturedPrompts = [];
    const parent = new Agent({
        provider: {
            r: { name: 'deepseek', family: 'deepseek', type: 'openai', model: 'deepseek-v4-pro', contextWindow: 128_000 },
            call: async () => ({ content: [{ type: 'text', text: 'captain ok' }], stopReason: 'end_turn', usage: { input: 50, cacheRead: 0, output: 10 } }),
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
                    const txt = req.messages.map(m => m.content.map(b => b.text || '').join('')).join('\n');
                    capturedPrompts.push(txt);
                    return { content: [{ type: 'text', text: 'Implemented interface contract v1' }], stopReason: 'end_turn', usage: { input: 30, cacheRead: 0, output: 15 } };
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

    parent.team.createTeam({ preset: 'fullstack-dev', goal: '构建限流中间件' });
    parent.team.addTask({ id: 'T1', title: '定义接口契约', role: 'architect', agentType: 'plan' });
    parent.team.addTask({ id: 'T2', title: '实现核心限流器', role: 'builder-a', agentType: 'worker', blockedBy: ['T1'] });
    parent.team.sendMessage({ from: 'captain', to: 'builder-a', kind: 'handoff', content: '优先使用滑动窗口算法', taskId: 'T2' });

    // Running blocked T2 before T1 must fail fast before spawning LLM
    await assert.rejects(
        () => parent.runSubagent({ prompt: '实现 T2', description: 'T2', agentType: 'worker', teamTaskId: 'T2' }, new AbortController().signal, { id: 'c-blocked', input: {} }),
        /前置依赖/,
    );

    // Running T1 auto-claims, completes, and reports T2 newly unblocked!
    const res1 = await parent.runSubagent({ prompt: '完成架构设计', description: 'T1', agentType: 'plan', teamTaskId: 'T1' }, new AbortController().signal, { id: 'c1', input: {} });
    assert.equal(res1.status, 'done');
    assert.equal(parent.team.getTask('T1').status, 'completed');
    assert.match(res1.text, /AgentTeam Auto-Sync: Task T1 completed/);
    assert.match(res1.text, /newly unblocked READY tasks: T2/);

    // Running T2 with teamRequireReview: true injects T1 summary + mailbox and moves T2 to review!
    const res2 = await parent.runSubagent({ prompt: '开始实现', description: 'T2', agentType: 'worker', teamTaskId: 'T2', teamRequireReview: true }, new AbortController().signal, { id: 'c2', input: {} });
    assert.equal(res2.status, 'done');
    assert.match(capturedPrompts[1], /<team-task-assignment task_id="T2"/);
    assert.match(capturedPrompts[1], /Implemented interface contract v1/);
    assert.match(capturedPrompts[1], /优先使用滑动窗口算法/);
    assert.equal(parent.team.getTask('T2').status, 'review');
    assert.match(res2.text, /Task T2 moved to review/);
    assert.ok(parent.team.readMailbox('reviewer').some(m => m.kind === 'review_request' && m.taskId === 'T2'));
});

test('2.40.0 AgentTeam supports addMember, retryTask, deleteTask cleanup & exportReportMarkdown', () => {
    const team = new AgentTeam('ops-2400', { persist: false });
    team.createTeam({ preset: 'security-raid', goal: '安全评估' });
    const m = team.addMember({ name: '协议逆向手', role: '私有二进制协议解析', agentType: 'reverse', model: 'inherit' });
    assert.equal(m.agentType, 'reverse');
    assert.throws(() => team.addMember({ id: m.id, name: '重复' }), /已存在/);

    const t1 = team.addTask({ id: 'T1', title: '端口指纹', role: 'recon' });
    team.addTask({ id: 'T2', title: '漏洞利用', role: 'exploiter', blockedBy: ['T1'] });
    team.claimTask('T1', 'recon', t1.version);
    team.failTask('T1', { actor: 'recon', reason: '目标超时' });
    assert.equal(team.getTask('T1').status, 'failed');

    const retried = team.retryTask('T1', { reason: '切换代理后重试' });
    assert.equal(retried.status, 'pending');
    assert.equal(retried.owner, null);
    assert.equal(team.isTaskReady(retried), true);

    team.deleteTask('T1');
    assert.equal(team.getTask('T1'), null);
    assert.deepEqual(team.getTask('T2').blockedBy, []);
    assert.equal(team.isTaskReady(team.getTask('T2')), true);

    const md = team.exportReportMarkdown();
    assert.match(md, /# 多智能体协作团队战报/);
    assert.match(md, /协议逆向手/);
    assert.match(md, /漏洞利用/);
});

test('2.40.0 FlowView, Composer quick menu, Team Workbench & IPC channels are wired cleanly', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.version, /^2\.(?:40|4[1-9]|[5-9]\d)\.\d+$/);
    assert.deepEqual(FLOW_KIND.team, ['layers', '多智能体团队']);
    assert.deepEqual(FLOW_KIND.ralph, ['refresh', 'Ralph 迭代']);

    const mainIpc = fs.readFileSync(path.join(ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    for (const ch of ["'team.retryTask'", "'team.deleteTask'", "'team.addMember'", "'team.exportReport'"])
        assert.ok(mainIpc.includes(ch), `desktop/main/main.js missing ${ch}`);

    const compJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'composer.js'), 'utf8');
    assert.match(compJs, /多智能体协作团队…/);
    assert.match(compJs, /Ralph 迭代纠错 \/ 执行轨迹…/);

    const twJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'team-workbench-modal.js'), 'utf8');
    assert.match(twJs, /team\.exportReport/);
    assert.match(twJs, /team\.retryTask/);
    assert.match(twJs, /team\.addMember/);
});
