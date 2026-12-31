/** Parse the same text for both preview and save. Only copy public connection fields.
 * @param {string} text @param {string[]} [reserved] */
export function parseMcpImport(text, reserved = []) {
    if (typeof text !== 'string' || text.length > 65536) throw new Error('仅支持 64K 字符以内的 JSON。');
    let data;
    try { data = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw new Error('请检查 JSON 格式，粘贴完整的服务器配置。'); }
    const entry = data?.server ?? data;
    let servers = data?.mcpServers ?? data?.servers;
    if (!servers && typeof entry?.name === 'string' && entry.remotes?.length === 1)
        servers = { [entry.name.split('/').pop()]: entry.remotes[0] };
    if (!servers || typeof servers !== 'object' || Array.isArray(servers) || !Object.keys(servers).length || Object.keys(servers).length > 20)
        throw new Error('需要 mcpServers、servers 或含一个远程地址的 server.json，每次最多 20 项。');
    const taken = new Set([...reserved, ...Object.getOwnPropertyNames(Object.prototype), 'prototype'].map(n => n.toLowerCase()));
    return Object.fromEntries(Object.entries(servers).map(([name, cfg]) => {
        if (!/^[a-z\d][\w-]{0,63}$/i.test(name)) throw new Error('插件名须以英文字母或数字开头，仅支持字母、数字、下划线和短横线。');
        if (taken.has(name.toLowerCase())) throw new Error('存在同名或保留名称，请先改名。');
        taken.add(name.toLowerCase());
        if (!cfg || !['http', 'streamable-http', 'sse', undefined].includes(cfg.type) ||
            Object.keys(cfg).some(k => !['url', 'type', 'disabled'].includes(k)) || typeof cfg.url !== 'string')
            throw new Error('仅可导入远程地址和传输类型。命令、密钥、请求头与其他配置请在手动添加中核对。');
        let uri;
        try { uri = new URL(cfg.url); } catch { throw new Error('请检查插件的 HTTPS 地址。'); }
        if (!/^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[\w./~-]*)?$/i.test(cfg.url) ||
            !/\.[a-z]{2,}$/i.test(uri.hostname) || /\.(localhost|local|internal|lan)$/i.test(uri.hostname) ||
            /(?:gh[pousr]_|github_pat_|sk-|[a-z\d_-]{40})/i.test(uri.pathname))
            throw new Error('请使用公开的 HTTPS 服务地址，移除账号、密钥、参数与占位符。');
        const type = cfg.type === 'sse' || (!cfg.type && /\/sse\/?$/.test(uri.pathname)) ? 'sse' : 'http';
        return [name, { type, url: uri.href, disabled: true }];
    }));
}
