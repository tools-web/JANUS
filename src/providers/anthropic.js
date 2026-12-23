import { createStreamRepeatGuard, emptyResponseError, emptyUsage, errorFromProvider, errorFromResponse, fetchWithTimeout, htmlResponseError, isHtmlResponse, hasImages, isAbort, isImageReject, midStreamError, normalize, parseRateLimit, portableMessages, portableToolIds, ANTHROPIC_TOOL_ID, capImages, noteRequestSize, normalizeStopReason, sse, streamRepeatError, withRetry, wellFormedJSON, ApiError, NO_IMAGE, } from './common.js';
import { endsWithMarkerPrefix, extractTextToolCalls, parseToolArgs, toolMarkerIndex } from './toolparse.js';
import { assertImageCapability, assertImageFallbackAllowed } from '../image-policy.js';
import { isLocalRuntime } from '../local-provider.js';
import { anthropicCacheControl } from '../prompt-cache-guard.js';
const newCallId = () => `toolu_${Math.random().toString(36).slice(2, 14)}`;
/**
 * 2.6.12：工具块参数收尾（content_block_stop 时，或流结束时补一次）。官方接口开始时 input 为 {}、参数全在 input_json_delta 里；
 * 有的兼容网关 / 协议转换代理把参数一次性放在 content_block_start 的 input 里、不发增量 —— 以前“没增量就 = {}”把它覆盖掉，
 * 工具拿着空参数执行。现在：有增量按增量解析；没有就保留开始事件里预填的参数（与官方 SDK 一致）
 */
function finalizeToolInput(b) {
    if (!b || !('_json' in b))
        return;
    const raw = b._json;
    delete b._json;
    if (!raw) {
        b.input = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? b.input : {};
        return;
    }
    const parsed = parseToolArgs(raw);
    b.input = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { __invalid_json: raw };
}
const CACHEABLE = new Set(['text', 'image', 'tool_result']);
const ANTHROPIC_DROPPABLE = ['output_config', 'thinking', 'temperature', 'top_p'];
/** dsh 规范：DeepSeek Messages API 的 output_config.effort 只接受 low | high | max（off 对应关闭 thinking） */
export function mapDeepSeekEffort(effort) {
    if (!effort || effort === 'off')
        return undefined;
    if (effort === 'low')
        return 'low';
    if (effort === 'xhigh' || effort === 'max')
        return 'max';
    return 'high';
}
/** 2.37.0：GLM-5.3+ / GLM-5.4（含 glm-5-4 别名）固定思考模式与 Anthropic 思考力度映射 */
export function isGlmForcedThinking(model) {
    return /glm-(?:5[.-][3-9]|[6-9])/i.test(String(model ?? ''));
}
export function mapGlmAnthropicEffort(effort) {
    if (!effort || effort === 'off')
        return undefined;
    if (effort === 'low')
        return 'low';
    if (effort === 'xhigh' || effort === 'max' || effort === 'ultra')
        return 'max';
    return 'high';
}
/** 按模型家族与思考架构计算响应头超时和流空闲超时（GLM-5.4 Loop Transformer 深度思考需放宽首包等待） */
export function anthropicProviderTimeouts(r) {
    if (isLocalRuntime(r))
        return { headersTimeoutMs: 0, idleMs: 0 };
    if (r.family === 'glm') {
        const marathon = isGlmForcedThinking(r.model);
        return { headersTimeoutMs: marathon ? 240_000 : 180_000, idleMs: 300_000 };
    }
    if (r.family === 'deepseek')
        return { headersTimeoutMs: 180_000, idleMs: 300_000 };
    return { headersTimeoutMs: 120_000, idleMs: 180_000 };
}
export class AnthropicProvider {
    r;
    maxTokensCap = null;
    dropped = new Set();
    constructor(r) {
        this.r = r;
    }
    url() {
        return /\/v1$/.test(this.r.baseURL) ? `${this.r.baseURL}/messages` : `${this.r.baseURL}/v1/messages`;
    }
    /** 兼容 DeepSeek 旧模型上限或中转站不支持的可选字段：400/422 时学一次并重试 */
    learnFrom(msg, body) {
        if (/max_tokens/i.test(msg) && body.max_tokens != null) {
            const capMatch = msg.match(/\[\s*\d+\s*,\s*(\d+)\s*\]/) || msg.match(/(?:<=|at most|maximum(?: of| is|:)?|exceeds(?: maximum)?|not exceed)\s*(\d{3,6})/i);
            const cap = capMatch ? Number(capMatch[1]) : 0;
            if (cap >= 256 && cap < body.max_tokens && cap !== this.maxTokensCap) {
                this.maxTokensCap = cap;
                return true;
            }
        }
        const k = ANTHROPIC_DROPPABLE.find(k => body[k] !== undefined && !this.dropped.has(k) && new RegExp(`\\b${k}\\b`, 'i').test(msg));
        if (k) {
            this.dropped.add(k);
            return true;
        }
        // 2.11.0：部分 Anthropic 兼容代理尚未支持 cache_control.ttl（如 '1h'），收到 400/422 自动回退标准 ephemeral 断点
        if (!this.dropped.has('cache_control_ttl') && (/\bttl\b/i.test(msg) && /cache_control|ephemeral|extra inputs|unknown field|unsupported|invalid/i.test(msg))) {
            this.dropped.add('cache_control_ttl');
            return true;
        }
        return false;
    }
    body(req, noImage) {
        const { model } = this.r;
        const mLow = model.toLowerCase();
        // 0.99.37：DeepSeek 这次开不开思考（和下面 body.thinking 同一个判断），开着才给别家的工具调用补占位思考
        const deepseekThinking = this.r.family === 'deepseek' && !(this.r.thinking === false || req.effort === 'off') && (this.r.thinking === true || /deepseek-(?:v4|flash|reasoner|r1)/.test(mLow));
        const cc = anthropicCacheControl(req.cacheTtl ?? this.r.promptCacheTtl, this.dropped.has('cache_control_ttl'));
        const messages = toAnthropic(req.messages, model, { vision: noImage ? false : this.r.vision, claude: this.r.family === 'claude', family: this.r.family, deepseekThinking, cacheControl: cc });
        const tools = req.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema }));
        if (this.r.webSearch && !req.noServerTools)
            tools.push({ type: 'web_search_20250305', name: 'web_search', max_uses: 8 });
        const rawMax = this.r.maxTokens ?? 32000;
        // 2026 Prompt Caching 双段系统提示词：静态主干（基础指令 + SOLO.md + Skills + MEMORY.md）独立打 cache_control 断点，
        // 动态尾巴（Work/Chat 模式后缀、运行策略）放在第二段，模式切换时不击穿整个 10K+ token 的静态 KV 缓存前缀
        const systemBlocks = req.systemBase && req.systemSuffix
            ? [
                { type: 'text', text: req.systemBase, cache_control: { ...cc } },
                { type: 'text', text: req.systemSuffix },
            ]
            : [{ type: 'text', text: req.system, cache_control: { ...cc } }];
        const body = {
            model,
            max_tokens: this.maxTokensCap ? Math.min(rawMax, this.maxTokensCap) : rawMax,
            stream: true,
            system: systemBlocks,
            messages,
        };
        if (tools.length) {
            // 2026 Prompt Caching 最佳实践：在最后一个 tool 上打缓存断点（tools + system + 最近 2 条 user = 4 个断点上限），
            // 切换 Work/Chat 模式或重载 Skills 时 4K~12K token 的工具 schema 前缀仍可 100% 命中缓存
            tools[tools.length - 1].cache_control = { ...cc };
            body.tools = tools;
        }
        // Claude 4.6+ / 5 系列：adaptive thinking（Opus 5.5 思考常开，不能关）
        if (/claude-(opus|sonnet|haiku|fable|mythos)-[5-9]/.test(model)) {
            body.thinking = { type: 'adaptive', display: req.showThinking ? 'summarized' : 'omitted' };
        }
        else if (/claude-(opus|sonnet)-4-[6-9]/.test(model)) {
            body.thinking = { type: 'adaptive' };
        }
        // DeepSeek Messages API（对齐 dsh llm-deepseek/serialize.ts）：显式 thinking 与 low|high|max effort
        if (this.r.family === 'deepseek') {
            if (this.r.thinking === false || req.effort === 'off')
                body.thinking = { type: 'disabled' };
            else if (this.r.thinking === true || /deepseek-(?:v4|flash)/.test(mLow))
                body.thinking = { type: 'enabled' };
            if (body.thinking?.type !== 'disabled' && req.effort && !/^deepseek-(?:chat|reasoner)$/.test(mLow)) {
                const eff = mapDeepSeekEffort(req.effort);
                if (eff)
                    body.output_config = { effort: eff };
            }
        }
        else if (this.r.family === 'glm') {
            // 2.37.0：适配智谱 GLM-5.4 / GLM-5.3+（Loop Transformer 强制思考，不能传 disabled；支持 low/high/max，
            // 若个别中转网关不支持 output_config 或 thinking，learnFrom() 收到 400/422 会自动降级重试）
            const glmForced = isGlmForcedThinking(mLow);
            if (!glmForced && (this.r.thinking === false || req.effort === 'off'))
                body.thinking = { type: 'disabled' };
            else if (glmForced || this.r.thinking === true || /glm-(?:4\.[5-9]|[5-9])/.test(mLow))
                body.thinking = { type: 'enabled' };
            if (body.thinking?.type !== 'disabled' && req.effort && glmForced) {
                const eff = mapGlmAnthropicEffort(req.effort);
                if (eff)
                    body.output_config = { effort: eff };
            }
        }
        else if (req.effort && this.r.family === 'claude') {
            body.output_config = { effort: req.effort };
        }
        // 0.18.0 采样档：思考开启时 Anthropic / DeepSeek / GLM 推理模型不传自定义温度
        const samp = this.r.sampling;
        const dsThinkingOn = this.r.family === 'deepseek' && (body.thinking?.type === 'enabled' || /deepseek-(?:reasoner|r1)/.test(mLow));
        const glmThinkingOn = this.r.family === 'glm' && (body.thinking?.type === 'enabled' || isGlmForcedThinking(mLow));
        if (samp && !body.thinking && !dsThinkingOn && !glmThinkingOn) {
            if (samp.temperature != null)
                body.temperature = samp.temperature;
            if (samp.topP != null)
                body.top_p = samp.topP;
        }
        const merged = { ...body, ...this.r.extraBody };
        for (const k of this.dropped)
            delete merged[k];
        return merged;
    }
    async call(req, h) {
        assertImageCapability(this.r, req.messages);
        const headers = {
            'content-type': 'application/json',
            'accept': 'text/event-stream',
            'anthropic-version': '2023-06-01',
            ...this.r.headers,
        };
        if (this.r.family === 'deepseek' && req.purpose === 'compaction')
            headers['x-deepseek-harness-compact'] = '1';
        if (this.r.apiKey)
            headers['x-api-key'] = this.r.apiKey;
        if (this.r.authToken)
            headers.authorization = `Bearer ${this.r.authToken}`;
        let noImg = false;
        let noImgRetried = false;
        const usage = emptyUsage();
        let rateLimit = null;
        let blocks = [];
        let stopReason = 'end_turn';
        let refusalDetail = '';
        let emitted = false;
        // 收到 message_stop 或带 stop_reason 的 message_delta 才算这条回复真的结束；
        // 连接在中途干净地断开时（中转站 / 网络抖动），没收完的工具调用不能拿去执行
        let ended = false;
        const attempt = async () => {
            blocks = [];
            ended = false;
            emitted = false;
            stopReason = 'end_turn';
            refusalDetail = '';
            const bodyObj = this.body(req, noImg);
            const { headersTimeoutMs } = anthropicProviderTimeouts(this.r);
            const bodyText = wellFormedJSON(bodyObj); // 2.6.34：孤立代理项换成 U+FFFD，免得 400 卡死会话
            const res = await fetchWithTimeout(this.url(), { method: 'POST', headers, body: bodyText }, { timeoutMs: headersTimeoutMs, signal: req.signal, label: this.r.name || '模型服务' });
            rateLimit = parseRateLimit(res.headers) ?? rateLimit;
            if (res.ok && isHtmlResponse(res))
                throw await htmlResponseError(res, this.r.baseURL); // 0.99.36：接口地址填错时以前报“空回复”
            if (!res.ok) {
                const err = noteRequestSize(await errorFromResponse(res), bodyText);
                if ((res.status === 400 || res.status === 422) && this.learnFrom(err.message, bodyObj))
                    throw new ApiError(err.message, res.status, true, 0);
                throw err;
            }
            try {
                const ct = (res.headers?.get?.('content-type') || '').toLowerCase();
                if (/application\/(?:[a-z0-9.+-]+\+)?json\b/.test(ct))
                    await readJsonMessage(res);
                else
                    await readStream(res);
            }
            catch (e) {
                // 已经输出了内容：不再自动重试（会重复输出）
                throw emitted ? midStreamError(e, req.signal) : e;
            }
            // dsh 规范：正常结束但 0 内容块（退化空完成），透明重试且不污染对话历史
            if (ended && stopReason === 'end_turn' && !emitted && blocks.filter(Boolean).length === 0)
                throw emptyResponseError(this.r.name || 'DeepSeek');
        };
        const emitBlockText = (b) => {
            if (b._held)
                return;
            if (!req.tools?.length) {
                const delta = b.text.slice(b._sent ?? 0);
                if (delta) {
                    b._sent = b.text.length;
                    emitted = true;
                    h.onText(delta);
                }
                return;
            }
            const mi = toolMarkerIndex(b.text);
            if (mi >= 0) {
                if (mi > (b._sent ?? 0)) {
                    emitted = true;
                    h.onText(b.text.slice(b._sent ?? 0, mi));
                }
                b._sent = mi;
                b._held = true;
                return;
            }
            const p = endsWithMarkerPrefix(b.text);
            const safe = p >= 0 ? p : b.text.length;
            if (safe > (b._sent ?? 0)) {
                emitted = true;
                h.onText(b.text.slice(b._sent ?? 0, safe));
                b._sent = safe;
            }
        };
        /** 2.6.72：兼容忽略 stream:true、直接返回整包 application/json 的 Anthropic 兼容中转网关或本机代理 */
        const readJsonMessage = async (res) => {
            const raw = await res.text();
            let d;
            try {
                d = JSON.parse(raw);
            }
            catch {
                throw new ApiError('模型服务返回了无效 JSON 响应', res.status || 0, false);
            }
            if (d?.error) {
                const type = String(d.error?.type ?? d.error?.code ?? '');
                throw errorFromProvider(d.error, Number(d.error?.status ?? res.status ?? 0), { retryable: !type || /overloaded|api_error|rate_limit|server_error|timeout/i.test(type) });
            }
            const u = d?.usage ?? {};
            usage.input = u.input_tokens ?? 0;
            usage.cacheRead = u.cache_read_input_tokens ?? 0;
            usage.cacheWrite = u.cache_creation_input_tokens ?? 0;
            usage.output = u.output_tokens ?? 0;
            const rawBlocks = Array.isArray(d?.content) ? d.content : [];
            for (const item of rawBlocks) {
                if (!item || typeof item !== 'object')
                    continue;
                if (item.type === 'thinking') {
                    const t = String(item.thinking ?? '');
                    if (t) {
                        emitted = true;
                        h.onThinking(t);
                    }
                    blocks.push({ type: 'thinking', thinking: t, ...(item.signature ? { signature: item.signature } : {}) });
                }
                else if (item.type === 'redacted_thinking') {
                    blocks.push({ ...item });
                }
                else if (item.type === 'text') {
                    const b = { type: 'text', text: String(item.text ?? ''), _sent: 0, _held: false };
                    emitBlockText(b);
                    blocks.push(b);
                }
                else if (item.type === 'tool_use' || item.type === 'server_tool_use') {
                    const id = (!item.id || blocks.some(x => x?.type === 'tool_use' && x.id === item.id)) ? newCallId() : item.id;
                    const inp = item.input && typeof item.input === 'object' && !Array.isArray(item.input) ? item.input : {};
                    if (item.type === 'tool_use' && item.name)
                        h.onToolInput?.({ id, name: item.name, json: JSON.stringify(inp) });
                    blocks.push({ ...item, id, input: inp });
                }
                else {
                    blocks.push({ ...item });
                }
            }
            if (d?.stop_reason === 'refusal') {
                stopReason = 'content_filter';
                const exp = d.stop_details?.explanation;
                if (typeof exp === 'string' && exp.trim())
                    refusalDetail = exp.trim();
            }
            else if (d?.stop_reason) {
                stopReason = normalizeStopReason(d.stop_reason);
            }
            else {
                stopReason = blocks.some(b => b?.type === 'tool_use') ? 'tool_use' : 'end_turn';
            }
            ended = true;
        };
        const readStream = async (res) => {
            const { idleMs } = anthropicProviderTimeouts(this.r);
            const thinkGuard = createStreamRepeatGuard();
            const textGuard = createStreamRepeatGuard();
            const isKeepAlive = (ev) => ev.event === 'ping' || /^\s*\{\s*"type"\s*:\s*"ping"\s*\}\s*$/.test(ev.data);
            for await (const ev of sse(res, req.signal, { idleMs, isKeepAlive })) {
                let d;
                try {
                    d = JSON.parse(ev.data);
                }
                catch {
                    continue;
                }
                // 0.99.48：DeepSeek 文档——开始生成前超时会发一个没有事件名、也没有 type 的 {"error":{…}} 帧然后断开。
                // 以前被忽略，只剩一句“回复没收完整”自动重试，真正的原因丢了；现在按错误处理（还没输出过才重试）
                if (!d?.type && d?.error) {
                    const type = String(d.error?.type ?? d.error?.code ?? '');
                    throw errorFromProvider(d.error, Number(d.error?.status ?? 0), { retryable: !emitted && (!type || /overloaded|api_error|rate_limit|server_error|timeout/i.test(type)) });
                }
                switch (d.type) {
                    case 'message_start': {
                        const u = d.message?.usage ?? {};
                        usage.input = u.input_tokens ?? 0;
                        usage.cacheRead = u.cache_read_input_tokens ?? 0;
                        usage.cacheWrite = u.cache_creation_input_tokens ?? 0;
                        usage.output = u.output_tokens ?? 0;
                        break;
                    }
                    case 'content_block_start': {
                        const b = { ...d.content_block };
                        if (b.type === 'tool_use' || b.type === 'server_tool_use')
                            b._json = '';
                        // 0.99.30：兼容接口偶尔给空 id 或同一回复里重复的 id —— 换新的，免得结果对不上、下一轮被拒
                        if (b.type === 'tool_use' && (!b.id || blocks.some(x => x?.type === 'tool_use' && x.id === b.id)))
                            b.id = newCallId();
                        if (b.type === 'text') {
                            b.text = b.text ?? '';
                            b._sent = 0;
                            b._held = false;
                            if (b.text)
                                emitBlockText(b);
                        }
                        blocks[d.index] = b;
                        break;
                    }
                    case 'content_block_delta': {
                        const b = blocks[d.index];
                        const dl = d.delta ?? {};
                        if (!b)
                            break;
                        if (dl.type === 'text_delta') {
                            b.text += dl.text;
                            emitBlockText(b);
                            const rep = textGuard.push(dl.text);
                            if (rep)
                                throw streamRepeatError('text', rep, emitted);
                        }
                        else if (dl.type === 'input_json_delta') {
                            b._json += dl.partial_json;
                            // 0.99.8：参数还在流时就让界面显示草稿卡（只预览，不执行）
                            if (b.type === 'tool_use' && dl.partial_json)
                                h.onToolInput?.({ id: b.id, name: b.name, json: b._json });
                        }
                        else if (dl.type === 'thinking_delta') {
                            b.thinking = (b.thinking ?? '') + dl.thinking;
                            if (dl.thinking) {
                                emitted = true;
                                h.onThinking(dl.thinking);
                                const rep = thinkGuard.push(dl.thinking);
                                if (rep)
                                    throw streamRepeatError('thinking', rep, emitted);
                            }
                        }
                        else if (dl.type === 'signature_delta') {
                            b.signature = (b.signature ?? '') + dl.signature;
                        }
                        else if (dl.type === 'citations_delta') {
                            ;
                            (b.citations ??= []).push(dl.citation);
                        }
                        break;
                    }
                    case 'content_block_stop': {
                        finalizeToolInput(blocks[d.index]);
                        break;
                    }
                    case 'message_stop':
                        ended = true;
                        break;
                    case 'message_delta': {
                        if (d.delta?.stop_reason) {
                            // dsh 规范：DeepSeek Messages 的 refusal 停止原因归类为 content_filter 并保留原因说明
                            if (d.delta.stop_reason === 'refusal') {
                                stopReason = 'content_filter';
                                const exp = d.delta.stop_details?.explanation;
                                if (typeof exp === 'string' && exp.trim())
                                    refusalDetail = exp.trim();
                            }
                            else {
                                // 0.99.48：GLM 的 sensitive / network_error、Claude 和 GLM 的 model_context_window_exceeded 也认
                                stopReason = normalizeStopReason(d.delta.stop_reason);
                            }
                            ended = true;
                        }
                        const u = d.usage ?? {};
                        if (u.output_tokens != null)
                            usage.output = u.output_tokens;
                        if (u.input_tokens != null)
                            usage.input = u.input_tokens;
                        if (u.cache_read_input_tokens != null)
                            usage.cacheRead = u.cache_read_input_tokens;
                        if (u.cache_creation_input_tokens != null)
                            usage.cacheWrite = u.cache_creation_input_tokens;
                        break;
                    }
                    case 'error': {
                        const type = String(d.error?.type ?? 'error');
                        const status = Number(d.error?.status ?? 0);
                        // 已经输出了内容就不再重试，避免重复；同时保留余额/额度/风控/限流分类
                        throw errorFromProvider(d.error ?? d, status, { retryable: !emitted && /overloaded|api_error|rate_limit|server_error/i.test(type) });
                    }
                }
            }
        };
        const result = () => {
            if (ended) {
                // 2.6.12：漏发 content_block_stop 的网关 —— 工具块在这里补一次收尾（否则参数不解析、_json 漏进历史）
                blocks.forEach(finalizeToolInput);
                const live = blocks.filter(Boolean);
                const hasNativeTools = live.some(b => b.type === 'tool_use');
                const recovered = [];
                const clean = [];
                for (const b of live) {
                    if (b.type === 'text') {
                        const sent = b._sent ?? b.text.length;
                        const held = Boolean(b._held);
                        const tail = b.text.slice(sent);
                        let parsed = [];
                        // DeepSeek V4 / 兼容 Messages 接口偶发正文泄漏 XML / 文本工具调用：自动回收为标准 tool_use
                        if (!hasNativeTools && stopReason === 'end_turn' && held && req.tools?.length)
                            parsed = extractTextToolCalls(tail, req.knownTools?.length ? [...req.tools, ...req.knownTools] : req.tools);
                        if (parsed.length) {
                            const kept = b.text.slice(0, sent).trimEnd();
                            if (kept)
                                clean.push({ type: 'text', text: kept });
                            for (const c of parsed)
                                recovered.push({ type: 'tool_use', id: newCallId(), name: c.name, input: c.input });
                        }
                        else {
                            if (tail) {
                                emitted = true;
                                h.onText(tail);
                            }
                            const copy = { ...b };
                            delete copy._sent;
                            delete copy._held;
                            clean.push(copy);
                        }
                    }
                    else {
                        clean.push(b);
                    }
                }
                if (recovered.length) {
                    clean.push(...recovered);
                    stopReason = 'tool_use';
                }
                // 0.99.49：调用写进了思考块、正文又是空的 —— 告诉模型写错了地方（同 openai.js）
                const inReasoning = !clean.some(b => b.type === 'tool_use' || (b.type === 'text' && b.text.trim()))
                    && clean.some(b => b.type === 'thinking' && toolMarkerIndex(String(b.thinking ?? '')) >= 0);
                return { content: clean, stopReason, usage, rateLimit, ...(refusalDetail ? { refusalDetail } : {}), ...(inReasoning ? { unreadToolMarkup: { where: 'reasoning' } } : {}) };
            }
            // 没收到结束事件就断开：只留已经输出的文字，工具调用一个都不执行（可能没收全），交给上层自动重试这一轮
            return { content: blocks.filter(b => b?.type === 'text' && (b._held ? b.text.slice(0, b._sent ?? 0) : b.text)).map(b => ({ type: 'text', text: b._held ? b.text.slice(0, b._sent ?? 0) : b.text })), stopReason: 'incomplete', usage, rateLimit };
        };
        try {
            await withRetry(attempt, req.signal, h.onRetry);
        }
        catch (e) {
            if (isAbort(e, req.signal)) {
                // 被用户打断：只保留已生成的文本
                const partial = blocks.filter(b => b?.type === 'text' && b.text).map(b => ({ type: 'text', text: b.text }));
                return { content: partial, stopReason: 'aborted', usage, rateLimit };
            }
            assertImageFallbackAllowed(this.r, e, req.messages);
            // 服务端嫌图片不支持（能力表把这个模型标成会看图、其实不会）：去掉图片重试一次，别整轮失败
            if (!emitted && !noImgRetried && isImageReject(e) && hasImages(req.messages)) {
                noImgRetried = true;
                noImg = true;
                h.onRetry?.(1, 0, '当前模型看不了图，去掉图片后重试这一步');
                await withRetry(attempt, req.signal, h.onRetry);
                return result();
            }
            throw e;
        }
        return result();
    }
}
/** 换到 DeepSeek 时，别家留下的工具调用消息补的占位思考（0.99.37） */
export const FOREIGN_THINKING = '(This step was taken by a different model earlier in the session; its reasoning was not kept.)';
/** 内部消息 → Anthropic / DeepSeek Messages 请求格式（对齐 dsh llm-deepseek/serialize.ts） */
export function toAnthropic(messages, model, o = {}) {
    const claude = o.claude ?? /claude/.test(model);
    const deepseek = o.family === 'deepseek' || (!claude && /deepseek/i.test(model ?? ''));
    // 0.99.27：mcp_tool_use 这类别家专用块换成文字（否则换模型后 422），服务端工具块只给原模型
    // 0.99.30：别家生成的工具 id（Kimi 的 functions.Read:0）改成合规且不重复的，配对结果跟着改
    const portable = portableToolIds(normalize(portableMessages(messages, model)), { pattern: ANTHROPIC_TOOL_ID, maxLen: 64, unique: true, prefix: 'toolu_', names: true });
    const out = portable.map(m => {
        let content = m.content.map(b => ({ ...b }));
        if (m.role === 'assistant' && m.model !== model) {
            // 其他模型产生的 thinking 签名对当前模型无效（dsh replay.ts：跨模型丢弃 replay）
            content = content.filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking');
        }
        if (m.role === 'assistant') {
            // 省略空文本块，确保历史 tool_use.input 为合法 JSON 对象（dsh serialize.ts）
            content = content
                .filter(b => !(b.type === 'text' && !b.text))
                .map(b => (b.type === 'tool_use' && (!b.input || typeof b.input !== 'object' || Array.isArray(b.input)) ? { ...b, input: {} } : b));
            // Claude 只认带签名的思考；DeepSeek 按 dsh 规范只在原样存在 signature 时附带；GLM 兼容接口补空签名
            if (claude)
                content = content.filter(b => !(b.type === 'thinking' && !b.signature));
            else if (deepseek) {
                content = content.map(b => {
                    if (b.type !== 'thinking')
                        return b;
                    const copy = { type: 'thinking', thinking: b.thinking ?? '' };
                    if (typeof b.signature === 'string' && b.signature.length > 0)
                        copy.signature = b.signature;
                    return copy;
                });
                // 0.99.37（DeepSeek Anthropic 接口文档：思考模式下要把 assistant 的 thinking 原样传回，没传就按工具调用 id
                // 去找，找不到 400）：会话中途从 GLM 等别家换到 DeepSeek（手动切换，或余额用完自动换备用）时，
                // 别家的工具调用没有 DeepSeek 的思考、id 也不是它发的 —— 补一段占位思考，不让它去找。它自己的消息不动（缓存不变）。
                if (o.deepseekThinking !== false && m.model !== model && content.some(b => b.type === 'tool_use') && !content.some(b => b.type === 'thinking'))
                    content.unshift({ type: 'thinking', thinking: FOREIGN_THINKING });
            }
            else
                content = content.map(b => (b.type === 'thinking' && !b.signature ? { ...b, signature: '' } : b));
        }
        else if (m.role === 'user') {
            // dsh serialize.ts：同一条 user 消息中 tool_result 必须排在普通文本 / 图片之前
            const results = content.filter(b => b.type === 'tool_result');
            if (results.length && results.length < content.length)
                content = [...results, ...content.filter(b => b.type !== 'tool_result')];
        }
        if (o.vision === false)
            content = content.map(b => stripImages(b));
        if (!content.length)
            content = [{ type: 'text', text: '(empty)' }];
        return { role: m.role, content };
    });
    capImages(out); // 0.99.34：超大 / 超张数的图换成说明，免得整条请求被拒（只改这次请求）
    if (out.length && out[0].role !== 'user')
        out.unshift({ role: 'user', content: [{ type: 'text', text: '(conversation continued)' }] });
    // 最后两条 user 消息打缓存断点，配合 system 断点实现增量缓存（DeepSeek / GLM 会忽略）
    let marks = 0;
    for (let i = out.length - 1; i >= 0 && marks < 2; i--) {
        const m = out[i];
        if (m.role !== 'user')
            continue;
        const last = m.content[m.content.length - 1];
        if (last && CACHEABLE.has(last.type)) {
            last.cache_control = o.cacheControl ? { ...o.cacheControl } : { type: 'ephemeral' };
            marks++;
        }
    }
    return out;
}
/** 不能看图的模型：图片换成文字说明 */
function stripImages(b) {
    if (b.type === 'image')
        return { type: 'text', text: NO_IMAGE };
    if (b.type === 'tool_result' && Array.isArray(b.content) && b.content.some((x) => x.type === 'image')) {
        return { ...b, content: b.content.map((x) => (x.type === 'image' ? { type: 'text', text: NO_IMAGE } : x)) };
    }
    return b;
}
