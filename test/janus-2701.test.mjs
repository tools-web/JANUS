// 2.7.1：中断会话恢复修复与首页恢复卡 + 子 Agent 批量同步/改动芯片/MD 导出 + 交付物/安全姿态/本能记忆三标签弹窗
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../src/agent.js';
import { makeTaskTool } from '../src/tools/agent.js';
import { subUI } from '../src/runtime.js';
import { detectSessionInterruption, findInterruptedSessions } from '../src/session.js';
import { listInstincts, recordInstinct, reinforceInstinct, removeInstinct } from '../src/automem.js';
import { clearMcpToolPin, listMcpToolPins } from '../src/mcp-security.js';
import { buildBatchSubagentRefinementBrief, formatSubagentChatMarkdown } from '../src/subagent-chat.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2701-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const usage = { input: 10, output: 12, cacheRead: 0, cacheWrite: 0 };
const MAIN_R = { contextWindow: 128_000, model: 'glm-5.4', family: 'glm', name: 'GLM', type: 'anthropic' };
const SUB_R = { contextWindow: 128_000, model: 'deepseek-flash', family: 'deepseek', name: 'Deepseek', type: 'anthropic' };
const quietUi = () => new Proxy({}, { get: () => () => { } });

test('2.7.1 detectSessionInterruption & findInterruptedSessions read subArtifacts, awaiting_user, and interrupt markers', () => {
    const now = Date.UTC(2026, 11, 7, 10, 0, 0);

    // 归档会话绝不提示恢复
    assert.deepEqual(
        detectSessionInterruption({ archivedAt: now - 1000, subArtifacts: [{ id: 'a1', status: 'awaiting_user' }] }),
        { interrupted: false, reason: '', pendingTools: 0, resumableSubagents: 0, awaitingSubagents: 0 },
    );

    // 实际持久化的 subArtifacts 中的 awaiting_user 触发 awaiting_subagent_refine
    const awaitInfo = detectSessionInterruption({
        messages: [{ role: 'assistant', content: [{ type: 'text', text: '已分配子任务' }] }],
        subArtifacts: [
            { id: 'sa1', status: 'awaiting_user' },
            { id: 'sa2', status: 'done' },
        ],
    });
    assert.equal(awaitInfo.interrupted, true);
    assert.equal(awaitInfo.reason, 'awaiting_subagent_refine');
    assert.equal(awaitInfo.awaitingSubagents, 1);
    assert.equal(awaitInfo.resumableSubagents, 0);

    // subArtifacts 与兼容字段 subagents 按 id 去重，且 subArtifacts 优先覆盖旧状态
    const dedupInfo = detectSessionInterruption({
        messages: [{ role: 'user', kind: 'interrupt', content: [{ type: 'text', text: 'stop' }] }],
        subagents: [
            { id: 'sa_same', status: 'running' },
            { id: 'sa_legacy', status: 'stopped' },
        ],
        subArtifacts: [
            { id: 'sa_same', status: 'awaiting_user' },
            { id: 'sa_new', status: 'timeout' },
        ],
    });
    assert.equal(dedupInfo.interrupted, true);
    assert.equal(dedupInfo.reason, 'interrupted_turn');
    assert.equal(dedupInfo.resumableSubagents, 2); // sa_legacy(stopped) + sa_new(timeout)
    assert.equal(dedupInfo.awaitingSubagents, 1);  // sa_same(awaiting_user 覆盖 running)

    // 识别 Agent.markInterrupted 写入的 [Request interrupted by user]
    const reqInt = detectSessionInterruption({
        messages: [{ role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }],
    });
    assert.equal(reqInt.interrupted, true);
    assert.equal(reqInt.reason, 'interrupted_turn');

    // awaiting_subagent_refine 优先级低于 pending_tool_use / active_goal
    const goalWins = detectSessionInterruption({
        goal: { status: 'active' },
        subArtifacts: [{ id: 'sa1', status: 'awaiting_user' }],
    });
    assert.equal(goalWins.reason, 'active_goal');
    assert.equal(goalWins.awaitingSubagents, 1);

    // findInterruptedSessions 保留 awaitingSubagents 与 host，按 updated 倒序并过滤过期会话
    const found = findInterruptedSessions([
        {
            id: 'old',
            cwd: '/proj/old',
            updated: now - 80 * 3600_000,
            subArtifacts: [{ id: 's0', status: 'awaiting_user' }],
        },
        {
            id: 'remote_await',
            cwd: '/srv/app',
            host: 'devbox',
            title: '远程接口细化',
            updated: now - 10_000,
            subArtifacts: [{ id: 's1', status: 'awaiting_user' }, { id: 's2', status: 'awaiting_user' }],
        },
        {
            id: 'local_int',
            cwd: '/proj/local',
            title: '本地中断任务',
            updated: now - 5_000,
            messages: [{ role: 'user', kind: 'interrupt', content: [{ type: 'text', text: '[Request interrupted by user]' }] }],
        },
    ], { now, maxAgeMs: 72 * 3600_000, limit: 5 });

    assert.equal(found.length, 2);
    assert.equal(found[0].id, 'local_int');
    assert.equal(found[0].reason, 'interrupted_turn');
    assert.equal('host' in found[0], false);
    assert.equal(found[1].id, 'remote_await');
    assert.equal(found[1].host, 'devbox');
    assert.equal(found[1].reason, 'awaiting_subagent_refine');
    assert.equal(found[1].awaitingSubagents, 2);
});

test('2.7.1 listInstincts computes time-decayed confidence/status and removeInstinct deletes safely', () => {
    const dir = path.join(scratch, 'instincts');
    fs.mkdirSync(dir, { recursive: true });
    const t0 = Date.UTC(2026, 0, 1);

    const strong = recordInstinct(dir, {
        domain: 'powershell',
        trigger: 'PS 5.1 rejects &&',
        action: 'Use ; instead of &&',
        confidence: 0.85,
        now: t0,
    });
    const weak = recordInstinct(dir, {
        domain: 'network',
        trigger: 'curl TLS error',
        action: 'Switch to python urllib',
        confidence: 0.4,
        now: t0,
    });
    // 连续惩罚使 weak 降级
    reinforceInstinct(dir, weak.id, 'failed', { now: t0 + 1000 });
    reinforceInstinct(dir, weak.id, 'failed', { now: t0 + 2000 });
    reinforceInstinct(dir, weak.id, 'failed', { now: t0 + 3000 });

    const allAtT0 = listInstincts(dir, { now: t0 + 4000, includeDemoted: true });
    assert.equal(allAtT0.length, 2);
    assert.equal(allAtT0[0].id, strong.id);
    assert.ok(allAtT0[0].effectiveConfidence > allAtT0[1].effectiveConfidence);
    assert.equal(allAtT0[1].effectiveStatus, 'demoted');

    const activeOnly = listInstincts(dir, { now: t0 + 4000, includeDemoted: false });
    assert.equal(activeOnly.length, 1);
    assert.equal(activeOnly[0].id, strong.id);

    // 长时间未使用后有效置信度应衰减
    const later = listInstincts(dir, { now: t0 + 180 * 24 * 3600_000, includeDemoted: true });
    const strongLater = later.find(x => x.id === strong.id);
    assert.ok(strongLater.effectiveConfidence < allAtT0[0].effectiveConfidence);

    // 删除存在 / 不存在 / 空 id
    assert.equal(removeInstinct(dir, ''), false);
    assert.equal(removeInstinct(dir, 'nonexistent'), false);
    assert.equal(removeInstinct(dir, weak.id), true);
    assert.equal(listInstincts(dir, { now: t0 + 4000 }).length, 1);
});

test('2.7.1 listMcpToolPins & clearMcpToolPin handle missing files, single-server clear, and wildcard reset', () => {
    const pinPath = path.join(scratch, 'mcp-tool-pins.json');
    assert.deepEqual(listMcpToolPins(''), { servers: [], totalTools: 0 });
    assert.deepEqual(listMcpToolPins(pinPath), { servers: [], totalTools: 0 });
    assert.deepEqual(clearMcpToolPin('alpha', pinPath), { cleared: 0 });

    fs.writeFileSync(pinPath, JSON.stringify({
        version: 1,
        servers: {
            zeta: {
                z_tool: { hash: 'abcdef0123456789abcdef', pinnedAt: '2026-12-06T08:00:00Z' },
            },
            alpha: {
                b_tool: { hash: '2222222222229999', pinnedAt: '2026-12-07T09:00:00Z' },
                a_tool: { hash: '1111111111118888', pinnedAt: '2026-12-05T07:00:00Z' },
            },
        },
    }), 'utf8');

    const listed = listMcpToolPins(pinPath);
    assert.equal(listed.totalTools, 3);
    assert.deepEqual(listed.servers.map(s => s.server), ['alpha', 'zeta']);
    assert.deepEqual(listed.servers[0].tools.map(t => t.name), ['a_tool', 'b_tool']);
    assert.equal(listed.servers[0].tools[0].hash, '111111111111');
    assert.equal(listed.servers[0].latestPinnedAt, '2026-12-07T09:00:00Z');

    assert.deepEqual(clearMcpToolPin('unknown', pinPath), { cleared: 0 });
    assert.deepEqual(clearMcpToolPin('alpha', pinPath), { cleared: 1 });
    assert.deepEqual(listMcpToolPins(pinPath).servers.map(s => s.server), ['zeta']);

    assert.deepEqual(clearMcpToolPin('*', pinPath), { cleared: 1 });
    assert.deepEqual(listMcpToolPins(pinPath), { servers: [], totalTools: 0 });
});

test('2.7.1 buildBatchSubagentRefinementBrief & formatSubagentChatMarkdown produce expected output', () => {
    assert.equal(buildBatchSubagentRefinementBrief([]), '');
    assert.equal(buildBatchSubagentRefinementBrief([{ agentId: 'a1', description: '单一任务', brief: '<only-one/>' }]), '<only-one/>');

    const batch = buildBatchSubagentRefinementBrief([
        { agentId: 'a1', description: '前端表单\n校验', brief: '<sub1>ok</sub1>' },
        { agentId: 'a2', description: '后端鉴权', brief: '<sub2>ok</sub2>' },
    ]);
    assert.match(batch, /^<subagent-batch-refinement count="2">/);
    assert.match(batch, /1\. 「前端表单 校验」（a1）/);
    assert.match(batch, /2\. 「后端鉴权」（a2）/);
    assert.ok(batch.includes('<sub1>ok</sub1>'));
    assert.ok(batch.includes('<sub2>ok</sub2>'));
    assert.ok(batch.endsWith('</subagent-batch-refinement>'));

    const md = formatSubagentChatMarkdown(
        { id: 'sa_42', type: 'coder', description: '导出接口', status: 'done', userTurns: 2, changedFiles: ['src/export.js', 'test/export.test.mjs'] },
        [
            { kind: 'delegate', text: '实现 CSV 导出' },
            { kind: 'user', text: '加上 UTF-8 BOM', steered: true, refineOnly: true },
            { kind: 'tool', name: 'Edit', label: 'src/export.js', status: 'ok', display: '+4/-1' },
            { kind: 'tool', name: 'Bash', label: 'npm test', status: 'error', display: 'exit 1' },
            { kind: 'tool', name: 'Read', label: 'README.md', status: 'running' },
            { kind: 'assistant', text: '已补充 BOM 并修复编码。' },
            { kind: 'sync', text: '已记入主 Agent 上下文' },
        ],
    );
    assert.ok(md.includes('# 子 Agent 需求细化记录 · 导出接口'));
    assert.ok(md.includes('`src/export.js`、`test/export.test.mjs`'));
    assert.ok(md.includes('## 主 Agent 分配需求'));
    assert.ok(md.includes('### 你 → 子 Agent（运行中插话 · 仅细化）'));
    assert.ok(md.includes('> [✓] `Edit` src/export.js — +4/-1'));
    assert.ok(md.includes('> [✗] `Bash` npm test — exit 1'));
    assert.ok(md.includes('> […] `Read` README.md'));
    assert.ok(md.includes('### 子 Agent 回复'));
    assert.ok(md.includes('*已记入主 Agent 上下文*'));
});

test('2.7.1 Agent.syncAllPendingSubagents batches note/continue modes with accurate divider text', async () => {
    const taskTool = makeTaskTool([{ name: 'explore', label: '探索员', description: 'Explore' }], 'explore');
    let parentTurn = 0;

    const parent = new Agent({
        provider: {
            r: MAIN_R,
            async call() {
                parentTurn++;
                if (parentTurn === 1) {
                    return {
                        stopReason: 'tool_use',
                        usage,
                        content: [
                            { type: 'tool_use', id: 'tc_1', name: 'Task', input: { description: '接口设计', prompt: '先澄清接口', subagent_type: 'explore', interactive_refine: true } },
                            { type: 'tool_use', id: 'tc_2', name: 'Task', input: { description: '权限校验', prompt: '先澄清权限', subagent_type: 'explore', interactive_refine: true } },
                        ],
                    };
                }
                return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: '已等待用户细化' }] };
            },
        },
        tools: [taskTool],
        system: 'MAIN',
        cwd: scratch,
        ui: quietUi(),
        mode: 'ask',
        makeSubagent: req => new Agent({
            provider: {
                r: SUB_R,
                async call(_req, cb) {
                    const reply = '收到，请确认细节。';
                    cb?.onText?.(reply);
                    return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: reply }] };
                },
            },
            tools: [],
            system: 'SUB',
            cwd: scratch,
            ui: subUI(quietUi(), req),
            mode: 'ask',
            isSubagent: true,
        }),
    });

    await parent.send('拆分两个子任务');
    const subs = parent.listSubagents();
    assert.equal(subs.length, 2);

    // 与两个子 Agent 分别直接对话，使两者均进入 pendingSync
    await parent.chatWithSubagent(subs[0].id, '分页默认 20 条', { refineOnly: true });
    await parent.chatWithSubagent(subs[1].id, '仅管理员可导出', { refineOnly: true });
    assert.equal(parent.listSubagents().filter(s => s.pendingSync).length, 2);

    // 1) note 模式：只推 1 条合并简报到 pendingNotes，且两条子 Agent 的 sync 分隔线都必须是 note 文案
    parent.pendingNotes.length = 0;
    const noteRes = parent.syncAllPendingSubagents('note');
    assert.equal(noteRes.count, 2);
    assert.equal(noteRes.agentIds.length, 2);
    assert.match(noteRes.brief, /^<subagent-batch-refinement count="2">/);
    assert.equal(parent.pendingNotes.length, 1);
    assert.equal(parent.pendingNotes[0], noteRes.brief);
    assert.equal(parent.listSubagents().filter(s => s.pendingSync).length, 0);

    for (const s of subs) {
        const hist = parent.getSubagentHistory(s.id);
        const lastSync = [...hist.items].reverse().find(it => it.kind === 'sync');
        assert.ok(lastSync, `missing sync item for ${s.id}`);
        assert.equal(lastSync.mode, 'note');
        assert.match(lastSync.text, /记入主 Agent 上下文/);
        assert.doesNotMatch(lastSync.text, /触发继续处理/);
    }

    // 重复调用返回空
    assert.deepEqual(parent.syncAllPendingSubagents('note'), { count: 0, agentIds: [], descriptions: [], brief: '' });

    // 2) continue 模式：再次细化两个子 Agent 后批量 continue，不额外推入 pendingNotes，分隔线写入 continue 文案
    await parent.chatWithSubagent(subs[0].id, '补上 cursor 分页', { refineOnly: true });
    await parent.chatWithSubagent(subs[1].id, '审计日志记录操作者', { refineOnly: true });
    parent.pendingNotes.length = 0;
    const contRes = parent.syncAllPendingSubagents('continue');
    assert.equal(contRes.count, 2);
    assert.match(contRes.brief, /^<subagent-batch-refinement count="2">/);
    assert.equal(parent.pendingNotes.length, 0);
    assert.equal(parent.listSubagents().filter(s => s.pendingSync).length, 0);
    for (const s of subs) {
        const hist = parent.getSubagentHistory(s.id);
        const lastSync = [...hist.items].reverse().find(it => it.kind === 'sync');
        assert.equal(lastSync.mode, 'continue');
        assert.match(lastSync.text, /触发继续处理/);
    }
});

test('2.7.1 wiring: IPC handlers, manager methods, subagent drawer, insights modal, panel, home recovery, slash/Alt+A, CSS', () => {
    const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

    const mainIpc = read('desktop/main/main.js');
    for (const ch of [
        'subagent.syncAll',
        'subagent.markdown',
        'session.deliverables',
        'session.interrupted',
        'shield.audit',
        'shield.clearPin',
        'instincts.list',
        'instincts.reinforce',
        'instincts.remove',
    ]) {
        assert.ok(mainIpc.includes(`'${ch}'`), `desktop/main/main.js missing IPC handler ${ch}`);
    }

    const mgr = read('desktop/main/manager.js');
    for (const m of ['syncAllSubagents(', 'subagentMarkdown(', 'sessionDeliverables(']) {
        assert.ok(mgr.includes(m), `desktop/main/manager.js missing ${m}`);
    }

    const drawer = read('desktop/renderer/src/subagent-chat.js');
    assert.ok(drawer.includes('syncAllBtn'), 'subagent drawer missing syncAllBtn');
    assert.ok(drawer.includes('copyMarkdown'), 'subagent drawer missing copyMarkdown');
    assert.ok(drawer.includes('subagent.syncAll'), 'subagent drawer missing subagent.syncAll call');
    assert.ok(drawer.includes('subagent.markdown'), 'subagent drawer missing subagent.markdown call');
    assert.ok(drawer.includes('sc-file-chip'), 'subagent drawer missing sc-file-chip');

    const modal = read('desktop/renderer/src/runtime-insights-modal.js');
    for (const tok of ['openRuntimeInsightsModal', 'renderDeliverables', 'renderShield', 'renderInstincts', 'shield.clearPin', 'instincts.reinforce', 'instincts.remove']) {
        assert.ok(modal.includes(tok), `runtime-insights-modal.js missing ${tok}`);
    }

    const panel = read('desktop/renderer/src/panel.js');
    assert.ok(panel.includes('session.deliverables'), 'panel.js missing session.deliverables');
    assert.ok(panel.includes('ri-inline-strip'), 'panel.js missing ri-inline-strip');

    const composer = read('desktop/renderer/src/composer.js');
    for (const cmd of ["'agents'", "'deliverables'", "'shield'", "'instincts'"]) {
        assert.ok(composer.includes(cmd), `composer.js missing slash command ${cmd}`);
    }

    const shortcuts = read('desktop/renderer/src/shortcuts-modal.js');
    assert.ok(shortcuts.includes('Alt+A') || (shortcuts.includes('Alt') && shortcuts.includes('/agents')), 'shortcuts-modal.js missing Alt+A / /agents');
    assert.ok(shortcuts.includes('/deliverables') && shortcuts.includes('/shield') && shortcuts.includes('/instincts'));
    assert.ok(shortcuts.includes('70+'), 'shortcuts-modal.js should state 70+');

    const rMain = read('desktop/renderer/src/main.js');
    for (const tok of ['openRuntimeInsightsModal', 'homeRecoverySlot', 'session.interrupted', 'dismissedRecoveryIds', 'Alt+A', '/agents', '/deliverables', '/shield', '/instincts']) {
        assert.ok(rMain.includes(tok), `desktop/renderer/src/main.js missing ${tok}`);
    }

    const css = read('desktop/renderer/zcode-design.css');
    for (const cls of ['.sc-files', '.home-recovery', '.hrec-', '.ri-tabs', '.ri-inline-strip']) {
        assert.ok(css.includes(cls), `zcode-design.css missing ${cls}`);
    }
});
