// DeepSeek Harness 运行时核心引擎（纯 Node.js ESM，零外部依赖）：
// 1. TrajectoryStore：只追加（Append-Only）JSONL 事件轨迹存储、查询、统计、Markdown/JSONL 导出与节点分叉支持；
// 2. HarnessPluginKernel：可逆插件注册/卸载微内核（运行时能力模块热插拔与干净回滚）；
// 3. RalphLoop：固定目标 + 每轮全新干净上下文 + 结构化交接单 + 确定性验收门禁的持久化迭代纠错引擎；
// 4. buildSubagentForkContext：上下文继承式子代理（subagent_fork）快照构建器；
// 5. DeepSeek 专属缓存收益核算与多轮推理状态工具函数。
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { redactSecrets } from './redact.js';

const MAX_MEM_EVENTS = 1200;
const MAX_SUMMARY_CHARS = 320;
const MAX_FORK_CONTEXT_CHARS = 7_500;

function safeId(raw, fallback = 'session') {
    const clean = String(raw ?? '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);
    return clean || fallback;
}

function clip(s, max = MAX_SUMMARY_CHARS) {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function sanitizeData(obj, depth = 0) {
    if (obj == null || depth > 3)
        return undefined;
    if (typeof obj === 'string')
        return redactSecrets(obj.length > 600 ? `${obj.slice(0, 600)}…` : obj).text;
    if (typeof obj === 'number' || typeof obj === 'boolean')
        return obj;
    if (Array.isArray(obj))
        return obj.slice(0, 20).map(v => sanitizeData(v, depth + 1));
    if (typeof obj === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(obj).slice(0, 24)) {
            if (/api.?key|access.?token|auth.?token|refresh.?token|bearer|secret|password|authorization|credential/i.test(k))
                continue;
            const sv = sanitizeData(v, depth + 1);
            if (sv !== undefined)
                out[k] = sv;
        }
        return out;
    }
    return undefined;
}

// ───────────────────────── 1. Append-Only 事件轨迹引擎 ─────────────────────────

export function trajectoriesDir(home = PATHS.home) {
    return path.join(home, 'trajectories');
}

export function trajectoryFilePath(sid, home = PATHS.home) {
    return path.join(trajectoriesDir(home), `${safeId(sid)}.jsonl`);
}

// Older producers sometimes stored the failure flag only in tool result data.
const toolFailed = ev => ev.status === 'error' || ev.data?.isError === true;
const tokens = value => Number.isFinite(+value) && +value > 0 ? +value : 0;

export class TrajectoryStore {
    sid;
    filePath;
    events = [];
    seq = 0;
    listeners = new Set();
    #stats;
    #needsNewline = false;
    persist;

    constructor(sid, { home = PATHS.home, persist = true, preload = true } = {}) {
        this.sid = safeId(sid);
        this.persist = Boolean(persist);
        this.filePath = trajectoryFilePath(this.sid, home);
        if (preload && this.persist)
            this._loadExisting();
    }

    _loadExisting() {
        // Decode whole JSONL lines only. A UTF-8 character can straddle two I/O blocks.
        let fd;
        try {
            fd = fs.openSync(this.filePath, 'r');
            let pos = fs.fstatSync(fd).size;
            const end = pos;
            let tail = Buffer.alloc(0);
            while (pos && this.events.length < MAX_MEM_EVENTS) {
                const chunk = Buffer.allocUnsafe(Math.min(pos, 128 * 1024));
                pos -= chunk.length;
                if (fs.readSync(fd, chunk, 0, chunk.length, pos) !== chunk.length) break;
                if (pos + chunk.length === end) this.#needsNewline = chunk.at(-1) !== 10;
                // Skip an oversized or corrupt line up to its preceding newline.
                const block = tail === null ? chunk.subarray(0, chunk.lastIndexOf(10) + 1)
                    : tail.length ? Buffer.concat([chunk, tail]) : chunk;
                const start = pos ? block.indexOf(10) : 0;
                if (start < 0) {
                    tail = tail !== null && block.length <= 4 * 1024 * 1024 ? block : null;
                    continue;
                }
                tail = block.subarray(0, start);
                const lines = block.toString('utf8', start).split('\n');
                for (let i = lines.length - 1; i >= 0 && this.events.length < MAX_MEM_EVENTS; i--) {
                    if (!lines[i].trim()) continue;
                    try {
                        const ev = JSON.parse(lines[i]);
                        if (typeof ev?.type !== 'string') continue;
                        if (ev.type === 'tool.end' && toolFailed(ev)) ev.status = 'error';
                        this.events.push(ev);
                    } catch { /* Interrupted append. Keep earlier complete records. */ }
                }
            }
        }
        catch { /* First use or unreadable store. */ }
        finally { if (fd !== undefined) fs.closeSync(fd); }
        for (const ev of this.events.reverse()) {
            this.seq = ev.seq = Math.max(this.seq + 1, Number.isSafeInteger(ev.seq) ? ev.seq : 0);
        }
    }

    subscribe(fn) {
        if (typeof fn !== 'function')
            return () => { };
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    append(event = {}) {
        const type = String(event.type || 'event').slice(0, 64);
        const actor = String(event.actor || 'captain').slice(0, 64);
        const summary = redactSecrets(clip(event.summary || type)).text;
        const entry = {
            seq: ++this.seq,
            ts: Number.isFinite(event.ts) ? event.ts : Date.now(),
            type,
            actor,
            summary,
            ...(type === 'tool.end' && toolFailed(event) ? { status: 'error' }
                : event.status ? { status: String(event.status) } : {}),
            ...(Number.isInteger(event.turnIndex) && event.turnIndex >= 0 ? { turnIndex: event.turnIndex } : {}),
            ...(Number.isFinite(event.ms) && event.ms >= 0 ? { ms: Math.round(event.ms) } : {}),
            ...(event.data ? { data: sanitizeData(event.data) } : {}),
        };
        this.#stats = null;
        this.events.push(entry);
        if (this.events.length > MAX_MEM_EVENTS)
            this.events.shift();
        if (this.persist) {
            try {
                const line = (this.#needsNewline ? '\n' : '') + JSON.stringify(entry) + '\n';
                try { fs.appendFileSync(this.filePath, line); }
                catch (e) {
                    if (e.code !== 'ENOENT') throw e;
                    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
                    fs.appendFileSync(this.filePath, line);
                }
                this.#needsNewline = false;
            }
            catch { }
        }
        for (const fn of this.listeners) {
            try { fn(entry); } catch { }
        }
        return entry;
    }

    query({ type, actor, status, search, limit = 200, offset = 0, newestFirst = false, throughSeq } = {}) {
        const lower = value => String(value ?? '').trim().toLowerCase();
        const [kind, who, state] = [type, actor, status].map(lower).map(v => v === 'all' ? '' : v);
        const q = lower(search);
        const last = Math.min(Number(throughSeq) || this.seq, this.seq);
        const rows = !kind && !who && !state && !q && last === this.seq ? this.events : this.events.filter(ev =>
            ev.seq <= last && (!kind || lower(ev.type).startsWith(kind))
            && (!who || lower(ev.actor) === who) && (!state || lower(ev.status) === state)
            && (!q || lower(ev.summary).includes(q) || lower(ev.type).includes(q) || lower(ev.actor).includes(q)));
        const total = rows.length;
        const start = Math.max(0, Math.floor(Number(offset) || 0));
        const cap = Math.max(1, Math.min(500, Math.floor(Number(limit) || 200)));
        const end = Math.max(0, total - start);
        const items = newestFirst ? rows.slice(Math.max(0, end - cap), end).reverse() : rows.slice(start, start + cap);
        return { sid: this.sid, total, totalAll: this.events.length, throughSeq: last, stats: this.stats(), items };
    }

    stats() {
        const stats = this.#stats ??= this._computeStats();
        return { ...stats, actors: [...stats.actors] };
    }

    _computeStats() {
        const actors = new Set();
        const totals = { totalEvents: this.events.length, llmCalls: 0, toolCalls: 0, toolErrors: 0,
            subagents: 0, teamEvents: 0, ralphRounds: 0, totalInput: 0, totalCacheRead: 0, totalOutput: 0 };
        for (const ev of this.events) {
            actors.add(ev.actor);
            if (ev.type === 'llm.response') {
                totals.llmCalls++;
                totals.totalInput += tokens(ev.data?.inputTokens);
                totals.totalCacheRead += tokens(ev.data?.cacheReadTokens);
                totals.totalOutput += tokens(ev.data?.outputTokens);
            } else if (ev.type === 'tool.end') {
                totals.toolCalls++;
                if (toolFailed(ev)) totals.toolErrors++;
            } else if (ev.type === 'subagent.spawn' || ev.type === 'subagent.fork') totals.subagents++;
            else if (ev.type.startsWith('team.')) totals.teamEvents++;
            else if (ev.type === 'ralph.round') totals.ralphRounds++;
        }
        const denom = totals.totalInput + totals.totalCacheRead;
        return { ...totals, avgCacheHitPct: denom ? Math.round(totals.totalCacheRead / denom * 100) : null, actors: [...actors] };
    }

    analyze() {
        return analyzeTrajectory(this.events);
    }

    exportJsonl() {
        return this.events.map(ev => JSON.stringify(ev)).join('\n') + (this.events.length ? '\n' : '');
    }

    exportMarkdown(title = '') {
        const st = this.stats();
        const an = this.analyze();
        const lines = [
            `# 会话执行轨迹报告${title ? ` · ${title}` : ''}`,
            '',
            `- 会话 ID: \`${this.sid}\``,
            `- 总事件数: ${st.totalEvents} · 模型调用: ${st.llmCalls} · 工具调用: ${st.toolCalls}（错误 ${st.toolErrors}）`,
            `- 子 Agent: ${st.subagents} · 团队事件: ${st.teamEvents} · Ralph 迭代: ${st.ralphRounds}`,
            ...(st.avgCacheHitPct != null ? [`- 前缀缓存命中率: **${st.avgCacheHitPct}%**（命中 ${st.totalCacheRead.toLocaleString()} / 输入 ${(st.totalInput + st.totalCacheRead).toLocaleString()} tokens）`] : []),
            '',
        ];
        if (an.tools.length) {
            lines.push('## 工具调用与耗时 Top 列表', '| 工具 | 调用次数 | 错误 | 错误率 | 平均耗时 | 累计耗时 |', '| --- | --- | --- | --- | --- | --- |');
            for (const t of an.tools.slice(0, 10))
                lines.push(`| \`${t.name}\` | ${t.calls} | ${t.errors} | ${t.errorPct}% | ${t.avgMs}ms | ${t.totalMs}ms |`);
            lines.push('');
        }
        lines.push('| # | 时间 | 类型 | 执行体 | 状态 | 耗时 | 摘要 |', '| --- | --- | --- | --- | --- | --- | --- |');
        for (const ev of this.events) {
            const clk = new Date(ev.ts).toISOString().slice(11, 19);
            const ms = ev.ms != null ? `${ev.ms}ms` : '—';
            const sum = ev.summary.replace(/\|/g, '\\|');
            lines.push(`| ${ev.seq} | ${clk} | \`${ev.type}\` | ${ev.actor} | ${ev.status || 'ok'} | ${ms} | ${sum} |`);
        }
        return lines.join('\n') + '\n';
    }

    static load(sid, opts = {}) {
        return new TrajectoryStore(sid, { ...opts, preload: true });
    }
}

/** 从历史会话消息快速重建只读事件轨迹（用于打开尚未落盘 JSONL 的既有会话） */
export function synthesizeTrajectoryFromMessages(sid, messages = [], usage = {}) {
    const store = new TrajectoryStore(sid, { persist: false, preload: false });
    let turnIndex = -1;
    const callById = new Map();
    for (let i = 0; i < (messages?.length ?? 0); i++) {
        const m = messages[i];
        if (!m || !Array.isArray(m.content))
            continue;
        const ts = Number.isFinite(m.ts) ? m.ts : Date.now() - ((messages.length - i) * 1000);
        if (m.role === 'user' && !m.kind && m.content.some(b => b?.type === 'text')) {
            turnIndex++;
            const txt = m.content.filter(b => b?.type === 'text').map(b => b.text).join(' ');
            store.append({ type: 'turn.start', actor: 'user', turnIndex, ts, status: 'ok', summary: clip(txt, 160) });
        }
        for (const b of m.content) {
            if (b?.type === 'tool_use') {
                callById.set(b.id, { name: b.name, input: b.input });
                const isFork = b.name === 'Task' && b.input?.fork_context === true;
                const isTeam = b.name === 'AgentTeam';
                const evType = isFork ? 'subagent.fork' : b.name === 'Task' ? 'subagent.spawn' : isTeam ? 'team.action' : 'tool.start';
                const label = b.name === 'Task'
                    ? `${b.input?.subagent_type || 'explore'}: ${b.input?.description || ''}`
                    : isTeam
                        ? `${b.input?.action || 'status'} ${b.input?.title || b.input?.task_id || ''}`
                        : `${b.name}(${clip(JSON.stringify(b.input ?? {}), 100)})`;
                store.append({
                    type: evType,
                    actor: 'captain',
                    turnIndex: Math.max(0, turnIndex),
                    ts,
                    status: 'ok',
                    summary: label,
                    data: { toolName: b.name, callId: b.id },
                });
            }
            else if (b?.type === 'tool_result') {
                const orig = callById.get(b.tool_use_id);
                const raw = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.filter(x => x?.type === 'text').map(x => x.text).join(' ') : '';
                store.append({
                    type: 'tool.end',
                    actor: 'captain',
                    turnIndex: Math.max(0, turnIndex),
                    ts,
                    status: b.is_error ? 'error' : 'ok',
                    summary: `${orig?.name || 'Tool'} → ${clip(raw || '(empty)', 140)}`,
                    data: { toolName: orig?.name || 'Tool', isError: Boolean(b.is_error) },
                });
            }
        }
        if (m.role === 'assistant') {
            const text = m.content.filter(b => b?.type === 'text').map(b => b.text).join(' ').trim();
            const think = m.content.filter(b => b?.type === 'thinking').map(b => b.thinking || '').join('');
            if (text || think) {
                store.append({
                    type: 'llm.response',
                    actor: 'captain',
                    turnIndex: Math.max(0, turnIndex),
                    ts,
                    status: 'ok',
                    summary: text ? clip(text, 140) : `思考 ${think.length} 字`,
                    data: { model: m.model || '', reasoningChars: think.length },
                });
            }
        }
    }
    if ((usage?.input || usage?.cacheRead || usage?.output) && !store.events.some(e => e.data?.inputTokens || e.data?.cacheReadTokens)) {
        store.append({
            type: 'llm.response',
            actor: 'system',
            status: 'ok',
            summary: `累计用量：输入 ${usage.input || 0} · 缓存命中 ${usage.cacheRead || 0} · 输出 ${usage.output || 0}`,
            data: {
                inputTokens: Number(usage.input || 0),
                cacheReadTokens: Number(usage.cacheRead || 0),
                outputTokens: Number(usage.output || 0),
            },
        });
    }
    return store;
}

// ───────────────────────── 2. 可逆插件注册微内核（HarnessPluginKernel） ─────────────────────────

const HOOK_NAMES = ['beforeRequest', 'afterResponse', 'beforeTool', 'afterTool', 'onEvent'];

export class HarnessPluginKernel {
    plugins = new Map();

    register(plugin) {
        if (!plugin || typeof plugin !== 'object' || !String(plugin.id || '').trim())
            throw new Error('Harness 插件必须包含非空 id');
        const id = String(plugin.id).trim();
        if (this.plugins.has(id))
            this.unregister(id);
        const hooks = {};
        for (const name of HOOK_NAMES) {
            if (typeof plugin.hooks?.[name] === 'function')
                hooks[name] = plugin.hooks[name];
        }
        const entry = {
            id,
            name: String(plugin.name || id),
            description: String(plugin.description || ''),
            version: String(plugin.version || '1.0.0'),
            enabled: plugin.enabled !== false,
            hooks,
            dispose: typeof plugin.dispose === 'function' ? plugin.dispose : null,
            registeredAt: Date.now(),
            calls: 0,
            errors: 0,
        };
        this.plugins.set(id, entry);
        return () => this.unregister(id);
    }

    unregister(id) {
        const entry = this.plugins.get(id);
        if (!entry)
            return false;
        this.plugins.delete(id);
        if (entry.dispose) {
            try { entry.dispose(); } catch { }
        }
        return true;
    }

    setEnabled(id, enabled) {
        const entry = this.plugins.get(id);
        if (!entry)
            return false;
        entry.enabled = Boolean(enabled);
        return true;
    }

    async runHook(hookName, payload) {
        let current = payload;
        for (const entry of this.plugins.values()) {
            if (!entry.enabled)
                continue;
            const fn = entry.hooks[hookName];
            if (!fn)
                continue;
            entry.calls++;
            try {
                const res = await fn(current);
                if (res !== undefined)
                    current = res;
            }
            catch {
                entry.errors++;
            }
        }
        return current;
    }

    list() {
        return [...this.plugins.values()].map(p => ({
            id: p.id,
            name: p.name,
            description: p.description,
            version: p.version,
            enabled: p.enabled,
            hooks: Object.keys(p.hooks),
            calls: p.calls,
            errors: p.errors,
            registeredAt: p.registeredAt,
        }));
    }

    disposeAll() {
        for (const id of [...this.plugins.keys()])
            this.unregister(id);
    }
}

export function createDefaultHarnessKernel({ trajectory } = {}) {
    const kernel = new HarnessPluginKernel();
    kernel.register({
        id: 'trajectory-recorder',
        name: '事件轨迹记录器',
        description: '将模型响应、工具执行、子代理派生与团队协作事件写入只追加 JSONL 轨迹',
        version: '1.0.0',
        hooks: {
            onEvent: (ev) => {
                if (trajectory && ev)
                    trajectory.append(ev);
            },
        },
    });
    kernel.register({
        id: 'deepseek-cache-telemetry',
        name: 'DeepSeek 前缀缓存遥测',
        description: '实时跟踪 DeepSeek prompt_cache_hit_tokens 命中率并估算缓存节省费用',
        version: '1.0.0',
        hooks: {
            afterResponse: (ctx) => {
                if (!ctx || !ctx.usage)
                    return ctx;
                const savings = estimateDeepSeekCacheSavings(ctx.usage, ctx.model);
                return { ...ctx, cacheSavings: savings };
            },
        },
    });
    kernel.register({
        id: 'team-event-observer',
        name: '多智能体团队状态观察器',
        description: '监听共享任务板 DAG 变更与队员邮箱交接，汇总团队进度',
        version: '1.0.0',
        hooks: {
            onEvent: (ev) => {
                if (ev?.type?.startsWith('team.'))
                    return ev;
            },
        },
    });
    let prevHitPct = null;
    kernel.register({
        id: 'deepseek-cache-guard',
        name: 'DeepSeek 缓存断层预警器',
        description: '监控每轮响应的前缀缓存命中率，热缓存（≥50%）单轮骤降 ≥30% 时自动记录断层预警事件',
        version: '1.0.0',
        hooks: {
            afterResponse: (ctx) => {
                if (!ctx?.usage)
                    return ctx;
                const inp = Math.max(0, Number(ctx.usage.input || 0));
                const cr = Math.max(0, Number(ctx.usage.cacheRead || 0));
                const sum = inp + cr;
                if (sum <= 0)
                    return ctx;
                const pct = Math.round((cr / sum) * 100);
                if (prevHitPct != null && prevHitPct >= 50 && pct <= prevHitPct - 30 && trajectory) {
                    trajectory.append({
                        type: 'cache.drop',
                        actor: 'deepseek-cache-guard',
                        status: 'warn',
                        summary: `前缀缓存命中骤降：${prevHitPct}% → ${pct}%（降幅 ${prevHitPct - pct}%，请检查是否切换模型或改动工具集）`,
                        data: { prevHitPct, hitPct: pct, dropPct: prevHitPct - pct, model: ctx.model || '' },
                    });
                }
                prevHitPct = pct;
                return ctx;
            },
        },
    });
    return kernel;
}

// ───────────────────────── 3. Ralph 持久化迭代纠错循环引擎 ─────────────────────────

export function createRalphState({ goal, checkCommand = '', maxRounds = 5, criteria = '' } = {}) {
    const cleanGoal = String(goal ?? '').trim();
    if (!cleanGoal)
        throw new Error('Ralph 迭代循环需要明确的固定目标（goal）');
    const roundsLimit = Math.max(1, Math.min(15, Math.floor(Number(maxRounds) || 5)));
    return {
        id: `ralph-${Math.random().toString(36).slice(2, 8)}`,
        goal: cleanGoal,
        checkCommand: String(checkCommand ?? '').trim(),
        criteria: String(criteria ?? '').trim(),
        maxRounds: roundsLimit,
        round: 0,
        status: 'active', // 'active' | 'converged' | 'exhausted' | 'stopped'
        startedAt: Date.now(),
        finishedAt: null,
        rounds: [],
        deadEnds: [],
        confirmedProgress: [],
        modifiedFiles: [],
    };
}

export function buildRalphHandover(state) {
    if (!state?.rounds?.length)
        return '';
    const last = state.rounds[state.rounds.length - 1];
    const parts = [
        `## 上一轮交接简报（第 ${last.round}/${state.maxRounds} 轮）`,
        `- 验收状态：${last.passed ? '已通过' : '未通过'}`,
    ];
    if (last.summary)
        parts.push(`- 上轮成果：${clip(last.summary, 420)}`);
    if (last.checkOutput && !last.passed)
        parts.push(`- 失败输出 / 阻塞根因：\n\`\`\`text\n${String(last.checkOutput).slice(-1400)}\n\`\`\``);
    if (state.confirmedProgress.length)
        parts.push(`- 已确认进展：\n${state.confirmedProgress.slice(-8).map(x => `  - ${x}`).join('\n')}`);
    if (state.modifiedFiles.length)
        parts.push(`- 已改动文件：${state.modifiedFiles.slice(-12).join(', ')}`);
    if (state.deadEnds.length)
        parts.push(`- 禁止重复的失败路径（换新思路）：\n${state.deadEnds.slice(-8).map(x => `  - ✗ ${x}`).join('\n')}`);
    return parts.join('\n');
}

export function buildRalphRoundPrompt(state, nextRound = (state?.round ?? 0) + 1) {
    const handover = buildRalphHandover(state);
    const lines = [
        `【Ralph 持久化迭代纠错 · 第 ${nextRound}/${state.maxRounds} 轮（全新干净上下文）】`,
        '',
        `## 固定总目标`,
        state.goal,
    ];
    if (state.criteria) {
        lines.push('', '## 验收标准', state.criteria);
    }
    if (state.checkCommand) {
        lines.push('', '## 确定性验收命令', `\`${state.checkCommand}\``);
    }
    if (handover) {
        lines.push('', handover);
    }
    lines.push(
        '',
        '## 本轮执行纪律',
        '1. 本轮拥有全新的干净上下文，不要重复上一轮已证伪的思路；先阅读交接简报与当前文件真实状态。',
        '2. 聚焦最核心的单一根因做最小精准修改，随后运行验收命令或复核脚本取得真实输出。',
        '3. 汇报末尾必须给出结构化交接段落：',
        '   - **已确认进展**：本轮验证成立的事实或通过的用例',
        '   - **失败路径（如有）**：本轮试过但无效的做法，避免下轮重复',
        '   - **结论**：`RALPH_VERDICT: PASS`（仅当验收命令真实通过或全部标准达成）或 `RALPH_VERDICT: CONTINUE`（并写明下一轮唯一优先突破口）',
    );
    return lines.join('\n');
}

export function parseRalphVerdict(text) {
    const s = String(text ?? '');
    const m = s.match(/RALPH_VERDICT\s*[:：]\s*(PASS|CONTINUE|BLOCKED)/i);
    if (m)
        return m[1].toUpperCase();
    return null;
}

/** 2.41.0：从助手结构化交接段落提取「已确认进展 / 失败路径 / 下一轮突破口 / RALPH_VERDICT」 */
export function parseRalphHandoverFields(text) {
    const s = String(text ?? '');
    const verdict = parseRalphVerdict(s);
    const pick = (re) => {
        const m = s.match(re);
        if (!m)
            return '';
        const val = String(m[1] ?? '').replace(/^\s*[-*•]\s*/, '').replace(/\s+/g, ' ').trim();
        if (!val || /^(?:无|暂无|none|n\/a|没有|-|—)$/i.test(val))
            return '';
        return clip(val, 200);
    };
    const progress = pick(/(?:^|\n)\s*(?:[-*•]\s*)?(?:\*{1,2})?(?:已确认进展|Confirmed\s+Progress)(?:\*{1,2})?\s*[:：]\s*([^\n]+)/i);
    const deadEnd = pick(/(?:^|\n)\s*(?:[-*•]\s*)?(?:\*{1,2})?(?:失败路径(?:（如有）|\(如有\))?|已排除(?:方案|路径)|Dead\s*Ends?|Failed\s+Approach)(?:\*{1,2})?\s*[:：]\s*([^\n]+)/i);
    const nextFocus = pick(/(?:^|\n)\s*(?:[-*•]\s*)?(?:\*{1,2})?(?:下一轮(?:唯一优先)?突破口|下一步|Next\s+Focus)(?:\*{1,2})?\s*[:：]\s*([^\n]+)/i);
    return { verdict, progress, deadEnd, nextFocus };
}

export function advanceRalphState(state, { summary = '', passed = false, checkOutput = '', deadEnd = '', progress = '', files = [] } = {}) {
    state.round = (state.round || 0) + 1;
    const entry = {
        round: state.round,
        ts: Date.now(),
        passed: Boolean(passed),
        summary: clip(summary, 500),
        ...(checkOutput ? { checkOutput: String(checkOutput).slice(-2000) } : {}),
    };
    state.rounds.push(entry);
    if (deadEnd && !state.deadEnds.includes(deadEnd))
        state.deadEnds.push(clip(deadEnd, 200));
    if (progress && !state.confirmedProgress.includes(progress))
        state.confirmedProgress.push(clip(progress, 200));
    for (const f of files || []) {
        if (f && !state.modifiedFiles.includes(f))
            state.modifiedFiles.push(String(f));
    }
    if (passed) {
        state.status = 'converged';
        state.finishedAt = Date.now();
    }
    else if (state.round >= state.maxRounds) {
        state.status = 'exhausted';
        state.finishedAt = Date.now();
    }
    return state;
}

// ───────────────────────── 4. 上下文继承式子代理（subagent_fork） ─────────────────────────

export function buildSubagentForkContext({
    messages = [],
    notesText = '',
    deadEndBrief = '',
    teamSummary = '',
    readFiles = [],
    maxChars = MAX_FORK_CONTEXT_CHARS,
} = {}) {
    const open = '<inherited-parent-context>\nRead-only parent snapshot. Verify important details before acting.\n';
    const close = '\n</inherited-parent-context>';
    const room = Math.trunc(maxChars) - open.length - close.length;
    if (!(room > 0)) return '';
    const sections = [];
    function include(label, text, limit) {
        if (!text) return;
        const value = String(text).trim();
        if (value) sections.push(label + '\n' + (value.length <= limit ? value : value.slice(0, limit - 1) + '…'));
    }
    // Tool-only traffic can span thousands of messages. Never lose the request behind it.
    const textOf = m => m?.content?.filter?.(b => b?.type === 'text').map(b => b.text).join('\n').trim();
    const user = messages?.findLast(m => m?.role === 'user' && (!m.kind || m.kind === 'steer' || m.kind === 'user')
        && m.content?.some?.(b => b?.type === 'text' && b.text?.trim()));
    const request = textOf(user);
    const budget = Math.max(32, Math.min(1200, room - 24));
    include('Latest request', request?.length > budget
        ? request.slice(0, Math.floor(budget / 2) - 1) + '…' + request.slice(-Math.floor(budget / 2)) : request, budget);
    include('Active team', teamSummary, 1450);
    include('Confirmed notes', notesText, 1450);
    include('Ruled out', deadEndBrief, 700);
    include('Inspected files', readFiles?.slice(-12).join('\n'), 600);
    const recent = [];
    for (const m of messages?.slice(-14) || []) {
        if (m === user || !Array.isArray(m?.content)) continue;
        if (m.role === 'assistant') {
            const calls = m.content.filter(b => b.type === 'tool_use').slice(0, 6).map(b => b.name);
            const line = [calls.join(', '), textOf(m)].filter(Boolean).join(' | ');
            if (line) recent.push('[Assistant] ' + clip(line, 320));
        } else if (m.role === 'user' && !m.kind && textOf(m)) recent.push('[User] ' + clip(textOf(m), 300));
    }
    include('Recent turns, newest first', recent.reverse().join('\n'), 1700);
    const body = sections.join('\n\n');
    if (!body) return '';
    return open + (body.length > room ? body.slice(0, room - 1) + '…' : body).toWellFormed() + close;
}

// ───────────────────────── 5. DeepSeek 专属协议与缓存收益核算 ─────────────────────────

const DEEPSEEK_PRICE_TABLE = {
    'deepseek-v4-pro': { input: 1.32, cacheHit: 0.044, output: 3.96 },
    'deepseek-flash': { input: 0.30, cacheHit: 0.006, output: 1.20 },
    'deepseek-v4.1-flash': { input: 0.30, cacheHit: 0.006, output: 1.20 },
    'deepseek-reasoner': { input: 0.28, cacheHit: 0.028, output: 0.42 },
    'deepseek-chat': { input: 0.28, cacheHit: 0.028, output: 0.42 },
};

export function isDeepSeekProfile(r) {
    if (!r)
        return false;
    return r.family === 'deepseek' || /deepseek/i.test(String(r.model || '')) || /deepseek\.com/i.test(String(r.baseURL || ''));
}

export function estimateDeepSeekCacheSavings(usage = {}, model = 'deepseek-chat') {
    const cacheRead = Math.max(0, Number(usage.cacheRead || 0));
    const input = Math.max(0, Number(usage.input || 0));
    const totalIn = input + cacheRead;
    const hitPct = totalIn > 0 ? Math.round((cacheRead / totalIn) * 100) : 0;
    const mLow = String(model || '').toLowerCase();
    const rate = DEEPSEEK_PRICE_TABLE[mLow]
        ?? (mLow.includes('v4') && mLow.includes('flash') ? DEEPSEEK_PRICE_TABLE['deepseek-flash']
            : mLow.includes('v4') ? DEEPSEEK_PRICE_TABLE['deepseek-v4-pro']
                : DEEPSEEK_PRICE_TABLE['deepseek-chat']);
    const savedUsd = (cacheRead * Math.max(0, rate.input - rate.cacheHit)) / 1_000_000;
    return {
        hitPct,
        cacheReadTokens: cacheRead,
        totalInputTokens: totalIn,
        savedUsd: Number(savedUsd.toFixed(6)),
    };
}

/** 2.39.0：DeepSeek 前缀缓存健康度与断层诊断（纯函数，零额外开销） */
export function diagnoseDeepSeekCache(events = [], model = '') {
    const counters = cacheCounters();
    for (const ev of Array.isArray(events) ? events : [])
        if (ev?.type === 'llm.response' && ev.data) trackCache(counters, ev, model);
    return cacheReport(counters);
}

const cacheCounters = () => ({ calls: 0, totalIn: 0, totalCache: 0, totalSavedUsd: 0, cacheDrops: 0, latestHitPct: null });

function trackCache(c, ev, model, trend) {
    if (!ev.data) return;
    c.calls++;
    const input = tokens(ev.data.inputTokens), cacheRead = tokens(ev.data.cacheReadTokens);
    if (!input && !cacheRead) return;
    c.totalIn += input;
    c.totalCache += cacheRead;
    const hitPct = Math.round(cacheRead / (input + cacheRead) * 100);
    const drop = c.latestHitPct >= 50 && hitPct <= c.latestHitPct - 30;
    if (drop) c.cacheDrops++;
    c.latestHitPct = hitPct;
    if (model !== undefined && cacheRead)
        c.totalSavedUsd += estimateDeepSeekCacheSavings({ input, cacheRead }, ev.data.model || model).savedUsd;
    if (trend) trend.push({ seq: ev.seq || trend.length + 1, hitPct, model: String(ev.data.model || ''), drop });
}

function cacheReport({ calls, totalIn, totalCache, latestHitPct, cacheDrops, totalSavedUsd }) {
    const grandTotal = totalIn + totalCache;
    const overallHitPct = grandTotal > 0 ? Math.round((totalCache / grandTotal) * 100) : null;
    const grade = overallHitPct == null ? 'none' : overallHitPct >= 75 ? 'excellent' : overallHitPct >= 45 ? 'good' : 'cold';
    const hints = [];
    if (overallHitPct == null) {
        hints.push('尚无带缓存统计的模型响应；发起多轮对话后将自动计算 DeepSeek Prefix Cache 命中率。');
    }
    else {
        if (cacheDrops > 0)
            hints.push(`检测到 ${cacheDrops} 次显著缓存断层（单轮命中率骤降 ≥30%），建议避免在会话中途切换模型或频繁改动工具集。`);
        if (overallHitPct < 45 && calls >= 2)
            hints.push('当前前缀缓存命中偏低：建议优先使用 DeepSeek Messages/OpenAI 官方接口并保持单会话主题连续，长会话优先执行 /prune 清理早期工具输出。');
        if (overallHitPct >= 75)
            hints.push(`前缀缓存状态极佳（${overallHitPct}% 命中），多轮续聊与子代理上下文复用正持续节省输入成本。`);
    }
    return {
        calls,
        overallHitPct,
        latestHitPct,
        cacheDrops,
        totalCacheReadTokens: totalCache,
        totalInputTokens: grandTotal,
        totalSavedUsd: Number(totalSavedUsd.toFixed(6)),
        grade,
        hints,
    };
}

/** 2.43.0：事件轨迹深度性能剖析（按工具聚合耗时/错误率、按执行体分布统计与前缀缓存命中趋势） */
export function analyzeTrajectory(events = [], model) {
    const list = Array.isArray(events) ? events : [];
    const toolMap = new Map();
    const actorMap = new Map();
    const cacheTrend = [];
    let totalToolMs = 0;
    const cache = cacheCounters();

    const getActor = (name) => {
        const key = String(name || 'captain');
        if (!actorMap.has(key))
            actorMap.set(key, { actor: key, events: 0, llmCalls: 0, toolCalls: 0, toolErrors: 0, inputTokens: 0, cacheReadTokens: 0 });
        return actorMap.get(key);
    };

    for (const ev of list) {
        if (!ev || typeof ev !== 'object')
            continue;
        const a = getActor(ev.actor);
        a.events++;
        if (ev.type === 'tool.end') {
            a.toolCalls++;
            const isErr = toolFailed(ev);
            if (isErr)
                a.toolErrors++;
            const toolName = String(ev.data?.toolName || String(ev.summary || '').split(/[\s(→]/)[0] || 'Tool');
            if (!toolMap.has(toolName))
                toolMap.set(toolName, { name: toolName, calls: 0, errors: 0, totalMs: 0, maxMs: 0 });
            const t = toolMap.get(toolName);
            t.calls++;
            if (isErr)
                t.errors++;
            const ms = Number.isFinite(ev.ms) && ev.ms >= 0 ? Math.round(ev.ms) : 0;
            t.totalMs += ms;
            totalToolMs += ms;
            if (ms > t.maxMs)
                t.maxMs = ms;
        }
        else if (ev.type === 'llm.response') {
            a.llmCalls++;
            a.inputTokens += tokens(ev.data?.inputTokens);
            a.cacheReadTokens += tokens(ev.data?.cacheReadTokens);
            trackCache(cache, ev, model, cacheTrend);
        }
    }

    const tools = [...toolMap.values()]
        .map(t => ({
            ...t,
            avgMs: t.calls > 0 ? Math.round(t.totalMs / t.calls) : 0,
            errorPct: t.calls > 0 ? Math.round((t.errors / t.calls) * 100) : 0,
        }))
        .sort((a, b) => b.totalMs - a.totalMs || b.calls - a.calls);

    const actors = [...actorMap.values()]
        .map(a => {
            const denom = a.inputTokens + a.cacheReadTokens;
            return {
                actor: a.actor,
                events: a.events,
                llmCalls: a.llmCalls,
                toolCalls: a.toolCalls,
                toolErrors: a.toolErrors,
                cacheHitPct: denom > 0 ? Math.round((a.cacheReadTokens / denom) * 100) : null,
            };
        })
        .sort((a, b) => b.events - a.events);

    return {
        tools,
        actors,
        cacheTrend: cacheTrend.slice(-24),
        ...(model !== undefined && { cacheDiag: cacheReport(cache) }),
        totalToolMs,
    };
}

// ───────────────────────── 6. 2.44.0：Desktop/CLI 共用斜杠命令智能解析 ─────────────────────────
export { inferTeamPresetForDomain, parseSlashRalphCommand, parseSlashTeamCommand } from '../desktop/renderer/src/slash-team-parse.js';
