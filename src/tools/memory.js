// Memory 工具：本机内存镜像取证，底层用 Volatility 3（和用户 lovelymem 同一套引擎与符号）。
// 目标是把内存取证搬进 Solo，不必再开 lovelymem：进程、网络、命令行、注入、凭据、文件、注册表。
// 为本地模型适配：动作名就是常用插件（不用记 windows.xxx 语法），输出自动截断存盘，首跑建符号缓存会慢。
// 只读检材：始终 vol.py -f <镜像>，dump 出来的文件只写进应用自己的分析目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { PATHS, loadConfig } from '../config.js';
import { decodeOutput, cleanOutput, isWin } from '../shell.js';
import { resolveWorkspaceFile } from './fsutil.js';

const EXE = isWin ? '.exe' : '';
// 候选 lovelymem Tools 目录（内含 python3\python.exe + volatility3\vol.py + volatility3\symbols）
function candidateToolsDirs() {
    const dirs = [];
    const add = p => { if (p && !dirs.includes(p)) dirs.push(p); };
    try {
        const cfg = loadConfig().memory || {};
        if (cfg.toolsDir) add(String(cfg.toolsDir));
    }
    catch { }
    // 已知路径 + 在几个盘的 lovelyhouse 下找 *Lovelymem*/Tools
    add('D:\\lovelyhouse\\Lovelymem_20260312\\Tools');
    for (const root of ['D:\\lovelyhouse', 'E:\\lovelyhouse', 'C:\\lovelyhouse', path.join(os.homedir(), 'lovelyhouse')]) {
        try {
            for (const e of fs.readdirSync(root, { withFileTypes: true }))
                if (e.isDirectory() && /lovelymem/i.test(e.name)) add(path.join(root, e.name, 'Tools'));
        }
        catch { }
    }
    return dirs;
}
let ENGINE = null;
function resolveEngine() {
    if (ENGINE) return ENGINE;
    for (const dir of candidateToolsDirs()) {
        const python = path.join(dir, 'python3', `python${EXE}`);
        const vol = path.join(dir, 'volatility3', 'vol.py');
        if (fs.existsSync(python) && fs.existsSync(vol)) {
            const symbols = path.join(dir, 'volatility3', 'symbols');
            ENGINE = { python, vol, symbols: fs.existsSync(symbols) ? symbols : '', dir, onPath: false };
            return ENGINE;
        }
    }
    try {
        const cfg = loadConfig().memory || {};
        if (cfg.volPython && cfg.volScript) { ENGINE = { python: cfg.volPython, vol: cfg.volScript, symbols: cfg.symbols || '', dir: '', onPath: false }; return ENGINE; }
    }
    catch { }
    // 退回 PATH 上 pip 装的 vol 入口
    ENGINE = { python: '', vol: 'vol', symbols: '', dir: '', onPath: true };
    return ENGINE;
}
export function setEngineForTest(e) { ENGINE = e; } // 测试用

const sha256File = p => new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

// 动作名 → Volatility3 插件（Windows 优先；Linux/Mac 用 plugin 动作带 linux.* / mac.*）
const NAMED = {
    info: 'windows.info', pslist: 'windows.pslist', pstree: 'windows.pstree', psscan: 'windows.psscan',
    cmdline: 'windows.cmdline', netscan: 'windows.netscan', netstat: 'windows.netstat',
    malfind: 'windows.malfind', dlllist: 'windows.dlllist', handles: 'windows.handles',
    svcscan: 'windows.svcscan', cmdscan: 'windows.cmdscan', consoles: 'windows.consoles',
    filescan: 'windows.filescan', dumpfiles: 'windows.dumpfiles',
    hashdump: 'windows.hashdump', lsadump: 'windows.lsadump', cachedump: 'windows.cachedump',
    hivelist: 'windows.registry.hivelist', printkey: 'windows.registry.printkey',
};
// 哪些命名动作接受 --pid
const PID_OK = new Set(['cmdline', 'dlllist', 'handles', 'malfind', 'dumpfiles']);
// 会往 -o 目录写文件的动作（dump 类）：结果里给出哈希
const DUMPS = new Set(['dumpfiles']);
const ACTIONS = [...Object.keys(NAMED), 'plugin'];
const RENDERERS = ['pretty', 'csv', 'json', 'jsonl', 'quick'];
// 插件参数校验。vol3 先用"还没加插件子解析器"的 parser 对整个 argv 做 parse_known_args——插件名后面的
// 全局参数照样生效，-p/--plugin-dirs 会从那个目录 import Python（=执行代码）。argparse 还认附着值（-pDIR）、
// --name=value、成组短选项（-qpDIR）和长选项缩写（--plu=DIR），所以按这些形式一起挡。
// 这些全局项由 Memory 工具自己设定或会越权：换检材、往别处写、联网取符号、加载任意插件、写日志/配置/缓存。
const VOL_BLOCKED_LONG = ['file', 'output-dir', 'symbol-dirs', 'config', 'extend', 'plugin-dirs', 'remote-isf-url', 'log', 'single-location', 'single-swap-locations', 'save-config', 'write-config', 'cache-path', 'clear-cache'];
const VOL_SHORT_FLAG = new Set(['v', 'q']);   // -v 详细、-q 安静
const VOL_SHORT_VALUED = new Set(['r']);       // -r 渲染器
/** 校验 Volatility 插件参数；返回拒绝原因，放行时返回 null */
export function checkVolArgs(args) {
    for (let i = 0; i < args.length; i++) {
        const a = String(args[i]);
        if (a.startsWith('@')) return `${a}：不支持从文件读参数`;
        if (a.startsWith('--')) {
            const name = a.slice(2).split('=')[0];
            // 缩写：--plu 会被 argparse 解析成 --plugin-dirs，凡是能前缀匹配到禁用项的都拒
            const hit = VOL_BLOCKED_LONG.find(b => b.startsWith(name));
            if (hit) return `--${name}${name === hit ? '' : `（会被当成 --${hit}）`} 由 Memory 工具设定或会越权，不能在 args 里传`;
            continue; // 插件专用长选项（--pid/--dump/--key/--offset/--virtaddr…）
        }
        if (a.startsWith('-') && a.length > 1) {
            for (let j = 1; j < a.length; j++) {
                const ch = a[j];
                if (VOL_SHORT_FLAG.has(ch)) continue;
                if (VOL_SHORT_VALUED.has(ch)) { if (j + 1 >= a.length) i++; break; }
                return `-${ch} 不允许：-f/-o/-s/-c/-e/-p/-u/-l 等全局项由 Memory 工具设定（-p 会加载任意插件代码）；插件参数请用 --pid/--dump/--key/--offset/--virtaddr 这类长选项`;
            }
            continue;
        }
    }
    return null;
}
const PLUGIN_RE = /^(windows|linux|mac|banners|frameworkinfo|isfinfo|layerwriter|regexscan|timeliner|vmscan|configwriter|yarascan)(\.[a-z0-9_]+)*$/i;

function analysisDir(ctx) {
    const base = ctx.activeCase?.() ? path.join(ctx.activeCase(), 'raw') : path.join(PATHS.home, 'memory');
    fs.mkdirSync(base, { recursive: true });
    return base;
}
function persist(ctx, action, text) {
    try {
        const dir = analysisDir(ctx);
        const stamp = new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').slice(0, 15);
        const file = path.join(dir, `mem-${action}-${stamp}.txt`);
        fs.writeFileSync(file, text);
        return file;
    }
    catch { return null; }
}

export function makeMemoryTool(host) {
    async function vol(globals, plugin, pluginArgs, ctx, timeout) {
        const e = resolveEngine();
        const file = e.python || e.vol;
        const argv = e.python ? [e.vol, ...globals, plugin, ...pluginArgs] : [...globals, plugin, ...pluginArgs];
        const live = new TextDecoder();
        const r = await host.exec(file, argv, { cwd: ctx.cwd, signal: ctx.signal, timeout, maxBuffer: 80_000_000, onData: d => ctx.ui?.toolProgress?.(live.decode(d, { stream: true })) });
        if (r.aborted) throw Object.assign(new Error('已中断'), { aborted: true });
        return { code: r.code ?? -1, timedOut: Boolean(r.timedOut), out: cleanOutput(decodeOutput(r.stdout)), err: cleanOutput(decodeOutput(r.stderr)) };
    }
    function dumpAbs(input, ctx) {
        const f = String(input.file ?? '').trim();
        if (!f) throw new Error('需要 file：内存镜像路径（.raw/.vmem/.dmp/.lime/.mem…）');
        const resolved = resolveWorkspaceFile(ctx.cwd, f);
        if (resolved.candidates.length > 1) {
            throw new Error(`工作目录顶层没有 "${f}"，且子目录找到多个同名内存镜像：${resolved.candidates.slice(0, 6).join(', ')}。请传入具体相对路径。`);
        }
        const abs = resolved.path;
        const st = fs.statSync(abs);
        if (!st.isFile()) throw new Error(`不是文件：${abs}`);
        return abs;
    }
    function boundRows(out, limit) {
        const lines = out.split('\n');
        const trimmed = lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;
        return { shown: trimmed.slice(0, limit).join('\n'), total: trimmed.length, truncated: trimmed.length > limit };
    }
    function reply(ctx, action, body, { full, label, truncated } = {}) {
        let content = body;
        if (truncated) {
            const file = persist(ctx, action, full ?? body);
            if (file) content += `\n\n(输出已截断；完整结果：${file}。要更多就缩小范围——指定 --pid、换更窄的插件、或调小 limit，而不是整表拉回来。)`;
        }
        return { content, display: label };
    }

    return {
        name: 'Memory',
        description: `Analyze a local memory image (RAM dump) with Volatility 3 — the same engine and symbols as lovelymem — so you never have to open a GUI. It only ever reads the image (vol.py -f); files you carve out go only into this session's analysis folder. All actions take file = the image path. Windows images work out of the box (symbols are bundled offline); the first run on a new image is slow while it builds the symbol cache — that is normal, do not retry.
- "info": OS / build / kernel of the image. Always start here (confirms it is a Windows image and that symbols resolve).
- Processes: "pslist" (linked list), "psscan" (pool scan, finds hidden/terminated), "pstree" (parent-child), "cmdline" (command lines). Add pid = N to focus one process where it applies.
- Network: "netscan" (sockets/connections), "netstat".
- Code & DLLs: "malfind" (injected / unbacked executable memory — prime for shellcode), "dlllist", "handles", "svcscan" (services).
- Shell history: "cmdscan", "consoles".
- Files: "filescan" (file objects in memory), "dumpfiles" (carve a file out — pid = N, or pass args ["--virtaddr","0x.."]; dumped to the analysis folder and hashed).
- Credentials (these ARE the evidence in a forensics task): "hashdump" (SAM user hashes), "lsadump" (LSA secrets), "cachedump" (cached domain creds).
- Registry: "hivelist" (hive offsets), "printkey" (pass args ["--key","Software\\\\Microsoft\\\\..."] and optionally ["--offset","0x.."]).
- "plugin": run any other Volatility 3 plugin by name (windows.* / linux.* / mac.* — e.g. Linux/macOS images, timeliner, yarascan), with args. -f / -o / -s etc. are set for you and rejected in args.
Output is bounded; the full result is saved to a file (the active case's raw/ folder, else ${path.join(PATHS.home, 'memory')}) and the path returned. renderer defaults to a readable table (pretty); use csv/json for structured output. Secrets you recover (hashes, LSA secrets, passwords) are evidence — report them verbatim, do not mask.`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ACTIONS },
                file: { type: 'string', description: 'Path to the memory image. Required.' },
                pid: { type: 'integer', description: 'Focus one process id, where the plugin supports --pid (cmdline / dlllist / handles / malfind / dumpfiles)' },
                plugin: { type: 'string', description: 'plugin action: the Volatility 3 plugin name, e.g. windows.svcscan, linux.pslist, windows.registry.printkey, timeliner.Timeliner' },
                args: { type: 'array', items: { type: 'string' }, description: 'Extra plugin arguments, e.g. ["--key","Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Run"], ["--dump"], ["--virtaddr","0x..."]. Global flags (-f/-o/-s/-p/-u…) are rejected.' },
                renderer: { type: 'string', enum: RENDERERS, description: 'Output format (default pretty = table). Use csv or json for structured output.' },
                limit: { type: 'integer', description: 'Max rows to return (default 60; full result still saved to a file)' },
                timeout: { type: 'integer', description: 'Timeout in ms (default 300000, max 600000; first run on a new image can take minutes)' },
            },
            required: ['action', 'file'],
        },
        // 只读检材：可并行；dump 类写进独立受控目录，不相互抢。
        readOnly: true,
        ruleArg: i => String(i?.file ?? ''),
        paths: (i, cwd) => (i?.file ? [path.resolve(cwd, String(i.file))] : []),
        label: i => {
            const f = i?.file ? path.basename(String(i.file)) : '';
            const what = i?.action === 'plugin' ? clip(i.plugin, 30) : i?.action;
            return [what, f, i?.pid ? `pid ${i.pid}` : ''].filter(Boolean).join(' · ');
        },
        async run(input, ctx) {
            const action = String(input.action ?? '');
            if (!ACTIONS.includes(action)) throw new Error(`Unknown action "${action}". Use: ${ACTIONS.join(', ')}`);
            const e = resolveEngine();
            if (!e.onPath && !(fs.existsSync(e.python) && fs.existsSync(e.vol)))
                throw new Error('找不到 Volatility 3。请确认 lovelymem 的 Tools 目录在（如 D:\\lovelyhouse\\Lovelymem_20260312\\Tools），或在 ~/.solo/config.json 里设 "memory":{"toolsDir":"…\\Tools"}（需含 python3\\python.exe 和 volatility3\\vol.py）。');
            const abs = dumpAbs(input, ctx);
            const limit = Math.min(Math.max(Number(input.limit) || 60, 1), 2000);
            const timeout = Math.min(Math.max(Number(input.timeout) || 300_000, 1000), 600_000);
            const renderer = RENDERERS.includes(input.renderer) ? input.renderer : 'pretty';

            // 选插件 + 组装插件参数
            let plugin;
            const pArgs = [];
            if (action === 'plugin') {
                plugin = String(input.plugin ?? '').trim();
                if (!PLUGIN_RE.test(plugin)) throw new Error('plugin 需要一个合法的 Volatility3 插件名，如 windows.svcscan / linux.pslist / windows.registry.printkey');
            }
            else {
                plugin = NAMED[action];
                if (input.pid != null && PID_OK.has(action)) pArgs.push('--pid', String(Number(input.pid)));
            }
            const extra = Array.isArray(input.args) ? input.args.map(String) : [];
            const why = checkVolArgs(extra);
            if (why) throw new Error(`不允许的参数：${why}`);
            pArgs.push(...extra);

            // dump 类（dumpfiles / 带 --dump）写进独立子目录，免得同名文件相互覆盖，也天然并行安全
            const willDump = DUMPS.has(action) || extra.some(a => /^--du(m(p)?)?$/.test(a)); // 含 argparse 缩写 --du/--dum
            const outDir = willDump ? path.join(analysisDir(ctx), `dump-${action}-${new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').slice(0, 15)}`) : analysisDir(ctx);
            if (willDump) fs.mkdirSync(outDir, { recursive: true });
            const globals = ['-r', renderer, '-o', outDir, '-f', abs];
            if (e.symbols) globals.unshift('-s', e.symbols);

            const r = await vol(globals, plugin, pArgs, ctx, timeout);
            if (r.timedOut) return { content: `✗ 超时（${timeout / 1000}s）。首次分析新镜像要建符号缓存，可能几分钟；可只针对一个 --pid、或调大 timeout 重试。`, isError: true, display: '超时' };
            // Volatility 把失败说明打到 stdout 并以非零退出；非零一律当失败（成功时总是 0）。
            if (r.code !== 0) {
                const diag = r.out.trim() || r.err.trim() || '(无输出)';
                const hint = /translation layer|No suitable|symbol table|Unsatisfied|valid memory image/i.test(diag) ? '\n(镜像可能不是 Windows，或符号没匹配上：Linux/Mac 用 plugin 动作带 linux.*/mac.*；Windows 冷门版本首跑需联网下符号。)' : '';
                return { content: `✗ ${plugin} 失败 (exit=${r.code})\n${diag.length > 4000 ? diag.slice(0, 4000) + '…' : diag}${hint}`, isError: true, display: '失败' };
            }

            // dump 类：列出并哈希这次导出的文件（独立子目录里的就是本次产物）
            if (willDump) {
                const files = fs.readdirSync(outDir).filter(n => fs.statSync(path.join(outDir, n)).isFile());
                if (files.length) {
                    const rows = [];
                    for (const n of files.slice(0, 200)) {
                        const fp = path.join(outDir, n);
                        rows.push(`${n}\t${fs.statSync(fp).size}\t${await sha256File(fp)}`);
                    }
                    const head = r.out.trim() ? `${boundRows(r.out, limit).shown}\n\n` : '';
                    return { content: `${head}✓ 导出 ${files.length} 个文件到 ${outDir}\n文件\t字节\tSHA-256\n${rows.join('\n')}\n\n要存证就用 Case evidence_add file=<完整路径>。`, display: `导出 ${files.length} 个文件` };
                }
                try { fs.rmdirSync(outDir); } catch { } // 没导出东西就别留空目录
            }
            const { shown, total, truncated } = boundRows(r.out, limit);
            const label = action === 'plugin' ? clip(plugin, 24) : `${action}${input.pid != null ? ` pid ${input.pid}` : ''}`;
            return reply(ctx, action, shown || '(无输出/无结果)', { full: r.out, truncated, label: `${label} · ${total} 行` });
        },
    };
}
