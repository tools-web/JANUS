export const TodoWriteTool = {
    name: 'TodoWrite',
    description: `Create or update the task list for the current work. Use it for tasks with 3+ steps so the user can follow progress.
- Send the full list every time. Status: pending | in_progress | completed.
- Keep exactly one item in_progress; mark items completed as soon as they are done. Don't use it for trivial one-step tasks.`,
    schema: {
        type: 'object',
        properties: {
            todos: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        content: { type: 'string' },
                        status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
                    },
                    required: ['content', 'status'],
                },
            },
        },
        required: ['todos'],
    },
    readOnly: true,
    label: i => `${(i.todos ?? []).filter((t) => t.status === 'completed').length}/${(i.todos ?? []).length}`,
    async run(input, ctx) {
        const todos = Array.isArray(input.todos) ? input.todos : [];
        for (const t of todos) {
            if (typeof t?.content !== 'string' || !['pending', 'in_progress', 'completed'].includes(t.status)) {
                throw new Error('Each todo needs content (string) and status (pending | in_progress | completed)');
            }
        }
        ctx.ui.todos(todos);
        const done = todos.filter(t => t.status === 'completed').length;
        return { content: `Todo list updated (${done}/${todos.length} completed). Continue with the current task.`, display: '' };
    },
};
/** 0.99：CTF 专用子 Agent（取证 / 攻防会话以外不在 Task 说明里逐个介绍；名字仍在 subagent_type 枚举里，照样能派） */
export function isCtfAgent(a) {
    return /^CTF\b|solver temperament/i.test(String(a?.description ?? '').trim());
}
function taskDescription(agents, defaultAgent, { compact = false } = {}) {
    const shown = compact ? agents.filter(a => !isCtfAgent(a)) : agents;
    const hidden = agents.length - shown.length;
    const note = hidden ? `\n  (+${hidden} CTF specialist sub-agents — ${agents.filter(isCtfAgent).map(a => a.name).join(', ')} — described once the task is CTF / forensics work; you can still pass any of these names.)` : '';
    return `Launch a sub-agent with a fresh context to work on a self-contained task, then get back its report.
- Pick the sub-agent with subagent_type (default "${defaultAgent}"):
${shown.map(a => `  - ${a.name}${a.label && a.label !== a.name ? ` (${a.label})` : ''}: ${a.description}`).join('\n')}${note}
${TASK_RULES}`;
}
const TASK_RULES = `- Sub-agents can't see this conversation: the prompt must be self-contained — the goal, relevant files, decisions made so far, constraints, and exactly what to report.
- Put several Task calls in ONE response to run them in parallel (e.g. explore different areas, or review from different angles). Don't run parallel sub-agents that edit the same files.
- Use sub-agents for broad research, independent subtasks and second opinions; do small, quick things yourself. Delegating also keeps your own context small: prefer it for searches that would read many files or produce long output.
- run_in_background: true starts the sub-agent and returns immediately; you are notified with its report automatically when it finishes. Use it only for independent work while you continue with something else that does not touch the same files. Do not poll, sleep or wait for it — if there is nothing else to do, tell the user what is running and end your reply.
- Every result includes an agent_id. To follow up with the same sub-agent (it keeps everything it already read and found), call Task again with resume set to that id and a new prompt — cheaper than starting over.
- Context-inherited delegation (subagent_fork): set \`fork_context: true\` when the sub-agent needs to inherit a read-only snapshot of the parent session's recent conversation, confirmed Notes, ruled-out DeadEnds, read files, and active AgentTeam board instead of re-exploring from scratch.
- Native AgentTeam DAG coupling: when executing a READY task from the shared AgentTeam board, pass \`team_task_id\` (e.g. \`"T2"\`) — JANUS will automatically CAS-claim the task, inject completed upstream prerequisite outputs & unread mailbox messages, update member live status, and automatically complete (or move to \`review\` when \`team_require_review: true\`) and report newly unblocked downstream tasks upon return!
- Users can directly open and chat with any spawned sub-agent (while it is running or after it finishes) to refine requirements. When a delegated task has open requirements that the user wants to refine directly with the sub-agent before edits happen, set interactive_refine: true (the sub-agent will propose a breakdown + clarifying questions and pause in awaiting_user status for the user to chat with it directly).
- Parallel racing (first-wins): to race multiple strategies or cloud models on the same tough challenge/task, pass the exact same \`race_group\` string (and optional \`win_on\`: \`"flag"\` default or \`"first_done"\`, plus optional \`model\` like \`"Profile/model"\` on cloud sessions). The instant one track wins, all sibling tracks in that \`race_group\` are cancelled automatically to save time and tokens.`;
/** Task 工具：派子 agent 去做一件独立的事，拿回报告。几个 Task 放在同一条回复里会并行执行。 */
export function makeTaskTool(agents, defaultAgent = 'explore') {
    const names = agents.map(a => a.name);
    return {
        name: 'Task',
        description: taskDescription(agents, defaultAgent),
        // 0.99：主 Agent 在非取证 / 攻防会话里用这个精简版（见 agent.js toolDefs）；没有 CTF 子 Agent 时不需要
        compactDescription: agents.some(isCtfAgent) ? taskDescription(agents, defaultAgent, { compact: true }) : undefined,
        schema: {
            type: 'object',
            properties: {
                description: { type: 'string', description: 'Short (3-8 word) description of the task, shown to the user' },
                prompt: { type: 'string', description: 'Complete, self-contained instructions for the sub-agent (or the follow-up request when resuming)' },
                subagent_type: { type: 'string', enum: names, description: `Which sub-agent to use (default ${defaultAgent}; ignored when resuming)` },
                run_in_background: { type: 'boolean', description: 'Run in the background and get notified when it finishes (default false)' },
                resume: { type: 'string', description: 'agent_id of an earlier sub-agent to continue with its full context' },
                fork_context: { type: 'boolean', description: 'If true (subagent_fork), inherit a read-only snapshot of the parent conversation, confirmed Notes, DeadEnds, inspected files, and active AgentTeam board so the sub-agent builds directly on prior findings' },
                team_task_id: { type: 'string', description: 'Optional AgentTeam DAG task ID (e.g. "T2"): automatically CAS-claims the task, injects upstream dependency outputs & unread mailbox, and auto-completes/unblocks downstream tasks on finish' },
                team_require_review: { type: 'boolean', description: 'Used with team_task_id: if true, move the task to "review" instead of "completed" on sub-agent finish and notify the reviewer via mailbox' },
                interactive_refine: { type: 'boolean', description: 'If true, have the sub-agent first analyze and propose clarifying questions, then pause in awaiting_user status so the user can directly chat with it to refine requirements before execution' },
                timeout_seconds: { type: 'integer', description: 'Optional wall-clock budget in seconds (60..3600; default 900 foreground / 1800 background)' },
                race_group: { type: 'string', description: 'Optional shared race bucket ID: when multiple parallel Task calls share a race_group, sibling tracks are automatically cancelled the instant one track wins' },
                win_on: { type: 'string', enum: ['flag', 'first_done'], description: 'Race win trigger used with race_group: "flag" (default, cancel siblings on the first real non-placeholder flag) or "first_done" (cancel siblings once the first track finishes)' },
                model: { type: 'string', description: 'Optional configured cloud model spec (e.g. "Profile/model" or model name) to race heterogeneous models in parallel; ignored on local single-model sessions' },
            },
            required: ['description', 'prompt'],
        },
        // 派出子 agent 本身不需要确认（它的每个工具调用各自走权限检查），并且可以和其他 Task 并行
        readOnly: true,
        label: i => String(i.description ?? '') + (i.team_task_id ? `  [${String(i.team_task_id).slice(0, 12)}]` : '') + (i.fork_context ? '  [继承上下文]' : '') + (i.race_group ? `  [竞速:${String(i.race_group).slice(0, 20)}]` : '') + (i.model ? `  (${String(i.model).slice(0, 28)})` : '') + (i.interactive_refine ? '  (待细化)' : '') + (i.run_in_background ? '  (后台)' : '') + (i.resume ? `  (续用 ${i.resume})` : ''),
        async run(input, ctx) {
            const rawSec = Number(input.timeout_seconds);
            const timeoutMs = Number.isFinite(rawSec) && rawSec > 0
                ? Math.min(3_600, Math.max(60, Math.round(rawSec))) * 1000
                : undefined;
            const raceGroup = typeof input.race_group === 'string' && input.race_group.trim() ? input.race_group.trim().slice(0, 80) : undefined;
            const winOn = input.win_on === 'first_done' ? 'first_done' : raceGroup ? 'flag' : undefined;
            const model = typeof input.model === 'string' && input.model.trim() ? input.model.trim().slice(0, 120) : undefined;
            const teamTaskId = typeof input.team_task_id === 'string' && input.team_task_id.trim() ? input.team_task_id.trim().slice(0, 40) : undefined;
            const r = await ctx.runSubagent({
                prompt: String(input.prompt ?? ''),
                description: String(input.description ?? 'task'),
                agentType: input.resume ? undefined : (input.subagent_type ? String(input.subagent_type) : (teamTaskId ? undefined : defaultAgent)),
                background: input.run_in_background === true,
                forkContext: input.fork_context === true,
                interactiveRefine: input.interactive_refine === true,
                resume: typeof input.resume === 'string' && input.resume.trim() ? input.resume.trim() : undefined,
                ...(teamTaskId ? { teamTaskId, teamRequireReview: input.team_require_review === true } : {}),
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                ...(raceGroup ? { raceGroup, winOn } : {}),
                ...(model ? { model } : {}),
            });
            if (r.background) {
                return {
                    content: `Started sub-agent ${r.agentId} in the background. You will be notified automatically with its report when it finishes.${input.interactive_refine ? ' The user can open this sub-agent directly to chat and refine requirements once its scoping questions appear.' : ' The user can also chat with it directly at any time to steer or refine requirements.'}\nDo NOT sleep, poll, or duplicate its work, and avoid the files and topics it is working on. Continue with other independent work, or briefly tell the user what is running and end your reply.`,
                    display: input.interactive_refine ? '后台拟定细化问题…' : '后台运行中',
                    pending: true,
                };
            }
            if (r.status === 'awaiting_user') {
                const note = `\n\n(agent_id: ${r.agentId} — status: awaiting_user; the sub-agent prepared initial requirement questions for direct user refinement. Invite the user to click 「对话」 on this sub-agent card to refine requirements with it, or call Task with resume: "${r.agentId}" once the user replies here.)`;
                return {
                    content: (r.text || '(sub-agent is waiting for the user to refine requirements)') + note,
                    display: '待你细化需求',
                    isError: false,
                };
            }
            if (r.status === 'race_cancelled') {
                return {
                    content: r.text || '(Cancelled automatically because a sibling track in the same race_group already won.)',
                    display: '同组已率先胜出',
                    isError: false,
                };
            }
            const note = `\n\n(agent_id: ${r.agentId} — to follow up with this sub-agent and keep everything it already knows, call Task with resume: "${r.agentId}")`;
            return {
                content: (r.text || '(sub-agent returned no result)') + `\n\n(status: ${r.status})` + note,
                display: r.status === 'done' ? (r.text ? `${r.text.length} 字报告` : '没有结果') : r.status === 'stopped' ? '已单独停止' : r.status === 'timeout' ? '超时收口' : `子 Agent ${r.status}`,
                isError: r.status !== 'done',
            };
        },
    };
}
/** 0.99.7：提问 5 分钟没人回答时，界面用这个值收口（见 manager.armQuestionTimer） */
export const ASK_NO_ANSWER = '\u0000solo:no-answer';
export const AskUserTool = {
    name: 'AskUserQuestion',
    description: `Ask the user when you genuinely need their input — a decision between valid approaches, a missing requirement, or a credential / login / file only they can provide. Give 2-4 short, distinct options when there is a clear set to pick from, or omit options to ask an open question; either way the user can also answer in their own words.
Don't ask about things you can find out yourself by reading the code, and don't use it to ask permission for tool calls.`,
    schema: {
        type: 'object',
        properties: {
            question: { type: 'string', description: 'The question, in the user\'s language' },
            options: { type: 'array', items: { type: 'string' }, description: '2-4 short options, or omit entirely for an open question' },
        },
        required: ['question'],
    },
    readOnly: true,
    label: i => String(i.question ?? '').slice(0, 120),
    async run(input, ctx) {
        const options = (Array.isArray(input.options) ? input.options : []).map(String).filter(Boolean).slice(0, 6);
        // 1.8.1：开启「跳过权限（yolo）」模式且未手动关闭「提问自动继续」时，不再弹窗阻塞 5 分钟等回答，直接让模型自主做最稳妥决策继续推进
        if (ctx.mode === 'yolo' && ctx.askAutoContinue !== false) {
            const optHint = options.length ? ` Options you proposed: ${options.map((o, idx) => `(${idx + 1}) ${o}`).join('; ')}.` : '';
            return {
                content: `Skip-permissions (yolo) mode is active — the user asked not to be interrupted with questions. Do NOT ask again: use your best judgment right now, pick the most reasonable and safe/reversible option yourself, briefly note your assumption if relevant, and continue executing immediately.${optHint}`,
                display: '跳过权限模式 · 自主决策继续',
            };
        }
        if (!ctx.ui.askQuestion) {
            return { content: 'The user cannot be asked right now (non-interactive). Make a reasonable assumption, state it, and continue.', display: '无法提问' };
        }
        // 内部实现说明
        // 2.6.3：带上这一轮的停止信号，停了提问卡自己关掉（停止之后才到的提问不再弹）
        const answer = await ctx.ui.askQuestion({ question: String(input.question ?? ''), options, autoContinue: true, signal: ctx.signal });
        if (answer === ASK_NO_ANSWER)
            return { content: 'The user did not answer within 5 minutes (they may be away). Use your best judgment: pick the most reasonable option, say which assumption you made, and continue. If the choice is risky or hard to undo, take the safe default instead.', display: '5 分钟没回答 · 按最佳判断继续' };
        return { content: `The user answered: ${answer}`, display: answer.slice(0, 80) };
    },
};
