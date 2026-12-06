// Read-only projections of the existing MCP status snapshot. Never connects or tests a server.
export const MCP_FILTERS = [
    ['all', '全部'], ['connected', '已连接'], ['error', '异常'], ['disabled', '未启用'], ['untrusted', '待信任'],
];

export function mcpViewEntries(builtins, status) {
    return [
        ...builtins.map(b => ({
            name: b.name, scope: 'builtin', status: b.enabled ? 'unknown' : 'disabled', tools: [],
            ...status.find(m => m.scope === 'builtin' && m.name === b.name), builtin: b,
        })),
        ...status.filter(m => m.scope !== 'builtin'),
    ];
}

export function filterMcpEntries(entries, query = '', state = 'all') {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter(m => {
        if (state !== 'all' && m.status !== state) return false;
        // Deliberately omit errors, paths, environment variables and headers.
        const text = [m.name, m.builtin?.label, m.builtin?.description, ...(Array.isArray(m.tools) ? m.tools : [])].filter(Boolean).join('\n').toLowerCase();
        return words.every(word => text.includes(word));
    });
}

export const mcpEntryKey = m => JSON.stringify([m.scope, m.name, m.cwd ?? '']);

export function mcpReadiness(status) {
    const servers = new Map();
    let incomplete = false;
    for (const row of status) {
        if (row.status !== 'connected') continue;
        const key = mcpEntryKey(row);
        if (!servers.has(key)) servers.set(key, new Set());
        if (!Array.isArray(row.tools)) { incomplete = true; continue; }
        for (const name of row.tools) {
            if (typeof name === 'string' && name.trim()) servers.get(key).add(name);
            else incomplete = true;
        }
    }
    let registrations = 0;
    for (const names of servers.values()) registrations += names.size;
    return { connected: servers.size, registrations, incomplete };
}

// Raw diagnostics may contain endpoint URLs, environment values or child-process output.
// Treat recognizers only as hints. Never return the matched text or stringify foreign objects.
export function mcpSafeError(error) {
    const unknown = '原因尚不明确；请核对服务配置及运行状态。';
    if (typeof error !== 'string' || error.length > 8192) return unknown;
    const hints = [
        [/\b(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:401|403)|unauthorized|forbidden|EACCES|EPERM|permission denied)\b/i, '可能涉及认证或权限；请核对凭据和访问权限。'],
        [/\bspawn\s+[^\r\n]{1,512}\s+ENOENT\b|\bcommand not found\b/i, '可能找不到启动程序；请确认程序已安装并核对启动命令。'],
        [/\b(?:ETIMEDOUT|timeout|timed out)\b/i, '可能发生超时；请检查服务响应与网络状态。'],
        [/\b(?:ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|connection closed)\b/i, '可能连接中断或未建立；请确认服务已启动并核对连接设置。'],
    ].filter(([pattern]) => pattern.test(error));
    return hints.length === 1 ? hints[0][1] : unknown;
}
