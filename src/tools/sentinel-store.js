// 全链哨兵共享数据层（2.6.x 融合 · Agent 核心线）。四路并行的共享契约都在 ${SOLO_HOME}/sentinel/ 下，
// 这一线读写：漏洞中枢（vulns.json）、流量记录（traffic/）、下游代理配置（mitm.json）、业务模型（models/）
// 和沉淀下来的复现脚本（pocs/）。后端线经 IPC 写的是同一批文件，所以：
//   · 读：文件不存在 / 损坏 / 顶层是数组还是包了一层对象都容忍，记录里的字段原样透传（不认识的也不丢）；
//   · 写：锁文件串行化（跨进程）+ 临时文件改名（原子），一次只动要改的那一条，其余记录与未知字段照旧。
// 单测进程里 SOLO_HOME 由 solo-home.js 指到本进程专属的临时目录，不会碰真实的 ~/.solo。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PATHS } from '../config.js';

export function sentinelDir(home = PATHS.home) {
    return path.join(home, 'sentinel');
}
export const vulnsFile = (home = PATHS.home) => path.join(sentinelDir(home), 'vulns.json');
export const trafficDir = (home = PATHS.home) => path.join(sentinelDir(home), 'traffic');
export const mitmFile = (home = PATHS.home) => path.join(sentinelDir(home), 'mitm.json');
export const modelsDir = (home = PATHS.home) => path.join(sentinelDir(home), 'models');
export const pocsDir = (home = PATHS.home) => path.join(sentinelDir(home), 'pocs');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * 跨进程文件锁，里面跑一段同步的「读-改-写」：同进程的调用方因为这段没有 await 天然不会交错，
 * 别的进程靠 lock 文件排队。持有者崩溃留下的锁超过 staleMs 没动过就清掉——清之前核对内容没变，
 * 免得把刚接手的人的新锁误删。
 */
export async function withFileLock(file, fn, { timeoutMs = 4000, staleMs = 10_000, pollMs = 20 } = {}) {
    const lock = `${file}.lock`;
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const readLock = () => { try { return fs.readFileSync(lock, 'utf8'); } catch { return null; } };
    const t0 = Date.now();
    for (;;) {
        let fd;
        try {
            fd = fs.openSync(lock, 'wx');
        }
        catch (e) {
            if (e.code !== 'EEXIST')
                throw e;
            const snap = readLock();
            let age = 0;
            try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch { age = 0; }
            if (snap !== null && age > staleMs) {
                try {
                    if (readLock() === snap)
                        fs.unlinkSync(lock);
                }
                catch { }
                continue;
            }
            if (Date.now() - t0 > timeoutMs)
                throw new Error(`「${path.basename(file)}」正被别的进程写入，等了 ${Math.round(timeoutMs / 1000)} 秒仍没拿到锁，请稍后重试`);
            await sleep(pollMs);
            continue;
        }
        fs.writeFileSync(fd, `${process.pid} ${Date.now()}`);
        fs.closeSync(fd);
        break;
    }
    try {
        return fn();
    }
    finally {
        try { fs.unlinkSync(lock); } catch { }
    }
}

/**
 * 原子写：先写同目录的临时文件再改名。Windows 上目标正被别的进程（杀毒 / 编辑器 / 另一个 solo）打开时
 * 改名会 EPERM / EBUSY，退避重试；实在不行删掉临时文件把错误抛出去，绝不留下写了一半的目标文件。
 */
export function atomicWrite(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, data);
    let last;
    for (let i = 0; i < 30; i++) {
        try {
            fs.renameSync(tmp, file);
            return;
        }
        catch (e) {
            last = e;
            if (!['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EEXIST'].includes(e.code))
                break;
            sleepSync(20 + i * 15);
        }
    }
    try { fs.unlinkSync(tmp); } catch { }
    throw last;
}

function readText(file, maxBytes) {
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    if (!st.isFile())
        return null;
    if (!maxBytes || st.size <= maxBytes)
        return fs.readFileSync(file, 'utf8');
    // 只看文件的最后一段（JSONL 按行追加，最新的在末尾）；第一行多半被截断，丢掉
    const fd = fs.openSync(file, 'r');
    try {
        const buf = Buffer.alloc(maxBytes);
        const n = fs.readSync(fd, buf, 0, maxBytes, st.size - maxBytes);
        const text = buf.subarray(0, n).toString('utf8');
        const nl = text.indexOf('\n');
        return nl < 0 ? '' : text.slice(nl + 1);
    }
    finally {
        fs.closeSync(fd);
    }
}

/** 读一个 JSON 文件：不存在返回 undefined；损坏返回 null（调用方决定怎么办） */
export function readJson(file) {
    const text = readText(file);
    if (text === null || !text.trim())
        return undefined;
    try {
        return JSON.parse(text);
    }
    catch {
        return null;
    }
}
export const writeJson = (file, value) => atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`);

function backupCorrupt(file) {
    const backup = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
        fs.copyFileSync(file, backup);
        return backup;
    }
    catch {
        return null;
    }
}

const LIST_KEYS = ['vulns', 'items', 'data', 'records', 'list'];
/**
 * 把一个「列表型」JSON 文件读成 { shape, key, list, extra, corrupt }。
 * 顶层是数组就是数组；是对象就找第一个列表字段（vulns / items / data …）并把整个对象留在 extra 里，
 * 写回时原样套回去。文件损坏：先整份备份成 .corrupt-<时间> 再当空的，不让一个坏文件把漏洞中枢整个挡住。
 */
export function loadJsonList(file) {
    const text = readText(file);
    if (text === null || !text.trim())
        return { shape: 'array', key: null, list: [], extra: {}, corrupt: null };
    try {
        const data = JSON.parse(text);
        if (Array.isArray(data))
            return { shape: 'array', key: null, list: data, extra: {}, corrupt: null };
        if (data && typeof data === 'object') {
            const key = LIST_KEYS.find(k => Array.isArray(data[k]));
            if (key)
                return { shape: 'object', key, list: data[key], extra: data, corrupt: null };
        }
    }
    catch { }
    return { shape: 'array', key: null, list: [], extra: {}, corrupt: backupCorrupt(file) };
}
export function saveJsonList(file, store) {
    const list = Array.isArray(store.list) ? store.list.filter(v => v && typeof v === 'object') : [];
    const out = store.shape === 'object' && store.key ? { ...store.extra, [store.key]: list } : list;
    atomicWrite(file, `${JSON.stringify(out, null, 2)}\n`);
}

// ───────────────────────── 流量记录 ─────────────────────────

const str = v => (typeof v === 'string' ? v : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const pick = (o, keys) => {
    if (!o || typeof o !== 'object')
        return undefined;
    for (const k of keys)
        if (o[k] !== undefined && o[k] !== null && o[k] !== '')
            return o[k];
    return undefined;
};
const toMs = v => {
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
        const t = Date.parse(v);
        return Number.isFinite(t) ? t : null;
    }
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0)
        return null;
    return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
};

function headerEntries(h) {
    if (!h)
        return [];
    if (Array.isArray(h))
        return h.map(x => Array.isArray(x) ? [str(x[0]), str(x[1])] : (x && typeof x === 'object' ? [str(pick(x, ['name', 'n', 'key'])), str(pick(x, ['value', 'v']))] : null)).filter(x => x && x[0]);
    if (typeof h === 'object')
        return Object.entries(h).map(([n, v]) => [n, Array.isArray(v) ? v.join(', ') : str(v)]);
    if (typeof h === 'string')
        return headerLines(h);
    return [];
}
/** 一段原始 HTTP 报文 → { first, headers, body }；不像报文就返回 null */
export function parseRawHttp(text) {
    const s = String(text ?? '');
    if (!/^(?:[A-Z]+\s+\S+\s+HTTP\/\d|HTTP\/\d(?:\.\d)?\s+\d{3})/.test(s))
        return null;
    const cut = s.search(/\r?\n\r?\n/);
    const head = cut < 0 ? s : s.slice(0, cut);
    const body = cut < 0 ? '' : s.slice(cut).replace(/^\r?\n\r?\n/, '');
    const nl = head.indexOf('\n');
    return { first: (nl < 0 ? head : head.slice(0, nl)).trim(), headers: headerLines(nl < 0 ? '' : head.slice(nl + 1)), body };
}
function headerLines(text) {
    const out = [];
    let last;
    for (const line of String(text ?? '').split(/\r?\n/)) {
        if (/^[ \t]/.test(line) && last) {
            last[1] += ` ${line.trim()}`;
            continue;
        }
        const i = line.indexOf(':');
        if (i <= 0)
            continue;
        last = [line.slice(0, i).trim(), line.slice(i + 1).trim()];
        out.push(last);
    }
    return out;
}
const headerGet = (entries, name) => entries.find(e => e[0].toLowerCase() === name)?.[1] ?? '';

/**
 * 一条流量记录 → 统一的字段。后端线落盘的记录形状以它为准，这里把常见的几种写法都认出来：
 * 扁平的（method / url / status / reqBody …）、分请求响应两段的（request: {…} / response: {…}）、
 * 以及直接存原始报文文本的（request: "GET /x HTTP/1.1\r\n…"）。认不出的字段不猜，留空。
 */
export function normalizeFlow(raw, ref) {
    if (!raw || typeof raw !== 'object')
        return null;
    const req = raw.request, res = raw.response;
    const rq = req && typeof req === 'object' && !Array.isArray(req) ? req : {};
    const rs = res && typeof res === 'object' && !Array.isArray(res) ? res : {};
    const rawReq = typeof req === 'string' ? parseRawHttp(req) : null;
    const rawRes = typeof res === 'string' ? parseRawHttp(res) : null;
    let method = str(pick(raw, ['method']) ?? pick(rq, ['method']) ?? (rawReq ? rawReq.first.split(/\s+/)[0] : '')).toUpperCase();
    let url = str(pick(raw, ['url', 'uri', 'fullUrl', 'href']) ?? pick(rq, ['url', 'uri', 'fullUrl', 'href']));
    const reqHeaders = rawReq ? rawReq.headers : headerEntries(pick(rq, ['headers', 'reqHeaders']) ?? pick(raw, ['reqHeaders', 'requestHeaders']));
    const respHeaders = rawRes ? rawRes.headers : headerEntries(pick(rs, ['headers', 'respHeaders']) ?? pick(raw, ['respHeaders', 'responseHeaders']));
    let host = str(pick(raw, ['host', 'hostname']) ?? pick(rq, ['host', 'hostname']));
    let pathname = str(pick(raw, ['path', 'pathname']) ?? pick(rq, ['path', 'pathname']));
    let query = str(pick(raw, ['query', 'search']) ?? pick(rq, ['query', 'search']));
    let scheme = str(pick(raw, ['scheme', 'protocol']) ?? pick(rq, ['scheme', 'protocol'])).toLowerCase();
    // 原始报文 / 只有路径：主机和协议从 Host 头、来源或默认补齐
    if (rawReq && !url) {
        const target = rawReq.first.split(/\s+/)[1] ?? '';
        if (/^https?:\/\//i.test(target))
            url = target;
        else if (!pathname)
            pathname = target;
    }
    if (!host)
        host = headerGet(reqHeaders, 'host') || str(pick(raw, ['server', 'sni', 'hostname']));
    if (!scheme)
        scheme = /^(?:https|tls):/i.test(str(pick(raw, ['scheme', 'protocol']) ?? host)) || Number(pick(raw, ['port']) ?? pick(rq, ['port'])) === 443 ? 'https' : 'http';
    let u;
    if (url) {
        try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `${scheme || 'http'}://${host || 'invalid'}${url.startsWith('/') ? '' : '/'}${url}`); }
        catch { u = null; }
    }
    else if (host && pathname) {
        try { u = new URL(`${scheme || 'http'}://${host}${pathname.startsWith('/') ? '' : '/'}${pathname}${query ? `?${query}` : ''}`); }
        catch { u = null; }
    }
    if (u) {
        url = u.href;
        if (!host)
            host = u.host;
        if (!pathname)
            pathname = u.pathname;
        if (!query)
            query = u.search.replace(/^\?/, '');
        if (u.protocol !== 'http:' || scheme === 'https')
            scheme = u.protocol.replace(':', '');
    }
    let status = Number(pick(rs, ['status', 'statusCode', 'code']) ?? pick(raw, ['status', 'statusCode']));
    if (!Number.isFinite(status) && rawRes)
        status = Number(rawRes.first.split(/\s+/)[1]);
    if (method === 'CONNECT' && !status)
        status = 200;
    const reqBody = rawReq ? rawReq.body : pick(rq, ['body', 'data', 'content', 'text', 'bodyText', 'postData']) ?? pick(raw, ['reqBody', 'requestBody', 'body']);
    const respBody = rawRes ? rawRes.body : pick(rs, ['body', 'data', 'content', 'text', 'bodyText']) ?? pick(raw, ['respBody', 'responseBody']);
    const id = str(pick(raw, ['id', 'flowId', '_id'])) || crypto.createHash('sha1').update(`${ref?.file ?? ''}:${ref?.line ?? ''}:${url}:${method}:${status}`).digest('hex').slice(0, 16);
    return {
        id,
        t: toMs(pick(raw, ['ts', 'time', 'timestamp', 'at', 'startedAt', 'createdAt', 't', 'startTime'])),
        method,
        url,
        scheme,
        host: host.toLowerCase(),
        port: u ? (u.port || (scheme === 'https' ? '443' : '80')) : '',
        path: pathname || '/',
        query,
        status: Number.isFinite(status) && status > 0 ? status : null,
        mime: headerGet(respHeaders, 'content-type').split(';')[0].trim(),
        reqType: headerGet(reqHeaders, 'content-type').split(';')[0].trim(),
        reqHeaders,
        respHeaders,
        reqBody: str(reqBody),
        respBody: str(respBody),
        source: str(pick(raw, ['source', 'kind', 'type', 'origin'])),
        error: str(pick(raw, ['error', 'err'])),
        durationMs: Number(pick(raw, ['durationMs', 'duration', 'elapsed', 'timeMs'])) || null,
        ref,
    };
}

const TRAFFIC_EXT = /\.(?:jsonl|ndjson|json)$/i;
/** 流量目录下的记录文件：按名字排序（后端按日期起名时就是时间顺序），最多 maxFiles 个、只看最新的那几个 */
export function listTrafficFiles(dir, { maxFiles = 64 } = {}) {
    const out = [];
    const walk = (d, depth) => {
        let names;
        try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of names) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) {
                if (depth < 3)
                    walk(p, depth + 1);
            }
            else if (e.isFile() && TRAFFIC_EXT.test(e.name) && !/\.(?:tmp|lock|bak|corrupt-[\dT-]+)/i.test(e.name))
                out.push(p);
        }
    };
    walk(dir, 0);
    out.sort();
    return out.slice(-maxFiles);
}

const PER_FILE_CAP = 32 * 1024 * 1024;
/**
 * 读出流量记录（最新的在前）。JSONL 一行一条；.json 是整个数组（或包着列表字段的对象）。
 * 坏行跳过不抛——记录里混进一条坏数据不该让整个检索失效。
 */
export function readTraffic(dir, { maxFiles, maxFlows = 50_000 } = {}) {
    const flows = [];
    for (const file of listTrafficFiles(dir, { maxFiles })) {
        if (/\.json$/i.test(file) && !/\.nd?jsonl$/i.test(file)) {
            const data = readJson(file, PER_FILE_CAP);
            const list = Array.isArray(data) ? data : Array.isArray(data?.[LIST_KEYS.find(k => Array.isArray(data?.[k]))]) ? data[LIST_KEYS.find(k => Array.isArray(data?.[k]))] : null;
            if (list)
                for (const raw of list) {
                    const f = normalizeFlow(raw, { file, line: 0 });
                    if (f)
                        flows.push(f);
                }
            continue;
        }
        const text = readText(file, PER_FILE_CAP);
        if (!text)
            continue;
        const lines = text.split('\n');
        const offset = text.length >= PER_FILE_CAP ? -1 : 0; // 只读了尾段：行号对不上原文件，不报行号
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line)
                continue;
            let raw;
            try { raw = JSON.parse(line); } catch { continue; }
            const f = normalizeFlow(raw, { file, line: offset < 0 ? 0 : i + 1 });
            if (f)
                flows.push(f);
        }
    }
    flows.sort((a, b) => (b.t ?? 0) - (a.t ?? 0));
    return flows.length > maxFlows ? flows.slice(0, maxFlows) : flows;
}

// ───────────────────────── 下游代理配置 ─────────────────────────

export const MITM_DEFAULTS = { enabled: false, listenHost: '127.0.0.1', listenPort: 8089, hostFilter: '', downstreamProxy: { enabled: false, url: '', bypass: '' }, replaydUrl: '' };
/** mitm.json（契约字段）→ 补齐缺省值；文件没有 / 损坏都按默认值，不抛 */
export function readMitmConfig(home = PATHS.home) {
    const raw = readJson(mitmFile(home));
    if (!raw || typeof raw !== 'object')
        return structuredClone(MITM_DEFAULTS);
    const dp = raw.downstreamProxy && typeof raw.downstreamProxy === 'object' ? raw.downstreamProxy : {};
    return {
        enabled: raw.enabled === true,
        listenHost: str(raw.listenHost) || MITM_DEFAULTS.listenHost,
        listenPort: Number(raw.listenPort) || MITM_DEFAULTS.listenPort,
        hostFilter: Array.isArray(raw.hostFilter) ? raw.hostFilter.map(str).filter(Boolean).join(',') : str(raw.hostFilter),
        downstreamProxy: { enabled: dp.enabled === true, url: str(dp.url).trim(), bypass: Array.isArray(dp.bypass) ? dp.bypass.map(str).filter(Boolean).join(',') : str(dp.bypass).trim() },
        replaydUrl: str(raw.replaydUrl).trim(),
    };
}

/** 把「.example.com,10.0.0.0/8,localhost」这类绕过规则和主机对一下（裸域名连同它的子域名、*.x 只配子域名、CIDR），与 curl 的 NO_PROXY 习惯一致 */
export function proxyBypassed(host, rules) {
    const h = String(host ?? '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h)
        return false;
    for (const rule of String(rules ?? '').split(/[\s,;，；]+/)) {
        // CIDR 要在去掉「/路径」之前认出来，不然 10.0.0.0/8 会被截成 10.0.0.0
        const raw = rule.trim().toLowerCase().replace(/^https?:\/\//, '');
        const cidr = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(raw);
        if (cidr) {
            const a = h.split('.').map(Number), b = cidr[1].split('.').map(Number), bits = Number(cidr[2]);
            if (a.length === 4 && a.every(x => x >= 0 && x <= 255) && bits >= 0 && bits <= 32) {
                const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
                const ip = n => (((n[0] << 24) >>> 0) + (n[1] << 16) + (n[2] << 8) + n[3]) >>> 0;
                if (((ip(a) & mask) >>> 0) === ((ip(b) & mask) >>> 0))
                    return true;
            }
            continue;
        }
        const r = raw.replace(/^\./, '').replace(/\/.*$/, '').replace(/^\./, '');
        if (!r)
            continue;
        if (r.startsWith('*.')) {
            if (h.endsWith(r.slice(1)))
                return true;
        }
        else if (h === r || h.endsWith(`.${r}`))
            return true;
    }
    return false;
}

const SECRET_PATTERNS = [
    [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]'],
    [/\bsk-[A-Za-z0-9_-]{10,}\b/g, 'sk-[REDACTED]'],
    [/((?:authorization|cookie|set-cookie|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;]+)/gi, '$1[REDACTED]'],
    [/\b(https?:\/\/)([^/\s:@]+):([^@\s/]+)@/gi, '$1$2:[REDACTED]@'],
];
/** 摘要 / 提醒里引用工具输出前先把凭据抹掉（密钥不进模型上下文的第二份拷贝） */
export function redactSecrets(text) {
    let out = String(text ?? '');
    for (const [re, rep] of SECRET_PATTERNS)
        out = out.replace(re, rep);
    return out;
}
export { str as asText, pick, toMs };
