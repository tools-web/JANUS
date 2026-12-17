// Desktop-only preparation runs after command approval, before starting a shell.
// Only literal command heads can request a dependency. Never parse model errors,
// terminal output, URLs or general shell arguments as installation instructions.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { ensureUtility, utilityCatalog, utilityPath } from './utility-cache.js';

const summaries = {
    jq: '筛选、聚合和格式化 JSON 数据',
    yq: '查询和转换 YAML、JSON、XML 配置',
    dasel: '在 CSV、JSON、TOML 等格式间转换数据',
    shfmt: '检查和统一 Shell 脚本格式',
    rg: '按关键词快速搜索本地项目文件',
    fd: '按名称、类型或扩展名查找文件和目录',
    bat: '按行查看文件并高亮代码语法',
    mlr: '用 Miller 筛选、排序和汇总 CSV、TSV 或 JSON 表格',
    scc: '按编程语言统计项目文件和代码行数',
    dust: '按大小查看目录树，定位占用空间较多的文件夹',
    typos: '检查源代码和文档中的英文拼写',
    sd: '用字面量或正则表达式查找和替换文本',
    duf: '查看本机磁盘容量、已用和可用空间',
};
const bundled = { id: 'rg', version: '14.1.1', size: 5407744,
    sha256: 'f162b54de2adfc72d78adb1dbada2dedda111ae0a5e2f6e9500f4f909664c5d2' };
const packagedRg = fileURLToPath(new URL('../vendor/rg/rg.exe', import.meta.url));
const catalog = [bundled, ...utilityCatalog];
const ids = new Set(catalog.map(t => t.id));
const mentionsTool = new RegExp('\\b(?:' + [...ids].join('|') + ')\\b', 'i');
const windows = process.platform === 'win32' && process.arch === 'x64';
let desktopPolicy;
export function configureUtilities(getEnabled) { desktopPolicy = getEnabled; }

// A deliberately narrow grammar. Opaque scripts and substitutions are left
// alone so text in a here-document, a comment or a JSON filter cannot opt in.
export function utilityHeads(command, shell) {
    if (!['bash', 'powershell'].includes(shell) || typeof command !== 'string' ||
        /[\r\n\0]/.test(command) || !mentionsTool.test(command)) return [];
    const ps = shell === 'powershell';
    if (ps && /[‘’“”]|--%/.test(command)) return [];
    const found = [];
    let quote = '', start = 0;
    function inspect(end) {
        const segment = command.slice(start, end);
        const m = /^([ \t]*)([a-z][\w-]*)(?:\.exe)?(?=$|[ \t])/i.exec(segment);
        if (!m) return;
        const id = m[2].toLowerCase();
        if (ids.has(id)) found.push({ id, from: start + m[1].length, to: start + m[0].length, call: ps && command[start - 1] === '&' && command[start - 2] !== '&' });
    }
    for (let i = 0; i < command.length; i++) {
        const c = command[i];
        if (quote) {
            if (quote !== "'" && (c === (ps ? '\x60' : '\\'))) { i++; continue; }
            if (quote === '"' && ((c === '$' && command[i + 1] === '(') || (!ps && c === '\x60'))) return [];
            if (c === quote) {
                if (ps && command[i + 1] === quote) { i++; continue; }
                quote = '';
            }
            continue;
        }
        if (!ps && c === '$' && ["'", '"'].includes(command[i + 1])) return [];
        if (c === '#' && (ps || !i || /[\s;|&]/.test(command[i - 1]))) { inspect(i); return found; }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === '\x60' || c === '(' || c === ')' || c === '{' || c === '}' ||
            (c === '<' && command[i + 1] === '<') || (ps && c === '<' && command[i+1] === '#')) return [];
        if (c === '\\' && !ps) { i++; continue; }
        // An explicit PowerShell call operator is already part of the user's command.
        if (ps && c === '&' && !command.slice(start, i).trim() && /\s/.test(command[i+1] ?? '')) {
            start = i + 1;
            continue;
        }
        if (c === '&' && command[i + 1] !== '&') {
            if (i && command[i - 1] === '>') continue;
            return [];
        }
        if (c === '|' || c === ';' || c === '&') {
            inspect(i);
            if ((c === '&' || c === '|') && command[i + 1] === c) i++;
            start = i + 1;
        }
    }
    if (quote) return [];
    inspect(command.length);
    return found;
}

async function localFile(file, size) {
    if (!file || !path.isAbsolute(file)) return false;
    try {
        const info = await fs.stat(file);
        return info.isFile() && (size == null ? info.size > 0 : info.size === size);
    } catch { return false; }
}

// Resolve the same installed binaries that the command environment exposes.
// Do not launch a probe executable when opening the settings page.
export async function installedUtility(id, env) {
    if (!ids.has(id)) return null;
    const configured = env['SOLO_TOOL_' + id.toUpperCase()];
    if (typeof configured === 'string' && /\.exe$/i.test(configured) && await localFile(configured))
        return configured;
    const dirs = (env.PATH ?? env.Path ?? process.env.PATH ?? '').split(';');
    for (const part of dirs) {
        const dir = part.trim().replace(/^"(.+)"$/, '$1');
        if (!path.isAbsolute(dir) || dir.startsWith('\\\\')) continue;
        const file = path.join(dir, id + '.exe');
        if (await localFile(file)) return file;
    }
    return null;
}

async function verifiedRg() {
    if (!await localFile(packagedRg, bundled.size)) return null;
    const bytes = await fs.readFile(packagedRg);
    return createHash('sha256').update(bytes).digest('hex') === bundled.sha256 ? packagedRg : null;
}

async function resolveUtility(id, env, opts) {
    const existing = await (opts.lookup ?? installedUtility)(id, env);
    if (existing) return { status: 'system', file: existing };
    if (id === 'rg') {
        const file = await verifiedRg();
        return { status: file ? 'bundled' : 'unsupported', file };
    }
    const ensure = opts.ensure ?? ensureUtility;
    const file = await ensure(id, { home: opts.home, allowDownload: false, signal: opts.signal });
    if (file) return { status: 'ready', file };
    if (!opts.download) return { status: 'missing', file: null };
    opts.progress?.('正在准备 ' + id + '，下载后将核对 SHA-256…\n');
    const saved = await ensure(id, { home: opts.home, allowDownload: true, signal: opts.signal });
    return { status: 'installed', file: saved };
}

export async function utilityStatus(env, opts = {}) {
    const enabled = windows && !!desktopPolicy?.();
    const tools = await Promise.all(catalog.map(async spec => {
        const { id } = spec;
        const base = { id, label: id === 'rg' ? 'ripgrep · rg' : id, summary: summaries[id],
            source: spec.url ? new URL(spec.url).pathname.split('/').slice(1, 3).join('/') : 'JANUS',
            version: spec.version, size: spec.size, downloadSize: spec.zip?.size ?? (spec.url ? spec.size : 0) };
        if (!windows) return { ...base, status: 'unsupported' };
        try {
            let { status } = await resolveUtility(id, env, { ...opts, download: false });
            if (status === 'system') return { ...base, status, source: '本机环境', size: 0, downloadSize: 0, version: '' };
            if (status === 'missing') {
                const file = utilityPath(id, opts.home);
                try { await fs.lstat(file); status = 'damaged'; }
                catch (e) { if (e.code !== 'ENOENT') throw e; }
            }
            return { ...base, status };
        } catch { return { ...base, status: id === 'rg' ? 'unsupported' : 'damaged' }; }
    }));
    return { enabled, tools };
}

export async function manuallyPrepare(id, env) {
    if (!windows || !ids.has(id) || id === 'rg') throw new Error('此工具不支持手动下载。');
    try {
        const ready = await resolveUtility(id, env, { download: true });
        if (ready.file) return true;
    } catch { /* Do not pass raw network errors to the UI. */ }
    throw new Error('准备失败。请检查网络和本机目录权限后再试。');
}

function executable(file, shell, call) {
    if (shell === 'powershell') return (call ? "'" : "& '") + file.replace(/['‘’]/g, c => c + c) + "'";
    return "'" + file.replaceAll('\\', '/').replaceAll("'", "'\\''") + "'";
}

// Pass a quoted absolute executable at the original command position. This
// avoids adding a cache directory (or any of its neighbours) to a search path.
export async function bindUtilities(command, shell, env, opts) {
    const heads = utilityHeads(command, shell);
    const chosen = new Map();
    const ready = [];
    for (const { id } of heads) {
        if (chosen.has(id)) continue;
        opts.signal?.throwIfAborted();
        let candidate;
        try {
            candidate = await resolveUtility(id, env, opts);
        } catch {
            opts.signal?.throwIfAborted();
            throw new Error(id + ' 准备或校验失败，整条命令尚未执行。请检查网络，或在「设置 → 小工具」中修复。');
        }
        opts.signal?.throwIfAborted();
        if (!candidate.file) {
            const note = id === 'rg' ? '找不到可用的 ripgrep。' :
                '可在「设置 → 小工具」中手动准备，或开启按需下载。';
            throw new Error(id + ' 暂不可用，整条命令尚未执行。' + note);
        }
        if (candidate.status !== 'system') ready.push(id + (candidate.status === 'installed' ? ' 已安装' :
            candidate.status === 'bundled' ? ' 随包' : ' 缓存'));
        chosen.set(id, candidate.file);
    }
    for (const { id, from, to, call } of heads.reverse())
        command = command.slice(0, from) + executable(chosen.get(id), shell, call) + command.slice(to);
    return { command, note: ready.join('、') };
}

export function prepareCommand(command, host, env, ctx) {
    if (!desktopPolicy || !windows || host.kind !== 'local' || host.platform !== 'win32' || !env ||
        /(?:^|[\s;&|])wsl(?:\.exe)?(?:\s|$)/i.test(command))
        return { command, note: '' };
    return bindUtilities(command, host.shell.kind, env, {
        signal: ctx.signal, download: ctx.mode !== 'plan' && !!desktopPolicy(), progress: text => ctx.ui?.toolProgress?.(text),
    });
}
