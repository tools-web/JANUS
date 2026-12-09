import { allProfiles, modelFamily, resolveSecret } from '../config.js';
import { htmlToText } from './web.js';
import { OFFLINE_MESSAGE, assertOnline, confirmOffline, noteOnline } from '../netstate.js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0 Safari/537.36';
/** 去掉标签、解码实体；RSS 里的 HTML 是转义过的，解码后再去一次标签 */
const strip = (s) => {
    let t = htmlToText(`<p>${s}</p>`).text;
    if (/<\/?[a-z][^>]*>/i.test(t))
        t = htmlToText(`<p>${t}</p>`).text;
    return t.replace(/\s+/g, ' ').trim();
};
const cjk = (s) => /[㐀-鿿]/.test(s);
/** 智谱的 Key：设置里单独填的，或者模型服务里配置的智谱 / Z.ai Key */
export function zhipuKey(cfg) {
    const own = resolveSecret(cfg.webSearch?.apiKey);
    if (own && (cfg.webSearch?.provider === 'zhipu'))
        return { key: own, base: 'https://open.bigmodel.cn/api/paas/v4' };
    for (const p of Object.values(allProfiles(cfg))) {
        const url = p.baseURL ?? '';
        const key = resolveSecret(p.apiKey) ?? resolveSecret(p.authToken);
        if (!key)
            continue;
        if (/bigmodel\.cn/.test(url))
            return { key, base: 'https://open.bigmodel.cn/api/paas/v4' };
        if (/api\.z\.ai/.test(url))
            return { key, base: 'https://api.z.ai/api/paas/v4' };
        if (modelFamily(url, p.model ?? '') === 'glm' && /bigmodel|z\.ai/.test(url))
            return { key, base: 'https://open.bigmodel.cn/api/paas/v4' };
    }
    return null;
}
async function get(url, signal, init = {}, timeoutMs = 20_000) {
    const res = await fetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), headers: { 'user-agent': UA, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8', ...init.headers } });
    if (!res.ok)
        throw new Error(`HTTP ${res.status}`);
    return res;
}
/**
 * 1.1.2：先用普通结果页，RSS 只作最后兜底。实测（用户网络，同一时刻）：Bing RSS 英文常返回空列表（HTTP 200、0 条）、
 * 中文返回的是不相关的页面（Chrome 下载页之类）；结果页 cn.bing.com 中英文都有、www.bing.com 中文质量更好但英文是空页。
 * 以前只认 RSS，联网搜索在智谱搜索不可用时基本失灵（用户会话里 9 次三家都“没有结果”）。
 */
export async function searchBing(q, n, signal) {
    let lastErr;
    const pages = cjk(q) ? ['https://www.bing.com/search?', 'https://cn.bing.com/search?'] : ['https://cn.bing.com/search?ensearch=1&', 'https://cn.bing.com/search?', 'https://www.bing.com/search?'];
    for (const base of pages) {
        try {
            // 2.10.4：单页最多等 10 秒，一个入口卡住时总时限里还来得及换下一个入口
            const html = await (await get(`${base}q=${encodeURIComponent(q)}&count=${Math.max(n, 10)}`, signal, {}, 10_000)).text();
            // Bing 对程序发来的请求有时回一页不相关的结果（实测“nodejs 24 release notes”回某大学官网、google.com 首页）——
            // 跟查询词对不上的扔掉，全扔光就换下一个入口，宁可说“没有结果”也不把垃圾当搜索结果给模型
            const found = relevantHits(q, parseBingHtml(html));
            if (found.length)
                return found.slice(0, n);
        }
        catch (e) {
            if (signal?.aborted)
                throw e;
            // 真断网了别再一个个等超时（0.99.15 的离线快速失败）；只是这个域名连不上（实测偶发连接超时）就试下一个
            if (await confirmOffline(e))
                throw new Error(OFFLINE_MESSAGE);
            lastErr = e; // 都不行再试 RSS，RSS 也连不上就报这个错
        }
    }
    const url = `https://www.bing.com/search?format=rss&count=${n}&q=${encodeURIComponent(q)}${cjk(q) ? '&setmkt=zh-CN' : ''}`;
    const xml = await (await get(url, signal)).text();
    const hits = [];
    for (const item of xml.match(/<item>[\s\S]*?<\/item>/g) ?? []) {
        const tag = (t) => item.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1] ?? '';
        const link = strip(tag('link'));
        if (link)
            hits.push({ title: strip(tag('title')), url: link, snippet: strip(tag('description')), date: strip(tag('pubDate')) || undefined });
    }
    const kept = relevantHits(q, hits);
    hits.length = 0;
    hits.push(...kept);
    if (!hits.length && lastErr)
        throw lastErr; // 结果页都是连不上、RSS 又是空的：报网络错误，别说成“没有结果”
    return hits.slice(0, n);
}
/**
 * 1.1.2：结果和查询词对得上才留下。查询词：英文 / 数字串（≥3 个字符，去掉常见虚词）和中文两字词；
 * 比较前把点、横线等去掉（node.js ↔ nodejs）。至少要对上 max(1, 词数的三分之一) 个；查询里提不出词就全留。
 */
const STOP = new Set(['the', 'and', 'for', 'with', 'how', 'what', 'why', 'are', 'you', 'from', 'that', 'this', 'into', 'about', 'use', 'using', 'www', 'com', 'http', 'https']);
const squash = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
export function relevantHits(q, hits) {
    const words = String(q).toLowerCase().split(/[^\p{L}\p{N}.+#_-]+/u).filter(Boolean);
    const terms = new Set();
    const strongTerms = new Set();
    for (const w of words) {
        for (const run of w.match(/[㐀-鿿]+/g) ?? [])
            for (let i = 0; i + 1 < run.length; i++)
                terms.add(run.slice(i, i + 2));
        const latin = squash(w.replace(/[㐀-鿿]+/g, ' '));
        if (latin.length >= 3 && !STOP.has(latin)) {
            terms.add(latin);
            // 2.0.0：专有技术标识符（含数字/点/连字符且长度>=4，如 hctf2018、cve2024、nodejs、volatility3、pslist）命中即高度相关，避免多词中英混合查询因 CJK 二元分词过多被误杀成“没有结果”
            if (latin.length >= 5 || (latin.length >= 4 && /\d|[._+-]/.test(w)))
                strongTerms.add(latin);
        }
    }
    if (!terms.size)
        return hits;
    const need = Math.min(2, Math.max(1, Math.floor(terms.size / 3)));
    return hits.filter(h => {
        const text = squash(`${h.title} ${h.snippet ?? ''} ${decodeURIComponent(String(h.url).replace(/%(?![0-9a-f]{2})/gi, '%25'))}`);
        let n = 0;
        for (const st of strongTerms)
            if (text.includes(st))
                return true;
        for (const t of terms)
            if (text.includes(t) && ++n >= need)
                return true;
        return false;
    });
}
/** Bing 结果页（li.b_algo）解析；按卡片起始标签切分（避免内部嵌套 ul>li 截断标题或摘要），并还原 bing.com/ck/a?…&u=a1<base64url> 真实地址 */
export function parseBingHtml(html) {
    const hits = [];
    const blocks = String(html).split(/<li\b[^>]*\bclass="[^"]*\bb_algo\b[^"]*"[^>]*>/i).slice(1);
    for (const rawBlock of blocks) {
        const stopIdx = rawBlock.search(/<li\b[^>]*\bclass="[^"]*\bb_(?:pag|ans|ad|msg|pole|entityTP)\b|<\/ol>|<footer\b/i);
        const li = stopIdx >= 0 ? rawBlock.slice(0, stopIdx) : rawBlock;
        const a = li.match(/<h2[^>]*>[\s\S]*?<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
        if (!a)
            continue;
        let url = a[1].replace(/&amp;/g, '&');
        const wrapped = /bing\.com\/ck\/a\?/.test(url) && /[?&]u=a1([^&]+)/.exec(url)?.[1];
        if (wrapped) {
            try {
                url = Buffer.from(decodeURIComponent(wrapped).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
            }
            catch { }
        }
        if (!/^https?:\/\//.test(url))
            continue;
        const captionBox = li.match(/<div[^>]*\bclass="[^"]*\b(?:b_caption|b_algoSlug)[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '';
        const p = captionBox.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1]
            ?? li.match(/<p[^>]*\bclass="[^"]*\bb_lineclamp\w*[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1]
            ?? li.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1]
            ?? captionBox;
        hits.push({ title: strip(a[2]), url, snippet: strip(p) });
    }
    return hits;
}
export function parseDuckDuckGoHtml(html) {
    const src = String(html ?? '');
    const hits = [];
    const seen = new Set();
    // 2.6.15：兼容新版 DuckDuckGo HTML（class 顺序可变如 `result web-result results_links`、属性顺序 `href` 在 `class` 前、摘要改为 div/span/a）
    const cardParts = src.split(/<div\b[^>]*\bclass="[^"]*\b(?:results_links|web-result|result__body)\b[^"]*"[^>]*>/i).slice(1);
    const parseAnchorAndSnippet = (chunk) => {
        const a = chunk.match(/<a\b(?=[^>]*\bclass="[^"]*\bresult__a\b[^"]*")(?=[^>]*\bhref="([^"]+)")[^>]*>([\s\S]*?)<\/a>/i);
        if (!a)
            return;
        let url = a[1].replace(/&amp;/g, '&');
        const uddg = url.match(/[?&]uddg=([^&]+)/)?.[1];
        if (uddg) {
            try { url = decodeURIComponent(uddg); } catch { }
        }
        if (url.startsWith('//'))
            url = `https:${url}`;
        if (!/^https?:\/\//i.test(url) || /duckduckgo\.com\/y\.js|[?&]ad_domain=/i.test(url))
            return; // 广告或非 http 链接
        if (seen.has(url))
            return;
        seen.add(url);
        const sn = chunk.match(/<(?:a|div|span|p)\b[^>]*\bclass="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span|p)>/i)?.[1] ?? '';
        hits.push({ title: strip(a[2]), url, snippet: strip(sn) });
    };
    for (const b of cardParts)
        parseAnchorAndSnippet(b);
    return hits;
}
export async function searchDuckDuckGo(q, n, signal) {
    const html = await (await get('https://html.duckduckgo.com/html/', signal, {
        method: 'POST', body: `q=${encodeURIComponent(q)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' },
    })).text();
    // 1.1.2：DuckDuckGo 对很多网络直接回人机验证页（HTTP 202、anomaly / “Unfortunately, bots…”）—— 以前当成“没有结果”
    if (!/\bresult__a\b|\bresults_links\b/i.test(html) && /anomaly|Unfortunately, bots|challenge-form|cc=botnet/i.test(html))
        throw new Error('被人机验证拦下了（这个网络下 DuckDuckGo 不可用）');
    const hits = parseDuckDuckGoHtml(html);
    const rel = relevantHits(q, hits);
    return (rel.length ? [...rel, ...hits.filter(h => !rel.includes(h))] : hits).slice(0, n);
}
export async function searchZhipu(q, n, signal, z, recency) {
    const res = await fetch(`${z.base}/web_search`, {
        method: 'POST',
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${z.key}` },
        body: JSON.stringify({ search_query: q.slice(0, 70), search_engine: 'search_std', search_intent: false, count: n, ...(recency ? { search_recency_filter: recency } : {}) }),
    });
    if (!res.ok)
        throw new Error(`智谱搜索 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    return (j.search_result ?? []).map((r) => ({ title: r.title ?? '', url: r.link ?? '', snippet: String(r.content ?? '').slice(0, 600), date: r.publish_date || undefined })).filter((h) => h.url);
}
async function searchTavily(q, n, signal, key) {
    const res = await fetch('https://api.tavily.com/search', {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ query: q, max_results: n }),
    });
    if (!res.ok)
        throw new Error(`Tavily HTTP ${res.status}`);
    const j = await res.json();
    return (j.results ?? []).map((r) => ({ title: r.title ?? '', url: r.url ?? '', snippet: String(r.content ?? '').slice(0, 600) }));
}
async function searchBrave(q, n, signal, key) {
    const res = await get(`https://api.search.brave.com/res/v1/web/search?count=${n}&q=${encodeURIComponent(q)}`, signal, { headers: { 'x-subscription-token': key, accept: 'application/json' } });
    const j = await res.json();
    return (j.web?.results ?? []).map((r) => ({ title: strip(r.title ?? ''), url: r.url ?? '', snippet: strip(r.description ?? ''), date: r.age }));
}
async function searchGitHubRepos(q, n, signal) {
    const res = await fetch(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&per_page=${Math.min(n, 10)}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        headers: {
            'user-agent': 'Mozilla/5.0 (compatible; solo-agent/2.0)',
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
        },
    });
    if (!res.ok)
        throw new Error(`GitHub Search HTTP ${res.status}`);
    const j = await res.json();
    return (j.items ?? []).slice(0, n).map(r => ({
        title: `${r.full_name}${r.stargazers_count ? ` (★${r.stargazers_count})` : ''}`,
        url: r.html_url,
        snippet: strip([r.description, Array.isArray(r.topics) && r.topics.length ? `topics: ${r.topics.join(', ')}` : ''].filter(Boolean).join(' · ')).slice(0, 500),
        date: r.pushed_at ? String(r.pushed_at).slice(0, 10) : undefined,
    }));
}
async function searchGitHubIssues(q, n, signal) {
    const res = await fetch(`https://api.github.com/search/issues?q=${encodeURIComponent(q)}&per_page=${Math.min(n, 8)}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        headers: {
            'user-agent': 'Mozilla/5.0 (compatible; solo-agent/2.6)',
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
        },
    });
    if (!res.ok)
        throw new Error(`GitHub Issues HTTP ${res.status}`);
    const j = await res.json();
    return (j.items ?? []).slice(0, n).map(r => ({
        title: strip(r.title ?? ''),
        url: r.html_url ?? '',
        snippet: strip(String(r.body ?? '').slice(0, 500)),
        date: r.updated_at ? String(r.updated_at).slice(0, 10) : undefined,
    })).filter(h => h.url);
}

/**
 * 2.6.54：真实台账中 WebSearch 27.8% 报错来自模型传入带精确双引号、前导 * 通配符、残缺 flag{ 片段或 6~9 个词堆砌的超长查询导致各引擎全空。
 * 当首轮无网络断连但 0 结果时，自动去掉引号/通配符并保留核心高信息量词做一次宽松重搜（单词短查询不触发，保持原有行为）。
 */
export function relaxSearchQuery(q) {
    const raw = String(q ?? '').trim();
    const hadQuotesOrWild = /["'“”*]|flag\{[^\s}]*$/i.test(raw);
    const cleaned = raw
        .replace(/\b\w*flag\{[^\s}]*\}?/gi, ' ')
        .replace(/["'“”`]+/g, ' ')
        .replace(/(?:^|\s)\*+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const tokens = cleaned.split(' ').filter(t => t.length >= 2 || /[\u3400-\u9fff]/.test(t));
    if (!tokens.length)
        return null;
    if (!hadQuotesOrWild && tokens.length <= 4)
        return null;
    const relaxed = tokens.slice(0, 5).join(' ').trim();
    return relaxed && relaxed.toLowerCase() !== raw.toLowerCase() ? relaxed : null;
}

async function searchWikipedia(q, n, signal) {
    const host = cjk(q) ? 'zh.wikipedia.org' : 'en.wikipedia.org';
    const res = await fetch(`https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=${Math.min(n, 10)}&format=json`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; solo-agent/2.6)', accept: 'application/json' },
    });
    if (!res.ok)
        throw new Error(`Wikipedia Search HTTP ${res.status}`);
    const j = await res.json();
    return (j.query?.search ?? []).slice(0, n).map(r => ({
        title: `${r.title} - Wikipedia`,
        url: `https://${host}/wiki/${encodeURIComponent(String(r.title ?? '').replace(/ /g, '_'))}`,
        snippet: strip(r.snippet ?? ''),
        date: r.timestamp ? String(r.timestamp).slice(0, 10) : undefined,
    }));
}
async function searchStackOverflow(q, n, signal) {
    const res = await fetch(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(q)}&pagesize=${Math.min(n, 10)}&site=stackoverflow`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; solo-agent/2.6)', accept: 'application/json' },
    });
    if (!res.ok)
        throw new Error(`StackOverflow Search HTTP ${res.status}`);
    const j = await res.json();
    return (j.items ?? []).slice(0, n).map(r => ({
        title: strip(r.title ?? ''),
        url: r.link ?? '',
        snippet: `answers: ${r.answer_count ?? 0}${r.is_answered ? ' (accepted)' : ''} · score: ${r.score ?? 0}${Array.isArray(r.tags) && r.tags.length ? ` · tags: ${r.tags.join(', ')}` : ''}`,
        date: r.creation_date ? new Date(r.creation_date * 1000).toISOString().slice(0, 10) : undefined,
    })).filter(h => h.url);
}
/**
 * 1.1.2：搜索服务账号层面不可用（智谱 1113 余额不足 —— 编程套餐的 Key 不含联网搜索 API；401 / 403）时记住 30 分钟，
 * 这段时间直接跳过（以前每次搜索都先白调一次再换下一个）
 */
const DOWN_MS = 30 * 60_000;
const backendDown = new Map();
export function resetSearchBackends() {
    backendDown.clear();
}
/**
 * 2.10.4：一次联网搜索的总时限（含宽松匹配重试）。以前十来个入口挨个等各自 12–30 秒的超时，失败后整条链再跑一遍，
 * 审计台账里联网搜索 p99 约 190 秒、最长 260 秒，整轮对话就卡在那里；现在最多约 40 秒就给出结果或说明，
 * 单个服务最多占 20 秒（卡住的服务不会把后面能用的服务的时间吃光）。
 */
export const SEARCH_BUDGET_MS = 40_000;
const ENGINE_SLICE_MS = 20_000;
const MIN_ENGINE_MS = 1_500;
const accountProblem = (msg) => /HTTP (?:401|403)\b|\b1113\b|余额不足|insufficient[_ ]?balance|资源包/i.test(msg);
/** 按配置搜索；auto 模式下一个服务失败或没结果就换下一个 */
export async function webSearch(cfg, q, o) {
    const n = Math.max(1, Math.min(20, o.count ?? 8));
    const budgetMs = o.budgetMs ?? SEARCH_BUDGET_MS;
    const deadline = o.deadline ?? Date.now() + budgetMs;
    const want = cfg.webSearch?.provider ?? 'auto';
    const key = resolveSecret(cfg.webSearch?.apiKey);
    const z = zhipuKey(cfg);
    const chain = [];
    if (want === 'tavily' && key)
        chain.push(['Tavily', (signal) => searchTavily(q, n, signal, key)]);
    if (want === 'brave' && key)
        chain.push(['Brave', (signal) => searchBrave(q, n, signal, key)]);
    if ((want === 'zhipu' || want === 'auto') && z)
        chain.push(['智谱搜索', (signal) => searchZhipu(q, n, signal, z, o.recency)]);
    if (want === 'duckduckgo')
        chain.push(['DuckDuckGo', (signal) => searchDuckDuckGo(q, n, signal)]);
    chain.push(['Bing', (signal) => searchBing(q, n, signal)]);
    if (want !== 'duckduckgo')
        chain.push(['DuckDuckGo', (signal) => searchDuckDuckGo(q, n, signal)]);
    // 2.0.0 + 2.6.54：当查询涉及开源仓库 / CTF Writeup / CVE / Docker 等技术主题且常规网页搜索均空或遇人机验证时，自动兜底免 Key 的 GitHub Repos + Issues API（大量 CTF 题解与报错方案在 Issues 中）
    if (want === 'github' || (want === 'auto' && /\b(?:github|ctf|buuctf|dasctf|nssctf|writeup|wp|cve-\d{4}|poc|dockerfile|docker|repo)\b|题解|源码/i.test(q))) {
        chain.push(['GitHub', (signal) => searchGitHubRepos(q, n, signal)]);
        if (want === 'auto')
            chain.push(['GitHub Issues', (signal) => searchGitHubIssues(q, n, signal)]);
    }
    // 2.6.0：当查询涉及编程异常报错或百科协议概念且网页搜索引擎无果时，自动兜底免 Key 的 StackOverflow / Wikipedia JSON API
    if (want === 'stackoverflow' || (want === 'auto' && /\b(?:stackoverflow|traceback|typeerror|referenceerror|syntaxerror|segfault|errno|enoent|eacces|unhandledrejection)\b/i.test(q)))
        chain.push(['StackOverflow', (signal) => searchStackOverflow(q, n, signal)]);
    if (want === 'wikipedia' || (want === 'auto' && /\b(?:wiki|wikipedia|rfc\s*\d+)\b|维基百科/i.test(q)))
        chain.push(['Wikipedia', (signal) => searchWikipedia(q, n, signal)]);
    // 0.99.15：判定离线时直接说，不去挨个等超时（见 netstate.js）
    assertOnline();
    const errors = [];
    for (const [engine, run] of chain) {
        const down = backendDown.get(engine);
        if (down && down.until > Date.now()) {
            errors.push(`${engine}: 已跳过（${down.why}）`);
            continue;
        }
        const left = deadline - Date.now();
        if (left < MIN_ENGINE_MS) {
            errors.push(`${engine}: 已跳过（这次搜索的总时限 ${Math.round(budgetMs / 1000)} 秒已用完）`);
            continue;
        }
        const started = Date.now();
        const slice = AbortSignal.timeout(Math.min(left, o.sliceMs ?? ENGINE_SLICE_MS));
        const signal = o.signal ? AbortSignal.any([o.signal, slice]) : slice;
        try {
            const hits = await run(signal);
            noteOnline();
            if (hits.length)
                return { hits, engine };
            errors.push(`${engine}: 没有结果`);
        }
        catch (e) {
            if (o.signal?.aborted || e?.message === OFFLINE_MESSAGE)
                throw e; // 1.1.2：Bing 里已经判定断网了 —— 直接报，别再去试 DuckDuckGo
            if (slice.aborted) {
                // 这个服务在分给它的时间里没返回：记下来换下一个，不去做断网探测（只是慢，不是断网）
                errors.push(`${engine}: ${Math.max(1, Math.round((Date.now() - started) / 1000))} 秒内没有返回`);
                continue;
            }
            // 网络层失败且探测外网也不通：后面的搜索服务也连不上，不再一个个等
            if (await confirmOffline(e))
                throw new Error(OFFLINE_MESSAGE);
            const msg = String(e?.cause?.code ?? e?.message ?? e);
            if (accountProblem(msg))
                backendDown.set(engine, { until: Date.now() + DOWN_MS, why: /1113|余额|balance|资源包/i.test(msg) ? '账户余额不足 / 套餐不含这个接口' : 'Key 无效或无权限' });
            errors.push(`${engine}: ${msg}`);
        }
    }
    if (!o._relaxed) {
        const relaxed = relaxSearchQuery(q);
        // 宽松重试只用总时限里剩下的时间
        if (relaxed && deadline - Date.now() >= MIN_ENGINE_MS * 2) {
            try {
                const retryRes = await webSearch(cfg, relaxed, { ...o, _relaxed: true, deadline, budgetMs });
                if (retryRes?.hits?.length)
                    return { hits: retryRes.hits, engine: `${retryRes.engine} · 宽松匹配 "${relaxed}"` };
            }
            catch { }
        }
    }
    throw new Error(`搜索失败（${errors.join('；')}）。检查网络或代理，或在 设置 → 联网搜索 里换一个搜索服务。If another search tool is available to you (for example an MCP search tool such as mcp__zhipu-search__*), use it instead.`);
}
export function makeWebSearchTool(getCfg) {
    return {
        name: 'WebSearch',
        description: `Search the web and get a list of results (title, URL, snippet, date). Use it for anything current or outside your training data: latest versions and release notes, unfamiliar error messages, documentation you don't know the URL of, news, comparisons.
- Write focused queries; use the user's language for local topics and English for programming topics. Include the year for time-sensitive questions.
- Then open the most relevant result(s) with WebFetch to read the details before answering. Cite the URLs you used.`,
        schema: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Search query' },
                count: { type: 'integer', description: 'Number of results (default 8, max 20)' },
                recency: { type: 'string', enum: ['oneDay', 'oneWeek', 'oneMonth', 'oneYear'], description: 'Only recent results (when supported)' },
            },
            required: ['query'],
        },
        // 联网开关就是授权：开着时搜索不再逐次询问
        readOnly: true,
        label: i => String(i.query ?? ''),
        async run(input, ctx) {
            const q = String(input.query ?? '').trim();
            if (!q)
                throw new Error('query is required');
            const { hits, engine } = await webSearch(getCfg(), q, { count: Number(input.count) || 8, recency: input.recency, signal: ctx.signal });
            const body = hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}${h.date ? `\n   ${h.date}` : ''}${h.snippet ? `\n   ${h.snippet}` : ''}`).join('\n\n');
            return { content: `Search results for "${q}" (${engine}):\n\n${body}\n\nOpen the most relevant ones with WebFetch before answering.`, display: `${hits.length} 条结果 · ${engine}` };
        },
    };
}
