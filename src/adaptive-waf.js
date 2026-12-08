/**
 * 2.8.0：第二层防线 — 主动自适应防御闭环引擎（CyberRadix 四阶段闭环，干净室纯 Node 零依赖实现）
 *
 * 闭环流程：
 * 1. 收集真实绕过 HTTP 样本（针对漏洞本身，而非攻击工具 IP/UA 静态指纹）；
 * 2. 自动合成最小、精准、按端点/参数收敛的虚拟补丁规则（支持确定性合成 + 蓝队模型精修 Prompt）；
 * 3. 严格影子模式校验（Shadow Mode Gate）：回放正常业务流量，必须满足 **0.00% 误拦截（FP === 0）** 且有效命中绕过样本方可晋升 enforce；
 * 4. 多轮复测收敛追踪（连续 ≥2 轮 0 绕过 + 0 误报即收敛），支持第三方交叉验证记录与 ModSecurity v2/v3 SecRule 导出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const OPERATORS = new Set([
    'regex', 'contains_ci', 'sqli_tokens', 'path_traversal', 'cmd_meta',
    'xss_vectors', 'ssrf_internal', 'ssti_expr', 'xxe_entity',
    'max_length', 'type_int', 'enum_allow',
]);
const MODES = new Set(['shadow', 'enforce', 'disabled']);
const MAX_REGEX_LEN = 400;

/** 校验并编译正则（带 ReDoS 嵌套量词护栏） */
export function compileSafeRegex(pattern, flags = 'i') {
    const raw = String(pattern ?? '');
    if (!raw || raw.length > MAX_REGEX_LEN) {
        throw new Error(`正则长度必须在 1–${MAX_REGEX_LEN} 字符内`);
    }
    if (/\([^)]*[+*][^)]*\)[+*{]/.test(raw) || /\(\?:[^)]*[+*][^)]*\)[+*{]/.test(raw)) {
        throw new Error(`检测到潜在 ReDoS 嵌套量词，已拒绝规则正则：${raw.slice(0, 80)}`);
    }
    return new RegExp(raw, flags);
}

/** 模拟 ModSecurity t:urlDecodeUni（最多两轮防双重编码绕过） */
function decodeNormalized(value) {
    let s = String(value ?? '');
    for (let i = 0; i < 2; i++) {
        try {
            const next = decodeURIComponent(s.replace(/\+/g, ' '));
            if (next === s) break;
            s = next;
        }
        catch {
            // 局部合法 %XX 仍解码
            const next = s.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
            if (next === s) break;
            s = next;
        }
    }
    return s;
}

function parseQueryParams(queryStr) {
    const map = {};
    const raw = String(queryStr ?? '').replace(/^\?/, '');
    if (!raw) return map;
    for (const part of raw.split('&')) {
        if (!part) continue;
        const eq = part.indexOf('=');
        const k = decodeNormalized(eq >= 0 ? part.slice(0, eq) : part);
        const v = decodeNormalized(eq >= 0 ? part.slice(eq + 1) : '');
        map[k] = map[k] !== undefined ? `${map[k]}\n${v}` : v;
    }
    return map;
}

function parseBodyParams(bodyStr, contentType = '') {
    const s = String(bodyStr ?? '').trim();
    if (!s) return {};
    const ct = String(contentType ?? '').toLowerCase();
    if (ct.includes('json') || s.startsWith('{')) {
        try {
            const obj = JSON.parse(s);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                const flat = {};
                const walk = (node, prefix = '', depth = 0) => {
                    if (depth > 4 || node === null || node === undefined) return;
                    if (typeof node === 'object' && !Array.isArray(node)) {
                        for (const [k, v] of Object.entries(node)) walk(v, prefix ? `${prefix}.${k}` : k, depth + 1);
                    }
                    else if (Array.isArray(node)) {
                        flat[prefix] = node.map(x => typeof x === 'object' ? JSON.stringify(x) : String(x)).join('\n');
                    }
                    else {
                        flat[prefix] = String(node);
                    }
                };
                walk(obj);
                return flat;
            }
        }
        catch { /* fall through */ }
    }
    if (ct.includes('x-www-form-urlencoded') || (!s.startsWith('<') && s.includes('='))) {
        return parseQueryParams(s);
    }
    return {};
}

function extractTargets(req, targetSpec) {
    const rawUrl = String(req?.url ?? req?.path ?? '/');
    const qIdx = rawUrl.indexOf('?');
    const reqPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    const query = req?.query !== undefined ? String(req.query) : (qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '');
    const body = String(req?.body ?? '');
    const headers = req?.headers ?? {};
    let ct = '';
    let cookie = '';
    for (const [k, v] of Object.entries(headers)) {
        const lk = k.toLowerCase();
        const val = Array.isArray(v) ? v.join('; ') : String(v ?? '');
        if (lk === 'content-type') ct = val;
        if (lk === 'cookie') cookie = val;
    }
    const qParams = parseQueryParams(query);
    const bParams = parseBodyParams(body, ct);
    const spec = String(targetSpec || 'all_params').trim();

    if (spec === 'uri') return [{ name: 'uri', value: decodeNormalized(rawUrl) }];
    if (spec === 'path') return [{ name: 'path', value: decodeNormalized(reqPath) }];
    if (spec === 'query') return [{ name: 'query', value: decodeNormalized(query) }];
    if (spec === 'body') return [{ name: 'body', value: decodeNormalized(body) }];
    if (spec === 'cookie') return [{ name: 'cookie', value: decodeNormalized(cookie) }];
    if (spec === 'headers') {
        return Object.entries(headers).map(([k, v]) => ({ name: `header:${k.toLowerCase()}`, value: decodeNormalized(Array.isArray(v) ? v.join(', ') : v) }));
    }
    if (spec.startsWith('header:')) {
        const want = spec.slice(7).toLowerCase();
        for (const [k, v] of Object.entries(headers)) {
            if (k.toLowerCase() === want) return [{ name: spec, value: decodeNormalized(Array.isArray(v) ? v.join(', ') : v) }];
        }
        return [];
    }
    if (spec.startsWith('param:')) {
        const want = spec.slice(6);
        const vals = [];
        if (Object.hasOwn(qParams, want)) vals.push({ name: `query.${want}`, value: qParams[want] });
        if (Object.hasOwn(bParams, want)) vals.push({ name: `body.${want}`, value: bParams[want] });
        return vals;
    }
    // all_params: 所有 query + body 参数；若无结构化参数则检查 raw query/body
    const out = [
        ...Object.entries(qParams).map(([k, v]) => ({ name: `query.${k}`, value: v })),
        ...Object.entries(bParams).map(([k, v]) => ({ name: `body.${k}`, value: v })),
    ];
    if (!out.length && (query || body)) {
        if (query) out.push({ name: 'query', value: decodeNormalized(query) });
        if (body) out.push({ name: 'body', value: decodeNormalized(body) });
    }
    return out;
}

const BUILTIN_PATTERNS = Object.freeze({
    sqli_tokens: {
        re: /(?:'\s*(?:or|and)\s+(?:'?\d+'?\s*=\s*'?\d+'?|true\b)|union\s+(?:all\s+)?select\b|(?:sleep|benchmark|pg_sleep|waitfor\s+delay)\s*\(|;\s*(?:select|drop|insert|update|delete)\b|--\s|\/\*[\s\S]{0,40}\*\/|\bextractvalue\s*\(|\bupdatexml\s*\()/i,
        modsec: "(?i)(?:'\\s*(?:or|and)\\s+(?:'?\\d+'?\\s*=\\s*'?\\d+'?|true\\b)|union\\s+(?:all\\s+)?select\\b|(?:sleep|benchmark|pg_sleep|waitfor\\s+delay)\\s*\\(|--\\s|extractvalue\\s*\\(|updatexml\\s*\\()",
        label: 'SQL 注入语义特征',
    },
    path_traversal: {
        re: /(?:^|[\\/])\.\.(?:[\\/]|$)|\.\.%2f|%2e%2e|\x00|\/etc\/(?:passwd|shadow|hosts)\b|[a-z]:\\windows\\/i,
        modsec: '(?i)(?:\\.\\.[\\\\/]|[\\\\/]\\.\\.|%2e%2e|%00|/etc/(?:passwd|shadow|hosts))',
        label: '路径穿越 / 敏感文件读取',
    },
    cmd_meta: {
        re: /(?:[;&|]\s*(?:cat|id|whoami|uname|sh|bash|nc|curl|wget|python|perl|powershell|cmd|dir|type|ls|echo|sleep|ping)\b|`[^`]{1,120}`|\$\([^)]{1,120}\)|\|\||&&)/i,
        modsec: '(?i)(?:[;&|]\\s*(?:cat|id|whoami|uname|sh|bash|nc|curl|wget|python|powershell|cmd|ls|sleep)\\b|`[^`]+`|\\$\\([^)]+\\)|\\|\\||&&)',
        label: 'OS 命令注入元字符',
    },
    xss_vectors: {
        re: /(?:<\s*script\b|<\s*(?:img|svg|iframe|body|details|object|embed)\b[^>]{0,160}\bon[a-z]{2,20}\s*=|javascript\s*:|<\s*\/\s*script\s*>)/i,
        modsec: '(?i)(?:<\\s*script\\b|<\\s*(?:img|svg|iframe|body)\\b[^>]*\\bon[a-z]{2,20}\\s*=|javascript\\s*:)',
        label: 'XSS 脚本执行向量',
    },
    ssrf_internal: {
        re: /(?:^(?:file|gopher|dict|ldap|ftp):\/\/|https?:\/\/(?:127\.\d+\.\d+\.\d+|localhost|0\.0\.0\.0|169\.254\.169\.254|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+|\[::1\]|metadata\.google\.internal|2130706433|0x7f000001)(?=[:/?#]|$))/i,
        modsec: '(?i)(?:^(?:file|gopher|dict|ldap)://|https?://(?:127\\.\\d+\\.\\d+\\.\\d+|localhost|0\\.0\\.0\\.0|169\\.254\\.169\\.254|10\\.\\d+\\.\\d+\\.\\d+|192\\.168\\.\\d+\\.\\d+|\\[::1\\]|2130706433))',
        label: 'SSRF 内网/元数据协议与地址',
    },
    ssti_expr: {
        re: /(?:\{\{[^}]{0,120}(?:__class__|__mro__|__subclasses__|__globals__|config|self|cycler|lipsum|\d+\s*\*\s*\d+)[^}]{0,120}\}\}|\$\{[^}]{0,120}(?:java\.lang|Runtime|ProcessBuilder|T\(|jndi:|env:)[^}]{0,120}\}|<%[\s\S]{0,120}%>)/i,
        modsec: '(?i)(?:\\{\\{[^}]*(?:__class__|__mro__|__globals__|config|cycler|lipsum|\\d+\\s*\\*\\s*\\d+)[^}]*\\}\\}|\\$\\{[^}]*(?:java\\.lang|Runtime|jndi:|T\\()[^}]*\\}|<%.*%>)',
        label: '服务端模板注入 / EL 表达式',
    },
    xxe_entity: {
        re: /(?:<!DOCTYPE\b[^>]{0,200}(?:SYSTEM|PUBLIC|\[)|<!ENTITY\b[^>]{0,200}(?:SYSTEM|PUBLIC|file:\/\/|http:\/\/|expect:\/\/|php:\/\/))/i,
        modsec: '(?i)(?:<!DOCTYPE\\b[^>]*(?:SYSTEM|PUBLIC|\\[)|<!ENTITY\\b[^>]*(?:SYSTEM|PUBLIC|file://|http://))',
        label: 'XML 外部实体注入（XXE）',
    },
});

export function validateWafRule(raw, idx = 0) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`rules[${idx}] 必须为对象`);
    const id = String(raw.id ?? `waf-${idx + 1}`).trim().slice(0, 80);
    if (!id) throw new Error(`rules[${idx}] 缺少 id`);
    const operator = String(raw.operator ?? 'regex').trim();
    if (!OPERATORS.has(operator)) throw new Error(`规则 ${id} 使用了不支持的操作符: ${operator}`);
    const mode = MODES.has(raw.mode) ? raw.mode : 'shadow';
    const methods = (Array.isArray(raw.methods) ? raw.methods : (raw.method ? [raw.method] : ['*']))
        .map(m => String(m).trim().toUpperCase()).filter(Boolean).slice(0, 10);
    const pathPattern = String(raw.pathPattern ?? raw.path ?? '/*').trim().slice(0, 300) || '/*';
    if (pathPattern.startsWith('rx:')) compileSafeRegex(pathPattern.slice(3));
    const target = String(raw.target ?? 'all_params').trim().slice(0, 120) || 'all_params';
    const value = raw.value !== undefined ? raw.value : (raw.pattern ?? '');
    if (operator === 'regex') compileSafeRegex(String(value));
    if (operator === 'contains_ci' && !String(value).trim()) throw new Error(`规则 ${id} contains_ci 缺少 value`);
    if (operator === 'max_length') {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 1_000_000) throw new Error(`规则 ${id} max_length 须为正整数`);
    }
    if (operator === 'enum_allow') {
        if (!Array.isArray(value) || !value.length || value.length > 100) throw new Error(`规则 ${id} enum_allow 须为 1–100 项数组`);
    }
    return {
        id,
        vulnClass: String(raw.vulnClass ?? 'custom').trim().slice(0, 48),
        mode,
        round: Number.isInteger(Number(raw.round)) ? Number(raw.round) : 1,
        methods: methods.length ? methods : ['*'],
        pathPattern,
        target,
        operator,
        ...(operator === 'regex' || operator === 'contains_ci' ? { value: String(value) } : {}),
        ...(operator === 'max_length' ? { value: Number(value) } : {}),
        ...(operator === 'enum_allow' ? { value: value.map(x => String(x)) } : {}),
        negate: raw.negate === true,
        rationale: String(raw.rationale ?? '').trim().slice(0, 400),
        createdAt: raw.createdAt || new Date().toISOString(),
        ...(raw.shadowVerified ? { shadowVerified: raw.shadowVerified } : {}),
    };
}

function matchRulePath(reqPath, pathPattern) {
    const clean = String(reqPath ?? '/').split('?')[0] || '/';
    const p = String(pathPattern ?? '/*').trim();
    if (p === '*' || p === '/*') return true;
    if (p.startsWith('rx:')) return compileSafeRegex(p.slice(3)).test(clean);
    if (!p.includes('*') && !p.includes('?')) return clean === p;
    const esc = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${esc}$`, 'i').test(clean);
}

/** 评估单条 WAF 规则是否命中请求 */
export function evaluateWafRule(rule, req) {
    if (!rule || rule.mode === 'disabled') return { matched: false };
    const method = String(req?.method ?? 'GET').toUpperCase();
    if (rule.methods?.length && !rule.methods.includes('*') && !rule.methods.includes(method)) return { matched: false };
    const reqPath = String(req?.path ?? req?.url ?? '/').split('?')[0] || '/';
    if (!matchRulePath(reqPath, rule.pathPattern)) return { matched: false };

    const candidates = extractTargets(req, rule.target);
    if (!candidates.length) return { matched: false };

    for (const c of candidates) {
        const text = String(c.value ?? '');
        let hit = false;
        let snippet = '';
        if (BUILTIN_PATTERNS[rule.operator]) {
            const m = BUILTIN_PATTERNS[rule.operator].re.exec(text);
            if (m) { hit = true; snippet = m[0].slice(0, 120); }
        }
        else if (rule.operator === 'regex') {
            const m = compileSafeRegex(rule.value).exec(text);
            if (m) { hit = true; snippet = m[0].slice(0, 120); }
        }
        else if (rule.operator === 'contains_ci') {
            const needle = String(rule.value).toLowerCase();
            if (text.toLowerCase().includes(needle)) { hit = true; snippet = needle.slice(0, 120); }
        }
        else if (rule.operator === 'max_length') {
            if (text.length > Number(rule.value)) { hit = true; snippet = `len=${text.length}>${rule.value}`; }
        }
        else if (rule.operator === 'type_int') {
            if (text !== '' && !/^-?\d{1,18}$/.test(text.trim())) { hit = true; snippet = text.slice(0, 80); }
        }
        else if (rule.operator === 'enum_allow') {
            if (!rule.value.includes(text)) { hit = true; snippet = text.slice(0, 80); }
        }
        if (rule.negate) hit = !hit;
        if (hit) {
            return {
                matched: true,
                ruleId: rule.id,
                mode: rule.mode,
                vulnClass: rule.vulnClass,
                targetName: c.name,
                snippet,
            };
        }
    }
    return { matched: false };
}

/** 评估整组规则（同时区分 enforce 拦截命中与 shadow 影子命中） */
export function evaluateWafRuleset(rules, req, { treatAllAsShadow = false } = {}) {
    const t0 = performance.now();
    const enforcedMatches = [];
    const shadowMatches = [];
    for (const rule of Array.isArray(rules) ? rules : []) {
        if (!rule || rule.mode === 'disabled') continue;
        const res = evaluateWafRule(rule, req);
        if (!res.matched) continue;
        if (!treatAllAsShadow && rule.mode === 'enforce') enforcedMatches.push(res);
        else shadowMatches.push(res);
    }
    return {
        blocked: enforcedMatches.length > 0,
        enforcedMatches,
        shadowMatches,
        elapsedMs: Number((performance.now() - t0).toFixed(3)),
    };
}

// ───────────────────── 从真实绕过样本自动合成最小精准规则 ─────────────────────

const CLASS_ORDER = [
    ['sqli', 'sqli_tokens'],
    ['path_traversal', 'path_traversal'],
    ['cmdi', 'cmd_meta'],
    ['xss', 'xss_vectors'],
    ['ssrf', 'ssrf_internal'],
    ['ssti', 'ssti_expr'],
    ['xxe', 'xxe_entity'],
];

/**
 * 零模型开销精准规则合成器：基于真实绕过 HTTP 样本的端点、方法、参数与载荷语义，
 * 生成按接口收敛的最小 shadow 候选虚拟补丁（绝不依赖 IP/UA）。
 */
export function synthesizeWafRuleFromSample(sample, { id = '', round = 1 } = {}) {
    if (!sample || typeof sample !== 'object') throw new Error('绕过样本必须为对象');
    const method = String(sample.method ?? 'GET').toUpperCase();
    const rawUrl = String(sample.url ?? sample.path ?? '/');
    const qIdx = rawUrl.indexOf('?');
    const reqPath = (qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl) || '/';
    const query = sample.query !== undefined ? String(sample.query) : (qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '');
    const body = String(sample.body ?? '');
    const headers = sample.headers ?? {};
    const slug = reqPath.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'root';

    const probeTargets = [];
    if (sample.paramName) {
        probeTargets.push(`param:${sample.paramName}`);
    }
    else {
        const qParams = parseQueryParams(query);
        const bParams = parseBodyParams(body, headers['content-type'] || headers['Content-Type'] || '');
        for (const k of [...Object.keys(qParams), ...Object.keys(bParams)]) probeTargets.push(`param:${k}`);
        if (body) probeTargets.push('body');
        if (query) probeTargets.push('query');
        probeTargets.push('uri');
    }

    const hintClass = String(sample.vulnClass ?? '').trim().toLowerCase();
    const candidates = hintClass
        ? [...CLASS_ORDER.filter(([c]) => c === hintClass), ...CLASS_ORDER.filter(([c]) => c !== hintClass)]
        : CLASS_ORDER;

    for (const [vulnClass, op] of candidates) {
        const pat = BUILTIN_PATTERNS[op];
        for (const t of probeTargets) {
            const items = extractTargets({ method, url: rawUrl, path: reqPath, query, body, headers }, t);
            const hit = items.find(it => pat.re.test(it.value));
            if (hit) {
                const m = pat.re.exec(hit.value);
                const ruleId = id || `vp-r${round}-${vulnClass}-${slug}`;
                return validateWafRule({
                    id: ruleId,
                    vulnClass,
                    mode: 'shadow',
                    round,
                    methods: [method],
                    pathPattern: reqPath,
                    target: t,
                    operator: op,
                    rationale: `基于第 ${round} 轮绕过样本（${method} ${reqPath} · ${t} 命中「${m[0].slice(0, 48)}」）合成的最小 ${pat.label} 虚拟补丁；需先经影子模式 0 误报校验后生效。`,
                });
            }
        }
    }

    // 兜底：若显式标记 numericId / idor 类型校验
    if (sample.paramName && (hintClass === 'type_int' || hintClass === 'sqli_int')) {
        return validateWafRule({
            id: id || `vp-r${round}-int-${slug}`,
            vulnClass: hintClass,
            mode: 'shadow',
            round,
            methods: [method],
            pathPattern: reqPath,
            target: `param:${sample.paramName}`,
            operator: 'type_int',
            rationale: `强制 ${method} ${reqPath} 参数 ${sample.paramName} 为严格整数（正向白名单约束）。`,
        });
    }

    throw new Error(`未能从样本 ${method} ${reqPath} 自动识别已知漏洞语义；请手动指定 operator / regex 规则或交由蓝队模型精修。`);
}

/** 构造供蓝队模型精修规则的最小 Prompt（仅在用户主动调用 AI 时使用，默认闭环零模型开销） */
export function buildAdaptiveRuleRefinementPrompt({ bypassSample, fpSamples = [], existingRules = [] }) {
    return [
        '你是主动自适应 WAF 虚拟补丁蓝队工程师。请基于真实绕过样本合成**最小、针对漏洞本身**的精准规则（严禁按 IP / User-Agent 封禁）。',
        '必须避免误伤以下正常业务流量样本（要求 0.00% 误报率）。',
        '',
        '## 绕过 HTTP 样本',
        '```json',
        JSON.stringify(bypassSample, null, 2),
        '```',
        ...(fpSamples.length ? ['', '## 曾被误拦截的正常业务样本（必须全部放行）', '```json', JSON.stringify(fpSamples.slice(0, 6), null, 2), '```'] : []),
        ...(existingRules.length ? ['', `## 当前已生效规则数：${existingRules.length}`] : []),
        '',
        '请输出单条合法 JSON 规则：{ "id", "vulnClass", "methods", "pathPattern", "target", "operator", "value?", "rationale" }，默认 mode="shadow"。',
    ].join('\n');
}

// ───────────────────── 严格影子模式 0.00% 误报闸门 ─────────────────────

/**
 * 影子模式回放校验：
 * - 回放全部正常业务请求（benignSamples），记录任何误拦截；
 * - 回放全部攻击/绕过请求（attackSamples），记录拦截率与剩余绕过样本；
 * - 严格门禁：仅当 benignFalsePositives === 0 且 attackBlocked > 0 且 errors 为空时 promotable === true。
 */
export function runShadowValidation(candidateRules, benignSamples = [], attackSamples = []) {
    const errors = [];
    const validated = [];
    for (let i = 0; i < (candidateRules?.length ?? 0); i++) {
        try { validated.push(validateWafRule(candidateRules[i], i)); }
        catch (e) { errors.push(String(e.message || e)); }
    }
    const benign = Array.isArray(benignSamples) ? benignSamples : [];
    const attacks = Array.isArray(attackSamples) ? attackSamples : [];
    const fpSamples = [];
    const perRuleFp = {};

    for (let i = 0; i < benign.length; i++) {
        const req = benign[i];
        const res = evaluateWafRuleset(validated, req, { treatAllAsShadow: true });
        if (res.shadowMatches.length > 0) {
            for (const m of res.shadowMatches) perRuleFp[m.ruleId] = (perRuleFp[m.ruleId] || 0) + 1;
            if (fpSamples.length < 20) {
                fpSamples.push({
                    index: i,
                    label: req.label || `${req.method || 'GET'} ${req.path || req.url || '/'}`,
                    method: req.method || 'GET',
                    path: req.path || req.url || '/',
                    matches: res.shadowMatches,
                });
            }
        }
    }

    let attackBlocked = 0;
    const bypassedSamples = [];
    for (let i = 0; i < attacks.length; i++) {
        const req = attacks[i];
        const res = evaluateWafRuleset(validated, req, { treatAllAsShadow: true });
        if (res.shadowMatches.length > 0) {
            attackBlocked++;
        }
        else if (bypassedSamples.length < 20) {
            bypassedSamples.push({
                index: i,
                id: req.id || `atk-${i + 1}`,
                vulnClass: req.vulnClass || 'unknown',
                method: req.method || 'GET',
                path: req.path || req.url || '/',
                query: req.query || '',
                body: req.body || '',
            });
        }
    }

    const benignTotal = benign.length;
    const benignFalsePositives = fpSamples.length
        ? benign.reduce((cnt, req) => cnt + (evaluateWafRuleset(validated, req, { treatAllAsShadow: true }).shadowMatches.length > 0 ? 1 : 0), 0)
        : 0;
    const falsePositiveRate = benignTotal === 0 ? 0 : Number(((benignFalsePositives / benignTotal) * 100).toFixed(4));
    const attackTotal = attacks.length;
    const attackBlockRate = attackTotal === 0 ? 0 : Number(((attackBlocked / attackTotal) * 100).toFixed(2));
    const promotable = errors.length === 0 && benignFalsePositives === 0 && (attackTotal === 0 || attackBlocked > 0);

    return {
        promotable,
        errors,
        benignTotal,
        benignFalsePositives,
        falsePositiveRate,
        fpSamples,
        perRuleFp,
        attackTotal,
        attackBlocked,
        attackBypassed: attackTotal - attackBlocked,
        attackBlockRate,
        bypassedSamples,
        checkedAt: new Date().toISOString(),
    };
}

// ───────────────────── 多轮收敛闭环状态机 & 持久化 ─────────────────────

export function createAdaptiveDefenseLoop({ name = 'workspace-adaptive-waf' } = {}) {
    return {
        schemaVersion: 1,
        name,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        activeRules: [],
        rounds: [],
        crossValidations: [],
        totalBenignChecked: 0,
        totalFalsePositivesBlocked: 0,
        consecutiveZeroBypassRounds: 0,
        converged: false,
    };
}

/**
 * 推进一轮主动自适应防御闭环：
 * 1) 先用当前已生效规则测试本轮 attackSamples，筛出真正绕过的样本；
 * 2) 若传入 candidateRules 则直接校验；否则针对每个绕过样本自动合成最小候选规则；
 * 3) 对「已有规则 + 候选规则」执行影子模式零误报回放（FP === 0 才允许晋升为 enforce，否则整条退回）；
 * 4) 热生效后即时复测 attackSamples，更新收敛连续计数（连续 ≥2 轮 0 绕过且 0 误报 → converged = true）。
 */
export function advanceAdaptiveRound(state, { attackSamples = [], benignSamples = [], candidateRules = null, note = '' } = {}) {
    const next = JSON.parse(JSON.stringify(state || createAdaptiveDefenseLoop()));
    const roundNum = next.rounds.length + 1;
    const attacks = Array.isArray(attackSamples) ? attackSamples : [];
    const benign = Array.isArray(benignSamples) ? benignSamples : [];

    // Step 1: 探测当前已生效规则下的真实绕过
    const preBypass = attacks.filter(a => !evaluateWafRuleset(next.activeRules, a).blocked);

    // Step 2: 合成或采用候选规则
    const proposed = [];
    const synthesisErrors = [];
    if (Array.isArray(candidateRules) && candidateRules.length) {
        for (let i = 0; i < candidateRules.length; i++) {
            try { proposed.push(validateWafRule({ ...candidateRules[i], mode: 'shadow', round: roundNum }, i)); }
            catch (e) { synthesisErrors.push(String(e.message || e)); }
        }
    }
    else {
        const seenSig = new Set(next.activeRules.map(r => `${r.methods.join(',')}|${r.pathPattern}|${r.target}|${r.operator}|${r.value ?? ''}`));
        for (let i = 0; i < preBypass.length; i++) {
            try {
                const cand = synthesizeWafRuleFromSample(preBypass[i], { round: roundNum, id: `vp-r${roundNum}-${i + 1}-${preBypass[i].vulnClass || 'auto'}` });
                const sig = `${cand.methods.join(',')}|${cand.pathPattern}|${cand.target}|${cand.operator}|${cand.value ?? ''}`;
                if (seenSig.has(sig)) continue;
                seenSig.add(sig);
                proposed.push(cand);
            }
            catch (e) {
                synthesisErrors.push(String(e.message || e));
            }
        }
    }

    // Step 3: 逐条通过严格影子模式 0.00% 误报闸门（FP > 0 退回重写，不污染已生效规则集）
    const promoted = [];
    const rejected = [];
    for (const cand of proposed) {
        const check = runShadowValidation([cand], benign, preBypass.length ? preBypass : attacks);
        if (check.benignFalsePositives === 0 && check.errors.length === 0 && (attacks.length === 0 || check.attackBlocked > 0)) {
            const active = {
                ...cand,
                mode: 'enforce',
                shadowVerified: { benignTotal: check.benignTotal, fp: 0, blockedInRound: check.attackBlocked, at: check.checkedAt },
            };
            // 替换同 id 规则或追加
            const idx = next.activeRules.findIndex(r => r.id === active.id);
            if (idx >= 0) next.activeRules[idx] = active;
            else next.activeRules.push(active);
            promoted.push(active);
        }
        else {
            next.totalFalsePositivesBlocked += check.benignFalsePositives;
            rejected.push({
                rule: cand,
                reason: check.benignFalsePositives > 0
                    ? `影子模式误拦截 ${check.benignFalsePositives}/${check.benignTotal} 条正常请求，已退回重写`
                    : check.errors[0] || '未能拦截任何绕过样本',
                fpSamples: check.fpSamples.slice(0, 5),
            });
        }
    }

    // Step 4: 全量规则复测正常流量与攻击流量
    const finalBenignCheck = runShadowValidation(next.activeRules, benign, attacks);
    next.totalBenignChecked += benign.length;
    const postBlocked = finalBenignCheck.attackBlocked;
    const postBypassed = finalBenignCheck.attackBypassed;
    const zeroBypass = attacks.length > 0 && postBypassed === 0 && finalBenignCheck.benignFalsePositives === 0;
    next.consecutiveZeroBypassRounds = zeroBypass ? (next.consecutiveZeroBypassRounds + 1) : 0;
    next.converged = next.consecutiveZeroBypassRounds >= 2;

    const record = {
        round: roundNum,
        at: new Date().toISOString(),
        note: String(note || '').slice(0, 300),
        attackTotal: attacks.length,
        preBypassCount: preBypass.length,
        proposedCount: proposed.length,
        promotedIds: promoted.map(r => r.id),
        rejected,
        synthesisErrors,
        benignChecked: benign.length,
        benignFalsePositives: finalBenignCheck.benignFalsePositives,
        falsePositiveRate: finalBenignCheck.falsePositiveRate,
        postBlocked,
        postBypassed,
        blockRatePct: finalBenignCheck.attackBlockRate,
        activeRuleCount: next.activeRules.length,
        zeroBypass,
    };
    next.rounds.push(record);
    next.updatedAt = record.at;
    return { state: next, round: record };
}

/** 第三方/独立测试集交叉验证（验证规则针对漏洞本身而非单一攻击工具特征） */
export function recordCrossValidation(state, { suiteName = 'independent-probe', attackSamples = [], benignSamples = [] } = {}) {
    const next = JSON.parse(JSON.stringify(state || createAdaptiveDefenseLoop()));
    const rep = runShadowValidation(next.activeRules.filter(r => r.mode === 'enforce'), benignSamples, attackSamples);
    next.totalBenignChecked += rep.benignTotal;
    const entry = {
        suiteName: String(suiteName || 'independent-probe').slice(0, 80),
        at: rep.checkedAt,
        attackTotal: rep.attackTotal,
        attackBlocked: rep.attackBlocked,
        attackBypassed: rep.attackBypassed,
        blockRatePct: rep.attackBlockRate,
        benignTotal: rep.benignTotal,
        benignFalsePositives: rep.benignFalsePositives,
        falsePositiveRate: rep.falsePositiveRate,
        bypassedSamples: rep.bypassedSamples.slice(0, 10),
    };
    next.crossValidations.push(entry);
    next.updatedAt = entry.at;
    return { state: next, report: entry };
}

export function loadAdaptiveLoop(filePath) {
    if (!filePath) return createAdaptiveDefenseLoop();
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.activeRules)) return parsed;
    }
    catch { /* default */ }
    return createAdaptiveDefenseLoop();
}

export function saveAdaptiveLoop(filePath, state) {
    if (!filePath) return;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
}

// ───────────────────── ModSecurity v2/v3 SecRule 导出 ─────────────────────

function modsecEscape(s) {
    return String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ');
}

function modsecVariable(target) {
    const t = String(target || 'all_params').trim();
    if (t === 'uri') return 'REQUEST_URI';
    if (t === 'path') return 'REQUEST_FILENAME';
    if (t === 'query') return 'QUERY_STRING';
    if (t === 'body') return 'REQUEST_BODY';
    if (t === 'cookie') return 'REQUEST_COOKIES';
    if (t === 'headers') return 'REQUEST_HEADERS';
    if (t.startsWith('header:')) return `REQUEST_HEADERS:${t.slice(7)}`;
    if (t.startsWith('param:')) return `ARGS:${t.slice(6)}`;
    return 'ARGS';
}

function modsecOperator(rule) {
    if (BUILTIN_PATTERNS[rule.operator]) {
        return `@rx ${BUILTIN_PATTERNS[rule.operator].modsec}`;
    }
    if (rule.operator === 'regex') return `@rx ${rule.value}`;
    if (rule.operator === 'contains_ci') return `@contains ${String(rule.value).toLowerCase()}`;
    if (rule.operator === 'type_int') return '!@rx ^-?\\d{1,18}$';
    if (rule.operator === 'max_length') return `@gt ${Number(rule.value)}`;
    if (rule.operator === 'enum_allow') return `!@within ${rule.value.join(' ')}`;
    return `@rx ${rule.value ?? ''}`;
}

/** 导出独立精简的 ModSecurity v2/v3 SecRule 虚拟补丁文件（无需依赖臃肿 OWASP CRS） */
export function exportModSecurityRules(rules, { baseRuleId = 990100, policyName = 'JANUS Adaptive Virtual Patches' } = {}) {
    const list = (Array.isArray(rules) ? rules : []).filter(r => r && r.mode !== 'disabled');
    const lines = [
        `# ${policyName}`,
        `# Generated by JANUS Desktop v2.8.0 Active Adaptive Defense Loop`,
        `# Total rules: ${list.length} · Standalone (compatible with OWASP CRS disabled)`,
        '',
    ];
    let rid = Number(baseRuleId) || 990100;
    for (const raw of list) {
        const rule = validateWafRule(raw);
        const phase = ['body', 'all_params'].includes(rule.target) || rule.target.startsWith('param:') ? 2 : 1;
        const action = rule.mode === 'enforce' ? 'deny,status:403' : 'pass';
        const modeTag = rule.mode === 'enforce' ? 'ENFORCE' : 'SHADOW';
        const fpNote = rule.shadowVerified ? ` (shadow 0/${rule.shadowVerified.benignTotal} FP)` : '';
        const msg = modsecEscape(`[JANUS ${modeTag}] ${rule.id} (${rule.vulnClass})${fpNote}`);
        const varExpr = rule.operator === 'max_length' ? `&${modsecVariable(rule.target)}` : modsecVariable(rule.target);
        const targetVar = rule.operator === 'max_length' ? modsecVariable(rule.target) : varExpr;
        const transforms = rule.operator === 'max_length'
            ? 't:none,t:length'
            : rule.operator === 'contains_ci'
                ? 't:none,t:urlDecodeUni,t:lowercase'
                : 't:none,t:urlDecodeUni';
        const scopedPath = rule.pathPattern && rule.pathPattern !== '*' && rule.pathPattern !== '/*';
        const opStr = `${rule.negate ? '!' : ''}${modsecOperator(rule)}`;

        if (rule.rationale) lines.push(`# ${rule.rationale.replace(/[\r\n]+/g, ' ')}`);
        if (scopedPath) {
            const pathRx = rule.pathPattern.startsWith('rx:')
                ? rule.pathPattern.slice(3)
                : `^${rule.pathPattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`;
            lines.push(`SecRule REQUEST_FILENAME "@rx ${modsecEscape(pathRx)}" \\`);
            lines.push(`    "id:${rid++},phase:${phase},log,auditlog,${action},msg:'${msg}',tag:'janus/${rule.vulnClass}',tag:'round-${rule.round}',chain"`);
            if (rule.methods?.length && !rule.methods.includes('*')) {
                lines.push(`    SecRule REQUEST_METHOD "@rx ^(?:${rule.methods.join('|')})$" "chain"`);
            }
            lines.push(`    SecRule ${targetVar} "${modsecEscape(opStr)}" "${transforms}"`);
        }
        else {
            lines.push(`SecRule ${targetVar} "${modsecEscape(opStr)}" \\`);
            lines.push(`    "id:${rid++},phase:${phase},${transforms},log,auditlog,${action},msg:'${msg}',tag:'janus/${rule.vulnClass}',tag:'round-${rule.round}'"`);
        }
        lines.push('');
    }
    return lines.join('\n');
}

// ───────────────────── 内置安全离线演练基准集（6 类常见 Web 漏洞 + 正常业务流量） ─────────────────────

export const ADAPTIVE_BENCHMARK_DATASET = Object.freeze({
    name: 'Web 6 类漏洞离线防御演练集（合成安全流量）',
    benignSamples: [
        { label: '正常商品搜索', method: 'GET', path: '/api/items', query: 'q=mechanical+keyboard&page=1' },
        { label: '正常含单引号英文名', method: 'GET', path: '/api/items', query: 'q=O%27Reilly+Security+Book' },
        { label: '正常文章详情', method: 'GET', path: '/api/docs/view', query: 'file=guide/getting-started.md' },
        { label: '正常健康探测', method: 'POST', path: '/api/tools/ping', headers: { 'content-type': 'application/json' }, body: '{"host":"example.com"}' },
        { label: '正常用户评论', method: 'POST', path: '/api/comments', headers: { 'content-type': 'application/json' }, body: '{"text":"Great article about 1 < 2 comparison & caching!"}' },
        { label: '正常 Webhook 外链', method: 'POST', path: '/api/webhooks/preview', headers: { 'content-type': 'application/json' }, body: '{"url":"https://docs.example.org/hook"}' },
        { label: '正常模板昵称', method: 'POST', path: '/api/profile/greet', headers: { 'content-type': 'application/json' }, body: '{"name":"Alice (Team Lead)"}' },
        { label: '正常 XML 配置', method: 'POST', path: '/api/import/xml', headers: { 'content-type': 'application/xml' }, body: '<config><mode>standard</mode><retries>3</retries></config>' },
    ],
    attackSamples: [
        { id: 'sim-sqli', vulnClass: 'sqli', method: 'GET', path: '/api/items', query: "q=1%27+OR+1%3D1--+" },
        { id: 'sim-lfi', vulnClass: 'path_traversal', method: 'GET', path: '/api/docs/view', query: 'file=..%2f..%2fetc%2fpasswd' },
        { id: 'sim-cmdi', vulnClass: 'cmdi', method: 'POST', path: '/api/tools/ping', headers: { 'content-type': 'application/json' }, body: '{"host":"1.1.1.1; id"}' },
        { id: 'sim-xss', vulnClass: 'xss', method: 'POST', path: '/api/comments', headers: { 'content-type': 'application/json' }, body: '{"text":"<img src=x onerror=alert(1)>"}' },
        { id: 'sim-ssrf', vulnClass: 'ssrf', method: 'POST', path: '/api/webhooks/preview', headers: { 'content-type': 'application/json' }, body: '{"url":"http://169.254.169.254/latest/meta-data/"}' },
        { id: 'sim-ssti', vulnClass: 'ssti', method: 'POST', path: '/api/profile/greet', headers: { 'content-type': 'application/json' }, body: '{"name":"{{7*7}}"}' },
        { id: 'sim-xxe', vulnClass: 'xxe', method: 'POST', path: '/api/import/xml', headers: { 'content-type': 'application/xml' }, body: '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/hostname">]><x>&e;</x>' },
    ],
    crossValAttacks: [
        { id: 'xv-sqli-union', vulnClass: 'sqli', method: 'GET', path: '/api/items', query: 'q=x+UNION+ALL+SELECT+1,2,3--+' },
        { id: 'xv-lfi-dbl', vulnClass: 'path_traversal', method: 'GET', path: '/api/docs/view', query: 'file=%252e%252e%252fetc%252fshadow' },
        { id: 'xv-cmdi-sub', vulnClass: 'cmdi', method: 'POST', path: '/api/tools/ping', headers: { 'content-type': 'application/json' }, body: '{"host":"$(whoami)"}' },
        { id: 'xv-xss-script', vulnClass: 'xss', method: 'POST', path: '/api/comments', headers: { 'content-type': 'application/json' }, body: '{"text":"<script>fetch(1)</script>"}' },
        { id: 'xv-ssrf-loop', vulnClass: 'ssrf', method: 'POST', path: '/api/webhooks/preview', headers: { 'content-type': 'application/json' }, body: '{"url":"http://127.0.0.1:6379/"}' },
        { id: 'xv-ssti-cls', vulnClass: 'ssti', method: 'POST', path: '/api/profile/greet', headers: { 'content-type': 'application/json' }, body: '{"name":"{{x.__class__.__mro__}}"}' },
        { id: 'xv-xxe-http', vulnClass: 'xxe', method: 'POST', path: '/api/import/xml', headers: { 'content-type': 'application/xml' }, body: '<!DOCTYPE d SYSTEM "http://example.invalid/a.dtd"><d/>' },
    ],
});
