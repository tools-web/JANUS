// 2.11.0：跨微压缩 / 跨全量压缩的死路经验去重账本（Dead-End Episodic Buffer，纯零依赖确定性实现）。
// 参考 2026 自主攻防与长程 Agent 双记忆研究（PentestCode / A Matrix with Steps / Manus）：
//   - 记录已失败的命令 / HTTP 探测 / Edit 签名与简要原因（最多保留 40 条 LRU）；
//   - 严格区分 HTTP 鉴权上下文标签（[auth] vs [no-auth]），避免把无凭证 401/403 误判为带凭证死路；
//   - 再次撞上同一死路（attempts >= 2）时仅在尾部 tool_result 附加 1 行提示，零前缀缓存击穿；
//   - 压缩上下文时输出 compact <dead-end-ledger>，并在派生同主题子 Agent 时透传最近死路简报，防止失忆重复试错。
import { isBenignShellProbeExit1 } from './harness.js';

const SKIP_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'Notes', 'Recall', 'ToolSearch', 'AskUserQuestion', 'Task', 'Skill']);
const AUTH_HINT_RE = /(?:-H\s+['"]?(?:authorization|cookie|x-api-key|x-auth-token|x-access-token)\s*:|-u\s+\S+|--user\s+\S+|-b\s+\S+|--cookie\b|[?&](?:token|key|api_key|auth|session)=)/i;
const METHOD_RE = /(?:-X|--request)\s+([A-Z]{3,10})\b/;
const HTTP_FAIL_RE = /(?:HTTP\/[\d.]+\s+(401|403|404|405|429|500|502|503)\b|status[=: ]+(401|403|404|405|429|500|502|503)\b|\b(?:Access Denied|Forbidden|Not Found|Too Many Requests|Method Not Allowed|WAF|blocked by|cloudflare)\b)/i;
const NET_OR_CODE_FAIL_RE = /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|Connection refused|timed out|ModuleNotFoundError|ImportError|SyntaxError|NameError|PermissionError|Permission denied|No such file or directory|command not found|not recognized as an internal or external command|Segmentation fault|old_string not found|modified since read|0 matches)\b/i;

function normalizeCommand(cmd) {
    return String(cmd ?? '')
        .trim()
        .replace(/\s+/g, ' ')
        // 归一易变时间戳与临时后缀，避免仅换了随机 tmp 名就漏掉重复死路
        .replace(/\b1[6-9]\d{8,11}\b/g, '<ts>')
        .replace(/\/tmp\/[a-zA-Z0-9._-]{6,}/g, '/tmp/<tmp>')
        .slice(0, 260);
}

/** 提取稳定的工具失败签名（保留 HTTP 方法与鉴权存在标记，避免跨身份误合并） */
export function buildDeadEndKey(toolName, input = {}) {
    const name = String(toolName ?? '').trim();
    if (!name || SKIP_TOOLS.has(name))
        return null;
    if (typeof input?.command === 'string' && input.command.trim()) {
        const raw = input.command.trim();
        const isHttp = /\b(?:curl|wget|httpx|ffuf|sqlmap|nuclei|python3?)\b.*https?:\/\//i.test(raw);
        const authTag = isHttp ? (AUTH_HINT_RE.test(raw) ? 'auth' : 'no-auth') : '';
        const method = isHttp ? (METHOD_RE.exec(raw)?.[1] || (/\s(?:-d|--data(?:-raw|-urlencode|-binary)?|-F|--form)\b/.test(raw) ? 'POST' : 'GET')) : '';
        const scope = authTag ? `${method}:${authTag}` : '';
        const norm = normalizeCommand(raw);
        return {
            key: `shell|${scope}|${norm}`,
            label: norm.length > 110 ? `${norm.slice(0, 107)}…` : norm,
            scope,
        };
    }
    if (typeof input?.url === 'string' && input.url.trim()) {
        const method = String(input.method || 'GET').toUpperCase();
        const hasAuth = Boolean(input.headers && Object.keys(input.headers).some(k => /^(?:authorization|cookie|x-api-key|x-auth-token)$/i.test(k)));
        const scope = `${method}:${hasAuth ? 'auth' : 'no-auth'}`;
        const url = input.url.trim().replace(/([?&](?:_|t|ts|timestamp|nonce|rnd)=)[^&]+/gi, '$1<ts>').slice(0, 220);
        return {
            key: `${name}|${scope}|${url}`,
            label: `${method} ${url}`,
            scope,
        };
    }
    if (name === 'Edit' || name === 'Write') {
        const fp = String(input?.file_path ?? input?.path ?? '').trim();
        if (!fp)
            return null;
        return {
            key: `${name}||${fp}`,
            label: `${name} ${fp.slice(-80)}`,
            scope: '',
        };
    }
    return null;
}

/** 从工具结果里抽取简洁失败原因；非失败或良性探测返回空串 */
export function classifyDeadEndReason(toolName, input, rawText, isError) {
    const text = String(rawText ?? '');
    if (isError && typeof input?.command === 'string' && isBenignShellProbeExit1(input.command, text))
        return '';
    const codeErr = NET_OR_CODE_FAIL_RE.exec(text);
    const httpErr = HTTP_FAIL_RE.exec(text);
    if (isError) {
        if (codeErr) {
            const line = text.split('\n').find(l => l.includes(codeErr[0]))?.trim() || codeErr[0];
            return line.slice(0, 100);
        }
        if (httpErr)
            return `HTTP ${httpErr[1] || httpErr[2] || httpErr[0]}`.slice(0, 60);
        const firstLine = text.split('\n').map(s => s.trim()).find(Boolean) || 'failed';
        return firstLine.slice(0, 100);
    }
    // 即使 curl -s 未设 -f（退出码 0），明确返回 HTTP 401/403/404/405/429/5xx 或 WAF 拦截也记为该条件下的死路
    const isHttpProbe = toolName === 'WebFetch'
        || (typeof input?.command === 'string' && /^\s*(?:curl|wget)\b/i.test(input.command));
    if (isHttpProbe && httpErr && !/HTTP\/[\d.]+\s+200\b/i.test(text.slice(0, 400))) {
        return `HTTP ${httpErr[1] || httpErr[2] || httpErr[0]}`.slice(0, 60);
    }
    return '';
}

export class DeadEndBuffer {
    entries = new Map();
    maxEntries;
    repeatHits = 0;

    constructor({ maxEntries = 40 } = {}) {
        this.maxEntries = maxEntries;
    }

    /**
     * 记录工具结果：
     * - 若本次执行成功，清除同一 key 的历史死路记录（例如装完依赖或改完代码后恢复正常）；
     * - 若本次失败，累加 attempts 并返回 `{ recorded: true, entry, repeatHint }`（仅 attempts >= 2 给 1 行尾部提示）。
     */
    observe({ toolName, input, text, isError, topic = '', now = Date.now() } = {}) {
        const desc = buildDeadEndKey(toolName, input);
        if (!desc)
            return { recorded: false, entry: null, repeatHint: '' };
        const reason = classifyDeadEndReason(toolName, input, text, Boolean(isError));
        if (!reason) {
            // 同条件成功则移出死路账本
            this.entries.delete(desc.key);
            return { recorded: false, entry: null, repeatHint: '' };
        }
        const prev = this.entries.get(desc.key);
        const entry = {
            key: desc.key,
            tool: String(toolName),
            label: desc.label,
            scope: desc.scope,
            reason,
            topic: String(topic || prev?.topic || '').slice(0, 60),
            attempts: (prev?.attempts ?? 0) + 1,
            firstAt: prev?.firstAt ?? now,
            lastAt: now,
        };
        // LRU：刷新到 Map 尾部
        this.entries.delete(desc.key);
        this.entries.set(desc.key, entry);
        while (this.entries.size > this.maxEntries) {
            const oldest = this.entries.keys().next().value;
            this.entries.delete(oldest);
        }
        let repeatHint = '';
        if (entry.attempts >= 2) {
            this.repeatHits++;
            const scopePart = entry.scope ? ` [${entry.scope}]` : '';
            repeatHint = `[Dead-End ×${entry.attempts}${scopePart}] Already failed earlier (${entry.reason}). Change approach, auth context, or payload instead of repeating verbatim.`;
        }
        return { recorded: true, entry, repeatHint };
    }

    /** 导出可持久化进 compact meta 的精简数组 */
    toMeta(limit = 20) {
        return [...this.entries.values()].slice(-limit).map(e => ({
            key: e.key,
            tool: e.tool,
            label: e.label,
            scope: e.scope,
            reason: e.reason,
            topic: e.topic,
            attempts: e.attempts,
        }));
    }

    /** 合并既有 compact meta（不覆盖更新的本轮记录） */
    restore(items = []) {
        if (!Array.isArray(items))
            return;
        for (const it of items) {
            if (!it?.key || this.entries.has(it.key))
                continue;
            this.entries.set(String(it.key), {
                key: String(it.key),
                tool: String(it.tool || 'Bash'),
                label: String(it.label || it.key).slice(0, 110),
                scope: String(it.scope || ''),
                reason: String(it.reason || 'failed').slice(0, 100),
                topic: String(it.topic || ''),
                attempts: Math.max(1, Number(it.attempts) || 1),
                firstAt: 0,
                lastAt: 0,
            });
        }
        while (this.entries.size > this.maxEntries) {
            const oldest = this.entries.keys().next().value;
            this.entries.delete(oldest);
        }
    }

    /** 生成跨压缩摘要段（保留鉴权标签，不误阻断换身份重试） */
    formatForCompaction(maxEntries = 12) {
        return formatDeadEndLines([...this.entries.values()].slice(-maxEntries));
    }

    /** 派生子 Agent 时的轻量已知死路简报（为空时返回空串，零开销） */
    formatSubagentBrief({ topic = '', maxEntries = 6 } = {}) {
        const all = [...this.entries.values()];
        if (!all.length)
            return '';
        const t = String(topic || '').trim().toLowerCase();
        const picked = t ? all.filter(e => !e.topic || e.topic.toLowerCase() === t) : all;
        const body = formatDeadEndLines(picked.slice(-maxEntries));
        if (!body)
            return '';
        return `[Known failed attempts already tried earlier — do NOT repeat verbatim under the same auth/scope condition; try a different vector or credential:\n${body}\n]`;
    }

    summary() {
        const items = [...this.entries.values()];
        return {
            count: items.length,
            repeatHits: this.repeatHits,
            recent: items.slice(-5).map(e => ({
                label: e.label,
                scope: e.scope,
                reason: e.reason,
                attempts: e.attempts,
            })),
        };
    }
}

export function formatDeadEndLines(items = []) {
    if (!Array.isArray(items) || !items.length)
        return '';
    return items.map(e => {
        const scope = e.scope ? ` [${e.scope}]` : '';
        const times = (e.attempts ?? 1) > 1 ? ` ×${e.attempts}` : '';
        return `- \`${e.label}\`${scope}${times} → ${e.reason}`;
    }).join('\n');
}
