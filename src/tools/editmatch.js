// Edit 的匹配：
// 1. 支持 2026 Hashline 内容哈希行锚点（start_anchor / end_anchor，如 "42#a3"）——零复制漂移、编辑前强校验内容哈希防静默写坏；
// 2. 支持经典 old_string / new_string 精确匹配与安全容错链（引号统一 → 自动剥离 Read 行号/哈希前缀 → 行尾空白 → 缩进换算 → 双重转义 → 首尾空行）。
const normQuotes = (s) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
const HASH_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
/**
 * 2026 Hashline 确定性 2 字符行内容哈希（参考 Can Bölük "The Harness Problem"）：
 * 忽略首尾及连续空白差异，用 FNV-1a 映射到 2 位 [0-9a-z]（1296 空间），既极短省 token 又能第一时间拦下过期行号。
 */
export function lineHash(line) {
    const norm = String(line ?? '').replace(/\s+/g, ' ').trim();
    let h = 2166136261;
    for (let i = 0; i < norm.length; i++) {
        h ^= norm.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    const n = HASH_ALPHABET.length;
    return HASH_ALPHABET[h % n] + HASH_ALPHABET[((h >>> 8) ^ (h >>> 16)) % n];
}
/** 格式化带 Hashline 锚点的单行输出：" 42#a3\tcode" */
export function formatHashline(lineNo, line, width = 0) {
    return `${String(lineNo).padStart(width)}#${lineHash(line)}\t${line}`;
}
const READ_PREFIX_RE = /^[ \t]*\d+(?:#[0-9a-z]{2})?\t/;
/** 若模型把 Read 输出里的行号/Hashline 前缀误复制到每一行里，安全剥离之；只要有非空行不带前缀则不碰。 */
export function stripReadPrefix(s) {
    const lines = String(s ?? '').split('\n');
    const nonEmpty = lines.filter(l => l.length > 0);
    if (!nonEmpty.length || !nonEmpty.every(l => READ_PREFIX_RE.test(l)))
        return null;
    return lines.map(l => (l.length > 0 ? l.replace(READ_PREFIX_RE, '') : l)).join('\n');
}
function parseAnchor(raw, label) {
    const s = String(raw ?? '').trim();
    const m = /^(\d+)#([0-9a-z]{2})(?:\t|\||$)/i.exec(s);
    if (!m)
        throw new Error(`Invalid ${label} "${s}": expected "line#hash" from Read output (e.g. "42#a3").`);
    return { line: Number(m[1]), hash: m[2].toLowerCase() };
}
/**
 * Hashline 行锚点编辑：按 start_anchor（含）到 end_anchor（含，省略则仅替换单行）替换内容。
 * 写入前强校验每一端锚点行号与内容哈希；不匹配立刻拒绝并返回附近最新锚点，绝不静默写歪。
 */
export function applyAnchorEdit(text, startAnchor, endAnchor, newS, shown) {
    const start = parseAnchor(startAnchor, 'start_anchor');
    const end = endAnchor ? parseAnchor(endAnchor, 'end_anchor') : start;
    if (start.line < 1 || end.line < start.line)
        throw new Error(`Invalid anchor range ${start.line}..${end.line} in ${shown}.`);
    const trailingNl = text.endsWith('\n');
    const lines = (trailingNl ? text.slice(0, -1) : text).split('\n');
    if (text === '' && start.line === 1)
        throw new Error(`File ${shown} is empty; use Write or Edit with empty old_string.`);
    if (start.line > lines.length || end.line > lines.length)
        throw new Error(`Anchor out of range in ${shown}: file has ${lines.length} lines (requested ${start.line}..${end.line}).`);
    const snippetAround = (ln) => {
        const from = Math.max(0, ln - 3);
        const to = Math.min(lines.length, ln + 2);
        const w = String(to).length;
        return lines.slice(from, to).map((l, i) => formatHashline(from + i + 1, l, w)).join('\n');
    };
    const actualStartHash = lineHash(lines[start.line - 1]);
    if (actualStartHash !== start.hash) {
        throw new Error(`Hashline mismatch at start_anchor line ${start.line} in ${shown}: expected #${start.hash}, actual #${actualStartHash}. Current lines:\n${snippetAround(start.line)}`);
    }
    const actualEndHash = lineHash(lines[end.line - 1]);
    if (actualEndHash !== end.hash) {
        throw new Error(`Hashline mismatch at end_anchor line ${end.line} in ${shown}: expected #${end.hash}, actual #${actualEndHash}. Current lines:\n${snippetAround(end.line)}`);
    }
    const cleanNew = stripReadPrefix(newS) ?? newS;
    const oldBlock = lines.slice(start.line - 1, end.line).join('\n');
    if (oldBlock === cleanNew)
        throw new Error('No changes to make: replacement matches the anchored lines verbatim.');
    const repLines = cleanNew === '' ? [] : (cleanNew.endsWith('\n') ? cleanNew.slice(0, -1) : cleanNew).split('\n');
    const nextLines = [...lines.slice(0, start.line - 1), ...repLines, ...lines.slice(end.line)];
    let result = nextLines.join('\n');
    if (trailingNl && nextLines.length)
        result += '\n';
    const at = lines.slice(0, start.line - 1).reduce((n, l) => n + l.length + 1, 0);
    return { result, count: 1, at, replacement: repLines.join('\n'), anchor: true };
}
/** 按行比较找出所有匹配的块：返回起止位置和文件里实际的那几行 */
function lineMatches(text, search, eq) {
    const tl = text.split('\n');
    const sl = search.split('\n');
    if (sl.length > 1 && sl[sl.length - 1] === '')
        sl.pop();
    const offs = [];
    let o = 0;
    for (const l of tl) {
        offs.push(o);
        o += l.length + 1;
    }
    const out = [];
    for (let i = 0; i + sl.length <= tl.length; i++) {
        let ok = true;
        for (let j = 0; j < sl.length && ok; j++)
            ok = eq(tl[i + j], sl[j]);
        if (!ok)
            continue;
        const last = i + sl.length - 1;
        out.push({ start: offs[i], end: offs[last] + tl[last].length, lines: tl.slice(i, i + sl.length) });
        if (out.length > 5)
            break;
    }
    return { matches: out, searchLines: sl };
}
const lead = (l) => /^[ \t]*/.exec(l)[0];
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
/** 缩进单位：只由空格缩进的行的公约数（没有就按 4） */
function unitOf(lines) {
    let g = 0;
    for (const l of lines) {
        const ws = lead(l);
        if (l.trim() && ws && !ws.includes('\t'))
            g = gcd(g, ws.length);
    }
    return g >= 2 ? g : 4;
}
/**
 * old_string 的缩进和文件不一样（多一层 / 少一层，或者 tab 和空格混了）：
 * 按 old_string 和文件里实际那几行的对应关系，把 new_string 的缩进换算成文件的风格。
 */
function reindenter(searchLines, blockLines) {
    const first = searchLines.findIndex(l => l.trim());
    if (first < 0)
        return s => s;
    const su = unitOf(searchLines);
    const bu = unitOf(blockLines);
    const blockTabs = blockLines.some(l => l.trim() && lead(l).startsWith('\t'));
    const level = (ws, unit) => [...ws].filter(c => c === '\t').length + ws.replace(/\t/g, '').length / unit;
    const base = level(lead(searchLines[first]), su);
    const target = level(lead(blockLines[first]), blockTabs ? su : bu);
    const render = (lv) => {
        if (lv <= 0)
            return '';
        if (!blockTabs)
            return ' '.repeat(Math.round(lv * bu));
        const whole = Math.floor(lv + 1e-9);
        return '\t'.repeat(whole) + ' '.repeat(Math.round((lv - whole) * su));
    };
    return s => s.split('\n').map(line => (line.trim() ? render(target + level(lead(line), su) - base) + line.trimStart() : line)).join('\n');
}
const unescape = (s) => s.replace(/\\(n|t|r|'|"|`|\\|\$)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r' }[c] ?? c));
/** 只解 \uXXXX（含代理对），别的反斜杠原样保留 */
export const decodeUnicodeEscapes = (s) => s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
/**
 * 在 text 里把 oldS 换成 newS。找不到或不唯一时抛出给模型看的错误。
 * text / oldS / newS 都已经统一成 \n 换行。
 */
export function applyEdit(text, oldS, newS, replaceAll, shown) {
    // 1. 完全一致（或者只是弯引号 / 直引号不同）
    let actual = text.includes(oldS) ? oldS : null;
    if (!actual) {
        const i = normQuotes(text).indexOf(normQuotes(oldS));
        if (i >= 0)
            actual = text.slice(i, i + oldS.length);
    }
    if (actual) {
        const count = text.split(actual).length - 1;
        if (count > 1 && !replaceAll) {
            throw new Error(`Found ${count} matches of old_string. Add more surrounding context to make it unique, or set replace_all: true.`);
        }
        const at = text.indexOf(actual);
        const result = replaceAll ? text.split(actual).join(newS) : text.slice(0, at) + newS + text.slice(at + actual.length);
        return { result, count, at, replacement: newS };
    }
    // 2. 放宽匹配：必须唯一，不支持 replace_all
    const fuzzy = (how, start, end, replacement) => {
        if (replaceAll)
            throw new Error(`old_string was not found exactly (it only matches ${how}). replace_all needs an exact match: copy old_string from a fresh Read of the file.`);
        return { result: text.slice(0, start) + replacement + text.slice(end), count: 1, at: start, replacement, how };
    };
    const trimNl = (s) => s.replace(/\n$/, '');
    const tryLines = (eq, how, transform) => {
        const { matches, searchLines } = lineMatches(text, oldS, eq);
        if (matches.length > 1)
            throw new Error(`old_string was not found exactly, and ${matches.length} places match ${how}. Add more surrounding context to make it unique.`);
        if (matches.length === 1) {
            const m = matches[0];
            // 按行匹配的块不含最后的换行；old_string 带了换行的话 new_string 也去掉一个，避免多出空行
            const rep = transform(m.lines, searchLines)(oldS.endsWith('\n') ? trimNl(newS) : newS);
            return fuzzy(how, m.start, m.end, rep);
        }
        return null;
    };
    const r = tryLines((a, b) => a.trimEnd() === b.trimEnd(), 'when trailing whitespace is ignored', () => s => s) ??
        tryLines((a, b) => normQuotes(a.trim()) === normQuotes(b.trim()), 'when indentation is ignored', (lines, searchLines) => reindenter(searchLines, lines));
    if (r)
        return r;
    // 3. 转义多写了一层：old_string 里是字面的 \n、\t、\"
    if (/\\[ntr'"`\\$]/.test(oldS)) {
        const u = unescape(oldS);
        const n = text.split(u).length - 1;
        if (n === 1)
            return fuzzy('after removing an extra level of escaping', text.indexOf(u), text.indexOf(u) + u.length, unescape(newS));
    }
    // 3b. 0.99.8（ZCode edit-tool contract）：old_string 把字符写成了 \uXXXX 转义（如 < 代表 <）
    if (/\\u[0-9a-fA-F]{4}/.test(oldS)) {
        const u = decodeUnicodeEscapes(oldS);
        const n = text.split(u).length - 1;
        if (n === 1)
            return fuzzy('after decoding \\uXXXX escapes', text.indexOf(u), text.indexOf(u) + u.length, decodeUnicodeEscapes(newS));
    }
    // 4. 首尾多了空行
    const trimmed = oldS.replace(/^\n+|\n+$/g, '');
    if (trimmed && trimmed !== oldS && text.split(trimmed).length - 1 === 1) {
        const at = text.indexOf(trimmed);
        return fuzzy('without the leading/trailing blank lines', at, at + trimmed.length, newS.replace(/^\n+|\n+$/g, ''));
    }
    // 5. 模型不小心把 Read 输出的 "42\t" 或 "42#a3\t" 行号/哈希前缀带进了 old_string：剥离后若唯一匹配则安全应用
    const strippedOld = stripReadPrefix(oldS);
    if (strippedOld && strippedOld !== oldS) {
        const strippedNew = stripReadPrefix(newS) ?? newS;
        const n = text.split(strippedOld).length - 1;
        if (n === 1) {
            const at = text.indexOf(strippedOld);
            return fuzzy('after stripping Read line-number/hash prefixes', at, at + strippedOld.length, strippedNew);
        }
    }
    throw new Error(`old_string not found in ${shown}. It must match the file exactly (whitespace and indentation included, and without Read's line-number/hash prefix), or use start_anchor/end_anchor (e.g. "42#a3") from Read output.`);
}
