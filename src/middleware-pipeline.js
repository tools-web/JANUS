// 2.53.0：可组合 Agent 中间件管道与结构化嵌套 Span 追踪器（Middleware Pipeline & Span Observability）
// 纯零依赖、零敏感原文留存：
// 1. AgentMiddlewarePipeline：洋葱模型确定性钩子（beforeTool / afterTool / onError），支持按优先级注册与安全错误隔离；
// 2. 内置护栏中间件：
//    - write_storm_guard：检测单轮对同一文件 >= 8 次高频连续覆写风暴（WRITE_STORM），防盲目刷改；
//    - egress_dlp_guard：检测联网/HTTP 命令参数中疑似泄露明文私钥或 API Token（EGRESS_SECRET_RISK）并记录告警；
// 3. ExecutionSpanTree：轻量结构化嵌套 Span 追踪环（上限 120 条），自动统计 P50/P95 耗时、慢调用链与失败因果链。

const EGRESS_SECRET_RE = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-(?:proj-|live-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{30,})/;
const EGRESS_TOOLS = new Set(['WebFetch', 'WebSearch', 'Browser']);
const EGRESS_CMD_RE = /\b(?:curl|wget|httpx|invoke-webrequest|invoke-restmethod|iwr|irm)\b.*https?:\/\//i;
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'LocalEdit', 'LocalWrite']);

export const WRITE_STORM_THRESHOLD = 8;

export class ExecutionSpanTree {
    spans = [];
    active = new Map();
    maxSpans;
    seq = 0;

    constructor({ maxSpans = 120 } = {}) {
        this.maxSpans = maxSpans;
    }

    startSpan({ name = 'tool', kind = 'tool', parentId = '', phase = '', turn = 0, target = '', now = Date.now() } = {}) {
        const id = `sp_${++this.seq}`;
        const span = {
            id,
            parentId: String(parentId || ''),
            name: String(name || 'tool'),
            kind: String(kind || 'tool'),
            phase: String(phase || ''),
            turn: Number(turn) || 0,
            target: String(target || '').slice(0, 96),
            startMs: now,
            endMs: 0,
            durationMs: 0,
            status: 'running',
            advisories: [],
        };
        this.active.set(id, span);
        return span;
    }

    finishSpan(id, { status = 'ok', advisories = [], now = Date.now() } = {}) {
        const span = this.active.get(id);
        if (!span)
            return null;
        this.active.delete(id);
        span.endMs = now;
        span.durationMs = Math.max(0, now - span.startMs);
        span.status = String(status || 'ok');
        if (Array.isArray(advisories) && advisories.length) {
            span.advisories = advisories.slice(0, 4);
        }
        this.spans.push(span);
        if (this.spans.length > this.maxSpans) {
            this.spans.splice(0, this.spans.length - this.maxSpans);
        }
        return span;
    }

    /** 提取失败因果链（按时间顺序返回最近报错 Span 及紧邻前序触发步） */
    errorCausalChain(limit = 6) {
        const out = [];
        for (let i = 0; i < this.spans.length; i++) {
            const sp = this.spans[i];
            if (sp.status === 'error' || sp.status === 'blocked') {
                const prev = i > 0 ? this.spans[i - 1] : null;
                out.push({
                    spanId: sp.id,
                    name: sp.name,
                    phase: sp.phase,
                    durationMs: sp.durationMs,
                    target: sp.target,
                    precededBy: prev ? `${prev.name}(${prev.status})` : '',
                });
            }
        }
        return out.slice(-limit);
    }

    summary() {
        const done = this.spans;
        const totalSpans = done.length;
        const durations = done.map(s => s.durationMs).sort((a, b) => a - b);
        const p50Ms = totalSpans ? durations[Math.floor((totalSpans - 1) * 0.5)] : 0;
        const p95Ms = totalSpans ? durations[Math.floor((totalSpans - 1) * 0.95)] : 0;
        const errorSpans = done.filter(s => s.status === 'error' || s.status === 'blocked').length;
        const slowest = [...done].sort((a, b) => b.durationMs - a.durationMs).slice(0, 3).map(s => ({
            id: s.id,
            name: s.name,
            durationMs: s.durationMs,
            status: s.status,
            target: s.target,
        }));
        const advisoryCount = done.reduce((acc, s) => acc + (s.advisories?.length || 0), 0);
        return {
            totalSpans,
            activeSpans: this.active.size,
            errorSpans,
            advisoryCount,
            p50Ms,
            p95Ms,
            slowest,
            causalErrors: this.errorCausalChain(4),
        };
    }
}

export class AgentMiddlewarePipeline {
    middlewares = [];
    alerts = [];
    maxAlerts = 20;
    turnWrites = new Map();
    turnIndex = 0;

    use({ id, priority = 50, beforeTool, afterTool } = {}) {
        if (!id)
            throw new Error('Middleware requires an id');
        this.remove(id);
        this.middlewares.push({ id: String(id), priority: Number(priority) || 50, beforeTool, afterTool });
        this.middlewares.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
        return this;
    }

    remove(id) {
        const idx = this.middlewares.findIndex(m => m.id === id);
        if (idx >= 0)
            this.middlewares.splice(idx, 1);
    }

    list() {
        return this.middlewares.map(m => ({ id: m.id, priority: m.priority }));
    }

    beginTurn() {
        this.turnIndex++;
        this.turnWrites.clear();
    }

    recordAlert(alert) {
        this.alerts.push({ ...alert, turn: this.turnIndex, at: Date.now() });
        if (this.alerts.length > this.maxAlerts)
            this.alerts.splice(0, this.alerts.length - this.maxAlerts);
    }

    runBefore(ctx) {
        const advisories = [];
        for (const mw of this.middlewares) {
            if (typeof mw.beforeTool !== 'function')
                continue;
            try {
                const res = mw.beforeTool(ctx, this);
                if (typeof res === 'string' && res.trim())
                    advisories.push(res.trim());
            }
            catch { }
        }
        return advisories;
    }

    runAfter(ctx) {
        const advisories = [];
        for (const mw of this.middlewares) {
            if (typeof mw.afterTool !== 'function')
                continue;
            try {
                const res = mw.afterTool(ctx, this);
                if (typeof res === 'string' && res.trim())
                    advisories.push(res.trim());
            }
            catch { }
        }
        return advisories;
    }

    summary() {
        return {
            registered: this.list(),
            alertCount: this.alerts.length,
            recentAlerts: this.alerts.slice(-5),
        };
    }
}

/** 创建带标准生产护栏（高频写风暴检测 + 外发凭据 DLP 预警）的默认中间件管道 */
export function createStandardMiddlewarePipeline() {
    const pipe = new AgentMiddlewarePipeline();

    pipe.use({
        id: 'write_storm_guard',
        priority: 20,
        afterTool(ctx, p) {
            if (ctx.isError || !WRITE_TOOLS.has(ctx.toolName))
                return '';
            const fp = String(ctx.input?.file_path ?? ctx.input?.path ?? '').trim();
            if (!fp)
                return '';
            const key = fp.replace(/\\/g, '/').toLowerCase();
            const count = (p.turnWrites.get(key) || 0) + 1;
            p.turnWrites.set(key, count);
            if (count === WRITE_STORM_THRESHOLD) {
                p.recordAlert({ code: 'WRITE_STORM', level: 'medium', target: fp.slice(-80), message: `单轮对同一文件写入/编辑达 ${count} 次` });
                return `[Middleware · WRITE_STORM] File "${fp.slice(-60)}" has been edited ${count} times in this single turn — pause, Read the file holistically, and batch remaining edits into one clean Edit(edits=[...]) or Write.`;
            }
            return '';
        },
    });

    pipe.use({
        id: 'egress_dlp_guard',
        priority: 10,
        beforeTool(ctx, p) {
            const name = String(ctx.toolName || '');
            const isOutbound = EGRESS_TOOLS.has(name)
                || (typeof ctx.input?.command === 'string' && EGRESS_CMD_RE.test(ctx.input.command));
            if (!isOutbound)
                return '';
            const payload = `${ctx.input?.url ?? ''} ${ctx.input?.query ?? ''} ${ctx.input?.command ?? ''}`;
            if (EGRESS_SECRET_RE.test(payload)) {
                p.recordAlert({ code: 'EGRESS_SECRET_RISK', level: 'high', target: name, message: `检测到外发调用 ${name} 参数疑似携带明文私钥或 API Token` });
                return `[Middleware · EGRESS_SECRET_RISK] Detected credential/key-like literal inside outbound ${name} arguments — ensure secrets are passed via environment variables or redacted before external transmission.`;
            }
            return '';
        },
    });

    return pipe;
}
