// 权限：三种模式 + 允许/拒绝规则 + 危险命令识别。
//   ask   只读操作自动放行，改文件、跑命令前询问（默认）
//   edits 项目内改文件自动放行，跑命令仍询问
//   yolo  全部自动放行（危险命令仍会询问）
// 规则写法与 Claude Code 兼容：  "Bash(npm run *)"  "Edit"  "mcp__github__*"
import path from 'node:path';
const SAFE_COMMANDS = new Set([
    'ls', 'dir', 'pwd', 'cd', 'cat', 'head', 'tail', 'wc', 'echo', 'which', 'where', 'whoami', 'id', 'groups', 'tree', 'file',
    'stat', 'du', 'df', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'fd', 'fdfind', 'sort', 'uniq', 'cut', 'tr', 'nl', 'tac', 'rev',
    'column', 'fold', 'paste', 'join', 'comm', 'diff', 'cmp', 'od', 'hexdump', 'strings', 'jq', 'uname', 'hostname', 'arch',
    'realpath', 'readlink', 'dirname', 'basename', 'md5sum', 'sha1sum', 'sha256sum', 'sha512sum', 'b2sum', 'cksum', 'printf', 'true', 'false',
    // 取证 / 分析里常用、且只输出到 stdout、绝不写文件的只读工具（双用的 exiftool/tshark/binwalk/ldd 不在此列，仍需确认）
    'xxd', 'base64', 'base32', 'basenc', 'readelf', 'objdump', 'nm', 'size', 'pdfinfo', 'pdffonts', 'identify',
    'test', '[', 'nproc', 'type', 'date', 'printenv', 'locale', 'uptime', 'free', 'ps', 'pgrep', 'lsof', 'netstat', 'ss',
    'get-childitem', 'gci', 'get-content', 'gc', 'get-location', 'select-string', 'sls', 'get-item', 'measure-object', 'get-command', 'get-process',
    // 只做格式化的 PowerShell 命令（Where-Object / ForEach-Object 的脚本块能执行任意代码，不算）
    'select-object', 'select', 'sort-object', 'format-table', 'ft', 'format-list', 'fl', 'out-string', 'get-date', 'get-filehash', 'test-path', 'resolve-path',
]);
const SAFE_GIT = new Set([
    'status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'ls-files', 'blame', 'describe', 'remote', 'shortlog',
    'grep', 'reflog', 'cat-file', 'ls-tree', 'tag', 'stash', 'rev-list', 'merge-base', 'name-rev', 'whatchanged', 'check-ignore', 'count-objects',
]);
/** 这些 git 全局参数会改变 git 读取的配置 / 仓库（可能借仓库配置执行任意命令） */
const GIT_UNSAFE_GLOBAL = /^(-c|-C|--git-dir|--work-tree|--exec-path|--config-env|--namespace|--super-prefix|--attr-source)(=|$)/;
const SAFE_NPM = new Set(['ls', 'list', 'view', 'outdated', 'why', 'explain', 'config']);
const SAFE_PKG = {
    pnpm: new Set(['ls', 'list', 'why', 'outdated']),
    yarn: new Set(['list', 'why', 'info']),
    pip: new Set(['list', 'show', 'freeze']),
    pip3: new Set(['list', 'show', 'freeze']),
    go: new Set(['list', 'env', 'version']),
    cargo: new Set(['tree', 'metadata']),
};
const VERSION_ONLY = new Set(['node', 'python', 'python3', 'py', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'go', 'cargo', 'rustc', 'java', 'javac', 'gcc', 'make', 'cmake', 'pip', 'pip3', 'uv', 'docker', 'kubectl', 'tsc']);
/** 在“只读”命令里也会写文件或执行程序的参数 */
const UNSAFE_FLAGS = {
    rg: /^--pre(-glob)?(=|$)/,
    tree: /^(-o|--output)(=|$)|^-[a-zA-Z]*o$/,
    date: /^(-s|--set)(=|$)/,
    sort: /^(-o|--output)(=|$)/,
    fd: /^(-x|-X|--exec|--exec-batch)(=|$)/,
    fdfind: /^(-x|-X|--exec|--exec-batch)(=|$)/,
};
/** 常见的无害重定向：丢弃输出、合并 stderr（模型很爱加，不应该因此每次都询问） */
const BENIGN_REDIRECT = /(\d?>&\d|&?\d?>\s*(\/dev\/null|nul|\$null))(?=\s|$|[|;&])/gi;
/**
 * 按 shell 规则把命令切成几段（| || && ; & 换行），引号里的不切。
 * 遇到命令替换（$(...)、反引号，双引号里也算）或重定向（< >）返回 null。
 */
function splitCommand(cmd) {
    const segs = [];
    let words = [];
    let cur = '';
    let has = false;
    let q = '';
    const endWord = () => {
        if (has)
            words.push(cur);
        cur = '';
        has = false;
    };
    const endSeg = () => {
        endWord();
        if (words.length)
            segs.push(words);
        words = [];
    };
    for (let i = 0; i < cmd.length; i++) {
        const ch = cmd[i];
        if (q === "'") {
            if (ch === "'")
                q = '';
            else
                cur += ch;
            continue;
        }
        if (ch === '`' || (ch === '$' && cmd[i + 1] === '('))
            return null;
        if (q === '"') {
            if (ch === '"')
                q = '';
            else if (ch === '\\' && i + 1 < cmd.length)
                cur += cmd[++i];
            else
                cur += ch;
            continue;
        }
        if (ch === "'" || ch === '"') {
            q = ch;
            has = true;
        }
        else if (ch === '\\' && i + 1 < cmd.length) {
            cur += cmd[++i];
            has = true;
        }
        else if (ch === '<' || ch === '>')
            return null;
        else if (ch === '|' || ch === '&' || ch === ';' || ch === '\n') {
            endSeg();
            if ((ch === '|' || ch === '&') && cmd[i + 1] === ch)
                i++;
        }
        else if (/\s/.test(ch))
            endWord();
        else {
            cur += ch;
            has = true;
        }
    }
    if (q)
        return null;
    endSeg();
    return segs;
}
function segmentReadOnly(w) {
    const c = (w[0] ?? '').toLowerCase().replace(/\.exe$/, '');
    const args = w.slice(1);
    if (!c)
        return false;
    if (UNSAFE_FLAGS[c] && args.some(a => UNSAFE_FLAGS[c].test(a)))
        return false;
    if (c === 'find')
        return !args.some(a => /^-(exec|execdir|delete|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(a));
    if (c === 'sed') {
        // 只放行最常见的“看几行”：sed -n '10,40p' 文件 / sed -n '/正则/p' 文件
        const i = args.indexOf('-n');
        return i === 0 && /^(\d+(,(\d+|\$))?|\/[^/]*\/)p$/.test(args[1] ?? '') && args.slice(2).every(a => !a.startsWith('-'));
    }
    if (c === 'git') {
        let k = 0;
        while (k < args.length && args[k].startsWith('-')) {
            if (GIT_UNSAFE_GLOBAL.test(args[k]))
                return false;
            if (!/^(--no-pager|-P|--paginate|--no-optional-locks|--no-replace-objects)$/.test(args[k]))
                return false;
            k++;
        }
        const sub = args[k] ?? '';
        const rest = args.slice(k + 1);
        if (rest.some(a => /^(--output|--ext-diff|-O|--open-files-in-pager)(=|$)/.test(a) || /^-O./.test(a)))
            return false;
        if (sub === 'branch')
            return !rest.some(a => /^-[dDmMcCf]$|^--(delete|move|copy|force|set-upstream|set-upstream-to|unset-upstream|edit-description)/.test(a));
        if (sub === 'tag')
            return !rest.length || /^(-l|--list)$/.test(rest[0]);
        if (sub === 'stash')
            return rest[0] === 'list' || rest[0] === 'show';
        if (sub === 'remote')
            return !rest.length || rest[0] === '-v' || rest[0] === 'show' || rest[0] === 'get-url';
        if (sub === 'config')
            return rest.some(a => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(a));
        return SAFE_GIT.has(sub);
    }
    if (c === 'npm' && SAFE_NPM.has(args[0] ?? ''))
        return args[0] !== 'config' || args[1] === 'get' || args[1] === 'list';
    if (SAFE_PKG[c]?.has(args[0] ?? ''))
        return true;
    if (VERSION_ONLY.has(c))
        return args.length === 1 && /^(-v|-V|--version|version)$/.test(args[0]);
    return SAFE_COMMANDS.has(c);
}
/** 只读命令（不含命令替换和写文件的重定向，且每一段都是已知安全的命令和参数）可以不经询问执行 */
export function isReadOnlyCommand(cmd) {
    if (!cmd.trim())
        return false;
    const segs = splitCommand(cmd.replace(BENIGN_REDIRECT, ' '));
    return Boolean(segs?.length) && segs.every(segmentReadOnly);
}
const CATASTROPHIC_REASONS = new Set([
    '大范围递归删除',
    '删除系统顶层目录',
    '删除整个磁盘目录',
    '删除整个项目目录',
    '删除项目目录的上级目录',
    '格式化/分区磁盘',
    '格式化磁盘',
    '直接写磁盘设备',
    'fork 炸弹',
    '关机/重启',
    '修改根目录权限',
    '下载并直接执行脚本',
    '销毁云端基础设施',
    '删除 GitHub 仓库',
    '清空磁盘分区',
]);
const NON_SQL_CLIENT_HEADS = new Set([
    'curl', 'wget', 'iwr', 'invoke-webrequest', 'irm', 'invoke-restmethod',
    'xh', 'http', 'https', 'sqlmap', 'ffuf', 'nuclei', 'httpx', 'wfuzz', 'gobuster',
    'grep', 'egrep', 'fgrep', 'rg', 'select-string', 'sls', 'echo', 'printf',
]);
const DANGER = [
    [/\brm\s+(-\S+\s+)*-\S*[rR]\S*\s+(-\S+\s+)*("|')?(\/|\/\*|~|~\/|~\/\*|\$HOME|\$\{HOME\}|\.|\.\/|\.\.|\*|[a-zA-Z]:[\\/]?)\1?(\s|$)/, '大范围递归删除'],
    [/\b(mkfs(\.\w+)?|fdisk|diskpart)\b/, '格式化/分区磁盘'],
    [/\bdd\s+.*\bof=\/dev\//, '直接写磁盘设备'],
    [/>\s*\/dev\/(sd|nvme|hd|disk)/, '直接写磁盘设备'],
    [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'fork 炸弹'],
    [/\bgit\s+push\b.*(\s--force\b|\s-f\b|\s--force-with-lease\b|\s\+\S)/, '强制推送'],
    [/\bgit\s+reset\s+--hard\b/, '丢弃未提交的修改'],
    [/\bgit\s+clean\s+-\S*f/, '删除未跟踪文件'],
    [/\b(shutdown|reboot|halt|poweroff)\b/, '关机/重启'],
    [/\bformat\s+[a-zA-Z]:/i, '格式化磁盘'],
    [/\b(rd|rmdir)\s+\/s\b.*\s[a-zA-Z]:\\?\s*$/i, '删除整个磁盘目录'],
    [/remove-item\b.*-recurse\b.*\s('|")?([a-zA-Z]:\\?|~|\$home|\$env:userprofile)\1?(\s|$)/i, '大范围递归删除'],
    // 1.8.1：`curl ... | python3 -c "..."` 与 `curl ... | python3 -m json.tool` 仅把标准输入当数据解析（等价于 `| jq`），并非把远端响应当源码执行；裸 `| sh` / `| bash` / `| python3` / `| python3 -` 仍严格拦截
    [/\b(curl|wget|iwr|invoke-webrequest)\b[^|]*\|\s*(?:(?:sudo|env)\s+)*(?:(sh|bash|zsh|iex|invoke-expression)\b|python3?\b(?!(?:\s+-[A-Za-z]+)*\s+-[cm]\b))/i, '下载并直接执行脚本'],
    [/\b(npm|pnpm|yarn|cargo|gem)\s+publish\b|\btwine\s+upload\b/, '发布包'],
    [/\bdrop\s+(database|table|schema)\b/i, '删除数据库对象'],
    [/\bchmod\s+(-R\s+)?[0-7]*777\s+\/(\s|$)/, '修改根目录权限'],
    // 0.99.6（参考 Claude Code 2.1.330）：参数顺序不同的 Remove-Item、系统顶层目录
    [/\bremove-item\b(?=[^|;\n]*\s-r(ecurse)?\b)[^|;\n]*\s('|")?([a-zA-Z]:\\?|~|\$home|\$env:userprofile)\2?(\s|$)/i, '大范围递归删除'],
    [/\brm\s+(-\S+\s+)*-\S*[rR]\S*\s+(-\S+\s+)*('|")?\/(usr|etc|bin|sbin|lib|lib32|lib64|var|home|boot|opt|root|srv|sys|proc|dev|Users|System|Applications|Library)\/?\3?(\s|$)/, '删除系统顶层目录'],
    [/\b(rd|rmdir|remove-item|ri|del|erase|rm)\b[^|;\n]*\s('|")?[a-zA-Z]:\\(windows|users|program files( \(x86\))?|programdata)\\?\2?(\s|$)/i, '删除系统顶层目录'],
    // 2.6.79（参考 garrytan/gstack destructive-command guard）：现代 Git / 容器 / K8s / IaC / 云存储 / DB / PowerShell 高危破坏命令
    [/\btruncate\s+table\b/i, '清空数据库表'],
    [/\bdelete\s+from\s+[`"\[]?[\w.]+[`"\]]?\s*(?:;|$)/i, '无 WHERE 全表删除'],
    [/\bredis-cli\b[^|;\n]*\bflush(?:all|db)\b|\bflush(?:all|db)\b/i, '清空 Redis 数据'],
    [/\bgit\s+branch\s+(?:-\S*D|--delete\s+--force)\b/, '强制删除 Git 分支'],
    [/\bgit\s+(?:checkout\s+--|restore(?:\s+--(?:worktree|staged))*)\s+\.(?:\s|$|[;&|])/, '丢弃整个工作区改动'],
    [/\bgit\s+stash\s+clear\b/, '清空全部 Git Stash'],
    [/\bdocker\s+(?:system\s+prune\b[^|;\n]*(?:-a|--all|--volumes)|volume\s+prune\b)/i, '批量清理 Docker 镜像或数据卷'],
    [/\bkubectl\s+delete\b[^|;\n]*(?:\b(?:namespace|ns|all|pvc|persistentvolumeclaim|statefulset)\b|--all\b|--all-namespaces\b|-A\b)/i, '删除 Kubernetes 关键资源'],
    [/\b(?:terraform|tofu|pulumi)\s+destroy\b/i, '销毁云端基础设施'],
    [/\baws\s+s3\s+(?:rm\b[^|;\n]*--recursive|rb\b[^|;\n]*--force)/i, '批量删除 S3 对象或存储桶'],
    [/\bgh\s+repo\s+delete\b/i, '删除 GitHub 仓库'],
    [/\bclear-disk\b/i, '清空磁盘分区'],
    [/\b(?:stop-computer|restart-computer)\b/i, '关机/重启'],
];
/** 找删除目标用的切分：认引号，但反斜杠不当转义（Windows 路径 C:\Users\… 要原样保留），每段返回剥过包装的词 */
function pathSegments(cmd, opts = {}) {
    return String(cmd ?? '').split(/&&|\|\||[;|\n]/)
        .map(s => [...s.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]))
        .map(w => unwrapCommand(w, opts))
        .filter(w => w.length);
}
/**
 * 0.99.24（参考 Claude Code 2.1.309：Edit 的禁止规则也拦 Bash 重定向到那个文件）：一条 shell 命令会写哪些文件。
 * 认重定向（> >> >| &> 1> 2>，不含 >&2 这种复制描述符和 /dev/null）、tee、sed -i、cp / mv / install 的目标、
 * PowerShell 的 Set-Content / Add-Content / Out-File / New-Item -Path、cmd 的 copy / move。
 * 只找“看得出来”的写法；变量、命令替换拼出来的路径看不透就不算（这时还有整条命令的禁止规则和危险判断兜着）。
 */
export function shellWriteTargets(cmd) {
    const s = String(cmd ?? '');
    const out = new Set();
    const clean = t => String(t ?? '').replace(/^['"]|['"]$/g, '');
    const keep = t => t && !/^\/dev\/(null|stdout|stderr|tty)$|^(nul|con)$/i.test(t) && !/[$`]/.test(t) && !/^&\d$/.test(t);
    for (const m of s.matchAll(/(?:^|[^<>&\d-])(?:[12]|&)?>>?\|?\s*("[^"]*"|'[^']*'|[^\s;&|<>()]+)/g)) {
        const t = clean(m[1]);
        if (keep(t) && !t.startsWith('&'))
            out.add(t);
    }
    for (const w of pathSegments(s)) {
        const c = (w[0] ?? '').toLowerCase().replace(/\.exe$/, '');
        const args = w.slice(1).filter(a => !/^[12]?>/.test(a));
        const plain = args.filter(a => !a.startsWith('-'));
        if (c === 'tee')
            plain.forEach(a => keep(a) && out.add(a));
        else if (c === 'sed' && args.some(a => /^-i|^--in-place/.test(a)) && plain.length)
            keep(plain.at(-1)) && out.add(plain.at(-1));
        else if (['cp', 'mv', 'install', 'copy', 'move', 'copy-item', 'move-item', 'cpi', 'mi'].includes(c) && plain.length >= 2)
            keep(plain.at(-1)) && out.add(plain.at(-1));
        else if (['set-content', 'add-content', 'out-file', 'sc', 'ac', 'new-item', 'ni'].includes(c)) {
            const i = args.findIndex(a => /^-(path|filepath|literalpath)$/i.test(a));
            const p = i >= 0 ? args[i + 1] : plain[0];
            keep(p) && out.add(p);
        }
    }
    return [...out];
}
/** 写这些文件会不会被 Edit / Write 的禁止规则挡住；返回被挡的那个路径，或 undefined */
export function writeDenied(rules, targets, display = t => t) {
    for (const t of targets)
        for (const a of new Set([t, display(t)]))
            if (rules.some(r => ['Edit', 'Write', 'NotebookEdit'].some(tool => ruleMatches(r, tool, a))))
                return a;
    return undefined;
}
/** 一段命令（词数组）是不是"递归删除"，是的话返回它要删的目标 */
function deleteTargets(w) {
    const c = (w[0] ?? '').toLowerCase().replace(/\.exe$/, '');
    const args = w.slice(1);
    let recursive = false;
    if (c === 'rm')
        recursive = args.some(a => /^-[a-zA-Z]*[rR][a-zA-Z]*$|^--recursive$/.test(a));
    else if (c === 'rd' || c === 'rmdir')
        recursive = args.some(a => /^\/s$/i.test(a)) || c === 'rmdir' && args.some(a => /^-[a-zA-Z]*p/.test(a));
    else if (c === 'remove-item' || c === 'ri' || c === 'del' || c === 'erase')
        recursive = args.some(a => /^(-r(ecurse)?|\/s)$/i.test(a));
    if (!recursive)
        return [];
    return args.filter(a => !/^(-|\/[a-zA-Z]$)/.test(a) && !/^-(path|literalpath)$/i.test(a));
}
/** 把命令里的路径按 cwd 解析成绝对路径（认 ~、Git Bash 的 /c/…） */
function resolveTarget(t, cwd, home) {
    let p = t.replace(/^['"]|['"]$/g, '');
    if (p === '~' || p.startsWith('~/') || p.startsWith('~\\'))
        p = home + p.slice(1);
    p = p.replace(/^\$HOME\b|^\$\{HOME\}|^\$env:USERPROFILE\b/i, home);
    const gitBash = /^\/([a-zA-Z])(\/|$)/.exec(p);
    const win = /^[a-zA-Z]:/.test(cwd);
    if (win && gitBash)
        p = `${gitBash[1]}:\\${p.slice(3)}`;
    const P = win ? path.win32 : path.posix;
    return P.resolve(cwd, p);
}
export const SELF_KILL_REASON = '结束 JANUS 自己的进程（当前会话会立刻断掉）';
/** taskkill /IM 的进程名带 * ? 通配：按 Windows 的规则（不分大小写）比对 */
function imageMatches(pattern, image) {
    const p = String(pattern ?? '').replace(/^["']|["']$/g, '');
    if (!p)
        return false;
    const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
    return re.test(image) || re.test(`${image}.exe`);
}
/**
 * 2.10.2（参考 Claude Code 2.1.340：Claude 跑的 pkill / kill 把桌面端自己弄崩、结束了自己的会话）：本机命令按进程名或进程号
 * 结束 JANUS 自己——taskkill /IM JANUS.exe、Stop-Process -Name JANUS、Get-Process JANUS | Stop-Process、kill <JANUS 的进程号>、
 * wmic … delete——会话当场断掉，这一轮还没存下的进度跟着丢。ctx.selfImage 是本程序的 exe（桌面端里才有），ctx.selfPids 是主进程号。
 */
export function selfKillReason(cmd, { selfImage, selfPids } = {}) {
    const s = String(cmd ?? '');
    const image = selfImage ? path.basename(String(selfImage)).replace(/\.exe$/i, '') : '';
    const pids = new Set((selfPids ?? []).map(n => String(n)).filter(n => /^\d+$/.test(n)));
    if (!image && !pids.size)
        return undefined;
    // 按段看（&& || ; 换行 单个 |）。不要求命令在段首：Git Bash 里常写成 powershell -Command "Stop-Process …" / cmd /c taskkill …
    for (const seg of s.split(/&&|\|\||[;\n]|(?<!\|)\|(?!\|)/)) {
        const t = seg.trim();
        // taskkill：/IM <进程名，可带 * ? 通配> 或 /PID <号>
        if (/\btaskkill(?:\.exe)?\b/i.test(t)) {
            for (const m of t.matchAll(/(?:^|\s)[/-]im\s+("[^"]*"|'[^']*'|[^\s;|&]+)/gi))
                if (image && imageMatches(m[1], image))
                    return SELF_KILL_REASON;
            for (const m of t.matchAll(/(?:^|\s)[/-]pid\s+(\d+)/gi))
                if (pids.has(m[1]))
                    return SELF_KILL_REASON;
        }
        // PowerShell 的 Stop-Process / spps / kill（kill 是 Stop-Process 的别名）、Git Bash 的 kill：参数里有主进程号；
        // 或 -Name 后面的进程名（可以逗号分隔几个、带通配）
        if (/(?:^|[\s"'(])(?:stop-process|spps|kill)\b/i.test(t)) {
            if (t.split(/[\s,"'()]+/).some(w => pids.has(w)))
                return SELF_KILL_REASON;
            for (const m of t.matchAll(/\s-n(?:ame)?\s+([^\s;|&]+(?:\s*,\s*[^\s,;|&]+)*)/gi))
                if (image && m[1].split(',').some(v => imageMatches(v.trim(), image)))
                    return SELF_KILL_REASON;
        }
        // pkill / killall <名字>
        const pk = /(?:^|[\s"'(])(?:pkill|killall)\b(.*)$/i.exec(t);
        if (pk && image && pk[1].split(/\s+/).filter(w => w && !w.startsWith('-')).some(w => imageMatches(w, image)))
            return SELF_KILL_REASON;
        // wmic process where name="JANUS.exe" delete / call terminate
        if (image && /\bwmic\b[^\n]*\bprocess\b/i.test(t) && /\b(?:delete|terminate)\b/i.test(t)
            && new RegExp(`(?:^|[\\s'"=(])${image.replace(/[.+^${}()|[\]\\]/g, '\\$&')}(?:\\.exe)?(?=$|[\\s'")])`, 'i').test(t))
            return SELF_KILL_REASON;
    }
    // 管道：Get-Process / gps / ps <名字> | Stop-Process / spps / kill
    if (image) {
        const pipe = /\b(?:get-process|gps|ps)\s+(?:-n(?:ame)?\s+)?("[^"]*"|'[^']*'|[^\s,;|&]+)[^|\n]*\|\s*(?:stop-process|spps|kill)\b/gi;
        for (const m of s.matchAll(pipe))
            if (imageMatches(m[1], image))
                return SELF_KILL_REASON;
    }
    return undefined;
}
/**
 * 危险命令的理由。ctx.cwd（本机会话的项目目录）给了的话，递归删除项目目录本身或它的上级也算危险
 *（参考 Claude Code 2.1.330：rm 指向根、家目录、顶层目录或当前工作目录都要先问）。
 */
export function dangerReason(cmd, ctx = {}) {
    for (const [re, why] of DANGER) {
        if (!re.test(cmd))
            continue;
        if (why === '删除数据库对象' || why === '清空数据库表' || why === '无 WHERE 全表删除' || why === '清空 Redis 数据') {
            const parsed = splitCommand(String(cmd ?? '').replace(BENIGN_REDIRECT, ' '));
            const segs = (parsed ?? pathSegments(cmd)).map(w => unwrapCommand(w)).filter(w => w.length);
            const dataSegs = segs.filter(w => re.test(w.join(' ')));
            if (dataSegs.length && dataSegs.every(w => NON_SQL_CLIENT_HEADS.has((w[0] ?? '').toLowerCase().replace(/\.exe$/, ''))))
                continue;
        }
        return why;
    }
    const self = selfKillReason(cmd, ctx);
    if (self)
        return self;
    if (ctx.cwd) {
        const win = /^[a-zA-Z]:/.test(ctx.cwd);
        const P = win ? path.win32 : path.posix;
        const norm = s => (win ? P.normalize(s).replace(/[\\/]+$/, '').toLowerCase() : P.normalize(s).replace(/\/+$/, ''));
        const cwd = norm(ctx.cwd);
        for (const words of pathSegments(cmd)) {
            for (const t of deleteTargets(words)) {
                const abs = norm(resolveTarget(t, ctx.cwd, ctx.home ?? ''));
                if (abs && (cwd === abs || cwd.startsWith(abs + (win ? '\\' : '/'))))
                    return cwd === abs ? '删除整个项目目录' : '删除项目目录的上级目录';
            }
        }
    }
    return undefined;
}
/** 1.8.1：即便用户在跳过权限模式下关了「危险命令仍要确认」且本轮触发外部文本污染，只有毁机/删库/删整个项目/管道直接执行脚本这类灾难性命令才重弹确认；常规 git reset/clean 等不再反复打断 */
export function catastrophicDangerReason(cmd, ctx = {}) {
    const why = dangerReason(cmd, ctx);
    return why && CATASTROPHIC_REASONS.has(why) ? why : undefined;
}
/**
 * 规则里的 * 通配（只有 * 一种，其余字符照字面）。0.99.45（参考 Claude Code 2.1.332）：以前拼成 ^a.*b.*c$ 交给正则，
 * 好几个 * 的规则对一条很长、又不匹配的命令会指数级回溯 —— 实测 “Bash(git * * * * --force)” 比 2KB 的命令要 29 秒，
 * 整个主进程卡住。改成逐段 indexOf：中间的段取最左匹配就是对的（只有 * 时贪心不会错过解），时间是线性的。
 */
export function wildcard(pattern, s) {
    s = String(s ?? '');
    const parts = String(pattern).split('*');
    if (parts.length === 1)
        return pattern === s;
    const first = parts[0];
    const last = parts[parts.length - 1];
    if (s.length < first.length + last.length || !s.startsWith(first) || !s.endsWith(last))
        return false;
    let pos = first.length;
    const end = s.length - last.length;
    for (let i = 1; i < parts.length - 1; i++) {
        const p = parts[i];
        if (!p)
            continue;
        const at = s.indexOf(p, pos);
        if (at < 0 || at + p.length > end)
            return false;
        pos = at + p.length;
    }
    return true;
}
/** 规则匹配："Tool" 或 "Tool(参数通配)"；兼容 Claude Code 的 "Bash(npm test:*)" */
export function ruleMatches(rule, tool, arg) {
    const m = rule.trim().match(/^([^(]+?)(?:\((.*)\))?$/s);
    if (!m)
        return false;
    if (!wildcard(m[1].trim(), tool))
        return false;
    if (m[2] == null)
        return true;
    return wildcard(m[2].trim().replace(/:\*$/, '*'), arg);
}
// ───────── 0.99.6：shell 命令的规则按"段"匹配（参考 Claude Code 2.1.323） ─────────
// 以前规则拿通配符去比整条命令：允许 "Bash(npm test*)" 也放行了 "npm test && rm -rf src"；
// 禁止 "Bash(rm *)" 却拦不住 "sudo rm -rf x" / "cd a && rm -rf b"。现在先把命令拆成几段、剥掉包装命令再比。
/** 只是"包一层"的命令：真正执行的是后面那个 */
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'nohup', 'time', 'command', 'builtin', 'exec', 'nice', 'ionice', 'timeout', 'stdbuf', 'xargs']);
/** 把后面的字符串当脚本执行的 shell：bash -c "…"、cmd /c …、powershell -Command "…" */
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'cmd', 'powershell', 'pwsh']);
/** 剥掉开头的 VAR=值 和包装命令（连同它们自己的参数），返回真正执行的那几个词 */
export function unwrapCommand(words, { keepPrivileged = false } = {}) {
    let w = [...words];
    for (let guard = 0; guard < 8 && w.length; guard++) {
        while (w.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))
            w.shift();
        const c = (w[0] ?? '').toLowerCase().replace(/\.exe$/, '');
        // 允许规则不剥提权包装：允许 "npm test" 不等于允许 "sudo npm test"
        if (!WRAPPERS.has(c) || (keepPrivileged && (c === 'sudo' || c === 'doas')))
            break;
        w.shift();
        const takesValue = {
            sudo: /^-(u|g|h|p|C|r|t|U|D)$/, doas: /^-(u|C)$/, env: /^-(u|C|S)$/, nice: /^-n$/, ionice: /^-(c|n|p|P|u)$/,
            timeout: /^-(s|k)$/, xargs: /^-(n|L|P|I|d|E|s|a)$/, stdbuf: /^-(i|o|e)$/,
        }[c];
        while (w.length && (w[0].startsWith('-') || (c === 'env' && /^[A-Za-z_]\w*=/.test(w[0])))) {
            const f = w.shift();
            if (takesValue?.test(f))
                w.shift();
        }
        if (c === 'timeout' && /^\d+(\.\d+)?[smhd]?$/.test(w[0] ?? ''))
            w.shift();
    }
    return w;
}
/**
 * 一条 shell 命令真正执行的各段（剥过包装、展开过 bash -c / cmd /c / powershell -Command 里的脚本），每段是"命令 参数…"。
 * 有命令替换（$( ) / 反引号）、写文件的重定向、编码过的 PowerShell 命令这类看不透的，返回 null。
 */
export function commandSegments(cmd, depth = 0, opts = {}) {
    const segs = splitCommand(String(cmd ?? '').replace(BENIGN_REDIRECT, ' '));
    if (!segs)
        return null;
    const out = [];
    for (const words of segs) {
        const w = unwrapCommand(words, opts);
        if (!w.length)
            continue;
        const c = w[0].toLowerCase().replace(/\.exe$/, '');
        const fi = SHELLS.has(c) ? w.findIndex((x, i) => i > 0 && /^(-c|-command|\/c|\/k|-encodedcommand|-e|-ec)$/i.test(x)) : -1;
        if (fi > 0) {
            if (/^-(encodedcommand|e|ec)$/i.test(w[fi]) || depth >= 3)
                return null;
            const inner = commandSegments(w.slice(fi + 1).join(' '), depth + 1, opts);
            if (!inner)
                return null;
            out.push(...inner);
            continue;
        }
        out.push(w.join(' '));
    }
    return out;
}
/** 看不透的命令也要能被禁止规则拦：粗暴按分隔符和括号切开，每块剥掉包装再比 */
function looseSegments(cmd) {
    return String(cmd ?? '').split(/&&|\|\||[;|\n&`()]|\$\(/).map(s => s.trim()).filter(Boolean)
        .map(s => unwrapCommand(s.split(/\s+/).map(x => x.replace(/^['"]|['"]$/g, ''))).join(' ')).filter(Boolean);
}
const names = tools => (Array.isArray(tools) ? tools : [tools]).filter(Boolean);
/** 禁止规则：整条命令或其中任何一段命中就算 */
export function shellRuleDenies(rules, tools, cmd) {
    const parts = [String(cmd ?? ''), ...(commandSegments(cmd) ?? looseSegments(cmd)), ...pathSegments(cmd).map(w => w.join(' '))];
    return rules.some(r => names(tools).some(t => parts.some(p => ruleMatches(r, t, p))));
}
/**
 * 允许规则：每一段都要被某条允许规则覆盖（或者本身就是已知的只读命令，比如 "| tail -20"）才算；
 * 一条不带通配符、和整条命令完全相同的规则也算（"总是允许"复合命令时存的就是这种）。看不透的命令不靠通配规则放行。
 */
export function shellRuleAllows(rules, tools, cmd) {
    const ts = names(tools);
    if (rules.some(r => ts.some(t => ruleMatches(r, t, cmd) && !/\*|:\*\)$/.test(r) && /\(.*\)/s.test(r))))
        return true;
    if (rules.some(r => ts.some(t => ruleMatches(r, t, '') && !/\(/.test(r))))
        return true; // 裸的 "Bash"：用户明确允许了所有命令
    const segs = commandSegments(cmd, 0, { keepPrivileged: true });
    if (!segs?.length)
        return false;
    // 同样的切法但保留反斜杠：PowerShell / cmd 里的 Windows 路径（C:\Users\…）按原样比对；段数对不上就不用
    const raw = pathSegments(cmd, { keepPrivileged: true }).map(w => w.join(' '));
    const alt = raw.length === segs.length ? raw : null;
    const covered = s => rules.some(r => ts.some(t => ruleMatches(r, t, s)));
    return segs.every((s, i) => covered(s) || (alt && covered(alt[i])) || segmentReadOnly(s.split(' ')));
}
/** “总是允许”时建议的规则：命令按前两个词归类，其余工具按名字 */
export function suggestRule(tool, arg, isShell) {
    if ((tool === 'WebFetch' || tool === 'Browser' || tool === 'ChromeBrowser') && arg)
        return `${tool}(${arg})`;
    if (!isShell)
        return tool;
    const cmd = arg.trim();
    if (/[;&|><`\n]|\$\(/.test(cmd))
        return `${tool}(${cmd})`;
    const w = cmd.split(/\s+/);
    const prefix = w.length > 1 && !w[1].startsWith('-') ? `${w[0]} ${w[1]}` : w[0];
    return `${tool}(${prefix}*)`;
}
