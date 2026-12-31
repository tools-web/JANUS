// AgentTeam 原生工具：让主 Agent（队长）与所有子 Agent（队员）协同操作共享任务 DAG、CAS 原子认领、队员邮箱与 Ralph 迭代循环
import { TEAM_PRESETS } from '../agent-team.js';

const PRESET_LIST = TEAM_PRESETS.map(p => `${p.id} (${p.name})`).join(', ');

export function makeAgentTeamTool(getTeam, { isLocal = () => false } = {}) {
    return {
        name: 'AgentTeam',
        description: `Coordinate a multi-agent collaboration team with a durable Shared Task DAG (blockedBy dependencies + auto-unblock), Compare-and-Set (CAS) atomic task claiming, direct teammate mailbox, cross-review quality gates, and Ralph persistent iterative convergence loops.
- Actions:
  - create_team: Bootstrap a team from a preset (${PRESET_LIST}) or custom members, with a shared goal and optional initial DAG tasks array.
  - status: Inspect roster, DAG task board (with READY flags and CAS version numbers), and unread mailbox messages.
  - add_task / update_task: Add or update a task node with optional blocked_by dependencies (cycle-checked) and target_files (parallel write-conflict checked).
  - retry_task / delete_task / reap_stale: Reset a failed/blocked task back to pending (bumping CAS version), remove an obsolete node while cleaning downstream blocked_by refs, or reap stale orphaned in_progress locks.
  - add_member: Dynamically recruit a specialist teammate into the active roster with a chosen agent_type, model tier ("fast" | "inherit" | model ID), and effort.
  - claim_task: Atomically claim a READY task with owner + expected_version (CAS optimistic lock).
  - submit_review: Move an in_progress task into review and notify the reviewer via mailbox.
  - complete_task: Mark a task completed and automatically report newly unblocked downstream tasks.
  - reject_task: Return a review task to pending with revision notes sent to the original owner.
  - fail_task: Record a blocker/failure and escalate to captain via mailbox.
  - send_message / read_mailbox: Point-to-point or broadcast ("all") teammate messaging (info | handoff | review_request | blocker | finding).
  - export_report: Generate a structured Markdown collaboration report (roster, DAG deliverables, mailbox, Ralph history).
  - set_auto_advance: Enable or disable autonomous multi-wave DAG advancement (when enabled, JANUS automatically dispatches newly unblocked waves after each turn until all tasks finish or require review).
  - ralph_init / ralph_advance: Start or advance a Ralph persistent iterative convergence loop (fresh context + structured handover + deterministic check command).
  - dissolve_team: Close the active team once all deliverables are verified.
- Teammates spawned via Task share this exact team board and mailbox so they can claim ready tasks, hand off findings, and request cross-reviews autonomously.`,
        schema: {
            type: 'object',
            properties: {
                action: {
                    type: 'string',
                    enum: ['create_team', 'status', 'add_member', 'add_task', 'update_task', 'retry_task', 'delete_task', 'reap_stale', 'claim_task', 'submit_review', 'complete_task', 'reject_task', 'fail_task', 'send_message', 'read_mailbox', 'export_report', 'set_auto_advance', 'ralph_init', 'ralph_advance', 'dissolve_team'],
                    description: 'Team coordination action to execute',
                },
                preset: { type: 'string', enum: TEAM_PRESETS.map(p => p.id), description: 'Team preset topology for create_team' },
                name: { type: 'string', description: 'Team display name for create_team' },
                goal: { type: 'string', description: 'Shared team goal or Ralph fixed convergence goal' },
                members: {
                    type: 'array',
                    description: 'Optional custom roster override for create_team',
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string' },
                            name: { type: 'string' },
                            role: { type: 'string' },
                            agentType: { type: 'string' },
                            model: { type: 'string' },
                            effort: { type: 'string' },
                        },
                    },
                },
                tasks: {
                    type: 'array',
                    description: 'Optional initial DAG tasks for create_team',
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string' },
                            title: { type: 'string' },
                            description: { type: 'string' },
                            role: { type: 'string' },
                            agent_type: { type: 'string' },
                            blocked_by: { type: 'array', items: { type: 'string' } },
                            target_files: { type: 'array', items: { type: 'string' } },
                            priority: { type: 'string', enum: ['high', 'normal', 'low'] },
                        },
                        required: ['title'],
                    },
                },
                task_id: { type: 'string', description: 'Task ID (e.g. "T1")' },
                title: { type: 'string', description: 'Task title for add_task / update_task' },
                description: { type: 'string', description: 'Detailed task requirements and acceptance criteria' },
                role: { type: 'string', description: 'Target teammate role ID (e.g. architect, builder-a, reviewer)' },
                agent_type: { type: 'string', description: 'Sub-agent type (plan, worker, explore, tester, reviewer, verifier, recon, solver, forensics, ir)' },
                blocked_by: { type: 'array', items: { type: 'string' }, description: 'Prerequisite task IDs that must complete before this task becomes READY' },
                target_files: { type: 'array', items: { type: 'string' }, description: 'Target file paths this task will edit (used to detect parallel write conflicts within the same DAG wave)' },
                member_id: { type: 'string', description: 'Optional teammate ID for add_member' },
                member_name: { type: 'string', description: 'Teammate display name for add_member' },
                model: { type: 'string', description: 'Teammate model tier ("fast" | "inherit" | explicit model ID) for add_member' },
                effort: { type: 'string', enum: ['off', 'low', 'medium', 'high', 'xhigh', 'max'], description: 'Reasoning effort level for add_member' },
                priority: { type: 'string', enum: ['high', 'normal', 'low'] },
                owner: { type: 'string', description: 'Claimant member ID or sub-agent role' },
                expected_version: { type: 'integer', description: 'Current task version for a change, claim, review, completion or deletion' },
                summary: { type: 'string', description: 'Outcome summary or handover notes' },
                deliverables: { type: 'array', items: { type: 'string' }, description: 'List of produced file paths or verified artifacts' },
                reviewer: { type: 'string', description: 'Target reviewer member ID for submit_review' },
                reason: { type: 'string', description: 'Reason for reject_task / fail_task / dissolve_team' },
                to: { type: 'string', description: 'Mailbox recipient member ID, "captain", or "all"' },
                from: { type: 'string', description: 'Sender ID (defaults to current agent role)' },
                kind: { type: 'string', enum: ['info', 'handoff', 'review_request', 'blocker', 'finding'], description: 'Mailbox message kind' },
                content: { type: 'string', description: 'Mailbox message body' },
                unread_only: { type: 'boolean', description: 'Only return unread messages in read_mailbox' },
                mark_read: { type: 'boolean', description: 'Mark returned messages as read (default true)' },
                check_command: { type: 'string', description: 'Deterministic verification command for ralph_init' },
                auto_advance: { type: 'boolean', description: 'Enable autonomous multi-wave DAG progression in create_team / set_auto_advance' },
                max_waves: { type: 'integer', description: 'Maximum autonomous waves (1..30, default 10) for set_auto_advance / create_team' },
                stale_minutes: { type: 'number', description: 'Staleness threshold in minutes for reap_stale (default 20)' },
                max_rounds: { type: 'integer', description: 'Maximum Ralph convergence rounds (1..15, default 5)' },
                criteria: { type: 'string', description: 'Acceptance criteria for ralph_init' },
                passed: { type: 'boolean', description: 'Whether the deterministic check passed in ralph_advance' },
                check_output: { type: 'string', description: 'Truncated verification command output for ralph_advance' },
                dead_end: { type: 'string', description: 'Failed approach to rule out in future Ralph rounds' },
                progress: { type: 'string', description: 'Confirmed progress item to preserve in Ralph handover' },
                files: { type: 'array', items: { type: 'string' }, description: 'Modified files in this Ralph round' },
            },
            required: ['action'],
        },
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
                if (input.action === 'submit_review' && input.task_id === bound.task.id) {
                    bound.requireReview = true;
                    return { content: 'Review requested. Finish your work and report deliverables. The runtime submits the result.' };
                }
                if (!['status', 'read_mailbox', 'send_message', 'export_report'].includes(input.action))
                    throw new Error('受派队员只负责当前任务，任务状态由交付时的检查结果更新');
            }
            const actor = bound?.owner || String(input.from || input.owner || ctx?.actorRole || 'captain').trim();
            const localNote = isLocal()
                ? '\n[Local Single-Slot Guardrail] Current model runs on a local single-slot engine: execute READY DAG tasks sequentially yourself without spawning concurrent Task sub-agents.'
                : '';

            switch (input.action) {
                case 'create_team': {
                    const initTasks = Array.isArray(input.tasks)
                        ? input.tasks.map(t => ({
                            id: t.id,
                            title: t.title,
                            description: t.description,
                            role: t.role,
                            agentType: t.agent_type || t.agentType,
                            blockedBy: t.blocked_by || t.blockedBy,
                            files: t.target_files || t.files,
                            priority: t.priority,
                        }))
                        : [];
                    const snap = team.createTeam({
                        name: input.name,
                        preset: input.preset || 'fullstack-dev',
                        goal: input.goal || '',
                        members: input.members,
                        tasks: initTasks,
                        captainModel: ctx?.model || '',
                        autoAdvance: input.auto_advance === true,
                        maxAutoWaves: input.max_waves || 10,
                    });
                    const brief = team.renderBoardPrompt({ memberId: actor, snapshot: snap });
                    return {
                        content: `Team "${snap.name}" (${snap.teamId}) created with ${snap.members.length} members and ${snap.tasks.length} tasks (${snap.stats.ready} ready).\n\n${brief}${localNote}`,
                        display: `${snap.name} · ${snap.members.length} 人 / ${snap.tasks.length} 任务`,
                    };
                }
                case 'status': {
                    const snap = team.snapshot();
                    const brief = team.renderBoardPrompt({ memberId: actor, snapshot: snap }) || 'No active collaboration team in this session yet. Call AgentTeam(action="create_team", ...) to create one.';
                    return {
                        content: `${brief}${localNote}`,
                        display: snap.active ? `${snap.stats.completed}/${snap.stats.total} 完成 · ${snap.stats.ready} 就绪` : '未组建团队',
                    };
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
                    return {
                        content: `Added teammate "${m.name}" (id=${m.id}, agentType=${m.agentType}, model=${m.model}, effort=${m.effort}) to team roster.`,
                        display: `已新增队员 ${m.name}`,
                    };
                }
                case 'add_task': {
                    const task = team.addTask({
                        id: input.task_id,
                        title: input.title,
                        description: input.description,
                        role: input.role,
                        agentType: input.agent_type,
                        blockedBy: input.blocked_by,
                        files: input.target_files,
                        priority: input.priority,
                    });
                    const ready = team.isTaskReady(task);
                    const conflicts = (team.computeDagWaves().fileConflicts || []).filter(c => c.taskIds.includes(task.id));
                    const conflictNote = conflicts.length
                        ? `\n[Parallel File Conflict Warning] ${conflicts.map(c => `Wave ${c.wave + 1} file "${c.file}" overlaps across ${c.taskIds.join(', ')} — consider adding blocked_by to serialize edits.`).join(' ')}`
                        : '';
                    return {
                        content: `Added task [${task.id} v${task.version}] "${task.title}" (role=${task.role}/${task.agentType}, ready=${ready}${task.blockedBy.length ? `, blockedBy=${task.blockedBy.join(',')}` : ''}${task.files?.length ? `, targetFiles=${task.files.join(',')}` : ''}).${conflictNote}`,
                        display: `已添加 ${task.id}${ready ? ' · 就绪' : ' · 待依赖'}${conflicts.length ? ' · ⚠写冲突' : ''}`,
                    };
                }
                case 'update_task': {
                    const task = team.updateTask(input.task_id, {
                        title: input.title,
                        description: input.description,
                        role: input.role,
                        agentType: input.agent_type,
                        blockedBy: input.blocked_by,
                        ...(input.target_files !== undefined ? { files: input.target_files } : {}),
                        priority: input.priority,
                    }, { expectedVersion: input.expected_version });
                    return {
                        content: `Updated task [${task.id} v${task.version}] "${task.title}" (status=${task.status}).`,
                        display: `已更新 ${task.id} (v${task.version})`,
                    };
                }
                case 'retry_task': {
                    const task = team.retryTask(input.task_id, { expectedVersion: input.expected_version, reason: input.reason || input.summary || '' });
                    return {
                        content: `Reset task [${task.id} v${task.version}] "${task.title}" to pending (ready=${team.isTaskReady(task)}).`,
                        display: `已重置 ${task.id} 为待就绪`,
                    };
                }
                case 'delete_task': {
                    const removed = team.deleteTask(input.task_id, input.expected_version);
                    return {
                        content: `Deleted task [${removed.id}] "${removed.title}" and cleaned any dangling downstream blocked_by references.`,
                        display: `已删除节点 ${removed.id}`,
                    };
                }
                case 'export_report': {
                    const md = team.exportReportMarkdown();
                    return {
                        content: md,
                        display: '已生成团队战报',
                    };
                }
                case 'set_auto_advance': {
                    const snap = team.setAutoAdvance(input.auto_advance !== false, { maxWaves: input.max_waves });
                    return {
                        content: `Autonomous multi-wave DAG progression is now ${snap.autoAdvance ? 'ENABLED' : 'DISABLED'} (maxAutoWaves=${snap.maxAutoWaves}).`,
                        display: snap.autoAdvance ? '全自动波次已开启' : '全自动波次已关闭',
                    };
                }
                case 'claim_task': {
                    const task = team.claimTask(input.task_id, input.owner || actor, input.expected_version);
                    return {
                        content: `Claimed [${task.id} v${task.version}] "${task.title}" for ${task.owner}. Status is now in_progress.`,
                        display: `${task.owner} 已认领 ${task.id}`,
                    };
                }
                case 'submit_review': {
                    const task = team.submitForReview(input.task_id, { expectedVersion: input.expected_version,
                        actor,
                        summary: input.summary,
                        deliverables: input.deliverables,
                        reviewer: input.reviewer || 'reviewer',
                    });
                    return {
                        content: `Submitted [${task.id} v${task.version}] for review by ${task.reviewer}. A review_request message was posted to the team mailbox.`,
                        display: `${task.id} 已提交复核`,
                    };
                }
                case 'complete_task': {
                    const { task, newlyUnblocked } = team.completeTask(input.task_id, { expectedVersion: input.expected_version,
                        actor,
                        summary: input.summary,
                        deliverables: input.deliverables,
                        reviewNote: input.reason,
                    });
                    const unlockNote = newlyUnblocked.length
                        ? `\nNewly unblocked READY tasks:\n${newlyUnblocked.map(t => `- [${t.id} v${t.version}] (${t.role}/${t.agentType}) ${t.title}`).join('\n')}`
                        : '';
                    return {
                        content: `Completed [${task.id} v${task.version}] "${task.title}".${unlockNote}`,
                        display: `${task.id} 已完成${newlyUnblocked.length ? ` · 解锁 ${newlyUnblocked.length} 项` : ''}`,
                    };
                }
                case 'reject_task': {
                    const task = team.rejectTask(input.task_id, { expectedVersion: input.expected_version,
                        reviewer: actor,
                        reason: input.reason || input.summary || '需要按复核意见修改',
                    });
                    return {
                        content: `Returned [${task.id} v${task.version}] to pending with revision note: ${task.reviewNote}`,
                        display: `${task.id} 已退回修改`,
                    };
                }
                case 'fail_task': {
                    const task = team.failTask(input.task_id, { expectedVersion: input.expected_version,
                        actor,
                        reason: input.reason || input.summary || '执行失败',
                    });
                    return {
                        content: `Marked [${task.id} v${task.version}] as failed and sent a blocker message to captain: ${task.resultSummary}`,
                        display: `${task.id} 标记阻塞/失败`,
                    };
                }
                case 'send_message': {
                    const msg = team.sendMessage({
                        from: actor,
                        to: input.to || 'all',
                        kind: input.kind || 'info',
                        content: input.content || input.summary || '',
                        taskId: input.task_id || bound?.task.id || '',
                    });
                    return {
                        content: `Sent [${msg.kind}] message ${msg.id} from ${msg.from} to ${msg.to}.`,
                        display: `${msg.from} → ${msg.to} (${msg.kind})`,
                    };
                }
                case 'read_mailbox': {
                    const recipient = bound ? actor : input.to || actor;
                    const msgs = team.readMailbox(recipient, {
                        unreadOnly: input.unread_only === true,
                        markAsRead: input.mark_read !== false,
                    });
                    if (!msgs.length)
                        return { content: `Mailbox for ${recipient} is empty.`, display: '暂无新消息' };
                    const body = msgs.map(m => `- [${m.id} · ${m.kind}] ${m.from} → ${m.to}${m.taskId ? ` (${m.taskId})` : ''}: ${m.content}`).join('\n');
                    return {
                        content: `Mailbox (${msgs.length} messages for ${recipient}):\n${body}`,
                        display: `${msgs.length} 条邮箱消息`,
                    };
                }
                case 'ralph_init': {
                    const { ralph, nextPrompt } = team.initRalph({
                        goal: input.goal || team.state.goal || '',
                        checkCommand: input.check_command || '',
                        maxRounds: input.max_rounds || 5,
                        criteria: input.criteria || '',
                    });
                    return {
                        content: `Ralph iterative convergence loop initialized (${ralph.id}, max ${ralph.maxRounds} rounds).\n\n${nextPrompt}`,
                        display: `Ralph 启动 (0/${ralph.maxRounds})`,
                    };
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
                    return {
                        content: `Ralph round ${ralph.round}/${ralph.maxRounds} recorded (status=${ralph.status}).\n\n${nextPrompt || handover}`,
                        display: ralph.status === 'converged' ? `Ralph 已收敛 (${ralph.round}/${ralph.maxRounds})` : `Ralph 第 ${ralph.round}/${ralph.maxRounds} 轮`,
                    };
                }
                case 'dissolve_team': {
                    const snap = team.dissolveTeam(input.reason || '');
                    return {
                        content: `Team "${snap.name}" dissolved (${snap.stats.completed}/${snap.stats.total} tasks completed).`,
                        display: '团队已解散',
                    };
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
