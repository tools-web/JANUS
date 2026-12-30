// 内部实现说明
// 仅作用于回传给模型的冗长 Bash/Shell tool_result，不改写界面实时日志与完整原文：
//   1. 严格跳过精确字节 / 源码 / 十六进制 / Diff 读取命令（cat / xxd / strings / objdump / git diff 等）；
//   2. 归并 \r 覆盖型终端进度条（curl / wget / pip / git / docker）；
//   3. 折叠连续相同行或仅数字/百分比/耗时变化的进度刷新行（保留末态 + 计数）；
//   4. 折叠连续 ≥6 行的测试通过刷屏（✔ / ✓ / PASS / ok）与包管理器下载编译套话（npm / pip / apt / cargo）；
//   5. 永不折叠含 Flag（含自定义 flagFormats）、报错、断言失败、Traceback、[+]/[!]/VULNERABLE 或 nmap open 端口的行；
//   6. 仅当真实节省 ≥20% 且 ≥400 字符时替换输出，短输出与高密输出逐字节保持原样。
import { extraFlagRegexes } from './context.js';

const BYPASS_CMD_RE = /^\s*(?:(?:sudo|env(?:\s+[A-Za-z_]\w*=\S+)*)\s+)*(?:cat|type|Get-Content|gc|more|less|head|tail|sed|awk|xxd|hexdump|hd|od|base64|base32|strings|floss|objdump|readelf|nm|gdb|r2|rizin|hexyl|fq|jq|yq|diff|git\s+(?:diff|show|format-patch|cat-file)|fc|comp|sha256sum|md5sum|sha1sum|certutil\s+-hashfile)(?:\.exe)?(?:\s|$)/i;
const DEFAULT_FLAG_RE = /\b(?:flag|ctf|dasctf|buuctf|nssctf|xctf|htb|picoctf|0xgame|uctf|actf|qwb)\{[^{}\r\n]{2,160}\}/i;
const PROTECTED_LINE_RE = /(?:^|\s)(?:FAIL(?:ED)?\b|✖|✗|ERROR\b|Error:|TypeError:|ReferenceError:|SyntaxError:|AssertionError|Traceback \(most recent call last\)|panic:|fatal:|error\[E\d+\]:|warning(?:\[[^\]]+\])?:|SEGFAULT|Segmentation fault|\[\+\]|\[!\]|VULNERABLE\b|is vulnerable|identified the following injection|Status:\s*(?:200|201|204|301|302|307|401|403)\b|\d+\/(?:tcp|udp)\s+open\b|Exit code:\s*[1-9])/i;
const PASS_TEST_LINE_RE = /^\s*(?:[✔✓]\s+|PASS(?:\s|$)|---\s*PASS:\s+|===\s*RUN\s+|ok\s+\S+|\S+\s+\.\.\.\s+ok\s*$|test\s+\S+\s+\.\.\.\s+ok\s*$|PASSED\s+|Passed\s+\S+|(?:\S+::\S+\s+PASSED))(?:\s|$|.*)/;
const PKG_BOILERPLATE_RE = /^\s*(?:Downloading\s|Using cached\s|Collecting\s|Installing collected\s|Requirement already satisfied:|Looking in indexes:|Building wheel for\s|Created wheel for\s|Stored in directory:|http fetch (?:GET|POST)\s+\d+|Get:\d+\s+https?:|Hit:\d+\s+https?:|Ign:\d+\s+https?:|Reading (?:package lists|state information)|Preparing to unpack\s|Unpacking\s+\S+|Setting up\s+\S+|Compiling\s+\S+\s+v\d|Checking\s+\S+\s+v\d|Fresh\s+\S+\s+v\d|Downloaded\s+\S+\s+v\d|Fetching\s|Resolving deltas:|Receiving objects:|Compressing objects:|Counting objects:|remote:\s+(?:Counting|Compressing)\s+objects:|#\d+\s+(?:CACHED|DONE\b|\d+\.\d+\s+(?:Get:|Hit:|Unpacking|Preparing|Selecting|Setting up|Downloading|Reading))|(?:Resolved|Prepared|Installed|Audited|Uninstalled)\s+\d+\s+packages?\b|added\s+\d+\s+packages?\b|dist\/\S+\s+[\d.]+\s*[kMG]?B\s*[│|]\s*gzip:|(?:[━─█▓▒░=#>-]{8,}\s*\d{1,3}%))/i;
/** 2.47.0：内部/三方依赖栈帧（连续 ≥4 行时折叠，绝不碰用户源码栈帧与报错首行） */
const INTERNAL_STACK_FRAME_RE = /^\s*(?:at\s+[^\r\n]*(?:node:internal\/|internal\/modules\/|node_modules[\\/]|site-packages[\\/]|dist-packages[\\/]|java\.base\/|jdk\.internal\.|sun\.reflect\.)|File\s+"[^"]*(?:site-packages|dist-packages|\/usr\/lib\/python)[\\/][^"]+",\s+line\s+\d+)/;

/** 判断该 Shell 命令是否属于精确文本/二进制/Diff 查看命令（须原样保留，不得折叠） */
export function shouldBypassOutputFold(command = '') {
    const cmd = String(command ?? '').trim();
    if (!cmd)
        return false;
    // 仅在整条命令（或管道末段不是过滤输出的大日志命令）首段命中精确读取命令时绕过
    return BYPASS_CMD_RE.test(cmd);
}

/** 将终端 \r 覆盖型进度条归并为每行最终可见状态（保留标准 \r\n 换行语义） */
export function resolveCarriageReturns(text) {
    if (!text || !text.includes('\r'))
        return text;
    const normalized = text.replace(/\r\n/g, '\n');
    if (!normalized.includes('\r'))
        return normalized;
    return normalized
        .split('\n')
        .map(line => {
            if (!line.includes('\r'))
                return line;
            const parts = line.split('\r');
            for (let i = parts.length - 1; i >= 0; i--) {
                if (parts[i].trim().length > 0)
                    return parts[i];
            }
            return '';
        })
        .join('\n');
}

function progressSignature(line) {
    const t = line.trim();
    if (!t)
        return '';
    // 仅对包含百分比/字节速度/进度条特征或短重复日志的行做数字归一
    if (/(?:\d{1,3}(?:\.\d+)?%|\d+(?:\.\d+)?\s*(?:[KMG]?B\/s|[KMG]?iB|ms|s)\b|[━─█▓▒░=#]{5,}|\(\d+\/\d+\)|\[\d+\/\d+\])/.test(t)) {
        return t
            .replace(/[━─█▓▒░=#>-]{4,}/g, '<bar>')
            .replace(/\b\d+(?:\.\d+)?\b/g, '#');
    }
    return t;
}

/**
 * 确定性折叠冗长终端输出。
 * @returns {{ text: string, folded: boolean, beforeChars: number, afterChars: number, savedChars: number, savedPct: number }}
 */
export function foldShellOutput(rawText, { command = '', flagFormats = '', minChars = 1600, minSavedChars = 400, minSavedRatio = 0.2, minRunCollapse = 6 } = {}) {
    const text = String(rawText ?? '');
    const beforeChars = text.length;
    const passthrough = () => ({ text, folded: false, beforeChars, afterChars: beforeChars, savedChars: 0, savedPct: 0 });
    if (beforeChars < minChars || shouldBypassOutputFold(command))
        return passthrough();

    const extraRes = extraFlagRegexes(flagFormats);
    const isProtected = line => PROTECTED_LINE_RE.test(line)
        || DEFAULT_FLAG_RE.test(line)
        || extraRes.some(re => { re.lastIndex = 0; return re.test(line); });

    const step1 = resolveCarriageReturns(text);
    const lines = step1.split('\n');

    // Pass 1：连续相同行 / 进度刷新行去重（保留最后一条以呈现 100% 终态）
    const deduped = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (isProtected(line) || !line.trim()) {
            deduped.push(line);
            continue;
        }
        const sig = progressSignature(line);
        let j = i + 1;
        while (j < lines.length && lines[j].trim() && !isProtected(lines[j]) && progressSignature(lines[j]) === sig)
            j++;
        const count = j - i;
        if (count >= 3) {
            deduped.push(`${lines[j - 1]}  [×${count} similar lines folded]`);
            i = j - 1;
        }
        else {
            deduped.push(line);
        }
    }

    // Pass 2：折叠长段连续「测试通过行」「包管理器/构建器套话」与「内部/依赖栈帧」
    const collapsed = [];
    const flushRun = (run, kind) => {
        const minLen = kind === 'stack' ? Math.min(4, minRunCollapse) : minRunCollapse;
        if (run.length < minLen) {
            collapsed.push(...run);
            return;
        }
        const label = kind === 'pass'
            ? 'passing test lines folded'
            : kind === 'stack'
                ? 'internal/vendor stack frames folded'
                : 'install/build progress lines folded';
        collapsed.push(run[0]);
        collapsed.push(`  … [${run.length - 2} ${label}] …`);
        collapsed.push(run[run.length - 1]);
    };
    let run = [];
    let runKind = '';
    for (const line of deduped) {
        let kind = '';
        if (line.trim() && !isProtected(line)) {
            if (INTERNAL_STACK_FRAME_RE.test(line))
                kind = 'stack';
            else if (PASS_TEST_LINE_RE.test(line))
                kind = 'pass';
            else if (PKG_BOILERPLATE_RE.test(line))
                kind = 'pkg';
        }
        if (kind && kind === runKind) {
            run.push(line);
        }
        else {
            if (run.length)
                flushRun(run, runKind);
            run = kind ? [line] : [];
            runKind = kind;
            if (!kind)
                collapsed.push(line);
        }
    }
    if (run.length)
        flushRun(run, runKind);

    // Pass 3：3 个以上连续空行压为 1 个
    const compact = collapsed.join('\n').replace(/\n{3,}/g, '\n\n');
    const savedChars = beforeChars - compact.length;
    const savedPct = beforeChars > 0 ? Math.round((savedChars / beforeChars) * 100) : 0;
    if (savedChars < minSavedChars || savedChars / beforeChars < minSavedRatio)
        return passthrough();

    const footer = `\n[Folded noisy shell output: ${beforeChars} → ${compact.length} chars (-${savedPct}%); raw output preserved in UI]`;
    const out = compact + footer;
    return {
        text: out,
        folded: true,
        beforeChars,
        afterChars: out.length,
        savedChars: Math.max(0, beforeChars - out.length),
        savedPct,
    };
}
