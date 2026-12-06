// 工作区位置：本机目录或 SSH 服务器上的目录，用一个字符串（loc）在界面和主进程之间传递：
//   本机：C:\code\app
//   远程：ssh://服务器名/srv/app
// 另外管理 SSH 服务器配置（密码用系统加密保存）、指纹确认、远程目录浏览。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PATHS, readJSON, resolveSecret, writeJSON } from '../../src/config.js';
import { localHost } from '../../src/host.js';
import { defaultKeyPath, forgetHost, knownHosts, parseSshConfig, sshHost, testSsh } from '../../src/ssh.js';
export function parseLoc(loc) {
    const m = loc.match(/^ssh:\/\/([^/]+)(\/.*)?$/);
    return m ? { host: decodeURIComponent(m[1]), cwd: m[2] || '/' } : { cwd: loc };
}
export const toLoc = (host, cwd) => (host ? `ssh://${encodeURIComponent(host)}${cwd.startsWith('/') ? cwd : `/${cwd}`}` : cwd);
export const isRemoteLoc = (loc) => loc.startsWith('ssh://');
let box = null;
let confirm;
export function setHostHooks(o) {
    box = o.box;
    confirm = o.confirmHost;
}
export function secret(v) {
    if (!v)
        return undefined;
    if (v.startsWith('enc:')) {
        if (!box)
            throw new Error('无法解密保存的密码（系统加密不可用），请在 设置 → 连接 里重新填写');
        return box.decrypt(v.slice(4));
    }
    return resolveSecret(v);
}
const seal = (v) => (box ? `enc:${box.encrypt(v)}` : v);
/** 某个位置对应的 Host：本机或 SSH 服务器（连接按需建立、多个会话共用） */
export function hostFor(cfg, name) {
    if (!name)
        return localHost(cfg.shell);
    const sc = cfg.sshServers?.[name];
    if (!sc)
        throw new Error(`SSH 服务器「${name}」不存在（可能已在设置里删除）`);
    return sshHost(name, sc, { secret, confirmHost: confirm });
}
// ───────────────────────── 服务器配置 ─────────────────────────
export function sshList(cfg) {
    // 2.6.2：这里只用来显示指纹；known_hosts.json 坏了别让整个设置页打不开（真正连接时的指纹校验照旧读不了就拒绝）
    let known = {};
    try {
        known = knownHosts();
    }
    catch { }
    return Object.entries(cfg.sshServers ?? {}).map(([name, s]) => ({
        name,
        host: s.host,
        port: s.port ?? 22,
        user: s.user,
        auth: s.auth ?? (s.keyPath ? 'key' : s.password ? 'password' : 'agent'),
        keyPath: s.keyPath,
        hasPassword: Boolean(s.password),
        hasPassphrase: Boolean(s.passphrase),
        defaultPath: s.defaultPath,
        fingerprint: known[`${s.host}:${s.port ?? 22}`],
    }));
}
function toConfig(input, cur) {
    const host = input.host.trim();
    const user = input.user.trim();
    if (!host)
        throw new Error('请填写主机地址');
    if (!user)
        throw new Error('请填写用户名');
    const port = Number(input.port) || 22;
    if (port < 1 || port > 65535)
        throw new Error('端口应该在 1-65535 之间');
    const next = { host, port, user, auth: input.auth };
    if (input.auth === 'key')
        next.keyPath = input.keyPath?.trim() || undefined;
    const keep = (v, old) => (v === undefined || v === '' ? old : v === '-' ? undefined : seal(v));
    if (input.auth === 'password')
        next.password = keep(input.password, cur?.password);
    if (input.auth === 'key')
        next.passphrase = keep(input.passphrase, cur?.passphrase);
    if (input.defaultPath?.trim())
        next.defaultPath = input.defaultPath.trim();
    if (next.auth === 'password' && !next.password)
        throw new Error('请填写密码');
    return next;
}
export function saveSshServer(input) {
    const name = input.name.trim();
    if (!/^[\w.-]+$/.test(name))
        throw new Error('名称只能用字母、数字、点、- 和 _');
    const raw = readJSON(PATHS.config, {});
    raw.sshServers ??= {};
    const old = input.oldName && input.oldName !== name ? raw.sshServers[input.oldName] : raw.sshServers[name];
    if (input.oldName !== name && raw.sshServers[name])
        throw new Error(`已经有名为「${name}」的服务器`);
    raw.sshServers[name] = toConfig(input, old);
    if (input.oldName && input.oldName !== name)
        delete raw.sshServers[input.oldName];
    writeJSON(PATHS.config, raw);
}
export function removeSshServer(name) {
    const raw = readJSON(PATHS.config, {});
    if (raw.sshServers)
        delete raw.sshServers[name];
    writeJSON(PATHS.config, raw);
}
export async function testSshServer(input) {
    const raw = readJSON(PATHS.config, {});
    const cfg = toConfig(input, raw.sshServers?.[input.oldName || input.name]);
    const t0 = Date.now();
    try {
        const r = await testSsh(input.name || 'test', cfg, { secret, confirmHost: confirm });
        return { ok: true, ms: r.ms, home: r.home, platform: r.platform, hasGit: r.hasGit, hasRg: r.hasRg };
    }
    catch (e) {
        return { ok: false, ms: Date.now() - t0, error: e?.message ?? String(e) };
    }
}
export function forgetFingerprint(name, cfg) {
    const s = cfg.sshServers?.[name];
    if (s)
        forgetHost(s.host, s.port ?? 22);
}
/** ~/.ssh/config 里还没导入的 Host */
export function sshConfigCandidates(cfg) {
    let text = '';
    try {
        text = fs.readFileSync(path.join(os.homedir(), '.ssh', 'config'), 'utf8');
    }
    catch {
        return [];
    }
    const have = new Set(Object.keys(cfg.sshServers ?? {}));
    return parseSshConfig(text).filter(h => !have.has(h.name));
}
export function importSshConfig(names) {
    const raw = readJSON(PATHS.config, {});
    raw.sshServers ??= {};
    for (const h of sshConfigCandidates(raw)) {
        if (!names.includes(h.name))
            continue;
        const { name, ...rest } = h;
        raw.sshServers[name] = { ...rest, auth: rest.keyPath ? 'key' : defaultKeyPath() ? 'key' : 'agent' };
    }
    writeJSON(PATHS.config, raw);
}
/** 远程目录浏览（新建远程会话时选目录） */
export async function browseRemote(cfg, name, dir) {
    const h = hostFor(cfg, name);
    const sh = h;
    await sh.connect();
    const target = dir ? h.resolve(h.home, dir) : cfg.sshServers?.[name]?.defaultPath ? h.resolve(h.home, cfg.sshServers[name].defaultPath) : h.home;
    const st = await h.stat(target);
    if (!st?.isDir)
        throw new Error(`目录不存在：${target}`);
    const entries = (await h.readdir(target)).filter(e => e.isDir && !e.name.startsWith('.')).map(e => e.name).sort((a, b) => a.localeCompare(b));
    const parent = target === '/' ? null : h.path.dirname(target);
    return { dir: target, parent, home: h.home, entries };
}
