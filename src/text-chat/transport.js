// Text-only connectivity: history is explicit, request-scoped and never persisted here.
import { rejectHttpResponse } from './http-error.js';
const routes = {
    anthropic: ['https://api.anthropic.com', '/v1', '/messages'],
    openai: ['https://api.openai.com', '/v1', '/chat/completions'],
    openrouter: ['https://openrouter.ai', '/api/v1', '/chat/completions'],
    huggingface: ['https://router.huggingface.co', '/v1', '/chat/completions'],
    cohere: ['https://api.cohere.com', '/v2', '/chat'],
    nvidia: ['https://integrate.api.nvidia.com', '/v1', '/chat/completions'],
    mistral: ['https://api.mistral.ai', '/v1', '/chat/completions'],
    groq: ['https://api.groq.com', '/openai/v1', '/chat/completions'],
    lmstudio: ['http://localhost:1234', '/v1', '/chat/completions'],
    xai: ['https://api.x.ai', '/v1', '/responses'],
    responses: ['https://api.openai.com', '/v1', '/responses'],
    gemini: ['https://generativelanguage.googleapis.com', '/v1beta', ':streamGenerateContent'],
    ollama: ['http://127.0.0.1:11434', '/api', '/chat'],
};
const usesResponses = provider => provider === 'responses' || provider === 'xai';
const maxFrame = 1024 * 1024;
const usesChatCompletions = provider => ['openai','openrouter','huggingface','mistral','groq','nvidia','lmstudio'].includes(provider);
const supportsBufferedReply = provider => ['openai','openrouter','lmstudio','ollama'].includes(provider);
const routerErrorFormat = provider => provider === 'openrouter' || provider === 'huggingface';
// Render one answer, not the first element of every packet. A non-primary
// choice can occupy slot zero or arrive in an entirely separate SSE event.
function primaryChoice(choices, state) {
    if (choices === undefined) return; // e.g. a metadata-only event
    const ambiguous = () => { throw Error('无法确定主回答的候选索引，回答可能不完整。'); };
    if (!Array.isArray(choices)) ambiguous();
    let primary;
    for (const choice of choices) {
        if (!choice || typeof choice !== 'object' || Array.isArray(choice)) ambiguous();
        if (!Object.hasOwn(choice,'index')) {
            if (choices.length !== 1 || state?.alternate) ambiguous();
            if (state) state.implicit = true;
            return choice;
        }
        if (!Number.isSafeInteger(choice.index) || choice.index < 0) ambiguous();
        if (choice.index === 0) {
            if (primary) ambiguous();
            primary = choice;
        } else if (state) {
            if (state.implicit) ambiguous();
            state.alternate = true;
        }
    }
    return primary;
}
const publicTextChunks = content => typeof content === 'string' ? content :
    Array.isArray(content) ? content.filter(p=>p?.type === 'text' && typeof p.text === 'string').map(p=>p.text).join('') : '';

// Provider finish reasons are untrusted: map them to UI-safe categories, never echo them.
function stopError(reason, normal) {
    if (reason == null || reason === '' || normal.includes(reason)) return '';
    if (['length','max_tokens','MAX_TOKENS','model_context_window_exceeded'].includes(reason)) return '输出达到长度限制，回答不完整';
    if (['content_filter','refusal','SAFETY','BLOCKLIST','PROHIBITED_CONTENT','RECITATION','SPII'].includes(reason)) return '服务限制或拒绝了本次回答';
    if (['function_call','tool_calls','tool_use','pause_turn'].includes(reason)) return '服务需要额外操作，纯文本会话未完成';
    return '服务未正常结束本次回答';
}

function endpoint(provider, base, model) {
    if (!Object.hasOwn(routes, provider)) throw Error('不支持的文本协议');
    const [origin, prefix, suffix] = routes[provider];
    let url;
    try { url = new URL(base || origin); } catch { throw Error('模型服务地址格式无效'); }
    const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
    if (url.username || url.password || url.search || url.hash ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) {
        throw Error('仅支持 HTTPS 或回环 HTTP 地址；不接受地址中的凭据、查询参数或片段');
    }
    let path = url.pathname.replace(/\/+$/, '');
    if (provider === 'nvidia' || provider === 'huggingface') {
        if (!['','/v1','/v1/models','/v1/chat/completions'].includes(path)) throw Error(provider === 'nvidia' ? 'NVIDIA NIM 服务地址不匹配' : 'Hugging Face 路由服务地址不匹配');
        url.pathname = '/v1/chat/completions'; return url;
    }
    if (provider === 'xai') {
        // Accept an origin, versioned gateway, or a pasted native endpoint only.
        if (path && !/\/v1(?:\/(?:language-models|responses|models))?$/.test(path)) throw Error('xAI Responses 服务地址不匹配');
        url.pathname = (path.replace(/\/(?:language-models|responses|models)$/, '') || prefix) + suffix;
        return url;
    }
    if (provider === 'lmstudio') {
        url.pathname = path.replace(/\/(?:api\/)?v1(?:\/(?:models|chat\/completions))?$/,'') + '/v1/chat/completions';
        return url;
    }
    if (provider === 'cohere') {
        if (!['','/v1','/v1/models','/v2','/v2/chat'].includes(path)) throw Error('Cohere 原生服务地址不匹配');
        url.pathname = '/v2/chat'; return url;
    }
    if (['openrouter','mistral','groq'].includes(provider) && path.endsWith('/models')) path = path.slice(0,-7);
    if (provider === 'gemini') {
        if (path && path !== prefix) throw Error('Gemini 原生接口地址应使用域名根目录或 /v1beta');
        const id = model.trim().replace(/^models\//, '');
        if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id)) throw Error('Gemini 模型 ID 无效');
        url.pathname = prefix + '/models/' + encodeURIComponent(id) + suffix;
        url.searchParams.set('alt','sse');
        return url;
    }
    if (provider === 'ollama' && path === '/v1') path = ''; // Ollama's compatibility URL
    if (provider === 'ollama') path = path.replace(/\/api\/(?:show|tags|ps)$/, '/api');
    if (provider === 'anthropic' && path.endsWith('/anthropic')) path += '/v1';
    if (provider === 'ollama' && path.endsWith('/ollama')) path += '/api';
    if (!path.endsWith(suffix)) path = (path || prefix) + suffix;
    url.pathname = path;
    return url;
}

// Reset the network inactivity deadline on headers and actual bytes, including
// SSE comments. A heartbeat must never extend the absolute request ceiling.
function generationClock(caller) {
    const controller = new AbortController();
    let idle, hard, stopped = false, kind;
    function dispose() {
        stopped = true;
        clearTimeout(idle); clearTimeout(hard);
        caller?.removeEventListener('abort', cancel);
    }
    function end(reason) {
        if (stopped) return;
        kind = reason; dispose();
        controller.abort(); // never forward an upstream or caller-provided reason
    }
    function cancel() { end('cancel'); }
    function touch() {
        if (stopped) return;
        if (idle?.refresh) idle.refresh();
        else {
            clearTimeout(idle);
            idle = setTimeout(() => end('idle'), 180000); idle?.unref?.();
        }
    }
    if (caller?.aborted) cancel();
    else {
        caller?.addEventListener('abort', cancel, {once:true});
        touch();
        hard = setTimeout(() => end('hard'), 1800000); hard?.unref?.();
    }
    return {signal:controller.signal, touch, dispose, error() {
        if (kind === 'cancel') return new DOMException('请求已取消','AbortError');
        if (kind === 'idle') return new DOMException('模型服务连续 3 分钟未发送数据，等待超时，回答可能不完整。','TimeoutError');
        if (kind === 'hard') return new DOMException('请求已达到 30 分钟总时限并超时，回答可能不完整。','TimeoutError');
    }};
}

// Normalize only network errors, never protocol/size-limit diagnostics.
async function readSegment(reader, clock) {
    try { return await reader.read(); }
    catch { throw clock.error() ?? Error('模型服务连接中断，回答可能不完整。'); }
}

async function* lines(body, markUnterminated, clock) {
    const reader = body.getReader(), decoder = new TextDecoder('utf-8', {fatal: true});
    let bytes = 0, length = 0, skipLF = false;
    // A long line may arrive one byte at a time. Scan only the new segment;
    // compact small slices into blocks once, then assemble once at a delimiter.
    const pieces = [], blocks = [];
    function append(s) {
        if (!s) return;
        length += s.length;
        if (length > maxFrame) throw Error('流式响应行过长');
        pieces.push(s);
        if (pieces.length === 256) { blocks.push(pieces.join('')); pieces.length = 0; }
    }
    function take(s = '') {
        if (!length) {
            if (s.length > maxFrame) throw Error('流式响应行过长');
            return s;
        }
        append(s);
        const last = pieces.join('');
        let line = last;
        if (blocks.length) { blocks.push(last); line = blocks.join(''); }
        blocks.length = pieces.length = length = 0;
        return line;
    }
    try {
        while (true) {
            const {value, done} = await readSegment(reader,clock);
            if (value?.byteLength) clock.touch();
            bytes += value?.byteLength || 0;
            if (bytes > 16 * maxFrame) throw Error('流式响应超过大小限制');
            let str;
            try { str = decoder.decode(value, {stream: !done}); }
            catch { throw Error('响应不是有效的 UTF-8 文本'); }
            let start = skipLF && str[0] === '\n' ? 1 : 0;
            if (str.length) skipLF = false;
            for (let i = start; i < str.length; i++) {
                if (str[i] !== '\n' && str[i] !== '\r') continue;
                const line = take(str.slice(start, i));
                if (str[i] === '\r') {
                    if (i + 1 === str.length) skipLF = true;
                    else if (str[i+1] === '\n') i++;
                }
                start = i + 1;
                yield line;
            }
            append(str.slice(start));
            if (done) { if (length) { markUnterminated?.(); yield take(); } break; }
        }
    } finally {
        try { await reader.cancel(); } catch { /* aborted already */ }
        reader.releaseLock();
    }
}

async function* frames(source, ndjson) {
    let data = [], length = 0;
    for await (const line of source) {
        if (ndjson) { if (line.trim()) yield line; continue; }
        if (!line) {
            if (data.length) yield data.join('\n');
            data = []; length = 0;
        } else if (line.startsWith('data:') || line === 'data') {
            const part = line.slice(5).replace(/^ /, '');
            length += part.length + 1;
            if (length > maxFrame || data.length >= 4096) throw Error('流式事件过大');
            data.push(part);
        }
    }
    if (data.length) yield data.join('\n');
}

async function* responseFrames(response, provider, clock) {
    let unterminated = false;
    const source = lines(response.body, () => { unterminated = true; },clock), ndjson = provider === 'ollama';
    const mime = (response.headers.get('content-type') || '').split(';',1)[0].trim().toLowerCase();
    if (mime === 'text/html' || mime === 'application/xhtml+xml') {
        try { await response.body.cancel(); } catch {}
        throw Error('模型接口返回了网页，请核对服务地址和协议');
    }
    const ambiguous = !mime || mime === 'text/plain' || mime === 'application/octet-stream';
    if (!ambiguous && !/^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)$/.test(mime)) {
        yield* frames(source, ndjson); return;
    }
    // Some gateways advertise JSON even when sending SSE/NDJSON. Classify from the
    // wire; never consume the body twice or retry a potentially billed generation.
    const encoder = new TextEncoder();
    let collecting = false, sawExtension = false, size = 0, fragments = [];
    try {
        for (;;) {
            const {value:line, done} = await source.next();
            if (done) break;
            if (!collecting && line.trim()) {
                if (ambiguous && line.trimStart().startsWith('<')) throw Error('模型接口返回了网页，请核对服务地址和协议');
                const sse = /^(?::|(?:data|event|id|retry)(?::|$))/.test(line);
                const jsonStart = /^[{\[]/.test(line.trimStart());
                if (sawExtension && jsonStart) throw Error('模型服务混用了不兼容的响应格式');
                let sequence = false, terminalLine = false;
                if (!sse && ndjson && !unterminated && line.trimStart()[0] === '{') {
                    try {
                        const row = JSON.parse(line);
                        terminalLine = ambiguous && row?.done === true;
                        sequence = row?.done === false || terminalLine;
                    } catch { /* pretty JSON */ }
                }
                if (sse || sequence) {
                    if (terminalLine && size + encoder.encode(line).length + 1 > maxFrame) throw Error('整包 JSON 响应超过大小限制');
                    async function* replay() {
                        yield line;
                        for await (const next of source) {
                            // A proxy might prepend an SSE comment to its HTML error page.
                            if (ambiguous && next.trimStart().startsWith('<')) throw Error('模型接口返回了网页，请核对服务地址和协议');
                            yield next;
                        }
                    }
                    yield* frames(replay(), !sse); return;
                }
                // SSE permits extension fields, including a field name without a
                // colon. Keep scanning those bounded preamble lines; a JSON
                // completion may only start with an object (or JSON array).
                collecting = !ambiguous || jsonStart;
                if (!collecting) sawExtension = true;
            }
            size += encoder.encode(line).length + 1;
            if (size > maxFrame) throw Error('整包 JSON 响应超过大小限制');
            // Leading empty lines can otherwise create a large sparse collection.
            if (collecting) fragments.push(line);
        }
        let item;
        try { item = JSON.parse(fragments.join('\n')); }
        catch { throw Error('模型服务返回了无效 JSON'); }
        yield {complete:item};
    } finally { await source.return(); }
}

// An HTTP-successful response can still contain a terminal provider error.
// Interpret only the protocol's structured discriminant, never its message,
// arbitrary metadata, request IDs, or numbers embedded in free-form text.
const rateHint = '模型服务报告限流，请稍后手动重试或检查配额。';
const quotaHint = '模型服务报告额度不足，请检查账户额度。';
const authHint = '模型服务报告认证失败，请核对当前服务的密钥。';
const overloadHint = '模型服务当前过载，请稍后手动重试。';
const unavailableHint = '模型服务暂时不可用，请检查服务状态后手动重试。';
const openaiErrors = new Map([
    ['rate_limit_exceeded',rateHint], ['insufficient_quota',quotaHint],
    ['invalid_api_key',authHint], ['server_error',unavailableHint],
]);
const anthropicErrors = new Map([
    ['overloaded_error',overloadHint], ['rate_limit_error',rateHint], ['authentication_error',authHint],
]);
const routerErrors = new Map([
    ['provider_overloaded',overloadHint], ['provider_unavailable',unavailableHint],
    ['authentication',authHint], ['rate_limit_exceeded',rateHint],
    [429,rateHint], [502,unavailableHint], [503,unavailableHint], [401,authHint], [402,quotaHint],
]);
const geminiErrors = new Map([
    ['RESOURCE_EXHAUSTED',rateHint], ['UNAVAILABLE',unavailableHint], ['UNAUTHENTICATED',authHint],
]);
function providerFailure(provider, envelope, fallback) {
    let hint;
    if (provider==='anthropic') hint=anthropicErrors.get(envelope?.type);
    else if (provider==='gemini') hint=geminiErrors.get(envelope?.status);
    else if (routerErrorFormat(provider)) hint=routerErrors.get(envelope?.metadata?.error_type) ?? routerErrors.get(envelope?.code);
    else if (provider==='openai' || usesResponses(provider)) hint=openaiErrors.get(envelope?.code);
    return Error(hint ?? fallback);
}

function completeText(provider, item, reportUsage) {
    const invalid='模型服务未返回有效的完整回答';
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error(invalid);
    if (item.error || item.type==='error') throw providerFailure(provider,
        usesResponses(provider) && item.type==='error' ? item : item.error,invalid);
    let text, reason, normal = [], meta = item;
    const parts = value => Array.isArray(value) ? value : [];
    if (usesChatCompletions(provider)) {
        const choice = primaryChoice(item.choices), msg = choice?.message;
        if (routerErrorFormat(provider) && choice?.error) throw providerFailure(provider,choice.error,invalid);
        if (!msg || (Object.hasOwn(msg,'role') && msg.role !== 'assistant')) throw Error('缺少助手回答');
        reason = msg.refusal ? 'refusal' : choice.finish_reason;
        normal = ['stop'];
        text = publicTextChunks(msg.content);
    } else if (provider === 'cohere') {
        if (item.message?.role !== 'assistant') throw Error('缺少助手回答');
        reason = item.finish_reason; normal = ['COMPLETE','STOP_SEQUENCE'];
        text = parts(item.message.content).filter(p=>p?.type === 'text' && typeof p.text === 'string').map(p=>p.text).join('');
        meta = {type:'message-end',delta:item};
    } else if (usesResponses(provider)) {
        const rows = parts(item.output).filter(m=>m?.type === 'message' && m.role === 'assistant');
        const content = rows.flatMap(m=>parts(m.content));
        reason = content.some(p=>p?.type === 'refusal') ? 'refusal'
            : rows.some(m=>m.status && m.status !== 'completed') ? 'incomplete' : item.status;
        normal = ['completed'];
        text = content.filter(p=>p?.type === 'output_text' && typeof p.text === 'string').map(p=>p.text).join('');
        meta = {response:item};
    } else if (provider === 'anthropic') {
        if (item.role && item.role !== 'assistant') throw Error('缺少助手回答');
        reason = item.stop_reason; normal = ['end_turn','stop_sequence'];
        text = parts(item.content).filter(p=>p?.type === 'text' && typeof p.text === 'string').map(p=>p.text).join('');
        meta = {type:'message_start',message:item};
    } else if (provider === 'gemini') {
        if (item.promptFeedback?.blockReason && item.promptFeedback.blockReason !== 'BLOCK_REASON_UNSPECIFIED') throw Error('Gemini 拦截了本次输入');
        const c = parts(item.candidates).find(v=>v && (v.index ?? 0) === 0);
        reason = c?.finishReason; normal = ['STOP'];
        text = parts(c?.content?.parts).filter(p=>p && !p.thought && !p.functionCall && !p.functionResponse && typeof p.text === 'string').map(p=>p.text).join('');
    } else {
        if (item.done !== true || (item.message?.role && item.message.role !== 'assistant')) throw Error('服务未返回完整的助手回答');
        reason = item.done_reason ?? 'stop'; normal = ['stop']; text = item.message?.content;
    }
    if (!normal.includes(reason)) throw Error(stopError(reason,normal) || '服务未确认完整结束');
    if (typeof text !== 'string' || !text) throw Error('模型没有返回可显示的文本');
    reportUsage?.(meta);
    return text;
}

// These are local UTF-16 memory limits, not model token limits. Reject a
// lone surrogate (e.g. a cut emoji) rather than silently replacing it on wire.
const MAX_TEXT_UNITS = 262144;
function checkUnicode(value) {
    if (/[\uD800-\uDFFF]/u.test(value)) throw Error('文本包含不完整的 Unicode 字符，请修复后重试。');
}
function priorMessages(history, limit) {
    if (!Array.isArray(history) || history.length % 2 || history.length > 24) {
        throw Error('历史记录必须为最多 12 对完整的用户和助手文本');
    }
    const messages = [];
    let chars = 0;
    for (let i = 0; i < history.length; i++) {
        const message = history[i], role = i % 2 ? 'assistant' : 'user';
        if (!message || typeof message !== 'object' || Array.isArray(message) ||
            !Object.hasOwn(message, 'role') || !Object.hasOwn(message, 'content') ||
            Reflect.ownKeys(message).length !== 2 || message.role !== role) {
            throw Error('历史记录仅接受交替的用户和助手非空文本');
        }
        const content = message.content;
        if (typeof content !== 'string') throw Error('历史记录仅接受交替的用户和助手非空文本');
        chars += content.length;
        if (chars > limit) throw Error('历史文本超过 ' + limit + ' 个 UTF-16 码元，请减少历史或仅发送本条。');
        if (!content.trim()) throw Error('历史记录仅接受交替的用户和助手非空文本');
        checkUnicode(content);
        messages.push({role, content});
    }
    return messages;
}

// Vendor counts are snapshots of the same request, not additive deltas.
// Never infer counts from text. Claude reports processed input in disjoint
// uncached/read/write fields (the per-TTL creation breakdown overlaps writes).
function usageReporter(provider, callback) {
    if (typeof callback !== 'function') return null;
    const state = {};
    const claudeInput = {};
    return item => {
        let input, output;
        if (provider === 'anthropic') {
            const usage = item.type === 'message_start' ? item.message?.usage : item.type === 'message_delta' ? item.usage : null;
            output = usage?.output_tokens;
            if (usage) {
                // Deltas may omit fields. Preserve their last snapshots instead of
                // adding repeated snapshots or losing a previously reported cache hit.
                for (const key of ['input_tokens','cache_creation_input_tokens','cache_read_input_tokens']) {
                    if (usage[key] != null) claudeInput[key] = usage[key];
                }
                const counts = Object.values(claudeInput);
                if (claudeInput.input_tokens !== undefined && counts.every(n=>Number.isSafeInteger(n) && n>=0)) {
                    input = counts.reduce((a,b)=>a+b,0); // shared validation rejects overflow
                }
            }
        } else if (usesChatCompletions(provider)) {
            input = item.usage?.prompt_tokens; output = item.usage?.completion_tokens;
            if (provider === 'groq') {
                if (!Number.isSafeInteger(input) || input < 0) input = item.x_groq?.usage?.prompt_tokens;
                if (!Number.isSafeInteger(output) || output < 0) output = item.x_groq?.usage?.completion_tokens;
            }
        } else if (provider === 'cohere' && item.type === 'message-end') {
            input = item.delta?.usage?.tokens?.input_tokens; output = item.delta?.usage?.tokens?.output_tokens;
        } else if (usesResponses(provider)) {
            input = item.response?.usage?.input_tokens; output = item.response?.usage?.output_tokens;
        } else if (provider === 'gemini') {
            input = item.usageMetadata?.promptTokenCount; output = item.usageMetadata?.candidatesTokenCount;
        } else if (provider === 'ollama' && item.done === true) {
            input = item.prompt_eval_count; output = item.eval_count;
        }
        let changed = false;
        for (const [key,value] of [['inputTokens',input],['outputTokens',output]]) {
            if (Number.isSafeInteger(value) && value >= 0 && state[key] !== value) {
                state[key] = value; changed = true;
            }
        }
        if (changed) {
            // Optional observers (including a closing UI) must not abort a successful reply.
            try { Promise.resolve(callback({...state})).catch(() => {}); } catch {}
        }
    };
}

// A renderer can append, not revise already displayed text. Match snapshots to
// the exact public assistant content part or fail rather than rewriting history.
function responsesText() {
    const byId = new Map(), byIndex = new Map(), groups = new Set(), order = [];
    let anonymous, chars = 0, count = 0;
    const conflict = () => { throw Error('服务返回的文本快照不一致，回答可能不完整。'); };
    function part(id, index, n = 0, bindAnonymous = false) {
        if ((id !== undefined && (typeof id !== 'string' || !id.length || id.length > 256 || /[\x00-\x1f\x7f]/.test(id))) ||
            (index !== undefined && (!Number.isSafeInteger(index) || index < 0 || index > 65535)) ||
            !Number.isSafeInteger(n) || n < 0 || n > 65535) conflict();
        const a = byId.get(id), b = byIndex.get(index);
        if (a && b && a !== b) conflict();
        let g = a || b;
        if (!g && anonymous && bindAnonymous && groups.size === 1) g = anonymous;
        if (id === undefined && index === undefined) {
            if (groups.size > 1) conflict();
            g = [...groups][0];
        } else if (!g && (anonymous || [...groups].some(x=>
            (index === undefined && x.id === undefined) || (id === undefined && x.index === undefined)))) conflict();
        if (!g) {
            if (groups.size >= 256) conflict();
            g = {parts:new Map()}; groups.add(g);
            if (id === undefined && index === undefined) anonymous = g;
        }
        if (id !== undefined) {
            if (g.id !== undefined && g.id !== id) conflict();
            g.id = id; byId.set(id,g);
        }
        if (index !== undefined) {
            if (g.index !== undefined && g.index !== index) conflict();
            g.index = index; byIndex.set(index,g);
        }
        if (g === anonymous && (g.id !== undefined || g.index !== undefined)) anonymous = undefined;
        if (!g.parts.has(n)) {
            if (++count > 256) conflict();
            g.parts.set(n,{group:g,n,text:'',position:-1,closed:false});
        }
        return g.parts.get(n);
    }
    function add(p, text, snapshot) {
        if (typeof text !== 'string') conflict();
        if (snapshot && !text.startsWith(p.text)) conflict();
        const extra = snapshot ? text.slice(p.text.length) : text;
        if (extra) {
            if (p.closed || (p.position >= 0 && p.position !== order.length - 1)) conflict();
            if (p.position < 0) {
                const prev = order.at(-1);
                if (prev && (prev.group === p.group ? p.n <= prev.n :
                    (prev.group.index !== undefined && p.group.index !== undefined && p.group.index < prev.group.index) ||
                    order.some(x => x.group === p.group))) conflict();
                p.position = order.length; order.push(p);
            }
            if ((chars += extra.length) > 4 * 1024 * 1024) throw Error('回答文本超过大小限制');
            p.text += extra;
        }
        if (snapshot) p.closed = true;
        return extra;
    }
    return {
        event(e) {
            const snapshot = e.type === 'response.output_text.done';
            return add(part(e.item_id,e.output_index,e.content_index),snapshot ? e.text : e.delta,snapshot);
        },
        complete(r) {
            if (r?.status !== undefined && r.status !== 'completed') conflict();
            // Indices can arrive after their IDs. Validate all known positions once
            // more before accepting even a metadata-only terminal event.
            let lastIndex = -1;
            for (const p of order) if (p.group.index !== undefined) {
                if (p.group.index < lastIndex) conflict();
                lastIndex = p.group.index;
            }
            if (r?.output === undefined) return '';
            if (!Array.isArray(r.output) || r.output.length > 4096) conflict();
            const publicParts = [];
            for (const [i,m] of r.output.entries()) {
                if (m?.type !== 'message' || m.role !== 'assistant') continue;
                if ((m.status !== undefined && m.status !== 'completed') || !Array.isArray(m.content)) conflict();
                for (const [n,c] of m.content.entries()) {
                    if (c?.type === 'refusal') throw Error(stopError('refusal',[]));
                    if (c?.type === 'output_text') {
                        if (publicParts.length === 256) conflict();
                        publicParts.push({i,n,id:m.id,text:c.text});
                    }
                }
            }
            const seen = new Set(), suffix = [];
            for (const {i,n,id,text} of publicParts) {
                const p = part(id,i,n,publicParts.length===1);
                if (seen.has(p)) conflict();
                if (text && p.position >= 0 && p.position !== seen.size) conflict();
                suffix.push(add(p,text,true));
                if (p.text) seen.add(p);
            }
            if (seen.size !== order.length) conflict();
            return suffix.join('');
        },
    };
}

// Read server-reported decoding time only. Wall-clock request latency includes
// model loading, queueing, prompt evaluation and network/renderer delays.
function performanceReporter(provider, url, callback) {
    const localLlama = (provider==='lmstudio' || provider==='openai') &&
        (url.hostname==='localhost' || url.hostname==='[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname));
    if (typeof callback !== 'function' || (!localLlama && provider!=='ollama' && provider!=='groq')) return null;
    let count, seconds, paired=false, conflict=false, loadMs;
    function sample(n,t) {
        if (n!==undefined) {
            if (!Number.isSafeInteger(n) || n<0 || (count!==undefined && n!==count)) conflict=true;
            count=n;
        }
        if (t!==undefined) {
            if (!Number.isFinite(t) || t<=0 || t>Number.MAX_SAFE_INTEGER || (seconds!==undefined && t!==seconds)) conflict=true;
            seconds=t;
        }
        if (n!==undefined && t!==undefined) paired=true; // never stitch different reports
    }
    return {
        observe(item) {
            if (provider==='ollama') {
                if (item.done!==true) return;
                if (Number.isSafeInteger(item.load_duration) && item.load_duration>=0) loadMs=item.load_duration/1e6;
                if (Number.isSafeInteger(item.eval_duration)) sample(item.eval_count,item.eval_duration/1e9);
            } else if (localLlama) {
                const t=item.timings;
                if (t && typeof t.predicted_ms==='number' && t.predicted_ms<=Number.MAX_SAFE_INTEGER)
                    sample(t.predicted_n,t.predicted_ms/1000);
            } else {
                for (const u of [item.usage,item.x_groq?.usage]) {
                    if (u!=null) sample(u.completion_tokens,u.completion_time);
                }
            }
        },
        finish() {
            const report={};
            const rate=paired && !conflict ? count/seconds : NaN;
            if (Number.isFinite(rate) && rate>=0 && rate<=Number.MAX_SAFE_INTEGER) report.outputTokensPerSecond=rate;
            if (loadMs!==undefined) report.loadMs=loadMs;
            if (Object.keys(report).length) {
                try { Promise.resolve(callback(report)).catch(()=>{}); } catch {}
            }
        },
    };
}

// IPC preflights before replacing an active request. Other callers enter
// through streamText, so enforce the same checks again at the wire boundary.
export function validateTextRequest({provider, baseURL, apiKey, model, text, history = [], longHistory = false,
    outputTokenLimit, chatLimitField, ollamaUnloadAfter, bufferedReply} = {}) {
    if (bufferedReply !== undefined && (!supportsBufferedReply(provider) || typeof bufferedReply !== 'boolean'))
        throw Error('当前协议不接受此整包 JSON 选项。');
    if (typeof longHistory !== 'boolean') throw Error('长历史选项必须是布尔值。');
    if (typeof model !== 'string' || !model.trim() || model.length > 1024 ||
        typeof text !== 'string') throw Error('模型 ID 或输入文本无效');
    if (text.length > MAX_TEXT_UNITS) throw Error('本条输入超过 ' + MAX_TEXT_UNITS + ' 个 UTF-16 码元，请缩短后重试。');
    if (!text.trim()) throw Error('模型 ID 或输入文本无效');
    checkUnicode(text);
    const url = endpoint(provider, baseURL, model);
    if (apiKey && (typeof apiKey !== 'string' || /[^\x21-\x7e]/.test(apiKey))) throw Error('密钥格式无效');
    if (outputTokenLimit !== undefined && (!Number.isInteger(outputTokenLimit) ||
        outputTokenLimit < 1 || outputTokenLimit > 65536)) throw Error('输出上限须为 1 到 65536 的整数');
    if (ollamaUnloadAfter !== undefined && (provider !== 'ollama' || typeof ollamaUnloadAfter !== 'boolean'))
        throw Error('仅 Ollama 原生协议支持布尔型卸载选项。');
    if (chatLimitField !== undefined && !['max_tokens','max_completion_tokens'].includes(chatLimitField)) {
        throw Error('Chat Completions 输出上限字段无效');
    }
    const messages = priorMessages(history, longHistory ? MAX_TEXT_UNITS : 65536);
    messages.push({role:'user', content:text});
    return {url, messages};
}

export async function* streamText({provider, baseURL, apiKey, model, text, history, longHistory, signal, requestUsage = false,
    onUsage, onDelivery, onPerformance, outputTokenLimit, chatLimitField, ollamaUnloadAfter, bufferedReply} = {}) {
    const {url, messages} = validateTextRequest({provider, baseURL, apiKey, model, text, history, longHistory,
        outputTokenLimit, chatLimitField, ollamaUnloadAfter, bufferedReply});
    const headers = {'content-type':'application/json', accept: bufferedReply === true ? 'application/json' : provider === 'ollama' ? 'application/x-ndjson' : 'text/event-stream'};
    const payload = provider === 'gemini'
        ? {contents:messages.map(m=>({role:m.role === 'assistant' ? 'model' : 'user', parts:[{text:m.content}]}))}
        : usesResponses(provider)
        ? {model:model.trim(), stream:true, input:messages.length === 1 ? text : messages, store:false}
        : {model:model.trim(), stream:bufferedReply !== true, messages};
    if (ollamaUnloadAfter === true) payload.keep_alive = 0;
    if (!bufferedReply && (provider === 'openai' || provider === 'openrouter') && requestUsage === true) payload.stream_options = {include_usage:true};
    if (outputTokenLimit !== undefined) {
        if (['nvidia','huggingface','mistral','lmstudio'].includes(provider)) payload.max_tokens = outputTokenLimit;
        else if (provider === 'groq') payload.max_completion_tokens = outputTokenLimit;
        else if (usesChatCompletions(provider)) payload[chatLimitField ?? (provider === 'openrouter' ? 'max_tokens' : 'max_completion_tokens')] = outputTokenLimit;
        else if (provider === 'cohere') payload.max_tokens = outputTokenLimit;
        else if (usesResponses(provider)) payload.max_output_tokens = outputTokenLimit;
        else if (provider === 'gemini') payload.generationConfig = {maxOutputTokens:outputTokenLimit};
        else if (provider === 'ollama') payload.options = {num_predict:outputTokenLimit};
    }
    const reportUsage = usageReporter(provider,onUsage);
    if (provider === 'anthropic') {
        headers['anthropic-version'] = '2023-06-01';
        if (apiKey) headers['x-api-key'] = apiKey;
        payload.max_tokens = outputTokenLimit ?? 4096;
    } else if (provider === 'gemini') {
        if (apiKey) headers['x-goog-api-key'] = apiKey;
    } else if (apiKey) headers.authorization = 'Bearer ' + apiKey;
    const clock = generationClock(signal);
    try {
        let response;
        try {
            response = await fetch(url, {method:'POST', headers, body:JSON.stringify(payload), signal:clock.signal,
                redirect:'manual', credentials:'omit', cache:'no-store'});
        } catch { throw clock.error() ?? Error('无法连接到模型服务'); }
        clock.touch();
        yield* readReply(response, provider, clock, reportUsage, onDelivery, performanceReporter(provider,url,onPerformance));
    } finally { clock.dispose(); }
}

export class NvidiaAcceptedError extends Error {
    constructor() { super('NVIDIA 已接受请求，但尚未返回回答。本窗口不会自动查询或重试。'); }
}
async function* readReply(response, provider, clock, reportUsage, onDelivery, perf) {
    if (provider === 'nvidia' && response.status === 202) {
        // Accepted is not a completed generation. Do not follow a status URL,
        // wait for its body, reveal request identifiers, or repeat the POST.
        response.body?.cancel().catch(()=>{});
        throw new NvidiaAcceptedError();
    }
    if (!response.ok) await rejectHttpResponse(response);
    if (!response.body) throw Error('模型服务未返回数据流');
    let sawText = false, sawRefusal = false, notified = false, primaryStopped = false;
    const hiddenBlocks = new Set(), choiceState = {};
    const responseText = usesResponses(provider) ? responsesText() : null;
    const delivery = mode => {
        if (notified || typeof onDelivery !== 'function') return;
        notified = true;
        try { Promise.resolve(onDelivery(mode)).catch(()=>{}); } catch {}
    };
    for await (const raw of responseFrames(response, provider,clock)) {
        if (typeof raw !== 'string') {
            const text = completeText(provider,raw.complete,reportUsage);
            delivery('json'); yield text;
            perf?.observe(raw.complete); perf?.finish(); return;
        }
        if (!raw.trim()) continue;
        if (usesChatCompletions(provider) && raw.trim() === '[DONE]') {
            if (sawRefusal) throw Error(stopError('refusal', []));
            if (!sawText) throw Error('模型没有返回可显示的文本');
            perf?.finish();
            return;
        }
        let item;
        try { item = JSON.parse(raw); } catch { throw Error('模型服务返回了无效流式事件'); }
        if (!item || typeof item !== 'object') throw Error('模型服务报告流式错误');
        if (item.error || item.type === 'error') throw providerFailure(provider,
            usesResponses(provider) && item.type==='error' ? item : item.error,'模型服务报告流式错误');
        delivery('stream');
        reportUsage?.(item);
        let delta, done = false, failure = '';
        if (usesChatCompletions(provider)) {
            const c = primaryChoice(item.choices,choiceState);
            if (c?.finish_reason==='stop') { primaryStopped=true; perf?.observe(item); }
            else if (provider==='groq' && primaryStopped && !c && (!item.choices || item.choices.length===0)) perf?.observe(item);
            if (routerErrorFormat(provider) && c?.error) throw providerFailure(provider,c.error,'模型服务报告流式错误');
            const block = c?.delta;
            // Delta schemas allow null/omitted roles after the opening chunk.
            if (block?.role != null && block.role !== 'assistant') throw Error('缺少助手回答');
            delta = publicTextChunks(block?.content);
            if (typeof c?.delta?.refusal === 'string' && c.delta.refusal) { sawRefusal = true; delta = c.delta.refusal; }
            failure = stopError(c?.finish_reason, ['stop']);
            if (sawRefusal && c?.finish_reason === 'stop') failure = stopError('refusal', []);
        }
        else if (provider === 'cohere') {
            const block = item.delta?.message?.content, index = item.index ?? 0;
            if (item.type === 'content-start') {
                if (block?.type && block.type !== 'text') {
                    if (hiddenBlocks.size >= 256) throw Error('响应内容块过多');
                    hiddenBlocks.add(index);
                } else hiddenBlocks.delete(index);
            }
            if (item.type === 'content-end') hiddenBlocks.delete(index);
            if (item.type === 'content-delta' && !hiddenBlocks.has(index) && (!block?.type || block.type === 'text')) delta = block?.text;
            if (item.type === 'message-end') {
                done = true;
                const reason = item.delta?.finish_reason;
                if (!['COMPLETE','STOP_SEQUENCE'].includes(reason)) failure = stopError(reason,[]) || '服务未确认完整结束';
            }
        }
        else if (provider === 'gemini') {
            const blocked = item.promptFeedback?.blockReason;
            if (blocked && blocked !== 'BLOCK_REASON_UNSPECIFIED') throw Error('Gemini 拦截了本次输入');
            const choice = item.candidates?.find(c=>c && (c.index ?? 0) === 0);
            const reason = choice?.finishReason;
            failure = stopError(reason,['STOP','FINISH_REASON_UNSPECIFIED']);
            if (!failure || reason === 'MAX_TOKENS') delta = choice?.content?.parts?.filter(p=>p && !p.thought && !p.functionCall && !p.functionResponse && typeof p.text === 'string').map(p=>p.text).join('');
            done = reason === 'STOP';
        }
        else if (usesResponses(provider)) {
            if (item.type === 'response.failed' || item.type === 'response.incomplete') {
                throw providerFailure(provider,item.type==='response.failed' ? item.response?.error : undefined,
                    '模型服务未完成本次响应，已收到的文本可能不完整');
            }
            if (item.type === 'response.output_text.delta' || item.type === 'response.output_text.done') delta = responseText.event(item);
            if (item.type === 'response.refusal.delta' || item.type === 'response.refusal.done') sawRefusal = true;
            done = item.type === 'response.completed';
            if (done && sawRefusal) failure = stopError('refusal', []);
            else if (done) delta = responseText.complete(item.response);
        }
        else if (provider === 'ollama') {
            delta = item.message?.content; done = item.done === true;
            if (done) failure = stopError(item.done_reason,['stop']);
        }
        else {
            if (item.type === 'content_block_delta' && item.delta?.type === 'text_delta') delta = item.delta.text;
            if (item.type === 'content_block_start' && item.content_block?.type === 'text') delta = item.content_block.text;
            if (item.type === 'message_delta') failure = stopError(item.delta?.stop_reason,['end_turn','stop_sequence']);
            done = item.type === 'message_stop';
        }
        if (typeof delta === 'string' && delta) { sawText = true; yield delta; }
        if (failure) throw Error(failure);
        if (done) {
            if (!sawText) throw Error('模型没有返回可显示的文本');
            if (provider==='ollama') { perf?.observe(item); perf?.finish(); }
            return;
        }
    }
    throw Error('响应提前结束，已收到的文本可能不完整');
}
