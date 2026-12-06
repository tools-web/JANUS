/**
 * 0.99.10：从模型回复里稳妥地取出 JSON。
 * 依据用户日志（2026-11-20 workflows.optimize「模型返回的内容不是有效的 JSON」）：原来只认第一个 ``` 代码块，
 * 或者第一个 { 到最后一个 } 之间——回复里带 <think>、正文里出现别的花括号、末尾多一个逗号、写了 // 注释，就整个失败。
 * 现在：去掉思考段 → 依次试所有代码块和所有顶层 {…}/[…]（长的优先）→ 每个候选先原样解析，不行再做字符串感知的修补
 * （去注释、去尾逗号、键名的中文引号）。都不行才报错。
 */

/** 去掉 <think>…</think>；只有结束标签（有的服务把开头吃掉了）时，丢掉它之前的全部 */
export function stripThinking(text) {
    let s = String(text ?? '').replace(/^﻿/, '');
    s = s.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '');
    const close = s.search(/<\/think(?:ing)?>/i);
    if (close >= 0)
        s = s.slice(s.indexOf('>', close) + 1);
    return s;
}

/** 字符串感知地找出所有顶层的 {…} / […] 片段（不会被字符串里的括号骗） */
export function balancedBlocks(s) {
    const out = [];
    let depth = 0;
    let start = -1;
    let inStr = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            if (c === '\\')
                i++;
            else if (c === '"')
                inStr = false;
            continue;
        }
        if (c === '"' && depth > 0) {
            inStr = true;
            continue;
        }
        if (c === '{' || c === '[') {
            if (depth === 0)
                start = i;
            depth++;
        }
        else if ((c === '}' || c === ']') && depth > 0) {
            depth--;
            if (depth === 0 && start >= 0) {
                out.push(s.slice(start, i + 1));
                start = -1;
            }
        }
    }
    return out;
}

/** 字符串感知的修补：去 // 和 /* *\/ 注释、去 } ] 前的多余逗号、把键名两边的中文引号换成英文引号 */
export function repairJson(src) {
    let s = String(src).replace(/[“”]([^“”"\n]{1,120})[“”](\s*[:：])/g, '"$1"$2');
    let out = '';
    let inStr = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            out += c;
            if (c === '\\') {
                out += s[i + 1] ?? '';
                i++;
            }
            else if (c === '"')
                inStr = false;
            continue;
        }
        if (c === '"') {
            inStr = true;
            out += c;
            continue;
        }
        if (c === '/' && s[i + 1] === '/') {
            while (i < s.length && s[i] !== '\n')
                i++;
            out += '\n';
            continue;
        }
        if (c === '/' && s[i + 1] === '*') {
            const end = s.indexOf('*/', i + 2);
            i = end < 0 ? s.length : end + 1;
            continue;
        }
        if (c === '：' && /"\s*$/.test(out)) {
            out += ':';
            continue;
        }
        out += c;
    }
    // 尾逗号：上面已经去掉注释，这里只需要避开字符串
    let fixed = '';
    inStr = false;
    for (let i = 0; i < out.length; i++) {
        const c = out[i];
        if (inStr) {
            fixed += c;
            if (c === '\\') {
                fixed += out[i + 1] ?? '';
                i++;
            }
            else if (c === '"')
                inStr = false;
            continue;
        }
        if (c === '"')
            inStr = true;
        if (c === ',') {
            let j = i + 1;
            while (j < out.length && /\s/.test(out[j]))
                j++;
            if (out[j] === '}' || out[j] === ']')
                continue;
        }
        fixed += c;
    }
    return fixed;
}

function tryParse(c) {
    try {
        return { ok: true, value: JSON.parse(c) };
    }
    catch { }
    const repaired = repairJson(c);
    try {
        return { ok: true, value: JSON.parse(repaired) };
    }
    catch {
        return { ok: false };
    }
}

/**
 * 取出回复里的 JSON。want = 'object'（默认，只要对象）| 'array' | 'any'。
 * @throws Error 找不到能解析的 JSON 时
 */
export function extractJson(text, want = 'object') {
    const s = stripThinking(text);
    const fences = [...s.matchAll(/```[ \t]*(?:json5?|JSON)?[ \t]*\r?\n?([\s\S]*?)```/g)].map(m => m[1].trim());
    const blocks = balancedBlocks(s).sort((a, b) => b.length - a.length);
    const seen = new Set();
    for (const c of [s.trim(), ...fences, ...blocks]) {
        if (!c || seen.has(c))
            continue;
        seen.add(c);
        const r = tryParse(c);
        if (!r.ok)
            continue;
        const v = r.value;
        if (want === 'any' || (want === 'array' ? Array.isArray(v) : v && typeof v === 'object' && !Array.isArray(v)))
            return v;
    }
    throw new Error('模型返回的内容不是有效的 JSON');
}
