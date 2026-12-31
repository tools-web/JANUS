// 设置、用量、诊断、自定义 agent、Skills、记忆、文件、终端等服务（不依赖 Electron，便于测试）。
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { PATHS, PRESETS, activeProviderName, allProfiles, loadConfig, localSubagentPolicy, modelFamily, needsSetup, parseModelSpec, readJSON, resolveProfile, resolveSecret, writeJSON, } from '../../src/config.js';
import { isServiceUnavailable } from '../../src/context.js';
import { BUILTIN_MCP, McpClient } from '../../src/mcp.js';
import { parseMcpImport } from '../renderer/src/mcp-import.js';
import { listModels, presetModelsFor } from '../../src/probe.js';
import { createLocalCheckRegistry, inspectLocalProvider, isLoopbackURL, isManagedLocalIntegration, localIntegrationLabel, localProviderEndpoints } from '../../src/local-provider.js';
import { StrataLauncher, detectStrata } from '../../src/strata-launcher.js';
import { BasaltLauncher, detectBasalt } from '../../src/basalt-launcher.js';
import { webSearch, zhipuKey } from '../../src/tools/websearch.js';
import { estimateCost } from '../../src/agent.js';
import { HOOK_EVENTS } from '../../src/hooks.js';
import { createProvider, testProviderModel } from '../../src/providers/index.js';
import { serviceTierInfo, validateServiceTier } from '../../src/service-tier.js';
import { ASTRA_63, isStandardOpenAIBase, supportsUltra } from '../../src/astra.js';
import { INIT_PROMPT, expandSkillInvocation, loadAgents, loadCommands, loadSkills } from '../../src/prompt.js';
import { resolveForensicsTools } from '../../src/forensics-env.js';
export { appendMemory } from '../../src/prompt.js';
import { mergeAgents } from '../../src/agents.js';
import { checkGraph, normalize as normalizeWorkflow } from '../../src/workflow.js';
import { detectShell } from '../../src/shell.js';
import { LocalHost, localHasRg } from '../../src/host.js';
import { imageType } from '../../src/tools/fsutil.js';
import { distributionDefaults } from './store.js';
import { decodeText } from '../../src/tools/files.js';
import { pdfToText } from '../../src/pdf.js';
import { isOffice, notebookToText, officeToText } from '../../src/office.js';
import { listFiles } from '../../src/tools/search.js';
import { gitAvailable } from './git.js';
import { parseLoc, sshList } from './hosts.js';
import { extractJson } from '../../src/json-reply.js';
/** 本机项目目录；SSH 位置返回 null（项目级的 agents / skills / 命令在服务器上，不读取） */
const localDir = (loc) => (parseLoc(loc).host ? null : loc);
// ───────────────────────── 配置 ─────────────────────────
const isLocal = isLoopbackURL;
function mask(k) {
    if (!k)
        return undefined;
    return k.length <= 10 ? '••••' : `${k.slice(0, 6)}…${k.slice(-4)}`;
}
// ── 0.19.0 模型列表缓存：每个服务（地址 + Key）能用的模型，后台从服务商拉取，存在 ~/.solo/models-cache.json ──
// 缓存键里只放 Key 的哈希前缀，不存 Key 本身。
const MODEL_CACHE = () => path.join(PATHS.home, 'models-cache.json');
const MODEL_TTL = 12 * 3600_000;
const keyTag = (k) => (k ? crypto.createHash('sha256').update(String(k)).digest('hex').slice(0, 12) : 'nokey');
/** 同一个服务商地址 + 同一个 Key 视为同一组（例如另外加的 glm-flash 服务和 GLM 是同一组） */
export function modelGroupKey(r) {
    return `${r.type ?? 'openai'}|${String(r.baseURL ?? '').replace(/\/+$/, '').toLowerCase()}|${keyTag(r.apiKey || r.authToken)}`;
}
export function readModelCache() {
    try {
        const j = JSON.parse(fs.readFileSync(MODEL_CACHE(), 'utf8'));
        return j && typeof j === 'object' ? j : {};
    }
    catch {
        return {};
    }
}
function writeModelCache(c) {
    try {
        fs.mkdirSync(path.dirname(MODEL_CACHE()), { recursive: true });
        fs.writeFileSync(MODEL_CACHE(), JSON.stringify(c, null, 1));
    }
    catch { }
}
let refreshing;
/**
 * 后台刷新每个服务的模型列表（启动时、保存设置后、模型菜单里点「刷新模型列表」）。
 * 返回 true 表示列表有变化（界面要重新读配置）。拉不到时保留旧缓存，30 分钟后再试。
 */
export function refreshModelCache(cfg = loadConfig(), o = {}) {
    if (refreshing)
        return refreshing;
    refreshing = (async () => {
        const cache = readModelCache();
        let changed = false;
        const seen = new Set();
        for (const [name] of Object.entries(allProfiles(cfg))) {
            let r;
            try {
                r = resolveProfile(cfg, name);
            }
            catch {
                continue;
            }
            // Managed local engine (Strata / Basalt) metadata is inspected only on an explicit user action.
            if (isManagedLocalIntegration(r) && !o.force) continue;
            const own = cfg.providers?.[name];
            if (!own && !(r.apiKey || r.authToken))
                continue;
            if (needsSetup(r))
                continue;
            const k = modelGroupKey(r);
            if (seen.has(k))
                continue;
            seen.add(k);
            const hit = cache[k];
            if (!o.force && hit && Date.now() - (hit.at ?? 0) < MODEL_TTL)
                continue;
            const res = isManagedLocalIntegration(r)
                ? await inspectLocalProvider(r).then(report => ({ models: report.models.map(m => m.id), source: report.checks.find(c => c.name === 'models')?.status === 'ok' ? 'api' : 'unavailable', error: report.ok ? undefined : report.message }))
                : await listModels({ type: r.type, baseURL: r.baseURL, apiKey: r.apiKey, authToken: r.authToken, headers: r.headers ?? {} }).catch(() => undefined);
            if (res?.source === 'api' && res.models.length) {
                const models = res.models.slice(0, 80);
                if (JSON.stringify(hit?.models) !== JSON.stringify(models))
                    changed = true;
                cache[k] = { models, at: Date.now() };
            }
            else if (hit) {
                hit.at = Date.now() - MODEL_TTL + 30 * 60_000;
                hit.error = res?.error;
            }
            else {
                cache[k] = { models: [], at: Date.now() - MODEL_TTL + 30 * 60_000, error: res?.error };
            }
        }
        writeModelCache(cache);
        return changed;
    })().finally(() => {
        refreshing = undefined;
    });
    return refreshing;
}
// Compare against the stored profile, not transient model discovery results.
const profileRevision = (name, own) => crypto.createHash('sha256')
    .update(JSON.stringify([name, own])).digest('hex');
// Desktop default for new local chats. Legacy sessions and non-desktop entry points
// keep their own defaults. Explicit configuration takes precedence over this choice.
export function newLocalMode(cfg = {}) {
    return cfg.permissionMode ?? distributionDefaults().defaultMode ?? 'direct';
}
export function configView(cfg = loadConfig()) {
    const profiles = [];
    const cache = readModelCache();
    for (const [name, p] of Object.entries(allProfiles(cfg))) {
        let r;
        try {
            r = resolveProfile(cfg, name);
        }
        catch {
            r = undefined;
        }
        const own = cfg.providers?.[name];
        const key = r?.apiKey || r?.authToken;
        // 环境变量带来的内置 provider，没有 key 就不显示，免得列表里一堆不可用项
        if (!own && !key)
            continue;
        const group = r ? modelGroupKey(r) : `${name}|unresolved`;
        const fetched = r ? cache[group]?.models ?? [] : [];
        // 顺序：当前配置的 → 自己保存的 → 服务商接口返回的（拉到了就以它为准，不再混预设猜测）→ 预设候选
        const candidates = fetched.length ? fetched : presetModelsFor(r ?? p, name);
        const models = [...new Set([r?.model ?? p.model, ...(Array.isArray(own?.models) ? own.models : []), ...candidates].filter(Boolean))];
        profiles.push({
            group,
            modelsFetched: fetched.length > 0,
            modelsError: r ? cache[group]?.error : undefined,
            name,
            ...(typeof p.local === 'boolean' ? { local: p.local } : {}),
            ...(isStandardOpenAIBase(r ?? p) && supportsUltra({ ...(r ?? p), model: ASTRA_63.id }) ? { ultraModel: ASTRA_63.id } : {}),
            type: p.type ?? 'openai',
            integration: r?.integration ?? p.integration,
            apiMode: r?.apiMode ?? p.apiMode ?? (['responses', 'chat-completions'].includes(p.capabilities?.apiMode) ? p.capabilities.apiMode : undefined),
            authOptional: isManagedLocalIntegration(r?.integration ?? p.integration) || (isLocal(r?.baseURL ?? p.baseURL ?? '') && !key),
            baseURL: r?.baseURL ?? p.baseURL ?? '',
            model: r?.model ?? p.model ?? '',
            models,
            hasKey: Boolean(key) || (!isManagedLocalIntegration(r?.integration ?? p.integration) && isLocal(r?.baseURL ?? '')),
            keyHint: mask(key),
            auth: p.type === 'anthropic' ? (r?.apiKey && r?.authToken ? 'both' : r?.authToken ? 'bearer' : 'key') : undefined,
            fromEnv: Boolean(key) && !own?.apiKey && !own?.authToken,
            maxTokens: own?.maxTokens,
            contextWindow: own?.contextWindow,
            promptCacheTtl: own?.promptCacheTtl,
            declaredContextWindow: own?.capabilities?.contextWindow,
            editRevision: own ? profileRevision(name, own) : undefined,
            builtin: !own,
            family: r?.family ?? modelFamily(p.baseURL ?? '', p.model ?? ''),
            vision: r?.vision ?? (isManagedLocalIntegration(r?.integration ?? p.integration) ? null : true),
            visionAuto: own?.vision === undefined && (!isManagedLocalIntegration(p.integration) || typeof own?.capabilities?.vision !== 'boolean'),
            capabilitySource: r?.capabilitySource,
            visionSource: r?.visionSource,
            contextSource: r?.contextSource,
            thinking: own?.thinking,
            effContext: r?.contextWindow ?? 128_000,
            effMaxTokens: r?.maxTokens,
            serviceTierInfo: r ? serviceTierInfo(r) : null,
            serviceTierCapabilities: own?.capabilities?.serviceTiers ?? null,
            priorityModels: own?.capabilities?.priorityModels ?? [],
        });
    }
    // 同一组（同地址 + 同 Key）的服务互相补全模型；后面的重复组标 dupOf，模型菜单里合并显示
    const firstOf = new Map();
    for (const p of profiles) {
        const sib = profiles.filter(q => q.group === p.group && q !== p).map(q => q.model).filter(Boolean);
        p.models = [...new Set([...p.models, ...sib])];
        if (firstOf.has(p.group))
            p.dupOf = firstOf.get(p.group);
        else
            firstOf.set(p.group, p.name);
    }
    let needs = true;
    try {
        needs = needsSetup(resolveProfile(cfg, activeProviderName(cfg)));
    }
    catch { }
    return {
        path: PATHS.config,
        provider: activeProviderName(cfg),
        profiles,
        presets: PRESETS.map(p => ({ label: p.label, name: p.name, group: p.group, type: p.profile.type, baseURL: p.profile.baseURL, integration: p.profile.integration, apiMode: p.profile.apiMode, modelHint: p.modelHint, models: p.models, note: p.note, keyUrl: p.keyUrl })),
        permissionMode: newLocalMode(cfg),
        confirmDangerous: cfg.confirmDangerous === true,
        confirmOutsideWrites: cfg.confirmOutsideWrites === true,
        confirmEgressAfterInjection: cfg.confirmEgressAfterInjection === true,
        maxAutoTurns: cfg.maxAutoTurns ?? null,
        flagFormats: cfg.flagFormats ?? '',
        flagVerify: cfg.flagVerify !== false,
        budgetTokens: cfg.budgetTokens,
        budgetUSD: cfg.budgetUSD,
        autoResumeBackground: cfg.autoResumeBackground !== false,
        verifyNudge: cfg.verifyNudge !== false,
        delegateMore: cfg.delegateMore !== false,
        errorRecovery: cfg.errorRecovery !== false,
        ctfPersona: cfg.ctfPersona !== false,
        crossVerify: cfg.crossVerify !== false,
        askAutoContinue: cfg.askAutoContinue !== false,
        maxParallelAgents: cfg.maxParallelAgents,
        contextProfile: cfg.contextProfile,
        sampling: cfg.sampling,
        temperature: cfg.temperature,
        topP: cfg.topP,
        localAccess: cfg.localAccess !== false,
        localDir: cfg.localDir,
        allow: cfg.allow ?? [],
        deny: cfg.deny ?? [],
        effort: cfg.effort,
        serviceTier: validateServiceTier(cfg.serviceTier),
        showThinking: cfg.showThinking ?? false,
        subagentModel: cfg.subagentModel,
        subagentEffort: cfg.subagentEffort ?? '',
        localSubagents: localSubagentPolicy(cfg),
        fallbackModel: cfg.fallbackModel,
        shell: cfg.shell,
        compactAt: cfg.compactAt,
        mcpServers: cfg.mcpServers ?? {},
        builtinMcp: BUILTIN_MCP.map(b => ({
            name: b.name, label: b.label, description: b.description, source: b.source,
            enabled: cfg.builtinMcp?.[b.name]?.enabled ?? b.defaultOn,
            ...(b.name === 'github-local' && { repo: cfg.builtinMcp?.[b.name]?.env?.JANUS_GITHUB_REPO ?? '' }),
            env: (b.env ?? []).map(e => ({ ...e, hasValue: Boolean(cfg.builtinMcp?.[b.name]?.env?.[e.key]) })),
        })),
        webSearch: { provider: cfg.webSearch?.provider ?? 'auto', hasKey: Boolean(cfg.webSearch?.apiKey), keyHint: mask(resolveSecret(cfg.webSearch?.apiKey)), zhipuAvailable: Boolean(zhipuKey(cfg)) },
        disabledSkills: cfg.disabledSkills ?? [],
        autoMemory: cfg.autoMemory !== false,
        snapshots: cfg.snapshots !== false,
        redactSecrets: cfg.redactSecrets !== false,
        mcpToolSearch: cfg.mcpToolSearch ?? 'auto',
        autoMode: { environment: cfg.autoMode?.environment ?? '', rules: cfg.autoMode?.rules ?? '', model: cfg.autoMode?.model },
        hooks: (cfg.hooks ?? {}),
        sshServers: sshList(cfg),
        needsSetup: needs,
    };
}
/** baseURL 规范化：去空白和尾斜杠；漏了协议就补 https://（别人配 solo 时少踩坑） */
function normBaseURL(raw) {
    let u = String(raw ?? '').trim().replace(/\/+$/, '');
    if (!u)
        return undefined;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u))
        u = (/^(localhost|127\.0\.0\.1|\[::1\]|[^/]+\.local)([:/]|$)/i.test(u) ? 'http://' : 'https://') + u;
    return u;
}
function profileForEdit(raw, p) {
    const own = raw.providers?.[p.name];
    return isManagedLocalIntegration(p) || isManagedLocalIntegration(own) ? allProfiles(raw)[p.name] : own;
}
function applyProfile(cur, p) {
    const next = { ...cur, type: p.type, baseURL: normBaseURL(p.baseURL), model: p.model.trim() || undefined };
    for (const field of ['integration', 'apiMode']) {
        if (p[field] === null) delete next[field];
        else if (p[field] !== undefined) next[field] = p[field];
    }
    if (next.integration != null && !isManagedLocalIntegration(next)) throw new Error('未知的模型服务集成类型。');
    if (next.apiMode != null && !['responses', 'chat-completions'].includes(next.apiMode)) throw new Error('API 模式无效。');
    if (p.priorityModels !== undefined) {
        if (!Array.isArray(p.priorityModels) || p.priorityModels.some(x => typeof x !== 'string' || !x.trim()))
            throw new Error('Fast 模型能力声明需为明确模型名数组');
        next.capabilities = { ...next.capabilities };
        const models = [...new Set(p.priorityModels.map(x => x.trim()))];
        if (models.length) {
            next.capabilities.serviceTiers = ['default', 'priority'];
            next.capabilities.priorityModels = models;
        } else {
            delete next.capabilities.serviceTiers;
            delete next.capabilities.priorityModels;
        }
    }
    if (Array.isArray(p.models) && p.models.length)
        next.models = [...new Set(p.models.map(m => String(m).trim()).filter(Boolean))].slice(0, 40);
    else
        delete next.models;
    if (p.maxTokens)
        next.maxTokens = p.maxTokens;
    else
        delete next.maxTokens;
    if (p.contextWindow)
        next.contextWindow = p.contextWindow;
    else
        delete next.contextWindow;
    if (p.vision === null)
        delete next.vision;
    else if (p.vision !== undefined)
        next.vision = p.vision;
    if (p.thinking === null)
        delete next.thinking;
    else if (p.thinking !== undefined)
        next.thinking = p.thinking;
    if (p.promptCacheTtl === null || p.promptCacheTtl === '')
        delete next.promptCacheTtl;
    else if (p.promptCacheTtl === '5m' || p.promptCacheTtl === '1h')
        next.promptCacheTtl = p.promptCacheTtl;
    const key = p.apiKey?.trim();
    if (key === '-') {
        delete next.apiKey;
        delete next.authToken;
    }
    else if (key) {
        delete next.apiKey;
        delete next.authToken;
        if (p.type === 'anthropic' && p.auth === 'bearer')
            next.authToken = key;
        else if (p.type === 'anthropic' && p.auth === 'both') {
            next.apiKey = key;
            next.authToken = key;
        }
        else
            next.apiKey = key;
    }
    else if (p.type === 'anthropic' && p.auth && cur &&
        !(p.auth === 'both' && cur.apiKey && cur.authToken)) {
        // 只改了认证方式：把已有的 key 挪过去
        const old = cur.apiKey || cur.authToken;
        delete next.apiKey;
        delete next.authToken;
        if (old) {
            if (p.auth !== 'bearer')
                next.apiKey = old;
            if (p.auth !== 'key')
                next.authToken = old;
        }
    }
    if (isManagedLocalIntegration(next)) {
        // Keep explicit empty overrides so builtin env credentials cannot be
        // reintroduced by allProfiles after the user clears/replaces a Key.
        if (key) {
            next.apiKey ??= '';
            next.authToken ??= '';
        }
        let newOrigin;
        try { newOrigin = localProviderEndpoints(next.baseURL).origin; }
        catch { throw new Error(`${localIntegrationLabel(next)} API 地址无效；未发送网络请求。`); }
        if (cur) {
            let oldOrigin = null;
            try { if (cur.baseURL) oldOrigin = new URL(cur.baseURL).origin; } catch { }
            if (oldOrigin !== newOrigin) {
                if ((cur.apiKey || cur.authToken || Object.keys(cur.headers ?? {}).length) && !p.apiKey?.trim())
                    throw new Error('服务地址已改变，请重新输入 Key（无 Key 服务填 - 清除）后检查或保存；未向新地址发送已保存凭据。');
                // Re-entering a Key never forwards unrelated saved headers.
                next.headers = {};
            }
        }
    }
    return next;
}
// Existing profiles are projections: the UI also shows inferred settings,
// environment fallbacks and neighbouring model names. Persist only user edits.
const editableProfileFields = new Set(['type','baseURL','model','integration','apiMode',
    'models','apiKey','auth','maxTokens','contextWindow','vision','thinking','promptCacheTtl','priorityModels']);
function editStoredProfile(name, original, p) {
    if (!original || p.editRevision !== profileRevision(name, original))
        throw new Error('这份模型配置已在其他地方更改或删除，未覆盖。请重新打开设置，核对后再保存。');
    if (!Array.isArray(p.editedFields) || p.editedFields.some(k => !editableProfileFields.has(k)))
        throw new Error('模型配置的修改字段无效，请重新打开设置。');
    const fields = new Set(p.editedFields);
    if (!fields.size) return original;
    for (const k of ['maxTokens','contextWindow']) {
        if (fields.has(k) && p[k] != null && (!Number.isSafeInteger(p[k]) || p[k] <= 0))
            throw new Error('上下文窗口和最大输出须为正整数，或留空恢复自动。');
    }
    const next = { ...original };
    const prepared = applyProfile(original, {
        ...p,
        integration: fields.has('integration') ? p.integration : original.integration,
        baseURL: fields.has('baseURL') ? p.baseURL : original.baseURL ?? p.baseURL,
        apiKey: fields.has('apiKey') ? p.apiKey : undefined,
        priorityModels: fields.has('priorityModels') ? p.priorityModels : undefined,
    });
    const take = k => {
        if (Object.hasOwn(prepared, k) && prepared[k] !== undefined) next[k] = prepared[k];
        else delete next[k];
    };
    for (const k of ['type','baseURL','model','integration','apiMode','contextWindow','maxTokens','vision','thinking','promptCacheTtl'])
        if (fields.has(k)) take(k);
    if (fields.has('auth') || fields.has('apiKey')) {
        take('apiKey'); take('authToken');
    }
    if (fields.has('priorityModels')) take('capabilities');
    if (fields.has('models')) {
        // Explicit discovery may add suggestions but must never truncate
        // an existing list or replace it with a transient partial response.
        const prior = Array.isArray(original.models) ? original.models : [];
        const additions = (prepared.models ?? []).filter(m => !prior.includes(m));
        if (additions.length) next.models = [...prior, ...additions];
    }
    return next;
}

// Model listing, testing and saving all resolve credentials. Check the final
// destination including inherited built-in defaults before any of those paths.
function protectProfileOrigin(raw, p, next) {
    const name = p.name?.trim() || '__test';
    const old = allProfiles(raw)[name];
    if (!old) return next;
    const effective = allProfiles({ providers: { [name]: next } })[name];
    const origin = profile => {
        const fallback = profile.type === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com';
        try { return new URL(profile.baseURL || fallback).origin; } catch { return null; }
    };
    const from = origin(old), to = origin(effective);
    if (from && from === to) return next;
    const explicit = (!p.editedFields || p.editedFields.includes('apiKey')) && p.apiKey?.trim();
    const credentials = v => v.apiKey || v.authToken || Object.keys(v.headers ?? {}).length;
    if (!explicit && (credentials(old) || credentials(effective)))
        throw new Error('服务地址已改变，请重新输入 Key（无 Key 服务填 - 清除）后检查或保存；未向新地址发送已保存凭据。');
    if (explicit) {
        // Empty overrides also suppress an inherited environment token when
        // switching a built-in name to a different service.
        next.apiKey ??= '';
        next.authToken ??= '';
        if (old.headers || effective.headers) next.headers = {};
    }
    return next;
}

export function saveConfigInput(input) {
    const raw = readJSON(PATHS.config, {});
    raw.providers ??= {};
    for (const p of input.profiles ?? []) {
        const name = p.name.trim();
        if (!name)
            throw new Error('服务名称不能为空');
        if (p.createOnly && (Object.hasOwn(raw.providers, name) || name in Object.prototype))
            throw new Error('该服务名称已存在或不可用，请换一个名称，或打开已有配置进行编辑。');
        if (p.editRevision !== undefined || p.editedFields !== undefined) {
            const original = raw.providers[name];
            const updated = protectProfileOrigin(raw, p, editStoredProfile(name, original, p));
            if (Object.keys(input).length === 1 && input.profiles.length === 1 &&
                JSON.stringify(original) === JSON.stringify(updated)) return false;
            raw.providers[name] = updated;
        } else {
            raw.providers[name] = protectProfileOrigin(raw, p, applyProfile(profileForEdit(raw, p), p));
        }
    }
    for (const n of input.removeProfiles ?? [])
        delete raw.providers[n];
    if (input.provider !== undefined)
        raw.provider = input.provider;
    if (input.permissionMode)
        raw.permissionMode = input.permissionMode;
    if (input.confirmDangerous !== undefined)
        raw.confirmDangerous = input.confirmDangerous;
    if (input.confirmOutsideWrites !== undefined)
        raw.confirmOutsideWrites = input.confirmOutsideWrites === true;
    if (input.confirmEgressAfterInjection !== undefined)
        raw.confirmEgressAfterInjection = input.confirmEgressAfterInjection;
    if (input.flagFormats !== undefined)
        raw.flagFormats = String(input.flagFormats || '').trim() || undefined;
    if (input.flagVerify !== undefined)
        raw.flagVerify = input.flagVerify;
    if (input.budgetTokens !== undefined)
        raw.budgetTokens = Number(input.budgetTokens) > 0 ? Number(input.budgetTokens) : undefined;
    if (input.budgetUSD !== undefined)
        raw.budgetUSD = Number(input.budgetUSD) > 0 ? Number(input.budgetUSD) : undefined;
    // crossVerify：设置页的「交叉模型核验」开关之前没进白名单、一直存不住（0.34 修）；maxParallelAgents：运行档位要用（1~8，空 = 默认）
    for (const k of ['autoResumeBackground', 'verifyNudge', 'delegateMore', 'errorRecovery', 'ctfPersona', 'crossVerify', 'askAutoContinue'])
        if (input[k] !== undefined)
            raw[k] = input[k];
    if (input.maxParallelAgents !== undefined) {
        if (input.maxParallelAgents === 'unlimited' || input.maxParallelAgents === 0 || input.maxParallelAgents === '0')
            raw.maxParallelAgents = 'unlimited';
        else
            raw.maxParallelAgents = Number(input.maxParallelAgents) > 0 ? Math.min(32, Math.floor(Number(input.maxParallelAgents))) : undefined;
    }
    if (input.maxAutoTurns !== undefined) {
        if (input.maxAutoTurns === 'unlimited' || input.maxAutoTurns === 0 || input.maxAutoTurns === '0')
            raw.maxAutoTurns = 'unlimited';
        else
            raw.maxAutoTurns = Number(input.maxAutoTurns) > 0 ? Math.floor(Number(input.maxAutoTurns)) : undefined;
    }
    // 主模型在本机时 'fast' 档子 Agent 跑在哪：默认（不写）= 也用本机；'configured' = 按「子 Agent 模型」设置
    if (input.localSubagents !== undefined) {
        if (input.localSubagents === 'configured')
            raw.localSubagents = 'configured';
        else
            delete raw.localSubagents;
    }
    if ('contextProfile' in input) {
        if (input.contextProfile)
            raw.contextProfile = input.contextProfile;
        else
            delete raw.contextProfile;
    }
    if ('sampling' in input) {
        if (input.sampling)
            raw.sampling = input.sampling;
        else
            delete raw.sampling;
    }
    if (input.temperature !== undefined)
        raw.temperature = Number.isFinite(Number(input.temperature)) && String(input.temperature).trim() !== '' ? Number(input.temperature) : undefined;
    if (input.topP !== undefined)
        raw.topP = Number.isFinite(Number(input.topP)) && String(input.topP).trim() !== '' ? Number(input.topP) : undefined;
    if (input.localAccess !== undefined)
        raw.localAccess = input.localAccess;
    if (input.allow)
        raw.allow = input.allow.map(s => s.trim()).filter(Boolean);
    if (input.deny)
        raw.deny = input.deny.map(s => s.trim()).filter(Boolean);
    if (input.showThinking !== undefined)
        raw.showThinking = input.showThinking;
    if (input.mcpServers)
        raw.mcpServers = input.mcpServers;
    if (input.hooks !== undefined) {
        if (!input.hooks || !Object.keys(input.hooks).length)
            delete raw.hooks;
        else
            raw.hooks = validateHooks(input.hooks);
    }
    const opt = (k, v) => {
        if (v === undefined)
            return;
        if (v === null || v === '')
            delete raw[k];
        else
            raw[k] = v;
    };
    if (input.builtinMcp) {
        raw.builtinMcp ??= {};
        for (const [name, v] of Object.entries(input.builtinMcp)) {
            const cur = raw.builtinMcp[name] ?? {};
            const env = { ...cur.env };
            for (const [k, val] of Object.entries(v.env ?? {})) {
                if (val === '-')
                    delete env[k];
                else if (val)
                    env[k] = val;
            }
            raw.builtinMcp[name] = { ...cur, ...(v.enabled !== undefined ? { enabled: v.enabled } : {}), ...(Object.keys(env).length ? { env } : { env: undefined }) };
        }
    }
    if (input.webSearch) {
        const cur = raw.webSearch ?? {};
        const next = { ...cur };
        if (input.webSearch.provider)
            next.provider = input.webSearch.provider;
        const k = input.webSearch.apiKey?.trim();
        if (k === '-')
            delete next.apiKey;
        else if (k)
            next.apiKey = k;
        raw.webSearch = next;
    }
    if (input.disabledSkills)
        raw.disabledSkills = [...new Set(input.disabledSkills)];
    if (input.autoMemory !== undefined) {
        if (input.autoMemory)
            delete raw.autoMemory;
        else
            raw.autoMemory = false;
    }
    if (input.snapshots !== undefined) {
        if (input.snapshots)
            delete raw.snapshots;
        else
            raw.snapshots = false;
    }
    if (input.redactSecrets !== undefined) {
        if (input.redactSecrets)
            delete raw.redactSecrets;
        else
            raw.redactSecrets = false;
    }
    if (input.autoMode) {
        const next = { ...raw.autoMode };
        for (const k of ['environment', 'rules', 'model']) {
            const v = input.autoMode[k];
            if (v === undefined)
                continue;
            if (v === null || !String(v).trim())
                delete next[k];
            else
                next[k] = String(v).trim();
        }
        if (Object.keys(next).length)
            raw.autoMode = next;
        else
            delete raw.autoMode;
    }
    if (input.mcpToolSearch !== undefined) {
        if (input.mcpToolSearch === 'auto')
            delete raw.mcpToolSearch;
        else
            raw.mcpToolSearch = input.mcpToolSearch;
    }
    opt('effort', input.effort);
    if (input.serviceTier !== undefined) {
        const tier = validateServiceTier(input.serviceTier);
        if (tier === 'priority' && !serviceTierInfo(resolveProfile(raw, activeProviderName(raw))).fastSupported)
            throw new Error('当前模型/服务没有已声明的 Fast 能力，不能将 Fast 设为默认');
        raw.serviceTier = tier;
    }
    opt('subagentModel', input.subagentModel);
    if (input.subagentEffort !== undefined)
        raw.subagentEffort = ['low', 'medium', 'high', 'xhigh', 'max', 'off'].includes(input.subagentEffort) ? input.subagentEffort : undefined;
    opt('fallbackModel', input.fallbackModel);
    opt('shell', input.shell);
    opt('compactAt', input.compactAt);
    opt('localDir', input.localDir);
    writeJSON(PATHS.config, raw);
}
/** 检查 hooks 的结构，写错时给出能看懂的提示 */
function validateHooks(h) {
    for (const [ev, groups] of Object.entries(h)) {
        if (!HOOK_EVENTS.includes(ev))
            throw new Error(`不支持的 hook 事件「${ev}」，可用：${HOOK_EVENTS.join('、')}`);
        if (!Array.isArray(groups))
            throw new Error(`hooks.${ev} 应该是数组`);
        for (const g of groups) {
            if (!g || !Array.isArray(g.hooks))
                throw new Error(`hooks.${ev} 的每一项都需要 "hooks": [{ "command": "…" }]`);
            if (g.matcher !== undefined && typeof g.matcher !== 'string')
                throw new Error(`hooks.${ev} 的 matcher 应该是字符串`);
            for (const c of g.hooks)
                if (!c || typeof c.command !== 'string' || !c.command.trim())
                    throw new Error(`hooks.${ev} 里有一项缺少 command`);
        }
    }
    return h;
}
/** 用一句话测试连接 */
export async function testProfile(p) {
    try { return await testProviderModel(resolveInput(p)); }
    catch (e) { return { ok: false, ms: 0, error: e?.message ?? String(e) }; }
}
// ───────────────────────── 用模型生成 Agent / 工作流 ─────────────────────────
async function askModel(system, user) {
    const cfg = loadConfig();
    const name = activeProviderName(cfg);
    const r = resolveProfile(cfg, name);
    if (needsSetup(r))
        throw new Error('还没有配置模型服务：设置 → 模型服务');
    const ask = async (p) => {
        const prov = createProvider({ ...p, maxTokens: p.type === 'anthropic' ? 16000 : p.maxTokens, webSearch: false });
        const res = await prov.call({ oneShot: true, system, messages: [{ role: 'user', content: [{ type: 'text', text: user }] }], tools: [], signal: AbortSignal.timeout(180_000), noServerTools: true }, { onText() { }, onThinking() { }, onRetry() { } });
        return res.content.filter(b => b.type === 'text').map(b => b.text).join('');
    };
    try {
        return await ask(r);
    }
    catch (e) {
        const fb = askFallback(cfg, name, r, e);
        if (!fb)
            throw e;
        return await ask(fb);
    }
}
/**
 * 0.86：辅助功能（效率体检的改进建议、生成 Skill / 子 Agent 等）也认「备用模型」：主服务暂时不可用，
 * 或余额 / 额度用完而备用在另一家时，换备用服务再问一次（用户日志里这几个按钮因 429 额度用完失败过）。
 * 规则和会话里一样：本机 Strata 不自动换；余额 / 额度用完时同一家的备用不用。
 */
export function askFallback(cfg, name, r, e) {
    const spec = cfg.fallbackModel?.trim();
    if (!spec || isManagedLocalIntegration(r))
        return undefined;
    const accountOut = e?.category === 'balance' || e?.category === 'quota';
    if (!accountOut && !isServiceUnavailable(e))
        return undefined;
    const sp = parseModelSpec(cfg, name, spec);
    if (accountOut && sp.name === name)
        return undefined;
    let fr;
    try {
        fr = resolveProfile(cfg, sp.name, sp.model);
    }
    catch {
        return undefined;
    }
    if (needsSetup(fr) || (sp.name === name && fr.model === r.model))
        return undefined;
    return fr;
}
/** 0.99.10：改用 src/json-reply.js 的稳妥解析（去思考段、试所有候选、修尾逗号 / 注释 / 中文引号） */
function parseJsonReply(text) {
    try {
        return extractJson(text, 'object');
    }
    catch {
        throw new Error('模型返回的内容不是有效的 JSON，再试一次或换个描述');
    }
}
const TOOL_NAMES = ['Read', 'Glob', 'Grep', 'WebFetch', 'Edit', 'Write', 'Bash', 'Browser'];
/** 0.28：把这次会话的做法固化成一个可复用的 Skill（安全版的“按需生成插件”）。
 *  用整段对话当输入，让模型总结成 SKILL.md（泛化到这类任务，不写死本次的目标/路径/一次性值）。 */
export async function generateSkillFromWork(wantName, transcript) {
    if (!transcript?.trim())
        throw new Error('这条会话还没有内容可以总结');
    const text = await askModel(`You turn a finished solo session into a reusable Skill — a SKILL.md that teaches how to do this kind of task well next time. The agent reads a skill when a matching task comes up: the method, the order of steps, the tools/commands that actually worked, the pitfalls, and how to verify.
Generalize from this one session to the task TYPE. Do not hardcode the specific target, file paths, hostnames, or one-off values from this run; describe the approach so it applies to similar tasks.
Return ONLY a JSON object: {"name":"kebab-case-english-id","description":"one sentence (used to decide when to load the skill): what kind of task it is for","body":"the SKILL.md body in Markdown, no frontmatter, written in Chinese, with sections: ## 适用场景\\n## 步骤\\n## 用到的工具 / 命令\\n## 注意事项\\n## 如何验证"}.`, `Turn this solo session into a reusable skill${wantName ? ` (suggested name: ${wantName})` : ''}:\n\n${transcript.slice(0, 24000)}`);
    const j = parseJsonReply(text);
    const slug = String(wantName || j.name || '').trim().toLowerCase().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!slug || !j.body)
        throw new Error('生成失败：没拿到技能内容，再试一次');
    return { slug, description: String(j.description ?? '').replace(/\n/g, ' ').trim(), body: String(j.body) };
}
/** 2.6.67：侧信道 AI 精修某道题目的 Writeup（不干扰正在进行的对话；失败自动切换备用模型） */
export async function polishChallengeWriteup(system, user) {
    if (!String(user || '').trim())
        throw new Error('没有可供精修的题目素材');
    const raw = await askModel(system, user);
    let md = String(raw || '').replace(/\r\n?/g, '\n').trim();
    // 去掉模型偶尔包裹在最外层的 ```markdown ... ``` 围栏
    const fenced = md.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i);
    if (fenced)
        md = fenced[1].trim();
    if (!md)
        throw new Error('AI 精修未返回正文，请稍后重试');
    return md;
}
/** 内部实现说明 */
export async function harnessAdvice(findings, trace, cwd) {
    if (!findings?.length)
        throw new Error('没有发现可改进的地方');
    const text = await askModel(`You improve the working instructions (SOLO.md) of solo, a coding agent, from a diagnosis of one of its sessions — evolving the agent's harness from its execution trace.
Given the diagnosed problems (redundant calls, repeated failures, slow steps) and a compact list of the session's tool calls, write 1-4 short, concrete rules that would help future sessions in this project avoid the same waste. Rules must be general to this project and environment (where the code lives, which directories are too large to scan, how to run things), not about this one task. Only state what the trace supports; when a cause is uncertain, phrase the rule as a check ("先确认…"). Write each rule in Chinese, imperative, one sentence.
Return ONLY JSON: {"rules": ["...", "..."]}.`, `Working directory: ${cwd || '(unknown)'}\n\nDiagnosed problems:\n${findings.map(f => `- ${f.title}${f.detail ? `（${f.detail}）` : ''}：${f.tip}`).join('\n')}\n\nTool calls (tool | target | status | ms):\n${(trace ?? []).slice(-80).join('\n')}`);
    const j = parseJsonReply(text);
    const rules = (Array.isArray(j.rules) ? j.rules : []).map(r => String(r).trim()).filter(Boolean).slice(0, 4);
    if (!rules.length)
        throw new Error('没生成出可用的建议，再试一次');
    return rules;
}
/** 写入一个 Skill（带正文）；同名已存在就报错 */
export function writeSkill(slug, description, body) {
    const safe = String(slug).trim().replace(/[^\w-]/g, '-');
    if (!safe)
        throw new Error('名称只能用字母、数字、- 和 _');
    const dir = path.join(PATHS.home, 'skills', safe);
    if (fs.existsSync(dir))
        throw new Error(`同名 Skill「${safe}」已存在`);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    fs.writeFileSync(file, `---\nname: ${safe}\ndescription: ${description || '什么时候用这个 Skill'}\n---\n\n${String(body).trim()}\n`);
    return file;
}
export async function generateAgent(description) {
    if (!description.trim())
        throw new Error('先描述一下想要什么样的 Agent');
    const text = await askModel(`You design sub-agents for solo, a coding agent. A sub-agent gets a task from the main agent, works with its own tools, and returns a report.
Return ONLY a JSON object: {"name": "kebab-case-english-id", "label": "short Chinese display name (2-5 chars)", "description": "one English sentence: what it does and when the main agent should use it", "tools": [subset of ${JSON.stringify(TOOL_NAMES)} — the minimum it needs; read-only agents must not get Edit/Write], "prompt": "its system prompt in English: role, step-by-step method, constraints, and the exact format of its final report (tell it to write the report in the language of the task)"}.`, `Create a sub-agent for: ${description.trim()}`);
    const j = parseJsonReply(text);
    const name = String(j.name ?? '').trim().toLowerCase().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!name || !j.prompt)
        throw new Error('生成失败：缺少名称或说明，再试一次');
    return {
        name, label: j.label ? String(j.label) : undefined, description: String(j.description ?? ''),
        tools: Array.isArray(j.tools) ? j.tools.map(String).filter((t) => TOOL_NAMES.includes(t)) : undefined,
        prompt: String(j.prompt),
    };
}
/** AI 优化流程（0.26）：把运行记录当执行反馈改进流程（同时优化步骤结构和提示词），
 *  遵循结构化 Agent 工作流模式，结果先过静态检查，不合格则反馈模型重写一次。 */
export async function optimizeWorkflow(wf, runs, agents) {
    const system = `You improve workflows for solo, a coding agent. A workflow is a graph of steps run in one conversation (later steps see earlier results).
Step kinds:
- {"id":"...","kind":"agent","title":"...","prompt":"what to do","agent":"<optional sub-agent>"}
- {"id":"...","kind":"parallel","title":"...","branches":[{"title":"...","prompt":"...","agent":"<sub-agent>"}, ...at least 2],"prompt":"<optional: how to combine>"}
- {"id":"...","kind":"command","title":"...","command":"shell command","onFail":"stop"|"fix"|"continue","maxFix":3}
- {"id":"...","kind":"approval","title":"...","message":"what the user should check"}
- {"id":"...","kind":"review","title":"...","prompt":"what to review","agent":"reviewer","maxRounds":3,"onFail":"stop"|"continue"}
- {"id":"...","kind":"route","title":"...","prompt":"what to look at when deciding","routes":[{"label":"short name","when":"when to pick it","to":"<step id> | end | next"}, ...at least 2; the last route is the fallback]}
Any step may have "next": "<step id>" | "end" to jump instead of going on to the following step.
Available sub-agents: ${agents.map(a => `${a.name} (${a.label ?? a.name}): ${a.description}`).join('; ')}.

Use the run history as execution feedback, and follow proven agent workflow patterns: prompt chaining with gates, routing when inputs differ in kind, parallel sub-agents for independent research or reviews, evaluator-optimizer loops (a review step, or a route that loops back) when there are clear pass criteria, approval gates before risky or large changes.
Rules:
- Make the smallest set of changes that the run history or a clear design problem justifies; keep what works. Simpler is better: don't add steps just to look thorough.
- A step that often fails or loops many times: make its prompt more specific (what to check, how to verify), give a sharper pass criterion, or add an approval to ask the user.
- A route that fell back ("兜底" in notes) or made odd choices: rewrite its labels / "when" so the options are clear and mutually exclusive.
- Keep the ids of unchanged steps; new steps get new short ids. Every path must reach the end; no unreachable steps. There is no step limit, so loops are fine as long as they have an exit route.
- Keep {{input}} references valid. Write titles, prompts, messages and route labels in Chinese.
Return ONLY JSON: {"workflow": {"name":"...","description":"...","icon":"...","inputs":[...],"steps":[...]}, "changes": ["改了什么，依据是什么（引用运行记录或设计问题）", ...]}.
If nothing needs to change, return the workflow unchanged and say so in changes.`;
    const { scope: _s, path: _p, overrides: _o, ...current } = wf;
    const history = runs.slice(-12);
    const user = `当前工作流：
${JSON.stringify(current, null, 1)}

最近 ${history.length} 次运行记录（旧 → 新；path 是走过的连线，[ ] 里是分支选的路线；visits 是经过次数）：
${history.length ? JSON.stringify(history) : '（还没有运行记录，只按设计问题优化）'}`;
    let text = await askModel(system, user);
    for (let attempt = 0;; attempt++) {
        let problems = [];
        try {
            const j = parseJsonReply(text);
            const raw = j.workflow ?? j;
            const out = normalizeWorkflow({ ...raw, id: wf.id, name: raw.name || wf.name, inputs: raw.inputs ?? wf.inputs });
            problems = checkGraph(out);
            if (!problems.length)
                return { workflow: { ...out, scope: wf.scope }, changes: (Array.isArray(j.changes) ? j.changes : []).map(String).slice(0, 12), runs: runs.length };
        }
        catch (e) {
            problems = [String(e?.message ?? e)];
        }
        if (attempt >= 1)
            throw new Error(`AI 给出的流程没通过检查：${problems.join('；')}`);
        text = await askModel(system, `${user}

你上一次给出的结果没通过检查：
- ${problems.join('\n- ')}
你上一次的回复：
${text.slice(0, 8000)}

请修正这些问题，重新给出完整的 JSON。`);
    }
}
export async function generateWorkflow(description, agents) {
    if (!description.trim())
        throw new Error('先描述一下这个流程要做什么');
    const text = await askModel(`You design workflows for solo, a coding agent. A workflow is a sequence of steps that run one after another in the same conversation (later steps see earlier results).
Step kinds:
- {"kind":"agent","title":"...","prompt":"what to do","agent":"<optional sub-agent name; omit to let the main agent do it>"}
- {"kind":"parallel","title":"...","branches":[{"title":"...","prompt":"...","agent":"<sub-agent>"}, ...at least 2],"prompt":"<optional: how to combine the results>"}
- {"kind":"command","title":"...","command":"shell command","onFail":"stop"|"fix"|"continue","maxFix":3}   (fix = let the AI fix the problem and re-run)
- {"kind":"approval","title":"...","message":"what the user should check"}
- {"kind":"route","title":"...","prompt":"what to look at when deciding","routes":[{"label":"short Chinese name","when":"when to pick it","to":"<step id> | \"end\" | \"next\""}, ...at least 2; the last route is the fallback]}
Any step may also have "next": "<step id>" | "end" to jump instead of going on to the following step (merge branches into a shared step, or loop back to redo). When you use route or next, give every step a short unique "id" (letters/digits).
Use a route step only when the path really depends on what the agent finds (bug vs feature, reproducible or not, tests pass or not); otherwise keep the steps linear.
Available sub-agents: ${agents.map(a => `${a.name} (${a.label ?? a.name}): ${a.description}`).join('; ')}.
Inputs are values the user fills in when starting the workflow; reference them in prompts as {{name}} (or {{name|default}}).
Return ONLY a JSON object: {"name": "short Chinese name", "description": "one Chinese sentence", "inputs": [{"name":"...","label":"...","placeholder":"...","multiline":true|false,"required":true|false}], "steps": [...]}.
Write titles, prompts and messages in Chinese. Keep it practical: 3-7 steps, add an approval step before risky or large changes, use parallel steps for independent research or reviews. Don't invent project-specific commands unless the description gives them.`, description.trim());
    const j = parseJsonReply(text);
    return normalizeWorkflow({ ...j, id: `wf-${Date.now().toString(36)}` });
}
// ───────────────────────── 用量 ─────────────────────────
export function usageStats(days = 30) {
    const since = Date.now() - days * 86_400_000;
    const byDay = new Map();
    let files = [];
    try {
        files = fs.readdirSync(PATHS.sessions).filter(f => f.endsWith('.json'));
    }
    catch { }
    for (const f of files) {
        try {
            const st = fs.statSync(path.join(PATHS.sessions, f));
            if (st.mtimeMs < since)
                continue;
            const s = JSON.parse(fs.readFileSync(path.join(PATHS.sessions, f), 'utf8'));
            const day = new Date(s.updated).toLocaleDateString('en-CA');
            const d = byDay.get(day) ?? { day, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, sessions: 0 };
            d.input += s.usage.input;
            d.output += s.usage.output;
            d.cacheRead += s.usage.cacheRead;
            d.cacheWrite += s.usage.cacheWrite;
            const cost = estimateCost(s.model, s.usage);
            d.cost += cost ?? 0;
            if (cost == null && s.usage.input + s.usage.output + s.usage.cacheRead + s.usage.cacheWrite > 0)
                d.costUnknown = (d.costUnknown ?? 0) + 1;
            d.sessions++;
            byDay.set(day, d);
        }
        catch { }
    }
    return [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day));
}
// ───────────────────────── 诊断 ─────────────────────────
export async function diagnostics(versions) {
    const cfg = loadConfig();
    const out = [
        { name: 'JANUS', ok: true, detail: `v${versions.app} · Electron ${versions.electron ?? '-'} · Node ${versions.node}` },
        { name: '配置文件', ok: true, detail: fs.existsSync(PATHS.config) ? PATHS.config : `${PATHS.config}（还没创建）` },
    ];
    let base = '';
    try {
        const r = resolveProfile(cfg, activeProviderName(cfg));
        base = r.baseURL;
        out.push({ name: '模型服务', ok: !needsSetup(r), detail: `${r.name} · ${r.model} · ${r.baseURL}${needsSetup(r) ? '（缺少 API Key）' : ''} · 上下文 ${r.contextWindow >= 1_000_000 ? `${r.contextWindow / 1_000_000}M` : `${Math.round(r.contextWindow / 1000)}K`} · ${r.vision ? '能看图' : '不看图'}（工具调用能力在 模型服务 → 自检 里测试）` });
    }
    catch (e) {
        out.push({ name: '模型服务', ok: false, detail: e.message });
    }
    const git = await gitAvailable();
    out.push({ name: 'Git', ok: Boolean(git), detail: git ?? '未安装（撤销仍可用，但看不到 Git 变更、不能建工作树）' });
    out.push({ name: 'ripgrep', ok: localHasRg(), detail: localHasRg() ? '已安装' : '未安装，使用内置搜索（大项目会慢一些）' });
    const sh = detectShell(cfg.shell);
    out.push({ name: 'Shell', ok: true, detail: `${sh.desc} · ${sh.path}${sh.kind === 'powershell' ? '（安装 Git for Windows 后会改用 Git Bash）' : ''}` });
    const skillsAll = loadSkills(null, cfg.disabledSkills);
    out.push({ name: 'Skills', ok: true, detail: `${skillsAll.length} 个可用（内置 ${skillsAll.filter(x => x.source === 'builtin').length} 个）` });
    const mcpOn = BUILTIN_MCP.filter(b => cfg.builtinMcp?.[b.name]?.enabled ?? b.defaultOn).map(b => b.label);
    out.push({ name: 'MCP', ok: true, detail: `内置：${mcpOn.join('、') || '无'}；添加的：${Object.keys(cfg.mcpServers ?? {}).join('、') || '无'}` });
    const ws = await testWebSearch('solo agent');
    out.push({ name: '联网搜索', ok: ws.ok, detail: ws.ok ? `${ws.engine} 可用（${ws.ms}ms）` : ws.error ?? '不可用' });
    const servers = Object.keys(cfg.sshServers ?? {});
    out.push({ name: 'SSH', ok: true, detail: servers.length ? `已配置 ${servers.length} 台服务器：${servers.join('、')}（在 设置 → 连接 里测试）` : '没有配置服务器（设置 → 连接）' });
    try {
        const ftools = resolveForensicsTools();
        const byDomain = d => {
            const arr = ftools.filter(t => t.domain === d);
            return { ready: arr.filter(t => t.found).length, total: arr.length };
        };
        const coding = byDomain('coding');
        const sec = byDomain('security');
        const dfir = byDomain('forensics');
        const daily = byDomain('daily');
        const ready = ftools.filter(t => t.found);
        const coreMiss = ftools.filter(t => t.tier === 'core' && !t.found);
        out.push({
            name: 'Work / Chat 工具箱',
            ok: coreMiss.length === 0,
            detail: coreMiss.length === 0
                ? `${ready.length}/${ftools.length} 项工具就绪（编程 ${coding.ready}/${coding.total} · 攻防 ${sec.ready}/${sec.total} · 取证 ${dfir.ready}/${dfir.total} · Chat 日常 ${daily.ready}/${daily.total}）`
                : `${ready.length}/${ftools.length} 项就绪（编程 ${coding.ready}/${coding.total} · 攻防 ${sec.ready}/${sec.total} · 取证 ${dfir.ready}/${dfir.total} · 日常 ${daily.ready}/${daily.total}）；缺推荐工具：${coreMiss.map(t => t.label).join('、')}（设置内均附官网下载）`,
        });
    }
    catch { }
    if (base) {
        const t0 = Date.now();
        try {
            const res = await fetch(base, { method: 'GET', signal: AbortSignal.timeout(8000) });
            out.push({ name: '网络', ok: true, detail: `能连上 ${new URL(base).host}（HTTP ${res.status}，${Date.now() - t0}ms）` });
        }
        catch (e) {
            out.push({ name: '网络', ok: false, detail: `连不上 ${base}：${e?.cause?.code ?? e?.message}。需要代理的话在 设置 → 通用 → 网络代理 里配置` });
        }
    }
    return out;
}
// ───────────────────────── 自定义 agent / Skills / 命令 / 记忆 ─────────────────────────
export function listAgents(loc) {
    return mergeAgents(loadAgents(localDir(loc))).map(a => ({
        name: a.name, description: a.description, tools: a.tools, model: a.model, prompt: a.prompt, path: a.path,
        label: a.label, color: a.color, builtin: a.builtin, overrides: a.overrides,
    }));
}
export function saveAgent(a) {
    const name = a.name.trim().replace(/[^\w-]/g, '-');
    if (!name)
        throw new Error('名称只能用字母、数字、- 和 _');
    if (!a.prompt.trim())
        throw new Error('请填写这个 agent 的工作说明');
    const dir = path.join(PATHS.home, 'agents');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}.md`);
    const fm = ['---', `name: ${name}`, `description: ${a.description.replace(/\n/g, ' ')}`];
    if (a.label?.trim())
        fm.push(`label: ${a.label.trim().replace(/\n/g, ' ')}`);
    if (a.color)
        fm.push(`color: ${a.color}`);
    if (a.tools?.length)
        fm.push(`tools: ${a.tools.join(', ')}`);
    if (a.model)
        fm.push(`model: ${a.model}`);
    fm.push('---', '', a.prompt.trim(), '');
    fs.writeFileSync(file, fm.join('\n'));
    return file;
}
export function removeAgent(file, cwd) {
    const roots = [path.join(PATHS.home, 'agents'), ...(cwd ? [path.join(cwd, '.solo', 'agents')] : [])];
    if (!roots.some(r => path.resolve(file).startsWith(path.resolve(r) + path.sep)))
        throw new Error('只能删除 agents 目录里的文件');
    fs.rmSync(file, { force: true });
}
export function listSkills(loc) {
    const off = loadConfig().disabledSkills ?? [];
    return loadSkills(localDir(loc)).map(s => ({ name: s.name, description: s.description, path: s.path, label: s.label, source: s.source, enabled: !(s.source === 'builtin' && off.includes(s.name)) }));
}
/** “/名字 要求” 或 “$名字 要求”：点名使用某个 Skill */
export function skillInvocation(loc, text) {
    return expandSkillInvocation(text, loadSkills(localDir(loc), loadConfig().disabledSkills));
}
/** 把界面上的表单（可能没填 Key，用已保存的）解析成可以调用的配置 */
export function resolveInput(p) {
    const raw = readJSON(PATHS.config, {});
    const current = profileForEdit(raw, p);
    const prepared = protectProfileOrigin(raw, p, applyProfile(current, p));
    const cfg = { ...raw, providers: { ...raw.providers, [p.name || '__test']: prepared } };
    return resolveProfile(cfg, p.name || '__test', p.model || undefined);
}
export async function modelsFor(p) {
    const raw = readJSON(PATHS.config, {});
    const prof = protectProfileOrigin(raw, p, applyProfile(profileForEdit(raw, p), { ...p, model: p.model || 'x' }));
    const all = allProfiles({ ...raw, providers: { ...raw.providers, [p.name || '__test']: prof } })[p.name || '__test'];
    if (isManagedLocalIntegration(all)) {
        const report = await localReadinessProfile(p);
        return { models: report.models.map(model => model.id), source: report.checks.find(c => c.name === 'models')?.status === 'ok' ? 'api' : 'unavailable', ...(report.ok ? {} : { error: report.message }) };
    }
    return listModels({
        type: p.type, baseURL: (p.baseURL || (p.type === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1')).replace(/\/+$/, ''),
        apiKey: resolveSecret(all.apiKey), authToken: resolveSecret(all.authToken), headers: all.headers ?? {},
    });
}
export async function probeProfile(p) {
    const r = resolveInput(p);
    if (needsSetup(r))
        throw new Error('先填写 API Key');
    return testProviderModel(r, { check: 'capabilities' });
}
export async function localReadinessProfile(p, options = {}) {
    const r = resolveInput({ ...p, model: p?.model || '__local_metadata_only__' });
    if (!isManagedLocalIntegration(r)) throw new Error('本地状态检查仅用于明确选择的 Strata / Basalt 配置。');
    return inspectLocalProvider({ ...r, model: p.model?.trim() || '' }, options);
}
const localChecks = createLocalCheckRegistry(localReadinessProfile);
export const checkLocalProfile = (owner, requestId, input) => localChecks.check(owner, requestId, input);
export const cancelLocalProfileCheck = (owner, requestId) => localChecks.cancel(owner, requestId);
export const cancelLocalProfileChecks = owner => localChecks.clear(owner);

// ---- Strata 本地引擎启动器：在 Solo 内直接拉起/停止本地模型 ----
// 可选用户覆盖：~/.solo/config.json 的 { "strata": { "home": "...", "model": "iq3_s", ... } }
function strataConfig() { try { return loadConfig()?.strata ?? {}; } catch { return {}; } }
function strataDetectOpts() { const c = strataConfig(); return c.home ? { override: c.home } : undefined; }
// 把 inspectLocalProvider 的报告映射成启动器需要的健康信号
async function strataHealth({ port }) {
    try {
        const report = await inspectLocalProvider({ type: 'openai', integration: 'strata', baseURL: `http://127.0.0.1:${port}/v1`, model: '' }, { timeoutMs: 6000 });
        const reachable = Array.isArray(report.checks) && report.checks.some(c => !['unreachable', 'timeout', 'cancelled', 'invalid'].includes(c.status));
        return { status: report.status, loaded: report.health?.loaded ?? null, reachable };
    } catch { return { status: 'unreachable', loaded: null, reachable: false }; }
}
const strataLauncher = new StrataLauncher({ detect: detectStrata, health: strataHealth, stateFile: path.join(PATHS.home, 'strata-launch.json') });
export function strataDetect() { return strataLauncher.detect(strataDetectOpts()); }
export function strataStatus() { return strataLauncher.status({ detect: strataDetectOpts() }); }
export function startStrata(options, onProgress) {
    const c = strataConfig();
    const merged = { model: c.model, context: c.context, vision: c.vision, port: c.port, ...(options || {}), detect: strataDetectOpts() };
    return strataLauncher.start(merged, onProgress);
}
export function stopStrata(onProgress) { return strataLauncher.stop({ detect: strataDetectOpts() }, onProgress); }
export const strataSnapshot = () => strataLauncher.snapshot();

// ---- 2.9.0 Basalt 本地引擎启动器：自动发现 Basalt Launcher 配置并在 JANUS 内直启/复用/停止 ----
// 可选用户覆盖：~/.solo/config.json 的 { "basalt": { "home": "...", "config": "...", "port": 1235, "model": "..." } }
function basaltConfig() { try { return loadConfig()?.basalt ?? {}; } catch { return {}; } }
function basaltDetectOpts() {
    const c = basaltConfig();
    const out = {};
    if (c.home) out.override = c.home;
    if (c.config) out.configFile = c.config;
    return Object.keys(out).length ? out : undefined;
}
async function basaltHealth({ port }) {
    try {
        const report = await inspectLocalProvider({ type: 'openai', integration: 'basalt', baseURL: `http://127.0.0.1:${port}/v1`, model: '' }, { timeoutMs: 4500 });
        const reachable = Array.isArray(report.checks) && report.checks.some(c => !['unreachable', 'timeout', 'cancelled', 'invalid'].includes(c.status));
        return {
            status: report.status,
            serviceConfirmed: Boolean(report.serviceConfirmed),
            loaded: report.health?.loaded ?? null,
            loading: report.health?.loading ?? null,
            percent: report.health?.percent ?? null,
            model: report.health?.model ?? null,
            contextWindow: report.health?.contextWindow ?? null,
            vision: report.health?.vision ?? null,
            reachable,
        };
    }
    catch {
        return { status: 'unreachable', serviceConfirmed: false, loaded: null, loading: null, percent: null, model: null, reachable: false };
    }
}
const basaltLauncher = new BasaltLauncher({ detect: detectBasalt, health: basaltHealth, stateFile: path.join(PATHS.home, 'basalt-launch.json') });
export function basaltDetect() { return basaltLauncher.detect(basaltDetectOpts()); }
export function basaltStatus(options = {}) { return basaltLauncher.status({ port: options?.port ?? basaltConfig().port, detect: basaltDetectOpts() }); }
export function startBasalt(options, onProgress) {
    const c = basaltConfig();
    const merged = { model: c.model, port: c.port, configFile: c.config, ...(options || {}), detect: basaltDetectOpts() };
    return basaltLauncher.start(merged, onProgress);
}
export function stopBasalt(onProgress) { return basaltLauncher.stop({ detect: basaltDetectOpts() }, onProgress); }
export const basaltSnapshot = () => basaltLauncher.snapshot();
export async function testWebSearch(q = 'DeepSeek V4 API') {
    const t0 = Date.now();
    try {
        const r = await webSearch(loadConfig(), q, { count: 5, signal: AbortSignal.timeout(40_000) });
        return { ok: true, engine: r.engine, count: r.hits.length, first: r.hits[0]?.title, ms: Date.now() - t0 };
    }
    catch (e) {
        return { ok: false, count: 0, error: e?.message ?? String(e), ms: Date.now() - t0 };
    }
}
/** 把 Key 填进 MCP 配置（请求头或环境变量） */
function withKey(cfg, key) {
    if (!key)
        return cfg;
    let value = key.value?.trim();
    if (key.glm)
        value = zhipuKey(loadConfig())?.key;
    if (!value) {
        if (key.glm)
            throw new Error('模型服务里没有配置智谱的 API Key');
        return cfg;
    }
    const out = { ...cfg };
    if (key.header)
        out.headers = { ...cfg.headers, [key.header]: `${key.prefix ?? ''}${value}` };
    if (key.env)
        out.env = { ...cfg.env, [key.env]: value };
    return out;
}
// Look up metadata only. Neither server URLs nor packages are fetched here.
export async function searchMcpRegistry(query, request = fetch) {
    if (typeof query !== 'string' || !/^[\p{L}\d][\p{L}\d ._-]{1,47}$/u.test(query)
        || /(?:gh[pousr]_|github_pat_|sk-|[a-z\d_-]{32})/i.test(query))
        return { error: '请输入 2 至 48 个字符的公开插件名，别填网址或密钥。' };
    try {
        const url = new URL('https://registry.modelcontextprotocol.io/v0.1/servers');
        url.search = new URLSearchParams({ search: query, version: 'latest', limit: '32' });
        const r = await request(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8000) });
        if (!r.ok) { await r.body?.cancel(); return { error: r.status === 429 ? '查询频繁，请稍后再试。' : '注册表暂不可用。' }; }
        const chunks = [];
        let size = 0;
        for await (const chunk of r.body) {
            if ((size += chunk.byteLength) > 1048576) throw new Error();
            chunks.push(chunk);
        }
        const { servers } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const entries = [];
        for (const item of servers.slice(0, 32)) {
            const server = item?.server, meta = item?._meta?.['io.modelcontextprotocol.registry/official'];
            if (meta?.status !== 'active' || meta.isLatest === false || !/^[a-z\d.-]+\/[\w.-]{1,64}$/i.test(server?.name)) continue;
            try {
                const cfg = parseMcpImport(JSON.stringify({ name: server.name, remotes: server.remotes }));
                const [name, remote] = Object.entries(cfg)[0];
                entries.push({ name, cfg: remote, label: server.name, desc: new URL(remote.url).hostname });
            } catch { /* user input, local launch or unsupported transport required */ }
        }
        return { entries };
    } catch { return { error: '无法读取 MCP 注册表，仍可使用本地推荐或导入 JSON。' }; }
}

export function importMcpServers(text) {
    const raw = readJSON(PATHS.config, {});
    const incoming = parseMcpImport(text, [...BUILTIN_MCP.map(b => b.name), ...Object.keys(raw.mcpServers ?? {})]);
    raw.mcpServers = { ...raw.mcpServers, ...incoming };
    writeJSON(PATHS.config, raw);
}
export function addMcpServer(name, cfg, key) {
    const n = name.trim().replace(/[^\w-]+/g, '-');
    if (!n)
        throw new Error('名称不能为空');
    if (!cfg.command && !cfg.url)
        throw new Error('需要命令或地址');
    const raw = readJSON(PATHS.config, {});
    raw.mcpServers = { ...raw.mcpServers, [n]: withKey(cfg, key) };
    writeJSON(PATHS.config, raw);
}
export async function testMcp(cfg0, key) {
    let cfg;
    try {
        cfg = withKey(cfg0, key);
    }
    catch (e) {
        return { ok: false, tools: [], error: e.message };
    }
    const c = new McpClient('test', cfg);
    try {
        await Promise.race([c.start(), new Promise((_, rej) => setTimeout(() => rej(new Error('连接超时（30 秒）')), 30_000))]);
        return { ok: true, tools: c.tools.map(t => t.name) };
    }
    catch (e) {
        return { ok: false, tools: [], error: String(e?.message ?? e).replace(/^MCP test: /, '') };
    }
    finally {
        c.close();
    }
}
export function createSkill(name, description) {
    const slug = name.trim().replace(/[^\w-]/g, '-');
    if (!slug)
        throw new Error('名称只能用字母、数字、- 和 _');
    const dir = path.join(PATHS.home, 'skills', slug);
    if (fs.existsSync(dir))
        throw new Error('同名 Skill 已存在');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    fs.writeFileSync(file, `---\nname: ${slug}\ndescription: ${description.replace(/\n/g, ' ') || '什么时候用这个 Skill'}\n---\n\n# ${slug}\n\n在这里写清楚做这类任务的步骤、规范和注意事项。\n`);
    return file;
}
const BUILTIN_COMMANDS = [
    { name: 'doctor', description: '自检并优化 JANUS（轨迹缓存、高频工具报错热点、MCP 与技能演进）', builtin: true },
    { name: 'learn', description: '从当前会话提炼可复用 Skill 并立即热加载', builtin: true },
    { name: 'prune', description: '清理较早的工具输出，释放上下文（不消耗模型）', builtin: true },
    { name: 'context', description: '打开当前会话的上下文、KV 缓存与轨迹深度体检面板（零模型消耗）', builtin: true },
    { name: 'compact', description: '压缩上下文，释放空间', builtin: true },
    { name: 'handoff', description: '带着改动、进展与笔记开新会话接着做', builtin: true },
    { name: 'lesson', description: '记一条经验 / 规范到项目 SOLO.md', builtin: true },
    { name: 'worktree', description: '在独立 Git 工作树分支里开新会话', builtin: true },
    { name: 'diff', description: '打开右侧工作台查看当前文件改动 Diff', builtin: true },
    { name: 'forensics', description: '打开电子取证工具链、检材检索库与镜像挂载设置', builtin: true },
    { name: 'ir', description: '打开应急响应工具箱（osquery / Sysinternals / Sigma / Zircolite / HITL）', builtin: true },
    { name: 'undo', description: '撤销上一轮的文件修改', builtin: true },
    { name: 'init', description: '分析项目，生成 SOLO.md', builtin: true },
    { name: 'review', description: '审查当前的代码改动', builtin: true },
    { name: 'commit', description: '为当前改动写提交信息并提交', builtin: true },
    { name: 'memory', description: '编辑项目记忆（SOLO.md）', builtin: true },
    { name: 'dream', description: '整理巩固长期记忆（清死链、去重、脱敏）', builtin: true },
    { name: 'progress', description: '刷新持久化进度账本 PROGRESS.md（跨会话续接）', builtin: true },
    { name: 'mode', description: '切换 Work 领域模式：/mode auto | coding | security | forensics | ir', builtin: true },
    { name: 'scope', description: '设置攻防授权靶标范围（RoE）：/scope 10.10.0.0/16, *.ctf.local', builtin: true },
    { name: 'ctf', description: '打开赛题投放与平台自动爬题中心（支持中途加新题与自动登录爬题）', builtin: true },
    { name: 'wp', description: '一键导出当前会话中某个题目的完整 Writeup（/wp [题名]）', builtin: true },
    { name: 'kb', description: '打开 Sapper 离线攻防知识库（56+ 条实战卡与命令，/kb [关键词]）', builtin: true },
    { name: 'blindspot', description: '零模型消耗审计当前会话 Notes 与事实图盲点 / 跨题凭证复用', builtin: true },
    { name: 'scout', description: '派 4 分钟限时侦察兵（scout）快速摸底定级并查离线知识库', builtin: true },
    { name: 'legion', description: '启动 Sapper 军团指挥官模式（先扫简单题 → 逐级升级 → 跨题复用）', builtin: true },
    { name: 'verify', description: '打开推理验证与调度台（能力依赖、评分队列与三元组独立复核）', builtin: true },
    { name: 'bizlogic', description: '派业务建模师（bizlogic）梳理角色、租户、对象越权与状态机不变量', builtin: true },
    { name: 'counter', description: '派只读反向规划师（counter）提交可证伪反例与负对照检查方案', builtin: true },
    { name: 'clear', description: '开始新会话', builtin: true },
    { name: 'plan', description: '切换到计划模式', builtin: true },
    { name: 'goal', description: '设定目标：每轮结束检查，没达成就自动接着做', builtin: true },
    { name: 'agent', description: '把任务交给子 Agent：/agent reviewer 审查最近的改动', builtin: true },
    { name: 'agents', description: '查看和管理子 Agent', builtin: true },
    { name: 'workflow', description: '运行工作流：/workflow bugfix', builtin: true },
    { name: 'wf', description: '快速选择并运行工作流（/workflow 简称）', builtin: true },
    { name: 'workflows', description: '打开工作流页面', builtin: true },
];
export const BUILTIN_PROMPTS = {
    init: INIT_PROMPT,
    review: 'Review the current uncommitted changes in this repository (use git diff / git status). Point out bugs, risky changes, missing tests and style problems, ordered by severity, with file paths and line numbers. Do not modify any files.',
    commit: 'Look at the current changes (git status / git diff), then stage the relevant files and create a git commit with a concise, conventional commit message that explains why. Do not push.',
    scout: '使用 Task 派出 scout（侦察兵，4 分钟限时摸底）对目标做指纹/版本/附件分诊、先查 mcp__sapper-kb__kb_search 离线知识库、把事实写入 Notes 与 graph_fact，并给出 easy/medium/hard 定级与下一步分派建议，禁止深挖。',
    legion: '请先加载 sapper-commander 技能，按 Sapper 军团六大制度协同作战：Easy-first 快扫 → 并行派 scout 4 分钟定级 → 按难度分派 solver / 类别专家 / general → 用 Notes 与 mcp__sapper-kb__* 三层事实图外置状态 → 每获立足点立刻重枚举并跨题复用凭证/情报。',
    bizlogic: '请使用 Task 派出 bizlogic（业务建模师）梳理目标的角色/租户能力边界、核心对象归属（IDOR/BOLA）与状态机不变量，登记 graph_capability 并提交 perspective="bizlogic" 的待验证意图（附停止条件）。',
    counter: '请使用 Task 派出只读的 counter（反向规划师），针对当前结论/卡点独立提出 2–4 条相反假设、显式可证伪条件（falsify_condition）与负对照实验设计，排查确认偏误与同上下文矛盾事实。',
};
export function listCommands(loc) {
    const cmds = [...BUILTIN_COMMANDS, ...loadCommands(localDir(loc)).map(c => ({ name: c.name, description: c.description, builtin: false }))];
    // Skills 也可以用 /名字 点名使用
    const skills = loadSkills(localDir(loc), loadConfig().disabledSkills).filter(s => !cmds.some(c => c.name === s.name));
    return [...cmds, ...skills.map(s => ({ name: s.name, description: `Skill · ${s.label ? `${s.label}：` : ''}${s.description.split(/[。.]/)[0].slice(0, 60)}`, builtin: false, skill: true }))];
}
export function customCommand(loc, name, arg) {
    const c = loadCommands(localDir(loc)).find(x => x.name === name);
    if (!c)
        return null;
    return c.body.includes('$ARGUMENTS') ? c.body.replaceAll('$ARGUMENTS', arg) : arg ? `${c.body}\n\n${arg}` : c.body;
}
/** 全局说明（本机 ~/.solo/SOLO.md）+ 项目说明（项目根目录的 SOLO.md，SSH 项目在服务器上） */
export async function getMemory(host, cwd) {
    const globalPath = path.join(PATHS.home, 'SOLO.md');
    const projectPath = host.path.join(cwd, 'SOLO.md');
    let global = '';
    try {
        global = fs.readFileSync(globalPath, 'utf8');
    }
    catch { }
    const project = await host.readFile(projectPath).then(b => b.toString('utf8'), () => '');
    return { global, globalPath, project, projectPath };
}
/** “# …” 快速记住：加到项目说明末尾（没有项目时加到全局说明），返回文件路径 */
export async function saveMemory(scope, host, cwd, text) {
    if (scope === 'global') {
        const p = path.join(PATHS.home, 'SOLO.md');
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, text);
    }
    else
        await host.writeFile(host.path.join(cwd, 'SOLO.md'), text);
}
// ───────────────────────── 文件 ─────────────────────────
const fileCache = new Map();
/** @ 引用的文件搜索：路径包含关键字，文件名命中的排前面 */
export async function searchFiles(host, cwd, q) {
    const key = `${host.id}:${cwd}`;
    let c = fileCache.get(key);
    if (!c || Date.now() - c.at > 30_000) {
        c = { at: Date.now(), files: await listFiles(host, cwd, AbortSignal.timeout(15_000)).catch(() => []) };
        fileCache.set(key, c);
    }
    const query = q.toLowerCase().replace(/\\/g, '/');
    if (!query)
        return c.files.slice(0, 30);
    const scored = [];
    for (const f of c.files) {
        const lf = f.toLowerCase();
        const i = lf.indexOf(query);
        if (i < 0)
            continue;
        const base = lf.slice(lf.lastIndexOf('/') + 1);
        scored.push([(base.startsWith(query) ? 0 : base.includes(query) ? 1 : 2) * 1000 + f.length, f]);
        if (scored.length > 5000)
            break;
    }
    return scored.sort((a, b) => a[0] - b[0]).slice(0, 30).map(x => x[1]);
}
const HIDDEN_ENTRIES = new Set(['.git', '.DS_Store', 'Thumbs.db', 'desktop.ini']);
const collator = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' });
/** 只允许看项目目录里面的东西 */
function projectPath(host, cwd, rel) {
    const abs = host.resolve(cwd, rel || '.');
    if (!host.inside(cwd, abs))
        throw new Error('只能浏览项目目录里的文件');
    return abs;
}
/** 活动面板「文件」页：列一层目录（目录在前，按自然顺序） */
export async function listDir(host, cwd, rel) {
    const items = await host.readdir(projectPath(host, cwd, rel));
    return items
        .filter(e => !HIDDEN_ENTRIES.has(e.name))
        .sort((a, b) => Number(b.isDir) - Number(a.isDir) || collator.compare(a.name, b.name))
        .slice(0, 3000)
        .map(e => ({ name: e.name, rel: rel ? `${rel}/${e.name}` : e.name, dir: e.isDir }));
}
/** 文件预览：文本（最多 3000 行）、图片、PDF 文字；其他二进制只给大小 */
export async function previewFile(host, cwd, rel) {
    const abs = projectPath(host, cwd, rel);
    const st = await host.stat(abs);
    if (!st || st.isDir)
        throw new Error('文件不存在');
    const size = st.size;
    const img = imageType(abs);
    if (img) {
        if (size > 8 * 1024 * 1024)
            return { kind: 'large', abs, size };
        return { kind: 'image', abs, size, dataUrl: `data:${img};base64,${(await host.readFile(abs)).toString('base64')}` };
    }
    if (/\.pdf$/i.test(abs)) {
        if (size > 100 * 1024 * 1024)
            return { kind: 'large', abs, size };
        const r = await pdfToText(await host.readFile(abs), { maxChars: 60_000 });
        return { kind: 'pdf', abs, size, text: r.content.replace(/^PDF[^\n]*\n\n/, ''), pages: r.total };
    }
    if (isOffice(abs) || /\.ipynb$/i.test(abs)) {
        if (size > 50 * 1024 * 1024)
            return { kind: 'large', abs, size };
        const buf = await host.readFile(abs);
        // 文件名决定按哪种格式解析；预览里不要开头那行文件名
        const r = isOffice(abs) ? officeToText(buf, abs, 60_000) : notebookToText(buf.toString('utf8'), abs, 60_000);
        return { kind: 'pdf', abs, size, text: r.content.replace(/^[^\n]*\n\n/, '').trim(), pages: r.units, label: r.summary };
    }
    if (size > 2 * 1024 * 1024)
        return { kind: 'large', abs, size };
    const d = decodeText(await host.readFile(abs));
    if (!d)
        return { kind: 'binary', abs, size };
    const lines = d.text.split(/\r?\n/);
    const truncated = lines.length > 3000;
    const ext = (/\.([\w+-]+)$/.exec(abs)?.[1] ?? '').toLowerCase();
    return { kind: 'text', abs, size, text: truncated ? lines.slice(0, 3000).join('\n') : d.text, lang: ext, lines: lines.length, truncated };
}
/** 选中的（本机）文件变成附件：图片直接附上，项目里的文件用 @路径 引用，其他文本附上内容 */
function localNote(p, st) {
    const kind = st.isDirectory() ? 'folder' : `file (${st.size >= 1024 ** 2 ? `${(st.size / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(st.size / 1024)} KB`})`;
    return `(This ${kind} is on the user's own computer, not on the server: ${p}. Analyze it in place on the user's computer with LocalRead and the Local shell tool. Do not upload it to the server unless the user explicitly asks.)\n`;
}
export async function attachmentsFromPaths(loc, paths) {
    const remote = Boolean(parseLoc(loc).host);
    const cwd = remote ? os.homedir() : loc;
    const out = [];
    for (const p of paths) {
        const first = out.length;
        try {
            const st = fs.statSync(p);
            const rel = path.relative(cwd, p);
            // 远程会话的附件始终留在本机，不交给远端 Host 解析路径。
            const shown = remote ? p : rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : p;
            const where = remote ? localNote(p, st) : '';
            const img = imageType(p);
            if (st.isFile() && /\.(pdf|docx|docm|xlsx|xlsm|pptx|pptm|ipynb)$/i.test(p) && (remote || shown.includes(' ')) && st.size <= 100 * 1024 * 1024) {
                // 保留已有文档文本附件格式；异常在当前文件边界报告。
                const buf = fs.readFileSync(p);
                const name = path.basename(p);
                const text = /\.pdf$/i.test(p)
                    ? (await pdfToText(buf, { file: name, maxChars: 60_000 })).content
                    : isOffice(p) ? officeToText(buf, name, 60_000).content : notebookToText(buf.toString('utf8'), name, 60_000).content;
                out.push({ name: shown, text: where + text });
            }
            else if (st.isFile() && img && st.size <= 5 * 1024 * 1024) {
                out.push({ name: path.basename(p), path: shown, image: { media_type: img, data: fs.readFileSync(p).toString('base64') } });
            }
            else if (st.isFile() && st.size <= 256 * 1024 && !shown.includes(' ') && !remote) {
                out.push({ name: path.basename(p), path: shown });
            }
            else if (st.isFile() && st.size <= 256 * 1024) {
                const d = decodeText(fs.readFileSync(p));
                if (d)
                    out.push({ name: shown, text: where + d.text });
                else if (remote)
                    out.push({ name: p, text: where.trim() });
                else
                    out.push({ name: path.basename(p), path: shown });
            }
            else if (remote) {
                // 大文件、目录、二进制文件：只说明本机位置，不整体传上去。
                out.push({ name: p, text: where.trim() });
            }
            else {
                out.push({ name: path.basename(p), path: shown });
            }
        }
        catch (error) {
            const code = String(error?.code || 'ATTACHMENT_READ_FAILED');
            const reason = {
                ENOENT: '文件不存在或已被移动。',
                EACCES: '没有权限读取此文件。',
                EPERM: '没有权限读取此文件。',
                EBUSY: '文件正被占用，请稍后重试。',
                ENOTDIR: '文件路径中的目录不可用。',
            }[code] || '无法读取或解析文件，请检查文件完整性和格式。';
            // Import failures are UI status, not successful text attachments. Never expose raw filesystem error paths.
            out.push({ name: path.basename(String(p)), error: { code, message: reason + (remote ? ' 附件仍位于本机，未上传到服务器。' : '') } });
        }
        // Private UI recovery source. Composer strips it before queue/send; it is
        // never a remote-host path and is not displayed as an attachment label.
        if (typeof p === 'string' && p)
            for (const attachment of out.slice(first))
                attachment.retrySource = { path: path.resolve(p) };
    }
    return out;
}
// ───────────────────────── 终端面板 ─────────────────────────
const terms = new Map();
let tseq = 0;
/** 在项目目录（本机或 SSH 服务器）里跑一条命令，输出实时推给界面 */
export function runTerminal(host, cwd, command, emit) {
    const tid = `t${++tseq}`;
    const ac = new AbortController();
    terms.set(tid, ac);
    let decoder = new TextDecoder('utf-8');
    const onData = (d) => {
        let text = decoder.decode(d, { stream: true });
        // 中文 Windows 上的原生命令输出 GBK：发现乱码就换解码器
        if (host.platform === 'win32' && text.includes('�')) {
            decoder = new TextDecoder('gb18030');
            text = decoder.decode(d, { stream: true });
        }
        emit({ type: 'terminal', tid, chunk: text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '') });
    };
    host.run(command, { cwd, signal: ac.signal, onData, maxBuffer: 1024 }).then(r => emit({ type: 'terminal', tid, exit: r.aborted ? -1 : r.code }), e => emit({ type: 'terminal', tid, chunk: `无法运行：${e.message}\n`, exit: -1 })).finally(() => terms.delete(tid));
    return tid;
}
export function killTerminal(tid) {
    terms.get(tid)?.abort();
}
export function killAllTerminals() {
    for (const ac of terms.values())
        ac.abort();
}
/** 终端面板用的 Host：本机时可以单独选 shell */
export function terminalHost(host, shellPref) {
    return host.kind === 'local' && shellPref ? new LocalHost(shellPref) : host;
}
