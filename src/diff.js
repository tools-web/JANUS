export function lineDiff(before, after, context = 3) {
    // 文件末尾的换行不算一行
    const split = (s) => (s === '' ? [] : (s.endsWith('\n') ? s.slice(0, -1) : s).split('\n'));
    const A = split(before);
    const B = split(after);
    let p = 0;
    while (p < A.length && p < B.length && A[p] === B[p])
        p++;
    let s = 0;
    while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s])
        s++;
    const a = A.slice(p, A.length - s);
    const b = B.slice(p, B.length - s);
    // 中间段的编辑序列
    const ops = [];
    if (a.length * b.length > 4_000_000) {
        for (const x of a)
            ops.push({ t: '-', s: x });
        for (const y of b)
            ops.push({ t: '+', s: y });
    }
    else {
        const n = a.length;
        const m = b.length;
        const dp = new Uint32Array((n + 1) * (m + 1));
        for (let i = n - 1; i >= 0; i--)
            for (let j = m - 1; j >= 0; j--)
                dp[i * (m + 1) + j] = a[i] === b[j] ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
        let i = 0;
        let j = 0;
        while (i < n || j < m) {
            if (i < n && j < m && a[i] === b[j]) {
                ops.push({ t: ' ', s: a[i] });
                i++;
                j++;
            }
            else if (i < n && (j >= m || dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1])) {
                ops.push({ t: '-', s: a[i++] }); // 同分时先删后增，符合常见 diff 习惯
            }
            else {
                ops.push({ t: '+', s: b[j++] });
            }
        }
    }
    // 拼上下文并编号（编号用新文件的行号，删除行用旧行号）
    const lines = [];
    for (let k = Math.max(0, p - context); k < p; k++)
        lines.push({ t: ' ', s: A[k], n: k + 1 });
    let oldN = p;
    let newN = p;
    let run = [];
    const flushRun = (last) => {
        if (run.length > context * 2 + 1 && !last) {
            lines.push(...run.slice(0, context), { t: '…', s: '' }, ...run.slice(-context));
        }
        else
            lines.push(...(last ? run.slice(0, context) : run));
        run = [];
    };
    let added = 0;
    let removed = 0;
    for (const o of ops) {
        if (o.t === ' ') {
            run.push({ t: ' ', s: o.s, n: ++newN });
            oldN++;
        }
        else {
            flushRun(false);
            if (o.t === '+') {
                added++;
                lines.push({ t: '+', s: o.s, n: ++newN });
            }
            else {
                removed++;
                lines.push({ t: '-', s: o.s, n: ++oldN });
            }
        }
    }
    // 末尾只展示 context 行；负数是相对末尾的 slice 下标，需要保留完整长度。
    const tailLimit = context < 0 ? Infinity : context;
    for (let k = A.length - s; k < A.length && run.length < tailLimit; k++)
        run.push({ t: ' ', s: A[k], n: ++newN });
    flushRun(true);
    return { added, removed, lines };
}
