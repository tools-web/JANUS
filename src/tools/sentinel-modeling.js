// 业务建模工具（全链哨兵双视角建模的 Agent 入口，逻辑在 ../sentinel-modeling.js）。
// 模型落盘 ${SOLO_HOME}/sentinel/models/<id>.json，主 / 子 Agent 按同一个 id 共享读；不指定 id 时用「本工作目录」对应的那一个。
// 另挂本地 POC 模板检索（poc_search / poc_read）：参考材料，不是现成的攻击。
import fs from 'node:fs';
import path from 'node:path';
import {
    buildOpenApiFromTraffic, normalizePath, scanSource,
    listModels, getModel, saveModel, deleteModel, newModel, mergeTrafficModel, mergeSourceModel, attachScan,
    summarizeModel, defaultModelId, searchPocs, readPocs, BUILTIN_POCS, nucleiTemplateDirs,
} from '../sentinel-modeling.js';
import { flowsOf, searchFlows } from './sentinel-traffic.js';
import { trafficDir } from './sentinel-store.js';

const text = v => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim();
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}\n…（已截断，共 ${t.length} 字符）` : t; };
const loc = l => (l?.file ? `${l.file}:${l.line}${l.endLine ? `-${l.endLine}` : ''}` : '');
const ACTIONS = ['list', 'summary', 'get', 'from_traffic', 'scan_source', 'submit_traffic', 'submit_source', 'delete', 'poc_search', 'poc_read'];
const WRITES = ['from_traffic', 'scan_source', 'submit_traffic', 'submit_source', 'delete'];

const API_ITEM = {
    type: 'object',
    description: 'One API mapped from source: method (GET…|ANY), path (as declared, e.g. /api/orders/{id}), module?, summary?, '
        + 'handler { name, location }, callChain [{ layer: service|repository|util|middleware|other, name, location, note? }], '
        + 'dataAccess [{ operation: read|write, table, columns?, via?, location }], '
        + 'authChecks [{ kind: authentication|authorization|ownership|other, note?, location }] (empty array = you found NO check on the chain — say so in notes), '
        + 'externalCalls [{ kind: http|rpc|mq|cache|file|other, target, location }], confidence: verified|inferred, notes?. '
        + 'location = { file: relative path from the project root, line: 1-based line you actually read, endLine? } — every location is verified to exist.',
};
const LOGIC_ITEM = kind => ({
    type: 'object',
    description: {
        entities: '{ name, description?, table?, owner? (who a record belongs to), fields? [{ name, meaning? }], locations: [location] (entity class / model / DDL — at least one) }',
        relations: '{ from, to, kind (1:1 / 1:N / N:M), description?, locations: [location] (foreign key / join) }',
        stateMachines: '{ subject, field?, states: [{ name, meaning? }], transitions: [{ from, to, trigger? ("POST /api/x"), guard?, effect?, locations: [location] }], initial?, locations: [location] (the state definition) }',
        rules: '{ id (stable, e.g. order.pay.precondition), kind: precondition|postcondition|invariant|ownership, subject, statement, apis?: ["METHOD /path"], locations: [location] }',
        apiDependencies: '{ from: "METHOD /path", to: "METHOD /path", kind: calls|requires|triggers|mutates|other, description?, locations: [location] }',
    }[kind],
});

export function makeSentinelBizModelTool({ home } = {}) {
    /** 最近一次 poc_search 的 id → 文件路径，poc_read 按它取正文 */
    let lastPocs = new Map();
    const modelId = (input, cwd) => text(input.id) || defaultModelId(cwd);
    const load = (input, cwd) => getModel(home, modelId(input, cwd));
    const resolveRoot = (input, cwd) => {
        const root = path.resolve(cwd ?? process.cwd(), text(input.source) || '.');
        if (!root.startsWith(path.resolve(cwd ?? process.cwd()) + path.sep) && root !== path.resolve(cwd ?? process.cwd()))
            throw new Error('source 只能是当前项目目录或它的子目录。');
        return root;
    };
    return {
        name: 'SentinelBizModel',
        description: `Build and share a business model of the target — the "know the app before you test it" step of AUTHORIZED security work. Two views live in one model file (~/.solo/sentinel/models/<id>.json) that you and your sub-agents all read (same id = same model; default: the one for this workspace).
- traffic view: action "from_traffic" rebuilds the API surface from captured traffic (OpenAPI 3.0: paths, parameters, request/response schemas, auth scheme, business entities); "submit_traffic" adds OpenAPI pieces you worked out yourself.
- source view: action "scan_source" scans the source tree for routes, auth-check points, table access and status values (candidates only); then "submit_source" records what you VERIFIED by reading: per-API call chains, data access and auth checks, plus entities / relations / stateMachines / rules / apiDependencies. Every item needs a real file:line you read — wrong or missing locations are refused.
- list / summary / get read models (get section: overview | openapi | apis | auth | tables | logic | scan). Read the model before testing an endpoint: unauthenticated and unauthorized surface first, then ownership and state-machine rules — a finding that breaks a documented rule is the one worth reporting.
- poc_search / poc_read look up local POC templates (what the hub already reproduced, built-in verification skeletons, your nuclei templates): reference material to adapt, not ready-made attacks; a template's paths are one deployment's guess, so confirm the real path from your model first.`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ACTIONS, description: 'list (default) / summary / get / from_traffic / scan_source / submit_traffic / submit_source / delete / poc_search / poc_read' },
                id: { type: 'string', description: 'Model id (from list). Default: this workspace\'s model' },
                title: { type: 'string', description: 'Model title, e.g. "商城前台 API"' },
                target: { type: 'string', description: 'Where the modelled traffic came from / the target: site root or host' },
                note: { type: 'string', description: 'What this call adds (kept in the model\'s history)' },
                traffic: { type: 'object', description: 'from_traffic: only these captured flows — { host?, path?, q?, since? } (same filters as SentinelTrafficQuery.search)' },
                openapi: { type: 'object', description: 'submit_traffic: an OpenAPI 3.x document object, e.g. { openapi: "3.0.3", info: {...}, paths: {...} }' },
                paths: { type: 'object', description: 'submit_traffic: path items only, e.g. { "/api/users": { get: {...} } } — merged by path' },
                components: { type: 'object', description: 'submit_traffic: components by section, e.g. { schemas: { User: {...} } } — merged by name' },
                entities: { type: 'array', items: { type: 'object', description: '{ name, description?, fields? [{ name, type?, description? }], relations? [{ target, kind? }] }' }, description: 'Business entities with fields and relations (replaces the stored list)' },
                source: { type: 'string', description: 'scan_source / submit_source: source root to scan / that you read, relative to the working directory (default ".")' },
                apis: { type: 'array', items: API_ITEM, description: 'submit_source: API source mappings; upserted by "METHOD path"' },
                stateMachines: { type: 'array', items: LOGIC_ITEM('stateMachines'), description: 'submit_source: upserted by subject' },
                rules: { type: 'array', items: LOGIC_ITEM('rules'), description: 'submit_source: upserted by id' },
                relations: { type: 'array', items: LOGIC_ITEM('relations'), description: 'submit_source: upserted by from+to+kind' },
                apiDependencies: { type: 'array', items: LOGIC_ITEM('apiDependencies'), description: 'submit_source: upserted by from+to+kind' },
                section: { type: 'string', enum: ['overview', 'openapi', 'apis', 'auth', 'tables', 'logic', 'scan'], description: 'get: which part of the model (default overview)' },
                path: { type: 'string', description: 'get section=openapi: dump only this path item' },
                offset: { type: 'integer', description: 'get: skip this many rows (paging for long sections)' },
                limit: { type: 'integer', description: 'get / poc_search: max rows, default 60 / 20' },
                q: { type: 'string', description: 'poc_search: one keyword (product, CVE id, template name); not a sentence' },
                tag: { type: 'string', description: 'poc_search: exact tag, e.g. sqli / cve / rce' },
                severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'], description: 'poc_search: only this severity' },
                pocIds: { type: 'array', items: { type: 'string' }, description: 'poc_read: ids from any earlier poc_search in this conversation (max 8)' },
            },
        },
        // 读模型 / 查模板是只读；建模与提交只写 ~/.solo/sentinel/models 下的模型文件，按记账处理；delete 删文件，照常走权限确认
        readOnly: i => !WRITES.includes(i?.action),
        bookkeeping: i => WRITES.includes(i?.action) && i?.action !== 'delete',
        label: i => `${{ list: '业务模型列表', summary: '模型概览', get: '读模型', from_traffic: '从流量建模', scan_source: '扫描源码', submit_traffic: '提交流量模型', submit_source: '提交源码模型', delete: '删除模型', poc_search: '查 POC 模板', poc_read: '读 POC 模板' }[i?.action] ?? '业务模型'}${text(i.id) ? ` · ${text(i.id)}` : text(i.q) ? ` · ${text(i.q).slice(0, 30)}` : ''}`,
        async run(input, ctx) {
            const action = ACTIONS.includes(input?.action) ? input.action : 'list';
            const cwd = ctx?.cwd ?? process.cwd();
            const ok = (content, extra = {}) => ({ content, ...extra });
            const fail = why => ok(why, { isError: true });

            if (action === 'list') {
                const all = listModels(home);
                if (!all.length)
                    return ok('还没有业务模型。有抓包就 from_traffic，有源码就 scan_source → submit_source。');
                return ok(`业务模型 ${all.length} 个（按更新时间）：\n${all.map(m => { const s = summarizeModel(m); return `- ${s.id}「${s.title}」${s.target ? ` · ${s.target}` : ''} · 接口 ${s.openapi.operations}${s.apis ? ` / 源码映射 ${s.apis}` : ''}${s.rules ? ` / 规则 ${s.rules}` : ''} · ${s.source}`; }).join('\n')}\n（不指定 id 时用的是本工作目录对应的 ${defaultModelId(cwd)}）`);
            }
            if (action === 'poc_search') {
                if (!text(input.q) && !text(input.tag) && !text(input.severity))
                    return fail('poc_search 需要 q（一个词：产品名 / CVE 编号 / 模板名）、tag 或 severity。');
                const hits = searchPocs({ home, q: input.q, tag: input.tag, severity: input.severity, limit: input.limit });
                // 累积记住搜到的 id → 文件：中间又搜了别的词，之前搜到的 id 仍能读（有上限，旧的先忘）
                for (const h of hits)
                    if (h.file)
                        lastPocs.set(h.id, h.file);
                while (lastPocs.size > 300)
                    lastPocs.delete(lastPocs.keys().next().value);
                if (!hits.length)
                    return ok(`没有匹配的本地 POC 模板${nucleiTemplateDirs().length ? '' : '（本机没有 nuclei 模板目录）'}。搜不到不等于目标没这个问题：换个产品别名或 CVE 再试，然后回到证据。`);
                return ok(`匹配 ${hits.length} 条：\n${hits.map(h => `- ${h.id} | ${h.source} | ${h.severity}${h.lang ? ` | ${h.lang}` : ''} | ${h.name}${h.tags?.length ? ` | ${h.tags.join(',')}` : ''}${h.target ? ` | 目标 ${h.target}` : ''}`).join('\n')}\n用 poc_read 读正文（ids）。模板里的路径 / 前缀是作者按常见部署写的：先按你的业务模型确认真实路径再改写，照抄跑一次的命中或未命中都不能单独作结论。`);
            }
            if (action === 'poc_read') {
                const ids = Array.isArray(input.pocIds) ? input.pocIds.map(text).filter(Boolean) : [];
                if (!ids.length)
                    return fail('poc_read 需要 pocIds（poc_search 返回的 id）。');
                const { items, missing } = readPocs(ids, {}, lastPocs);
                return ok(items.map(x => `<poc id="${x.id}">\n${x.content}\n</poc>`).join('\n\n') + (missing.length ? `\n\n没有找到（先 poc_search 一次再读）：${missing.join('、')}` : '') + `\n\n共 ${items.length} 份${items.length ? '；内置模板共 ' + BUILTIN_POCS.length + ' 份：' + BUILTIN_POCS.map(t => t.id).join('、') : ''}`, { isError: !items.length });
            }

            // ── get / summary ──
            if (action === 'get' || action === 'summary') {
                const m = load(input, cwd);
                if (!m)
                    return fail(`没有模型「${modelId(input, cwd)}」（先 list 看有哪些，或 from_traffic / scan_source 建一个）。`);
                const s = summarizeModel(m);
                const head = `${s.id}「${s.title}」${s.target ? ` · 目标 ${s.target}` : ''} · ${s.source} · 更新 ${s.updatedAt}\n接口文档：${s.openapi.paths} 条路径 / ${s.openapi.operations} 个操作；业务实体 ${s.entities}；源码映射 ${s.apis}（其中没找到鉴权校验的 ${s.unguarded.length} 个）；规则 ${s.rules}；状态机 ${s.stateMachines}；关系 ${s.relations}；接口依赖 ${s.apiDependencies}`;
                if (action === 'summary' || !text(input.section) || input.section === 'overview')
                    return ok(`${head}${s.unguarded.length ? `\n没找到鉴权校验的接口（优先核对这些是不是真的不需要登录 / 授权）：${s.unguarded.join('、')}` : ''}${m.scan?.stats ? `\n源码扫描：${m.scan.stats.files} 个文件，候选路由 ${m.scan.stats.routes} / 鉴权点 ${m.scan.stats.authChecks} / 表读写 ${m.scan.stats.dataAccess}` : ''}${m.stats?.traffic ? `\n流量还原：${m.stats.traffic.used} 条记录 → ${m.stats.traffic.operations} 个操作（带凭据的 ${m.stats.traffic.withCredentials} 条）` : ''}\n（get 带 section=openapi|apis|auth|tables|logic|scan 看明细）`);
                const offset = Math.max(0, Number(input.offset) || 0);
                const limit = Math.min(200, Math.max(1, Number(input.limit) || 60));
                const page = (rows, label) => rows.length > offset + limit || offset ? `${label} ${rows.length} 行，本页 ${offset + 1}–${Math.min(rows.length, offset + limit)}（offset 翻页）：\n${rows.slice(offset, offset + limit).join('\n')}` : `${label} ${rows.length} 行：\n${rows.join('\n')}`;
                const section = input.section;
                if (section === 'openapi') {
                    const paths = m.openapi?.paths ?? {};
                    if (text(input.path)) {
                        const item = paths[input.path];
                        return item ? ok(clip(JSON.stringify(item, null, 1), 8000)) : fail(`模型里没有路径「${input.path}」。`);
                    }
                    const sec = m.openapi?.components?.securitySchemes ?? {};
                    const rows = Object.entries(paths).flatMap(([p, item]) => Object.entries(item).filter(([k]) => ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'].includes(k)).map(([k, op]) => {
                        const secNames = (op.security !== undefined ? op.security : m.openapi?.security)?.flatMap(x => Object.keys(x)).join(',') || '';
                        return `${k.toUpperCase()} ${p} → ${Object.keys(op.responses ?? {}).join(',') || '-'}${secNames ? ` [${secNames}]` : ''}${op.summary && op.summary !== `${k.toUpperCase()} ${p}` ? ` · ${op.summary}` : ''}`;
                    }));
                    return ok(`${Object.entries(sec).map(([n, v]) => `鉴权方式 ${n}：${v.type}${v.scheme ? ` ${v.scheme}` : ''}${v.in ? `（${v.in}: ${v.name}）` : ''}`).join('；') || '没识别到鉴权方式'}\n${page(rows, '操作')}`);
                }
                if (section === 'apis')
                    return ok(page((m.apis ?? []).map(a => `${a.method} ${a.path}${a.module ? ` · ${a.module}` : ''}${a.summary ? ` · ${a.summary}` : ''}${a.confidence === 'verified' ? '' : ' ·（推断）'}\n    入口 ${a.handler?.name ?? '-'} @ ${loc(a.handler?.location) || '-'}${(a.callChain ?? []).length ? `\n    调用链 ${a.callChain.map(c => `${c.name}@${loc(c.location)}`).join(' → ')}` : ''}${(a.dataAccess ?? []).length ? `\n    表 ${(a.dataAccess ?? []).map(d => `${d.operation === 'write' ? '写' : '读'} ${d.table}@${loc(d.location)}`).join('，')}` : ''}${(a.authChecks ?? []).length ? `\n    校验 ${(a.authChecks ?? []).map(x => `${x.kind}@${loc(x.location)}${x.note ? `（${x.note}）` : ''}`).join('，')}` : '\n    校验 没找到（调用链上未见登录 / 权限 / 归属校验）'}${a.notes ? `\n    备注 ${a.notes}` : ''}`), '源码映射'));
                if (section === 'auth') {
                    const checks = (m.apis ?? []).flatMap(a => (a.authChecks ?? []).map(x => `${a.method} ${a.path} · ${x.kind}@${loc(x.location)}${x.note ? ` · ${x.note}` : ''}`));
                    const scanAuth = (m.scan?.authChecks ?? []).map(x => `${x.kind}@${loc(x.location)} · ${x.snippet}`);
                    return ok(`${s.unguarded.length ? `没找到鉴权校验的接口 ${s.unguarded.length} 个：${s.unguarded.join('、')}` : '已映射的接口上都记到了鉴权校验。'}\n\n${page(checks, '已核实的校验点')}${scanAuth.length ? `\n\n${page(scanAuth, '源码扫描到的候选（未经核实）')}` : ''}`);
                }
                if (section === 'tables') {
                    const byTable = new Map();
                    for (const a of m.apis ?? [])
                        for (const d of a.dataAccess ?? [])
                            (byTable.get(d.table) ?? byTable.set(d.table, new Map()).get(d.table)).set(`${d.operation === 'write' ? '写' : '读'} ${a.method} ${a.path}`, loc(d.location));
                    const rows = [...byTable.entries()].map(([t, ops]) => `${t}：${[...ops.entries()].map(([k, l]) => `${k}@${l}`).join('；')}`);
                    const scanTables = (m.scan?.dataAccess ?? []).map(d => `${d.operation === 'write' ? '写' : '读'} ${d.table}@${loc(d.location)}`);
                    return ok(page(rows, '表读写（已核实）') + (scanTables.length ? `\n\n${page(scanTables, '源码扫描到的候选（未经核实）')}` : ''));
                }
                if (section === 'logic')
                    return ok(clip([
                        '业务实体：', ...(m.entities ?? []).map(e => `- ${e.name}${e.table ? `（表 ${e.table}）` : ''}${e.owner ? ` · 归属 ${e.owner}` : ''}：${(e.fields ?? []).slice(0, 12).map(f => f.name).join(', ')}${(e.fields ?? []).length > 12 ? ' …' : ''}`),
                        '关系：', ...(m.relations ?? []).map(r => `- ${r.from} ${r.kind} ${r.to}${r.description ? ` · ${r.description}` : ''} @ ${loc(r.locations?.[0])}`),
                        '状态机：', ...(m.stateMachines ?? []).map(sm => `- ${sm.subject}${sm.field ? `（${sm.field}）` : ''}：${(sm.states ?? []).map(x => x.name).join(' / ')}${sm.initial ? `，初始 ${sm.initial}` : ''}\n${(sm.transitions ?? []).map(t => `    ${t.from} → ${t.to}${t.trigger ? ` · ${t.trigger}` : ''}${t.guard ? ` · 前置 ${t.guard}` : ''}${t.effect ? ` · 之后 ${t.effect}` : ''} @ ${loc(t.locations?.[0])}`).join('\n')}`),
                        '业务规则：', ...(m.rules ?? []).map(r => `- ${r.id} [${r.kind}] ${r.subject}：${r.statement}${r.apis?.length ? `（${r.apis.join('、')}）` : ''} @ ${loc(r.locations?.[0])}`),
                        '接口依赖：', ...(m.apiDependencies ?? []).map(d => `- ${d.from} ${d.kind} ${d.to}${d.description ? ` · ${d.description}` : ''} @ ${loc(d.locations?.[0])}`),
                    ].join('\n'), 12_000));
                if (section === 'scan') {
                    const sc = m.scan;
                    if (!sc?.routes && !sc?.authChecks?.length)
                        return ok('这个模型还没有源码扫描结果（scan_source）。');
                    const rows = [
                        ...sc.routes.map(r => `路由 ${r.framework} ${r.method} ${r.path} @ ${loc(r.location)}`),
                        ...sc.authChecks.map(a => `鉴权点 ${a.kind} @ ${loc(a.location)} · ${a.snippet}`),
                        ...sc.dataAccess.map(d => `表 ${d.operation === 'write' ? '写' : '读'} ${d.table} @ ${loc(d.location)}`),
                        ...(sc.stateHints ?? []).map(s => `状态取值 ${s.file}：${s.values.join(' / ')}`),
                    ];
                    return ok(`扫描于 ${sc.at}：${sc.stats.files} 个文件（路由 ${sc.stats.routes} / 鉴权点 ${sc.stats.authChecks} / 表读写 ${sc.stats.dataAccess}）${sc.stats.skippedBig ? `，${sc.stats.skippedBig} 个超大文件跳过` : ''}。以下是候选，核实后再 submit_source。\n${page(rows, '候选')}`);
                }
                return fail('section 只能是 overview / openapi / apis / auth / tables / logic / scan。');
            }

            // ── 建模 ──
            if (action === 'from_traffic') {
                const dirFlows = flowsOf(trafficDir(home));
                const rows = input.traffic && typeof input.traffic === 'object' ? searchFlows(dirFlows, input.traffic) : dirFlows;
                if (!rows.length)
                    return fail(dirFlows.length ? '按这组过滤条件没有流量记录。' : '还没有任何流量记录（抓包由 MITM 中心控制）。');
                const prev = load(input, cwd);
                const model = mergeTrafficModel(prev ?? newModel({ id: modelId(input, cwd), title: input.title, target: input.target || input.traffic?.host || rows[0].host, source: 'traffic', origin: cwd }), { title: input.title, target: input.target, note: input.note, by: 'traffic' }, rows);
                saveModel(home, model);
                const st = model.stats.traffic;
                return ok(`已${prev ? '更新' : '建立'}模型 ${model.id}「${model.title}」：${st.used} 条记录 → ${st.operations} 个操作 / ${st.paths} 条路径（归并了路径里的 id），业务实体候选 ${model.entities.length} 个：${model.entities.slice(0, 8).map(e => `${e.name}(${e.fields.slice(0, 5).map(f => f.name).join(',')}${e.fields.length > 5 ? '…' : ''})`).join('；') || '无'}。\n鉴权方式：${Object.keys(model.openapi.components?.securitySchemes ?? {}).join('、') || '没识别到'}。\n下一步：get section=openapi 看操作清单；对登录 / 越权相关的接口先读模型再测；有源码就 scan_source。`, { ok: true, id: model.id });
            }
            if (action === 'scan_source') {
                const root = resolveRoot(input, cwd);
                const t0 = Date.now();
                const scan = scanSource(root);
                if (!scan.stats.files)
                    return fail(`「${text(input.source) || '.'}」下没有可扫描的源码文件。`);
                const prev = load(input, cwd);
                const model = attachScan(prev ?? newModel({ id: modelId(input, cwd), title: input.title || input.target || path.basename(root), target: input.target, source: 'source', origin: cwd }), scan);
                saveModel(home, model);
                const byFw = new Map();
                for (const r of scan.routes)
                    byFw.set(r.framework, (byFw.get(r.framework) ?? 0) + 1);
                return ok(`已${prev ? '更新' : '建立'}模型 ${model.id}：扫描 ${scan.stats.files} 个源码文件（${Date.now() - t0} ms${scan.stats.skippedBig ? `，${scan.stats.skippedBig} 个超大文件跳过` : ''}）。\n候选路由 ${scan.routes.length} 个（${[...byFw.entries()].map(([f, n]) => `${f} ${n}`).join('、') || '没认出框架'}），鉴权点 ${scan.authChecks.length}，表读写 ${scan.dataAccess.length}${scan.stateHints.length ? `，状态取值线索 ${scan.stateHints.length} 处` : ''}。\n${scan.routes.slice(0, 12).map(r => `- ${r.method} ${r.path} @ ${loc(r.location)}`).join('\n')}${scan.routes.length > 12 ? `\n- …（get section=scan 看全部）` : ''}\n这些只是候选：逐条读源码核实后用 submit_source 提交（位置必须是你读过的那一行）。`, { ok: true, id: model.id });
            }
            if (action === 'submit_traffic') {
                const has = ['openapi', 'paths', 'components', 'entities'].some(k => input[k] !== undefined);
                if (!has)
                    return fail('submit_traffic 需要 openapi / paths / components / entities 至少一样。');
                const prev = load(input, cwd);
                let model;
                try {
                    model = mergeTrafficModel(prev ?? newModel({ id: modelId(input, cwd), title: input.title, target: input.target, source: 'traffic', origin: cwd }), { openapi: input.openapi, paths: input.paths, components: input.components, entities: input.entities, title: input.title, target: input.target, note: input.note, by: 'agent' }, []);
                }
                catch (e) {
                    return fail(`没有写入：${e.message}`);
                }
                saveModel(home, model);
                return ok(`已并入模型 ${model.id}「${model.title}」：现在 ${Object.keys(model.openapi.paths).length} 条路径，业务实体 ${model.entities.length} 个。`, { ok: true, id: model.id });
            }
            if (action === 'submit_source') {
                const has = ['apis', 'entities', 'relations', 'stateMachines', 'rules', 'apiDependencies'].some(k => Array.isArray(input[k]) && input[k].length);
                if (!has)
                    return fail('submit_source 需要 apis / entities / relations / stateMachines / rules / apiDependencies 至少一张表（每张可以只交一部分）。');
                const prev = load(input, cwd);
                let model;
                try {
                    model = mergeSourceModel(prev ?? newModel({ id: modelId(input, cwd), title: input.title, target: input.target, source: 'source', origin: cwd }), { apis: input.apis, entities: input.entities, relations: input.relations, stateMachines: input.stateMachines, rules: input.rules, apiDependencies: input.apiDependencies, title: input.title, source: input.source, note: input.note, by: 'agent' }, resolveRoot(input, cwd));
                }
                catch (e) {
                    return fail(`没有写入：${e.message}`);
                }
                saveModel(home, model);
                return ok(`已并入模型 ${model.id}「${model.title}」：源码映射 ${model.apis.length}（没找到鉴权校验的 ${summarizeModel(model).unguarded.length}），实体 ${model.entities.length}，关系 ${model.relations.length}，状态机 ${model.stateMachines.length}，规则 ${model.rules.length}，接口依赖 ${model.apiDependencies.length}。子 Agent 用同一个 id 就能读到。`, { ok: true, id: model.id });
            }
            if (action === 'delete') {
                if (!text(input.id))
                    return fail('delete 需要明确的 id（不删默认模型）。');
                return deleteModel(home, input.id) ? ok(`已删除模型 ${text(input.id)}。`, { ok: true }) : fail(`没有模型「${text(input.id)}」。`);
            }
            return fail('未知的 action。');
        },
    };
}
export default makeSentinelBizModelTool;
