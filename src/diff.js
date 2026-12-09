/**
 * 2.10.1：Myers O(ND) 差分，只返回两边相同的行配对（升序的扁平数组 [i0, j0, i1, j1, …]）。
 * 改动处少时（D 小）哪怕几十万行也只要几毫秒；改动太多超出预算返回 null，调用方退回自己的粗略做法。
 * 以前大文件里相隔很远的两处小改动（中间段 a×b 超过 400 万格）只能整段算作“全删再全加”。
 */
export function myersMatches(a, b, { maxD = 2000, budget = 40_000_000 } = {}) {
    const n = a.length;
    const m = b.length;
    if (!n || !m)
        return [];
    // 预算：(n+m)·D 次比较；轨迹内存约 D² 个整数
    const max = Math.min(n + m, maxD, Math.max(64, Math.floor(budget / (n + m))));
    const off = max + 1;
    const v = new Int32Array(2 * max + 3);
    const trace = [];
    let found = -1;
    outer: for (let d = 0; d <= max; d++) {
        trace.push(v.slice(off - d - 1, off + d + 2));
        for (let k = -d; k <= d; k += 2) {
            let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
            let y = x - k;
            while (x < n && y < m && a[x] === b[y]) {
                x++;
                y++;
            }
            v[off + k] = x;
            if (x >= n && y >= m) {
                found = d;
                break outer;
            }
        }
    }
    if (found < 0)
        return null;
    const rev = [];
    let x = n;
    let y = m;
    for (let d = found; d >= 0; d--) {
        const vs = trace[d];
        const k = x - y;
        const prevK = (k === -d || (k !== d && vs[k - 1 + d + 1] < vs[k + 1 + d + 1])) ? k + 1 : k - 1;
        const prevX = vs[prevK + d + 1];
        const prevY = prevX - prevK;
        while (x > prevX && y > prevY) {
            x--;
            y--;
            rev.push(y, x);
        }
        x = prevX;
        y = prevY;
    }
    return rev.reverse();
}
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
    const pairs = a.length * b.length > 4_000_000 ? myersMatches(a, b) : undefined;
    if (pairs) {
        // 2.10.1：中间段太大放不下逐格表时走 Myers：相隔很远的几处小改动不再显示成整段删掉再加回
        let i = 0;
        let j = 0;
        for (let q = 0; q <= pairs.length; q += 2) {
            const pi = q < pairs.length ? pairs[q] : a.length;
            const pj = q < pairs.length ? pairs[q + 1] : b.length;
            while (i < pi)
                ops.push({ t: '-', s: a[i++] });
            while (j < pj)
                ops.push({ t: '+', s: b[j++] });
            if (q < pairs.length) {
                ops.push({ t: ' ', s: a[i++] });
                j++;
            }
        }
    }
    else if (pairs === null) {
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
