// 2.52.0：动态语义工具路由与工具面过载诊断引擎（Tool Intent Router & Overload Guard）
// 零依赖确定性实现：对内置工具与 MCP 工具做能力分组、意图相关性打分与 Schema Token 占比体检，
// 帮助长程会话在加载几十个 MCP 工具时精准识别“工具过载（Tool Overload）”风险并给出瘦身建议。

export const CORE_ESSENTIAL_TOOLS = Object.freeze([
    'Read', 'Edit', 'Write', 'Bash', 'PowerShell', 'Grep', 'Glob', 'RepoMap', 'TodoWrite', 'AskUserQuestion',
]);

const GROUP_RULES = [
    { group: 'core_fs', names: new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'LS', 'Glob', 'Grep', 'LocalRead', 'LocalEdit', 'LocalWrite']) },
    { group: 'code_intel', names: new Set(['RepoMap', 'ToolSearch', 'Skill', 'Recall', 'Notes']) },
    { group: 'shell_exec', names: new Set(['Bash', 'PowerShell', 'WaitBackground', 'GoalCheck', 'RalphCheck']) },
    { group: 'team_orch', names: new Set(['Task', 'AgentTeam', 'TodoWrite', 'AskUserQuestion']) },
    { group: 'web_net', names: new Set(['WebSearch', 'WebFetch', 'Browser', 'Computer']) },
    { group: 'domain_sec', names: new Set(['Case', 'Pcap', 'Memory', 'Disk', 'ForensicsIndex', 'MobileForensics', 'Evidence', 'BinaryTriage', 'CyberDecode', 'CryptoSolve', 'StegoMedia', 'WebFingerprint', 'FastScan', 'Competition', 'AwdpPatch', 'CrsLedger', 'AdGraph', 'Trace', 'SentinelVulnReport', 'SentinelTrafficQuery', 'SentinelReplay', 'SentinelBizModel', 'OcrRead', 'WslAnalyzeFile', 'WslDiscoverTools', 'WslEnvironment', 'WslPath', 'MutekiBridge', 'PortableCheck']) },
];

const INTENT_SIGNALS = [
    { group: 'team_orch', re: /\b(?:team|multi-agent|parallel|dag|swarm|ralph|subagent)\b|多智能体|协作团队|并行|拆解任务|循环纠错/i },
    { group: 'web_net', re: /\b(?:http|https|url|web|search|browser|dom|click|scrape|docs?)\b|上网|联网|网页|搜索|文档|浏览器/i },
    { group: 'domain_sec', re: /\b(?:ctf|flag|pcap|elf|apk|dex|jar|forensic|memory|disk|stego|crypto|rsa|aes|pwn|vuln|audit|yara|sigma|ioc)\b|取证|检材|流量|逆向|密码|隐写|靶机|攻防|应急|漏洞/i },
    { group: 'code_intel', re: /\b(?:architecture|refactor|map|outline|symbol|call graph|overview|structure)\b|架构|重构|代码地图|目录结构|调用链/i },
];

// Shared within a single selection pass. A rewind or in-place history edit is
// visible on the next pass without revision heuristics or a retained transcript.
export function usedToolNames(messages = []) {
    const names = new Set();
    for (const m of messages) {
        if (m?.role !== 'assistant' || !Array.isArray(m.content)) continue;
        for (const b of m.content)
            if (b?.type === 'tool_use' && typeof b.name === 'string' && b.name) names.add(b.name);
    }
    return names;
}

export function classifyToolGroup(toolName) {
    const name = String(toolName ?? '').trim();
    if (name.startsWith('mcp__'))
        return 'mcp_ext';
    for (const r of GROUP_RULES) {
        if (r.names.has(name))
            return r.group;
    }
    return 'other';
}

function estimateToolSchemaChars(tool, cache) {
    const nameLen = String(tool?.name ?? '').length;
    const descLen = String(tool?.description ?? '').length;
    let schemaLen = 0;
    try {
        const schema = tool?.schema;
        if (schema) {
            schemaLen = cache?.get(schema) ?? JSON.stringify(schema).length;
            if (typeof schema === 'object') cache?.set(schema, schemaLen);
        }
    }
    catch { schemaLen = 200; }
    return nameLen + descLen + schemaLen + 32;
}

function tokenize(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9_\u4e00-\u9fff]+/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 2);
}

/**
 * 基于用户意图与近期使用工具对全部可用工具做确定性相关性排序，输出推荐子集与休眠工具清单。
 * 永远保留 CORE_ESSENTIAL_TOOLS，防止误剪基础读写/终端能力。
 */
export function routeToolsForIntent(query = '', tools = [], { recentTools = [], maxRecommended = 18 } = {}) {
    const list = Array.isArray(tools) ? tools : [];
    if (!list.length)
        return { recommended: [], dormant: [], activeGroups: [], matchedKeywords: [] };

    const q = String(query ?? '');
    const qTokens = new Set(tokenize(q));
    const recentSet = new Set(recentTools ?? []);
    const activeGroups = new Set(['core_fs', 'shell_exec']);
    for (const sig of INTENT_SIGNALS) {
        if (sig.re.test(q))
            activeGroups.add(sig.group);
    }
    for (const rn of recentSet) {
        activeGroups.add(classifyToolGroup(rn));
    }

    const essentialSet = new Set(CORE_ESSENTIAL_TOOLS);
    const scored = list.map(t => {
        const name = String(t?.name ?? '');
        const group = classifyToolGroup(name);
        let score = 0;
        const reasons = [];
        if (essentialSet.has(name)) {
            score += 100;
            reasons.push('essential');
        }
        if (recentSet.has(name)) {
            score += 35;
            reasons.push('recent');
        }
        if (activeGroups.has(group)) {
            score += 20;
            reasons.push(`group:${group}`);
        }
        const hayTokens = tokenize(`${name.replace(/__/g, ' ')} ${String(t?.description ?? '').slice(0, 260)}`);
        let kwHits = 0;
        for (const tok of hayTokens) {
            if (qTokens.has(tok))
                kwHits++;
        }
        if (kwHits > 0) {
            score += Math.min(30, kwHits * 8);
            reasons.push(`kw:${kwHits}`);
        }
        return { name, group, score, reasons, estTokens: Math.round(estimateToolSchemaChars(t) / 3.5) };
    });

    scored.sort((a, b) => (b.score - a.score) || a.name.localeCompare(b.name));
    const cap = Math.max(CORE_ESSENTIAL_TOOLS.length, Number(maxRecommended) || 18);
    const recommended = scored.slice(0, cap);
    const dormant = scored.slice(cap);
    return {
        recommended,
        dormant,
        activeGroups: [...activeGroups],
        savedTokensIfNarrowed: dormant.reduce((s, x) => s + x.estTokens, 0),
    };
}

/** 诊断当前会话挂载的工具面体积、MCP 占比与过载风险（零 LLM 消耗） */
export function analyzeToolSurface(tools = [], { contextWindow = 128_000, usedTools = [], schemaSizes } = {}) {
    const list = Array.isArray(tools) ? tools : [];
    const usedSet = usedTools instanceof Set ? usedTools : new Set(usedTools ?? []);
    const byGroup = {};
    let totalChars = 0;
    let mcpCount = 0;
    let unusedMcpCount = 0;

    for (const t of list) {
        const name = String(t?.name ?? '');
        const group = classifyToolGroup(name);
        byGroup[group] = (byGroup[group] || 0) + 1;
        totalChars += estimateToolSchemaChars(t, schemaSizes);
        if (group === 'mcp_ext') {
            mcpCount++;
            if (!usedSet.has(name))
                unusedMcpCount++;
        }
    }
    const estSchemaTokens = Math.round(totalChars / 3.5);
    const win = Math.max(4096, Number(contextWindow) || 128_000);
    const schemaPct = Number(((estSchemaTokens / win) * 100).toFixed(1));
    const status = (schemaPct >= 14 || unusedMcpCount >= 25)
        ? 'overloaded'
        : (schemaPct >= 8 || unusedMcpCount >= 12)
            ? 'elevated'
            : 'healthy';
    return {
        totalTools: list.length,
        mcpCount,
        unusedMcpCount,
        estSchemaTokens,
        schemaPct,
        status,
        byGroup,
    };
}
