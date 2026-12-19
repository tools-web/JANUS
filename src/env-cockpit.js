// 2.34.0：本机融合环境驾驶舱（Windows 工具链 × WSL2 联合工具 × 逆向/调试 MCP 本机回环发现与安全桥接）
// 纯本地零 LLM 依赖；绝不硬编码个人用户名或私有路径；不主动冷启动已停止的 WSL；仅探测本机 127.0.0.1 回环端口。
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { resolveForensicsTools } from './forensics-env.js';
import { BUILTIN_MCP } from './mcp.js';
import { convertWindowsWslPath, readWslEnvCache, refreshWslEnv } from './wsl-env.js';

export const ALLOWED_REVERSE_MCP_IDS = Object.freeze(['gdb-mdb-mcp', 'ghidra-mcp', 'ida-pro-mcp']);

const DOMAIN_MAP = new Map([
    ['reverse', 'reverse_pwn'],
    ['binary', 'reverse_pwn'],
    ['mobile', 'reverse_pwn'],
    ['password', 'reverse_pwn'],
    ['web', 'web_sec'],
    ['recon', 'web_sec'],
    ['security', 'web_sec'],
    ['traffic', 'forensics_ir'],
    ['memory', 'forensics_ir'],
    ['disk', 'forensics_ir'],
    ['case', 'forensics_ir'],
    ['ir', 'forensics_ir'],
    ['log', 'forensics_ir'],
    ['malware', 'forensics_ir'],
    ['db', 'forensics_ir'],
    ['files', 'forensics_ir'],
]);

export const ENV_DOMAIN_META = Object.freeze([
    { id: 'reverse_pwn', label: '逆向 / Pwn / 移动' },
    { id: 'web_sec', label: 'Web / 扫描 / 攻防' },
    { id: 'forensics_ir', label: '取证 / 流量 / 应急' },
    { id: 'coding_dev', label: '编程 / 文本 / 效率' },
]);

/** 仅检测本机 127.0.0.1 回环端口是否处于监听状态（严格限时，立即释放套接字） */
export function probeLoopbackPort(port, timeoutMs = 350) {
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535)
        return Promise.resolve(false);
    return new Promise(resolve => {
        let settled = false;
        const sock = net.createConnection({ host: '127.0.0.1', port: p });
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { sock.destroy(); } catch { }
            resolve(ok);
        };
        const timer = setTimeout(() => finish(false), Math.max(80, Math.min(2000, timeoutMs)));
        timer.unref?.();
        sock.once('connect', () => finish(true));
        sock.once('error', () => finish(false));
    });
}

function safeReaddir(dir, readdirImpl) {
    try {
        return readdirImpl(dir);
    }
    catch {
        return [];
    }
}

function findPluginDirEntries(baseDir, subDirs, pattern, { existsSync, readdirSync }) {
    if (!baseDir) return [];
    const hits = [];
    for (const rel of subDirs) {
        const dir = path.join(baseDir, rel);
        if (!existsSync(dir)) continue;
        for (const name of safeReaddir(dir, readdirSync)) {
            if (pattern.test(name))
                hits.push(path.join(dir, name));
        }
    }
    return hits;
}

/** 校验待写入 config.json 的本地逆向/调试 MCP 桥接配置，禁止非回环地址或危险命令 */
export function validateLocalBridgeConfig(name, cfg) {
    if (!ALLOWED_REVERSE_MCP_IDS.includes(name))
        throw new Error(`不支持的本地桥接 MCP 名称：${name}`);
    if (!cfg || typeof cfg !== 'object')
        throw new Error('缺少 MCP 配置对象');

    if (name === 'gdb-mdb-mcp') {
        const cmd = String(cfg.command ?? '').trim();
        if (!/^(?:wsl|wsl\.exe)$/i.test(cmd))
            throw new Error('gdb-mdb-mcp 仅允许通过 wsl.exe 启动');
        const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
        if (args.length !== 4 || args[0] !== '-d' || args[2] !== '--')
            throw new Error('gdb-mdb-mcp 参数必须为 ["-d", "<distro>", "--", "<linux-binary-path>"]');
        if (!/^[A-Za-z0-9._-]{1,64}$/.test(args[1]))
            throw new Error(`非法的 WSL 发行版名称：${args[1]}`);
        if (!/^\/[A-Za-z0-9._/+-]{2,256}$/.test(args[3]) || args[3].includes('..'))
            throw new Error(`非法的 Linux 可执行文件路径：${args[3]}`);
        return { command: 'wsl.exe', args };
    }

    const type = cfg.type === 'sse' ? 'sse' : 'http';
    let parsed;
    try {
        parsed = new URL(String(cfg.url ?? '').trim());
    }
    catch {
        throw new Error('无效的 MCP URL');
    }
    if (parsed.protocol !== 'http:')
        throw new Error('本地逆向 MCP 桥接仅允许 http:// 本机回环地址');
    const host = parsed.hostname.toLowerCase();
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host))
        throw new Error(`安全拒绝：仅允许本机回环地址（127.0.0.1 / localhost），收到 ${parsed.hostname}`);
    if (parsed.username || parsed.password)
        throw new Error('本地 MCP URL 不允许内嵌凭据');
    return { type, url: parsed.href };
}

/** 发现本机逆向与调试 MCP 生态（WSL gdb-mdb-mcp、GhidraMCP、IDA Pro MCP） */
export async function discoverLocalReverseMcps({
    wslCache = null,
    tools = [],
    existingMcpServers = {},
    probePort = probeLoopbackPort,
    existsSync = fs.existsSync,
    readdirSync = fs.readdirSync,
} = {}) {
    const byId = new Map((tools || []).map(t => [t.id, t]));
    const defDistro = wslCache?.distros?.find(d => d.isDefault) ?? wslCache?.distros?.[0] ?? null;
    const wslRunning = Boolean(defDistro && /^running$/i.test(defDistro.state));

    // 1. WSL gdb-mdb-mcp
    const mdbPath = typeof wslCache?.toolPaths?.['mdb-mcp'] === 'string' ? wslCache.toolPaths['mdb-mcp'] : '';
    const hasMdbTool = Boolean(mdbPath || (Array.isArray(wslCache?.tools) && wslCache.tools.includes('mdb-mcp')));
    const gdbDistro = defDistro?.name || 'Ubuntu-24.04';
    const gdbReady = Boolean(defDistro && mdbPath);
    const gdbEntry = {
        id: 'gdb-mdb-mcp',
        label: 'WSL GDB 调试（gdb-mdb-mcp）',
        transport: 'stdio',
        status: gdbReady ? 'ready' : (hasMdbTool ? 'needs_refresh' : (wslRunning && !wslCache?.toolsAt ? 'needs_refresh' : 'missing')),
        statusLabel: gdbReady ? '已发现（可一键接入）' : hasMdbTool ? '需刷新完整路径' : wslRunning && !wslCache?.toolsAt ? '待刷新 WSL 探测' : '未在 WSL 发现 mdb-mcp',
        configured: Boolean(existingMcpServers && Object.hasOwn(existingMcpServers, 'gdb-mdb-mcp')),
        detail: gdbReady
            ? `WSL ${gdbDistro} · ${mdbPath}`
            : defDistro
                ? `默认发行版 ${gdbDistro}（${defDistro.state}）；若已安装到 ~/.local/bin/mdb-mcp，点击上方「刷新 WSL 探测」即可自动发现`
                : '未检测到 WSL 发行版',
        hint: '通过 wsl.exe stdio 直连 WSL 内 GDB 15+，适合 ELF Pwn / 逆向动态调试与断点追踪。',
        suggestedConfig: gdbReady ? { command: 'wsl.exe', args: ['-d', gdbDistro, '--', mdbPath] } : null,
    };

    // 2. GhidraMCP (default loopback 127.0.0.1:8080)
    const [ghidraLive, ida13337, ida8744] = await Promise.all([
        probePort(8080),
        probePort(13337),
        probePort(8744),
    ]);
    const ghidraTool = byId.get('ghidra');
    const ghidraRoot = ghidraTool?.found && ghidraTool.path ? path.resolve(path.dirname(ghidraTool.path), '..') : '';
    const ghidraExtHits = findPluginDirEntries(
        ghidraRoot,
        ['Extensions/Ghidra', 'Ghidra/Extensions'],
        /ghidra.*mcp|mcp/i,
        { existsSync, readdirSync },
    );
    const ghidraStatus = ghidraLive ? 'live' : ghidraExtHits.length ? 'installed_idle' : (ghidraTool?.found ? 'tool_only' : 'missing');
    const ghidraEntry = {
        id: 'ghidra-mcp',
        label: 'Ghidra 反编译（GhidraMCP）',
        transport: 'http',
        status: ghidraStatus,
        statusLabel: ghidraLive ? '运行中（127.0.0.1:8080）' : ghidraExtHits.length ? '已装扩展（待在 Ghidra 启动）' : ghidraTool?.found ? '已装 Ghidra（未见 MCP 扩展）' : '未发现 Ghidra',
        configured: Boolean(existingMcpServers && Object.hasOwn(existingMcpServers, 'ghidra-mcp')),
        detail: ghidraLive
            ? '本机 127.0.0.1:8080 正在监听'
            : ghidraExtHits.length
                ? `已发现扩展：${path.basename(ghidraExtHits[0])}；在 Ghidra CodeBrowser 中启用 GhidraMCP 插件后即可连接`
                : ghidraTool?.found
                    ? `已发现 Ghidra：${ghidraRoot}`
                    : '未检测到 Ghidra 安装目录',
        hint: '支持免切窗口直接调用反编译、交叉引用、字符串与函数重命名。',
        suggestedConfig: { type: 'sse', url: 'http://127.0.0.1:8080/sse' },
        editableUrl: true,
    };

    // 3. IDA Pro MCP (default loopback 13337 or 8744)
    const idaLivePort = ida13337 ? 13337 : ida8744 ? 8744 : 0;
    const idaTool = byId.get('ida');
    const idaRoot = idaTool?.found && idaTool.path ? path.dirname(idaTool.path) : '';
    const idaUserPluginsBase = process.platform === 'win32'
        ? (process.env.APPDATA ? path.join(process.env.APPDATA, 'Hex-Rays', 'IDA Pro') : '')
        : path.join(os.homedir(), '.idapro');
    const idaPluginHits = [
        ...findPluginDirEntries(idaRoot, ['plugins'], /mcp/i, { existsSync, readdirSync }),
        ...findPluginDirEntries(idaUserPluginsBase, ['plugins'], /mcp/i, { existsSync, readdirSync }),
    ];
    const idaStatus = idaLivePort ? 'live' : idaPluginHits.length ? 'installed_idle' : (idaTool?.found ? 'tool_only' : 'missing');
    const idaEntry = {
        id: 'ida-pro-mcp',
        label: 'IDA Pro 反编译（ida-pro-mcp）',
        transport: 'http',
        status: idaStatus,
        statusLabel: idaLivePort ? `运行中（127.0.0.1:${idaLivePort}）` : idaPluginHits.length ? '已装插件（待在 IDA 启动）' : idaTool?.found ? '已装 IDA（未见 MCP 插件）' : '未发现 IDA',
        configured: Boolean(existingMcpServers && Object.hasOwn(existingMcpServers, 'ida-pro-mcp')),
        detail: idaLivePort
            ? `本机 127.0.0.1:${idaLivePort} 正在监听`
            : idaPluginHits.length
                ? `已发现插件：${path.basename(idaPluginHits[0])}；在 IDA 中打开目标并点击 Edit → Plugins → MCP 启动`
                : idaTool?.found
                    ? `已发现 IDA：${idaRoot}`
                    : '未检测到 IDA 安装目录',
        hint: '对接 IDA Pro 8.3+ Hex-Rays 反编译、函数检索、结构体与内存读取。',
        suggestedConfig: { type: 'http', url: `http://127.0.0.1:${idaLivePort || 13337}/mcp` },
        editableUrl: true,
    };

    return [gdbEntry, ghidraEntry, idaEntry];
}

/** 按四大场景聚合 Windows 侧工具清单 */
export function groupWindowsToolchain(tools = []) {
    const buckets = new Map(ENV_DOMAIN_META.map(m => [m.id, { ...m, ready: 0, total: 0, items: [] }]));
    for (const t of tools || []) {
        const domainId = DOMAIN_MAP.get(t.category) || 'coding_dev';
        const b = buckets.get(domainId);
        b.total++;
        if (t.found) b.ready++;
        b.items.push({
            id: t.id,
            label: t.label,
            category: t.category,
            found: Boolean(t.found),
            path: t.path || '',
            hint: t.hint || '',
            installHint: t.installHint || '',
            downloadUrl: t.downloadUrl || '',
        });
    }
    for (const b of buckets.values())
        b.items.sort((a, c) => Number(c.found) - Number(a.found) || a.label.localeCompare(c.label));
    return [...buckets.values()];
}

/** 采集本机融合环境驾驶舱完整只读快照 */
export async function collectEnvCockpitSnapshot({
    cfg = {},
    refreshWsl = false,
    deps = {},
} = {}) {
    const resolveToolsImpl = deps.resolveForensicsTools ?? resolveForensicsTools;
    const readWslImpl = deps.readWslEnvCache ?? readWslEnvCache;
    const refreshWslImpl = deps.refreshWslEnv ?? refreshWslEnv;
    const probePort = deps.probePort ?? probeLoopbackPort;

    const tools = resolveToolsImpl();
    const domains = groupWindowsToolchain(tools);
    const totalTools = tools.length;
    const readyTools = tools.filter(t => t.found).length;

    let wslCache = refreshWsl
        ? await refreshWslImpl({ force: true })
        : readWslImpl();
    if (!wslCache && refreshWsl)
        wslCache = readWslImpl();

    const distros = Array.isArray(wslCache?.distros) ? wslCache.distros : [];
    const defDistro = distros.find(d => d.isDefault) ?? distros[0] ?? null;
    const wslTools = Array.isArray(wslCache?.tools) ? wslCache.tools : [];
    const reverseMcps = await discoverLocalReverseMcps({
        wslCache,
        tools,
        existingMcpServers: cfg?.mcpServers || {},
        probePort,
        existsSync: deps.existsSync,
        readdirSync: deps.readdirSync,
    });

    const builtinMcps = BUILTIN_MCP.map(b => ({
        name: b.name,
        label: b.label,
        enabled: cfg?.builtinMcp?.[b.name]?.enabled ?? b.defaultOn,
    }));

    // 综合就绪度评分（0–100）：Windows 工具链占比 55 + WSL 融合占比 25 + 内置/逆向 MCP 占比 20
    const winScore = totalTools > 0 ? Math.round((readyTools / totalTools) * 55) : 0;
    const wslScore = defDistro ? (wslTools.length >= 10 ? 25 : wslTools.length > 0 ? 18 : 10) : 0;
    const mcpScore = Math.min(20, builtinMcps.filter(m => m.enabled).length * 4 + reverseMcps.filter(m => m.configured || m.status === 'live').length * 4);
    const readinessScore = Math.min(100, winScore + wslScore + mcpScore);

    return {
        generatedAt: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        readinessScore,
        windows: {
            ready: readyTools,
            total: totalTools,
            domains,
        },
        wsl: {
            available: Boolean(defDistro),
            defaultDistro: defDistro?.name || '',
            state: defDistro?.state || '',
            distros,
            tools: wslTools,
            toolPaths: wslCache?.toolPaths || {},
            localBinCount: wslCache?.localBinCount ?? null,
            wslPy: wslCache?.wslPy || null,
            toolsAt: wslCache?.toolsAt || null,
        },
        reverseMcps,
        builtinMcps,
    };
}

export { convertWindowsWslPath };
