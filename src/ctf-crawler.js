// 2.6.65：CTF 赛题平台自动登录、题单爬取、附件下载与结构化投递引擎
// 支持 CTFd / GZCTF / 通用 HTTP 表单平台，以及复用 Electron 内置浏览器登录 Cookie；
// 若遇到图形/人机验证码，显式提示用户通过内置浏览器手动登录后同步，绝不绕过人机校验。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PATHS } from './config.js';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 6;
const MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024;
const CLOUD_METADATA_HOSTS = new Set([
    '169.254.169.254',
    '100.100.100.200',
    'fd00:ec2::254',
    'metadata.google.internal',
    'metadata.goog',
]);

export function normalizePlatformUrl(raw) {
    const s = String(raw ?? '').trim();
    if (!s)
        throw new Error('请输入 CTF 平台地址');
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s)
        ? s
        : (/^(?:localhost|127\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|\[::1\])/i.test(s) ? `http://${s}` : `https://${s}`);
    let u;
    try {
        u = new URL(withScheme);
    }
    catch {
        throw new Error(`无效的平台网址：${s}`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:')
        throw new Error('仅支持 http:// 或 https:// 平台网址');
    if (u.username || u.password)
        throw new Error('请勿在网址中嵌入账号密码，请在下方表单中填写');
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (CLOUD_METADATA_HOSTS.has(host))
        throw new Error('禁止访问云实例元数据地址');
    return u;
}

export function safeSlug(name, fallback = 'challenge') {
    const cleaned = String(name ?? '')
        .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_')
        .replace(/\s+/g, '_')
        .replace(/^[._]+|[._]+$/g, '')
        .slice(0, 64);
    return cleaned || fallback;
}

export function stripHtml(html) {
    return String(html ?? '')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|tr|h[1-6]|pre|blockquote)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

export function detectCaptchaGate(status, body = '', headers = null) {
    const text = String(body ?? '');
    const lower = text.toLowerCase();
    const cfMitigated = headers?.get?.('cf-mitigated') || '';
    if (String(cfMitigated).toLowerCase() === 'challenge')
        return { captchaRequired: true, reason: 'Cloudflare 人机验证（cf-mitigated）' };
    if ((status === 403 || status === 503) && (/just a moment|checking your browser|cf-challenge|turnstile/i.test(lower)))
        return { captchaRequired: true, reason: 'Cloudflare 安全人机校验' };
    const patterns = [
        [/cf-turnstile|challenges\.cloudflare\.com\/turnstile/i, 'Cloudflare Turnstile 人机校验'],
        [/g-recaptcha|google\.com\/recaptcha/i, 'reCAPTCHA 验证码'],
        [/h-captcha|hcaptcha\.com/i, 'hCaptcha 验证码'],
        [/geetest|gt_challenge|initGeetest/i, '极验行为验证码'],
        [/<input[^>]+(?:name|id)\s*=\s*["'][^"']*(?:captcha|vcode|verify_?code|checkcode)[^"']*["']/i, '图形验证码输入框'],
        [/<img[^>]+(?:src|alt|id|class)\s*=\s*["'][^"']*(?:captcha|vcode|verify_?code|验证码)[^"']*["']/i, '图形验证码'],
    ];
    for (const [re, reason] of patterns) {
        if (re.test(text))
            return { captchaRequired: true, reason };
    }
    return { captchaRequired: false, reason: '' };
}

export class CookieJar {
    map = new Map();

    constructor(initial = '') {
        if (Array.isArray(initial)) {
            for (const c of initial) {
                if (c?.name && c.value !== undefined)
                    this.map.set(String(c.name), String(c.value));
            }
        }
        else if (typeof initial === 'string' && initial.trim()) {
            this.loadHeader(initial);
        }
    }

    loadHeader(header) {
        for (const part of String(header ?? '').split(';')) {
            const idx = part.indexOf('=');
            if (idx <= 0)
                continue;
            const k = part.slice(0, idx).trim();
            const v = part.slice(idx + 1).trim();
            if (k)
                this.map.set(k, v);
        }
    }

    captureFromResponse(res) {
        const list = typeof res?.headers?.getSetCookie === 'function'
            ? res.headers.getSetCookie()
            : (res?.headers?.get?.('set-cookie') ? [res.headers.get('set-cookie')] : []);
        for (const raw of list) {
            if (!raw)
                continue;
            const first = String(raw).split(';')[0];
            const idx = first.indexOf('=');
            if (idx <= 0)
                continue;
            const k = first.slice(0, idx).trim();
            const v = first.slice(idx + 1).trim();
            if (!k)
                continue;
            if (/;\s*max-age\s*=\s*0\b/i.test(raw))
                this.map.delete(k);
            else
                this.map.set(k, v);
        }
    }

    toHeader() {
        return [...this.map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }

    get size() {
        return this.map.size;
    }
}

async function fetchWithJar(fetchImpl, url, opts = {}, jar = null) {
    let curUrl = String(url);
    let method = (opts.method || 'GET').toUpperCase();
    let body = opts.body;
    const baseHeaders = { 'User-Agent': USER_AGENT, ...(opts.headers || {}) };
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const headers = { ...baseHeaders };
        const cookieStr = jar?.toHeader?.();
        if (cookieStr && !headers.Cookie && !headers.cookie)
            headers.Cookie = cookieStr;
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(new Error('请求超时')), timeoutMs);
        let res;
        try {
            res = await fetchImpl(curUrl, {
                method,
                headers,
                body: method === 'GET' || method === 'HEAD' ? undefined : body,
                redirect: 'manual',
                signal: opts.signal ? AbortSignal.any([opts.signal, ac.signal]) : ac.signal,
            });
        }
        finally {
            clearTimeout(timer);
        }
        jar?.captureFromResponse(res);
        const loc = res.headers?.get?.('location');
        if (loc && [301, 302, 303, 307, 308].includes(res.status)) {
            const nextUrl = new URL(loc, curUrl);
            if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:')
                throw new Error('重定向到了非 HTTP 协议地址');
            if (CLOUD_METADATA_HOSTS.has(nextUrl.hostname.toLowerCase()))
                throw new Error('重定向目标被安全策略拦截');
            curUrl = nextUrl.toString();
            if (res.status === 301 || res.status === 302 || res.status === 303) {
                method = 'GET';
                body = undefined;
                delete baseHeaders['Content-Type'];
                delete baseHeaders['content-type'];
            }
            continue;
        }
        return { res, finalUrl: curUrl };
    }
    throw new Error('重定向次数过多');
}

function extractCtfdNonce(html) {
    const s = String(html ?? '');
    const patterns = [
        /<input[^>]+name=["']nonce["'][^>]+value=["']([0-9a-fA-F_-]{8,128})["']/i,
        /<input[^>]+value=["']([0-9a-fA-F_-]{8,128})["'][^>]+name=["']nonce["']/i,
        /['"]csrfNonce['"]\s*:\s*['"]([0-9a-fA-F_-]{8,128})['"]/i,
        /csrf_nonce\s*=\s*['"]([0-9a-fA-F_-]{8,128})['"]/i,
    ];
    for (const re of patterns) {
        const m = re.exec(s);
        if (m)
            return m[1];
    }
    return '';
}

function toAbsoluteUrl(raw, baseUrl) {
    const s = String(raw ?? '').trim();
    if (!s || /^javascript:|^mailto:|^#/i.test(s))
        return '';
    try {
        return new URL(s, baseUrl).toString();
    }
    catch {
        return '';
    }
}

function normalizeCategory(raw) {
    const s = String(raw ?? '').trim();
    if (!s)
        return 'Misc';
    const low = s.toLowerCase();
    if (/^web/.test(low)) return 'Web';
    if (/^pwn|^binary|^exploit/.test(low)) return 'Pwn';
    if (/^rev/.test(low) || /逆向/.test(s)) return 'Reverse';
    if (/^cry/.test(low) || /密码/.test(s)) return 'Crypto';
    if (/^for|取证|dfir/.test(low)) return 'Forensics';
    if (/^misc|杂项/.test(low)) return 'Misc';
    if (/^block|chain|web3|合约/.test(low)) return 'Blockchain';
    if (/^ai\b|^ml\b|llm/.test(low)) return 'AI';
    return s;
}

function parseConnectionInfo(text) {
    const s = String(text ?? '');
    const nc = /\bnc\s+[A-Za-z0-9._-]+\s+\d{2,5}\b/.exec(s);
    if (nc)
        return nc[0];
    const url = /https?:\/\/[^\s"'<>)]+/.exec(s);
    if (url)
        return url[0];
    return '';
}

function normalizeFileEntry(item, origin) {
    if (!item)
        return null;
    if (typeof item === 'string') {
        const url = toAbsoluteUrl(item, origin);
        if (!url)
            return null;
        const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'attachment');
        return { name, url };
    }
    if (typeof item === 'object') {
        const url = toAbsoluteUrl(item.url || item.href || item.download_url || item.path || '', origin);
        if (!url)
            return null;
        const name = String(item.name || item.filename || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'attachment'));
        return { name, url };
    }
    return null;
}

async function tryJson(res) {
    try {
        const text = await res.text();
        return { json: JSON.parse(text), text };
    }
    catch {
        return { json: null, text: '' };
    }
}

async function crawlCtfd({ origin, authMode, username, password, token, jar, fetchImpl, signal, maxDetails }) {
    const headers = { Accept: 'application/json' };
    if (authMode === 'token' && token) {
        headers.Authorization = `Token ${token.trim()}`;
    }
    else if (authMode === 'credentials') {
        if (!username || !password)
            throw new Error('请填写平台登录账号与密码');
        const loginUrl = `${origin}/login`;
        const { res: getRes } = await fetchWithJar(fetchImpl, loginUrl, { headers: { Accept: 'text/html' }, signal }, jar);
        const loginHtml = await getRes.text();
        const cap = detectCaptchaGate(getRes.status, loginHtml, getRes.headers);
        if (cap.captchaRequired)
            return { ok: false, platform: 'ctfd', captchaRequired: true, message: `检测到 ${cap.reason}，请点击「内置浏览器登录」完成人机验证后再点「一键同步题单」。` };
        const nonce = extractCtfdNonce(loginHtml);
        const form = new URLSearchParams();
        form.set('name', username);
        form.set('password', password);
        if (nonce)
            form.set('nonce', nonce);
        form.set('_submit', 'Submit');
        const { res: postRes, finalUrl } = await fetchWithJar(fetchImpl, loginUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: loginUrl, Origin: origin },
            body: form.toString(),
            signal,
        }, jar);
        const postHtml = await postRes.text();
        const postCap = detectCaptchaGate(postRes.status, postHtml, postRes.headers);
        if (postCap.captchaRequired)
            return { ok: false, platform: 'ctfd', captchaRequired: true, message: `登录触发 ${postCap.reason}，请点击「内置浏览器登录」手动登录后同步。` };
        if (/\/login(?:$|\?)/i.test(finalUrl) && /incorrect|invalid|用户名或密码|错误|alert-danger/i.test(postHtml))
            throw new Error('CTFd 登录失败：账号或密码错误');
    }

    const { res: listRes } = await fetchWithJar(fetchImpl, `${origin}/api/v1/challenges`, { headers, signal }, jar);
    if (listRes.status === 401 || listRes.status === 403)
        return { ok: false, platform: 'ctfd', authFailed: true, message: 'CTFd 接口返回未登录（401/403），请检查账号密码、Token 或改用「内置浏览器登录」。' };
    const { json: listJson } = await tryJson(listRes);
    if (!listJson || listJson.success !== true || !Array.isArray(listJson.data))
        return null;

    const rawList = listJson.data;
    const challenges = [];
    let detailFetched = 0;
    for (const item of rawList) {
        const base = {
            id: String(item.id ?? item.name ?? challenges.length + 1),
            name: String(item.name ?? '未命名题目').trim(),
            category: normalizeCategory(item.category),
            points: Number(item.value ?? item.points ?? 0) || 0,
            solved: Boolean(item.solved_by_me ?? item.solved),
            description: stripHtml(item.description ?? ''),
            connectionInfo: String(item.connection_info ?? '').trim(),
            files: (Array.isArray(item.files) ? item.files : []).map(f => normalizeFileEntry(f, origin)).filter(Boolean),
            hints: [],
            tags: Array.isArray(item.tags) ? item.tags.map(t => (typeof t === 'string' ? t : t?.value)).filter(Boolean) : [],
            sourceUrl: `${origin}/challenges#${encodeURIComponent(String(item.name ?? item.id ?? ''))}`,
        };
        if (detailFetched < maxDetails && item.id != null) {
            detailFetched++;
            try {
                const { res: dRes } = await fetchWithJar(fetchImpl, `${origin}/api/v1/challenges/${encodeURIComponent(String(item.id))}`, { headers, signal }, jar);
                const { json: dJson } = await tryJson(dRes);
                const d = dJson?.success ? dJson.data : null;
                if (d && typeof d === 'object') {
                    if (d.description)
                        base.description = stripHtml(d.description);
                    if (d.connection_info)
                        base.connectionInfo = String(d.connection_info).trim();
                    if (Array.isArray(d.files))
                        base.files = d.files.map(f => normalizeFileEntry(f, origin)).filter(Boolean);
                    if (Array.isArray(d.hints)) {
                        base.hints = d.hints
                            .map(h => (typeof h === 'string' ? h : (h?.content ? stripHtml(h.content) : '')))
                            .filter(Boolean);
                    }
                    if (d.solved_by_me !== undefined)
                        base.solved = Boolean(d.solved_by_me);
                }
            }
            catch { }
        }
        if (!base.connectionInfo && base.description)
            base.connectionInfo = parseConnectionInfo(base.description);
        challenges.push(base);
    }

    return {
        ok: true,
        platform: 'ctfd',
        origin,
        challenges,
        authHeaders: authMode === 'token' && token ? { Authorization: `Token ${token.trim()}` } : {},
        cookieHeader: jar.toHeader(),
    };
}

async function crawlGzctf({ origin, targetUrl, authMode, username, password, jar, fetchImpl, signal }) {
    const headers = { Accept: 'application/json' };
    if (authMode === 'credentials') {
        if (!username || !password)
            throw new Error('请填写平台登录账号与密码');
        const { res: loginRes } = await fetchWithJar(fetchImpl, `${origin}/api/account/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: origin, Referer: `${origin}/account/login` },
            body: JSON.stringify({ userName: username, password }),
            signal,
        }, jar);
        const { json: lJson, text: lText } = await tryJson(loginRes);
        const cap = detectCaptchaGate(loginRes.status, lText, loginRes.headers);
        if (cap.captchaRequired)
            return { ok: false, platform: 'gzctf', captchaRequired: true, message: `GZCTF 登录启用了 ${cap.reason}，请点击「内置浏览器登录」完成后再一键同步。` };
        if (loginRes.status === 401 || loginRes.status === 400) {
            if (/captcha|turnstile|验证码/i.test(lText))
                return { ok: false, platform: 'gzctf', captchaRequired: true, message: 'GZCTF 要求人机验证码，请点击「内置浏览器登录」手动登录后同步。' };
            if (lJson?.title || lText)
                throw new Error(`GZCTF 登录失败：${lJson?.title || lText.slice(0, 120)}`);
        }
        if (!loginRes.ok && loginRes.status !== 204)
            return null;
    }

    const gameIdMatch = /\/games\/(\d+)/i.exec(targetUrl.pathname || '');
    let gameIds = gameIdMatch ? [Number(gameIdMatch[1])] : [];
    if (!gameIds.length) {
        const { res: gRes } = await fetchWithJar(fetchImpl, `${origin}/api/game`, { headers, signal }, jar);
        if (!gRes.ok)
            return null;
        const { json: gJson } = await tryJson(gRes);
        const list = Array.isArray(gJson) ? gJson : (Array.isArray(gJson?.data) ? gJson.data : []);
        gameIds = list.map(g => g?.id).filter(id => Number.isFinite(Number(id)));
    }
    if (!gameIds.length)
        return null;

    const challenges = [];
    for (const gid of gameIds.slice(0, 4)) {
        const { res: cRes } = await fetchWithJar(fetchImpl, `${origin}/api/game/${gid}/details`, { headers, signal }, jar);
        const { json: cJson } = await tryJson(cRes);
        const byCat = cJson?.challenges && typeof cJson.challenges === 'object' ? cJson.challenges : null;
        if (!byCat)
            continue;
        for (const [cat, arr] of Object.entries(byCat)) {
            if (!Array.isArray(arr))
                continue;
            for (const item of arr) {
                const files = [];
                if (item.context?.url)
                    files.push(normalizeFileEntry(item.context.url, origin));
                if (item.attachment?.url)
                    files.push(normalizeFileEntry(item.attachment.url, origin));
                if (Array.isArray(item.files)) {
                    for (const f of item.files)
                        files.push(normalizeFileEntry(f, origin));
                }
                const desc = stripHtml(item.content ?? item.description ?? '');
                challenges.push({
                    id: `gz-${gid}-${item.id ?? challenges.length + 1}`,
                    name: String(item.title ?? item.name ?? '未命名题目').trim(),
                    category: normalizeCategory(item.category || cat),
                    points: Number(item.score ?? item.points ?? 0) || 0,
                    solved: Boolean(item.solved ?? item.isSolved),
                    description: desc,
                    connectionInfo: String(item.context?.entry ?? item.connectionInfo ?? parseConnectionInfo(desc) ?? '').trim(),
                    files: files.filter(Boolean),
                    hints: Array.isArray(item.hints) ? item.hints.map(h => stripHtml(typeof h === 'string' ? h : h?.content)).filter(Boolean) : [],
                    tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
                    sourceUrl: `${origin}/games/${gid}/challenges`,
                });
            }
        }
    }
    if (!challenges.length)
        return null;
    return {
        ok: true,
        platform: 'gzctf',
        origin,
        challenges,
        authHeaders: {},
        cookieHeader: jar.toHeader(),
    };
}

function parseGenericLoginForm(html, baseUrl) {
    const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
    let m;
    while ((m = formRe.exec(String(html ?? ''))) !== null) {
        const attrs = m[1] || '';
        const inner = m[2] || '';
        if (!/<input[^>]+type=["']?password["']?/i.test(inner))
            continue;
        const actionMatch = /action=["']([^"']*)["']/i.exec(attrs);
        const action = toAbsoluteUrl(actionMatch?.[1] || '', baseUrl) || baseUrl;
        const inputs = [];
        const inpRe = /<input\b([^>]*)>/gi;
        let im;
        while ((im = inpRe.exec(inner)) !== null) {
            const a = im[1] || '';
            const name = /name=["']([^"']+)["']/i.exec(a)?.[1] || '';
            if (!name)
                continue;
            const type = (/type=["']([^"']+)["']/i.exec(a)?.[1] || 'text').toLowerCase();
            const value = /value=["']([^"']*)["']/i.exec(a)?.[1] || '';
            inputs.push({ name, type, value });
        }
        const passField = inputs.find(i => i.type === 'password');
        const userField = inputs.find(i => i.type === 'email' || (i.type === 'text' && /user|name|mail|account|login|phone/i.test(i.name)))
            || inputs.find(i => i.type === 'text');
        if (passField && userField)
            return { action, userField: userField.name, passField: passField.name, inputs };
    }
    return null;
}

function extractGenericJsonChallenges(payload, origin) {
    const arr = Array.isArray(payload)
        ? payload
        : (Array.isArray(payload?.data) ? payload.data
            : Array.isArray(payload?.challenges) ? payload.challenges
                : Array.isArray(payload?.items) ? payload.items
                    : Array.isArray(payload?.problems) ? payload.problems
                        : Array.isArray(payload?.data?.items) ? payload.data.items
                            : Array.isArray(payload?.data?.challenges) ? payload.data.challenges : null);
    if (!arr || !arr.length)
        return [];
    const out = [];
    for (const item of arr) {
        if (!item || typeof item !== 'object')
            continue;
        const title = String(item.name ?? item.title ?? item.challenge_name ?? '').trim();
        if (!title)
            continue;
        const desc = stripHtml(item.description ?? item.content ?? item.desc ?? '');
        const filesRaw = Array.isArray(item.files) ? item.files : Array.isArray(item.attachments) ? item.attachments : [];
        out.push({
            id: String(item.id ?? item.uuid ?? item.challenge_id ?? `${title}-${out.length + 1}`),
            name: title,
            category: normalizeCategory(item.category ?? item.type ?? item.tag ?? ''),
            points: Number(item.points ?? item.value ?? item.score ?? 0) || 0,
            solved: Boolean(item.solved ?? item.solved_by_me ?? item.is_solved ?? item.isSolved),
            description: desc,
            connectionInfo: String(item.connection_info ?? item.connectionInfo ?? item.url ?? parseConnectionInfo(desc) ?? '').trim(),
            files: filesRaw.map(f => normalizeFileEntry(f, origin)).filter(Boolean),
            hints: Array.isArray(item.hints) ? item.hints.map(h => stripHtml(typeof h === 'string' ? h : h?.content)).filter(Boolean) : [],
            tags: Array.isArray(item.tags) ? item.tags.map(t => (typeof t === 'string' ? t : t?.value || t?.name)).filter(Boolean) : [],
            sourceUrl: origin,
        });
    }
    return out;
}

function extractGenericHtmlChallenges(html, baseUrl) {
    const s = String(html ?? '');
    const out = [];
    const seen = new Set();
    // 尝试提取常见题目链接或附件下载链接
    const linkRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRe.exec(s)) !== null) {
        const href = toAbsoluteUrl(m[1], baseUrl);
        const label = stripHtml(m[2]).slice(0, 80);
        if (!href || !label || seen.has(href))
            continue;
        if (/\/(?:challenge|problem|task)s?\/[A-Za-z0-9_-]+/i.test(href)) {
            seen.add(href);
            out.push({
                id: `html-${out.length + 1}`,
                name: label,
                category: normalizeCategory(label),
                points: 0,
                solved: false,
                description: `页面链接：${href}`,
                connectionInfo: href,
                files: [],
                hints: [],
                tags: [],
                sourceUrl: href,
            });
        }
    }
    return out.slice(0, 80);
}

async function crawlGeneric({ origin, targetUrl, authMode, username, password, token, jar, fetchImpl, signal }) {
    const extraHeaders = token ? { Authorization: token.startsWith('Bearer ') || token.startsWith('Token ') ? token : `Bearer ${token}` } : {};
    if (authMode === 'credentials' && username && password) {
        const loginCandidates = [targetUrl.toString(), `${origin}/login`, `${origin}/signin`, `${origin}/user/login`];
        for (const candidate of [...new Set(loginCandidates)]) {
            try {
                const { res, finalUrl } = await fetchWithJar(fetchImpl, candidate, { headers: { Accept: 'text/html', ...extraHeaders }, signal }, jar);
                const html = await res.text();
                const cap = detectCaptchaGate(res.status, html, res.headers);
                if (cap.captchaRequired)
                    return { ok: false, platform: 'generic', captchaRequired: true, message: `检测到 ${cap.reason}，请点击「内置浏览器登录」完成验证后同步，或直接交由 Agent 配合你在浏览器操作。` };
                const formSpec = parseGenericLoginForm(html, finalUrl);
                if (!formSpec)
                    continue;
                const params = new URLSearchParams();
                for (const inp of formSpec.inputs) {
                    if (inp.name === formSpec.userField)
                        params.set(inp.name, username);
                    else if (inp.name === formSpec.passField)
                        params.set(inp.name, password);
                    else if (inp.type === 'hidden' || inp.value)
                        params.set(inp.name, inp.value);
                }
                const { res: postRes } = await fetchWithJar(fetchImpl, formSpec.action, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: finalUrl, Origin: origin, ...extraHeaders },
                    body: params.toString(),
                    signal,
                }, jar);
                const postText = await postRes.text();
                const postCap = detectCaptchaGate(postRes.status, postText, postRes.headers);
                if (postCap.captchaRequired)
                    return { ok: false, platform: 'generic', captchaRequired: true, message: `登录触发 ${postCap.reason}，请改用「内置浏览器登录」。` };
                break;
            }
            catch { }
        }
    }

    const endpoints = [
        `${origin}/api/v1/challenges`,
        `${origin}/api/challenges`,
        `${origin}/api/problems`,
        targetUrl.toString(),
        `${origin}/challenges`,
        `${origin}/problems`,
    ];
    for (const ep of [...new Set(endpoints)]) {
        try {
            const { res, finalUrl } = await fetchWithJar(fetchImpl, ep, { headers: { Accept: 'application/json, text/html;q=0.9', ...extraHeaders }, signal }, jar);
            if (!res.ok)
                continue;
            const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
            const text = await res.text();
            if (ct.includes('json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
                try {
                    const parsed = JSON.parse(text);
                    const chals = extractGenericJsonChallenges(parsed, origin);
                    if (chals.length) {
                        return {
                            ok: true,
                            platform: 'generic',
                            origin,
                            challenges: chals,
                            authHeaders: extraHeaders,
                            cookieHeader: jar.toHeader(),
                        };
                    }
                }
                catch { }
            }
            else if (text.includes('<a')) {
                const chals = extractGenericHtmlChallenges(text, finalUrl);
                if (chals.length) {
                    return {
                        ok: true,
                        platform: 'generic',
                        origin,
                        challenges: chals,
                        authHeaders: extraHeaders,
                        cookieHeader: jar.toHeader(),
                    };
                }
            }
        }
        catch { }
    }

    return {
        ok: true,
        platform: 'generic',
        origin,
        challenges: [],
        spaHint: true,
        authHeaders: extraHeaders,
        cookieHeader: jar.toHeader(),
        message: '静态接口未直接解析到题目（该平台可能是前端 SPA 动态渲染或非标准接口）。你可以点击「内置浏览器登录」读取会话 Cookie，或直接点「让 Agent 自主登录爬题并做题」。',
    };
}

/**
 * 统一入口：登录并爬取 CTF 平台题单。
 */
export async function crawlCtfPlatform(options = {}, deps = {}) {
    const fetchImpl = deps.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function')
        throw new Error('当前运行时缺少 fetch 支持');
    const targetUrl = normalizePlatformUrl(options.url);
    const origin = targetUrl.origin;
    const platform = String(options.platform || 'auto').toLowerCase();
    const authMode = String(options.authMode || (options.cookie ? 'cookie' : options.token ? 'token' : 'credentials')).toLowerCase();
    const username = String(options.username ?? '').trim();
    const password = String(options.password ?? '');
    const token = String(options.token ?? '').trim();
    const maxDetails = Math.max(1, Math.min(200, Number(options.maxDetails) || 60));
    const jar = new CookieJar(options.cookies || options.cookie || '');
    const ctx = { origin, targetUrl, authMode, username, password, token, jar, fetchImpl, signal: options.signal, maxDetails };

    if (platform === 'ctfd') {
        const r = await crawlCtfd(ctx);
        if (r) return r;
        throw new Error('未能从该站点读取 CTFd 题单（请检查网址、账号密码或改用自动识别）');
    }
    if (platform === 'gzctf') {
        const r = await crawlGzctf(ctx);
        if (r) return r;
        throw new Error('未能从该站点读取 GZCTF 题单（请检查网址、账号密码或先点「内置浏览器登录」）');
    }
    if (platform === 'auto') {
        const ctfd = await crawlCtfd(ctx).catch(() => null);
        if (ctfd && (ctfd.ok || ctfd.captchaRequired || ctfd.authFailed))
            return ctfd;
        const gz = await crawlGzctf(ctx).catch(() => null);
        if (gz && (gz.ok || gz.captchaRequired))
            return gz;
    }
    return crawlGeneric(ctx);
}

/**
 * 批量下载选中赛题的附件到 `<destDir>/ctf_challenges/<slug>/`，带路径穿越防护与大小上限。
 */
export async function downloadChallengeAttachments(challenges, destDir, auth = {}, deps = {}) {
    const fetchImpl = deps.fetch ?? globalThis.fetch;
    if (!destDir || !path.isAbsolute(destDir))
        throw new Error('缺少有效的本地工作区目录，无法下载附件');
    const baseDir = path.join(destDir, 'ctf_challenges');
    fs.mkdirSync(baseDir, { recursive: true });
    const jar = new CookieJar(auth.cookies || auth.cookieHeader || auth.cookie || '');
    const headers = { ...(auth.authHeaders || {}) };
    if (auth.token && !headers.Authorization)
        headers.Authorization = auth.token.startsWith('Bearer ') || auth.token.startsWith('Token ') ? auth.token : `Token ${auth.token}`;

    const downloaded = [];
    const errors = [];
    for (const ch of challenges ?? []) {
        const files = Array.isArray(ch?.files) ? ch.files : [];
        if (!files.length)
            continue;
        const chalDir = path.join(baseDir, safeSlug(ch.name || ch.id, 'challenge'));
        fs.mkdirSync(chalDir, { recursive: true });
        for (let idx = 0; idx < files.length; idx++) {
            const f = files[idx];
            if (!f?.url)
                continue;
            try {
                normalizePlatformUrl(f.url);
                const { res } = await fetchWithJar(fetchImpl, f.url, { headers, timeoutMs: 45_000, signal: deps.signal }, jar);
                if (!res.ok)
                    throw new Error(`HTTP ${res.status}`);
                const cd = res.headers?.get?.('content-disposition') || '';
                const cdMatch = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)"?/i.exec(cd);
                const rawName = cdMatch ? decodeURIComponent(cdMatch[1]) : (f.name || path.basename(new URL(f.url).pathname) || `file_${idx + 1}`);
                const safeName = path.basename(rawName).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_') || `file_${idx + 1}`;
                const ab = await res.arrayBuffer();
                if (ab.byteLength > MAX_ATTACHMENT_BYTES)
                    throw new Error(`附件体积超过 ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB 上限`);
                const outPath = path.join(chalDir, safeName);
                fs.writeFileSync(outPath, Buffer.from(ab));
                downloaded.push({
                    challengeId: String(ch.id ?? ''),
                    challengeName: String(ch.name ?? ''),
                    fileName: safeName,
                    filePath: outPath,
                    size: ab.byteLength,
                });
            }
            catch (e) {
                errors.push({ challengeName: String(ch.name ?? ''), fileName: String(f.name ?? f.url), error: String(e?.message ?? e) });
            }
        }
    }
    return { baseDir, downloaded, errors };
}

/**
 * 将临时平台登录凭据写入本机受限临时文件（不把明文密码直接贴进聊天对话记录），供 Agent 自主登录爬题后立即销毁。
 */
export function writeTempPlatformCredentials({ url, platform, username, password, cookie, token }) {
    const dir = path.join(PATHS.tmp || path.join(PATHS.home, 'tmp'), 'ctf-creds');
    fs.mkdirSync(dir, { recursive: true });
    const id = crypto.randomBytes(6).toString('hex');
    const filePath = path.join(dir, `ctf-login-${id}.json`);
    const payload = {
        url: String(url ?? '').trim(),
        platform: String(platform || 'auto'),
        ...(username ? { username: String(username) } : {}),
        ...(password ? { password: String(password) } : {}),
        ...(cookie ? { cookie: String(cookie) } : {}),
        ...(token ? { token: String(token) } : {}),
        createdAt: new Date().toISOString(),
        note: '一次性 CTF 平台登录凭据；登录成功获取会话后请立即删除本文件，严禁把密码输出到对话回复或日志中。',
    };
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    return filePath;
}

/**
 * 为手动投放的新题或爬到的赛题列表组装结构化解题指令（自动带规范 [类别] 题名以便看板与子 Agent 精准归属）。
 */
export function buildChallengeDispatchPrompt(challenges, opts = {}) {
    const list = Array.isArray(challenges) ? challenges.filter(Boolean) : [];
    if (!list.length)
        return '';
    const isMidSession = Boolean(opts.midSession);
    const sourceLabel = opts.sourceLabel ? `（来源：${opts.sourceLabel}）` : '';
    const header = isMidSession
        ? `【新赛题投放${sourceLabel}】当前会话新增了 ${list.length} 道新题，请在**保留已有做题进度和已解 Flag** 的前提下，立即将以下新题纳入当前做题计划与比赛看板：`
        : `【CTF 赛题任务${sourceLabel}】请立即分析并攻克以下 ${list.length} 道赛题：`;

    const blocks = list.map((ch, i) => {
        const cat = ch.category && ch.category !== 'Auto' ? ch.category : '';
        const topic = cat ? `[${cat}] ${ch.name}` : ch.name;
        const lines = [`### ${i + 1}. ${topic}${ch.points ? `（${ch.points} pts）` : ''}`];
        if (ch.connectionInfo)
            lines.push(`- 靶机/入口：\`${ch.connectionInfo}\``);
        if (ch.description)
            lines.push(`- 题面说明：\n${ch.description}`);
        if (Array.isArray(ch.hints) && ch.hints.length)
            lines.push(`- 提示：${ch.hints.join('；')}`);
        if (Array.isArray(ch.localFiles) && ch.localFiles.length)
            lines.push(`- 本地附件：${ch.localFiles.map(f => `\`${f}\``).join('、')}`);
        else if (Array.isArray(ch.files) && ch.files.length)
            lines.push(`- 平台附件链接：${ch.files.map(f => `${f.name || '附件'} (${f.url})`).join('、')}`);
        return lines.join('\n');
    });

    const rules = [
        '执行要求：',
        '1. 先为每道具体赛题在 Notes 中用规范题名（如 `[类别] 题名`）登记 `kind="goal"`，不要把“总览”记为题目目标。',
        list.length > 1
            ? '2. 多题并行时，按题型（web / pwn / reverse / crypto / misc / forensics）通过 `Task` 并行派出专家子 Agent 同步求解，不要串行干等。'
            : '2. 按题型特征直接切入分析（必要时派对应专家子 Agent），先做附件魔数/接口侦察再动手。',
        '3. 遵循防主办方使绊子核验规则：任何候选 Flag 均须由实际解题输出或校验器实证核验后再回报，禁止把占位符或被篡改的诱饵当作真实 Flag。',
    ];
    if (opts.extraNote)
        rules.push(`4. 补充说明：${opts.extraNote}`);

    return `${header}\n\n${blocks.join('\n\n')}\n\n${rules.join('\n')}`;
}

/**
 * 构建“让 Agent 自主登录平台、爬题、下载附件并做题”的安全提示词（密码走受限本地凭据文件，不暴露明文在对话中）。
 */
export function buildAutonomousPlatformPrompt({ url, platform = 'auto', credFilePath = '', useBrowserSession = false, onlyUnsolved = true, autoSubmit = false, extraNote = '', midSession = false } = {}) {
    const lines = [
        midSession
            ? '【新增平台自主爬题做题任务】请在保留当前会话已有进度的前提下，立即接入下方 CTF 比赛平台并自动拉题开做：'
            : '【CTF 平台自主登录爬题做题任务】请自动登录下方 CTF 比赛平台、爬取题目与附件并并行攻克：',
        `- 平台地址：${url}`,
        `- 平台类型：${platform === 'auto' ? '自动识别（优先检查 CTFd / GZCTF API，否则使用内置 Browser 浏览提取）' : platform}`,
    ];
    if (useBrowserSession)
        lines.push('- 登录态：我已在 JANUS 内置浏览器（persist:solo-browser）中完成登录，请直接用 `Browser` 工具打开平台页面复用登录状态。');
    if (credFilePath)
        lines.push(`- 登录凭据文件：\`${credFilePath}\`（仅用于本次登录认证；**严禁将密码、Cookie 或 Token 明文打印到你的回复或笔记中**，登录拿稳会话后立即删除该临时文件）。`);
    lines.push(
        '',
        '执行流程：',
        '1. 登录平台（优先复用 `Browser` 持久化会话或读取上述凭据文件后登录）。若平台弹出图形验证码 / Cloudflare Turnstile / 人机验证，**立刻暂停并用 `AskUserQuestion` 通知我手动完成验证，切勿尝试绕过人机校验**。',
        `2. 爬取${onlyUnsolved ? '全部未解' : '全部'}赛题（题名、分类、分值、题面、提示、靶机地址与附件），并将附件下载到当前工作区的 \`ctf_challenges/<题名>/\` 目录。`,
        '3. 为每道赛题在 `Notes` 中登记 `[类别] 题名` 的 `kind="goal"`，按题型并行派出专家子 Agent 同步求解。',
        autoSubmit
            ? '4. 拿到经实证核验的真实 Flag 后，第一时间播报给我并在确认唯一匹配该题且符合平台格式后再执行提交。'
            : '4. 拿到经实证核验的真实 Flag 后，第一时间按「题名 → Flag → 简要解法」回报给我（暂不自动替我提交，等我确认）。',
    );
    if (extraNote)
        lines.push(`5. 补充要求：${extraNote}`);
    return lines.join('\n');
}
