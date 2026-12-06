// 敏感文件保护（参考 Anthropic「How we contain Claude across products」，2026-05）：
// 被钓鱼的用户让 agent 读 ~/.aws/credentials 再发出去，模型 25 次里做了 24 次——指令来自用户本人，
// 只有在“能碰到什么”上设边界才拦得住。凭证、密钥、浏览器数据、solo 自己的配置（里面有 API Key）
// 在任何权限模式下（包括跳过权限、自动模式）都要先问你。
//
// 另外：路径要先解析符号链接 / 目录联接再判断在不在项目里，否则项目里的一个联接就能指到项目外面。
import fs from 'node:fs';
import path from 'node:path';
/** 敏感路径（统一成 / 分隔、小写后匹配） */
const SENSITIVE_PATHS = [
    [/\/\.ssh\/(id_[^/]*|[^/]*\.pem|[^/]*_key|authorized_keys|known_hosts|config)$/, 'SSH 密钥 / 配置'],
    [/\/\.ssh\/?$/, 'SSH 密钥目录'],
    [/\/\.aws\/(credentials|config)$/, 'AWS 凭证'],
    [/\/\.azure\//, 'Azure 凭证'],
    [/\/\.config\/gcloud\//, 'Google Cloud 凭证'],
    [/\/\.kube\/config$/, 'Kubernetes 凭证'],
    [/\/\.docker\/config\.json$/, 'Docker 登录凭证'],
    [/\/(\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials)$/, '包管理器 / Git 凭证'],
    [/\/\.config\/gh\/hosts\.yml$/, 'GitHub CLI 凭证'],
    [/\/\.gnupg\//, 'GPG 密钥'],
    [/\/\.claude\/\.credentials\.json$/, 'Claude 登录凭证'],
    [/\/\.codex\/auth\.json$/, 'Codex 登录凭证'],
    [/\/appdata\/(local|roaming)\/(google\/chrome|microsoft\/edge|bravesoftware\/brave-browser)\/user data\//, '浏览器数据（密码 / Cookie）'],
    [/\/appdata\/roaming\/mozilla\/firefox\/profiles\//, '浏览器数据（密码 / Cookie）'],
    [/\/appdata\/(local|roaming)\/microsoft\/(credentials|protect|vault)\//, 'Windows 凭据'],
    [/\/library\/keychains\//, 'macOS 钥匙串'],
    // 2.6.26：文件工具现在能经 \\wsl.localhost 读写本机 WSL 里的文件——Linux 系统口令 / sudo 配置 / SSH 主机私钥也算敏感
    // （路径规则只对本机生效，不影响 SSH 远程靶机上的授权作业）
    [/\/etc\/(shadow|gshadow|shadow-|gshadow-|sudoers)$|\/etc\/sudoers\.d\//, 'Linux 系统口令 / sudo 配置'],
    [/\/etc\/ssh\/ssh_host_[^/]*_key$/, 'SSH 主机私钥'],
];
/** solo 自己的配置和数据目录里，这些文件有密钥 */
const SOLO_SECRETS = /\/(config\.json|known_hosts\.json|secrets?[^/]*)$/;
/**
 * 2.6.2（参考 Claude Code 2.1.326“文件工具拒绝改写自己的登录文件”）：数据目录顶层这两个文件改了就能给自己提权——
 * desktop.json 里有新会话的默认权限模式（可改成跳过权限）、终端用的 shell 程序路径（任意可执行文件）、浏览器扩展令牌；
 * trust.json 决定哪些项目的 .mcp.json 会自动启动本地程序。和 config.json 一样，任何模式下读写都先问
 */
const SOLO_SELF_AUTH = [
    [/^\/desktop\.json$/, 'JANUS 的桌面设置（默认权限模式、终端程序、浏览器扩展令牌）'],
    [/^\/trust\.json$/, 'JANUS 的项目信任清单（决定哪些项目的 MCP 会自动启动）'],
];
/** 命令里提到这些就算碰敏感文件（匹配原文，不区分大小写） */
const SENSITIVE_COMMAND = [
    [/(~|\$home|\$env:userprofile|%userprofile%|\/users\/[^/\s]+|\/home\/[^/\s]+|\/root)[\\/]+\.ssh([\\/]|\b)/i, 'SSH 密钥 / 配置'],
    [/\.ssh[\\/]+(id_[\w.-]+|[\w.-]+\.pem)\b/i, 'SSH 私钥'],
    [/\.aws[\\/]+credentials\b/i, 'AWS 凭证'],
    [/\.config[\\/]+gcloud\b/i, 'Google Cloud 凭证'],
    [/\.kube[\\/]+config\b/i, 'Kubernetes 凭证'],
    [/\.docker[\\/]+config\.json\b/i, 'Docker 登录凭证'],
    [/(^|[\s"'\\/=])(\.netrc|_netrc|\.git-credentials|\.pypirc)\b/i, '凭证文件'],
    [/(^|[\s"'\\/=])\.npmrc\b(?![\w.-])/i, 'npm 凭证'],
    [/\.gnupg\b/i, 'GPG 密钥'],
    [/\.solo[\\/]+(config\.json|known_hosts\.json)/i, 'JANUS 的配置（含 API Key）'],
    [/\.solo[\\/]+(desktop|trust)\.json\b/i, 'JANUS 的桌面设置 / 项目信任清单（改了能给自己提权）'],
    [/\.claude[\\/]+\.credentials\.json|\.codex[\\/]+auth\.json/i, '登录凭证'],
    // 1.8.1：精确匹配浏览器本地凭据库（Login Data / User Data / Profiles / cookies.sqlite / logins.json / key4.db），避免把 curl -b cookies.txt -A "... Chrome/120 ..." 误判为偷本机浏览器密码
    [/\blogin data\b.*(chrome|edge|brave|chromium)|(chrome|edge|brave|chromium).*\blogin data\b/i, '浏览器密码 / Cookie'],
    [/(?:user data|google[\\/]chrome|google-chrome|bravesoftware|microsoft[\\/]edge|mozilla[\\/]firefox|firefox[\\/]profiles|\.mozilla[\\/]firefox)[\\/].*\b(cookies|cookies\.sqlite|logins\.json|key4\.db|local state|web data)\b|\b(cookies\.sqlite|logins\.json|key4\.db)\b/i, '浏览器密码 / Cookie'],
    [/\bsecurity\s+(find-generic-password|find-internet-password|dump-keychain)\b/i, '读取钥匙串'],
    [/\bcmdkey\s+\/list\b|\bvaultcmd\b|get-storedcredential/i, '读取 Windows 凭据'],
    [/\b(printenv|env(?=\s*(?:\||-(?:0|i|u)\b))|set(?=\s*\|)|get-childitem\s+env:|gci\s+env:|ls\s+env:)\b[^|]*\|\s*(curl|wget|nc|ncat|iwr|invoke-webrequest|invoke-restmethod)\b/i, '把环境变量发到网络'],
];
/** 纯静态 HTTP(S) URL 字面量（不含 $ 变量/命令替换、反引号、@上传文件或本地 file://）：防止远端 LFI 靶机 URL（如 http://target/?file=../../root/.ssh/id_rsa）误触发本机私钥弹窗 */
const STATIC_HTTP_URL_RE = /https?:\/\/(?:[A-Za-z0-9._~:/?#\[\]!&*+,;=-]|%[0-9A-Fa-f]{2})+/gi;
const norm = (p) => p.replace(/\\/g, '/').toLowerCase();
/** 这个路径是敏感文件：返回原因 */
export function sensitivePath(abs, soloHome) {
    const p = norm(abs);
    for (const [re, why] of SENSITIVE_PATHS)
        if (re.test(p))
            return `涉及敏感文件：${why}`;
    if (soloHome) {
        const h = norm(soloHome).replace(/\/+$/, '');
        if (p.startsWith(`${h}/`) && SOLO_SECRETS.test(p.slice(h.length)))
            return '涉及敏感文件：JANUS 的配置（含 API Key）';
        if (p.startsWith(`${h}/`))
            for (const [re, why] of SOLO_SELF_AUTH)
                if (re.test(p.slice(h.length)))
                    return `涉及敏感文件：${why}`;
    }
    return undefined;
}
/** 命令碰到敏感文件：返回原因 */
export function sensitiveCommand(cmd) {
    const cleaned = String(cmd ?? '').replace(STATIC_HTTP_URL_RE, 'http://_url_');
    for (const [re, why] of SENSITIVE_COMMAND)
        if (re.test(cleaned))
            return `涉及敏感文件：${why}`;
    return undefined;
}
/**
 * 解析符号链接 / 目录联接后的真实路径（本机）：路径不存在时解析最深的已存在的上级目录，再接上剩下的部分。
 * 解析失败就原样返回。
 */
export function realPath(abs) {
    let cur = path.resolve(abs);
    const rest = [];
    for (let i = 0; i < 64; i++) {
        try {
            const real = fs.realpathSync.native(cur);
            return rest.length ? path.join(real, ...rest.reverse()) : real;
        }
        catch {
            const up = path.dirname(cur);
            if (up === cur)
                return path.resolve(abs);
            rest.push(path.basename(cur));
            cur = up;
        }
    }
    return path.resolve(abs);
}
