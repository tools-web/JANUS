// 发给模型前给密钥打码：工具输出里的私钥、常见格式的 API Key / Token、配置里 password=… 这类值换成占位。
// 界面上你看到的还是原样；只影响发给模型服务的内容。可以在 设置 → 权限 里关掉。
// 规则偏保守：只认明确的格式，或者名字像密钥、值又像随机串的赋值，避免把普通代码打码。
const MASK = (n) => `‹redacted ${n} chars›`;
// HTTP 标头及带引号的日志字段。仅横向空白，不能把下一行误认成凭据。
const AUTH_HEADER = /((?:^|[\s>"'{,])(?:Proxy-)?Authorization["']?[ \t]*:[ \t]*["']?(?:Bearer|Basic)[ \t]+)([A-Za-z0-9._~+\/-]+=*)(?=$|[\s"',;}\]])/gi;
// Only match userinfo inside an HTTP(S) authority, never a path, query or fragment.
// Work on the original string: URL serialization would normalize unrelated log text.
const URL_PASSWORD = /\b(https?:\/\/[^\s\\/?#@:<>"`]*:)([^\s\\/?#@<>"`]+)@(?=[\w\[\u0080-\uFFFF])/gi;
/** 明确格式的密钥 */
const TOKENS = [
    /\bsk-ant-[A-Za-z0-9_-]{20,}/g, // Anthropic
    /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g, // OpenAI / DeepSeek / Moonshot 等
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g, // GitHub
    /\bgithub_pat_[A-Za-z0-9_]{60,}/g,
    /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab
    /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
    /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google
    /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
    /\bhf_[A-Za-z0-9]{30,}\b/g, // Hugging Face
    /\b[0-9a-f]{32}\.[A-Za-z0-9]{16}\b/g, // 智谱
    /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
];
// A key must have exactly one matching END with no nested BEGIN. Scan once;
// ambiguous boundaries return null so no fragment is accidentally released.
const KEY_MARKER = /-----(BEGIN|END) ([A-Z0-9 ]{0,40})PRIVATE KEY-----/g;
function maskPrivateKeys(text, onMask) {
    if (!text.includes('PRIVATE KEY-----')) return text;
    let open=null, start=0, last=0, out='';
    KEY_MARKER.lastIndex=0;
    for (let m; (m=KEY_MARKER.exec(text));) {
        if (m[1]==='BEGIN') {
            if (open!==null) return null;
            open=m[2]; start=m.index;
        } else if (open!==null) {
            if (open!==m[2]) return null;
            out+=text.slice(last,start)+onMask(KEY_MARKER.lastIndex-start);
            last=KEY_MARKER.lastIndex; open=null;
        }
    }
    return open!==null ? null : last ? out+text.slice(last) : text;
}
/**
 * 名字以这些词结尾才算（tokenizer、max_tokens、token_url 不算）。
 * 0.99.45：名字只能从一串标识符字符的开头起算（前面不是字母数字 _ . -）。以前没有这条，一长串字母
 * （base64、压缩过的 JS）的每个位置都会吃到串尾再回退 —— 平方级：80KB 要 5 秒，工具结果发给云端模型前整段卡住。
 */
const SECRET_NAME = '(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]*(?:api[_-]?key|secret(?:[_-]?key)?|token|passw(?:or)?d|passwd|pwd|credentials?|private[_-]?key|access[_-]?key(?:[_-]?id)?|auth[_-]?key)';
/** .env / ini / yaml 风格：一行开头就是 NAME=value 或 name: value */
// Limit indentation to this line: multiline ^ already retries at each line start.
const ENV_LINE = new RegExp(`^([^\\S\\r\\n\\u2028\\u2029]*(?:export\\s+)?${SECRET_NAME}\\s*[=:]\\s*)(["']?)([^\\s"'#]+)\\2`, 'gim');
/** 代码 / JSON 里带引号的值："apiKey": "…"、password = '…' */
const QUOTED = new RegExp(`(["']?${SECRET_NAME}["']?\\s*[:=]\\s*)(["'])([^"'\\s]{8,})\\2`, 'gi');
/** 值看起来像真的密钥（不是占位、变量引用、代码表达式） */
function looksSecret(v) {
    if (v.length < 8 || v.startsWith('‹redacted'))
        return false;
    if (/^(true|false|null|none|undefined|required|optional|string|number|bearer|basic)$/i.test(v))
        return false;
    if (/^(your|example|changeme|change_me|placeholder|xxx|\*\*\*|<|\$|%|\{)/i.test(v))
        return false;
    if (/[(){}[\]<>]/.test(v) || /^(process|os|env|import|self|this|config|settings|args|req|request|ctx)\./i.test(v))
        return false;
    // 网址、路径
    if (/^[a-z][\w+.-]*:\/\//i.test(v) || /^[./~\\]/.test(v) || /^[A-Za-z]:[\\/]/.test(v))
        return false;
    // 像随机串：字母和数字都有，或者够长
    return (/[A-Za-z]/.test(v) && /\d/.test(v)) || v.length >= 20;
}
/** 打码；返回新文字和打码的个数 */
export function redactSecrets(text, { incompleteKeyText='‹redacted incomplete private key›' } = {}) {
    if (text.length < 8)
        return { text, count: 0 };
    let count = 0;
    let s = maskPrivateKeys(text, len => {
        count++;
        return `‹redacted private key, ${len} chars›`;
    });
    if (s===null) return { text:incompleteKeyText, count:1 };
    // 先处理整个凭据；即使它同时是 JWT 或已知服务的 token，也只计数一次。
    s = s.replace(URL_PASSWORD, (_match, head, password) => {
        count++;
        return head + MASK(password.length) + '@';
    });
    s = s.replace(AUTH_HEADER, (_match, head, value) => {
        count++;
        return head + MASK(value.length);
    });
    for (const re of TOKENS) {
        s = s.replace(re, m => {
            count++;
            return MASK(m.length);
        });
    }
    const assign = (_m, head, q, v) => {
        if (!looksSecret(v))
            return `${head}${q}${v}${q}`;
        count++;
        return `${head}${q}${MASK(v.length)}${q}`;
    };
    s = s.replace(ENV_LINE, assign).replace(QUOTED, assign);
    return { text: s, count };
}
export const REDACT_NOTE = (n) => `\n\n[${n} secret value(s) were masked as ‹redacted …› before being sent to you. Do not copy masked text into Edit old_string or into commands; if a task really needs the secret, ask the user.]`;
