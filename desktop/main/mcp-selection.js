import { createHash } from 'node:crypto';

// Tool names are derived, truncated and sometimes deduplicated. Filter original
// clients first. Use a digest of the registered name rather than persisting the
// server configuration, its command, its URL or even the display label.
export function mcpServerKey(name) {
    return typeof name === 'string' && name
        ? createHash('sha256').update('janus-mcp-v1\0').update(name).digest('hex') : '';
}

export function checkedExclusions(keys) {
    if (!Array.isArray(keys) || keys.length > 256 ||
        !Array.from(keys).every(k => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k)))
        throw new Error('MCP 服务排除列表无效，最多可选择 256 个服务。');
    return [...new Set(keys)].sort();
}

export function mcpSelection(source, strict = false) {
    try {
        if (source.mcpPaused !== undefined && typeof source.mcpPaused !== 'boolean')
            throw new Error('MCP 暂停设置无效');
        const excluded = checkedExclusions(source.mcpExcluded === undefined ? [] : source.mcpExcluded);
        return { ...(source.mcpPaused === true ? { mcpPaused: true } : {}),
            ...(excluded.length ? { mcpExcluded: excluded } : {}) };
    } catch (error) {
        if (strict) throw error;
        // Never allow a broken saved filter to silently restore every tool.
        return { mcpPaused: true };
    }
}

export function mcpClientsFor(clients, source) {
    const selection = mcpSelection(source);
    if (selection.mcpPaused) return [];
    if (!selection.mcpExcluded) return clients;
    const excluded = new Set(selection.mcpExcluded);
    return clients.filter(client => {
        const key = mcpServerKey(client.name);
        return key && !excluded.has(key);
    });
}
