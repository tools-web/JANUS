// 本机 shell：选择（Windows 优先 Git Bash）、启动、杀进程树、输出解码。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { PATHS } from './config.js';
export const isWin = process.platform === 'win32';
const detected = new Map();
/** 选择 shell。结果按偏好缓存：Windows 上要同步跑一次 `where git`（几十毫秒），不能每次开会话都跑 */
export function detectShell(pref) {
    const key = pref || process.env.SOLO_SHELL || '';
    let sh = detected.get(key);
    if (!sh) {
        sh = detectShellUncached(pref);
        detected.set(key, sh);
    }
    return sh;
}
function detectShellUncached(pref) {
    const want = pref || process.env.SOLO_SHELL;
    if (want) {
        const ps = /pwsh|powershell/i.test(want);
        return { kind: ps ? 'powershell' : 'bash', path: want, desc: path.basename(want) };
    }
    if (!isWin) {
        const sh = process.env.SHELL && /(bash|zsh)$/.test(process.env.SHELL) ? process.env.SHELL : fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
        return { kind: 'bash', path: sh, desc: path.basename(sh) };
    }
    const candidates = [
        'C:\\Program Files\\Git\\bin\\bash.exe',
        'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
        path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Git', 'bin', 'bash.exe'),
    ];
    const where = spawnSync('where', ['git'], { encoding: 'utf8', windowsHide: true });
    for (const g of (where.stdout ?? '').split(/\r?\n/).filter(Boolean)) {
        candidates.push(path.join(path.dirname(path.dirname(g)), 'bin', 'bash.exe'));
    }
    const bash = candidates.find(p => p && fs.existsSync(p));
    if (bash)
        return { kind: 'bash', path: bash, desc: 'Git Bash' };
    return { kind: 'powershell', path: 'powershell.exe', desc: 'Windows PowerShell' };
}
export const toPosix = (p) => p.split(path.sep).join('/');
const PS_PREFIX = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference="SilentlyContinue";';
export function commandArgs(sh, cmd) {
    if (sh.kind === 'powershell') {
        // EncodedCommand 彻底避开 Windows 命令行的引号转义问题
        return ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PS_PREFIX + cmd, 'utf16le').toString('base64')];
    }
    if (isWin) {
        // Git Bash：命令写进临时脚本再执行，同样是为了避开引号问题
        fs.mkdirSync(PATHS.tmp, { recursive: true });
        const f = path.join(PATHS.tmp, `cmd-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.sh`);
        fs.writeFileSync(f, usesWsl(cmd) ? WSL_PRELUDE + cmd : cmd);
        setTimeout(() => fs.rm(f, () => { }), 60_000).unref();
        return [toPosix(f)];
    }
    return ['-c', cmd];
}
/** 子进程环境：关掉分页器、交互提示和颜色 */
export const AGENT_ENV = {
    GIT_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true',
    NO_COLOR: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', SOLO_AGENT: '1',
    // 2.6.9：cmd.exe 不先在当前目录找程序（不可信目录里的冒牌 git.exe 之类），见 config.js
    // 2.6.23：wsl.exe 默认用 UTF-16 输出（wsl -l -v、--status、每次调用都打印的代理提示），解码后是满屏 \0——改成 UTF-8
    ...(process.platform === 'win32' ? { NoDefaultCurrentDirectoryInExePath: '1', WSL_UTF8: '1' } : {}),
};
/**
 * 2.6.23：Git Bash 会把传给原生 Windows 程序的「像 POSIX 路径」的参数改写成 Windows 路径——
 * `wsl cat /etc/os-release` 实际执行的是 cat 'C:/Program Files/Git/etc/os-release'，`wsl ls /tmp` 变成 Windows 临时目录。
 * 命令里用到 wsl 时，在同一行前面定义 wsl / wsl.exe 函数，只对这次调用关掉改写（不能全局关：node /c/x.js 之类还要靠它）。
 * 放在第一行行首，脚本报错的行号不变；`command` 跳过函数，不会递归。
 * 2.6.24：模型常把 Windows 路径直接交给 Linux 命令（wsl cat "C:/Users/…/a.txt" → No such file）。整个参数是盘符路径、
 * 且这个路径或它的上级目录在 Windows 上确实存在时，换成 /mnt/<盘符小写>/…（正反斜杠都认、大小写保留）；
 * 不存在的盘、--opt=C:/x 这类拼在一起的、bash -lc '…' 引号里的都不动；命令里有 wslpath 或 *.exe（本来就要 Windows 路径）时整条都不换。
 * 2.6.26：WSL 共享路径参数（\\wsl.localhost\<发行版>\… / //wsl$/…）换回 Linux 路径——文件工具的结果、资源管理器里复制的路径都是这种形式。
 */
export const WSL_PRELUDE = `wsl() { local __a=() __x __d __raw=; for __x in "$@"; do [[ $__x == wslpath || $__x == *.exe ]] && __raw=1; done; for __x in "$@"; do if [[ -z $__raw && $__x =~ ^[\\\\/][\\\\/]wsl(\\.localhost|\\$)[\\\\/][^\\\\/]+(.*)$ ]]; then __x=\${BASH_REMATCH[2]//\\\\//}; __x=\${__x:-/}; elif [[ -z $__raw && $__x =~ ^[A-Za-z]:[\\\\/] ]] && { [[ -e $__x ]] || [[ -d \${__x%[\\\\/]*} ]]; }; then __d=\${__x:0:1}; __x="/mnt/\${__d,,}/\${__x:3}"; __x=\${__x//\\\\//}; fi; __a+=("$__x"); done; MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' command wsl.exe "\${__a[@]}"; }; wsl.exe() { wsl "$@"; }; `;
/** 2.6.24：wsl.exe 每次都打印的「localhost 代理未镜像到 WSL」提示（中英文）。前台 Bash 第一次留着并解释（bash.js），后台日志 / 交互会话里直接去掉 */
export const WSL_PROXY_NOTICE = /^wsl: .*(?:localhost).*(?:代理|proxy).*$\r?\n?/gim;
export const stripWslNotice = (s) => (typeof s === 'string' && s.includes('wsl: ') ? s.replace(WSL_PROXY_NOTICE, '') : s);
export const usesWsl = (cmd) => /(?:^|[\s;&|(`$])wsl(?:\.exe)?(?=$|[\s;&|)`])/im.test(String(cmd ?? ''));
export const childEnv = () => ({ ...process.env, ...AGENT_ENV });
export function killTree(p) {
    if (!p?.pid)
        return;
    try {
        if (isWin)
            spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true });
        else
            process.kill(-p.pid, 'SIGKILL');
    }
    catch {
        try {
            p.kill('SIGKILL');
        }
        catch { }
    }
}
/** 异步杀掉进程树：停止命令 / 子 Agent 时不阻塞事件循环，避免 Windows 上 taskkill 卡住界面 */
export function killTreeAsync(p) {
    if (!p?.pid)
        return;
    try {
        if (isWin) {
            const k = spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            k.on('error', () => {
                try { p.kill('SIGKILL'); } catch { }
            });
            k.unref?.();
            return;
        }
        process.kill(-p.pid, 'SIGKILL');
    }
    catch {
        try {
            p.kill('SIGKILL');
        }
        catch { }
    }
}
/** 在本机目录里启动一条 shell 命令，stdout/stderr 走管道 */
export function spawnShell(sh, cmd, cwd, o = {}) {
    return spawn(sh.path, commandArgs(sh, cmd), {
        cwd, env: { ...childEnv(), ...o.env }, detached: !isWin, windowsHide: true, stdio: [o.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
}
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });
const GB18030 = new TextDecoder('gb18030');
/**
 * 一行（不含换行符）在“已知混有非 UTF-8 字节”的输出里怎么解：
 * 合法 UTF-8 且含 U+0800 以上的字符（所有汉字都在这里）→ 真 UTF-8；
 * 合法 UTF-8 但只有 U+0080–U+07FF 的 2 字节字符 → 多半是恰好“像” UTF-8 的 GBK（“目录”= C4BF C2BC 会被读成“Ŀ¼”），按 GB18030；
 * 不是合法 UTF-8 → GB18030。
 */
function classifyLine(line) {
    let ascii = true;
    for (let i = 0; i < line.length; i++)
        if (line[i] >= 0x80) { ascii = false; break; }
    if (ascii) return [Buffer.from(line.buffer, line.byteOffset, line.length).toString('latin1'), 'ascii'];
    try {
        const s = UTF8_STRICT.decode(line);
        for (const ch of s)
            if (ch.codePointAt(0) >= 0x800) return [s, 'utf8'];
        return [GB18030.decode(line), 'gbk'];
    }
    catch {
        return [GB18030.decode(line), 'gbk'];
    }
}
export function decodeLineMixed(line) { return classifyLine(line)[0]; }
/**
 * 逐行解一段“不是合法 UTF-8”的字节（命令输出、文本文件都用）：每行按 classifyLine 判 UTF-8 / GBK。
 * 返回文本和两类行数——Read 用它区分“纯 GBK 文件”和“UTF-8 / GBK 混编文件”。不区分系统：文件的编码与本机系统无关。
 */
export function decodeMixed(buf) {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    const out = [];
    let start = 0, utf8 = 0, gbk = 0;
    for (let i = 0; i <= b.length; i++) {
        if (i === b.length || b[i] === 0x0a) {
            const [s, kind] = classifyLine(b.subarray(start, i));
            if (kind === 'utf8') utf8++;
            else if (kind === 'gbk') gbk++;
            out.push(s);
            start = i + 1;
        }
    }
    return { text: out.join('\n'), utf8, gbk };
}
/**
 * 输出解码：先整段按 UTF-8（绝大多数情况，行为与以前完全一样）。
 * 整段不是合法 UTF-8 时，Windows 上以前是整段改按 GB18030——可这时常常是 UTF-8 里混进了少量 GBK
 * （镜像里一个 GBK 编码的老文件名、某个原生程序的一行 GBK 报错），整段改码会把本来正确的 UTF-8 中文全变成乱码
 * （0.77 实测：混了一个 GBK 文件名的磁盘镜像列表里，“中文名.txt”成了“涓枃鍚�.txt”）。现在改为逐行判断，见 decodeLineMixed。
 * 换行符 0x0A 不会出现在 UTF-8 或 GBK/GB18030 的多字节字符中间，按它切行是安全的；\r 留在行尾，原样保留。
 */
export function decodeOutput(buf) {
    try {
        return UTF8_STRICT.decode(buf);
    }
    catch { }
    if (!isWin)
        return new TextDecoder('utf-8').decode(buf);
    return decodeMixed(buf).text;
}
/** 去掉颜色码、把 \r 进度条折叠成最后状态
 *  2.6.34（对照 T3 Code 0.1.13 的终端输出修复）：
 *  ① OSC / DCS / APC / PM 以 BEL 或 ST（ESC \）结尾，且不跨越下一个 ESC 或换行——以前只认 BEL：ST 结尾的
 *    （git / ls 的 OSC 8 超链接、终端标题）要么残留「]8;;url\」乱码，要么一路吞到后面某个 BEL，把中间的真实输出一起吞掉；
 *  ② 字符集切换 ESC ( B（tput sgr0 / ncurses 常发）、ESC 7/8/=/> 等单字符转义也去掉，不再在文本里留下「(B」；
 *  ③ 被打断的 CSI（ESC [ 31 后面直接跟了换行或别的控制字符）只去掉转义本身，后面的命令输出保留。 */
const ANSI_RE = /\x1b\[[0-9;?:<=>]*[ -/]*[@-~]|\x1b[\]P^_][^\x07\x1b\n]*(?:\x07|\x1b\\)?|\x1b[()*+][\x20-\x7e]|\x1b[78=>DEHMNOZc]|\x1b\[[0-9;?:<=>]*(?=[\x00-\x1f]|$)|\x1b(?=[\x00-\x1f]|$)/g;
export function cleanOutput(s) {
    return s
        .replace(ANSI_RE, '')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(l => (l.includes('\r') ? l.slice(l.lastIndexOf('\r') + 1) : l))
        .join('\n');
}

// —— 2.6.34：流式解码（对照 T3 Code 0.1.13「终端分块拼接保留被切开的输出 / 未完成的控制序列」）——
// 管道按任意字节边界分块送来数据：一个汉字（UTF-8 三字节）或 emoji（四字节）被切在两块之间时，
// 以前每块单独 decodeOutput——这一行因此不是合法 UTF-8，整行被改按 GBK 解码，整行中文变成「涓枃杈撳嚭」式乱码；
// 控制序列被切开时，前半截残留、后半截当成普通文字。这里把块尾「不完整的 UTF-8 字符」和「没写完的转义序列」留到下一块再一起解码。
const EMPTY_BUF = Buffer.alloc(0);
/** 从 i 处的 ESC 开始的转义序列在 b 里结束的位置（序列之后的下标）；序列还没收完返回 -1 */
function escEnd(b, i) {
    const n = b.length;
    if (i + 1 >= n)
        return -1;
    const c = b[i + 1];
    if (c === 0x5b) { // CSI：参数 0x30–0x3F、中间字节 0x20–0x2F、终止字节 0x40–0x7E
        for (let j = i + 2; j < n; j++) {
            const x = b[j];
            if (x >= 0x40 && x <= 0x7e) return j + 1;
            if (x < 0x20 || x > 0x7e) return j; // 被打断：到此为止，不再等
        }
        return -1;
    }
    if (c === 0x5d || c === 0x50 || c === 0x5e || c === 0x5f) { // OSC / DCS / PM / APC：BEL 或 ST 结尾
        for (let j = i + 2; j < n; j++) {
            const x = b[j];
            if (x === 0x07) return j + 1;
            if (x === 0x0a) return j; // 这类序列里不会有换行：坏了，不等
            if (x === 0x1b) {
                if (j + 1 >= n) return -1; // ST 的 ESC 在块尾，等下一块
                return b[j + 1] === 0x5c ? j + 2 : j;
            }
        }
        return -1;
    }
    if (c >= 0x28 && c <= 0x2b) // ESC ( B 字符集切换：三字节
        return i + 2 < n ? i + 3 : -1;
    return i + 2;
}
/** 块尾需要留到下一块的起点（没有就返回 b.length） */
function streamCut(b) {
    const n = b.length;
    let cut = n;
    // ① 不完整的 UTF-8 字符：往回最多看 3 个字节找首字节
    for (let i = n - 1; i >= Math.max(0, n - 3); i--) {
        const x = b[i];
        if (x < 0x80) break;
        if (x >= 0xc0) {
            const need = x >= 0xf0 ? 4 : x >= 0xe0 ? 3 : 2;
            if (n - i < need) cut = i;
            break;
        }
    }
    // ② 没写完的转义序列：只看最后 256 字节
    let i = b.indexOf(0x1b, Math.max(0, n - 256));
    while (i !== -1 && i < n) {
        const end = escEnd(b, i);
        if (end === -1) {
            cut = Math.min(cut, i);
            break;
        }
        i = b.indexOf(0x1b, end);
    }
    return cut;
}
/**
 * 流式解码器：push(块) → 这块能安全解码的文字（UTF-8 / Windows 上逐行认 GBK，同 decodeOutput）；end() → 收尾剩下的。
 * 每个输出流（stdout / stderr）各用一个，别混用——一个流的残片拼到另一个流上照样是乱码。
 * clean: true 时顺便 cleanOutput（去颜色码、折叠 \r 进度条）。留到下一块的最多几百字节，不会扣住整行。
 */
export function createStreamDecoder({ clean = false } = {}) {
    let carry = EMPTY_BUF;
    const fin = s => (clean ? cleanOutput(s) : s);
    return {
        push(chunk) {
            if (!chunk?.length) return '';
            const b = carry.length ? Buffer.concat([carry, chunk]) : Buffer.from(chunk);
            let cut = streamCut(b);
            if (b.length - cut > 512) cut = b.length; // 兜底：不正常的超长残片直接放行
            carry = cut < b.length ? Buffer.from(b.subarray(cut)) : EMPTY_BUF;
            return cut > 0 ? fin(decodeOutput(b.subarray(0, cut))) : '';
        },
        end() {
            const rest = carry;
            carry = EMPTY_BUF;
            return rest.length ? fin(decodeOutput(rest)) : '';
        },
        get pending() { return carry.length; },
    };
}
/** POSIX shell 单引号转义 */
export const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
