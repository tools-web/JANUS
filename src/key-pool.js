// API Key 轮换与冷却池（参考 N1nEmAn/sapper-v2 SAPPER_KEY_POOL，MIT License）。
// 支持逗号/分号/换行分隔的多 Key 配置，遇到 429 限流 / 402 额度不足 / 401·403 鉴权失败 / 5xx 过载时自动冷却并切换；
// 原始密钥保存在 ES private 字段中，status() / toJSON() / 日志仅输出脱敏指纹（如 sk-***1234），绝不泄露明文。

export const ROTATABLE_HTTP_STATUS = new Set([401, 402, 403, 429, 502, 503, 529]);
export const DEFAULT_COOLDOWN_MS = 60_000;

const KNOWN_PREFIX_RE = /^(sk-ant-|sk-or-|sk-proj-|sk-svcacct-|sk-|gsk_|xai-|hf_|AIza|ghp_|gho_)/;
const ROTATABLE_ERR_RE = /\b(401|402|403|429|502|503|529)\b|rate[_ -]?limit|too many requests|insufficient[_ -]?(quota|balance|credit)|quota[_ -]?exceeded|billing|overloaded|capacity/i;

function defaultCooldownFor(statusOrCode, fallbackMs) {
    const code = Number(statusOrCode);
    if (code === 402 || /insufficient[_ -]?(quota|balance|credit)|billing/i.test(String(statusOrCode ?? '')))
        return Math.max(fallbackMs, 10 * 60_000);
    if (code === 401 || code === 403)
        return Math.max(fallbackMs, 5 * 60_000);
    if (code === 502 || code === 503 || code === 529)
        return Math.min(fallbackMs, 20_000);
    return fallbackMs;
}

/** 将 API Key 脱敏为指纹（如 `sk-***1234`），确保任何日志/状态接口都不返回明文。 */
export function maskApiKey(raw) {
    const s = String(raw ?? '').trim();
    if (!s)
        return '(empty)';
    if (s.length <= 4)
        return '***';
    if (s.length <= 8)
        return `${s.slice(0, 2)}***${s.slice(-2)}`;
    const m = s.match(KNOWN_PREFIX_RE);
    const prefix = m ? m[1] : s.slice(0, 3);
    const tail = s.slice(-4);
    if (prefix.length + tail.length >= s.length)
        return `${s.slice(0, 2)}***${tail.slice(-2)}`;
    return `${prefix}***${tail}`;
}

/** 解析字符串（支持逗号/分号/换行与 # 注释）或字符串数组为去重后的 Key 列表。 */
export function parseKeyPool(raw) {
    const parts = Array.isArray(raw)
        ? raw.map(x => String(x ?? ''))
        : String(raw ?? '')
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => line && !line.startsWith('#'))
            .flatMap(line => line.split(/[,;]+/));
    const seen = new Set();
    const out = [];
    for (const item of parts) {
        const cleaned = item.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
        if (!cleaned || seen.has(cleaned))
            continue;
        seen.add(cleaned);
        out.push(cleaned);
    }
    return out;
}

/** 判断 HTTP 状态码或错误信息是否属于适合触发 Key 轮换的故障类型。 */
export function isRotatableError(statusOrCode) {
    if (typeof statusOrCode === 'number' && Number.isFinite(statusOrCode))
        return ROTATABLE_HTTP_STATUS.has(statusOrCode);
    if (statusOrCode && typeof statusOrCode === 'object') {
        const st = Number(statusOrCode.status ?? statusOrCode.statusCode ?? statusOrCode.code);
        if (Number.isFinite(st) && ROTATABLE_HTTP_STATUS.has(st))
            return true;
        return ROTATABLE_ERR_RE.test(String(statusOrCode.message ?? statusOrCode.code ?? ''));
    }
    return ROTATABLE_ERR_RE.test(String(statusOrCode ?? ''));
}

export class KeyPool {
    #entries = [];
    #index = 0;
    #now;
    #defaultCooldownMs;

    constructor(keysOrRaw, { now = () => Date.now(), defaultCooldownMs = DEFAULT_COOLDOWN_MS } = {}) {
        this.#now = typeof now === 'function' ? now : () => Date.now();
        this.#defaultCooldownMs = Number.isFinite(defaultCooldownMs) && defaultCooldownMs >= 0
            ? defaultCooldownMs
            : DEFAULT_COOLDOWN_MS;
        const keys = parseKeyPool(keysOrRaw);
        this.#entries = keys.map(key => ({
            key,
            label: maskApiKey(key),
            cooldownUntil: 0,
            failures: 0,
            lastReason: '',
        }));
    }

    get size() {
        return this.#entries.length;
    }

    get activeIndex() {
        return this.#entries.length ? this.#index : -1;
    }

    /** 当前未处于冷却期的 Key 数量 */
    availableCount(ts = this.#now()) {
        let n = 0;
        for (const e of this.#entries) {
            if (e.cooldownUntil <= ts)
                n++;
        }
        return n;
    }

    /**
     * 获取当前可用 Key；若当前指针在冷却中，顺时针切换到下一个已恢复的 Key；
     * 若全部在冷却中，返回最早解封的 Key，避免长任务彻底死锁。
     */
    current() {
        const n = this.#entries.length;
        if (!n)
            return '';
        const ts = this.#now();
        for (let step = 0; step < n; step++) {
            const idx = (this.#index + step) % n;
            if (this.#entries[idx].cooldownUntil <= ts) {
                this.#index = idx;
                return this.#entries[idx].key;
            }
        }
        let bestIdx = this.#index;
        for (let i = 0; i < n; i++) {
            if (this.#entries[i].cooldownUntil < this.#entries[bestIdx].cooldownUntil)
                bestIdx = i;
        }
        this.#index = bestIdx;
        return this.#entries[bestIdx].key;
    }

    /** 标记指定 Key（默认当前 Key）调用成功，立即清零失败计数与冷却状态 */
    markSuccess(key) {
        if (!this.#entries.length)
            return;
        const entry = key
            ? this.#entries.find(e => e.key === key)
            : this.#entries[this.#index];
        if (!entry)
            return;
        entry.cooldownUntil = 0;
        entry.failures = 0;
        entry.lastReason = '';
    }

    /**
     * 当当前 Key 遇到限流/额度/鉴权/过载错误时将其置入冷却并尝试切换到下一个可用 Key。
     * 返回信息仅包含脱敏 label（以及供内部请求使用的 next key）。
     */
    rotateOnError(statusOrCode, cooldownMs) {
        const n = this.#entries.length;
        if (!n) {
            return {
                rotated: false,
                fromLabel: '(empty)',
                toLabel: '(empty)',
                key: '',
                cooldownMs: 0,
                allCooling: true,
                availableCount: 0,
            };
        }
        const ts = this.#now();
        const prevIdx = this.#index;
        const cur = this.#entries[prevIdx];
        const waitMs = Number.isFinite(cooldownMs) && cooldownMs >= 0
            ? cooldownMs
            : defaultCooldownFor(statusOrCode, this.#defaultCooldownMs);
        cur.cooldownUntil = ts + waitMs;
        cur.failures += 1;
        cur.lastReason = String(
            (statusOrCode && typeof statusOrCode === 'object')
                ? (statusOrCode.status ?? statusOrCode.code ?? statusOrCode.message ?? 'error')
                : (statusOrCode ?? 'error')
        ).slice(0, 64);

        let nextIdx = -1;
        for (let step = 1; step < n; step++) {
            const idx = (prevIdx + step) % n;
            if (this.#entries[idx].cooldownUntil <= ts) {
                nextIdx = idx;
                break;
            }
        }
        const allCooling = nextIdx === -1;
        if (allCooling && n > 1) {
            nextIdx = (prevIdx + 1) % n;
            for (let i = 0; i < n; i++) {
                if (this.#entries[i].cooldownUntil < this.#entries[nextIdx].cooldownUntil)
                    nextIdx = i;
            }
        }
        if (nextIdx >= 0)
            this.#index = nextIdx;
        const active = this.#entries[this.#index];
        return {
            rotated: this.#index !== prevIdx,
            fromLabel: cur.label,
            toLabel: active.label,
            key: active.key,
            cooldownMs: waitMs,
            allCooling,
            availableCount: this.availableCount(ts),
        };
    }

    /** 清除全部冷却与失败计数 */
    reset() {
        for (const e of this.#entries) {
            e.cooldownUntil = 0;
            e.failures = 0;
            e.lastReason = '';
        }
        this.#index = 0;
    }

    /** 脱敏状态快照（绝不包含原始 API Key） */
    status(ts = this.#now()) {
        return this.#entries.map((e, index) => {
            const remainingMs = Math.max(0, e.cooldownUntil - ts);
            return {
                index,
                label: e.label,
                active: index === this.#index,
                cooling: remainingMs > 0,
                remainingMs,
                failures: e.failures,
                lastReason: e.lastReason,
            };
        });
    }

    toJSON() {
        const ts = this.#now();
        return {
            size: this.#entries.length,
            available: this.availableCount(ts),
            keys: this.status(ts),
        };
    }
}
