// 2.56.0：信噪比显著性上下文提纯器（Salience Context Pruner with Attention Sinks）
// 纯零依赖、零额外 LLM 开销：
// 1. 面对超大工具输出（构建日志、测试报错、Diff、大文件代码片段），不再盲目“掐头去尾丢中间”，
//    而是逐行确定性评估信息显著性（Error/FAIL/Assertion/栈帧/Diff hunk/函数签名/用户查询关键词），
//    保留首尾 Attention Sinks 锚点 + 最高显著性行簇及 ±1 上下文行，折叠低信噪比重复日志；
// 2. 统计全会话显著性提纯次数与节省的 Token 估算值，直连 Agent Operations Console 与底部遥测状态栏。

const HIGH_SIGNAL_RE = [
    { re: /\b(?:AssertionError|TypeError|ReferenceError|SyntaxError|RangeError|Panic|FATAL|CRITICAL|UnhandledPromiseRejection|Segmentation fault|OOM|Traceback \(most recent call last\))\b/i, w: 15 },
    { re: /(?:^|\s)(?:✖|FAIL(?:ED)?|ERROR:|ERR!|Exception:|expected\s+.+actual|not ok\s+\d+)/i, w: 13 },
    { re: /^\s*at\s+.+:\d+:\d+|File "[^"]+", line \d+|:\d+:\d+:\s*(?:error|warning)/i, w: 11 },
    { re: /^(?:@@\s+-\d+|diff --git |\+\+\+ |--- )/, w: 10 },
    { re: /\b(?:export\s+(?:async\s+)?(?:function|class|const|interface|type)|def\s+\w+\(|class\s+\w+[\s:(]|func\s+\w+\()/i, w: 8 },
    { re: /[A-Za-z0-9_+-]{2,20}\{[^{}\s"\\]{4,140}\}/, w: 14 },
];

const MED_SIGNAL_RE = [
    { re: /\b(?:WARN(?:ING)?|deprecated|timeout|refused|denied|status\s+[45]\d\d|tests\s+\d+|fail\s+\d+|pass\s+\d+)\b/i, w: 6 },
    { re: /^[+-][^+-]/, w: 4 },
];

const LOW_NOISE_RE = [
    /^\s*$/,
    /^\s*(?:✔|ok\s+\d+|PASS\s+|downloading|unpacking|resolving|\[\s*\d+%\]|={10,}|-{10,})/i,
    /node:internal\/|node_modules[\\/]/i,
];

/** 按行显著性评分对超长文本进行高信噪比裁剪，同时保留首尾 Attention Sink 锚点 */
export function pruneToolOutputBySalience(rawText, {
    maxChars = 12_000,
    headAnchorLines = 10,
    tailAnchorLines = 12,
    queryTerms = [],
} = {}) {
    const text = String(rawText ?? '');
    if (!text || text.length <= maxChars) {
        return { text, pruned: false, charsBefore: text.length, charsAfter: text.length, omittedLines: 0 };
    }

    const lines = text.split('\n');
    if (lines.length <= headAnchorLines + tailAnchorLines + 4) {
        // 单行超长或行数很少时退回安全头尾截断
        const half = Math.max(200, Math.floor((maxChars - 80) / 2));
        const out = `${text.slice(0, half)}\n[… salience truncated ${text.length - half * 2} chars …]\n${text.slice(-half)}`;
        return { text: out, pruned: true, charsBefore: text.length, charsAfter: out.length, omittedLines: 0 };
    }

    const terms = (Array.isArray(queryTerms) ? queryTerms : [])
        .map(t => String(t || '').trim().toLowerCase())
        .filter(t => t.length >= 3)
        .slice(0, 12);

    const scores = new Float32Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let s = 1;
        if (i < headAnchorLines)
            s += 9; // Head Attention Sink
        if (i >= lines.length - tailAnchorLines)
            s += 10; // Tail Attention Sink
        for (const h of HIGH_SIGNAL_RE) {
            if (h.re.test(line))
                s += h.w;
        }
        for (const m of MED_SIGNAL_RE) {
            if (m.re.test(line))
                s += m.w;
        }
        if (terms.length) {
            const lower = line.toLowerCase();
            for (const t of terms) {
                if (lower.includes(t))
                    s += 7;
            }
        }
        for (const low of LOW_NOISE_RE) {
            if (low.test(line))
                s -= 4;
        }
        scores[i] = s;
    }

    // 按显著性排序，贪心挑选最高价值行及其 ±1 邻近行直到填满字符预算
    const order = Array.from({ length: lines.length }, (_, i) => i)
        .sort((a, b) => scores[b] - scores[a] || a - b);

    const keep = new Uint8Array(lines.length);
    let budget = Math.max(800, maxChars - 320);

    const tryKeep = (idx) => {
        if (idx < 0 || idx >= lines.length || keep[idx])
            return false;
        const cost = Math.min(lines[idx].length, 800) + 1;
        if (cost > budget)
            return false;
        keep[idx] = 1;
        budget -= cost;
        return true;
    };

    for (const idx of order) {
        if (budget <= 80)
            break;
        if (tryKeep(idx) && scores[idx] >= 12) {
            tryKeep(idx - 1);
            tryKeep(idx + 1);
        }
    }

    const outLines = [];
    let omittedRun = 0;
    let totalOmitted = 0;
    const flushOmit = () => {
        if (omittedRun > 0) {
            outLines.push(`[… ${omittedRun} low-salience line${omittedRun > 1 ? 's' : ''} omitted …]`);
            totalOmitted += omittedRun;
            omittedRun = 0;
        }
    };

    for (let i = 0; i < lines.length; i++) {
        if (keep[i]) {
            flushOmit();
            const ln = lines[i];
            outLines.push(ln.length > 800 ? `${ln.slice(0, 797)}…` : ln);
        }
        else {
            omittedRun++;
        }
    }
    flushOmit();

    const out = outLines.join('\n');
    return {
        text: out.length > maxChars ? `${out.slice(0, maxChars - 40)}\n[… salience cap reached …]` : out,
        pruned: true,
        charsBefore: text.length,
        charsAfter: Math.min(out.length, maxChars),
        omittedLines: totalOmitted,
    };
}

export class SaliencePrunerStats {
    prunedCalls = 0;
    charsBefore = 0;
    charsAfter = 0;
    omittedLines = 0;

    record(res) {
        if (!res?.pruned)
            return;
        this.prunedCalls++;
        this.charsBefore += Number(res.charsBefore) || 0;
        this.charsAfter += Number(res.charsAfter) || 0;
        this.omittedLines += Number(res.omittedLines) || 0;
    }

    summary() {
        const savedChars = Math.max(0, this.charsBefore - this.charsAfter);
        return {
            prunedCalls: this.prunedCalls,
            omittedLines: this.omittedLines,
            savedChars,
            savedTokensEst: Math.round(savedChars / 3.4),
        };
    }
}
