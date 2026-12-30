/**
 * 2026 分层栈追踪与编译错误故障定位引擎（Hierarchical Fault Localization）
 *
 * 内部实现说明
 * 解决痛点：面对报错栈（Node/V8、Python Traceback、Go panic、Rust backtrace、Java/C#、TS/C++ 编译报错），
 *           传统 Agent 往往盲目 Grep/通读整文件浪费 5~12 轮上下文。
 *           本模块确定性剥离第三方库/运行时噪声帧，精准定位仓库内源码帧 → 所属外层函数签名 → 行号上下文切片 → 本地导入依赖。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractOutline } from './tools/repomap.js';

const NOISE_PATH_RE = /(?:^|[\\/])(?:node_modules|\.git|dist|build|vendor|site-packages|dist-packages|Cargo[\\/]registry|rustlib[\\/]src)(?:[\\/]|$)|^node:|^internal[\\/]|^<anonymous>$/i;
const JAVA_NOISE_SYMBOL_RE = /^(?:java\.|javax\.|jakarta\.|sun\.|jdk\.|kotlin\.|scala\.|org\.(?:springframework|apache|junit|mockito|hibernate)\.|com\.sun\.)/;
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

/** 将 WSL `/mnt/<drive>/...` 路径在 Windows 上互转为 `<DRIVE>:\...` 以打通跨环境栈帧定位 */
export function normalizeWslFramePath(rawFile, isWin = process.platform === 'win32') {
    const s = String(rawFile ?? '').trim();
    if (!isWin)
        return s;
    const m = s.match(/^\/mnt\/([a-zA-Z])\/(.+)$/);
    if (!m)
        return s;
    return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`;
}

function stripFileUrl(raw) {
    const s = String(raw ?? '').trim();
    if (/^file:\/\//i.test(s)) {
        try { return fileURLToPath(s); } catch { return s.replace(/^file:\/\/\/?/i, ''); }
    }
    return s;
}

/**
 * 从多语言异常栈或编译报错文本中提取结构化源码帧（按栈顶/最内层报错优先排序并去重）
 */
export function parseStackFrames(rawText) {
    const text = String(rawText ?? '').replace(ANSI_ESCAPE_RE, '');
    if (!text.trim()) return [];
    const frames = [];
    const seen = new Set();

    const pushFrame = (rawFile, lineNum, colNum = null, symbol = '') => {
        const cleanFile = stripFileUrl(rawFile).replace(/^["'(`]+|["')`,;]+$/g, '').trim();
        const line = Number(lineNum);
        if (!cleanFile || !Number.isInteger(line) || line <= 0) return;
        if (NOISE_PATH_RE.test(cleanFile)) return;
        const col = colNum != null && Number.isInteger(Number(colNum)) && Number(colNum) > 0 ? Number(colNum) : null;
        const key = `${cleanFile.replace(/\\/g, '/').toLowerCase()}:${line}`;
        if (seen.has(key)) return;
        seen.add(key);
        frames.push({
            rawFile: cleanFile,
            line,
            column: col,
            symbol: String(symbol || '').trim().slice(0, 120),
        });
    };

    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;

        // 1. Python: File "/path/to/app.py", line 42, in func_name
        let m = line.match(/File\s+"([^"]+)",\s*line\s+(\d+)(?:,\s*in\s+([^\s,]+))?/);
        if (m) {
            pushFrame(m[1], m[2], null, m[3] || '');
            continue;
        }

        // 2. Node/V8 with parens: at symbol (file:///path/a.js:42:13) or at fn (C:\a\b.ts:10:5)
        m = line.match(/\bat\s+([^\s(]+)\s+\(((?:file:\/\/\/?|[A-Za-z]:[\\/]|[^():\s]+)[^{}()]*?):(\d+):(\d+)\)/);
        if (m) {
            pushFrame(m[2], m[3], m[4], m[1]);
            continue;
        }

        // 2b. Java / Kotlin stack frame: at com.pkg.Cls.method(Cls.java:142) or (Main.kt:28)
        m = line.match(/\bat\s+([A-Za-z0-9_$.<>]+)\(([A-Za-z0-9_$.-]+\.(?:java|kt|scala|groovy)):(\d+)\)/);
        if (m) {
            if (!JAVA_NOISE_SYMBOL_RE.test(m[1]))
                pushFrame(m[2], m[3], null, m[1]);
            continue;
        }

        // 3. Node/V8 bare: at C:\a\b.js:42:13 or at /app/src/index.mjs:19:4
        m = line.match(/\bat\s+((?:file:\/\/\/?|[A-Za-z]:[\\/]|[\w./\\-]+?\.[A-Za-z0-9]+)):(\d+)(?::(\d+))?/);
        if (m) {
            pushFrame(m[1], m[2], m[3], '');
            continue;
        }

        // 4. Rust compiler / panic: --> src/main.rs:84:13
        m = line.match(/-->\s+([^\s:]+?\.[A-Za-z0-9]+):(\d+):(\d+)/);
        if (m) {
            pushFrame(m[1], m[2], m[3], '');
            continue;
        }

        // 5. TypeScript compiler: src/foo.ts(33,12): error TS...
        m = line.match(/^([^\s()]+\.[cm]?[jt]sx?)\((\d+),(\d+)\):\s*error\b/);
        if (m) {
            pushFrame(m[1], m[2], m[3], '');
            continue;
        }

        // 6. C# stack trace: at Ns.Class.Method() in C:\repo\Program.cs:line 64
        m = line.match(/\bat\s+([^\s]+)\s+in\s+(.+?):line\s+(\d+)/i);
        if (m) {
            pushFrame(m[2], m[3], null, m[1]);
            continue;
        }

        // 7. Go / C / C++ / generic path:line[:col] (e.g. /repo/srv.go:128 +0x34 or src/a.c:45:9: error:)
        m = line.match(/(?:^|\s)((?:[A-Za-z]:[\\/]|[\w./\\-]+[\\/])?[\w.-]+\.(?:js|mjs|cjs|jsx|ts|tsx|py|go|rs|java|kt|cs|c|cc|cpp|h|hpp|rb|php)):(\d+)(?::(\d+))?/);
        if (m) {
            pushFrame(m[1], m[2], m[3], '');
        }
    }

    return frames;
}

/** 找到包裹故障行（targetLine）最近的外层函数/方法/类签名 */
export function findEnclosingSymbol(symbols, targetLine) {
    let best = null;
    for (const s of symbols ?? []) {
        if (s.line <= targetLine) {
            if (!best || s.line >= best.line) best = s;
        }
    }
    return best;
}

/** 提取源码文件中的本地相对模块导入线索（RepoGraph 一跳依赖） */
export function extractLocalImports(sourceText) {
    const out = new Set();
    const s = String(sourceText ?? '');
    for (const m of s.matchAll(/(?:import\s+[\s\S]{0,120}?from\s+|import\s*\(\s*|require\s*\(\s*)['"](\.[^'"]+)['"]/g)) {
        out.add(m[1]);
        if (out.size >= 12) break;
    }
    for (const m of s.matchAll(/^\s*from\s+(\.[A-Za-z0-9_.]*)\s+import\b/gm)) {
        out.add(m[1]);
        if (out.size >= 12) break;
    }
    return [...out];
}

/**
 * 在目标工作区执行分层故障定位（File → Enclosing Symbol → Line Window → 1-Hop Local Imports）
 */
export async function localizeFaultInRepo({ host, cwd, stacktrace, contextRadius = 12, maxFrames = 6, allRepoFiles = null } = {}) {
    const frames = parseStackFrames(stacktrace);
    if (!frames.length) {
        return {
            framesFound: 0,
            localized: [],
            report: '未从输入文本中识别出有效的源码栈帧（支持 Node/JS/TS、Python、Go、Rust、C/C++、C# 报错栈）。可改用 RepoMap(query=...) 按符号名定位。',
        };
    }

    let repoList = null;
    const ensureRepoList = async () => {
        if (repoList !== null) return repoList;
        repoList = Array.isArray(allRepoFiles) ? allRepoFiles : [];
        return repoList;
    };

    const localized = [];
    for (const frame of frames) {
        if (localized.length >= maxFrames) break;
        let resolvedAbs = '';
        const winAdjusted = normalizeWslFramePath(frame.rawFile, host.kind === 'local' && process.platform === 'win32');
        const cand = host.resolve(cwd, winAdjusted);
        const st = await host.stat(cand).catch(() => null);
        if (st && !st.isDir) {
            resolvedAbs = cand;
        } else {
            // 若栈中只给了文件名或子路径（如 Java / 容器内路径 /app/src/foo.js），在仓库文件列表中按后缀匹配
            const list = await ensureRepoList();
            const normSuffix = frame.rawFile.replace(/\\/g, '/').replace(/^\/+/, '');
            const base = path.posix.basename(normSuffix);
            const hit = list.find(rel => {
                const r = rel.replace(/\\/g, '/');
                return r === normSuffix || r.endsWith(`/${normSuffix}`);
            }) ?? list.find(rel => path.posix.basename(rel.replace(/\\/g, '/')) === base);
            if (hit) {
                const hitAbs = host.path.join(cwd, hit);
                const hst = await host.stat(hitAbs).catch(() => null);
                if (hst && !hst.isDir) resolvedAbs = hitAbs;
            }
        }
        if (!resolvedAbs) continue;
        if (NOISE_PATH_RE.test(resolvedAbs)) continue;

        const buf = await host.readFile(resolvedAbs).catch(() => null);
        if (!buf) continue;
        const rawText = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
        const lines = rawText.split(/\r?\n/);
        if (frame.line > lines.length + 5) continue;

        const symbols = extractOutline(rawText, path.extname(resolvedAbs), { maxSymbols: 200 });
        const enclosing = findEnclosingSymbol(symbols, frame.line);
        const imports = extractLocalImports(rawText);

        const startLine = Math.max(1, frame.line - contextRadius);
        const endLine = Math.min(lines.length, frame.line + contextRadius);
        const snippet = [];
        for (let ln = startLine; ln <= endLine; ln++) {
            const marker = ln === frame.line ? '>' : ' ';
            snippet.push(`${marker} L${String(ln).padStart(4, ' ')} | ${lines[ln - 1] ?? ''}`);
        }

        localized.push({
            relPath: host.display(cwd, resolvedAbs),
            line: frame.line,
            column: frame.column,
            stackSymbol: frame.symbol,
            enclosingSymbol: enclosing ? `L${enclosing.line}: ${enclosing.signature}` : null,
            localImports: imports,
            snippet: snippet.join('\n'),
        });
    }

    if (!localized.length) {
        return {
            framesFound: frames.length,
            localized: [],
            report: `解析到 ${frames.length} 个栈帧，但未在当前工作区（${cwd}）匹配到对应源码文件：${frames.slice(0, 4).map(f => `${f.rawFile}:${f.line}`).join(', ')}`,
        };
    }

    const sections = localized.map((loc, i) => [
        `### [${i + 1}] ${loc.relPath}:${loc.line}${loc.column ? `:${loc.column}` : ''}${loc.stackSymbol ? ` (in \`${loc.stackSymbol}\`)` : ''}`,
        loc.enclosingSymbol ? `- Enclosing symbol: \`${loc.enclosingSymbol}\`` : null,
        loc.localImports.length ? `- 1-hop local imports: ${loc.localImports.map(x => `\`${x}\``).join(', ')}` : null,
        '```',
        loc.snippet,
        '```',
    ].filter(Boolean).join('\n'));

    return {
        framesFound: frames.length,
        localized,
        report: `RepoGraph 分层故障定位（匹配 ${localized.length}/${frames.length} 个仓内故障栈帧，栈顶最内层优先）：\n\n${sections.join('\n\n')}`,
    };
}
