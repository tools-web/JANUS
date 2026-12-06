// WebFingerprint：零依赖、零联网的 Web / 服务指纹识别（借鉴 ChainReactors gogo / fingerprinthub 的「先指纹、再按面突破」思路）。
// 只对你已经拿到的响应数据做识别，自己不发起任何网络请求，不接触任何目标——是纯侦察 / 资产测绘能力（红蓝通用）。
// 产出：favicon mmh3 哈希（Shodan/FOFA/ZoomEye 的 http.favicon.hash 透视值）+ 按响应头/Cookie/正文/标题识别出的产品与技术栈。

/** MurmurHash3 x86_32（与 Python mmh3.hash 一致：seed=0，返回有符号 32 位）。
 *  正确性由 SMHasher 验证常量 0xB0F57EE3 固定（见 test/webfp-2631）。 */
export function murmur3_x86_32(bytes, seed = 0) {
    const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const c1 = 0xcc9e2d51, c2 = 0x1b873593;
    let h1 = seed >>> 0;
    const len = data.length;
    const nblocks = len >> 2;
    for (let i = 0; i < nblocks; i++) {
        const i4 = i << 2;
        let k1 = (data[i4] | (data[i4 + 1] << 8) | (data[i4 + 2] << 16) | (data[i4 + 3] << 24)) >>> 0;
        k1 = Math.imul(k1, c1) >>> 0;
        k1 = ((k1 << 15) | (k1 >>> 17)) >>> 0;
        k1 = Math.imul(k1, c2) >>> 0;
        h1 = (h1 ^ k1) >>> 0;
        h1 = ((h1 << 13) | (h1 >>> 19)) >>> 0;
        h1 = (Math.imul(h1, 5) + 0xe6546b64) >>> 0;
    }
    let k1 = 0;
    const tail = nblocks << 2;
    switch (len & 3) {
        case 3: k1 ^= data[tail + 2] << 16; // falls through
        case 2: k1 ^= data[tail + 1] << 8; // falls through
        case 1:
            k1 ^= data[tail];
            k1 = Math.imul(k1 >>> 0, c1) >>> 0;
            k1 = ((k1 << 15) | (k1 >>> 17)) >>> 0;
            k1 = Math.imul(k1, c2) >>> 0;
            h1 = (h1 ^ k1) >>> 0;
    }
    h1 = (h1 ^ len) >>> 0;
    h1 ^= h1 >>> 16;
    h1 = Math.imul(h1, 0x85ebca6b) >>> 0;
    h1 ^= h1 >>> 13;
    h1 = Math.imul(h1, 0xc2b2ae35) >>> 0;
    h1 ^= h1 >>> 16;
    return (h1 >>> 0) | 0;
}

/** Python base64.encodebytes 的等价实现（MIME：每 76 个输出字符一个 \n、结尾再加一个 \n；空输入 → 空串）。
 *  Shodan/FOFA 的 favicon 哈希约定就是对它的字节求 mmh3。 */
export function b64encodebytes(buf) {
    const b64 = Buffer.from(buf).toString('base64');
    if (b64.length === 0) return '';
    let out = '';
    for (let i = 0; i < b64.length; i += 76) out += b64.slice(i, i + 76) + '\n';
    return out;
}

/** favicon 字节 → Shodan/FOFA/ZoomEye 的 http.favicon.hash（有符号 32 位）。 */
export function faviconHash(buf) {
    return murmur3_x86_32(Buffer.from(b64encodebytes(buf), 'latin1'), 0);
}

// 高信号、公开、非敏感的识别特征（只认「这是什么产品/技术栈」，不含任何漏洞/利用提示）。
// via 指定在哪个字段匹配：header（响应头原文）/ cookie（Set-Cookie）/ body（正文）/ title / url。ver=true 时第 1 捕获组为版本。
export const SIGNATURES = Object.freeze([
    // —— 响应头：Web 服务器 / 中间件 ——
    { product: 'nginx', category: 'web-server', via: 'header', re: /^server:\s*nginx(?:\/([\d.]+))?/im, ver: true },
    { product: 'Apache httpd', category: 'web-server', via: 'header', re: /^server:\s*apache(?:\/([\d.]+))?/im, ver: true },
    { product: 'Apache Tomcat', category: 'app-server', via: 'header', re: /^server:\s*apache-coyote/im },
    { product: 'Microsoft IIS', category: 'web-server', via: 'header', re: /^server:\s*microsoft-iis(?:\/([\d.]+))?/im, ver: true },
    { product: 'OpenResty', category: 'web-server', via: 'header', re: /^server:\s*openresty(?:\/([\d.]+))?/im, ver: true },
    { product: 'Caddy', category: 'web-server', via: 'header', re: /^server:\s*caddy/im },
    { product: 'LiteSpeed', category: 'web-server', via: 'header', re: /^server:\s*litespeed/im },
    { product: 'Jetty', category: 'app-server', via: 'header', re: /^server:\s*jetty(?:\(([\d.]+))?/im, ver: true },
    { product: 'Eclipse Jetty / Oracle WebLogic', category: 'app-server', via: 'header', re: /^server:\s*weblogic/im },
    { product: 'Werkzeug (Python)', category: 'framework', via: 'header', re: /^server:\s*werkzeug(?:\/([\d.]+))?/im, ver: true },
    { product: 'Gunicorn (Python)', category: 'app-server', via: 'header', re: /^server:\s*gunicorn(?:\/([\d.]+))?/im, ver: true },
    { product: 'ASP.NET Core (Kestrel)', category: 'framework', via: 'header', re: /^server:\s*kestrel/im },
    // —— 响应头：技术栈 / 版本旗标 ——
    { product: 'PHP', category: 'language', via: 'header', re: /^x-powered-by:\s*php(?:\/([\d.]+))?/im, ver: true },
    { product: 'ASP.NET', category: 'framework', via: 'header', re: /^(?:x-powered-by:\s*asp\.net|x-aspnet-version:\s*([\d.]+))/im, ver: true },
    { product: 'Express (Node.js)', category: 'framework', via: 'header', re: /^x-powered-by:\s*express/im },
    { product: 'Jenkins', category: 'ci-cd', via: 'header', re: /^x-jenkins:\s*([\d.]+)/im, ver: true },
    { product: 'Atlassian Confluence', category: 'collaboration', via: 'header', re: /^x-confluence-request-time:/im },
    { product: 'Kibana', category: 'observability', via: 'header', re: /^kbn-(?:name|version):\s*([\w.]+)?/im, ver: true },
    { product: 'Elasticsearch', category: 'datastore', via: 'header', re: /^x-elastic-product:\s*elasticsearch/im },
    // —— 响应头：CDN / WAF ——
    { product: 'Cloudflare', category: 'cdn-waf', via: 'header', re: /^(?:server:\s*cloudflare|cf-ray:)/im },
    { product: 'Akamai', category: 'cdn-waf', via: 'header', re: /^server:\s*akamaighost/im },
    { product: 'Varnish', category: 'cdn-cache', via: 'header', re: /^(?:x-varnish:|via:.*varnish)/im },
    { product: 'Amazon S3', category: 'cloud-storage', via: 'header', re: /^server:\s*amazons3/im },
    // —— Cookie ——
    { product: 'Java (JSESSIONID)', category: 'language', via: 'cookie', re: /\bJSESSIONID=/ },
    { product: 'PHP (PHPSESSID)', category: 'language', via: 'cookie', re: /\bPHPSESSID=/i },
    { product: 'Laravel (PHP)', category: 'framework', via: 'cookie', re: /\blaravel_session=/i },
    { product: 'CodeIgniter (PHP)', category: 'framework', via: 'cookie', re: /\bci_session=/i },
    { product: 'Django (Python)', category: 'framework', via: 'cookie', re: /\b(?:csrftoken|django_language)=/i },
    { product: 'Express session (Node.js)', category: 'framework', via: 'cookie', re: /\bconnect\.sid=/i },
    { product: 'ASP.NET session', category: 'framework', via: 'cookie', re: /\bASP\.NET_SessionId=/i },
    { product: 'Apache Shiro', category: 'auth', via: 'cookie', re: /\brememberMe=/ },
    { product: 'GitLab', category: 'devops', via: 'cookie', re: /\b_gitlab_session=/i },
    // —— 正文 / 标题 / meta ——
    { product: 'WordPress', category: 'cms', via: 'body', re: /<meta name="generator" content="WordPress ?([\d.]*)|\/wp-(?:content|includes)\//i, ver: true },
    { product: 'Drupal', category: 'cms', via: 'body', re: /<meta name="generator" content="Drupal ?([\d.]*)|Drupal\.settings/i, ver: true },
    { product: 'Joomla', category: 'cms', via: 'body', re: /<meta name="generator" content="Joomla/i },
    { product: 'phpMyAdmin', category: 'db-admin', via: 'body', re: /phpMyAdmin|pma_(?:lang|collation_connection)/ },
    { product: 'Grafana', category: 'observability', via: 'body', re: /grafanaBootData|<title>Grafana<\/title>|grafana-app/i },
    { product: 'Swagger / OpenAPI', category: 'api-docs', via: 'body', re: /swagger-ui|swagger-initializer|"swagger":\s*"2|"openapi":\s*"3/i },
    { product: 'Spring Boot', category: 'framework', via: 'body', re: /Whitelabel Error Page|This application has no (?:explicit mapping|configured)/i },
    { product: 'Harbor', category: 'registry', via: 'body', re: /<title>Harbor<\/title>|harbor-(?:app|container)/i },
    { product: 'Nexus Repository', category: 'registry', via: 'body', re: /Nexus Repository Manager/i },
    { product: 'ThinkPHP (PHP)', category: 'framework', via: 'body', re: /ThinkPHP|think\\exception/i },
    // —— URL 路径 ——
    { product: 'Spring Boot Actuator', category: 'api', via: 'url', re: /\/actuator(?:\/|$)/ },
]);

const TITLE_RE = /<title[^>]*>([\s\S]{0,200}?)<\/title>/i;

function normHeaders(headers) {
    if (!headers) return '';
    if (typeof headers === 'string') return headers;
    if (Array.isArray(headers)) return headers.join('\n');
    // 对象：{name: value} 或 {name: [v1,v2]}
    return Object.entries(headers)
        .flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map(x => `${k}: ${x}`))
        .join('\n');
}

function cookieTextFrom(obs, headerText) {
    if (obs.cookies) return Array.isArray(obs.cookies) ? obs.cookies.join('\n') : String(obs.cookies);
    // 从响应头里抽 Set-Cookie 行
    const lines = [];
    const re = /^set-cookie:\s*(.+)$/gim;
    let m;
    while ((m = re.exec(headerText)) !== null) lines.push(m[1]);
    return lines.join('\n');
}

/**
 * 识别产品与技术栈。obs：{ headers（原文串或对象）, body, cookies, title, url, favicon（Buffer，可选）}。
 * 返回 { matches:[{product,category,via,version?}], stack:[产品名…], faviconHash?, faviconQuery? }。
 */
export function identify(obs = {}) {
    const headerText = normHeaders(obs.headers);
    const body = String(obs.body ?? '');
    const cookie = cookieTextFrom(obs, headerText);
    const title = String(obs.title ?? (TITLE_RE.exec(body)?.[1] ?? '')).trim();
    const url = String(obs.url ?? '');
    const fields = { header: headerText, body, cookie, title, url };
    const matches = [];
    const seen = new Set();
    for (const sig of SIGNATURES) {
        const hay = fields[sig.via] ?? '';
        if (!hay) continue;
        const m = sig.re.exec(hay);
        if (!m || seen.has(sig.product)) continue;
        seen.add(sig.product);
        matches.push({ product: sig.product, category: sig.category, via: sig.via, ...(sig.ver && m[1] ? { version: m[1] } : {}) });
    }
    const out = { matches, stack: matches.map(x => x.product), title: title || undefined };
    if (obs.favicon && obs.favicon.length) {
        const h = faviconHash(obs.favicon);
        out.faviconHash = h;
        out.faviconQuery = `http.favicon.hash:${h}`;
    }
    return out;
}

/** 把一段原始 HTTP 响应文本拆成 { headers, body }；没有头/体分隔符就当作纯正文（HTML）。 */
export function splitResponse(text) {
    const s = String(text ?? '');
    const idx = (() => {
        const a = s.indexOf('\r\n\r\n');
        const b = s.indexOf('\n\n');
        if (a === -1) return b;
        if (b === -1) return a;
        return Math.min(a, b);
    })();
    if (idx === -1) return { headers: '', body: s };
    const sep = s.startsWith('\r\n', idx) || s[idx] === '\r' ? 4 : 2;
    const head = s.slice(0, idx);
    // 只有看起来像 HTTP 头（首行是状态行或含「名: 值」）才当头，否则整体当正文
    if (/^HTTP\/\d|^[\w-]+:\s/im.test(head)) return { headers: head, body: s.slice(idx + sep) };
    return { headers: '', body: s };
}
