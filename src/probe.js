// 模型服务的“获取模型列表”和“工具调用自检”：在你自己的电脑上用你的 Key 实际测一遍，
// 看当前模型能不能正常调用工具、并行调用、回传思考内容、主动派子 Agent / 加载 Skill、看图。
import zlib from 'node:zlib';
import { PRESETS } from './config.js';
import { ASTRA_63, isStandardOpenAIBase } from './astra.js';
import { createProvider, providerApiMode } from './providers/index.js';
import { htmlErrorText } from './providers/common.js';
import { isManagedLocalIntegration, localIntegrationLabel } from './local-provider.js';
// ───────────────────────── 模型列表 ─────────────────────────
/** 向服务商查询可用模型；查不到时用预设里的候选。返回 source 说明来源 */
/** 按地址找预设（服务名是自己起的，比如「GLM」「Deepseek」，按名字对不上；0.19.0） */
export function presetByURL(baseURL, type) {
    const u = String(baseURL ?? '').replace(/\/+$/, '').toLowerCase();
    if (!u)
        return undefined;
    const same = PRESETS.filter(x => x.profile.baseURL && x.profile.baseURL.replace(/\/+$/, '').toLowerCase() === u);
    return same.find(x => !type || x.profile.type === type) ?? same[0];
}
// Shared fallback only. An explicit or remote model list takes precedence.
export function presetModelsFor(r, name) {
    if (isStandardOpenAIBase(r))
        return PRESETS.find(p => p.name === 'openai')?.models ?? [];
    const named = name && name !== 'openai' ? PRESETS.find(p => p.name === name) : undefined;
    const preset = named ?? presetByURL(r.baseURL, r.type ?? 'openai');
    return preset?.name === 'openai' ? [] : preset?.models ?? [];
}
/** Anthropic 兼容地址多半没有 /v1/models：换成同一家 OpenAI 协议的模型列表地址再试（同一个 Key 通用） */
export function altModelEndpoints(baseURL) {
    const u = String(baseURL ?? '').replace(/\/+$/, '');
    const out = [];
    if (/open\.bigmodel\.cn\/api\/anthropic/.test(u))
        out.push('https://open.bigmodel.cn/api/paas/v4/models', 'https://open.bigmodel.cn/api/coding/paas/v4/models');
    if (/api\.z\.ai\/api\/anthropic/.test(u))
        out.push('https://api.z.ai/api/paas/v4/models');
    if (/api\.deepseek\.com\/anthropic/.test(u))
        out.push('https://api.deepseek.com/models');
    else if (/deepseek/i.test(u) && /\/anthropic(?:\/v1)?$/i.test(u)) {
        try { out.push(new URL('/models', new URL(u).origin).href); } catch { }
    }
    if (/api\.moonshot\.(cn|ai)\/anthropic/.test(u))
        out.push(u.replace(/\/anthropic$/, '/v1/models'));
    if (/dashscope\.aliyuncs\.com\/apps\/anthropic/.test(u))
        out.push('https://dashscope.aliyuncs.com/compatible-mode/v1/models');
    if (/api\.minimaxi\.com\/anthropic/.test(u))
        out.push('https://api.minimaxi.com/v1/models');
    if (/api\.xiaomimimo\.com\/anthropic/.test(u))
        out.push('https://api.xiaomimimo.com/v1/models');
    return out;
}
const NOT_CHAT = /embed|embedding|tts|whisper|audio|speech|dall-e|image-gen|cogview|cogvideo|rerank|moderation|search-?only/i;
const MAX_PAGES = 10;
/**
 * 下一页的地址（0.99.13）。以前只读第一页：Anthropic 格式默认一页 20 个，新型号可能在第二页。
 * 认这几种：Anthropic has_more + last_id → after_id；OpenAI 风格 has_more → after；
 * next_page_token / nextPageToken；next / next_page / links.next 链接；page + total。
 * 服务器不认翻页参数、又把同一页发回来时，调用方按“没有新 id”停下。
 */
export function nextModelsPage(url, j, got, have = got.length) {
    if (!j || Array.isArray(j) || !got.length)
        return undefined;
    const u = new URL(url);
    const link = j.next ?? j.next_page ?? j.links?.next;
    if (typeof link === 'string' && link)
        try { return new URL(link, url).href; } catch { return undefined; }
    const token = j.next_page_token ?? j.nextPageToken;
    if (typeof token === 'string' && token) {
        u.searchParams.set(j.nextPageToken !== undefined ? 'pageToken' : 'page_token', token);
        return u.href;
    }
    if (j.has_more === true) {
        const anthropicShape = 'last_id' in j || 'first_id' in j;
        u.searchParams.set(anthropicShape ? 'after_id' : 'after', String(j.last_id ?? got.at(-1)));
        return u.href;
    }
    const total = Number(j.total ?? j.total_count);
    if (Number.isFinite(total) && total > have) {
        const page = Number(u.searchParams.get('page')) || Number(j.page) || 1;
        u.searchParams.set('page', String(page + 1));
        return u.href;
    }
    return undefined;
}
const idsOf = (j) => {
    const list = Array.isArray(j) ? j : j?.data ?? j?.models ?? [];
    return Array.isArray(list) ? list.map(x => (typeof x === 'string' ? x : x?.id ?? x?.name ?? x?.model)).filter((x) => typeof x === 'string' && Boolean(x)) : [];
};
async function fetchModelIds(url, headers) {
    const ids = [];
    let next = url;
    for (let page = 0; next && page < MAX_PAGES; page++) {
        let j;
        try {
            const res = await fetch(next, { headers, signal: AbortSignal.timeout(20_000) });
            if (!res.ok)
                throw new Error(`HTTP ${res.status}${res.status === 401 || res.status === 403 ? '（Key 无效）' : ''}`);
            // 0.99.36：接口地址填成官网 / 少了 /v1 时回的是网页，以前显示 “Unexpected token '<' … is not valid JSON”
            if (/text\/html/i.test(res.headers.get('content-type') ?? '')) {
                const body = await res.text().catch(() => '');
                throw new Error(`${htmlErrorText(body, res.status) ?? '返回的是网页而不是接口数据'}（${next}）——接口地址多半不对：OpenAI 兼容接口一般以 /v1 结尾`);
            }
            j = await res.json();
        }
        catch (e) {
            // 第一页就失败才算这个接口失败；后面的页失败就用已经拿到的
            if (!ids.length)
                throw e;
            break;
        }
        const got = idsOf(j);
        const before = ids.length;
        for (const id of got)
            if (!ids.includes(id))
                ids.push(id);
        if (ids.length === before)
            break;
        next = nextModelsPage(next, j, got, ids.length);
    }
    return ids;
}
/** 列表里给人看的接口名：配置的地址叫「当前地址」，同一家的其他列表接口用路径（paas/v4、coding/paas/v4） */
function endpointLabel(url) {
    try {
        const p = new URL(url).pathname.replace(/\/models\/?$/, '').replace(/^\/(api\/)?/, '');
        return p || new URL(url).host;
    }
    catch {
        return url;
    }
}
const errText = (e) => String(e?.cause?.code ?? e?.message ?? e);
/**
 * 向服务商查询可用模型（0.99.13 起：同一家的几个列表接口都查、合起来，每个接口都翻页）。
 * 以前按顺序查、第一个有结果就停——智谱 Anthropic 地址的列表和编程套餐 / 通用接口的列表不一样，
 * 只在后面那个接口里的新型号就永远看不到。
 * 返回 models（合并、新版本在前）、source（'api' 或 'preset'）、endpoints（每个接口各返回了多少 / 什么错），
 * extra（只在其他接口里、当前地址自己的列表里没有的型号）。
 */
export async function listModels(r) {
    const key = r.apiKey ?? r.authToken;
    const tries = [];
    if (r.type === 'anthropic') {
        const headers = { ...r.headers, 'anthropic-version': '2023-06-01' };
        if (r.apiKey)
            headers['x-api-key'] = r.apiKey;
        if (key)
            headers.authorization = `Bearer ${r.authToken ?? r.apiKey}`;
        tries.push({ label: '当前地址', url: /\/v1$/.test(r.baseURL) ? `${r.baseURL}/models?limit=100` : `${r.baseURL}/v1/models?limit=100`, headers });
        for (const url of altModelEndpoints(r.baseURL))
            tries.push({ label: endpointLabel(url), url, headers: { ...r.headers, ...(r.apiKey ? { 'x-api-key': r.apiKey } : {}), ...(key ? { authorization: `Bearer ${key}` } : {}) } });
    }
    else {
        tries.push({ label: '当前地址', url: `${r.baseURL}/models`, headers: { ...r.headers, ...(r.apiKey ? { authorization: `Bearer ${r.apiKey}` } : {}) } });
    }
    const results = await Promise.all(tries.map(async (t) => {
        try {
            const ids = await fetchModelIds(t.url, t.headers);
            const models = ids.filter(id => !NOT_CHAT.test(id));
            return { label: t.label, url: t.url, count: models.length, models, ...(models.length ? {} : { error: ids.length ? '只有非对话模型' : '列表是空的' }) };
        }
        catch (e) {
            return { label: t.label, url: t.url, count: 0, models: [], error: errText(e) };
        }
    }));
    const endpoints = results.map(({ models, ...x }) => x);
    const all = [...new Set(results.flatMap(x => x.models))].sort(sortModels);
    if (all.length) {
        const own = new Set(results[0].models);
        const extra = own.size ? all.filter(m => !own.has(m)) : [];
        return { models: all, source: 'api', endpoints, ...(extra.length ? { extra } : {}) };
    }
    const lastErr = results.findLast(x => x.error)?.error ?? '服务商没有返回模型列表';
    return { models: presetModelsFor(r), source: 'preset', endpoints, error: `无法获取模型列表：${results.length > 1 ? results.map(x => `${x.label} ${x.error}`).join('；') : lastErr}` };
}
/** 新版本排前面：数字大的在前，同系列里 pro / opus 在前 */
function sortModels(a, b) {
    const num = (s) => Number((s.match(/(\d+(?:\.\d+)?)/) ?? [])[1] ?? 0);
    return num(b) - num(a) || a.localeCompare(b);
}
const toolUses = (r) => r.content.filter((b) => b.type === 'tool_use');
const textOf = (r) => r.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });
/** 纯色小图（PNG），用来测看图能力 */
function solidPng(w, h, rgb) {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++)
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc = (buf) => {
        let c = 0xffffffff;
        for (const b of buf)
            c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type), data]);
        const c = Buffer.alloc(4);
        c.writeUInt32BE(crc(td));
        return Buffer.concat([len, td, c]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
    const raw = Buffer.concat(Array.from({ length: h }, () => row));
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const WEATHER = { name: 'get_weather', description: 'Get the current weather for a city.', schema: { type: 'object', properties: { city: { type: 'string', description: 'City name' } }, required: ['city'] } };
const READ = { name: 'Read', description: 'Read a file from the project. Call it once per file; independent reads can be issued together in one response.', schema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } };
const TASK = {
    name: 'Task',
    description: 'Launch a sub-agent to handle a self-contained task and get back its report. subagent_type: "explore" (codebase research), "reviewer" (code review: finds bugs and risks in changes), "tester" (writes and runs tests).',
    schema: { type: 'object', properties: { description: { type: 'string' }, prompt: { type: 'string' }, subagent_type: { type: 'string', enum: ['explore', 'reviewer', 'tester'] } }, required: ['description', 'prompt'] },
};
const SKILL = {
    name: 'Skill',
    description: 'Load a skill (tested instructions) before doing a matching task. Available skills:\n- systematic-debugging: 遇到 bug、测试失败、报错、行为异常时使用：先找到根本原因再修。Use for any bug, test failure or unexpected behavior.',
    schema: { type: 'object', properties: { skill: { type: 'string', enum: ['systematic-debugging'] } }, required: ['skill'] },
};
const AGENT_SYSTEM = `You are solo, a coding agent working in the user's project. Act with tools instead of describing what you would do.
- The request matches a skill → call Skill first.
- The user asks to review / check code or changes → Task with subagent_type "reviewer".
- Broad research across the codebase → Task "explore".`;
export async function probeModel(r, onResult) {
    const prov = createProvider({ ...r, maxTokens: Math.min(r.maxTokens ?? 8000, 8000), webSearch: false });
    const out = [];
    const push = (x) => {
        out.push(x);
        onResult?.(x);
    };
    const call = (system, messages, tools) => prov.call({ oneShot: true, system, messages, tools, noServerTools: true, signal: AbortSignal.timeout(120_000) }, { onText() { }, onThinking() { }, onRetry() { } });
    const timed = async (fn) => {
        const t0 = Date.now();
        const v = await fn();
        return [v, Date.now() - t0];
    };
    const err = (e) => String(e?.message ?? e).slice(0, 300);
    const managedLocal = isManagedLocalIntegration(r);
    const localLabel = localIntegrationLabel(r);
    const source = managedLocal ? `${localLabel} 本地服务：以下为显式自检，未声明能力保持未知`
        : r.capabilitySource === 'user-configured' ? '使用自定义能力配置'
        : r.capabilitySource === ASTRA_63.source ? '参考 Codex 模型目录估算，实际限制以当前服务为准'
        : r.capabilitySource === 'v058-plan-pending-revalidation' ? '沿用 0.58 计划档案，官方资料待复核'
        : '使用已有模型家族默认值';
    push({ id: 'protocol', name: '接口与能力来源', status: 'warn', ms: 0,
        detail: `${providerApiMode(r)} · ${source}`,
        advice: '以下调用自检仅验证当前服务可用性，不代表型号具有公开 API 资格或完整能力认证' });
    // 1. 对话
    let alive = false;
    try {
        const [res, ms] = await timed(() => call('Reply with the single word OK.', [user('ping')], []));
        const thinking = res.content.some(b => b.type === 'thinking');
        alive = true;
        push({ id: 'chat', name: '基本对话', status: textOf(res) ? 'ok' : 'warn', ms, detail: `回复：${textOf(res).slice(0, 40) || '（空）'}${thinking ? ' · 带思考过程' : ''}` });
    }
    catch (e) {
        push({ id: 'chat', name: '基本对话', status: 'fail', ms: 0, detail: err(e), advice: '先检查 API 地址、Key 和模型名' });
    }
    if (!alive)
        return out;
    // 2. 工具调用 + 结果回传（也验证思考内容回传）
    try {
        const q = user('北京现在天气怎么样？请调用工具查询后再回答。');
        const [res, ms] = await timed(() => call('You are a helpful assistant. Use tools when they help.', [q], [WEATHER]));
        const uses = toolUses(res);
        if (!uses.length) {
            push({ id: 'tool', name: '调用工具', status: 'fail', ms, detail: `没有调用工具，直接回答了：${textOf(res).slice(0, 60)}`, advice: '这个模型（或这个接口地址）不支持函数调用，换支持工具调用的模型' });
        }
        else {
            const u = uses[0];
            const argsOk = u.name === 'get_weather' && typeof u.input?.city === 'string';
            const msgs = [q, { role: 'assistant', content: res.content, model: r.model }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: u.id, content: '晴，25°C，东南风 2 级' }] }];
            try {
                const [res2, ms2] = await timed(() => call('You are a helpful assistant. Use tools when they help.', msgs, [WEATHER]));
                const t = textOf(res2);
                const used = /25|晴/.test(t);
                push({ id: 'tool', name: '调用工具', status: argsOk && used ? 'ok' : 'warn', ms: ms + ms2, detail: `${u.name}(${JSON.stringify(u.input)}) → ${t.slice(0, 50)}`, advice: used ? undefined : '模型没有用上工具返回的结果' });
            }
            catch (e) {
                push({ id: 'tool', name: '调用工具', status: 'fail', ms, detail: `能发起调用，但把结果传回时出错：${err(e)}`, advice: /reasoning/i.test(err(e)) ? '思考内容回传出错：请把错误信息反馈给开发者' : undefined });
            }
        }
    }
    catch (e) {
        push({ id: 'tool', name: '调用工具', status: 'fail', ms: 0, detail: err(e) });
    }
    // 0.82：服务不支持原生工具调用、已自动降级成文本方式时如实说明（上面的“调用工具”是按文本方式测的）
    if (prov.textTools)
        push({ id: 'toolmode', name: '工具调用方式', status: 'warn', ms: 0,
            detail: r.capabilities?.tools === false ? '已按配置使用文本方式（模型写 <tool_call> 块，JANUS 解析后执行）' : '这个服务不支持原生工具调用，已自动改用文本方式（模型写 <tool_call> 块，JANUS 解析后执行）',
            advice: '能用，稳定性取决于模型是否照格式写。本地服务可以打开原生工具调用：llama.cpp 启动加 --jinja，Ollama 换支持 tools 的模型' });
    // 3. 并行调用
    try {
        const [res, ms] = await timed(() => call('You are a coding agent. Read files with the Read tool. Issue independent tool calls together in one response.', [user('同时读取 src/a.ts 和 src/b.ts 这两个文件，然后告诉我它们的内容。')], [READ]));
        const n = toolUses(res).length;
        push({ id: 'parallel', name: '并行调用', status: n >= 2 ? 'ok' : n === 1 ? 'warn' : 'fail', ms, detail: n >= 2 ? `一次发起了 ${n} 个调用` : n === 1 ? '一次只调用一个工具' : '没有调用工具', advice: n === 1 ? '可以用，只是多步任务会慢一些' : undefined });
    }
    catch (e) {
        push({ id: 'parallel', name: '并行调用', status: 'fail', ms: 0, detail: err(e) });
    }
    // 4. 主动派子 Agent（Basalt 强制单模型直跑，跳过子 Agent 探测）
    if (r.integration === 'basalt') {
        push({ id: 'delegate', name: '主动派子 Agent', status: 'skip', ms: 0, detail: 'Basalt 本地模型强制单模型直跑，已关闭 Task 子 Agent 委派' });
    }
    else try {
        const [res, ms] = await timed(() => call(AGENT_SYSTEM, [user('帮我全面审查一下这个项目最近的改动，看看有没有 bug 和安全问题。')], [READ, TASK, SKILL]));
        const uses = toolUses(res);
        const task = uses.find(u => u.name === 'Task');
        const sub = String(task?.input?.subagent_type ?? '');
        push({
            id: 'delegate', name: '主动派子 Agent', status: task ? (sub === 'reviewer' ? 'ok' : 'warn') : uses.length ? 'warn' : 'fail', ms,
            detail: task ? `派出了 ${sub || '默认'} 子 Agent` : uses.length ? `先调用了 ${uses.map(u => u.name).join('、')}` : `没有调用工具：${textOf(res).slice(0, 50)}`,
            advice: task ? undefined : '这个模型不太会主动派子 Agent。可以直接说“让审查员看看”，或者用工作流指定子 Agent',
        });
    }
    catch (e) {
        push({ id: 'delegate', name: '主动派子 Agent', status: 'fail', ms: 0, detail: err(e) });
    }
    // 5. 主动加载 Skill
    try {
        const [res, ms] = await timed(() => call(AGENT_SYSTEM, [user('npm test 一直报错，有一个测试失败了，帮我查查是什么原因。')], [READ, TASK, SKILL]));
        const uses = toolUses(res);
        const skill = uses.some(u => u.name === 'Skill');
        push({
            id: 'skill', name: '主动加载 Skill', status: skill ? 'ok' : 'warn', ms,
            detail: skill ? '先加载了 systematic-debugging' : uses.length ? `直接调用了 ${uses.map(u => u.name).join('、')}` : '没有调用工具',
            advice: skill ? undefined : '模型不太会主动加载 Skill：可以输入 /skill名 直接使用',
        });
    }
    catch (e) {
        push({ id: 'skill', name: '主动加载 Skill', status: 'fail', ms: 0, detail: err(e) });
    }
    // 6. 看图
    if (r.vision === false) {
        push({ id: 'vision', name: '看图', status: 'skip', ms: 0, detail: managedLocal ? '已显式设置为不支持图片；不会移除图片后重试' : '这个模型设置为不看图（图片会换成文字说明）' });
    }
    else {
        try {
            const img = { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: solidPng(32, 32, [220, 30, 30]) } }, { type: 'text', text: '这张图片是什么颜色？只回答颜色。' }] };
            const [res, ms] = await timed(() => call('Answer briefly.', [img], []));
            const t = textOf(res);
            const ok = /红|red/i.test(t);
            push({ id: 'vision', name: '看图', status: ok ? 'ok' : 'warn', ms, detail: `回答：${t.slice(0, 30)}`, advice: ok ? undefined : '模型可能看不到图片，可以在服务设置里关掉“能看图”' });
        }
        catch (e) {
            push({ id: 'vision', name: '看图', status: 'fail', ms: 0, detail: err(e), advice: managedLocal ? `看图自检失败；不会移除图片重试。请检查 ${localLabel} 图片模块或手动更换模型。` : '这个模型不支持图片：在服务设置里关掉“能看图”，图片会自动换成文字说明' });
        }
    }
    return out;
}
