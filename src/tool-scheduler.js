// 2.47.0：工具并行调度器——同批次幂等只读去重合并 + 有界并发池 + 执行耗时/可靠度遥测（纯零依赖）

/** 允许在同一并行批次内去重合并的纯幂等只读工具白名单（绝不含命令执行、联网、写操作或状态工具） */
export const DEDUPABLE_READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'RepoMap', 'LS']);

/** 并行只读批次默认最大并发度（防止单轮突发 20+ 调用打爆 Windows 句柄或子进程管道） */
export const DEFAULT_READ_CONCURRENCY = 8;

function stableNormalize(val, keyName = '') {
    if (val === null || val === undefined)
        return null;
    if (typeof val === 'string') {
        const s = val.trim();
        if (/(?:path|file|dir|root|cwd)/i.test(keyName))
            return s.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
        return s;
    }
    if (typeof val === 'number' || typeof val === 'boolean')
        return val;
    if (Array.isArray(val))
        return val.map(v => stableNormalize(v));
    if (typeof val === 'object') {
        const out = {};
        for (const k of Object.keys(val).sort()) {
            if (val[k] !== undefined)
                out[k] = stableNormalize(val[k], k);
        }
        return out;
    }
    return String(val);
}

/** 为纯幂等只读工具生成规范化去重键；非白名单或含非法 JSON 标记的工具返回 null */
export function canonicalReadDedupeKey(toolName, input) {
    const name = String(toolName || '').trim();
    if (!DEDUPABLE_READ_TOOLS.has(name))
        return null;
    if (!input || typeof input !== 'object' || Array.isArray(input) || '__invalid_json' in input)
        return null;
    try {
        return `${name}:${JSON.stringify(stableNormalize(input))}`;
    }
    catch {
        return null;
    }
}

/**
 * 规划同一并行只读批次的去重映射：
 * - leaders: 需要实际执行的条目 [{ idx, item, key }]
 * - followers: 指向对应 leader 索引的重复条目 Map<idx, leaderIdx>
 */
export function planReadBatch(group, getKey = (u) => canonicalReadDedupeKey(u?.name, u?.input)) {
    const leaders = [];
    const followers = new Map();
    const seen = new Map();
    for (let k = 0; k < group.length; k++) {
        const item = group[k];
        const key = getKey(item);
        if (key && seen.has(key)) {
            followers.set(k, seen.get(key));
        }
        else {
            if (key)
                seen.set(key, k);
            leaders.push({ idx: k, item, key });
        }
    }
    return { leaders, followers };
}

/** 有界并发执行器：按 limit 上限并发执行 worker，保持零竞态并实时响应 AbortSignal */
export async function runWithConcurrency(items, limit, worker, signal) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length)
        return [];
    const cap = Math.max(1, Math.min(list.length, Math.floor(Number(limit) || DEFAULT_READ_CONCURRENCY)));
    const out = new Array(list.length);
    let cursor = 0;
    const runSlot = async () => {
        while (cursor < list.length) {
            if (signal?.aborted)
                break;
            const myIdx = cursor++;
            out[myIdx] = await worker(list[myIdx], myIdx);
        }
    };
    await Promise.all(Array.from({ length: cap }, () => runSlot()));
    return out;
}

/** 构造同批次去重结果（复用首条成功输出，大幅节省上下文 Token；若首条报错则原样返回错误） */
export function buildDedupedToolResult(toolUse, leaderResult, leaderOrdinal) {
    if (!leaderResult)
        return { type: 'tool_result', tool_use_id: toolUse.id, content: '[Deduplicated in batch: no result]', is_error: true };
    if (leaderResult.is_error) {
        return {
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: leaderResult.content,
            is_error: true,
        };
    }
    const origChars = typeof leaderResult.content === 'string'
        ? leaderResult.content.length
        : Array.isArray(leaderResult.content)
            ? leaderResult.content.reduce((n, b) => n + (typeof b?.text === 'string' ? b.text.length : 0), 0)
            : 0;
    const compact = `[Deduplicated in batch: identical ${toolUse.name} call to #${leaderOrdinal} in this response (${origChars} chars). Reuse its output above instead of re-reading.]`;
    return {
        type: 'tool_result',
        tool_use_id: toolUse.id,
        content: compact,
        is_error: false,
        savedChars: Math.max(0, origChars - compact.length),
    };
}

/** 会话级工具调度与性能遥测统计（零外部依赖，零 LLM 消耗） */
export class ToolSchedulerStats {
    parallelBatches = 0;
    maxBatchSize = 0;
    dedupedCalls = 0;
    dedupedSavedChars = 0;
    byTool = new Map();

    recordBatch(size) {
        const n = Math.max(0, Number(size) || 0);
        if (n > 1)
            this.parallelBatches++;
        if (n > this.maxBatchSize)
            this.maxBatchSize = n;
    }

    recordDedupe(toolName, savedChars = 0) {
        this.dedupedCalls++;
        this.dedupedSavedChars += Math.max(0, Math.round(Number(savedChars) || 0));
        const rec = this._slot(toolName);
        rec.deduped++;
    }

    recordExecution(toolName, { durationMs = 0, isError = false } = {}) {
        const rec = this._slot(toolName);
        const ms = Math.max(0, Math.round(Number(durationMs) || 0));
        rec.calls++;
        if (isError)
            rec.errors++;
        rec.totalMs += ms;
        if (ms > rec.maxMs)
            rec.maxMs = ms;
    }

    _slot(name) {
        const k = String(name || 'unknown');
        let rec = this.byTool.get(k);
        if (!rec) {
            rec = { name: k, calls: 0, errors: 0, deduped: 0, totalMs: 0, maxMs: 0 };
            this.byTool.set(k, rec);
        }
        return rec;
    }

    summary() {
        const tools = [...this.byTool.values()]
            .map(r => ({
                name: r.name,
                calls: r.calls,
                errors: r.errors,
                deduped: r.deduped,
                avgMs: r.calls > 0 ? Math.round(r.totalMs / r.calls) : 0,
                maxMs: r.maxMs,
                totalMs: r.totalMs,
            }))
            .sort((a, b) => b.totalMs - a.totalMs || b.calls - a.calls);
        return {
            parallelBatches: this.parallelBatches,
            maxBatchSize: this.maxBatchSize,
            dedupedCalls: this.dedupedCalls,
            dedupedSavedChars: this.dedupedSavedChars,
            savedTokensEst: Math.round(this.dedupedSavedChars / 3),
            slowTools: tools.slice(0, 6),
        };
    }
}
