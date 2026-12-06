// 0.99.33：桌面端的全局 fetch（Electron net.fetch，走系统代理和证书）补上 redirect: 'manual'。
// 0.99.54：根治多子 Agent 高并发流式请求（如同时派 10 个后台做题子 Agent + MCP）经过系统代理或 Chromium H2 连接池时，
//   偶发共享连接 TLS 记录帧损坏（net::ERR_SSL_BAD_RECORD_MAC_ALERT / ERR_HTTP2_PROTOCOL_ERROR / ERR_CONNECTION_CLOSED）
//   导致同连接上所有流集体失败的问题：
//   1) fetch() 在收到响应头前抛这类瞬态传输层异常时（尚未消费响应体，100% 幂等安全），先短退避切到独立临时 Chromium 分区开新连接（绕开损坏的 H2/TLS 会话复用，且不断开其他正常流）；
//   2) 若独立分区仍报 TLS 坏记录或代理隧道故障（常见于本地代理软件高并发乱序），对 https 公网接口自动降级尝试一次 Node 原生 OpenSSL 直连（nodeFetch）。
import { Readable } from 'node:stream';

export const TRANSIENT_TLS_POOL_RE = /ERR_SSL_BAD_RECORD_MAC|ERR_SSL_DECRYPTION_FAILED|ERR_SSL_PROTOCOL_ERROR|ERR_SSL_EOF_ERROR|ERR_HTTP2_PROTOCOL_ERROR|ERR_HTTP2_PING_FAILED|ERR_HTTP2_SERVER_REFUSED_STREAM|ERR_QUIC_PROTOCOL_ERROR|ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_SOCKET_NOT_CONNECTED|ECONNRESET/i;
const PROXY_OR_TLS_FALLBACK_RE = /ERR_SSL_BAD_RECORD_MAC|ERR_SSL_DECRYPTION_FAILED|ERR_SSL_PROTOCOL_ERROR|ERR_HTTP2_PROTOCOL_ERROR|ERR_PROXY|ERR_TUNNEL|ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET/i;

function abortError(signal) {
    return signal?.reason ?? Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
}

function errCodeString(e) {
    return `${e?.cause?.code ?? ''} ${e?.cause?.message ?? ''} ${e?.code ?? ''} ${e?.message ?? ''}`;
}

function waitAbortable(ms, signal) {
    if (signal?.aborted)
        return Promise.reject(abortError(signal));
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(t);
            reject(abortError(signal));
        };
        const t = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        t.unref?.();
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

function isSafeHttpsUrl(input) {
    try {
        const u = new URL(typeof input === 'string' ? input : input?.url ?? String(input));
        if (u.protocol !== 'https:')
            return false;
        const h = u.hostname.toLowerCase();
        if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local'))
            return false;
        return true;
    }
    catch {
        return false;
    }
}

/**
 * 1.1.2：重试用的隔离连接池（几个轮流用的临时分区）。0.99.54 每次重试都对分到的分区 closeAllConnections() ——
 * 实测 HTTP/2 下这会把该分区里**别的子 Agent 正在流式接收的回复**一起掐断（net::ERR_ABORTED，两路同时断）：
 * 10 个子 Agent 一起出错时轮到同一个分区的后来者把先来者刚接上的流断掉，连环失败（用户截图里 9/10 失败、有的说了一句话才断）。
 * 新分区本来就没有旧连接，坏掉的 HTTP/2 会话 Chromium 自己会关 —— 不再 closeAllConnections；代理设置每个分区只设一次（变了才重设）。
 */
export function makeFreshFetch(electronSession, getProxyPref, { slots = 4, prefix = 'solo-net-fresh-' } = {}) {
    let next = 0;
    const applied = new Map();
    return async (input, init) => {
        const slot = next++ % slots;
        const sess = electronSession.fromPartition(`${prefix}${slot}`, { cache: false });
        const p = getProxyPref() || 'system';
        if (applied.get(slot) !== p) {
            if (p === 'direct')
                await sess.setProxy({ mode: 'direct' });
            else if (p === 'system')
                await sess.setProxy({ mode: 'system' });
            else
                await sess.setProxy({ proxyRules: p, proxyBypassRules: '<local>' });
            applied.set(slot, p);
        }
        return sess.fetch(input, init);
    };
}
/** 用 net.request 发一次请求，不跟随跳转 */
export function manualFetch(net, input, init = {}) {
    return new Promise((resolve, reject) => {
        const signal = init.signal;
        if (signal?.aborted)
            return reject(abortError(signal));
        let settled = false;
        const done = (fn, v) => {
            if (settled)
                return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            fn(v);
        };
        const req = net.request({ url: String(input), method: init.method ?? 'GET', redirect: 'manual' });
        const headers = init.headers instanceof Headers ? Object.fromEntries(init.headers) : (init.headers ?? {});
        for (const [k, v] of Object.entries(headers))
            req.setHeader(k, String(v));
        const onAbort = () => {
            try {
                req.abort();
            }
            catch { }
            done(reject, abortError(signal));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        req.on('redirect', (statusCode, _method, redirectUrl) => {
            // 不调用 followRedirect：请求会被取消（随后的 error 事件忽略）
            done(resolve, new Response(null, { status: statusCode, headers: { location: redirectUrl } }));
        });
        req.on('response', (resp) => {
            const h = new Headers();
            for (const [k, v] of Object.entries(resp.headers ?? {}))
                h.set(k, Array.isArray(v) ? v.join(', ') : String(v));
            const noBody = [101, 204, 205, 304].includes(resp.statusCode) || (init.method ?? 'GET').toUpperCase() === 'HEAD';
            done(resolve, new Response(noBody ? null : Readable.toWeb(resp), { status: resp.statusCode, statusText: resp.statusMessage ?? '', headers: h }));
        });
        req.on('error', (e) => done(reject, e));
        if (init.body != null)
            req.write(init.body);
        req.end();
    });
}

/**
 * 桌面端全局 fetch：
 * - redirect: 'manual' 走 manualFetch（逐跳校验防 SSRF）；
 * - 普通请求优先走 Chromium net.fetch；命中瞬态 TLS 记录损坏 / H2 连接池断开时，自动用隔离新连接池重试，仍失败则尝试 Node 原生 OpenSSL 直连兜底。
 */
export function makeDesktopFetch(net, { freshFetch, nodeFetch, backoffMs } = {}) {
    return async (input, init) => {
        if (init?.redirect === 'manual')
            return manualFetch(net, input, init);
        const signal = init?.signal;
        try {
            return await net.fetch(input, init);
        }
        catch (err1) {
            if (signal?.aborted)
                throw err1;
            const code1 = errCodeString(err1);
            if (!TRANSIENT_TLS_POOL_RE.test(code1) || (!freshFetch && !nodeFetch))
                throw err1;

            let lastErr = err1;
            const delay = backoffMs !== undefined ? backoffMs : (120 + Math.floor(Math.random() * 200));
            if (delay > 0)
                await waitAbortable(delay, signal);

            if (typeof freshFetch === 'function') {
                try {
                    return await freshFetch(input, init);
                }
                catch (err2) {
                    if (signal?.aborted)
                        throw err2;
                    lastErr = err2;
                }
            }

            if (typeof nodeFetch === 'function' && isSafeHttpsUrl(input) && PROXY_OR_TLS_FALLBACK_RE.test(errCodeString(lastErr))) {
                try {
                    return await nodeFetch(input, init);
                }
                catch {
                    // 保有 Chromium 更易读的原始 net::ERR_* 错误供上层重试或诊断
                }
            }
            throw lastErr;
        }
    };
}
