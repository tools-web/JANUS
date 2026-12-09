// 改完文件马上检查语法（参考 opencode 改完文件后的诊断）：JSON 在进程里解析，JS 用 node --check，Python 用 ast.parse。
// 只报“改完之后文件解析不了、而改之前是好的”这种确定的问题；检查工具不可用或超时就跳过，不打扰。
import path from 'node:path';
const available = new Map();
/** 这台机器上能用的解释器（找到的第一个） */
function interpreter(host, candidates) {
    const key = `${host.id}:${candidates.map(c => c[0]).join('|')}`;
    let p = available.get(key);
    if (!p) {
        p = (async () => {
            for (const [cmd, ...args] of candidates) {
                const r = await host.exec(cmd, args, { cwd: host.home, timeout: 8000 }).catch(() => null);
                // Windows 应用商店的 python 占位程序会返回 9009
                if (r && r.code === 0)
                    return cmd;
            }
            return null;
        })();
        available.set(key, p);
    }
    return p;
}
/** JSONC（带注释 / 尾逗号）去掉这些再解析 */
function stripJsonc(s) {
    return s.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? '').replace(/,(\s*[}\]])/g, '$1');
}
function jsonError(text) {
    try {
        JSON.parse(text);
        return undefined;
    }
    catch (e) {
        // 带注释或尾逗号的（tsconfig、.vscode 设置…）是 JSONC，不算错
        try {
            JSON.parse(stripJsonc(text));
            return undefined;
        }
        catch { }
        const msg = String(e.message);
        const pos = Number(/position (\d+)/.exec(msg)?.[1]);
        if (Number.isFinite(pos)) {
            const before = text.slice(0, pos);
            const line = before.split('\n').length;
            return `${msg.replace(/ in JSON at position \d+.*$/, '')} (line ${line}, column ${pos - before.lastIndexOf('\n')})`;
        }
        return msg;
    }
}
/** 看起来是 JSX / TypeScript 写在 .js 里：node --check 会误报，跳过 */
const looksJsx = (s) => /<\/?[A-Z][\w.]*[\s/>]|return\s*\(\s*</.test(s) || /^\s*(?:interface|type)\s+\w+\s*[={<]/m.test(s);
async function nodeError(host, file, text, before) {
    if (looksJsx(text))
        return undefined;
    const node = await interpreter(host, [['node', '--version']]);
    if (!node)
        return undefined;
    const r = await host.exec(node, ['--check', file], { cwd: host.path.dirname(file), timeout: 8000 }).catch(() => null);
    if (!r || r.code === 0 || r.timedOut)
        return undefined;
    const err = r.stderr.toString('utf8');
    // 改之前就解析不了（比如本来就用了 node 不认识的语法）：不是这次改坏的
    if (before) {
        const tmp = host.path.join(await host.tmpDir(), `solo-check-${Date.now().toString(36)}${path.extname(file)}`);
        try {
            await host.writeFile(tmp, before);
            const b = await host.exec(node, ['--check', tmp], { cwd: host.path.dirname(tmp), timeout: 8000 }).catch(() => null);
            if (b && b.code !== 0)
                return undefined;
        }
        finally {
            await host.remove(tmp).catch(() => { });
        }
    }
    const lines = err.split(/\r?\n/).filter(l => l.trim() && !/^\s+at |^Node\.js v/.test(l));
    const where = lines.find(l => /:\d+$/.test(l.trim()))?.trim().replace(/^.*[\\/]/, '');
    const what = lines.find(l => /Error/.test(l))?.trim();
    return what ? `${what}${where ? ` (${where})` : ''}` : lines.slice(0, 3).join(' ');
}
async function pythonError(host, text, before) {
    const py = await interpreter(host, host.platform === 'win32' ? [['python', '--version'], ['py', '--version']] : [['python3', '--version'], ['python', '--version']]);
    if (!py)
        return undefined;
    const code = 'import ast,sys\ntry:\n ast.parse(sys.stdin.read())\nexcept SyntaxError as e:\n print(f"{e.msg} (line {e.lineno})");sys.exit(1)';
    const check = (src) => host.exec(py, ['-c', code], { cwd: host.home, timeout: 8000, stdin: src, env: { PYTHONIOENCODING: 'utf-8' } }).catch(() => null);
    const r = await check(text);
    // 2.10.2：解释器 8 秒没起来（冷启动 / 杀毒扫描）被强制结束时，Windows 上退出码也是 1——以前报成一个空的 “SyntaxError: ”，
    // 模型去找一个不存在的语法错误。超时 / 被杀 / 没打印出错误位置的都不算
    const msg = r?.stdout.toString('utf8').trim();
    if (!r || r.timedOut || r.signal || r.code !== 1 || !msg)
        return undefined;
    if (before) {
        const b = await check(before);
        if (b && b.code === 1)
            return undefined;
    }
    return `SyntaxError: ${msg}`;
}
/** Windows PowerShell AST 只读解析检查（绝不执行脚本，精确到行/列） */
async function ps1Error(host, text, before) {
    if (host.platform !== 'win32')
        return undefined;
    const ps = await interpreter(host, [['powershell.exe', '-NoProfile', '-Command', 'exit 0'], ['pwsh', '-NoProfile', '-Command', 'exit 0']]);
    if (!ps)
        return undefined;
    const script = '$s=[Console]::In.ReadToEnd(); $t=$null; $e=$null; [void][System.Management.Automation.Language.Parser]::ParseInput($s,[ref]$t,[ref]$e); if($e -and $e.Count -gt 0){ $x=$e[0]; Write-Output ("{0} (line {1}, col {2})" -f $x.Message,$x.Extent.StartLineNumber,$x.Extent.StartColumnNumber); exit 1 }';
    const check = (src) => host.exec(ps, ['-NoProfile', '-NonInteractive', '-Command', script], { cwd: host.home, timeout: 8000, stdin: src }).catch(() => null);
    const r = await check(text);
    // 2.10.2：PowerShell 冷启动超过 8 秒被强制结束（退出码同样是 1）不算语法错误
    if (!r || r.timedOut || r.signal || r.code !== 1)
        return undefined;
    if (before) {
        const b = await check(before);
        if (b && b.code === 1)
            return undefined;
    }
    const msg = r.stdout.toString('utf8').trim().split(/\r?\n/)[0];
    return msg ? `PowerShell: ${msg}` : undefined;
}
/** Shell 脚本语法检查（bash -n / sh -n，不执行命令） */
async function shellError(host, file, text, before) {
    if (host.platform === 'win32')
        return undefined;
    const sh = await interpreter(host, [['bash', '--version'], ['sh', '-c', 'true']]);
    if (!sh)
        return undefined;
    const check = (src) => host.exec(sh, ['-n'], { cwd: host.home, timeout: 8000, stdin: src }).catch(() => null);
    const r = await check(text);
    if (!r || r.code === 0 || r.timedOut)
        return undefined;
    if (before) {
        const b = await check(before);
        if (b && b.code !== 0)
            return undefined;
    }
    const msg = r.stderr.toString('utf8').trim().split(/\r?\n/).find(Boolean);
    return msg ? `Shell: ${msg.replace(/^[^:]+:\s*/, '')}` : undefined;
}
const DELIM_EXTS = new Set(['.ts', '.mts', '.cts', '.css', '.scss', '.less', '.cs', '.go', '.rs', '.java', '.kt', '.kts', '.c', '.cc', '.cpp', '.cxx', '.h', '.hpp']);
const REGEX_PREV = new Set(['', '(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '^', '~', '+', '-', '*', '%', '<', '>', '\n']);
const REGEX_KW = /(?:return|case|throw|in|of|typeof|void|delete|yield|await|new)$/;
/**
 * 轻量级多语言括号/字符串/块注释平衡检查（<2ms，纯 JS 零外部依赖）。
 * 覆盖 TS / CSS / C# / Go / Rust / Java / C / C++，捕获漏闭合的 { } ( ) [ ] 或未闭合字符串/块注释。
 */
export function delimiterError(text, ext) {
    const e = String(ext || '').toLowerCase();
    const isTs = e === '.ts' || e === '.mts' || e === '.cts';
    const isCss = e === '.css' || e === '.scss' || e === '.less';
    const isCs = e === '.cs';
    const isGo = e === '.go';
    const isRs = e === '.rs';
    const stack = [];
    const tplBraceDepth = [];
    const pairs = { '(': ')', '[': ']', '{': '}' };
    let line = 1;
    let prevSig = '';
    let prevWord = '';
    const n = text.length;
    for (let i = 0; i < n; i++) {
        const ch = text[i];
        const next = i + 1 < n ? text[i + 1] : '';
        if (ch === '\n') {
            line++;
            continue;
        }
        // Line comment //
        if (ch === '/' && next === '/' && !isCss) {
            i += 2;
            while (i < n && text[i] !== '\n')
                i++;
            if (i < n && text[i] === '\n')
                line++;
            continue;
        }
        // SCSS line comment //
        if (ch === '/' && next === '/' && (e === '.scss' || e === '.less')) {
            i += 2;
            while (i < n && text[i] !== '\n')
                i++;
            if (i < n && text[i] === '\n')
                line++;
            continue;
        }
        // Block comment /* ... */
        if (ch === '/' && next === '*') {
            const startLine = line;
            i += 2;
            let closed = false;
            while (i + 1 < n) {
                if (text[i] === '\n')
                    line++;
                if (text[i] === '*' && text[i + 1] === '/') {
                    i++;
                    closed = true;
                    break;
                }
                i++;
            }
            if (!closed)
                return `Unclosed block comment /* started at line ${startLine}`;
            continue;
        }
        // C# verbatim string @"..." or $@"..."
        if (isCs && ch === '@' && next === '"') {
            const startLine = line;
            i += 2;
            let closed = false;
            while (i < n) {
                if (text[i] === '\n')
                    line++;
                if (text[i] === '"') {
                    if (i + 1 < n && text[i + 1] === '"') {
                        i += 2;
                        continue;
                    }
                    closed = true;
                    break;
                }
                i++;
            }
            if (!closed)
                return `Unclosed verbatim string started at line ${startLine}`;
            prevSig = '"';
            prevWord = '';
            continue;
        }
        // Rust raw string r#"..."#
        if (isRs && ch === 'r' && (next === '"' || next === '#')) {
            let hashes = 0;
            let j = i + 1;
            while (j < n && text[j] === '#') {
                hashes++;
                j++;
            }
            if (j < n && text[j] === '"') {
                const startLine = line;
                i = j + 1;
                let closed = false;
                while (i < n) {
                    if (text[i] === '\n')
                        line++;
                    if (text[i] === '"') {
                        let k = 0;
                        while (k < hashes && i + 1 + k < n && text[i + 1 + k] === '#')
                            k++;
                        if (k === hashes) {
                            i += hashes;
                            closed = true;
                            break;
                        }
                    }
                    i++;
                }
                if (!closed)
                    return `Unclosed raw string started at line ${startLine}`;
                prevSig = '"';
                prevWord = '';
                continue;
            }
        }
        // Rust lifetime 'a / 'static (not a char literal)
        if (isRs && ch === "'") {
            if (next === '\\') {
                // char literal '\n' / '\x7f' / '\u{...}'
                i += 2;
                while (i < n && text[i] !== "'" && text[i] !== '\n')
                    i++;
                prevSig = "'";
                prevWord = '';
                continue;
            }
            if (i + 2 < n && text[i + 2] === "'") {
                i += 2;
                prevSig = "'";
                prevWord = '';
                continue;
            }
            // lifetime token
            prevSig = "'";
            prevWord = '';
            continue;
        }
        // Single or double quoted string
        if (ch === '"' || ch === "'") {
            const startLine = line;
            const quote = ch;
            i++;
            let closed = false;
            while (i < n) {
                const c = text[i];
                if (c === '\\') {
                    if (i + 1 < n && text[i + 1] === '\n')
                        line++;
                    i += 2;
                    continue;
                }
                if (c === '\n')
                    break;
                if (c === quote) {
                    closed = true;
                    break;
                }
                i++;
            }
            if (!closed)
                return `Unclosed string literal (${quote}) at line ${startLine}`;
            prevSig = quote;
            prevWord = '';
            continue;
        }
        // Template / raw backtick string (TS / Go)
        if (ch === '`' && (isTs || isGo)) {
            const startLine = line;
            i++;
            let closed = false;
            while (i < n) {
                const c = text[i];
                if (c === '\n')
                    line++;
                if (isTs && c === '\\') {
                    if (i + 1 < n && text[i + 1] === '\n')
                        line++;
                    i += 2;
                    continue;
                }
                if (isTs && c === '$' && i + 1 < n && text[i + 1] === '{') {
                    // Enter template interpolation expression
                    stack.push({ ch: '{', expected: '}', line, tpl: true });
                    tplBraceDepth.push(stack.length);
                    i++;
                    closed = true; // resumed when matching } closes
                    break;
                }
                if (c === '`') {
                    closed = true;
                    break;
                }
                i++;
            }
            if (!closed)
                return `Unclosed template literal started at line ${startLine}`;
            prevSig = '`';
            prevWord = '';
            continue;
        }
        // TS regex literal heuristic
        if (isTs && ch === '/' && next !== '/' && next !== '*' && (REGEX_PREV.has(prevSig) || REGEX_KW.test(prevWord))) {
            let j = i + 1;
            let inClass = false;
            let ok = false;
            while (j < n && text[j] !== '\n') {
                if (text[j] === '\\') {
                    j += 2;
                    continue;
                }
                if (text[j] === '[')
                    inClass = true;
                else if (text[j] === ']')
                    inClass = false;
                else if (text[j] === '/' && !inClass) {
                    ok = true;
                    break;
                }
                j++;
            }
            if (ok) {
                i = j;
                prevSig = '/';
                prevWord = '';
                continue;
            }
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            stack.push({ ch, expected: pairs[ch], line, tpl: false });
            prevSig = ch;
            prevWord = '';
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            const top = stack.pop();
            if (!top)
                return `Unexpected closing "${ch}" at line ${line}`;
            if (top.expected !== ch)
                return `Mismatched delimiter: expected "${top.expected}" (opened at line ${top.line}), got "${ch}" at line ${line}`;
            // If closing a TS template ${...}, resume scanning the template string
            if (top.tpl) {
                tplBraceDepth.pop();
                const startLine = line;
                i++;
                let closed = false;
                while (i < n) {
                    const c = text[i];
                    if (c === '\n')
                        line++;
                    if (c === '\\') {
                        if (i + 1 < n && text[i + 1] === '\n')
                            line++;
                        i += 2;
                        continue;
                    }
                    if (c === '$' && i + 1 < n && text[i + 1] === '{') {
                        stack.push({ ch: '{', expected: '}', line, tpl: true });
                        tplBraceDepth.push(stack.length);
                        i++;
                        closed = true;
                        break;
                    }
                    if (c === '`') {
                        closed = true;
                        break;
                    }
                    i++;
                }
                if (!closed)
                    return `Unclosed template literal resumed at line ${startLine}`;
                prevSig = '`';
                prevWord = '';
                continue;
            }
            prevSig = ch;
            prevWord = '';
            continue;
        }
        if (!/\s/.test(ch)) {
            if (/[A-Za-z0-9_$]/.test(ch))
                prevWord = (prevWord + ch).slice(-16);
            else
                prevWord = '';
            prevSig = ch;
        }
    }
    if (stack.length) {
        const top = stack[stack.length - 1];
        return `Unclosed "${top.ch}" opened at line ${top.line}`;
    }
    return undefined;
}
/** 轻量级 YAML 校验：拦截最常见的 Tab 缩进错误（YAML 规范严格禁止缩进使用 Tab） */
export function yamlError(text) {
    const lines = String(text || '').split(/\r?\n/);
    let blockScalarIndent = -1;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (!l.trim())
            continue;
        const spaces = /^ */.exec(l)[0].length;
        if (blockScalarIndent >= 0) {
            if (spaces > blockScalarIndent)
                continue;
            blockScalarIndent = -1;
        }
        if (/^ *\t/.test(l))
            return `Tab character used for indentation at line ${i + 1} (YAML requires spaces)`;
        if (!l.trimStart().startsWith('#') && /:\s*[|>][-+]?\s*(?:#.*)?$/.test(l))
            blockScalarIndent = spaces;
    }
    return undefined;
}
/** 轻量级 XML / SVG 标签配对检查 */
export function xmlError(text) {
    const cleaned = String(text || '')
        .replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '))
        .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, m => m.replace(/[^\n]/g, ' '))
        .replace(/<\?[\s\S]*?\?>/g, m => m.replace(/[^\n]/g, ' '))
        .replace(/<!DOCTYPE[\s\S]*?>/gi, m => m.replace(/[^\n]/g, ' '));
    const re = /<(\/?)([A-Za-z_][\w:.-]*)(?:\s[^<>]*?)?(\/?)>/g;
    const stack = [];
    let m;
    while ((m = re.exec(cleaned))) {
        const [, closing, tag, selfClosing] = m;
        const line = cleaned.slice(0, m.index).split('\n').length;
        if (selfClosing)
            continue;
        if (closing) {
            const top = stack.pop();
            if (!top)
                return `Unexpected closing tag </${tag}> at line ${line}`;
            if (top.tag !== tag)
                return `Mismatched closing tag </${tag}> at line ${line} (expected </${top.tag}> opened at line ${top.line})`;
        }
        else {
            stack.push({ tag, line });
        }
    }
    if (stack.length) {
        const top = stack[stack.length - 1];
        return `Unclosed tag <${top.tag}> opened at line ${top.line}`;
    }
    return undefined;
}
/**
 * 改完之后的语法问题：返回一句给模型看的说明；没问题、不支持的类型、检查不了都返回 undefined。
 * before：改之前的内容（新文件为 null）——改之前就解析不了的文件不报。
 */
export async function syntaxProblem(host, file, text, before) {
    const ext = path.extname(file).toLowerCase();
    try {
        if (ext === '.json') {
            const err = jsonError(text);
            if (!err || (before && jsonError(before)))
                return undefined;
            return `JSON: ${err}`;
        }
        if (ext === '.js' || ext === '.mjs' || ext === '.cjs')
            return await nodeError(host, file, text, before);
        if (ext === '.py')
            return await pythonError(host, text, before);
        if (ext === '.ps1' || ext === '.psm1')
            return await ps1Error(host, text, before);
        if (ext === '.sh' || ext === '.bash')
            return await shellError(host, file, text, before);
        if (DELIM_EXTS.has(ext)) {
            const err = delimiterError(text, ext);
            if (!err || (before && delimiterError(before, ext)))
                return undefined;
            return `${ext.slice(1).toUpperCase()}: ${err}`;
        }
        if (ext === '.yaml' || ext === '.yml') {
            const err = yamlError(text);
            if (!err || (before && yamlError(before)))
                return undefined;
            return `YAML: ${err}`;
        }
        if (ext === '.xml' || ext === '.svg') {
            const err = xmlError(text);
            if (!err || (before && xmlError(before)))
                return undefined;
            return `XML: ${err}`;
        }
    }
    catch { }
    return undefined;
}
