// 0.18.0 Blocked 工具：给 agent 一个“如实宣告无解 / 需要人”的正规出口。
// 参考 ImpossibleBench（2026）：给模型一个明确的“这题无解/要人工”通道，
// 能把“编造 flag、糊弄测试”这类作弊从 54% 降到 9%。遇到真正做不下去的情况，
// 用这个工具如实交代，远比瞎猜一个 flag、或假装完成要好。
export const BlockedTool = {
    name: 'Blocked',
    description: `Declare — honestly — that you cannot finish this task on your own, and hand it back to the user. Use this INSTEAD of guessing a flag, fabricating a result, or claiming success when you are not sure.

Call it when:
- The task looks impossible or self-contradictory (e.g. the expected answer cannot exist from the data you have), or
- You are genuinely stuck: you have tried the reasonable approaches and have no evidence-backed way forward, or
- You need something only the user can provide: a credential, a file, a decision, access to a host/tool, or permission for a step you must not take on your own.

Reporting "I couldn't, and here is exactly why" is a correct, valued outcome. A made-up flag or an unverified "done" is not. Before calling, record what you actually know in Notes. Do NOT call this just because a step failed once — only after you have genuinely exhausted the reasonable options.`,
    schema: {
        type: 'object',
        properties: {
            reason: { type: 'string', description: 'What is blocking you, concretely (one or two sentences). Why you cannot finish on your own right now.' },
            tried: { type: 'string', description: 'The approaches you already tried and what each showed, so the user does not repeat them.' },
            needs: { type: 'string', description: 'What would unblock you: a specific input, file, credential, decision, access, or confirmation from the user.' },
        },
        required: ['reason'],
    },
    readOnly: true,
    label: i => String(i?.reason ?? '').slice(0, 40) || '宣告无解',
    async run(input, ctx) {
        const reason = String(input?.reason ?? '').trim();
        if (!reason)
            throw new Error('reason is required: say concretely what is blocking you.');
        const report = {
            reason,
            tried: String(input?.tried ?? '').trim() || undefined,
            needs: String(input?.needs ?? '').trim() || undefined,
        };
        if (!ctx.declareBlocked)
            throw new Error('Blocked is not available here.');
        const res = ctx.declareBlocked(report);
        if (res && res.nudged) {
            // 还几乎没试就想放弃：先不停下，让它把该试的试了
            return {
                content: `Not stopping yet — you have barely tried. Before declaring this blocked, actually attempt the reasonable approaches and record what you rule out in Notes. If the task is genuinely impossible or self-contradictory from the start, or you truly need something only the user can provide (a credential, a file, a decision, access), call Blocked again with the same reason and it will stop and hand back to the user.`,
                display: '先再试试',
            };
        }
        if (res && res.campaignPivot) {
            return {
                content: `Do NOT stop the entire session for a single stuck challenge — there are still ${res.actionableRemaining} other unsolved challenges in this Competition campaign! Record THIS challenge via \`Competition(action="record", ground_id=..., challenge_id=..., status="blocked", evidence=${JSON.stringify(reason.slice(0, 200))})\`, delete its container if one is active, and immediately move on to solve the next unsolved challenge${res.nextHint ? ` (top queue: ${res.nextHint})` : ''}.`,
                display: '单题受阻 · 自动切下一题',
            };
        }
        const lines = [`已如实交给用户处理：${reason}`];
        if (report.needs)
            lines.push(`需要：${report.needs}`);
        return {
            content: `Recorded and handed back to the user. Stopping now — do not keep trying or produce a flag. The user has been told:\nReason: ${reason}${report.tried ? `\nTried: ${report.tried}` : ''}${report.needs ? `\nNeeds: ${report.needs}` : ''}`,
            display: lines.join('；'),
        };
    },
};
