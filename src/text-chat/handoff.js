import { isAstra63 } from '../astra.js';

const valid = (s, n) => typeof s === 'string' && s.length <= n && s.length > 0 &&
    s.trim() === s && !/[\u0000-\u001f\u007f]/.test(s);

function dashScopePreset(p,u) {
    // Metadata recognition only. Do not infer a region from names/keys, change
    // 内部实现说明
    if (p.type !== 'openai' || (p.apiMode && p.apiMode !== 'chat-completions') ||
        (p.integration && p.integration !== 'dashscope') || u.protocol !== 'https:' || u.port ||
        !/^https:\/\/[A-Za-z0-9.-]+\/compatible-mode\/v1(?:\/chat\/completions)?\/?$/.test(p.baseURL)) return null;
    const host = u.hostname;
    if (host === 'dashscope.aliyuncs.com') return 'dashscope-beijing';
    if (host === 'dashscope-intl.aliyuncs.com') return 'dashscope-singapore';
    const m = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/.exec(host);
    return m && m[1] !== 'trial' ? (m[2] === 'cn-beijing' ? 'dashscope-beijing' : 'dashscope-singapore') : null;
}

const responseEndpoints = new Map([
    ['api.openai.com', ['/v1/responses', 'openai']],
    ['api.groq.com', ['/openai/v1/responses', 'groq']],
    ['openrouter.ai', ['/api/v1/responses', 'openrouter']],
]);
const hostedChat = new Map([
    ['integrate.api.nvidia.com','nvidia'],
    ['router.huggingface.co','huggingface'],
]);
const chatPaths = ['', '/', '/v1', '/v1/', '/v1/chat/completions', '/v1/chat/completions/'];

function metadata(p, model) {
    if (!valid(p?.name,512) || !valid(model,512) || !valid(p.baseURL,4096) ||
        !['openai','anthropic','gemini','cohere','mistral','groq'].includes(p.type)) return null;
    let u; try { u = new URL(p.baseURL); } catch { return null; }
    const local = ['localhost','[::1]'].includes(u.hostname) || /^127\.\d+\.\d+\.\d+$/.test(u.hostname);
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local)) ||
        u.username || u.password || u.search || u.hash) return null;
    const host = u.hostname.replace(/\.$/, '');
    const route = responseEndpoints.get(host);
    const apiMode = p.apiMode ?? p.capabilities?.apiMode ?? (isAstra63({ ...p, model }) ? 'responses' : undefined);
    if (hostedChat.has(host)) {
        // The hosted catalog also serves non-chat APIs. Neither a model name
        // nor an arbitrary path on this host identifies a text-chat endpoint.
        const preset=hostedChat.get(host);
        if (p.type !== 'openai' || (p.integration != null && p.integration !== preset) ||
            [p.apiMode,p.capabilities?.apiMode].some(mode=>mode!=null && mode!=='chat-completions') ||
            !chatPaths.some(path=>p.baseURL==='https://'+host+path)) return null;
        return {name:p.name, model, baseURL:u.href, preset};
    }
    if (host === 'api.x.ai') {
        // The stock Grok profile uses OpenAI Chat on this same base. A model
        // name is not evidence to migrate protocols. Only honor literal saved
        // routes; URL parsing alone hides explicit ports, dot segments, etc.
        if (p.type !== 'openai' || (p.integration != null && p.integration !== 'xai') ||
            (p.apiMode != null && p.capabilities?.apiMode != null && p.apiMode !== p.capabilities.apiMode) ||
            (apiMode != null && !['responses','chat-completions'].includes(apiMode))) return null;
        const match = /^https:\/\/api\.x\.ai(\/v1(?:\/responses|\/chat\/completions)?)?\/?$/.exec(p.baseURL);
        if (!match) return null;
        const path = match[1] ?? '';
        if ((path === '/v1/responses' && apiMode === 'chat-completions') ||
            (path === '/v1/chat/completions' && apiMode === 'responses')) return null;
        const preset = path === '/v1/responses' || (path === '/v1' && apiMode === 'responses') ? 'xai'
            : apiMode === 'responses' ? 'responses' : 'openai';
        return {name:p.name, model, baseURL:u.href, preset};
    }
    // Many unrelated local gateways also use 1234. Match the saved built-in
    // profile identity AND a literal loopback compatibility base, not port alone.
    if(p.name==='lmstudio' && p.type==='openai' && (!p.integration || p.integration==='lmstudio') &&
        (apiMode==null || apiMode==='chat-completions') &&
        /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):1234\/v1\/?$/.test(p.baseURL))
        return {name:p.name, model, baseURL:p.baseURL, preset:'lmstudio'};
    if (route) {
        const [path, integration] = route;
        let decoded; try { decoded = decodeURIComponent(u.pathname); } catch { return null; }
        if (decoded.replace(/\/{2,}/g, '/').replace(/\/+$/, '').toLowerCase() === path) {
            // URL parsing normalizes ports and dot segments. Only the literal
            // official spelling is evidence that this complete endpoint is intended.
            const literal = 'https://' + host + path;
            if ((p.baseURL !== literal && p.baseURL !== literal + '/') ||
                (p.type !== 'openai' && !(integration === 'groq' && p.type === 'groq')) ||
                (p.integration && p.integration !== integration) ||
                (apiMode != null && apiMode !== 'responses')) return null;
            return {name:p.name, model, baseURL:p.baseURL, preset:'responses'};
        }
    }
    const native = p.type === 'gemini' || (p.type === 'openai' && u.origin === 'https://generativelanguage.googleapis.com'
        && /^\/(v1beta\/?)?$/.test(u.pathname));
    const routerOrigin=p.type==='openai' && u.origin==='https://openrouter.ai';
    const routerChat=routerOrigin && /^\/(?:api\/v1(?:\/chat\/completions|\/models)?\/?)?$/.test(u.pathname);
    // api.cohere.com also hosts an OpenAI-compatible API. Its hostname or profile
    // name alone is not evidence of the native protocol.
    const cohereHost=u.origin==='https://api.cohere.com';
    const coherePath=/^\/v2(?:\/chat)?\/?$/.test(u.pathname);
    const cohereNative=cohereHost && (p.type==='cohere' && (coherePath || u.pathname==='/') ||
        p.type==='openai' && coherePath && !p.apiMode);
    if (p.type==='cohere' && !cohereNative) return null;
    const mistral=(p.type==='openai' || p.type==='mistral') && u.origin==='https://api.mistral.ai' &&
        (!p.integration || p.integration==='mistral') &&
        /^https:\/\/[A-Za-z0-9.-]+(?:\/(?:v1(?:\/chat\/completions|\/models)?\/?)?)?$/.test(p.baseURL);
    if (p.type==='mistral' && !mistral) return null;
    const groq=(p.type==='openai' || p.type==='groq') && u.origin==='https://api.groq.com' &&
        (!p.apiMode || p.apiMode==='chat-completions') && (!p.integration || p.integration==='groq') &&
        /^https:\/\/[A-Za-z0-9.-]+\/openai\/v1(?:\/chat\/completions)?\/?$/.test(p.baseURL);
    if (p.type==='groq' && !groq) return null;
    const preset = native ? 'gemini' : p.type === 'anthropic' ? 'anthropic' : apiMode === 'responses' ? 'responses'
        : p.integration === 'ollama' ? 'ollama' : cohereNative ? 'cohere' : routerChat ? 'openrouter' : mistral ? 'mistral' : groq ? 'groq' : u.hostname === 'api.deepseek.com' ? 'deepseek' : dashScopePreset(p,u) ?? 'openai';
    return {name:p.name, model, baseURL:u.href, preset};
}
export function textProfiles(profiles) {
    return Array.isArray(profiles) ? profiles.map(p=>metadata(p,p?.model)).filter(Boolean) : [];
}
export function resolveTextSelection(profiles, requested) {
    if (!Array.isArray(profiles) || !valid(requested?.name,512) || !valid(requested.model,512)) return null;
    const found = profiles.find(p=>p?.name===requested.name);
    return found ? metadata(found,requested.model) : null;
}
