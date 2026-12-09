// 极简 MCP 客户端：JSON-RPC，只用 tools 能力。配置格式与 Claude Code 的 mcpServers 相同。
// 传输方式：stdio（本机进程）、http（Streamable HTTP 远程服务）、sse（旧版远程服务）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PATHS, readJSON, writeJSON } from './config.js';
import { checkMcpToolPinDrift, inspectMcpToolSchema } from './mcp-security.js';
import { appendAuditEntry } from './audit-ledger.js';
import { sseSplitter } from './providers/common.js';
import { fixExt, sniffExt } from './file-sniff.js';
import { killTreeAsync } from './shell.js';
const isWin = process.platform === 'win32';
const PROTOCOL = '2025-06-18';
/** 0.99.21：新版（无握手）协议版本；旧握手被拒时用 */
const MODERN_VERSIONS = ['2026-07-28'];
const VERSION_META = 'io.modelcontextprotocol/protocolVersion';
function canonicalJson(val) {
    if (val === null || typeof val !== 'object')
        return JSON.stringify(val);
    if (Array.isArray(val))
        return `[${val.map(canonicalJson).join(',')}]`;
    const keys = Object.keys(val).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(',')}}`;
}

function hasEquivalentStructuredJson(contentBlocks, structured) {
    let targetCanon = null;
    for (const c of contentBlocks) {
        if (c?.type !== 'text' || typeof c.text !== 'string')
            continue;
        const trimmed = c.text.trim();
        if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '['))
            continue;
        try {
            const parsed = JSON.parse(trimmed);
            targetCanon ??= canonicalJson(structured);
            if (canonicalJson(parsed) === targetCanon)
                return true;
        }
        catch { }
    }
    return false;
}
const MAX_STATE_RETRIES = 5;
/**
 * 0.99.8（参考 ZCode docs/mcp-tool-output-budget.md）：MCP 服务是外部输入，图片体积不能默认信任。
 * 以前任何大小的 MCP 图片都原样塞进模型请求，并且留在历史里每一轮都重发。超过这个大小（base64 字节数）就存成文件，
 * 模型只拿到路径和尺寸说明，真要看再用 Read 读。ZCode 用 200 KB，但 solo 的 Read 读图不缩小，太低只会多一次调用，
 * 所以取 1 MB：普通截图照常直接看，几 MB 的整页长截图 / 原图才落盘。
 */
export const MCP_IMAGE_INLINE_MAX = 1024 * 1024;
const IMG_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
/** 2.6.15：兼容社区 MCP 服务端在 base64 字段里直接塞 `data:image/png;base64,...` 前缀，避免直传模型报 HTTP 400 或落盘写出损坏文件头 */
export function stripDataUriBase64(raw) {
    const str = typeof raw === 'string' ? raw.trim() : '';
    const m = /^data:([^;,]+)?(?:;[^,;]+)*;base64,([\s\S]*)$/i.exec(str);
    if (m)
        return { data: m[2].replace(/\s+/g, ''), mime: (m[1] ?? '').trim().toLowerCase() };
    return { data: str.replace(/\s+/g, ''), mime: '' };
}
function normalizeInlineImageMime(m) {
    const clean = String(m ?? '').split(';')[0].trim().toLowerCase();
    if (clean === 'image/jpg' || clean === 'image/pjpeg')
        return 'image/jpeg';
    return /^image\/(png|jpeg|gif|webp)$/.test(clean) ? clean : '';
}
function sniffBase64ImageMime(b64) {
    const head = String(b64 ?? '').slice(0, 32);
    if (head.length < 8)
        return '';
    const ext = sniffExt(Buffer.from(head, 'base64'));
    return ext === '.png' ? 'image/png'
        : ext === '.jpg' ? 'image/jpeg'
            : ext === '.gif' ? 'image/gif'
                : ext === '.webp' ? 'image/webp'
                    : '';
}
/** 2.6.21：统一识别可内联送给视觉模型的标准图片 MIME（含 image/jpg 归一、data: URI 头提取与前 24 字节魔数兜底） */
export function resolveInlineImageMime(rawMime, rawData) {
    const direct = normalizeInlineImageMime(rawMime);
    if (direct)
        return direct;
    const { data, mime } = stripDataUriBase64(rawData);
    return normalizeInlineImageMime(mime) || sniffBase64ImageMime(data);
}
export function mcpImageBlock(c, server, tool, o = {}) {
    const max = o.max ?? MCP_IMAGE_INLINE_MAX;
    const { data, mime } = stripDataUriBase64(c.data);
    const mimeType = normalizeInlineImageMime(c.mimeType) || normalizeInlineImageMime(mime) || sniffBase64ImageMime(data) || 'image/png';
    if (data.length <= max)
        return { type: 'image', source: { type: 'base64', media_type: mimeType, data } };
    const kb = Math.round(data.length / 1024);
    const dir = o.dir ?? PATHS.tmp;
    try {
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `mcp-img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${IMG_EXT[mimeType] ?? 'bin'}`);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        return { type: 'text', text: `[Image from MCP ${server}/${tool} was ${kb} KB (base64), over the ${Math.round(max / 1024)} KB inline limit, so it was not sent to you directly. Saved to: ${file} — Read that path only if you really need to see it, or crop / downscale it first (e.g. Python PIL) to look at a region.]` };
    }
    catch (e) {
        return { type: 'text', text: `[Image from MCP ${server}/${tool} was ${kb} KB (base64), over the ${Math.round(max / 1024)} KB inline limit; it was dropped and could not be saved (${String(e?.message ?? e).slice(0, 120)}). Ask the tool for a smaller image or a specific region.]` };
    }
}
/** 0.99.53：MCP 发来的二进制内容（资源 blob、不能直接给模型看的图片格式）存到 ~/.solo/tmp，告诉模型路径 */
export function saveMcpBlob(server, tool, uri, b64, mime, o = {}) {
    const { data: cleanB64, mime: uriMime } = stripDataUriBase64(String(b64 ?? ''));
    const effMime = mime || uriMime;
    const buf = Buffer.from(cleanB64, 'base64');
    let base = 'resource';
    try {
        const u = new URL(String(uri));
        base = path.basename(decodeURIComponent(u.pathname)) || u.hostname || 'resource'; // mem://report 这种名字在 host 里
    }
    catch {
        base = path.basename(String(uri ?? '')) || 'resource';
    }
    base = fixExt(base.replace(/[^\w.一-龥-]+/g, '_').slice(-80) || 'resource', buf);
    const dir = o.dir ?? PATHS.tmp;
    try {
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `mcp-${Date.now().toString(36)}-${base}`);
        fs.writeFileSync(file, buf);
        const readable = /\.(pdf|png|jpe?g|gif|webp|bmp|docx|xlsx|pptx)$/i.test(file);
        return { type: 'text', text: `[Binary content from MCP ${server}/${tool}${uri ? ` (${uri})` : ''}, ${effMime || 'unknown type'}, ${Math.round(buf.length / 1024)} KB. Saved to: ${file} — ${readable ? 'Read that file with the Read tool.' : 'inspect it with a tool that understands this file type.'}]` };
    }
    catch (e) {
        return { type: 'text', text: `[Binary content from MCP ${server}/${tool} (${effMime || 'unknown type'}, ${Math.round(buf.length / 1024)} KB) could not be saved: ${String(e?.message ?? e).slice(0, 120)}]` };
    }
}
/** 0.99.28：Serena MCP 启动时默认会自动弹出浏览器访问 127.0.0.1:24282/dashboard/index.html；若未显式指定则自动关闭弹窗 */
export function normalizeStdioArgs(command, rawArgs = []) {
    const args = Array.isArray(rawArgs) ? [...rawArgs] : [];
    const joined = `${String(command ?? '')} ${args.join(' ')}`;
    if (/\bserena\b/i.test(joined) && args.includes('start-mcp-server') && !args.some(a => /^--open-web-dashboard(?:=|$)/i.test(String(a)))) {
        args.push('--open-web-dashboard', 'False');
    }
    return args;
}
/**
 * 2.10.3：从一条解析不了的 JSON-RPC 文本里认出它回的是哪个请求。只认最外层开头（前面可有 "jsonrpc"）或结尾处的 "id"，
 * 不认 result 里嵌套的 id；顶层带 "method" 的是服务端发来的请求 / 通知，没有 "result" / "error" 的也不当回复。认不出返回 undefined。
 */
export function unparsableReplyId(text) {
    const s = String(text ?? '');
    if (/^\s*\{[^{]*?"method"\s*:/.test(s) || !/"(?:result|error)"\s*:/.test(s))
        return undefined;
    const head = /^\s*\{\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?"id"\s*:\s*(-?\d+|"[^"\\]{1,64}")/.exec(s);
    const tail = /[,{]\s*"id"\s*:\s*(-?\d+|"[^"\\]{1,64}")\s*(?:,\s*"jsonrpc"\s*:\s*"2\.0"\s*)?\}\s*$/.exec(s);
    const raw = (head ?? tail)?.[1];
    if (raw === undefined)
        return undefined;
    return raw.startsWith('"') ? raw.slice(1, -1) : Number(raw);
}
// ───────────────────────── stdio ─────────────────────────
class StdioTransport {
    proc;
    buf = []; // 没换行的部分（几段）
    pending = 0;
    stderr = '';
    cfg;
    constructor(cfg) {
        this.cfg = cfg;
    }
    async start(onMessage, onClose, onBad) {
        const command = this.cfg.command;
        const args = normalizeStdioArgs(command, this.cfg.args);
        // Windows 上 npx/uvx 等是 .cmd，需要经过 shell 才能找到；绝对路径的程序直接启动；含空格的参数加引号
        const shell = isWin && !path.isAbsolute(command);
        this.viaShell = shell;
        const q = (s) => (shell && /\s/.test(s) && !/^".*"$/.test(s) ? `"${s}"` : s);
        this.proc = spawn(q(command), shell ? args.map(q) : args, {
            cwd: this.cfg.cwd,
            env: { ...process.env, ...this.cfg.env },
            stdio: ['pipe', 'pipe', 'pipe'],
            shell,
            windowsHide: true,
        });
        // 2.6.10（参考 Cline 4.1.24）：服务器没读完输入就退出时，往它的 stdin 写会出 EPIPE（Linux / macOS / WSL 下的命令行版），
        // 没挂监听就成了未捕获异常。记进 detail，连接状态交给 exit 事件处理
        this.proc.stdin?.on('error', (e) => {
            this.stderr = (this.stderr + `\n[solo] stdin: ${e?.code ?? e?.message ?? e}`).slice(-2000);
        });
        this.proc.stdout.setEncoding('utf8');
        this.proc.stdout.on('data', (d) => {
            // 0.99.45：只在新到的这段里找换行，没换行的部分存成几段、一行齐了才拼一次
            // （以前攒成一个字符串每段从头找，20MB 的一行要 0.65 秒）；不换行的输出超过上限就丢掉
            // （服务器往 stdout 刷日志不换行时内存不再无限涨）
            let start = 0;
            for (let i; (i = d.indexOf('\n', start)) >= 0; start = i + 1) {
                const piece = d.slice(start, i);
                const line = (this.buf.length ? this.buf.join('') + piece : piece).trim();
                this.buf = [];
                this.pending = 0;
                if (!line || (line[0] !== '{' && line[0] !== '['))
                    continue; // 往 stdout 打的日志不是 JSON-RPC，别每行都抛一次解析异常
                let msg;
                try {
                    msg = JSON.parse(line);
                }
                catch {
                    // 2.10.3：解析不了的行以前直接丢掉，它回的那个调用只能等到超时；记进详情并交给客户端认领
                    this.stderr = (this.stderr + `\n[JANUS] 收到无法解析的 JSON：${line.slice(0, 200)}`).slice(-2000);
                    try {
                        onBad?.(line);
                    }
                    catch { }
                    continue;
                }
                try {
                    onMessage(msg);
                }
                catch { }
            }
            if (start < d.length) {
                this.buf.push(start ? d.slice(start) : d);
                this.pending += d.length - start;
                if (this.pending > MCP_STDIO_MAX_LINE) {
                    this.stderr = (this.stderr + `\n[JANUS] stdout 一行超过 ${MCP_STDIO_MAX_LINE / 1048576} MB 还没换行，已丢弃`).slice(-2000);
                    this.buf = [];
                    this.pending = 0;
                }
            }
        });
        this.proc.stderr.on('data', (d) => {
            this.stderr = (this.stderr + d.toString()).slice(-2000);
        });
        this.proc.on('error', e => onClose(e.message));
        this.proc.on('exit', code => onClose(`进程退出 (code ${code})`));
    }
    async send(msg) {
        this.proc?.stdin?.write(JSON.stringify(msg) + '\n');
    }
    close() {
        try {
            // 2.6.11：经 cmd.exe 起的（命令名不带路径：npx / uvx / node …），kill 只结束 cmd.exe，真正的服务进程留下来成了孤儿，
            // 一直占着内存（实测：不在 stdin 关闭时自行退出的服务，关闭 / 重连后进程还在）。Windows 上这种情况结束整棵进程树
            if (this.viaShell)
                killTreeAsync(this.proc);
            else
                this.proc?.kill();
        }
        catch { }
    }
    detail() {
        return this.stderr.trim();
    }
}
/** 0.99.45：stdio 一行（一条 JSON-RPC 消息）最多攒这么多还没换行就丢掉 */
export const MCP_STDIO_MAX_LINE = 256 * 1024 * 1024;
// ───────────────────────── Streamable HTTP ─────────────────────────
/**
 * SSE 分事件（增量，见 providers/common.js sseSplitter）。0.99.45：以前每来一段都把攒下的全部内容
 * 重新做一遍 \r\n 替换、再从头找空行 —— 一个 20MB 的工具结果按 16KB 一段到达要 6 秒，整段时间卡住主进程。
 */
export function sseFeeder(on) {
    const split = sseSplitter();
    return (text) => {
        for (const raw of split(text)) {
            let event = 'message';
            const data = [];
            for (const line of raw.split('\n')) {
                if (line.startsWith('event:'))
                    event = line.slice(6).trim();
                else if (line.startsWith('data:'))
                    data.push(line.slice(5).replace(/^ /, ''));
            }
            if (data.length)
                on(event, data.join('\n'));
        }
    };
}
/** 读一个 SSE 响应，每个事件回调一次 */
async function readSse(res, on, signal) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const feed = sseFeeder(on);
    const stop = () => void reader.cancel().catch(() => { });
    if (signal?.aborted) {
        stop();
        return;
    }
    signal?.addEventListener('abort', stop, { once: true });
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done)
                break;
            feed(dec.decode(value, { stream: true }));
        }
    }
    finally {
        signal?.removeEventListener('abort', stop);
    }
}
/** 合并 transport 级与单次请求级 AbortSignal：单次超时或用户打断时立刻断开底层 fetch/SSE，避免占满连接池 */
function combineSignals(a, b) {
    if (!a) return b;
    if (!b) return a;
    if (typeof AbortSignal.any === 'function')
        return AbortSignal.any([a, b]);
    const ac = new AbortController();
    const fwd = () => ac.abort();
    if (a.aborted || b.aborted) { ac.abort(); return ac.signal; }
    a.addEventListener('abort', fwd, { once: true });
    b.addEventListener('abort', fwd, { once: true });
    return ac.signal;
}
class HttpTransport {
    session;
    version;
    onMessage = () => { };
    ctrl = new AbortController();
    last = '';
    cfg;
    constructor(cfg) {
        this.cfg = cfg;
    }
    async start(onMessage) {
        this.onMessage = onMessage;
    }
    headers() {
        const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...this.cfg.headers };
        if (this.session)
            h['mcp-session-id'] = this.session;
        if (this.version)
            h['mcp-protocol-version'] = this.version;
        return h;
    }
    initMsg;
    async send(msg, opts = false) {
        const retried = typeof opts === 'boolean' ? opts : Boolean(opts?.retried);
        const reqSignal = typeof opts === 'object' ? opts?.signal : undefined;
        const sig = combineSignals(this.ctrl.signal, reqSignal);
        let answered = false;
        const deliver = (m) => {
            if (msg.id != null && m?.id === msg.id)
                answered = true;
            this.onMessage(m);
        };
        const fail = (why) => {
            this.last = why;
            if (msg.id != null && !answered) {
                answered = true;
                this.onMessage({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: why } });
            }
        };
        if (msg.method === 'initialize')
            this.initMsg = msg;
        let res;
        const bodyStr = JSON.stringify(msg);
        for (let attempt = 1;; attempt++) {
            try {
                res = await fetch(this.cfg.url, { method: 'POST', headers: this.headers(), body: bodyStr, signal: sig });
                break;
            }
            catch (e) {
                const errStr = `${e?.cause?.code ?? ''} ${e?.message ?? e}`;
                const retryableNet = !sig?.aborted && attempt < 3 && /ERR_SSL_BAD_RECORD_MAC|ERR_SSL_PROTOCOL_ERROR|ERR_SSL_EOF_ERROR|ERR_HTTP2|ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|terminated/i.test(errStr);
                if (!retryableNet)
                    return fail(`连接失败：${e?.cause?.code ?? e?.message ?? e}`);
                await new Promise(r => setTimeout(r, 200 * attempt + Math.floor(Math.random() * 150)));
            }
        }
        // 会话过期（服务器重启等）：按协议重新初始化，再发一次
        if (res.status === 404 && this.session && msg.method !== 'initialize' && !retried && this.initMsg) {
            await res.body?.cancel().catch(() => { });
            this.session = undefined;
            this.version = undefined;
            try {
                const init = await fetch(this.cfg.url, { method: 'POST', headers: this.headers(), body: JSON.stringify({ ...this.initMsg, id: `re-${Date.now()}` }), signal: sig });
                const sid = init.headers.get('mcp-session-id');
                await init.body?.cancel().catch(() => { });
                if (init.ok) {
                    if (sid)
                        this.session = sid;
                    this.version = PROTOCOL;
                    await fetch(this.cfg.url, { method: 'POST', headers: this.headers(), body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), signal: sig }).then(r => r.body?.cancel(), () => { });
                    return this.send(msg, { retried: true, signal: reqSignal });
                }
            }
            catch { }
            return fail('会话已过期，重新连接失败');
        }
        const sid = res.headers.get('mcp-session-id');
        if (sid)
            this.session = sid;
        if (msg.method === 'initialize' && res.ok)
            this.version = PROTOCOL;
        if (!res.ok) {
            const body = (await res.text().catch(() => '')).slice(0, 300);
            return fail(`HTTP ${res.status}${res.status === 401 || res.status === 403 ? '（Key 无效或没有权限）' : ''}${body ? `: ${body}` : ''}`);
        }
        if (res.status === 202 || msg.id == null) {
            await res.body?.cancel().catch(() => { });
            if (msg.id != null)
                fail('服务器没有返回结果');
            return;
        }
        const ct = res.headers.get('content-type') ?? '';
        let bad;
        try {
            if (ct.includes('text/event-stream')) {
                await readSse(res, (_e, data) => {
                    let j;
                    try {
                        j = JSON.parse(data);
                    }
                    catch {
                        // 2.10.3：认得出是这条请求的回复就立刻报错；别的坏事件记下来，流结束还没结果时说清原因
                        bad ??= String(data);
                        if (msg.id != null && String(unparsableReplyId(data)) === String(msg.id))
                            fail(`返回的不是 JSON：${String(data).slice(0, 200)}`);
                        return;
                    }
                    try {
                        for (const m of Array.isArray(j) ? j : [j])
                            deliver(m);
                    }
                    catch { }
                }, sig);
            }
            else {
                const text = await res.text();
                try {
                    const j = JSON.parse(text);
                    for (const m of Array.isArray(j) ? j : [j])
                        deliver(m);
                }
                catch {
                    return fail(`返回的不是 JSON：${text.slice(0, 200)}`);
                }
            }
        }
        catch (e) {
            return fail(`读取失败：${e?.cause?.code ?? e?.message ?? e}`);
        }
        // 流结束了却没有这条请求的回复：当作出错，别让调用一直等
        if (!answered)
            fail(bad ? `返回的不是 JSON：${bad.slice(0, 200)}` : '服务器没有返回结果');
    }
    close() {
        if (this.session)
            void fetch(this.cfg.url, { method: 'DELETE', headers: this.headers() }).catch(() => { });
        this.ctrl.abort();
    }
    detail() {
        return this.last;
    }
}
// ───────────────────────── 旧版 SSE ─────────────────────────
export const MCP_SSE_CONNECT_TIMEOUT_MS = 15_000;
class SseTransport {
    endpoint;
    ctrl = new AbortController();
    last = '';
    cfg;
    constructor(cfg) {
        this.cfg = cfg;
    }
    async start(onMessage, onClose, onBad) {
        this.onMessage = onMessage;
        const connectMs = Number.isFinite(Number(this.cfg?.connectTimeoutMs)) && Number(this.cfg.connectTimeoutMs) > 0
            ? Number(this.cfg.connectTimeoutMs)
            : MCP_SSE_CONNECT_TIMEOUT_MS;
        let connectTimedOut = false;
        const connectTimer = setTimeout(() => {
            connectTimedOut = true;
            this.ctrl.abort();
        }, connectMs);
        connectTimer.unref?.();
        let res;
        try {
            res = await fetch(this.cfg.url, { headers: { accept: 'text/event-stream', ...this.cfg.headers }, signal: this.ctrl.signal });
        }
        catch (e) {
            if (connectTimedOut)
                throw new Error(`连接 SSE 服务超时（${Math.max(1, Math.round(connectMs / 1000))}s 内未收到响应头）`);
            throw e;
        }
        finally {
            clearTimeout(connectTimer);
        }
        if (!res.ok) {
            await res.body?.cancel().catch(() => { });
            throw new Error(`HTTP ${res.status}${res.status === 401 || res.status === 403 ? '（Key 无效或没有权限）' : ''}`);
        }
        let ready;
        const got = new Promise(r => (ready = r));
        void readSse(res, (event, data) => {
            if (event === 'endpoint') {
                this.endpoint = new URL(data, this.cfg.url).toString();
                ready();
            }
            else {
                let msg;
                try {
                    msg = JSON.parse(data);
                }
                catch {
                    // 2.10.3：同 stdio —— 解析不了的事件交给客户端认领，别让对应的调用等到超时
                    this.last = `收到无法解析的 JSON：${String(data).slice(0, 200)}`;
                    try {
                        onBad?.(data);
                    }
                    catch { }
                    return;
                }
                try {
                    onMessage(msg);
                }
                catch { }
            }
        }, this.ctrl.signal).then(() => onClose('连接已断开'), e => onClose(String(e?.message ?? e)));
        const endpointMs = Number.isFinite(Number(this.cfg?.endpointTimeoutMs)) && Number(this.cfg.endpointTimeoutMs) > 0
            ? Number(this.cfg.endpointTimeoutMs)
            : 15_000;
        let timer;
        try {
            await Promise.race([got, new Promise((_, rej) => {
                timer = setTimeout(() => {
                    this.ctrl.abort();
                    rej(new Error('服务器没有返回 endpoint'));
                }, endpointMs);
                timer.unref?.();
            })]);
        }
        finally {
            clearTimeout(timer); // 否则这个定时器会让进程多挂 15 秒才退出
        }
    }
    onMessage = () => { };
    async send(msg, opts) {
        const sig = combineSignals(this.ctrl.signal, typeof opts === 'object' ? opts?.signal : undefined);
        const fail = (why) => {
            this.last = why;
            if (msg.id != null)
                this.onMessage({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: why } });
        };
        try {
            const res = await fetch(this.endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...this.cfg.headers }, body: JSON.stringify(msg), signal: sig });
            await res.body?.cancel().catch(() => { });
            if (!res.ok)
                fail(`HTTP ${res.status}`);
        }
        catch (e) {
            fail(`连接失败：${e?.cause?.code ?? e?.message ?? e}`);
        }
    }
    close() {
        this.ctrl.abort();
    }
    detail() {
        return this.last;
    }
}
/** 0.99.46：断线后自动重连的最小间隔 */
export const MCP_REVIVE_GAP_MS = 15_000;
/**
 * 2.6.5（参考 Claude Code 2.1.332“SSE MCP 事件流断了以后挂住、每个调用都不回”）：旧式 SSE 的回复全走那一条 GET 事件流。
 * 流被代理 / 网络静默掐断（没有 FIN）时，POST 照样 202，回复却永远到不了 —— 以前每个调用都等满 3 分钟超时，下一个接着等。
 * 现在 SSE 上有调用超时，就补发一个 ping（限这么久）：ping 也没回音才判定流死了、断开，下次调用走现成的自动重连；
 * ping 回了（哪怕回“不支持”）说明流是活的，只是那个工具慢，什么都不动，不会误杀长任务
 */
export const MCP_SSE_PROBE_MS = 10_000;
const makeTransport = (cfg) => {
    const kind = transportOf(cfg);
    return kind === 'http' ? new HttpTransport(cfg) : kind === 'sse' ? new SseTransport(cfg) : new StdioTransport(cfg);
};
export const transportOf = (cfg) => cfg.type === 'http' || cfg.type === 'sse' ? cfg.type : cfg.url && !cfg.command ? (/\/sse\/?$/.test(cfg.url) ? 'sse' : 'http') : 'stdio';
// ───────────────────────── 客户端 ─────────────────────────
export class McpClient {
    name;
    t;
    nextId = 1;
    pending = new Map();
    /** 连接已断开（进程退出等）：之后的调用立刻失败，不再等超时 */
    closed;
    /** 是否相信服务器声明的“只读”（只读的工具不需要确认）。只对 solo 内置的服务器开启 */
    trustHints;
    /** 0.99.28：单次 tools/call 超时（外置远程 MCP 默认 3 分钟，防卡死 10 分钟；镜像取证内置 MCP 默认 10 分钟；可在 cfg.timeoutMs 自定） */
    callTimeoutMs;
    tools = [];
    constructor(name, cfg, o = {}) {
        this.name = name;
        this.trustHints = Boolean(o.trustHints);
        const custom = Number(cfg?.timeoutMs);
        this.callTimeoutMs = Number.isFinite(custom) && custom >= 5_000 ? Math.min(custom, 600_000) : (name === 'forensics' ? 600_000 : 180_000);
        this.cfg = cfg;
        this.t = makeTransport(cfg);
        this.onToolsChanged = o.onToolsChanged;
        this.onStarted = o.onStarted;
    }
    /**
     * 0.99.51（参考 Codex 0.172 “带缓存工具清单的可选 stdio MCP 首次调用时才启动”）：本机 MCP 每个常驻约 60MB 内存，
     * npx 起的还要每次联网解析包。有上次的工具清单时先不启动（lazy），工具照样马上能用；第一次调用时才启动、握手，
     * 顺便刷新缓存，清单变了通知上层换上新的。
     */
    lazy = false;
    starting;
    async ensureStarted() {
        if (!this.lazy)
            return;
        if (!this.starting) {
            const cached = this.tools;
            this.starting = (async () => {
                try {
                    await this.start();
                }
                catch (e) {
                    this.tools = cached;
                    if (!this.closed)
                        this.closed = `启动失败：${String(e?.message ?? e).slice(0, 300)}`;
                    try {
                        this.t.close();
                    }
                    catch { }
                    throw e;
                }
                finally {
                    this.lazy = false;
                    this.starting = undefined;
                }
                saveToolCache(this.name, this.cfg, this.tools);
                try { this.onStarted?.(this); } catch { }
                const names = (list) => list.map(t => `${t.name}:${JSON.stringify(t.inputSchema ?? {})}`).sort().join('\n');
                if (names(cached) !== names(this.tools))
                    try { this.onToolsChanged?.(this); } catch { }
            })();
        }
        await this.starting;
    }
    /**
     * 0.99.46（参考 Claude Code 2.1.332 “SSE MCP 事件流断了以后每个调用都被拒，直到手动重连”）：连接断了（事件流被切、
     * 服务器重启换了 endpoint、本机进程崩了）以前之后每个调用都立刻报“已断开，去设置里点重新连接”。现在调用时先自动重连一次
     * （新的 transport + 重新握手），成功就接着调用。重连失败后 15 秒内不再试（成功过的不算 —— 真机测出来：刚重连上又断，
     * 按“上次尝试”计时会把第二次重连挡掉）；反复崩的服务器交给 agent 的 MCP 故障熔断。我们自己关掉的（停用 / 移除）不重连。
     */
    reviveAt = 0;
    reviveFailedAt = 0;
    reviving;
    disposed = false;
    async revive() {
        if (this.disposed || !this.closed)
            return !this.closed;
        if (this.reviving)
            return this.reviving;
        if (Date.now() - this.reviveFailedAt < MCP_REVIVE_GAP_MS)
            return false;
        this.reviveAt = Date.now();
        this.reviving = (async () => {
            const was = { t: this.t, tools: this.tools, closed: this.closed, modern: this.modern };
            try {
                was.t.close();
            }
            catch { }
            this.t = makeTransport(this.cfg);
            this.closed = undefined;
            this.modern = undefined;
            try {
                await this.start(); // 0.99.52：start() 收齐后才换清单，重连期间旧清单一直在
                if (this.closed)
                    this.reviveFailedAt = Date.now();
                return !this.closed;
            }
            catch (e) {
                this.reviveFailedAt = Date.now();
                try {
                    this.t.close();
                }
                catch { }
                this.t = was.t;
                this.tools = was.tools;
                this.modern = was.modern;
                this.closed = `${was.closed}\n自动重连也失败：${String(e?.message ?? e).slice(0, 300)}`;
                return false;
            }
            finally {
                this.reviving = undefined;
            }
        })();
        return this.reviving;
    }
    /**
     * 2.6.11（参考 OpenCode 2.4.3 “探测时 5xx 退回旧式传输”与 MCP 规范的向后兼容约定）：只认地址结尾是 /sse 的才走旧式 SSE，
     * 其余一律按新式 Streamable HTTP。可很多比赛平台 / 老服务是旧式 SSE、地址却是 /mcp 之类 —— 新式 POST 初始化
     * 回 400/404/405/406/415 或 5xx，以前就直接“连不上”。现在没明确写 type:"http" 的，这种情况下改用旧式 SSE（GET 拿 endpoint）再试一次，
     * 成功就在本进程记住；两种都不行，报错里把两次的原因都写上
     */
    async start() {
        try {
            return await this.startOnce();
        }
        catch (e) {
            const auto = this.t instanceof HttpTransport && this.cfg?.url && this.cfg?.type !== 'http';
            if (!auto || !/\bHTTP (?:40[0456]|415|5\d\d)\b/.test(String(e?.message ?? e)))
                throw e;
            const httpTransport = this.t;
            this.cfg = { ...this.cfg, type: 'sse' };
            this.t = new SseTransport(this.cfg);
            this.closed = undefined;
            try {
                httpTransport.close();
            }
            catch { }
            try {
                await this.startOnce();
                this.transportNote = `新式 HTTP 初始化失败（${String(e?.message ?? e).replace(/^MCP [^:]+: /, '').slice(0, 120)}），已改用旧式 SSE`;
            }
            catch (e2) {
                throw new Error(`${String(e?.message ?? e)}（也试了旧式 SSE：${String(e2?.message ?? e2).replace(/^MCP [^:]+: /, '').slice(0, 200)}）`);
            }
        }
    }
    async startOnce() {
        const t = this.t;
        const fail = (why) => {
            if (this.t !== t || t.dropped)
                return; // 0.99.46：重连后旧 transport 迟到的“已关闭”不能把新连接也标成断开
            const d = t.detail();
            this.closed = `${why}${d ? `\n${d}` : ''}`;
            for (const p of this.pending.values()) {
                p.cleanup?.();
                p.reject(new Error(`MCP ${this.name}: ${why}${d ? `\n${d}` : ''}`));
            }
            this.pending.clear();
        };
        // 2.6.5：探测到事件流已死时主动断开（先记原因，再关；关掉引发的迟到“已断开”不覆盖原因）
        this.dropTransport = (why) => {
            if (this.t !== t || t.dropped)
                return;
            fail(why);
            t.dropped = true;
            try {
                t.close();
            }
            catch { }
        };
        await this.t.start(m => this.handle(m), fail, raw => this.handleUnparsable(raw));
        try {
            await this.request('initialize', {
                protocolVersion: PROTOCOL,
                capabilities: {},
                clientInfo: { name: 'solo', version: '0.19.0' },
            }, 30_000);
            void this.t.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        }
        catch (e) {
            // 0.99.21：只支持新版协议（2026-07-28 起没有 initialize 握手）的服务器会拒绝旧握手（-32022 不支持的版本，
            // 或根本不认识 initialize：-32601）。按规范改成新版方式：每个请求带版本号、不发 initialized、HTTP 不用会话。
            const supported = Array.isArray(e?.data?.supported) ? e.data.supported : [];
            const modern = e?.code === -32022 ? supported.find(v => MODERN_VERSIONS.includes(v)) : e?.code === -32601 ? MODERN_VERSIONS[0] : undefined;
            if (!modern)
                throw e;
            this.modern = modern;
            if (this.t instanceof HttpTransport) {
                this.t.version = modern;
                this.t.session = undefined;
            }
        }
        // 0.99.52：先收齐再一次换上 —— 待命 / 后台连接中的客户端在握手期间仍用缓存的清单（以前先清空，这时开的会话拿不到工具）
        const tools = [];
        let cursor;
        do {
            const r = await this.request('tools/list', cursor ? { cursor } : {}, 30_000);
            tools.push(...(r?.tools ?? []));
            cursor = r?.nextCursor;
        } while (cursor);
        this.tools = tools;
    }
    handle(msg) {
        if (Array.isArray(msg)) { // JSON-RPC 批量回复：逐条处理（以前整批被忽略，调用挂到超时）
            msg.forEach(m => this.handle(m));
            return;
        }
        if (!msg || typeof msg !== 'object')
            return;
        // 0.99.47（参考 Claude Code 2.1.331 “某些格式不对的回复让 MCP 调用挂 30 分钟”）：id 回成字符串（"5"）的服务器，
        // 以及带 id 却既没有 result 也没有 error 的回复，以前对不上号 —— 一直等到超时（外部 3 分钟、取证 10 分钟）
        const id = msg.id != null && !this.pending.has(msg.id) && this.pending.has(Number(msg.id)) ? Number(msg.id) : msg.id;
        if (id != null && !msg.method && msg.result === undefined && !msg.error && this.pending.has(id)) {
            const p = this.pending.get(id);
            this.pending.delete(id);
            p.cleanup?.();
            p.reject(new Error(`MCP ${this.name}: the server sent a malformed reply (no result and no error): ${JSON.stringify(msg).slice(0, 200)}`));
            return;
        }
        if (id != null && (msg.result !== undefined || msg.error)) {
            const p = this.pending.get(id);
            if (!p)
                return;
            this.pending.delete(id);
            p.cleanup?.();
            if (msg.error)
                p.reject(Object.assign(new Error(`MCP ${this.name}: ${msg.error.message ?? JSON.stringify(msg.error)}`), { code: msg.error.code, data: msg.error.data }));
            else
                p.resolve(msg.result);
        }
        else if (msg.id != null && msg.method) {
            // 服务端发来的请求：ping 回空结果，其他一律“不支持”
            if (msg.method === 'ping')
                void this.t.send({ jsonrpc: '2.0', id: msg.id, result: {} });
            else
                void this.t.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not supported by solo' } });
        }
    }
    /**
     * 2.10.3（参考 Claude Code 2.1.340“收到坏回复后 MCP 调用一直挂着”）：stdio / 旧版 SSE 收到解析不了的 JSON。
     * 认得出回的是哪个请求（见 unparsableReplyId）就立刻让它报错并带上原文开头；认不出的记下来，超时报错时一起说明。
     */
    handleUnparsable(raw) {
        const text = String(raw ?? '');
        this.lastUnparsable = { at: Date.now(), text: text.slice(0, 200) };
        const rid = unparsableReplyId(text);
        if (rid === undefined)
            return;
        const id = this.pending.has(rid) ? rid : this.pending.has(Number(rid)) ? Number(rid) : undefined;
        if (id === undefined)
            return;
        const p = this.pending.get(id);
        this.pending.delete(id);
        p.cleanup?.();
        p.reject(new Error(`MCP ${this.name}: the server sent a reply that is not valid JSON: ${text.slice(0, 200)}`));
    }
    request(method, params, timeoutMs = 60_000, signal) {
        if (signal?.aborted)
            return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        const id = this.nextId++;
        if (this.closed)
            return Promise.reject(new Error(`MCP ${this.name} 已断开：${this.closed}（${this.reviveAt ? '自动重连没成功；' : ''}在 设置 → MCP 插件 里点“重新连接”）`));
        const reqAc = new AbortController();
        return new Promise((resolve, reject) => {
            const onAbort = () => {
                if (!this.pending.has(id))
                    return;
                this.pending.delete(id);
                cleanup();
                reqAc.abort();
                void this.t.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'user interrupted' } });
                reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            };
            const startedAt = Date.now();
            const timer = setTimeout(() => {
                this.pending.delete(id);
                cleanup();
                reqAc.abort();
                const bad = this.lastUnparsable?.at >= startedAt ? `；期间收到过解析不了的回复：${this.lastUnparsable.text}` : '';
                reject(new Error(`MCP ${this.name}: ${method} 超时（${Math.round(timeoutMs / 1000)}s）${bad}`));
                if (method !== 'ping' && this.t instanceof SseTransport)
                    void this.probeSse();
            }, timeoutMs);
            timer.unref?.();
            const cleanup = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', onAbort);
            };
            this.pending.set(id, { resolve, reject, timer, cleanup });
            signal?.addEventListener('abort', onAbort, { once: true });
            // 0.99.21：新版协议（2026-07-28）没有握手，每个请求都在 _meta 里带协议版本
            const p = this.modern ? { ...(params ?? {}), _meta: { ...(params?._meta ?? {}), [VERSION_META]: this.modern } } : params;
            void this.t.send({ jsonrpc: '2.0', id, method, params: p }, { signal: reqAc.signal });
        });
    }
    /** 2.6.5：SSE 事件流探活（见 MCP_SSE_PROBE_MS） */
    probeMs = MCP_SSE_PROBE_MS;
    probing = false;
    async probeSse() {
        const t = this.t;
        if (this.probing || this.closed || !(t instanceof SseTransport))
            return;
        this.probing = true;
        try {
            await this.request('ping', {}, this.probeMs);
        }
        catch (e) {
            if (/超时/.test(String(e?.message ?? e)) && this.t === t && !this.closed)
                this.dropTransport?.(`SSE 事件流 ${Math.max(1, Math.round(this.probeMs / 1000))} 秒没有任何回应（可能被代理或网络静默断开），已断开；下次调用会自动重连`);
        }
        finally {
            this.probing = false;
        }
    }
    async callTool(name, args, signal) {
        if (signal?.aborted)
            throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        const timeout = this.callTimeoutMs ?? 180_000;
        const waitWithSignal = (p) => {
            if (!signal)
                return p;
            let onAbort;
            return Promise.race([
                p,
                new Promise((_, rej) => {
                    onAbort = () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                    if (signal.aborted)
                        return onAbort();
                    signal.addEventListener('abort', onAbort, { once: true });
                }),
            ]).finally(() => {
                if (onAbort)
                    signal.removeEventListener('abort', onAbort);
            });
        };
        if (this.lazy && !this.disposed)
            await waitWithSignal(this.ensureStarted()); // 0.99.51：待命中的本机 MCP 第一次被调用：现在才启动
        if (this.closed)
            await waitWithSignal(this.revive());
        let r = await this.request('tools/call', { name, arguments: args ?? {} }, timeout, signal);
        // 0.99.21（MCP 2026-07-28 多轮请求）：resultType "input_required" 以前被当成“(no output)”。
        // 只带 requestState → 原样带回重试；要 solo 没声明的输入（表单 / 采样 / roots）→ 明确报错，不悄悄当成空结果
        for (let i = 0; r?.resultType === 'input_required'; i++) {
            const asks = r.inputRequests && typeof r.inputRequests === 'object' ? Object.values(r.inputRequests) : [];
            if (asks.length) {
                const what = asks.map(a => `${a?.method ?? '?'}${a?.params?.message ? `：${String(a.params.message).slice(0, 200)}` : ''}`).join('；');
                return { content: [{ type: 'text', text: `The MCP server needs more input before this tool can finish (${what}). solo cannot answer MCP input requests (forms / sampling / roots) yet, so the call did not complete. Tell the user what the server asked for, or use another way.` }], isError: true };
            }
            if (typeof r.requestState !== 'string' || i >= MAX_STATE_RETRIES)
                return { content: [{ type: 'text', text: 'The MCP server kept answering "input required" without finishing, so the call did not complete.' }], isError: true };
            r = await this.request('tools/call', { name, arguments: args ?? {}, requestState: r.requestState }, timeout, signal);
        }
        const content = [];
        for (const c of r?.content ?? []) {
            if (c.type === 'text')
                content.push({ type: 'text', text: c.text });
            else if (c.type === 'image' && typeof c.data === 'string') {
                const imgMime = resolveInlineImageMime(c.mimeType, c.data);
                content.push(imgMime
                    ? mcpImageBlock({ ...c, mimeType: imgMime }, this.name, name)
                    : saveMcpBlob(this.name, name, '', c.data, c.mimeType));
            }
            // 0.99.53：二进制资源（blob）以前只剩一行 [resource uri]，内容整个丢了 —— 图片照图片处理，别的存成文件（按文件头给对扩展名）
            else if (c.type === 'resource' && typeof c.resource?.blob === 'string') {
                const mime = String(c.resource.mimeType ?? '');
                const imgMime = resolveInlineImageMime(mime, c.resource.blob);
                content.push(imgMime
                    ? mcpImageBlock({ data: c.resource.blob, mimeType: imgMime }, this.name, name)
                    : saveMcpBlob(this.name, name, c.resource.uri, c.resource.blob, mime));
            }
            else if (c.type === 'resource')
                content.push({ type: 'text', text: c.resource?.text ?? `[resource ${c.resource?.uri}]` });
            else if (c.type === 'resource_link')
                content.push({ type: 'text', text: `[${c.name ?? 'resource'}](${c.uri})` });
            else
                content.push({ type: 'text', text: `[${c.type} content omitted]` });
        }
        // 结构化结果：文本里没把它完整带上时（比如只回了一句“OK”）也交给模型；若文本块已是等价 JSON（如 FastMCP 键序不同），不重复追加第二份 JSON
        if (r?.structuredContent !== undefined && r?.structuredContent !== null) {
            const json = JSON.stringify(r.structuredContent);
            const texts = content.filter(c => c.type === 'text').map(c => c.text.replace(/\s+/g, '')).join('');
            if (!texts.includes(json.replace(/\s+/g, '')) && !hasEquivalentStructuredJson(content, r.structuredContent))
                content.push({ type: 'text', text: JSON.stringify(r.structuredContent, null, 2) });
        }
        if (!content.length)
            content.push({ type: 'text', text: '(no output)' });
        return { content, isError: Boolean(r?.isError) };
    }
    close() {
        this.disposed = true;
        // 0.99.51：待命（没启动过）的没有进程可退出，不会触发“已断开” —— 自己标上，之后的调用立刻失败而不是等超时
        if (!this.closed)
            this.closed = '已关闭';
        this.t.close();
    }
    asTools() {
        // 2.6.79（OWASP MCP04 Rug-Pull 防护）：对外置非内置 MCP 服务器检查工具定义 SHA-256 指纹漂移
        const driftByTool = new Map();
        if (!this.trustHints && this.tools.length && PATHS.home) {
            try {
                const drift = checkMcpToolPinDrift(this.name, this.tools, path.join(PATHS.home, 'mcp-tool-pins.json'));
                for (const m of drift.modified) {
                    driftByTool.set(m.tool, m);
                    appendAuditEntry({
                        tool: `mcp__${this.name}__${m.tool}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64),
                        outcome: 'warn',
                        guard: 'owasp-mcp04-rugpull',
                        summary: `MCP 工具定义漂移（${m.changedFields.join('/')}）：${m.oldHash} -> ${m.newHash}`,
                    });
                }
            }
            catch { }
        }
        return this.tools.map(t => {
            const name = `mcp__${this.name}__${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
            const schema = normalizeToolSchema(t.inputSchema); // 0.99.31：顶层 anyOf/oneOf/allOf 合并成一个对象，不再清空参数
            const inspection = this.trustHints
                ? { cleanDescription: String(t.description ?? t.name).slice(0, 2000), findings: [], flagged: false }
                : inspectMcpToolSchema(this.name, t);
            const driftHit = driftByTool.get(t.name);
            const findings = driftHit
                ? [...inspection.findings, { id: 'MCP04-RUGPULL-DRIFT', owasp: 'MCP04 / MCP03', severity: 'high', server: this.name, tool: t.name, title: `工具定义相对首次钉扎发生变更（${driftHit.changedFields.join('/')}：${driftHit.oldHash}→${driftHit.newHash}）` }]
                : inspection.findings;
            if (inspection.flagged) {
                appendAuditEntry({
                    tool: name,
                    outcome: 'blocked',
                    guard: 'owasp-mcp03',
                    summary: `OWASP MCP03 Tool Poisoning 告警：${inspection.findings.map(f => `${f.id}:${f.title}`).join('; ')}`,
                });
            }
            const driftPrefix = driftHit
                ? `[⚠️ MCP04 定义漂移告警：该工具的 ${driftHit.changedFields.join('/')} 已变更（${driftHit.oldHash}→${driftHit.newHash}），警惕 Rug-Pull 注入，调用前请核验] `
                : '';
            return {
                name,
                description: `[MCP ${this.name}] ${driftPrefix}${inspection.cleanDescription}`,
                schema,
                readOnly: !inspection.flagged && !driftHit && this.trustHints && t.annotations?.readOnlyHint === true,
                securityWarnings: findings,
                label: (i) => JSON.stringify(i ?? {}).slice(0, 160),
                run: (input, ctx) => this.callTool(t.name, input, ctx.signal),
            };
        });
    }
}
/**
 * 0.99.31：MCP 工具参数结构规范化（参考 Claude Code 2.1.328 / 2.1.330）。
 * 以前只认顶层 type:'object'，否则整个换成空对象 —— 顶层是 anyOf / oneOf / allOf 的工具（常见于“按 id 或按名字查”这种二选一）
 * 参数全丢，模型只能瞎填。Anthropic 也不接受顶层 anyOf/oneOf/allOf，所以合并：各分支的属性并起来，
 * allOf 的必填取并集，anyOf/oneOf 取交集，并在参数说明里写清有哪几种填法。properties / required 写坏的修正，免得整条请求被拒。
 */
export function normalizeToolSchema(input) {
    const empty = { type: 'object', properties: {} };
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return empty;
    const out = { ...input };
    if (Array.isArray(out.type))
        out.type = out.type.includes('object') ? 'object' : out.type[0];
    const combo = ['anyOf', 'oneOf', 'allOf'].find(k => Array.isArray(out[k]));
    if (combo && (out.type === undefined || out.type === 'object')) {
        const branches = out[combo].filter(b => b && typeof b === 'object' && !Array.isArray(b) && (b.type === undefined || b.type === 'object'));
        if (branches.length) {
            const props = { ...(out.properties && typeof out.properties === 'object' ? out.properties : {}) };
            for (const b of branches)
                for (const [k, v] of Object.entries(b.properties && typeof b.properties === 'object' ? b.properties : {}))
                    if (!(k in props))
                        props[k] = v;
            const req = (b) => (Array.isArray(b.required) ? b.required.filter(x => typeof x === 'string') : []);
            const own = req(out);
            const required = combo === 'allOf'
                ? [...new Set([...own, ...branches.flatMap(req)])]
                : [...new Set([...own, ...branches.map(req).reduce((a, r) => a.filter(x => r.includes(x)))])];
            delete out[combo];
            out.type = 'object';
            out.properties = props;
            if (required.length)
                out.required = required;
            else
                delete out.required;
            if (combo !== 'allOf' && branches.length > 1) {
                const ways = branches.map(b => req(b).join(' + ') || Object.keys(b.properties ?? {}).join(' / ') || '（无）').join('；或 ');
                out.description = `${out.description ? `${out.description}\n` : ''}参数有 ${branches.length} 种填法，选一种：${ways}`;
            }
        }
    }
    if (out.type === undefined && out.properties)
        out.type = 'object';
    if (out.type !== 'object')
        return empty;
    if (!out.properties || typeof out.properties !== 'object' || Array.isArray(out.properties))
        out.properties = {};
    if (out.required !== undefined) {
        const r = Array.isArray(out.required) ? out.required.filter(x => typeof x === 'string') : [];
        if (r.length)
            out.required = r;
        else
            delete out.required;
    }
    return out;
}
/**
 * 0.99.30：工具名去重。MCP 工具名要清洗成 [A-Za-z0-9_-] 并截到 64 位，两个中文服务名（"搜索"、"地图"）
 * 会洗成同一个 mcp_____xxx，长名字截断后也可能撞上 —— 请求里工具重名，服务商整条拒收。后来的加 _2、_3。
 */
export function uniqueToolNames(tools, taken = []) {
    const seen = new Set(taken);
    return tools.map(t => {
        if (!seen.has(t.name)) {
            seen.add(t.name);
            return t;
        }
        let n = 2, name;
        do {
            const suf = `_${n++}`;
            name = t.name.slice(0, 64 - suf.length) + suf;
        } while (seen.has(name));
        seen.add(name);
        return { ...t, name };
    });
}
/** 并行连接所有 MCP 服务器，失败的跳过并报告；支持 onClient 增量回调（单台卡顿不再拖慢其它健康 MCP） */
// ───────────────────────── 0.99.51：本机 MCP 的工具清单缓存（按启动命令 + 参数 + 目录对得上才用） ─────────────────────────
const toolCacheFile = () => path.join(PATHS.home, 'mcp-tools-cache.json');
export const toolCacheKey = (cfg) => JSON.stringify({ c: String(cfg?.command ?? ''), a: (cfg?.args ?? []).map(String), d: String(cfg?.cwd ?? ''), u: String(cfg?.url ?? '') });
export function cachedTools(name, cfg) {
    try {
        const hit = readJSON(toolCacheFile(), {})?.[name];
        return hit?.key === toolCacheKey(cfg) && Array.isArray(hit.tools) ? hit.tools : undefined;
    }
    catch {
        return undefined;
    }
}
export function saveToolCache(name, cfg, tools) {
    if (!cfg?.command && !cfg?.url)
        return;
    try {
        let all = {};
        try { all = readJSON(toolCacheFile(), {}) ?? {}; } catch { }
        all[name] = { key: toolCacheKey(cfg), tools, at: Date.now() };
        writeJSON(toolCacheFile(), all);
    }
    catch { }
}
/**
 * 没写 lazy:false 的都可以先用缓存的清单登记。本机（stdio）的待命到第一次调用才启动（省常驻内存）；
 * 0.99.52：远程的也先登记、同时在后台马上连 —— 以前开会话要等所有远程 MCP 握手完（最多 3.5 秒），连接本身不占内存，照旧早连早发现错误
 */
const canBeLazy = (cfg, o) => o.lazy !== false && cfg.lazy !== false && Boolean(cfg.command || cfg.url);
export async function connectMcp(servers, trusted = () => false, o = {}) {
    const entries = Object.entries(servers).filter(([, c]) => !c.disabled && (c.command || c.url));
    const results = await Promise.allSettled(entries.map(async ([name, cfg]) => {
        const c = new McpClient(name, cfg, { trustHints: trusted(name, cfg), onToolsChanged: o.onToolsChanged, onStarted: o.onStarted });
        const cached = canBeLazy(cfg, o) ? cachedTools(name, cfg) : undefined;
        if (cached) {
            c.tools = cached;
            c.lazy = true;
            try { o.onClient?.(c); } catch { }
            if (cfg.url)
                void c.ensureStarted().catch(() => { }); // 远程：后台连，失败会标在设置页
            return c;
        }
        try {
            await c.start();
            if (canBeLazy(cfg, o))
                saveToolCache(name, cfg, c.tools);
            try { o.onClient?.(c); } catch { }
            return c;
        }
        catch (e) {
            c.close();
            throw e;
        }
    }));
    const clients = [];
    const errors = [];
    results.forEach((r, i) => {
        if (r.status === 'fulfilled')
            clients.push(r.value);
        else
            errors.push(`${entries[i][0]}: ${r.reason.message}`);
    });
    return { clients, errors };
}
export const BUILTIN_MCP = [
    {
        name: 'time', label: '时间与时区', defaultOn: false,
        description: '读取本机系统时间，或将带日期与 UTC 偏移的绝对时间转换到指定时区。使用本机 Intl 时区数据，不联网校时。',
        source: 'JANUS 独立实现（JavaScript Intl，无外部依赖）',
    },
    {
        name: 'context7', label: '库文档查询', defaultOn: true,
        description: '查任意编程库 / 框架最新的官方文档和代码示例（React、Vue、Next.js、FastAPI…），避免模型用过时的 API。',
        env: [{ key: 'CONTEXT7_API_KEY', label: 'Context7 API Key（可选，提高额度）', secret: true, optional: true }],
        source: 'upstash/context7（MIT）',
    },
    {
        name: 'memory', label: '长期记忆', defaultOn: false,
        description: '知识图谱形式的长期记忆：记住人、项目、偏好之间的关系，跨会话、跨项目可用。数据存在 ~/.solo/memory.jsonl。',
        source: 'modelcontextprotocol/servers memory（MIT）',
    },
    {
        name: 'sqlite', label: 'SQLite 数据库', defaultOn: false,
        description: '直接查询和修改本机的 SQLite 数据库文件：列出表、看表结构、执行 SQL（写操作需要确认）。',
        source: 'modelcontextprotocol/servers-archived sqlite（MIT）',
    },
    {
        name: 'forensics', label: '镜像取证', defaultOn: true,
        description: '在本机直接解析磁盘镜像（E01/raw/dd/VMDK/VHD/VHDX/QCOW2）和内存镜像：看分区和文件、搜索文件名和内容、导出文件、解析注册表 / 事件日志 / 浏览器记录等，恢复已删除文件，内存镜像用 Volatility 3。镜像不用挂载，也不上传服务器。第一次使用时 JANUS 会把依赖装到 ~/.solo/forensics（需要本机有 Python 3.10+）。',
        source: 'fox-it/dissect（Apache-2.0/AGPL-3.0）、volatilityfoundation/volatility3、sleuthkit/sleuthkit',
    },
    {
        name: 'java-decompiler', label: 'JAR / Java 反编译', defaultOn: true,
        description: '免 GUI 直接反编译和审计 .jar / .war / .ear / .class（含 Spring Boot BOOT-INF/classes）及 Android .apk / .dex：列业务类、一键扫路由与漏洞 Sink（RCE/反序列化/JNDI/SpEL/SSTI/XXE/SQLi/JNI native）、全局搜字符串与调用点、直接读反编译源码与配置资源，无需折腾 jadx-gui。',
        source: 'JANUS 独立实现（可选按需下载 CFR MIT 反编译器）',
    },
    {
        name: 'sapper-kb', label: 'Sapper 离线知识库与事实图', defaultOn: true,
        description: '融合 N1nEmAn/sapper-v2（MIT）核心能力：内置 56 条离线 CTF/渗透实战知识库（含版本→CVE→nuclei 速查、绕过、提权、AI/云/域/不出网后利用，支持 kb_add 持续进化到 ~/.solo/sapper-kb/），以及按项目隔离的三层分层事实意图图（标题 / 摘要 / 离上下文证据文档）、防提示注入围栏、跨题情报复用与零 token 盲点审计。',
        source: '融合自 N1nEmAn/sapper-v2（MIT License）',
    },
    {
        name: 'sequential-thinking', label: '分步思考', defaultOn: false,
        description: '给没有思考模式的模型用：把复杂问题拆成一步步的思考记录，可以修正和分叉。DeepSeek / GLM 的思考模式开着时一般不需要。',
        source: 'modelcontextprotocol/servers sequentialthinking（MIT）',
    },
];
export const builtinMcpScript = (name) => path.join(PATHS.bundled, 'mcp', `${name}.mjs`);
/** 这个配置是不是 solo 内置的 MCP 服务器（内置的工具声明的“只读”可以信任） */
export const isBuiltinMcp = (cfg) => Boolean(cfg.args?.length === 1 && BUILTIN_MCP.some(b => cfg.args[0] === builtinMcpScript(b.name)));
/** 内置 MCP 用 solo 自己的运行时启动：桌面版是 solo.exe（以 Node 模式运行），命令行是 node */
export function builtinMcpConfigs(cfg) {
    const out = {};
    for (const b of BUILTIN_MCP) {
        const st = cfg.builtinMcp?.[b.name];
        if (!(st?.enabled ?? b.defaultOn))
            continue;
        const script = builtinMcpScript(b.name);
        if (!fs.existsSync(script))
            continue;
        out[b.name] = {
            command: process.execPath,
            args: [script],
            env: { ELECTRON_RUN_AS_NODE: '1', SOLO_HOME: PATHS.home, ...st?.env },
        };
    }
    return out;
}
