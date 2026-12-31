import { cleanOutput, decodeOutput } from './shell.js';
import { fitTranscript, isUserTurn } from './context.js';
import { truncateMiddle } from './tools/fsutil.js';
import { isAbort, sleep } from './providers/common.js';
export { parseGoalArgs } from '../desktop/renderer/src/goal-command.js';
/** 0 = 不限轮数，做到达成为止 */
export const DEFAULT_GOAL_ROUNDS = 0;
/** 检查命令的超时 */
const CHECK_TIMEOUT = 10 * 60_000;
/** 交回给模型的命令输出最多这么长（保留开头和结尾） */
const CHECK_OUTPUT_CHARS = 6000;
export function newGoal(text, o = {}) {
    const n = Math.max(0, Math.round(Number(o.maxRounds) || DEFAULT_GOAL_ROUNDS));
    return {
        text: text.trim(),
        check: o.check?.trim() || undefined,
        maxRounds: n,
        rounds: 0,
        status: 'active',
        since: Date.now(),
    };
}
/** 每轮开始时交给模型的说明 */
export function goalReminder(g) {
    const how = g.check
        ? `When you finish, solo runs \`${g.check}\` in the project directory; the goal only counts as met when it exits with code 0. Run it yourself before you finish.`
        : 'When you finish, an independent reviewer checks what you did against the goal and does not take your word for it, so back up your claims with evidence (test output, command results, what you verified).';
    return `<system-reminder>\nThe user has set a goal for this session: ${g.text}\n${how}\nKeep working until the goal is met; don't stop to ask for confirmation. If you are genuinely blocked (you need information, credentials, access or a decision only the user can provide), say exactly what you need and stop.\n</system-reminder>`;
}
/** 没达成时交回给模型、让它接着做的消息（kind: 'goal'） */
export function goalFeedback(g, v) {
    return `[Goal check: not met yet (automatic continuation ${g.rounds}${g.maxRounds ? ` of ${g.maxRounds}` : ''})]\nGoal: ${g.text}\n${v.detail}\n\nKeep working towards the goal. Fix the cause instead of working around the check, and verify before you finish.`;
}
/** 跑检查命令：退出码 0 算达成 */
export async function runGoalCheck(host, cwd, command, signal, onData) {
    const r = await host.run(command, { cwd, signal, timeout: CHECK_TIMEOUT, maxBuffer: 5_000_000, onData });
    const output = cleanOutput(decodeOutput(r.all)).trimEnd();
    const ok = r.code === 0 && !r.timedOut && !r.aborted;
    const why = r.timedOut ? `超时（${CHECK_TIMEOUT / 60_000} 分钟）` : r.aborted ? '被中断' : `退出码 ${r.code}`;
    return {
        met: ok,
        code: r.code,
        output,
        summary: ok ? `${command} 通过` : `${command} 未通过（${why}）`,
        detail: ok
            ? `\`${command}\` exited with code 0.`
            : `The check command \`${command}\` ${r.timedOut ? 'timed out' : `exited with code ${r.code}`}. Its output${output.length > CHECK_OUTPUT_CHARS ? ' (head and tail)' : ''}:\n${truncateMiddle(output || '(no output)', CHECK_OUTPUT_CHARS)}`,
    };
}

export const JUDGE_SYSTEM = `You are an independent reviewer. A coding agent was told to keep working until a goal set by the user is met. From the transcript, decide whether the goal is met now.
Be skeptical: the agent's own claims ("all tests pass", "done", "fixed") don't count without supporting evidence in the transcript, such as tool results or command output. If the transcript shows failures, missing pieces, skipped requirements or unverified work, the goal is not met.
Never call tools. Reply with a single JSON object and nothing else:
{"met": true or false, "blocked": true or false, "reason": "...", "next": "..."}
- met: the goal is fully achieved according to the evidence.
- blocked: the agent cannot make progress without the user (it needs information, credentials, access or a decision only the user can give). False whenever it could keep going by itself.
- reason: one or two sentences explaining the verdict, written in the language of the goal.
- next: if not met, the most important remaining work, concretely (in the language of the goal); empty if met.`;
/** 评估时给的对话：设定目标之后的部分（至少从最后一次你发的消息开始），太长就截掉中间 */
export function judgeTranscript(messages, since, maxChars = 40_000) {
    let start = messages.findIndex(m => isUserTurn(m) && (m.ts ?? 0) >= since);
    if (start < 0) {
        start = 0;
        for (let i = messages.length - 1; i >= 0; i--) {
            if (isUserTurn(messages[i])) {
                start = i;
                break;
            }
        }
    }
    return fitTranscript(messages.slice(start), maxChars);
}
/** 只接受完整独立的 JSON 对象（可包在单个 JSON 代码围栏内），不从示例或散文中猜测验收。 */
export function parseVerdict(text) {
    if (typeof text !== 'string') return undefined;
    let body = text.trim();
    const fenced = body.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i);
    if (fenced)
        body = fenced[1].trim();
    try {
        const j = JSON.parse(body);
        if (!j || Array.isArray(j) || typeof j !== 'object' || typeof j.met !== 'boolean')
            return undefined;
        if (Object.hasOwn(j, 'blocked') && typeof j.blocked !== 'boolean') return undefined;
        return { met: j.met, blocked: j.blocked === true, reason: String(j.reason ?? '').trim(), next: String(j.next ?? '').trim() };
    }
    catch {
        return undefined;
    }
}
/** 没有检查命令：让模型以评估者的身份只看证据判断（不带工具）；2.6.59 遇流式中途 TLS 断帧等可重试瞬态错误自动退避重试，避免一夜自主目标因单次代理抖动骤停 */
export async function judgeGoal(provider, g, messages, signal, onRetry, serviceTier = 'default', { retryDelayMs = 1200, maxAttempts = 3 } = {}) {
    const transcript = judgeTranscript(messages, g.since);
    const isRetryableStreamDrop = (err) => {
        if (!err || isAbort(err, signal)) return false;
        if (err.retryable === true) return true;
        const msg = `${err?.code ?? ''} ${err?.cause?.code ?? ''} ${err?.message ?? ''}`;
        return /ERR_SSL|ERR_HTTP2|ERR_CONNECTION|ECONNRESET|ETIMEDOUT|SEC_E_MESSAGE_ALTERED|0x8009030f|unexpected eof|socket hang up|TLS.*传输帧异常|回复输出到一半断开了/i.test(msg);
    };
    let res;
    for (let attempt = 1; ; attempt++) {
        try {
            res = await provider.call({ oneShot: true,
                system: JUDGE_SYSTEM,
                messages: [{ role: 'user', content: [{ type: 'text', text: `<goal>\n${g.text}\n</goal>\n\n<transcript>\n${transcript}\n</transcript>\n\nIs the goal met? Reply with the JSON object only.` }] }],
                tools: [],
                signal,
                noServerTools: true,
                serviceTier,
            }, { onText() { }, onThinking() { }, onRetry: (n, ms) => onRetry?.(n, ms) });
            break;
        }
        catch (err) {
            if (attempt >= maxAttempts || !isRetryableStreamDrop(err)) throw err;
            const wait = Math.max(0, Math.round(retryDelayMs * attempt * (0.85 + Math.random() * 0.3)));
            onRetry?.(attempt, wait);
            if (wait > 0)
                await sleep(wait, signal);
        }
    }
    const failed = message => Object.assign(new Error(message), { usage: res.usage, serviceTier: res.serviceTier });
    if (signal?.aborted || res.stopReason !== 'end_turn')
        throw failed(`目标评估回复未完整结束（${signal?.aborted ? 'aborted' : res.stopReason ?? 'unknown'}），未采用评估结果。`);
    const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    const v = parseVerdict(text);
    if (!v) throw failed(`评估结果看不懂：${text.slice(0, 200) || '（空）'}`);
    const verdict = {
        met: v.met,
        blocked: !v.met && v.blocked,
        summary: v.reason || (v.met ? '目标已达成' : '目标还没有达成'),
        next: v.met ? undefined : v.next || undefined,
        detail: v.met
            ? `The reviewer judged the goal met: ${v.reason}`
            : `An independent reviewer judged that the goal is not met yet.\nReason: ${v.reason || '(none given)'}${v.next ? `\nRemaining work: ${v.next}` : ''}`,
    };
    return { verdict, usage: res.usage, serviceTier: res.serviceTier };
}
