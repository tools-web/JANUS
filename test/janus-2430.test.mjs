import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AgentTeam, deleteTeamTemplate, listTeamTemplates, saveTeamTemplate } from '../src/agent-team.js';
import { TrajectoryStore, analyzeTrajectory } from '../src/deepseek-harness.js';
import { newRun, resolveTeamStepSpec, runWorkflow } from '../src/workflow.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('2.43.0 workflow team step 0ms auto-bootstraps AgentTeam via driver.setupTeam and instructs direct Wave 1 dispatch', async () => {
    const wf = {
        id: 'wf-team-2430',
        name: 'Team Bootstrap Workflow',
        inputs: [{ name: 'target', label: '目标', required: true }],
        steps: [
            {
                id: 'team-exec',
                kind: 'team',
                title: '多智能体协作攻坚',
                preset: 'fullstack-dev',
                goal: '为 {{target}} 交付完整模块',
                tasks: [
                    { id: 'T1', title: '接口设计', prompt: '设计 {{target}} 接口', role: 'architect', agent: 'plan' },
                    { id: 'T2', title: '编码实现', prompt: '实现 {{target}} 主逻辑', role: 'builder-a', agent: 'worker', blockedBy: ['T1'], files: ['src/mod.js'] },
                ],
                prompt: '汇总交付物',
            },
        ],
    };

    const spec = resolveTeamStepSpec(wf.steps[0], { target: 'JWT 鉴权' });
    assert.equal(spec.preset, 'fullstack-dev');
    assert.equal(spec.goal, '为 JWT 鉴权 交付完整模块');
    assert.equal(spec.autoAdvance, true);
    assert.equal(spec.tasks.length, 2);
    assert.deepEqual(spec.tasks[1].blockedBy, ['T1']);
    assert.deepEqual(spec.tasks[1].files, ['src/mod.js']);

    const team = new AgentTeam('wf-boot-2430', { persist: false });
    const seenPrompts = [];
    const run = newRun(wf, { target: 'JWT 鉴权' });
    const res = await runWorkflow(run, {
        setupTeam: (s) => {
            team.createTeam(s);
        },
        send: async (text) => {
            // At the moment send() fires, AgentTeam DAG MUST already be pre-populated!
            assert.equal(team.active, true, 'AgentTeam pre-bootstrapped before first LLM turn');
            assert.equal(team.state.tasks.length, 2);
            assert.equal(team.state.autoAdvance, true);
            seenPrompts.push(text);
            return { text: 'Wave 1 & 2 已全部交付完成。' };
        },
        update() {},
        stopped: () => false,
    });

    assert.equal(res, 'done');
    assert.equal(seenPrompts.length, 1);
    assert.match(seenPrompts[0], /无需重复调用 `create_team`/);
    assert.match(seenPrompts[0], /team_task_id/);
});

test('2.43.0 custom Team Templates persist atomically, redact secrets, support exportAsTemplate & delete', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-tpl-2430-'));
    try {
        const team = new AgentTeam('tpl-src', { home: tmpHome, persist: false });
        team.createTeam({ preset: 'security-raid', goal: '内网审计（token sk-1234567890abcdef1234567890abcdef1234）', autoAdvance: true });
        team.addMember({ id: 'rev-1', name: '逆向专家', role: '固件解包', agentType: 'reverse', model: 'inherit', effort: 'high' });
        team.setMemberStatus('recon', { model: 'fast', effort: 'low' });
        team.addTask({ id: 'T1', title: '指纹测绘', role: 'recon', files: ['recon.json'] });
        team.addTask({ id: 'T2', title: '逆向分析', role: 'rev-1', blockedBy: ['T1'] });

        const exported = team.exportAsTemplate({ name: '安全逆向小队' });
        assert.equal(exported.members.length, 4);
        assert.equal(exported.tasks.length, 2);
        assert.equal(exported.autoAdvance, true);

        const saved = saveTeamTemplate(exported, tmpHome);
        assert.ok(saved.id);
        assert.ok(!saved.description.includes('sk-1234567890abcdef1234567890abcdef1234'), 'secret redacted from template description');

        const list = listTeamTemplates(tmpHome);
        assert.equal(list.length, 1);
        assert.equal(list[0].name, '安全逆向小队');
        assert.equal(list[0].members.find(m => m.id === 'rev-1')?.effort, 'high');
        assert.deepEqual(list[0].tasks[1].blockedBy, ['T1']);

        // Clone into a fresh session team from saved template
        const fresh = new AgentTeam('tpl-dst', { home: tmpHome, persist: false });
        fresh.createTeam({
            preset: list[0].preset,
            name: list[0].name,
            members: list[0].members,
            tasks: list[0].tasks,
            autoAdvance: list[0].autoAdvance,
        });
        assert.equal(fresh.state.members.length, 4);
        assert.equal(fresh.state.tasks.length, 2);
        assert.equal(fresh.state.autoAdvance, true);

        assert.equal(deleteTeamTemplate(saved.id, tmpHome), true);
        assert.equal(listTeamTemplates(tmpHome).length, 0);
    }
    finally {
        fs.rmSync(tmpHome, { recursive: true, force: true });
    }
});

test('2.43.0 analyzeTrajectory computes tool latency/error rankings, per-actor stats, cacheTrend drops & Markdown report table', () => {
    const store = new TrajectoryStore('analytics-2430', { persist: false });
    store.append({ type: 'llm.response', actor: 'captain', status: 'ok', summary: 'call 1', data: { model: 'deepseek-v4-pro', inputTokens: 200, cacheReadTokens: 800, outputTokens: 50 } });
    store.append({ type: 'tool.end', actor: 'captain', status: 'ok', ms: 120, summary: 'Read (a.js) → ok', data: { toolName: 'Read', isError: false } });
    store.append({ type: 'tool.end', actor: 'builder-a', status: 'ok', ms: 600, summary: 'Bash (npm test) → ok', data: { toolName: 'Bash', isError: false } });
    store.append({ type: 'tool.end', actor: 'builder-a', status: 'error', ms: 400, summary: 'Bash (npm test) → error', data: { toolName: 'Bash', isError: true } });
    store.append({ type: 'llm.response', actor: 'captain', status: 'ok', summary: 'call 2', data: { model: 'deepseek-v4-pro', inputTokens: 850, cacheReadTokens: 150, outputTokens: 60 } });

    const an = store.analyze();
    assert.equal(an.totalToolMs, 1120);
    assert.equal(an.tools[0].name, 'Bash');
    assert.equal(an.tools[0].calls, 2);
    assert.equal(an.tools[0].errors, 1);
    assert.equal(an.tools[0].errorPct, 50);
    assert.equal(an.tools[0].avgMs, 500);
    assert.equal(an.tools[0].maxMs, 600);

    assert.equal(an.actors.length, 2);
    assert.equal(an.actors[0].actor, 'captain');
    assert.equal(an.cacheTrend.length, 2);
    assert.equal(an.cacheTrend[0].hitPct, 80);
    assert.equal(an.cacheTrend[0].drop, false);
    assert.equal(an.cacheTrend[1].hitPct, 15);
    assert.equal(an.cacheTrend[1].drop, true);

    const md = store.exportMarkdown('剖析验证');
    assert.match(md, /## 工具调用与耗时 Top 列表/);
    assert.match(md, /`Bash` \| 2 \| 1 \| 50% \| 500ms \| 1000ms/);
    assert.deepEqual(analyzeTrajectory([]).tools, []);
});

test('2.43.0 Desktop IPC, Workbench template/analytics UI, CLI setupTeam & version 2.43.0 parity', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.version, /^2\.(?:43|4[4-9]|[5-9]\d)\.\d+$/);

    const mainIpc = fs.readFileSync(path.join(ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    for (const ch of ["'team.templates'", "'team.saveTemplate'", "'team.deleteTemplate'"])
        assert.ok(mainIpc.includes(ch), `desktop/main/main.js missing ${ch}`);

    const twJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'team-workbench-modal.js'), 'utf8');
    assert.match(twJs, /team\.saveTemplate/);
    assert.match(twJs, /team\.deleteTemplate/);
    assert.match(twJs, /tw-sparkline/);
    assert.match(twJs, /工具耗时 & 错误率 Top 5/);

    const mgrJs = fs.readFileSync(path.join(ROOT, 'desktop', 'main', 'manager.js'), 'utf8');
    assert.match(mgrJs, /setupTeam:/);
    assert.match(mgrJs, /analyzeTrajectory\(/);

    const cliJs = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
    assert.match(cliJs, /setupTeam:/);
});
