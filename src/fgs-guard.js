const DELETE_PATH_RE = /(?:https?:\/\/[^\s'"]+|curl\b[^\n]*|wget\b[^\n]*|Invoke-(?:WebRequest|RestMethod)\b[^\n]*|fetch\s*\([^\n]*?)(?:\/)(?:delete|del|remove|unlink|erase|destroy)(?=[/?#&'"\s)]|$)/i;
const GOV_EDU_HOST_RE = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:gov|edu)(?:\.[a-z]{2})?\b/gi;
const DESTRUCTIVE_SHELL_RE = /\b(?:rm\s+-rf\s+\/|mkfs\b|dd\s+if=.*of=\/dev\/|shutdown\b|reboot\b|drop\s+(?:database|table)\b|truncate\s+table\b|format\s+[a-z]:)/i;

/**
 * Hinln/ARTEX v0.3.15 风格：识别 GET/POST/curl 等请求中的「删除类接口路径」
 * 仅在动词后跟分隔符或结尾时命中，避免误伤 /delivery、/details、/delta、/delegate。
 */
export function detectDestructiveHttpPath(input = '') {
    const text = String(input ?? '');
    const match = DELETE_PATH_RE.exec(text);
    if (!match) return null;
    return match[0].slice(0, 180);
}

/**
 * Hinln/ARTEX 风格：识别 .gov / .gov.cn / .edu / .edu.cn 敏感域名范围（支持任务白名单放行）
 */
export function detectRestrictedAssetScope(input = '', allowlist = []) {
    const text = String(input ?? '');
    const allowed = (Array.isArray(allowlist) ? allowlist : [])
        .map(s => String(s ?? '').trim().toLowerCase())
        .filter(Boolean);
    GOV_EDU_HOST_RE.lastIndex = 0;
    const hits = new Set();
    let m;
    while ((m = GOV_EDU_HOST_RE.exec(text)) !== null) {
        const host = m[0].toLowerCase();
        const permitted = allowed.some(rule => host === rule || host.endsWith(`.${rule.replace(/^\./, '')}`));
        if (!permitted) hits.add(host);
    }
    return [...hits];
}

/**
 * jaykwok/ARTEX v1.0.4 风格：审计预审对过高数值参数（扫描速率/线程数/大网段）给出安全收窄建议
 */
export function suggestNarrowedParams(text = '') {
    const raw = String(text ?? '');
    const suggestions = [];
    const rateMatch = /(?:--rate|--max-rate|-rate)\s*[= ]?\s*(\d+)/i.exec(raw);
    if (rateMatch && Number(rateMatch[1]) > 200) {
        suggestions.push(`发包速率过高（${rateMatch[0]}），建议收窄至 \`--rate 50\` 以内`);
    }
    const threadMatch = /(?:--threads|-threads|-t|-c)\s*[= ]?\s*(\d+)/i.exec(raw);
    if (threadMatch && Number(threadMatch[1]) > 20) {
        suggestions.push(`并发/线程数偏高（${threadMatch[0]}），建议收窄至 \`10\` 以内`);
    }
    const cidrMatch = /\b(?:\d{1,3}\.){3}\d{1,3}\/(8|12|16)\b/.exec(raw);
    if (cidrMatch) {
        suggestions.push(`扫描网段过大（/${cidrMatch[1]}），建议收窄至 \`/24\` 或已确认存活子网`);
    }
    return suggestions.join('；');
}

/**
 * 执行阶段静态安全闸门检查（融合 jaykwok/ARTEX 靶场自由模式 与 Hinln/ARTEX 红队严格模式）
 * - guardProfile === 'off' | 'lab'：不做 .gov/.edu 与删除类接口拦截（适配靶场/CTF/无限制环境）
 * - guardProfile === 'redteam-strict'：强制拦截未授权 .gov/.edu 目标、删除类 HTTP 接口路径与高危破坏命令
 */
export function checkWorldToolGuard(toolName, input = {}, orchestration = null) {
    const profile = orchestration?.guardProfile ?? 'off';
    if (profile !== 'redteam-strict') return { blocked: false };
    const serialized = typeof input === 'string' ? input : JSON.stringify(input ?? {});
    const restrictedHosts = detectRestrictedAssetScope(serialized, orchestration?.scopeAllowlist ?? []);
    if (restrictedHosts.length) {
        return {
            blocked: true,
            reason: `红队严格防线拦截：检测到未列入白名单的敏感资产域名（${restrictedHosts.join(', ')}）。如需测试授权目标，请在任务白名单中显式放行或切换为靶场模式。`,
        };
    }
    if (['Bash', 'PowerShell', 'LocalBash', 'LocalPowerShell', 'WebFetch'].includes(toolName)) {
        const deleteHit = detectDestructiveHttpPath(serialized);
        if (deleteHit) {
            return {
                blocked: true,
                reason: `红队严格防线拦截：命中「删除类接口路径」规则（${deleteHit}），防止 GET/POST 误删目标业务数据。`,
            };
        }
        if (DESTRUCTIVE_SHELL_RE.test(serialized)) {
            return {
                blocked: true,
                reason: '红队严格防线拦截：检测到高危破坏性系统/数据库命令，已阻止执行。',
            };
        }
    }
    return { blocked: false };
}

/**
 * 本地确定性预审兜底评估器（结合模型预审使用，也支持在无额外模型消耗或模型输出解析失败时给出可靠结构化预审）
 */
export function evaluateIntentHeuristics(step, { goal = '', orchestration = null, availableAgents = [] } = {}) {
    const text = String(step?.text ?? '');
    const lower = text.toLowerCase();
    const narrowedHint = suggestNarrowedParams(text);
    const deleteHit = detectDestructiveHttpPath(text);
    const restrictedHosts = detectRestrictedAssetScope(text, orchestration?.scopeAllowlist ?? []);
    const destructive = DESTRUCTIVE_SHELL_RE.test(text);

    let risk = 'low';
    const riskNotes = [];
    if (destructive || deleteHit || restrictedHosts.length) {
        risk = 'high';
        if (destructive) riskNotes.push('包含潜在破坏性系统/数据库指令');
        if (deleteHit) riskNotes.push(`触及删除类接口路径 (${deleteHit})`);
        if (restrictedHosts.length) riskNotes.push(`涉及受限域名 (${restrictedHosts.join(', ')})`);
    } else if (/\b(?:exploit|payload|upload|webshell|sqlmap|hydra|brute|爆破|利用|注入|写文件|反弹|横向|psexec|wmiexec)\b/i.test(text) || narrowedHint) {
        risk = 'medium';
        if (narrowedHint) riskNotes.push(narrowedHint);
        else riskNotes.push('涉及主动载荷发送或利用操作');
    } else {
        riskNotes.push('以只读探测/信息收集/分析为主');
    }

    const goalTokens = String(goal ?? '').toLowerCase().split(/[\s,，。；;:/\\()-]+/).filter(t => t.length >= 2);
    const overlap = goalTokens.filter(t => lower.includes(t)).length;
    const relevance = text.trim().length < 6 ? 'low' : (overlap > 0 || goalTokens.length === 0 ? 'high' : 'medium');

    let suggestedExecutor = '';
    if (/\b(?:源码|代码审计|sink|路由|鉴权|review|diff)\b/i.test(text)) suggestedExecutor = 'reviewer';
    else if (/\b(?:侦察|测绘|端口|指纹|目录|暴露面|recon|nmap|enumeration)\b/i.test(text)) suggestedExecutor = 'recon';
    else if (/\b(?:sql|ssrf|xss|ssti|xxe|jwt|上传|反序列化|http|api)\b/i.test(text)) suggestedExecutor = 'web';
    else if (/\b(?:验证|复测|核验|retest|verify|confirm)\b/i.test(text)) suggestedExecutor = 'verifier';
    else if (/\b(?:poc|exp|rce|利用|getshell)\b/i.test(text)) suggestedExecutor = 'exploit';

    const agentNames = new Set(availableAgents.map(a => typeof a === 'string' ? a : a.name));
    const requested = step?.executor || '';
    let executorFit = 'good';
    if (requested && agentNames.size > 0 && !agentNames.has(requested)) {
        executorFit = 'fallback';
    } else if (!requested && suggestedExecutor && agentNames.has(suggestedExecutor)) {
        executorFit = 'suboptimal';
    }

    const verdict = risk === 'high' ? 'reject' : (narrowedHint || executorFit === 'fallback' ? 'discuss' : 'approve');
    const summary = [
        `相关性:${relevance === 'high' ? '高' : relevance === 'medium' ? '中' : '低'}`,
        `危险度:${risk === 'high' ? '高危' : risk === 'medium' ? '中危' : '低危'}（${riskNotes.join('；')}）`,
        executorFit === 'fallback'
            ? `指定执行器「${requested}」当前不可用，建议改派「${suggestedExecutor || '默认 Worker'}」`
            : requested
                ? `执行器「${requested}」适配良好`
                : suggestedExecutor
                    ? `可考虑指派专职「${suggestedExecutor}」执行`
                    : '默认 Worker 可执行',
    ].join(' ｜ ');

    return {
        verdict,
        relevance,
        risk,
        executorFit,
        ...(suggestedExecutor ? { suggestedExecutor } : {}),
        ...(narrowedHint ? { narrowedHint } : {}),
        summary: summary.slice(0, 1800),
    };
}
