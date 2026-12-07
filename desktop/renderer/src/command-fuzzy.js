/**
 * 2.6.79（对齐 dsh-v0.2.3-alpha.1 跨语言与子序列模糊搜索）：
 * 支持斜杠命令前缀、词首缩写、有序子序列（如 /cpt -> /compact、/ctx -> /context、/bs -> /blindspot）
 * 以及中英文描述匹配（如 /压缩 -> /compact、/记忆 -> /dream、/知识库 -> /kb）。
 * 零 DOM / Node 依赖，供渲染进程 composer.js 与 Node 单测直接复用。
 */

const BOUNDARY_RE = /[-_.\s:/]/;

function subsequenceScore(target, query) {
    if (!query || query.length > target.length)
        return 0;
    let qi = 0;
    let prev = -2;
    let score = 0;
    let firstMatch = -1;
    for (let ti = 0; ti < target.length && qi < query.length; ti++) {
        if (target[ti] !== query[qi])
            continue;
        if (firstMatch < 0)
            firstMatch = ti;
        score += 10;
        if (ti === prev + 1)
            score += 12; // 连续命中加分
        if (ti === 0 || BOUNDARY_RE.test(target[ti - 1]))
            score += 15; // 词首 / 分隔符边界加分
        prev = ti;
        qi++;
    }
    if (qi !== query.length)
        return 0;
    // 越紧凑、越靠前分越高
    const spanPenalty = Math.min(80, Math.max(0, (prev - firstMatch + 1) - query.length) * 3);
    const lenPenalty = Math.min(40, target.length - query.length);
    return Math.max(1, 260 + score - spanPenalty - lenPenalty);
}

function acronymOf(name) {
    return name
        .split(/[-_.]+/)
        .filter(Boolean)
        .map(part => part[0])
        .join('');
}

/** 计算单条命令与查询串的相关度分数（0 表示不匹配） */
export function scoreSlashCommand(cmd, rawQuery) {
    const q = String(rawQuery ?? '').trim().toLowerCase();
    if (!q)
        return 1;
    const name = String(cmd?.name ?? '').trim().toLowerCase();
    const desc = String(cmd?.description ?? '').trim().toLowerCase();
    const aliases = Array.isArray(cmd?.aliases) ? cmd.aliases.map(a => String(a).trim().toLowerCase()).filter(Boolean) : [];
    const names = [name, ...aliases].filter(Boolean);

    let best = 0;
    for (let i = 0; i < names.length; i++) {
        const n = names[i];
        const aliasDiscount = i === 0 ? 0 : 15;
        if (n === q)
            best = Math.max(best, 1000 - aliasDiscount);
        else if (n.startsWith(q))
            best = Math.max(best, 800 - Math.min(80, n.length - q.length) - aliasDiscount);
        else if (q.length >= 2 && acronymOf(n).startsWith(q))
            best = Math.max(best, 650 - Math.min(40, n.length) - aliasDiscount);
        else {
            const idx = n.indexOf(q);
            if (idx > 0)
                best = Math.max(best, 520 - Math.min(80, idx * 4 + (n.length - q.length)) - aliasDiscount);
            else if (q.length >= 2) {
                const sub = subsequenceScore(n, q);
                if (sub > 0)
                    best = Math.max(best, sub - aliasDiscount);
            }
        }
    }
    if (desc) {
        const di = desc.indexOf(q);
        if (di >= 0)
            best = Math.max(best, 210 - Math.min(50, di));
        else if (/[\u4e00-\u9fa5]/.test(q) && q.length >= 2) {
            const dsub = subsequenceScore(desc, q);
            if (dsub > 0)
                best = Math.max(best, 110 + Math.min(60, Math.round(dsub / 10)));
        }
    }
    return best;
}

/** 按相关度过滤并排序斜杠命令；空查询保留原始顺序 */
export function matchSlashCommands(commands, rawQuery) {
    const list = Array.isArray(commands) ? commands : [];
    const q = String(rawQuery ?? '').trim().toLowerCase();
    if (!q)
        return list.slice();
    return list
        .map((cmd, idx) => ({ cmd, idx, score: scoreSlashCommand(cmd, q) }))
        .filter(x => x.score > 0)
        .sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
        .map(x => x.cmd);
}
