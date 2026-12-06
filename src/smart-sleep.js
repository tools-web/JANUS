/**
 * 0.99.11：模型拿 `sleep 60; tail 日志` 轮询后台命令（审计记录里一次 whisper 转写连着 sleep 60 → sleep 90，白等两分半；
 * 2026 年多篇复盘都说这是代理最常见的空等：明明有结束通知，模型还是睡一觉再看一眼）。
 * 有后台命令在跑时，把命令开头的 sleep 换成“后台命令一结束就醒”的等待，后面的命令照常执行。
 * 只认开头那一个 sleep，后面跟 ; / && / 换行（或什么都不跟）；`sleep 5 &`、`sleep 5 || …`、管道都不碰。
 */
const UNIT = { '': 1, s: 1, m: 60, h: 3600 };
const LEAD = /^\s*sleep\s+(\d+(?:\.\d+)?)([smh]?)[ \t]*(?:(?:;|&&)[ \t]*\n?|\n|$)/;
/** PowerShell 的写法：Start-Sleep 60 / Start-Sleep -Seconds 60 / Start-Sleep -s 60 */
const LEAD_PS = /^\s*Start-Sleep\s+(?:-(?:Seconds|s)\s+)?(\d+(?:\.\d+)?)[ \t]*(?:(?:;|&&)[ \t]*\n?|\n|$)/i;
/** 开头的 sleep：返回 { secs, rest }；不是这种形状返回 null */
export function leadingSleep(cmd) {
    const text = String(cmd ?? '');
    const m = LEAD.exec(text) ?? LEAD_PS.exec(text);
    if (!m)
        return null;
    const secs = Number(m[1]) * UNIT[m[2] ?? ''];
    if (!Number.isFinite(secs) || secs <= 0)
        return null;
    return { secs, rest: text.slice(m[0].length).trim() };
}
/** 短于这个的 sleep 不改（多半是等服务起来、等文件落盘，不是在等后台命令） */
export const SMART_SLEEP_MIN_SECS = 5;
/** 等待结果 → 给模型看的说明 + 卡片上的简短显示 */
export function describeWake(r, secs, took) {
    const s = (n) => `${Math.round(n)}s`;
    if (r.done) {
        return {
            note: `[solo] Instead of sleeping ${s(secs)}, solo waited for your background commands and woke up after ${s(took)} because one finished: \`${String(r.command ?? '').slice(0, 300)}\` (pid ${r.pid ?? '?'}, exit code ${r.exitCode ?? 'unknown'}).\nIts last output:\n${r.tail || '(none)'}\n(No need to sleep while background commands run: you are notified when they exit, or call WaitBackground if you have nothing else to do.)`,
            display: `后台命令 ${s(took)} 就结束了，少等 ${s(Math.max(0, secs - took))}`,
        };
    }
    const list = (r.running ?? []).map(x => `pid ${x.pid}`).join(', ');
    return {
        note: `[solo] Waited ${s(took)} for your background commands instead of a plain sleep; none finished yet${list ? ` (still running: ${list})` : ''}. Rather than sleeping and checking again, keep working or end your turn — you are notified automatically when they exit.`,
        display: `等了 ${s(took)}，后台命令还在跑`,
    };
}
