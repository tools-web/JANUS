import { canonicalToolName } from '../tool-names.js';
/** 修复字符串字面量内未转义的控制字符（\n/\r/\t）及字符串外的结尾多余逗号；不补齐未闭合引号或括号，防止误吞截断载荷 */
function repairLooseJsonStrings(s) {
    let out = '';
    let inStr = false;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (inStr) {
            if (ch === '\\') {
                out += i + 1 < s.length ? ch + s[++i] : ch;
            }
            else if (ch === '"') {
                inStr = false;
                out += ch;
            }
            else if (ch === '\n') out += '\\n';
            else if (ch === '\r') out += '\\r';
            else if (ch === '\t') out += '\\t';
            else out += ch;
        }
        else if (ch === '"') {
            inStr = true;
            out += ch;
        }
        else if (ch === ',') {
            let j = i + 1;
            while (j < s.length && /\s/.test(s[j])) j++;
            if (s[j] === '}' || s[j] === ']') continue;
            out += ch;
        }
        else {
            out += ch;
        }
    }
    return inStr ? null : out;
}
/**
 * 2.6.23：本机模型常把 Windows 路径原样写进 JSON："C:\Users\me\tmp\a.txt"——\U 不是合法转义，整段解析失败（白耗一轮）。
 * 只在其他办法都失败后才用：盘符开头的字符串里每个单独的反斜杠都当字面量（否则 \tmp 里的 \t 会被悄悄读成制表符）；
 * 其他字符串里只把不合法的转义（\ 后面不是 "\/bfnrtu）补成 \\。
 */
function repairWindowsPaths(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        if (s[i] !== '"') {
            out += s[i];
            continue;
        }
        let j = i + 1;
        while (j < s.length && s[j] !== '"') {
            if (s[j] === '\\') j++;
            j++;
        }
        if (j >= s.length) return null;
        const body = s.slice(i + 1, j);
        let fixed;
        if (/^[A-Za-z]:\\(?!\\)/.test(body) || /^\\\\[^\\]/.test(body))
            fixed = body.replace(/\\\\|\\"|\\/g, m => (m === '\\' ? '\\\\' : m));
        else
            fixed = body.replace(/\\(?!["\\/bfnrtu])/g, '\\\\');
        out += `"${fixed}"`;
        i = j;
    }
    return out;
}
/** 2.6.23：Python 字典写法（{'command': 'ls', 'all': True}）——单引号字符串改双引号、True/False/None 改 JSON；双引号字符串原样保留 */
function repairPythonDict(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '"') {
            const end = (() => { let j = i + 1; while (j < s.length && s[j] !== '"') { if (s[j] === '\\') j++; j++; } return j; })();
            if (end >= s.length) return null;
            out += s.slice(i, end + 1);
            i = end;
        }
        else if (ch === "'") {
            let j = i + 1, str = '';
            while (j < s.length && s[j] !== "'") {
                if (s[j] === '\\' && s[j + 1] === "'") { str += "'"; j += 2; continue; }
                if (s[j] === '\\') { str += s[j] + (s[j + 1] ?? ''); j += 2; continue; }
                str += s[j] === '"' ? '\\"' : s[j];
                j++;
            }
            if (j >= s.length) return null;
            out += `"${str}"`;
            i = j;
        }
        else {
            const w = s.slice(i).match(/^(True|False|None)\b/);
            if (w && !/[\w$]/.test(s[i - 1] ?? '')) {
                out += w[1] === 'True' ? 'true' : w[1] === 'False' ? 'false' : 'null';
                i += w[1].length - 1;
            }
            else out += ch;
        }
    }
    return out;
}
/** 2.6.72：剥离字符串外的 // 行注释与 /* 块注释，并为 JS 对象字面量未加引号的键名补上双引号（仅在严格 JSON 解析失败后兜底调用） */
export function repairJsObjectAndComments(s) {
    let stripped = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '"' || ch === "'") {
            const quote = ch;
            stripped += ch;
            i++;
            while (i < s.length && s[i] !== quote) {
                if (s[i] === '\\' && i + 1 < s.length) { stripped += s[i] + s[i + 1]; i += 2; continue; }
                stripped += s[i++];
            }
            if (i < s.length) stripped += s[i];
            continue;
        }
        if (ch === '/' && s[i + 1] === '/') {
            i += 2;
            while (i < s.length && s[i] !== '\n') i++;
            if (i < s.length) stripped += '\n';
            continue;
        }
        if (ch === '/' && s[i + 1] === '*') {
            const end = s.indexOf('*/', i + 2);
            if (end < 0) return null;
            i = end + 1;
            continue;
        }
        stripped += ch;
    }
    // 为 { 或 , 后紧跟的裸标识符键名补双引号：{ file_path: "a.py", limit: 10 } -> { "file_path": "a.py", "limit": 10 }
    let out = '';
    for (let i = 0; i < stripped.length; i++) {
        const ch = stripped[i];
        if (ch === '"' || ch === "'") {
            const quote = ch;
            out += ch;
            i++;
            while (i < stripped.length && stripped[i] !== quote) {
                if (stripped[i] === '\\' && i + 1 < stripped.length) { out += stripped[i] + stripped[i + 1]; i += 2; continue; }
                out += stripped[i++];
            }
            if (i < stripped.length) out += stripped[i];
            continue;
        }
        if (ch === '{' || ch === ',') {
            out += ch;
            let j = i + 1;
            let ws = '';
            while (j < stripped.length && /\s/.test(stripped[j])) ws += stripped[j++];
            const m = stripped.slice(j).match(/^([A-Za-z_$][A-Za-z0-9_$-]*)(\s*:)/);
            if (m) {
                out += `${ws}"${m[1]}"${m[2]}`;
                i = j + m[0].length - 1;
            }
            continue;
        }
        out += ch;
    }
    return out;
}
/** 解析工具参数：容忍代码块包裹、双重编码、结尾多余逗号、字符串内裸换行、JS 注释/裸键名与重复拼接的对象。无法解析返回 null */
export function parseToolArgs(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw))
        return raw;
    const s = String(raw ?? '').trim();
    if (!s)
        return {};
    const tries = [s];
    const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
    if (fence)
        tries.push(fence[1]);
    const repaired = repairLooseJsonStrings(fence ? fence[1] : s);
    if (repaired && !tries.includes(repaired))
        tries.push(repaired);
    // 2.6.23：前面都失败才会走到这些（合法 JSON 在第一次就解析成功，不会被改）
    const base = repaired ?? (fence ? fence[1] : s);
    const py = repairPythonDict(base);
    const py2 = py ? repairLooseJsonStrings(py) : null;
    const js = repairJsObjectAndComments(fence ? fence[1] : s);
    const jsPy = js ? repairPythonDict(js) : null;
    const jsClean = (jsPy ?? js) ? repairLooseJsonStrings(jsPy ?? js) : null;
    for (const t of [repairWindowsPaths(base), py2, py2 ? repairWindowsPaths(py2) : null, js, jsClean, jsClean ? repairWindowsPaths(jsClean) : null])
        if (t && !tries.includes(t))
            tries.push(t);
    for (const t of tries) {
        try {
            let v = JSON.parse(t);
            if (typeof v === 'string')
                v = JSON.parse(v);
            if (v && typeof v === 'object' && !Array.isArray(v))
                return v;
        }
        catch { }
    }
    // "{...}{...}" 或 "{...} // 尾随说明"：取出首个完整对象并走宽松修复链
    const first = firstObject(s);
    if (first && first.length < s.length) {
        try {
            const v = looseParse(first);
            if (v && typeof v === 'object' && !Array.isArray(v))
                return v;
        }
        catch { }
    }
    return null;
}
/** 从 s 开头找出第一个括号配平的 JSON 对象文本 */
function firstObject(s) {
    const start = s.indexOf('{');
    return start < 0 ? null : balanced(s, start);
}
/** 从 s[start]（'{' 或 '['）起，找出括号配平的那一段（跳过双引号与 Python 字典单引号字符串里的括号）；没配平返回 null */
function balanced(s, start) {
    let depth = 0;
    let quote = '';
    for (let i = start; i < s.length; i++) {
        const ch = s[i];
        if (quote) {
            if (ch === '\\')
                i++;
            else if (ch === quote)
                quote = '';
        }
        else if (ch === '"' || ch === "'")
            quote = ch;
        else if (ch === '{' || ch === '[')
            depth++;
        else if ((ch === '}' || ch === ']') && --depth === 0)
            return s.slice(start, i + 1);
    }
    return null;
}
/**
 * 2.6.24：工具调用外层（<tool_call> 里、整条回复是一个调用）也按参数那样宽松解析——本机模型常整段写成 Python 字典
 * {'name': 'shell', 'arguments': {...}}，以前外层 JSON.parse 失败、整段当普通文字，这一轮就结束了。先严格解析，失败才修。
 */
function looseParse(seg) {
    try {
        return JSON.parse(seg);
    }
    catch { }
    const r1 = repairLooseJsonStrings(seg);
    const py = repairPythonDict(r1 ?? seg);
    const js = repairJsObjectAndComments(seg);
    const jsClean = js ? repairLooseJsonStrings(repairPythonDict(js) ?? js) : null;
    for (const t of [r1, py, py ? repairLooseJsonStrings(py) : null, repairWindowsPaths(r1 ?? seg), py ? repairWindowsPaths(py) : null, js, jsClean, jsClean ? repairWindowsPaths(jsClean) : null]) {
        if (!t || t === seg)
            continue;
        try {
            return JSON.parse(t);
        }
        catch { }
    }
    throw new SyntaxError('not JSON');
}
/** s 里从头开始一个接一个的 JSON 值（对象 / 数组），中间允许空白、分号、逗号 */
function jsonValues(s) {
    const out = [];
    let i = 0;
    while (i < s.length) {
        while (i < s.length && /[\s;,]/.test(s[i]))
            i++;
        if (s[i] !== '{' && s[i] !== '[')
            break;
        const seg = balanced(s, i);
        if (!seg)
            break;
        try {
            out.push(looseParse(seg));
        }
        catch {
            break;
        }
        i += seg.length;
    }
    return out;
}
/** {name, arguments|parameters} / {function: {name, arguments}} → [名字, 参数]；不像工具调用返回 null */
function callShape(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v))
        return null;
    const f = v.function && typeof v.function === 'object' ? v.function : v;
    if (typeof f.name !== 'string')
        return null;
    const args = f.arguments ?? f.parameters ?? f.args ?? f.input;
    return [f.name, args === undefined ? {} : parseToolArgs(args)];
}
// ───────────────────────── 文本里的工具调用 ─────────────────────────
const DS_CALLS_BEGIN = '<｜tool▁calls▁begin｜>';
const DS_CALL_BEGIN = '<｜tool▁call▁begin｜>';
const DS_SEP = '<｜tool▁sep｜>';
const DS_CALL_END = '<｜tool▁call▁end｜>';
// DeepSeek V3.1/V3.2 DSML（全角 ｜ 与 ASCII | 两种网关形态）与 ASCII tool_sep 变体
const DSML_FC_FW = '<｜DSML｜function_calls>';
const DSML_INVOKE_FW = '<｜DSML｜invoke ';
const DSML_FC_ASCII = '<|DSML|function_calls>';
const DSML_INVOKE_ASCII = '<|DSML|invoke ';
const DS_SEP_ASCII = '<|tool_sep|>';
// Kimi K2：<|tool_calls_section_begin|><|tool_call_begin|>functions.名字:0<|tool_call_argument_begin|>{…}<|tool_call_end|>
const KIMI_SECTION = '<|tool_calls_section_begin|>';
const KIMI_BEGIN = '<|tool_call_begin|>';
const KIMI_ARGS = '<|tool_call_argument_begin|>';
const KIMI_END = '<|tool_call_end|>';
// Mistral：[TOOL_CALLS][{"name":…,"arguments":…}] 或新版 [TOOL_CALLS]名字[ARGS]{…}
const MISTRAL = '[TOOL_CALLS]';
// Llama 3.x：<|python_tag|>{"name":…,"parameters":…}（多个调用用 ; 分隔）
const LLAMA = '<|python_tag|>';
// 内部实现说明
const XML_FC_OPEN = '<function_calls>';
const XML_ANTML_FC_OPEN = '<antml:function_calls>';
const XML_INVOKE_OPEN = '<invoke ';
const XML_ANTML_INVOKE_OPEN = '<antml:invoke ';
const MINIMAX_TC_OPEN = '<minimax:tool_call>';
const LFM_TC_OPEN = '<|tool_call_start|>';
const FENCED_TC_OPEN = '```tool_call';
const MARKERS = [DS_CALLS_BEGIN, DS_CALL_BEGIN, DSML_FC_FW, DSML_INVOKE_FW, DSML_FC_ASCII, DSML_INVOKE_ASCII, '<tool_call>', '<tool_calls>', MINIMAX_TC_OPEN, LFM_TC_OPEN, FENCED_TC_OPEN, '<function=', XML_FC_OPEN, XML_ANTML_FC_OPEN, XML_INVOKE_OPEN, XML_ANTML_INVOKE_OPEN, KIMI_SECTION, KIMI_BEGIN, MISTRAL, LLAMA];
/** 正文里第一个工具调用标记的位置；没有返回 -1 */
export function toolMarkerIndex(text) {
    let best = -1;
    for (const m of MARKERS) {
        const i = text.indexOf(m);
        if (i >= 0 && (best < 0 || i < best))
            best = i;
    }
    return best;
}
/** 文本末尾是不是某个标记的开头（流式输出时先别显示，等确认）；是就返回那个开头的位置，否则 -1 */
export function endsWithMarkerPrefix(text) {
    let best = -1;
    for (const m of MARKERS)
        for (let k = Math.min(m.length - 1, text.length); k > 0; k--)
            if (text.endsWith(m.slice(0, k))) {
                const at = text.length - k;
                if (best < 0 || at < best)
                    best = at;
                break;
            }
    return best;
}
/**
 * 从正文里解析工具调用。支持：
 * - DeepSeek：<｜tool▁call▁begin｜>[function<｜tool▁sep｜>]名字[<｜tool▁sep｜>|\n```json]参数<｜tool▁call▁end｜>
 * - GLM：<tool_call>名字<arg_key>k</arg_key><arg_value>v</arg_value></tool_call>
 * 内部实现说明
 * - Qwen3-Coder：<tool_call><function=名字><parameter=k>v</parameter></function></tool_call>
 * - Llama：<function=名字>{...}</function>
 * 只返回名字在 tools 里、参数能解析的调用。
 */
export function extractTextToolCalls(text, tools) {
    const known = new Map(tools.map(t => [t.name, t]));
    // 2.6.23：本机模型借用别家工具名（"shell"、"read_file"）写在 <tool_call> 里时，以前因名字不在列表里整段当普通文字、这一轮就停了。
    // 能无歧义对上真工具的也认（仍保留原名，由 agent 纠正并告诉模型）；对不上的照旧不认，免得把解释格式的文字当成调用
    const resolve = (name) => known.get(name) ?? known.get(canonicalToolName(name, [...known.keys()]));
    const out = [];
    const push = (name, input) => {
        name = name.trim().replace(/^functions?\./, '');
        if (resolve(name) && input)
            out.push({ name, input });
    };
    /** 按 schema 里的类型还原 XML 形式参数的值 */
    const coerce = (name, key, raw) => {
        const type = resolve(name.trim())?.schema?.properties?.[key]?.type;
        if (type === 'string' || type === undefined && !/^\s*[[{\d"tfn-]/.test(raw))
            return raw;
        try {
            return JSON.parse(raw);
        }
        catch {
            return raw;
        }
    };
    /** <function=名字> 后面的参数：JSON，或者 <parameter=k>v</parameter> 列表（Qwen3-Coder） */
    const functionArgs = (name, body) => {
        if (!/<parameter=/.test(body))
            return parseToolArgs(body.trim());
        const input = {};
        const pre = /<parameter=([^>\s]+)>([\s\S]*?)(?:<\/parameter>|(?=<parameter=)|$)/g;
        let p;
        while ((p = pre.exec(body)))
            input[p[1]] = coerce(name, p[1], p[2].replace(/^\r?\n/, '').replace(/\r?\n$/, ''));
        return input;
    };
    // Kimi K2 与 ASCII DeepSeek 网关变体共用 <|tool_call_begin|>：先按 Kimi K2 解析，未命中时无缝回落到 DeepSeek ASCII tool_sep / JSON 形态
    if (text.includes(KIMI_BEGIN)) {
        for (const part of text.split(KIMI_BEGIN).slice(1)) {
            const body = part.split(KIMI_END)[0];
            const at = body.indexOf(KIMI_ARGS);
            if (at >= 0) {
                const name = body.slice(0, at).trim().replace(/:\d+$/, '');
                push(name, parseToolArgs(body.slice(at + KIMI_ARGS.length).trim()));
                continue;
            }
            if (body.includes(DS_SEP_ASCII)) {
                const segs = body.split(DS_SEP_ASCII);
                let name = '';
                let args = '';
                if (segs.length >= 3) {
                    name = segs[1];
                    args = segs.slice(2).join(DS_SEP_ASCII);
                }
                else if (segs.length === 2) {
                    if (/^\s*function\s*$/.test(segs[0])) {
                        const fm = segs[1].match(/^([^\n`]+)\n?([\s\S]*)$/);
                        name = fm?.[1] ?? '';
                        args = fm?.[2] ?? '';
                    }
                    else {
                        name = segs[0];
                        args = segs[1];
                    }
                }
                if (name)
                    push(name, parseToolArgs(args.trim()));
                continue;
            }
            const trimmed = body.trim();
            if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                for (const v of jsonValues(trimmed)) {
                    for (const c of Array.isArray(v) ? v : [v]) {
                        const shape = callShape(c);
                        if (shape)
                            push(shape[0], shape[1]);
                    }
                }
            }
        }
        if (out.length)
            return out;
    }
    // DeepSeek V3.1/V3.2 DSML（<｜DSML｜invoke name="..."> / <|DSML|invoke name="...">）
    if (text.includes(DSML_INVOKE_FW) || text.includes(DSML_INVOKE_ASCII)) {
        const dsmlInvokeRe = /<[｜|]DSML[｜|]invoke\s+[^>]*?name=["']([\w.-]+)["'][^>]*>([\s\S]*?)(?:<\/[｜|]DSML[｜|]invoke>|$)/g;
        let dm;
        while ((dm = dsmlInvokeRe.exec(text))) {
            const name = dm[1];
            const body = dm[2];
            const paramRe = /<[｜|]DSML[｜|]parameter\s+([^>]*?)>([\s\S]*?)(?:<\/[｜|]DSML[｜|]parameter>|(?=<[｜|]DSML[｜|]parameter\s)|$)/g;
            let pm;
            let hasParam = false;
            const input = {};
            while ((pm = paramRe.exec(body))) {
                const attrs = pm[1];
                const nm = /name=["']([^"']+)["']/.exec(attrs);
                if (!nm)
                    continue;
                hasParam = true;
                const valRaw = pm[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '');
                const explicitStr = /\bstring=["']true["']/i.test(attrs);
                input[nm[1]] = explicitStr ? valRaw : coerce(name, nm[1], valRaw);
            }
            push(name, hasParam ? input : (body.trim() ? parseToolArgs(body.trim()) : {}));
        }
        if (out.length)
            return out;
    }
    // Mistral
    if (text.includes(MISTRAL)) {
        for (const part of text.split(MISTRAL).slice(1)) {
            const s = part.trim();
            if (s.startsWith('[') || s.startsWith('{')) {
                for (const v of jsonValues(s))
                    for (const c of Array.isArray(v) ? v : [v]) {
                        const shape = callShape(c);
                        if (shape)
                            push(shape[0], shape[1]);
                    }
            }
            else {
                const at = s.indexOf('[ARGS]');
                if (at > 0)
                    push(s.slice(0, at), parseToolArgs(firstObject(s.slice(at + 6)) ?? ''));
            }
        }
        return out;
    }
    // Llama 3.x
    if (text.includes(LLAMA)) {
        for (const v of jsonValues(text.slice(text.indexOf(LLAMA) + LLAMA.length).replace(/<\|eo[mt]_id\|>/g, '')))
            for (const c of Array.isArray(v) ? v : [v]) {
                const shape = callShape(c);
                if (shape)
                    push(shape[0], shape[1]);
            }
        return out;
    }
    // DeepSeek
    if (text.includes(DS_CALL_BEGIN)) {
        for (const part of text.split(DS_CALL_BEGIN).slice(1)) {
            const body = part.split(DS_CALL_END)[0];
            const segs = body.split(DS_SEP);
            let name;
            let args;
            if (segs.length >= 3) {
                name = segs[1];
                args = segs.slice(2).join(DS_SEP);
            }
            else if (segs.length === 2) {
                // "function<sep>name\n```json ... ```" 或 "name<sep>{...}"
                if (/^\s*function\s*$/.test(segs[0])) {
                    const m = segs[1].match(/^([^\n`]+)\n?([\s\S]*)$/);
                    name = m?.[1] ?? '';
                    args = m?.[2] ?? '';
                }
                else {
                    name = segs[0];
                    args = segs[1];
                }
            }
            else
                continue;
            push(name, parseToolArgs(args.trim()));
        }
        return out;
    }
    // <tool_call> … </tool_call>、```tool_call … ```、<|tool_call_start|> … <|tool_call_end|>
    const normalizedText = text
        .replace(/<\|tool_call_start\|>([\s\S]*?)(?:<\|tool_call_end\|>|<\/tool_call>|$)/g, '<tool_call>$1</tool_call>')
        .replace(/```tool_call\s*\r?\n([\s\S]*?)(?:```|$)/g, '<tool_call>$1</tool_call>');
    const re = /<(?:minimax:)?tool_call>([\s\S]*?)(?:<\/(?:minimax:)?tool_call>|$)/g;
    let m;
    while ((m = re.exec(normalizedText))) {
        const body = m[1].trim();
        const fn = body.match(/^<function=([\w.-]+)>([\s\S]*?)(?:<\/function>|$)/);
        if (fn) {
            push(fn[1], functionArgs(fn[1], fn[2]));
            continue;
        }
        const fenced = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
        const jsonCand = fenced ? fenced[1].trim() : body;
        if (jsonCand.startsWith('{') || jsonCand.startsWith('[')) {
            let matchedJson = false;
            for (const v of jsonValues(jsonCand)) {
                for (const c of Array.isArray(v) ? v : [v]) {
                    const shape = callShape(c);
                    if (shape) {
                        matchedJson = true;
                        push(shape[0], shape[1]);
                    }
                }
            }
            if (!matchedJson && jsonCand.startsWith('{')) {
                const j = parseToolArgs(jsonCand);
                const shape = callShape(j);
                if (shape)
                    push(shape[0], shape[1]);
            }
            continue;
        }
        // GLM：名字后面跟 <arg_key>/<arg_value> 对
        const name = body.split(/<arg_key>|\n/)[0];
        const input = {};
        const kv = /<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g;
        let a;
        while ((a = kv.exec(body)))
            input[a[1].trim()] = coerce(name, a[1].trim(), a[2]);
        push(name, input);
    }
    if (out.length)
        return out;
    // 内部实现说明
    const ire = /<(?:antml:)?invoke\s+[^>]*?name=["']([\w.-]+)["'][^>]*>([\s\S]*?)(?:<\/(?:antml:)?invoke>|$)/g;
    while ((m = ire.exec(text))) {
        const name = m[1];
        const body = m[2];
        const pre = /<(?:antml:)?parameter\s+name=["']([^"']+)["']\s*>([\s\S]*?)(?:<\/(?:antml:)?parameter>|(?=<(?:antml:)?parameter\s+name=)|$)/g;
        let p;
        let hasParam = false;
        const input = {};
        while ((p = pre.exec(body))) {
            hasParam = true;
            input[p[1]] = coerce(name, p[1], p[2].replace(/^\r?\n/, '').replace(/\r?\n$/, ''));
        }
        push(name, hasParam ? input : (body.trim() ? parseToolArgs(body.trim()) : {}));
    }
    if (out.length)
        return out;
    // <function=名字>{...}</function>
    const fre = /<function=([\w.-]+)>([\s\S]*?)<\/function>/g;
    while ((m = fre.exec(text)))
        push(m[1], functionArgs(m[1], m[2]));
    return out;
}
/**
 * 不支持原生工具调用的模型：整条回复（去掉空白和 ```json 围栏）就是一个或一组 {"name": 已知工具, "arguments"/"parameters": {...}}。
 * 只在“整条都是”时才认，正文里顺带贴的 JSON 示例不会被当成调用。
 */
export function extractBareToolCalls(text, tools) {
    let s = String(text ?? '').trim();
    const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
    if (fence)
        s = fence[1].trim();
    if (!s.startsWith('{') && !s.startsWith('['))
        return [];
    const seg = balanced(s, 0);
    if (seg !== s)
        return [];
    let v;
    try {
        v = looseParse(s); // 2.6.24：整条回复是 Python 字典写法的调用也认（名字仍须对得上真工具）
    }
    catch {
        return [];
    }
    const known = new Set(tools.map(t => t.name));
    const out = [];
    for (const c of Array.isArray(v) ? v : [v]) {
        const shape = callShape(c);
        const name = shape?.[0]?.trim().replace(/^functions?\./, '');
        // 2.6.23：别名同上（必须能无歧义对上真工具）
        if (!shape || !(known.has(name) || canonicalToolName(name, [...known])) || !shape[1])
            return []; // 有一项不像调用就整体不认
        out.push({ name, input: shape[1] });
    }
    return out;
}
