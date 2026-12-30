// 配置：~/.solo/config.json + 环境变量 + 命令行参数。
// 出于安全考虑，项目目录里不放可执行配置（权限规则、MCP 命令），避免克隆来的仓库“自我授权”。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { renameSyncRetry } from './fsretry.js';
import { validateServiceTier } from './service-tier.js';
import { ASTRA_6, ASTRA_63, isStandardOpenAIBase, isLegacyAstra, officialAstra } from './astra.js';
import { isLocalRuntime, isLoopbackURL, isManagedLocalIntegration, localIntegrationLabel, localProviderEndpoints, LOCAL_CONTEXT_ESTIMATE, LOCAL_OUTPUT_ESTIMATE } from './local-provider.js';
import { learnedContextLimit } from './context-limits.js';
import { resolveSoloHome } from './solo-home.js';
export const SOLO_HOME = resolveSoloHome(); // 2.6.1：测试进程没指定时用临时目录，见 solo-home.js
/**
 * Windows 下关闭当前目录优先查找可执行文件，防止不可信目录里的同名程序被误执行。
 * 所有子进程都继承该环境变量。
 */
if (process.platform === 'win32' && !process.env.NoDefaultCurrentDirectoryInExePath)
    process.env.NoDefaultCurrentDirectoryInExePath = '1';
const portableRoot = path.resolve(import.meta.dirname, '..', '..', '..', 'portable-data');
export const PORTABLE_SKILLS = fs.existsSync(path.join(portableRoot, 'manifest.json'))
    ? path.join(portableRoot, 'skills') : null;
if (PORTABLE_SKILLS)
    process.env.SOLO_KB = path.join(PORTABLE_SKILLS, 'ctf-kb');
export const PATHS = {
    home: SOLO_HOME,
    config: path.join(SOLO_HOME, 'config.json'),
    sessions: path.join(SOLO_HOME, 'sessions'),
    tmp: path.join(SOLO_HOME, 'tmp'),
    history: path.join(SOLO_HOME, 'history'),
    trust: path.join(SOLO_HOME, 'trust.json'),
    portableSkills: PORTABLE_SKILLS,
    /** 随程序一起提供的内容（内置 Skills、内置 MCP 服务器）：源码运行时是仓库根目录，打包后是 resources/app */
    bundled: path.resolve(import.meta.dirname, '..'),
};
export const DEFAULT_MODEL = 'deepseek-v4-pro';
const env = process.env;
function builtinProfiles() {
    return {
        deepseek: {
            type: 'anthropic',
            baseURL: env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/anthropic',
            apiKey: 'env:DEEPSEEK_API_KEY',
            model: env.DEEPSEEK_MODEL || DEFAULT_MODEL,
        },
        'deepseek-openai': {
            type: 'openai',
            baseURL: env.DEEPSEEK_OPENAI_BASE_URL || 'https://api.deepseek.com',
            apiKey: 'env:DEEPSEEK_API_KEY',
            model: env.DEEPSEEK_OPENAI_MODEL || 'deepseek-reasoner',
        },
        openai: {
            type: 'openai',
            baseURL: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
            apiKey: 'env:OPENAI_API_KEY',
            model: env.OPENAI_MODEL,
        },
    };
}
/** 常用服务的预设：地址、推荐模型（“获取模型列表”拿不到时用这里的候选） */
export const PRESETS = [
    { group: 'DeepSeek', label: 'DeepSeek（Messages 协议 · 推荐）', name: 'deepseek', profile: { type: 'anthropic', baseURL: 'https://api.deepseek.com/anthropic' }, modelHint: 'deepseek-v4-pro', models: ['deepseek-v4-pro', 'deepseek-v4.1-flash', 'deepseek-flash', 'deepseek-reasoner', 'deepseek-chat'], note: '推荐默认接入：原生支持 1M 上下文、思考模式与 low/high/max 力度映射、前缀缓存复用压缩（省约 90% 输入费）、EMPTY_RESPONSE 透明重试、多模态看图（Flash）、高并发多智能体协作团队与 Ralph 迭代纠错', keyUrl: 'https://platform.deepseek.com/api_keys' },
    { group: 'DeepSeek', label: 'DeepSeek（OpenAI 兼容协议）', name: 'deepseek-openai', profile: { type: 'openai', baseURL: 'https://api.deepseek.com' }, modelHint: 'deepseek-reasoner', models: ['deepseek-reasoner', 'deepseek-chat', 'deepseek-v4-pro', 'deepseek-v4.1-flash', 'deepseek-flash'], note: '适配 DeepSeek OpenAI 协议：自动匹配 8K/64K 输出上限、仅当前轮回传 reasoning_content 以最大化 Prefix Cache 命中、实时统计 prompt_cache_hit_tokens、5 分钟长思考防断流与高并发团队协作', keyUrl: 'https://platform.deepseek.com/api_keys' },
    { group: 'DeepSeek', label: 'DeepSeek 兼容网关 / 自定义 Messages 服务', name: 'deepseek-relay', profile: { type: 'anthropic' }, modelHint: 'deepseek-v4-pro', models: ['deepseek-v4-pro', 'deepseek-v4.1-flash', 'deepseek-reasoner', 'deepseek-chat'], note: '用于自建或中转的 DeepSeek Messages 兼容网关，支持自定义地址、双鉴权头与流式工具参数自愈' },
    { group: 'GLM', label: '智谱 GLM（开放平台）', name: 'glm', profile: { type: 'openai', baseURL: 'https://open.bigmodel.cn/api/paas/v4' }, modelHint: 'glm-5.4', models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5v-turbo', 'glm-5.1', 'glm-5', 'glm-4.7', 'glm-4.6', 'glm-4.5-air'], note: '按量计费 API Key；GLM-5.4 支持 1M 上下文、多模态看图、Loop Transformer 深度思考与长思考防断流', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
    { group: 'GLM', label: '智谱 GLM Coding Plan（Anthropic 协议，推荐）', name: 'glm-anthropic', profile: { type: 'anthropic', baseURL: 'https://open.bigmodel.cn/api/anthropic' }, modelHint: 'glm-5.4', models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.1', 'glm-4.7'], note: '智谱官方给编程工具的接入方式（用套餐额度）；已专项适配 GLM-5.4 1M 上下文、多模态看图、low/high/max 思考力度与 240s/300s 长思考防超时', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
    { group: 'GLM', label: '智谱 GLM Coding Plan（OpenAI 协议）', name: 'glm-coding', profile: { type: 'openai', baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4' }, modelHint: 'glm-5.4', models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.1', 'glm-5', 'glm-4.7', 'glm-4.6'], note: '编程套餐专用地址（用套餐额度）；GLM-5.4 自动启用保留式思考、tool_stream 与长思考防超时', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
    { group: 'GLM', label: 'Z.ai Coding Plan（GLM 国际版）', name: 'zai-coding', profile: { type: 'anthropic', baseURL: 'https://api.z.ai/api/anthropic' }, modelHint: 'glm-5.4', models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash'], keyUrl: 'https://z.ai/manage-apikey/apikey-list' },
    { group: 'GLM', label: 'Z.ai API（GLM 国际版）', name: 'zai', profile: { type: 'openai', baseURL: 'https://api.z.ai/api/paas/v4' }, modelHint: 'glm-5.4', models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5v-turbo', 'glm-5.1', 'glm-4.7'], keyUrl: 'https://z.ai/manage-apikey/apikey-list' },
    { group: 'Grok', label: 'xAI Grok', name: 'xai', profile: { type: 'openai', baseURL: 'https://api.x.ai/v1' }, modelHint: 'grok-4', models: ['grok-4', 'grok-4-fast-reasoning', 'grok-4-fast-non-reasoning', 'grok-code-fast-1', 'grok-3-mini'], note: 'grok-4 固定思考（不接受思考力度）、能看图；grok-code-fast-1 写代码快。点「获取模型列表」拿最新型号', keyUrl: 'https://console.x.ai' },
    { group: 'Gemini', label: 'Google Gemini（OpenAI 兼容）', name: 'gemini', profile: { type: 'openai', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai' }, modelHint: 'gemini-2.5-pro', models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'], note: '1M 上下文、能看图；国内一般需要代理。点「获取模型列表」拿最新型号', keyUrl: 'https://aistudio.google.com/apikey' },
    { group: 'OpenAI', label: 'OpenAI 官方', name: 'openai', profile: { type: 'openai', baseURL: 'https://api.openai.com/v1' }, modelHint: 'gpt-5', models: [ASTRA_63.id, ASTRA_6.id, 'gpt-5', 'gpt-5-mini', 'gpt-4.1'], note: 'GPT-6.3 Astra 和 GPT-6 Astra 默认使用 Responses API。可用型号以账户权限为准，未选时沿用 gpt-5。', keyUrl: 'https://platform.openai.com/api-keys' },
    { group: '其他', label: 'Kimi（Anthropic 协议）', name: 'kimi-anthropic', profile: { type: 'anthropic', baseURL: 'https://api.moonshot.cn/anthropic' }, modelHint: 'kimi-k3', models: ['kimi-k3', 'kimi-k2.7-code', 'kimi-k2.6'], note: 'Kimi K3：1M 上下文、能看图', keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
    { group: '其他', label: 'Kimi（Moonshot）', name: 'kimi', profile: { type: 'openai', baseURL: 'https://api.moonshot.cn/v1' }, modelHint: 'kimi-k3', models: ['kimi-k3', 'kimi-k2.7-code', 'kimi-k2.6'], keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
    { group: '其他', label: '通义千问（百炼，Anthropic 协议）', name: 'qwen-anthropic', profile: { type: 'anthropic', baseURL: 'https://dashscope.aliyuncs.com/apps/anthropic' }, modelHint: 'qwen3.8-max', models: ['qwen3.8-max', 'qwen3.8-flash', 'qwen3.7-max'], keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1' },
    { group: '其他', label: '通义千问（DashScope）', name: 'qwen', profile: { type: 'openai', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }, modelHint: 'qwen3.8-max', models: ['qwen3.8-max', 'qwen3.8-flash', 'qwen3-coder-plus'] },
    { group: '其他', label: 'MiniMax（Anthropic 协议）', name: 'minimax', profile: { type: 'anthropic', baseURL: 'https://api.minimaxi.com/anthropic' }, modelHint: 'MiniMax-M3', models: ['MiniMax-M3', 'MiniMax-M2.7'] },
    { group: '其他', label: '小米 MiMo（Anthropic 协议）', name: 'mimo', profile: { type: 'anthropic', baseURL: 'https://api.xiaomimimo.com/anthropic' }, modelHint: 'mimo-v2.5-pro', models: ['mimo-v2.5-pro', 'mimo-v2.5'] },
    { group: '其他', label: '火山方舟（豆包）', name: 'ark', profile: { type: 'openai', baseURL: 'https://ark.cn-beijing.volces.com/api/v3' } },
    { group: '其他', label: 'OpenRouter', name: 'openrouter', profile: { type: 'openai', baseURL: 'https://openrouter.ai/api/v1' } },
    { group: '其他', label: 'Mistral', name: 'mistral', profile: { type: 'openai', baseURL: 'https://api.mistral.ai/v1' }, modelHint: 'mistral-large-latest', models: ['mistral-large-latest', 'mistral-medium-latest', 'devstral-medium-latest', 'codestral-latest'], keyUrl: 'https://console.mistral.ai/api-keys' },
    { group: '其他', label: '硅基流动 SiliconFlow', name: 'siliconflow', profile: { type: 'openai', baseURL: 'https://api.siliconflow.cn/v1' }, note: '聚合 DeepSeek / Qwen / Kimi / GLM 等开源模型；点「获取模型列表」选型号', keyUrl: 'https://cloud.siliconflow.cn/account/ak' },
    { group: '其他', label: 'Groq（高速推理平台，不是 Grok）', name: 'groq', profile: { type: 'openai', baseURL: 'https://api.groq.com/openai/v1' }, keyUrl: 'https://console.groq.com/keys' },
    { group: '本地', label: 'Basalt 本地模型', name: 'basalt', profile: { type: 'openai', baseURL: 'http://127.0.0.1:8080/v1', integration: 'basalt', apiMode: 'chat-completions' }, modelHint: '', models: [], note: '原生对接本机 Basalt 推理引擎（含 Basalt Launcher 端口与模型自动发现，可在下方「本地引擎」一键填入或直接启动）。严格单模型直跑、绝不开子 Agent，自动启用单槽排队与 KV 会话亲和（x-session-id）。' },
    { group: '本地', label: 'Strata 本地模型', name: 'strata', profile: { type: 'openai', baseURL: 'http://127.0.0.1:8080/v1', integration: 'strata', apiMode: 'chat-completions' }, modelHint: '', models: [], note: '可在下方「本地引擎」区直接在 JANUS 内启动已安装的 Strata 模型（调用 Strata 自带启动方式后台加载，无需另开 Strata），再检查并选择真实模型 ID。不会安装引擎、下载权重或切换默认服务；图片与上下文以服务报告或手动设置为准。' },
    { group: '本地', label: 'Ollama 本地模型', name: 'ollama', profile: { type: 'openai', baseURL: 'http://localhost:11434/v1', apiMode: 'chat-completions' }, note: '自动启用本机单槽排队、防超时断流与本地精简工作守则，不抢占显存' },
    { group: '本地', label: 'LM Studio 本地模型', name: 'lmstudio', profile: { type: 'openai', baseURL: 'http://localhost:1234/v1', apiMode: 'chat-completions' }, note: '自动启用本机单槽排队、防超时断流与本地精简工作守则' },
    { group: '其他', label: '其他 OpenAI 兼容服务', name: 'custom', profile: { type: 'openai' } },
];
export function readJSON(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    catch (e) {
        if (e?.code !== 'ENOENT')
            throw new Error(`无法解析 ${file}: ${e.message}`);
        return fallback;
    }
}
export function writeJSON(file, data) {
    const content = JSON.stringify(data, null, 2) + '\n';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Follow file symlinks without replacing the link itself, including a link
    // to a not-yet-created file. The temporary file must share the target volume.
    let target = path.resolve(file);
    const seen = new Set();
    let stat;
    while (true) {
        if (seen.has(target) || seen.size >= 40)
            throw Object.assign(new Error(`Too many symbolic links: ${file}`), { code: 'ELOOP' });
        seen.add(target);
        try { stat = fs.lstatSync(target); }
        catch (error) {
            if (error?.code !== 'ENOENT') throw error;
            stat = undefined;
            break;
        }
        if (!stat.isSymbolicLink()) break;
        target = path.resolve(path.dirname(target), fs.readlinkSync(target));
    }
    if (stat) fs.accessSync(target, fs.constants.W_OK);
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
    let descriptor;
    let created = false;
    try {
        descriptor = fs.openSync(temporary, 'wx', stat ? stat.mode & 0o777 : 0o600);
        created = true;
        if (stat && process.platform !== 'win32') fs.fchmodSync(descriptor, stat.mode & 0o777);
        fs.writeFileSync(descriptor, content);
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        // 配置文件正被另一个进程（命令行版 solo、编辑器、杀软）开着时，Windows 的 rename 覆盖会瞬时报 EPERM：重试
        renameSyncRetry(temporary, target);
        created = false;
    }
    finally {
        if (descriptor !== undefined) {
            try { fs.closeSync(descriptor); } catch { }
        }
        if (created) {
            try { fs.unlinkSync(temporary); } catch { }
        }
    }
}
export function loadConfig() {
    return readJSON(PATHS.config, {});
}
/** 浅合并写回配置（providers 按名字合并） */
export function saveConfig(patch) {
    const cur = loadConfig();
    const next = { ...cur, ...patch };
    if (patch.providers)
        next.providers = { ...cur.providers, ...patch.providers };
    writeJSON(PATHS.config, next);
}
/** "env:NAME" / "$NAME" / "${NAME}" → 环境变量值 */
export function resolveSecret(v) {
    if (!v)
        return undefined;
    const m = v.match(/^(?:env:|\$\{?)([A-Za-z_][A-Za-z0-9_]*)\}?$/);
    if (m)
        return env[m[1]] || undefined;
    return v;
}
// 子 Agent / 自动模式 / 备用模型可跨服务商：写成 "Profile/model" 或 "Profile:model"（如 Deepseek/deepseek-flash）用别的服务商；
// 只写模型名则沿用 defaultName 这个服务商。返回 {name, model}。
export function parseModelSpec(cfg, defaultName, spec) {
    const s = String(spec ?? '').trim();
    const m = s.match(/^([^/:\s]+)\s*[/:]\s*(.+)$/);
    if (m && allProfiles(cfg)[m[1]])
        return { name: m[1], model: m[2].trim() };
    return { name: defaultName, model: s };
}
export function allProfiles(cfg) {
    const base = builtinProfiles();
    const out = { ...base };
    for (const [name, p] of Object.entries(cfg.providers ?? {}))
        // An explicit local integration must not inherit a builtin cloud URL
        // or credential. Profile-owned env: references still work.
        out[name] = isManagedLocalIntegration(p) ? { ...p } : { ...base[name], ...p };
    return out;
}
export function activeProviderName(cfg) {
    if (env.SOLO_PROVIDER)
        return env.SOLO_PROVIDER;
    if (cfg.provider)
        return cfg.provider;
    if (env.DEEPSEEK_API_KEY)
        return 'deepseek';
    if (env.OPENAI_API_KEY)
        return 'openai';
    return 'deepseek';
}
const isLocal = isLoopbackURL;
export function isClaude5(model) {
    return /claude-(opus|sonnet|fable|mythos|haiku)-[5-9]/.test(model) || /claude-(opus|sonnet)-4-[6-9]/.test(model);
}
/** 按模型名（其次按地址）判断模型家族 */
// 上下文档位：按模型强弱决定“留多少、多早压缩、单条结果多大就存盘”。
// 名字里带 flash/mini/lite/air/8b/… 的归弱档；deepseek / glm / qwen / gpt 等旗舰大模型归强档；其余标准档。
export const CONTEXT_PROFILES = {
    strong: { keep: 8, compact: 0.80, micro: 0.85, spill: 48_000, result: 110_000 },
    standard: { keep: 5, compact: 0.72, micro: 0.82, spill: 30_000, result: 80_000 },
    weak: { keep: 3, compact: 0.55, micro: 0.78, spill: 16_000, result: 40_000 },
    // 本机推理：每多一截上下文都要真算一遍，所以压缩得早一些、单条工具结果收得紧一些，换更快的每一步。
    local: { keep: 4, compact: 0.6, micro: 0.75, spill: 20_000, result: 48_000 },
};
const WEAK_MODEL = /(flash|mini|lite|air|nano|small|tiny|turbo|instant|free|7b|8b|9b|1\.5b|3b|4b|0\.5b|distill)/i;
const STRONG_MODEL = /(opus|sonnet|gpt-[5-9]|o[3-9]|deepseek|glm-[4-9]|qwen|kimi|k2|grok-[3-9]|gemini-(2\.5|[3-9])|devstral|codestral|magistral|max|pro|405b|235b|671b|large)/i;
/** 按配置（显式档位）或模型名解析上下文档位；返回 CONTEXT_PROFILES 里的一档。 */
export function resolveContextProfile(explicit, model = '', family = '', integration = '') {
    const key = typeof explicit === 'string' && CONTEXT_PROFILES[explicit] ? explicit
        : isManagedLocalIntegration(integration) ? 'local'
        : WEAK_MODEL.test(model) ? 'weak'
            : STRONG_MODEL.test(model) || ['claude', 'deepseek', 'glm', 'qwen', 'kimi', 'grok', 'gemini'].includes(family) ? 'strong'
                : 'standard';
    return { key, ...CONTEXT_PROFILES[key] };
}
// 0.18.0 采样档位：按用途给 temperature / top_p 一个合理默认，可在设置里切换、在配置里细调。
// 针对 agentic 工具调用与精确验证任务，略微降温可减少工具参数出错与幻觉；
// 多路试解 / 头脑风暴则要升温求多样。思考模型（Claude 5、OpenAI o/gpt-5 推理档）不接受自定义温度，provider 层会自动跳过。
/** 本地模型的默认输出上限：小窗口保守（窗口的 1/4、最多 4096）；64K 以上的窗口放到 1/8、最多 16384，够一次写完一个文件。 */
export function localMaxTokens(contextWindow) {
    const w = Math.max(1, Math.floor(contextWindow));
    return w >= 65_536 ? Math.min(16_384, Math.floor(w / 8)) : Math.min(LOCAL_OUTPUT_ESTIMATE, Math.max(1, Math.floor(w / 4)));
}
/** 主模型是本机模型（Strata）时，'fast' 档子 Agent 与自动模式审核员跑在哪：
 *  'local'（默认）= 也用本机模型：离线可用、内容不出本机；
 *  'configured' = 按「子 Agent 模型」设置走（可能是云端：能真正并行，但需要联网、内容会发给该服务）。 */
export function localSubagentPolicy(cfg = {}) {
    return cfg?.localSubagents === 'configured' ? 'configured' : 'local';
}
/** 2.45.0：云端旗舰模型在未手动填 subagentModel 时的开箱即用快模型自动配对（纯本地/Basalt 永远返回 undefined） */
export function defaultFastModelFor(main = {}) {
    if (!main || isLocalRuntime(main) || main.integration === 'basalt')
        return undefined;
    const m = String(main.model || '').trim().toLowerCase();
    if (!m)
        return undefined;
    if (main.family === 'deepseek' || /^deepseek-/.test(m)) {
        if (/^deepseek-v4(?:-pro)?$/.test(m))
            return 'deepseek-v4.1-flash';
        if (m === 'deepseek-reasoner')
            return 'deepseek-chat';
    }
    if (main.family === 'glm' || /^glm-/.test(m)) {
        if (/^glm-5[.-][34]$/.test(m))
            return 'glm-5.3-flash';
    }
    return undefined;
}
/** 'fast' 档子 Agent 在当前主模型下用哪个模型规格；undefined = 和主会话同一个模型。
 *  2.9.0：Basalt 强制单模型直跑，不委派任何子 Agent 或云端 fast 档模型。
 *  2.45.0：DeepSeek / GLM 云端旗舰未手配 subagentModel 时自动配对同系 Flash 快模型（填 inherit / same / autoFastTier: false 可关闭）。 */
export function fastModelSpec(cfg = {}, main = {}) {
    if (main?.integration === 'basalt')
        return undefined;
    if (isLocalRuntime(main) && localSubagentPolicy(cfg) === 'local')
        return undefined;
    const spec = typeof cfg?.subagentModel === 'string' ? cfg.subagentModel.trim() : '';
    if (spec) {
        if (/^(?:inherit|same|none)$/i.test(spec))
            return undefined;
        return spec;
    }
    if (cfg?.autoFastTier === false)
        return undefined;
    return defaultFastModelFor(main);
}
export const SAMPLING_PROFILES = {
    precise: { temperature: 0.5, topP: 0.95 },
    balanced: { temperature: 0.8, topP: 0.95 },
    diverse: { temperature: 1.0, topP: 1.0 },
};
const numOr = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
/** 解析采样档：provider 级 > 配置级 > 档位默认（precise）。返回 { key, temperature, topP }。 */
export function resolveSampling(cfg = {}, p = {}, family = '', model = '') {
    const pick = p.sampling ?? cfg.sampling;
    const key = typeof pick === 'string' && SAMPLING_PROFILES[pick] ? pick : 'precise';
    const base = SAMPLING_PROFILES[key];
    return {
        key,
        temperature: numOr(p.temperature, numOr(cfg.temperature, base.temperature)),
        topP: numOr(p.topP, numOr(cfg.topP, base.topP)),
        // 0.99.14：这个服务自己设过采样（不是全局档位 / 默认）。Strata 本机服务只在这时才发温度——
        // 不发时它按模型卡的采样跑（Qwen 思考模式 temperature 1.0、top_k 20、presence_penalty 1.5），
        // solo 默认的 0.5 对思考模型偏低，容易在思考里打转。
        explicit: p.sampling != null || typeof p.temperature === 'number' || typeof p.topP === 'number',
    };
}
export function modelFamily(baseURL, model) {
    const m = model.toLowerCase();
    const u = baseURL.toLowerCase();
    if (/claude/.test(m))
        return 'claude';
    if (/deepseek/.test(m))
        return 'deepseek';
    if (/(^|\/)(glm|chatglm|codegeex)/.test(m))
        return 'glm';
    if (/kimi|moonshot/.test(m))
        return 'kimi';
    if (/qwen|qwq|qvq/.test(m))
        return 'qwen';
    if (/grok/.test(m))
        return 'grok';
    if (/gemini|gemma/.test(m))
        return 'gemini';
    if (/(^|\/)(mistral|codestral|devstral|magistral|pixtral|ministral)/.test(m))
        return 'mistral';
    if (/(^|\/)(gpt-|o[1-9]|chatgpt|codex)/.test(m))
        return 'openai';
    if (/deepseek\.com/.test(u))
        return 'deepseek';
    if (/bigmodel\.cn|z\.ai/.test(u))
        return 'glm';
    if (/moonshot/.test(u))
        return 'kimi';
    if (/dashscope|aliyuncs/.test(u))
        return 'qwen';
    if (/api\.openai\.com/.test(u))
        return 'openai';
    if (/(\/\/|\.)x\.ai/.test(u))
        return 'grok';
    if (/generativelanguage\.googleapis|aiplatform\.googleapis/.test(u))
        return 'gemini';
    if (/mistral\.ai/.test(u))
        return 'mistral';
    if (/anthropic\.com/.test(u))
        return 'claude';
    return 'other';
}
/**
 * 已知模型的能力：上下文窗口、最大输出、能否看图（按顺序匹配，第一条命中为准）。
 * 未列到的模型按下面的家族规则推断。
 */
const MODEL_RULES = [
    { re: /grok-4[.\d]*-fast/, ctx: 2_000_000, vision: true },
    { re: /grok-code-fast/, ctx: 256_000, vision: false },
    { re: /grok-4/, ctx: 256_000, vision: true },
    { re: /grok-3/, ctx: 131_072, vision: false },
    { re: /gemini-(2\.5|[3-9])/, ctx: 1_048_576, out: 65_536, vision: true },
    { re: /glm-5[.-]4/, ctx: 1_000_000, out: 131_072, vision: true },
    { re: /glm-5\.3-flash/, ctx: 1_000_000, out: 128_000, vision: true },
    { re: /glm-5\.[23]/, ctx: 1_000_000, out: 128_000, vision: false },
    { re: /glm-5v-turbo/, ctx: 200_000, out: 131_072, vision: true },
    { re: /glm-5(\.1)?(-turbo|-highspeed)?$/, ctx: 200_000, out: 64_000, vision: false },
    { re: /glm-4\.(6|1)v/, ctx: 131_072, out: 32_768, vision: true },
    { re: /glm-4\.[67]/, ctx: 200_000, out: 131_072, vision: false },
    { re: /glm-4\.5/, ctx: 131_072, out: 98_304, vision: false },
    { re: /kimi-k3|(^|\/)k3(-|$)/, ctx: 1_048_576, out: 131_072, vision: true },
    { re: /kimi-k2\.[5-9]/, ctx: 262_144, out: 98_304, vision: true },
    // DeepSeek 全系列能力表：V4.1-Flash / V4-Pro 支持 1M 上下文，V4.1-Flash 支持原生看图；Reasoner / V3.2 / Chat 适配对应上下文与输出上限
    { re: /deepseek-v4[.-]1-flash|deepseek-flash/, ctx: 1_048_576, out: 256_000, vision: true },
    { re: /deepseek-v4/, ctx: 1_048_576, out: 256_000, vision: false },
    { re: /deepseek-reasoner|deepseek-r1|deepseek-v3[.-]2.*(?:reason|think)|deepseek-v3.*(?:reason|think)/, ctx: 128_000, out: 64_000, vision: false },
    { re: /deepseek-chat|deepseek-v3/, ctx: 128_000, out: 8_192, vision: false },
    { re: /minimax-m3/, ctx: 1_000_000, out: 32_000, vision: true },
    { re: /minimax-m2/, ctx: 204_800, out: 32_000, vision: false },
    { re: /mimo-v2(\.5)?-pro/, ctx: 1_000_000, out: 131_072, vision: false },
    { re: /mimo-v2\.5/, ctx: 1_000_000, out: 131_072, vision: true },
];
const knownModel = (model) => {
    const m = model.toLowerCase();
    return MODEL_RULES.find(r => r.re.test(m));
};
/** 默认上下文窗口（可以在设置里打开「1M 上下文」或手动填） */
export function defaultContextWindow(type, model, family = modelFamily('', model), service) {
    const m = model.toLowerCase();
    if (m === ASTRA_63.id && type === 'openai' && (!service || isStandardOpenAIBase(service)))
        return ASTRA_63.contextWindow;
    if (isLegacyAstra(m)) return ASTRA_6.contextWindow;
    const known = knownModel(m);
    if (known)
        return known.ctx;
    if (/claude-(opus|sonnet|fable|mythos)-[5-9]/.test(m))
        return 1_000_000;
    if (family === 'claude' || type === 'anthropic' && family === 'other')
        return 200_000;
    if (family === 'deepseek')
        return /v[4-9]|flash/.test(m) ? 1_000_000 : 128_000;
    if (family === 'glm')
        return /glm-(?:5[.-][3-9]|[6-9])/.test(m) ? 1_000_000 : /glm-(?:5|4\.[6-9])/.test(m) ? 200_000 : 128_000;
    if (family === 'kimi')
        return 256_000;
    if (family === 'qwen')
        return /coder|qwen3\.[5-9]|qwen[4-9]/.test(m) ? 1_000_000 : 128_000;
    if (family === 'openai')
        return /gpt-6-astra/.test(m) ? ASTRA_6.contextWindow : /gpt-4\.1/.test(m) ? 1_000_000 : /gpt-5|o[3-9]/.test(m) ? 400_000 : 128_000;
    if (family === 'grok')
        return 256_000;
    if (family === 'gemini')
        return /gemma/.test(m) ? 128_000 : 1_048_576;
    if (family === 'mistral')
        return /codestral/.test(m) ? 256_000 : 128_000;
    return 128_000;
}
/** 默认最大输出：很多服务默认只给 4K~8K，写大文件时工具参数会被截断 */
function defaultMaxTokens(type, family, model) {
    // 模型支持的上限可能很大（38 万），但请求时给 64K 就够写大文件了，再大只会占上下文
    const known = knownModel(model);
    if (isLegacyAstra(model))
        return ASTRA_6.maxTokens;
    // DeepSeek 的输出上限按 64000 算更稳（文档写的是“64K”）
    if (known?.out)
        return Math.min(known.out, family === 'deepseek' ? 64000 : 65_536);
    if (known)
        return undefined;
    if (family === 'glm')
        return /glm-[5-9]/.test(model) ? 65536 : 32768;
    if (type === 'anthropic')
        return isClaude5(model) ? 64000 : 32000;
    if (family === 'deepseek')
        return 64000;
    if (family === 'kimi')
        return 32768;
    return undefined;
}
/** 能不能看图（拿不准的当作能看，用户可以在设置里关掉） */
export function defaultVision(family, model) {
    const m = model.toLowerCase();
    if (isLegacyAstra(m)) return ASTRA_6.vision;
    const known = knownModel(m);
    if (known)
        return known.vision;
    if (family === 'claude')
        return true;
    if (family === 'deepseek')
        return /flash|vl|ocr|vision/.test(m);
    if (family === 'glm')
        return /glm-(?:5[.-][4-9]|[6-9])|glm-[\d.]+v|glm-4v|vision/.test(m);
    if (family === 'kimi')
        return /vision|k2\.5|k[3-9]|latest/.test(m);
    if (family === 'qwen')
        return /vl|omni|qvq|vision/.test(m);
    if (family === 'openai')
        return !/gpt-3|o1-mini|o3-mini|gpt-oss/.test(m);
    if (family === 'grok')
        return /grok-(4|2-vision)|vision/.test(m) && !/code/.test(m);
    if (family === 'gemini')
        return true;
    if (family === 'mistral')
        return /pixtral|mistral-(medium|small)|vision/.test(m);
    return true;
}
/** 交叉核验（0.19）：给核验员挑一个和主模型不同的服务（不同家族优先），实现“别让 GLM 核验 GLM”。
 * verifyProvider 指定了就用它；否则在用户配好的服务里自动挑一个和当前家族不同的；没有别的服务就返回 undefined。
 * 只返回服务名，调用方用该服务自己的默认模型去解析（避免全局 cfg.model 覆盖串到别的服务上）。 */
export function crossVerifyProfile(cfg, activeName) {
    try {
        const profiles = allProfiles(cfg);
        const want = String(cfg?.verifyProvider ?? '').trim();
        if (want && profiles[want] && want !== activeName)
            return want;
        let active = null;
        try {
            active = resolveProfile(cfg, activeName);
        }
        catch { }
        // Keep local inference local by default; an explicit verifyProvider above
        // remains a user-authorized route, as do explicit sub-agent choices.
        if (isLocalRuntime(active)) return undefined;
        const names = Object.keys(cfg?.providers ?? {}).filter(n => n !== activeName);
        const resolved = names
            .map(n => { try { return { n, r: resolveProfile(cfg, n, profiles[n]?.model) }; } catch { return null; } })
            .filter(Boolean);
        if (!resolved.length)
            return undefined;
        const diff = resolved.find(x => active && x.r.family !== active.family);
        return (diff ?? resolved[0]).n;
    }
    catch {
        return undefined;
    }
}
export function resolveProfile(cfg, name, modelOverride) {
    const profiles = allProfiles(cfg);
    const p = profiles[name];
    if (!p)
        throw new Error(`未知的 provider「${name}」。可用：${Object.keys(profiles).join(', ')}`);
    const type = p.type ?? 'openai';
    if (p.integration != null && !isManagedLocalIntegration(p)) throw new Error('未知的模型服务集成类型。');
    const managedLocal = isManagedLocalIntegration(p);
    const localLabel = localIntegrationLabel(p);
    const model = modelOverride || env.SOLO_MODEL || cfg.model || p.model || '';
    if (!model)
        throw new Error(`provider「${name}」没有配置模型名，请用 --model 指定或在配置里写 model`);
    if (managedLocal) {
        try { localProviderEndpoints(p.baseURL); }
        catch { throw new Error(`${localLabel} 需要明确有效的 HTTP(S) API 地址，不会自动改用云端地址。`); }
        for (const key of ['contextWindow', 'maxTokens'])
            if (p[key] != null && (!Number.isSafeInteger(p[key]) || p[key] <= 0)) throw new Error(`${localLabel} 的 ${key} 必须是正整数。`);
    }
    const baseURL = (p.baseURL || (type === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1')).replace(/\/+$/, '');
    const family = modelFamily(baseURL, model);
    // Explicit service capabilities allow private/relay model names without inventing public API specifications.
    const capabilities = p.capabilities && typeof p.capabilities === 'object' && !Array.isArray(p.capabilities) ? { ...p.capabilities } : {};
    if (capabilities.serviceTiers != null && (!Array.isArray(capabilities.serviceTiers) || !capabilities.serviceTiers.includes('default') || capabilities.serviceTiers.some(x => !['default', 'priority'].includes(x))))
        throw new Error(`provider「${name}」的 capabilities.serviceTiers 需包含 default，且只可声明 default/priority`);
    if (capabilities.priorityModels != null && (!Array.isArray(capabilities.priorityModels) || capabilities.priorityModels.some(x => typeof x !== 'string' || !x.trim())))
        throw new Error(`provider「${name}」的 capabilities.priorityModels 必须是明确模型名称数组`);
    validateServiceTier(cfg.serviceTier);
    const service = {type, baseURL, model, local: p.local, integration: p.integration};
    const astra = officialAstra(service);
    const apiMode = p.apiMode ?? capabilities.apiMode ?? (managedLocal ? 'chat-completions' : undefined);
    if (apiMode != null && !['responses', 'chat-completions'].includes(apiMode))
        throw new Error(`provider「${name}」的 apiMode 只能是 responses 或 chat-completions`);
    for (const key of ['contextWindow', 'maxOutputTokens']) {
        if (capabilities[key] != null && (!Number.isSafeInteger(capabilities[key]) || capabilities[key] <= 0))
            throw new Error(`provider「${name}」的 capabilities.${key} 必须是正整数`);
    }
    if (capabilities.reasoningEfforts != null && (!Array.isArray(capabilities.reasoningEfforts) || !capabilities.reasoningEfforts.every(x => typeof x === 'string' && x.trim())))
        throw new Error(`provider「${name}」的 capabilities.reasoningEfforts 必须是思考力度名称数组`);
    if (managedLocal && [p.vision, capabilities.vision].some(v => v != null && typeof v !== 'boolean')) throw new Error(`${localLabel} 的看图能力必须为 true、false 或未设置。`);
    // Keep the user's ceiling distinct from the mutable runtime budget.
    const configured = p.contextWindow ?? capabilities.contextWindow ?? null;
    const learned = configured == null && !managedLocal ? learnedContextLimit(baseURL, model) : undefined;
    const contextWindow = configured ?? (managedLocal ? LOCAL_CONTEXT_ESTIMATE : learned ?? defaultContextWindow(type, model, family, service));
    const maxTokens = p.maxTokens ?? capabilities.maxOutputTokens ?? (managedLocal ? localMaxTokens(contextWindow) : defaultMaxTokens(type, family, model));
    return {
        name,
        type,
        family,
        integration: managedLocal ? p.integration : undefined,
        // 2.6.29：local: true / false 强制按本机 / 云端处理（见 local-provider.js isLocalRuntime）
        ...(typeof p.local === 'boolean' ? { local: p.local } : {}),
        apiMode,
        capabilities,
        capabilitySource: managedLocal ? 'local-unknown' : Object.keys(capabilities).length || apiMode ? 'user-configured' : astra?.source ?? (isLegacyAstra(model) ? 'v058-plan-pending-revalidation' : 'family-default'),
        visionSource: managedLocal ? typeof (p.vision ?? capabilities.vision) === 'boolean' ? 'user-configured' : 'unknown' : undefined,
        contextSource: managedLocal ? (p.contextWindow ?? capabilities.contextWindow) ? 'user-configured' : 'unknown' : undefined,
        vision: p.vision ?? capabilities.vision ?? (managedLocal ? undefined : astra?.vision ?? defaultVision(family, model)),
        // 2.6.30：看图是你手动设的（不是按型号猜的）→ 不让 LM Studio 报告的能力覆盖
        ...(typeof (p.vision ?? capabilities.vision) === 'boolean' ? { visionConfigured: true } : {}),
        thinking: p.thinking,
        // 0.99.23：本机服务的思考预算（token，0 = 不设）；不写时按思考档位取默认（见 openai.js STRATA_THINK_BUDGET）
        ...(Number.isSafeInteger(p.thinkingBudget) && p.thinkingBudget >= 0 ? { thinkingBudget: p.thinkingBudget } : {}),
        baseURL,
        apiKey: resolveSecret(p.apiKey),
        authToken: resolveSecret(p.authToken),
        model,
        maxTokens,
        sampling: resolveSampling(cfg, p, family, model),
        // 0.99.38：没手填时，先用从服务端报错里学到的真实上限（见 context-limits.js），再按型号猜
        contextWindow,
        contextDefaults: Object.freeze({configured, window:contextWindow, maxTokens,
            source:configured != null ? 'configured' : learned ? 'learned' : 'estimate'}),
        headers: p.headers ?? {},
        extraBody: p.extraBody ?? {},
        webSearch: p.webSearch ?? (type === 'anthropic' && /api\.anthropic\.com/.test(baseURL)),
        // 内部实现说明
        ...(['5m', '1h'].includes(p.promptCacheTtl ?? cfg.promptCacheTtl)
            ? { promptCacheTtl: p.promptCacheTtl ?? cfg.promptCacheTtl }
            : {}),
    };
}
export function needsSetup(r) {
    return !isManagedLocalIntegration(r) && !r.apiKey && !r.authToken && !isLocal(r.baseURL);
}
// ── 项目级 .mcp.json 的信任记录（第一次使用时询问） ──
export function isTrusted(dir) {
    return readJSON(PATHS.trust, {})[dir] === true;
}
export function setTrusted(dir) {
    const t = readJSON(PATHS.trust, {});
    t[dir] = true;
    writeJSON(PATHS.trust, t);
}
