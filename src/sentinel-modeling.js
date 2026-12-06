// 全链哨兵双视角业务建模（核心逻辑，不依赖模型调用）。
// 视角一 · 有流量：从抓包记录确定性还原 OpenAPI 3.0 文档（路径归并 / 查询参数 / 请求体与响应的结构推断 / 鉴权方式）和业务实体。
// 视角二 · 有源码：按常见框架的路由写法扫出接口与位置，按关键字扫出鉴权校验点、表读写点和状态取值线索；
//          调用链、权限语义、状态机规则由 Agent 读过源码后提交，提交的位置必须是真实存在的文件行（逐个核对）。
// 两份结果合在一个模型文件里：${SOLO_HOME}/sentinel/models/<id>.json，主 / 子 Agent 共享读。
// 另附本地 POC 模板检索：沉淀在 sentinel/pocs/ 的复现脚本 + 内置验证模板 + 本机 nuclei 模板目录（只读）。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { modelsDir, pocsDir, readJson, writeJson, readTraffic, vulnsFile, loadJsonList } from './tools/sentinel-store.js';
import { PATHS } from './config.js';

const text = v => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim();
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const up = s => text(s).toUpperCase();

// ───────────────────────── 视角一：流量 → OpenAPI + 实体 ─────────────────────────

const isIdSegment = s => /^\d+$/.test(s) || /^[0-9a-f]{8,}$/i.test(s) || /^[0-9a-f-]{20,}$/i.test(s);
/** 把 /users/1001/orders/88 归并成 /users/{userId}/orders/{orderId}；返回 { path, params } */
export function normalizePath(p) {
    const segs = text(p).split('?')[0].split('/').filter(Boolean);
    const params = [];
    const out = segs.map((s, i) => {
        if (!isIdSegment(s))
            return s;
        const base = (segs[i - 1] ?? '').replace(/(?:ies|es|s)$/, '') || 'id';
        let name = `${base}Id`, n = 2;
        while (params.some(x => x.name === name))
            name = `${base}Id${n++}`;
        params.push({ name, in: 'path', required: true, schema: { type: /^\d+$/.test(s) ? 'integer' : 'string' } });
        return `{${name}}`;
    });
    return { path: `/${out.join('/')}`, params };
}
const clipStr = (s, n = 160) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n)}…` : s);
/** 一组样本 → JSON Schema（深度最多 4 层；类型不一致就不写 type，只留 example） */
export function inferSchema(samples, depth = 0) {
    const vals = samples.filter(v => v !== undefined);
    if (!vals.length)
        return {};
    const typeOf = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v);
    const types = new Set(vals.map(typeOf));
    const schema = {};
    if (types.size === 1) {
        const [t] = types;
        if (t === 'object' && depth < 4) {
            schema.type = 'object';
            const keys = [...new Set(vals.flatMap(v => (v && typeof v === 'object' ? Object.keys(v) : [])))].slice(0, 60);
            schema.properties = Object.fromEntries(keys.map(k => [k, inferSchema(vals.map(v => v?.[k]), depth + 1)]));
            const always = keys.filter(k => vals.every(v => v && typeof v === 'object' && v[k] !== undefined && v[k] !== null));
            if (always.length && always.length < keys.length)
                schema.required = always;
        }
        else if (t === 'array' && depth < 4) {
            schema.type = 'array';
            schema.items = inferSchema(vals.flat().slice(0, 30), depth + 1);
        }
        else if (t !== 'null')
            schema.type = t;
    }
    else if (types.size === 2 && types.has('null'))
        schema.type = [...types].find(t => t !== 'null');
    if (depth > 0) {
        const f = vals[0];
        schema.example = typeof f === 'string' ? clipStr(f) : Array.isArray(f) ? f.slice(0, 1) : f;
    }
    return schema;
}
const parseJson = s => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { return null; } };
const headerValue = (headers, name) => headers.find(([n]) => n.toLowerCase() === name)?.[1] ?? '';
function clipObj(v, depth = 0) {
    if (typeof v === 'string')
        return clipStr(v, 120);
    if (Array.isArray(v))
        return depth > 2 ? [] : v.slice(0, 1).map(x => clipObj(x, depth + 1));
    if (v && typeof v === 'object')
        return Object.fromEntries(Object.entries(v).slice(0, 30).map(([k, x]) => [k, clipObj(x, depth + 1)]));
    return v;
}

/** 流量 → { openapi, entities, stats }。同一「方法 + 归并路径」的记录合成一个操作 */
export function buildOpenApiFromTraffic(flows, { title = '流量还原 API', maxPaths = 300 } = {}) {
    const ops = new Map();
    let host = '';
    const schemes = new Set();
    const sec = { bearer: 0, basic: 0, cookie: new Map(), apiKey: new Map() };
    let withCred = 0, total = 0;
    for (const f of flows) {
        if (!f.method || !METHODS.includes(f.method.toLowerCase()) || !f.host)
            continue;
        const np = normalizePath(`${f.path || '/'}?${f.query ?? ''}`);
        const key = `${f.method.toUpperCase()} ${np.path}`;
        if (!ops.has(key)) {
            if (ops.size >= maxPaths)
                continue;
            ops.set(key, { method: f.method.toUpperCase(), path: np.path, params: new Map(), bodies: [], responses: new Map(), count: 0, pathParams: np.params });
        }
        const op = ops.get(key);
        op.count++;
        op.credentialed ??= 0;
        total++;
        host = host || f.host;
        if (f.scheme)
            schemes.add(f.scheme);
        const q = [...new URLSearchParams(f.query ?? '')];
        const names = new Set(q.map(([k]) => k));
        for (const [k, v] of q) {
            const p = op.params.get(k) ?? op.params.set(k, { values: [], missing: 0 }).get(k);
            if (p.values.length < 50)
                p.values.push(v.slice(0, 200));
        }
        for (const [k, p] of op.params)
            if (!names.has(k))
                p.missing++;
        const auth = headerValue(f.reqHeaders, 'authorization');
        const cookie = headerValue(f.reqHeaders, 'cookie');
        const keyHeader = f.reqHeaders.find(([n]) => /^(?:x-api-key|api-key|apikey|x-auth-token|x-token)$/i.test(n));
        let credentialed = false;
        if (/^bearer\s+/i.test(auth)) {
            sec.bearer++;
            credentialed = true;
        }
        else if (/^basic\s+/i.test(auth)) {
            sec.basic++;
            credentialed = true;
        }
        if (cookie) {
            for (const c of cookie.split(';')) {
                const n = c.split('=')[0]?.trim();
                if (n && !/^(?:_ga|_gid|_gat.*|cf_clearance|Hm_lvt.*|Hm_lpvt.*)$/i.test(n))
                    sec.cookie.set(n, (sec.cookie.get(n) ?? 0) + 1);
            }
            credentialed = true;
        }
        if (keyHeader) {
            sec.apiKey.set(keyHeader[0], (sec.apiKey.get(keyHeader[0]) ?? 0) + 1);
            credentialed = true;
        }
        if (credentialed) {
            withCred++;
            op.credentialed++;
        }
        const rq = parseJson(f.reqBody);
        if (f.reqBody && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(op.method))
            op.bodies.push({ ctype: (f.reqType || (rq ? 'application/json' : 'text/plain')).split(';')[0], json: rq, raw: f.reqBody });
        if (f.status) {
            const rj = parseJson(f.respBody);
            const rt = (f.mime || (rj ? 'application/json' : 'text/plain')).split(';')[0];
            const r = op.responses.get(f.status) ?? op.responses.set(f.status, new Map()).get(f.status);
            const t = r.get(rt) ?? r.set(rt, { json: [], raw: [] }).get(rt);
            if (f.respBody)
                (rj ? t.json : t.raw).push(rj ?? f.respBody);
        }
    }
    const securitySchemes = {}, security = [];
    if (sec.bearer >= Math.max(1, total * 0.3)) {
        securitySchemes.bearerAuth = { type: 'http', scheme: 'bearer', description: `抓包里 ${sec.bearer} 条请求带 Bearer 令牌` };
        security.push({ bearerAuth: [] });
    }
    if (sec.basic) {
        securitySchemes.basicAuth = { type: 'http', scheme: 'basic' };
        security.push({ basicAuth: [] });
    }
    for (const [n] of [...sec.cookie.entries()].filter(([, c]) => c >= Math.max(2, total * 0.2)).slice(0, 3)) {
        securitySchemes[`cookie_${n}`] = { type: 'apiKey', in: 'cookie', name: n };
        security.push({ [`cookie_${n}`]: [] });
    }
    for (const [n] of sec.apiKey) {
        securitySchemes[`header_${n}`] = { type: 'apiKey', in: 'header', name: n };
        security.push({ [`header_${n}`]: [] });
    }
    const paths = {};
    for (const op of ops.values()) {
        const parameters = [...op.pathParams];
        for (const [name, p] of op.params)
            parameters.push({ name, in: 'query', required: p.missing === 0, schema: inferSchema(p.values), ...(p.values.length ? { example: clipStr(p.values[0], 80) } : {}) });
        const item = { summary: `${op.method} ${op.path}`, description: `从 ${op.count} 条抓包记录归并`, ...(parameters.length ? { parameters } : {}) };
        // 这个操作的请求一条都没带凭据（登录、公开接口）：在操作上写 security: []，不套全局的鉴权方式
        if (security.length && !op.credentialed)
            item.security = [];
        if (op.bodies.length) {
            item.requestBody = { content: {} };
            for (const ctype of [...new Set(op.bodies.map(b => b.ctype))]) {
                const list = op.bodies.filter(b => b.ctype === ctype), js = list.filter(b => b.json);
                item.requestBody.content[ctype] = { schema: js.length ? inferSchema(js.map(b => b.json)) : { type: 'string' }, example: js[0]?.json ?? clipStr(list[0].raw, 400) };
            }
        }
        item.responses = {};
        for (const [status, types] of [...op.responses.entries()].sort((a, b) => a[0] - b[0])) {
            item.responses[status] = { description: `HTTP ${status}`, content: {} };
            for (const [type, v] of types)
                item.responses[status].content[type] = { schema: v.json.length ? inferSchema(v.json) : v.raw.length ? { type: 'string' } : {}, ...(v.json.length ? { example: clipObj(v.json[0]) } : v.raw.length ? { example: clipStr(v.raw[0], 400) } : {}) };
        }
        (paths[op.path] ??= {})[op.method.toLowerCase()] = item;
    }
    const openapi = {
        openapi: '3.0.3',
        info: { title, version: new Date().toISOString().slice(0, 10), description: `由 ${total} 条抓包记录确定性还原（不含源码语义）${host ? `；来源主机 ${host}` : ''}` },
        ...(host && schemes.size ? { servers: [...schemes].map(s => ({ url: `${s}://${host}` })) } : {}),
        paths,
        ...(security.length ? { components: { securitySchemes }, security } : {}),
    };
    return { openapi, entities: inferEntities(flows), stats: { flows: flows.length, used: total, paths: Object.keys(paths).length, operations: ops.size, withCredentials: withCred } };
}

/** 请求 / 响应正文里的对象数组 → 业务实体候选（名字取字段名；字段与类型从前几个元素归纳） */
export function inferEntities(flows) {
    const found = new Map();
    const walk = (v, name, src) => {
        if (!v || typeof v !== 'object')
            return;
        if (Array.isArray(v)) {
            if (v.length && name && v.every(x => x && typeof x === 'object' && !Array.isArray(x))) {
                const e = found.get(name) ?? found.set(name, { name, description: `流量里「${name}」字段的对象数组`, fields: new Map(), sources: new Set() }).get(name);
                for (const item of v.slice(0, 5))
                    for (const [k, x] of Object.entries(item).slice(0, 40)) {
                        const t = x === null ? 'null' : Array.isArray(x) ? 'array' : typeof x;
                        const f = e.fields.get(k);
                        if (!f)
                            e.fields.set(k, { name: k, type: t });
                        else if (f.type !== t && !f.type.includes(t))
                            f.type = `${f.type}|${t}`;
                    }
                e.sources.add(src);
            }
            for (const x of v.slice(0, 3))
                walk(x, '', src);
            return;
        }
        for (const [k, x] of Object.entries(v).slice(0, 60))
            walk(x, k, src);
    };
    for (const f of flows) {
        const src = `${f.method} ${normalizePath(f.path || '/').path}`;
        walk(parseJson(f.reqBody), '', src);
        walk(parseJson(f.respBody), '', src);
    }
    return [...found.values()].map(e => ({ ...e, fields: [...e.fields.values()], sources: [...e.sources].slice(0, 6), relations: [] }));
}

/** 校验 OpenAPI（整份或分片）：返回问题列表（空数组 = 通过）。只看结构，不追求覆盖规范 */
export function validateOpenApi(doc) {
    const errors = [];
    if (!doc || typeof doc !== 'object' || Array.isArray(doc))
        return ['必须是对象，如 { openapi: "3.0.3", info: {...}, paths: {...} }'];
    if (doc.openapi !== undefined && !/^3\.\d+\.\d+$/.test(text(doc.openapi)))
        errors.push('openapi 版本号要写成 "3.0.x"（如 3.0.3）');
    if (doc.info !== undefined && !text(doc.info?.title))
        errors.push('info.title：缺标题');
    for (const [label, paths] of [['paths', doc.paths]])
        if (paths !== undefined) {
            if (!paths || typeof paths !== 'object' || Array.isArray(paths))
                errors.push(`${label}：必须是 { "/path": { get: {...} } } 形式的对象`);
            else
                for (const [p, item] of Object.entries(paths)) {
                    if (!p.startsWith('/'))
                        errors.push(`${label}：「${p}」要以 / 开头`);
                    else if (!item || typeof item !== 'object' || Array.isArray(item))
                        errors.push(`${label}.${p}：必须是对象`);
                    else
                        for (const m of Object.keys(item))
                            if (METHODS.includes(m) && (!item[m] || typeof item[m] !== 'object'))
                                errors.push(`${label}.${p}.${m}：操作必须是对象`);
                }
        }
    if (doc.components !== undefined && (!doc.components || typeof doc.components !== 'object'))
        errors.push('components：必须是对象');
    return errors;
}
/** 把分片并进现有文档：paths 按路径、components 按段内名字合并；entities 给了就整份替换 */
export function mergeOpenApi(current, patch = {}) {
    const base = current && typeof current === 'object' ? current : { openapi: '3.0.3', info: { title: '业务模型', version: '1.0.0' }, paths: {} };
    const out = structuredClone(base);
    out.paths ??= {};
    out.info ??= { title: '业务模型', version: '1.0.0' };
    const errs = [...validateOpenApi({ paths: patch.paths, components: patch.components }), ...(patch.openapi ? validateOpenApi(patch.openapi) : [])];
    if (errs.length)
        throw new Error(`openapi 不合法：${errs.join('；')}`);
    if (patch.openapi) {
        if (patch.openapi.info)
            out.info = { ...out.info, ...patch.openapi.info };
        if (patch.openapi.openapi)
            out.openapi = patch.openapi.openapi;
        if (Array.isArray(patch.openapi.servers))
            out.servers = patch.openapi.servers;
        if (Array.isArray(patch.openapi.security))
            out.security = patch.openapi.security;
    }
    for (const src of [patch.openapi?.paths, patch.paths])
        if (src && typeof src === 'object')
            for (const [p, item] of Object.entries(src))
                out.paths[p] = { ...(out.paths[p] ?? {}), ...(item && typeof item === 'object' ? item : {}) };
    for (const src of [patch.openapi?.components, patch.components])
        if (src && typeof src === 'object') {
            out.components ??= {};
            for (const [section, bag] of Object.entries(src))
                if (bag && typeof bag === 'object')
                    out.components[section] = { ...(out.components[section] ?? {}), ...bag };
        }
    if (Array.isArray(patch.entities))
        out['x-business-entities'] = patch.entities;
    return out;
}

// ───────────────────────── 视角二：源码扫描 ─────────────────────────

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'vendor', 'dist', 'build', 'out', 'target', '__pycache__', '.venv', 'venv', '.next', '.nuxt', 'coverage', '.idea', '.vscode', '.cache', 'site-packages', 'migrations', 'bower_components']);
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.php', '.java', '.kt', '.go', '.rb', '.cs', '.asp', '.aspx', '.jsp', '.lua']);
const JS_RECEIVER = String.raw`\b(?:app|router|server|api|r|routes|route|controller|ctrl|public|protected|fastify|instance)\.`;

/** 从一行源码里认路由：返回 { framework, method, path } 或 null。认不出的写法不报（宁可漏，不乱报） */
export function matchRouteLine(line) {
    let m;
    if ((m = /@(Get|Post|Put|Patch|Delete)\(\s*(?:['"]([^'"]*)['"])?\s*\)/.exec(line)))
        return { framework: 'nest', method: up(m[1]), path: m[2] ? (m[2].startsWith('/') ? m[2] : `/${m[2]}`) : '' };
    if ((m = /@(Get|Post|Put|Patch|Delete|Request)Mapping(?:\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"]*)")?/.exec(line)))
        return { framework: 'spring', method: m[1] === 'Request' ? 'ANY' : up(m[1]), path: m[2] ?? '' };
    if ((m = /@(\w+)\.(route|get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]([^)]*)\)/.exec(line))) {
        // Flask 的 route 要看 methods=[...]：只有一个动词就是它，多个 / 没写都算 ANY
        const verbs = [...new Set((m[2] === 'route' ? (/\bmethods\s*=\s*\[([^\]]*)\]/.exec(m[4])?.[1] ?? '') : m[2]).match(/\b(?:GET|POST|PUT|PATCH|DELETE)\b/gi) ?? [])];
        return { framework: 'flask', method: verbs.length === 1 ? verbs[0].toUpperCase() : 'ANY', path: m[3] };
    }
    if ((m = new RegExp(`${JS_RECEIVER}(get|post|put|patch|delete)\\(\\s*['"\`](\\/[^'"\`]*)['"\`]`).exec(line)))
        return { framework: 'express', method: up(m[1]), path: m[2] };
    if ((m = /\bRoute::(get|post|put|patch|delete|resource|apiResource|any|match)\(\s*['"]?([^'",)]*)/.exec(line)))
        return { framework: 'laravel', method: ['resource', 'apiResource', 'any', 'match'].includes(m[1]) ? 'ANY' : up(m[1]), path: m[2] ? (m[2].startsWith('/') ? m[2] : `/${m[2]}`) : '' };
    if ((m = /\bRoute::rule\(\s*['"](\w+)['"]\s*,\s*['"]([^'"]+)['"]/.exec(line)))
        return { framework: 'thinkphp', method: up(m[1]), path: m[2].startsWith('/') ? m[2] : `/${m[2]}` };
    if ((m = /\b(?:r|router|group|g|e|engine|app|mux)\.(GET|POST|PUT|PATCH|DELETE)\(\s*"(\/[^"]+)"/.exec(line)))
        return { framework: 'gin', method: m[1], path: m[2] };
    if ((m = /\b(?:r|router|mux)\.(?:Handle|HandleFunc)\(\s*"(\/[^"]+)"/.exec(line)))
        return { framework: 'gin', method: 'ANY', path: m[1] };
    if ((m = /\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)")?/.exec(line)))
        return { framework: 'aspnet', method: up(m[1]), path: m[2] ?? '' };
    if ((m = /#\[Route\(\s*['"]([^'"]+)['"][^\]]*?(?:methods:\s*\[([^\]]*)\])?/.exec(line)))
        return { framework: 'symfony', method: m[2] ? up(m[2].match(/['"](\w+)['"]/)?.[1]) || 'ANY' : 'ANY', path: m[1] };
    if ((m = /\b(?:path|re_path|url)\(\s*r?['"](\^?[^'"]+)['"]\s*,/.exec(line)))
        return { framework: 'django', method: 'ANY', path: m[1].replace(/^\^/, '').replace(/^([^/])/, '/$1') };
    if ((m = /^\s*(get|post|put|patch|delete)\s+['"](\/[^'"]+)['"]/.exec(line)))
        return { framework: 'rails', method: up(m[1]), path: m[2] };
    return null;
}
const AUTH_LINE = /auth|session|login|permission|role|owner|user(?:_id|\.id|Id)\b|claims|forbidden|unauthori[sz]ed|status\(\s*40[13]|status_code\s*=\s*40[13]|isAuthenticated/i;
const AUTH_RULES = [
    ['ownership', /\b(?:owner|user_?id|userId|created_?by|tenant_?id|req\.user\.id)\b\s*(?:===?|!==?|\.equals\()/i],
    ['authorization', /@PreAuthorize|@Secured|@RolesAllowed|@RequiresPermissions|@RequiresRoles|@Permissions?Required|permission_required|require_role|check_permission|has_role|\.can\(|ability\.can|authorize\(|canActivate\(|RolesGuard|PermissionGuard|Abort\(403|ForbiddenError|AccessDenied|HttpStatus\.FORBIDDEN|status_code\s*=\s*403|\.status\(\s*403|is_admin/i],
    ['authentication', /@LoginRequired|@login_required|@authenticate\b|passport\.authenticate|authMiddleware|requireAuth|checkAuth|verifyToken|jwt\.verify|is_authenticated|req\.isAuthenticated|req\.session\.|req\.user\b|session\[|User\.Identity|ClaimsPrincipal|UnauthorizedAccessException|Abort\(401|UnauthorizedError|HttpStatus\.UNAUTHORIZED|status_code\s*=\s*40[13]|\.status\(\s*40[13]\)|redirect\([^)]*login|\[Authorize|\[Authenticat|authenticate_|skip_before_action|ensure_logged_in/i],
];
const writes = /(?:Update|Delete|create|insert|destroy|upsert|remove|write|save)/i;
const DATA_RULES = [
    [/\b(?:SELECT|select)\b[^;'"`]{0,400}?\b(?:FROM|from|JOIN|join)\s+`?([\w.]+)`?/, () => 'read'],
    [/\b(?:INSERT|insert)\s+(?:IGNORE\s+)?(?:INTO|into)\s+`?([\w.]+)`?/, () => 'write'],
    [/\b(?:UPDATE|update)\s+`?([\w.]+)`?\s+SET\b/, () => 'write'],
    [/\b(?:DELETE|delete)\s+FROM\s+`?([\w.]+)`?/, () => 'write'],
    [/\b(?:db|database|conn|connection)\.(?:collection|table|getModel)\(\s*['"`](\w+)['"`]/, s => (/\.insert|\.update|\.remove|\.delete|\.replace|\.findOneAnd(Update|Replace|Delete)/.test(s) ? 'write' : 'read')],
    [/\b([A-Z][A-Za-z0-9_]*)\.(?:find(?:One|All|ById|ByIdAndUpdate|ByIdAndDelete|OneAndUpdate|OneAndDelete)?|create(?:Many)?|insertMany|update(?:One|Many)?|delete(?:One|Many)?|destroy|upsert|remove)\(/, s => (writes.test(s) ? 'write' : 'read')],
    [/\bTable\(\s*"?(\w+)"?\s*\)/, s => (/\.Create|\.Save|\.Update|\.Delete|\.Updates?\(/.test(s) ? 'write' : 'read')],
    [/\b(?:db|DB|database)\.(?:Where|Model|First|Find|Create|Save|Delete|Update)\(&?(\w+)\{/, s => (/\.Create|\.Save|\.Delete|\.Update/.test(s) ? 'write' : 'read')],
];
const TABLE_DEF = /\b(?:tableName|__tablename__|table_name)\s*[:=]\s*['"](\w+)['"]/;
const STATE_RE = /\b(?:status|state)\w*\s*[:=]\s*[^,;\n]{0,40}?['"]([\w-]+)['"]|\bSTATUS_[A-Z_]*\s*[:=]\s*['"]([\w-]+)['"]|\.status\s*(?:===?|!==?)\s*['"]([\w-]+)['"]|^\s*\w+\s*[:=]\s*["']((?:active|inactive|pending|paid|cancelled|canceled|shipped|enabled|disabled|approved|rejected))["']/gm;
const SQL_LINE = /\b(SELECT|INSERT|UPDATE|DELETE)\b|\.(?:find|create|update|delete|remove|upsert|insert|destroy|save)\w*\(|collection\(|Table\(|tableName|__tablename__|\.(?:Where|First|Find)\(&\w+\{/;

/** 遍历源码目录（跳过依赖 / 构建产物），逐行扫路由、鉴权点、表读写、状态取值。有上限，超大仓库只扫前 maxFiles 个文件 */
export function scanSource(root, { maxFiles = 3000, maxFileBytes = 1_500_000 } = {}) {
    const routes = [], authChecks = [], dataAccess = [], states = new Map();
    let files = 0, skippedBig = 0, prefix = '';
    const visit = d => {
        let names;
        try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of names.sort((a, b) => a.name.localeCompare(b.name))) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) {
                if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.'))
                    visit(p);
                continue;
            }
            if (!e.isFile() || files >= maxFiles || !CODE_EXT.has(path.extname(e.name).toLowerCase()) || /\.min\.js$/.test(e.name))
                continue;
            let lines;
            try {
                if (fs.statSync(p).size > maxFileBytes) {
                    skippedBig++;
                    continue;
                }
                lines = fs.readFileSync(p, 'utf8').split('\n');
            }
            catch { continue; }
            files++;
            const rel = path.relative(root, p).split(path.sep).join('/');
            prefix = '';
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                if (line.length > 2000)
                    continue;
                const r = matchRouteLine(line);
                if (r) {
                    // Spring：类上的 @RequestMapping 是前缀，不是接口
                    if (r.framework === 'spring' && r.method === 'ANY' && r.path && !prefix) {
                        prefix = r.path;
                        continue;
                    }
                    routes.push({ framework: r.framework, method: r.method, path: `${prefix}${r.path}`.replace(/\/{2,}/g, '/'), location: { file: rel, line: i + 1 } });
                    continue;
                }
                if (AUTH_LINE.test(line)) {
                    const hit = AUTH_RULES.find(([, re]) => re.test(line));
                    if (hit)
                        authChecks.push({ kind: hit[0], location: { file: rel, line: i + 1 }, snippet: line.trim().slice(0, 160) });
                }
                if (SQL_LINE.test(line))
                    for (const [re, opOf] of DATA_RULES) {
                        const m = re.exec(line);
                        const table = m?.[1] ?? m?.[2];
                        if (!table || /^(?:select|insert|update|delete|set|values|into|from|the|a|an)$/i.test(table))
                            continue;
                        dataAccess.push({ operation: opOf(line), table: table.split('.').pop(), location: { file: rel, line: i + 1 } });
                        break;
                    }
                if (/status|state/i.test(line))
                    for (const m of line.matchAll(STATE_RE)) {
                        const v = m[1] ?? m[2] ?? m[3] ?? m[4];
                        if (v) {
                            const s = states.get(rel) ?? states.set(rel, new Set()).get(rel);
                            if (s.size < 40)
                                s.add(v);
                        }
                    }
            }
        }
    };
    visit(root);
    return {
        routes, authChecks, dataAccess: dataAccess.slice(0, 4000),
        stateHints: [...states.entries()].filter(([, s]) => s.size >= 2).slice(0, 40).map(([file, values]) => ({ file, values: [...values] })),
        stats: { files, skippedBig, routes: routes.length, authChecks: authChecks.length, dataAccess: dataAccess.length },
    };
}

/** 核对 Agent 提交的位置是不是真实存在的文件行（「必须是读过的那一行」）。返回问题描述，空数组 = 都对 */
export function checkLocations(root, locations) {
    const errors = [];
    const base = path.resolve(root);
    for (const l of Array.isArray(locations) ? locations : []) {
        const f = text(l?.file), n = Number(l?.line);
        if (!f || !Number.isInteger(n) || n < 1) {
            errors.push(`位置不完整：${JSON.stringify(l)}（需要 file 和从 1 开始的 line）`);
            continue;
        }
        if (path.isAbsolute(f) || /^[a-zA-Z]:/.test(f)) {
            errors.push(`位置要用相对项目根目录的路径：${f}`);
            continue;
        }
        const abs = path.resolve(base, f);
        if (!abs.startsWith(base + path.sep)) {
            errors.push(`位置超出了项目目录：${f}`);
            continue;
        }
        let st;
        try { st = fs.statSync(abs); } catch { errors.push(`文件不存在：${f}`); continue; }
        if (!st.isFile()) {
            errors.push(`不是文件：${f}`);
            continue;
        }
        const count = lineCount(abs);
        if (n > count)
            errors.push(`${f} 只有 ${count} 行，没有第 ${n} 行`);
        else if (Number(l.endLine) && Number(l.endLine) < n)
            errors.push(`${f}:${n} 的 endLine 小于 line`);
    }
    return errors;
}
const lineCache = new Map();
function lineCount(file) {
    const c = lineCache.get(file);
    if (c)
        return c;
    let count = 1;
    try {
        const fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(1 << 20);
        let n;
        while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0)
            for (let i = 0; i < n; i++)
                if (buf[i] === 10)
                    count++;
        fs.closeSync(fd);
    }
    catch { }
    lineCache.set(file, count);
    if (lineCache.size > 3000)
        lineCache.delete(lineCache.keys().next().value);
    return count;
}

// ───────────────────────── 模型库 ─────────────────────────

export const LOGIC_TABLES = ['entities', 'relations', 'stateMachines', 'rules', 'apiDependencies'];
export const TABLE_KEY = {
    entities: e => text(e?.name),
    relations: e => `${text(e?.from)}→${text(e?.to)}→${text(e?.kind)}`,
    stateMachines: e => text(e?.subject),
    rules: e => text(e?.id),
    apiDependencies: e => `${text(e?.from)}→${text(e?.to)}→${text(e?.kind)}`,
    apis: e => `${up(e?.method)} ${text(e?.path)}`,
};
export const defaultModelId = seed => `m-${crypto.createHash('sha1').update(String(seed ?? '')).digest('hex').slice(0, 8)}`;
const modelFile = (home, id) => path.join(modelsDir(home), `${text(id).replace(/[^\w-]/g, '') || 'model'}.json`);
export function listModels(home) {
    let names;
    try { names = fs.readdirSync(modelsDir(home)); } catch { return []; }
    return names.filter(n => n.endsWith('.json')).map(n => readJson(path.join(modelsDir(home), n))).filter(m => m && typeof m === 'object' && m.id).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
export const getModel = (home, id) => (text(id) ? readJson(modelFile(home, id)) : undefined);
export function saveModel(home, model) {
    const file = modelFile(home, model.id);
    writeJson(file, model);
    return file;
}
export function deleteModel(home, id) {
    const f = modelFile(home, id);
    if (!fs.existsSync(f))
        return false;
    fs.unlinkSync(f);
    return true;
}
/** 新建一个空模型 */
export function newModel({ id, title, target, source, origin } = {}) {
    const now = new Date().toISOString();
    return {
        id: text(id) || defaultModelId(target || title || origin), title: text(title) || '业务模型', target: text(target), origin: text(origin), source: source || 'traffic',
        createdAt: now, updatedAt: now, openapi: { openapi: '3.0.3', info: { title: text(title) || '业务模型', version: '1.0.0' }, paths: {} },
        entities: [], relations: [], stateMachines: [], rules: [], apiDependencies: [], apis: [], history: [],
    };
}
const note = (m, by, what, extra = {}) => { m.updatedAt = new Date().toISOString(); m.history = [...(m.history ?? []), { at: m.updatedAt, by: text(by), note: text(what), ...extra }].slice(-60); };
function normalizeEntities(list) {
    return (Array.isArray(list) ? list : []).filter(e => text(e?.name)).slice(0, 200).map(e => ({
        name: text(e.name), description: text(e.description), table: text(e.table), owner: text(e.owner),
        fields: (Array.isArray(e.fields) ? e.fields : []).slice(0, 200).map(f => ({ name: text(f.name), type: text(f.type), description: text(f.description ?? f.meaning) })),
        relations: (Array.isArray(e.relations) ? e.relations : []).slice(0, 50).map(r => ({ target: text(r.target), kind: text(r.kind), description: text(r.description) })),
        ...(Array.isArray(e.locations) && e.locations.length ? { locations: e.locations } : {}),
    }));
}
/** 流量视角：没给分片就直接从抓包还原；给了就校验后并进去 */
export function mergeTrafficModel(model, { openapi, paths, components, entities, title, target, note: what, by } = {}, flows = []) {
    const next = structuredClone(model);
    if (flows.length && !openapi && !paths && !components && !entities) {
        const built = buildOpenApiFromTraffic(flows, { title: next.title });
        next.openapi = mergeOpenApi(next.openapi, { openapi: built.openapi });
        next.entities = built.entities;
        next.stats = { ...(next.stats ?? {}), traffic: built.stats };
    }
    else {
        next.openapi = mergeOpenApi(next.openapi, { openapi, paths, components, entities });
        if (Array.isArray(entities))
            next.entities = normalizeEntities(entities);
    }
    if (text(title))
        next.title = text(title);
    if (text(target))
        next.target = text(target);
    note(next, by, what || (flows.length ? '从抓包记录还原接口与实体' : '补充接口文档'), { paths: Object.keys(next.openapi?.paths ?? {}).length, entities: next.entities.length });
    return next;
}
const locsOf = x => [x?.location, x?.handler?.location, ...(Array.isArray(x?.locations) ? x.locations : []), ...(Array.isArray(x?.callChain) ? x.callChain.map(c => c?.location) : []), ...(Array.isArray(x?.dataAccess) ? x.dataAccess.map(d => d?.location) : []), ...(Array.isArray(x?.authChecks) ? x.authChecks.map(a => a?.location) : []), ...(Array.isArray(x?.externalCalls) ? x.externalCalls.map(c => c?.location) : []), ...(Array.isArray(x?.transitions) ? x.transitions.flatMap(t => (Array.isArray(t?.locations) ? t.locations : [])) : [])].filter(Boolean);
/** 源码视角：接口映射 + 五张逻辑表并进模型。每一条都要有至少一处读过的位置，且位置属实；不属实的整批拒绝并指出是哪一条 */
export function mergeSourceModel(model, patch = {}, root) {
    const next = structuredClone(model);
    const bad = [];
    const tables = { apis: (Array.isArray(patch.apis) ? patch.apis : []).slice(0, 2000) };
    for (const t of LOGIC_TABLES)
        tables[t] = (Array.isArray(patch[t]) ? patch[t] : []).slice(0, 500);
    for (const [t, list] of Object.entries(tables))
        for (const item of list) {
            const label = `${t} ${TABLE_KEY[t](item)}`;
            if (!TABLE_KEY[t](item)) {
                bad.push(`${label}：缺关键字段`);
                continue;
            }
            const locs = locsOf(item);
            // 接口映射必须有入口函数的位置：它是这条映射最关键的证据，别的位置替代不了
            if (t === 'apis' && !checkLocations(root, [item?.handler?.location]).every(e => false) && (!item?.handler?.location?.file || !Number.isInteger(Number(item?.handler?.location?.line)))) {
                bad.push(`${label}：缺入口位置（handler.location：入口函数所在的文件和行）`);
                continue;
            }
            if (!locs.length) {
                bad.push(`${label}：缺位置（至少给一处你读过的 file + line）`);
                continue;
            }
            bad.push(...checkLocations(root, locs).map(e => `${label}：${e}`));
        }
    if (bad.length)
        throw new Error(`有 ${bad.length} 处对不上（缺位置，或文件不存在 / 没有那一行），这一批没有写入。位置必须是真实读过的地方：\n${bad.slice(0, 20).map(b => `- ${b}`).join('\n')}${bad.length > 20 ? `\n- …还有 ${bad.length - 20} 处` : ''}`);
    for (const [t, list] of Object.entries(tables)) {
        next[t] ??= [];
        for (const item of list) {
            const k = TABLE_KEY[t](item);
            const i = next[t].findIndex(x => TABLE_KEY[t](x) === k);
            const clean = t === 'entities' ? normalizeEntities([item])[0] : t === 'apis' ? { ...item, method: up(item.method) } : item;
            if (i >= 0)
                next[t][i] = { ...next[t][i], ...clean };
            else
                next[t].push(clean);
        }
    }
    for (const a of next.apis)
        if (!['verified', 'inferred'].includes(a.confidence))
            a.confidence = 'inferred';
    if (text(patch.title))
        next.title = text(patch.title);
    if (next.source === 'traffic')
        next.source = 'mixed';
    note(next, patch.by, patch.note || '提交源码映射', { source: text(patch.source), apis: next.apis.length, rules: next.rules.length });
    return next;
}
/** 把一次扫描结果记在模型的「候选」区：给 Agent 当核对清单，不算已核实的映射 */
export function attachScan(model, scan) {
    const next = structuredClone(model);
    next.scan = { at: new Date().toISOString(), ...scan };
    if (next.source === 'traffic')
        next.source = 'mixed';
    note(next, 'scan', '扫描源码：接口 / 鉴权点 / 表读写候选', { routes: scan.routes.length, authChecks: scan.authChecks.length, dataAccess: scan.dataAccess.length });
    return next;
}
/** 模型概览（给工具的 list / get 用） */
export function summarizeModel(m, { maxApis = 60 } = {}) {
    const paths = m?.openapi?.paths ?? {};
    const unguarded = (m?.apis ?? []).filter(a => Array.isArray(a.authChecks) && a.authChecks.length === 0);
    return {
        id: m.id, title: m.title, target: m.target, source: m.source, origin: m.origin,
        openapi: { paths: Object.keys(paths).length, operations: Object.values(paths).reduce((n, item) => n + Object.keys(item ?? {}).filter(k => METHODS.includes(k)).length, 0) },
        entities: m?.entities?.length ?? 0, apis: m?.apis?.length ?? 0, rules: m?.rules?.length ?? 0,
        stateMachines: m?.stateMachines?.length ?? 0, relations: m?.relations?.length ?? 0, apiDependencies: m?.apiDependencies?.length ?? 0,
        unguarded: unguarded.slice(0, maxApis).map(a => `${a.method} ${a.path}`),
        scan: m?.scan?.stats, updatedAt: m.updatedAt,
    };
}

// ───────────────────────── 本地 POC 模板 ─────────────────────────

/** 内置的验证模板：都是「填目标 + 判定方式就能跑」的骨架，不含任何现成的攻击载荷 */
export const BUILTIN_POCS = [
    {
        id: 'builtin-replay-diff', name: '授权重放与差异比对', lang: 'python', tags: ['replay', 'diff', 'verify', 'idor'], severity: 'info',
        description: '对同一个接口用两种身份（或无身份）各发一次，比较状态码 / 长度 / 正文哈希：越权、未授权访问类问题的最小复现骨架。',
        script: `#!/usr/bin/env python3
"""用法: python poc.py <url> <cookieA> <cookieB|->   （- 表示不带身份）
成功判定见 vulnerable 那一行，按实际情况改。"""
import hashlib, sys, urllib.request

def fetch(url, cookie):
    req = urllib.request.Request(url)
    if cookie and cookie != "-":
        req.add_header("Cookie", cookie)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            body = r.read()
            return r.status, hashlib.sha256(body).hexdigest()[:16], len(body)
    except urllib.error.HTTPError as e:
        return e.code, "-", 0

url, a, b = sys.argv[1], sys.argv[2], sys.argv[3]
sa, ha, la = fetch(url, a)
sb, hb, lb = fetch(url, b)
print(f"A: {sa} {la}B {ha}\\nB: {sb} {lb}B {hb}")
vulnerable = sb == 200 and hb == ha   # <-- 按漏洞改判定
print("VULNERABLE" if vulnerable else "NOT REPRODUCED")
sys.exit(0 if vulnerable else 1)
`,
    },
    {
        id: 'builtin-error-injection', name: '报错型注入探测', lang: 'python', tags: ['sqli', 'error', 'detect'], severity: 'info',
        description: '把几条测试值送进一个参数，按数据库报错特征判定（只发列表里的几条，不爆破）。',
        script: `#!/usr/bin/env python3
"""用法: python poc.py "<带 PARAM 占位的 url>"   成功判定: 任一响应命中 DB_ERR 里的报错特征。"""
import re, sys, urllib.parse, urllib.request

url = sys.argv[1]
payloads = ["'", '"', ")", "' OR '1'='1"]   # 按参数位置改
DB_ERR = re.compile(r"you have an error in your sql syntax|unclosed quotation mark|ORA-\\d{5}|PG::\\w+Error|OLE DB Provider|SQLite3?::|Warning: mysqli", re.I)
for p in payloads:
    u = url.replace("PARAM", urllib.parse.quote(p))
    try:
        with urllib.request.urlopen(u, timeout=10) as r:
            body = r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
    hit = DB_ERR.search(body)
    print(f"{p!r}: {'HIT ' + hit.group(0) if hit else 'no error signature'}")
    if hit:
        sys.exit(0)
sys.exit(1)
`,
    },
    {
        id: 'builtin-reflection', name: '回显 / 反射检测', lang: 'python', tags: ['xss', 'ssti', 'reflect', 'detect'], severity: 'info',
        description: '送一个唯一标记，看它是否原样出现在响应里（反射型 XSS / 模板注入的第一步）。',
        script: `#!/usr/bin/env python3
"""用法: python poc.py "<带 MARK 占位的 url>"   成功判定: 标记出现在响应正文里。"""
import sys, urllib.parse, urllib.request

MARK = "zs9q7x"
u = sys.argv[1].replace("MARK", urllib.parse.quote(MARK))
try:
    with urllib.request.urlopen(u, timeout=10) as r:
        body = r.read().decode("utf-8", "replace")
except urllib.error.HTTPError as e:
    body = e.read().decode("utf-8", "replace")
print("REFLECTED" if MARK in body else "NOT REFLECTED", f"({len(body)}B)")
sys.exit(0 if MARK in body else 1)
`,
    },
    {
        id: 'builtin-curl-grep', name: 'curl 单请求验证', lang: 'bash', tags: ['curl', 'verify', 'replay'], severity: 'info',
        description: '一条 curl 发请求并按特征字符串判定，适合把一条已验证的请求固化成可重放的命令。',
        script: `#!/usr/bin/env bash
# 用法: ./poc.sh <url>   成功判定: 响应里出现 EXPECT 里的内容（按漏洞改）
set -u
URL="$1"
EXPECT='"role":"admin"'
BODY=$(curl -sk --max-time 10 "$URL")
echo "$BODY" | head -c 600; echo
if grep -qF "$EXPECT" <<<"$BODY"; then echo VULNERABLE; exit 0; else echo "NOT REPRODUCED"; exit 1; fi
`,
    },
    {
        id: 'builtin-timing', name: '时间盲注单点验证', lang: 'python', tags: ['blind', 'timing', 'sqli', 'verify'], severity: 'info',
        description: '只发「基线 + 一条延时载荷」各一次，比较耗时：时间盲注的最小验证（不要循环刷）。载荷按数据库类型自己写。',
        script: `#!/usr/bin/env python3
"""用法: python poc.py "<带 PAYLOAD 占位的 url>" "<延时载荷>"   成功判定: 延时请求比基线慢 ≥ 3 秒。"""
import sys, time, urllib.parse, urllib.request

def timed(u):
    t = time.time()
    try:
        urllib.request.urlopen(u, timeout=30).read()
    except Exception:
        pass
    return time.time() - t

url, payload = sys.argv[1], urllib.parse.quote(sys.argv[2], safe="")
base = timed(url.replace("PAYLOAD", "1"))
slow = timed(url.replace("PAYLOAD", payload))
print(f"baseline {base:.2f}s / payload {slow:.2f}s")
vulnerable = slow - base >= 3
print("VULNERABLE" if vulnerable else "NOT REPRODUCED")
sys.exit(0 if vulnerable else 1)
`,
    },
];
/** 本机 nuclei 模板目录（只读检索用）：常见位置，存在哪个用哪个 */
// 数据目录下的 nuclei-templates 也算：没设 SOLO_HOME（默认 ~/.solo）时以前漏掉这一处
export function nucleiTemplateDirs(env = process.env, home = PATHS.home) {
    return [...new Set([env.NUCLEI_TEMPLATES, env.NUCLEI_TEMPLATES_DIR, path.join(os.homedir(), 'nuclei-templates'), env.SOLO_HOME ? path.join(env.SOLO_HOME, 'nuclei-templates') : '', home ? path.join(home, 'nuclei-templates') : ''].filter(Boolean))]
        .filter(d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}
const nucleiId = (file, dir) => path.relative(dir, file).split(path.sep).join('/').replace(/\.ya?ml$/, '');
/** 模板文件头部的 name / severity / tags（只读前 3KB，不整份解析） */
export function nucleiMeta(file) {
    let head = '';
    try {
        const fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(3000);
        head = buf.subarray(0, fs.readSync(fd, buf, 0, 3000, null)).toString('utf8');
        fs.closeSync(fd);
    }
    catch { }
    const tagList = /^([ \t]*)tags:[ \t]*\n((?:\1[ \t]+-[ \t]*.+,?\n?)+)/m.exec(head)?.[2];
    const tagInline = tagList ? '' : (/^[ \t]*tags:[ \t]*(.+)$/m.exec(head)?.[1] ?? '');
    const id = text(/^[ \t]*id:[ \t]*(.+)$/m.exec(head)?.[1]).replace(/^["']|["']$/g, '');
    return {
        // 模板的规范编号是文件里的 id:（通常与文件名相同）；不像编号的（带空格、路径）就当没有
        id: /^[\w.-]+$/.test(id) ? id : '',
        name: text(/^[ \t]*name:[ \t]*(.+)$/m.exec(head)?.[1]).replace(/^["']|["']$/g, ''),
        severity: (/^[ \t]*severity:[ \t]*(\w+)/m.exec(head)?.[1] ?? 'info').toLowerCase(),
        tags: (tagList ? [...tagList.matchAll(/^\s*-\s*(.+?)\s*,?$/gm)].flatMap(m => m[1].split(/[,\s]+/)) : tagInline.split(/[,\s]+/)).map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean).slice(0, 12),
    };
}
/**
 * 检索本地 POC：① 漏洞中枢沉淀的复现脚本（sentinel/pocs/，带漏洞标题 / 严重度）；② 内置验证模板；③ 本机 nuclei 模板（按 id / 名字 / 标签 / CVE）。
 * q 是子串（不分大小写），一次搜一个词；tag 精确匹配标签；severity 过滤。
 */
export function searchPocs({ home, q, tag, severity, limit = 20, templateDirs } = {}) {
    const needle = text(q).toLowerCase(), wantTag = text(tag).toLowerCase(), sev = text(severity).toLowerCase();
    const hits = [];
    const vulns = loadJsonList(vulnsFile(home)).list;
    const ok = (hay, tags, s) => (!needle || hay.toLowerCase().includes(needle)) && (!wantTag || tags.includes(wantTag)) && (!sev || s === sev);
    try {
        for (const f of fs.readdirSync(pocsDir(home))) {
            if (!/\.(?:py|sh|ps1|bat|js|pl|php|http|sql|txt)$/i.test(f))
                continue;
            const v = vulns.find(x => text(x?.id) === f.replace(/\.[^.]+$/, ''));
            const tags = ['sedimented', text(v?.pocLang) || path.extname(f).slice(1)];
            const s = text(v?.severity) || 'info';
            if (!ok(`${f} ${text(v?.title)} ${text(v?.target)}`, tags, s))
                continue;
            hits.push({ id: `poc:${f}`, name: text(v?.title) || f, source: '漏洞中枢沉淀', severity: s, lang: text(v?.pocLang) || path.extname(f).slice(1), tags, file: path.join(pocsDir(home), f), target: text(v?.target), match: 2 });
        }
    }
    catch { }
    for (const t of BUILTIN_POCS)
        if (ok(`${t.id} ${t.name} ${t.tags.join(' ')}`, t.tags, t.severity))
            hits.push({ ...t, source: '内置验证模板', match: 1 });
    const seen = new Set();
    for (const d of templateDirs ?? nucleiTemplateDirs()) {
        const stack = [d];
        for (let n = 0; stack.length && n < 8000; n++) {
            const cur = stack.pop();
            let entries;
            try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
            for (const e of entries) {
                const p = path.join(cur, e.name);
                if (e.isDirectory()) {
                    stack.push(p);
                    continue;
                }
                if (!/\.ya?ml$/.test(e.name))
                    continue;
                const meta = nucleiMeta(p);
                // 编号用模板里的 id:（目录前缀留着，免得不同目录下重名）；没写 id: 就用相对路径
                const rel = nucleiId(p, d);
                const id = meta.id && path.posix.basename(rel) !== meta.id ? `${rel.slice(0, rel.lastIndexOf('/') + 1)}${meta.id}` : rel;
                if (seen.has(id))
                    continue;
                seen.add(id);
                if (!ok(`${id} ${meta.name} ${meta.tags.join(' ')}`, meta.tags, meta.severity))
                    continue;
                hits.push({ id, name: meta.name || id, source: 'nuclei 模板', dir: d, severity: meta.severity, tags: meta.tags, file: p, match: needle && id.toLowerCase().includes(needle) ? 3 : 1 });
            }
        }
    }
    return hits.sort((a, b) => b.match - a.match).slice(0, Math.min(100, Math.max(1, Number(limit) || 20)));
}
/** 读模板正文（最多 8 个一批，每个截到 maxChars）。ids 用 searchPocs 返回的 id，found 是那次检索得到的 id → 文件路径 */
export function readPocs(ids, { maxChars = 12_000 } = {}, found = new Map()) {
    const items = [], missing = [];
    for (const id of (Array.isArray(ids) ? ids : []).map(text).filter(Boolean).slice(0, 8)) {
        const builtin = BUILTIN_POCS.find(t => t.id === id);
        let content = builtin?.script ?? null;
        if (!builtin && found.has(id))
            try { content = fs.readFileSync(found.get(id), 'utf8'); } catch { }
        if (content === null)
            missing.push(id);
        else
            items.push({ id, content: content.length > maxChars ? `${content.slice(0, maxChars)}\n…（已截断，共 ${content.length} 字符）` : content });
    }
    return { items, missing };
}
