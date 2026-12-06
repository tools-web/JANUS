// 0.99.15 离线时联网工具快速失败。
// 用户要本地模型“线下也能跑、跑得流畅”。没网时 WebSearch 会按顺序试 Bing、DuckDuckGo（各等 20 秒）、WebFetch 等 30 秒，
// 模型还常常换个词再搜——一次就白等近一分钟，本地模型每轮又都要重新想一遍。
// 做法：联网工具碰到“网络层”的失败（DNS 解析不了、连不上、超时、代理断了）就记一笔；接着用 3 秒的探测确认一下，
// 确实不通就判定离线 2 分钟——这期间联网工具直接说“现在离线”，不再去等；有一次成功就立刻恢复。
// 只在主进程里记（工具都在主进程跑），不落盘。
const NET_FAIL = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|ENETDOWN|EHOSTUNREACH|UND_ERR_CONNECT|UND_ERR_SOCKET|TimeoutError|timed? ?out|net::ERR_(?:INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|CONNECTION_(?:REFUSED|TIMED_OUT|RESET|CLOSED|FAILED)|TIMED_OUT|ADDRESS_UNREACHABLE|NETWORK_CHANGED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|NAME_RESOLUTION_FAILED)|fetch failed/i;
export const OFFLINE_FOR_MS = 120_000;
export const PROBE_TIMEOUT_MS = 5_000;
// 两个“有没有网”的检测地址并行探，任何一个应答就算在线：Windows 自己用的 NCSI（实测走代理 1.3–2.3 s），
// 和国内直连很快的 generate_204（实测 0.1–0.2 s）。只是 GET 一个固定的小响应，不带任何用户信息。
export const PROBE_URL = 'http://www.msftconnecttest.com/connecttest.txt';
export const PROBE_URLS = [PROBE_URL, 'http://connectivitycheck.platform.hicloud.com/generate_204'];
const state = { offlineUntil: 0, lastProbe: 0, probing: null };
/** 这个错误是不是“网络不通”（而不是 404、被拒绝、内容解析失败这类网站自己的问题） */
export function isNetworkFailure(e) {
    if (!e)
        return false;
    const s = `${e?.name ?? ''} ${e?.code ?? ''} ${e?.cause?.code ?? ''} ${e?.cause?.name ?? ''} ${e?.message ?? ''} ${e?.cause?.message ?? ''}`;
    return NET_FAIL.test(s);
}
/** 现在是不是判定为离线（还在 2 分钟窗口里） */
export function offlineNow(now = Date.now()) {
    return now < state.offlineUntil;
}
export function noteOnline() {
    state.offlineUntil = 0;
}
/** 3 秒探测一次外网；同一时间只探一次，30 秒内不重复探 */
export async function probeOnline({ fetchImpl = fetch, now = Date.now() } = {}) {
    if (state.probing)
        return state.probing;
    if (now - state.lastProbe < 30_000)
        return !offlineNow(now);
    state.lastProbe = now;
    state.probing = (async () => {
        const one = async (url) => {
            const res = await fetchImpl(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: 'follow' });
            await res.body?.cancel?.()?.catch?.(() => { });
            if (!(res.status > 0 && res.status < 500))
                throw new Error(`HTTP ${res.status}`);
            return true;
        };
        try {
            await Promise.any(PROBE_URLS.map(one));
            noteOnline();
            return true;
        }
        catch {
            state.offlineUntil = Date.now() + OFFLINE_FOR_MS;
            return false;
        }
        finally {
            state.probing = null;
        }
    })();
    return state.probing;
}
/**
 * 联网工具在网络层失败后调用：探测确认真的不通才判定离线。返回 true = 现在离线。
 * （一个网站挂了 / 被墙不算离线：探测通就照常。）
 */
export async function confirmOffline(e, o = {}) {
    if (!isNetworkFailure(e))
        return false;
    return !(await probeOnline(o));
}
export const OFFLINE_MESSAGE = '现在连不上网（刚才联网失败，探测外网也不通），这次没有去等。离线时请别再用 WebSearch / WebFetch，用本地的文件、文档和已有信息继续；网络恢复后（约 2 分钟内）会自动重新尝试。';
/** 联网工具开头调用：判定离线时直接抛出，不去等超时 */
export function assertOnline() {
    if (offlineNow())
        throw new Error(OFFLINE_MESSAGE);
}
/** 测试用 */
export function resetNetState() {
    state.offlineUntil = 0;
    state.lastProbe = 0;
    state.probing = null;
}
