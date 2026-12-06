import { stripWslNotice } from './shell.js';
// 0.18.0 持续交互式会话：把一个程序开着、跨多轮对话和它交互（REPL、gdb、nc、sqlite…）。
// 参考 EnIGMA（2026）：CTF 里能“开着 gdb / 连着远端服务一来一回”是解题的关键缺口。
// 进程存在本模块的注册表里（不在对话历史里），所以上下文压缩不会影响到会话存活；
// 每次调用只把“上次之后的新输出”交给模型，老输出被压缩掉也不碍事。宿主（本机 / SSH）各自实现 openInteractive。
const MAX_OUTPUT = 400_000; // 每个会话最多留最近约 40 万字符
const sessions = new Map();
let seq = 0;
export function listInteractive() {
    return [...sessions.values()]
        .map(s => ({ id: s.id, command: s.command, cwd: s.cwd, running: s.running, exitCode: s.exitCode, started: s.started, host: s.host, pid: s.pid }))
        .sort((a, b) => b.started - a.started);
}
export function openInteractiveSummaries() {
    return [...sessions.values()].filter(s => s.running).map(s => `${s.id}（${String(s.command).slice(0, 60)}）`);
}
export async function startInteractive(host, cmd, cwd, env = {}) {
    const id = `is${++seq}`;
    const session = { id, command: cmd, cwd, host: host.label, hostId: host.id, started: Date.now(), running: true, output: '', cursor: 0, lastDataAt: Date.now(), pid: 0, exitCode: undefined };
    const handle = await host.openInteractive(cmd, cwd, env);
    session.handle = handle;
    session.pid = handle.pid ?? 0;
    handle.onData((s) => {
        if (!s)
            return;
        session.output += s;
        if (session.output.length > MAX_OUTPUT) {
            const drop = session.output.length - MAX_OUTPUT;
            session.output = session.output.slice(drop);
            session.cursor = Math.max(0, session.cursor - drop);
        }
        session.lastDataAt = Date.now();
    });
    Promise.resolve(handle.closed).then((info) => {
        session.running = false;
        session.exitCode = info?.code ?? null;
        session.lost = Boolean(info?.lost);
        session.lastDataAt = Date.now();
    }).catch(() => { session.running = false; });
    sessions.set(id, session);
    return session;
}
function getSession(id) {
    // 2.6.22：会话 id 是 is1、is2…，模型常只写数字（"1"）或写成 "IS1"——白耗一轮。能唯一对上就直接用
    const raw = String(id ?? '').trim();
    const s = sessions.get(raw) ?? sessions.get(raw.toLowerCase()) ?? (/^\d+$/.test(raw) ? sessions.get(`is${raw}`) : undefined);
    if (!s)
        throw new Error(`没有交互会话「${id}」。用 action "list" 看有哪些会话，或用 "start" 新开一个。`);
    return s;
}
function drain(session, { idleMs = 400, maxMs = 4000, signal } = {}) {
    return new Promise(resolve => {
        const start = Date.now();
        const tick = () => {
            if (signal?.aborted || !session.running)
                return resolve();
            const idle = Date.now() - session.lastDataAt;
            if (idle >= idleMs || Date.now() - start >= maxMs)
                return resolve();
            setTimeout(tick, Math.min(80, idleMs));
        };
        setTimeout(tick, Math.min(80, idleMs));
    });
}
function takeNew(session) {
    const chunk = session.output.slice(session.cursor);
    session.cursor = session.output.length;
    // 2.6.24：交互会话里起 wsl 时同样去掉那行代理提示
    return stripWslNotice(chunk);
}
function result(s, output) {
    return { id: s.id, output, running: s.running, exitCode: s.exitCode, lost: Boolean(s.lost) };
}
/** 会话结束的说明：SSH 断线单独说清楚（0.88） */
export function endedText(s) {
    return s.lost
        ? '已结束（SSH 连接断了，程序随连接一起没了；输出可能不完整，要继续请重新 start 一个会话）'
        : `已结束（退出码 ${s.exitCode ?? '未知'}）`;
}
export async function readInteractive(id, opts = {}) {
    const s = getSession(id);
    await drain(s, opts);
    return result(s, takeNew(s));
}
export async function sendInteractive(id, input, opts = {}) {
    const s = getSession(id);
    if (!s.running) {
        // 0.88：以前这里调了两次 takeNew，第一次就把剩下的输出取走了，程序结束前最后那段输出会丢
        const rest = takeNew(s);
        return result(s, `（会话${endedText(s)}）` + (rest ? `\n${rest}` : ''));
    }
    const enter = opts.enter !== false;
    try {
        s.handle.write(enter ? `${input}\n` : input);
    }
    catch (e) {
        throw new Error(`写入会话失败：${e?.message ?? e}`);
    }
    await drain(s, opts);
    return result(s, takeNew(s));
}
export function stopInteractive(id) {
    const s = sessions.get(id);
    if (!s)
        return false;
    try {
        s.handle?.kill();
    }
    catch { }
    s.running = false;
    return true;
}
export function stopAllInteractive(hostId) {
    for (const s of sessions.values()) {
        if (hostId && s.hostId !== hostId)
            continue;
        try {
            s.handle?.kill();
        }
        catch { }
        s.running = false;
    }
}
