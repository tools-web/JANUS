import { createStreamRepeatGuard, emptyResponseError, emptyUsage, errorFromResponse, errorFromProvider, fetchWithTimeout, htmlResponseError, isHtmlResponse, hasImages, isAbort, isImageReject, midStreamError, normalize, parseRateLimit, portableMessages, portableToolIds, repairToolPairs, capImages, noteRequestSize, normalizeStopReason, sse, streamRepeatError, withRetry, wellFormedJSON, ApiError, NO_IMAGE, } from './common.js';
import { endsWithMarkerPrefix, extractBareToolCalls, extractTextToolCalls, parseToolArgs, toolMarkerIndex } from './toolparse.js';
import { splitClosedThink, thinkSplitter } from './think.js';
/** 服务 / 模型不支持原生工具调用时的报错（Ollama：does not support tools；llama.cpp 没开 --jinja：tools param requires --jinja） */
// 0.99.49：LM Studio / llama.cpp 按工具定义生成语法失败（工具多、结构复杂时）—— 改用文本方式调用工具（不再要它生成语法）
const TOOLS_UNSUPPORTED = /failed to parse grammar|unable to generate (?:a )?parser for (?:this )?template|error (?:parsing|compiling) (?:the )?grammar|does not support tools|tools? (?:are |is )?not supported|not support(?:ed)? (?:for )?(?:tools|tool[_ ]?calls?|function[_ ]?call(?:ing|s)?)|tools? param(?:eter)? requires|--jinja|function[_ ]?calling is not (?:enabled|supported)|unsupported (?:parameter|field)[^.]{0,40}\btools\b/i;
/** 内部实现说明 */
export function textToolProtocol(tools) {
    const lines = tools.map(t => `- ${t.name}: ${String(t.description ?? '').split('\n')[0].slice(0, 200)}\n  arguments schema: ${JSON.stringify(t.schema ?? { type: 'object' })}`);
    return `\n\n# Tool calling\nThis endpoint has no native tool calling, so call tools by writing blocks exactly like this:\n<tool_call>\n{"name": "Read", "arguments": {"file_path": "README.md"}}\n</tool_call>\nYou may write several blocks in one reply. Stop right after your last block: each result comes back in the next message as <tool_response name="…">…</tool_response>. When you need no tool, just answer normally. Available tools:\n${lines.join('\n')}`;
}
/** 内部实现说明 */
const FINISH_ALIAS = { eos: 'stop', eos_token: 'stop', end_turn: 'stop', stop_sequence: 'stop', tool_use: 'tool_calls', max_tokens: 'length' };
import { requestedServiceTier, serviceTierResult } from '../service-tier.js';
import { isAstra63, officialAstra, usesAstraResponses } from '../astra.js';
import { assertImageCapability, assertImageFallbackAllowed } from '../image-policy.js';
import { ensureLocalEngine, isLocalRuntime, isManagedLocalIntegration } from '../local-provider.js';
function finalizeRequest(body, r, req, selection, responses) {
    if (body.model !== r.model)
        throw new ApiError('extraBody 不能替换已选择的模型；请在模型设置中切换模型。', 0, false);
    if (body.service_tier != null && body.service_tier !== selection.tier && !(body.service_tier === 'fast' && selection.tier === 'priority'))
        throw new ApiError('extraBody 不能覆盖已选择的处理档位；请显式选择 Standard 或 Fast。', 0, false);
    if (selection.applied) body.service_tier = selection.tier;
    else delete body.service_tier;
    const astra = officialAstra(r);
    if (astra) {
        if (!responses && body.tools?.length)
            throw new ApiError(`${astra.label} 的工具调用必须使用 Responses API，请更改该模型的 API 模式。`, 0, false);
        const effort = responses ? body.reasoning?.effort : body.reasoning_effort;
        if ([req.effort, effort].some(value => value != null && !astra.efforts.includes(value)))
            throw new ApiError(`${astra.label} 思考力度仅支持 ${astra.efforts.join('、')}，不支持 none。`, 0, false);
        for (const key of ['temperature', 'top_p', 'top_logprobs', 'logprobs']) delete body[key];
        if (Array.isArray(body.include)) body.include = body.include.filter(x => x !== 'message.output_text.logprobs');
    }
    return body;
}
/** 这些家族的思考模式要求把 reasoning_content 原样传回（带工具时缺了会 400） */
const PASSBACK = ['deepseek', 'glm', 'kimi'];
/** 这些家族不认识消息里的 reasoning_content（Gemini 的兼容端点、Mistral 对多余字段会直接 400/422） */
const NO_REASONING_ECHO = ['openai', 'grok', 'gemini', 'mistral'];
/** 服务报 400/422 并点名这些参数时，去掉重试并记住（兼容没见过的 OpenAI 兼容服务） */
const DROPPABLE = ['reasoning_effort', 'thinking', 'enable_thinking', 'tool_stream', 'temperature', 'top_p', 'parallel_tool_calls', 'max_completion_tokens', 'max_tokens', 'prompt_cache_key', 'cache_prompt', 'reasoning_budget_tokens'];
/** Gemini 3 多轮工具调用要把 thought signature 原样传回：按工具调用 id 记在内存里 */
const SIGS = new Map();
function rememberSig(id, extra) {
    SIGS.set(id, extra);
    if (SIGS.size > 4000)
        SIGS.delete(SIGS.keys().next().value);
}
/** Mistral 要求工具调用 id 是 9 位字母数字；别家生成的 id（toolu_…、call_…）稳定映射过去 */
function mistralId(id) {
    if (/^[A-Za-z0-9]{9}$/.test(id))
        return id;
    let a = 2166136261, b = 5381;
    for (let i = 0; i < id.length; i++) {
        const c = id.charCodeAt(i);
        a = Math.imul(a ^ c, 16777619) >>> 0;
        b = (Math.imul(b, 33) + c) >>> 0;
    }
    return (a.toString(36) + b.toString(36) + '000000000').slice(0, 9);
}
/** solo 的思考力度（low…max）→ 各家的取值 */
function mapEffort(family, effort) {
    if (family === 'openai')
        return effort === 'low' ? 'low' : effort === 'medium' ? 'medium' : 'high';
    // DeepSeek / GLM：low | high | max 思考力度映射
    return effort === 'low' ? 'low' : (effort === 'max' || effort === 'xhigh') ? 'max' : 'high';
}
/**
 * 0.99.26：llama.cpp 风格的 timings → { decodeTps, prefillTps, reused, prompt }（Strata 的 cache_n = 复用了的前缀 token）。
 * 字段缺的就不填；全都没有返回 null。
 */
/**
 * 2.6.27：本机模型服务没在运行（连接被拒）时，告诉你具体怎么把它开起来——以前只说「检查 baseURL、服务是否启动」。
 * Strata 由桌面端自动拉起（ensureLocalEngine），这里不重复。
 */
export function localServerHint(r, e) {
    if (!(e instanceof ApiError) || !isLocalRuntime(r) || isManagedLocalIntegration(r) || !/ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(e.message))
        return e;
    let port = '';
    try { port = new URL(r.baseURL).port; } catch { }
    const how = port === '1234'
        ? 'LM Studio：打开 LM Studio，在开发者页（Developer）点 Start Server，或在终端运行 lms server start（并加载模型）'
        : port === '1235'
            ? 'Basalt：打开 Basalt Launcher 启动服务，或在设置中添加「Basalt 本地模型」预设由 JANUS 直接拉起'
            : port === '11434'
                ? 'Ollama：运行 ollama serve（或打开 Ollama 应用）'
                : 'Basalt 启动 Basalt Launcher 或 basalt serve；LM Studio 在开发者页点 Start Server（lms server start）；Ollama 运行 ollama serve；llama.cpp 启动 llama-server';
    const out = new ApiError(`本机模型服务没在运行（${r.baseURL} 连接被拒绝）。${how}，然后再发一次。`, 0, false);
    out.cause = e;
    return out;
}
export function speedOf(t, u) {
    const src = t && typeof t === 'object' ? t : {};
    const num = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
    const pos = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
    const decodeTps = num(src.predicted_per_second)
        ?? num(src.tokens_per_second)
        ?? (pos(src.predicted_n) !== undefined && pos(src.predicted_ms) !== undefined ? src.predicted_n / (src.predicted_ms / 1000) : undefined)
        ?? (pos(src.eval_count) !== undefined && pos(src.eval_duration) !== undefined ? src.eval_count / (src.eval_duration / 1e9) : undefined);
    const prefillTps = num(src.prompt_per_second)
        ?? (pos(src.prompt_n) !== undefined && pos(src.prompt_ms) !== undefined ? src.prompt_n / (src.prompt_ms / 1000) : undefined)
        ?? (pos(src.prompt_eval_count) !== undefined && pos(src.prompt_eval_duration) !== undefined ? src.prompt_eval_count / (src.prompt_eval_duration / 1e9) : undefined);
    const reused = num(src.cache_n) ?? num(u?.prompt_tokens_details?.cached_tokens) ?? num(u?.prompt_cache_hit_tokens);
    const prompt = num(u?.prompt_tokens)
        ?? (num(src.prompt_n) !== undefined && reused !== undefined ? src.prompt_n + reused : undefined)
        ?? num(src.prompt_eval_count);
    if (decodeTps === undefined && prefillTps === undefined && reused === undefined)
        return null;
    return { ...(decodeTps !== undefined ? { decodeTps: Math.round(decodeTps) } : {}), ...(prefillTps !== undefined ? { prefillTps: Math.round(prefillTps) } : {}),
        ...(reused !== undefined ? { reused } : {}), ...(prompt !== undefined ? { prompt } : {}) };
}
/** 2.6.71：兼容各家 OpenAI 兼容服务端/本机推理引擎的思考字段（reasoning_content / reasoning / thinking / reasoning_details） */
export function extractReasoningDelta(obj) {
    if (!obj || typeof obj !== 'object')
        return '';
    const direct = obj.reasoning_content ?? obj.reasoning ?? obj.thinking;
    if (typeof direct === 'string' && direct)
        return direct;
    if (Array.isArray(obj.reasoning_details)) {
        let out = '';
        for (const item of obj.reasoning_details) {
            if (typeof item === 'string') out += item;
            else if (typeof item?.text === 'string') out += item.text;
            else if (typeof item?.summary === 'string') out += item.summary;
        }
        if (out) return out;
    }
    return '';
}
/** 2.6.71：合并流式 tool_calls 增量；修复 Ollama / LM Studio / llama.cpp 多工具并行时复用 index:0 导致 JSON 拼接损坏的问题 */
export function mergeToolCallDelta(calls, byIndex, tc) {
    if (!tc || typeof tc !== 'object')
        return null;
    const hasIdx = tc.index != null;
    let slot = hasIdx ? (byIndex.get(tc.index) ?? calls[tc.index]) : calls.find(c => c && c.id && c.id === tc.id);
    const collides = slot && (
        (tc.id && slot.id && tc.id !== slot.id)
        || (tc.function?.name && slot.name && tc.function.name !== slot.name && slot.args.trim().endsWith('}'))
    );
    if (!slot || collides) {
        slot = { id: '', name: '', args: '' };
        if (hasIdx && !collides && !calls[tc.index])
            calls[tc.index] = slot;
        else
            calls.push(slot);
        if (hasIdx)
            byIndex.set(tc.index, slot);
    }
    if (tc.id && !slot.id)
        slot.id = tc.id;
    if (tc.function?.name && !slot.name)
        slot.name = tc.function.name;
    if (tc.extra_content && !slot.extra)
        slot.extra = tc.extra_content;
    const a = tc.function?.arguments;
    if (a != null)
        slot.args += typeof a === 'string' ? a : JSON.stringify(a);
    return slot;
}
/** 0.99.23：Strata 各思考档位的默认思考预算（token；没有的档不设） */
export const STRATA_THINK_BUDGET = { low: 2048, medium: 4096 };
/** solo 的思考力度 → Strata 的四档（xhigh / max 没有更高档，按 high） */
export function strataEffort(effort) {
    return effort === 'low' ? 'low' : effort === 'medium' ? 'medium' : effort === 'off' || effort === 'none' ? 'none' : 'high';
}
/** 2.9.0：solo 的思考力度 → Basalt 的五档（支持 none | low | medium | high | max） */
export function basaltEffort(effort) {
    if (effort === 'off' || effort === 'none') return 'none';
    if (effort === 'low' || effort === 'medium' || effort === 'high') return effort;
    if (effort === 'xhigh' || effort === 'max') return 'max';
    return 'high';
}
function configuredEffort(r, effort) {
    const allowed = r.capabilities?.reasoningEfforts;
    if (effort && Array.isArray(allowed) && !allowed.includes(effort))
        throw new ApiError(`模型 ${r.model} 的能力配置不支持思考力度 ${effort}；可选：${allowed.join(', ') || '无'}`, 0, false);
    return effort;
}
function responseEffort(r, effort) {
    if (r.capabilities?.reasoning === false || !effort)
        return undefined;
    if (r.capabilities?.reasoning === true || Array.isArray(r.capabilities?.reasoningEfforts))
        return configuredEffort(r, effort);
    if (usesAstraResponses(r))
        return effort; // Retain the existing Astra effort; do not silently downgrade xhigh/max.
    if (r.family === 'openai' && /^(o[1-9]|gpt-5)/i.test(r.model))
        return mapEffort('openai', effort);
    return undefined;
}
function throwIfAborted(signal) {
    if (signal?.aborted)
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
}
/** 按模型家族追加的请求参数 */
export function requestExtras(r, req) {
    const out = {};
    const m = r.model.toLowerCase();
    // 0.99.14：Strata 本机服务认 reasoning_effort = none | low | medium | high（别的值整条请求 400）。
    // 它把思考力度写在提示词最后一小段（effort_end），所以每轮换力度也不打断前面的 KV 缓存。
    // 以前本地 Qwen 只走下面的 qwen 分支，设置里的「思考力度」根本没传过去，每轮都按默认（最长）思考。
    if (r.integration === 'strata' || r.integration === 'basalt') {
        if (r.thinking === false || req.effort === 'off')
            out.reasoning_effort = 'none';
        else if (req.effort)
            out.reasoning_effort = r.integration === 'basalt' ? basaltEffort(req.effort) : strataEffort(req.effort);
        // 0.99.23 + 2.9.0：思考预算（Strata / Basalt 到点会收尾思考接着回答，KV 缓存照样复用）
        const budget = typeof r.thinkingBudget === 'number' ? r.thinkingBudget : STRATA_THINK_BUDGET[out.reasoning_effort];
        if (budget > 0 && out.reasoning_effort !== 'none')
            out.reasoning_budget_tokens = budget;
        if (r.integration === 'strata' && req.oneShot)
            out.strata_checkpoint = false;
        return out;
    }
    if (r.family === 'deepseek') {
        if (r.thinking === false || req.effort === 'off')
            out.thinking = { type: 'disabled' };
        else {
            if (r.thinking === true && /deepseek-(?:chat|v3|v4|flash)/.test(m))
                out.thinking = { type: 'enabled' };
            if (req.effort && !/^deepseek-(?:chat|reasoner)$/.test(m))
                out.reasoning_effort = mapEffort('deepseek', req.effort);
        }
    }
    else if (r.family === 'glm') {
        const forced = /glm-(?:5[.-][3-9]|[6-9])/.test(m); // GLM-5.3 / GLM-5.4 起思考不能关
        if (r.thinking === false && !forced)
            out.thinking = { type: 'disabled' };
        else if (/glm-(?:4\.[5-9]|[5-9])/.test(m)) {
            // 保留式思考：多步工具调用时把之前的思考接着用
            out.thinking = /glm-(?:4\.[7-9]|[5-9])/.test(m) ? { type: 'enabled', clear_thinking: false } : { type: 'enabled' };
            if (req.effort && forced)
                out.reasoning_effort = mapEffort('glm', req.effort);
        }
        if (req.tools.length && /glm-(?:4\.[6-9]|[5-9])/.test(m))
            out.tool_stream = true;
    }
    else if (r.family === 'openai') {
        if (req.effort && r.capabilities?.reasoning !== false && (isAstra63(r) || r.capabilities?.reasoning === true || Array.isArray(r.capabilities?.reasoningEfforts)))
            out.reasoning_effort = configuredEffort(r, req.effort);
        else if (req.effort && r.capabilities?.reasoning !== false && /^(o[1-9]|gpt-5)/.test(m))
            out.reasoning_effort = mapEffort('openai', req.effort);
    }
    else if (r.family === 'qwen') {
        if (r.thinking !== undefined)
            out.enable_thinking = r.thinking;
    }
    else if (r.family === 'grok') {
        // grok-4 系固定思考，传 reasoning_effort 会报错；只有 grok-3-mini 支持 low | high
        if (req.effort && /grok-3-mini/.test(m))
            out.reasoning_effort = req.effort === 'low' ? 'low' : 'high';
    }
    else if (r.family === 'gemini') {
        if (/gemini-(2\.5|[3-9])/.test(m)) {
            if (r.thinking === false && /flash/.test(m))
                out.reasoning_effort = 'none';
            else if (req.effort)
                out.reasoning_effort = req.effort === 'low' ? 'low' : req.effort === 'medium' ? 'medium' : 'high';
        }
    }
    return out;
}

/** Convert Solo's message/tool history to the Responses API input item format. */
export function toResponses(system, messages, o = {}) {
    const input = [];
    // Do not merge assistant turns from different models: reasoning state belongs to its originating service.
    // 0.99.27 别家专用块换成文字；0.99.30 别家的工具 id 去重、限长（配对的输出跟着改）
    const repaired = portableToolIds(repairToolPairs(portableMessages(messages, o.model), { allowLeadingToolResults: o.strictToolPairs !== true }), { maxLen: 64, unique: true, prefix: 'call_', names: true });
    capImages(repaired); // 0.99.44
    for (const m of repaired) {
        if (m.role === 'assistant') {
            let text = '';
            let phase;
            const flush = () => {
                if (text)
                    input.push({ role: 'assistant', content: [{ type: 'output_text', text }], ...(phase ? { phase } : {}) });
                text = '';
                phase = undefined;
            };
            for (const b of m.content) {
                if (b.type === 'text')
                    text += b.text;
                else if (b.type === 'thinking' && b._responses && m.model === o.model && b._responses.model === o.model
                    && b._responses.baseURL === o.baseURL && b._responses.profile === o.profile) {
                    flush();
                    const item = b._responses.item;
                    if (item?.type === 'reasoning')
                        input.push(structuredClone(item));
                    else if (item?.type === 'message_phase')
                        phase = item.phase;
                }
                else if (b.type === 'tool_use') {
                    flush();
                    input.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: JSON.stringify(b.input ?? {}) });
                }
            }
            flush();
            continue;
        }
        let parts = [];
        const flush = () => {
            if (parts.length)
                input.push({ role: 'user', content: parts });
            parts = [];
        };
        for (const b of m.content) {
            if (b.type === 'tool_result') {
                flush();
                const c = b.content;
                const images = typeof c === 'string' ? [] : c.filter(x => x.type === 'image');
                const output = typeof c === 'string' ? c : c.filter(x => x.type === 'text').map(x => x.text).join('\n')
                    + (images.length ? o.vision === false ? `\n${NO_IMAGE}` : '\n(工具返回的图片见下一条用户消息)' : '');
                input.push({ type: 'function_call_output', call_id: b.tool_use_id, output: `${b.is_error ? 'Error: ' : ''}${output || '(empty)'}` });
                // Keep function output textual for older compatible endpoints; transmit its images as user input.
                if (o.vision !== false)
                    for (const img of images)
                        parts.push({ type: 'input_image', image_url: `data:${img.source.media_type};base64,${img.source.data}`, detail: 'auto' });
            }
            else if (b.type === 'text')
                parts.push({ type: 'input_text', text: b.text });
            else if (b.type === 'image')
                parts.push(o.vision === false
                    ? { type: 'input_text', text: NO_IMAGE }
                    : { type: 'input_image', image_url: `data:${b.source.media_type};base64,${b.source.data}`, detail: 'auto' });
        }
        flush();
    }
    return { instructions: system, input };
}

function responseTools(tools) {
    return tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.schema, strict: false }));
}

function responsesUrl(baseURL) {
    return `${baseURL.replace(/\/$/, '')}/responses`;
}

function responseOutput(response, r) {
    const content = [];
    const calls = [];
    const incomplete = response?.status === 'incomplete';
    const incompleteReason = response?.incomplete_details?.reason;
    const truncated = incomplete && incompleteReason === 'max_output_tokens';
    const contentFiltered = incomplete && incompleteReason === 'content_filter';
    const state = item => ({ type: 'thinking', thinking: '', _responses: { model: r.model, baseURL: r.baseURL, profile: r.name, item: structuredClone(item) } });
    for (const item of response?.output ?? []) {
        if (item.type === 'message') {
            let text = '';
            for (const part of item.content ?? []) {
                if (part.type === 'output_text' && part.text)
                    text += part.text;
                else if (part.type === 'refusal' && part.refusal)
                    text += part.refusal;
            }
            if (text) {
                if (item.phase)
                    content.push(state({ type: 'message_phase', phase: item.phase }));
                content.push({ type: 'text', text });
            }
        }
        else if (item.type === 'reasoning') {
            const block = state(item);
            block.thinking = (item.summary ?? []).filter(p => p.type === 'summary_text').map(p => p.text ?? '').join('');
            content.push(block);
        }
        else if (item.type === 'function_call' && !incomplete) {
            calls.push(item);
            const args = item.arguments ?? '{}';
            content.push({ type: 'tool_use', id: item.call_id || newCallId(), name: item.name, input: parseToolArgs(args) ?? { __invalid_json: args } });
        }
    }
    const usage = response?.usage ?? {};
    const cached = usage.input_tokens_details?.cached_tokens ?? 0;
    return {
        content,
        stopReason: truncated ? 'max_tokens' : contentFiltered ? 'content_filter' : incomplete ? 'incomplete' : calls.length ? 'tool_use' : 'end_turn',
        usage: { input: Math.max(0, (usage.input_tokens ?? 0) - cached), output: usage.output_tokens ?? 0, cacheRead: cached, cacheWrite: 0 },
    };
}

/** Responses transport, selected by the existing Astra route or an explicit service capability. */
export class OpenAIResponsesProvider {
    r;
    dropped = new Set();
    constructor(r) { this.r = r; }
    async call(req, h) {
        assertImageCapability(this.r, req.messages);
        if (isManagedLocalIntegration(this.r)) await ensureLocalEngine(this.r, { signal: req.signal, onStatus: text => h?.onRetry?.(0, 0, text) });
        const selection = requestedServiceTier(this.r, req);
        const headers = { 'content-type': 'application/json', 'accept': 'text/event-stream', ...this.r.headers };
        if (this.r.integration === 'basalt' && req.cacheKey) {
            headers['x-session-id'] = String(req.cacheKey).slice(0, 128);
            headers['x-session-conversations'] = '1';
        }
        if (this.r.family === 'deepseek' && req.purpose === 'compaction')
            headers['x-deepseek-harness-compact'] = '1';
        if (this.r.apiKey)
            headers.authorization = `Bearer ${this.r.apiKey}`;
        const usage = emptyUsage();
        let rateLimit = null;
        let emitted = false;
        let text = '';
        let reasoning = '';
        let result;
        let noImg = this.r.vision === false;
        let noImgRetried = false;
        /** 0.99.8：output_index → 正在流的函数调用参数（只给界面草稿卡用） */
        const fnDrafts = new Map();
        const makeBody = () => {
            const body = { model: this.r.model, ...toResponses(req.system, req.messages, { vision: !noImg, model: this.r.model, baseURL: this.r.baseURL, profile: this.r.name, strictToolPairs: true }), stream: true,
                store: false, include: ['reasoning.encrypted_content'] };
            // OpenAI 2026 Prompt Cache Routing：同会话固定 prompt_cache_key 路由到同一 KV 缓存副本，显著提升多轮与子 Agent 缓存命中率
            if (this.r.family === 'openai' && req.cacheKey && !isLocalRuntime(this.r) && !this.dropped.has('prompt_cache_key'))
                body.prompt_cache_key = req.cacheKey;
            if (this.r.maxTokens)
                body.max_output_tokens = this.r.maxTokens;
            if (req.tools.length)
                body.tools = responseTools(req.tools);
            const effort = responseEffort(this.r, req.effort);
            if (effort)
                body.reasoning = { effort, ...(req.showThinking ? { summary: 'auto' } : {}) };
            if (this.r.capabilities?.sampling === true) {
                if (this.r.sampling?.temperature != null)
                    body.temperature = this.r.sampling.temperature;
                if (this.r.sampling?.topP != null)
                    body.top_p = this.r.sampling.topP;
            }
            return finalizeRequest(Object.assign(body, this.r.extraBody), this.r, req, selection, true);
        };
        const attempt = async () => {
            throwIfAborted(req.signal);
            text = '';
            reasoning = '';
            result = undefined;
            emitted = false;
            const glmMarathon = this.r.family === 'glm' && /glm-(?:5[.-][3-9]|[6-9])/i.test(this.r.model ?? '');
            const headersTimeoutMs = isLocalRuntime(this.r) ? 0 : glmMarathon ? 240_000 : (this.r.family === 'deepseek' || this.r.family === 'glm') ? 180_000 : 120_000;
            const bodyText = wellFormedJSON(makeBody()); // 2.6.34：同 anthropic.js
            const res = await fetchWithTimeout(responsesUrl(this.r.baseURL), { method: 'POST', headers, body: bodyText }, { timeoutMs: headersTimeoutMs, signal: req.signal, label: this.r.name || '模型服务' });
            rateLimit = parseRateLimit(res.headers) ?? rateLimit;
            if (res.ok && isHtmlResponse(res))
                throw await htmlResponseError(res, this.r.baseURL); // 0.99.36：接口地址填错时以前报“空回复”
            if (!res.ok) {
                const err = noteRequestSize(await errorFromResponse(res), bodyText);
                if ((res.status === 400 || res.status === 422) && !this.dropped.has('prompt_cache_key') && /\bprompt_cache_key\b/i.test(err.message)) {
                    this.dropped.add('prompt_cache_key');
                    throw new ApiError(err.message, res.status, true, 0);
                }
                throw err;
            }
            try {
                const idleMs = isLocalRuntime(this.r) ? 0 : (this.r.family === 'deepseek' || this.r.family === 'glm') ? 300_000 : 180_000;
                const thinkGuard = createStreamRepeatGuard();
                const textGuard = createStreamRepeatGuard();
                const isKeepAlive = (ev) => ev.event === 'ping' || /^\s*\{\s*"type"\s*:\s*"ping"\s*\}\s*$/.test(ev.data);
                for await (const ev of sse(res, req.signal, { idleMs, isKeepAlive })) {
                    throwIfAborted(req.signal);
                    let d;
                    try { d = JSON.parse(ev.data); } catch { continue; }
                    if (d.type === 'response.output_text.delta' && d.delta) {
                        text += d.delta;
                        emitted = true;
                        h.onText(d.delta);
                        const rep = textGuard.push(d.delta);
                        if (rep)
                            throw streamRepeatError('text', rep, emitted);
                    }
                    else if (d.type === 'response.reasoning_summary_text.delta' && d.delta) {
                        reasoning += d.delta;
                        emitted = true;
                        h.onThinking(d.delta);
                        const rep = thinkGuard.push(d.delta);
                        if (rep)
                            throw streamRepeatError('thinking', rep, emitted);
                    }
                    // 0.99.8：函数调用参数还在流时的草稿预览（只预览，不执行）
                    else if (d.type === 'response.output_item.added' && d.item?.type === 'function_call') {
                        fnDrafts.set(d.output_index, { id: d.item.call_id ?? d.item.id ?? '', name: d.item.name ?? '', json: '' });
                    }
                    else if (d.type === 'response.function_call_arguments.delta' && typeof d.delta === 'string') {
                        const fd = fnDrafts.get(d.output_index);
                        if (fd?.name) {
                            fd.json += d.delta;
                            h.onToolInput?.(fd);
                        }
                    }
                    else if (d.type === 'response.completed' || d.type === 'response.incomplete') {
                        const parsed = responseOutput(d.response, this.r);
                        result = parsed;
                        result.serviceTier = serviceTierResult(selection, d.response?.service_tier);
                        Object.assign(usage, parsed.usage);
                    }
                    else if (d.type === 'response.failed' || d.type === 'error') {
                        const e = d.response?.error ?? d.error ?? d;
                        const status = Number(e.status ?? d.response?.status_code ?? d.status_code ?? 0);
                        const code = String(e.code ?? e.type ?? '');
                        const retryable = status === 408 || status === 409 || status === 425 || status === 429 || status >= 500 || /rate_limit|server_error|overloaded|temporar|timeout/i.test(code);
                        throw errorFromProvider(e, status, { retryable: !emitted && retryable });
                    }
                }
            }
            catch (e) {
                throw emitted ? midStreamError(e, req.signal) : e;
            }
            throwIfAborted(req.signal);
            if (!result)
                throw new ApiError('Responses API 流结束，但没有收到 response.completed 事件', 0, !emitted);
        };
        for (;;) {
            try {
                await withRetry(attempt, req.signal, h.onRetry ?? (() => {}));
                break;
            }
            catch (e) {
                if (isAbort(e, req.signal))
                    return { content: text ? [{ type: 'text', text }] : [], stopReason: 'aborted', usage, rateLimit, serviceTier: serviceTierResult(selection, null) };
                assertImageFallbackAllowed(this.r, e, req.messages);
                const inputImages = hasImages(req.messages) || req.messages.some(m => m.content.some(b => b.type === 'tool_result' && Array.isArray(b.content) && b.content.some(x => x.type === 'image')));
                if (!emitted && !noImg && !noImgRetried && isImageReject(e) && inputImages) {
                    noImgRetried = true;
                    noImg = true;
                    h.onRetry?.(1, 0, '当前模型看不了图，去掉图片后重试这一步');
                    continue;
                }
                throw e;
            }
        }
        const outText = result.content.filter(b => b.type === 'text').map(b => b.text).join('');
        if (reasoning && !result.content.some(b => b.type === 'thinking'))
            result.content.unshift({ type: 'thinking', thinking: reasoning });
        if (outText !== text) {
            if (outText.startsWith(text))
                h.onText(outText.slice(text.length));
            else if (!text && outText)
                h.onText(outText);
        }
        return { ...result, usage, rateLimit };
    }
}

export class OpenAIProvider {
    r;
    noStreamOptions = false;
    /** 0.23：从 400/422 里学到的不兼容项（这个会话内一直生效） */
    useMaxCompletion = false;
    noReasoningEcho = false;
    maxTokensCap = null;
    dropped = new Set();
    /** 0.81：服务不支持原生工具调用 → 改用文本工具调用（这个会话内一直生效）；也可以在模型配置里 capabilities.tools=false 直接指定 */
    textTools = false;
    constructor(r) {
        this.r = r;
        this.textTools = r.capabilities?.tools === false;
    }
    /** 看报错能不能通过去掉/改写某个参数解决；能就记下来并返回 true（调用方立刻重试） */
    learnFrom(msg, body) {
        if (/stream_options/.test(msg) && !this.noStreamOptions) {
            this.noStreamOptions = true;
            return true;
        }
        if (/max_completion_tokens/.test(msg) && body.max_tokens != null && !this.useMaxCompletion) {
            this.useMaxCompletion = true;
            return true;
        }
        // DeepSeek（如 deepseek-chat 上限 8192）或第三方中转返回 max_tokens 超限时自动夹紧并重试
        if (/max_tokens/i.test(msg) && body.max_tokens != null) {
            const capMatch = msg.match(/\[\s*\d+\s*,\s*(\d+)\s*\]/) || msg.match(/(?:<=|at most|maximum(?: of| is|:)?|exceeds(?: maximum)?|not exceed)\s*(\d{3,6})/i);
            const cap = capMatch ? Number(capMatch[1]) : 0;
            if (cap >= 256 && cap < body.max_tokens && cap !== this.maxTokensCap) {
                this.maxTokensCap = cap;
                return true;
            }
        }
        if (/reasoning_content/.test(msg) && !/missing|required|must/i.test(msg) && !PASSBACK.includes(this.r.family) && !this.noReasoningEcho) {
            this.noReasoningEcho = true;
            return true;
        }
        const k = DROPPABLE.find(k => body[k] !== undefined && !this.dropped.has(k) && new RegExp(`\\b${k}\\b`).test(msg));
        if (k) {
            this.dropped.add(k);
            return true;
        }
        return false;
    }
    async call(req, h) {
        assertImageCapability(this.r, req.messages);
        if (isManagedLocalIntegration(this.r)) await ensureLocalEngine(this.r, { signal: req.signal, onStatus: text => h?.onRetry?.(0, 0, text) });
        const selection = requestedServiceTier(this.r, req);
        let actualServiceTier = null;
        const headers = { 'content-type': 'application/json', 'accept': 'text/event-stream', ...this.r.headers };
        if (this.r.integration === 'basalt' && req.cacheKey) {
            headers['x-session-id'] = String(req.cacheKey).slice(0, 128);
            headers['x-session-conversations'] = '1';
        }
        if (this.r.family === 'deepseek' && req.purpose === 'compaction')
            headers['x-deepseek-harness-compact'] = '1';
        if (this.r.apiKey)
            headers.authorization = `Bearer ${this.r.apiKey}`;
        const usage = emptyUsage();
        let rateLimit = null;
        let text = '';
        let reasoning = '';
        let calls = [];
        let finish = '';
        let streamDone = false;
        let rejectedCalls = null, unreadMarkup = null, timings = null;
        // 正文里出现“写出来的工具调用”时，从标记开始不再显示（解析成真正的调用）
        let sent = 0;
        let held = false;
        // 正文开头的 <think>…</think>（服务没拆推理时）：拆成思考，不当正文
        let think = thinkSplitter();
        const takeContent = (p) => {
            if (p.thinking) {
                reasoning += p.thinking;
                h.onThinking(p.thinking);
            }
            if (p.text) {
                text += p.text;
                emitText();
            }
        };
        // 被服务端拒图时去掉图片重试一次（能力表标错了也能自救）
        let noImg = false, noImgRetried = false;
        const emitText = () => {
            if (held)
                return;
            const mi = toolMarkerIndex(text);
            if (mi >= 0) {
                if (mi > sent)
                    h.onText(text.slice(sent, mi));
                sent = mi;
                held = true;
                return;
            }
            const p = endsWithMarkerPrefix(text);
            const safe = p >= 0 ? p : text.length;
            if (safe > sent) {
                h.onText(text.slice(sent, safe));
                sent = safe;
            }
        };
        const attempt = async () => {
            actualServiceTier = null;
            throwIfAborted(req.signal);
            text = '';
            reasoning = '';
            calls = [];
            finish = '';
            streamDone = false;
            rejectedCalls = unreadMarkup = timings = null;
            sent = 0;
            held = false;
            think = thinkSplitter();
            const textTools = this.textTools && req.tools.length > 0;
            const body = {
                model: this.r.model,
                messages: toOpenAI(textTools ? req.system + textToolProtocol(req.tools) : req.system, req.messages, this.r.model, { family: this.r.family, vision: noImg ? false : this.r.vision, noReasoningEcho: this.noReasoningEcho, textTools }),
                stream: true,
            };
            if (!this.noStreamOptions)
                body.stream_options = { include_usage: true };
            if (req.tools.length && !textTools) {
                body.tools = req.tools.map(t => ({
                    type: 'function',
                    function: { name: t.name, description: t.description, parameters: t.schema },
                }));
            }
            if (this.r.maxTokens)
                body.max_tokens = this.maxTokensCap ? Math.min(this.r.maxTokens, this.maxTokensCap) : this.r.maxTokens;
            // 0.18.0 + 2.44.0 采样档：OpenAI o 系/gpt-5 及 DeepSeek 推理/思考模式不接受自定义温度与 top_p，跳过以避免 400 无效重试
            const extras = requestExtras(this.r, req);
            const samp = this.r.sampling;
            const mLow = this.r.model.toLowerCase();
            const oaiReasoner = this.r.family === 'openai' && /^(o[1-9]|gpt-5)/.test(mLow);
            const dsThinkingActive = this.r.family === 'deepseek' && (
                /deepseek-reasoner|deepseek-r1/.test(mLow)
                || extras.thinking?.type === 'enabled'
                || (extras.thinking?.type !== 'disabled' && /deepseek-v4/.test(mLow) && this.r.thinking !== false)
            );
            // 0.99.14 + 2.9.0：Strata / Basalt 没单独设采样就不发，让服务按模型卡 / config.json 采样
            const serverSampling = isManagedLocalIntegration(this.r) && !samp?.explicit;
            if (samp && !serverSampling && this.r.capabilities?.sampling !== false && ((!oaiReasoner && !dsThinkingActive) || this.r.capabilities?.sampling === true)) {
                if (samp.temperature != null)
                    body.temperature = samp.temperature;
                if (samp.topP != null)
                    body.top_p = samp.topP;
            }
            Object.assign(body, extras, this.r.extraBody);
            if (this.r.family === 'openai' && req.cacheKey && !isLocalRuntime(this.r) && body.prompt_cache_key === undefined)
                body.prompt_cache_key = req.cacheKey;
            // 2.6.70：本机 llama.cpp / LM Studio / Strata OpenAI 兼容服务启用 KV 前缀缓存复用（大幅降低多轮首字延迟；若严格服务端拒收则由 DROPPABLE 自动摘除重试）
            if (isLocalRuntime(this.r) && body.cache_prompt === undefined)
                body.cache_prompt = true;
            // OpenAI 新推理模型只认 max_completion_tokens
            if ((this.useMaxCompletion || oaiReasoner) && body.max_tokens != null) {
                body.max_completion_tokens = body.max_tokens;
                delete body.max_tokens;
            }
            for (const k of this.dropped)
                delete body[k];
            finalizeRequest(body, this.r, req, selection, false);
            const glmMarathon = this.r.family === 'glm' && /glm-(?:5[.-][3-9]|[6-9])/i.test(this.r.model ?? '');
            const headersTimeoutMs = isLocalRuntime(this.r) ? 0 : glmMarathon ? 240_000 : (this.r.family === 'deepseek' || this.r.family === 'glm') ? 180_000 : 120_000;
            const bodyText = wellFormedJSON(body); // 2.6.34：同 anthropic.js
            const res = await fetchWithTimeout(`${this.r.baseURL}/chat/completions`, {
                method: 'POST', headers, body: bodyText,
            }, { timeoutMs: headersTimeoutMs, signal: req.signal, label: this.r.name || '模型服务' });
            rateLimit = parseRateLimit(res.headers) ?? rateLimit;
            if (res.ok && isHtmlResponse(res))
                throw await htmlResponseError(res, this.r.baseURL); // 0.99.36：接口地址填错时以前报“空回复”
            if (!res.ok) {
                const err = noteRequestSize(await errorFromResponse(res), bodyText);
                // 模型 / 服务不支持原生工具调用：改用文本工具调用，立刻重试
                if (!this.textTools && body.tools && [400, 404, 422, 500, 501].includes(res.status) && TOOLS_UNSUPPORTED.test(err.message)) {
                    this.textTools = true;
                    h.onRetry?.(1, 0, /grammar|parser/i.test(err.message) ? '本机服务按工具定义生成语法失败（工具多或结构复杂），改用文本方式调用工具' : '这个模型 / 服务不支持原生工具调用，改用文本方式调用工具');
                    throw new ApiError(err.message, res.status, true, 0);
                }
                // 参数不兼容（老服务不认 stream_options、推理模型不收 temperature、严格校验多余字段…）：去掉重试
                if ((res.status === 400 || res.status === 422) && this.learnFrom(err.message, body))
                    throw new ApiError(err.message, res.status, true, 0);
                throw err;
            }
            try {
                const ct = (res.headers?.get?.('content-type') || '').toLowerCase();
                if (/application\/(?:[a-z0-9.+-]+\+)?json\b/.test(ct))
                    await readJsonCompletion(res);
                else
                    await readStream(res);
                throwIfAborted(req.signal);
            }
            catch (e) {
                // 已经输出了内容：不再自动重试（会重复输出）
                throw sent > 0 || reasoning ? midStreamError(e, req.signal) : e;
            }
            // DeepSeek Harness 规范：正常 stop 但完全 0 内容块且未向界面输出过（退化空完成），透明重试且不污染历史
            // 0.99.49：服务端明说了“有调用没执行成”（Strata 的 rejected / unread）时不算空完成 —— 交给 agent 具体提醒，
            // 以前原样重发一遍（模型多半再写错一次），具体的说明也没送到
            if (streamDone && finish === 'stop' && !sent && !reasoning && !text.trim() && !calls.some(c => c && c.name) && !unreadMarkup && !rejectedCalls)
                throw emptyResponseError(this.r.name || '模型服务');
        };
        /** 2.6.70：兼容忽略 stream:true、直接返回整包 application/json 的本机服务或中转网关（含工具调用与思考字段） */
        const readJsonCompletion = async (res) => {
            const raw = await res.text();
            throwIfAborted(req.signal);
            let d;
            try {
                d = JSON.parse(raw);
            }
            catch {
                throw new ApiError('模型服务返回了无效 JSON 响应', res.status || 0, false);
            }
            if (d?.error)
                throw errorFromProvider(d.error, Number(d.error.status ?? res.status ?? 0), { retryable: false });
            if (typeof d?.service_tier === 'string')
                actualServiceTier = d.service_tier;
            if (Array.isArray(d?.strata_rejected_tool_calls) && d.strata_rejected_tool_calls.length)
                rejectedCalls = d.strata_rejected_tool_calls.filter(x => x && typeof x.name === 'string').slice(0, 8);
            if (d?.strata_unread_tool_markup && typeof d.strata_unread_tool_markup === 'object')
                unreadMarkup = d.strata_unread_tool_markup;
            if (d?.usage) {
                const cached = d.usage.prompt_tokens_details?.cached_tokens ?? d.usage.prompt_cache_hit_tokens ?? 0;
                const promptTotal = d.usage.prompt_tokens ?? (cached + (d.usage.prompt_cache_miss_tokens ?? 0));
                usage.cacheRead = cached;
                usage.input = Math.max(0, promptTotal - cached);
                usage.output = d.usage.completion_tokens ?? 0;
            }
            if (d?.timings && typeof d.timings === 'object')
                timings = speedOf(d.timings, d.usage);
            else if (d?.stats && typeof d.stats === 'object')
                timings = speedOf(d.stats, d.usage);
            else if (d?.eval_count && d?.eval_duration)
                timings = speedOf(d, d.usage);
            const ch = d?.choices?.[0];
            const msg = ch?.message;
            if (msg) {
                const rText = extractReasoningDelta(msg);
                if (rText) {
                    reasoning += rText;
                    h.onThinking(rText);
                }
                const cText = typeof msg.content === 'string'
                    ? msg.content
                    : Array.isArray(msg.content) ? msg.content.filter(p => typeof p?.text === 'string').map(p => p.text).join('') : '';
                if (cText)
                    takeContent(think.push(cText));
                takeContent(think.flush());
                for (const tc of msg.tool_calls ?? []) {
                    const a = tc?.function?.arguments;
                    const argsStr = a == null ? '' : (typeof a === 'string' ? a : JSON.stringify(a));
                    const slot = {
                        id: tc?.id || '',
                        name: tc?.function?.name || '',
                        args: argsStr,
                        ...(tc?.extra_content ? { extra: tc.extra_content } : {}),
                    };
                    calls.push(slot);
                    if (slot.name)
                        h.onToolInput?.({ id: slot.id, name: slot.name, json: slot.args });
                }
            }
            finish = FINISH_ALIAS[ch?.finish_reason] ?? (ch?.finish_reason || (calls.length ? 'tool_calls' : 'stop'));
            streamDone = true;
        };
        const readStream = async (res) => {
            const idleMs = isLocalRuntime(this.r) ? 0 : (this.r.family === 'deepseek' || this.r.family === 'glm') ? 300_000 : 180_000;
            const thinkGuard = createStreamRepeatGuard();
            const textGuard = createStreamRepeatGuard();
            const byIndex = new Map();
            let firstTokenAt = 0;
            let streamChunks = 0;
            const isKeepAlive = (ev) => ev.event === 'ping' || /^\s*\{\s*"type"\s*:\s*"ping"\s*\}\s*$/.test(ev.data);
            for await (const ev of sse(res, req.signal, { idleMs, isKeepAlive })) {
                throwIfAborted(req.signal);
                if (ev.data === '[DONE]') {
                    streamDone = true;
                    break;
                }
                let d;
                try {
                    d = JSON.parse(ev.data);
                }
                catch {
                    continue;
                }
                if (d.error)
                    throw errorFromProvider(d.error, Number(d.error.status ?? 0), { retryable: !sent && !reasoning && !calls.length });
                if (typeof d.service_tier === 'string') actualServiceTier = d.service_tier;
                // 0.99.14：Strata 0.1.66 在最后一块里说明“没执行成的调用”——写了不存在的工具名（附最接近的真工具名）、
                // 或回复结尾是一段没写完 / 读不出来的调用标记。交给 agent 提醒模型重发，别把这一轮当成答完了
                if (Array.isArray(d.strata_rejected_tool_calls) && d.strata_rejected_tool_calls.length)
                    rejectedCalls = d.strata_rejected_tool_calls.filter(x => x && typeof x.name === 'string').slice(0, 8);
                if (d.strata_unread_tool_markup && typeof d.strata_unread_tool_markup === 'object')
                    unreadMarkup = d.strata_unread_tool_markup;
                if (d.usage) {
                    const cached = d.usage.prompt_tokens_details?.cached_tokens ?? d.usage.prompt_cache_hit_tokens ?? 0;
                    const promptTotal = d.usage.prompt_tokens ?? (cached + (d.usage.prompt_cache_miss_tokens ?? 0));
                    usage.cacheRead = cached;
                    usage.input = Math.max(0, promptTotal - cached);
                    usage.output = d.usage.completion_tokens ?? 0;
                }
                // 0.99.26 + 2.6.71：llama.cpp / Strata（timings）、LM Studio（stats）、Ollama（eval_count/eval_duration）统一提取测速
                if (d.timings && typeof d.timings === 'object')
                    timings = speedOf(d.timings, d.usage);
                else if (d.stats && typeof d.stats === 'object')
                    timings = speedOf(d.stats, d.usage);
                else if (d.eval_count && d.eval_duration)
                    timings = speedOf(d, d.usage);
                const ch = d.choices?.[0];
                if (!ch)
                    continue;
                const dl = ch.delta ?? ch.message ?? {};
                const r = extractReasoningDelta(dl);
                if (r) {
                    if (!firstTokenAt) firstTokenAt = Date.now();
                    streamChunks++;
                    reasoning += r;
                    h.onThinking(r);
                    const rep = thinkGuard.push(r);
                    if (rep)
                        throw streamRepeatError('thinking', rep, sent > 0 || Boolean(reasoning));
                }
                if (typeof dl.content === 'string' && dl.content) {
                    if (!firstTokenAt) firstTokenAt = Date.now();
                    streamChunks++;
                    takeContent(think.push(dl.content));
                    const rep = textGuard.push(dl.content);
                    if (rep)
                        throw streamRepeatError('text', rep, sent > 0 || Boolean(reasoning));
                }
                for (const tc of dl.tool_calls ?? []) {
                    if (!firstTokenAt) firstTokenAt = Date.now();
                    streamChunks++;
                    const slot = mergeToolCallDelta(calls, byIndex, tc);
                    if (slot && tc.function?.arguments != null && slot.name)
                        h.onToolInput?.({ id: slot.id, name: slot.name, json: slot.args });
                }
                if (ch.finish_reason)
                    finish = FINISH_ALIAS[ch.finish_reason] ?? ch.finish_reason;
                throwIfAborted(req.signal);
            }
            if (!timings && isLocalRuntime(this.r) && firstTokenAt) {
                const elapsedMs = Date.now() - firstTokenAt;
                const estOut = usage.output || streamChunks;
                if (elapsedMs >= 200 && estOut >= 4) {
                    timings = {
                        decodeTps: Math.max(1, Math.round(estOut / (elapsedMs / 1000))),
                        ...(usage.cacheRead > 0 ? { reused: usage.cacheRead } : {}),
                        ...(usage.input + usage.cacheRead > 0 ? { prompt: usage.input + usage.cacheRead } : {}),
                    };
                }
            }
            takeContent(think.flush());
        };
        try {
            await withRetry(attempt, req.signal, h.onRetry);
        }
        catch (e) {
            if (isAbort(e, req.signal)) {
                const shown = held ? text.slice(0, sent) : text;
                return { content: shown.trim() ? [{ type: 'text', text: shown }] : [], stopReason: 'aborted', usage, rateLimit, serviceTier: serviceTierResult(selection, actualServiceTier) };
            }
            assertImageFallbackAllowed(this.r, e, req.messages);
            // 服务端嫌图片不支持：去掉图片重试一次，别整轮失败（成功就往下正常收尾）
            if (!sent && !noImgRetried && isImageReject(e) && hasImages(req.messages)) {
                noImgRetried = true;
                noImg = true;
                h.onRetry?.(1, 0, '当前模型看不了图，去掉图片后重试这一步');
                try { await withRetry(attempt, req.signal, h.onRetry); }
                catch (retryError) {
                    if (!isAbort(retryError, req.signal)) throw retryError;
                    const shown = held ? text.slice(0, sent) : text;
                    return { content: shown.trim() ? [{ type: 'text', text: shown }] : [], stopReason: 'aborted', usage, rateLimit, serviceTier: serviceTierResult(selection, actualServiceTier) };
                }
            }
            else {
                throw localServerHint(this.r, e);
            }
        }
        const complete = streamDone && ['stop', 'tool_calls', 'function_call'].includes(finish);
        if (!complete) {
            // A closed socket or partial tool JSON is not a completed model turn.
            // Keep visible partial text, but never promote unfinished tool calls.
            const shown = held ? text.slice(0, sent) : text;
            const content = [];
            if (reasoning) content.push({ type: 'thinking', thinking: reasoning });
            if (shown.trim()) content.push({ type: 'text', text: shown.trimEnd() });
            // 0.99.48：GLM 的 sensitive → 内容安全拦截、network_error → 没收完整（自动重试）、model_context_window_exceeded → 上下文满了被截断
            const norm = streamDone ? normalizeStopReason(finish) : 'incomplete';
            const stopReason = ['max_tokens', 'content_filter', 'context_full'].includes(norm) ? norm : 'incomplete';
            return { content, stopReason, usage, rateLimit, serviceTier: serviceTierResult(selection, actualServiceTier) };
        }
        // 2.6.7：网关偶尔吐出“有参数、没函数名”的调用。以前直接丢掉 —— 模型以为调了，
        // solo 当没发生，这一轮常常空着结束。现在保留成名字为空的调用：agent 不执行、回一句明确的话让模型改正；
        // 重放历史时 portableToolName 会把空名字改成 unknown_tool，接口不会因此拒绝。名字和参数都空的碎片照旧忽略
        const real = calls.filter(c => c && (c.name || String(c.args ?? '').trim()));
        // 没有结构化的工具调用、正文里却写着调用：解析出来当真的用
        // 标记之后的内容能解析成调用才隐藏；只是提到了标记（比如在解释格式）就照常显示
        // 2.6.24：认文字调用时也认按需加载、只列了名字的工具（req.knownTools），和原生调用一样能直接按名字用
        const recognisable = req.knownTools?.length ? [...req.tools, ...req.knownTools] : req.tools;
        const parsed = held ? extractTextToolCalls(text.slice(sent), recognisable) : [];
        // 不支持原生工具调用的本地模型：整条回复就是一个 {"name": …, "arguments": …}（可能包在 ```json 里）
        const bare = !real.length && !parsed.length && !held ? extractBareToolCalls(text, recognisable) : [];
        const textCalls = real.length ? [] : parsed.length ? parsed : bare;
        if (parsed.length)
            text = text.slice(0, sent);
        else if (bare.length)
            text = '';
        else if (sent < text.length)
            h.onText(text.slice(sent));
        // 模板把 <think> 放进了提示词、模型只输出 "思考…</think>正文"：存进历史前补拆，别把思考当回答塞回去
        if (!reasoning && !think.tagged) {
            const split = splitClosedThink(text);
            if (split) {
                reasoning = split.thinking;
                text = split.text;
            }
        }
        const content = [];
        if (reasoning)
            content.push({ type: 'thinking', thinking: reasoning });
        if (text.trim())
            content.push({ type: 'text', text: text.trimEnd() });
        const seenIds = new Set(); // 0.99.30：有的兼容服务并行调用给同一个 id，结果会对不上 —— 重复的换新 id
        for (const c of real) {
            const input = parseToolArgs(c.args) ?? { __invalid_json: c.args };
            const id = c.id && !seenIds.has(c.id) ? c.id : newCallId();
            seenIds.add(id);
            if (c.extra)
                rememberSig(id, c.extra);
            content.push({ type: 'tool_use', id, name: c.name, input });
        }
        for (const c of textCalls)
            content.push({ type: 'tool_use', id: newCallId(), name: c.name, input: c.input });
        const hasCalls = real.length + textCalls.length > 0;
        const stopReason = finish === 'length' ? 'max_tokens' : hasCalls ? 'tool_use' : 'end_turn';
        // 0.99.49：工具调用写进了思考里（Qwen 等在 LM Studio 上常见；LM Studio 0.4.7 起不再解析思考里的调用），
        // 正文又是空的 —— 告诉模型调用写错了地方，而不是笼统的“你什么都没回”
        const inReasoning = !hasCalls && !unreadMarkup && !text.trim() && reasoning && toolMarkerIndex(reasoning) >= 0 ? { where: 'reasoning' } : null;
        return { content, stopReason, usage, rateLimit, serviceTier: serviceTierResult(selection, actualServiceTier),
            ...(timings ? { timings } : {}),
            ...(!hasCalls && rejectedCalls ? { rejectedToolCalls: rejectedCalls } : {}),
            ...(!hasCalls && (unreadMarkup || inReasoning) ? { unreadToolMarkup: unreadMarkup ?? inReasoning } : {}) };
    }
}
const newCallId = () => `call_${Math.random().toString(36).slice(2, 12)}`;
/** 内部消息 → OpenAI messages */
export function toOpenAI(system, messages, model, o = {}) {
    const vision = o.vision !== false;
    const passback = o.family ? PASSBACK.includes(o.family) : false;
    const echo = !NO_REASONING_ECHO.includes(o.family) && !o.noReasoningEcho;
    const fixId = o.family === 'mistral' ? mistralId : (x) => x;
    const gemini3 = o.family === 'gemini' && /gemini-[3-9]/.test(model.toLowerCase());
    const out = [{ role: 'system', content: system }];
    // 文本工具调用模式：调用写成 <tool_call> 块、结果写成 <tool_response>，不用 tool 角色和 tool_calls 字段
    const toolNames = new Map();
    // 0.99.27：别家专用块换成文字，不再悄悄丢掉；0.99.30：超过 40 字符的工具 id（OpenAI 上限）稳定改短，配对结果跟着改
    const srcId = new Map();
    const norm = o.textTools ? normalize(portableMessages(messages, model))
        : portableToolIds(normalize(portableMessages(messages, model)), { maxLen: 40, prefix: 'call_', names: true, onRename: (id, orig) => srcId.set(id, orig) });
    capImages(norm); // 0.99.44：图片张数 / 单张 / 总量兜底（以前只有 Claude 那条路有）
    // DeepSeek 官方规范：当前用户轮次内的工具子轮必须回传 reasoning_content，之前已完成的用户轮次省略以最大化 Prefix Cache 命中
    let lastUserTurnIdx = -1;
    for (let idx = 0; idx < norm.length; idx++) {
        const m = norm[idx];
        if (m.role === 'user' && m.content.some(b => b.type === 'text' || b.type === 'image'))
            lastUserTurnIdx = idx;
    }
    for (let idx = 0; idx < norm.length; idx++) {
        const m = norm[idx];
        if (m.role === 'user') {
            const parts = [];
            const images = [];
            for (const b of m.content) {
                if (b.type === 'tool_result') {
                    const c = b.content;
                    let t = typeof c === 'string' ? c : c.filter(x => x.type === 'text').map(x => x.text).join('\n');
                    if (typeof c !== 'string' && c.some(x => x.type === 'image')) {
                        if (vision) {
                            for (const x of c)
                                if (x.type === 'image')
                                    images.push(imagePart(x));
                            t += '\n(图片见下一条消息)';
                        }
                        else
                            t += `\n${NO_IMAGE}`;
                    }
                    const result = (b.is_error ? 'Error: ' : '') + (t || '(empty)');
                    if (o.textTools)
                        parts.push({ type: 'text', text: `<tool_response name="${toolNames.get(b.tool_use_id) ?? 'tool'}">\n${result}\n</tool_response>` });
                    else
                        out.push({ role: 'tool', tool_call_id: fixId(b.tool_use_id), content: result });
                }
                else if (b.type === 'text') {
                    parts.push({ type: 'text', text: b.text });
                }
                else if (b.type === 'image') {
                    parts.push(vision ? imagePart(b) : { type: 'text', text: NO_IMAGE });
                }
            }
            parts.push(...images);
            if (parts.length) {
                const onlyText = parts.every(p => p.type === 'text');
                out.push({ role: 'user', content: onlyText ? parts.map(p => p.text).join('\n\n') : parts });
            }
        }
        else if (o.textTools) {
            let text = m.content.filter(b => b.type === 'text').map(b => b.text).join('');
            for (const b of m.content.filter(b => b.type === 'tool_use')) {
                toolNames.set(b.id, b.name);
                text += `${text ? '\n' : ''}<tool_call>\n${JSON.stringify({ name: b.name, arguments: b.input ?? {} })}\n</tool_call>`;
            }
            if (text)
                out.push({ role: 'assistant', content: text });
        }
        else {
            const text = m.content.filter(b => b.type === 'text').map(b => b.text).join('');
            const toolCalls = m.content
                .filter(b => b.type === 'tool_use')
                .map((b, i) => {
                const safeInput = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? b.input : {};
                const call = { id: fixId(b.id), type: 'function', function: { name: b.name, arguments: JSON.stringify(safeInput) } };
                if (o.family === 'gemini') {
                    const sig = SIGS.get(srcId.get(b.id) ?? b.id);
                    // 历史里没有签名（换过模型、重启过）：Gemini 3 每步第一个调用必须带，用官方文档给的占位值
                    if (sig)
                        call.extra_content = sig;
                    else if (gemini3 && i === 0)
                        call.extra_content = { google: { thought_signature: 'skip_thought_signature_validator' } };
                }
                return call;
            });
            if (!text && !toolCalls.length)
                continue;
            const msg = { role: 'assistant', content: text || null };
            if (toolCalls.length)
                msg.tool_calls = toolCalls;
            // 思考模式：DeepSeek 仅当前用户轮次内回传 reasoning_content（跨轮省 token 且提速 Prefix Cache）；GLM/Kimi 照常回传
            const th = m.content.find(b => b.type === 'thinking');
            const own = th?.thinking && !th.signature ? th.thinking : undefined;
            if (passback) {
                if (o.family !== 'deepseek' || idx > lastUserTurnIdx)
                    msg.reasoning_content = own ?? '';
            }
            else if (own !== undefined && m.model === model && echo)
                msg.reasoning_content = own;
            out.push(msg);
        }
    }
    return out;
}
function imagePart(b) {
    return { type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } };
}
