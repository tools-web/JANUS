// 运行环境（Host）：工具读写文件、跑命令都经过它。本机是 LocalHost，SSH 服务器是 SshHost（ssh.ts）。
// 这样 agent、工具、检查点、项目说明的读取都不用关心代码在哪台机器上。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PATHS } from './config.js';
import { childEnv, cleanOutput, commandArgs, createStreamDecoder, decodeOutput, detectShell, isWin, killTree, killTreeAsync, stripWslNotice } from './shell.js';
import { cachedToolEnv } from './forensics-env.js';
import { wslAwarePath } from './wsl-paths.js';
export class BaseHost {
    resolve(cwd, p) {
        if (!p)
            return cwd;
        if (p === '~' || p.startsWith('~/') || p.startsWith('~\\'))
            p = this.path.join(this.home, p.slice(1));
        // Git Bash 风格 /c/Users/... → C:\Users\...
        if (this.platform === 'win32' && /^\/[a-zA-Z]\//.test(p))
            p = `${p[1]}:${p.slice(2)}`;
        // 2.6.26：WSL 里工具输出的 Linux 路径（/mnt/c/…、/tmp/…、/home/…）→ Windows 上真正对应的位置（见 wsl-paths.js）
        if (this.kind === 'local' && this.platform === 'win32' && p.startsWith('/')) {
            const mapped = wslAwarePath(p, cwd);
            if (mapped)
                return mapped;
        }
        return this.path.resolve(cwd, p);
    }
    /** 显示用：项目内显示相对路径（/ 分隔），项目外显示绝对路径 */
    display(cwd, abs) {
        const rel = this.path.relative(cwd, abs);
        if (!rel)
            return '.';
        return !rel.startsWith('..') && !this.path.isAbsolute(rel) ? rel.split(this.path.sep).join('/') : abs;
    }
    inside(root, abs) {
        const rel = this.path.relative(root, abs);
        return !rel.startsWith('..') && !this.path.isAbsolute(rel);
    }
}
const background = new Map();
export function registerBackground(e) {
    background.set(e.info.id, e);
}
export async function listBackground() {
    const list = [...background.values()];
    await Promise.all(list.filter(e => e.info.running && e.refresh).map(e => e.refresh().catch(() => { })));
    return list.map(e => ({ ...e.info })).sort((a, b) => b.started - a.started);
}
/** 某个后台进程的最新状态（SSH 上的最多每 5 秒去服务器查一次） */
export async function backgroundInfo(id) {
    const e = background.get(id);
    if (!e)
        return undefined;
    if (e.info.running && e.refresh && Date.now() - (e.checkedAt ?? 0) > 5000) {
        e.checkedAt = Date.now();
        await e.refresh().catch(() => { });
    }
    return { ...e.info };
}
export async function stopBackground(id) {
    const e = background.get(id);
    if (!e || !e.info.running)
        return false;
    e.info.stoppedByUser = true;
    await e.stop();
    return true;
}
export async function backgroundLog(id, max = 20_000) {
    const e = background.get(id);
    if (!e)
        return '';
    // 2.6.24：后台日志里 wsl.exe 每次打印的代理提示去掉（启动预览 / WaitBackground / 结束通知都经过这里）
    return stripWslNotice(await e.log(max));
}
// ───────────────────────── 本机 ─────────────────────────
const localProcs = new Set();
process.on('exit', () => {
    for (const p of localProcs)
        killTree(p);
});
// 捆绑的 ripgrep：<app>/vendor/rg/rg.exe（src 的上一级是 app）。没有就回退到 PATH 里的 rg。
const BUNDLED_RG = path.join(path.resolve(fileURLToPath(import.meta.url), '..', '..'), 'vendor', 'rg', process.platform === 'win32' ? 'rg.exe' : 'rg');
let bundledRg;
export function rgBin() {
    if (bundledRg === undefined)
        bundledRg = fs.existsSync(BUNDLED_RG) ? BUNDLED_RG : null;
    return bundledRg ?? 'rg';
}
let rgCache;
/** 需要 ripgrep ≥ 13（--no-require-git）；没有或太旧就用 JS 实现 */
export function localHasRg() {
    if (rgCache !== undefined)
        return rgCache;
    if (process.env.SOLO_NO_RG)
        return (rgCache = false);
    const r = spawnSync(rgBin(), ['--version'], { encoding: 'utf8', windowsHide: true });
    const major = Number(r.stdout?.match(/ripgrep (\d+)/)?.[1] ?? 0);
    return (rgCache = r.status === 0 && major >= 13);
}
function collect(p, o) {
    return new Promise((resolve, reject) => {
        const out = [];
        const err = [];
        const all = [];
        let size = 0;
        const max = o.maxBuffer ?? 50_000_000;
        let timedOut = false;
        let aborted = false;
        let settled = false;
        // 0.99.19：输出超过 maxBuffer 后多出来的部分以前悄悄丢掉、照样当“成功”返回——Grep / Glob 会把残缺结果当完整的交给模型
        // （NeurIPS 2026“残缺结果让 Agent 编造”）。现在记下 overflow，工具据此明说“结果不完整”。
        let overflow = false;
        let timer;
        let forceTimer;
        let exitDrainTimer;
        let exited = false;
        let exitCode = null;
        let exitSig;
        // 2.6.56：Windows Git Bash 下 `nohup cmd > log 2>&1 & echo ok` 等命令派生后台孙进程时，孙进程可能继承底层管道句柄导致 `close` 永不触发，
        // 旧逻辑会白等 60s~180s 直至超时并把刚拉起的后台任务一并 taskkill。顶层 shell `exit` 后若 500ms 无新输出即安全收口。
        const schedulePostExitSettle = () => {
            if (settled || !exited)
                return;
            clearTimeout(exitDrainTimer);
            exitDrainTimer = setTimeout(() => {
                if (settled)
                    return;
                try { p.stdout?.destroy(); } catch { }
                try { p.stderr?.destroy(); } catch { }
                try { p.stdin?.destroy(); } catch { }
                settle({ code: exitCode, stdout: Buffer.concat(out), stderr: Buffer.concat(err), all: Buffer.concat(all), timedOut, aborted, signal: exitSig && !timedOut && !aborted ? exitSig : undefined, overflow });
            }, 500);
            exitDrainTimer.unref?.();
        };
        // 2.6.34：onData 第二个参数告诉调用方是哪个流——流式解码要分流各自保留残片（见 shell.js createStreamDecoder）
        const take = (arr, which) => (d) => {
            o.onData?.(d, which);
            if (exited)
                schedulePostExitSettle();
            if ((size += d.length) > max) {
                overflow = true;
                return;
            }
            arr.push(d);
            all.push(d);
        };
        const settle = (res) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            clearTimeout(forceTimer);
            clearTimeout(exitDrainTimer);
            o.signal?.removeEventListener('abort', onAbort);
            localProcs.delete(p);
            resolve(res);
        };
        const terminate = (kind) => {
            if (settled)
                return;
            if (kind === 'timeout')
                timedOut = true;
            else
                aborted = true;
            killTreeAsync(p);
            if (!forceTimer) {
                forceTimer = setTimeout(() => {
                    try { p.stdout?.destroy(); } catch { }
                    try { p.stderr?.destroy(); } catch { }
                    try { p.stdin?.destroy(); } catch { }
                    settle({ code: null, stdout: Buffer.concat(out), stderr: Buffer.concat(err), all: Buffer.concat(all), timedOut, aborted, signal: undefined, overflow });
                }, 1500);
                forceTimer.unref?.();
            }
        };
        const onAbort = () => terminate('abort');
        p.stdout?.on('data', take(out, 'stdout'));
        p.stderr?.on('data', take(err, 'stderr'));
        if (p.stdin) {
            p.stdin.on('error', () => { });
            p.stdin.end(o.stdin ?? '');
        }
        timer = o.timeout ? setTimeout(() => terminate('timeout'), o.timeout) : undefined;
        o.signal?.addEventListener('abort', onAbort, { once: true });
        if (o.signal?.aborted)
            terminate('abort');
        p.on('error', e => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            clearTimeout(forceTimer);
            clearTimeout(exitDrainTimer);
            o.signal?.removeEventListener('abort', onAbort);
            localProcs.delete(p);
            reject(e);
        });
        p.on('exit', (code, sig) => {
            exited = true;
            exitCode = code;
            exitSig = sig;
            schedulePostExitSettle();
        });
        p.on('close', (code, sig) => {
            // 0.87：被信号杀掉（OOM、kill -9）时 code 是 null，带上 signal，工具据此报错而不是当成正常结束
            settle({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err), all: Buffer.concat(all), timedOut, aborted, signal: sig && !timedOut && !aborted ? sig : undefined, overflow });
        });
    });
}
export class LocalHost extends BaseHost {
    kind = 'local';
    id = 'local';
    label = '本机';
    path = path;
    platform = process.platform;
    home = os.homedir();
    shell;
    shellPref;
    constructor(shellPref) {
        super();
        this.shellPref = shellPref ?? '';
        this.shell = detectShell(shellPref);
    }
    get hasRg() {
        return localHasRg();
    }
    get rgBin() {
        return rgBin();
    }
    async stat(p) {
        try {
            const st = await fsp.stat(p);
            return { isFile: st.isFile(), isDir: st.isDirectory(), size: st.size, mtimeMs: st.mtimeMs };
        }
        catch {
            return null;
        }
    }
    readFile(p) {
        return fsp.readFile(p);
    }
    /** 0.99.46：只读开头 n 个字节（@ 提到几 GB 的镜像时看个文件头，不整个读进来） */
    async readHead(p, n) {
        const fh = await fsp.open(p, 'r');
        try {
            const buf = Buffer.alloc(n);
            const { bytesRead } = await fh.read(buf, 0, n, 0);
            return buf.subarray(0, bytesRead);
        }
        finally {
            await fh.close();
        }
    }
    async writeFile(p, data) {
        await fsp.mkdir(path.dirname(p), { recursive: true });
        await fsp.writeFile(p, data);
    }
    async remove(p) {
        await fsp.rm(p, { force: true });
    }
    async readdir(p) {
        const list = await fsp.readdir(p, { withFileTypes: true });
        return list.map(e => ({ name: e.name, isDir: e.isDirectory() }));
    }
    run(cmd, o = {}) {
        if (o.signal?.aborted)
            return Promise.resolve({ code: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), all: Buffer.alloc(0), timedOut: false, aborted: true, signal: undefined });
        const p = spawn(this.shell.path, commandArgs(this.shell, cmd), { cwd: o.cwd, env: { ...childEnv(), ...cachedToolEnv(), ...o.env }, detached: !isWin, windowsHide: true, stdio: [o.stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
        localProcs.add(p);
        return collect(p, o).catch(e => {
            throw new Error(`无法启动 shell (${this.shell.path}): ${e.message}`);
        });
    }
    exec(file, args, o = {}) {
        if (o.signal?.aborted)
            return Promise.resolve({ code: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), all: Buffer.alloc(0), timedOut: false, aborted: true, signal: undefined });
        const p = spawn(file, args, { cwd: o.cwd, env: { ...childEnv(), ...cachedToolEnv(), ...o.env }, detached: !isWin, windowsHide: true, stdio: [o.stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
        localProcs.add(p);
        return collect(p, o);
    }
    async startBackground(cmd, cwd, extraEnv) {
        fs.mkdirSync(PATHS.tmp, { recursive: true });
        const log = path.join(PATHS.tmp, `bg-${Date.now()}.log`);
        // 0.99.11：必须用 'w'。'a' 在 Windows 上打开的句柄只有追加权限，Git Bash（MSYS）往里写会失败：
        // echo / tail / grep 的输出全丢、命令最后一步写失败返回退出码 1（实测：用户 24 个后台日志 20 个是空的，10 次结束报告 8 次退出码 1）。
        // python.exe、wsl.exe 这类原生程序直接 WriteFile 不受影响，所以以前只有它们的输出能看到。每次都是新文件，'w' 和 'a' 没有区别。
        const fd = fs.openSync(log, 'w');
        const p = spawn(this.shell.path, commandArgs(this.shell, cmd), { cwd, env: { ...childEnv(), ...cachedToolEnv(), ...(extraEnv ?? {}) }, detached: true, windowsHide: true, stdio: ['ignore', fd, fd] });
        fs.closeSync(fd);
        p.unref();
        localProcs.add(p);
        const info = { id: `local:${p.pid}`, pid: p.pid ?? 0, hostId: this.id, host: this.label, command: cmd, cwd, log, started: Date.now(), running: Boolean(p.pid) };
        p.on('exit', code => {
            info.running = false;
            info.exitCode = code;
            localProcs.delete(p);
        });
        p.on('error', () => (info.running = false));
        registerBackground({
            info,
            stop: async () => {
                info.running = false;
                killTreeAsync(p);
            },
            log: async (max) => {
                try {
                    const buf = fs.readFileSync(log);
                    return cleanOutput(decodeOutput(buf.subarray(Math.max(0, buf.length - max * 2)))).slice(-max);
                }
                catch {
                    return '';
                }
            },
        });
        return info;
    }
    // 0.18.0 交互式会话：开着一个程序，stdin 可写、stdout/stderr 增量可读（见 src/interactive.js）。
    openInteractive(cmd, cwd, env = {}) {
        const p = spawn(this.shell.path, commandArgs(this.shell, cmd), {
            cwd, env: { ...childEnv(), ...cachedToolEnv(), PYTHONUNBUFFERED: '1', ...env },
            detached: !isWin, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        });
        localProcs.add(p);
        const handlers = [];
        // 2.6.34：以前每个分块单独 decodeOutput——汉字被切在两块之间时整行被误判成 GBK、变乱码（交给模型的就是乱码）。
        // 现在每个流一个流式解码器，块尾不完整的字符 / 转义序列留到下一块；进程结束时把剩下的冲出来。
        const say = (str) => { if (str) for (const h of handlers) h(str); };
        const decOut = createStreamDecoder(), decErr = createStreamDecoder();
        p.stdout?.on('data', d => say(decOut.push(d)));
        p.stderr?.on('data', d => say(decErr.push(d)));
        p.stdin?.on('error', () => { });
        p.on('error', () => { });
        const closed = new Promise(resolve => p.on('close', code => { say(decOut.end() + decErr.end()); localProcs.delete(p); resolve({ code }); }));
        return Promise.resolve({
            pid: p.pid ?? 0,
            write: (str) => { try { p.stdin?.write(str); } catch { } },
            onData: (cb) => handlers.push(cb),
            kill: () => killTree(p),
            closed,
        });
    }
    async tmpDir() {
        fs.mkdirSync(PATHS.tmp, { recursive: true });
        return PATHS.tmp;
    }
}
let defaultLocal;
/** 进程内共享的本机 Host（shell 偏好变化时重建） */
export function localHost(shellPref) {
    if (!defaultLocal || defaultLocal.shellPref !== (shellPref ?? ''))
        defaultLocal = new LocalHost(shellPref);
    return defaultLocal;
}
