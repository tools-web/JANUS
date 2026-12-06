import crypto from 'node:crypto';
import { AnthropicProvider } from './anthropic.js';
import { OpenAIProvider, OpenAIResponsesProvider } from './openai.js';
import { isLocalRuntime, withLocalSlot } from '../local-provider.js';
import { KeyPool, isRotatableError, parseKeyPool } from '../key-pool.js';

/** 跨轮次 / 并发子 Agent 共享的 KeyPool 缓存（键为 SHA-256 摘要，绝不以明文 Key 作键） */
const SHARED_KEY_POOLS = new Map();
const MAX_KEY_POOLS = 64;

function getSharedKeyPool(r, keys) {
    const digest = crypto.createHash('sha256')
        .update(`${r.type || ''}\0${r.baseURL || r.baseUrl || ''}\0${keys.join('\0')}`)
        .digest('hex')
        .slice(0, 24);
    let pool = SHARED_KEY_POOLS.get(digest);
    if (!pool) {
        if (SHARED_KEY_POOLS.size >= MAX_KEY_POOLS) {
            const oldest = SHARED_KEY_POOLS.keys().next().value;
            if (oldest !== undefined) SHARED_KEY_POOLS.delete(oldest);
        }
        pool = new KeyPool(keys);
        SHARED_KEY_POOLS.set(digest, pool);
    }
    return pool;
}

/** 仅供测试或重置冷却状态调用 */
export function clearSharedKeyPools() {
    SHARED_KEY_POOLS.clear();
}

/** 为支持多把 API Key 的云端 Provider 包装自动冷却与无感轮换（单 Key 与本地模型完全透传） */
export function wrapProviderWithKeyPool(provider, pool, { maxRotations = 4 } = {}) {
    if (!provider || !pool || pool.size <= 1) return provider;
    const baseCall = provider.call.bind(provider);
    provider.keyPool = pool;
    provider.call = async (req, h = {}) => {
        const limit = Math.min(Math.max(1, pool.size - 1), Math.max(1, maxRotations));
        let lastErr;
        for (let attempt = 0; attempt <= limit; attempt++) {
            const activeKey = pool.current();
            provider.r = { ...provider.r, apiKey: activeKey };
            let streamed = false;
            const wrappedH = {
                ...h,
                onText(delta) {
                    if (delta) streamed = true;
                    return h?.onText?.(delta);
                },
                onThinking(delta) {
                    if (delta) streamed = true;
                    return h?.onThinking?.(delta);
                },
                onToolUse(blk) {
                    streamed = true;
                    return h?.onToolUse?.(blk);
                },
            };
            try {
                const res = await baseCall(req, wrappedH);
                pool.markSuccess(activeKey);
                return res;
            }
            catch (err) {
                lastErr = err;
                if (req?.signal?.aborted || streamed || attempt >= limit || !isRotatableError(err)) {
                    throw err;
                }
                const rot = pool.rotateOnError(err);
                if (!rot.rotated) throw err;
                const statusTag = Number.isFinite(Number(err?.status ?? err?.statusCode))
                    ? `HTTP ${err.status ?? err.statusCode}`
                    : '限流/异常';
                h?.onRetry?.(attempt + 1, 0, `API Key ${statusTag}，已冷却 ${rot.fromLabel} 并切换至 ${rot.toLabel}（剩余可用 ${rot.availableCount}/${pool.size}）`);
            }
        }
        throw lastErr;
    };
    return provider;
}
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
    const local = isLocalRuntime(r);
    const parsedKeys = !local && r?.apiKey ? parseKeyPool(r.apiKey) : [];
    const pool = parsedKeys.length > 1 ? getSharedKeyPool(r, parsedKeys) : null;
    const spec = pool ? { ...r, apiKey: pool.current() } : r;
    const p = spec.type === 'anthropic'
        ? new AnthropicProvider(spec)
        : providerApiMode(spec) === 'responses'
            ? new OpenAIResponsesProvider(spec)
            : new OpenAIProvider(spec);
    if (pool) {
        wrapProviderWithKeyPool(p, pool);
    }
    // 0.91：本机模型（Strata / Ollama / LM Studio 等）一次只跑一个请求，所有往它发的请求在这里排队（见 local-provider.js withLocalSlot）
    if (local) {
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
