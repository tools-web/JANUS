// SSH 远程环境：agent 在云服务器上读写文件、跑命令。基于 vendored 的 ssh2（纯 JS，无需系统 ssh）。
//
//   文件读写 → SFTP        命令 → exec 通道（bash -l，在项目目录里）
//   打断/超时 → 杀掉整个进程组（sshd 为每条 exec 建了新会话，进程组号 = shell 的 pid）
//
// 一台服务器一条连接，多个会话共用；断线后下一次操作自动重连。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { PATHS, readJSON, writeJSON } from './config.js';
import { AGENT_ENV, cleanOutput, createStreamDecoder, decodeOutput, shq } from './shell.js';
import { BaseHost, registerBackground } from './host.js';
const require = createRequire(import.meta.url);
let ssh2;
const lib = () => (ssh2 ??= require('../vendor/node_modules/ssh2'));
// ───────────────────────── 已信任的服务器指纹 ─────────────────────────
const KNOWN = () => path.join(PATHS.home, 'known_hosts.json');
export const knownHosts = () => readJSON(KNOWN(), {});
export function forgetHost(host, port = 22) {
    const k = knownHosts();
    delete k[`${host}:${port}`];
    writeJSON(KNOWN(), k);
}
const fingerprintOf = (key) => 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
// ───────────────────────── ~/.ssh/config 导入 ─────────────────────────
export function parseSshConfig(text) {
    const out = [];
    let cur = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/#.*/, '').trim();
        const m = line.match(/^(\S+)\s*=?\s*(.+)$/);
        if (!m)
            continue;
        const key = m[1].toLowerCase();
        const val = m[2].trim().replace(/^"|"$/g, '');
        if (key === 'host') {
            cur = null;
            const name = val.split(/\s+/)[0];
            if (/[*?!]/.test(name))
                continue;
            cur = { name, host: name, user: os.userInfo().username };
            out.push(cur);
        }
        else if (key === 'match')
            cur = null;
        else if (cur) {
            if (key === 'hostname')
                cur.host = val;
            else if (key === 'user')
                cur.user = val;
            else if (key === 'port')
                cur.port = Number(val) || 22;
            else if (key === 'identityfile' && !cur.keyPath) {
                cur.keyPath = val;
                cur.auth = 'key';
            }
        }
    }
    return out;
}
export function defaultKeyPath() {
    for (const f of ['id_ed25519', 'id_ecdsa', 'id_rsa']) {
        const p = path.join(os.homedir(), '.ssh', f);
        if (fs.existsSync(p))
            return p;
    }
}
const expandHome = (p) => (p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);
function agentSocket() {
    if (process.platform === 'win32')
        return '\\\\.\\pipe\\openssh-ssh-agent';
    return process.env.SSH_AUTH_SOCK || undefined;
}
/**
 * 命令通道没开起来（命令一定没有开始执行）：标上 notStarted，并区分能不能重试。
 * deadConnection：连接其实已经断了；channelBusy：服务器拒绝再开通道（多半是同时开的命令超过了 sshd 的 MaxSessions）
 */
function notStarted(err, label) {
    const msg = String(err?.message ?? err);
    const busy = /Channel open failure|open failed|administratively prohibited/i.test(msg);
    const e = new Error(busy
        ? `服务器 ${label} 拒绝开新的命令通道（${msg}）：可能同时在跑的命令太多，超过了 sshd 的 MaxSessions；等别的命令结束再试，或改成后台运行`
        : `无法在服务器上执行命令：${msg}`);
    e.notStarted = true;
    e.channelBusy = busy;
    e.deadConnection = !busy && /Not connected|No response from server|ECONNRESET|EPIPE|socket|closed|Keepalive|timed? ?out/i.test(msg);
    return e;
}
function friendlyError(e, cfg) {
    const where = `${cfg.user}@${cfg.host}:${cfg.port ?? 22}`;
    const msg = String(e?.message ?? e);
    if (e?.level === 'client-authentication' || /authentication methods failed/i.test(msg))
        return new Error(`SSH 登录失败（${where}）：用户名、密码或密钥不对`);
    if (/ECONNREFUSED/.test(msg))
        return new Error(`连不上 ${where}：端口没有开放（ECONNREFUSED）`);
    if (/ENOTFOUND|EAI_AGAIN/.test(msg))
        return new Error(`找不到主机 ${cfg.host}（域名解析失败）`);
    if (/ETIMEDOUT|Timed out while waiting for handshake/i.test(msg))
        return new Error(`连接 ${where} 超时：检查地址、端口和防火墙`);
    if (/encrypted private key|passphrase/i.test(msg))
        return new Error(`私钥有口令保护，请在服务器设置里填写“私钥口令”`);
    return new Error(`SSH（${where}）：${msg}`);
}
export class SshHost extends BaseHost {
    kind = 'ssh';
    id;
    label;
    path = path.posix;
    platform = 'linux';
    home = '/';
    shell;
    hasRg = false;
    hasGit = false;
    cfg;
    o;
    conn;
    client;
    bash;
    bgSeq = 0;
    /** 握手和环境探测都完成了（connected 只认这个，连接中不算） */
    ready = false;
    connWatchers = new Set();
    constructor(name, cfg, o = {}) {
        super();
        this.id = name;
        this.cfg = cfg;
        this.o = o;
        this.label = `${cfg.user}@${cfg.host}${cfg.port && cfg.port !== 22 ? `:${cfg.port}` : ''}`;
        this.shell = { kind: 'bash', path: 'bash', desc: `bash（${this.label}）` };
    }
    get connected() {
        return Boolean(this.conn) && this.ready;
    }
    /** 0.87：连上 / 断开时通知（会话顶栏的连接状态点随之刷新，靶机闲置时掉线也能马上看到）。返回取消订阅的函数 */
    watchConnection(fn) {
        this.connWatchers.add(fn);
        return () => this.connWatchers.delete(fn);
    }
    setReady(v) {
        if (this.ready === v)
            return;
        this.ready = v;
        for (const fn of this.connWatchers) {
            try {
                fn(v);
            }
            catch { }
        }
    }
    /** 建立连接（已连接则复用） */
    connect() {
        if (!this.conn) {
            this.conn = this.open().then(x => {
                this.setReady(true);
                return x;
            }, e => {
                this.conn = undefined;
                throw e;
            });
        }
        return this.conn;
    }
    close() {
        const c = this.conn;
        this.conn = undefined;
        this.setReady(false);
        void c?.then(x => x.client.end()).catch(() => { });
    }
    async open() {
        const { Client } = lib();
        const cfg = this.cfg;
        const secret = this.o.secret ?? ((v) => v);
        const port = cfg.port ?? 22;
        const auth = cfg.auth ?? (cfg.keyPath ? 'key' : cfg.password ? 'password' : 'agent');
        const opts = {
            host: cfg.host, port, username: cfg.user,
            readyTimeout: 20_000, keepaliveInterval: 15_000, keepaliveCountMax: 4,
            tryKeyboard: auth === 'password',
        };
        if (auth === 'password') {
            opts.password = secret(cfg.password) ?? '';
        }
        else if (auth === 'key') {
            const kp = expandHome(cfg.keyPath || defaultKeyPath() || '');
            if (!kp)
                throw new Error('没有找到私钥：请在服务器设置里填写私钥路径（例如 ~/.ssh/id_ed25519）');
            try {
                opts.privateKey = fs.readFileSync(kp);
            }
            catch {
                throw new Error(`读不到私钥文件：${kp}`);
            }
            const pp = secret(cfg.passphrase);
            if (pp)
                opts.passphrase = pp;
        }
        else {
            const sock = agentSocket();
            if (!sock)
                throw new Error('没有可用的 SSH Agent（SSH_AUTH_SOCK 未设置）。请改用密钥或密码登录。');
            opts.agent = sock;
        }
        const known = knownHosts();
        const hostKey = `${cfg.host}:${port}`;
        let hostError;
        opts.hostVerifier = (key, verify) => {
            const fp = fingerprintOf(key);
            const saved = known[hostKey];
            if (saved === fp)
                return verify(true);
            if (saved) {
                hostError = new Error(`服务器 ${hostKey} 的指纹变了（之前 ${saved}，现在 ${fp}）。可能是服务器重装了，也可能被中间人攻击。确认安全后在 设置 → 连接 里“忘记指纹”再连接。`);
                return verify(false);
            }
            if (!this.o.confirmHost) {
                hostError = new Error(`第一次连接 ${hostKey}，指纹 ${fp} 还没有被信任`);
                return verify(false);
            }
            this.o.confirmHost({ name: this.id, host: cfg.host, port, fingerprint: fp }).then(ok => {
                if (ok) {
                    const k = knownHosts();
                    k[hostKey] = fp;
                    writeJSON(KNOWN(), k);
                }
                else
                    hostError = new Error('你没有信任这台服务器的指纹，已取消连接');
                verify(ok);
            }, () => verify(false));
        };
        const client = new Client();
        // 0.86：error 监听从一开始就常驻。ssh2 握手失败时会接连发两次 error（例如超时之后再来一个
        // “Connection lost before handshake”），以前只用 once 接住第一次，第二次没人接就成了主进程的
        // uncaught（用户日志里攒了 89 条），失败的 socket 也一直没关。
        client.on('error', () => { });
        client.setMaxListeners(64); // 每条正在跑的命令各挂一个 close 监听（判断中途断线）
        try {
            await new Promise((resolve, reject) => {
                client.once('ready', () => resolve());
                client.once('error', (e) => reject(hostError ?? friendlyError(e, cfg)));
                // 没报错就断了（服务器握手中途关连接）：也要结束等待，不能一直挂着
                client.once('close', () => reject(hostError ?? friendlyError(new Error('Connection lost before handshake'), cfg)));
                client.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => {
                    finish(prompts.map(() => String(opts.password ?? '')));
                });
                try {
                    client.connect(opts);
                }
                catch (e) {
                    reject(friendlyError(e, cfg));
                }
            });
        }
        catch (e) {
            client.destroy();
            throw e;
        }
        client.on('close', () => {
            // 断线：下次操作重连
            if (this.conn && this.client === client)
                this.conn = undefined;
            if (this.client === client)
                this.setReady(false);
        });
        this.client = client;
        try {
            const sftp = await new Promise((resolve, reject) => client.sftp((e, s) => (e ? reject(new Error(`SFTP 不可用：${e.message}（服务器需要开启 sftp 子系统）`)) : resolve(s))));
            // 探测服务器环境
            const probe = await rawExec(client, `printf '%s\\n' "$HOME"; uname -s 2>/dev/null || echo unknown; command -v bash 2>/dev/null || echo; command -v rg 2>/dev/null || echo; command -v git 2>/dev/null || echo; command -v base64 2>/dev/null || echo`);
            const [home, uname, bash, rg, git, b64] = probe.stdout.toString('utf8').split('\n').map(s => s.trim());
            this.home = home || '/';
            this.platform = /darwin/i.test(uname) ? 'darwin' : 'linux';
            this.bash = bash || undefined;
            this.hasRg = Boolean(rg);
            this.hasGit = Boolean(git);
            if (!b64)
                throw new Error('服务器上没有 base64 命令（coreutils），JANUS 需要它来传递命令');
            this.shell = { kind: 'bash', path: this.bash ?? '/bin/sh', desc: `${this.bash ? 'bash' : 'sh'}（${this.label}）` };
            return { client, sftp };
        }
        catch (e) {
            // 连上了但准备工作失败（没有 sftp / base64 等）：这条连接不会再用，关掉
            client.end();
            throw e;
        }
    }
    // ── 文件（SFTP） ──
    async sftp() {
        return (await this.connect()).sftp;
    }
    async stat(p) {
        const s = await this.sftp();
        return new Promise(resolve => s.stat(p, (e, st) => resolve(e ? null : { isFile: st.isFile(), isDir: st.isDirectory(), size: st.size, mtimeMs: st.mtime * 1000 })));
    }
    async readFile(p) {
        const s = await this.sftp();
        return new Promise((resolve, reject) => s.readFile(p, (e, b) => (e ? reject(new Error(`${p}: ${e.message}`)) : resolve(b))));
    }
    /** 0.99.46：只读开头 n 个字节 */
    async readHead(p, n) {
        const s = await this.sftp();
        const h = await new Promise((resolve, reject) => s.open(p, 'r', (e, handle) => (e ? reject(new Error(`${p}: ${e.message}`)) : resolve(handle))));
        try {
            const buf = Buffer.alloc(n);
            // 空文件：服务器回 EOF 状态，当成读到 0 字节
            const got = await new Promise((resolve, reject) => s.read(h, buf, 0, n, 0, (e, bytesRead) => (e ? (/eof/i.test(String(e.message)) ? resolve(0) : reject(new Error(`${p}: ${e.message}`))) : resolve(bytesRead))));
            return buf.subarray(0, got);
        }
        finally {
            await new Promise(resolve => s.close(h, () => resolve()));
        }
    }
    async writeFile(p, data) {
        const s = await this.sftp();
        await this.mkdirp(path.posix.dirname(p));
        await new Promise((resolve, reject) => s.writeFile(p, data, (e) => (e ? reject(new Error(`${p}: ${e.message}`)) : resolve())));
    }
    async mkdirp(dir) {
        if (await this.stat(dir))
            return;
        const s = await this.sftp();
        const parts = dir.split('/').filter(Boolean);
        let cur = '';
        for (const part of parts) {
            cur += '/' + part;
            const st = await this.stat(cur);
            if (st?.isDir)
                continue;
            await new Promise((resolve, reject) => s.mkdir(cur, (e) => (e ? reject(new Error(`创建目录失败 ${cur}: ${e.message}`)) : resolve())));
        }
    }
    async remove(p) {
        const s = await this.sftp();
        await new Promise(resolve => s.unlink(p, () => resolve()));
    }
    async readdir(p) {
        const s = await this.sftp();
        const list = await new Promise((resolve, reject) => s.readdir(p, (e, l) => (e ? reject(new Error(`${p}: ${e.message}`)) : resolve(l))));
        return list.map(e => ({ name: e.filename, isDir: (e.attrs.mode & 0o170000) === 0o040000 }));
    }
    // ── 命令（exec） ──
    /**
     * 0.87：命令没能开始时（连接其实已经断了但还没收到 close、服务器一时拒绝开新通道）自动再试，
     * 只在命令确定没开始时重试，不会把一条命令跑两遍。
     *   连接已断（Not connected / No response / ECONNRESET…）：丢掉这条连接，重连后再试一次
     *   通道开不了（同时开的命令太多，超过 sshd 的 MaxSessions）：同一条连接上等一下再试，最多两次
     */
    async run(cmd, o = {}) {
        for (let attempt = 0; ; attempt++) {
            const { client } = await this.connect();
            try {
                return await this.runOn(client, cmd, o);
            }
            catch (e) {
                if (!e?.notStarted || o.signal?.aborted)
                    throw e;
                if (e.deadConnection && attempt < 1) {
                    this.drop(client);
                    continue;
                }
                if (e.channelBusy && attempt < 2) {
                    await new Promise(r => {
                        const onAbort = () => { clearTimeout(t); r(); };
                        const t = setTimeout(() => { o.signal?.removeEventListener('abort', onAbort); r(); }, 1500 * (attempt + 1));
                        o.signal?.addEventListener('abort', onAbort, { once: true });
                    });
                    if (o.signal?.aborted)
                        throw e;
                    continue;
                }
                throw e;
            }
        }
    }
    /** 这条连接已经不能用了：不再复用，下次操作重新连接 */
    drop(client) {
        if (this.client === client) {
            this.conn = undefined;
            this.setReady(false);
        }
        try {
            client.destroy();
        }
        catch { }
    }
    async runOn(client, cmd, o) {
        const env = Object.entries({ ...AGENT_ENV, ...o.env }).map(([k, v]) => `${k}=${shq(v)}`).join(' ');
        const script = `cd ${shq(o.cwd)} || exit 1\nexport ${env}\n${cmd}`;
        const b64 = Buffer.from(script, 'utf8').toString('base64');
        let tmpScript;
        let inner;
        const login = this.bash ? `${this.bash} -l` : '/bin/sh';
        if (b64.length > 60_000) {
            // 超长命令（例如大段 heredoc）：先传成脚本文件
            tmpScript = `/tmp/solo-cmd-${process.pid}-${Date.now()}.sh`;
            await this.writeFile(tmpScript, script);
            inner = `${login} ${tmpScript}`;
        }
        else {
            inner = `${login} -c "$(printf %s ${b64} | base64 -d)"`;
        }
        const command = `exec /bin/sh -c 'echo __SOLO_PID__$$ >&2; exec ${inner}'`;
        try {
            return await this.stream(client, command, o);
        }
        finally {
            if (tmpScript)
                void this.remove(tmpScript).catch(() => { });
        }
    }
    exec(file, args, o) {
        return this.run([file, ...args].map(shq).join(' '), o);
    }
    stream(client, command, o) {
        return new Promise((resolve, reject) => {
            const fail = (err) => reject(notStarted(err, this.label));
            try {
                client.exec(command, onChannel);
            }
            catch (err) {
                // ssh2 在连接已断时直接抛 Not connected（不走回调）
                fail(err);
            }
            function onChannel(err, ch) {
                if (err)
                    return fail(err);
                const out = [];
                const errs = [];
                const all = [];
                let size = 0;
                const max = o.maxBuffer ?? 50_000_000;
                let pid = 0;
                let head = Buffer.alloc(0);
                let headDone = false;
                let timedOut = false;
                let aborted = false;
                let code = null;
                let overflow = false; // 0.99.19：超过 maxBuffer 的输出丢掉时记下来（见 host.js collect）
                const push = (arr, d) => {
                    if (!d.length)
                        return;
                    o.onData?.(d, arr === out ? 'stdout' : 'stderr'); // 2.6.34：同 host.js，告诉调用方是哪个流
                    if ((size += d.length) > max) {
                        overflow = true;
                        return;
                    }
                    arr.push(d);
                    all.push(d);
                };
                ch.end(o.stdin ?? ''); // 没有 stdin 时立即 EOF
                ch.on('data', (d) => push(out, d));
                ch.stderr.on('data', (d) => {
                    if (headDone)
                        return push(errs, d);
                    head = Buffer.concat([head, d]);
                    const nl = head.indexOf(10);
                    if (nl === -1 && head.length < 200)
                        return;
                    headDone = true;
                    const first = head.subarray(0, nl === -1 ? head.length : nl).toString();
                    const m = first.match(/__SOLO_PID__(\d+)/);
                    if (m)
                        pid = Number(m[1]);
                    push(errs, m ? head.subarray(nl + 1) : head);
                });
                let settled = false;
                let timer;
                let forceTimer;
                const finish = (res) => {
                    if (settled)
                        return;
                    settled = true;
                    clearTimeout(timer);
                    clearTimeout(forceTimer);
                    o.signal?.removeEventListener('abort', onAbort);
                    client.removeListener('close', onLost);
                    resolve(res);
                };
                const kill = () => {
                    if (pid)
                        void rawExec(client, `kill -TERM -${pid} 2>/dev/null; sleep 1; kill -KILL -${pid} 2>/dev/null; true`).catch(() => { });
                    try {
                        ch.close();
                    }
                    catch { }
                    if (!forceTimer) {
                        forceTimer = setTimeout(() => {
                            if (!headDone && head.length)
                                push(errs, head);
                            finish({ code: null, stdout: Buffer.concat(out), stderr: Buffer.concat(errs), all: Buffer.concat(all), timedOut, aborted, signal: undefined, lost: false, overflow });
                        }, 1500);
                        forceTimer.unref?.();
                    }
                };
                timer = o.timeout ? setTimeout(() => ((timedOut = true), kill()), o.timeout) : undefined;
                const onAbort = () => ((aborted = true), kill());
                o.signal?.addEventListener('abort', onAbort, { once: true });
                if (o.signal?.aborted)
                    onAbort();
                // 退出状态：正常退出给 code；被信号杀掉（OOM、kill -9）给 (null, 'KILL')
                let exited = false;
                let sig = null;
                ch.on('exit', (c, s) => {
                    exited = true;
                    code = typeof c === 'number' ? c : null;
                    sig = typeof s === 'string' && s ? s : null;
                });
                // 0.87：命令跑到一半连接断了（服务器重启、网络掉线、keepalive 超时）：以前当成“正常结束、退出码为空”，
                // 模型拿着半截输出以为跑完了。现在标成 lost，由工具说明输出不完整
                let lost = false;
                const onLost = () => {
                    lost = true;
                };
                client.once('close', onLost);
                ch.on('close', () => {
                    if (!headDone && head.length)
                        push(errs, head);
                    if (!exited && !timedOut && !aborted)
                        lost = true;
                    finish({ code: timedOut || aborted ? null : code, stdout: Buffer.concat(out), stderr: Buffer.concat(errs), all: Buffer.concat(all), timedOut, aborted,
                        signal: sig && !timedOut && !aborted ? `SIG${sig.replace(/^SIG/, '')}` : undefined, lost: lost && !timedOut && !aborted, overflow });
                });
            }
        });
    }
    async startBackground(cmd, cwd) {
        const id = `${Date.now()}-${++this.bgSeq}`;
        const log = `/tmp/solo-bg-${id}.log`;
        // 0.88：外面包一层 sh，命令结束时把退出码写到 <日志>.exit。以前远程后台命令只知道“进程没了”，
        // 退出码永远是 unknown，模型分不清 hashcat / 扫描是跑完了还是出错了
        const exitFile = `${log}.exit`;
        const wrapped = `${this.bash ?? 'sh'} -lc ${shq(cmd)}; echo $? > ${exitFile}`;
        const r = await this.run(`setsid nohup sh -c ${shq(wrapped)} > ${log} 2>&1 < /dev/null & echo $!`, { cwd, timeout: 15_000 });
        const pid = Number(r.stdout.toString().trim().split('\n').pop()) || 0;
        const info = { id: `${this.id}:${pid}`, pid, hostId: this.id, host: this.label, command: cmd, cwd, log, started: Date.now(), running: pid > 0 };
        registerBackground({
            info,
            stop: async () => {
                await this.run(`kill -TERM -${pid} 2>/dev/null || kill -TERM ${pid} 2>/dev/null; sleep 1; kill -KILL -${pid} 2>/dev/null; true`, { cwd: '/', timeout: 10_000 });
                info.running = false;
            },
            log: async (max) => cleanOutput((await this.run(`tail -c ${max * 2} ${log} 2>/dev/null`, { cwd: '/', timeout: 10_000 })).stdout.toString('utf8')).slice(-max),
            refresh: async () => {
                const x = await this.run(`if kill -0 ${pid} 2>/dev/null; then echo alive; else echo gone; cat ${exitFile} 2>/dev/null; fi`, { cwd: '/', timeout: 10_000 });
                // 连接中途断了（x.lost）读到的不算数，下次再查
                const m = !x.lost && x.stdout.toString().match(/^gone[ \t]*(?:\r?\n\s*(\d+))?/m);
                if (m) {
                    info.running = false;
                    if (m[1] !== undefined && !info.stoppedByUser)
                        info.exitCode = Number(m[1]);
                }
            },
        });
        return info;
    }
    // 0.18.0 交互式会话：和 run() 用同一套 exec 通道，但保持 stdin 开着、跨多轮读写（见 src/interactive.js）。
    async openInteractive(cmd, cwd, env = {}) {
        // 0.88：连接其实已断（还没收到 close）时重连再开一次；开起来之前不会有任何输入送到程序里，重试是安全的
        for (let attempt = 0; ; attempt++) {
            const { client } = await this.connect();
            try {
                return await this.openInteractiveOn(client, cmd, cwd, env);
            }
            catch (e) {
                if (!e?.deadConnection || attempt >= 1)
                    throw e;
                this.drop(client);
            }
        }
    }
    openInteractiveOn(client, cmd, cwd, env) {
        const envStr = Object.entries({ ...AGENT_ENV, PYTHONUNBUFFERED: '1', ...env }).map(([k, v]) => `${k}=${shq(String(v))}`).join(' ');
        const login = this.bash ? `${this.bash} -l` : '/bin/sh';
        const script = `cd ${shq(cwd)} || exit 1\nexport ${envStr}\n${cmd}`;
        const b64 = Buffer.from(script, 'utf8').toString('base64');
        const inner = `${login} -c "$(printf %s ${b64} | base64 -d)"`;
        const command = `exec /bin/sh -c 'echo __SOLO_PID__$$ >&2; exec ${inner}'`;
        const label = this.label;
        return new Promise((resolve, reject) => {
            const fail = (err) => {
                const e = notStarted(err, label);
                e.message = e.message.replace('无法在服务器上执行命令', '无法在服务器上开交互会话');
                reject(e);
            };
            try {
                client.exec(command, onChannel);
            }
            catch (err) {
                fail(err);
            }
            function onChannel(err, ch) {
                if (err)
                    return fail(err);
                const handlers = [];
                // 2.6.34：远程交互会话同样按流保留被切开的字符 / 转义序列（以前每块单独解码：中文被切开整行乱码、颜色码残留）
                const say = (str) => { if (str) for (const h of handlers) h(str); };
                const decOut = createStreamDecoder({ clean: true }), decErr = createStreamDecoder({ clean: true });
                const emit = (buf) => say(decOut.push(buf));
                const emitErr = (buf) => say(decErr.push(buf));
                let pid = 0;
                let head = Buffer.alloc(0);
                let headDone = false;
                ch.on('data', (d) => emit(d));
                ch.stderr.on('data', (d) => {
                    if (headDone)
                        return emitErr(d);
                    head = Buffer.concat([head, d]);
                    const nl = head.indexOf(10);
                    if (nl === -1 && head.length < 200)
                        return;
                    headDone = true;
                    const first = head.subarray(0, nl === -1 ? head.length : nl).toString();
                    const m = first.match(/__SOLO_PID__(\d+)/);
                    if (m)
                        pid = Number(m[1]);
                    const rest = m ? head.subarray(nl + 1) : head;
                    if (rest.length)
                        emitErr(rest);
                });
                // 没收到退出状态就关了、也不是我们自己关的：SSH 连接断了（0.88 起单独报出来，不再只说“退出码未知”）
                let killed = false;
                const closed = new Promise(res => {
                    let settled = false;
                    const done = (code, lost = false) => { if (!settled) { settled = true; res({ code, lost }); } };
                    ch.on('exit', (c) => done(typeof c === 'number' ? c : null));
                    ch.on('close', () => { say(decOut.end() + decErr.end()); done(null, !killed); });
                });
                resolve({
                    pid: 0,
                    write: (str) => { try { ch.write(str); } catch { } },
                    onData: (cb) => handlers.push(cb),
                    kill: () => {
                        killed = true;
                        if (pid)
                            void rawExec(client, `kill -TERM -${pid} 2>/dev/null; sleep 1; kill -KILL -${pid} 2>/dev/null; true`).catch(() => { });
                        try { ch.close(); } catch { }
                    },
                    closed,
                });
            }
        });
    }
    async tmpDir() {
        return '/tmp';
    }
}
/** 不包装、不探测的原始 exec（连接内部使用） */
function rawExec(client, command) {
    return new Promise((resolve, reject) => {
        client.exec(command, (err, ch) => {
            if (err)
                return reject(err);
            const out = [];
            let code = null;
            ch.end();
            ch.on('data', (d) => out.push(d));
            ch.stderr.on('data', () => { });
            ch.on('exit', (c) => (code = c));
            ch.on('close', () => resolve({ code, stdout: Buffer.concat(out) }));
        });
    });
}
// ───────────────────────── 连接池 ─────────────────────────
const pool = new Map();
/** 取（或创建）某台服务器的 Host；配置变了会换新连接 */
export function sshHost(name, cfg, o = {}) {
    const sig = JSON.stringify(cfg);
    const cur = pool.get(name);
    if (cur && JSON.stringify(cur.cfg) === sig)
        return cur;
    cur?.close();
    const h = new SshHost(name, cfg, o);
    pool.set(name, h);
    return h;
}
export function closeAllSsh() {
    for (const h of pool.values())
        h.close();
    pool.clear();
}
/** 测试连接：连上、跑一条命令、量延迟 */
export async function testSsh(name, cfg, o = {}) {
    const h = new SshHost(name, cfg, o);
    const t0 = Date.now();
    try {
        await h.connect();
        const r = await h.run('echo ok', { cwd: h.home, timeout: 15_000 });
        if (!r.stdout.toString().includes('ok'))
            throw new Error(`命令执行异常：${r.all.toString().slice(0, 300)}`);
        return { ms: Date.now() - t0, home: h.home, platform: h.platform, hasGit: h.hasGit, hasRg: h.hasRg };
    }
    finally {
        h.close();
    }
}
