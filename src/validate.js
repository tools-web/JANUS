// 0.16.0 工具参数预校验 + 按模型记常犯的参数错误。
// 调用工具前先按 schema 查一遍（缺字段、类型不对、枚举值不对），直接返回具体错误和正确示例，不白跑一次工具。
// 内部实现说明
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
const STATS_FILE = path.join(PATHS.home, 'tool-stats.json');
const THRESHOLD = 3;
const typeName = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
function matches(type, v) {
    switch (type) {
        case 'string': return typeof v === 'string';
        case 'integer': return typeof v === 'number' && Number.isInteger(v);
        case 'number': return typeof v === 'number';
        case 'boolean': return typeof v === 'boolean';
        case 'array': return Array.isArray(v);
        case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
        default: return true;
    }
}
/**
 * 2.49.0：对大模型常见的无歧义序列化小错做就地无损纠偏（零静默丢数据，省去一整轮无效报错重试）：
 * - integer/number 字段收到纯数字字符串（"50" → 50）
 * - boolean 字段收到 "true"/"false" 字符串（"true" → true）
 * - array/object 字段收到 JSON 字符串（'["T1"]' → ["T1"]）
 * - string enum 字段仅大小写不同且唯一匹配时规范为准确枚举值
 */
export function coerceInputToSchema(schema, input) {
    const fixes = [];
    if (!schema || schema.type !== 'object' || typeof schema.properties !== 'object')
        return fixes;
    if (!input || typeof input !== 'object' || Array.isArray(input) || '__invalid_json' in input)
        return fixes;

    const coerceScalar = (type, v) => {
        if (typeof v !== 'string')
            return { ok: false, val: v };
        const s = v.trim();
        if (!s)
            return { ok: false, val: v };
        if (type === 'integer' && /^-?\d+$/.test(s)) {
            const n = Number(s);
            if (Number.isSafeInteger(n))
                return { ok: true, val: n };
        }
        else if (type === 'number' && /^-?(?:\d+\.?\d*|\.\d+)$/.test(s)) {
            const n = Number(s);
            if (Number.isFinite(n))
                return { ok: true, val: n };
        }
        else if (type === 'boolean') {
            if (/^true$/i.test(s))
                return { ok: true, val: true };
            if (/^false$/i.test(s))
                return { ok: true, val: false };
        }
        return { ok: false, val: v };
    };

    for (const [name, spec] of Object.entries(schema.properties)) {
        const v = input[name];
        if (v === undefined || v === null || !spec || typeof spec !== 'object')
            continue;
        if (spec.type && !matches(spec.type, v)) {
            if (spec.type === 'integer' || spec.type === 'number' || spec.type === 'boolean') {
                const c = coerceScalar(spec.type, v);
                if (c.ok) {
                    input[name] = c.val;
                    fixes.push(`${name}: ${typeof v} → ${spec.type}`);
                }
            }
            else if ((spec.type === 'array' || spec.type === 'object') && typeof v === 'string') {
                const trimmed = v.trim();
                if ((spec.type === 'array' && trimmed.startsWith('[')) || (spec.type === 'object' && trimmed.startsWith('{'))) {
                    try {
                        const parsed = JSON.parse(trimmed);
                        if (matches(spec.type, parsed)) {
                            input[name] = parsed;
                            fixes.push(`${name}: JSON string → ${spec.type}`);
                        }
                    }
                    catch { }
                }
            }
        }
        // 数组元素标量纠偏（如 ["1", "2"] → [1, 2]）
        if (spec.type === 'array' && spec.items?.type && Array.isArray(input[name])) {
            const itType = spec.items.type;
            if (itType === 'integer' || itType === 'number' || itType === 'boolean') {
                let itemCoerced = false;
                const nextArr = input[name].map(item => {
                    if (matches(itType, item))
                        return item;
                    const c = coerceScalar(itType, item);
                    if (c.ok) {
                        itemCoerced = true;
                        return c.val;
                    }
                    return item;
                });
                if (itemCoerced) {
                    input[name] = nextArr;
                    fixes.push(`${name}[]: coerced items to ${itType}`);
                }
            }
        }
        // 字符串枚举大小写唯一匹配规范化
        if (Array.isArray(spec.enum) && typeof input[name] === 'string' && !spec.enum.includes(input[name])) {
            const low = input[name].trim().toLowerCase();
            const hits = spec.enum.filter(x => typeof x === 'string' && x.toLowerCase() === low);
            if (hits.length === 1) {
                fixes.push(`${name}: ${JSON.stringify(input[name])} → ${JSON.stringify(hits[0])}`);
                input[name] = hits[0];
            }
        }
    }
    return fixes;
}

/**
 * 按 schema 校验输入，返回 [{ key, message }]（没问题就空数组）。只认明确的错：必填缺失、类型不符、枚举不符。
 * key 是稳定的错误标识（用来按模型计数）。
 */
export function validateInput(schema, input) {
    const errs = [];
    if (!schema || schema.type !== 'object' || typeof schema.properties !== 'object')
        return errs;
    const obj = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    for (const name of schema.required ?? [])
        if (obj[name] === undefined || obj[name] === null)
            errs.push({ key: `missing:${name}`, message: `missing required parameter "${name}"` });
    for (const [name, spec] of Object.entries(schema.properties)) {
        const v = obj[name];
        if (v === undefined || v === null || !spec || typeof spec !== 'object')
            continue;
        if (spec.type && !matches(spec.type, v)) {
            errs.push({ key: `type:${name}`, message: `parameter "${name}" must be ${spec.type}, got ${typeName(v)}` });
            continue;
        }
        if (Array.isArray(spec.enum) && !spec.enum.includes(v))
            errs.push({ key: `enum:${name}`, message: `parameter "${name}" must be one of ${spec.enum.map(x => JSON.stringify(x)).join(', ')}, got ${JSON.stringify(v)}` });
        if (spec.type === 'array' && spec.items?.type && Array.isArray(v))
            for (let i = 0; i < v.length; i++)
                if (!matches(spec.items.type, v[i])) {
                    errs.push({ key: `item:${name}`, message: `every item of "${name}" must be ${spec.items.type} (item ${i} is ${typeName(v[i])})` });
                    break;
                }
    }
    return errs;
}
/** 错误信息 + 一个正确示例（从 schema 的必填项和枚举凑一个最小对象） */
export function invalidInputMessage(toolName, schema, errs) {
    const example = {};
    for (const name of schema?.required ?? []) {
        const spec = schema.properties?.[name] ?? {};
        example[name] = spec.enum?.[0] ?? (spec.type === 'integer' || spec.type === 'number' ? 1 : spec.type === 'boolean' ? true : spec.type === 'array' ? [] : spec.type === 'object' ? {} : `<${name}>`);
    }
    return `Invalid arguments for ${toolName}: ${errs.map(e => e.message).join('; ')}. Fix the arguments and call it again — a minimal valid call looks like ${toolName}(${JSON.stringify(example)}). The tool was not run.`;
}
// ── 按模型统计常犯的参数错误，存本机 ~/.solo/tool-stats.json ──
let cache;
function load() {
    if (cache)
        return cache;
    try {
        cache = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
    }
    catch {
        cache = {};
    }
    return cache;
}
/** 记一次某模型在某工具上的参数错误（按 errKey 计数）；返回这个 key 的最新计数 */
export function recordToolError(model, tool, errKey) {
    if (!model || !tool || !errKey)
        return 0;
    const s = load();
    const m = (s[model] ??= {});
    const t = (m[tool] ??= {});
    t[errKey] = (t[errKey] ?? 0) + 1;
    try {
        fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true });
        fs.writeFileSync(STATS_FILE, JSON.stringify(s));
    }
    catch { }
    return t[errKey];
}
/** 这个模型在某工具上已经反复犯（>= 阈值）的参数错误，转成一句句提醒（加到工具描述末尾） */
export function toolRules(model, toolName, schema) {
    const t = load()[model]?.[toolName];
    if (!t)
        return [];
    const rules = [];
    for (const [key, n] of Object.entries(t)) {
        if (n < THRESHOLD)
            continue;
        const [kind, field] = key.split(':');
        const spec = schema?.properties?.[field];
        if (kind === 'missing')
            rules.push(`always include "${field}"`);
        else if (kind === 'type')
            rules.push(`"${field}" must be a ${spec?.type ?? 'valid'} value`);
        else if (kind === 'enum')
            rules.push(`"${field}" must be one of ${(spec?.enum ?? []).map(x => JSON.stringify(x)).join(', ')}`);
        else if (kind === 'item')
            rules.push(`every item of "${field}" must be a ${spec?.items?.type ?? 'valid'} value`);
    }
    return rules;
}
