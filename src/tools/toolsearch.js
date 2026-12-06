export const TOOL_SEARCH = 'ToolSearch';
/** 自动模式下，云端模型 MCP 工具定义估算超过这么多 token（或窗口的 5%）才改成按需加载 */
export const DEFER_TOKENS = 10_000;
/** 本地小窗口模型（Ollama/LM Studio/Strata）更早触发按需加载，避免 MCP schema 挤爆上下文 */
export const LOCAL_DEFER_TOKENS = 2_000;
/** 工具定义大约占多少 token（按字符粗估） */
export function toolTokens(tools) {
    return Math.round(JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema }))).length / 3.6);
}
/** 说明的第一句，最多 n 个字 */
function brief(desc, n = 90) {
    const one = desc.replace(/\s+/g, ' ').trim().split(/(?<=[.。!！?？])\s/)[0] ?? '';
    return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}
export function toolSearchDescription(names, { briefChars = 90 } = {}) {
    return `Load the full definitions of tools that are available but not loaded yet (MCP tools, and specialist forensics / CTF tools such as Pcap, Memory, Disk, Case), so you can call them.
The tools below exist, but only their names are shown here to save context. Before using one for the first time, call ToolSearch to load it (for example query "select:Pcap"); after that it can be called directly like any other tool.
- Exact names: query "select:mcp__github__create_issue,mcp__github__list_issues"
- Regex pattern: query "regex:image_(info|grep)" (matches tool names and descriptions)
- Keywords (BM25-ranked): query "github issue" (matches names and descriptions; best matches first)

Available tools:
${names.map(t => `- ${t.name}${t.description ? `: ${brief(t.description, briefChars)}` : ''}`).join('\n')}`;
}
export const TOOL_SEARCH_SCHEMA = {
    type: 'object',
    properties: {
        query: { type: 'string', description: 'Keywords to search (BM25-ranked), "regex:<pattern>" for regex match, or "select:<name>[,<name>...]" to load specific tools by name' },
        max_results: { type: 'integer', description: 'Maximum number of tools to load (default 5, max 20)' },
    },
    required: ['query'],
};
function tokenizeIdentifier(s) {
    return String(s ?? '')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9\u4e00-\u9fff]+/)
        .filter(Boolean);
}
const GENERIC_VERBS = new Set(['get', 'list', 'run', 'read', 'write', 'show', 'find', 'search', 'fetch', 'check', 'create', 'delete', 'remove', 'update', 'set', 'add', 'use', 'call', 'open', 'load', 'query', 'do', 'make', 'the', 'a', 'an', 'for', 'to', 'of', 'in', 'on', 'with']);
/** 按查询找工具：select: 精确取名字，regex: 正则匹配，否则按 IDF 加权（BM25 风格）打分 */
export function searchTools(tools, query, max = 5) {
    const q = String(query ?? '').trim();
    const limit = Math.min(20, Math.max(1, Math.round(max) || 5));
    const sel = q.match(/^select:\s*(.+)$/i);
    if (sel) {
        const want = sel[1].split(',').map(s => s.trim()).filter(Boolean);
        const out = [];
        for (const w of want) {
            const t = tools.find(x => x.name === w) ?? tools.find(x => x.name.endsWith(`__${w}`)) ?? tools.find(x => x.name.toLowerCase() === w.toLowerCase());
            if (t && !out.includes(t))
                out.push(t);
        }
        return out.slice(0, limit);
    }
    const rxm = q.match(/^regex:\s*(.+)$/i);
    if (rxm) {
        const pat = rxm[1].trim();
        if (!pat || pat.length > 160)
            return [];
        try {
            const re = new RegExp(pat, 'i');
            const scored = [];
            for (const t of tools) {
                const short = t.name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
                const hitShort = re.test(short);
                const hitName = hitShort || re.test(t.name);
                const hitDesc = re.test(t.description ?? '');
                if (hitShort || hitName || hitDesc)
                    scored.push({ t, score: (hitShort ? 10 : 0) + (hitName ? 5 : 0) + (hitDesc ? 1 : 0) });
            }
            return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(x => x.t);
        }
        catch {
            return [];
        }
    }
    const terms = q.toLowerCase().split(/[\s,，]+/).map(s => s.replace(/^\+/, '')).filter(Boolean);
    if (!terms.length)
        return [];
    const hasSpecificTerm = terms.some(t => !GENERIC_VERBS.has(t));
    // BM25 风格 IDF 权重：稀有领域词权重高，多词查询中泛动词（get/list/run...）降权以免盖过真正的领域目标词
    const totalDocs = Math.max(1, tools.length);
    const idf = new Map();
    for (const term of terms) {
        let df = 0;
        for (const t of tools) {
            const hay = `${t.name} ${t.description ?? ''}`.toLowerCase();
            if (hay.includes(term))
                df++;
        }
        const base = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5)) + 0.25;
        idf.set(term, hasSpecificTerm && GENERIC_VERBS.has(term) ? base * 0.25 : base);
    }
    const scored = tools.map(t => {
        const name = t.name.toLowerCase();
        const short = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
        const shortTokens = new Set(tokenizeIdentifier(short));
        const desc = (t.description ?? '').toLowerCase();
        const descTokens = new Set(tokenizeIdentifier(desc));
        let score = 0;
        for (const term of terms) {
            const w = idf.get(term) ?? 1;
            if (short === term)
                score += 10 * w;
            else if (shortTokens.has(term) || short.split(/[_-]/).includes(term))
                score += 6 * w;
            else if (name.includes(term))
                score += 4 * w;
            if (descTokens.has(term))
                score += 2.5 * w;
            else if (desc.includes(term))
                score += 1.5 * w;
        }
        return { t, score };
    });
    return scored.filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(x => x.t);
}
/** ToolSearch 工具：找到的工具交给 load（之后的请求会带上它们的完整定义） */
export function makeToolSearchTool(o) {
    return {
        name: TOOL_SEARCH,
        description: '',
        schema: TOOL_SEARCH_SCHEMA,
        readOnly: true,
        label: i => String(i.query ?? ''),
        async run(input) {
            const query = String(input.query ?? '');
            // 已经加载过的也能再查（模型忘了参数时），只是不重复计数
            // 0.99：除了 MCP 工具，还能加载按需带上的取证 / CTF 领域工具
            const pool = o.searchable ? o.searchable() : o.all().filter(t => t.name.startsWith('mcp__'));
            const found = searchTools(pool, query, Number(input.max_results) || 5);
            if (!found.length) {
                const left = o.deferred().map(t => t.name);
                return {
                    content: `No tools matched "${query}".${left.length ? ` Tools you can load: ${left.join(', ')}` : ''}`,
                    isError: true,
                    display: '没有匹配的工具',
                };
            }
            o.load(found.map(t => t.name));
            const blocks = found.map(t => `<tool name="${t.name}">\nDescription: ${t.description.trim()}\nInput schema: ${JSON.stringify(t.schema)}\n</tool>`);
            return {
                content: `Loaded ${found.length} tool(s). They are now available — call them directly by name.\n\n${blocks.join('\n\n')}`,
                display: `加载了 ${found.length} 个工具`,
            };
        },
    };
}
