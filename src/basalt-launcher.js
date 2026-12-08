// 在 JANUS 内检测、直接启动 / 停止 Basalt 本地模型引擎（纯 Node 零依赖，无硬编码本机路径）。
//
// 契约参考：jesdga95/basalt（v0.7.x serve/server.py）与 cdsama/BasaltLauncher（0.1.x）：
// - 配置自动发现：
//   - Windows: %APPDATA%\Basalt Launcher\launcher.json & basalt-config.json
//   - macOS:   ~/Library/Application Support/Basalt Launcher/
//   - Linux:   ${XDG_CONFIG_HOME || ~/.config}/Basalt Launcher/
//   - 可选覆盖：~/.solo/config.json 的 { "basalt": { "home": "...", "config": "...", "port": 1235, "model": "..." } }
//     或环境变量 BASALT_HOME / BASALT_CONFIG
// - 后台启动：优先复用 <engineRoot>/.venv Python 运行 `python -m serve.server --config <basalt-config.json>`
//   （若用户选了与 basalt-config.json 不同的已装模型或端口，通过临时/命令行参数覆盖，绝不改写 Basalt Launcher 原配置文件）；
//   若未安装 Python venv 则兜底 `bin/basalt(.exe) serve`。
// - 严格边界：仅允许绑定本机回环地址（127.0.0.1 / ::1 / localhost）；绝不读取或透传 service-key.bin 等私钥文件；
//   停止操作只结束由 JANUS 自己拉起的子进程 PID，不强杀用户外部启动的 Basalt Launcher 服务。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isLoopbackURL } from './local-provider.js';
import { resolveSoloHome } from './solo-home.js';

const isWin = process.platform === 'win32';
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8080;
const START_TIMEOUT_MS = 30 * 60 * 1000;
const POLL_INTERVAL_MS = 1200;
const LOG_RING = 400;

const readJSON = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};
const exists = (p) => { try { return Boolean(p) && fs.existsSync(p); } catch { return false; } };
const isFile = (p) => { try { return Boolean(p) && fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return Boolean(p) && fs.statSync(p).isDirectory(); } catch { return false; } };

function validPort(value) {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

function safeHost(value) {
    const h = String(value ?? '').trim();
    if (!h) return DEFAULT_HOST;
    return isLoopbackURL(`http://${h.includes(':') && !h.startsWith('[') ? `[${h}]` : h}:8080`) ? h : DEFAULT_HOST;
}

/** 跨平台 Basalt Launcher 配置目录候选（按优先级保序去重） */
export function basaltLauncherDataDirs({ home = os.homedir(), env = process.env, platform = process.platform } = {}) {
    const dirs = [];
    const push = d => { if (d && !dirs.includes(d)) dirs.push(d); };
    if (env.BASALT_LAUNCHER_DIR) push(env.BASALT_LAUNCHER_DIR);
    if (platform === 'win32') {
        const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
        push(path.join(appData, 'Basalt Launcher'));
        push(path.join(appData, 'basalt-launcher'));
    }
    else if (platform === 'darwin') {
        push(path.join(home, 'Library', 'Application Support', 'Basalt Launcher'));
        push(path.join(home, 'Library', 'Application Support', 'basalt-launcher'));
    }
    else {
        const cfg = env.XDG_CONFIG_HOME || path.join(home, '.config');
        push(path.join(cfg, 'Basalt Launcher'));
        push(path.join(cfg, 'basalt-launcher'));
    }
    return dirs;
}

function stripBasaltExt(fileOrName) {
    const base = path.basename(String(fileOrName ?? '')).replace(/\.basalt$/i, '');
    // Basalt Launcher 托管文件常带 24 位 hex 前缀（<24hex>-ModelName.basalt），展示/推断别名时保留可读名
    return base.replace(/^[a-f0-9]{24}-/i, '') || base;
}

function resolveEngineLauncher(engineDir, extraPython = '') {
    if (!engineDir || !isDir(engineDir)) return null;
    const binName = isWin ? 'basalt.exe' : 'basalt';
    const engineBin = path.join(engineDir, 'bin', binName);
    const serverPy = path.join(engineDir, 'serve', 'server.py');
    const venvPy = isWin
        ? path.join(engineDir, '.venv', 'Scripts', 'python.exe')
        : path.join(engineDir, '.venv', 'bin', 'python');

    if (isFile(serverPy)) {
        if (isFile(venvPy)) {
            return { kind: 'python', exe: venvPy, serverPy, engineDir, engineBin: isFile(engineBin) ? engineBin : '', bundled: true };
        }
        if (extraPython && isFile(extraPython)) {
            return { kind: 'python', exe: extraPython, serverPy, engineDir, engineBin: isFile(engineBin) ? engineBin : '', bundled: false };
        }
    }
    if (isFile(engineBin)) {
        return { kind: 'binary', exe: engineBin, serverPy: isFile(serverPy) ? serverPy : '', engineDir, engineBin, bundled: true };
    }
    return null;
}

function basaltOnPath() {
    try {
        const r = spawnSync(isWin ? 'where' : 'which', ['basalt'], { windowsHide: true, encoding: 'utf8', timeout: 5000 });
        const line = String(r.stdout || '').split(/\r?\n/).map(s => s.trim()).find(Boolean);
        return line && isFile(line) ? line : null;
    }
    catch {
        return null;
    }
}

function versionFromEngine(engineDir, activeTag = '', engineBin = '') {
    if (activeTag && typeof activeTag === 'string') return activeTag.trim();
    const folder = path.basename(String(engineDir || ''));
    const m = /basalt[-_](v?\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)/i.exec(folder);
    if (m) return m[1].startsWith('v') ? m[1] : `v${m[1]}`;
    if (engineBin && isFile(engineBin)) {
        try {
            const r = spawnSync(engineBin, ['--version'], { windowsHide: true, encoding: 'utf8', timeout: 5000 });
            const out = String(r.stdout || r.stderr || '').trim().split(/\r?\n/)[0]?.trim();
            if (out && out.length <= 48) return out;
        }
        catch { /* ignore */ }
    }
    return '';
}

function scanBasaltModels(dir) {
    if (!dir || !isDir(dir)) return [];
    try {
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter(ent => ent.isFile() && /\.basalt$/i.test(ent.name))
            .map(ent => {
                const full = path.join(dir, ent.name);
                let size = 0;
                try { size = fs.statSync(full).size; } catch { }
                return {
                    id: ent.name,
                    name: stripBasaltExt(ent.name),
                    fileName: ent.name,
                    path: full,
                    size,
                };
            });
    }
    catch {
        return [];
    }
}

/**
 * 检测本机 Basalt 引擎与 Basalt Launcher 已保存的模型/端口/上下文配置（纯只读）。
 * 绝不读取私钥文件（service-key.bin / running-service-key）。
 */
export function detectBasalt({
    home = os.homedir(),
    env = process.env,
    platform = process.platform,
    override = '',
    configFile = '',
} = {}) {
    const dataDirs = basaltLauncherDataDirs({ home, env, platform });
    let launcherDir = '';
    let launcherJson = null;
    let launcherConfigPath = '';
    let basaltConfig = null;

    for (const d of dataDirs) {
        const lj = path.join(d, 'launcher.json');
        const bc = path.join(d, 'basalt-config.json');
        if (!launcherJson && isFile(lj)) {
            const parsed = readJSON(lj);
            if (parsed && typeof parsed === 'object') {
                launcherDir = d;
                launcherJson = parsed;
            }
        }
        if (!basaltConfig && isFile(bc)) {
            const parsed = readJSON(bc);
            if (parsed && typeof parsed === 'object') {
                launcherConfigPath = bc;
                basaltConfig = parsed;
            }
        }
    }

    const explicitConfig = String(configFile || env.BASALT_CONFIG || '').trim();
    if (explicitConfig && isFile(explicitConfig)) {
        const parsed = readJSON(explicitConfig);
        if (parsed && typeof parsed === 'object') {
            launcherConfigPath = explicitConfig;
            basaltConfig = parsed;
        }
    }

    // 收集候选引擎目录
    const candidates = [];
    const pushDir = d => { if (d && !candidates.includes(d)) candidates.push(d); };
    if (override) pushDir(override);
    if (env.BASALT_HOME) pushDir(env.BASALT_HOME);
    const activeTag = typeof launcherJson?.activeTag === 'string' ? launcherJson.activeTag.trim() : '';
    const engineRoots = launcherJson?.engineRoots && typeof launcherJson.engineRoots === 'object' ? launcherJson.engineRoots : {};
    if (activeTag && typeof engineRoots[activeTag] === 'string') pushDir(engineRoots[activeTag]);
    for (const val of Object.values(engineRoots)) if (typeof val === 'string') pushDir(val);
    if (platform === 'win32') {
        const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
        pushDir(path.join(local, 'Basalt'));
        pushDir(path.join(local, 'Programs', 'Basalt'));
    }
    else {
        const share = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
        pushDir(path.join(share, 'basalt'));
        pushDir(path.join(home, 'basalt'));
    }

    const extraPython = typeof launcherJson?.pythonPath === 'string' ? launcherJson.pythonPath : '';
    let launcher = null;
    for (const dir of candidates) {
        launcher = resolveEngineLauncher(dir, extraPython);
        if (launcher) break;
    }
    if (!launcher) {
        const onPath = basaltOnPath();
        if (onPath) {
            const parent = path.dirname(onPath);
            const root = path.basename(parent).toLowerCase() === 'bin' ? path.dirname(parent) : parent;
            launcher = resolveEngineLauncher(root, extraPython) || { kind: 'binary', exe: onPath, serverPy: '', engineDir: root, engineBin: onPath, bundled: false };
        }
    }

    // 汇总已安装模型（优先 launcher.json，再补 basalt-config.json 与 modelDir 扫描，按规范化路径去重）
    const modelMap = new Map();
    const normPath = p => (platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
    const perModelProfile = launcherJson?.profile?.models && typeof launcherJson.profile.models === 'object'
        ? launcherJson.profile.models : {};
    const engineDefaults = basaltConfig?.engine || launcherJson?.profile?.engine || {};

    const addModel = (m) => {
        if (!m?.path) return;
        const key = normPath(m.path);
        const existing = modelMap.get(key);
        if (existing) {
            if (!existing.maxContext && m.maxContext) existing.maxContext = m.maxContext;
            if (!existing.alias && m.alias) existing.alias = m.alias;
            return;
        }
        modelMap.set(key, m);
    };

    if (Array.isArray(launcherJson?.models)) {
        for (const m of launcherJson.models) {
            if (!m || typeof m.path !== 'string' || m.missing) continue;
            if (!isFile(m.path)) continue;
            const prof = (m.id && perModelProfile[m.id]) || {};
            const maxContext = Number.isSafeInteger(prof['max-context']) && prof['max-context'] > 0
                ? prof['max-context']
                : (Number.isSafeInteger(engineDefaults['max-context']) && engineDefaults['max-context'] > 0 ? engineDefaults['max-context'] : null);
            const maxRunning = Number.isSafeInteger(prof['max-running']) && prof['max-running'] > 0
                ? prof['max-running']
                : (Number.isSafeInteger(engineDefaults['max-running']) && engineDefaults['max-running'] > 0 ? engineDefaults['max-running'] : null);
            addModel({
                id: String(m.id || path.basename(m.path)),
                name: stripBasaltExt(m.name || m.path),
                fileName: path.basename(m.path),
                alias: typeof prof.alias === 'string' && prof.alias.trim() ? prof.alias.trim() : stripBasaltExt(m.name || m.path),
                path: m.path,
                size: Number(m.size) || 0,
                maxContext,
                maxRunning,
            });
        }
    }
    if (Array.isArray(basaltConfig?.models)) {
        for (const entry of basaltConfig.models) {
            if (!entry || typeof entry.model !== 'string') continue;
            const full = path.isAbsolute(entry.model) ? entry.model : (launcherConfigPath ? path.resolve(path.dirname(launcherConfigPath), entry.model) : entry.model);
            if (!isFile(full)) continue;
            addModel({
                id: path.basename(full),
                name: stripBasaltExt(entry.alias || full),
                fileName: path.basename(full),
                alias: typeof entry.alias === 'string' && entry.alias.trim() ? entry.alias.trim() : stripBasaltExt(full),
                path: full,
                size: (() => { try { return fs.statSync(full).size; } catch { return 0; } })(),
                maxContext: Number.isSafeInteger(entry['max-context']) && entry['max-context'] > 0 ? entry['max-context'] : null,
                maxRunning: Number.isSafeInteger(entry['max-running']) && entry['max-running'] > 0 ? entry['max-running'] : null,
            });
        }
    }
    const scanDirs = [launcherJson?.modelDir, path.join(home, 'Basalt Models'), launcher?.engineDir ? path.join(launcher.engineDir, 'models') : ''].filter(Boolean);
    for (const sd of scanDirs) {
        for (const item of scanBasaltModels(sd)) {
            addModel({
                ...item,
                alias: item.name,
                maxContext: Number.isSafeInteger(engineDefaults['max-context']) && engineDefaults['max-context'] > 0 ? engineDefaults['max-context'] : null,
                maxRunning: Number.isSafeInteger(engineDefaults['max-running']) && engineDefaults['max-running'] > 0 ? engineDefaults['max-running'] : null,
            });
        }
    }

    const models = [...modelMap.values()];
    const selectedId = typeof launcherJson?.selectedModel === 'string' ? launcherJson.selectedModel : '';
    const primaryModel = models.find(m => m.id === selectedId)
        || (basaltConfig?.models?.[0]?.model ? models.find(m => normPath(m.path) === normPath(basaltConfig.models[0].model)) : null)
        || models[0]
        || null;

    const host = safeHost(basaltConfig?.server?.host ?? launcherJson?.profile?.server?.host ?? DEFAULT_HOST);
    const port = validPort(basaltConfig?.server?.port) ?? validPort(launcherJson?.profile?.server?.port) ?? DEFAULT_PORT;
    const visionMode = String(engineDefaults.vision ?? '').toLowerCase();
    const vision = visionMode === 'off' ? false : (visionMode ? true : null);
    const maxContext = primaryModel?.maxContext
        ?? (Number.isSafeInteger(engineDefaults['max-context']) && engineDefaults['max-context'] > 0 ? engineDefaults['max-context'] : null);
    const maxRunning = primaryModel?.maxRunning
        ?? (Number.isSafeInteger(engineDefaults['max-running']) && engineDefaults['max-running'] > 0 ? engineDefaults['max-running'] : 1);

    const version = launcher ? versionFromEngine(launcher.engineDir, activeTag, launcher.engineBin) : activeTag;
    const baseURL = `http://${host === '::1' ? '[::1]' : host}:${port}/v1`;

    return {
        found: Boolean(launcher),
        version,
        engineDir: launcher?.engineDir || '',
        launcherKind: launcher?.kind || '',
        launcherDir,
        configFile: launcherConfigPath,
        modelInstalled: models.length > 0,
        models: models.map(({ id, name, alias, fileName, path: p, size, maxContext: mc, maxRunning: mr }) => ({
            id, name, alias, fileName, path: p, size, maxContext: mc, maxRunning: mr,
        })),
        defaults: {
            host,
            port,
            baseURL,
            model: primaryModel?.id || '',
            modelName: primaryModel?.alias || primaryModel?.name || '',
            modelPath: primaryModel?.path || '',
            context: maxContext,
            vision,
            maxRunning,
            available: Boolean(primaryModel),
        },
        _launcher: launcher,
    };
}

/** 构造启动 Basalt 服务的 argv（绝不修改用户的 Basalt Launcher 配置文件） */
export function buildBasaltLaunchCommand(detected, { host = '', port = null, modelPath = '', configFile = '' } = {}) {
    const l = detected?._launcher;
    if (!l) throw new Error('未检测到已安装的 Basalt 引擎');
    const bindHost = safeHost(host || detected.defaults?.host || DEFAULT_HOST);
    const bindPort = validPort(port) ?? validPort(detected.defaults?.port) ?? DEFAULT_PORT;
    const cfgFile = String(configFile || detected.configFile || '').trim();
    const defaultModelPath = detected.defaults?.modelPath || '';
    const useCustomModel = Boolean(modelPath && (!defaultModelPath || path.resolve(modelPath) !== path.resolve(defaultModelPath)));

    const serveArgs = [];
    if (cfgFile && isFile(cfgFile) && !useCustomModel) {
        serveArgs.push('--config', cfgFile, '--host', bindHost, '--port', String(bindPort));
    }
    else {
        const picked = modelPath || defaultModelPath;
        if (!picked || !isFile(picked)) throw new Error('未找到可用的 .basalt 模型文件，请先在 Basalt Launcher 中下载或指定模型。');
        serveArgs.push('--model', picked, '--host', bindHost, '--port', String(bindPort));
        if (l.kind === 'python' && l.engineBin) serveArgs.push('--engine-bin', l.engineBin);
    }

    if (l.kind === 'python') {
        return {
            exe: l.exe,
            args: ['-u', '-m', 'serve.server', ...serveArgs],
            cwd: l.engineDir,
            host: bindHost,
            port: bindPort,
        };
    }
    return {
        exe: l.exe,
        args: ['serve', ...serveArgs],
        cwd: l.engineDir,
        host: bindHost,
        port: bindPort,
    };
}

function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch { return false; }
}

function stopPidTree(pid) {
    if (!isPidAlive(pid)) return;
    if (isWin) {
        try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }); } catch { }
    }
    else {
        try { process.kill(pid, 'SIGTERM'); } catch { }
    }
}

export class BasaltLauncher {
    constructor({ detect = detectBasalt, health, stateFile = path.join(resolveSoloHome(), 'basalt-launch.json'), spawnImpl = spawn } = {}) {
        this._detect = detect;
        this._health = health;
        this._stateFile = stateFile;
        this._spawn = spawnImpl;
        this.state = 'idle'; // idle | starting | running | stopping | error
        this.child = null;
        this.ownedPid = null;
        this.activePort = null;
        this.logs = [];
        this._startingPromise = null;
        this._cancelStart = false;
    }

    _pushLog(line, level = 'info', onProgress) {
        const clean = String(line ?? '').replace(/[\r\n]+$/, '').slice(0, 600);
        if (!clean) return;
        this.logs.push({ ts: Date.now(), level, line: clean });
        if (this.logs.length > LOG_RING) this.logs.shift();
        try { onProgress?.({ state: this.state, line: clean, level }); } catch { }
    }

    _readSavedPid() {
        const data = readJSON(this._stateFile);
        return data && Number.isInteger(data.pid) && isPidAlive(data.pid) ? data : null;
    }

    _savePid(pid, port) {
        try {
            fs.mkdirSync(path.dirname(this._stateFile), { recursive: true });
            const tmp = `${this._stateFile}.tmp-${process.pid}`;
            fs.writeFileSync(tmp, JSON.stringify({ pid, port, startedAt: new Date().toISOString() }, null, 2), 'utf8');
            fs.renameSync(tmp, this._stateFile);
        }
        catch { /* ignore */ }
    }

    _clearPid() {
        try { if (exists(this._stateFile)) fs.unlinkSync(this._stateFile); } catch { }
    }

    detect(opts) {
        const d = this._detect(opts);
        const pub = { ...d };
        delete pub._launcher;
        return pub;
    }

    snapshot() {
        return {
            state: this.state,
            ownedPid: this.ownedPid,
            port: this.activePort,
            logs: this.logs.slice(-80),
        };
    }

    async status({ port = null, detect: detectOpts } = {}) {
        const raw = this._detect(detectOpts);
        const pub = { ...raw };
        delete pub._launcher;
        let probePort = validPort(port) ?? this.activePort ?? raw.defaults?.port ?? DEFAULT_PORT;
        const saved = this._readSavedPid();
        const managed = Boolean((this.child && !this.child.killed && this.child.exitCode === null) || saved);
        let probe = { status: 'unreachable', loaded: null, loading: null, percent: null, reachable: false, serviceConfirmed: false, model: null };
        if (this._health) {
            try { probe = await this._health({ port: probePort }); } catch { }
            // 若表单仍是默认 8080 但 Basalt Launcher 配置了自定义端口（如 1235）且正在运行，顺带探一次配置端口便于复用提示
            const cfgPort = validPort(raw.defaults?.port);
            if ((!probe.reachable || !probe.serviceConfirmed) && cfgPort && cfgPort !== probePort) {
                try {
                    const alt = await this._health({ port: cfgPort });
                    if (alt?.reachable && alt.serviceConfirmed) {
                        probe = alt;
                        probePort = cfgPort;
                    }
                }
                catch { }
            }
        }
        const running = probe.reachable && probe.serviceConfirmed;
        if (this.state !== 'starting' && this.state !== 'stopping') {
            this.state = running ? 'running' : 'idle';
        }
        return {
            ...pub,
            state: this.state,
            port: probePort,
            managed,
            running: running ? [{ port: probePort, model: probe.model || raw.defaults?.modelName || '', loaded: probe.loaded, loading: probe.loading, percent: probe.percent, managed }] : [],
            health: probe,
        };
    }

    async start(options = {}, onProgress) {
        if (this._startingPromise) return this._startingPromise;
        this._startingPromise = this._startInner(options, onProgress).finally(() => { this._startingPromise = null; });
        return this._startingPromise;
    }

    async _startInner(options, onProgress) {
        this._cancelStart = false;
        const raw = this._detect(options.detect);
        const targetPort = validPort(options.port) ?? raw.defaults?.port ?? DEFAULT_PORT;
        const targetHost = safeHost(options.host || raw.defaults?.host || DEFAULT_HOST);

        // 1) 若目标端口已有 Basalt 在运行，直接复用，不重复拉起
        if (this._health) {
            const pre = await this._health({ port: targetPort }).catch(() => null);
            if (pre?.reachable && pre.serviceConfirmed) {
                this.state = 'running';
                this.activePort = targetPort;
                this._pushLog(`检测到端口 ${targetPort} 已有 Basalt 服务运行，直接复用。`, 'info', onProgress);
                return { ok: true, reused: true, port: targetPort, model: pre.model || '', url: `http://${targetHost}:${targetPort}/v1` };
            }
            if (pre?.reachable && !pre.serviceConfirmed) {
                this.state = 'error';
                const err = `端口 ${targetPort} 已被其他非 Basalt 服务占用，请更换端口或停止占用进程。`;
                this._pushLog(err, 'error', onProgress);
                return { ok: false, error: err };
            }
        }

        if (!raw.found || !raw._launcher) {
            this.state = 'error';
            const err = '未检测到已安装的 Basalt 引擎。请先安装 Basalt（或 Basalt Launcher），或在 ~/.solo/config.json 中配置 "basalt": { "home": "引擎目录" }。';
            this._pushLog(err, 'error', onProgress);
            return { ok: false, error: err };
        }

        // 若调用方传入模型 id/name/path，解析为真实 .basalt 文件路径
        let modelPath = '';
        if (options.model) {
            const want = String(options.model).trim();
            const found = raw.models.find(m => m.id === want || m.path === want || m.alias === want || m.name === want || m.fileName === want);
            modelPath = found ? found.path : (isFile(want) ? want : '');
            if (!modelPath) {
                this.state = 'error';
                const err = `未找到指定的 Basalt 模型：${want}`;
                this._pushLog(err, 'error', onProgress);
                return { ok: false, error: err };
            }
        }

        let cmd;
        try {
            cmd = buildBasaltLaunchCommand(raw, { host: targetHost, port: targetPort, modelPath, configFile: options.configFile });
        }
        catch (e) {
            this.state = 'error';
            const err = String(e?.message ?? e);
            this._pushLog(err, 'error', onProgress);
            return { ok: false, error: err };
        }

        this.state = 'starting';
        this.activePort = cmd.port;
        this.logs = [];
        this._pushLog(`正在启动 Basalt ${raw.version || ''}（127.0.0.1:${cmd.port}，单模型直跑模式）…`.trim(), 'info', onProgress);

        let exited = null;
        const child = this._spawn(cmd.exe, cmd.args, {
            cwd: cmd.cwd,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1' },
        });
        this.child = child;
        this.ownedPid = child.pid ?? null;
        if (this.ownedPid) this._savePid(this.ownedPid, cmd.port);

        const attach = (stream, isErr) => {
            if (!stream) return;
            let buf = '';
            stream.on('data', chunk => {
                buf += chunk.toString('utf8');
                let idx;
                while ((idx = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, idx);
                    buf = buf.slice(idx + 1);
                    const lvl = isErr && /error|traceback|crash|failed/i.test(line) ? 'error'
                        : /warn/i.test(line) ? 'warn' : 'info';
                    this._pushLog(line, lvl, onProgress);
                }
            });
        };
        attach(child.stdout, false);
        attach(child.stderr, true);
        child.once('error', err => { exited = { code: -1, error: String(err?.message ?? err) }; });
        child.once('exit', (code, sig) => {
            exited = { code, sig };
            if (this.child === child) { this.child = null; this.ownedPid = null; this._clearPid(); }
            if (this.state === 'running') this.state = 'idle';
        });

        const deadline = Date.now() + (Number(options.timeoutMs) || START_TIMEOUT_MS);
        let lastPct = -1;
        while (Date.now() < deadline) {
            if (this._cancelStart) {
                this.state = 'idle';
                return { ok: false, error: '已取消启动。' };
            }
            if (exited) {
                this.state = 'error';
                const err = exited.error || `Basalt 进程提前退出（exit=${exited.code ?? exited.sig ?? 'unknown'}），请检查上方日志。`;
                this._pushLog(err, 'error', onProgress);
                return { ok: false, error: err };
            }
            if (this._health) {
                const h = await this._health({ port: cmd.port }).catch(() => null);
                if (h?.reachable && h.serviceConfirmed) {
                    if (h.loaded === true || h.status === 'ready') {
                        this.state = 'running';
                        this._pushLog(`Basalt 已就绪：${h.model || raw.defaults?.modelName || '本地模型'}（http://${cmd.host}:${cmd.port}/v1）`, 'info', onProgress);
                        return { ok: true, reused: false, port: cmd.port, model: h.model || '', url: `http://${cmd.host}:${cmd.port}/v1` };
                    }
                    if (typeof h.percent === 'number' && Math.floor(h.percent) !== lastPct) {
                        lastPct = Math.floor(h.percent);
                        this._pushLog(`正在加载模型权重：${lastPct}%…`, 'info', onProgress);
                    }
                }
            }
            await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
        }

        this.state = 'error';
        stopPidTree(child.pid);
        const err = '等待 Basalt 加载模型超时，已停止本次启动进程。';
        this._pushLog(err, 'error', onProgress);
        return { ok: false, error: err };
    }

    async stop(_options = {}, onProgress) {
        this._cancelStart = true;
        const pid = this.child?.pid || this._readSavedPid()?.pid || null;
        if (!pid) {
            this.state = 'idle';
            this._pushLog('当前没有由 JANUS 启动的 Basalt 进程（若由 Basalt Launcher 外部启动，请在 Launcher 中停止）。', 'info', onProgress);
            return { ok: true, stopped: false, external: true };
        }
        this.state = 'stopping';
        this._pushLog(`正在停止 Basalt 进程（PID ${pid}）…`, 'info', onProgress);
        stopPidTree(pid);
        this.child = null;
        this.ownedPid = null;
        this._clearPid();
        this.state = 'idle';
        this._pushLog('Basalt 已停止。', 'info', onProgress);
        return { ok: true, stopped: true };
    }
}
