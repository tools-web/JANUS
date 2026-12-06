import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import { channel } from 'node:diagnostics_channel';
import { recordTraffic, searchTraffic } from './sentinel-traffic.js';
import { resolveSoloHome } from './solo-home.js';

const DEFAULT_CONFIG = Object.freeze({
    enabled: false, listenHost: '127.0.0.1', listenPort: 8089, hostFilter: [],
    downstreamProxy: { enabled: false, url: '', bypass: [] }, replaydUrl: '',
});

function configPath() { return path.join(resolveSoloHome(), 'sentinel', 'mitm.json'); }
function cleanConfig(value = {}) {
    const host = String(value.listenHost ?? DEFAULT_CONFIG.listenHost);
    if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw new Error('代理仅允许绑定本机回环地址');
    const port = Number(value.listenPort ?? DEFAULT_CONFIG.listenPort);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('listenPort 应为 0–65535');
    const downstream = value.downstreamProxy ?? value.downstream ?? {};
    const url = String(downstream.url ?? '').trim();
    if (downstream.enabled || url) {
        let parsed;
        try { parsed = new URL(url); } catch { throw new Error('下游代理 URL 格式无效'); }
        if (!['http:', 'https:'].includes(parsed.protocol) || !loopbackHost(parsed.hostname) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('请选择本机 HTTP/HTTPS 下游代理，地址不得包含凭据、路径或查询参数');
    }
    const rawHostFilter = value.hostFilter ?? value.hostFilters;
    const hostFilter = Array.isArray(rawHostFilter) ? rawHostFilter.map(x => String(x).trim().toLowerCase()).filter(Boolean) : typeof rawHostFilter === 'string' ? rawHostFilter.split(/[\r\n,]+/).map(x => x.trim().toLowerCase()).filter(Boolean) : [];
    if (hostFilter.some(x => !loopbackHost(x))) throw new Error('hostFilter 须逐项列明本机回环主机');
    const rawBypass = downstream.bypass ?? downstream.bypassRules;
    const bypass = Array.isArray(rawBypass) ? rawBypass.map(x => String(x).trim().toLowerCase()).filter(Boolean) : typeof rawBypass === 'string' ? rawBypass.split(/[\r\n,]+/).map(x => x.trim().toLowerCase()).filter(Boolean) : [];
    if (bypass.some(x => !loopbackHost(x) && (x.length > 253 || !/^(\*\.)?[a-z0-9][a-z0-9.-]*$/.test(x)))) throw new Error('downstreamProxy.bypass 包含无效主机名');
    const replaydUrl = String(value.replaydUrl ?? '').trim();
    if (replaydUrl) {
        let replay;
        try { replay = new URL(replaydUrl); } catch { throw new Error('replaydUrl 格式无效'); }
        if (!['http:', 'https:'].includes(replay.protocol) || !loopbackHost(replay.hostname) || replay.username || replay.password || replay.search || replay.hash || replay.pathname !== '/') throw new Error('replaydUrl 须为本机 HTTP/HTTPS 代理监听地址');
    }
    return {
        enabled: value.enabled === true, listenHost: host, listenPort: port,
        hostFilter: [...new Set(hostFilter)],
        downstreamProxy: { enabled: downstream.enabled === true, url, bypass: [...new Set(bypass)] },
        replaydUrl,
    };
}

function mergeInput(input = {}, current = getMitmConfig()) {
    const next = { ...current, ...input };
    if (input.hostFilter === undefined && input.hostFilters !== undefined) next.hostFilter = input.hostFilters;
    const downstream = input.downstreamProxy ?? input.downstream;
    if (downstream !== undefined) {
        const old = current.downstreamProxy ?? {};
        const url = String(downstream.url ?? old.url ?? '').trim();
        if (downstream.username || downstream.password) throw new Error('本机下游代理只支持无凭据端点');
        next.downstreamProxy = { ...old, enabled: downstream.enabled ?? old.enabled, url, bypass: downstream.bypass ?? downstream.bypassRules ?? old.bypass };
    }
    return next;
}

export function toMitmUiConfig(config = getMitmConfig()) {
    const downstream = config.downstreamProxy ?? { enabled: false, url: '', bypass: [] };
    const url = downstream.url || '';
    const safeProxy = { ...downstream, url };
    return {
        ...config, downstreamProxy: safeProxy,
        hostFilters: [...(config.hostFilter ?? [])], filterStatic: true,
        certInstalled: false, caFingerprint: '无本机 CA', caPath: 'CONNECT 透传，无本机 CA 可导出',
        downstream: { enabled: downstream.enabled === true, url, bypassRules: [...(downstream.bypass ?? [])], username: '', hasPassword: false },
    };
}

export function getMitmConfig() {
    try { return cleanConfig(JSON.parse(fs.readFileSync(configPath(), 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return { ...DEFAULT_CONFIG, hostFilter: [], downstreamProxy: { ...DEFAULT_CONFIG.downstreamProxy, bypass: [] } }; }
}

export function saveMitmConfig(input) {
    const current = getMitmConfig();
    const config = cleanConfig(mergeInput(input, current));
    const file = configPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
    return config;
}

function matches(host, patterns) {
    if (!patterns.length) return false;
    const name = String(host).toLowerCase().replace(/\.$/, '');
    return patterns.some(pattern => pattern.startsWith('*.') ? name.endsWith(pattern.slice(1)) && name !== pattern.slice(2) : name === pattern);
}

function loopbackHost(host) { return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(String(host).toLowerCase()); }
function bypasses(host, patterns) { return patterns.some(x => matches(host, [x])); }
function selectedProxy(config, host) {
    if (config.downstreamProxy.enabled && !bypasses(host, config.downstreamProxy.bypass)) return config.downstreamProxy.url;
    if (config.replaydUrl && !bypasses(host, config.downstreamProxy.bypass)) return config.replaydUrl;
    return '';
}

function deny(res, status, message) {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'connection': 'close' });
    res.end(message);
}

// CONNECT 只转发经用户明确选择的本机 TLS 服务，审计只记录连接元数据。
function proxyConnect(req, client, head, config, sockets) {
    const match = /^(\[[^\]]+\]|[^:/@\s]+):(\d+)$/.exec(req.url || '');
    const host = match?.[1]?.toLowerCase(), port = Number(match?.[2]);
    if (!loopbackHost(host) || !matches(host, config.hostFilter) || port < 1 || port > 65535 || port === client.localPort) {
        client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
    }
    const start = Date.now();
    const proxy = selectedProxy(config, host);
    let pending, peer, status = 502;
    const fail = () => { if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); };
    function ready(socket, leftover) {
        peer = socket;
        if (client.destroyed) { socket.destroy(); return; }
        sockets.add(socket);
        socket.once('close', () => { sockets.delete(socket); client.destroy(); });
        socket.on('error', () => client.destroy());
        status = 200;
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (leftover?.length) client.write(leftover);
        if (head.length) socket.write(head);
        client.pipe(socket).pipe(client);
    }
    client.on('error', () => client.destroy());
    client.once('close', () => {
        pending?.destroy(); peer?.destroy();
        try { recordTraffic({ projectId: config.projectId, method: 'CONNECT', url: 'https://' + req.url, status, durationMs: Date.now() - start,
            note: '仅记录隧道元数据', reqSize: client.bytesRead, respSize: client.bytesWritten }); } catch (error) { console.warn('隧道审计写入失败', error.code || 'IO'); }
    });
    if (!proxy) {
        peer = net.connect(port, host.replace(/^\[|\]$/g, ''));
        peer.once('error', fail);
        peer.setTimeout(30_000, () => peer.destroy());
        peer.once('connect', () => ready(peer));
    } else {
        const endpoint = new URL(proxy);
        pending = (endpoint.protocol === 'https:' ? https : http).request(endpoint, {
            method: 'CONNECT', path: req.url, headers: { host: req.url }, agent: false, timeout: 10_000,
        });
        pending.once('connect', (reply, socket, extra) => {
            if (reply.statusCode !== 200) { socket.destroy(); fail(); return; }
            ready(socket, extra);
        });
        pending.on('timeout', () => pending.destroy());
        pending.on('error', fail);
        pending.end();
    }
}

function createProxyServer(config, sockets, forwarded) {
    const server = http.createServer((req, res) => {
        let target;
        try { target = new URL(req.url, `http://${req.headers.host}`); } catch { deny(res, 400, 'Invalid proxy URL'); return; }
        if (!['http:', 'https:'].includes(target.protocol) || !target.hostname) { deny(res, 400, 'Only HTTP/HTTPS is supported'); return; }
        if (!loopbackHost(target.hostname) || !matches(target.hostname, config.hostFilter)) { deny(res, 403, 'Host is outside the configured allowlist'); return; }
        if (target.protocol === 'https:') { deny(res, 501, 'Use CONNECT for HTTPS proxying'); return; }
        if (target.username || target.password || Number(target.port || 80) === req.socket.localPort) { deny(res, 403, '无效的代理目标'); return; }
        const started = Date.now();
        const body = [];
        let bodyBytes = 0;
        const requestHeaders = { ...req.headers };
        requestHeaders.host = target.host;
        delete requestHeaders['proxy-authorization'];
        delete requestHeaders['proxy-connection'];
        const proxyUrl = selectedProxy(config, target.hostname);
        const requestTarget = proxyUrl ? target.href : `${target.pathname}${target.search}`;
        let transportOptions;
        if (proxyUrl) {
            const proxy = new URL(proxyUrl);
            const headers = { ...requestHeaders, host: target.host };
            transportOptions = { protocol: proxy.protocol, hostname: proxy.hostname, port: Number(proxy.port) || undefined, method: req.method, path: requestTarget, headers, agent: false };
        } else transportOptions = { protocol: target.protocol, hostname: target.hostname, port: Number(target.port) || 80, method: req.method, path: requestTarget, headers: requestHeaders, agent: false };
        const outbound = (proxyUrl && new URL(proxyUrl).protocol === 'https:' ? https : http).request(transportOptions, upstream => {
            res.writeHead(upstream.statusCode || 502, upstream.statusMessage, upstream.headers);
            const responseBody = [];
            let responseBytes = 0;
            upstream.on('data', chunk => { if (responseBytes < 256 * 1024) { responseBody.push(chunk.subarray(0, 256 * 1024 - responseBytes)); responseBytes += chunk.length; } });
            upstream.pipe(res);
            upstream.once('end', () => {
                try { recordTraffic({ projectId: config.projectId, mode: req.url.startsWith('/') ? 'transparent' : 'proxy', method: req.method, url: target.href, status: upstream.statusCode, durationMs: Date.now() - started, request: { headers: req.headers, body: Buffer.concat(body).toString('utf8') }, response: { headers: upstream.headers, body: Buffer.concat(responseBody).toString('utf8') }, note: bodyBytes > 256 * 1024 ? 'body capture truncated' : '' }); } catch { }
            });
        });
        forwarded.add(outbound);
        outbound.once('error', error => { if (!res.headersSent) deny(res, 502, 'Upstream proxy request failed'); else res.destroy(error); });
        req.on('data', chunk => { if (bodyBytes < 256 * 1024) { body.push(chunk.subarray(0, 256 * 1024 - bodyBytes)); bodyBytes += chunk.length; } });
        outbound.setTimeout(30_000, () => outbound.destroy(new Error('转发超时')));
        res.once('close', () => outbound.destroy());
        req.pipe(outbound);
    });
    server.on('connection', socket => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
    });
    server.on('connect', (req, socket, head) => proxyConnect(req, socket, head, config, sockets));
    return server;
}

export async function checkProxyConnectivity(proxyUrl) {
    let parsed;
    try { parsed = new URL(proxyUrl); } catch { throw new Error('代理 URL 格式无效'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || !loopbackHost(parsed.hostname)) throw new Error('仅检查已配置的本机代理');
    const started = Date.now();
    const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
    return new Promise((resolve, reject) => {
        const socket = net.connect({ host: parsed.hostname, port });
        const timer = setTimeout(() => { socket.destroy(); reject(new Error('连接下游代理超时')); }, 5000);
        socket.once('connect', () => {
            clearTimeout(timer); socket.destroy();
            resolve({ ok: true, latencyMs: Date.now() - started, host: parsed.hostname });
        });
        socket.once('error', error => { clearTimeout(timer); reject(error); });
    });
}

export function createMitmController() {
    const sockets = new Set();
    const forwarded = new WeakSet();
    let detach = () => {};

    let server = null;
    let actualPort = null;
    const status = () => {
        const config = getMitmConfig();
        const traffic = searchTraffic({ limit: 1 });
        return {
            running: Boolean(server?.listening), state: server?.listening ? 'running' : 'stopped', config: toMitmUiConfig(config), listenPort: actualPort,
            capturedCount: traffic.total, flows: traffic.total, activeConnections: sockets.size,
            certificate: { state: 'not-configured', exportInstructions: 'HTTPS CONNECT 会建立加密隧道并记录主机、端口和字节数；JANUS 当前未生成或信任本地 CA，因此不会读取 TLS 正文。需要解密时请使用授权环境中的外部 replaydUrl 与其 CA 导入说明。' },
            replaydConfigured: Boolean(config.replaydUrl),
        };
    };
    return {
        getConfig: () => toMitmUiConfig(getMitmConfig()),
        saveConfig: input => { if (server) throw new Error('请先停止代理再修改配置'); return toMitmUiConfig(saveMitmConfig(input)); },
        status,
        async start(input) {
            if (server?.listening) return status();
            if (server) throw new Error('代理正在启动');
            const config = cleanConfig(input ? mergeInput(input) : getMitmConfig());
            if (!config.hostFilter.length) throw new Error('请指定授权的本机目标 hostFilter');
            config.enabled = true;
            const projectId = String(input?.projectId ?? '');
            server = createProxyServer({ ...config, projectId }, sockets, forwarded);
            server.on('error', () => { server = null; actualPort = null; });
            server.listen(config.listenPort, config.listenHost);
            await once(server, 'listening');
            actualPort = server.address()?.port ?? config.listenPort;
            // 观察 Solo 所在 Node 进程的 HTTP 请求，既不重写路由，也不消耗调用方的响应流。
            const events = channel('http.client.request.start');
            const observe = ({ request }) => {
                if (forwarded.has(request) || request.method === 'CONNECT' || !request.path?.startsWith('/')) return;
                let url;
                try { url = new URL(request.path, (request.protocol || 'http:') + '//' + request.getHeader('host')); }
                catch { return; }
                if (!loopbackHost(url.hostname) || !matches(url.hostname, config.hostFilter) || Number(url.port || 80) === actualPort) return;
                const since = Date.now(), owner = server;
                request.once('response', response => {
                    response.once('end', () => {
                        if (!owner || server !== owner || !owner.listening) return;
                        try { recordTraffic({ mode: 'transparent', projectId, method: request.method, url: url.href, status: response.statusCode,
                            request: { headers: request.getHeaders() }, response: { headers: response.headers },
                            durationMs: Date.now() - since, note: 'JANUS 进程 HTTP 元数据' }); }
                        catch (error) { console.warn('HTTP 审计写入失败', error.code || 'IO'); }
                    });
                });
            };
            events.subscribe(observe);
            detach = () => events.unsubscribe(observe);
            try { saveMitmConfig(config); } catch (error) { detach(); server.close(); server = null; actualPort = null; throw error; }
            return status();
        },
        async stop() {
            detach();
            if (!server?.listening) { server = null; actualPort = null; return status(); }
            const current = server;
            const closing = [...sockets].map(socket => new Promise(resolve => {
                socket.once('close', resolve);
                socket.destroy();
            }));
            await Promise.all([...closing, new Promise((resolve, reject) => current.close(error => error ? reject(error) : resolve()))]);
            server = null; actualPort = null;
            return status();
        },
        async checkConnectivity(url) { return checkProxyConnectivity(url || getMitmConfig().downstreamProxy.url); },
    };
}
