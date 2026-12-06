import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appendAuditEntry } from './audit-ledger.js';
import { resolveSoloHome } from './solo-home.js';

const MAX_RECORD_BYTES = 512 * 1024;
const SECRET_KEY = /pass(?:word|wd)?|token|secret|credential|api.?key|auth|cookie|session|signature|private.?key/i;
const SAFE_HEADERS = new Set(['accept', 'content-type', 'content-length', 'date', 'host', 'cache-control', 'content-encoding']);
const MASK = '[REDACTED]';

export function trafficDirectory() {
    return path.join(resolveSoloHome(), 'sentinel', 'traffic');
}

function safeText(value, max = 64 * 1024) {
    let text;
    if (Buffer.isBuffer(value)) text = value.toString('utf8');
    else if (typeof value === 'string') text = value;
    else if (value == null) text = '';
    else {
        try { text = JSON.stringify(value); } catch { text = String(value); }
    }
    if (!text) return '';
    if (/^\s*[\[{]/.test(text)) {
        try {
            text = JSON.stringify(JSON.parse(text), (key, val) => SECRET_KEY.test(key) ? MASK :
                (typeof val === 'string' && /(?:Bearer|Basic)\s+\S+|-----BEGIN .*PRIVATE KEY-----/i.test(val)) ? MASK : val);
        } catch { return '[未保存无法完整解析的结构化正文]'; }
    } else if (SECRET_KEY.test(text) || /(?:Bearer|Basic)\s+\S+|-----BEGIN .*PRIVATE KEY-----/i.test(text)) {
        return MASK;
    }
    return text.length > max ? `${text.slice(0, max)}[TRUNCATED]` : text;
}

function safeUrl(url) {
    for (const key of [...url.searchParams.keys()]) {
        if (SECRET_KEY.test(key) || /^key$/i.test(key))
            url.searchParams.set(key, '[REDACTED]');
    }
    return `${url.origin}${url.pathname}${url.search}`;
}

export function redactTrafficHeaders(headers = {}) {
    const result = Object.create(null);
    const entries = Array.isArray(headers) ? headers : Object.entries(headers ?? {});
    for (const [rawName, rawValue] of entries) {
        const name = String(rawName).slice(0, 200);
        result[name] = SAFE_HEADERS.has(name.toLowerCase()) ? safeText(rawValue, 4096) : MASK;
    }
    return result;
}

function normalizeRecord(input = {}) {
    const timestamp = Number.isFinite(Number(input.ts)) ? Number(input.ts) : Date.now();
    let url;
    try { url = new URL(String(input.url ?? 'http://unknown/')); } catch { throw new Error('流量 URL 格式无效'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('只支持 HTTP/HTTPS 流量记录');
    const request = input.request ?? {};
    const response = input.response ?? {};
    const record = {
        id: /^[a-zA-Z0-9_-]{1,100}$/.test(String(input.id ?? '')) ? String(input.id) : crypto.randomUUID(),
        ts: timestamp,
        projectId: String(input.projectId ?? '').slice(0, 500),
        mode: input.mode === 'transparent' ? 'transparent' : 'proxy',
        method: String(input.method ?? 'GET').toUpperCase().slice(0, 32),
        url: safeUrl(url),
        scheme: url.protocol.slice(0, -1),
        host: url.hostname.toLowerCase(),
        port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname || '/',
        query: url.search.slice(1),
        status: Number.isInteger(Number(input.status)) ? Number(input.status) : null,
        durationMs: Number.isFinite(Number(input.durationMs)) ? Math.max(0, Number(input.durationMs)) : null,
        request: { headers: redactTrafficHeaders(request.headers), body: safeText(request.body) },
        response: { headers: redactTrafficHeaders(response.headers), body: safeText(response.body) },
        reqSize: Number(input.reqSize) || Buffer.byteLength(safeText(request.body)),
        respSize: Number(input.respSize) || Buffer.byteLength(safeText(response.body)),
        error: safeText(input.error ?? '', 1000),
        note: safeText(input.note ?? '', 1000),
    };
    let encoded = JSON.stringify(record);
    if (Buffer.byteLength(encoded) > MAX_RECORD_BYTES) {
        record.request.body = safeText(record.request.body, 16 * 1024);
        record.response.body = safeText(record.response.body, 16 * 1024);
        record.note = `${record.note} [record truncated]`.trim();
        encoded = JSON.stringify(record);
        if (Buffer.byteLength(encoded) > MAX_RECORD_BYTES) throw new Error('流量记录超过安全大小限制');
    }
    return { record, encoded };
}

export function recordTraffic(input) {
    const { record, encoded } = normalizeRecord(input);
    const dir = trafficDirectory();
    fs.mkdirSync(dir, { recursive: true });
    const day = new Date(record.ts).toISOString().slice(0, 10);
    const file = path.join(dir, `${day}.jsonl`);
    fs.appendFileSync(file, encoded + '\n', { encoding: 'utf8', mode: 0o600 });
    appendAuditEntry({
        domain: 'auto', tool: 'sentinel.traffic.capture', outcome: 'allow', guard: 'host-filtered-proxy',
        summary: `${record.method} ${record.host} ${record.status ?? 'tunnel'}`, durationMs: record.durationMs ?? 0,
        now: new Date(record.ts),
    });
    return record;
}

function* readRecords() {
    const dir = trafficDirectory();
    let files;
    try { files = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    const names = files.filter(e => e.isFile() && /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(e.name)).map(e => e.name).sort().reverse();
    for (const name of names) {
        const fd = fs.openSync(path.join(dir, name), 'r');
        try {
            let end = fs.fstatSync(fd).size, tail = Buffer.alloc(0);
            while (end) {
                const start = Math.max(0, end - 65536);
                const block = Buffer.alloc(end - start);
                if (fs.readSync(fd, block, 0, block.length, start) !== block.length) throw new Error('流量日志已变更，请重新检索');
                const buf = Buffer.concat([block, tail]);
                let right = buf.length;
                while (right > 0) {
                    const nl = buf.lastIndexOf(10, right - 1);
                    if (nl < 0) break;
                    if (nl + 1 < right) yield JSON.parse(buf.toString('utf8', nl + 1, right));
                    right = nl;
                }
                tail = buf.subarray(0, right);
                if (tail.length > MAX_RECORD_BYTES) throw new Error('流量记录超过大小限制');
                end = start;
            }
            if (tail.length) yield JSON.parse(tail.toString('utf8'));
        } finally { fs.closeSync(fd); }
    }
}

export function searchTraffic(filters = {}) {
    const method = filters.method ? String(filters.method).toUpperCase() : '';
    const status = filters.status == null || filters.status === '' ? null : Number(filters.status);
    const host = String(filters.host ?? '').trim().toLowerCase();
    const keyword = String(filters.keyword ?? filters.bodyKeyword ?? filters.body ?? '').trim().toLowerCase();
    const query = String(filters.query ?? '').trim().toLowerCase();
    const before = Number.isFinite(Number(filters.before)) ? Number(filters.before) : Infinity;
    const after = Number.isFinite(Number(filters.after)) ? Number(filters.after) : -Infinity;
    const offset = Math.max(0, Math.min(100_000, Number(filters.offset) || 0));
    const limit = Math.max(1, Math.min(5000, Number(filters.limit) || 100));
    const items = [];
    let total = 0, bytes = 0, truncated = false;
    for (const row of readRecords()) {
        if (!(row.ts <= before && row.ts >= after && (!filters.projectId || row.projectId === filters.projectId) &&
        (!method || row.method === method) && (status == null || row.status === status) &&
        (!host || row.host === host || row.host.endsWith(`.${host}`)) &&
        (!query || `${row.path ?? ''}?${row.query ?? ''}`.toLowerCase().includes(query)) &&
        (!keyword || `${row.request?.body ?? ''}\n${row.response?.body ?? ''}`.toLowerCase().includes(keyword)))) continue;
        if (total++ < offset || items.length >= limit || truncated) continue;
        bytes += Buffer.byteLength(JSON.stringify(row));
        if (bytes > 16 * 1024 * 1024) truncated = true;
        else items.push(row);
    }
    return { items, total, truncated, offset, limit, storageBytes: trafficStorageBytes() };
}

export function listTraffic(filters = {}) { return searchTraffic(filters); }

/** Explicit capture alias used by integrations that stream one observation. */
export const captureTraffic = recordTraffic;

export function detailTraffic(id) {
    const key = id && typeof id === 'object' ? id.id : id;
    for (const row of readRecords()) if (row.id === String(key) && (!id?.projectId || id.projectId === row.projectId)) return row;
    return null;
}

export function trafficStorageBytes() {
    let total = 0;
    const visit = dir => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) visit(full);
            else if (entry.isFile()) total += fs.statSync(full).size;
        }
    };
    visit(trafficDirectory());
    return total;
}

export function exportTraffic(filters = {}, format = 'json') {
    const items = searchTraffic({ ...filters, offset: 0, limit: Math.min(5000, Number(filters.limit) || 5000) }).items;
    return formatTraffic(items, format);
}

function formatTraffic(items, format) {
    const type = String(format).toLowerCase();
    if (type === 'json') return JSON.stringify(items, null, 2);
    if (type === 'markdown' || type === 'md') {
        return ['# 流量记录', '', ...items.flatMap(r => [
            `## ${r.method} ${r.url}`, '', `- 时间：${new Date(r.ts).toISOString()}`, `- 状态：${r.status ?? 'TLS 隧道'}`, `- 耗时：${r.durationMs ?? '—'} ms`,
            '', '### 请求正文', '', '```text', r.request.body || '(空)', '```', '', '### 响应正文', '', '```text', r.response.body || '(空)', '```', '',
        ])].join('\n');
    }
    if (type === 'har') {
        const log = { version: '1.2', creator: { name: 'Solo', version: '2.6' }, entries: items.map(r => ({
            startedDateTime: new Date(r.ts).toISOString(), time: r.durationMs ?? 0,
            request: { method: r.method, url: r.url, httpVersion: 'HTTP/1.1', cookies: [], headers: Object.entries(r.request.headers).map(([name, value]) => ({ name, value })), queryString: [], headersSize: -1, bodySize: Buffer.byteLength(r.request.body), postData: { mimeType: r.request.headers['content-type'] ?? '', text: r.request.body } },
            response: { status: r.status ?? 0, statusText: '', httpVersion: 'HTTP/1.1', cookies: [], headers: Object.entries(r.response.headers).map(([name, value]) => ({ name, value })), content: { size: Buffer.byteLength(r.response.body), mimeType: r.response.headers['content-type'] ?? '', text: r.response.body }, redirectURL: '', headersSize: -1, bodySize: Buffer.byteLength(r.response.body) },
            cache: {}, timings: { send: 0, wait: r.durationMs ?? 0, receive: 0 }, comment: r.note,
        })) };
        return JSON.stringify({ log }, null, 2);
    }
    throw new Error('导出格式仅支持 JSON、HAR 或 Markdown');
}

export function exportTrafficFile(filters = {}, format = 'json') {
    const page = searchTraffic({ ...filters, offset: 0, limit: Number(filters.limit) || 5000 });
    const content = formatTraffic(page.items, format);
    const dir = path.join(trafficDirectory(), 'exports');
    fs.mkdirSync(dir, { recursive: true });
    const ext = String(format).toLowerCase() === 'markdown' || String(format).toLowerCase() === 'md' ? 'md' : String(format).toLowerCase();
    const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}.${ext}`);
    fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return { path: file, file, count: page.items.length, total: page.total, truncated: page.items.length < page.total, format: ext, bytes: Buffer.byteLength(content) };
}
