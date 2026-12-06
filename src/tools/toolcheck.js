// 0.19.0 ToolCheck：在当前会话所在的机器（本机或 SSH 服务器）上查一批命令行工具装没装、版本多少，
// 没装的给出大致的安装办法。让模型先查清楚再用，而不是凭记忆瞎写命令 / 瞎编参数
// （参考 arXiv 2604.17159：给 agent 一个“查命令 / 查用法”的工具，取证类任务成功率 20%→46.7%）。
import { cleanOutput, decodeOutput } from '../shell.js';
const COMMON = ['python3', 'gdb', 'radare2', 'r2', 'objdump', 'readelf', 'binwalk', 'foremost', 'strings', 'exiftool', 'tshark', 'vol', 'fls', 'icat', 'sqlite3', 'nc', 'socat', 'openssl', 'john', 'hashcat', 'sqlmap', 'curl', 'jq', 'file', 'xxd', '7z', 'steghide', 'zsteg'];
const SAFE = /^[A-Za-z0-9_.+-]+$/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function makeToolCheckTool(host) {
    const ps = host.shell?.kind === 'powershell';
    const where = host.kind === 'ssh' ? `the remote server (${host.label})` : 'this machine';
    return {
        name: 'ToolCheck',
        readOnly: true,
        description: `Check which command-line tools are installed on ${where} and their versions BEFORE you rely on them. Pass a list of tool/command names; for each you get its path (or MISSING) and a one-line version. Use this instead of guessing whether a tool exists or recalling its flags — if it is MISSING, install it or pick another. Good at the start of a forensics / pwn / crypto run to confirm your toolbox (gdb, volatility3→vol, sleuthkit→fls/icat, binwalk, radare2, sqlmap, …). A Python-module tool (pwntools, pycryptodome) is not a command — check it with python3 -c "import x", not here. 流量 / 内存 / 磁盘取证不靠这里判断：就算 tshark / vol / fls 在这显示 MISSING（Windows 上常不在 PATH），JANUS 的 Pcap / Memory / Disk 工具仍会自动找到 Wireshark / lovelymem 的安装位置、或在 WSL 里跑 sleuthkit——直接用那三个工具，别因为这里 MISSING 就以为做不了。`,
        schema: {
            type: 'object',
            properties: {
                tools: { type: 'array', items: { type: 'string' }, description: 'Command names to check, e.g. ["gdb","vol","binwalk"]. Omit to check a common CTF toolbox.' },
            },
        },
        label: (i) => {
            const t = Array.isArray(i?.tools) ? i.tools : [];
            return t.length ? `查 ${t.slice(0, 4).join(' ')}${t.length > 4 ? '…' : ''}` : '查常用工具';
        },
        async run(input, ctx) {
            let names = Array.isArray(input?.tools) ? input.tools.map((x) => String(x).trim()) : [];
            names = names.filter((n) => SAFE.test(n));
            if (!names.length)
                names = COMMON;
            names = [...new Set(names)].slice(0, 40);
            const cmd = ps ? psScript(names) : shScript(names);
            let out = '';
            try {
                const r = await host.run(cmd, { cwd: ctx.cwd, signal: ctx.signal, timeout: 60_000 });
                out = cleanOutput(decodeOutput(r.all)).trim();
            }
            catch (e) {
                return { content: `ToolCheck failed to run on ${where}: ${e?.message ?? e}`, isError: true, display: '查不了' };
            }
            const missing = names.filter((n) => new RegExp(`^${esc(n)} :: MISSING`, 'm').test(out));
            const hint = missing.length
                ? `\n\nMISSING: ${missing.join(', ')}. 装法（按系统选一种）：Debian/Kali/Ubuntu \`sudo apt-get install -y <包名>\`；Python 工具 \`pip3 install <包名>\`（如 volatility3、pwntools）；macOS \`brew install <包名>\`。装完再 ToolCheck 一次确认。`
                : '';
            return { content: (out || '(no output)') + hint, display: `${names.length - missing.length}/${names.length} 已装` };
        },
    };
}
function shScript(names) {
    const list = names.map((n) => `'${n}'`).join(' ');
    return `for t in ${list}; do p=$(command -v "$t" 2>/dev/null); if [ -n "$p" ]; then v=$("$t" --version 2>&1 | head -n1); [ -z "$v" ] && v=$("$t" -V 2>&1 | head -n1); echo "$t :: $p :: $v"; else echo "$t :: MISSING"; fi; done`;
}
function psScript(names) {
    const list = names.map((n) => `'${n}'`).join(',');
    return `foreach ($t in @(${list})) { $c = Get-Command $t -ErrorAction SilentlyContinue; if ($c) { $v = (& $c.Source --version 2>&1 | Select-Object -First 1); "$t :: $($c.Source) :: $v" } else { "$t :: MISSING" } }`;
}
