// Glob / Grep —— 有 ripgrep 用 ripgrep（快、认 .gitignore）；本机没有就用纯 JS，远程服务器没有就用 find / grep。
import fs from 'node:fs';
import path from 'node:path';
import { decodeMixed, decodeOutput, shq } from '../shell.js';
import { IGNORE_DIRS, globMatcher, isBinary, rgIgnoreArgs, walk } from './fsutil.js';
import { wslFriendly } from '../wsl-paths.js';
import { looksUtf16le } from './files.js';
const MAX_GLOB = 200;
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });
// ripgrep / grep 输出匹配行时给的是文件里的原始字节：GBK 文件的那一行是 GBK。以前按 UTF-8 解，英文关键词搜到 GBK 文件时
// 同一行里的中文就成了 ����。改用 decodeOutput（逐行判 UTF-8 / GBK）。
const lines = (b) => (typeof b === 'string' ? b : decodeOutput(b)).split('\n').map(l => l.replace(/\r$/, '')).filter(Boolean);
/**
 * 0.99.50：按修改时间从新到旧排（本机）。以前交给 rg --sortr modified —— 排序会让 ripgrep 关掉并行、逐个 stat 所有文件：
 * 用户目录实测 64.6 秒（不排序 4.5 秒）。现在并行列出后只对要的文件并发 stat，有时间预算；超时没 stat 到的排在后面、按原顺序。
 */
/**
 * ripgrep 退出码 2、stderr 里只有读文件 / 目录的错误（“Access is denied. (os error 5)” 之类）：结果照样算数，只是跳过了几处。
 * 一个都没匹配时 stdout 是空的，以前被当成整个失败（Glob 改用 JS 慢慢遍历；Grep 把“拒绝访问”当错误报给模型）。
 */
export function rgIoErrorsOnly(r) {
    const errLines = String(r?.stderr ?? '').split(/\r?\n/).filter(Boolean);
    return errLines.length > 0 && errLines.every(l => /\(os error \d+\)|IO error|Access is denied|Permission denied|拒绝访问|being used by another process/i.test(l));
}
/**
 * 2.10.2（参考 Claude Code 2.1.340“被杀掉的 grep 报成 No matches found”）：搜索途中点了停止——Windows 上 ripgrep 被
 * taskkill /F 结束时退出码正好是 1，和“一个都没匹配”一模一样；而停止后工具还有 1.5 秒收尾时间，返回值会被保留。
 * 以前这次搜索就记成“No matches found / No files found”，下一轮模型当真以为没有。现在明说没搜完。
 */
export const SEARCH_STOPPED = 'The search was stopped before it finished, so there is no result: this is NOT a "no matches" answer. Run it again if you still need it.';
const killedBy = (what, sig) => `${what} was terminated (${sig}) before it finished, so there is no reliable result: this is NOT a "no matches" answer. Retry, or search a narrower path.`;
const LOST = 'The connection to the server dropped during the search, so the result is incomplete: this is NOT a "no matches" answer. Retry the search.';
export const SORT_STAT_MAX = 50_000;
export const SORT_BUDGET_MS = 5_000;
async function newestFirst(root, rels, signal) {
    const t = new Map();
    const todo = rels.slice(0, SORT_STAT_MAX);
    const until = Date.now() + SORT_BUDGET_MS;
    let next = 0;
    const worker = async () => {
        while (next < todo.length && Date.now() < until && !signal?.aborted) {
            const rel = todo[next++];
            try {
                t.set(rel, (await fs.promises.stat(path.join(root, rel))).mtimeMs);
            }
            catch { }
        }
    };
    await Promise.all(Array.from({ length: 32 }, worker));
    const known = rels.filter(r => t.has(r)).sort((a, b) => t.get(b) - t.get(a));
    const out = known.concat(rels.filter(r => !t.has(r)));
    // 只有时间预算 / 数量上限没让排完时才说（stat 失败的个别文件——刚被删、读不了——默默排在后面）
    if (next < todo.length || rels.length > todo.length)
        out.partialSort = known.length;
    return out;
}
/** 列出目录下所有文件（相对路径，/ 分隔）。byTime：按修改时间从新到旧；glob：让 ripgrep 先按这个模式筛（只是预筛，调用方仍要自己精确匹配） */
export async function listFiles(host, root, signal, byTime = false, { glob } = {}) {
    if (host.hasRg) {
        const args = ['--files', ...rgIgnoreArgs(root)];
        if (glob)
            args.push('-g', glob);
        // 远程服务器上逐个 stat 更慢（一次一个往返），仍交给 rg 排
        if (byTime && host.kind !== 'local')
            args.push('--sortr', 'modified');
        const r = await host.exec(host.rgBin ?? 'rg', args, { cwd: root, signal, maxBuffer: 30_000_000 });
        // 0.99.50：有的子目录读不了（Windows 用户目录里总有几个“拒绝访问”）时 ripgrep 退出码是 2，但列出来的照样是对的。
        // 以前当成整个失败，扔掉结果改用 JS 慢慢遍历（20 万个封顶、不按模式筛）—— 用户目录里 Glob 一次两分多钟
        const partial = r.code === 2 && (r.stdout.length > 0 || rgIoErrorsOnly(r));
        if (r.code === 0 || r.code === 1 || partial) {
            let files = lines(r.stdout).map(s => s.replace(/\\/g, '/'));
            // 0.99.19：文件清单超过 30 MB（几十万个文件）被截断：标出来，Glob 据此不说“没有这个文件”
            const capped = Boolean(r.overflow);
            if (capped)
                files.pop();
            if (byTime && host.kind === 'local')
                files = await newestFirst(root, files, signal);
            if (capped)
                files.capped = true;
            if (partial)
                files.unreadable = true;
            return files;
        }
    }
    if (host.kind === 'local') {
        const files = Array.from(walk(root, 200_000, signal), e => e.rel);
        if (files.length >= 200_000)
            files.capped = true;
        if (!byTime)
            return files;
        const t = new Map();
        for (const rel of files.slice(0, 5000)) {
            try {
                t.set(rel, fs.statSync(path.join(root, rel)).mtimeMs);
            }
            catch { }
        }
        const sorted = files.sort((a, b) => (t.get(b) ?? 0) - (t.get(a) ?? 0));
        sorted.capped = files.capped;
        return sorted;
    }
    const prune = [...IGNORE_DIRS].map(d => `-name ${shq(d)}`).join(' -o ');
    const r = await host.run(`find . \\( ${prune} \\) -prune -o -type f -print 2>/dev/null | head -n 200000`, { cwd: root, signal, maxBuffer: 30_000_000 });
    const remote = lines(r.stdout).map(s => s.replace(/^\.\//, ''));
    if (remote.length >= 200_000 || r.overflow)
        remote.capped = true;
    // 2.10.2：列到一半 SSH 断了——清单不完整，Glob 不能据此说“没有这个文件”
    if (r.lost)
        remote.lost = true;
    return remote;
}
const TYPE_EXT = {
    js: ['js', 'mjs', 'cjs', 'jsx'], ts: ['ts', 'tsx', 'mts', 'cts'], py: ['py', 'pyi'], go: ['go'], rust: ['rs'],
    java: ['java'], c: ['c', 'h'], cpp: ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'h'], cs: ['cs'], rb: ['rb'], php: ['php'],
    md: ['md', 'markdown'], json: ['json'], yaml: ['yml', 'yaml'], html: ['html', 'htm'], css: ['css', 'scss', 'less'],
    sh: ['sh', 'bash'], vue: ['vue'], kotlin: ['kt', 'kts'], swift: ['swift'], sql: ['sql'],
};
/** glob 里没配对的 [ ] / { }（反斜杠转义的不算；[ 后紧跟的 ] 算字面量） */
export function globPatternProblem(p) {
    let sq = 0, br = 0;
    for (let i = 0; i < p.length; i++) {
        const ch = p[i];
        if (ch === '\\') { i++; continue; }
        if (sq) {
            if (ch === ']' && !(p[i - 1] === '[' || (p[i - 1] === '!' && p[i - 2] === '[')))
                sq = 0;
            continue;
        }
        if (ch === '[')
            sq = 1;
        else if (ch === '{')
            br++;
        else if (ch === '}') {
            if (!br)
                return 'unmatched "}"';
            br--;
        }
    }
    if (sq)
        return 'unclosed "["';
    if (br)
        return 'unclosed "{"';
    return '';
}
export function makeSearchTools(host) {
    const target = (i, cwd) => host.resolve(cwd, i.path ?? '.');
    const GlobTool = {
        name: 'Glob',
        description: `Find files by glob pattern, e.g. "**/*.ts", "src/**/*.{js,jsx}", "*.md".
- A pattern without "/" matches file names at any depth; with "/" it matches the path relative to the search directory.
- Respects .gitignore. Returns up to ${MAX_GLOB} paths, most recently modified first.
- Use this instead of find/ls for locating files.`,
        schema: {
            type: 'object',
            properties: {
                pattern: { type: 'string', description: 'Glob pattern' },
                path: { type: 'string', description: 'Directory to search in (default: working directory)' },
            },
            required: ['pattern'],
        },
        readOnly: true,
        label: i => i.pattern + (i.path ? ` in ${i.path}` : ''),
        paths: (i, cwd) => [target(i, cwd)],
        async run(input, ctx) {
            const root = target(input, ctx.cwd);
            const st = await host.stat(root);
            if (!st?.isDir) {
                let parentHint = '';
                if (host?.kind !== 'ssh') {
                    try {
                        const parent = path.dirname(root);
                        if (parent && parent !== root && fs.existsSync(parent) && fs.statSync(parent).isDirectory()) {
                            const sibs = fs.readdirSync(parent, { withFileTypes: true })
                                .slice(0, 15)
                                .map(e => (e.isDirectory() ? `${e.name}/` : e.name));
                            if (sibs.length)
                                parentHint = ` (parent directory ${parent} contains: ${sibs.join(', ')})`;
                        }
                    }
                    catch { }
                }
                throw new Error(`Directory does not exist: ${root}${parentHint}`);
            }
            // 0.99.6（参考 OpenCode 2.3.1）：括号没配对的 pattern 以前静默返回"没找到"，模型会以为文件不存在
            const bad = globPatternProblem(String(input.pattern ?? ''));
            if (bad)
                throw new Error(`Invalid "pattern" parameter: ${bad}. Fix the glob (escape a literal bracket as [[] or drop it) and retry — this is not a "no files found" result.`);
            const match = globMatcher(String(input.pattern));
            // 0.99.50：让 ripgrep 先按模式筛（用户目录这种几十万个文件的地方，全列出来会超过 30MB 被截断），再用自己的规则精确匹配；
            // 预筛一个都没有时再全列一遍核对（两边的通配写法有细微差别时，别误报“没有这个文件”）
            const pre = String(input.pattern).replace(/^\.\//, '');
            const canPrefilter = host.hasRg && pre && !pre.startsWith('!');
            // 只有 * ? 和普通字符、不带 / 的模式（*.json、config.*），ripgrep 和这里的规则完全一致，没找到不用再全列核对
            const simple = /^[^/\\[\]{}!]+$/.test(pre);
            let listed = await listFiles(host, root, ctx.signal, true, canPrefilter ? { glob: pre } : {});
            let hits = listed.filter(match);
            if (canPrefilter && !simple && !hits.length && !ctx.signal?.aborted) {
                listed = await listFiles(host, root, ctx.signal, false); // 只是核对，多半还是空的 —— 不按时间排（排几十万个文件要 stat）
                hits = listed.filter(match);
            }
            // 2.10.2：列文件途中被停下 / 连接断了——清单是残缺的，不能说“No files found”
            if (ctx.signal?.aborted)
                throw new Error(SEARCH_STOPPED);
            if (listed.lost)
                throw new Error(LOST);
            // 2.6.26：WSL 共享里的结果写成 Linux 路径（/tmp/…），模型拿去给 wsl 命令或文件工具都能用
            const shown = hits.slice(0, MAX_GLOB).map(rel => wslFriendly(host.display(ctx.cwd, host.path.join(root, rel))));
            // 0.99.19：文件清单本身被截断（几十万个文件）时，没匹配到不代表不存在
            const capped = listed.capped ? '\n(INCOMPLETE: this folder has more files than the listing limit (about 200,000), so files past that point were not checked. Glob a narrower path, or use Bash find on a specific directory.)' : '';
            const skipped = listed.unreadable ? '\n(Some folders could not be read (for example, access denied) and were skipped.)' : '';
            if (!shown.length)
                return { content: `No files found${skipped}${capped}`, display: listed.capped ? '0 个文件 · 清单不完整' : '0 个文件' };
            const more = hits.length > MAX_GLOB ? `\n(${hits.length - MAX_GLOB} more files not shown; narrow the pattern)` : '';
            const order = listed.partialSort !== undefined ? `\n(Only the first ${listed.partialSort} files could be ordered by modification time within the time limit; the rest follow in listing order.)` : '';
            return { content: shown.join('\n') + more + order + skipped + capped, display: `${hits.length} 个文件${listed.capped ? ' · 清单不完整' : ''}` };
        },
    };
    const GrepTool = {
        name: 'Grep',
        description: `Search file contents with a regular expression (ripgrep syntax).
- output_mode: "files_with_matches" (default, just paths), "content" (matching lines with line numbers), "count".
- Filter files with glob (e.g. "*.ts") or type (e.g. "py", "js", "rust").
- -i for case-insensitive, -C/-A/-B for context lines in content mode, multiline for patterns spanning lines.
- Escape regex special characters for literal search (e.g. "interface\\{\\}").
- Use this instead of running grep/rg through the shell.`,
        schema: {
            type: 'object',
            properties: {
                pattern: { type: 'string', description: 'Regular expression to search for' },
                path: { type: 'string', description: 'File or directory to search (default: working directory)' },
                glob: { type: 'string', description: 'Only search files matching this glob' },
                type: { type: 'string', description: 'File type, e.g. js, ts, py, go, rust' },
                output_mode: { type: 'string', enum: ['files_with_matches', 'content', 'count'] },
                '-i': { type: 'boolean', description: 'Case insensitive' },
                '-C': { type: 'integer', description: 'Context lines before and after (content mode)' },
                '-A': { type: 'integer', description: 'Context lines after (content mode)' },
                '-B': { type: 'integer', description: 'Context lines before (content mode)' },
                multiline: { type: 'boolean', description: 'Allow . and patterns to span lines' },
                head_limit: { type: 'integer', description: 'Max lines/entries to return (default 250)' },
            },
            required: ['pattern'],
        },
        readOnly: true,
        label: i => `"${i.pattern}"` + (i.glob ? ` ${i.glob}` : '') + (i.path ? ` in ${i.path}` : ''),
        paths: (i, cwd) => [target(i, cwd)],
        async run(input, ctx) {
            const mode = input.output_mode ?? 'files_with_matches';
            const limit = Math.max(1, Number(input.head_limit) || 250);
            // 0.99.47（参考 Claude Code 2.1.331）：关键词里有换行却没开 multiline —— 以前本机没有 rg 时逐行比、永远“没找到”，
            // 远程 grep -E 把每一行当成一个关键词（结果是“或”），rg 报错叫人加 --multiline（Grep 没这个参数）。
            // 现在自动按跨行搜（不带 dotall，. 还是不跨行），结果里说一声。
            const autoMultiline = !input.multiline && SPANS_LINES.test(String(input.pattern ?? ''));
            if (autoMultiline)
                input = { ...input, multiline: 'auto' };
            const tgt = target(input, ctx.cwd);
            const st = await host.stat(tgt);
            if (!st)
                throw new Error(`Path does not exist: ${tgt}`);
            const shown = host.display(ctx.cwd, tgt);
            // 2.6.28：搜单个没有 BOM 的 UTF-16LE 文件（部分 Windows 日志）——ripgrep 认不出、当二进制跳过，以前永远「没找到」
            let utf16 = false;
            if (host.kind === 'local' && st.isFile && host.hasRg) {
                try {
                    const fd = fs.openSync(tgt, 'r');
                    const head = Buffer.alloc(Math.min(st.size, 8192));
                    fs.readSync(fd, head, 0, head.length, 0);
                    fs.closeSync(fd);
                    utf16 = !(head[0] === 0xff && head[1] === 0xfe) && looksUtf16le(head);
                }
                catch { }
                if (utf16)
                    input = { ...input, __encoding: 'utf-16le' };
            }
            const out = host.hasRg
                ? await grepRg(host, input, mode, shown, ctx.cwd, ctx.signal)
                : host.kind === 'local'
                    ? grepJs(host, input, mode, tgt, ctx.cwd, ctx.signal)
                    : await grepPosix(host, input, mode, shown, ctx.cwd, ctx.signal);
            // 2.10.2：搜索途中点了停止——结果是残缺的（多半是空的），不能报成“No matches found”
            if (ctx.signal?.aborted)
                throw new Error(SEARCH_STOPPED);
            const note = encodingNote(out, input, host) + (autoMultiline ? '\n(The pattern contains a line break, so it was searched in multiline mode.)' : '')
                + (out.unreadable ? '\n(Some files or folders could not be read (for example, access denied) and were skipped.)' : '');
            // 0.99.19：搜索输出太大被截断了——别让模型把残缺结果当成全部（“没找到”尤其危险）
            const cut = out.incomplete ? '\n(INCOMPLETE: the search output exceeded 20 MB and was cut off, so matches beyond that point are missing. Narrow it with path / glob / type, or use output_mode "files_with_matches" or "count".)' : '';
            if (!out.length)
                return { content: `No matches found${cut || note}`, display: out.incomplete ? '输出过大被截断' : '无匹配' };
            const more = out.length > limit ? `\n(${out.length - limit} more not shown; refine the search or raise head_limit)` : '';
            const unit = mode === 'content' ? '行' : '个文件';
            return { content: out.slice(0, limit).join('\n') + more + note + cut, display: `${out.length} ${unit}${out.incomplete ? ' · 不完整' : ''}` };
        },
    };
    return [GlobTool, GrepTool];
}
async function grepRg(host, input, mode, shown, cwd, signal) {
    const args = [...rgIgnoreArgs(shown), '--max-columns', '500', '--max-columns-preview', '--no-heading', '--color', 'never'];
    if (mode === 'files_with_matches')
        args.push('-l');
    else if (mode === 'count')
        args.push('-c');
    else {
        args.push('-n', '--with-filename');
        for (const k of ['-C', '-A', '-B'])
            if (input[k] != null)
                args.push(k, String(input[k]));
    }
    if (input['-i'])
        args.push('-i');
    if (input.multiline)
        args.push('-U', ...(input.multiline === 'auto' ? [] : ['--multiline-dotall']));
    if (input.glob)
        args.push('-g', String(input.glob));
    if (input.type)
        args.push('-t', String(input.type));
    if (input.__encoding)
        args.push('--encoding', input.__encoding);
    const exec = extra => host.exec(host.rgBin ?? 'rg', [...args, ...extra, '-e', String(input.pattern), shown], { cwd, signal, maxBuffer: 20_000_000 });
    // 2.6.26：WSL 共享前缀（//wsl.localhost/<发行版>/）写回 Linux 路径——只动行首的文件路径，不碰匹配到的内容
    const norm = l => l.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/\/wsl(?:\.localhost|\$)\/[^/]+\//i, '/');
    const r = await exec([]);
    // 2.10.2：ripgrep 被信号杀掉（内存不够被系统结束、kill -9）：退出码是空的，以前当成正常结束、没匹配就报“No matches found”
    if (r.signal)
        throw new Error(killedBy('ripgrep', r.signal));
    // 0.99.50：只是有几处读不了（拒绝访问）时照样算数，以前没匹配时把“拒绝访问”当错误报给模型
    const ioOnly = r.code === 2 && rgIoErrorsOnly(r);
    if (r.code === 2 && !r.stdout.length && !ioOnly)
        throw new Error(r.stderr.toString().trim() || 'ripgrep failed');
    const out = lines(r.stdout).map(norm);
    if (r.code === 2 && (ioOnly || r.stdout.length))
        out.unreadable = true;
    // 0.99.19：输出超过 20 MB 被截断时，最后一行可能只有半行；标记出来，结尾明说“结果不完整”
    if (r.overflow) {
        out.pop();
        out.incomplete = true;
    }
    // 关键词含中文等非 ASCII 字符时，GBK 文件里同一个词的字节完全不同，按 UTF-8 搜不到（0.79 实测：搜“密码”，GBK 文件静默漏掉）。
    // 再让 ripgrep 按 GB18030 解码补搜一遍（它输出的已是 UTF-8），与第一遍合并。纯 ASCII 关键词在两种编码里字节相同，不多跑。
    // 两遍天然互不重叠：UTF-8 文本按 GB18030 解出来是另一串字，不会冒出假匹配（实测）。
    if (!input.__encoding && NON_ASCII.test(String(input.pattern))) {
        const g = await exec(['--encoding', 'gb18030']).catch(() => null);
        // 0.99.50：有读不了的子目录时退出码也是 2 —— 以前整遍丢掉，GBK 文件里的中文在用户目录这类地方照样静默漏掉
        if (g && (g.code !== 2 || g.stdout.length > 0 || rgIoErrorsOnly(g)))
            mergeGbk(out, lines(g.stdout).map(norm), mode);
        if (g?.overflow)
            out.incomplete = true;
    }
    return out;
}
const NON_ASCII = /[^\x00-\x7f]/;
/** 把按 GB18030 补搜的结果并进第一遍；在结果数组上记下 gbkFiles（文件 / 计数模式）或 gbkLines（内容模式），供结尾提示用 */
function mergeGbk(out, extra, mode) {
    if (!extra.length)
        return;
    const gbk = [];
    if (mode === 'files_with_matches') {
        const seen = new Set(out);
        for (const f of extra)
            if (!seen.has(f)) { out.push(f); gbk.push(f); }
    }
    else if (mode === 'count') {
        const at = new Map(out.map((l, i) => [l.replace(/:\d+$/, ''), i]));
        for (const l of extra) {
            const m = /^(.*):(\d+)$/.exec(l);
            if (!m)
                continue;
            const i = at.get(m[1]);
            if (i === undefined) out.push(l);
            else out[i] = `${m[1]}:${Number(/:(\d+)$/.exec(out[i])[1]) + Number(m[2])}`; // 混编文件：两种编码的行各自计数后相加
            gbk.push(m[1]);
        }
    }
    else {
        const seen = new Set(out);
        let added = 0;
        for (const l of extra)
            if (!seen.has(l)) { out.push(l); added++; }
        if (added)
            out.gbkLines = added;
    }
    if (gbk.length)
        out.gbkFiles = gbk;
}
/** 结果结尾的编码说明：哪些匹配来自 GBK 文件；远程服务器上的中文搜索只按 UTF-8，GBK 文件可能漏掉 */
function encodingNote(out, input, host) {
    if (out.gbkFiles?.length)
        return `\n(${out.gbkFiles.length} of these file(s) are GBK-encoded and were searched as GBK: ${out.gbkFiles.slice(0, 5).join(', ')}${out.gbkFiles.length > 5 ? ', …' : ''}. Read shows them correctly; they cannot be edited directly.)`;
    if (out.gbkLines)
        return `\n(${out.gbkLines} of these line(s) come from GBK-encoded files and were converted to UTF-8 for display. Read shows those files correctly; they cannot be edited directly.)`;
    if (!host.hasRg && host.kind !== 'local' && NON_ASCII.test(String(input.pattern)))
        return '\n(Server-side search matched UTF-8 bytes only: GBK-encoded files containing this text are not found. On the server, convert first, e.g. iconv -f GB18030 -t UTF-8 FILE | grep -n PATTERN.)';
    return '';
}
/** 关键词里有换行：真的换行符，或正则里的 \n / \r（前面不是又一个反斜杠） */
const SPANS_LINES = /[\r\n]|(?<!\\)\\[nr]/;
/** 远程服务器没有 rg：用 grep -rE（不支持 multiline） */
async function grepPosix(host, input, mode, shown, cwd, signal) {
    // grep -E 不能跨行：换行会被当成“几个关键词任选其一”，静默给出错的结果 —— 明说
    if (input.multiline)
        throw new Error('Multiline search needs ripgrep (rg), which is not installed on this host. Search for one line of the pattern instead, or install ripgrep.');
    const args = ['grep', '-rIE', '--color=never'];
    for (const d of IGNORE_DIRS)
        args.push(`--exclude-dir=${d}`);
    if (mode === 'files_with_matches')
        args.push('-l');
    else if (mode === 'count')
        args.push('-c');
    else {
        args.push('-n', '-H');
        for (const k of ['-C', '-A', '-B'])
            if (input[k] != null)
                args.push(`${k}${Number(input[k])}`);
    }
    if (input['-i'])
        args.push('-i');
    if (input.glob)
        args.push(`--include=${String(input.glob).replace(/^\*\*\//, '')}`);
    for (const e of input.type ? TYPE_EXT[String(input.type)] ?? [] : [])
        args.push(`--include=*.${e}`);
    args.push('-e', String(input.pattern), shown);
    const r = await host.run(args.map(shq).join(' ') + ' 2>/dev/null | head -n 20000', { cwd, signal, maxBuffer: 20_000_000 });
    // 2.10.2：搜到一半 SSH 断了 / 远程 grep 被信号杀掉——不完整，不能报成“没匹配”
    if (r.lost)
        throw new Error(LOST);
    if (r.signal)
        throw new Error(killedBy('grep', r.signal));
    let out = lines(r.stdout).map(l => l.replace(/^\.\//, ''));
    if (mode === 'count')
        out = out.filter(l => !/:0$/.test(l));
    return out;
}
function grepJs(host, input, mode, target, cwd, signal) {
    const flags = (input['-i'] ? 'i' : '') + (input.multiline === true ? 'gs' : 'g') + 'm';
    let re;
    try {
        re = new RegExp(String(input.pattern), flags);
    }
    catch (e) {
        throw new Error(`Invalid regex: ${e.message}`);
    }
    const globOk = input.glob ? globMatcher(String(input.glob)) : () => true;
    const exts = input.type ? TYPE_EXT[String(input.type)] : undefined;
    const typeOk = (rel) => !exts || exts.includes(rel.slice(rel.lastIndexOf('.') + 1).toLowerCase());
    const before = Number(input['-B'] ?? input['-C'] ?? 0);
    const after = Number(input['-A'] ?? input['-C'] ?? 0);
    const st = fs.statSync(target);
    const files = st.isFile() ? [{ rel: '', abs: target }] : walk(target, 200_000, signal);
    const out = [];
    for (const f of files) {
        if (f.rel && (!globOk(f.rel) || !typeOk(f.rel)))
            continue;
        let buf;
        try {
            if (fs.statSync(f.abs).size > 5 * 1024 * 1024)
                continue;
            buf = fs.readFileSync(f.abs);
        }
        catch {
            continue;
        }
        if (isBinary(buf))
            continue;
        // 与 Read 一致：合法 UTF-8 直接用，否则逐行判 UTF-8 / GBK（以前一律按 UTF-8，GBK 文件里的中文永远搜不到）
        let text, gbkFile = false;
        try { text = UTF8_STRICT.decode(buf); }
        catch { const m = decodeMixed(buf); text = m.text; gbkFile = m.gbk > 0; }
        const name = host.display(cwd, f.abs);
        const before0 = out.length;
        re.lastIndex = 0;
        if (mode !== 'content') {
            const n = (text.match(re) ?? []).length;
            if (n)
                out.push(mode === 'count' ? `${name}:${n}` : name);
        }
        else {
            const ls = text.split(/\r?\n/);
            const hit = new Set();
            if (input.multiline) {
                for (const m of text.matchAll(re)) {
                    const s = text.slice(0, m.index).split('\n').length - 1;
                    const e = s + m[0].split('\n').length - 1;
                    for (let k = s; k <= e; k++)
                        hit.add(k);
                }
            }
            else {
                const lre = new RegExp(re.source, flags.replace('g', ''));
                ls.forEach((l, i) => lre.test(l) && hit.add(i));
            }
            const show = new Set();
            for (const i of hit)
                for (let k = Math.max(0, i - before); k <= Math.min(ls.length - 1, i + after); k++)
                    show.add(k);
            for (const i of [...show].sort((a, b) => a - b)) {
                const l = ls[i].length > 500 ? ls[i].slice(0, 500) + '…' : ls[i];
                out.push(`${name}${hit.has(i) ? ':' : '-'}${i + 1}${hit.has(i) ? ':' : '-'}${l}`);
            }
        }
        if (gbkFile && out.length > before0) {
            if (mode === 'content') out.gbkLines = (out.gbkLines ?? 0) + (out.length - before0);
            else (out.gbkFiles ??= []).push(name);
        }
        if (out.length > 5000)
            break;
    }
    return out;
}
