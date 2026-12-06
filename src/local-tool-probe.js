// 本机模型工具调用一键体检：仅允许显式本机环回地址，复用无副作用三段回执探测（自动选择 / 指定工具 / 回执读回）。
import { endpointOf, explain, runProbe } from '../scripts/model-probe/receipt-check.mjs';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function resolveLocalToolProbeUrl(baseURL) {
    const raw = typeof baseURL === 'string' ? baseURL.trim() : '';
    if (!raw)
        throw new Error('请先填写本机模型服务地址（如 http://127.0.0.1:1234/v1 或 http://127.0.0.1:11434）。');
    let parsed;
    try {
        parsed = new URL(raw);
    }
    catch {
        throw new Error('服务地址格式无效，请使用 http://127.0.0.1:端口 格式。');
    }
    if (parsed.protocol !== 'http:')
        throw new Error('应用内工具调用体检仅支持本机 HTTP 环回地址（127.0.0.1 / localhost / [::1]）。');
    if (parsed.username || parsed.password || parsed.search || parsed.hash)
        throw new Error('服务地址不能包含凭据、查询参数或片段。');
    const hostLower = parsed.hostname.toLowerCase();
    if (!LOOPBACK_HOSTS.has(hostLower))
        throw new Error('应用内工具调用体检仅允许本机环回地址（127.0.0.1 / localhost / [::1]），不会向远程服务发测试请求。');
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error('请在服务地址中明确指定端口号（例如 :1234、:11434 或 :8080）。');
    const normalizedHost = hostLower === 'localhost'
        ? '127.0.0.1'
        : (hostLower === '::1' || hostLower === '[::1]') ? '[::1]' : '127.0.0.1';
    const candidate = `http://${normalizedHost}:${port}/v1/chat/completions`;
    return endpointOf(candidate).toString();
}

export async function runLocalToolProbe({ baseURL, model, timeoutMs = 20000 } = {}, deps) {
    const cleanModel = typeof model === 'string' ? model.trim() : '';
    if (!cleanModel)
        throw new Error('请先填写或选择一个已加载的本地模型 ID。');
    const url = resolveLocalToolProbeUrl(baseURL);
    const report = await runProbe({ url, model: cleanModel, timeoutMs }, deps);
    return {
        ok: report.readback?.outcome === 'receipt_matched',
        url,
        model: cleanModel,
        report,
        summary: explain(report),
    };
}
