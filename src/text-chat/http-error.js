// Never include response bodies, request URLs, credentials or arbitrary header text.
const maxWait = 24 * 60 * 60;
function retryDelay(value, now) {
    if (typeof value !== 'string' || value.length > 64) return;
    const raw = value.trim();
    if (/^\d+$/.test(raw)) {
        const n = Number(raw);
        if (Number.isSafeInteger(n) && n <= maxWait) return n;
        return;
    }
    // Do not let the permissive Date.parse treat e.g. "-1" or "1.5" as dates.
    if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d\d (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d\d:\d\d:\d\d GMT$/.test(raw)) return;
    const date = new Date(raw);
    if (!Number.isFinite(date.getTime()) || date.toUTCString() !== raw) return;
    const n = Math.max(0, Math.ceil((date.getTime() - now) / 1000));
    if (n <= maxWait) return n;
}

function millisecondsDelay(value) {
    if (typeof value !== 'string' || value.length > 64 || !/^\d+$/.test(value.trim())) return;
    const ms = Number(value);
    if (Number.isSafeInteger(ms) && ms <= maxWait * 1000) return Math.ceil(ms / 1000);
}

export class ProviderHttpError extends Error {
    constructor(status, retryAfter, now = Date.now(), retryAfterMs) {
        const code = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
        const reason = code >= 300 && code < 400 ? '服务返回重定向；为保护密钥，未跟随跳转，请核对最终接口地址。'
            : code === 401 ? '身份验证未通过，请检查密钥和所选服务。'
            : code === 403 ? '服务拒绝访问，请检查账户权限、模型访问资格或服务策略。'
            : code === 404 ? '未找到接口或模型，请核对协议、服务地址和模型 ID。'
            : code === 413 ? '请求过大，请缩短输入或清除较早的对话，再手动尝试。'
            : code === 429 ? '请求受限，可能是频率、并发或配额限制；请查看服务商用量。'
            : code === 529 ? '服务当前过载，请稍后手动重试。'
            : code >= 500 ? '服务端暂时无法完成请求，请检查服务状态后手动重试。'
            : '服务未接受本次请求，请检查服务配置。';
        const wait = code === 429 || code === 503 ? retryDelay(retryAfter, now) ?? millisecondsDelay(retryAfterMs)
            : code === 529 ? retryDelay(retryAfter, now) : undefined;
        super('HTTP ' + code + '：' + reason + (wait === undefined ? '' : ' 服务建议等待 ' + wait + ' 秒后再尝试；不会自动重试。'));
        this.name = 'ProviderHttpError';
        this.status = code;
        if (wait !== undefined) this.retryAfterSeconds = wait;
    }
}

export async function rejectHttpResponse(response) {
    const error = new ProviderHttpError(response.status, response.headers.get('retry-after'), Date.now(), response.headers.get('retry-after-ms'));
    try { await response.body?.cancel(); } catch { /* do not leak cancellation errors */ }
    throw error;
}
