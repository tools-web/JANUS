// WebFingerprint 工具封装：离线、不联网的 Web / 服务指纹识别（favicon mmh3 哈希 + 响应特征 → 产品/技术栈）。
import { identify, splitResponse, faviconHash } from '../webfp.js';

function render(res, label) {
    const lines = [`### WebFingerprint: \`${label}\``];
    if (res.faviconHash !== undefined) {
        lines.push(`- **favicon 哈希**：\`${res.faviconHash}\`（Shodan/FOFA/ZoomEye 透视：\`${res.faviconQuery}\`）`);
    }
    if (res.title) lines.push(`- **标题**：${res.title.slice(0, 120)}`);
    if (res.matches.length) {
        lines.push(`- **识别到 ${res.matches.length} 项（按可信度）**：`);
        for (const m of res.matches)
            lines.push(`  - **${m.product}**${m.version ? ` \`${m.version}\`` : ''} · ${m.category} · via ${m.via}`);
        const stack = [...new Set(res.matches.map(m => m.category))].join(' / ');
        lines.push(`- **技术栈画像**：${stack}`);
        lines.push('- **下一步（授权范围内）**：以上栈已锁定——围绕它们的已知攻击面做定向、最小、可溯源的验证（如 `nuclei -tags <产品>`、对应登录/管理/接口入口），不要在未指纹化前盲目目录爆破或打点。');
    } else if (res.faviconHash !== undefined) {
        lines.push('- 响应特征未命中内置指纹库；可用上面的 favicon 哈希到 FOFA/Shodan/ZoomEye 反查产品，再回到授权范围内定向验证。');
    } else {
        lines.push('- 未命中任何内置指纹，也没有提供 favicon；可补充更多响应头/正文，或提供 `favicon_path` 计算哈希。');
    }
    lines.push('\n_仅对你已捕获的数据做离线识别，本工具不接触任何目标，不发起网络请求。_');
    return lines.join('\n');
}

export function makeWebFingerprintTool(host) {
    return {
        name: 'WebFingerprint',
        description: `Offline, zero-network web/service fingerprinting (inspired by ChainReactors gogo / fingerprinthub): identify the exact product, framework and tech stack from an HTTP response you ALREADY captured, and compute the Shodan/FOFA/ZoomEye \`http.favicon.hash\` (MurmurHash3) from a favicon.
- Recon / asset-identification only (red & blue alike). It contacts NOTHING and sends no request; it only analyzes data you pass in, so it is always in-scope.
- Use it FIRST to pin the stack, then drive targeted, minimal, in-scope authorized verification — don't blind-fuzz before the surface is fingerprinted.
- Inputs: \`response\` (raw HTTP response or HTML/header text), or \`path\` (a saved response/page file, ≤512 KB), and/or \`favicon_path\` (a favicon.ico to hash). Optional \`url\` adds path-based signatures.`,
        schema: {
            type: 'object',
            properties: {
                response: { type: 'string', description: 'Raw HTTP response text (headers + blank line + body) or just HTML/headers to fingerprint' },
                path: { type: 'string', description: 'Local file holding a saved HTTP response or HTML page to fingerprint (max 512 KB)' },
                favicon_path: { type: 'string', description: 'Local favicon.ico (or any favicon image) file to compute the Shodan/FOFA http.favicon.hash from' },
                url: { type: 'string', description: 'Optional request URL/path, enables path-based signatures (e.g. /actuator)' },
            },
        },
        readOnly: true,
        label: (i, cwd) => i.path ? host.display(cwd, host.resolve(cwd, i.path)) : i.favicon_path ? host.display(cwd, host.resolve(cwd, i.favicon_path)) : (i.url || 'inline'),
        paths: (i, cwd) => [i.path, i.favicon_path].filter(Boolean).map(p => host.resolve(cwd, p)),
        async run(input, ctx) {
            const obs = { url: input.url || '' };
            let label = input.url || 'inline';
            if (input.path) {
                const abs = host.resolve(ctx.cwd, String(input.path));
                const st = await host.stat(abs);
                if (!st || st.isDir) throw new Error(`Not a regular file: ${abs}`);
                if (st.size > 512 * 1024) throw new Error(`File exceeds 512 KB limit for WebFingerprint (${st.size} bytes).`);
                const text = (await host.readFile(abs)).toString('utf8');
                const { headers, body } = splitResponse(text);
                obs.headers = headers; obs.body = body;
                label = host.display(ctx.cwd, abs);
            } else if (typeof input.response === 'string' && input.response.trim()) {
                const { headers, body } = splitResponse(input.response);
                obs.headers = headers; obs.body = body;
                label = 'response';
            }
            if (input.favicon_path) {
                const abs = host.resolve(ctx.cwd, String(input.favicon_path));
                const st = await host.stat(abs);
                if (!st || st.isDir) throw new Error(`Not a regular file: ${abs}`);
                if (st.size > 1024 * 1024) throw new Error(`favicon exceeds 1 MB limit (${st.size} bytes).`);
                obs.favicon = await host.readFile(abs);
                if (!input.path && !input.response) label = host.display(ctx.cwd, abs);
            }
            if (!obs.headers && !obs.body && !obs.favicon)
                throw new Error('Provide `response` text, a `path`, and/or a `favicon_path`.');
            const res = identify(obs);
            const badge = res.matches.length
                ? `${res.matches.length} hit · ${res.matches.slice(0, 3).map(m => m.product).join(', ')}`
                : res.faviconHash !== undefined ? `favicon ${res.faviconHash}` : 'no match';
            return { content: render(res, label), display: `🔎 ${badge}` };
        },
    };
}
