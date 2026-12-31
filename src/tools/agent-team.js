import { TEAM_PRESETS } from '../agent-team.js';

const text = description => ({ type: 'string', description });
const option = (...values) => ({ type: 'string', enum: values });
const list = items => ({ type: 'array', items });
const fields = (...names) => Object.fromEntries(names.map(name => [name, { type: 'string' }]));
const paths = list({ type: 'string' });
const priority = option('high', 'normal', 'low');
const taskFields = {
    ...fields('title', 'description', 'role', 'agent_type'), priority,
    blocked_by: paths, target_files: paths,
};
const coordination = {
    task_id: text('Task to inspect or change'),
    expected_version: { type: 'integer', description: 'Current version for changes and paged reads' },
    offset: { type: 'integer', minimum: 0, description: 'Use next_offset from status' },
    to: text('Recipient ID, captain or all'),
    kind: option('info', 'handoff', 'review_request', 'blocker', 'finding'),
    content: text('Message body'),
    unread_only: { type: 'boolean' },
    mark_read: { type: 'boolean', description: 'Defaults to true' },
};
const workerActions = ['status', 'read_mailbox', 'send_message', 'submit_review'];
const schema = properties => ({ type: 'object', properties, required: ['action'] });
const worker = {
    description: 'The runtime owns this assignment. Use status (optional task_id) for requirements and upstream files, read_mailbox or send_message for coordination. Request submit_review for your own task if needed. Report actual checks and deliverables when done.',
    schema: schema({ action: option(...workerActions), ...coordination }),
};
const captain = {
    description: `Manage a shared task DAG. create_team takes a preset (${TEAM_PRESETS.map(p => p.id + ' ' + p.name).join(', ')}) or members, and tasks. Declare blocked_by IDs and target_files to avoid concurrent edits.
Use status for readiness, status with task_id for details. Claim READY work with expected_version. Task(team_task_id) automatically claims and settles delegated tasks. Manual workers submit_review or complete_task. Another reviewer completes with reason if evidence is missing, or uses reject_task. fail_task reports blockers. retry_task resets, reap_stale releases abandoned work. Auto advance schedules subsequent waves. Ralph tracks repeated checks.`,
    schema: schema({
        action: option(...workerActions, 'create_team', 'add_member', 'add_task', 'update_task', 'retry_task',
            'delete_task', 'reap_stale', 'claim_task', 'complete_task', 'reject_task', 'fail_task', 'export_report',
            'set_auto_advance', 'ralph_init', 'ralph_advance', 'dissolve_team'),
        preset: option(...TEAM_PRESETS.map(p => p.id)), ...fields('name', 'goal'),
        members: list({ type: 'object', properties: fields('id', 'name', 'role', 'agentType', 'model', 'effort') }),
        tasks: list({ type: 'object', properties: { ...fields('id'), ...taskFields }, required: ['title'] }),
        ...taskFields, ...coordination, ...fields('member_id', 'member_name', 'owner', 'summary', 'reviewer'),
        model: text('fast, inherit or model ID'), effort: option('off', 'low', 'medium', 'high', 'xhigh', 'max'),
        deliverables: paths, reason: text('Review evidence, revision request or failure reason'), from: text('Sender ID'),
        auto_advance: { type: 'boolean' }, max_waves: { type: 'integer', description: '1..30, default 10' },
        stale_minutes: { type: 'number', description: 'Default 20' },
        ...fields('check_command', 'criteria', 'check_output', 'dead_end', 'progress'),
        max_rounds: { type: 'integer', description: '1..15, default 5' },
        passed: { type: 'boolean' }, files: paths,
    }),
};

function taskSpec(t) {
    return { id: t.task_id || t.id, title: t.title, description: t.description, role: t.role,
        agentType: t.agent_type || t.agentType, blockedBy: t.blocked_by || t.blockedBy,
        files: t.target_files ?? t.files, priority: t.priority };
}

const reply = (content, display) => ({ content, display });

export function makeAgentTeamTool(getTeam, { isLocal = () => false } = {}) {
    return {
        name: 'AgentTeam', ...captain,
        forAssignment() { return { ...this, ...worker }; },
        readOnly: true,
        label: i => {
            const act = String(i.action || 'status');
            if (act === 'create_team') return `组建团队 · ${i.name || i.preset || 'fullstack-dev'}`;
            if (act === 'add_member') return `新增队员 · ${i.member_name || i.name || i.member_id || ''}`;
            if (act === 'add_task') return `新增任务 · ${String(i.title || '').slice(0, 48)}`;
            if (act === 'retry_task') return `重置重试 · ${i.task_id || ''}`;
            if (act === 'delete_task') return `删除节点 · ${i.task_id || ''}`;
            if (act === 'reap_stale') return '回收超时孤儿任务';
            if (act === 'export_report') return '导出团队协作战报';
            if (act === 'set_auto_advance') return `${i.auto_advance !== false ? '开启' : '关闭'}全自动波次推进`;
            if (act === 'claim_task') return `认领 ${i.task_id || ''}${i.owner ? ` (${i.owner})` : ''}`;
            if (act === 'submit_review') return `提交复核 · ${i.task_id || ''}`;
            if (act === 'complete_task') return `完成 ${i.task_id || ''}`;
            if (act === 'reject_task') return `退回返工 · ${i.task_id || ''}`;
            if (act === 'send_message') return `邮箱 → ${i.to || 'all'}`;
            if (act === 'ralph_init') return `启动 Ralph 迭代`;
            if (act === 'ralph_advance') return `Ralph 推进 (${i.passed ? '通过' : '续轮'})`;
            return act;
        },
        async run(input, ctx) {
            const team = typeof getTeam === 'function' ? getTeam() : getTeam;
            if (!team)
                throw new Error('AgentTeam 存储尚未初始化');
            const bound = ctx?.teamAssignment;
            if (bound) {
                if (!team.currentAssignment(bound)) throw new Error('任务已改派，旧队员不能再写回');
                if (input.action === 'submit_review') {
                    if (input.task_id && bound.task.id !== input.task_id) throw new Error('只能请求复核自己的任务');
                    bound.requireReview = true;
                    return { content: 'Review requested. Finish your work and report deliverables. The runtime submits the result.' };
                }
                if (!workerActions.includes(input.action))
                    throw new Error('受派队员只负责当前任务，任务状态由交付时的检查结果更新');
            }
            const actor = bound?.owner || String(input.from || input.owner || ctx?.actorRole || 'captain').trim();
            const localNote = isLocal()
                ? '\n[Local Single-Slot Guardrail] Current model runs on a local single-slot engine: execute READY DAG tasks sequentially yourself without spawning concurrent Task sub-agents.'
                : '';

            const { task_id: id, expected_version: expectedVersion, summary, deliverables, reason } = input;
            switch (input.action) {
                case 'create_team': {
                    const snap = team.createTeam({
                        name: input.name,
                        preset: input.preset || 'fullstack-dev',
                        goal: input.goal || '',
                        members: input.members,
                        tasks: Array.isArray(input.tasks) ? input.tasks.map(taskSpec) : [],
                        captainModel: ctx?.model || '',
                        autoAdvance: input.auto_advance === true,
                        maxAutoWaves: input.max_waves || 10,
                    });
                    const brief = team.renderBoardPrompt({ memberId: actor, snapshot: snap });
                    return reply(`Team "${snap.name}" (${snap.teamId}) created with ${snap.members.length} members and ${snap.tasks.length} tasks (${snap.stats.ready} ready).\n\n${brief}${localNote}`,
                        `${snap.name} · ${snap.members.length} 人 / ${snap.tasks.length} 任务`);
                }
                case 'status': {
                    const taskId = id || bound?.task.id;
                    if (taskId) return reply(team.taskPage(taskId, expectedVersion, input.offset), `交付详情 · ${taskId}`);
                    const snap = team.snapshot();
                    const brief = team.renderBoardPrompt({ memberId: actor, snapshot: snap }) || 'No active collaboration team in this session yet. Call AgentTeam(action="create_team", ...) to create one.';
                    return reply(`${brief}${localNote}`,
                        snap.active ? `${snap.stats.completed}/${snap.stats.total} 完成 · ${snap.stats.ready} 就绪` : '未组建团队');
                }
                case 'add_member': {
                    const m = team.addMember({
                        id: input.member_id,
                        name: input.member_name || input.name,
                        role: input.role || input.description || '专职协作队员',
                        agentType: input.agent_type || 'worker',
                        model: input.model || 'fast',
                        effort: input.effort || 'medium',
                    });
                    return reply(`Added teammate "${m.name}" (id=${m.id}, agentType=${m.agentType}, model=${m.model}, effort=${m.effort}) to team roster.`,
                        `已新增队员 ${m.name}`);
                }
                case 'add_task': {
                    const task = team.addTask(taskSpec(input));
                    const ready = team.isTaskReady(task);
                    const conflicts = (team.computeDagWaves().fileConflicts || []).filter(c => c.taskIds.includes(task.id));
                    const conflictNote = conflicts.length
                        ? `\n[Parallel File Conflict Warning] ${conflicts.map(c => `Wave ${c.wave + 1} file "${c.file}" overlaps across ${c.taskIds.join(', ')} — consider adding blocked_by to serialize edits.`).join(' ')}`
                        : '';
                    return reply(`Added task [${task.id} v${task.version}] "${task.title}" (role=${task.role}/${task.agentType}, ready=${ready}${task.blockedBy.length ? `, blockedBy=${task.blockedBy.join(',')}` : ''}${task.files?.length ? `, targetFiles=${task.files.join(',')}` : ''}).${conflictNote}`,
                        `已添加 ${task.id}${ready ? ' · 就绪' : ' · 待依赖'}${conflicts.length ? ' · ⚠写冲突' : ''}`);
                }
                case 'update_task': {
                    const task = team.updateTask(id, taskSpec(input), { expectedVersion });
                    return reply(`Updated task [${task.id} v${task.version}] "${task.title}" (status=${task.status}).`,
                        `已更新 ${task.id} (v${task.version})`);
                }
                case 'retry_task': {
                    const task = team.retryTask(id, { expectedVersion, reason: reason || summary || '' });
                    return reply(`Reset task [${task.id} v${task.version}] "${task.title}" to pending (ready=${team.isTaskReady(task)}).`,
                        `已重置 ${task.id} 为待就绪`);
                }
                case 'delete_task': {
                    const removed = team.deleteTask(id, expectedVersion);
                    return reply(`Deleted task [${removed.id}] "${removed.title}" and cleaned any dangling downstream blocked_by references.`,
                        `已删除节点 ${removed.id}`);
                }
                case 'export_report': {
                    return reply(team.exportReportMarkdown(), '已生成团队战报');
                }
                case 'set_auto_advance': {
                    const snap = team.setAutoAdvance(input.auto_advance !== false, { maxWaves: input.max_waves });
                    return reply(`Autonomous multi-wave DAG progression is now ${snap.autoAdvance ? 'ENABLED' : 'DISABLED'} (maxAutoWaves=${snap.maxAutoWaves}).`,
                        snap.autoAdvance ? '全自动波次已开启' : '全自动波次已关闭');
                }
                case 'claim_task': {
                    const task = team.claimTask(id, input.owner || actor, expectedVersion);
                    return reply(`Claimed [${task.id} v${task.version}] "${task.title}" for ${task.owner}. Status is now in_progress.`,
                        `${task.owner} 已认领 ${task.id}`);
                }
                case 'submit_review': {
                    const task = team.submitForReview(id, { expectedVersion,
                        actor, summary, deliverables,
                        reviewer: input.reviewer || 'reviewer',
                    });
                    return reply(`Submitted [${task.id} v${task.version}] for review by ${task.reviewer}. A review_request message was posted to the team mailbox.`,
                        `${task.id} 已提交复核`);
                }
                case 'complete_task': {
                    const { task, newlyUnblocked } = team.completeTask(id, { expectedVersion,
                        actor, summary, deliverables,
                        reviewNote: reason,
                    });
                    const unlockNote = newlyUnblocked.length
                        ? `\nNewly unblocked READY tasks:\n${newlyUnblocked.map(t => `- [${t.id} v${t.version}] (${t.role}/${t.agentType}) ${t.title}`).join('\n')}`
                        : '';
                    return reply(`Completed [${task.id} v${task.version}] "${task.title}".${unlockNote}`,
                        `${task.id} 已完成${newlyUnblocked.length ? ` · 解锁 ${newlyUnblocked.length} 项` : ''}`);
                }
                case 'reject_task': {
                    const task = team.rejectTask(id, { expectedVersion,
                        reviewer: actor,
                        reason: reason || summary || '需要按复核意见修改',
                    });
                    return reply(`Returned [${task.id} v${task.version}] to pending with revision note: ${task.reviewNote}`,
                        `${task.id} 已退回修改`);
                }
                case 'fail_task': {
                    const task = team.failTask(id, { expectedVersion,
                        actor,
                        reason: reason || summary || '执行失败',
                    });
                    return reply(`Marked [${task.id} v${task.version}] as failed and sent a blocker message to captain: ${task.resultSummary}`,
                        `${task.id} 标记阻塞/失败`);
                }
                case 'send_message': {
                    const msg = team.sendMessage({
                        from: actor,
                        to: input.to || 'all',
                        kind: input.kind || 'info',
                        content: input.content || input.summary || '',
                        taskId: bound?.task.id || input.task_id || '',
                    });
                    return reply(`Sent [${msg.kind}] message ${msg.id} from ${msg.from} to ${msg.to}.`,
                        `${msg.from} → ${msg.to} (${msg.kind})`);
                }
                case 'read_mailbox': {
                    const recipient = bound ? actor : input.to || actor;
                    const msgs = team.readMailbox(recipient, {
                        taskId: bound?.task.id || input.task_id,
                        unreadOnly: input.unread_only === true,
                        markAsRead: input.mark_read !== false,
                    });
                    if (!msgs.length)
                        return { content: `Mailbox for ${recipient} is empty.`, display: '暂无新消息' };
                    const body = msgs.map(m => `- [${m.id} · ${m.kind}] ${m.from} → ${m.to}${m.taskId ? ` (${m.taskId})` : ''}: ${m.content}`).join('\n');
                    return reply(`Mailbox (${msgs.length} messages for ${recipient}):\n${body}`,
                        `${msgs.length} 条邮箱消息`);
                }
                case 'ralph_init': {
                    const { ralph, nextPrompt } = team.initRalph({
                        goal: input.goal || team.state.goal || '',
                        checkCommand: input.check_command || '',
                        maxRounds: input.max_rounds || 5,
                        criteria: input.criteria || '',
                    });
                    return reply(`Ralph iterative convergence loop initialized (${ralph.id}, max ${ralph.maxRounds} rounds).\n\n${nextPrompt}`,
                        `Ralph 启动 (0/${ralph.maxRounds})`);
                }
                case 'ralph_advance': {
                    const { ralph, handover, nextPrompt } = team.advanceRalph({
                        summary: input.summary || '',
                        passed: input.passed === true,
                        checkOutput: input.check_output || '',
                        deadEnd: input.dead_end || '',
                        progress: input.progress || '',
                        files: input.files || [],
                    });
                    return reply(`Ralph round ${ralph.round}/${ralph.maxRounds} recorded (status=${ralph.status}).\n\n${nextPrompt || handover}`,
                        ralph.status === 'converged' ? `Ralph 已收敛 (${ralph.round}/${ralph.maxRounds})` : `Ralph 第 ${ralph.round}/${ralph.maxRounds} 轮`);
                }
                case 'dissolve_team': {
                    const snap = team.dissolveTeam(input.reason || '');
                    return reply(`Team "${snap.name}" dissolved (${snap.stats.completed}/${snap.stats.total} tasks completed).`,
                        '团队已解散');
                }
                case 'reap_stale': {
                    const mins = Number(input.stale_minutes) > 0 ? Number(input.stale_minutes) : 20;
                    const reaped = team.reapStaleInProgress(mins * 60_000);
                    return {
                        content: reaped.length
                            ? `Reaped ${reaped.length} stale in_progress task(s) back to pending: ${reaped.map(r => `${r.taskId} (${r.prevOwner})`).join(', ')}.`
                            : `No stale in_progress tasks older than ${mins} minute(s).`,
                        display: reaped.length ? `已回收 ${reaped.length} 项孤儿任务` : '无超时任务',
                    };
                }
                default:
                    throw new Error(`Unsupported AgentTeam action: ${input.action}`);
            }
        },
    };
}
