import { AnthropicProvider } from './anthropic.js';
import { OpenAIProvider, OpenAIResponsesProvider } from './openai.js';
import { isLocalRuntime, withLocalSlot } from '../local-provider.js';
export function providerApiMode(r) {
    if (r.type === 'anthropic')
        return 'anthropic';
    const explicit = r.apiMode ?? r.capabilities?.apiMode;
    if (explicit != null) {
        if (!['responses', 'chat-completions'].includes(explicit))
            throw new Error(`未知的 OpenAI API 模式：${explicit}`);
        return explicit;
    }
    // Preserve the existing Astra route; unverified/custom model names need an explicit override.
    return r.family === 'openai' && /^gpt-6-astra(?:$|[-/])/.test(r.model.toLowerCase()) ? 'responses' : 'chat-completions';
}
export function createProvider(r) {
    const p = r.type === 'anthropic'
        ? new AnthropicProvider(r)
        : providerApiMode(r) === 'responses'
            ? new OpenAIResponsesProvider(r)
            : new OpenAIProvider(r);
    // 0.91：本机模型（Strata / Ollama / LM Studio 等）一次只跑一个请求，所有往它发的请求在这里排队（见 local-provider.js withLocalSlot）
    if (isLocalRuntime(r)) {
        const call = p.call.bind(p);
        p.call = (req, h) => withLocalSlot(r, { signal: req?.signal, onStatus: text => h?.onRetry?.(0, 0, text) }, () => call(req, h));
    }
    return p;
}

/**
 * One compatibility-preserving model test used by the desktop settings and
 * Sentinel backend.  The request deliberately goes through createProvider so
 * Anthropic Messages, OpenAI Chat Completions, OpenAI Responses, LM Studio,
 * Ollama and Strata keep the same routing, retries and local serialization as
 * a normal Solo request.
 */
export async function testProviderModel(spec, options = {}) {
    const started = Date.now();
    const timeoutMs = Math.max(1000, Math.min(180_000, Number(options.timeoutMs) || 90_000));
    let apiMode = 'unknown';
    let model = '';
    try {
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('模型配置必须是对象');
        model = String(spec.model ?? '');
        apiMode = spec.type === 'anthropic' ? 'anthropic' : providerApiMode(spec);
        if (options.check === 'capabilities') {
            const { probeModel } = await import('../probe.js');
            return probeModel(spec);
        }
        const profile = { ...spec, maxTokens: spec.type === 'anthropic' ? Math.min(Number(spec.maxTokens) || 4000, 4000) : spec.maxTokens, webSearch: false };
        const provider = createProvider(profile);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await provider.call({
                oneShot: true, system: 'Reply with the single word OK.',
                messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
                tools: [], noServerTools: true, signal: controller.signal,
            }, { onText() { }, onThinking() { }, onRetry() { } });
            const reply = (response?.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('').slice(0, 80);
            if (response?.stopReason === 'aborted' || controller.signal.aborted || !reply.trim()) throw new Error('模型测试未得到有效回复');
            const channel = `Solo Provider SDK / ${apiMode}`;
            return { ok: true, ms: Date.now() - started, reply, message: reply ? `模型对话测试通过：${reply}` : '模型连通性验证通过', model, apiMode, sdkChannel: channel, channel, local: isLocalRuntime(profile) };
        } finally { clearTimeout(timer); }
    } catch (error) {
        const message = error?.message ?? String(error);
        const status = Number(error?.status ?? error?.statusCode ?? 0) || undefined;
        const channel = `Solo Provider SDK / ${apiMode}`;
        return { ok: false, ms: Date.now() - started, error: message, message, detail: error?.detail ?? message, ...(status ? { status } : {}), model, apiMode, sdkChannel: channel, channel, local: Boolean(spec && isLocalRuntime(spec)) };
    }
}
