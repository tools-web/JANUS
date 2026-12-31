// 2.11.0：Prompt Cache 分层断层根因追踪器与 TTL-Aware 空闲微压缩判定（零 LLM 调用，诊断快照不含原文）。
//   model -> effort -> systemBase -> tools (逐工具指纹，精确定位增删改工具名) -> systemSuffix -> message prefix head -> TTL
// 1. 每次请求前用 12 位 SHA-256 摘要对比上一轮，精确归因静默缓存击穿；
// 2. 云端会话闲置超过 ephemeral cache TTL（默认 5m，可配置 '1h'）时，上游缓存已自然失效，
//    触发零缓存击穿代价的免费 microcompact()，显著降低冷重建输入 Token 与首字延迟。
import crypto from 'node:crypto';

export const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
export const ONE_HOUR_CACHE_TTL_MS = 60 * 60_000;
const MIN_BREAK_BASE_TOKENS = 2048;

/** 解析 promptCacheTtl 配置（'5m' | '1h' | 毫秒数），非法值回退 5 分钟 */
export function parseCacheTtlMs(raw) {
    if (raw === '1h' || raw === '60m' || raw === 3600) return ONE_HOUR_CACHE_TTL_MS;
    if (raw === '5m' || raw === 300) return DEFAULT_CACHE_TTL_MS;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 30_000 && n <= 24 * 3600_000) return Math.round(n);
    return DEFAULT_CACHE_TTL_MS;
}

export function anthropicCacheControl(ttl, droppedTtl = false) {
    if (!droppedTtl && (ttl === '1h' || ttl === '60m' || ttl === 3600 || ttl === ONE_HOUR_CACHE_TTL_MS))
        return { type: 'ephemeral', ttl: '1h' };
    return { type: 'ephemeral' };
}

function shortHash(value) {
    return crypto.hash('sha256', String(value ?? '')).slice(0, 12);
}

function fingerprintTools(tools = []) {
    const map = new Map();
    const h = crypto.createHash('sha256');
    for (const t of tools ?? []) {
        const name = String(t?.name ?? '');
        const sig = shortHash(`${name}\0${t?.description ?? ''}\0${JSON.stringify(t?.schema ?? null)}`);
        map.set(name, sig);
        h.update(`${name}:${sig}\n`);
    }
    return { hash: h.digest('hex').slice(0, 12), map };
}

function diffToolMaps(prev, next) {
    const added = [], removed = [], changed = [];
    for (const [name, hash] of next) {
        if (!prev.has(name)) added.push(name);
        else if (prev.get(name) !== hash) changed.push(name);
    }
    for (const name of prev.keys()) if (!next.has(name)) removed.push(name);
    const parts = [];
    for (const [tag, list] of [['+', added], ['-', removed], ['~', changed]]) {
        if (list.length) parts.push(tag + list.slice(0, 4).join(',') + (list.length > 4 ? '…(' + list.length + ')' : ''));
    }
    const order = prev.keys();
    const reordered = !parts.length && Array.from(next.keys()).some(key => key !== order.next().value);
    if (reordered) parts.push('reordered');
    return { reordered, text: parts.join(' ') };
}

// Keep one weakly keyed generation outside all snapshots. Compare primitive
// values, keys, order and nesting, since identity misses in-place edits.
const MAX_FIELDS = 64;
function digestLongString(key, value) {
    if (typeof value !== 'string') return value;
    if (value.length >= 4096) return '\0' + value.length + ':' + shortHash(value);
    return value.startsWith('\0') ? '\0' + value : value;
}

const OPEN_LIST = Symbol(), OPEN_RECORD = Symbol(), END = Symbol();
function fingerprintMessages(messages, previous, next) {
    // Limit both deep records and total retained fields. Use plain serialization
    // for larger/custom data. The scratch vector is shared for just this pass.
    let budget = 192 * 1024, count, special;
    const fields = [];
    function collect(value) {
        if (count >= MAX_FIELDS) return false;
        if (value == null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
            if (typeof value === 'string' && (value.length >= 4096 || value.startsWith('\0'))) special = true;
            fields[count++] = value;
            return true;
        }
        if (typeof value !== 'object' || typeof value.toJSON === 'function') return false;
        if (Array.isArray(value)) {
            fields[count++] = OPEN_LIST;
            for (let i = 0; i < value.length; i++) if (!collect(value[i])) return false;
        } else {
            const proto = Object.getPrototypeOf(value);
            if (proto !== Object.prototype && proto !== null) return false;
            fields[count++] = OPEN_RECORD;
            for (const key in value) if (Object.hasOwn(value, key)) {
                fields[count++] = key;
                if (!collect(value[key])) return false;
            }
        }
        fields[count++] = END;
        return true;
    }
    return messages.map(m => {
        const { role, kind, content } = m ?? {};
        count = 0;
        special = false;
        const simple = m && typeof m === 'object'
            && collect(role) && collect(kind) && collect(content) && count <= MAX_FIELDS;
        const small = simple && count <= budget;
        if (small) {
            budget -= count;
            const old = previous.get(m);
            if (old?.fields.length === count) {
                let i = 0;
                while (i < count && old.fields[i] === fields[i]) i++;
                if (i === count) {
                    next.set(m, old);
                    return old.hash;
                }
            }
        }
        const hash = shortHash(JSON.stringify([role, kind, content], simple && !special ? undefined : digestLongString));
        if (small) next.set(m, { fields: fields.slice(0, count), hash });
        return hash;
    });
}

const CAUSE_LABELS = {
    model_changed: '中途切换模型/服务商',
    effort_changed: '思考力度（effort）变更',
    system_prefix_changed: '静态系统提示词前缀变更',
    tool_schema_changed: '工具定义 / MCP 列表变更',
    tool_order_changed: '工具定义顺序变动（内容未变但破坏前缀缓存）',
    dynamic_suffix_changed: '领域动态后缀变更',
    history_rewritten: '前置消息历史改写或压缩',
    ttl_expired: '闲置超过缓存 TTL 已自然过期',
    provider_evicted: '请求前缀未变，疑似上游服务节点驱逐或跨副本路由',
};

export function describeCacheCauses(causes = [], details = []) {
    const base = causes.length ? causes.map(c => CAUSE_LABELS[c] || c).join('；') : CAUSE_LABELS.provider_evicted;
    return details.length ? `${base}（${details.join('；')}）` : base;
}

export class PromptCacheTracker {
    #messageFields = new WeakMap();
    prev = null;
    lastResponseAt = 0;
    lastCacheRead = 0;
    lastPromptTokens = 0;
    turns = 0;
    hits = 0;
    breaks = [];
    maxBreaks = 20;
    totalCacheRead = 0;
    totalCacheWrite = 0;
    totalInput = 0;
    idleMicrocompacts = 0;
    idleSavedTokens = 0;
    ttlMs = DEFAULT_CACHE_TTL_MS;

    /** 纯判定：云端会话是否已闲置超过 TTL（可在真正发请求前免费执行 microcompact） */
    isIdleExpired({ isLocal = false, ttlMs, now = Date.now() } = {}) {
        const ttl = ttlMs !== undefined ? parseCacheTtlMs(ttlMs) : this.ttlMs;
        this.ttlMs = ttl;
        if (isLocal || !this.lastResponseAt) return { expired: false, idleMs: 0, ttlMs: ttl };
        const idleMs = Math.max(0, now - this.lastResponseAt);
        return { expired: idleMs > ttl, idleMs, ttlMs: ttl };
    }

    noteIdleMicrocompact(savedTokens = 0) {
        this.idleMicrocompacts++;
        this.idleSavedTokens += Math.max(0, Math.round(Number(savedTokens) || 0));
    }

    /** 每次调 provider.call 前采样倒金字塔分层指纹，返回变化列表与原因明细 */
    beforeRequest({ model = '', effort = '', systemBase = '', systemSuffix = '', tools = [], messages = [], isLocal = false, ttlMs, clearableCount = 0, now = Date.now() } = {}) {
        const ttl = ttlMs !== undefined ? parseCacheTtlMs(ttlMs) : this.ttlMs;
        this.ttlMs = ttl;
        const msgArr = Array.isArray(messages) ? messages : [];
        const next = new WeakMap();
        const msgHashes = fingerprintMessages(msgArr, this.#messageFields, next);
        this.#messageFields = next;
        const tf = fingerprintTools(tools);
        const snap = {
            model: String(model || ''),
            effort: String(effort || ''),
            systemHash: shortHash(systemBase),
            suffixHash: shortHash(systemSuffix),
            toolsHash: tf.hash,
            toolMap: tf.map,
            msgCount: msgArr.length,
            msgHashes,
            isLocal: Boolean(isLocal),
            at: now,
        };
        const changed = [];
        const details = [];
        let idleMs = 0;
        let ttlExpired = false;
        let firstDivergedIndex = -1;
        if (this.prev) {
            if (this.lastResponseAt) {
                idleMs = Math.max(0, now - this.lastResponseAt);
                if (!isLocal && idleMs > ttl) {
                    ttlExpired = true;
                    changed.push('ttl_expired');
                    details.push(`闲置 ${Math.round(idleMs / 1000)}s > TTL ${Math.round(ttl / 1000)}s`);
                }
            }
            if (snap.model !== this.prev.model) {
                changed.push('model_changed');
                details.push(`${this.prev.model || '?'} → ${snap.model || '?'}`);
            }
            if (snap.effort !== this.prev.effort) {
                changed.push('effort_changed');
                details.push(`${this.prev.effort || 'default'} → ${snap.effort || 'default'}`);
            }
            if (snap.systemHash !== this.prev.systemHash)
                changed.push('system_prefix_changed');
            if (snap.toolsHash !== this.prev.toolsHash) {
                const diff = diffToolMaps(this.prev.toolMap, snap.toolMap);
                if (diff.reordered) {
                    changed.push('tool_order_changed');
                    details.push('工具顺序变动（同集合重排）');
                }
                else {
                    changed.push('tool_schema_changed');
                    if (diff.text)
                        details.push(`工具变更 ${diff.text}`);
                }
            }
            if (snap.suffixHash !== this.prev.suffixHash)
                changed.push('dynamic_suffix_changed');
            const previous = this.prev.msgHashes;
            let i = 0;
            while (i < previous.length && i < msgHashes.length && previous[i] === msgHashes[i]) i++;
            if (i < previous.length) {
                firstDivergedIndex = i;
                changed.push('history_rewritten');
                details.push(`最早变动消息 #${i}/${previous.length}（现 ${msgHashes.length} 条）`);
            }
        }
        const shouldIdleMicrocompact = Boolean(!isLocal && ttlExpired && clearableCount > 0);
        return { snap, changed, details, idleMs, ttlExpired, shouldIdleMicrocompact, firstDivergedIndex };
    }

    /** 收到模型响应后更新命中统计，并在缓存命中率显著塌陷时记录断层诊断事件 */
    afterResponse(usage = {}, pending = null, now = Date.now()) {
        const input = Math.max(0, Number(usage?.input ?? 0) || 0);
        const cacheRead = Math.max(0, Number(usage?.cacheRead ?? 0) || 0);
        const cacheWrite = Math.max(0, Number(usage?.cacheWrite ?? 0) || 0);
        const promptTokens = input + cacheRead + cacheWrite;
        this.turns++;
        this.totalInput += input;
        this.totalCacheRead += cacheRead;
        this.totalCacheWrite += cacheWrite;
        if (cacheRead > 0)
            this.hits++;

        let breakEvent = null;
        if (this.prev && pending && promptTokens >= MIN_BREAK_BASE_TOKENS && this.lastCacheRead >= MIN_BREAK_BASE_TOKENS) {
            const droppedRatio = 1 - cacheRead / Math.max(1, this.lastCacheRead);
            if (droppedRatio >= 0.5) {
                const causes = pending.changed.length ? [...pending.changed] : ['provider_evicted'];
                const details = [...(pending.details ?? [])];
                breakEvent = {
                    at: now,
                    turn: this.turns,
                    prevCacheRead: this.lastCacheRead,
                    cacheRead,
                    cacheWrite,
                    lostTokens: Math.max(0, this.lastCacheRead - cacheRead),
                    causes,
                    details,
                    ...(Number.isInteger(pending.firstDivergedIndex) && pending.firstDivergedIndex >= 0 ? { firstDivergedIndex: pending.firstDivergedIndex } : {}),
                    diagnosis: describeCacheCauses(causes, details),
                };
                this.breaks.push(breakEvent);
                if (this.breaks.length > this.maxBreaks)
                    this.breaks.splice(0, this.breaks.length - this.maxBreaks);
            }
        }
        if (pending?.snap)
            this.prev = pending.snap;
        this.lastResponseAt = now;
        this.lastCacheRead = cacheRead;
        this.lastPromptTokens = promptTokens;
        return breakEvent;
    }

    /** 响应完整写入 assistant/tool_result 后的快照不会提前覆盖；提供只读体检摘要供 /context HUD 展示 */
    summary(now = Date.now()) {
        const total = this.totalInput + this.totalCacheRead + this.totalCacheWrite;
        const hitRatePct = total > 0 ? Math.round((this.totalCacheRead / total) * 100) : null;
        const idleMs = this.lastResponseAt ? Math.max(0, now - this.lastResponseAt) : 0;
        const state = !this.lastResponseAt
            ? 'cold'
            : (!this.prev?.isLocal && idleMs > this.ttlMs)
                ? 'stale'
                : (this.lastCacheRead > 0 ? 'warm' : 'cold');
        const totalLostTokens = this.breaks.reduce((sum, b) => sum + Math.max(0, Number(b?.lostTokens) || 0), 0);
        const causeCounts = new Map();
        for (const b of this.breaks) {
            for (const c of b?.causes ?? [])
                causeCounts.set(c, (causeCounts.get(c) ?? 0) + 1);
        }
        let topCause = null;
        let topCount = 0;
        for (const [c, n] of causeCounts) {
            if (n > topCount) {
                topCause = c;
                topCount = n;
            }
        }
        const health = !this.lastResponseAt
            ? 'cold'
            : state === 'stale'
                ? 'stale'
                : (this.breaks.length >= 3 || (this.breaks.length >= 1 && hitRatePct !== null && hitRatePct < 25))
                    ? 'broken'
                    : (this.breaks.length >= 1 || (hitRatePct !== null && hitRatePct < 60 && this.turns >= 2))
                        ? 'degraded'
                        : (this.lastCacheRead > 0 ? 'healthy' : 'cold');
        return {
            state,
            health,
            turns: this.turns,
            hits: this.hits,
            breakCount: this.breaks.length,
            hitRatePct,
            savedReadTokens: this.totalCacheRead,
            totalLostTokens,
            topCause,
            ttlSec: Math.round(this.ttlMs / 1000),
            idleSec: Math.round(idleMs / 1000),
            idleMicrocompacts: this.idleMicrocompacts,
            idleSavedTokens: this.idleSavedTokens,
            lastBreak: this.breaks.length ? this.breaks[this.breaks.length - 1] : null,
            recentBreaks: this.breaks.slice(-5),
        };
    }
}
