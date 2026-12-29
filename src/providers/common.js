import { imageSize } from '../image-fit.js';
/** 不能看图的模型收到图片时换成这句话 */
export const NO_IMAGE = '[图片已省略，当前模型未收到图像。不要猜测画面、坐标或操作结果。电脑操作可用 Computer 的 list_windows、ui_tree 核对目标控件，避免重复执行已有回执的动作。网页可用 Browser snapshot。只有明确提供本地图片路径时才用 OcrRead 读取文件。]';
export const emptyUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

// 内部实现说明
// 工具输出 / 摘要 / 标签到处用 .slice 截断，截断点落在 emoji（或 𠮷 这类扩展汉字）的两半之间就留下孤立代理项；
// 内部实现说明
// 发送前统一把孤立代理项换成 U+FFFD。快路径：整段请求里没有 \ud8xx–\udfxx 转义就原样返回（绝大多数请求零额外开销）。
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const toWellFormed = typeof String.prototype.toWellFormed === 'function'
    ? (s) => (s.isWellFormed() ? s : s.toWellFormed())
    : (s) => s.replace(LONE_SURROGATE, '�');
function wellFormedDeep(v) {
    if (typeof v === 'string') return toWellFormed(v);
    if (Array.isArray(v)) return v.map(wellFormedDeep);
    if (v && typeof v === 'object') {
        if (typeof v.toJSON === 'function') return wellFormedDeep(v.toJSON());
        const o = {};
        for (const k of Object.keys(v)) o[toWellFormed(k)] = wellFormedDeep(v[k]);
        return o;
    }
    return v;
}
/** 发给模型服务前序列化请求体：保证没有孤立代理项（见上） */
export function wellFormedJSON(body) {
    const text = JSON.stringify(body);
    if (!/\\ud[89a-f][0-9a-f]{2}/i.test(text)) return text;
    return JSON.stringify(wellFormedDeep(body));
}
/** 内部实现说明 */
export function parseRateLimit(headers) {
    if (!headers?.get)
        return null;
    const num = (v) => {
        const n = v == null || v === '' ? NaN : Number(v);
        return Number.isFinite(n) ? n : null;
    };
    const pick = (...names) => {
        for (const n of names) {
            const v = headers.get(n);
            if (v != null && v !== '')
                return v;
        }
        return null;
    };
    const win = (kind) => {
        const limit = num(pick(`anthropic-ratelimit-${kind}-limit`, `x-ratelimit-limit-${kind}`));
        const remaining = num(pick(`anthropic-ratelimit-${kind}-remaining`, `x-ratelimit-remaining-${kind}`));
        const reset = pick(`anthropic-ratelimit-${kind}-reset`, `x-ratelimit-reset-${kind}`);
        return limit != null && remaining != null ? { limit, remaining, reset } : undefined;
    };
    const out = {};
    const requests = win('requests');
    const tokens = win('tokens') ?? win('input-tokens');
    if (requests)
        out.requests = requests;
    if (tokens)
        out.tokens = tokens;
    return Object.keys(out).length ? { ...out, at: Date.now() } : null;
}
export class ApiError extends Error {
    status;
    retryable;
    retryAfterMs;
    category;
    code;
    requestId;
    constructor(message, status = 0, retryable = false, retryAfterMs) {
        super(message);
        this.status = status;
        this.retryable = retryable;
        this.retryAfterMs = retryAfterMs;
    }
}
/** dsh 规范：支持数字秒与 HTTP-date 两种 Retry-After 头 */
export function parseRetryAfterMs(headers) {
    const raw = headers?.get?.('retry-after');
    if (raw == null || raw === '')
        return undefined;
    const s = String(raw).trim();
    const delay = /^\d+(?:\.\d+)?$/.test(s) ? Number(s) * 1000 : Date.parse(s) - Date.now();
    return Number.isFinite(delay) && delay > 0 ? delay : undefined;
}
/** dsh 规范：模型返回 0 内容块的退化完成（EMPTY_RESPONSE），可透明重试且不污染对话历史 */
export function emptyResponseError(providerName = '模型服务') {
    const err = new ApiError(`${providerName} 返回了空回复（未包含任何文本或工具调用），正在自动重试`, 0, true);
    err.code = 'EMPTY_RESPONSE';
    return err;
}
const RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);
/** 网络错误码（Node 的 EXXX 和 Electron/Chromium 的 net::ERR_*）→ 中文原因，让报错说人话 */
const NET_MSG = [
    [/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ENETUNREACH|ENETDOWN/i, '网络断了或切换了网络'],
    [/ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/i, '域名解析失败（DNS 问题，或 baseURL 写错了）'],
    [/ERR_CONNECTION_REFUSED|ECONNREFUSED/i, '连接被拒绝（服务没开，或地址 / 端口不对）'],
    [/ERR_(CONNECTION_)?TIMED_OUT|ETIMEDOUT/i, '连接超时（网络慢或服务无响应）'],
    [/ERR_PROXY|ERR_TUNNEL/i, '代理出问题（检查系统代理 / HTTPS_PROXY）'],
    [/ERR_SSL_BAD_RECORD_MAC|ERR_SSL_DECRYPTION_FAILED|ERR_SSL_PROTOCOL_ERROR|ERR_SSL_EOF_ERROR|ERR_SSL_UNEXPECTED_EOF|ERR_HTTP2_PROTOCOL_ERROR|ERR_QUIC_PROTOCOL_ERROR|SEC_E_MESSAGE_ALTERED|0x8009030f|bad record mac|unexpected eof while reading/i, 'TLS / HTTP2 传输帧异常（多路高并发连接复用或本地代理节点抖动）'],
    [/ERR_CERT|ERR_SSL|certificate|EPROTO|schannel/i, '证书 / SSL 握手失败（系统时间不对，或被中间人代理拦截）'],
    [/ERR_CONNECTION_RESET|ECONNRESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_ABORTED|ERR_EMPTY_RESPONSE|socket hang up|terminated|UND_ERR/i, '连接被中断（网络不稳 / 服务端断开 / 代理问题）'],
];
export function netReason(s) {
    const str = String(s ?? '');
    for (const [re, msg] of NET_MSG)
        if (re.test(str))
            return msg;
    return '';
}
/** 把一个网络错误码串判定为“可重试的网络问题” */
const NET_RE = /ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|ENETDOWN|EPIPE|UND_ERR|socket|terminated|net::ERR_|ERR_SSL_BAD_RECORD_MAC|ERR_SSL_DECRYPTION_FAILED|ERR_SSL_PROTOCOL_ERROR|ERR_SSL_EOF_ERROR|ERR_SSL_UNEXPECTED_EOF|SEC_E_MESSAGE_ALTERED|0x8009030f|bad record mac|unexpected eof while reading|ERR_CONNECTION|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_TIMED_OUT|ERR_ADDRESS_UNREACHABLE|ERR_EMPTY_RESPONSE|ERR_PROXY|ERR_TUNNEL|ERR_HTTP2|ERR_QUIC/i;
/** HTTP and streamed provider failures share account/policy classification. */
/**
 * 模型服务的“请求太长 / 超出上下文”报错。0.99.38 补上：GLM 1261 “Prompt too long”（以前只认 “prompt is too long”）、
 * “Prompt 超长”、LM Studio “…greater than the context length” / “context length of only N”、
 * llama.cpp “exceeds the available context size”（exceed_context_size_error）、“context size has been exceeded”。
 */
export const CONTEXT_OVERFLOW_RE = /prompt (?:is )?too long|prompt_too_long|prompt\s*超长|context[_ -]?(?:length|window)[_ -]?(?:exceed|overflow|limit)|maximum context|context window|too many (?:input )?tokens|(?:input|prompt|request|messages?) (?:is |are )?too (?:long|large) for (?:(?:this|the) )?(?:model(?:'s)? )?(?:context|model)|input length|exceed\w* (?:the )?(?:model'?s? )?(?:max\w*|context)|exceeds? the available context|exceed_context_size|context size (?:has been |is )?exceeded|greater than the context length|context length of only|token limit|reduce the length|上下文.{0,8}(?:超|过长|长度|限制)|超出.{0,10}(?:长度|上下文|限制)|长度超(?:过|出)|输入.{0,6}(?:超长|过长|太长)/i;
export function errorFromProvider(detail, status = 0, { retryable = RETRY_STATUS.has(status), retryAfterMs, prefix = status ? `HTTP ${status}: ` : '' } = {}) {
    const error = detail?.error ?? detail;
    const code = [error?.code, error?.type, detail?.code, detail?.type].filter(v => typeof v === 'string').join(' ').replace(/[\s-]+/g, '_');
    const raw = typeof error === 'string' ? error : error?.message ?? detail?.message ?? detail?.detail ?? error?.code ?? error?.type ?? JSON.stringify(detail);
    const msg = String(raw ?? '模型服务请求失败').slice(0, 1000);
    const signature = `${code} ${msg}`;
    const glm = glmBusinessError(error, detail, msg);
    const ds = !glm ? deepseekBusinessError(error, detail, msg, status) : undefined;
    const balance = glm ? glm.kind === 'balance' : ds ? ds.kind === 'balance' : status === 402 || /insufficient[_\s-]*(?:account[_\s-]*)?(?:balance|credits?|funds)|credit_balance_too_low|(?:balance|credits?|funds).{0,35}(?:insufficient|exhausted|depleted)|out[_\s-]+of[_\s-]+(?:credits?|budget)|余额.{0,12}(?:不足|耗尽|用完)|欠费/i.test(signature);
    const shortWindow = /\b(?:per[\s_-]*(?:second|minute)|RPM|TPM)\b|每秒|每分钟/i.test(msg);
    const accountQuota = /(?:^|_)(?:insufficient_quota|billing_hard_limit_reached)(?:_|$)/i.test(code);
    const genericQuota = /(?:^|_)(?:quota_exceeded|quota_exhausted|usage_limit_reached)(?:_|$)/i.test(code);
    const longWindow = /\b(?:weekly|monthly|daily|annual|yearly|account|billing|subscription|plan)\b|(?:本|每|当)[周月年日天]/i.test(msg);
    const exhausted = /exceed|exhaust|reach|deplet|used[ _-]*up|用完|耗尽|用尽|超出|已达|不足/i.test(msg);
    const auth = glm?.kind === 'auth';
    const quota = glm ? glm.kind === 'quota' : accountQuota || (!shortWindow && (genericQuota || (longWindow && exhausted && /limit|quota|usage|配额|额度|用量|限额|上限/i.test(msg))
        || /quota.{0,80}(?:exceed|exhaust|deplet|insufficient|used[ _-]*up)|(?:exceed|exhaust|insufficient).{0,80}quota|(?:配额|额度).{0,30}(?:不足|用完|耗尽|用尽|超出|已达)/i.test(msg)));
    // 内部实现说明
    const sensitive = !glm && (/敏感|不安全|违规|系统检测到|风控|内容安全|审核不通过|content[_\s-]?(policy|filter|moderation|refused|safety)|safety[_\s-]?(filter|policy|system)|risk[_\s-]?control|(?<!fair )usage[_\s-]?polic|invalid_prompt|flagged as (?:potentially )?violating|unsafe or sensitive|(?:cyber|bio(?:logical)?)[_\s-]?(?:policy|safety|risk|misuse)/i.test(signature)
        || /(?:^|_)(?:cyber|bio)(?:_|$)/i.test(code)); // 错误码就是 cyber / bio（只看错误码，免得正文里的普通词误判）
    const providerTransient = /(?:^|_)(?:rate_limit_error|overloaded_error|api_error|server_error)(?:_|$)/i.test(code);
    const blocked = balance || quota || sensitive || auth;
    // 0.99.38：上下文超限重发多少次都一样（LM Studio 还会包成 HTTP 500）—— 不重试，交给上层压缩后再发
    const overflow = CONTEXT_OVERFLOW_RE.test(msg) && !/rate.?limit|too many requests/i.test(msg);
    const canRetry = !blocked && !overflow && (retryable || providerTransient) && (status === 0 || RETRY_STATUS.has(status) || providerTransient);
    const hint = glm
        ? `（${glm.hint}${glm.resetAt ? `；额度会在 ${glm.resetAt} 恢复` : ''}。本次不会自动重试）`
        : ds
            ? `（${ds.hint}${ds.retryable ? '——稍等自动重试' : '。本次不会自动重试'}）`
        : balance
        ? '（账户余额不足；请在服务控制台核对余额和账单，本次不会自动重试）'
        : quota
            ? '（账户或套餐额度已耗尽；请核对用量及重置时间，本次不会自动重试）'
            : sensitive
                ? '（请求被服务方安全策略拒绝；请查看返回原因及使用规则，本次不会自动重试）'
                : status === 401 || status === 403
                    ? '（API Key 无效或无权限，请检查已配置的凭据及账户权限）'
                    // 2.6.27：LM Studio 服务开着但没加载模型（它只回英文）
                    : /no models? (?:are )?loaded|model (?:is )?not loaded|please load a model|lms load/i.test(msg)
                        ? '（LM Studio 还没加载模型：在 LM Studio 里加载一个模型（开发者页 / 我的模型），或在终端运行 lms load <模型名>；也可在 LM Studio 设置里打开按需加载 JIT）'
                    : status === 404
                        ? '（地址或模型名不对？检查 baseURL / model）'
                        : status === 413
                            ? '（内容太大，超过了服务端限制——减少附件或贴的内容，或分几次发）'
                            : status === 429
                                ? (canRetry && /overload|过载|繁忙|访问量过大/i.test(msg) ? '（模型服务暂时过载——稍等自动重试）' : canRetry ? `（请求达到服务方速率限制${retryAfterMs > 0 ? `——${Math.ceil(retryAfterMs / 1000)} 秒后自动重试` : '——稍等自动重试'}）` : '（请求达到服务方速率限制；本次未自动重试）')
                                : status === 400 && /image|图片|图像|unsupported|media_type|解析错误|invalid.*(format|image)|format|格式/i.test(msg)
                                    ? '（图片或附件格式不被模型支持 / 解析失败——截图 / 图片请用 png、jpeg、webp、gif；有的模型本身不看图，可选择支持图片的模型）'
                                    : status >= 500
                                        ? (canRetry ? '（模型服务端暂时过载或出错，会自动重试几次；持续失败时请检查服务状态）' : '（模型服务端出错；本次未自动重试）')
                                        : '';
    const result = new ApiError(`${prefix}${msg}${hint}`, status, canRetry, canRetry ? retryAfterMs : undefined);
    result.category = balance ? 'balance' : quota ? 'quota' : auth ? 'auth' : sensitive ? 'policy' : undefined;
    if (glm?.resetAt)
        result.resetAt = glm.resetAt;
    return result;
}
/**
 * 0.99.40：智谱 GLM 的业务错误码（docs.z.ai/api-reference/api-code）。套餐 / 额度 / 余额问题统统是 HTTP 429，
 * 以前 1308（5 小时额度用完——编程套餐最常见）、1309（套餐过期）、1311（套餐不含这个模型）被当成限流反复重试，
 * 1313（公平使用限流）被当成“安全策略拒绝”。错误码要和说明文字对得上才认（别家碰巧用同一个数字不会误判）。
 */
const GLM_CODES = {
    // 0.99.48：买了编程套餐还报 1113，按官方 FAQ（docs.z.ai/devpack/faq）多半是接口地址或模型不对，不是真没钱
    1113: ['balance', '智谱账户余额不足或没有资源包。如果你买的是编程套餐：多半是接口地址或模型不对 —— 套餐要用专用地址（Anthropic 格式 …/api/anthropic，OpenAI 格式 …/api/coding/paas/v4；通用的 …/api/paas/v4 扣的是账户余额），模型只能用套餐里的（目前是 GLM-5.4 / GLM-5.3 / GLM-5.3-Flash）。地址和模型都对，才是真要充值'],
    1308: ['quota', 'GLM 编程套餐这段时间的用量已用完'],
    1309: ['quota', 'GLM 编程套餐已过期，到官网续费后恢复'],
    1310: ['quota', 'GLM 编程套餐本周 / 本月的用量额度已用完'],
    1311: ['quota', '当前 GLM 套餐不包含这个模型，换成套餐里有的模型（在「设置 → 模型服务」里获取模型列表看看）'],
    1313: ['quota', '用量触发了智谱的公平使用限制，请求频率被限，需要到官网提交申请恢复'],
    1314: ['quota', '企业编程套餐已过期，请联系企业管理员'],
    1315: ['quota', '这个 API Key 只能用在企业编程套餐场景，请换对应产品的 Key'],
    1316: ['balance', 'GLM 套餐近 5 小时用量已满，超出部分要扣余额但余额不足'],
    1317: ['balance', 'GLM 套餐近 7 天用量已满，超出部分要扣余额但余额不足'],
    1318: ['quota', 'GLM 套餐近 5 小时用量已满，月度消费上限不允许再额外用量'],
    1319: ['quota', 'GLM 套餐近 7 天用量已满，月度消费上限不允许再额外用量'],
    1320: ['quota', 'GLM 套餐近 5 小时用量已满，月度消费上限不允许再额外用量'],
    1321: ['quota', 'GLM 套餐近 7 天用量已满，月度消费上限不允许再额外用量'],
};
const GLM_TEXT = /usage limit|limit exhausted|resource package|coding plan|subscription plan|fair usage|enterprise|api key is limited|insufficient balance|extra usage|套餐|额度|余额|上限|资源包|重置|过期|公平/i;
/**
 * 内部实现说明
 * “Weekly limit exhausted” 这类说法别家也会用（以前 DeepSeek 等报这句也被说成“GLM 编程套餐…”）。
 */
const GLM_TEXT_ONLY = [
    [/(?:weekly|monthly)[/ ]*(?:monthly )?limit exhausted|每周[\/／]?每月(?:使用|用量)上限/i, ['quota', '套餐本周 / 本月的用量额度已用完']],
    [/usage limit reached for (?:the past )?\d+\s*(?:hour|day)s?|已达到.{0,12}(?:使用|用量)上限|限额将在/i, ['quota', '套餐这段时间的用量额度已用完']],
    [/coding plan.{0,40}expired|套餐.{0,8}已过期/i, ['quota', '编程套餐已过期，续费后恢复']],
    [/subscription plan does not (?:yet )?include access|套餐.{0,10}不包含/i, ['quota', '当前套餐不包含这个模型，换成套餐里有的模型（在「设置 → 模型服务」里获取模型列表看看）']],
];
export function deepseekBusinessError(error, detail, msg, status = 0) {
    const sig = `${error?.code ?? ''} ${error?.type ?? ''} ${detail?.code ?? ''} ${msg ?? ''}`;
    if (status === 402 && /deepseek|insufficient\s+balance/i.test(sig)) {
        return {
            kind: 'balance',
            retryable: false,
            hint: 'DeepSeek 账户余额不足（HTTP 402）：请前往 https://platform.deepseek.com/top_up 充值，或在「设置 → 模型服务」配置备用模型',
        };
    }
    if ((status === 400 || status === 422) && /reasoning_content/i.test(sig)) {
        return {
            kind: 'param',
            retryable: false,
            hint: 'DeepSeek 推理模式要求同一轮工具调用链完整保留 reasoning_content 字段；建议切换为默认 DeepSeek 官方接口或压缩当前历史后重试',
        };
    }
    if (status === 503 && /deepseek|server\s+is\s+busy|overloaded/i.test(sig)) {
        return {
            kind: 'overload',
            retryable: true,
            hint: 'DeepSeek 服务端当前高负载繁忙（HTTP 503）',
        };
    }
    return undefined;
}
export function glmBusinessError(error, detail, msg) {
    const codes = [error?.code, error?.type, detail?.code].map(v => (typeof v === 'number' ? v : /^\d{4}$/.test(String(v ?? '')) ? Number(v) : NaN));
    // 2.37.0：智谱 GLM API Key 失效/被删除（code/type=1000..1004 伴随身份验证失败提示）给出明确排查引导
    const authCode = codes.find(c => c >= 1000 && c <= 1004);
    if (authCode !== undefined && /身份验证失败|token|api.?key|auth|鉴权|密钥|过期/i.test(msg)) {
        return { kind: 'auth', hint: '智谱 GLM API Key 身份验证失败（Key 可能已被删除、禁用、过期或填错），请前往 open.bigmodel.cn/usercenter/apikeys 核对并在「设置 → 模型服务」更新 Key' };
    }
    const code = codes.find(c => GLM_CODES[c]);
    let row = code !== undefined && GLM_TEXT.test(msg) ? GLM_CODES[code] : undefined;
    if (!row && !codes.some(Number.isFinite))
        row = GLM_TEXT_ONLY.find(([re]) => re.test(msg))?.[1];
    if (!row)
        return undefined;
    const resetAt = msg.match(/(?:resets? at|将在|于)\s*`?(\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}(?::\d{2})?)/i)?.[1];
    return { kind: row[0], hint: row[1], ...(resetAt ? { resetAt } : {}) };
}
// 0.99.36：中转站 / 网关 / Cloudflare 回的是 HTML 网页时，以前把整段 HTML 当错误信息显示（“HTTP 524: <!DOCTYPE html>…”）。
const CLOUDFLARE = { 520: '源站返回了未知错误', 521: '源站没有在运行', 522: '连接源站超时', 523: '源站不可达', 524: '源站处理超时（请求太久没返回）', 525: '和源站 SSL 握手失败', 526: '源站证书无效' };
/** body 是网页就返回一句人话（标题 + 主标题 + Cloudflare 说明），否则 null */
export function htmlErrorText(body, status = 0) {
    const s = String(body ?? '');
    if (!/^\s*(?:<!doctype html|<html|<head|<body|<meta|<title)/i.test(s) && !/<\/html>\s*$/i.test(s.slice(-300)))
        return null;
    const clean = (t) => (t ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    const title = clean(s.match(/<title[^>]*>([\s\S]{0,400}?)<\/title>/i)?.[1]);
    const h1 = clean(s.match(/<h1[^>]*>([\s\S]{0,400}?)<\/h1>/i)?.[1]);
    const what = [title, h1 && h1 !== title ? h1 : ''].filter(Boolean).join(' — ') || '（网页没有标题）';
    const cf = /cloudflare/i.test(s) ? `（Cloudflare${CLOUDFLARE[status] ? `：${CLOUDFLARE[status]}` : ''}）` : '';
    return `服务返回的是网页而不是接口数据：${what}${cf}`;
}
export function isHtmlResponse(res) {
    return /text\/html/i.test(res?.headers?.get?.('content-type') ?? '');
}
/** 2xx 却回了网页：几乎一定是接口地址填错（少了 /v1、填成了官网首页）或中转站要登录 —— 直接说，不重试 */
export async function htmlResponseError(res, baseURL = '') {
    let body = '';
    try { body = await res.text(); } catch { }
    const what = htmlErrorText(body, res.status) ?? '服务返回的是网页而不是接口数据';
    const err = new ApiError(`${what}。接口地址多半不对${baseURL ? `（现在是 ${baseURL}）` : ''}：OpenAI 兼容接口一般以 /v1 结尾，例如 https://api.example.com/v1；Anthropic 兼容接口填到 /anthropic 这一级；也可能是中转站要先登录或拦下了请求。到「设置 → 模型服务」改一下再试。`, res.status, false);
    err.code = 'HTML_RESPONSE';
    return err;
}
/** 把非 2xx 响应变成可读错误 */
export async function errorFromResponse(res) {
    let body = '';
    try { body = await res.text(); } catch { }
    let detail = body;
    try { detail = JSON.parse(body); } catch { }
    if (typeof detail === 'string')
        detail = htmlErrorText(body, res.status) ?? (body.length > 600 ? `${body.slice(0, 600)}…` : body);
    const err = errorFromProvider(detail, res.status, { retryAfterMs: parseRetryAfterMs(res.headers) });
    const reqId = res.headers?.get?.('x-deepseek-request-id') ?? res.headers?.get?.('request-id') ?? res.headers?.get?.('x-request-id');
    if (reqId)
        err.requestId = reqId;
    return err;
}
export function isAbort(e, signal) {
    return signal?.aborted || e?.name === 'AbortError';
}
/** Decode errors are recoverable by the agent. A model without vision needs the provider's text-only retry. */
export function isInvalidImageError(e) {
    if (e?.midStream || ['balance', 'quota', 'policy'].includes(e?.category)) return false;
    const msg = String(e?.message ?? e ?? '').slice(0, 2048);
    const status = Number(e?.status || msg.match(/\bHTTP\s*(400|422)\b/i)?.[1]);
    if (status !== 400 && status !== 422) return false;
    if (/unsupported image input|does not support.{0,32}image|not (?:a )?(?:vision|multimodal) model|不支持(?:图片|图像)输入/i.test(msg)) return false;
    return /invalid[_ ]image\b|invalid_image_(?:data|format|base64)|(?:corrupt(?:ed)?|truncated|invalid base64).{0,40}image|image.{0,64}(?:corrupt|truncated|could not be decoded|failed to decode|invalid base64)|(?:failed to decode|cannot decode|unable to process|could not decode) (?:the )?image|(?:图片|图像).{0,16}(?:损坏|无法解码|解码失败)/i.test(msg);
}
/** 服务端因为图片拒绝了请求（模型其实不看图，但能力表标错了）→ 可以剥掉图片重试 */
export function isImageReject(e, includeDecode = false) {
    if (isInvalidImageError(e)) return includeDecode;
    return e instanceof ApiError && (e.status === 400 || e.status === 415 || e.status === 422)
        && !['balance', 'quota', 'policy'].includes(e.category)
        && /image|unsupported.*(image|media|file)|media_type|invalid.*image|vision|multimodal|not.*support.*image/i.test(String(e.message ?? ''));
}
/** 用户附件和工具返回的截图都可能是请求里唯一的图片。不要扫描工具入参或文本。 */
export function hasImages(messages) {
    return Array.isArray(messages) && messages.some(m => Array.isArray(m?.content) && m.content.some(b =>
        b?.type === 'image' || (b?.type === 'tool_result' && Array.isArray(b.content) &&
            b.content.some(part => part?.type === 'image'))));
}
/**
 * 已经向界面输出了内容之后连接断了：不能自动重试（会把同样的内容再输出一遍），
 * 换成不可重试的错误，提示用户让它接着做。
 */
export function midStreamError(e, signal) {
    if (isAbort(e, signal) || (e instanceof ApiError && !e.retryable))
        return e;
    if (e?.code === 'STREAM_REPEAT_LOOP') {
        e.midStream = true;
        e.retryable = false;
        return e;
    }
    const raw = `${e?.cause?.code ?? ''} ${e?.message ?? ''} ${e?.cause?.message ?? ''}`;
    const reason = netReason(raw);
    // 回复输出到一半断了：不能原地重试（会重复输出），交给上层丢弃这半截、整轮重跑。打上标记。
    const err = new ApiError(`${reason || '连接中断'}：回复输出到一半断开了`, e?.status ?? 0, false);
    err.midStream = true;
    err.reason = reason;
    return err;
}
/**
 * 0.99.28：流式退化重复循环熔断器。
 * GLM / DeepSeek / Qwen 等思考模型偶发陷入 <think> 或正文死循环（反复输出同一句话直到打满 32K max_tokens，
 * 表现为“一直思考不动”卡死 5~10 分钟）。这里仅保留 ~2.4KB 滑动尾窗，每 512 字 O(1) 快速检查一次：
 * 连续出现 ≥8 次相同非平凡片段（长度 20~240、去重字符 ≥6，绝不误伤代码/表格/分隔线）即刻熔断重试。
 */
export function createStreamRepeatGuard({ minChars = 2400, checkEvery = 512, minPeriod = 20, maxPeriod = 240, minRepeats = 8 } = {}) {
    const keepLen = maxPeriod * (minRepeats + 2);
    let tail = '';
    let total = 0;
    let sinceCheck = 0;
    return {
        push(chunk) {
            if (!chunk)
                return null;
            const s = String(chunk);
            total += s.length;
            sinceCheck += s.length;
            tail = tail.length + s.length > keepLen ? (tail + s).slice(-keepLen) : tail + s;
            if (total < minChars || sinceCheck < checkEvery)
                return null;
            sinceCheck = 0;
            const len = tail.length;
            const maxP = Math.min(maxPeriod, Math.floor(len / minRepeats));
            const lastCode = tail.charCodeAt(len - 1);
            for (let p = minPeriod; p <= maxP; p++) {
                if (tail.charCodeAt(len - 1 - p) !== lastCode)
                    continue;
                if (tail.charCodeAt(len - p) !== tail.charCodeAt(len - 2 * p))
                    continue;
                const unit = tail.slice(len - p);
                let ok = true;
                for (let k = 2; k <= minRepeats; k++) {
                    if (!tail.startsWith(unit, len - k * p)) {
                        ok = false;
                        break;
                    }
                }
                if (!ok)
                    continue;
                const trimmed = unit.trim();
                if (trimmed.length < 8)
                    continue;
                if (new Set(trimmed).size < 6)
                    continue;
                return trimmed.slice(0, 80);
            }
            return null;
        },
    };
}
export function streamRepeatError(kind, sample, emitted) {
    const label = kind === 'thinking' ? '思考过程' : '回复内容';
    const err = new ApiError(`模型${label}陷入重复循环（“${sample}”），已自动中止${emitted ? '并准备重跑' : '并重试'}`, 0, !emitted);
    err.code = 'STREAM_REPEAT_LOOP';
    err.midStream = Boolean(emitted);
    err.reason = `模型${label}陷入重复循环`;
    return err;
}
/** 网络错误 / 过载自动重试，指数退避 */
export async function withRetry(fn, signal, onRetry, max = 6) {
    for (let attempt = 1;; attempt++) {
        try {
            return await fn();
        }
        catch (e) {
            if (isAbort(e, signal))
                throw e;
            // net.fetch（Electron）把错误码放在 e.message（net::ERR_*），所以 message 也要纳入判定
            const code = `${e?.cause?.code ?? ''} ${e?.cause?.message ?? ''} ${e?.code ?? ''} ${e?.message ?? ''}`;
            const fatal = /bad port|invalid url|unsupported protocol|ERR_INVALID_URL|ERR_UNKNOWN_URL_SCHEME|ERR_DISALLOWED_URL/i.test(code);
            const network = !(e instanceof ApiError) && !fatal && (e instanceof TypeError || NET_RE.test(code));
            const retryable = (e instanceof ApiError && e.retryable) || network;
            // 连接被拒 / 域名解析失败多半是地址配错了，少重试几次，快速报错；EMPTY_RESPONSE 最多透明重试 2 次
            const limit = e?.code === 'EMPTY_RESPONSE'
                ? Math.min(3, max)
                : /ECONNREFUSED|ENOTFOUND|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED/i.test(code) ? 2 : max;
            if (!retryable || attempt >= limit) {
                if ((network || fatal) && !(e instanceof ApiError)) {
                    const reason = netReason(code);
                    const addrWrong = fatal || /ECONNREFUSED|ENOTFOUND|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED/i.test(code);
                    const hint = addrWrong ? '（检查 baseURL 是否正确、服务是否启动）' : reason.includes('代理') || reason.includes('证书') ? '' : '（网络不稳可稍后重试；需要代理就设置 HTTPS_PROXY 环境变量）';
                    throw new ApiError(`${reason || '网络错误'}：${(e?.cause?.code || e?.cause?.message || e.message || '').slice(0, 120)}${hint}`, 0, !addrWrong);
                }
                throw e;
            }
            const baseWait = e.retryAfterMs ?? Math.min(500 * 2 ** (attempt - 1), 30000);
            // 0.99.54：加宽退避随机抖动（0.75x ~ 1.35x），打散 10+ 并发子 Agent 断线后的齐步重试洪峰
            const jitter = e.retryAfterMs != null ? 0 : baseWait * (0.75 + Math.random() * 0.6) - baseWait;
            const wait = Math.max(0, Math.min(Math.round(baseWait + jitter), 30000));
            // 2.6.27：网络错误的 e.message 只是笼统的 "fetch failed"（真正原因在 e.cause.code）——重试期间的状态要说清是哪种失败
            const why = network && !(e instanceof ApiError)
                ? `${netReason(code) || '网络错误'}${e?.cause?.code ? `：${e.cause.code}` : ''}`
                : e.message;
            onRetry?.(attempt, wait, why);
            await sleep(wait, signal);
        }
    }
}
export function sleep(ms, signal) {
    if (signal?.aborted)
        return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(t);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        };
        const t = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
function abortErr() {
    return Object.assign(new Error('aborted'), { name: 'AbortError' });
}
/**
 * 0.99.28：给模型 API 的 fetch() 响应头等待加超时（TTFB / 半开 TCP / 网关卡死防护）。
 * 以前 idleMs 只在收到响应头、开始读 SSE 流之后才生效；上游接受连接后迟迟不发响应头（过载 / 代理半开连接），
 * Electron net.fetch 会无限挂在“思考中”。超时后抛出可重试 ApiError，交给 withRetry 自动重试或切备用模型。
 * 本机模型（timeoutMs = 0）不设限，免得长上下文 prefill 误触发超时。
 */
export async function fetchWithTimeout(url, init = {}, { timeoutMs = 0, signal, label = '模型服务' } = {}) {
    const callerSignal = signal ?? init.signal;
    if (callerSignal?.aborted)
        throw abortErr();
    if (!(timeoutMs > 0))
        return fetch(url, callerSignal ? { ...init, signal: callerSignal } : init);
    const timeoutAc = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        timeoutAc.abort();
    }, timeoutMs);
    timer.unref?.();
    let fetchSignal;
    let fallbackCleanup;
    if (callerSignal && typeof AbortSignal.any === 'function') {
        fetchSignal = AbortSignal.any([callerSignal, timeoutAc.signal]);
    }
    else if (callerSignal) {
        const linked = new AbortController();
        const fwd = () => linked.abort();
        callerSignal.addEventListener('abort', fwd, { once: true });
        timeoutAc.signal.addEventListener('abort', fwd, { once: true });
        fetchSignal = linked.signal;
        fallbackCleanup = () => timeoutAc.signal.removeEventListener('abort', fwd);
    }
    else {
        fetchSignal = timeoutAc.signal;
    }
    try {
        return await fetch(url, { ...init, signal: fetchSignal });
    }
    catch (e) {
        if (timedOut && !callerSignal?.aborted)
            throw new ApiError(`连接超时：${label}超过 ${Math.round(timeoutMs / 1000)} 秒未返回响应，正在自动重试`, 0, true);
        throw e;
    }
    finally {
        clearTimeout(timer);
        fallbackCleanup?.();
    }
}
/**
 * 0.99.45：SSE 按空行切块（增量）。以前每来一段都把攒下的全部内容重做一遍 \r\n 替换、再从头找空行 ——
 * 单个事件很大时（中转把几 MB 的工具参数一次发来、MCP 的大结果）是平方级：20MB 按 16KB 到达要 6 秒，卡住主进程。
 * 现在只处理新到的那段。顺带修：\r 和 \n 正好拆在两段里时以前会多出一个空行（多行 data 的事件被切成两个）。
 * 返回 feed(text) → 这段凑齐的原始事件块（不含结尾空行）；feed.rest() → 还没凑齐的尾巴。
 */
export function sseSplitter() {
    // 没凑齐的部分存成几段、凑齐一个事件才拼一次（攒成一个长字符串再 indexOf，V8 每次都要把它压平 —— 照样平方级）
    let parts = [];
    let tail = ''; // 没凑齐部分的最后一个字符
    let carry = '';
    const feed = (text) => {
        let t = carry + text;
        carry = t.endsWith('\r') ? '\r' : '';
        if (carry)
            t = t.slice(0, -1);
        t = t.replace(/\r\n?/g, '\n');
        const out = [];
        let start = 0;
        if (tail === '\n' && t[0] === '\n') { // 空行正好跨在两段之间
            const raw = parts.join('');
            out.push(raw.slice(0, -1));
            parts = [];
            tail = '';
            start = 1;
        }
        for (let i; (i = t.indexOf('\n\n', start)) >= 0; start = i + 2) {
            parts.push(t.slice(start, i));
            out.push(parts.join(''));
            parts = [];
            tail = '';
        }
        if (start < t.length) {
            parts.push(start ? t.slice(start) : t);
            tail = t[t.length - 1];
        }
        return out;
    };
    feed.rest = () => parts.join('') + (carry ? '\n' : '');
    return feed;
}
function parseSseBlock(raw) {
    let event;
    const data = [];
    for (const line of raw.split('\n')) {
        if (line.startsWith('event:'))
            event = line.slice(6).trim();
        else if (line.startsWith('data:'))
            data.push(line.slice(5).replace(/^ /, ''));
    }
    return data.length ? { event, data: data.join('\n') } : null;
}
function readChunk(reader, signal, idleMs) {
    if (signal?.aborted)
        return Promise.reject(abortErr());
    return new Promise((resolve, reject) => {
        let timer;
        let done = false;
        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = () => {
            if (done)
                return;
            done = true;
            cleanup();
            void reader.cancel().catch(() => { });
            reject(abortErr());
        };
        if (idleMs > 0) {
            timer = setTimeout(() => {
                if (done)
                    return;
                done = true;
                cleanup();
                void reader.cancel().catch(() => { });
                reject(new ApiError(`连接超时：流式输出超过 ${Math.round(idleMs / 1000)} 秒无响应`, 0, true));
            }, idleMs);
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        reader.read().then(r => {
            if (done)
                return;
            done = true;
            cleanup();
            resolve(r);
        }, e => {
            if (done)
                return;
            done = true;
            cleanup();
            reject(e);
        });
    });
}
/** 解析 Server-Sent Events 流（0.99.28：区分有效数据与 :keep-alive/ping 心跳，防止上游只发心跳永远绕过 idleMs 超时） */
export async function* sse(res, signal, { idleMs = 0, isKeepAlive } = {}) {
    if (!res.body)
        return;
    const reader = res.body.getReader();
    // 打断时主动取消读取：不依赖 fetch 实现是否支持 signal（桌面端用的是 Chromium 网络栈）
    const onAbort = () => void reader.cancel().catch(() => { });
    if (signal?.aborted) {
        onAbort();
        reader.releaseLock();
        throw abortErr();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    const dec = new TextDecoder();
    const split = sseSplitter();
    let lastProgressAt = Date.now();
    try {
        for (;;) {
            const waitMs = idleMs > 0 ? Math.max(50, idleMs - (Date.now() - lastProgressAt)) : 0;
            const { value, done } = await readChunk(reader, signal, waitMs);
            if (signal?.aborted)
                throw abortErr();
            if (done)
                break;
            let gotProgress = false;
            for (const raw of split(dec.decode(value, { stream: true }))) {
                const parsed = parseSseBlock(raw);
                if (parsed) {
                    if (!isKeepAlive?.(parsed)) {
                        gotProgress = true;
                        lastProgressAt = Date.now();
                    }
                    yield parsed;
                }
            }
            if (!gotProgress && idleMs > 0 && Date.now() - lastProgressAt >= idleMs) {
                void reader.cancel().catch(() => { });
                throw new ApiError(`连接超时：模型服务超过 ${Math.round(idleMs / 1000)} 秒只返回心跳、无实际输出`, 0, true);
            }
        }
        const tail = dec.decode();
        const lastBlocks = tail ? split(tail) : [];
        for (const raw of lastBlocks) {
            const parsed = parseSseBlock(raw);
            if (parsed)
                yield parsed;
        }
        const buf = split.rest();
        // 部分兼容端点在最后一个 data: [DONE]\n 后直接 EOF，未补第二个换行；冲刷尾部缓冲避免误判未完成
        if (buf.trim()) {
            for (const raw of buf.split('\n\n')) {
                const parsed = parseSseBlock(raw);
                if (parsed)
                    yield parsed;
            }
        }
    }
    finally {
        signal?.removeEventListener('abort', onAbort);
        reader.releaseLock();
    }
}
function orphanResultText(b) {
    const c = b.content;
    const txt = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x?.type === 'text').map(x => x.text ?? '').join('\n') : '';
    const trimmed = txt.trim();
    return trimmed ? `[Previous tool output (${b.tool_use_id ?? 'unknown'}): ${trimmed}]` : '';
}
/**
 * 修复消息列表里的工具调用 / 结果配对与参数结构，防止中断、异常或剪裁导致 API 400：
 * - assistant 的每个 tool_use 后面必须在紧邻的 user 消息中有且仅有一个对应的 tool_result；缺少则补一条中断占位；
 * - 多余 / 重复 / 无对应 tool_use 的孤立 tool_result 转为普通文本或去重；
 * - tool_use.input 确保是纯对象（{}）。
 */
export function repairToolPairs(messages, { allowLeadingToolResults = false } = {}) {
    const cleaned = [];
    for (const m of messages ?? []) {
        if (!m || !Array.isArray(m.content))
            continue;
        cleaned.push({
            ...m,
            content: m.content.map(b => {
                if (!b || typeof b !== 'object')
                    return b;
                if (b.type === 'tool_use') {
                    const input = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? b.input : {};
                    return { ...b, input };
                }
                return { ...b };
            }).filter(Boolean),
        });
    }
    const out = [];
    let pendingIds = [];
    for (let idx = 0; idx < cleaned.length; idx++) {
        const m = cleaned[idx];
        if (m.role === 'assistant') {
            if (pendingIds.length) {
                out.push({
                    role: 'user',
                    content: pendingIds.map(id => ({ type: 'tool_result', tool_use_id: id, content: '[Interrupted before tool completed]', is_error: true })),
                });
                pendingIds = [];
            }
            out.push(m);
            pendingIds = m.content.filter(b => b.type === 'tool_use' && b.id).map(b => b.id);
            continue;
        }
        if (m.role === 'user') {
            const leadingOrphanAllowed = allowLeadingToolResults && out.length === 0;
            const needSet = new Set(pendingIds);
            const seen = new Set();
            const results = [];
            const rest = [];
            for (const b of m.content) {
                if (b.type === 'tool_result') {
                    const id = b.tool_use_id;
                    if (id && seen.has(id))
                        continue; // 去重重复的 tool_result
                    if (id && (needSet.has(id) || leadingOrphanAllowed)) {
                        seen.add(id);
                        results.push(b);
                    }
                    else {
                        const fallback = orphanResultText(b);
                        if (fallback)
                            rest.push({ type: 'text', text: fallback });
                    }
                }
                else
                    rest.push(b);
            }
            for (const id of pendingIds) {
                if (!seen.has(id)) {
                    seen.add(id);
                    results.push({ type: 'tool_result', tool_use_id: id, content: '[Interrupted before tool completed]', is_error: true });
                }
            }
            pendingIds = [];
            const content = [...results, ...rest];
            if (content.length)
                out.push({ ...m, content });
            continue;
        }
        if (pendingIds.length) {
            out.push({
                role: 'user',
                content: pendingIds.map(id => ({ type: 'tool_result', tool_use_id: id, content: '[Interrupted before tool completed]', is_error: true })),
            });
            pendingIds = [];
        }
        out.push(m);
    }
    if (pendingIds.length) {
        out.push({
            role: 'user',
            content: pendingIds.map(id => ({ type: 'tool_result', tool_use_id: id, content: '[Interrupted before tool completed]', is_error: true })),
        });
    }
    return out;
}
// ───────── 0.99.27：历史里别家服务端产生的内容块，发给当前模型前换成文字 ─────────
// 用户实际遇到：会话里一条回复带着 mcp_tool_use（服务商自己代跑的 MCP 调用，比如智谱编程套餐自带的搜索 / 识图），
// 换到 DeepSeek 后整条请求 422「unknown variant mcp_tool_use」。solo 以前把回复里的所有块原样存、原样发回去。
/** 所有 Messages 兼容接口都认的块 */
const STANDARD_BLOCKS = new Set(['text', 'image', 'document', 'thinking', 'redacted_thinking', 'tool_use', 'tool_result']);
/** 服务端工具块：只有发回给产生它的同一个模型时才原样保留（Claude 联网搜索的引用要靠它们） */
const SERVER_TOOL_BLOCKS = new Set(['server_tool_use', 'web_search_tool_result', 'web_fetch_tool_result']);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
function blockText(c) {
    if (typeof c === 'string')
        return c;
    if (Array.isArray(c))
        return c.map(x => (typeof x === 'string' ? x : x?.type === 'text' ? x.text ?? '' : x?.url ? `${x.title ?? ''} ${x.url}`.trim() : '')).filter(Boolean).join('\n');
    if (c && typeof c === 'object')
        return c.text ?? c.url ?? JSON.stringify(c);
    return '';
}
/** 一个别家专用的块 → 一段说明文字（保住“之前调过什么、拿到了什么”，模型接着做不会断） */
export function describeBlock(b) {
    const input = b.input !== undefined ? clip(JSON.stringify(b.input), 400) : '';
    switch (b.type) {
        case 'mcp_tool_use':
            return `[服务端 MCP 调用 ${b.server_name ? `${b.server_name}/` : ''}${b.name ?? '?'}(${input})]`;
        case 'mcp_tool_result':
            return `[服务端 MCP 结果${b.is_error ? '（出错）' : ''}：${clip(blockText(b.content), 4000) || '（空）'}]`;
        case 'server_tool_use':
            return `[服务端工具 ${b.name ?? '?'}(${input})]`;
        case 'web_search_tool_result':
        case 'web_fetch_tool_result':
            return `[${b.type === 'web_search_tool_result' ? '联网搜索结果' : '网页内容'}：${clip(blockText(b.content), 4000) || '（空）'}]`;
        default:
            return `[${b.type} 内容：${clip(blockText(b.content ?? b.text ?? b.input ?? ''), 1500) || '（无文字）'}]`;
    }
}
/** 发给 model 之前：别家专用 / 不通用的块换成文字；服务端工具块只在同一个模型产生时保留 */
export function portableMessages(messages, model) {
    return (messages ?? []).map(m => {
        if (!m || !Array.isArray(m.content))
            return m;
        const keepServer = m.role === 'assistant' && m.model === model;
        let changed = false;
        const content = m.content.map(b => {
            if (!b || STANDARD_BLOCKS.has(b.type) || (keepServer && SERVER_TOOL_BLOCKS.has(b.type)))
                return b;
            changed = true;
            return { type: 'text', text: describeBlock(b) };
        });
        return changed ? { ...m, content } : m;
    });
}
// ───────── 0.99.30：工具调用 id 换家回放 ─────────
// 和 0.99.27 的 422 同一类：历史里的 id 是上一家生成的，换家后不一定合规。
// 内部实现说明
//   · OpenAI 的 tool_call id 最长 40 个字符
// 规则：合规的 id 原样不动（同一家一直用，缓存前缀不受影响）；不合规的稳定改写，配对的 tool_result 跟着改。
export const ANTHROPIC_TOOL_ID = /^[A-Za-z0-9_-]+$/;
export function hashId(s) {
    let a = 2166136261, b = 5381;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        a = Math.imul(a ^ c, 16777619) >>> 0;
        b = (Math.imul(b, 33) + c) >>> 0;
    }
    return a.toString(36) + b.toString(36);
}
/**
 * 按目标接口的规矩改写历史里的工具调用 id（只改不合规的，确定性：同样的历史每次改成一样）
 * @param {object} o pattern 字符规则；maxLen 最长；unique 整段对话内不许重复；prefix 改写后的前缀；onRename(新 id, 原 id)
 */
/**
 * 0.99.31：历史里的工具名也要合规。模型偶尔编出 "web_search 243532335 e"、"functions.Read"、中文名，或者干脆没有名字；
 * solo 当场回“没有这个工具”，但坏名字留在历史里，之后每次请求都被拒（OpenAI 只认 ^[A-Za-z0-9_-]{1,64}$，
 * Gemini 还要求字母或下划线开头）——整个会话就卡死了。合规的原样不动。
 */
export function portableToolName(raw) {
    const s = typeof raw === 'string' ? raw : '';
    if (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(s))
        return s;
    let clean = s.replace(/[^A-Za-z0-9_-]/g, '_').replace(/_{3,}/g, '__').slice(0, 64);
    if (!/[A-Za-z0-9]/.test(clean))
        return 'unknown_tool';
    if (!/^[A-Za-z_]/.test(clean))
        clean = `_${clean}`.slice(0, 64);
    return clean;
}
export function portableToolIds(messages, { pattern, maxLen = 64, unique = false, prefix = 'call_', onRename, names = false } = {}) {
    const fix = (raw) => {
        const s = String(raw ?? '');
        if (s && (!pattern || pattern.test(s)) && s.length <= maxLen)
            return s;
        const clean = pattern ? s.replace(/[^A-Za-z0-9_-]/g, '_') : s;
        return clean && clean.length <= maxLen && (!pattern || pattern.test(clean)) ? clean : `${prefix}${hashId(s)}`.slice(0, maxLen);
    };
    const used = new Set();
    let pending = null; // 上一条 assistant 的 原 id → 新 id 队列（同一条里重复的 id 按出现顺序一一对应）
    return (messages ?? []).map(m => {
        if (!m || !Array.isArray(m.content))
            return m;
        let changed = false;
        if (m.role === 'assistant') {
            const map = new Map();
            const taken = unique ? used : new Set(); // 同一条回复里重复的 id 对哪家都不行；跨轮不许重复只有 unique 时管
            const content = m.content.map(b => {
                if (b?.type !== 'tool_use')
                    return b;
                let id = fix(b.id);
                if (taken.has(id)) {
                    let n = 2;
                    const base = id.slice(0, maxLen - 4);
                    while (taken.has(`${base}_${n}`))
                        n++;
                    id = `${base}_${n}`;
                }
                taken.add(id);
                if (!map.has(b.id))
                    map.set(b.id, []);
                map.get(b.id).push(id);
                const name = names ? portableToolName(b.name) : b.name;
                if (id === b.id && name === b.name)
                    return b;
                changed = true;
                if (id !== b.id)
                    onRename?.(id, b.id);
                return { ...b, id, name };
            });
            pending = map;
            return changed ? { ...m, content } : m;
        }
        const content = m.content.map(b => {
            if (b?.type !== 'tool_result')
                return b;
            const q = pending?.get(b.tool_use_id);
            const id = q?.length ? q.shift() : fix(b.tool_use_id);
            if (id === b.tool_use_id)
                return b;
            changed = true;
            return { ...b, tool_use_id: id };
        });
        // 同一条回复里两个调用同 id、只回来一个结果（被中断）：拆开后另一个没有结果，严格的接口会拒 —— 补“已中断”
        const left = pending ? [...pending.values()].flat() : [];
        pending = null;
        if (left.length) {
            const at = content.findIndex(b => b?.type !== 'tool_result');
            const filler = left.map(id => ({ type: 'tool_result', tool_use_id: id, content: '[Interrupted before tool completed]', is_error: true }));
            content.splice(at < 0 ? content.length : at, 0, ...filler);
            changed = true;
        }
        return changed ? { ...m, content } : m;
    });
}
/**
 * 内部实现说明
 * 超了整条 400，图又留在历史里 —— 以后每一轮都被拒（老会话里已经存进去的大图也是）。
 * 超大的换成一行说明；超过张数时最早的几张换成说明。只改这次请求，不动历史。
 * 0.99.44：再加整条请求的图片总量上限（Claude 整条请求 ≤ 32MB、OpenAI ≤ 50MB）—— 每张都合规、贴了十几张截图时
 * 整条照样 413，而且以后每一轮都 413。从最新的往回数，总量超了的更早的图换成说明。
 * 换的是数组里的元素（不改共享的消息对象），调用方传进来的数组必须是这次请求自己的副本。
 */
export const MAX_REQUEST_IMAGE_B64 = 20 * 1024 * 1024;
export const MAX_IMAGE_API_DIMENSION = 8000;
function base64ImageDims(b64) {
    if (!b64 || b64.length < 32)
        return null;
    try {
        // 仅解码前 128 个 base64 字符（96 字节文件头），O(1) 零内存开销读取 PNG/GIF/WebP/BMP/JPEG 宽高
        return imageSize(Buffer.from(b64.slice(0, 512), 'base64'));
    }
    catch {
        return null;
    }
}
export function capImages(messages, { maxCount = 100, maxB64 = 5 * 1024 * 1024, maxTotalB64 = MAX_REQUEST_IMAGE_B64, maxDimension = MAX_IMAGE_API_DIMENSION } = {}) {
    const refs = [];
    messages.forEach((m, mi) => (Array.isArray(m?.content) ? m.content : []).forEach((b, bi) => {
        if (b?.type === 'image')
            refs.push({ mi, bi, img: b });
        else if (b?.type === 'tool_result' && Array.isArray(b.content))
            b.content.forEach((x, xi) => {
                if (x?.type === 'image')
                    refs.push({ mi, bi, xi, img: x });
            });
    }));
    const excess = Math.max(0, refs.length - maxCount);
    const why = new Array(refs.length).fill('');
    refs.forEach((r, i) => {
        const rawData = String(r.img.source?.data ?? '');
        const len = rawData.length;
        const dims = maxDimension > 0 ? base64ImageDims(rawData) : null;
        why[i] = i < excess ? 'Earlier image omitted: the request already carries the most images this model accepts at once'
            : len > maxB64 ? `Image omitted: ${(len / 1048576).toFixed(1)} MB (base64) is over this model's 5 MB per-image limit`
            : (dims && Math.max(dims.width, dims.height) > maxDimension) ? `Image omitted: ${dims.width}×${dims.height} px exceeds the ${maxDimension} px per-dimension API limit; inspect, slice, or downscale the file locally with Python PIL / ffmpeg instead`
            : '';
    });
    // 总量：最新的图优先留下（刚贴的、刚截的才是模型现在要看的）
    let total = 0;
    for (let i = refs.length - 1; i >= 0; i--) {
        if (why[i])
            continue;
        const len = String(refs[i].img.source?.data ?? '').length;
        if (total + len > maxTotalB64)
            why[i] = 'Earlier image omitted to keep the request under the service\'s size limit; ask the user to attach it again if you still need it';
        else
            total += len;
    }
    let dropped = 0;
    refs.forEach((r, i) => {
        if (!why[i])
            return;
        dropped++;
        const m = messages[r.mi];
        const note = { type: 'text', text: `[${why[i]}]` };
        const content = m.content.slice();
        if (r.xi === undefined)
            content[r.bi] = note;
        else {
            const tr = { ...content[r.bi], content: content[r.bi].content.slice() };
            tr.content[r.xi] = note;
            content[r.bi] = tr;
        }
        messages[r.mi] = { ...m, content };
    });
    return dropped;
}
/**
 * 内部实现说明
 * 不是 token 超限：去掉早先的图片 / 压缩上下文能救；原样重发多少次都一样。
 * “Request too large for gpt-4o … tokens per min (TPM)” 是速率限制（Groq 还会用 413 报它）—— 也是缩小请求能救。
 */
const REQUEST_TOO_LARGE_RE = /request_too_large|request entity too large|payload too large|content too large|exceeds the maximum allowed number of bytes|request body (?:is )?too large|body (?:size )?(?:exceeds|is too large)|client_max_body_size|请求体(?:过大|太大|超过)/i;
/**
 * 内部实现说明
 *   · 智谱 GLM 流式里推理中途出问题时不给错误码，只在 finish_reason 里写 sensitive（内容安全拦截）/ network_error（推理出错）
 *     （docs.z.ai chat-completion：stop / tool_calls / length / sensitive / model_context_window_exceeded / network_error）——
 *     以前一律“回复未完成（服务端限制）”停掉这一轮；
 *   · model_context_window_exceeded（Claude 和 GLM 都有）：回复写到上下文满被截断 —— 以前当成正常结束，这一轮悄悄停了。
 * 返回 end_turn / tool_use / max_tokens / content_filter / context_full / incomplete / pause_turn，不认识的原样返回。
 */
export function normalizeStopReason(raw) {
    const r = String(raw ?? '');
    if (r === 'stop' || r === 'stop_sequence' || r === 'end_turn')
        return 'end_turn';
    if (r === 'tool_calls' || r === 'function_call' || r === 'tool_use')
        return 'tool_use';
    if (r === 'length' || r === 'max_tokens')
        return 'max_tokens';
    if (r === 'sensitive' || r === 'refusal' || r === 'content_filter')
        return 'content_filter';
    if (r === 'model_context_window_exceeded')
        return 'context_full';
    if (r === 'network_error')
        return 'incomplete';
    return r;
}
export function isRequestTooLarge(e) {
    if (!e)
        return false;
    const msg = String(e.message ?? e);
    if (['balance', 'quota', 'policy'].includes(e.category))
        return false;
    return e.status === 413 || REQUEST_TOO_LARGE_RE.test(msg);
}
/** 413 类错误记下这次请求体多大（字节），上层据此决定先去图还是压缩，提示里也说得清 */
export function noteRequestSize(err, body) {
    if (err && typeof body === 'string' && isRequestTooLarge(err))
        err.requestBytes = Buffer.byteLength(body);
    return err;
}
/** 合并相邻同角色消息，去掉空文本块（两家 API 都不接受空文本）并修复工具配对 */
export function normalize(messages) {
    const out = [];
    for (const m of messages ?? []) {
        if (!m || !Array.isArray(m.content))
            continue;
        const content = m.content.filter(b => b && !(b.type === 'text' && !b.text));
        if (!content.length)
            continue;
        const last = out[out.length - 1];
        if (last && last.role === m.role)
            last.content = [...last.content, ...content];
        else
            out.push({ ...m, content: [...content] });
    }
    const paired = repairToolPairs(out);
    const merged = [];
    for (const m of paired) {
        const last = merged[merged.length - 1];
        if (last && last.role === m.role)
            last.content = [...last.content, ...m.content];
        else
            merged.push(m);
    }
    // user 消息里 tool_result 必须排在最前面
    for (const m of merged) {
        if (m.role === 'user' && m.content.some(b => b.type === 'tool_result')) {
            m.content = [...m.content.filter(b => b.type === 'tool_result'), ...m.content.filter(b => b.type !== 'tool_result')];
        }
    }
    return merged;
}
/**
 * 内部实现说明
 * 1. 无 message 的纯对象 / AbortReason 不再序列化成 "[object Object]"，明确返回 "tool call aborted"；
 * 2. 透传 HTTP 状态码、错误 code 与 category（quota/balance/rate_limit/policy）；
 * 3. 递归展开嵌套 Error.cause（最多 maxDepth 层，防环引用），避免根因堆栈丢失。
 */
export function formatFailureDetail(err, { aborted = false, timedOut = false, defaultAbort = 'tool call aborted', maxDepth = 4 } = {}) {
    const extractMsg = (v) => {
        if (v == null || v === '') return '';
        if (typeof v === 'string') return v.trim();
        if (typeof v === 'number' || typeof v === 'boolean') return String(v);
        if (typeof v === 'object') {
            if (typeof v.message === 'string' && v.message.trim()) return v.message.trim();
            if (typeof v.reason === 'string' && v.reason.trim()) return v.reason.trim();
            if (v.reason && typeof v.reason === 'object') {
                const nested = extractMsg(v.reason);
                if (nested) return nested;
            }
            if (typeof v.error === 'string' && v.error.trim()) return v.error.trim();
            if (v.error && typeof v.error === 'object' && typeof v.error.message === 'string' && v.error.message.trim())
                return v.error.message.trim();
            if (v.name === 'AbortError') return defaultAbort;
            const s = String(v);
            return s && s !== '[object Object]' ? s.trim() : '';
        }
        return String(v).trim();
    };
    const seen = new Set();
    const chain = [];
    let cur = err;
    for (let depth = 0; cur != null && depth < maxDepth; depth++) {
        if (typeof cur === 'object') {
            if (seen.has(cur)) break;
            seen.add(cur);
        }
        const m = extractMsg(cur);
        if (m && !chain.includes(m)) chain.push(m);
        cur = typeof cur === 'object' ? cur.cause : undefined;
    }
    let main = chain[0] || (timedOut ? 'tool call timed out' : aborted ? defaultAbort : 'unknown error');
    const tags = [];
    if (err && typeof err === 'object') {
        const status = Number(err.status ?? err.statusCode ?? 0);
        if (Number.isInteger(status) && status >= 400 && !new RegExp(`\\bHTTP\\s*${status}\\b|\\b${status}\\b`).test(main))
            tags.push(`HTTP ${status}`);
        const code = typeof err.code === 'string' && err.code.trim() ? err.code.trim() : '';
        if (code && !main.includes(code)) tags.push(`code=${code}`);
        const cat = typeof err.category === 'string' && err.category.trim() ? err.category.trim() : '';
        if (cat && !main.includes(cat)) tags.push(`category=${cat}`);
        if (err.requestId && typeof err.requestId === 'string' && !main.includes(err.requestId))
            tags.push(`req=${err.requestId.slice(0, 32)}`);
    }
    if (tags.length) main = `[${tags.join(', ')}] ${main}`;
    if (chain.length > 1) main += ` (cause: ${chain.slice(1).join(' <- ')})`;
    return main;
}
const INVALID_TOOL_ARGS_RE = /invalid[_ ]+(?:function|tool[_ ]?call)[_ ]+arguments|failed to parse (?:tool|function)[ _]call arguments|tool[_ ]calls?\[\d+\]\.function\.arguments|tool_use\.input.*(?:valid\s+json|must\s+be\s+(?:an?\s+)?object|malformed)|json\s+(?:decode|parse)\s+error.*(?:tool|function).*(?:argument|input)|arguments.*not\s+valid\s+json/i;
const SCHEMA_DEF_RE = /input_schema|tools\[\d+\]\.(?:function\.)?parameters|function\.parameters/i;
/**
 * 内部实现说明
 * 避免直接中止整个回合。排除工具自身 Schema 定义被拒收的情况（后者由 toolSchemaCulprit 处理）。
 */
export function isInvalidToolArgsError(err) {
    if (!err) return false;
    const status = Number(err.status ?? err.statusCode ?? 0);
    if (status && status !== 400 && status !== 422) return false;
    const msg = `${err.code ?? ''} ${err.message ?? err}`;
    if (CONTEXT_OVERFLOW_RE.test(msg) || SCHEMA_DEF_RE.test(msg)) return false;
    return INVALID_TOOL_ARGS_RE.test(msg);
}
