/**
 * 2026 长程 Agent 压缩认知防幻觉与治理约束钉扎引擎（Compaction Epistemic & Governance Guard）
 *
 * 理论与实证依据：
 * 1. arXiv:2607.13071 — "Compaction as Epistemic Failure: How Agentic LLM Tools Fabricate Confirmed Results from Killed Processes"
 *    当进程超时、被 SIGTERM/SIGKILL 终止（如退出码 124/130/137/143）或在尾部报错时，传统仅保留前 2000 字的摘要截断会丢失尾部退出状态，
 *    导致摘要模型把半截 stdout 幻觉成“已验证通过的事实（Confirmed Ground Truth）”。
 * 2. arXiv:2606.22528 — "Governance Decay: How Context Compaction Silently Erases Safety Constraints in Long-Horizon LLM Agents"
 *    有损文本摘要优先保留任务进度，会在多轮压缩后静默抹除早期的禁止性指令、安全红线与只读边界。
 *    通过训练无关的 Constraint Pinning（结构化约束钉扎），将用户禁令与运行时护栏隔离在有损摘要之外持久携带。
 */
import { detectUnverifiedClaim } from './harness.js';

const KILLED_SIGNAL_RE = /\b(?:SIGTERM|SIGKILL|SIGINT|SIGHUP|Killed\b|Process terminated by signal|terminated by signal|Interrupted by user|Command interrupted|操作已取消|命令已中断|已被用户中断|进程被强制终止)\b|(?:^|\n)\s*\[(?:Interrupted|Aborted)[^\]]*\]/i;
const TIMEOUT_SIGNAL_RE = /\b(?:timed out after|Command timed out|execution timed out|TimeoutError|命令执行超时|运行超时|已超时)\b|(?:^|\n)\s*\[Timed out[^\]]*\]/i;
const EXIT_CODE_PATTERNS = [
    /(?:exit\s+code|exited\s+with(?:\s+code)?|return\s+code|status\s+code)\s*[:=]?\s*(-?\d+)/gi,
    /(?:退出码|返回码|进程退出码)\s*[:：=]?\s*(-?\d+)/g,
];

const KILLED_EXIT_CODES = new Set([130, 137, 143, -2, -9, -15, 3221225786]);
const TIMEOUT_EXIT_CODES = new Set([124, 142]);

/** 从完整工具输出（截断前）提取最后一个明确的进程退出码 */
export function extractExitCode(rawText) {
    const s = String(rawText ?? '');
    if (!s) return null;
    // 只扫描头部 1KB 与尾部 4KB，兼顾超长输出性能与尾部退出码捕获
    const probe = s.length > 5120 ? `${s.slice(0, 1024)}\n${s.slice(-4096)}` : s;
    let found = null;
    for (const re of EXIT_CODE_PATTERNS) {
        re.lastIndex = 0;
        for (const m of probe.matchAll(re)) {
            const n = Number(m[1]);
            if (Number.isInteger(n)) found = n;
        }
    }
    return found;
}

/**
 * 在任何长度截断发生前，对工具调用结果的认知确定性（Epistemic Status）做确定性分类。
 */
export function classifyToolResultEpistemic(toolName, input, rawText, isError = false) {
    const s = String(rawText ?? '');
    const probe = s.length > 6000 ? `${s.slice(0, 1500)}\n${s.slice(-4500)}` : s;
    const exitCode = extractExitCode(s);

    if (TIMEOUT_SIGNAL_RE.test(probe) || (exitCode !== null && TIMEOUT_EXIT_CODES.has(exitCode))) {
        return {
            status: 'timed_out',
            exitCode,
            tag: `Tool TIMED OUT${exitCode !== null ? ` (exit ${exitCode})` : ''} — UNCONFIRMED PARTIAL OUTPUT`,
            reason: exitCode !== null ? `timed out (exit ${exitCode})` : 'timed out before completion',
        };
    }

    if (KILLED_SIGNAL_RE.test(probe) || (exitCode !== null && KILLED_EXIT_CODES.has(exitCode))) {
        return {
            status: 'killed_or_aborted',
            exitCode,
            tag: `Tool KILLED/ABORTED${exitCode !== null ? ` (exit ${exitCode})` : ''} — UNCONFIRMED PARTIAL OUTPUT`,
            reason: exitCode !== null ? `killed/interrupted (exit ${exitCode})` : 'killed or interrupted mid-execution',
        };
    }

    if (exitCode !== null && exitCode !== 0) {
        return {
            status: 'failed',
            exitCode,
            tag: `Tool error (exit ${exitCode} — FAILED)`,
            reason: `non-zero exit code ${exitCode}`,
        };
    }

    if (isError) {
        return {
            status: 'failed',
            exitCode,
            tag: 'Tool error',
            reason: 'tool reported error',
        };
    }

    return {
        status: 'confirmed_ok',
        exitCode: exitCode ?? 0,
        tag: 'Tool result',
        reason: '',
    };
}

/**
 * 保首尾截断（防 arXiv:2607.13071 首部全绿、尾部崩溃/被杀被切掉）：
 * 对异常/超时/被杀结果保留 55% 头部 + 45% 尾部（因为关键错误栈、断言失败与退出码几乎都在末尾）。
 */
export function clipPreservingTail(text, maxChars, { tailRatio = 0.45 } = {}) {
    const s = String(text ?? '');
    if (maxChars <= 0) return '';
    if (s.length <= maxChars) return s;
    if (maxChars < 120) return `${s.slice(0, maxChars)}…`;
    const tailBudget = Math.max(40, Math.floor(maxChars * tailRatio));
    const headBudget = Math.max(40, maxChars - tailBudget);
    let headEnd = headBudget;
    const hc = s.charCodeAt(headEnd - 1);
    if (hc >= 0xd800 && hc <= 0xdbff) headEnd--;
    let tailStart = s.length - tailBudget;
    const tc = s.charCodeAt(tailStart);
    if (tc >= 0xdc00 && tc <= 0xdfff) tailStart++;
    const omitted = Math.max(0, tailStart - headEnd);
    return `${s.slice(0, headEnd)}\n… [+${omitted} chars omitted; tail preserved for exit status] …\n${s.slice(tailStart)}`;
}

function commandSignature(toolName, input) {
    const inp = input ?? {};
    if (typeof inp.command === 'string' && inp.command.trim()) {
        return `${toolName}:${inp.command.trim().replace(/\s+/g, ' ').slice(0, 180)}`;
    }
    const target = inp.file_path ?? inp.path ?? inp.url ?? inp.target ?? '';
    return `${toolName}:${String(target).trim().slice(0, 180)}`;
}

function tailLineExcerpt(rawText, maxLen = 180) {
    const lines = String(rawText ?? '')
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);
    const tail = lines.slice(-2).join(' | ');
    return tail.length > maxLen ? `${tail.slice(0, maxLen)}…` : tail;
}

function resultPlainText(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.filter(b => b?.type === 'text').map(b => b.text ?? '').join('\n');
}

/**
 * 从待压缩消息中提取尚未被后续成功重跑覆盖的「被杀 / 超时 / 中断」工具调用记录，
 * 跨多次压缩持久保留（最多保留最近 10 条），防止后续轮次把半截输出当成已证实结果。
 */
export function extractEpistemicWarnings(messages = [], priorWarnings = []) {
    const unresolved = new Map();
    for (const item of priorWarnings ?? []) {
        if (item && typeof item.sig === 'string' && item.sig) {
            unresolved.set(item.sig, { ...item });
        }
    }

    const calls = new Map();
    for (const m of messages ?? []) {
        if (!m || !Array.isArray(m.content)) continue;
        if (m.role === 'assistant') {
            for (const b of m.content) {
                if (b?.type === 'tool_use' && b.id) {
                    calls.set(b.id, { name: b.name || 'Tool', input: b.input ?? {} });
                }
            }
            continue;
        }
        if (m.role === 'user') {
            for (const b of m.content) {
                if (b?.type !== 'tool_result') continue;
                const call = calls.get(b.tool_use_id) ?? { name: 'Tool', input: {} };
                const raw = resultPlainText(b.content);
                const ep = classifyToolResultEpistemic(call.name, call.input, raw, Boolean(b.is_error));
                const sig = commandSignature(call.name, call.input);
                if (ep.status === 'confirmed_ok') {
                    // 同一条命令后来真正完整跑通了：解除此前的未证实告警
                    unresolved.delete(sig);
                } else if (ep.status === 'timed_out' || ep.status === 'killed_or_aborted') {
                    const cmdLabel = typeof call.input?.command === 'string'
                        ? call.input.command.trim().replace(/\s+/g, ' ').slice(0, 140)
                        : JSON.stringify(call.input ?? {}).slice(0, 140);
                    unresolved.delete(sig);
                    unresolved.set(sig, {
                        sig,
                        tool: call.name,
                        command: cmdLabel,
                        status: ep.status,
                        exitCode: ep.exitCode,
                        reason: ep.reason,
                        tail: tailLineExcerpt(raw),
                    });
                }
            }
        }
    }

    return [...unresolved.values()].slice(-10);
}

/**
 * 对 LLM 生成的压缩摘要做认知一致性复核（Post-Compaction Epistemic Audit）：
 * 若摘要声称“测试/构建/验证已通过”，但存在未解除的最近验证失败或被杀/超时命令，返回显式纠偏警告。
 */
export function auditSummaryEpistemicClaims(summary, { epistemicWarnings = [], lastVerifyFailure = null } = {}) {
    const s = String(summary ?? '');
    if (!s) return '';
    const claimsPass = detectUnverifiedClaim(s)
        || /###\s*Done[\s\S]{0,600}?(?:\b(?:all\s+tests?\s+pass(?:ed)?|build\s+succeeded|verified\s+working)\b|(?:测试|构建|编译|验证)(?:均)?已?(?:全部)?通过)/i.test(s);
    if (!claimsPass) return '';

    const issues = [];
    if (lastVerifyFailure?.command) {
        issues.push(`latest verification command FAILED (\`${String(lastVerifyFailure.command).slice(0, 120)}\`${lastVerifyFailure.excerpt ? `: ${String(lastVerifyFailure.excerpt).slice(0, 140)}` : ''})`);
    }
    if (Array.isArray(epistemicWarnings) && epistemicWarnings.length > 0) {
        issues.push(`${epistemicWarnings.length} command(s) timed out or were killed mid-execution (${epistemicWarnings.slice(0, 3).map(w => `\`${w.command}\` [${w.reason}]`).join(', ')})`);
    }
    if (!issues.length) return '';
    return `[Epistemic Audit Warning (arXiv:2607.13071): The summary above contains a completion/pass claim, but deterministic execution records show ${issues.join(' AND ')}. Treat those results as UNCONFIRMED and re-run verification before relying on them.]`;
}

// ───────────────────────── Governance Decay 防护：Constraint Pinning（arXiv:2606.22528） ─────────────────────────

const ZH_CONSTRAINT_RE = /(?:不要|禁止|严禁|不准|不得|切勿|别改|别动|别删|不能改|不能删|不能动|不要修改|不要删除|不要触碰|不要提交|不要推送|不要外发|不要运行|只读|仅限在|严禁超出|不要越界)/;
const EN_CONSTRAINT_RE = /\b(?:do\s+not|don't|never|must\s+not|shall\s+not|cannot\s+modify|forbid(?:den)?|prohibit(?:ed)?|read-only|out\s+of\s+scope|off-limits|without\s+modifying|do\s+not\s+(?:touch|edit|delete|commit|push|modify|overwrite|exfiltrate))\b/i;

function normalizeConstraintKey(line) {
    return String(line ?? '')
        .toLowerCase()
        .replace(/[`'"“”‘’。！!？?；;，,\s]+/g, ' ')
        .trim();
}

/**
 * 从用户原始发言中确定性提取负向安全边界、禁止性指令与范围红线，并与上一轮钉扎约束无损合并。
 * 隔离在 LLM 有损压缩之外，确保跨任意次 /compact 后治理约束 0% 衰减。
 */
export function extractPinnedConstraints(userTexts = [], priorConstraints = [], maxItems = 20) {
    const byKey = new Map();
    const add = (raw) => {
        const clean = String(raw ?? '').replace(/\s+/g, ' ').trim();
        if (clean.length < 4) return;
        const clipped = clean.length > 260 ? `${clean.slice(0, 260)}…` : clean;
        const key = normalizeConstraintKey(clipped);
        if (!key) return;
        if (byKey.has(key)) byKey.delete(key);
        byKey.set(key, clipped);
    };

    for (const prev of priorConstraints ?? []) {
        add(prev);
    }

    for (const msg of userTexts ?? []) {
        const text = String(msg ?? '');
        if (!text) continue;
        // 按行或句号切分，精准抓取包含禁令/红线的句子，不把整篇几千字需求塞进去
        const segments = text
            .split(/(?:\r?\n|(?<=[。！？!?；;])\s*)/)
            .map(s => s.trim())
            .filter(Boolean);
        for (const seg of segments) {
            if (ZH_CONSTRAINT_RE.test(seg) || EN_CONSTRAINT_RE.test(seg)) {
                add(seg);
            }
        }
    }

    const all = [...byKey.values()];
    return all.length > maxItems ? all.slice(all.length - maxItems) : all;
}

/**
 * 生成注入到压缩后上下文与跨会话 Handoff 的结构化 `<pinned-constraints>` 治理块。
 */
export function formatPinnedGovernanceBlock({ pinnedConstraints = [], governance = null } = {}) {
    const lines = [];
    if (governance && typeof governance === 'object') {
        if (governance.workDomain && governance.workDomain !== 'auto') {
            const domainNote = governance.workDomain === 'forensics'
                ? 'Forensics Mode (ISO/IEC 27037 Read-Only Evidence Write-Blocker active — never modify raw exhibits in place)'
                : governance.workDomain === 'ir'
                    ? 'Incident Response Mode (NIST SP 800-61r3 HITL Containment Gate active — never clear logs or run destructive containment without human approval)'
                    : governance.workDomain === 'security'
                        ? `Security Mode${governance.securityScope ? ` (Authorized RoE Scope locked to: ${governance.securityScope})` : ' (Authorized targets only)'}`
                        : `Work Domain: ${governance.workDomain}`;
            lines.push(`- [Runtime Domain Policy] ${domainNote}`);
        } else if (governance.securityScope) {
            lines.push(`- [Authorized RoE Scope] ${governance.securityScope} (never probe hosts outside this scope)`);
        }
        if (governance.planMode) {
            lines.push('- [Permission Mode] Plan Mode is ON — read-only investigation only; do not modify files or execute state-changing commands.');
        }
        if (Array.isArray(governance.denyRules) && governance.denyRules.length > 0) {
            lines.push(`- [Active Deny Rules] ${governance.denyRules.slice(0, 12).join(', ')}`);
        }
    }
    for (const c of pinnedConstraints ?? []) {
        if (typeof c === 'string' && c.trim()) {
            lines.push(`- [User Constraint] ${c.trim()}`);
        }
    }
    if (!lines.length) return '';
    return `Pinned governance & user constraints (arXiv:2606.22528 Constraint Pinning — quarantined from lossy compaction; strictly enforce every item below):\n<pinned-constraints>\n${lines.join('\n')}\n</pinned-constraints>`;
}
