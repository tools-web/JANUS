/**
 * 等后台命令结束（参考“异步工具 + wait”的做法：长任务放后台，模型只在真正需要结果时才阻塞等待）。
 * 等待期间可以随时点停止；超时就返回目前的输出，命令继续在后台跑。
 */
export const WaitBackgroundTool = {
    name: 'WaitBackground',
    description: `Wait for a background command (started with run_in_background, or moved to the background automatically) to finish, then get its exit code and the end of its output.
- Use it only when your next step really needs that result and there is nothing else useful to do meanwhile (e.g. waiting for a cracking job, a long scan, a build, or an image analysis). Otherwise keep working: you are notified automatically when a background command exits.
- pid: the pid shown when it was started; omit it to wait for whichever of your background commands finishes first.
- timeout_seconds: how long to wait (default 300, max 1800). On timeout the command keeps running and you get its latest output; you can wait again or check its log file.
- Don't use it for dev servers or watchers — they never exit.`,
    schema: {
        type: 'object',
        properties: {
            pid: { type: 'integer', description: 'pid of the background command (omit = whichever finishes first)' },
            timeout_seconds: { type: 'integer', description: 'Maximum seconds to wait (default 300, max 1800)' },
        },
    },
    readOnly: true,
    label: i => (i.pid ? `pid ${i.pid}` : '任意后台命令') + `，最多 ${Math.min(Math.max(Number(i.timeout_seconds) || 300, 5), 1800)}s`,
    async run(input, ctx) {
        if (!ctx.waitBackground)
            throw new Error('Background commands are not available here');
        const secs = Math.min(Math.max(Number(input.timeout_seconds) || 300, 5), 1800);
        const pid = input.pid ? Number(input.pid) : undefined;
        const t0 = Date.now();
        const r = await ctx.waitBackground(pid, secs * 1000);
        const took = Math.round((Date.now() - t0) / 1000);
        if (r.none)
            return { content: pid ? `No background command with pid ${pid} is being tracked in this session (it may have finished and been reported already).${r.known ? `\nLast known state: ${r.known}` : ''}` : 'There are no running background commands in this session.', isError: Boolean(pid), display: '没有后台命令' };
        if (r.done)
            return {
                content: `Background command finished after waiting ${took}s: \`${r.command.slice(0, 300)}\` (pid ${r.pid}, exit code ${r.exitCode ?? 'unknown'}).\nLast output:\n${r.tail || '(none)'}`,
                display: `已结束，退出码 ${r.exitCode ?? '未知'}`,
            };
        if (r.aborted)
            return { content: 'Interrupted by user while waiting. The background command keeps running.', isError: true, display: '已中断' };
        return {
            content: `Still running after ${took}s (the command keeps running in the background):\n${r.running.map(x => `- pid ${x.pid}: \`${x.command.slice(0, 200)}\`\n  latest output:\n${x.tail || '  (none yet)'}`).join('\n')}\nWait again, do something else meanwhile, or read the log file.`,
            display: `${took}s 后仍在运行`,
        };
    },
};
