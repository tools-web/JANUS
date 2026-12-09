// 2.10.1：换行风格（参考 Claude Code 2.1.33x「Edit 不再改写 CRLF/LF 混用文件里每一行的换行」）。
// 以前 Edit / Write 只要原文件里出现过一个 CRLF，就把写回的整份文件全改成 CRLF：
// 混用文件（Windows 上改过一行的 patch.sh、粘进来一段 Windows 文本的配置）改一行，整份文件的换行都变了——
// 必须是 LF 的 shell 脚本因此跑不起来（$'\r': command not found），diff / 版本库里也成了整文件改动。
// 现在：全 CRLF / 全 LF 的文件照旧；混用的文件只动改到的行，没改的行保留各自原来的换行。
import { myersMatches } from './diff.js';

/** 数换行：CRLF 几个、单独的 LF 几个 */
export function eolCounts(text) {
    let crlf = 0;
    let lf = 0;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
        if (i > 0 && text.charCodeAt(i - 1) === 13)
            crlf++;
        else
            lf++;
    }
    return { crlf, lf };
}

/** 'crlf'：换行全是 CRLF；'lf'：全是 LF（或没有换行）；'mixed'：两种都有 */
export function eolStyle(text) {
    const { crlf, lf } = eolCounts(text);
    return crlf && lf ? 'mixed' : crlf ? 'crlf' : 'lf';
}

/** 文件末尾那一行用的换行（没有换行时为 null） */
export function lastEol(text) {
    const i = text.lastIndexOf('\n');
    if (i < 0)
        return null;
    return i > 0 && text.charCodeAt(i - 1) === 13 ? '\r\n' : '\n';
}

/** 按行拆开并记下每行自己的换行（'\r\n' / '\n' / 最后一行没有换行为 ''） */
function splitKeepEol(text) {
    const lines = [];
    const eols = [];
    let start = 0;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', start)) {
        const cr = i > start && text.charCodeAt(i - 1) === 13;
        lines.push(text.slice(start, cr ? i - 1 : i));
        eols.push(cr ? '\r\n' : '\n');
        start = i + 1;
    }
    if (start < text.length) {
        lines.push(text.slice(start));
        eols.push('');
    }
    return { lines, eols };
}

/** eols[from, to) 里用得多的那种换行；一个都没有时为 null（一样多时取第一行的） */
function majority(eols, from, to) {
    let crlf = 0;
    let lf = 0;
    let first = null;
    for (let i = Math.max(0, from); i < to && i < eols.length; i++) {
        if (!eols[i])
            continue;
        first ??= eols[i];
        if (eols[i] === '\r\n')
            crlf++;
        else
            lf++;
    }
    if (!first)
        return null;
    return crlf > lf ? '\r\n' : lf > crlf ? '\n' : first;
}

/**
 * 把按 LF 改好的文本 edited 写回成与原文件 raw 一致的换行风格。
 * - raw 全是 LF：原样返回；全是 CRLF：全部换成 CRLF（与以前一致）。
 * - 混用：内容没变的行保留各自原来的换行；一段改动里，改写的行按位置继承被替换那行自己的换行，
 *   多出来的新行跟随被替换那段里多数的那种；纯插入的行看前后两行——一致就跟着，不一致（或都没有）用全文多数的那种。
 */
export function restoreLineEndings(raw, edited) {
    const text = String(edited ?? '').replace(/\r\n/g, '\n');
    const { crlf, lf } = eolCounts(String(raw ?? ''));
    if (!crlf)
        return text;
    if (!lf)
        return text.replace(/\n/g, '\r\n');
    const dominant = crlf > lf ? '\r\n' : '\n';
    const A = splitKeepEol(String(raw));
    const B = splitKeepEol(text);
    const nA = A.lines.length;
    const nB = B.lines.length;
    // matchA[j]：edited 第 j 行对应原文件的第几行（-1 = 新写 / 改写的行）
    const matchA = new Int32Array(nB).fill(-1);
    let p = 0;
    while (p < nA && p < nB && A.lines[p] === B.lines[p]) {
        matchA[p] = p;
        p++;
    }
    let s = 0;
    while (s < nA - p && s < nB - p && A.lines[nA - 1 - s] === B.lines[nB - 1 - s]) {
        matchA[nB - 1 - s] = nA - 1 - s;
        s++;
    }
    const pairs = myersMatches(A.lines.slice(p, nA - s), B.lines.slice(p, nB - s));
    // 改动太多超出预算（pairs 为 null）：中间段整体算作一段改写（按位置继承原行的换行，多出来的行跟随这段的多数）
    for (let q = 0; pairs && q < pairs.length; q += 2)
        matchA[p + pairs[q + 1]] = p + pairs[q];
    const out = new Array(nB);
    for (let j = 0; j < nB;) {
        if (matchA[j] >= 0) {
            const i = matchA[j];
            // 原来是没有换行的最后一行、现在后面又接了内容：跟随前一行
            out[j] = B.eols[j] === '' ? '' : (A.eols[i] || (i > 0 ? A.eols[i - 1] : '') || dominant);
            j++;
            continue;
        }
        let h = j;
        while (h < nB && matchA[h] < 0)
            h++;
        // 这段新行 [j, h) 替换了原文件的 [oFrom, oTo)（纯插入时为空）
        const oFrom = j > 0 ? matchA[j - 1] + 1 : 0;
        const oTo = h < nB ? matchA[h] : nA;
        const blockEol = majority(A.eols, oFrom, oTo);
        const nextEol = oTo < nA ? A.eols[oTo] : '';
        for (let t = j; t < h; t++) {
            if (B.eols[t] === '') {
                out[t] = '';
                continue;
            }
            const own = oFrom + (t - j) < oTo ? A.eols[oFrom + (t - j)] : '';
            if (own || blockEol) {
                out[t] = own || blockEol;
                continue;
            }
            const prevEol = t > 0 ? out[t - 1] : '';
            out[t] = prevEol && nextEol ? (prevEol === nextEol ? prevEol : dominant) : (prevEol || nextEol || dominant);
        }
        j = h;
    }
    let result = '';
    for (let j = 0; j < nB; j++)
        result += B.lines[j] + out[j];
    return result;
}
