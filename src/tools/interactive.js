// 0.18.0 Interactive 工具：开着一个程序跨多轮交互（见 src/interactive.js）。主 agent 专用。
import { dangerReason } from '../permissions.js';
import { sensitiveCommand } from '../sensitive.js';
import { endedText, listInteractive, readInteractive, sendInteractive, startInteractive, stopInteractive } from '../interactive.js';
const clampWait = (v, def) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, 200), 120_000) : def;
};
const cmdOf = (i) => String(i?.command ?? i?.input ?? '');
export function makeInteractiveTool(host, cwd) {
    return {
        name: 'Interactive',
        description: `Hold an interactive program open ACROSS turns and talk to it. Unlike the shell tool (runs one command, then the process exits), this keeps ONE process alive so its state persists between calls: variables in a REPL, breakpoints and the stopped process in gdb, an open socket to a remote target.
Use it for: a language REPL (python3 -i, sage, node, irb), a debugger (gdb -q ./bin, then pwndbg/gef), a network client to a CTF service (nc host port, socat), a database shell (sqlite3 db, mysql), or any program that reads commands on stdin and keeps running.
Actions (field "action"):
- start {command, cwd?}: launch the program; returns a session id and the first output. Prefer an explicitly interactive/unbuffered invocation (python3 -i, gdb -q, stdbuf -oL -eL ...). There is no real TTY, so full-screen / curses programs (vim, less, top) will NOT work — read files with the Read tool instead.
- send {id, input, enter?, waitMs?}: send one line to the program (enter defaults to true = append newline). Returns only the output that appeared since your last call. For raw bytes or to avoid the newline, set enter:false.
- read {id, waitMs?}: wait for and return new output without sending anything — use after a slow computation, or to read a startup banner / prompt.
- stop {id}: end the session.
- list: list open sessions.
Runs on ${host.label}. waitMs bounds how long one call waits for output (default ~2s for start/read, ~4s for send); if a program is still working, just call read again. Keep anything that matters (leaked addresses, offsets, found values, a flag) in Notes — session output is not replayed and may scroll off.`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['start', 'send', 'read', 'stop', 'list'], description: 'start | send | read | stop | list' },
                command: { type: 'string', description: 'start: the program to launch, e.g. "python3 -i" or "gdb -q ./chall" or "nc 10.0.0.5 1337"' },
                cwd: { type: 'string', description: 'start only: working directory (defaults to the session cwd)' },
                id: { type: 'string', description: 'send / read / stop: the session id from start (e.g. "is1")' },
                input: { type: 'string', description: 'send: the line/bytes to send to the program' },
                enter: { type: 'boolean', description: 'send: append a newline (press Enter). Default true; set false for raw bytes' },
                waitMs: { type: 'number', description: 'start / send / read: max milliseconds to wait for output this call' },
            },
            required: ['action'],
        },
        // list / read / stop 不改任何东西，算只读（默认模式下不必询问）；start / send 走正常权限
        readOnly: (i) => ['list', 'read', 'stop'].includes(i?.action),
        ruleArg: (i) => cmdOf(i),
        danger: (i) => ((i?.action === 'start' || i?.action === 'send') ? dangerReason(cmdOf(i)) : undefined),
        sensitive: (i) => ((i?.action === 'start' || i?.action === 'send') ? sensitiveCommand(cmdOf(i)) : undefined),
        label: (i) => {
            const a = i?.action;
            if (a === 'start')
                return `开 ${cmdOf(i).slice(0, 40)}`;
            if (a === 'send')
                return `${i?.id ?? ''} ← ${String(i?.input ?? '').slice(0, 30)}`;
            if (a === 'read')
                return `读 ${i?.id ?? ''}`;
            if (a === 'stop')
                return `停 ${i?.id ?? ''}`;
            return a === 'list' ? '列出会话' : (a ?? '');
        },
        async run(input, ctx) {
            const action = input?.action;
            const render = (r) => {
                const head = `[${r.id}] ${r.running ? '运行中' : endedText(r)}`;
                const body = (r.output ?? '').trim();
                return `${head}\n${body || '（本次没有新输出；程序可能在等待输入，或还在计算——可以再 read 一次）'}`;
            };
            switch (action) {
                case 'start': {
                    const command = String(input?.command ?? '').trim();
                    if (!command)
                        throw new Error('start 需要 command（要启动的程序）。');
                    const dir = input?.cwd ? host.resolve(cwd, String(input.cwd)) : cwd;
                    const s = await startInteractive(host, command, dir, {});
                    ctx.ui?.info?.(`已开交互会话 ${s.id}：${command}`);
                    const r = await readInteractive(s.id, { maxMs: clampWait(input?.waitMs, 2000), idleMs: 400, signal: ctx.signal });
                    return { content: render(r), display: `会话 ${s.id}` };
                }
                case 'send': {
                    const id = String(input?.id ?? '').trim();
                    if (!id)
                        throw new Error('send 需要 id（start 返回的会话号，例如 "is1"）。');
                    if (typeof input?.input !== 'string')
                        throw new Error('send 需要 input（要发给程序的内容）。');
                    const r = await sendInteractive(id, input.input, { enter: input?.enter, maxMs: clampWait(input?.waitMs, 4000), idleMs: 400, signal: ctx.signal });
                    return { content: render(r), display: `${id} ← ${String(input.input).slice(0, 24)}` };
                }
                case 'read': {
                    const id = String(input?.id ?? '').trim();
                    if (!id)
                        throw new Error('read 需要 id。');
                    const r = await readInteractive(id, { maxMs: clampWait(input?.waitMs, 2000), idleMs: 400, signal: ctx.signal });
                    return { content: render(r), display: `读 ${id}` };
                }
                case 'stop': {
                    const id = String(input?.id ?? '').trim();
                    if (!id)
                        throw new Error('stop 需要 id。');
                    const ok = stopInteractive(id);
                    ctx.ui?.info?.(ok ? `已停止交互会话 ${id}` : `没有会话 ${id}`);
                    return { content: ok ? `Session ${id} stopped.` : `No session ${id}.`, display: ok ? `停 ${id}` : '无此会话' };
                }
                case 'list': {
                    const list = listInteractive();
                    if (!list.length)
                        return { content: '没有打开的交互会话。', display: '0 个会话' };
                    const lines = list.map(s => `${s.id} · ${s.running ? '运行中' : `已结束(${s.exitCode ?? '?'})`} · ${s.host} · ${String(s.command).slice(0, 60)}`);
                    return { content: `打开的交互会话：\n${lines.join('\n')}`, display: `${list.length} 个会话` };
                }
                default:
                    throw new Error(`未知 action「${action}」。可用：start | send | read | stop | list`);
            }
        },
    };
}
