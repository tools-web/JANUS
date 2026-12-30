// 内部实现说明
// 本机自动启用 Rust 原生加速侧车（solo-accel 多核并行解析 + 跨文件引用重要度排序 + query 聚焦），远程/无二进制时无缝回退纯 JS 实现。
import path from 'node:path';
import { listFiles } from './search.js';
import { globMatcher, isBinary } from './fsutil.js';
import { decodeText } from './files.js';
import { localHasAccel, runAccel } from '../native-accel.js';
import { localizeFaultInRepo } from '../fault-localize.js';

const CODE_EXTS = new Set([
    '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts',
    '.py', '.pyi', '.go', '.rs', '.cs', '.java', '.kt', '.kts', '.swift',
    '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh',
    '.sh', '.bash', '.zsh', '.ps1', '.psm1',
    '.vue', '.svelte', '.rb', '.php', '.lua', '.dart', '.sql', '.md',
]);
const SKIP_FILE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|.*\.min\.(?:js|css)|.*\.map)$/i;
const CTRL_KEYWORDS = new Set(['if', 'else', 'for', 'foreach', 'while', 'switch', 'catch', 'try', 'finally', 'using', 'lock', 'return', 'throw', 'new', 'delete', 'typeof', 'void', 'case', 'do', 'with', 'synchronized', 'when', 'guard']);

const trimSig = (s, max = 96) => {
    const clean = s.replace(/\s+/g, ' ').replace(/\s*\{\s*$/, '').trim();
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

/**
 * 从单个源码文件中提取关键符号与 1-based 行号（零依赖、线性扫描、按语言匹配）。
 */
export function extractOutline(text, ext, { maxSymbols = 80 } = {}) {
    const e = String(ext || '').toLowerCase();
    const lines = String(text || '').split(/\r?\n/);
    const out = [];
    const push = (line, kind, sig, indent = 0) => {
        if (out.length >= maxSymbols)
            return;
        const clean = trimSig(sig);
        if (!clean)
            return;
        out.push({ line, kind, signature: clean, indent });
    };

    if (e === '.vue' || e === '.svelte') {
        const scriptRe = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi;
        for (const m of String(text || '').matchAll(scriptRe)) {
            const prefixLines = String(text || '').slice(0, m.index).split(/\r?\n/).length - 1;
            const inner = extractOutline(m[1], '.ts', { maxSymbols: maxSymbols - out.length });
            for (const sym of inner)
                push(prefixLines + sym.line, sym.kind, sym.signature, sym.indent);
        }
        return out;
    }

    if (['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts'].includes(e)) {
        let inBlockComment = false;
        for (let i = 0; i < lines.length && out.length < maxSymbols; i++) {
            const raw = lines[i];
            const trimmed = raw.trim();
            if (!trimmed)
                continue;
            if (inBlockComment) {
                if (trimmed.includes('*/'))
                    inBlockComment = false;
                continue;
            }
            if (trimmed.startsWith('/*')) {
                if (!trimmed.includes('*/'))
                    inBlockComment = true;
                continue;
            }
            if (trimmed.startsWith('//'))
                continue;
            const indent = raw.search(/\S/);
            // Top-level or exported declarations
            if (/^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+[A-Za-z_$][\w$]*/.test(trimmed)) {
                push(i + 1, 'class', trimmed, 0);
                continue;
            }
            if (/^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:interface|type|enum)\s+[A-Za-z_$][\w$]*/.test(trimmed)) {
                push(i + 1, 'type', trimmed, 0);
                continue;
            }
            if (/^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\*?\s+[A-Za-z_$][\w$]*\s*[<(]/.test(trimmed)) {
                push(i + 1, 'function', trimmed, indent > 0 ? 1 : 0);
                continue;
            }
            if (/^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(trimmed) && indent === 0) {
                push(i + 1, 'function', trimmed.split('=>')[0] + '=> …', 0);
                continue;
            }
            if (/^export\s+(?:const|let|var)\s+[A-Z][A-Z0-9_]{2,}\s*=/.test(trimmed)) {
                push(i + 1, 'const', trimmed.split('=')[0].trim(), 0);
                continue;
            }
            // Class methods (indented 2..8 spaces or 1 tab)
            if (indent >= 2 && indent <= 8) {
                const mm = trimmed.match(/^(?:(?:public|private|protected|static|readonly|override|abstract|async|get|set)\s+)*\*?([A-Za-z_$#][\w$]*)\s*\(([^)]{0,80})\)\s*(?::[^{;]+)?\{/);
                if (mm && !CTRL_KEYWORDS.has(mm[1]))
                    push(i + 1, 'method', trimmed, 1);
            }
        }
        return out;
    }

    if (e === '.py' || e === '.pyi') {
        let pendingDec = '';
        for (let i = 0; i < lines.length && out.length < maxSymbols; i++) {
            const raw = lines[i];
            const trimmed = raw.trim();
            if (trimmed.startsWith('@')) {
                pendingDec = trimmed.slice(0, 64);
                continue;
            }
            const m = raw.match(/^([ \t]*)(class|async\s+def|def)\s+([A-Za-z_]\w*[^\r\n:]*)/);
            if (!m) {
                if (trimmed && !trimmed.startsWith('#'))
                    pendingDec = '';
                continue;
            }
            const ind = m[1].replace(/\t/g, '    ').length;
            const decPrefix = pendingDec ? `${pendingDec} ` : '';
            pendingDec = '';
            if (ind > 8)
                continue;
            push(i + 1, m[2] === 'class' ? 'class' : ind > 0 ? 'method' : 'function', `${decPrefix}${m[2]} ${m[3]}`, ind > 0 ? 1 : 0);
        }
        return out;
    }

    if (e === '.go') {
        for (let i = 0; i < lines.length && out.length < maxSymbols; i++) {
            const t = lines[i].trim();
            if (/^type\s+[A-Za-z_]\w*\s+(?:struct|interface)\b/.test(t))
                push(i + 1, 'type', t, 0);
            else if (/^func\s+(?:\([^)]+\)\s*)?[A-Za-z_]\w*\s*\(/.test(t))
                push(i + 1, 'function', t, 0);
        }
        return out;
    }

    if (e === '.rs') {
        for (let i = 0; i < lines.length && out.length < maxSymbols; i++) {
            const raw = lines[i];
            const t = raw.trim();
            const ind = raw.search(/\S/);
            if (/^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|mod)\s+[A-Za-z_]\w*/.test(t))
                push(i + 1, 'type', t, ind > 0 ? 1 : 0);
            else if (/^impl(?:<[^>]*>)?\s+/.test(t))
                push(i + 1, 'impl', t, 0);
            else if (/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+[A-Za-z_]\w*/.test(t) && ind <= 8)
                push(i + 1, 'function', t, ind > 0 ? 1 : 0);
        }
        return out;
    }

    if (['.cs', '.java', '.kt', '.kts', '.swift'].includes(e)) {
        for (let i = 0; i < lines.length && out.length < maxSymbols; i++) {
            const raw = lines[i];
            const t = raw.trim();
            if (!t || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'))
                continue;
            const ind = raw.search(/\S/);
            if (/^(?:(?:public|private|protected|internal|static|sealed|abstract|partial|final|open|data|readonly)\s+)*(?:class|struct|interface|enum|record)\s+[A-Za-z_]\w*/.test(t)) {
                push(i + 1, 'type', t, ind > 4 ? 1 : 0);
                continue;
            }
            if (ind >= 2 && ind <= 8) {
                const m = t.match(/^(?:(?:public|private|protected|internal|static|virtual|override|abstract|async|suspend|fun|func)\s+)+(?:[A-Za-z_][\w<>,.?\[\]\s]*\s+)?([A-Za-z_]\w*)\s*\([^)]*\)/);
                if (m && !CTRL_KEYWORDS.has(m[1]))
                    push(i + 1, 'method', t, 1);
            }
        }
        return out;
    }

    if (['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh'].includes(e)) {
        for (let i = 0; i < lines.length && out.length < maxSymbols; i++) {
            const raw = lines[i];
            const t = raw.trim();
            if (!t || t.startsWith('//') || t.startsWith('*') || t.startsWith('#'))
                continue;
            const ind = raw.search(/\S/);
            if (ind <= 4 && /^(?:class|struct|enum|namespace)\s+[A-Za-z_]\w*/.test(t)) {
                push(i + 1, 'type', t, 0);
                continue;
            }
            if (ind === 0) {
                const m = t.match(/^(?:(?:static|inline|extern|virtual|constexpr|const|unsigned|signed|struct)\s+)*[A-Za-z_][\w:*&<>\s]*\b([A-Za-z_~]\w*(?:::[A-Za-z_~]\w*)?)\s*\([^;]*\)\s*(?:const\s*)?\{?/);
                if (m && !CTRL_KEYWORDS.has(m[1]) && !t.endsWith(';'))
                    push(i + 1, 'function', t, 0);
            }
        }
        return out;
    }

    if (['.sh', '.bash', '.zsh', '.ps1', '.psm1'].includes(e)) {
        for (let i = 0; i < lines.length && out.length < maxSymbols; i++) {
            const t = lines[i].trim();
            if (/^function\s+[A-Za-z_][\w-]*\b/i.test(t) || /^[A-Za-z_][\w-]*\s*\(\s*\)\s*\{?/.test(t))
                push(i + 1, 'function', t, 0);
        }
        return out;
    }

    if (e === '.md') {
        let inFence = false;
        for (let i = 0; i < lines.length && out.length < maxSymbols; i++) {
            const t = lines[i].trim();
            if (t.startsWith('```')) {
                inFence = !inFence;
                continue;
            }
            if (inFence)
                continue;
            const m = t.match(/^(#{1,3})\s+(.+)$/);
            if (m)
                push(i + 1, 'heading', t, m[1].length - 1);
        }
        return out;
    }

    return out;
}

function formatOutline(rel, lineCount, symbols) {
    const head = `${rel} (${lineCount} lines)`;
    if (!symbols.length)
        return head;
    const body = symbols.map(s => `${'  '.repeat(s.indent + 1)}L${s.line}: ${s.signature}`).join('\n');
    return `${head}\n${body}`;
}

export function makeRepoMapTool(host) {
    const target = (i, cwd) => host.resolve(cwd, i.path ?? '.');
    return {
        name: 'RepoMap',
        description: `Generate a compact structural map of a directory or symbol outline of a single file (classes, exports, functions, methods, types, headings with exact 1-based line numbers).
- Use this FIRST when exploring an unfamiliar codebase or a large file before calling Read — it gives you exact line numbers so you can jump straight to Read(file_path, offset, limit) without wasting context.
- Works on a single file (returns full symbol outline) or a directory (respects .gitignore, returns reference-ranked code map bounded by max_chars, accelerated by native Rust multi-threading on local projects).
- Optional glob filters files inside a directory (e.g. "src/**/*.js", "**/*.py"); optional query prioritizes files/symbols matching those keywords.
- Optional stacktrace triggers Agentless/RepoGraph hierarchical fault localization: parses Node/Python/Go/Rust/TS/C/C# stack frames, strips node_modules/stdlib noise, and returns exact enclosing functions + numbered code windows + 1-hop local imports.`,
        schema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'File or directory path (default: working directory)' },
                glob: { type: 'string', description: 'Optional glob filter when mapping a directory, e.g. "**/*.ts"' },
                query: { type: 'string', description: 'Optional focus keywords to rank matching files and symbols first (e.g. "auth token" or "compaction")' },
                stacktrace: { type: 'string', description: 'Optional stack trace or compiler error output for instant hierarchical fault localization' },
                max_files: { type: 'integer', description: 'Max files to outline in directory mode (default 40, max 120)' },
                max_chars: { type: 'integer', description: 'Max output characters (default 8000, max 24000)' },
            },
        },
        readOnly: true,
        label: (i, cwd) => (i.stacktrace ? 'localize stacktrace' : (i.path ? host.display(cwd, target(i, cwd)) : '.') + (i.glob ? ` (${i.glob})` : '')),
        paths: (i, cwd) => [target(i, cwd)],
        async run(input, ctx) {
            const abs = target(input, ctx.cwd);
            if (typeof input.stacktrace === 'string' && input.stacktrace.trim()) {
                const st = await host.stat(abs).catch(() => null);
                const rootDir = st && st.isDir ? abs : ctx.cwd;
                const allRepoFiles = await listFiles(host, rootDir, ctx.signal, true).catch(() => []);
                const loc = await localizeFaultInRepo({
                    host,
                    cwd: rootDir,
                    stacktrace: input.stacktrace,
                    allRepoFiles,
                });
                const maxChars = Math.min(24000, Math.max(1000, Number(input.max_chars) || 8000));
                const content = loc.report.length > maxChars ? `${loc.report.slice(0, maxChars)}\n… (truncated)` : loc.report;
                return { content, display: `定位 ${loc.localized.length} 处故障帧` };
            }
            const st = await host.stat(abs);
            if (!st)
                throw new Error(`Path does not exist: ${abs}`);
            const maxChars = Math.min(24000, Math.max(1000, Number(input.max_chars) || 8000));

            // Single file outline mode
            if (!st.isDir) {
                if (st.size > 2 * 1024 * 1024)
                    throw new Error(`File too large to outline (${st.size} bytes, max 2MB). Use Grep instead.`);
                const buf = await host.readFile(abs);
                if (isBinary(buf))
                    throw new Error(`Binary file cannot be outlined: ${abs}`);
                const decoded = decodeText(buf);
                if (!decoded)
                    throw new Error(`Binary file cannot be outlined: ${abs}`);
                const lineCount = decoded.text ? decoded.text.split(/\r?\n/).length : 0;
                const symbols = extractOutline(decoded.text, path.extname(abs), { maxSymbols: 180 });
                const shown = host.display(ctx.cwd, abs);
                let content = formatOutline(shown, lineCount, symbols);
                if (!symbols.length)
                    content += '\n  (No recognized top-level symbols; use Read or Grep.)';
                if (content.length > maxChars)
                    content = `${content.slice(0, maxChars)}\n… (truncated at ${maxChars} chars)`;
                return { content, display: `${symbols.length} 个符号` };
            }

            // Directory repo map mode
            const maxFiles = Math.min(120, Math.max(1, Number(input.max_files) || 40));
            const allFiles = await listFiles(host, abs, ctx.signal, true);
            const match = input.glob ? globMatcher(String(input.glob)) : null;
            const candidates = allFiles.filter(rel => {
                if (SKIP_FILE.test(rel))
                    return false;
                if (match && !match(rel))
                    return false;
                return CODE_EXTS.has(path.extname(rel).toLowerCase());
            });
            if (!candidates.length)
                return { content: `No recognized source files found in ${host.display(ctx.cwd, abs)}${input.glob ? ` matching ${input.glob}` : ''}.`, display: '0 个源码文件' };

            // 本机会话优先走 Rust solo-accel 多核并行解析 + 跨文件引用加权排序（自动遵守 listFiles 的 .gitignore 结果）
            if (host.kind === 'local' && localHasAccel()) {
                try {
                    const args = ['repomap', '--root', abs, '--stdin-files', '--max-files', String(maxFiles), '--max-chars', String(maxChars)];
                    if (input.query)
                        args.push('--query', String(input.query));
                    const r = await runAccel(args, { stdin: candidates.join('\n'), signal: ctx.signal, timeout: 15_000 });
                    if (r?.ok && r.outlined > 0) {
                        const relBase = host.display(ctx.cwd, abs);
                        const prefix = relBase && relBase !== '.' ? `${relBase.replace(/\/$/, '')}/` : '';
                        const contentBody = prefix
                            ? r.content.replace(/^([^\s(][^\r\n]* \(\d+ lines\))$/gm, m => `${prefix}${m}`)
                            : r.content;
                        const omitted = r.total_candidates - r.outlined;
                        const foot = (r.truncated || omitted > 0)
                            ? `\n\n(${r.outlined}/${r.total_candidates} source files mapped via Rust accel in ${r.elapsed_ms}ms; narrow with path, glob or query for deeper detail.)`
                            : '';
                        return {
                            content: contentBody + foot,
                            display: `⚡ Rust · ${r.outlined} 文件 · ${r.total_symbols} 符号 (${r.elapsed_ms}ms)`,
                        };
                    }
                }
                catch {
                    // 无缝回退至纯 JS 实现，不中断任务
                }
            }

            const sections = [];
            let chars = 0;
            let outlined = 0;
            let totalSymbols = 0;
            let truncated = false;
            const perFileSymbols = candidates.length > 25 ? 16 : 28;

            for (const rel of candidates.slice(0, maxFiles)) {
                if (ctx.signal?.aborted)
                    break;
                const full = host.path.join(abs, rel);
                const fst = await host.stat(full).catch(() => null);
                if (!fst || fst.isDir || fst.size > 256 * 1024)
                    continue;
                const buf = await host.readFile(full).catch(() => null);
                if (!buf || isBinary(buf))
                    continue;
                const decoded = decodeText(buf);
                if (!decoded)
                    continue;
                const lineCount = decoded.text ? decoded.text.split(/\r?\n/).length : 0;
                const symbols = extractOutline(decoded.text, path.extname(rel), { maxSymbols: perFileSymbols });
                const block = formatOutline(host.display(ctx.cwd, full), lineCount, symbols);
                if (chars + block.length + 2 > maxChars && sections.length > 0) {
                    truncated = true;
                    break;
                }
                sections.push(block);
                chars += block.length + 2;
                outlined++;
                totalSymbols += symbols.length;
            }

            const omitted = candidates.length - outlined;
            const foot = (truncated || omitted > 0)
                ? `\n\n(${outlined}/${candidates.length} source files mapped; narrow with path or glob for deeper detail.)`
                : '';
            return {
                content: sections.join('\n\n') + foot,
                display: `${outlined} 文件 · ${totalSymbols} 符号`,
            };
        },
    };
}
