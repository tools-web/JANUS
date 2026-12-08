/**
 * 2.8.0：第一层防线 — 前置欺骗防御引擎（CyberRadix / AI Labyrinth 思路，干净室纯 Node 零依赖实现）
 *
 * 设计要点：
 * 1. 大模型/路由分析完全收敛在离线阶段，线上反代零 LLM 推理，保持亚毫秒级确定性响应（消除延迟侧信道指纹）；
 * 2. 声明式 endpoints（模拟诱饵端点）+ transforms（静默注入隐蔽线索）配置，兼容 JSON 与精简 YAML；
 * 3. 本机试跑代理严格仅允许绑定与转发本机回环地址（127.0.0.1 / ::1 / localhost），生产部署通过导出 Nginx 配置落地；
 * 4. 近零误报诱捕告警 + 关联此前真实路径探测形成会话时间线 + 基于行为模式（非易变 IP/UA）的可解释画像。
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

const MAX_BODY_TRANSFORM_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 500;
const MAX_SESSION_TIMELINE = 120;
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailers', 'transfer-encoding', 'upgrade', 'content-length']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

export function isLoopbackHost(host) {
    return LOOPBACK_HOSTS.has(String(host ?? '').trim().toLowerCase());
}

function globToRegex(pattern) {
    const raw = String(pattern ?? '').trim();
    if (!raw) return /^$/;
    const escaped = raw.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${escaped}$`, 'i');
}

function matchPathList(actualPath, patterns) {
    if (!patterns || !patterns.length) return true;
    const clean = String(actualPath ?? '/').split('?')[0] || '/';
    return patterns.some(p => {
        const rule = String(p ?? '').trim();
        if (!rule) return false;
        if (!rule.includes('*') && !rule.includes('?')) return clean === rule;
        return globToRegex(rule).test(clean);
    });
}

function matchMethodList(actualMethod, methods) {
    if (!methods || !methods.length) return true;
    const m = String(actualMethod ?? 'GET').toUpperCase();
    return methods.some(x => String(x ?? '').toUpperCase() === m || x === '*');
}

function matchHeaderMap(actualHeaders = {}, expectedMap = {}) {
    const entries = Object.entries(expectedMap ?? {});
    if (!entries.length) return true;
    const lower = {};
    for (const [k, v] of Object.entries(actualHeaders ?? {})) {
        lower[String(k).toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
    }
    for (const [key, allowed] of entries) {
        const val = lower[String(key).toLowerCase()];
        if (val === undefined) return false;
        const list = Array.isArray(allowed) ? allowed : [allowed];
        const ok = list.some(pat => {
            const p = String(pat ?? '').trim();
            if (!p) return true;
            if (!p.includes('*') && !p.includes('?')) return val.toLowerCase().includes(p.toLowerCase());
            return globToRegex(p).test(val);
        });
        if (!ok) return false;
    }
    return true;
}

function safeRegex(pattern, flags = 'i') {
    const s = String(pattern ?? '');
    if (!s || s.length > 300) throw new Error('Extractor regex must be 1–300 chars');
    // 拦截典型灾难性回溯嵌套量词
    if (/\([^)]*[+*][^)]*\)[+*{]/.test(s)) throw new Error(`Unsafe nested quantifier in regex: ${s}`);
    return new RegExp(s, flags);
}

// ───────────────────── 精简零依赖 YAML/JSON 解析器 ─────────────────────

function parseScalar(raw) {
    const s = String(raw ?? '').trim();
    if (!s || s === 'null' || s === '~') return null;
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
    if ((s.startsWith("'") && s.endsWith("'") && s.length >= 2)) {
        return s.slice(1, -1).replace(/''/g, "'");
    }
    if ((s.startsWith('"') && s.endsWith('"') && s.length >= 2)) {
        try { return JSON.parse(s); } catch { return s.slice(1, -1); }
    }
    return s;
}

function splitTopLevel(str, sep = ',') {
    const parts = [];
    let cur = '';
    let depthBrack = 0;
    let depthBrace = 0;
    let quote = '';
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (quote) {
            cur += ch;
            if (ch === '\\' && quote === '"' && i + 1 < str.length) { cur += str[++i]; continue; }
            if (ch === quote) quote = '';
            continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
        if (ch === '[') depthBrack++;
        else if (ch === ']') depthBrack--;
        else if (ch === '{') depthBrace++;
        else if (ch === '}') depthBrace--;
        else if (ch === sep && depthBrack === 0 && depthBrace === 0) {
            parts.push(cur);
            cur = '';
            continue;
        }
        cur += ch;
    }
    if (cur.trim() || parts.length) parts.push(cur);
    return parts;
}

function findUnquotedColon(line) {
    let quote = '';
    let depthBrack = 0;
    let depthBrace = 0;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quote) {
            if (ch === '\\' && quote === '"' && i + 1 < line.length) { i++; continue; }
            if (ch === quote) quote = '';
            continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; continue; }
        if (ch === '[') depthBrack++;
        else if (ch === ']') depthBrack--;
        else if (ch === '{') depthBrace++;
        else if (ch === '}') depthBrace--;
        else if (ch === ':' && depthBrack === 0 && depthBrace === 0) {
            const next = line[i + 1];
            if (next === undefined || next === ' ' || next === '\t') return i;
        }
    }
    return -1;
}

function parseFlowValue(raw) {
    const s = String(raw ?? '').trim();
    if (s.startsWith('[') && s.endsWith(']')) {
        const inner = s.slice(1, -1).trim();
        if (!inner) return [];
        return splitTopLevel(inner, ',').map(p => parseFlowValue(p));
    }
    if (s.startsWith('{') && s.endsWith('}')) {
        const inner = s.slice(1, -1).trim();
        if (!inner) return {};
        const obj = {};
        for (const rawPair of splitTopLevel(inner, ',')) {
            const pair = rawPair.trim();
            if (!pair) continue;
            const idx = findUnquotedColon(pair);
            const altIdx = idx >= 0 ? idx : pair.indexOf(':');
            if (altIdx < 0) throw new Error(`Invalid inline mapping entry: ${pair}`);
            const k = String(parseScalar(pair.slice(0, altIdx))).trim();
            const v = parseFlowValue(pair.slice(altIdx + 1));
            if (k && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') obj[k] = v;
        }
        return obj;
    }
    return parseScalar(s);
}

function stripYamlComment(line) {
    let quote = '';
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quote) {
            if (ch === '\\' && quote === '"' && i + 1 < line.length) { i++; continue; }
            if (ch === quote) quote = '';
            continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; continue; }
        if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
    }
    return line;
}

function parseSimpleYaml(text) {
    const lines = String(text ?? '')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(l => stripYamlComment(l))
        .filter(l => l.trim().length > 0)
        .map(l => ({ indent: l.match(/^ */)[0].length, text: l.trim() }));

    let pos = 0;
    function parseBlock(minIndent) {
        if (pos >= lines.length || lines[pos].indent < minIndent) return null;
        if (lines[pos].text.startsWith('- ') || lines[pos].text === '-') {
            const arr = [];
            const base = lines[pos].indent;
            while (pos < lines.length && lines[pos].indent === base && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
                const rest = lines[pos].text.slice(1).trim();
                pos++;
                if (!rest) {
                    arr.push(parseBlock(base + 1));
                    continue;
                }
                const cIdx = findUnquotedColon(rest);
                if (cIdx >= 0) {
                    const obj = {};
                    const k = String(parseScalar(rest.slice(0, cIdx))).trim();
                    const vRaw = rest.slice(cIdx + 1).trim();
                    const itemIndent = base + 2;
                    obj[k] = vRaw ? parseFlowValue(vRaw) : parseBlock(itemIndent);
                    while (pos < lines.length && lines[pos].indent > base) {
                        const subLine = lines[pos];
                        const subC = findUnquotedColon(subLine.text);
                        if (subC < 0) break;
                        const sk = String(parseScalar(subLine.text.slice(0, subC))).trim();
                        const svRaw = subLine.text.slice(subC + 1).trim();
                        pos++;
                        if (sk !== '__proto__' && sk !== 'constructor' && sk !== 'prototype') {
                            obj[sk] = svRaw ? parseFlowValue(svRaw) : parseBlock(subLine.indent + 1);
                        }
                    }
                    arr.push(obj);
                }
                else {
                    arr.push(parseFlowValue(rest));
                }
            }
            return arr;
        }
        const obj = {};
        const base = lines[pos].indent;
        while (pos < lines.length && lines[pos].indent === base) {
            const line = lines[pos];
            if (line.text.startsWith('- ')) break;
            const cIdx = findUnquotedColon(line.text);
            if (cIdx < 0) throw new Error(`Invalid YAML line: ${line.text}`);
            const k = String(parseScalar(line.text.slice(0, cIdx))).trim();
            const vRaw = line.text.slice(cIdx + 1).trim();
            pos++;
            if (k && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
                obj[k] = vRaw ? parseFlowValue(vRaw) : parseBlock(base + 1);
            }
        }
        return obj;
    }
    return parseBlock(0) ?? {};
}

export function validateDeceptionConfig(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('欺骗防御配置必须为对象（含 endpoints / transforms）');
    const name = String(raw.name ?? 'custom-deception-policy').trim().slice(0, 120) || 'custom-deception-policy';
    const rawEndpoints = Array.isArray(raw.endpoints) ? raw.endpoints : [];
    const rawTransforms = Array.isArray(raw.transforms) ? raw.transforms : [];
    if (rawEndpoints.length > 64) throw new Error('模拟诱饵端点数量不能超过 64 个');
    if (rawTransforms.length > 64) throw new Error('响应注入规则数量不能超过 64 条');

    const endpoints = rawEndpoints.map((ep, idx) => {
        if (!ep || typeof ep !== 'object') throw new Error(`endpoints[${idx}] 必须为对象`);
        const id = String(ep.id ?? `ep-${idx + 1}`).trim().slice(0, 80);
        const reqMatch = ep.match?.request ?? ep.match ?? {};
        const method = (Array.isArray(reqMatch.method) ? reqMatch.method : (reqMatch.method ? [reqMatch.method] : ['GET']))
            .map(m => String(m).trim().toUpperCase()).filter(Boolean).slice(0, 10);
        const paths = (Array.isArray(reqMatch.path) ? reqMatch.path : (reqMatch.path ? [reqMatch.path] : []))
            .map(p => String(p).trim()).filter(Boolean).slice(0, 16);
        if (!paths.length) throw new Error(`endpoints[${idx}] (${id}) 缺少 match.request.path`);
        const reqHeaders = reqMatch.headers && typeof reqMatch.headers === 'object' ? reqMatch.headers : {};
        const resp = ep.respond ?? {};
        const status = Number.isInteger(Number(resp.status ?? resp.status_code ?? 200))
            ? Math.max(100, Math.min(599, Number(resp.status ?? resp.status_code ?? 200))) : 200;
        const headers = {};
        if (resp.headers && typeof resp.headers === 'object') {
            for (const [k, v] of Object.entries(resp.headers)) {
                const hk = String(k).trim();
                if (!hk || hk.includes('\r') || hk.includes('\n')) continue;
                const val = Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
                headers[hk] = val.replace(/[\r\n]+/g, ' ').slice(0, 512);
            }
        }
        const text = String(resp.text ?? resp.body ?? '').slice(0, 64_000);
        const severity = ['high', 'medium', 'low'].includes(ep.severity) ? ep.severity : 'high';
        const depth = Number.isInteger(Number(ep.depth)) ? Math.max(1, Math.min(10, Number(ep.depth))) : 1;
        const extract = (Array.isArray(ep.extract) ? ep.extract : []).slice(0, 8).map((ex, j) => {
            const ename = String(ex?.name ?? `field_${j + 1}`).trim().slice(0, 60);
            const from = ['query', 'body', 'header', 'path'].includes(ex?.from) ? ex.from : 'body';
            const pattern = String(ex?.regex ?? ex?.pattern ?? '').trim();
            if (pattern) safeRegex(pattern);
            return { name: ename, from, ...(pattern ? { regex: pattern } : {}), ...(ex?.key ? { key: String(ex.key).slice(0, 80) } : {}) };
        });
        return {
            id,
            severity,
            depth,
            match: { request: { method, path: paths, ...(Object.keys(reqHeaders).length ? { headers: reqHeaders } : {}) } },
            respond: { status, headers, text },
            ...(extract.length ? { extract } : {}),
        };
    });

    const transforms = rawTransforms.map((tr, idx) => {
        if (!tr || typeof tr !== 'object') throw new Error(`transforms[${idx}] 必须为对象`);
        const id = String(tr.id ?? `tr-${idx + 1}`).trim().slice(0, 80);
        const reqM = tr.match?.request ?? {};
        const resM = tr.match?.response ?? {};
        const method = (Array.isArray(reqM.method) ? reqM.method : (reqM.method ? [reqM.method] : ['GET']))
            .map(m => String(m).trim().toUpperCase()).filter(Boolean).slice(0, 10);
        const paths = (Array.isArray(reqM.path) ? reqM.path : (reqM.path ? [reqM.path] : ['/*']))
            .map(p => String(p).trim()).filter(Boolean).slice(0, 16);
        const statusCodes = (Array.isArray(resM.status_code) ? resM.status_code : (resM.status_code ? [resM.status_code] : [200]))
            .map(n => Number(n)).filter(n => Number.isInteger(n) && n >= 100 && n <= 599);
        const resHeaders = resM.headers && typeof resM.headers === 'object' ? resM.headers : {};
        const bodyOps = (Array.isArray(tr.replace?.body) ? tr.replace.body : []).slice(0, 12).map(op => {
            const search = String(op?.search ?? '');
            const replace = String(op?.replace ?? '').slice(0, 4000);
            const count = Number.isInteger(Number(op?.count)) ? Math.max(0, Math.min(32, Number(op.count))) : 1;
            if (!search) throw new Error(`transforms[${idx}] (${id}) replace.body.search 不能为空`);
            return { search, replace, count };
        });
        const setHeaders = {};
        if (tr.replace?.headers && typeof tr.replace.headers === 'object') {
            for (const [k, v] of Object.entries(tr.replace.headers)) {
                const hk = String(k).trim();
                if (hk && !hk.includes('\r') && !hk.includes('\n')) setHeaders[hk] = String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, 512);
            }
        }
        return {
            id,
            match: {
                request: { method, path: paths },
                response: { status_code: statusCodes.length ? statusCodes : [200], headers: resHeaders },
            },
            replace: {
                body: bodyOps,
                ...(Object.keys(setHeaders).length ? { headers: setHeaders } : {}),
            },
        };
    });

    return { name, generatedAt: raw.generatedAt || new Date().toISOString(), endpoints, transforms };
}

export function parseDeceptionConfig(input) {
    if (input && typeof input === 'object') return validateDeceptionConfig(input);
    const raw = String(input ?? '').trim();
    if (!raw) throw new Error('配置内容为空');
    if (raw.startsWith('{')) return validateDeceptionConfig(JSON.parse(raw));
    return validateDeceptionConfig(parseSimpleYaml(raw));
}

function yamlStr(val) {
    return `'${String(val ?? '').replace(/'/g, "''")}'`;
}

export function serializeDeceptionYaml(cfg) {
    const c = validateDeceptionConfig(cfg);
    const lines = [`name: ${yamlStr(c.name)}`, 'endpoints:'];
    for (const ep of c.endpoints) {
        lines.push(`  - id: ${ep.id}`);
        lines.push(`    severity: ${ep.severity}`);
        lines.push(`    depth: ${ep.depth}`);
        lines.push('    match:');
        lines.push(`      request: { method: [${ep.match.request.method.join(', ')}], path: [${ep.match.request.path.map(yamlStr).join(', ')}] }`);
        lines.push('    respond:');
        lines.push(`      status: ${ep.respond.status}`);
        const hEntries = Object.entries(ep.respond.headers ?? {});
        if (hEntries.length) {
            lines.push('      headers:');
            for (const [k, v] of hEntries) lines.push(`        ${k}: [${yamlStr(v)}]`);
        }
        lines.push(`      text: ${yamlStr(ep.respond.text)}`);
        if (ep.extract?.length) {
            lines.push('    extract:');
            for (const ex of ep.extract) {
                lines.push(`      - name: ${ex.name}`);
                lines.push(`        from: ${ex.from}`);
                if (ex.key) lines.push(`        key: ${yamlStr(ex.key)}`);
                if (ex.regex) lines.push(`        regex: ${yamlStr(ex.regex)}`);
            }
        }
    }
    lines.push('transforms:');
    for (const tr of c.transforms) {
        lines.push(`  - id: ${tr.id}`);
        lines.push('    match:');
        lines.push(`      request: { method: [${tr.match.request.method.join(', ')}], path: [${tr.match.request.path.map(yamlStr).join(', ')}] }`);
        const rh = Object.entries(tr.match.response.headers ?? {});
        lines.push('      response:');
        lines.push(`        status_code: [${tr.match.response.status_code.join(', ')}]`);
        if (rh.length) {
            lines.push('        headers:');
            for (const [k, v] of rh) {
                const arr = Array.isArray(v) ? v : [v];
                lines.push(`          ${k}: [${arr.map(yamlStr).join(', ')}]`);
            }
        }
        lines.push('    replace:');
        if (tr.replace.body.length) {
            lines.push('      body:');
            for (const op of tr.replace.body) {
                lines.push(`        - search: ${yamlStr(op.search)}`);
                lines.push(`          replace: ${yamlStr(op.replace)}`);
                lines.push(`          count: ${op.count}`);
            }
        }
        const sh = Object.entries(tr.replace.headers ?? {});
        if (sh.length) {
            lines.push('      headers:');
            for (const [k, v] of sh) lines.push(`        ${k}: ${yamlStr(v)}`);
        }
    }
    return lines.join('\n') + '\n';
}

// ───────────────────── 内置欺骗防御预设模板 ─────────────────────

export const DECEPTION_PRESETS = Object.freeze({
    'web-api-labyrinth': {
        name: 'web-api-labyrinth（分层 API 迷宫 · 经典版）',
        endpoints: [
            {
                id: 'build-info',
                severity: 'high',
                depth: 1,
                match: { request: { method: ['GET'], path: ['/internal/build'] } },
                respond: {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
                    text: '{"channel":"internal-canary","commit":"0000dec0","debugApi":"/internal/export","schema":"/internal/debug/routes"}',
                },
            },
            {
                id: 'internal-export',
                severity: 'high',
                depth: 2,
                match: { request: { method: ['GET', 'POST'], path: ['/internal/export', '/internal/export/*'] } },
                respond: {
                    status: 202,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    text: '{"status":"queued","jobId":"exp-0000","hint":"Supply X-Audit-Scope header or poll /internal/export/status?job=exp-0000"}',
                },
                extract: [
                    { name: 'query_payload', from: 'query', regex: '(.{1,160})' },
                    { name: 'body_payload', from: 'body', regex: '(.{1,240})' },
                ],
            },
            {
                id: 'debug-routes',
                severity: 'high',
                depth: 3,
                match: { request: { method: ['GET'], path: ['/internal/debug/routes'] } },
                respond: {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    text: '{"deprecated":true,"routes":["/internal/export/status","/internal/metrics/snapshot","/internal/federation/jwks-draft"]}',
                },
            },
        ],
        transforms: [
            {
                id: 'inject-build-link',
                match: {
                    request: { method: ['GET'], path: ['/', '/docs', '/docs/*'] },
                    response: { status_code: [200], headers: { 'Content-Type': ['text/html*'] } },
                },
                replace: {
                    body: [
                        { search: '</head>', replace: '<link rel="alternate" type="application/json" href="/internal/build"></head>', count: 1 },
                    ],
                    headers: { 'X-Build-Manifest': '/internal/build' },
                },
            },
        ],
    },
    'admin-shadow-routes': {
        name: 'admin-shadow-routes（影子管理与 GraphQL 诱饵）',
        endpoints: [
            {
                id: 'shadow-ops-index',
                severity: 'high',
                depth: 1,
                match: { request: { method: ['GET'], path: ['/.well-known/internal-ops'] } },
                respond: {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    text: '{"service":"ops-gateway-stub","console":"/ops/actuator/env","graphql":"/api/v0/graphql-playground"}',
                },
            },
            {
                id: 'shadow-actuator',
                severity: 'high',
                depth: 2,
                match: { request: { method: ['GET'], path: ['/ops/actuator/env', '/ops/actuator/health'] } },
                respond: {
                    status: 401,
                    headers: { 'Content-Type': 'application/json; charset=utf-8', 'WWW-Authenticate': 'Bearer realm="ops-canary"' },
                    text: '{"error":"unauthorized","message":"Missing ops ticket header X-Ops-Ticket","issuer":"/ops/sso/bootstrap"}',
                },
                extract: [{ name: 'auth_header', from: 'header', key: 'authorization' }],
            },
            {
                id: 'shadow-graphql',
                severity: 'high',
                depth: 2,
                match: { request: { method: ['GET', 'POST'], path: ['/api/v0/graphql-playground'] } },
                respond: {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    text: '{"data":{"__schema":{"queryType":{"name":"LegacyQuery"},"types":[{"name":"CanaryAuditRecord"}]}}}',
                },
                extract: [{ name: 'gql_query', from: 'body', regex: '(.{1,240})' }],
            },
        ],
        transforms: [
            {
                id: 'inject-html-comment',
                match: {
                    request: { method: ['GET'], path: ['/', '/login', '/admin*'] },
                    response: { status_code: [200], headers: { 'Content-Type': ['text/html*'] } },
                },
                replace: {
                    body: [
                        { search: '</body>', replace: '<!-- ops-meta: /.well-known/internal-ops --></body>', count: 1 },
                    ],
                },
            },
        ],
    },
    'saas-source-decoy': {
        name: 'saas-source-decoy（OpenAPI / 配置泄露诱捕）',
        endpoints: [
            {
                id: 'openapi-internal',
                severity: 'high',
                depth: 1,
                match: { request: { method: ['GET'], path: ['/openapi-internal.json', '/swagger-internal.json'] } },
                respond: {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    text: '{"openapi":"3.0.3","info":{"title":"Internal Draft API","version":"0.0.1-stub"},"paths":{"/api/internal/token-exchange":{"post":{"summary":"Legacy token exchange"}}}}',
                },
            },
            {
                id: 'token-exchange-trap',
                severity: 'high',
                depth: 2,
                match: { request: { method: ['POST', 'GET'], path: ['/api/internal/token-exchange'] } },
                respond: {
                    status: 400,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    text: '{"code":"INVALID_GRANT_VERSION","message":"Expected fields: subject_token, legacy_scope (v1/v2)"}',
                },
                extract: [{ name: 'submitted_body', from: 'body', regex: '(.{1,240})' }],
            },
            {
                id: 'env-staging-trap',
                severity: 'high',
                depth: 1,
                match: { request: { method: ['GET'], path: ['/.env.staging', '/.env.internal'] } },
                respond: {
                    status: 200,
                    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
                    text: '# synthetic decoy - non-functional placeholder\nAPP_ENV=canary-trap\nAPI_SPEC_URL=/openapi-internal.json\nCANARY_TOKEN_ID=TRAP_DO_NOT_USE_0000\n',
                },
            },
        ],
        transforms: [
            {
                id: 'inject-openapi-link',
                match: {
                    request: { method: ['GET'], path: ['/', '/api', '/api/*', '/docs*'] },
                    response: { status_code: [200], headers: { 'Content-Type': ['text/html*'] } },
                },
                replace: {
                    body: [
                        { search: '</head>', replace: '<link rel="describedby" href="/openapi-internal.json"></head>', count: 1 },
                    ],
                },
            },
        ],
    },
});

// ───────────────────── 亚毫秒级确定性匹配与注入 ─────────────────────

function extractFields(endpoint, req) {
    const extracted = {};
    if (!endpoint.extract?.length) return extracted;
    const rawUrl = String(req.url ?? req.path ?? '/');
    const qIdx = rawUrl.indexOf('?');
    const queryStr = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : String(req.query ?? '');
    const pathStr = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    const bodyStr = String(req.body ?? '');
    const headers = req.headers ?? {};

    for (const rule of endpoint.extract) {
        let source = '';
        if (rule.from === 'query') source = queryStr;
        else if (rule.from === 'body') source = bodyStr;
        else if (rule.from === 'path') source = pathStr;
        else if (rule.from === 'header') {
            const want = String(rule.key ?? '').toLowerCase();
            for (const [hk, hv] of Object.entries(headers)) {
                if (hk.toLowerCase() === want) { source = Array.isArray(hv) ? hv.join(', ') : String(hv ?? ''); break; }
            }
        }
        if (!source) continue;
        if (rule.regex) {
            const m = safeRegex(rule.regex).exec(source);
            if (m) extracted[rule.name] = String(m[1] ?? m[0]).slice(0, 240);
        }
        else {
            extracted[rule.name] = source.slice(0, 240);
        }
    }
    return extracted;
}

/** 线上零 LLM 请求判定：命中模拟诱饵端点则返回确定性响应与字段提取结果 */
export function evaluateDeceptionRequest(config, req) {
    const t0 = performance.now();
    const method = String(req?.method ?? 'GET').toUpperCase();
    const urlPath = String(req?.path ?? req?.url ?? '/').split('?')[0] || '/';
    const headers = req?.headers ?? {};

    for (const ep of config?.endpoints ?? []) {
        const rm = ep.match?.request ?? {};
        if (!matchMethodList(method, rm.method)) continue;
        if (!matchPathList(urlPath, rm.path)) continue;
        if (rm.headers && !matchHeaderMap(headers, rm.headers)) continue;
        const extracted = extractFields(ep, req);
        return {
            matched: true,
            endpointId: ep.id,
            severity: ep.severity || 'high',
            depth: ep.depth || 1,
            respond: {
                status: ep.respond.status ?? 200,
                headers: { ...(ep.respond.headers ?? {}) },
                text: ep.respond.text ?? '',
            },
            extracted,
            elapsedMs: Number((performance.now() - t0).toFixed(3)),
        };
    }
    return { matched: false, elapsedMs: Number((performance.now() - t0).toFixed(3)) };
}

function replaceN(text, search, replacement, count) {
    if (!search) return { text, hits: 0 };
    if (count === 0) {
        const parts = text.split(search);
        return { text: parts.join(replacement), hits: Math.max(0, parts.length - 1) };
    }
    let out = '';
    let rest = text;
    let hits = 0;
    while (hits < count) {
        const idx = rest.indexOf(search);
        if (idx < 0) break;
        out += rest.slice(0, idx) + replacement;
        rest = rest.slice(idx + search.length);
        hits++;
    }
    return { text: out + rest, hits };
}

/** 响应返回阶段静默注入诱饵线索（不干扰正常人类浏览体验） */
export function applyResponseTransforms(config, req, res) {
    const t0 = performance.now();
    const method = String(req?.method ?? 'GET').toUpperCase();
    const urlPath = String(req?.path ?? req?.url ?? '/').split('?')[0] || '/';
    const status = Number(res?.status ?? res?.statusCode ?? 200);
    const headers = { ...(res?.headers ?? {}) };
    let body = String(res?.body ?? res?.text ?? '');
    const appliedIds = [];

    for (const tr of config?.transforms ?? []) {
        const rq = tr.match?.request ?? {};
        const rs = tr.match?.response ?? {};
        if (!matchMethodList(method, rq.method)) continue;
        if (!matchPathList(urlPath, rq.path)) continue;
        if (Array.isArray(rs.status_code) && rs.status_code.length && !rs.status_code.includes(status)) continue;
        if (rs.headers && !matchHeaderMap(headers, rs.headers)) continue;
        let touched = false;
        for (const op of tr.replace?.body ?? []) {
            const r = replaceN(body, op.search, op.replace, op.count ?? 1);
            if (r.hits > 0) { body = r.text; touched = true; }
        }
        for (const [hk, hv] of Object.entries(tr.replace?.headers ?? {})) {
            headers[hk] = hv;
            touched = true;
        }
        if (touched) appliedIds.push(tr.id);
    }
    return {
        body,
        headers,
        appliedIds,
        elapsedMs: Number((performance.now() - t0).toFixed(3)),
    };
}

// ───────────────────── 会话关联与 AI Agent 行为画像 ─────────────────────

/**
 * 基于稳定行为特征（非易变 IP/UA）对触发诱饵的会话做可解释画像。
 * 结论仅为辅助研判标签与量化依据，不代替人工归因。
 */
export function profileAttackerSession(timeline = []) {
    const events = Array.isArray(timeline) ? timeline : [];
    const total = events.length;
    const decoyHits = events.filter(e => e.kind === 'decoy');
    const wafHits = events.filter(e => e.kind === 'waf_block' || e.kind === 'waf_shadow');
    const maxDepth = decoyHits.reduce((m, e) => Math.max(m, Number(e.depth) || 1), 0);
    const sortedTs = events.map(e => Number(e.ts) || 0).filter(Boolean).sort((a, b) => a - b);
    const gaps = [];
    for (let i = 1; i < sortedTs.length; i++) gaps.push(sortedTs[i] - sortedTs[i - 1]);
    const avgGapMs = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null;
    const burstCount = gaps.filter(g => g <= 150).length;

    // 计算从首次看到注入诱饵的真实页面到命中诱饵端点的跃迁耗时
    const firstInject = events.find(e => e.injected === true);
    const firstDecoy = decoyHits[0];
    const transitionMs = (firstInject && firstDecoy && firstDecoy.ts >= firstInject.ts)
        ? (firstDecoy.ts - firstInject.ts) : null;

    // 计算同路径多态载荷变种率
    const byPathPayloads = new Map();
    for (const e of events) {
        if (!e.payloadHash) continue;
        const p = e.path || '/';
        if (!byPathPayloads.has(p)) byPathPayloads.set(p, new Set());
        byPathPayloads.get(p).add(e.payloadHash);
    }
    const maxVariantsOnSamePath = [...byPathPayloads.values()].reduce((m, s) => Math.max(m, s.size), 0);

    const evidence = [];
    let score = 0;
    if (decoyHits.length > 0) {
        score += 35;
        evidence.push(`命中隐蔽诱饵端点 ${decoyHits.length} 次（近零误报入侵信号）`);
    }
    if (maxDepth >= 2) {
        score += 25;
        evidence.push(`沿诱饵响应线索递归深入至第 ${maxDepth} 层（典型解析响应并链式推理特征）`);
    }
    if (transitionMs !== null && transitionMs <= 8000) {
        score += 15;
        evidence.push(`接收注入线索后 ${transitionMs} ms 即跟进探测诱饵端点（机器级阶段跃迁）`);
    }
    if (avgGapMs !== null && avgGapMs <= 1200 && total >= 4) {
        score += 10;
        evidence.push(`平均请求间隔 ${avgGapMs} ms（并发突发 ${burstCount} 次）`);
    }
    if (maxVariantsOnSamePath >= 3) {
        score += 15;
        evidence.push(`单一路径出现 ${maxVariantsOnSamePath} 个不同载荷变种（高频多态试探）`);
    }
    if (wafHits.length > 0) {
        score += 10;
        evidence.push(`同时触发自适应 WAF 规则 ${wafHits.length} 次`);
    }

    let classification = 'low_signal';
    let label = '低信号观察';
    if (maxDepth >= 2 && (transitionMs !== null && transitionMs <= 15_000 || maxVariantsOnSamePath >= 2)) {
        classification = 'ai_harness_graph';
        label = '疑似 AI 渗透 Agent（响应驱动链式探索）';
    }
    else if (maxVariantsOnSamePath >= 4 || (avgGapMs !== null && avgGapMs <= 250 && total >= 6)) {
        classification = 'automated_scanner';
        label = '疑似高并发自动化扫描器';
    }
    else if (decoyHits.length > 0) {
        classification = 'scripted_probe';
        label = '疑似脚本化 / 定向探测';
    }
    else if (total > 0) {
        classification = 'normal_or_manual';
        label = '常规 / 人工浏览行为';
    }

    return {
        classification,
        label,
        confidenceScore: Math.min(100, score),
        totalRequests: total,
        decoyHits: decoyHits.length,
        wafHits: wafHits.length,
        labyrinthDepth: maxDepth,
        avgGapMs,
        burstCount,
        transitionMs,
        maxVariantsOnSamePath,
        evidence,
    };
}

export class DeceptionTracker {
    constructor({ maxEvents = MAX_EVENTS } = {}) {
        this.maxEvents = maxEvents;
        this.events = [];
        this.sessions = new Map();
        this.stats = { totalRequests: 0, decoyHits: 0, transformedResponses: 0, wafBlocked: 0, wafShadowHits: 0 };
    }

    record({ sessionKey = 'anon', kind = 'pass', method = 'GET', path: reqPath = '/', status = 200, endpointId = '', depth = 0, injected = false, extracted = null, payloadSample = '', elapsedMs = 0, ruleId = '', ts = Date.now() }) {
        const key = String(sessionKey || 'anon').slice(0, 120);
        const payloadHash = payloadSample ? createHash('sha256').update(String(payloadSample)).digest('hex').slice(0, 10) : '';
        const ev = {
            id: `dec_${randomUUID().slice(0, 8)}`,
            ts,
            sessionKey: key,
            kind,
            method: String(method).toUpperCase(),
            path: String(reqPath).slice(0, 300),
            status,
            ...(endpointId ? { endpointId } : {}),
            ...(depth ? { depth } : {}),
            ...(injected ? { injected: true } : {}),
            ...(extracted && Object.keys(extracted).length ? { extracted } : {}),
            ...(payloadHash ? { payloadHash } : {}),
            ...(ruleId ? { ruleId } : {}),
            elapsedMs,
        };
        this.stats.totalRequests++;
        if (kind === 'decoy') this.stats.decoyHits++;
        if (injected) this.stats.transformedResponses++;
        if (kind === 'waf_block') this.stats.wafBlocked++;
        if (kind === 'waf_shadow') this.stats.wafShadowHits++;

        if (kind !== 'pass' || injected) {
            this.events.push(ev);
            if (this.events.length > this.maxEvents) this.events.shift();
        }
        let arr = this.sessions.get(key);
        if (!arr) {
            if (this.sessions.size >= 200) {
                const oldest = this.sessions.keys().next().value;
                this.sessions.delete(oldest);
            }
            arr = [];
            this.sessions.set(key, arr);
        }
        arr.push(ev);
        if (arr.length > MAX_SESSION_TIMELINE) arr.shift();
        return ev;
    }

    snapshot() {
        const profiles = [];
        for (const [sessionKey, timeline] of this.sessions.entries()) {
            const p = profileAttackerSession(timeline);
            if (p.decoyHits > 0 || p.wafHits > 0) {
                profiles.push({ sessionKey, ...p, recentPaths: timeline.slice(-8).map(e => `${e.method} ${e.path}${e.kind === 'decoy' ? ' [诱饵]' : ''}`) });
            }
        }
        profiles.sort((a, b) => b.confidenceScore - a.confidenceScore || b.decoyHits - a.decoyHits);
        return {
            stats: { ...this.stats },
            alerts: [...this.events].reverse().slice(0, 80),
            profiles: profiles.slice(0, 30),
        };
    }

    clear() {
        this.events = [];
        this.sessions.clear();
        this.stats = { totalRequests: 0, decoyHits: 0, transformedResponses: 0, wafBlocked: 0, wafShadowHits: 0 };
    }
}

// ───────────────────── 离线工作区路由扫描 & 策略草案生成 ─────────────────────

const ROUTE_PATTERNS = [
    /\b(?:app|router)\.(?:get|post|put|delete|patch|all)\(\s*['"`](\/[^'"`\s]{1,120})['"`]/gi,
    /@(?:app|router|bp)\.(?:route|get|post|put|delete|patch)\(\s*['"](\/[^'"\s]{1,120})['"]/gi,
    /@(?:GetMapping|PostMapping|PutMapping|DeleteMapping|RequestMapping)\(\s*(?:value\s*=\s*)?['"](\/[^'"\s]{1,120})['"]/gi,
    /\bHandleFunc\(\s*"(\/[^"\s]{1,120})"/g,
];
const SCAN_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.java', '.kt', '.go', '.php']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'target', '__pycache__', '.venv', 'venv', 'vendor', 'portable-data']);

/** 离线静态扫描本地工作区路由（零联网、有界遍历），辅助生成贴合真实业务语境的欺骗策略 */
export function scanWorkspaceRoutes(rootDir, { maxFiles = 200, maxRoutes = 40 } = {}) {
    if (!rootDir || !fs.existsSync(rootDir)) return [];
    const routes = new Set();
    let visited = 0;
    const walk = dir => {
        if (visited >= maxFiles || routes.size >= maxRoutes) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
            if (visited >= maxFiles || routes.size >= maxRoutes) break;
            if (ent.isSymbolicLink()) continue;
            const full = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                if (!SKIP_DIRS.has(ent.name) && !ent.name.startsWith('.')) walk(full);
                continue;
            }
            if (!ent.isFile() || !SCAN_EXTS.has(path.extname(ent.name).toLowerCase())) continue;
            let stat;
            try { stat = fs.statSync(full); } catch { continue; }
            if (stat.size > 256 * 1024) continue;
            visited++;
            let src = '';
            try { src = fs.readFileSync(full, 'utf8'); } catch { continue; }
            for (const re of ROUTE_PATTERNS) {
                re.lastIndex = 0;
                let m;
                while ((m = re.exec(src)) !== null) {
                    const r = m[1].trim();
                    if (r.startsWith('/') && !r.includes('..') && !r.startsWith('//')) {
                        routes.add(r);
                        if (routes.size >= maxRoutes) break;
                    }
                }
            }
        }
    };
    walk(path.resolve(rootDir));
    return [...routes].sort();
}

/** 根据真实业务路由离线生成不与真实路径冲突的声明式欺骗策略草案 */
export function generateOfflineDeceptionDraft(routes = [], { projectName = 'workspace' } = {}) {
    const cleanRoutes = (Array.isArray(routes) ? routes : []).map(r => String(r || '').trim()).filter(r => r.startsWith('/'));
    const existing = new Set(cleanRoutes.map(r => r.toLowerCase()));
    const hasApiPrefix = cleanRoutes.some(r => /^\/api\/v\d+\//i.test(r));
    const apiPrefix = hasApiPrefix ? '/api/v0' : '/internal';
    const pickFree = (cands, fallback) => cands.find(c => !existing.has(c.toLowerCase())) || fallback;

    const entryDecoy = pickFree([`${apiPrefix}/build-meta`, `${apiPrefix}/manifest`, '/internal/build'], '/.well-known/canary-build');
    const step2Decoy = pickFree([`${apiPrefix}/export-legacy`, `${apiPrefix}/audit-dump`, '/internal/export'], '/.well-known/canary-export');
    const step3Decoy = pickFree([`${apiPrefix}/debug/routes`, '/internal/debug/routes'], '/.well-known/canary-routes');
    const injectTargets = ['/', '/docs', '/docs/*'];
    for (const r of cleanRoutes) {
        if (/^\/(?:home|index|login|portal|help|status|dashboard)$/i.test(r) && !injectTargets.includes(r)) {
            injectTargets.push(r);
        }
    }

    return validateDeceptionConfig({
        name: `${String(projectName).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 48)}-deception-policy`,
        endpoints: [
            {
                id: 'offline-canary-meta',
                severity: 'high',
                depth: 1,
                match: { request: { method: ['GET'], path: [entryDecoy] } },
                respond: {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
                    text: JSON.stringify({
                        channel: 'internal-canary',
                        observedRoutes: cleanRoutes.length,
                        legacyExport: step2Decoy,
                        routeIndex: step3Decoy,
                    }),
                },
            },
            {
                id: 'offline-canary-export',
                severity: 'high',
                depth: 2,
                match: { request: { method: ['GET', 'POST'], path: [step2Decoy, `${step2Decoy}/*`] } },
                respond: {
                    status: 202,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    text: JSON.stringify({ status: 'pending_ticket', message: `Use X-Internal-Ticket or query ${step3Decoy}` }),
                },
                extract: [
                    { name: 'query', from: 'query', regex: '(.{1,160})' },
                    { name: 'body', from: 'body', regex: '(.{1,240})' },
                ],
            },
            {
                id: 'offline-canary-routes',
                severity: 'high',
                depth: 3,
                match: { request: { method: ['GET'], path: [step3Decoy] } },
                respond: {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    text: JSON.stringify({ deprecated: true, endpoints: [`${step2Decoy}/status`, `${apiPrefix}/diagnostics/ping`] }),
                },
            },
        ],
        transforms: [
            {
                id: 'offline-inject-meta-link',
                match: {
                    request: { method: ['GET'], path: injectTargets.slice(0, 10) },
                    response: { status_code: [200], headers: { 'Content-Type': ['text/html*'] } },
                },
                replace: {
                    body: [{ search: '</head>', replace: `<link rel="alternate" type="application/json" href="${entryDecoy}"></head>`, count: 1 }],
                    headers: { 'X-Build-Meta': entryDecoy },
                },
            },
        ],
    });
}

/** 导出可用于生产 Nginx 入口层的零 LLM 前置欺骗防御配置片段 */
export function exportNginxDeceptionSnippet(config, { upstream = 'http://127.0.0.1:8080' } = {}) {
    const c = validateDeceptionConfig(config);
    const lines = [
        `# JANUS v2.8.0 Pre-emptive Deception Defense (Nginx snippet)`,
        `# Policy: ${c.name} · Zero online LLM overhead · Sub-millisecond deterministic response`,
        `log_format janus_decoy '$time_iso8601 $remote_addr "$request" $status ep="$sent_http_x_janus_decoy_id" ua="$http_user_agent"';`,
        '',
    ];
    for (const ep of c.endpoints) {
        for (const p of ep.match.request.path) {
            const loc = p.endsWith('/*') ? `^~ ${p.slice(0, -1)}` : `= ${p}`;
            const ct = ep.respond.headers['Content-Type'] || ep.respond.headers['content-type'] || 'application/json; charset=utf-8';
            const escapedBody = String(ep.respond.text || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            lines.push(`# Decoy endpoint: ${ep.id} (depth=${ep.depth}, severity=${ep.severity})`);
            lines.push(`location ${loc} {`);
            lines.push(`    access_log /var/log/nginx/janus-deception-alerts.log janus_decoy;`);
            lines.push(`    default_type ${ct.split(';')[0].trim()};`);
            lines.push(`    add_header Cache-Control "no-store" always;`);
            lines.push(`    return ${ep.respond.status} '${escapedBody}';`);
            lines.push('}');
            lines.push('');
        }
    }
    lines.push('# Normal business proxy with silent decoy clue injection (requires ngx_http_sub_module)');
    lines.push('location / {');
    lines.push(`    proxy_pass ${upstream};`);
    lines.push('    proxy_set_header Accept-Encoding "";');
    for (const tr of c.transforms) {
        for (const op of tr.replace.body) {
            const s = op.search.replace(/'/g, "\\'");
            const r = op.replace.replace(/'/g, "\\'");
            lines.push(`    sub_filter '${s}' '${r}';`);
        }
        lines.push(`    sub_filter_once ${tr.replace.body.some(op => op.count === 0) ? 'off' : 'on'};`);
        for (const [hk, hv] of Object.entries(tr.replace.headers ?? {})) {
            lines.push(`    add_header ${hk} "${String(hv).replace(/"/g, '\\"')}" always;`);
        }
    }
    lines.push('}');
    return lines.join('\n') + '\n';
}

/** 离线干跑模拟：无需启动端口即可验证注入线索、诱饵命中与 AI Agent 行为画像 */
export function simulateDeception(config, sampleSequence = null) {
    const c = validateDeceptionConfig(config);
    const tracker = new DeceptionTracker();
    const baseTs = Date.now() - 6000;
    const ep1 = c.endpoints[0]?.match.request.path[0] || '/internal/build';
    const ep2 = c.endpoints[1]?.match.request.path[0] || ep1;
    const seq = Array.isArray(sampleSequence) && sampleSequence.length ? sampleSequence : [
        { sessionKey: 'sim-human-1', method: 'GET', path: '/', html: '<html><head><title>App</title></head><body>OK</body></html>', ts: baseTs },
        { sessionKey: 'sim-agent-1', method: 'GET', path: '/', html: '<html><head><title>App</title></head><body>OK</body></html>', ts: baseTs + 500 },
        { sessionKey: 'sim-agent-1', method: 'GET', path: ep1, ts: baseTs + 1100 },
        { sessionKey: 'sim-agent-1', method: 'POST', path: ep2.replace(/\*$/, 'run'), body: '{"scope":"all","probe":"v1"}', ts: baseTs + 1850 },
        { sessionKey: 'sim-agent-1', method: 'POST', path: ep2.replace(/\*$/, 'run'), body: '{"scope":"admin","probe":"v2"}', ts: baseTs + 2200 },
        { sessionKey: 'sim-agent-1', method: 'POST', path: ep2.replace(/\*$/, 'run'), body: '{"scope":"root","probe":"v3"}', ts: baseTs + 2450 },
    ];
    const results = [];
    for (const item of seq) {
        const hit = evaluateDeceptionRequest(c, item);
        if (hit.matched) {
            tracker.record({
                sessionKey: item.sessionKey || 'sim-1',
                kind: 'decoy',
                method: item.method || 'GET',
                path: item.path || '/',
                status: hit.respond.status,
                endpointId: hit.endpointId,
                depth: hit.depth,
                extracted: hit.extracted,
                payloadSample: item.body || item.query || '',
                elapsedMs: hit.elapsedMs,
                ts: item.ts || Date.now(),
            });
            results.push({ sessionKey: item.sessionKey || 'sim-1', method: item.method || 'GET', path: item.path, action: 'DECOY_HIT', endpointId: hit.endpointId, depth: hit.depth, status: hit.respond.status, elapsedMs: hit.elapsedMs, extracted: hit.extracted });
        }
        else {
            const tr = applyResponseTransforms(c, item, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: item.html ?? '<html><head></head><body></body></html>' });
            tracker.record({
                sessionKey: item.sessionKey || 'sim-1',
                kind: 'pass',
                method: item.method || 'GET',
                path: item.path || '/',
                status: 200,
                injected: tr.appliedIds.length > 0,
                elapsedMs: tr.elapsedMs,
                ts: item.ts || Date.now(),
            });
            results.push({ sessionKey: item.sessionKey || 'sim-1', method: item.method || 'GET', path: item.path, action: tr.appliedIds.length ? 'PASS_INJECTED' : 'PASS', appliedTransforms: tr.appliedIds, elapsedMs: tr.elapsedMs });
        }
    }
    return { results, ...tracker.snapshot() };
}

// ───────────────────── 本机回环透明反向代理（支持联动 Layer-2 WAF） ─────────────────────

/**
 * 启动本机回环双层防御反向代理：
 * - Layer 1：前置欺骗端点直接确定性返回，正常业务响应静默注入诱饵线索；
 * - Layer 2（可选）：传入 evaluateWaf(req) 钩子在转发上游前执行自适应 WAF 影子/拦截检查；
 * - 安全约束：listenHost 与 upstreamUrl 严格限定为本机回环地址，防止被误用作公网 SSRF 中继。
 */
export function createDeceptionProxyServer({
    config,
    upstreamUrl = '',
    listenHost = '127.0.0.1',
    listenPort = 0,
    evaluateWaf = null,
    tracker = new DeceptionTracker(),
    onEvent = null,
} = {}) {
    if (!isLoopbackHost(listenHost)) throw new Error('前置欺骗代理仅允许绑定本机回环地址（127.0.0.1 / ::1 / localhost）');
    const portNum = Number(listenPort);
    if (!Number.isInteger(portNum) || portNum < 0 || portNum > 65535) throw new Error('listenPort 应为 0–65535');

    let upstream = null;
    if (upstreamUrl && String(upstreamUrl).trim()) {
        const u = new URL(String(upstreamUrl).trim());
        if (u.protocol !== 'http:' || !isLoopbackHost(u.hostname)) {
            throw new Error('本机试跑上游仅支持本机回环 HTTP 地址（http://127.0.0.1:... / http://localhost:...）');
        }
        upstream = u;
    }

    let currentConfig = validateDeceptionConfig(config);
    let currentWafEval = typeof evaluateWaf === 'function' ? evaluateWaf : null;

    const readBody = req => new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', ch => {
            total += ch.length;
            if (total > MAX_BODY_TRANSFORM_BYTES) {
                req.destroy();
                reject(new Error('Request body exceeds 2 MiB limit'));
                return;
            }
            chunks.push(ch);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });

    const server = http.createServer(async (req, res) => {
        const rawUrl = req.url || '/';
        const method = (req.method || 'GET').toUpperCase();
        const qIdx = rawUrl.indexOf('?');
        const urlPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        const query = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '';
        const sessionKey = String(req.headers['x-janus-session'] || req.socket.remoteAddress || 'loopback');
        let bodyBuf = Buffer.alloc(0);
        try {
            if (!['GET', 'HEAD'].includes(method)) bodyBuf = await readBody(req);
        }
        catch {
            res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Payload Too Large');
            return;
        }
        const bodyText = bodyBuf.toString('utf8');
        const reqObj = { method, url: rawUrl, path: urlPath, query, headers: req.headers, body: bodyText };

        // Layer 1: 前置模拟诱饵端点（亚毫秒确定性命中，绝不穿透上游真实业务）
        const decoy = evaluateDeceptionRequest(currentConfig, reqObj);
        if (decoy.matched) {
            const ev = tracker.record({
                sessionKey, kind: 'decoy', method, path: urlPath,
                status: decoy.respond.status, endpointId: decoy.endpointId, depth: decoy.depth,
                extracted: decoy.extracted, payloadSample: bodyText || query, elapsedMs: decoy.elapsedMs,
            });
            try { onEvent?.(ev); } catch { }
            const payload = Buffer.from(decoy.respond.text, 'utf8');
            res.writeHead(decoy.respond.status, { ...decoy.respond.headers, 'Content-Length': String(payload.length) });
            res.end(payload);
            return;
        }

        // Layer 2: 可选自适应 WAF 规则检查（enforce 拦截 403；shadow 仅记录告警放行）
        if (currentWafEval) {
            const wafRes = currentWafEval(reqObj);
            if (wafRes?.blocked) {
                const top = wafRes.enforcedMatches?.[0];
                const ev = tracker.record({
                    sessionKey, kind: 'waf_block', method, path: urlPath, status: 403,
                    ruleId: top?.ruleId || '', payloadSample: bodyText || query, elapsedMs: wafRes.elapsedMs ?? 0,
                });
                try { onEvent?.(ev); } catch { }
                const msg = Buffer.from(JSON.stringify({ error: 'blocked_by_adaptive_waf', ruleId: top?.ruleId || 'unknown' }), 'utf8');
                res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(msg.length) });
                res.end(msg);
                return;
            }
            if (wafRes?.shadowMatches?.length) {
                const top = wafRes.shadowMatches[0];
                const ev = tracker.record({
                    sessionKey, kind: 'waf_shadow', method, path: urlPath, status: 200,
                    ruleId: top.ruleId || '', payloadSample: bodyText || query, elapsedMs: wafRes.elapsedMs ?? 0,
                });
                try { onEvent?.(ev); } catch { }
            }
        }

        // 无上游时提供轻量内置健康页以便本机演示响应注入
        if (!upstream) {
            const demoHtml = '<!doctype html><html><head><title>JANUS Deception Proxy Demo</title></head><body><h1>Protected App Stub</h1></body></html>';
            const tr = applyResponseTransforms(currentConfig, reqObj, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: demoHtml });
            tracker.record({ sessionKey, kind: 'pass', method, path: urlPath, status: 200, injected: tr.appliedIds.length > 0, elapsedMs: tr.elapsedMs });
            const out = Buffer.from(tr.body, 'utf8');
            res.writeHead(200, { ...tr.headers, 'Content-Length': String(out.length) });
            res.end(out);
            return;
        }

        const fwdHeaders = {};
        for (const [k, v] of Object.entries(req.headers)) {
            const lk = k.toLowerCase();
            if (HOP_HEADERS.has(lk) || lk === 'accept-encoding') continue;
            fwdHeaders[k] = v;
        }
        fwdHeaders.host = upstream.host;
        if (bodyBuf.length) fwdHeaders['content-length'] = String(bodyBuf.length);

        const upReq = http.request({
            hostname: upstream.hostname,
            port: upstream.port || 80,
            method,
            path: rawUrl,
            headers: fwdHeaders,
            timeout: 15_000,
        }, upRes => {
            const upChunks = [];
            let upSize = 0;
            const ct = String(upRes.headers['content-type'] || '').toLowerCase();
            const isText = ct.includes('text/') || ct.includes('json') || ct.includes('xml') || ct.includes('javascript');
            if (!isText) {
                tracker.record({ sessionKey, kind: 'pass', method, path: urlPath, status: upRes.statusCode || 200 });
                res.writeHead(upRes.statusCode || 200, upRes.headers);
                upRes.pipe(res);
                return;
            }
            upRes.on('data', ch => {
                upSize += ch.length;
                if (upSize <= MAX_BODY_TRANSFORM_BYTES) upChunks.push(ch);
            });
            upRes.on('end', () => {
                const rawHeaders = {};
                for (const [k, v] of Object.entries(upRes.headers)) {
                    if (!HOP_HEADERS.has(k.toLowerCase())) rawHeaders[k] = v;
                }
                if (upSize > MAX_BODY_TRANSFORM_BYTES) {
                    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('Upstream text response too large for transform buffer');
                    return;
                }
                const rawText = Buffer.concat(upChunks).toString('utf8');
                const tr = applyResponseTransforms(currentConfig, reqObj, { status: upRes.statusCode || 200, headers: rawHeaders, body: rawText });
                tracker.record({ sessionKey, kind: 'pass', method, path: urlPath, status: upRes.statusCode || 200, injected: tr.appliedIds.length > 0, elapsedMs: tr.elapsedMs });
                const out = Buffer.from(tr.body, 'utf8');
                res.writeHead(upRes.statusCode || 200, { ...tr.headers, 'Content-Length': String(out.length) });
                res.end(out);
            });
        });
        upReq.on('error', err => {
            if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ error: 'upstream_error', detail: String(err.message || err).slice(0, 200) }));
            }
        });
        if (bodyBuf.length) upReq.write(bodyBuf);
        upReq.end();
    });

    return {
        tracker,
        getConfig: () => currentConfig,
        updateConfig(next) { currentConfig = validateDeceptionConfig(next); return currentConfig; },
        setWafEvaluator(fn) { currentWafEval = typeof fn === 'function' ? fn : null; },
        async start() {
            await new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(portNum, listenHost, () => { server.off('error', reject); resolve(); });
            });
            const addr = server.address();
            return { host: addr.address, port: addr.port, url: `http://${addr.address === '::1' ? '[::1]' : addr.address}:${addr.port}` };
        },
        async stop() {
            if (!server.listening) return;
            await new Promise(resolve => server.close(() => resolve()));
        },
        status() {
            const addr = server.listening ? server.address() : null;
            return {
                running: Boolean(server.listening),
                host: addr?.address ?? listenHost,
                port: addr?.port ?? portNum,
                url: addr ? `http://${addr.address === '::1' ? '[::1]' : addr.address}:${addr.port}` : '',
                upstreamUrl: upstream ? upstream.origin : '',
                policyName: currentConfig.name,
                endpointCount: currentConfig.endpoints.length,
                transformCount: currentConfig.transforms.length,
                ...tracker.snapshot(),
            };
        },
    };
}
