// Explicit metadata-only GETs. Pagination cursors are values, never destinations.
import { rejectHttpResponse } from './http-error.js';
const defaults = Object.freeze({
    anthropic:'https://api.anthropic.com', openai:'https://api.openai.com',
    responses:'https://api.openai.com', ollama:'http://127.0.0.1:11434',
    openrouter:'https://openrouter.ai',
    huggingface:'https://router.huggingface.co',
    cohere:'https://api.cohere.com',
    xai:'https://api.x.ai',
    nvidia:'https://integrate.api.nvidia.com',
    mistral:'https://api.mistral.ai',
    groq:'https://api.groq.com',
    lmstudio:'http://localhost:1234',
    gemini:'https://generativelanguage.googleapis.com',
});
const MAX_BYTES = 2 * 1024 * 1024, MAX_PAGES = 8, MAX_MODELS = 256;
const MAX_ROUTER_MODELS = 1024;
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 512 &&
    id === id.trim() && !/[\u0000-\u001f\u007f]/.test(id);
const messages = Object.freeze({
    CATALOG_CONNECTION:'模型目录连接中断或无法连接服务',
    CATALOG_TIMEOUT:'模型列表请求超时',
    CATALOG_FORMAT:'模型目录不是预期的 JSON 列表',
    CATALOG_TOO_LARGE:'模型列表数据超过大小限制',
});
export class CatalogError extends Error {
    constructor(code) {
        const known = Object.hasOwn(messages,code);
        super(known ? messages[code] : '模型列表查询未完成');
        this.name = 'CatalogError';
        this.code = known ? code : 'CATALOG_UNKNOWN';
    }
}
function checkCancelled(signal,timeout) {
    if (signal?.aborted) throw new DOMException('模型列表请求已取消','AbortError');
    if (timeout.aborted) throw new CatalogError('CATALOG_TIMEOUT');
}

function buildURL(provider, baseURL) {
    if (!Object.hasOwn(defaults, provider)) throw Error('不支持的模型列表协议');
    let url;
    try { url = new URL(baseURL || defaults[provider]); } catch { throw Error('模型服务地址格式无效'); }
    const local = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
    if (url.username || url.password || url.search || url.hash ||
        (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
        throw Error('模型服务地址须为 HTTPS 或本机 HTTP，且不可包含凭据、查询或片段');
    }
    let path = url.pathname.replace(/\/+$/, '');
    if (provider === 'nvidia' || provider === 'huggingface') {
        if (!['','/v1','/v1/models','/v1/chat/completions'].includes(path)) throw Error(provider === 'nvidia' ? 'NVIDIA NIM 服务地址不匹配' : 'Hugging Face 路由服务地址不匹配');
        url.pathname = '/v1/models'; return url;
    }
    if (provider === 'xai') {
        if (path && !/\/v1(?:\/(?:language-models|responses|models))?$/.test(path)) throw Error('xAI Responses 服务地址不匹配');
        url.pathname = (path.replace(/\/(?:language-models|responses|models)$/, '') || '/v1') + '/language-models';
        return url;
    }
    if (provider === 'lmstudio') {
        url.pathname = path.replace(/\/(?:api\/)?v1(?:\/(?:models|chat\/completions))?$/,'') + '/api/v1/models';
        return url;
    }
    if (provider === 'cohere') {
        if (!['','/v1','/v1/models','/v2','/v2/chat'].includes(path)) throw Error('Cohere 原生服务地址不匹配');
        url.pathname = '/v1/models'; url.searchParams.set('endpoint','chat'); url.searchParams.set('page_size','100');
    } else if (provider === 'gemini') {
        if (path && path !== '/v1beta') throw Error('Gemini 原生接口地址应为根目录或 /v1beta');
        url.pathname = '/v1beta/models'; url.searchParams.set('pageSize','100');
    } else if (provider === 'ollama') {
        path = path.replace(/\/api\/(chat|tags|show|ps)$/,'/api');
        if (!path || path === '/v1') path = '/api';
        else if (path.endsWith('/ollama')) path += '/api';
        url.pathname = path + '/tags';
    } else {
        path = path.replace(provider === 'anthropic' ? /\/(messages|models)$/ : /\/(chat\/completions|responses|models)$/, '');
        if (!path || (provider === 'anthropic' && path.endsWith('/anthropic'))) path += provider === 'openrouter' ? '/api/v1' : provider === 'groq' ? '/openai/v1' : '/v1';
        url.pathname = path + '/models';
        if (provider === 'anthropic') url.searchParams.set('limit','100');
    }
    return url;
}

async function pageJSON(response, budget) {
    if (!response.body) throw new CatalogError('CATALOG_FORMAT');
    const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (mime === 'text/html' || mime === 'application/xhtml+xml') {
        try { await response.body.cancel(); } catch {}
        throw new CatalogError('CATALOG_FORMAT');
    }
    if (Number(response.headers.get('content-length')) > budget.left) {
        try { await response.body.cancel(); } catch {}
        throw new CatalogError('CATALOG_TOO_LARGE');
    }
    const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', {fatal:true});
    let text = '';
    try {
        for (;;) {
            let next;
            try { next = await reader.read(); } catch { throw new CatalogError('CATALOG_CONNECTION'); }
            const {value,done} = next;
            if (done) break;
            budget.left -= value.byteLength;
            if (budget.left < 0) throw new CatalogError('CATALOG_TOO_LARGE');
            try { text += decoder.decode(value,{stream:true}); } catch { throw new CatalogError('CATALOG_FORMAT'); }
        }
        try { text += decoder.decode(); } catch { throw new CatalogError('CATALOG_FORMAT'); }
    } finally {
        try { await reader.cancel(); } catch { /* disconnected */ }
        reader.releaseLock();
    }
    try { return JSON.parse(text); } catch { throw new CatalogError('CATALOG_FORMAT'); }
}

function metadataReader(provider, apiKey, signal, completeOnly=false) {
    const headers = {accept:'application/json'};
    if (apiKey && (typeof apiKey !== 'string' || /[^\x21-\x7e]/.test(apiKey))) throw Error('密钥格式无效');
    if (provider === 'anthropic') {
        headers['anthropic-version'] = '2023-06-01';
        if (apiKey) headers['x-api-key'] = apiKey;
    } else if (provider === 'gemini') {
        if (apiKey) headers['x-goog-api-key'] = apiKey;
    } else if (apiKey) headers.authorization = 'Bearer ' + apiKey;
    const timeout = AbortSignal.timeout(20000), all = signal ? AbortSignal.any([signal,timeout]) : timeout;
    const budget = {left:MAX_BYTES};
    return async function read(url, body) {
        let response;
        try {
            response = await fetch(url,{method:body === undefined ? 'GET' : 'POST',
                headers:body === undefined ? headers : {...headers,'content-type':'application/json'},
                body,signal:all,redirect:'manual',credentials:'omit',cache:'no-store'});
        } catch {
            checkCancelled(signal,timeout);
            throw new CatalogError('CATALOG_CONNECTION');
        }
        if (!response.ok) await rejectHttpResponse(response);
        if (completeOnly && (response.status!==200 || response.headers.has('content-range'))) {
            response.body?.cancel().catch(()=>{});
            throw new CatalogError('CATALOG_FORMAT');
        }
        try { return await pageJSON(response,budget); }
        catch (err) {
            checkCancelled(signal,timeout);
            if (err instanceof CatalogError) throw err;
            throw Error('模型列表读取失败');
        }
    };
}

// Normalize only a simple Ollama name's documented default tag; leave
// registries, digests, case and other tags untouched.
const residencyId = id => /^(?:[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9][a-z0-9_-]*)*$/.test(id) ? id+':latest' : id;
// Snapshot only: do not infer unload success, CPU allocation, or an
// ongoing state. Never pass back other users' model IDs or the raw response.
export async function inspectOllamaResidency({provider,baseURL,apiKey,model,signal} = {}) {
    if (provider !== 'ollama' || !validId(model)) throw Error('Ollama 模型配置无效');
    const url = buildURL(provider,baseURL);
    url.pathname = url.pathname.replace(/\/tags$/, '/ps');
    const json = await metadataReader(provider,apiKey,signal,true)(url);
    const unknown = {state:'unknown'};
    if (!Array.isArray(json?.models) || json.models.length > MAX_MODELS || json.error ||
        json.truncated || json.has_more || json.next || json.next_cursor) return unknown;
    let match;
    for (const row of json.models) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return unknown;
        const ids = [row.name,row.model].filter(x=>x!==undefined);
        if (!ids.length || !ids.every(validId) || ids.some(id=>residencyId(id)!==residencyId(ids[0]))) return unknown;
        if (residencyId(ids[0])!==residencyId(model)) continue;
        if (match) return unknown; // No instance identifier: do not merge duplicate measurements.
        match=row;
    }
    if (!match) return {state:'not-listed'};
    const result = {state:'loaded'};
    if (Number.isSafeInteger(match.size) && match.size>=0) result.sizeBytes = match.size;
    if (Number.isSafeInteger(match.size_vram) && match.size_vram>=0 &&
        (result.sizeBytes===undefined || match.size_vram<=result.sizeBytes)) result.vramBytes = match.size_vram;
    return result;
}

export async function inspectOllamaCapabilities({provider,baseURL,apiKey,model,signal} = {}) {
    if (provider !== 'ollama' || typeof model !== 'string' || !model || model !== model.trim() ||
        model.length > 512 || /[\u0000-\u001f\u007f]/.test(model)) throw Error('Ollama 模型配置无效');
    const url = buildURL('ollama',baseURL);
    url.pathname = url.pathname.replace(/\/tags$/, '/show');
    const json = await metadataReader(provider,apiKey,signal)(url,JSON.stringify({model}));
    if (!json || typeof json !== 'object' || Array.isArray(json) || json.error) throw new CatalogError('CATALOG_FORMAT');
    const caps = json.capabilities;
    if (!Array.isArray(caps) || !caps.length || caps.length > 128 ||
        !caps.every(c=>typeof c === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(c))) return {completion:null,embedding:null};
    return {completion:caps.includes('completion'), embedding:caps.includes('embedding')};
}

// Keep the first bounded set of IDs, but finish scanning the size-limited metadata:
// a later card may prove an earlier unloaded/unknown ID is a loaded instance.
function lmStudioCatalog(rows) {
    const states = new Map();
    let truncated = false;
    const add = (id, state, training) => {
        if (!validId(id)) return;
        if (!states.has(id) && states.size >= MAX_MODELS) { truncated = true; return; }
        const previous = states.get(id);
        // Load status and training metadata describe different things. Merge
        // declarations independently so a later alias never masks a conflict.
        states.set(id, {load:Math.max(previous?.load ?? 0,state), training:(previous?.training ?? 0) | training});
    };
    for (const row of rows) {
        if (row?.type !== 'llm') continue;
        const instances = row.loaded_instances;
        const trained = row.capabilities?.trained_for_tool_use;
        const training = trained === true ? 1 : trained === false ? 2 : 0;
        let hasInstance = false;
        if (Array.isArray(instances)) for (const it of instances) {
            if (validId(it?.id)) { hasInstance = true; add(it.id, 2, training); }
        }
        if (!hasInstance) add(row.key, Array.isArray(instances) && instances.length === 0 ? 1 : 0, training);
    }
    const loadedIds = [], unloadedIds = [], toolTrainedIds = [], notToolTrainedIds = [];
    for (const [id, {load, training}] of states) {
        if (load === 2) loadedIds.push(id);
        else if (load === 1) unloadedIds.push(id);
        if (training === 1) toolTrainedIds.push(id);
        else if (training === 2) notToolTrainedIds.push(id); // missing (0) or conflicting (3) is unknown
    }
    return {models:[...states.keys()],truncated,loadedIds,unloadedIds,toolTrainedIds,notToolTrainedIds};
}

// The advertised top provider is not a guaranteed route. Only report its explicit
// output limit; context length and account rate/billing limits are not substitutes.
function routerCatalog(rows) {
    const limits = new Map();
    let truncated = false;
    for (const row of rows) {
        const id = row?.id;
        if (!validId(id) || ['input_modalities','output_modalities'].some(k =>
            Array.isArray(row.architecture?.[k]) && !row.architecture[k].includes('text'))) continue;
        if (!limits.has(id)) {
            if (limits.size >= MAX_ROUTER_MODELS) { truncated = true; continue; }
            limits.set(id, undefined);
        }
        const n = row.top_provider?.max_completion_tokens;
        if (!Number.isSafeInteger(n) || n <= 0) continue;
        const prev = limits.get(id);
        // Keep conflicts unknown, even when more duplicates follow truncation.
        limits.set(id, prev === undefined || prev === n ? n : null);
    }
    const outputLimits = [];
    for (const [id,maxTokens] of limits) if (maxTokens != null) outputLimits.push({id,maxTokens});
    return {models:[...limits.keys()],truncated,outputLimits};
}

const hfPolicies = new Set(['auto','default','fastest','cheapest','preferred']);
function huggingFaceCatalog(rows) {
    const models=new Map();
    let truncated=false;
    for (const row of rows) {
        const id=row?.id;
        if (!validId(id) || (row.object!==undefined && row.object!=='model') ||
            ['input_modalities','output_modalities'].some(k=>row.architecture?.[k]!==undefined &&
                (!Array.isArray(row.architecture[k]) || !row.architecture[k].includes('text')))) continue;
        if (!models.has(id)) {
            if (models.size>=MAX_MODELS) { truncated=true; continue; }
            models.set(id,new Map());
        }
        if (!/^[\w.-]+\/[\w.-]+$/.test(id) || !Array.isArray(row.providers)) continue;
        const states=models.get(id);
        for (const entry of row.providers) {
            const slug=entry?.provider;
            if (typeof slug!=='string' || slug.length>64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
                hfPolicies.has(slug)) continue;
            // An explicit conflict or missing status prevents pinning to that slug.
            states.set(slug,states.get(slug)!==false && entry.status==='live');
        }
    }
    const providerRoutes=[];
    let left=2048;
    for (const [id,states] of models) {
        if (!left) break;
        const providers=[];
        for (const [slug,live] of states) if (live) {
            providers.push(slug);
            if (providers.length>=Math.min(64,left)) break;
        }
        if (providers.length) { providerRoutes.push({id,providers}); left-=providers.length; }
    }
    return {models:[...models.keys()],truncated,...(providerRoutes.length?{providerRoutes}:{})};
}

export async function listTextModels({provider,baseURL,apiKey,signal} = {}) {
    const url = buildURL(provider, baseURL);
    const read = metadataReader(provider,apiKey,signal);
    const ids = new Set(), cursors = new Set();
    const result = truncated => ({models:[...ids],truncated});
    for (let page = 0; page < MAX_PAGES; page++) {
        const json = await read(url);
        const rows = ['gemini','ollama','cohere','lmstudio','xai'].includes(provider) ? json?.models : json?.data;
        if (!Array.isArray(rows)) throw new CatalogError('CATALOG_FORMAT');
        if (provider === 'lmstudio') return lmStudioCatalog(rows);
        if (provider === 'openrouter') return routerCatalog(rows);
        if (provider === 'huggingface') return huggingFaceCatalog(rows);
        for (const row of rows) {
            let id;
            if (provider === 'xai' && ['input_modalities','output_modalities'].some(k =>
                !Array.isArray(row?.[k]) || !row[k].includes('text'))) continue;
            // Hosted NIM currently lists IDs without chat capability metadata. Never infer capability from the name.
            if (provider === 'nvidia' && (row?.capabilities?.completion_chat === false || (row?.object !== undefined && row.object !== 'model'))) continue;
            if (provider === 'groq' && row?.active === false) continue;
            if (provider === 'mistral' && row?.capabilities?.completion_chat === false) continue;
            if (provider === 'gemini') {
                if (!Array.isArray(row?.supportedGenerationMethods) || !row.supportedGenerationMethods.includes('generateContent')) continue;
                if (typeof row.name === 'string') id = row.name.replace(/^models\//,'');
                if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(id)) continue;
            } else if (provider === 'cohere') {
                if (Array.isArray(row?.endpoints) && !row.endpoints.includes('chat')) continue;
                id = row?.name;
            } else id = provider === 'ollama' ? row?.name : row?.id;
            if (!validId(id) || ids.has(id)) continue;
            if (ids.size >= MAX_MODELS) return result(true);
            ids.add(id);
        }
        const more = provider === 'anthropic' ? json.has_more === true : provider === 'gemini' ? Boolean(json.nextPageToken) :
            provider === 'cohere' && Boolean(json.next_page_token);
        if (!more) return result(false);
        const token = provider === 'anthropic' ? json.last_id : provider === 'cohere' ? json.next_page_token : json.nextPageToken;
        if (typeof token !== 'string' || !token.trim() || token.length > 4096 || cursors.has(token) || ids.size >= MAX_MODELS) return result(true);
        cursors.add(token);
        url.searchParams.set(provider === 'anthropic' ? 'after_id' : provider === 'cohere' ? 'page_token' : 'pageToken',token);
    }
    return result(true);
}
