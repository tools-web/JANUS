import { prepareCommand } from '../utility-runtime.js';
import { backgroundLog } from '../host.js';
import { isReadOnlyCommand } from '../permissions.js';
import { WSL_PROXY_NOTICE, cleanOutput, createStreamDecoder, decodeOutput, usesWsl } from '../shell.js';
import { diagnoseWslRuntimeFailure, findWslPythonFallback, findWslToolFallback, refreshWslEnv } from '../wsl-env.js';
import { noteWslUse } from '../wsl-paths.js';
import { forensicsToolEnv } from '../forensics-env.js';
import { truncateMiddle } from './fsutil.js';
import { SMART_SLEEP_MIN_SECS, describeWake, leadingSleep } from '../smart-sleep.js';
export { detectShell } from '../shell.js';
const MAX_OUT = 30_000;
/**
 * 一直运行、不会自己退出的命令（开发服务器、watch 模式）：模型忘了加 run_in_background 时自动转到后台，
 * 不然这一步要卡到超时才被杀掉（参考 arXiv 2603.05344：server-like commands are auto-promoted to background tasks）。
 * 只认常见的写法，宁可漏掉也不误判；用 timeout 包着的、接了管道的、自己加了 & 的、带 --help / --version 的不算。
 */
const LONG_RUNNING = [
    /^(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|serve|start:dev|watch|preview)(\s|$)/,
    /^(npm|pnpm|yarn|bun)\s+start(\s|$)/,
    /^(npx\s+|pnpm\s+(exec|dlx)\s+|yarn\s+|bunx\s+)?(vite|nodemon|live-server|http-server|webpack-dev-server|browser-sync)(\s|$)(?!.*\bbuild\b)/,
    /^(npx\s+)?(next|nuxt|nuxi|astro|remix|gatsby|wrangler|expo)\s+(dev|develop|start)(\s|$)/,
    /^(npx\s+)?(ng|vue-cli-service)\s+serve(\s|$)/,
    /^(npx\s+)?react-scripts\s+start(\s|$)/,
    /^(npx\s+)?webpack\s+(serve|--watch|-w)(\s|$)/,
    /^(npx\s+)?tsc\s+.*(--watch|-w)(\s|$)/,
    /^(python3?|py)\s+(-m\s+http\.server|manage\.py\s+runserver)(\s|$)/,
    /^(python3?\s+-m\s+)?(flask\s+run|uvicorn\s|gunicorn\s|streamlit\s+run|jupyter\s+(notebook|lab))/,
    /^(bundle\s+exec\s+)?rails\s+(s|server)(\s|$)/,
    /^php\s+(-S\s|artisan\s+serve)/,
    /^(hugo\s+server|jekyll\s+serve|mkdocs\s+serve|bundle\s+exec\s+jekyll\s+serve)/,
    /^docker(-compose|\s+compose)\s+up(?!.*(\s-d\b|--detach))/,
    /^cargo\s+watch(\s|$)/,
];
/**
 * 会退出、但几乎一定要跑好几分钟的命令：SDK / IDE 安装器、口令破解。模型忘了放后台时也自动转后台，
 * 免得卡到 120s 超时被杀、白跑一场。只收一看就知道很久的，宁可漏判也不误判（--help/--version/--show/-V 等已在下面排除）。
 */
const LIKELY_LONG = [
    /^\S*(winsdksetup|vs_(buildtools|community|enterprise|professional|setup)|dotnet-sdk[-\w.]*|ndk|android-studio)\S*\.exe\b/i,
    /^(msiexec)(\.exe)?\s+.*\/i\b/i,
    /^\S*setup\S*\.exe\b.*\s\/(layout|quiet|passive|install|features|silent)\b/i,
    /^(hashcat|john|hydra|john-the-ripper)(\.exe)?\s+(?!.*(--show|--list|--identify|-V\b|--benchmark\b))\S/i,
    // 取证里一定很久的：数据恢复 / 文件雕复 / 隐写爆破 / 磁盘镜像救援
    /^(photorec|testdisk|foremost|scalpel|bulk_extractor|ddrescue|dd_rescue)(\.exe)?(\s|$)/i,
    /^(stegseek|fcrackzip|pdfcrack|rar2john|zip2john|bkcrack)(\.exe)?\s+(?!.*(--help|-h\b|--version))\S/i,
];
export function looksLongRunning(command) {
    return Boolean(longRunningKind(command));
}
/** 'server'（永不退出的服务）/ 'long'（会退出但一定很久）/ ''（普通），给 run 决定自动转后台的提示文案 */
export function longRunningKind(command) {
    const cmd = String(command ?? '').trim();
    if (!cmd || cmd.includes('\n') || /&\s*$/.test(cmd) || /(^|\s)(--help|--version)(\s|$)/.test(cmd))
        return '';
    // cd 某处 && 真正的命令：看最后一段
    const last = cmd.split(/\s*(?:&&|;)\s*/).filter(Boolean).at(-1) ?? '';
    if (/^(timeout|gtimeout)\s/.test(last) || /\|/.test(last))
        return '';
    const bare = last.replace(/^(\w+=\S*\s+)+/, ''); // 去掉前面的 PORT=3000 这类环境变量
    if (LONG_RUNNING.some(r => r.test(bare)))
        return 'server';
    if (LIKELY_LONG.some(r => r.test(bare)))
        return 'long';
    return '';
}
// —— 2.6.41：递归文件搜索跑飞 ——
// 真实会话（12-02 的 CTF 侦察子 Agent）：grep -r / rg 在题目目录里各等满 120s 超时被杀、一行结果都没有（管道里接了 sort，要扫完才出），
// find ~ -maxdepth 8 扫整个用户目录 63s——一个侦察子 Agent 跑了 9.5 分钟。超时说明还说「多半在等输入」，诊断是错的。
// 认出这类命令：没自己指定 timeout 时默认 60s，超时说明改成针对搜索的（缩小范围 / head 放 sort 前面 / 大范围放后台）。
export const SEARCH_TIMEOUT_MS = 60_000;
function unwrapWslSearchPrefix(segment) {
    let s = segment;
    if (!/^wsl(?:\.exe)?\s+/i.test(s))
        return s;
    s = s.replace(/^wsl(?:\.exe)?\s+/i, '');
    while (s) {
        if (/^(?:--distribution|-d|--user|-u|--cd)\s+\S+\s+/i.test(s)) {
            s = s.replace(/^(?:--distribution|-d|--user|-u|--cd)\s+\S+\s+/i, '');
            continue;
        }
        if (/^(?:--exec|-e|--)\s+/i.test(s)) {
            s = s.replace(/^(?:--exec|-e|--)\s+/i, '');
            break;
        }
        break;
    }
    const inner = s.match(/^(?:bash|sh)\s+-(?:l?c|cl)\s+(['"])([\s\S]+)\1$/);
    if (inner)
        s = inner[2].trim();
    return s.replace(/^(\w+=\S*\s+)+/, '');
}
const HEAVY_NON_SEARCH_RE = /^(?:jadx|apktool|python3?|py|node|bun|deno|gcc|g\+\+|clang|rustc|cargo|go|mvn|gradle|npm|pnpm|yarn|7z|unsquashfs|binwalk|ghidra|analyzeHeadless|ida64|docker|podman)(?:\.exe)?(?:\s|$)/i;

/**
 * 2.6.56：提取命令串中显式声明的 `timeout <N>[s|m|h] <cmd>` 时长（毫秒，附加 15s 缓冲，封顶 600s）。
 * 修复模型在命令里写了 `timeout 300 jadx ...` 或 `timeout 300 python3 solve.py` 却漏传 JSON `timeout` 参数时，在 120s 被外层 Bash 提前强杀的问题。
 */
export function explicitCommandTimeoutMs(command) {
    const cmd = String(command ?? '');
    if (!cmd || cmd.length > 4000)
        return 0;
    const re = /(?:^|&&|\|\||;)\s*(?:wsl(?:\.exe)?\s+(?:(?:--distribution|-d|--user|-u|--cd)\s+\S+\s+)*(?:(?:--exec|-e|--)\s+)?(?:(?:bash|sh)\s+-(?:l?c|cl)\s+['"]?)?)?g?timeout\s+(?:(?:-[ksv]\s+\S+|--[a-z-]+(?:=\S+)?)\s+)*(\d+(?:\.\d+)?)([smh])?\s+\S/gi;
    let maxMs = 0;
    for (const m of cmd.matchAll(re)) {
        const val = Number(m[1]);
        if (!Number.isFinite(val) || val <= 0)
            continue;
        const unit = (m[2] || 's').toLowerCase();
        const ms = val * (unit === 'h' ? 3_600_000 : unit === 'm' ? 60_000 : 1_000);
        if (ms > maxMs)
            maxMs = ms;
    }
    return maxMs > 0 ? Math.min(600_000, Math.round(maxMs + 15_000)) : 0;
}

/** 命令里有递归文件搜索（grep -r/-R、rg、find、fd、ls -R、dir /s、Get-ChildItem -Recurse，含 wsl 包装）。已经自己用 timeout 包着的不算；含反编译/编译/解题主任务的复合链也不误降为 60s。 */
export function isRecursiveSearch(command) {
    const cmd = String(command ?? '');
    if (!cmd.trim() || cmd.length > 4000)
        return false;
    let sawSearch = false;
    for (const seg of cmd.split(/\s*(?:&&|\|\||;|\|)\s*/)) {
        const s = unwrapWslSearchPrefix(seg.trim().replace(/^(\w+=\S*\s+)+/, ''));
        if (/^(timeout|gtimeout)\s/.test(s))
            continue; // 这一段自己设了时限，继续看链上后续段落
        if (HEAVY_NON_SEARCH_RE.test(s))
            return false;
        if (/^(e|f)?grep(\.exe)?\s/.test(s) && /\s(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive|--dereference-recursive)(\s|$)/.test(s))
            sawSearch = true;
        else if (/^(rg|ripgrep|fd|fdfind)(\.exe)?(\s|$)/.test(s) && !/(\s|^)(--version|--help|-V)(\s|$)/.test(s))
            sawSearch = true;
        else if (/^find(\.exe)?\s+\S/.test(s))
            sawSearch = true;
        else if (/^ls\s+(-[a-zA-Z]*R|--recursive)/.test(s) || /^dir\s.*\/s\b/i.test(s) || /^(Get-ChildItem|gci|ls)\b.*\s-Recurse\b/i.test(s))
            sawSearch = true;
    }
    return sawSearch;
}
/** 递归搜索超时时给模型的说明（不是「在等输入」） */
export const SEARCH_TIMEOUT_NOTE = (secs) => `This recursive file search did not finish within ${secs}s and was killed (searches default to ${SEARCH_TIMEOUT_MS / 1000}s unless you pass timeout). It was NOT waiting for input: the directory tree is very large (an extracted filesystem, a whole home folder or drive) or the search pattern is too broad, and a pipeline like "| sort | head" prints nothing until the whole search ends. Next: (1) narrow the scope — search the specific challenge/project subfolder, never ~ or a drive root; (2) restrict files with --include/-g/-name and -maxdepth/--max-depth; (3) put head BEFORE sort ("rg ... | head -50 | sort -u") so you get results as soon as they appear; (4) for a filename lookup prefer the Glob tool, for content prefer the Grep tool; (5) if you really need the full scan, re-run it with run_in_background and keep working.`;

/** 命令失败时，从输出里认出常见故障，给模型一句英文提示、给界面一句中文（修"出错不说原因"，覆盖命令失败） */
const FAIL_SIGNS = [
    [/not recognized as|command not found|: not found|不是内部或外部命令|无法将“[^”]+”识别为/i, '找不到程序', 'The program is not installed or not on PATH. Check it is installed (which/--version) or use its full path.'],
    [/ModuleNotFoundError|No module named|ImportError|Cannot find module|cannot find package|ERR_MODULE_NOT_FOUND/i, '缺依赖', 'A dependency is missing — install it (pip/npm/…) before running again.'],
    [/permission denied|access is denied|operation not permitted|拒绝访问|EACCES|EPERM|需要提升|run as administrator|被另一个程序使用|used by another process/i, '权限不足或文件被占用', 'Permission denied or the file is locked — may need admin rights, or close whatever is using the file.'],
    [/no such file or directory|cannot find the (path|file)|系统找不到指定的(文件|路径)|找不到(文件|路径)|ENOENT/i, '路径不对', 'A path is wrong — check the working directory and the path.'],
    [/no space left|not enough space|磁盘空间不足|insufficient disk|ENOSPC|disk (is )?full/i, '磁盘空间不足', 'The disk is full (this is the C-drive-full problem users hit) — free space or write to another drive.'],
    [/connection refused|could not resolve host|network is unreachable|net::ERR_|ECONNREFUSED|ENOTFOUND|无法连接|连接超时|SSL|certificate/i, '网络问题', 'A network problem (DNS / connection / proxy / certificate) — check connectivity or set HTTPS_PROXY.'],
    [/\bkilled\b|out of memory|cannot allocate|OOM|内存不足|Killed process/i, '内存不足', 'Out of memory — the command used too much RAM; try a smaller input or add limits.'],
];
export function failureReason(out) {
    const s = String(out ?? '');
    for (const [re, zh, en] of FAIL_SIGNS)
        if (re.test(s))
            return { zh, en };
    return null;
}
/**
 * 2.6.23：Windows 开了本机代理（TUN / 系统代理）而 WSL 是 NAT 模式时，wsl.exe 每次调用都会先打一行提示。
 * 第一次留着并说明它意味着什么（WSL 里联网可能不走代理），之后同一会话里不再重复（每条结果都带它只是噪声）。
 */
export function filterWslNotice(out, state) {
    if (!WSL_PROXY_NOTICE.test(out))
        return out;
    WSL_PROXY_NOTICE.lastIndex = 0;
    if (state.wslNoticeShown)
        return out.replace(WSL_PROXY_NOTICE, '').replace(/^\s*\n/, '');
    state.wslNoticeShown = true;
    return `${out}\n\n[solo: the "wsl: …localhost proxy…" line above is a WSL notice printed on every wsl call; it is hidden from now on. It means the Windows localhost proxy is not mirrored into WSL — if network access fails inside WSL, set http_proxy / https_proxy inside WSL to the Windows host's IP and proxy port, or ask the user to switch WSL to networkingMode=mirrored in .wslconfig.]`;
}
export function makeShellTool(host, cwd, { localUtilities = true } = {}) {
    const sh = host.shell;
    const ps = sh.kind === 'powershell';
    const noticeState = { wslNoticeShown: false };
    const name = ps ? 'PowerShell' : 'Bash';
    const remote = host.kind === 'ssh';
    const utilities = localUtilities && host.kind === 'local' && host.platform === 'win32';
    const prepare = (command, env, ctx) => utilities ? prepareCommand(command, host, env, ctx) : { command, note: '' };
    const syntax = ps
        ? 'Windows PowerShell 5.1 syntax: chain with ";" (no "&&"), use Get-ChildItem / Select-String / Get-Content, $env:VAR for env vars.'
        : remote
            ? `bash syntax. Commands run on the remote server ${host.label} (${host.platform === 'darwin' ? 'macOS' : 'Linux'}) over SSH, not on the user's own computer.`
            : host.platform === 'win32'
                ? `bash syntax (Git Bash on Windows). Windows paths can be written as C:/Users/... or /c/Users/...
- WSL (if installed): \`wsl <command>\` runs it in the default Linux distro, starting in this same folder (as /mnt/c/...); Linux paths like /etc or /tmp are passed through unchanged. Anything meant for Linux — $VARS, globs, pipes, && — goes inside single quotes, otherwise Git Bash handles it first: \`wsl bash -lc 'cd /tmp && ls *.log | wc -l'\`. \`wsl -l -v\` lists distros, \`wsl -d <name> …\` picks one. Note: Git Bash's \`/tmp\` (%LOCALAPPDATA%\\Temp) and WSL's \`/tmp\` (Linux ext4) are separate filesystems — stage WSL temp files from \`/mnt/c/...\` inside \`wsl bash -lc '...'\`. Use \`ps -W\` (not plain \`ps aux\`) or \`tasklist\` to list native Windows processes; \`wmic\` is absent on Win11 (use PowerShell \`Get-CimInstance\`).`
                : 'bash syntax.';
    return {
        name,
        shell: true,
        description: `Run a shell command (${sh.desc}) and return combined stdout+stderr. Use ${syntax}${utilities && process.versions.electron ?
            '\n- Windows desktop: invoke tools directly by name. Use fd to find files, rg for text search, bat --paging=never to view files, jq for JSON, yq for YAML, dasel for conversions, mlr for CSV/TSV, shfmt for shell formatting, scc for code statistics, typos for spelling, dust for directory sizes, duf for disk usage, and sd for text replacement (stdin for preview, file arguments edit in place). JANUS checks simple local commands and pipelines before execution, and can prepare approved missing tools automatically. Avoid separate installation commands. Does not apply to WSL or nested scripts.' : ''}
- Each call starts a fresh shell in the working directory (${cwd}); cd/variables don't persist between calls — chain commands instead.
- Default timeout 120s (max 600s); recursive file searches (grep -r, rg, find, fd) default to 60s — search the specific subfolder (never ~ or a drive root), put "| head -N" before any "| sort", and prefer the Glob / Grep tools. For dev servers, watchers and other long-running processes set run_in_background (common ones like npm run dev, vite, flask run, uvicorn are moved to the background automatically). Jobs that may take minutes or longer (password cracking, big scans, large image analysis, long builds) should also run in the background; continue with other work and use WaitBackground only when you need the result.
- Don't poll background commands with sleep (sleep 60; tail log): you are notified when they exit. A leading sleep while background commands run is turned into a wait that wakes up as soon as one of them finishes.
- Commands get no stdin: use non-interactive flags (-y, --yes, CI=1). Avoid commands that open editors or pagers.
- Prefer Read/Glob/Grep/Edit over cat/find/grep/sed for reading, searching and editing files.
- Quote paths containing spaces. Long output is truncated (head and tail kept).
- Never run destructive commands (rm -rf, git reset --hard, force push, dropping data) unless the user asked.`,
        schema: {
            type: 'object',
            properties: {
                command: { type: 'string', description: 'The command to run' },
                description: { type: 'string', description: 'Short (5-10 word) description of what the command does' },
                timeout: { type: 'integer', description: 'Timeout in milliseconds (default 120000, max 600000)' },
                run_in_background: { type: 'boolean', description: 'Start the process in the background and return immediately' },
            },
            required: ['command'],
        },
        readOnly: i => !i.run_in_background && isReadOnlyCommand(String(i.command ?? '')),
        label: i => String(i.command ?? '').split('\n')[0].slice(0, 300) + (String(i.command ?? '').includes('\n') ? ' …' : '') + (i.run_in_background || looksLongRunning(String(i.command ?? '')) ? '  (后台)' : ''),
        ruleArg: i => String(i.command ?? ''),
        async run(input, ctx) {
            const cmd = String(input.command ?? '').trim();
            if (!cmd)
                throw new Error('Empty command');
            // 2.6.26：记下最近用过 WSL（文件工具遇到两边都可能的 /tmp/… 新文件时据此判断）
            if (host.kind === 'local' && usesWsl(cmd))
                noteWslUse();
            const autoKind = input.run_in_background ? '' : longRunningKind(cmd);
            const auto = Boolean(autoKind);
            if (input.run_in_background || auto) {
                const bgEnv = host.kind === 'local' ? forensicsToolEnv() : undefined;
                const bound = await prepare(cmd, bgEnv, ctx);
                ctx.signal?.throwIfAborted();
                const info = await host.startBackground(bound.command, ctx.cwd, bgEnv);
                ctx.watchBackground?.(info.id, cmd);
                await new Promise(r => setTimeout(r, 2000));
                const head = (await backgroundLog(info.id, 3000).catch(() => '')).trim();
                const stop = host.platform === 'win32' ? `taskkill /PID ${info.pid} /T /F` : `kill -- -${info.pid}`;
                const why = autoKind === 'server' ? 'This command keeps running (a dev server or watcher), so it was started in the background automatically instead of blocking until the timeout.\n'
                    : autoKind === 'long' ? 'This command usually takes several minutes (an installer, password cracking, or another long job), so it was started in the background automatically instead of risking a 120s timeout. You will be notified when it finishes — keep working.\n'
                        : '';
                return {
                    content: `${why}Started in background (pid ${info.pid}${remote ? ` on ${host.label}` : ''}).\nLog file: ${info.log}\nOutput so far:\n${head || '(none yet)'}\n\nYou will be notified automatically when it exits (with its exit code and last output) — no need to poll; keep working on other things. If your next step needs its result and there is nothing else to do, call WaitBackground${auto ? '' : ` with pid ${info.pid}`}. Read the log file to check progress in the meantime. Stop it with: ${stop}${remote ? '' : '\n(Background processes are stopped when solo exits.)'}`,
                    display: `后台 pid ${info.pid}${auto ? '（自动转后台）' : ''}` + (bound.note ? ' · ' + bound.note : ''),
                };
            }
            // 2.6.41 + 2.6.53 + 2.6.56：递归搜索默认 60s；若命令里显式写了 `timeout 300 ...` 则自动对齐外层时限；smartSleep 唤醒后至少保底 30s 执行窗口
            const lead = ctx.smartSleep ? leadingSleep(cmd) : null;
            const effectiveTail = lead?.rest || cmd;
            const search = !input.timeout && isRecursiveSearch(effectiveTail);
            const explicitCmdMs = !input.timeout ? explicitCommandTimeoutMs(effectiveTail) : 0;
            const baseTimeout = explicitCmdMs > 0 ? Math.max(120_000, explicitCmdMs) : (search ? SEARCH_TIMEOUT_MS : 120_000);
            const timeout = Math.min(Math.max(Number(input.timeout) || baseTimeout, 1000), 600_000);
            // 0.99.11：后台命令在跑时，开头的 sleep 换成“有一个结束就醒”的等待，后面的命令照常跑（见 smart-sleep.js）。
            // 没有在跑的后台命令（smartSleep 返回 none）就原样执行，sleep 可能是在等别的东西。
            let runCmd = cmd;
            let execTimeout = timeout;
            let wake;
            if (lead && lead.secs >= SMART_SLEEP_MIN_SECS) {
                const t0 = Date.now();
                const w = await ctx.smartSleep(Math.min(lead.secs * 1000, timeout));
                if (w && !w.none) {
                    if (w.aborted)
                        return { content: 'Interrupted by the user while waiting.', isError: true, display: '已中断' };
                    const waitedMs = Date.now() - t0;
                    wake = describeWake(w, lead.secs, waitedMs / 1000);
                    if (!lead.rest)
                        return { content: wake.note, display: wake.display };
                    runCmd = lead.rest;
                    execTimeout = Math.min(600_000, Math.max(30_000, timeout - waitedMs));
                }
            }
            // 2.6.34：运行中的实时输出分流流式解码——以前单个 TextDecoder 只认 UTF-8，中文 Windows 上 ping / ipconfig / netstat
            // 这类输出 GBK 的命令运行时满屏 ���（最终结果另行按 GBK 解码是对的，只是看着运行中的过程是乱的）
            const live = { stdout: createStreamDecoder(), stderr: createStreamDecoder() };
            const env = host.kind === 'local' ? forensicsToolEnv() : undefined;
            const bound = await prepare(runCmd, env, ctx);
            ctx.signal?.throwIfAborted();
            const r = await host.run(bound.command, { cwd: ctx.cwd, signal: ctx.signal, timeout: execTimeout, env, onData: (d, s) => { const str = (live[s] ?? live.stdout).push(d); if (str) ctx.ui.toolProgress(str); } });
            for (const dec of [live.stdout, live.stderr]) {
                const tail = dec.end?.();
                if (tail)
                    ctx.ui.toolProgress(tail);
            }
            const code = r.code;
            let out = filterWslNotice(cleanOutput(decodeOutput(r.all)).trimEnd(), noticeState);
            if (out.length > MAX_OUT) {
                const dir = await host.tmpDir();
                const full = host.path.join(dir, `solo-out-${Date.now()}.txt`);
                let saved = '';
                try {
                    await host.writeFile(full, out);
                    saved = `\n(Full output saved to ${full}; Read it with offset/limit if needed.)`;
                }
                catch { }
                out = truncateMiddle(out, MAX_OUT) + saved;
            }
            const notes = [];
            if (r.timedOut && search) {
                notes.push(SEARCH_TIMEOUT_NOTE(timeout / 1000));
            }
            else if (r.timedOut) {
                const silent = out.replace(/\s/g, '').length < 2;
                notes.push(`Command timed out after ${timeout / 1000}s and was killed.${silent
                    ? ' It produced no output before the timeout — likely it was waiting for input (an interactive prompt nothing answered: re-run non-interactively with flags like -y / --yes / CI=1, or pipe the input in) or blocked (e.g. waiting on the network).'
                    : ' It was still producing output when killed, so it is probably just slow on this input.'} If it legitimately needs longer, re-run it with run_in_background and keep working; raise the timeout only for a foreground run you must block on.`);
            }
            if (r.aborted)
                notes.push('Interrupted by the user.');
            // 0.99.19：输出超过 50 MB 后的部分以前悄悄丢掉
            if (r.overflow)
                notes.push('INCOMPLETE OUTPUT: the command printed more than 50 MB; everything after that was dropped. Redirect the output to a file and search it (grep / head / tail), or narrow the command.');
            // 0.87：连接中途断了 / 被信号杀掉时退出码是空的，以前会被当成正常结束
            if (r.lost)
                notes.push(`The SSH connection to ${host.label} dropped while this command was running, so the output above is INCOMPLETE and the command did not report an exit status. solo reconnects automatically on the next call. The command may have been killed along with the connection or may still be running on the server: check its effects (files it writes, processes with ps) before re-running anything that is not safe to repeat. Long jobs should use run_in_background — they survive a dropped connection.`);
            else if (r.signal)
                notes.push(`The process was killed by ${r.signal} before it finished${r.signal === 'SIGKILL' ? ' (often the out-of-memory killer, or someone ran kill -9)' : ''}; the output above may be incomplete.`);
            const reason = code && !r.timedOut && !r.aborted ? failureReason(out) : null;
            const isWinLocal = host.kind === 'local' && host.platform === 'win32';
            const ranWsl = usesWsl(runCmd);
            const wslFallback = reason?.zh === '找不到程序' && isWinLocal && !ranWsl
                ? findWslToolFallback(runCmd)
                : null;
            const wslPyFallback = !wslFallback && reason?.zh === '缺依赖' && isWinLocal && !ranWsl
                ? findWslPythonFallback(out, runCmd)
                : null;
            const wslDiag = !wslFallback && !wslPyFallback && code && !r.timedOut && !r.aborted && isWinLocal
                ? diagnoseWslRuntimeFailure(out, { isWslCmd: ranWsl, platform: host.platform })
                : null;
            if (code && !r.timedOut && !r.aborted)
                notes.push(`Exit code: ${code}${reason ? `. Likely cause: ${reason.en}` : ''}`);
            if (wslFallback)
                notes.push(wslFallback.en);
            else if (wslPyFallback)
                notes.push(wslPyFallback.en);
            else if (wslDiag)
                notes.push(wslDiag.en);
            const content = [...(wake ? [wake.note] : []), out || '(no output)', ...notes].join('\n\n');
            const failed = r.timedOut || r.aborted || r.lost || Boolean(r.signal) || (code ?? 0) !== 0;
            // 2.6.25：刚跑完 wsl 命令、WSL 一定在运行——缓存里还没有 Linux 工具清单就趁机补上（后台，不阻塞；给之后的会话的系统提示用）
            if (!failed && isWinLocal && ranWsl)
                void refreshWslEnv({ afterUse: true }).catch(() => { });
            const extraZh = wslFallback?.zh || wslPyFallback?.zh || wslDiag?.zh || reason?.zh || '';
            const display = r.timedOut ? '超时' : r.aborted ? '已中断' : r.lost ? '连接中断 · 输出不完整' : r.signal ? `被 ${r.signal} 终止` : code ? `退出码 ${code}${extraZh ? ` · ${extraZh}` : ''}` : `${out ? out.split('\n').length : 0} 行输出`;
            return {
                content,
                isError: failed,
                display: (wake ? `${display} · ${wake.display}` : display) + (bound.note ? ' · ' + bound.note : ''),
            };
        },
    };
}
