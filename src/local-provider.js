// Optional Strata connection inspection. GET metadata only: no prompts, tools,
// model loading, port discovery, background polling, or persistent capability cache.
// Contract: Niko1221/Strata 13eedf552417a6a791a7d13c6597e24300ee3a09,
// serve/server.py /health and /v1/models (not /status, /config or /props).
export const LOCAL_CONTEXT_ESTIMATE = 32_768;
export const LOCAL_OUTPUT_ESTIMATE = 4_096;
const BODY_LIMIT = 256 * 1024;
const CHECK_TIMEOUT = 8_000;
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0 ? value : null;
const bool = value => typeof value === 'boolean' ? value : null;
const unknown = () => ({ value: null, source: 'unknown' });

/** URL parsing, not a prefix match: localhost.example is not a loopback host. */
export function isLoopbackURL(value) {
    try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
        const host = url.hostname.toLowerCase();
        return host === 'localhost' || host === '[::1]' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(host);
    } catch { return false; }
}

export const LOCAL_INTEGRATIONS = new Set(['strata', 'basalt']);
export const isManagedLocalIntegration = value => LOCAL_INTEGRATIONS.has(typeof value === 'string' ? value : value?.integration);
export const localIntegrationLabel = value => {
    const k = typeof value === 'string' ? value : value?.integration;
    return k === 'basalt' ? 'Basalt' : k === 'strata' ? 'Strata' : '本地服务';
};

// 2.6.29 + 2.9.0：能设访问密钥的常见本机推理服务默认端口（LM Studio / Basalt Launcher 1235 / Ollama 反代 / Jan / KoboldCpp --password）。
// LM Studio 开了「需要 API Token」、Ollama 前面套了带 Key 的反代时，配置里会有 Key，但它仍是本机模型。
export const LOCAL_SERVER_PORTS = new Set(['1234', '1235', '11434', '1337', '5001']);

/** 识别本机推理引擎（Basalt / Strata / Ollama / LM Studio / llama.cpp 等本机端点），排除带 API Key 的本地云端中转代理。
 *  配置里写 local: true / false 可强制指定。 */
export function isLocalRuntime(profile) {
    if (!profile) return false;
    if (typeof profile.local === 'boolean') return profile.local;
    if (isManagedLocalIntegration(profile)) return true;
    if (!profile.baseURL || !isLoopbackURL(profile.baseURL)) return false;
    if (!profile.apiKey && !profile.authToken) return true;
    try { return LOCAL_SERVER_PORTS.has(new URL(profile.baseURL).port); } catch { return false; }
}

// Compare the whole catalog before selecting: a later row can own the
// requested instance ID even when an earlier row exposes it as a model alias.
function selectStudioModel(api, rows, wanted) {
    const folded = wanted.toLowerCase();
    // Exact spelling wins. Within each tier: instance ID > key > variant.
    const rank = (id, priority) => typeof id !== 'string' ? 0 : id === wanted ? priority + 3
        : id.toLowerCase() === folded ? priority : 0;
    let best = 0, matches = [];
    function offer(score, info) {
        if (!score || score < best) return;
        if (score > best) { best = score; matches = []; }
        matches.push(info);
    }
    for (const row of rows) {
        if (!row || row.type === 'embedding') continue;
        const max = positive(row.max_context_length);
        if (api === 'v0') {
            const active = row.state == null || row.state === 'loaded';
            offer(rank(row.id, 3), { api, max, loaded: active ? positive(row.loaded_context_length) : null,
                vision: row.type === 'vlm' ? true : row.type === 'llm' ? false : null, toolUse: null });
            continue;
        }
        let score = rank(row.key, 2);
        if (Array.isArray(row.variants))
            for (const id of row.variants) score = Math.max(score, rank(id, 1));
        const shared = { api, max, vision: bool(row.capabilities?.vision), toolUse: bool(row.capabilities?.trained_for_tool_use) };
        const instances = Array.isArray(row.loaded_instances)
            ? row.loaded_instances.filter(i => i && (typeof i.id === 'string' || i.config && typeof i.config === 'object')) : [];
        if (!instances.length) offer(score, { ...shared, loaded: null });
        for (const i of instances)
            offer(Math.max(score, rank(i.id, 3)), { ...shared, loaded: positive(i.config?.context_length) });
    }
    if (!matches.length) return null;
    if (matches.length === 1) return matches[0];
    // Never label a conservative budget as an observed instance, or borrow
    // vision/tool capabilities from a different model with a colliding alias.
    const common = key => matches.every(m => m[key] === matches[0][key]) ? matches[0][key] : null;
    let candidateLimit = null;
    for (const { loaded } of matches)
        if (loaded && (!candidateLimit || loaded < candidateLimit)) candidateLimit = loaded;
    return { api, loaded: null, max: common('max'), vision: common('vision'), toolUse: common('toolUse'),
        ambiguous: true, candidateLimit };
}


/**
 * 2.6.30：问 LM Studio 这个模型的实际情况（只 GET 模型清单，不加载模型、不发提示词）。
 * 先用 0.4 起的原生接口 /api/v1/models（loaded_instances[].config.context_length、capabilities.vision / trained_for_tool_use），
 * 旧版没有就退回 /api/v0/models（loaded_context_length、type: vlm / llm）。prefer：上次成功的那个，省一次请求。
 * 多个候选时额外返回 ambiguous:true、candidateLimit（已知加载窗口的最小值或 null），loaded 仍为 null。
 * 返回 { api, loaded, max, vision, toolUse }（不知道的字段为 null）；不是 LM Studio / 没开 / 没这个模型 → null。
 */
export async function lmStudioModelInfo(r, { prefer, fetchImpl = globalThis.fetch, timeoutMs = 800 } = {}) {
    if (typeof r?.model !== 'string' || !r.model.trim()) return null;
    let url;
    try { url = new URL(r.baseURL); } catch { return null; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const token = r.apiKey || r.authToken;
    const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(r.headers ?? {}) };
    for (const api of prefer === 'v0' ? ['v0', 'v1'] : ['v1', 'v0']) {
        let res;
        try {
            res = await fetchImpl(`${url.origin}/api/${api}/models`, {
                headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
            });
        } catch { return null; }
        if (!res.ok || res.redirected) {
            await res.body?.cancel().catch(() => { });
            if (!res.redirected && (res.status === 404 || res.status === 405)) continue;
            return null;
        }
        let body;
        try { body = await res.json(); }
        catch (e) {
            if (e?.name === 'SyntaxError') continue; // 旧版可能在未知路径返回 HTML。
            return null;
        }
        const rows = api === 'v1' ? body?.models : body?.data;
        if (Array.isArray(rows)) return selectStudioModel(api, rows, r.model);
    }
    return null;
}

export function localProviderEndpoints(value) {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        throw new Error('请填写不含用户名、密码、查询参数或片段的 HTTP(S) API 地址。');
    const prefix = url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
    return { origin: url.origin, health: `${url.origin}${prefix}/health`, models: `${url.origin}${prefix}/v1/models`, local: isLoopbackURL(url.href) };
}

const MESSAGES = {
    ready: '服务报告模型已加载；尚未验证推理或工具调用。',
    unloaded: '服务可达，但报告模型未加载；请在 Strata 中检查模型状态。',
    loading: '服务返回 503，可能正在加载模型；请稍后手动重试。',
    'auth-required': '服务拒绝鉴权，请检查 API Key；未发送对话。',
    forbidden: '服务拒绝访问，请检查访问权限。',
    'rate-limited': '服务请求过于频繁，请稍后手动重试。',
    unsupported: '服务未提供所需的健康或模型列表接口。',
    unreachable: '无法连接指定服务，请检查地址及 Strata 是否已启动。',
    unavailable: '服务暂不可用，请检查 Strata 运行状态。',
    timeout: '检查超时，已取消网络请求。',
    cancelled: '检查已取消。',
    invalid: '检查参数无效；未发送网络请求。',
    partial: '只取得部分元数据；未确认所选模型就绪。',
    redirected: '服务返回重定向；为保护凭据，未跟随跳转。',
    'invalid-response': '服务返回的元数据格式无效。',
    'too-large': '服务元数据超过大小限制，已停止读取。',
};
const httpStatus = code => code === 401 ? 'auth-required' : code === 403 ? 'forbidden'
    : code === 429 ? 'rate-limited' : code === 404 ? 'unsupported' : code === 503 ? 'loading' : 'unavailable';
function redactor(profile) {
    const secrets = [...new Set([profile.apiKey, profile.authToken, ...Object.values(profile.headers ?? {})].filter(v => typeof v === 'string' && v))];
    return value => secrets.reduce((text, secret) => text.split(secret).join('[REDACTED]'), String(value));
}
async function jsonWithinLimit(response, signal) {
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > BODY_LIMIT) {
        await response.body?.cancel();
        throw Object.assign(new Error('Response too large'), { inspectionStatus: 'too-large' });
    }
    const reader = response.body?.getReader();
    if (!reader) throw Object.assign(new Error('Missing body'), { inspectionStatus: 'invalid-response' });
    const chunks = [];
    let size = 0;
    try {
        while (true) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > BODY_LIMIT) {
                await reader.cancel();
                throw Object.assign(new Error('Response too large'), { inspectionStatus: 'too-large' });
            }
            chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
        catch { throw Object.assign(new Error('Invalid JSON'), { inspectionStatus: 'invalid-response' }); }
    } finally { reader.releaseLock(); }
}
function modelRows(body, redact) {
    if (!body || !Array.isArray(body.data) || body.data.length > 1000) throw new Error('Invalid models');
    const seen = new Set();
    return body.data.flatMap(row => {
        if (!row || !validId(row.id) || seen.has(row.id)) return [];
        const outputs = row.architecture?.output_modalities;
        if (Array.isArray(outputs) && !outputs.includes('text')) return []; // Not a chat model.
        if (redact(row.id) !== row.id) return []; // Never echo a reflected credential as a model ID.
        seen.add(row.id);
        const inputs = row.architecture?.input_modalities;
        const vision = Array.isArray(inputs) && inputs.length && inputs.every(x => typeof x === 'string') ? inputs.includes('image') : null;
        return [{ id: row.id, loaded: row.status?.value === 'loaded' ? true : row.status?.value === 'unloaded' ? false : null,
            vision, contextWindow: positive(row.meta?.n_ctx),
            ...(validId(row.alias_of) && redact(row.alias_of) === row.alias_of ? { aliasOf: row.alias_of } : {}) }];
    });
}

function statusMessage(status, label, health) {
    if (status === 'loading' && typeof health?.percent === 'number' && Number.isFinite(health.percent)) {
        return `${label} 正在加载模型权重（${Math.round(health.percent)}%），请稍后手动重试。`;
    }
    const raw = MESSAGES[status] || '检查结束。';
    return label === 'Strata' ? raw : raw.replaceAll('Strata', label);
}

/** Per-call ephemeral report. Explicit user configuration is never mutated. */
export async function inspectLocalProvider(profile, { signal, requestId = '', timeoutMs = CHECK_TIMEOUT } = {}) {
    const start = Date.now();
    const redact = redactor(profile);
    const expectedService = profile?.integration === 'basalt' ? 'basalt' : 'strata';
    const engineLabel = localIntegrationLabel(expectedService);
    const base = { requestId, checkedAt: new Date().toISOString(), inferenceTested: false, serviceConfirmed: false, service: null,
        endpoint: { baseURL: '', local: false }, models: [], selectedModel: { id: redact(profile.model ?? ''), match: profile.model ? 'missing' : 'unselected', loaded: null },
        capabilities: { vision: unknown(), contextWindow: unknown(), tools: { value: null, source: 'not-tested' } }, checks: [] };
    const finish = status => ({ ...base, status, ok: status === 'ready', message: statusMessage(status, engineLabel, base.health), ms: Date.now() - start });
    let endpoints, headers;
    try {
        endpoints = localProviderEndpoints(profile.baseURL);
        headers = new Headers(profile.headers ?? {});
        if (profile.type === 'anthropic') {
            headers.set('anthropic-version', '2023-06-01');
            if (profile.apiKey) headers.set('x-api-key', profile.apiKey);
        }
        const key = profile.authToken || profile.apiKey;
        if (key) headers.set('authorization', `Bearer ${key}`);
        headers.set('accept', 'application/json');
        base.endpoint = { baseURL: redact(endpoints.origin), local: endpoints.local };
    } catch { return finish('invalid'); }
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, Math.min(CHECK_TIMEOUT, timeoutMs)));
    const check = async name => {
        const started = Date.now();
        let code;
        try {
            controller.signal.throwIfAborted();
            const response = await fetch(endpoints[name], { method: 'GET', headers, signal: controller.signal, redirect: 'manual' });
            code = response.status;
            if (code >= 300 && code < 400) {
                await response.body?.cancel();
                return { name, status: 'redirected', httpStatus: code, ms: Date.now() - started };
            }
            if (!response.ok) {
                await response.body?.cancel();
                return { name, status: httpStatus(code), httpStatus: code, ms: Date.now() - started };
            }
            const body = await jsonWithinLimit(response, controller.signal);
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('Invalid metadata'), { inspectionStatus: 'invalid-response' });
            if (name === 'models') {
                try { base.models = modelRows(body, redact); }
                catch { throw Object.assign(new Error('Invalid models'), { inspectionStatus: 'invalid-response' }); }
            } else {
                const svc = typeof body.service === 'string' ? body.service.trim().toLowerCase() : null;
                base.service = svc;
                base.serviceConfirmed = svc === expectedService;
                const percent = typeof body.percent === 'number' && Number.isFinite(body.percent) ? body.percent : null;
                base.health = { status: body.status === 'ok' ? 'ok' : 'unknown', loaded: bool(body.loaded),
                    loading: bool(body.loading), percent, apiKeyRequired: bool(body.api_key),
                    model: validId(body.model) ? redact(body.model) : null, vision: bool(body.images), contextWindow: positive(body.max_context) };
            }
            return { name, status: 'ok', httpStatus: code, ms: Date.now() - started };
        } catch (error) {
            const status = controller.signal.aborted ? timedOut ? 'timeout' : 'cancelled' : error.inspectionStatus ?? 'unreachable';
            return { name, status, ...(code ? { httpStatus: code } : {}), ms: Date.now() - started };
        }
    };
    try {
        base.checks = await Promise.all(['health', 'models'].map(check));
        if (controller.signal.aborted) return finish(timedOut ? 'timeout' : 'cancelled');
        const failed = base.checks.filter(c => c.status !== 'ok');
        const auth = failed.find(c => ['auth-required', 'forbidden', 'rate-limited', 'redirected'].includes(c.status));
        if (auth) return finish(auth.status);
        const selected = base.models.find(row => row.id === profile.model);
        if (selected) {
            base.selectedModel = { id: selected.id, match: 'exact', loaded: selected.loaded };
            const healthMatches = base.serviceConfirmed && base.health && (base.health.model === selected.id || base.health.model === selected.aliasOf);
            for (const key of ['vision', 'contextWindow']) {
                const a = selected[key], b = healthMatches ? base.health[key] : null;
                if (a !== null && b !== null && a !== b) base.capabilities[key] = { ...unknown(), conflict: true };
                else if (a !== null || b !== null) base.capabilities[key] = { value: a ?? b, source: 'server-reported' };
            }
            if (healthMatches && base.health.loaded !== null) {
                if (selected.loaded !== null && selected.loaded !== base.health.loaded) {
                    base.selectedModel.loaded = null;
                    base.selectedModel.conflict = true;
                } else base.selectedModel.loaded = base.health.loaded;
            }
        }
        if (failed.length) return finish(failed.length === 2 ? failed[0].status : 'partial');
        if (!base.serviceConfirmed || base.health?.status !== 'ok' || base.selectedModel.conflict) return finish('partial');
        if (profile.model && !selected) return finish('partial');
        const loaded = profile.model ? base.selectedModel.loaded : base.health?.loaded;
        if (base.health?.loading === true && loaded !== true) return finish('loading');
        if (loaded === false) return finish('unloaded');
        return finish(loaded === true && base.models.length ? 'ready' : 'partial');
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

/** Real cancellation keyed to an IPC-owned object, never a renderer-supplied owner. */
export function createLocalCheckRegistry(inspect) {
    const pending = new Map();
    return {
        async check(owner, requestId, input) {
            if (!owner || typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(requestId)) throw new Error('检查请求标识无效。');
            const previous = pending.get(owner);
            if (previous?.requestId === requestId) throw new Error('该检查请求仍在运行。');
            previous?.controller.abort();
            const entry = { requestId, controller: new AbortController() };
            pending.set(owner, entry);
            try { return await inspect(input, { requestId, signal: entry.controller.signal }); }
            finally { if (pending.get(owner) === entry) pending.delete(owner); }
        },
        cancel(owner, requestId) {
            const entry = pending.get(owner);
            if (!entry || entry.requestId !== requestId) return { cancelled: false };
            entry.controller.abort();
            return { cancelled: true };
        },
        clear(owner) {
            if (owner !== undefined) { pending.get(owner)?.controller.abort(); pending.delete(owner); }
            else { for (const entry of pending.values()) entry.controller.abort(); pending.clear(); }
        },
    };
}

// ---- 按需拉起本地引擎 ----
// 桌面端注册一个启动器；模型请求发出前若本机服务不可达，就先把引擎拉起来再继续（没注册则什么都不做）。
let localEngineStarter = null;
const engineSeen = new Map();          // origin -> 最近一次确认可达的时间
let engineStarting = null;
export function setLocalEngineStarter(fn) { localEngineStarter = typeof fn === 'function' ? fn : null; engineSeen.clear(); }
export async function ensureLocalEngine(profile, { signal, onStatus } = {}) {
    if (!localEngineStarter || !isManagedLocalIntegration(profile) || !isLoopbackURL(profile.baseURL)) return { started: false };
    let endpoints;
    try { endpoints = localProviderEndpoints(profile.baseURL); } catch { return { started: false }; }
    if (Date.now() - (engineSeen.get(endpoints.origin) ?? 0) < 45_000) return { started: false };
    let reachable = false;
    try {
        const response = await fetch(endpoints.health, { method: 'GET', redirect: 'manual', signal: AbortSignal.any([AbortSignal.timeout(2500), ...(signal ? [signal] : [])]) });
        await response.body?.cancel();
        reachable = true;                // 任何 HTTP 应答都说明服务进程在（加载中由正常重试处理）
    } catch { signal?.throwIfAborted(); }
    if (reachable) { engineSeen.set(endpoints.origin, Date.now()); return { started: false }; }
    onStatus?.('本地模型未启动，正在自动拉起引擎（首次加载可能需要几分钟）…');
    engineStarting ??= Promise.resolve().then(() => localEngineStarter(profile)).finally(() => { engineStarting = null; });
    const result = await engineStarting;
    if (!result?.ok) throw new Error(`本地模型没有启动成功：${result?.error || '请在 设置 → 模型服务 → 本地引擎 查看启动日志'}`);
    engineSeen.set(endpoints.origin, Date.now());
    onStatus?.('本地模型已就绪。');
    return { started: true };
}
// ───────────────────────── 0.91：本机模型一次只跑一个请求 ─────────────────────────
// 本机引擎一次只能算好一个请求：同时来几个只会抢显存、互相冲掉 KV 缓存，谁都更慢，显存紧时还会直接失败。
// 往同一个本机服务发的所有请求（不同会话、子 Agent、自动审核、压缩摘要、生成标题等辅助功能）都在这里排队，先来先跑。
const localGates = new Map();
function gateKey(profile) {
    try {
        return new URL(profile.baseURL).host.toLowerCase();
    }
    catch {
        return String(profile?.baseURL ?? '');
    }
}
/** 某个本机服务现在是否在算、排着几个（界面 / 测试用） */
export function localGateState(profile) {
    const g = localGates.get(gateKey(profile));
    return { busy: Boolean(g?.busy), waiting: g?.queue.length ?? 0 };
}
/** 拿到本机服务的“唯一名额”再执行 fn；排队时用 onStatus 告诉用户在等什么；排队中被停止就直接退出、不占名额 */
export async function withLocalSlot(profile, { signal, onStatus } = {}, fn) {
    const key = gateKey(profile);
    let g = localGates.get(key);
    if (!g)
        localGates.set(key, (g = { busy: false, queue: [] }));
    if (g.busy) {
        onStatus?.(`本机模型正在处理另一个请求，排队等待（前面还有 ${g.queue.length + 1} 个）…`);
        await new Promise((resolve, reject) => {
            const waiter = {
                go: () => {
                    signal?.removeEventListener('abort', onAbort);
                    resolve();
                },
            };
            function onAbort() {
                const i = g.queue.indexOf(waiter);
                if (i >= 0)
                    g.queue.splice(i, 1);
                reject(signal.reason ?? new Error('aborted'));
            }
            if (signal?.aborted)
                return onAbort();
            g.queue.push(waiter);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    }
    g.busy = true;
    try {
        return await fn();
    }
    finally {
        // 名额直接交给下一个（不先放开再抢，免得插队）
        const next = g.queue.shift();
        if (next)
            next.go();
        else
            g.busy = false;
    }
}
