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
/** 值得告诉模型的 Linux 工具（按用途排；只列装了的） */
export const WSL_TOOLS = ['python3', 'pip3', 'gcc', 'make', 'gdb', 'file', 'strings', 'xxd', 'binwalk', 'foremost', 'exiftool', 'tshark', 'tcpdump', 'nmap', 'john', 'hashcat', 'sqlmap', 'steghide', 'zsteg', 'vol', 'radare2', 'checksec', 'fls', 'mmls', 'ewfinfo', '7z', 'unzip', 'jq', 'openssl', 'sage'];
function readCache() {
    try {
        return JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    }
    catch {
        return null;
    }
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
    return `WSL (Linux) is installed: ${def.name} (default)${others.length ? `, also ${others.join(', ')}` : ''}. Run Linux programs with \`wsl <command>\` from the shell tool (whole-argument Windows paths are translated to /mnt/c/… automatically).${tools ? ` Installed in ${def.name}: ${tools.join(', ')}.` : ' Check for a Linux tool with `wsl which <name>`.'}${pyExtra} Prefer these when a task needs Linux tooling that the Windows side lacks.`;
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
        const next = { at: Date.now(), distros, tools: old?.tools ?? null, toolsAt: old?.toolsAt ?? null, toolsOf: old?.toolsOf ?? null, wslPy: old?.wslPy ?? null };
        const def = distros.find(d => d.isDefault) ?? distros[0];
        if (def && /^running$/i.test(def.state)) {
            const pyProbe = `command -v python3 >/dev/null 2>&1 && python3 -c "import sys,importlib.util as u;L=[m for m in ['pwn','Crypto','z3','angr','capstone','unicorn','scapy','volatility3','sympy','gmpy2'] if u.find_spec(m)];print('__WSL_PY__='+sys.version.split()[0]+':'+','.join(L))" 2>/dev/null`;
            const script = `for t in ${WSL_TOOLS.join(' ')}; do command -v "$t" >/dev/null 2>&1 && printf '%s\\n' "$t"; done; ${pyProbe}; true`;
            const found = await runImpl(['-d', def.name, '--exec', 'sh', '-c', script], 15_000);
            if (found != null) {
                const lines = found.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
                const pyLine = lines.find(l => l.startsWith('__WSL_PY__='));
                if (pyLine) {
                    const m = /^__WSL_PY__=([^:]+):(.*)$/.exec(pyLine);
                    if (m) next.wslPy = { version: m[1], libs: m[2] ? m[2].split(',').filter(Boolean) : [] };
                }
                const have = new Set(lines.filter(l => !l.startsWith('__WSL_PY__=')));
                next.tools = WSL_TOOLS.filter(t => have.has(t));
                next.toolsAt = Date.now();
                next.toolsOf = def.name;
            }
        }
        if (next.toolsOf && def && next.toolsOf !== def.name) {
            next.tools = null;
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
