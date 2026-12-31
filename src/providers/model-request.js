import { errorFromResponse, fetchWithTimeout, htmlResponseError, isHtmlResponse, noteRequestSize,
    parseRateLimit, sse, wellFormedJSON } from './common.js';
import { isLocalRuntime } from '../local-provider.js';

export const isGlmForcedThinking = model => /glm-(?:5[.-][3-9]|[6-9])/i.test(String(model ?? ''));
const isKeepAlive = ev => ev.event === 'ping' || /^\s*\{\s*"type"\s*:\s*"ping"\s*\}\s*$/.test(ev.data);

export function providerTimeouts(r) {
    if (isLocalRuntime(r)) return { headersTimeoutMs: 0, idleMs: 0 };
    if (r.family === 'glm' || r.family === 'deepseek') {
        const marathon = r.family === 'glm' && isGlmForcedThinking(r.model);
        return { headersTimeoutMs: marathon ? 240_000 : 180_000, idleMs: 300_000 };
    }
    return { headersTimeoutMs: 120_000, idleMs: 180_000 };
}

// One transport per logical call. Retry bodies are rebuilt by the protocol adapter.
// Only the rate window and immutable request options survive across attempts.
export function modelRequest(r, req, extraHeaders) {
    const { headersTimeoutMs: timeoutMs, idleMs } = providerTimeouts(r);
    const { signal } = req;
    const headers = { 'content-type': 'application/json', accept: 'text/event-stream', ...extraHeaders, ...r.headers };
    if (r.family === 'deepseek' && req.purpose === 'compaction') headers['x-deepseek-harness-compact'] = '1';
    return {
        headers, rateLimit: null,
        stream: res => sse(res, signal, { idleMs, isKeepAlive }),
        async post(url, value) {
            const body = wellFormedJSON(value);
            const res = await fetchWithTimeout(url, { method: 'POST', headers, body },
                { timeoutMs, signal, label: r.name || '模型服务' });
            this.rateLimit = parseRateLimit(res.headers) ?? this.rateLimit;
            if (res.ok && isHtmlResponse(res)) throw await htmlResponseError(res, r.baseURL);
            return { res, err: res.ok ? null : noteRequestSize(await errorFromResponse(res), body) };
        },
    };
}
