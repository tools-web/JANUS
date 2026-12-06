// 2.6.32：让模型知道这台机器上有哪些 Python 解释器、各自版本、装了哪些 CTF/密码学常用库。
// 真实使用里（审计台账）模型最常失败的就是 `python3 - <<EOF …` 这类 CTF 脚本——根因之一是 `python` 与 `python3`
// 常指向不同解释器、装的库也不同（本机实测：一个有 pwntools、另一个没有）。模型不探测就不知道该用哪一个，
// 一上来 `import pwn` / `import Crypto` 就 ModuleNotFoundError，白耗一轮重试。
// 规矩同 wsl-env：① 系统提示同一会话内不能变（提示缓存）——只读缓存、探测在后台做给下一个会话用；
//       ② 只在攻防/取证/应急会话按需探测（见 runtime.js），日常编程会话不跑；③ 纯只读，不改 PATH、不装包。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';

const FILE = () => path.join(PATHS.home, 'py-env.json');
const MAX_AGE = 7 * 86_400_000;
/** 值得告诉模型的库（CTF / 密码学 / 取证高频）。顺序即展示顺序。 */
export const PY_LIBS = ['pwn', 'Crypto', 'sympy', 'gmpy2', 'z3', 'requests', 'numpy', 'PIL'];
const DISPLAY = { pwn: 'pwntools', Crypto: 'pycryptodome', PIL: 'Pillow' };
// 候选调用方式：[展示名, 实际命令, 前缀参数]
function candidates(platform) {
    const list = [['python3', 'python3', []], ['python', 'python', []]];
    if (platform === 'win32') list.push(['py -3', 'py', ['-3']]);
    return list;
}
const PROBE = [
    'import sys',
    'print(sys.version.split()[0])',
    'import importlib.util as u',
    'def h(m):',
    ' try: return u.find_spec(m) is not None',
    ' except Exception: return False',
    `for m in [${PY_LIBS.map(m => `'${m}'`).join(',')}]: print(m, 1 if h(m) else 0)`,
].join('\n');

function readCache() {
    try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); }
    catch { return null; }
}

/** 解析探测输出 → { version, libs:[装了的库名] }；拿不到版本号返回 null。 */
export function parsePyProbe(text) {
    const lines = String(text ?? '').replace(/\r/g, '').split('\n').map(s => s.trim()).filter(Boolean);
    if (!lines.length) return null;
    const version = lines[0];
    if (!/^\d+\.\d+(\.\d+)?/.test(version)) return null;
    const libs = [];
    for (const l of lines.slice(1)) {
        const m = l.match(/^(\S+)\s+([01])$/);
        if (m && m[2] === '1') libs.push(m[1]);
    }
    return { version, libs };
}

function run(cmd, args, timeoutMs) {
    return new Promise(resolve => {
        let out = '';
        let p;
        try { p = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
        catch { return resolve(null); }
        const timer = setTimeout(() => { try { p.kill(); } catch { } resolve(null); }, timeoutMs);
        p.stdout.on('data', d => { out += d.toString('utf8'); });
        p.on('error', () => { clearTimeout(timer); resolve(null); });
        p.on('close', () => { clearTimeout(timer); resolve(out); });
    });
}

/** 组装缓存里的解释器清单 → 给系统提示的一行（没有解释器 / 没探测过：空串） */
export function pySummaryCached(platform = process.platform) {
    const base = pySummary(readCache());
    if (!base || platform !== 'win32')
        return base;
    try {
        const wsl = JSON.parse(fs.readFileSync(path.join(PATHS.home, 'wsl-env.json'), 'utf8'));
        if (wsl?.wslPy?.version) {
            const wLibs = wsl.wslPy.libs?.length ? ` [${wsl.wslPy.libs.join(', ')}]` : '';
            return `${base} WSL（Linux）侧 \`wsl python3\`=${wsl.wslPy.version}${wLibs}，涉及 Python 3.10+ 新语法、Linux ELF 动态交互（pwntools/gdb）或 angr/capstone/unicorn/scapy/volatility3 时直接用 \`wsl python3\` 运行。`;
        }
        if (Array.isArray(wsl?.tools) && wsl.tools.includes('python3'))
            return `${base} WSL（Linux）侧同样装有 \`python3\`，涉及 Linux ELF 动态交互（pwntools process/gdb）或 Linux 专有库时直接用 \`wsl python3\` 运行。`;
    }
    catch { }
    return base;
}
export function pySummary(c) {
    const items = Array.isArray(c?.pythons) ? c.pythons : [];
    if (!items.length) return '';
    const labelLibs = libs => libs.length ? libs.map(l => DISPLAY[l] ? `${l}(${DISPLAY[l]})` : l).join(', ') : '标准库';
    const parts = items.map(p => `\`${p.invoke}\`=${p.version} [${labelLibs(p.libs)}]`);
    // 推荐：库最多的那个（并列时取靠前的候选）
    const best = items.reduce((a, b) => (b.libs.length > a.libs.length ? b : a), items[0]);
    const missing = PY_LIBS.filter(l => !best.libs.includes(l));
    const verNums = String(best.version ?? '').split('.').map(Number);
    const legacyNote = (verNums[0] === 3 && verNums[1] < 10)
        ? `（注意该解释器 < 3.10，勿用 \`match/case\`、\`int.bit_count()\`、\`X | Y\` 类型联合或省略 \`byteorder\` 的 \`int.from_bytes(b)\`）`
        : '';
    const tip = `跑 CTF / 密码学 / pwn 脚本优先用 \`${best.invoke}\`（库最全）${legacyNote}${missing.length ? `；它仍缺 ${missing.map(l => DISPLAY[l] ?? l).join('/')}，需要就 \`pip install --user\` 或先用 JANUS 内置 CryptoSolve / CyberDecode / StegoMedia / BinaryTriage` : ''}。`;
    return `本机 Python 解释器：${parts.join('；')}。${tip}`;
}

let pending = null;
let inflight = null;
/**
 * 后台探测可用 Python 解释器（每进程最多一次；缓存 7 天内不重复）。测试进程（node --test）里不跑（除非 force）。
 * 纯只读运行 `<interp> -c <probe>`：打印版本并逐个 import 探测常用库，不装任何东西、不改 PATH。
 */
export function probePythonEnv({ force = false, runImpl = run, platform = process.platform, env = process.env } = {}) {
    if (env.NODE_TEST_CONTEXT && !force)
        return Promise.resolve(null);
    if (pending && !force) return pending;
    if (inflight) return inflight;
    const job = (async () => {
        const old = readCache();
        if (!force && old?.at && Date.now() - old.at < MAX_AGE && old.pythons)
            return old;
        const pythons = [];
        const seen = new Set();
        for (const [invoke, cmd, pre] of candidates(platform)) {
            const out = await runImpl(cmd, [...pre, '-c', PROBE], 4_000);
            const parsed = out == null ? null : parsePyProbe(out);
            if (!parsed) continue;
            const sig = `${parsed.version}|${parsed.libs.join(',')}`;
            if (seen.has(sig)) continue; // 同一解释器的别名（py -3 == python3）只列一次
            seen.add(sig);
            pythons.push({ invoke, version: parsed.version, libs: parsed.libs });
        }
        const next = { at: Date.now(), pythons };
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
