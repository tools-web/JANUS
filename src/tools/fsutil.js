// 文件系统小工具：路径、glob、目录遍历（本机）、二进制检测、ripgrep 参数。
import fs from 'node:fs';
import path from 'node:path';
export const IGNORE_DIRS = new Set([
    '.git', '.svn', '.hg', 'node_modules', '.venv', 'venv', '__pycache__', '.mypy_cache', '.pytest_cache',
    '.ruff_cache', '.next', '.nuxt', '.turbo', '.cache', '.gradle', 'target', 'dist', 'build', 'coverage', '.idea',
]);
export const toPosix = (p) => p.split(path.sep).join('/');
export function resolvePath(cwd, p) {
    if (!p)
        return cwd;
    if (p === '~' || p.startsWith('~/') || p.startsWith('~\\'))
        p = path.join(process.env.HOME || process.env.USERPROFILE || '', p.slice(1));
    // Git Bash 风格 /c/Users/... → C:\Users\...
    if (process.platform === 'win32' && /^\/[a-zA-Z]\//.test(p))
        p = `${p[1]}:${p.slice(2)}`;
    return path.resolve(cwd, p);
}
/** 显示用：项目内显示相对路径，项目外显示绝对路径 */
export function displayPath(cwd, abs) {
    const rel = path.relative(cwd, abs);
    if (!rel)
        return '.';
    return !rel.startsWith('..') && !path.isAbsolute(rel) ? toPosix(rel) : abs;
}
export function isInside(cwd, abs) {
    const rel = path.relative(cwd, abs);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
}
/**
 * 2.6.4（参考 Claude Code 2.1.332“Read 读到没人写的命名管道会挂住”）：读了会一直挂住或永远读不完的路径。
 * - Windows 命名管道 \\.\pipe\…：stat 报成“大小 0 的普通文件”，readFile 永远不返回，还占住 libuv 的文件线程池
 *   （默认 4 个）—— 读几次主进程里所有文件读写都会卡死（实测进程连 exit 都退不出）。只能按路径认
 * - stat 说既不是普通文件也不是目录的：FIFO、字符 / 块设备、socket（远程 /dev/urandom 会无限读到内存耗尽）
 * 原始卷 \\.\C:、\\.\PhysicalDrive0 在 Windows 上 stat 直接报错，按“不存在”处理，不会走到这里
 */
export function unreadableSpecial(abs, st) {
    if (/^[\\/]{2}[.?][\\/]pipe[\\/]/i.test(String(abs)))
        return 'a Windows named pipe';
    if (st && !st.isFile && !st.isDir)
        return 'not a regular file (a FIFO / named pipe, device or socket)';
    return undefined;
}
export const specialFileMessage = (abs, what) => `${abs} is ${what}: reading it can block forever or never end, so the file tools will not open it. If you really need a sample, use the shell with a timeout and a byte limit, e.g. \`timeout 5 head -c 4096 '${abs}' | xxd | head\`.`;
export function isBinary(buf) {
    const n = Math.min(buf.length, 8000);
    for (let i = 0; i < n; i++)
        if (buf[i] === 0)
            return true;
    return false;
}
const IMAGE_TYPES = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
};
export const imageType = (p) => IMAGE_TYPES[path.extname(p).toLowerCase()];

/**
 * 2.6.59：按文件头魔数嗅探无后缀或错后缀图片（如 CTF 雕复文件 `flag1`、`jpg`、`png`、`attachment`）。
 * 仅接受具备严格文件头签名的 PNG / JPEG / GIF / WEBP / BMP，避免误把普通二进制当图像上传。
 */
export function sniffImageType(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12)
        return undefined;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
        && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a)
        return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
        return 'image/jpeg';
    const head6 = buf.subarray(0, 6).toString('ascii');
    if (head6 === 'GIF87a' || head6 === 'GIF89a')
        return 'image/gif';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP')
        return 'image/webp';
    if (buf[0] === 0x42 && buf[1] === 0x4d && buf.length >= 54) {
        const dibSize = buf.readUInt32LE(14);
        if ([12, 40, 52, 56, 108, 124].includes(dibSize))
            return 'image/bmp';
    }
    return undefined;
}

/**
 * 2.6.55 / 2.6.59：本机专项取证/逆向工具（BinaryTriage / Pcap / Disk / Memory / StegoMedia / OcrRead）路径自动定位与邻域提示。
 * 1) 传入裸文件名且 cwd 顶层不存在时，在工作目录 3 层子目录内检索同名文件：唯一命中透明采用，多处命中返回候选清单；
 * 2) 传入含目录的绝对/相对路径但目标不存在、且其父目录真实存在时，先在父目录 2 层子目录内检索同名文件（如解压在 attachment/ 子目录），
 *    仍未命中则返回父目录内现有文件清单 `siblings`，避免模型盲猜文件名多耗一轮 ls。
 */
export function resolveWorkspaceFile(cwd, rawInputPath, { maxDepth = 3, maxDirs = 300 } = {}) {
    const trimmed = String(rawInputPath ?? '').trim();
    const direct = resolvePath(cwd, trimmed);
    if (!trimmed || fs.existsSync(direct)) {
        return { path: direct, resolvedFromBare: false, relPath: '', candidates: [], siblings: [] };
    }
    const matches = [];
    const targetLower = path.basename(direct).toLowerCase();
    let visited = 0;
    function walkName(dir, depth, limitDepth) {
        if (depth > limitDepth || visited >= maxDirs || matches.length > 6)
            return;
        visited++;
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        const subdirs = [];
        for (const e of entries) {
            if (e.isFile() && e.name.toLowerCase() === targetLower) {
                matches.push(path.join(dir, e.name));
                if (matches.length > 6)
                    return;
            }
            else if (e.isDirectory() && !IGNORE_DIRS.has(e.name)) {
                subdirs.push(path.join(dir, e.name));
            }
        }
        for (const sub of subdirs) {
            walkName(sub, depth + 1, limitDepth);
            if (matches.length > 6)
                return;
        }
    }
    if (/[\\/:]/.test(trimmed)) {
        const parentDir = path.dirname(direct);
        let siblings = [];
        try {
            if (fs.existsSync(parentDir) && fs.statSync(parentDir).isDirectory()) {
                walkName(parentDir, 0, 2);
                if (matches.length === 1) {
                    return {
                        path: matches[0],
                        resolvedFromBare: true,
                        relPath: displayPath(cwd, matches[0]),
                        candidates: [displayPath(cwd, matches[0])],
                        siblings: [],
                    };
                }
                siblings = fs.readdirSync(parentDir, { withFileTypes: true })
                    .filter(e => !IGNORE_DIRS.has(e.name))
                    .slice(0, 12)
                    .map(e => (e.isDirectory() ? `${e.name}/` : e.name));
            }
        }
        catch { }
        return {
            path: direct,
            resolvedFromBare: false,
            relPath: '',
            candidates: matches.map(m => displayPath(cwd, m)),
            siblings,
        };
    }
    walkName(cwd, 0, maxDepth);
    if (matches.length === 1) {
        return {
            path: matches[0],
            resolvedFromBare: true,
            relPath: displayPath(cwd, matches[0]),
            candidates: [displayPath(cwd, matches[0])],
            siblings: [],
        };
    }
    return {
        path: direct,
        resolvedFromBare: false,
        relPath: '',
        candidates: matches.map(m => displayPath(cwd, m)),
        siblings: [],
    };
}
// ── glob → RegExp ──
function globSource(g) {
    let re = '';
    for (let i = 0; i < g.length;) {
        const c = g[i];
        if (c === '*') {
            if (g[i + 1] === '*') {
                if (g[i + 2] === '/') {
                    re += '(?:.*/)?';
                    i += 3;
                }
                else {
                    re += '.*';
                    i += 2;
                }
            }
            else {
                re += '[^/]*';
                i++;
            }
        }
        else if (c === '?') {
            re += '[^/]';
            i++;
        }
        else if (c === '{') {
            const end = g.indexOf('}', i);
            if (end === -1) {
                re += '\\{';
                i++;
                continue;
            }
            re += '(?:' + g.slice(i + 1, end).split(',').map(globSource).join('|') + ')';
            i = end + 1;
        }
        else if (c === '[') {
            const end = g.indexOf(']', i + 1);
            if (end === -1) {
                re += '\\[';
                i++;
                continue;
            }
            let cls = g.slice(i + 1, end);
            if (cls.startsWith('!'))
                cls = '^' + cls.slice(1);
            re += '[' + cls.replace(/\\/g, '\\\\') + ']';
            i = end + 1;
        }
        else {
            re += c.replace(/[.+^$()|\\]/g, '\\$&');
            i++;
        }
    }
    return re;
}
/** 返回匹配函数。不含 “/” 的模式匹配任意层级的文件名（同 .gitignore / ripgrep 语义） */
export function globMatcher(pattern, flags = '') {
    let p = toPosix(pattern).replace(/^\.\//, '').replace(/\/+$/, '');
    const anchored = p.includes('/');
    p = p.replace(/^\//, '');
    const re = new RegExp('^' + globSource(p) + '$', flags);
    return anchored ? rel => re.test(rel) : rel => re.test(rel.slice(rel.lastIndexOf('/') + 1));
}
// ── .gitignore（只读根目录，覆盖常见写法） ──
function loadGitignore(root) {
    let text = '';
    try {
        text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    }
    catch {
        return [];
    }
    return text
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#') && !l.startsWith('!'))
        .map(l => ({ test: globMatcher(l), dirOnly: l.endsWith('/') }));
}
/** 遍历目录下所有文件（跳过常见大目录和 .gitignore） */
export function* walk(root, limit = 200_000, signal) {
    const ignores = loadGitignore(root);
    const stack = [''];
    let count = 0;
    while (stack.length) {
        if (signal?.aborted)
            return;
        const relDir = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(path.join(root, relDir), { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const e of entries) {
            const rel = relDir ? `${relDir}/${e.name}` : e.name;
            if (e.isDirectory()) {
                if (IGNORE_DIRS.has(e.name) || ignores.some(g => g.test(rel)))
                    continue;
                stack.push(rel);
            }
            else if (e.isFile() || e.isSymbolicLink()) {
                if (ignores.some(g => !g.dirOnly && g.test(rel)))
                    continue;
                yield { rel, abs: path.join(root, rel) };
                if (++count >= limit)
                    return;
            }
        }
    }
}
/** 与 walk() 一致的忽略规则：.gitignore（不要求是 git 仓库）+ 常见大目录。目标本身在忽略目录里时不排除 */
export function rgIgnoreArgs(target = '') {
    const args = ['--hidden', '--no-require-git', '-g', '!.git/'];
    const inIgnored = toPosix(target).split('/').some(p => IGNORE_DIRS.has(p));
    if (!inIgnored)
        for (const d of IGNORE_DIRS)
            if (d !== '.git')
                args.push('-g', `!${d}/`);
    return args;
}
/** 截断超长文本：保留头尾 */
export function truncateMiddle(s, max) {
    if (s.length <= max)
        return s;
    let head = Math.floor(max * 0.6);
    let tail = max - head;
    // 2.6.34（对照 T3 Code 0.1.13「不再切出半个 emoji」）：切点不落在代理对中间——否则留下孤立代理项，发给模型会 400
    const hi = c => c >= 0xd800 && c <= 0xdbff, lo = c => c >= 0xdc00 && c <= 0xdfff;
    if (head > 0 && hi(s.charCodeAt(head - 1))) head--;
    if (tail > 0 && lo(s.charCodeAt(s.length - tail))) tail--;
    return `${s.slice(0, head)}\n\n… [中间省略 ${s.length - head - tail} 个字符] …\n\n${s.slice(-tail)}`;
}
