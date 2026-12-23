// 2.35.0–2.36.0：纯本地零依赖编解码、经典密码与熵值引擎（兼容 Electron 渲染进程与 Node 24，零外网、零 LLM）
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

const B58_ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58_MAP = new Map([...B58_ALPHA].map((ch, idx) => [ch, BigInt(idx)]));

export function encodeBase58Utf8(str) {
    const bytes = TE.encode(String(str ?? ''));
    if (!bytes.length) return '';
    let zeros = 0;
    while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
    let num = 0n;
    for (let i = zeros; i < bytes.length; i++)
        num = (num << 8n) | BigInt(bytes[i]);
    let out = '';
    while (num > 0n) {
        const rem = Number(num % 58n);
        out = B58_ALPHA[rem] + out;
        num /= 58n;
    }
    return '1'.repeat(zeros) + out;
}

export function decodeBase58Smart(raw) {
    const s = String(raw ?? '').trim();
    if (s.length < 6 || s.length > 512 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(s))
        return null;
    let zeros = 0;
    while (zeros < s.length && s[zeros] === '1') zeros++;
    let num = 0n;
    for (let i = zeros; i < s.length; i++) {
        const digit = B58_MAP.get(s[i]);
        if (digit === undefined) return null;
        num = num * 58n + digit;
    }
    const body = [];
    while (num > 0n) {
        body.push(Number(num & 0xffn));
        num >>= 8n;
    }
    body.reverse();
    const bytes = new Uint8Array(zeros + body.length);
    for (let i = 0; i < body.length; i++)
        bytes[zeros + i] = body[i];
    const text = bytesToUtf8Strict(bytes);
    if (!text || text.length < 3 || printableRatio(text) < 0.9)
        return null;
    return { text, bytes };
}

export function decodeBase85Smart(raw) {
    let s = String(raw ?? '').trim();
    const wrapped = s.startsWith('<~') && s.endsWith('~>');
    if (wrapped) s = s.slice(2, -2);
    s = s.replace(/\s+/g, '');
    if (s.length < 5 || (!wrapped && s.length < 10))
        return null;
    const out = [];
    let i = 0;
    while (i < s.length) {
        if (s[i] === 'z') {
            out.push(0, 0, 0, 0);
            i++;
            continue;
        }
        const chunk = s.slice(i, i + 5);
        const len = chunk.length;
        if (len === 1) return null;
        let acc = 0;
        for (let j = 0; j < 5; j++) {
            const c = j < len ? chunk.charCodeAt(j) : 117; // 'u' padding
            if (c < 33 || c > 117) return null;
            acc = acc * 85 + (c - 33);
        }
        if (acc > 0xffffffff) return null;
        const nBytes = len - 1;
        for (let shift = 24, b = 0; b < nBytes; shift -= 8, b++)
            out.push((acc >>> shift) & 0xff);
        i += len;
    }
    const bytes = new Uint8Array(out);
    const text = bytesToUtf8Strict(bytes);
    if (!text || text.length < 3 || printableRatio(text) < 0.9)
        return null;
    return { text, bytes };
}

const MORSE_TO_CHAR = {
    '.-': 'A', '-...': 'B', '-.-.': 'C', '-..': 'D', '.': 'E', '..-.': 'F', '--.': 'G', '....': 'H',
    '..': 'I', '.---': 'J', '-.-': 'K', '.-..': 'L', '--': 'M', '-.': 'N', '---': 'O', '.--.': 'P',
    '--.-': 'Q', '.-.': 'R', '...': 'S', '-': 'T', '..-': 'U', '...-': 'V', '.--': 'W', '-..-': 'X',
    '-.--': 'Y', '--..': 'Z', '-----': '0', '.----': '1', '..---': '2', '...--': '3', '....-': '4',
    '.....': '5', '-....': '6', '--...': '7', '---..': '8', '----.': '9', '..--.-': '_', '.-.-.-': '.',
    '--..--': ',', '..--..': '?', '-.-.--': '!', '-..-.': '/', '-.--.': '{', '-.--.-': '}', '-....-': '-',
};
const CHAR_TO_MORSE = Object.fromEntries(Object.entries(MORSE_TO_CHAR).map(([k, v]) => [v, k]));

export function encodeMorse(raw) {
    return String(raw ?? '')
        .toUpperCase()
        .split(/\s+/)
        .filter(Boolean)
        .map(word => [...word].map(ch => CHAR_TO_MORSE[ch] ?? ch).join(' '))
        .join(' / ');
}

export function decodeMorseSmart(raw) {
    const s = String(raw ?? '').trim();
    if (s.length < 5 || !/^[.\-\s/|]+$/.test(s) || !/[.-]{2}/.test(s))
        return null;
    const words = s.split(/\s*(?:\/|\||\s{3,})\s*/).filter(Boolean);
    if (!words.length) return null;
    let totalTokens = 0;
    let decodedTokens = 0;
    const outWords = [];
    for (const w of words) {
        const letters = w.trim().split(/\s+/).filter(Boolean);
        let wordOut = '';
        for (const tok of letters) {
            totalTokens++;
            const ch = MORSE_TO_CHAR[tok];
            if (!ch) return null;
            decodedTokens++;
            wordOut += ch;
        }
        outWords.push(wordOut);
    }
    if (totalTokens < 3 || decodedTokens !== totalTokens)
        return null;
    return outWords.join(' ');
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

export function atbash(raw) {
    return String(raw ?? '').replace(/[A-Za-z]/g, ch => {
        const base = ch <= 'Z' ? 65 : 97;
        return String.fromCharCode(base + (25 - (ch.charCodeAt(0) - base)));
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

/** 多字节重复键 XOR 加解密（支持 ASCII 键或 0x... 十六进制键；自动兼容 Hex 密文或原始文本） */
export function repeatingKeyXor(raw, keyInput) {
    const s = String(raw ?? '').trim();
    const keyStr = String(keyInput ?? '').trim();
    if (!s || !keyStr) return null;
    const keyBytes = /^0x[0-9a-f\s:,-]+$/i.test(keyStr) ? parseHexBytes(keyStr) : TE.encode(keyStr);
    if (!keyBytes || !keyBytes.length) return null;
    const hexSrc = s.length >= 4 && /^(?:0x|\\x)?[0-9a-f\s:,-]+$/i.test(s) ? parseHexBytes(s) : null;
    const srcBytes = hexSrc && hexSrc.length >= 2 ? hexSrc : TE.encode(s);
    const out = new Uint8Array(srcBytes.length);
    for (let i = 0; i < srcBytes.length; i++)
        out[i] = srcBytes[i] ^ keyBytes[i % keyBytes.length];
    const hex = [...out].map(b => b.toString(16).padStart(2, '0')).join('');
    const utf8 = bytesToUtf8Strict(out);
    const printable = utf8 != null && printableRatio(utf8) >= 0.8;
    return {
        keyLen: keyBytes.length,
        keyHex: [...keyBytes].map(b => b.toString(16).padStart(2, '0')).join(''),
        inputMode: hexSrc ? 'hex-bytes' : 'utf8-text',
        hex,
        text: printable ? utf8 : null,
        printable,
    };
}

/** Caesar 全 25 位移评分爆破 */
export function caesarBruteforce(raw, { topN = 6 } = {}) {
    const s = String(raw ?? '').trim();
    if (!s || !/[A-Za-z]/.test(s)) return [];
    const results = [];
    for (let shift = 1; shift < 26; shift++) {
        const text = s.replace(/[A-Za-z]/g, ch => {
            const base = ch <= 'Z' ? 65 : 97;
            return String.fromCharCode(((ch.charCodeAt(0) - base + shift) % 26) + base);
        });
        results.push({ shift, label: `ROT+${shift}`, score: scorePlaintext(text), text: text.slice(0, 400) });
    }
    results.sort((a, b) => b.score - a.score || a.shift - b.shift);
    return results.slice(0, Math.max(1, Math.min(25, topN)));
}

/** Rail Fence（栅栏密码）单轨解密 */
export function railFenceDecrypt(raw, rails) {
    const s = String(raw ?? '');
    const r = Number(rails);
    if (!Number.isInteger(r) || r < 2 || r >= s.length) return s;
    const n = s.length;
    const pattern = new Array(n);
    let row = 0;
    let dir = 1;
    for (let i = 0; i < n; i++) {
        pattern[i] = row;
        if (row === 0) dir = 1;
        else if (row === r - 1) dir = -1;
        row += dir;
    }
    const counts = new Array(r).fill(0);
    for (const p of pattern) counts[p]++;
    const slices = [];
    let offset = 0;
    for (let k = 0; k < r; k++) {
        slices.push(s.slice(offset, offset + counts[k]));
        offset += counts[k];
    }
    const pos = new Array(r).fill(0);
    let out = '';
    for (let i = 0; i < n; i++) {
        const p = pattern[i];
        out += slices[p][pos[p]++];
    }
    return out;
}

/** Rail Fence 多轨（2–8 轨）爆破评分 */
export function railFenceBruteforce(raw, { minRails = 2, maxRails = 8, topN = 5 } = {}) {
    const s = String(raw ?? '').trim();
    if (s.length < 4) return [];
    const results = [];
    const lo = Math.max(2, Number(minRails) || 2);
    const hi = Math.min(s.length - 1, Math.max(lo, Number(maxRails) || 8));
    for (let rails = lo; rails <= hi; rails++) {
        const text = railFenceDecrypt(s, rails);
        results.push({ rails, score: scorePlaintext(text), text: text.slice(0, 400) });
    }
    results.sort((a, b) => b.score - a.score || a.rails - b.rails);
    return results.slice(0, Math.max(1, Math.min(10, topN)));
}

/** 香农熵与字符集统计体检（纯本地 0ms，用于快速分辨明文 / 编码 / 高熵加密密文） */
export function analyzeEntropyAndStats(raw) {
    const s = String(raw ?? '');
    const bytes = TE.encode(s);
    if (!bytes.length) {
        return { chars: 0, bytes: 0, uniqueBytes: 0, shannonEntropy: 0, printablePct: 100, verdict: '空输入', hint: '' };
    }
    const freq = new Map();
    for (const b of bytes) freq.set(b, (freq.get(b) || 0) + 1);
    let entropy = 0;
    for (const count of freq.values()) {
        const p = count / bytes.length;
        entropy -= p * Math.log2(p);
    }
    const rounded = Number(entropy.toFixed(3));
    const printablePct = Math.round(printableRatio(s) * 100);
    const trimmed = s.trim();
    let verdict = '常规文本';
    let hint = '熵值正常，可直接分析或尝试古典替换';
    if (/^[0-9a-f\s:,-]+$/i.test(trimmed) && trimmed.replace(/[\s:,-]/g, '').length >= 8) {
        verdict = '十六进制 / 哈希特征';
        hint = '可尝试 Hex 解码、单字节/多字节 XOR 或哈希识别';
    } else if (/^[A-Za-z0-9+/_-]+=*$/.test(trimmed) && trimmed.length >= 16 && rounded >= 4.4) {
        verdict = 'Base64 / Token 特征';
        hint = '高概率为 Base64/JWT/密文编码，建议走 Magic 自动剥离';
    } else if (rounded >= 5.6) {
        verdict = '高熵串（加密/压缩/随机密钥）';
        hint = '香农熵偏高，疑似加密密文、压缩流或高强度随机令牌';
    } else if (rounded <= 2.5 && bytes.length >= 12) {
        verdict = '低熵结构化数据';
        hint = '字符集极窄（如二进制/Morse/重复掩码）';
    }
    return {
        chars: s.length,
        bytes: bytes.length,
        uniqueBytes: freq.size,
        shannonEntropy: rounded,
        printablePct,
        verdict,
        hint,
    };
}

const FLAG_HINT_RE = /\b[a-zA-Z][a-zA-Z0-9_-]{1,15}\{[^}\r\n]{3,160}\}/;

/** 多层 Magic 自动剥洋葱解码（URL / Unicode·HTML / Morse / Binary / ASCII85 / Hex / Base64 / Base32 / Base58） */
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
        // 3. Morse code
        if (!next) {
            const morse = decodeMorseSmart(cur);
            if (morse && morse !== cur) {
                next = morse;
                codec = 'Morse Decode';
            }
        }
        // 4. 8-bit binary
        if (!next) {
            const b = decodeBinary8Smart(cur);
            if (b) {
                next = b.text;
                codec = 'Binary (8-bit)';
            }
        }
        // 5. Explicit ASCII85 (<~...~>)
        if (!next && cur.startsWith('<~') && cur.endsWith('~>')) {
            const a85 = decodeBase85Smart(cur);
            if (a85 && a85.text !== cur) {
                next = a85.text;
                codec = 'ASCII85 Decode';
            }
        }
        // 6. Hex (only if >= 8 hex chars and not purely decimal digits that look like timestamp)
        if (!next && !/^\d{8,14}$/.test(cur)) {
            const hx = decodeHexSmart(cur);
            if (hx && hx.text.length >= 3 && hx.text !== cur) {
                next = hx.text;
                codec = 'Hex Decode';
            }
        }
        // 7. Base64 / Base64URL (avoid triggering on short ordinary English words)
        if (!next && cur.length >= 8 && !/\s/.test(cur) && !/^[a-z]+$/.test(cur)) {
            const b64 = decodeBase64Smart(cur);
            if (b64 && b64.text.length >= 3 && b64.text !== cur) {
                next = b64.text;
                codec = 'Base64 Decode';
            }
        }
        // 8. Base32
        if (!next && cur.length >= 12 && /^[A-Z2-7=]+$/.test(cur)) {
            const b32 = decodeBase32Smart(cur);
            if (b32 && b32.text.length >= 3 && b32.text !== cur) {
                next = b32.text;
                codec = 'Base32 Decode';
            }
        }
        // 9. Base58 (strictly gated: mixed alphanumeric without 0OIl, high plaintext score)
        if (!next && cur.length >= 12 && /^[1-9A-HJ-NP-Za-km-z]+$/.test(cur) && /[a-z]/.test(cur) && /[A-Z]/.test(cur) && /[1-9]/.test(cur)) {
            const b58 = decodeBase58Smart(cur);
            if (b58 && b58.text !== cur && scorePlaintext(b58.text) >= 1.8) {
                next = b58.text;
                codec = 'Base58 Decode';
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
