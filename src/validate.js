// 0.16.0 工具参数预校验 + 按模型记常犯的参数错误。
// 调用工具前先按 schema 查一遍（缺字段、类型不对、枚举值不对），直接返回具体错误和正确示例，不白跑一次工具。
// 同一个模型在同一个工具上反复犯同一种错，就把一条提醒加到这个模型看到的工具描述末尾（参考 Trace-Free+ / schema-first 工具 API）。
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
