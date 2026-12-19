// 2.6.25：让模型知道这台 Windows 上有 WSL、默认发行版是什么、里面装了哪些常用 Linux 工具。
// 以前系统提示只说「Windows + Git Bash」和 Windows 侧的工具——模型不知道隔壁有完整的 Ubuntu（python3 / tshark / sleuthkit …），
// 取证 / 攻防时先在 Windows 上找工具、装不上再绕路，白耗好几轮。
// 规矩：① 系统提示同一会话内不能变（提示缓存）——这里只读缓存文件，探测在后台做、给下一个会话用；
//       ② 绝不为了探测去启动 WSL（会拉起 Linux 虚拟机、占内存几秒）：wsl -l -v 只查询不启动；默认发行版已经在跑才列工具。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
const FILE = () => path.join(PATHS.home, 'wsl-env.json');
const MAX_AGE = 7 * 86_400_000;
/** 值得告诉模型的 Linux 工具（按用途排；只列装了的；含 Pwn/逆向/取证/Python 包管理与调试 MCP） */
export const WSL_TOOLS = ['python3', 'pip3', 'uv', 'gcc', 'make', 'gdb', 'gdbserver', 'radare2', 'r2', 'objdump', 'readelf', 'nm', 'patchelf', 'checksec', 'ROPgadget', 'one_gadget', 'seccomp-tools', 'mdb-mcp', 'file', 'strings', 'xxd', 'binwalk', 'foremost', 'exiftool', 'tshark', 'tcpdump', 'nmap', 'john', 'hashcat', 'sqlmap', 'steghide', 'zsteg', 'vol', 'fls', 'mmls', 'ewfinfo', 'socat', '7z', 'unzip', 'jq', 'openssl', 'sage'];
function readCache() {
    try {
        return JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    }
    catch {
        return null;
    }
}
export function readWslEnvCache() {
    return readCache();
}
/** 双向互转 Windows 路径 / WSL /mnt/<drive> / \\wsl.localhost\<distro> 路径（纯字符串转换，不启动 WSL） */
export function convertWindowsWslPath(raw, distro = 'Ubuntu-24.04') {
    const s = String(raw ?? '').trim().replace(/^['"]|['"]$/g, '');
    if (!s)
        return { kind: 'empty', input: '', converted: '', wslPath: '', winPath: '' };
    const safeDistro = String(distro || 'Ubuntu-24.04').trim() || 'Ubuntu-24.04';
    const unc = s.match(/^[\\/]{2}wsl(?:\.localhost|\$)[\\/]([^\\/]+)(?:[\\/](.*))?$/i);
    if (unc) {
        const rest = (unc[2] ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
        const wslPath = rest ? `/${rest}` : '/';
        return { kind: 'wsl-unc', input: s, distro: unc[1], converted: wslPath, wslPath, winPath: s };
    }
    const drive = s.match(/^([A-Za-z]):[\\/](.*)$/);
    if (drive) {
        const d = drive[1].toLowerCase();
        const rest = drive[2].replace(/\\/g, '/').replace(/^\/+/, '');
        const wslPath = rest ? `/mnt/${d}/${rest}` : `/mnt/${d}`;
        const winPath = `${drive[1].toUpperCase()}:\\${rest.replace(/\//g, '\\')}`;
        return { kind: 'windows-drive', input: s, converted: wslPath, wslPath, winPath };
    }
    const mnt = s.match(/^\/mnt\/([a-zA-Z])(?:\/(.*))?$/);
    if (mnt) {
        const rest = (mnt[2] ?? '').replace(/^\/+/, '');
        const winPath = rest ? `${mnt[1].toUpperCase()}:\\${rest.replace(/\//g, '\\')}` : `${mnt[1].toUpperCase()}:\\`;
        return { kind: 'wsl-mnt', input: s, converted: winPath, wslPath: s, winPath };
    }
    if (s.startsWith('/')) {
        const rest = s.replace(/^\/+/, '');
        const winPath = rest ? `\\\\wsl.localhost\\${safeDistro}\\${rest.replace(/\//g, '\\')}` : `\\\\wsl.localhost\\${safeDistro}`;
        return { kind: 'wsl-posix', input: s, distro: safeDistro, converted: winPath, wslPath: s, winPath };
    }
    return { kind: 'relative', input: s, converted: s, wslPath: s.replace(/\\/g, '/'), winPath: s.replace(/\//g, '\\') };
}
/**
 * 当 Windows 本机 Bash 报「找不到程序」时，零开销比对缓存的 WSL 工具表，
 * 直接告诉模型和用户该工具已在 WSL 安装及建议调用方式（避免模型浪费 1-2 轮重新摸索）。
 */
export function findWslToolFallback(command, cacheOverride) {
    const raw = String(command ?? '').trim();
    if (!raw || /^(?:wsl(?:\.exe)?)\b/i.test(raw))
        return null;
    const c = cacheOverride ?? readCache();
    if (!c?.distros?.length || !Array.isArray(c.tools) || !c.tools.length)
        return null;
    const def = c.distros.find(d => d.isDefault) ?? c.distros[0];
    if (!def?.name)
        return null;
    const segments = raw.split(/\s*(?:&&|\|\||;|\|)\s*/).map(s => s.trim()).filter(Boolean);
    const byLower = new Map(c.tools.map(t => [t.toLowerCase(), t]));
    for (const seg of segments) {
        let s = seg.replace(/^(?:&\s+)?(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S+)\s+)*/, '').trim();
        if (!s || /^cd(?:\s|$)/i.test(s) || /^wsl(?:\.exe)?(?:\s|$)/i.test(s))
            continue;
        const m = /^['"]?([A-Za-z0-9_.-]+?)(?:\.exe)?['"]?(?=\s|$)/.exec(s);
        if (!m)
            continue;
        const hit = byLower.get(m[1].toLowerCase());
        if (!hit)
            continue;
        const linuxPath = typeof c.toolPaths?.[hit] === 'string' ? c.toolPaths[hit] : '';
        const needsFullPath = Boolean(linuxPath && /\/\.local\/bin\/|\/\.cargo\/bin\/|\/go\/bin\//.test(linuxPath));
        const invokeCmd = needsFullPath ? `wsl -d ${def.name} -- ${linuxPath}` : `wsl ${hit}`;
        return {
            distro: def.name,
            tool: hit,
            linuxPath,
            invokeCmd,
            zh: `Windows 未安装 · WSL(${def.name}) 可用`,
            en: `[WSL Fallback] "${m[1]}" is not installed on Windows PATH, but "${hit}" IS installed in WSL (${def.name}${linuxPath ? ` at ${linuxPath}` : ''}). Re-run directly via \`${invokeCmd} ...\` (Windows drive paths are translated to /mnt/... automatically).`,
        };
    }
    return null;
}

const PY_MODULE_ALIASES = new Map([
    ['pwn', 'pwn'],
    ['pwntools', 'pwn'],
    ['pwnlib', 'pwn'],
    ['crypto', 'Crypto'],
    ['cryptodome', 'Crypto'],
    ['pycryptodome', 'Crypto'],
    ['z3', 'z3'],
    ['z3-solver', 'z3'],
    ['angr', 'angr'],
    ['capstone', 'capstone'],
    ['unicorn', 'unicorn'],
    ['scapy', 'scapy'],
    ['volatility3', 'volatility3'],
    ['sympy', 'sympy'],
    ['gmpy2', 'gmpy2'],
]);

/**
 * 当 Windows 本机 Python 报 ModuleNotFoundError / ImportError，而对应安全/数理库已装在 WSL Python 中时，
 * 零开销给出直接切换 `wsl python3` 的回退建议（避免在 Windows 上折腾无法编译的 pwntools/angr 等库）。
 */
export function findWslPythonFallback(output, command = '', cacheOverride) {
    if (/^(?:wsl(?:\.exe)?)\b/i.test(String(command ?? '').trim()))
        return null;
    const text = String(output ?? '');
    const m = /No module named ['"]([A-Za-z0-9_.-]+)['"]/i.exec(text);
    if (!m)
        return null;
    const rawMod = m[1].split('.')[0];
    const canonical = PY_MODULE_ALIASES.get(rawMod.toLowerCase()) || rawMod;
    const c = cacheOverride ?? readCache();
    const libs = Array.isArray(c?.wslPy?.libs) ? c.wslPy.libs : [];
    if (!libs.length || !c?.distros?.length)
        return null;
    const matchedLib = libs.find(l => l.toLowerCase() === canonical.toLowerCase());
    if (!matchedLib)
        return null;
    const def = c.distros.find(d => d.isDefault) ?? c.distros[0];
    if (!def?.name)
        return null;
    const pyVer = c.wslPy?.version ? ` Python ${c.wslPy.version}` : '';
    return {
        distro: def.name,
        module: rawMod,
        matchedLib,
        zh: `Windows 缺库 · WSL Python 已装 ${matchedLib}`,
        en: `[WSL Python Fallback] Windows Python lacks "${rawMod}", which IS ALREADY installed in WSL (${def.name}${pyVer}, libs: ${libs.join(', ')}). Re-run directly via \`wsl python3 ...\` instead of pip-installing on Windows (Windows paths are translated to /mnt/... automatically).`,
    };
}

/** 识别 Windows ↔ WSL 混跑时最常见的 3 类确定性故障（ELF 误在 Win 跑 / CRLF 脚本换行 / WSL NAT 代理连不上） */
export function diagnoseWslRuntimeFailure(output, { isWslCmd = false, platform = process.platform } = {}) {
    if (platform !== 'win32')
        return null;
    const s = String(output ?? '');
    if (!isWslCmd && /(?:cannot execute binary file|Exec format error|不是有效的\s*Win32\s*应用程序|not a valid Win32 application)/i.test(s)) {
        return {
            code: 'elf-on-windows',
            zh: 'Linux 二进制请在 WSL 运行',
            en: '[WSL Runtime Hint] This looks like a Linux ELF binary executed directly on Windows. Run it inside WSL via `wsl ./<binary>` (make sure it is executable with `wsl chmod +x <binary>`).',
        };
    }
    if (isWslCmd && /(?:\^M:\s*bad interpreter|bad interpreter:\s*No such file or directory|\$'\\r':\s*command not found|syntax error near unexpected token `\$'\\r'')/i.test(s)) {
        return {
            code: 'wsl-crlf',
            zh: 'WSL 脚本含 Windows CRLF 换行',
            en: "[WSL Runtime Hint] The script has Windows CRLF (\\r\\n) line endings which break Linux shebangs/shell parsing. Strip CR before running in WSL: `wsl sed -i 's/\\r$//' <script>`.",
        };
    }
    if (isWslCmd && /(?:Failed to connect to 127\.0\.0\.1|Could not resolve host|Temporary failure in name resolution|ProxyError|Connection refused)/i.test(s) && /127\.0\.0\.1|localhost|proxy|resolve|name resolution/i.test(s)) {
        return {
            code: 'wsl-nat-proxy',
            zh: 'WSL 网络/代理受限（查 /env 代理诊断）',
            en: '[WSL Runtime Hint] Network access failed inside WSL (common when Windows uses a localhost proxy while WSL2 is in NAT mode). Open `/env` -> WSL2 tab for the host-gateway proxy export or mirrored networking snippet.',
        };
    }
    return null;
}
/** wsl -l -v（WSL_UTF8=1）→ [{ name, state, version, isDefault }] */
export function parseWslList(text) {
    const out = [];
    for (const raw of String(text ?? '').replace(/\0/g, '').split(/\r?\n/)) {
        const line = raw.replace(/^﻿/, '');
        const m = line.match(/^\s*(\*?)\s*(\S+)\s+(\S+)\s+(\d+)\s*$/);
        if (!m || /^NAME$/i.test(m[2]))
            continue;
        out.push({ name: m[2], state: m[3], version: Number(m[4]), isDefault: m[1] === '*' });
    }
    return out;
}
/** 给系统提示的一行（没有 WSL / 没探测过 / 不是 Windows：空串） */
export function wslSummaryCached(platform = process.platform) {
    if (platform !== 'win32')
        return '';
    const c = readCache();
    if (!c?.distros?.length)
        return '';
    return wslSummary(c);
}
export function wslSummary(c) {
    const def = c.distros.find(d => d.isDefault) ?? c.distros[0];
    // docker-desktop 这类内部发行版不是给人（模型）用的
    const others = c.distros.filter(d => d !== def && !/^docker-desktop/i.test(d.name)).map(d => d.name);
    const tools = Array.isArray(c.tools) && c.tools.length ? c.tools : null;
    const pyExtra = c.wslPy?.version
        ? ` WSL Python: \`wsl python3\`=${c.wslPy.version}${c.wslPy.libs?.length ? ` [${c.wslPy.libs.join(', ')}]` : ''}.`
        : '';
    const localBinTools = c.toolPaths && typeof c.toolPaths === 'object'
        ? Object.entries(c.toolPaths).filter(([, p]) => typeof p === 'string' && /\/\.local\/bin\/|\/\.cargo\/bin\/|\/go\/bin\//.test(p)).map(([k]) => k)
        : [];
    const localBinNote = localBinTools.length
        ? ` User-bin WSL tools (${localBinTools.join(', ')}) live under ~/.local/bin — invoke via \`wsl bash -lc "<tool> ..."\` or full path.`
        : '';
    return `WSL (Linux) is installed: ${def.name} (default)${others.length ? `, also ${others.join(', ')}` : ''}. Run Linux programs with \`wsl <command>\` from the shell tool (whole-argument Windows paths are translated to /mnt/c/… automatically).${tools ? ` Installed in ${def.name}: ${tools.join(', ')}.` : ' Check for a Linux tool with `wsl which <name>`.'}${pyExtra}${localBinNote} Prefer these when a task needs Linux tooling that the Windows side lacks.`;
}
function run(args, timeoutMs) {
    return new Promise(resolve => {
        let out = '';
        let p;
        try {
            p = spawn('wsl.exe', args, { windowsHide: true, env: { ...process.env, WSL_UTF8: '1' }, stdio: ['ignore', 'pipe', 'ignore'] });
        }
        catch {
            return resolve(null);
        }
        const timer = setTimeout(() => { try { p.kill(); } catch { } resolve(null); }, timeoutMs);
        p.stdout.on('data', d => { out += d.toString('utf8'); });
        p.on('error', () => { clearTimeout(timer); resolve(null); });
        p.on('close', code => { clearTimeout(timer); resolve(code === 0 ? out : null); });
    });
}
let pending = null;
let inflight = null;
/**
 * 后台刷新缓存（每个进程最多一次；缓存 7 天内且有工具清单就不刷新）。测试进程（node --test）里不跑。
 * 默认发行版没在运行时只更新发行版列表、保留上次的工具清单，不去启动它。
 * afterUse：模型刚跑完一条 wsl 命令（WSL 此刻一定在运行）——缓存还没有工具清单就趁机补上（WSL 空闲约一分钟就自己停，开会话时常常碰不上）。
 */
export function refreshWslEnv({ force = false, afterUse = false, runImpl = run, platform = process.platform, env = process.env } = {}) {
    if (platform !== 'win32' || (env.NODE_TEST_CONTEXT && !force))
        return Promise.resolve(null);
    if (afterUse && !force) {
        const c = readCache();
        if (c?.tools?.length && c.at && Date.now() - c.at < MAX_AGE)
            return Promise.resolve(c);
        if (inflight)
            return inflight;
        force = true;
    }
    if (pending && !force)
        return pending;
    if (inflight)
        return inflight;
    const job = (async () => {
        const old = readCache();
        if (!force && old?.at && Date.now() - old.at < MAX_AGE && (old.tools?.length || !old.distros?.length))
            return old;
        const listText = await runImpl(['-l', '-v'], 10_000);
        if (listText == null)
            return old;
        const distros = parseWslList(listText);
        const next = {
            at: Date.now(),
            distros,
            tools: old?.tools ?? null,
            toolPaths: old?.toolPaths ?? null,
            localBinCount: old?.localBinCount ?? null,
            toolsAt: old?.toolsAt ?? null,
            toolsOf: old?.toolsOf ?? null,
            wslPy: old?.wslPy ?? null,
        };
        const def = distros.find(d => d.isDefault) ?? distros[0];
        if (def && /^running$/i.test(def.state)) {
            const pyProbe = `command -v python3 >/dev/null 2>&1 && python3 -c "import sys,importlib.util as u;L=[m for m in ['pwn','Crypto','z3','angr','capstone','unicorn','scapy','volatility3','sympy','gmpy2'] if u.find_spec(m)];print('__WSL_PY__='+sys.version.split()[0]+':'+','.join(L))" 2>/dev/null`;
            const script = `PATH="$HOME/.local/bin:$HOME/.cargo/bin:$HOME/go/bin:/usr/local/bin:$PATH"; for t in ${WSL_TOOLS.join(' ')}; do p=$(command -v "$t" 2>/dev/null) && printf '%s\\n__WSL_PATH__=%s=%s\\n' "$t" "$t" "$p"; done; [ -d "$HOME/.local/bin" ] && printf '__WSL_LOCAL_BIN__=%s\\n' "$(ls -1 "$HOME/.local/bin" 2>/dev/null | wc -l | tr -d ' ')"; ${pyProbe}; true`;
            const found = await runImpl(['-d', def.name, '--exec', 'sh', '-c', script], 15_000);
            if (found != null) {
                const lines = found.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
                const pyLine = lines.find(l => l.startsWith('__WSL_PY__='));
                if (pyLine) {
                    const m = /^__WSL_PY__=([^:]+):(.*)$/.exec(pyLine);
                    if (m) next.wslPy = { version: m[1], libs: m[2] ? m[2].split(',').filter(Boolean) : [] };
                }
                const lbLine = lines.find(l => l.startsWith('__WSL_LOCAL_BIN__='));
                if (lbLine) {
                    const n = Number(lbLine.slice('__WSL_LOCAL_BIN__='.length));
                    if (Number.isFinite(n) && n >= 0) next.localBinCount = n;
                }
                const toolPaths = {};
                const have = new Set();
                for (const line of lines) {
                    if (line.startsWith('__WSL_PATH__=')) {
                        const rest = line.slice('__WSL_PATH__='.length);
                        const eq = rest.indexOf('=');
                        if (eq > 0) {
                            const name = rest.slice(0, eq);
                            const loc = rest.slice(eq + 1);
                            have.add(name);
                            if (loc) toolPaths[name] = loc;
                        }
                        continue;
                    }
                    if (!line.startsWith('__WSL_'))
                        have.add(line);
                }
                next.tools = WSL_TOOLS.filter(t => have.has(t));
                if (Object.keys(toolPaths).length)
                    next.toolPaths = toolPaths;
                next.toolsAt = Date.now();
                next.toolsOf = def.name;
            }
        }
        if (next.toolsOf && def && next.toolsOf !== def.name) {
            next.tools = null;
            next.toolPaths = null;
            next.localBinCount = null;
            next.wslPy = null;
        }
        try {
            fs.mkdirSync(path.dirname(FILE()), { recursive: true });
            fs.writeFileSync(FILE(), JSON.stringify(next, null, 1));
        }
        catch { }
        return next;
    })();
    inflight = job;
    pending = job;
    job.finally(() => { if (inflight === job) inflight = null; }).catch(() => { });
    return job;
}
