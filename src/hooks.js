import { decodeOutput } from './shell.js';
export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'PreMcpUse', 'PostMcpUse', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SubagentStop', 'PreCompact', 'SessionStart'];
const MAX_OUT = 20_000;
function matches(matcher, tool) {
    if (!matcher || matcher === '*' || tool === undefined)
        return true;
    try {
        return new RegExp(`^(?:${matcher})$`).test(tool);
    }
    catch {
        return matcher === tool;
    }
}
export class Hooks {
    cfg;
    host;
    cwd;
    /** 由外部提供当前会话 id（传给 hook 命令） */
    getSessionId = () => '';
    constructor(cfg, host, cwd) {
        this.cfg = cfg ?? {};
        this.host = host;
        this.cwd = cwd;
    }
    /** 某个事件（以及工具名）有没有配置命令 */
    has(ev, tool) {
        return (this.cfg[ev] ?? []).some(g => matches(g.matcher, tool) && g.hooks?.length);
    }
    async run(ev, payload, signal) {
        const res = { context: [], errors: [] };
        // matcher 匹配的对象：工具事件是工具名，PreCompact 是 manual / auto，SubagentStop 是子 agent 类型，StopFailure 是 error_category
        const tool = [payload.tool_name, payload.trigger, payload.subagent_type, payload.error_category].find((v) => typeof v === 'string');
        const entries = (this.cfg[ev] ?? [])
            .filter(g => matches(g.matcher, tool))
            .flatMap(g => (g.hooks ?? []).filter(c => c?.command).map(c => ({
                cmd: c,
                failClosed: (c.onFailure ?? g.onFailure) === 'block',
            })));
        if (!entries.length)
            return res;
        const input = JSON.stringify({ session_id: this.getSessionId(), cwd: this.cwd, hook_event_name: ev, ...payload });
        const outs = await Promise.all(entries.map(e => this.exec(e.cmd, input, signal)));
        const blocks = [];
        for (const [i, o] of outs.entries()) {
            const { cmd, failClosed } = entries[i];
            const name = cmd.command.length > 60 ? cmd.command.slice(0, 57) + '…' : cmd.command;
            if (o.error) {
                const msg = `${ev} hook「${name}」${o.error}`;
                res.errors.push(msg);
                if (failClosed) {
                    res.failClosed = true;
                    blocks.push(`[Fail-Closed] ${msg}，已按安全默认策略阻止本次执行`);
                }
                continue;
            }
            if (o.code === 2) {
                blocks.push(o.stderr.trim() || o.stdout.trim() || `Blocked by ${ev} hook: ${name}`);
                continue;
            }
            if (o.code !== 0) {
                const msg = `${ev} hook「${name}」退出码 ${o.code}${o.stderr.trim() ? `：${o.stderr.trim().slice(0, 300)}` : ''}`;
                res.errors.push(msg);
                if (failClosed) {
                    res.failClosed = true;
                    blocks.push(`[Fail-Closed] ${msg}，已按安全默认策略阻止本次执行`);
                }
                continue;
            }
            const out = o.stdout.trim();
            if (!out)
                continue;
            let j;
            if (out.startsWith('{')) {
                try {
                    j = JSON.parse(out);
                }
                catch { }
            }
            if (j && typeof j === 'object') {
                const hs = j.hookSpecificOutput ?? {};
                const pd = hs.permissionDecision ?? (j.decision === 'approve' ? 'allow' : undefined);
                if (j.decision === 'block' || pd === 'deny')
                    blocks.push(String(j.reason ?? hs.permissionDecisionReason ?? `Blocked by ${ev} hook`));
                else if (pd === 'allow' || pd === 'ask')
                    res.decision = res.decision === 'ask' ? 'ask' : pd;
                if (typeof hs.additionalContext === 'string' && hs.additionalContext.trim())
                    res.context.push(hs.additionalContext.trim());
            }
            else if (ev === 'UserPromptSubmit' || ev === 'SessionStart' || ev === 'PreCompact') {
                res.context.push(out);
            }
        }
        if (blocks.length) {
            res.block = blocks.join('\n');
            res.decision = 'deny';
        }
        return res;
    }
    async exec(c, input, signal) {
        const timeout = (c.timeout ?? 60) * 1000;
        try {
            const r = await this.host.run(c.command, {
                cwd: this.cwd, signal, timeout, stdin: input, maxBuffer: MAX_OUT * 4,
                env: { SOLO_PROJECT_DIR: this.cwd, CLAUDE_PROJECT_DIR: this.cwd },
            });
            const s = (b) => decodeOutput(b).slice(0, MAX_OUT);
            const error = r.timedOut ? `超时（${c.timeout ?? 60}s）` : r.aborted ? '已中断' : undefined;
            return { code: r.code, stdout: s(r.stdout), stderr: s(r.stderr), error };
        }
        catch (e) {
            return { code: null, stdout: '', stderr: '', error: `无法启动：${e?.message ?? e}` };
        }
    }
}
/** 给工具结果追加 hook 的反馈 */
export function hookNote(ev, text) {
    return `[${ev} hook] ${text}`;
}
