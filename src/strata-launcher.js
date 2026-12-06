// 在 Solo 内直接启动 / 停止 Strata 本地模型引擎。
//
// 做法：复用 Strata 自带的启动方式 `strata launch`（docs/TERMINAL_LAUNCH.md），
// 以无界面后台服务方式拉起已安装的本地模型，再交给 local-provider 的健康检查接管。
// 不重写引擎启动、不下载权重、不改默认模型；只调用 Strata 已有的命令并读取它打印的进度。
//
// 契约参考：Niko1221/Strata control 0.1.46，0.99.14 起按 0.1.66（Strata 0.2.20）复核——下面三条参数没变：
//   strata launch --model <size> --context <n> --port <n> --access local --no-tui --yes
//   strata launch --stop [--preset NAME]
//   strata launch --status --output json
// 0.1.66 的 Control 装在 %LOCALAPPDATA%\Strata\components\control\<版本>（active.json 指向），见 activeControlDirs。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { resolveSoloHome } from './solo-home.js';

const isWin = process.platform === 'win32';
const DEFAULT_PORT = 8080;
const DEFAULT_CONTEXT = 131072;
const START_TIMEOUT_MS = 30 * 60 * 1000;   // 本地大模型冷加载可能数分钟；给足余量，期间持续回传进度
const CALL_TIMEOUT_MS = 90 * 1000;         // status / stop 这类快命令的上限
const LOG_RING = 400;                       // 回传给界面的最近日志行数上限

const readJSON = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};
const exists = (p) => { try { return !!p && fs.existsSync(p); } catch { return false; } };

/** 一个能启动 Strata 的安装位置：control 目录 + 可执行入口。 */
function resolveLaunchers(controlDir) {
    const out = [];
    if (!controlDir || !exists(path.join(controlDir, 'strata.py'))) return out;
    const strataPy = path.join(controlDir, 'strata.py');
    const bundled = path.join(controlDir, 'python', 'python.exe');
    const venv = isWin
        ? path.join(controlDir, '.venv', 'Scripts', 'python.exe')
        : path.join(controlDir, '.venv', 'bin', 'python');
    if (isWin && exists(bundled)) out.push({ kind: 'python', exe: bundled, args: [strataPy], bundled: true });
    if (exists(venv)) out.push({ kind: 'python', exe: venv, args: [strataPy], bundled: false });
    // 兜底：交给 Strata 自己的启动脚本去找 Python
    const cmd = isWin ? path.join(controlDir, 'bin', 'strata.cmd') : path.join(controlDir, 'bin', 'strata');
    if (exists(cmd)) out.push({ kind: 'script', exe: cmd, args: [], shell: isWin });
    return out;
}

/** 在系统 PATH 上找到的 `strata`（作为最后兜底）。 */
function strataOnPath() {
    try {
        const r = spawnSync(isWin ? 'where' : 'which', ['strata'], { windowsHide: true, encoding: 'utf8' });
        const line = String(r.stdout || '').split(/\r?\n/).map(s => s.trim()).find(Boolean);
        return line && exists(line) ? line : null;
    } catch { return null; }
}

/** Strata 更新后正在用的 Control：<components>\control\active.json 的 folder（只认一层普通目录名） */
export function activeControlDirs(home = os.homedir()) {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roots = [process.env.STRATA_COMPONENTS_DIR, path.join(local, 'Strata', 'components')].filter(Boolean);
    const out = [];
    for (const root of roots) {
        const active = readJSON(path.join(root, 'control', 'active.json'));
        const folder = typeof active?.folder === 'string' ? active.folder : '';
        if (/^[A-Za-z0-9_.-]{1,64}$/.test(folder) && folder !== '.' && folder !== '..')
            out.push(path.join(root, 'control', folder));
    }
    return out;
}
/**
 * Strata 启动日志里的“Windows 提交内存快用完”警告（#1607：内存 + 页面文件到顶时引擎会无提示退出，0xC0000409）。
 * 返回给用户看的中文说明；不是这类行返回 null。2026-11-17 用户本机实测：上限 104.3 GiB，只剩 0.6 GiB，引擎随后退出重启。
 */
export function commitLimitHint(line) {
    const m = /commit limit is ([\d.]+) GiB[^,]*,? and ([\d.]+) GiB of it is left/i.exec(String(line ?? ''));
    return m ? commitHintText(m[1], m[2]) : null;
}
function commitHintText(limit, left) {
    return `Windows 可用的提交内存只剩 ${left} GiB（内存 + 页面文件一共 ${limit} GiB），本地模型可能会在运行中无提示退出。“系统托管”的页面文件平时只有几 GB、用到才慢慢涨，模型一次要几十 GB 时来不及。建议改成固定大小：Win+R 输入 SystemPropertiesPerformance → 高级 → 虚拟内存「更改」→ 取消「自动管理」→ 选一个空间够的盘，自定义大小初始 32768、最大 65536（MB）→ 设置 → 重启；或者关掉占内存多的程序、换更短的上下文。`;
}
/** Strata 自己留的余量（"keeps 4.0 GiB free"）：模型起来后可用提交内存少于这个就提醒 */
export const COMMIT_FREE_MIN_GIB = 4;
/**
 * 0.99.14 更正：模型起来后直接量 Windows 现在的提交上限和剩余（Win32_OperatingSystem 的 TotalVirtualMemorySize / FreeVirtualMemory，KB），
 * 不够才提醒。以前读服务日志——那个日志跨多次启动一直追加，会把上一次运行的旧警告当成这次的（用户改好页面文件后还在报）。
 * 返回中文说明或 null；不是 Windows / 量不到也返回 null。
 */
export function commitMemoryHint(measure = measureCommit) {
    const m = measure();
    if (!m || !(m.limitGiB > 0) || !(m.freeGiB >= 0) || m.freeGiB >= COMMIT_FREE_MIN_GIB)
        return null;
    return commitHintText(m.limitGiB.toFixed(1), m.freeGiB.toFixed(1));
}
function measureCommit() {
    if (!isWin)
        return null;
    try {
        const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$o = Get-CimInstance Win32_OperatingSystem; "$($o.TotalVirtualMemorySize) $($o.FreeVirtualMemory)"'],
            { windowsHide: true, encoding: 'utf8', timeout: 15_000 });
        const [total, free] = String(r.stdout || '').trim().split(/\s+/).map(Number);
        return Number.isFinite(total) && Number.isFinite(free) && total > 0 ? { limitGiB: total / 1048576, freeGiB: free / 1048576 } : null;
    }
    catch {
        return null;
    }
}
/** 候选 control 目录（去重、保序）。 */
function candidateControlDirs(home, override) {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const cands = [];
    const push = (p) => { if (p && !cands.includes(p)) cands.push(p); };
    // 1) 用户/配置显式指定
    if (override) { push(override); push(path.join(override, 'control')); }
    if (process.env.STRATA_HOME) { push(process.env.STRATA_HOME); push(path.join(process.env.STRATA_HOME, 'control')); }
    // 2) 0.99.14：`strata update` / 应用内更新把新 Control 装在 components\control\<版本>，active.json 指向当前那版；
    //    旧安装目录（native-host.json 里记的 repo\control）原样留着、仍是旧版，所以先认这里，否则一直调旧版 CLI
    for (const p of activeControlDirs(home)) push(p);
    // 3) Strata 自己记录的仓库位置
    const nativeHost = readJSON(path.join(home, '.strata', 'data', 'native-host.json'));
    if (nativeHost?.repo) push(path.join(nativeHost.repo, 'control'));
    // 3) 常见安装位置
    push(path.join(local, 'Programs', 'Strata', 'control'));
    push(path.join(local, 'Strata', 'terminal'));
    push(path.join(local, 'Strata', 'terminal', 'control'));
    if (!isWin) {
        const share = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
        push(path.join(share, 'strata', 'terminal'));
    }
    return cands;
}

/** 从 native-tune 记录里推断默认模型/上下文/视觉；读不到就给保守默认。 */
function defaultsFromInstall(home) {
    const tuneDir = path.join(home, '.strata', 'data', 'native-tune');
    const base = { model: '', context: DEFAULT_CONTEXT, vision: 'on', port: DEFAULT_PORT, modelName: '', available: false };
    let files = [];
    try { files = fs.readdirSync(tuneDir).filter(f => f.endsWith('.json')); } catch { return base; }
    // 取最近修改的一份 tune
    let best = null, bestMtime = -1;
    for (const f of files) {
        const full = path.join(tuneDir, f);
        let mtime = 0;
        try { mtime = fs.statSync(full).mtimeMs; } catch { }
        const data = readJSON(full);
        if (data && mtime > bestMtime) { best = { file: f, data }; bestMtime = mtime; }
    }
    if (!best) return base;
    const size = path.basename(best.file, '.json');     // 例如 iq3_s
    const d = best.data || {};
    const ctx = Number.isSafeInteger(d.max_context) && d.max_context > 0 ? d.max_context
        : (Array.isArray(d.args) ? ((i => (i >= 0 ? Number(d.args[i + 1]) : 0))(d.args.indexOf('--max-context'))) : 0);
    return {
        model: size,
        context: Number.isSafeInteger(ctx) && ctx > 0 ? ctx : DEFAULT_CONTEXT,
        vision: d.ui_vision_enabled === false ? 'off' : 'on',
        port: DEFAULT_PORT,
        modelName: typeof d.model_name === 'string' ? d.model_name : '',
        available: true,
    };
}

/** 探测本机的 Strata 安装与默认启动参数。只读、无副作用。 */
export function detectStrata({ override } = {}) {
    const home = os.homedir();
    let controlDir = null, launcher = null;
    for (const dir of candidateControlDirs(home, override)) {
        const launchers = resolveLaunchers(dir);
        if (launchers.length) { controlDir = dir; launcher = launchers[0]; break; }
    }
    if (!controlDir) {
        const onPath = strataOnPath();
        if (onPath) { launcher = { kind: 'script', exe: onPath, args: [], shell: false }; controlDir = path.dirname(onPath); }
    }
    let version = '';
    try {
        const vf = controlDir && path.join(controlDir, 'VERSION');
        if (exists(vf)) version = fs.readFileSync(vf, 'utf8').trim();
    } catch { }
    const defaults = defaultsFromInstall(home);
    return {
        found: !!launcher,
        controlDir,
        launcher,
        version,
        defaults,
        // 已安装模型（有 native-tune 记录即视为可直接启动）
        modelInstalled: defaults.available,
    };
}

/**
 * 0.99.14：看 `strata launch --plan --output json` 的 download 段决定怎么启动，别在启动里等下载。
 * Strata 0.2.16+ 的 --drafting auto 会先下 DFlash2 草稿模型（1.2 GB）：网慢时启动卡几个小时、没网时这一步失败；
 * 这时改用已在本机的 MTP（--drafting mtp），照样能用，只是少一点提速。缺引擎或模型权重的不替用户下载，直接说明。
 * 返回 { extra: [...] , note } 或 { error }；plan 读不出来（旧版 Control）返回 {}，照旧启动。
 */
export function planLaunchArgs(plan) {
    const dl = plan?.plan?.download ?? plan?.download;
    if (!dl || typeof dl !== 'object')
        return {};
    if (dl.engine_missing)
        return { error: '本机还没有装好 Strata 引擎：先在 Strata 里更新（或运行 strata update），JANUS 不替你下载引擎。' };
    const parts = Array.isArray(dl.parts) ? dl.parts : [];
    if (!(Number(dl.gb) > 0) && !parts.length)
        return {};
    const other = parts.filter(p => p?.kind !== 'dflash2');
    if (other.length)
        return { error: `启动前还要下载 ${Number(dl.gb).toFixed(1)} GB（${other.map(p => p.label || p.kind).join('、')}）：JANUS 不替你下载模型文件，请先在 Strata 里把这个模型装好。` };
    return { extra: ['--drafting', 'mtp'], note: `DFlash2 草稿模型还没下载（${Number(dl.gb).toFixed(1)} GB）：这次先用本机已有的 MTP 启动，不等下载；想要更快可以在 Strata 里下好它。` };
}
/**
 * 0.99.14：Strata 会记住上次启动用的 --drafting。solo 因为草稿模型没下好临时用了 MTP 的话，以后就一直是 MTP——
 * 实测同一个改代码任务 DFlash2 比 MTP 快 27%（104 vs 82 tok/s）。所以只在“上次是 solo 换的”（state.forcedMtp）、
 * Strata 记着 mtp、而按 auto 启动已经不用下载时，换回 --drafting auto；你自己在 Strata 里选的 MTP 不动。
 * 返回 { extra, note, clear } 或 {}。
 */
export function restoreDrafting(planNow, planAuto, state = {}) {
    const remembered = planNow?.plan?.settings?.drafting;
    if (!state?.forcedMtp || remembered !== 'mtp')
        return remembered && remembered !== 'mtp' && state?.forcedMtp ? { clear: true } : {};
    const dl = planAuto?.plan?.download;
    if (!dl || Number(dl.gb) > 0 || (Array.isArray(dl.parts) && dl.parts.length))
        return {};
    return { extra: ['--drafting', 'auto'], note: 'DFlash2 草稿模型已经就绪：换回自动（比 MTP 快约 1/4）。', clear: true };
}
const readState = file => readJSON(file) ?? {};
const writeState = (file, v) => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); } catch { } };
/** 校验并规整一次启动的参数。 */
function sanitizeOptions(opts = {}, defaults = {}) {
    const model = String(opts.model || defaults.model || '').trim();
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(model)) throw new Error('模型标识无效（例如 iq3_s）。');
    let context = Number(opts.context ?? defaults.context ?? DEFAULT_CONTEXT);
    if (!Number.isSafeInteger(context) || context < 1024 || context > 2_000_000) context = DEFAULT_CONTEXT;
    let port = Number(opts.port ?? defaults.port ?? DEFAULT_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) port = DEFAULT_PORT;
    const vision = ['on', 'off', 'gpu', 'cpu'].includes(opts.vision) ? opts.vision
        : (defaults.vision === 'off' ? 'off' : 'on');
    return { model, context, port, vision };
}

function buildLaunchArgv(launcher, sub, extra) {
    // launcher.args 里已含 strata.py（python 入口）；脚本入口则为空
    return { exe: launcher.exe, argv: [...launcher.args, ...sub, ...extra], shell: !!launcher.shell };
}

function childEnv() {
    const env = { ...process.env, PYTHONUTF8: '1', PYTHONNOUSERSITE: '1' };
    delete env.PYTHONHOME;
    delete env.PYTHONPATH;
    return env;
}

/** 运行一个短命令（status / stop / plan），收集输出。 */
function runStrata(install, sub, { timeoutMs = CALL_TIMEOUT_MS } = {}) {
    return new Promise((resolve) => {
        if (!install?.found) return resolve({ ok: false, code: -1, stdout: '', stderr: '未检测到 Strata 安装。' });
        const { exe, argv, shell } = buildLaunchArgv(install.launcher, sub, []);
        let stdout = '', stderr = '', done = false;
        let child;
        try {
            child = spawn(exe, argv, { cwd: install.controlDir, env: childEnv(), windowsHide: true, shell, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) { return resolve({ ok: false, code: -1, stdout: '', stderr: String(e?.message || e) }); }
        const timer = setTimeout(() => { if (!done) { done = true; try { killTree(child); } catch { } resolve({ ok: false, code: -1, stdout, stderr: stderr || '命令超时。', timedOut: true }); } }, timeoutMs);
        child.stdout.on('data', d => { stdout += d; if (stdout.length > 512 * 1024) stdout = stdout.slice(-512 * 1024); });
        child.stderr.on('data', d => { stderr += d; if (stderr.length > 128 * 1024) stderr = stderr.slice(-128 * 1024); });
        child.on('error', e => { if (!done) { done = true; clearTimeout(timer); resolve({ ok: false, code: -1, stdout, stderr: String(e?.message || e) }); } });
        child.on('close', code => { if (!done) { done = true; clearTimeout(timer); resolve({ ok: code === 0, code, stdout, stderr }); } });
    });
}

function killTree(child) {
    if (!child || child.killed || child.exitCode != null) return;
    if (isWin && child.pid) {
        try { spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); return; } catch { }
    }
    try { child.kill('SIGTERM'); } catch { }
}

function parseJSONLine(text) {
    // Strata 的 --output json 会在最后一行打印一个 JSON 对象
    const lines = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].startsWith('{')) { try { return JSON.parse(lines[i]); } catch { } }
    }
    return null;
}

/**
 * Strata 本地引擎启动器。管理单个"启动中/运行中"的生命周期，并把 Strata 的进度行回传界面。
 * health 由外部注入（复用 local-provider 的 inspectLocalProvider），避免本模块依赖 fetch 细节。
 */
export class StrataLauncher {
    constructor({ detect = detectStrata, health = null, stateFile = path.join(resolveSoloHome(), 'strata-launch.json') } = {}) {
        this._detect = detect;
        this._stateFile = stateFile;   // 0.99.14：记“草稿模型是不是 solo 临时换成 MTP 的”，见 restoreDrafting
        this._measureCommit = measureCommit;   // 测试替身用
        this._health = health;            // async ({port}) => { ok, status, loaded }
        this._state = 'idle';             // idle | starting | running | stopping
        this._child = null;
        this._runId = 0;
        this._port = DEFAULT_PORT;
        this._log = [];
        this._lastError = '';
        this._preset = '';
    }

    get state() { return this._state; }

    detect(opts) { return this._detect(opts); }

    snapshot() {
        return { state: this._state, port: this._port, preset: this._preset, log: this._log.slice(-40), error: this._lastError || undefined };
    }

    _emit(onProgress, ev) {
        if (ev.line != null) { this._log.push(ev.line); if (this._log.length > LOG_RING) this._log = this._log.slice(-LOG_RING); }
        try { onProgress?.({ runId: this._runId, state: this._state, port: this._port, ...ev }); } catch { }
    }

    /** 启动（或复用已运行的）本地模型。返回最终状态；期间通过 onProgress 流式回传。 */
    async start(options = {}, onProgress) {
        if (this._state === 'starting' || this._state === 'stopping')
            throw new Error(this._state === 'starting' ? '模型正在启动中。' : '模型正在停止中，请稍候。');
        const install = this._detect(options.detect);
        if (!install.found) throw new Error('未检测到 Strata 安装。请先安装 Strata，或在设置里指定其安装目录。');
        const opt = sanitizeOptions(options, install.defaults);
        this._port = opt.port;
        this._preset = '';
        this._lastError = '';
        this._log = [];
        this._memWarned = false;
        const runId = ++this._runId;

        // 已经在跑同一端口就直接复用，不重复拉起
        const pre = this._health ? await this._health({ port: opt.port }).catch(() => null) : null;
        if (pre && (pre.status === 'ready' || pre.status === 'unloaded' || pre.status === 'loading' || pre.reachable)) {
            this._state = 'running';
            this._emit(onProgress, { line: `检测到 127.0.0.1:${opt.port} 已有 Strata 服务，直接复用。`, phase: 'reuse' });
            return { ok: true, reused: true, state: 'running', port: opt.port, status: pre.status };
        }

        this._state = 'starting';
        this._emit(onProgress, { line: `正在启动本地模型 ${opt.model}（上下文 ${opt.context}，端口 ${opt.port}，图片 ${opt.vision}）…`, phase: 'launch' });

        // 0.99.14：先看计划里要不要下载东西（只读，不启动），见 planLaunchArgs
        const plan = await runStrata(install, ['launch', '--plan', '--model', opt.model, '--context', String(opt.context), '--output', 'json'], { timeoutMs: CALL_TIMEOUT_MS });
        if (runId !== this._runId)
            return { ok: false, superseded: true };
        const planNow = parseJSONLine(plan.stdout);
        let decided = planLaunchArgs(planNow);
        if (decided.error) {
            this._state = 'idle';
            this._lastError = decided.error;
            this._emit(onProgress, { line: decided.error, phase: 'error', level: 'error' });
            return { ok: false, state: 'idle', error: decided.error };
        }
        const state = readState(this._stateFile);
        if (decided.extra) {
            writeState(this._stateFile, { ...state, forcedMtp: true, at: Date.now() });
        }
        else if (state.forcedMtp) {
            const auto = planNow?.plan?.settings?.drafting === 'mtp'
                ? parseJSONLine((await runStrata(install, ['launch', '--plan', '--model', opt.model, '--context', String(opt.context), '--drafting', 'auto', '--output', 'json'], { timeoutMs: CALL_TIMEOUT_MS })).stdout)
                : null;
            const back = restoreDrafting(planNow, auto, state);
            if (back.clear)
                writeState(this._stateFile, { ...state, forcedMtp: false });
            if (back.extra)
                decided = back;
        }
        if (decided.note)
            this._emit(onProgress, { line: decided.note, phase: 'log', level: decided.extra?.[1] === 'auto' ? 'info' : 'warn' });

        const sub = ['launch', '--model', opt.model, '--context', String(opt.context), '--vision', opt.vision,
            '--access', 'local', '--port', String(opt.port), '--no-tui', '--yes', ...(decided.extra ?? [])];
        const { exe, argv, shell } = buildLaunchArgv(install.launcher, sub, []);

        return await new Promise((resolve, reject) => {
            let child, settled = false;
            const finish = (fn, arg) => { if (settled) return; settled = true; clearTimeout(timer); if (this._child === child) this._child = null; fn(arg); };
            try {
                child = spawn(exe, argv, { cwd: install.controlDir, env: childEnv(), windowsHide: true, shell, stdio: ['ignore', 'pipe', 'pipe'] });
            } catch (e) { this._state = 'idle'; return reject(new Error('无法启动 Strata：' + String(e?.message || e))); }
            this._child = child;

            const timer = setTimeout(() => {
                this._lastError = '启动超时。';
                this._state = 'idle';
                this._emit(onProgress, { line: '启动超时，已终止。可到 Strata 查看引擎日志。', phase: 'error', level: 'error' });
                killTree(child);
                finish(reject, new Error('启动超时（模型可能过大或引擎异常）。'));
            }, START_TIMEOUT_MS);

            const onLine = (raw) => {
                const line = raw.replace(/\s+$/, '');
                if (!line) return;
                if (runId !== this._runId) return;
                const level = /^\s*\[X\]|error|failed|traceback/i.test(line) ? 'error' : /^\s*\[!\]|warn/i.test(line) ? 'warn' : 'info';
                this._emit(onProgress, { line, phase: 'log', level });
                const hint = commitLimitHint(line);
                if (hint && !this._memWarned) {
                    this._memWarned = true;
                    this._emit(onProgress, { line: hint, phase: 'log', level: 'warn', memory: true });
                }
            };
            let outBuf = '', errBuf = '', tail = '';
            child.stdout.on('data', d => { outBuf += d; tail = (tail + d).slice(-8192); let i; while ((i = outBuf.indexOf('\n')) >= 0) { onLine(outBuf.slice(0, i)); outBuf = outBuf.slice(i + 1); } });
            child.stderr.on('data', d => { errBuf += d; tail = (tail + d).slice(-8192); let i; while ((i = errBuf.indexOf('\n')) >= 0) { onLine(errBuf.slice(0, i)); errBuf = errBuf.slice(i + 1); } });

            child.on('error', e => {
                this._state = 'idle';
                this._lastError = String(e?.message || e);
                finish(reject, new Error('Strata 启动失败：' + this._lastError));
            });

            child.on('close', async (code) => {
                if (outBuf) onLine(outBuf); if (errBuf) onLine(errBuf);
                if (runId !== this._runId) { finish(resolve, { ok: false, superseded: true }); return; }
                if (code === 0) {
                    // Strata 以后台服务方式常驻，CLI 退出即代表已开始服务；再做一次健康确认
                    this._state = 'running';
                    let status = 'unknown';
                    if (this._health) {
                        const h = await this._health({ port: this._port }).catch(() => null);
                        status = h?.status || 'unknown';
                    }
                    this._emit(onProgress, { line: `本地模型已启动并在 127.0.0.1:${this._port} 提供服务。`, phase: 'ready' });
                    // 0.99.14：模型起来后量一下 Windows 现在还剩多少提交内存（不读服务日志：它跨多次启动追加，会误报旧警告）
                    if (!this._memWarned) {
                        const hint = commitMemoryHint(this._measureCommit);
                        if (hint) {
                            this._memWarned = true;
                            this._emit(onProgress, { line: hint, phase: 'log', level: 'warn', memory: true });
                        }
                    }
                    finish(resolve, { ok: true, state: 'running', port: this._port, status });
                } else {
                    this._state = 'idle';
                    const msg = (tail.split(/\r?\n/).filter(Boolean).slice(-4).join(' ') || `退出码 ${code}`).slice(0, 400);
                    this._lastError = msg;
                    this._emit(onProgress, { line: `启动结束但未成功（${msg}）。`, phase: 'error', level: 'error' });
                    finish(resolve, { ok: false, state: 'idle', code, error: msg });
                }
            });
        });
    }

    /** 停止由 Solo/Strata launch 启动的本地服务。 */
    async stop(options = {}, onProgress) {
        const install = this._detect(options.detect);
        const wasChild = this._child;
        this._state = 'stopping';
        this._runId++;                      // 让仍在进行的 start 作废
        this._emit(onProgress, { line: '正在停止本地模型…', phase: 'stop' });
        if (wasChild) { try { killTree(wasChild); } catch { } this._child = null; }
        let result = { ok: false };
        if (install.found) {
            const sub = this._preset ? ['launch', '--stop', '--preset', this._preset] : ['launch', '--stop'];
            const r = await runStrata(install, sub, { timeoutMs: CALL_TIMEOUT_MS });
            for (const l of String(r.stdout || '').split(/\r?\n/)) if (l.trim()) this._emit(onProgress, { line: l.trim(), phase: 'log' });
            result = { ok: r.ok, code: r.code, output: String(r.stdout || '').trim().slice(0, 400) };
        } else {
            this._emit(onProgress, { line: '未检测到 Strata 安装，已停止 JANUS 侧的启动进程。', phase: 'stop', level: 'warn' });
            result = { ok: true, local: true };
        }
        this._state = 'idle';
        this._emit(onProgress, { line: '本地模型已停止。', phase: 'stopped' });
        return result;
    }

    /** 查询 Strata launch 当前运行状态（结合健康检查）。 */
    async status(options = {}) {
        const install = this._detect(options.detect);
        const out = { found: install.found, version: install.version, controlDir: install.controlDir,
            defaults: install.defaults, modelInstalled: install.modelInstalled, state: this._state, port: this._port, running: [] };
        if (!install.found) return out;
        const r = await runStrata(install, ['launch', '--status', '--output', 'json'], { timeoutMs: CALL_TIMEOUT_MS });
        const parsed = parseJSONLine(r.stdout);
        if (parsed?.ok && Array.isArray(parsed.running)) {
            out.running = parsed.running.map(x => ({ name: x.name, state: x.state, port: x.port, url: x.url }));
            if (out.running.length) { out.state = 'running'; this._state = 'running'; const p = out.running[0]; if (p?.port) this._port = p.port; if (p?.name) this._preset = 'launch-' + p.name; }
            else if (this._state === 'running') this._state = 'idle';
        }
        // 健康兜底：即便没有 launch- 记录，端口上有服务也算运行
        if (!out.running.length && this._health) {
            const h = await this._health({ port: this._port }).catch(() => null);
            if (h && (h.status === 'ready' || h.status === 'unloaded' || h.status === 'loading' || h.reachable)) { out.state = 'running'; out.health = h.status; }
        }
        return out;
    }
}
