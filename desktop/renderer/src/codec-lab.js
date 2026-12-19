// 2.35.0：纯本地零依赖编解码与哈希引擎（同时兼容 Electron 渲染进程与 Node 24，零外网、零 LLM）
const TE = new TextEncoder();
const TD_STRICT = new TextDecoder('utf-8', { fatal: true });

export function bytesToUtf8Strict(bytes) {
    try {
        return TD_STRICT.decode(bytes);
    }
    catch {
        return null;
    }
}

export function printableRatio(str) {
    if (!str) return 0;
    let ok = 0;
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        if (c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 126) || c >= 0x4e00)
            ok++;
    }
    return ok / str.length;
}

export function encodeBase64Utf8(str) {
    const bytes = TE.encode(String(str ?? ''));
    let bin = '';
    for (let i = 0; i < bytes.length; i++)
        bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
}

export function decodeBase64Smart(raw) {
    const s = String(raw ?? '').trim().replace(/\s+/g, '');
    if (s.length < 4 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(s))
        return null;
    const std = s.replace(/-/g, '+').replace(/_/g, '/');
    const pad = std.length % 4 === 0 ? std : std + '='.repeat((4 - (std.length % 4)) % 4);
    try {
        const bin = atob(pad);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++)
            bytes[i] = bin.charCodeAt(i);
        const text = bytesToUtf8Strict(bytes);
        if (text == null || printableRatio(text) < 0.85)
            return null;
        return { text, bytes };
    }
    catch {
        return null;
    }
}

export function encodeHexUtf8(str) {
    const bytes = TE.encode(String(str ?? ''));
    let out = '';
    for (let i = 0; i < bytes.length; i++)
        out += bytes[i].toString(16).padStart(2, '0');
    return out;
}

export function parseHexBytes(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    const cleaned = s.replace(/\\x/gi, '').replace(/0x/gi, '').replace(/[\s:,-]+/g, '');
    if (cleaned.length < 4 || cleaned.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(cleaned))
        return null;
    const bytes = new Uint8Array(cleaned.length / 2);
    for (let i = 0; i < bytes.length; i++)
        bytes[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
    return bytes;
}

export function decodeHexSmart(raw) {
    const bytes = parseHexBytes(raw);
    if (!bytes) return null;
    const text = bytesToUtf8Strict(bytes);
    if (text == null || printableRatio(text) < 0.85)
        return null;
    return { text, bytes };
}

const B32_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function decodeBase32Smart(raw) {
    const s = String(raw ?? '').trim().toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
    if (s.length < 8 || !/^[A-Z2-7]+$/.test(s))
        return null;
    let bits = 0;
    let val = 0;
    const out = [];
    for (let i = 0; i < s.length; i++) {
        const idx = B32_ALPHA.indexOf(s[i]);
        if (idx < 0) return null;
        val = (val << 5) | idx;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            out.push((val >> bits) & 0xff);
        }
    }
    const text = bytesToUtf8Strict(new Uint8Array(out));
    if (!text || printableRatio(text) < 0.85)
        return null;
    return { text, bytes: new Uint8Array(out) };
}

export function decodeBinary8Smart(raw) {
    const tokens = String(raw ?? '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 3 || !tokens.every(t => /^[01]{8}$/.test(t)))
        return null;
    const bytes = new Uint8Array(tokens.map(t => parseInt(t, 2)));
    const text = bytesToUtf8Strict(bytes);
    if (!text || printableRatio(text) < 0.85)
        return null;
    return { text, bytes };
}

export function decodeUnicodeHtmlSmart(raw) {
    const s = String(raw ?? '');
    if (!/\\u[0-9a-f]{4}|&#x?[0-9a-f]+;/i.test(s))
        return null;
    const decoded = s
        .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
    return decoded !== s ? decoded : null;
}

export function rot13(raw) {
    return String(raw ?? '').replace(/[A-Za-z]/g, ch => {
        const base = ch <= 'Z' ? 65 : 97;
        return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base);
    });
}

/** 无联网解析标准三段 JWT，返回 Header/Payload、过期状态与安全审计提示 */
export function decodeJwt(raw, nowMs = Date.now()) {
    const m = /(?:^|[^A-Za-z0-9_-])(eyJ[A-Za-z0-9_-]{4,})\.(eyJ[A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]*)(?![A-Za-z0-9_-])/.exec(String(raw ?? ''));
    if (!m) return null;
    const hDec = decodeBase64Smart(m[1]);
    const pDec = decodeBase64Smart(m[2]);
    if (!hDec || !pDec) return null;
    let header;
    let payload;
    try {
        header = JSON.parse(hDec.text);
        payload = JSON.parse(pDec.text);
    }
    catch {
        return null;
    }
    if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object')
        return null;
    const alg = String(header.alg || 'unknown');
    const exp = typeof payload.exp === 'number' ? payload.exp : null;
    const iat = typeof payload.iat === 'number' ? payload.iat : null;
    const expired = exp != null ? exp * 1000 < nowMs : null;
    const warnings = [];
    if (alg.toLowerCase() === 'none' || !m[3])
        warnings.push('alg=none 或空签名：存在极高签名绕过风险');
    if (/^HS(256|384|512)$/i.test(alg))
        warnings.push(`${alg} 对称签名：可核查弱密钥爆破或 RS256→HS256 算法混淆`);
    if (header.kid)
        warnings.push(`含 kid="${String(header.kid).slice(0, 48)}"：可排查路径穿越 / SQLi / 命令注入`);
    if (header.jku || header.x5u)
        warnings.push('含 jku/x5u 远端公钥字段：可排查 SSRF 与公钥伪造');
    return {
        token: `${m[1]}.${m[2]}.${m[3]}`,
        alg,
        header,
        payload,
        signature: m[3],
        expired,
        expIso: exp != null ? new Date(exp * 1000).toISOString() : '',
        iatIso: iat != null ? new Date(iat * 1000).toISOString() : '',
        warnings,
    };
}

function scorePlaintext(text) {
    let score = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 32) score += 2.2;
        else if ((c >= 48 && c <= 57) || c === 95 || c === 45 || c === 123 || c === 125 || c === 46 || c === 58 || c === 47) score += 1.4;
        else if (c >= 32 && c <= 126) score += 0.6;
        else if (c === 10 || c === 13 || c === 9) score += 0.4;
        else score -= 6;
    }
    const norm = text.length ? score / text.length : 0;
    const bonus = /(?:flag|ctf|dasctf|sctf|qwb)\{[^}]{3,}\}/i.test(text) ? 6
        : /\b(?:the|and|flag|http|admin|root|pass|secret|select|from)\b/i.test(text) ? 1.5 : 0;
    return Number((norm + bonus).toFixed(3));
}

/** 单字节 XOR 全 256 键评分爆破（自动兼容原始文本或十六进制字节串） */
export function singleByteXorBruteforce(raw, { topN = 5 } = {}) {
    const s = String(raw ?? '').trim();
    if (!s) return [];
    const hexBytes = s.length >= 8 && /^(?:0x)?[0-9a-f\s:,-]+$/i.test(s) ? parseHexBytes(s) : null;
    const srcBytes = hexBytes && hexBytes.length >= 4 ? hexBytes : TE.encode(s);
    const out = new Uint8Array(srcBytes.length);
    const results = [];
    for (let k = 1; k < 256; k++) {
        for (let i = 0; i < srcBytes.length; i++)
            out[i] = srcBytes[i] ^ k;
        const text = bytesToUtf8Strict(out);
        if (!text || printableRatio(text) < 0.85)
            continue;
        results.push({
            keyDec: k,
            keyHex: '0x' + k.toString(16).padStart(2, '0'),
            score: scorePlaintext(text),
            text: text.slice(0, 400),
        });
    }
    results.sort((a, b) => b.score - a.score || a.keyDec - b.keyDec);
    return results.slice(0, Math.max(1, Math.min(20, topN)));
}

const FLAG_HINT_RE = /\b[a-zA-Z][a-zA-Z0-9_-]{1,15}\{[^}\r\n]{3,160}\}/;

/** 多层 Magic 自动剥洋葱解码（URL / Base64 / Hex / Base32 / Binary / Unicode·HTML） */
export function magicPeel(raw, maxDepth = 8) {
    let cur = String(raw ?? '').trim();
    const steps = [];
    const seen = new Set([cur]);
    for (let depth = 0; depth < maxDepth; depth++) {
        let next = null;
        let codec = '';

        // 1. URL percent-encoding
        if (/%[0-9a-f]{2}/i.test(cur)) {
            try {
                const u = decodeURIComponent(cur);
                if (u && u !== cur && printableRatio(u) >= 0.85) {
                    next = u;
                    codec = 'URL Decode';
                }
            }
            catch { }
        }
        // 2. Unicode / HTML entities
        if (!next) {
            const uh = decodeUnicodeHtmlSmart(cur);
            if (uh) {
                next = uh;
                codec = 'Unicode / HTML Decode';
            }
        }
        // 3. 8-bit binary
        if (!next) {
            const b = decodeBinary8Smart(cur);
            if (b) {
                next = b.text;
                codec = 'Binary (8-bit)';
            }
        }
        // 4. Hex (only if >= 8 hex chars and not purely decimal digits that look like timestamp)
        if (!next && !/^\d{8,14}$/.test(cur)) {
            const hx = decodeHexSmart(cur);
            if (hx && hx.text.length >= 3 && hx.text !== cur) {
                next = hx.text;
                codec = 'Hex Decode';
            }
        }
        // 5. Base64 / Base64URL (avoid triggering on short ordinary English words)
        if (!next && cur.length >= 8 && !/\s/.test(cur) && !/^[a-z]+$/.test(cur)) {
            const b64 = decodeBase64Smart(cur);
            if (b64 && b64.text.length >= 3 && b64.text !== cur) {
                next = b64.text;
                codec = 'Base64 Decode';
            }
        }
        // 6. Base32
        if (!next && cur.length >= 12 && /^[A-Z2-7=]+$/.test(cur)) {
            const b32 = decodeBase32Smart(cur);
            if (b32 && b32.text.length >= 3 && b32.text !== cur) {
                next = b32.text;
                codec = 'Base32 Decode';
            }
        }

        if (!next || seen.has(next))
            break;
        seen.add(next);
        steps.push({ codec, output: next });
        cur = next.trim();
    }
    return {
        input: String(raw ?? ''),
        steps,
        final: steps.length ? steps.at(-1).output : String(raw ?? ''),
        hasFlag: FLAG_HINT_RE.test(steps.length ? steps.at(-1).output : String(raw ?? '')),
    };
}

/** 时间戳与日期双向解析（支持 10 位秒、13 位毫秒与 ISO/本地日期串） */
export function parseTimestamp(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    if (/^\d{10}$/.test(s)) {
        const ms = Number(s) * 1000;
        const d = new Date(ms);
        return { kind: 'unix-seconds', seconds: Number(s), millis: ms, iso: d.toISOString(), local: d.toLocaleString() };
    }
    if (/^\d{13}$/.test(s)) {
        const ms = Number(s);
        const d = new Date(ms);
        return { kind: 'unix-millis', seconds: Math.floor(ms / 1000), millis: ms, iso: d.toISOString(), local: d.toLocaleString() };
    }
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) {
        const d = new Date(parsed);
        return { kind: 'date-string', seconds: Math.floor(parsed / 1000), millis: parsed, iso: d.toISOString(), local: d.toLocaleString() };
    }
    return null;
}

/** 基于标准 Web Crypto SubtleCrypto 计算 SHA-1 / SHA-256 / SHA-384 / SHA-512（零外部依赖） */
export async function digestAllHashes(text) {
    const bytes = TE.encode(String(text ?? ''));
    const subtle = globalThis.crypto?.subtle;
    if (!subtle)
        throw new Error('当前运行环境不支持 Web Crypto SubtleCrypto');
    const algos = ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'];
    const entries = await Promise.all(algos.map(async (alg) => {
        const buf = new Uint8Array(await subtle.digest(alg, bytes));
        let hex = '';
        for (let i = 0; i < buf.length; i++)
            hex += buf[i].toString(16).padStart(2, '0');
        return [alg, hex];
    }));
    return Object.fromEntries(entries);
}
