// CyberDecode 2.0：Solo Desktop 内置零依赖离线多层自动解码、中式古典/隐写密码与令牌分析引擎（Offline CyberChef "Magic" Beam-Search）。
// 毫秒级确定性破解 1~6 层嵌套编码、压缩、古典密码、中式趣味密码、零宽隐写、Esoteric VM 与异或混淆：
//   - 编码：Base64（标准/URL-safe）、Base32、Base58、Base85/Ascii85、Base91、UUencode、Hex、二进制串、八/十进制 ASCII、URL %XX、HTML 实体、\xXX / \uXXXX
//   - 压缩：Gzip / Zlib / Raw Deflate（内置 2MB 防 Zip-Bomb 上限）
//   - 中式 CTF 密码与隐写：与佛论禅（佛曰：TudouCode AES-256-CBC）、新佛论禅（佛又曰：OpenSSL AES）、社会主义核心价值观编码、兽音译者（~呜嗷啊）、Unicode 零宽字符隐写
//   - Esoteric VM：Brainfuck (+-<>.,[]) 与 Ook! (Ook. Ook? Ook!) 安全沙箱解释器
//   - 古典密码与字节变换：ROT13、ROT47、Caesar(1..25)、Affine 仿射密码(312 密钥自动评分)、Atbash、Morse 摩斯、Bacon 培根、Rail-Fence 栅栏(2..6)、反转、Nibble Swap
//   - 异或破解：单字节 XOR(0x01..0xff) 自动评分/Crib 恢复 + 多字节循环 XOR（支持显式密钥或已知 Crib 自动反推）
//   - 哈希与令牌指纹：JWT 头/载荷解码与 alg:none 风险审计、MD5/SHA1/SHA256/SHA512/NTLM/bcrypt 识别、Unix/WebKit/Windows FILETIME 时间戳换算
import crypto from 'node:crypto';
import { domainToUnicode } from 'node:url';
import zlib from 'node:zlib';

const MAX_ZLIB_BYTES = 2 * 1024 * 1024;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map([...BASE58_ALPHABET].map((c, i) => [c, BigInt(i)]));
const BASE91_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,./:;<=>?@[]^_`{|}~"';
const BASE91_MAP = new Map([...BASE91_ALPHABET].map((c, i) => [c, i]));

const MORSE_MAP = {
    '.-': 'A', '-...': 'B', '-.-.': 'C', '-..': 'D', '.': 'E', '..-.': 'F',
    '--.': 'G', '....': 'H', '..': 'I', '.---': 'J', '-.-': 'K', '.-..': 'L',
    '--': 'M', '-.': 'N', '---': 'O', '.--.': 'P', '--.-': 'Q', '.-.': 'R',
    '...': 'S', '-': 'T', '..-': 'U', '...-': 'V', '.--': 'W', '-..-': 'X',
    '-.--': 'Y', '--..': 'Z', '-----': '0', '.----': '1', '..---': '2',
    '...--': '3', '....-': '4', '.....': '5', '-....': '6', '--...': '7',
    '---..': '8', '----.': '9', '.-.-.-': '.', '--..--': ',', '..--..': '?',
    '-..-.': '/', '-....-': '-', '-.--.': '(', '-.--.-': ')', '..--.-': '_',
    '.--.-.': '@', '-...-': '=', '---...': ':', '.-..-.': '"',
};

// 与佛论禅（TudouCode）官方常量
const FOYUE_KEY = Buffer.from('XDXDtudou@KeyFansClub^_^Encode!!', 'utf8');
const FOYUE_IV = Buffer.from('Potato@Key@_@=_=', 'utf8');
const FOYUE_CHARS = [
    '滅', '苦', '婆', '娑', '耶', '陀', '跋', '多', '漫', '都', '殿', '悉', '夜', '爍', '帝', '吉',
    '利', '阿', '無', '南', '那', '怛', '喝', '羯', '勝', '摩', '伽', '謹', '波', '者', '穆', '僧',
    '室', '藝', '尼', '瑟', '地', '彌', '菩', '提', '蘇', '醯', '盧', '呼', '舍', '佛', '參', '沙',
    '伊', '隸', '麼', '遮', '闍', '度', '蒙', '孕', '薩', '夷', '迦', '他', '姪', '豆', '特', '逝',
    '朋', '輸', '楞', '栗', '寫', '數', '曳', '諦', '羅', '曰', '咒', '即', '密', '若', '般', '故',
    '不', '實', '真', '訶', '切', '一', '除', '能', '等', '是', '上', '明', '大', '神', '知', '三',
    '藐', '耨', '得', '依', '諸', '世', '槃', '涅', '竟', '究', '想', '夢', '倒', '顛', '離', '遠',
    '怖', '恐', '有', '礙', '心', '所', '以', '亦', '智', '道', '。', '集', '盡', '死', '老', '至',
];
const FOYUE_MAP = new Map(FOYUE_CHARS.map((c, i) => [c, i]));
const FOYUE_BYTEMARK = new Set(['冥', '奢', '梵', '呐', '俱', '哆', '怯', '諳', '罰', '侄', '缽', '皤']);
// KeyFC 与佛论禅 V2（如是我闻：256 字表，单字直映 0x00..0xff）
const FOYUE_V2_CHARS = [
    '謹', '穆', '僧', '室', '藝', '瑟', '彌', '提', '蘇', '醯', '盧', '呼', '舍', '參', '沙', '伊',
    '隸', '麼', '遮', '闍', '度', '蒙', '孕', '薩', '夷', '他', '姪', '豆', '特', '逝', '輸', '楞',
    '栗', '寫', '數', '曳', '諦', '羅', '故', '實', '訶', '知', '三', '藐', '耨', '依', '槃', '涅',
    '竟', '究', '想', '夢', '倒', '顛', '遠', '怖', '恐', '礙', '以', '亦', '智', '盡', '老', '至',
    '吼', '足', '幽', '王', '告', '须', '弥', '灯', '护', '金', '刚', '游', '戏', '宝', '胜', '通',
    '药', '师', '琉', '璃', '普', '功', '德', '山', '善', '住', '过', '去', '七', '未', '来', '贤',
    '劫', '千', '五', '百', '万', '花', '亿', '定', '六', '方', '名', '号', '东', '月', '殿', '妙',
    '尊', '树', '根', '西', '皂', '焰', '北', '清', '数', '精', '进', '首', '下', '寂', '量', '诸',
    '多', '释', '迦', '牟', '尼', '勒', '阿', '閦', '陀', '中', '央', '众', '生', '在', '界', '者',
    '行', '于', '及', '虚', '空', '慈', '忧', '各', '令', '安', '稳', '休', '息', '昼', '夜', '修',
    '持', '心', '求', '诵', '此', '经', '能', '灭', '死', '消', '除', '毒', '害', '高', '开', '文',
    '殊', '利', '凉', '如', '念', '即', '说', '曰', '帝', '毘', '真', '陵', '乾', '梭', '哈', '敬',
    '禮', '奉', '祖', '先', '孝', '雙', '親', '守', '重', '師', '愛', '兄', '弟', '信', '朋', '友',
    '睦', '宗', '族', '和', '鄉', '夫', '婦', '教', '孫', '時', '便', '廣', '積', '陰', '難', '濟',
    '急', '恤', '孤', '憐', '貧', '創', '廟', '宇', '印', '造', '經', '捨', '藥', '施', '茶', '戒',
    '殺', '放', '橋', '路', '矜', '寡', '拔', '困', '粟', '惜', '福', '排', '解', '紛', '捐', '資',
];
const FOYUE_V2_MAP = new Map(FOYUE_V2_CHARS.map((c, i) => [c, i]));

// 佛又曰（takuron talk-with-buddha）映射表
const FOYOUYUE_PAIRS = [
    ['啰', 'e'], ['羯', 'E'], ['婆', 't'], ['提', 'T'], ['摩', 'a'], ['埵', 'A'], ['诃', 'o'], ['迦', 'O'],
    ['耶', 'i'], ['吉', 'I'], ['娑', 'n'], ['佛', 'N'], ['夜', 's'], ['驮', 'S'], ['那', 'h'], ['谨', 'H'],
    ['悉', 'r'], ['墀', 'R'], ['阿', 'd'], ['呼', 'D'], ['萨', 'l'], ['尼', 'L'], ['陀', 'c'], ['唵', 'C'],
    ['唎', 'u'], ['伊', 'U'], ['卢', 'm'], ['喝', 'M'], ['帝', 'w'], ['烁', 'W'], ['醯', 'f'], ['蒙', 'F'],
    ['罚', 'g'], ['沙', 'G'], ['嚧', 'y'], ['他', 'Y'], ['南', 'p'], ['豆', 'P'], ['无', 'b'], ['孕', 'B'],
    ['菩', 'v'], ['伽', 'V'], ['怛', 'k'], ['俱', 'K'], ['哆', 'j'], ['度', 'J'], ['皤', 'x'], ['阇', 'X'],
    ['室', 'q'], ['地', 'Q'], ['利', 'z'], ['遮', 'Z'], ['穆', '0'], ['参', '1'], ['舍', '2'], ['苏', '3'],
    ['钵', '4'], ['曳', '5'], ['数', '6'], ['写', '7'], ['栗', '8'], ['楞', '9'], ['咩', '+'], ['输', '/'], ['漫', '='],
];
const FOYOUYUE_MAP = new Map(FOYOUYUE_PAIRS);

// 社会主义核心价值观 12 词组（24 字）
const CORE_VALUES_WORDS = ['富强', '民主', '文明', '和谐', '自由', '平等', '公正', '法治', '爱国', '敬业', '诚信', '友善'];
const CORE_VALUES_MAP = new Map(CORE_VALUES_WORDS.map((w, i) => [w, i]));

const FLAG_RE = /\b(?:flag|ctf2?|dasctf|bjd|gxy|syc|actf|sctf|hctf|wmctf|n1ctf|0ctf|rctf|xctf|vnctf|qwb|[a-z0-9_-]{2,14})\{[A-Za-z0-9_@.,:!+=-]{4,128}\}/gi;

const DEFAULT_CRIBS = ['flag{', 'ctf{', 'ctf2{', 'dasctf{', 'bjd{', 'gxy{', 'syc{', 'actf{', 'sctf{', 'hctf{'];

function sha256Hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function safeUtf8(buf) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    }
    catch {
        return buf.toString('latin1');
    }
}

export function extractFlags(text, extraCribs = [], _depth = 0) {
    const out = new Set();
    if (!text) return [];
    for (const m of text.matchAll(FLAG_RE))
        out.add(m[0]);
    for (const raw of extraCribs) {
        const p = String(raw || '').trim().replace(/\{$/, '');
        if (!p || !/^[a-z0-9_-]{2,20}$/i.test(p)) continue;
        const re = new RegExp(`\\b${p}\\{[A-Za-z0-9_@.,:!+=-]{4,128}\\}`, 'gi');
        for (const m of text.matchAll(re))
            out.add(m[0]);
    }
    // 1.9.0：自动解包正文中内嵌的单层 Base64 Flag 片段（如 `base64: ZmxhZ3t...=`）
    if (_depth === 0 && text.length <= 65536) {
        let checked = 0;
        for (const bm of text.matchAll(/(?:^|[^A-Za-z0-9+/])([A-Za-z0-9+/]{16,240}={0,2})(?![A-Za-z0-9+/=])/g)) {
            const tok = bm[1];
            if (tok.length % 4 !== 0) continue;
            if (++checked > 12) break;
            try {
                const dec = Buffer.from(tok, 'base64');
                if (dec.length >= 8 && dec.every(b => (b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d)) {
                    for (const f of extractFlags(dec.toString('utf8'), extraCribs, 1))
                        out.add(f);
                }
            }
            catch { }
        }
    }
    return [...out];
}

const COMMON_WEB_SECRETS = [
    'secret', 'secret_key', 'secretkey', 'flask', '123456', 'admin', 'password',
    'jwt_secret', 'ctf', 'dev', 'development', 'super-secret', 'supersecret', 'changeme', 'app', 'key', '',
];

function b64UrlEncode(buf) {
    return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function b64UrlDecodeBuf(str) {
    const norm = String(str).replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4);
    return Buffer.from(pad, 'base64');
}
function signJwtHmac(alg, signingInput, secret) {
    const map = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' };
    const hashAlg = map[String(alg || '').toUpperCase()];
    if (!hashAlg) return null;
    return b64UrlEncode(crypto.createHmac(hashAlg, Buffer.from(secret, 'utf8')).update(signingInput).digest());
}
function signFlaskCookieValue(valueDotTs, secret, salt = 'cookie-session') {
    const derived = crypto.createHmac('sha1', Buffer.from(secret, 'utf8')).update(salt).digest();
    return b64UrlEncode(crypto.createHmac('sha1', derived).update(valueDotTs).digest());
}
function encodeFlaskTimestamp(unixSec) {
    let n = Math.max(1, Math.floor(unixSec));
    const bytes = [];
    while (n > 0) {
        bytes.unshift(n & 0xff);
        n = Math.floor(n / 256);
    }
    return b64UrlEncode(Buffer.from(bytes));
}

function unescapePhpHexString(s) {
    return s.replace(/\\([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}
function inspectPhpSerialized(s) {
    const t = s.trim();
    if (!/^(?:O:\d+:"[^"]+":\d+:\{|a:\d+:\{|C:\d+:"[^"]+":\d+:\{|s:\d+:"|S:\d+:")/.test(t)) return null;
    const classes = [...new Set([...t.matchAll(/\b[OC]:\d+:"([^"]+)"/g)].map(m => m[1]))];
    const props = [];
    for (const m of t.matchAll(/s:\d+:"([^"]{1,120})"/g)) {
        const clean = m[1].replace(/^\x00\*\x00/, 'protected:').replace(/^\x00([^\x00]+)\x00/, 'private($1):');
        if (props.length < 24 && !props.includes(clean)) props.push(clean);
    }
    for (const m of t.matchAll(/S:\d+:"([^"]{1,240})"/g)) {
        const dec = unescapePhpHexString(m[1]).replace(/^\x00\*\x00/, 'protected:').replace(/^\x00([^\x00]+)\x00/, 'private($1):');
        if (props.length < 24 && !props.includes(dec)) props.push(dec);
    }
    return { classes, stringsSample: props };
}

let _smallDomainHashes = null;
function getSmallDomainHashTable() {
    if (_smallDomainHashes) return _smallDomainHashes;
    const md5 = new Map();
    const sha1 = new Map();
    const sha256 = new Map();
    const register = val => {
        const b = Buffer.from(val, 'utf8');
        md5.set(crypto.createHash('md5').update(b).digest('hex'), val);
        sha1.set(crypto.createHash('sha1').update(b).digest('hex'), val);
        sha256.set(crypto.createHash('sha256').update(b).digest('hex'), val);
    };
    for (let i = 0; i <= 5000; i++) register(String(i));
    for (let c = 32; c <= 126; c++) register(String.fromCharCode(c));
    for (let b = 0; b < 256; b++) {
        register(b.toString(16).padStart(2, '0'));
        register(b.toString(16).toUpperCase().padStart(2, '0'));
    }
    for (const w of ['', 'admin', 'root', 'guest', 'user', 'flag', 'secret', 'password', '123456', '12345678', 'test', 'true', 'false']) {
        register(w);
    }
    _smallDomainHashes = { md5, sha1, sha256 };
    return _smallDomainHashes;
}

function lookupSmallDomainHashes(text) {
    if (!text) return [];
    const hits = [];
    const seen = new Set();
    const re = /\b([0-9a-f]{64}|[0-9a-f]{40}|[0-9a-f]{32})\b/gi;
    let count = 0;
    for (const m of text.matchAll(re)) {
        if (++count > 64) break;
        const h = m[1].toLowerCase();
        if (seen.has(h)) continue;
        seen.add(h);
        const lut = getSmallDomainHashTable();
        if (h.length === 64 && lut.sha256.has(h)) hits.push({ hash: h, alg: 'SHA-256', plaintext: lut.sha256.get(h) });
        else if (h.length === 40 && lut.sha1.has(h)) hits.push({ hash: h, alg: 'SHA-1', plaintext: lut.sha1.get(h) });
        else if (h.length === 32 && lut.md5.has(h)) hits.push({ hash: h, alg: 'MD5', plaintext: lut.md5.get(h) });
    }
    return hits;
}

/** 识别哈希类型（含小整数/字符哈希表秒级反查）、JWT 令牌（含弱密钥爆破与 alg:none/HS256 伪造）、Flask Session Cookie、PHP 反序列化与取证时间戳 */
export function classifyArtifact(rawText, { secretKey = '', forgeClaims = null } = {}) {
    const s = String(rawText ?? '').trim();
    const info = { hashes: [], hashLookups: [], jwt: null, flaskSession: null, phpSerialized: null, timestamps: [] };
    if (!s && !forgeClaims) return info;

    if (/^[0-9a-f]{32}$/i.test(s)) info.hashes.push('MD5 / NTLM / MD4 (128-bit hex)');
    else if (/^[0-9a-f]{40}$/i.test(s)) info.hashes.push('SHA-1 / RIPEMD-160 (160-bit hex)');
    else if (/^\*[0-9a-f]{40}$/i.test(s)) info.hashes.push('MySQL 4.1+ SHA1(SHA1(pass))');
    else if (/^[0-9a-f]{56}$/i.test(s)) info.hashes.push('SHA-224 / SHA3-224 (224-bit hex)');
    else if (/^[0-9a-f]{64}$/i.test(s)) info.hashes.push('SHA-256 / SHA3-256 / BLAKE2s (256-bit hex)');
    else if (/^[0-9a-f]{96}$/i.test(s)) info.hashes.push('SHA-384 / SHA3-384 (384-bit hex)');
    else if (/^[0-9a-f]{128}$/i.test(s)) info.hashes.push('SHA-512 / SHA3-512 / BLAKE2b (512-bit hex)');
    else if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(s)) info.hashes.push('bcrypt ($2a/$2b/$2y)');
    else if (/^\$6\$(?:rounds=\d+\$)?[^$]+\$[./A-Za-z0-9]{86}$/.test(s)) info.hashes.push('SHA512-crypt ($6$)');
    else if (/^\$argon2(?:id|i|d)\$/i.test(s)) info.hashes.push('Argon2 ($argon2id/$argon2i/$argon2d)');

    info.hashLookups = lookupSmallDomainHashes(s);

    const secretsToTry = [...new Set([secretKey, ...COMMON_WEB_SECRETS].filter(x => x !== undefined && x !== null))];

    // 1. JWT token detection + weak HMAC check + optional token forgery
    const jwtMatch = s.match(/^(eyJ[A-Za-z0-9_-]{4,})\.(eyJ[A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]*)$/);
    if (jwtMatch) {
        try {
            const header = JSON.parse(b64UrlDecodeBuf(jwtMatch[1]).toString('utf8'));
            const payload = JSON.parse(b64UrlDecodeBuf(jwtMatch[2]).toString('utf8'));
            const warnings = [];
            let verifiedSecret = null;
            const algUpper = String(header?.alg || '').toUpperCase();
            if (!jwtMatch[3] || algUpper === 'NONE')
                warnings.push('alg="none" or empty signature — unsigned JWT forgery candidate!');
            if (/^HS(?:256|384|512)$/.test(algUpper) && jwtMatch[3]) {
                const signingInput = `${jwtMatch[1]}.${jwtMatch[2]}`;
                for (const candSec of secretsToTry) {
                    if (signJwtHmac(algUpper, signingInput, candSec) === jwtMatch[3]) {
                        verifiedSecret = candSec;
                        break;
                    }
                }
                if (verifiedSecret !== null)
                    warnings.push(`HMAC secret RECOVERED/VERIFIED: "${verifiedSecret}"`);
                else
                    warnings.push(`${header.alg} symmetric HMAC — pass cipher_key to test custom secret, or try RS256→HS256 key confusion`);
            }
            if (header?.jku || header?.x5u || header?.jwk || header?.kid)
                warnings.push('Header key parameter present (kid/jku/x5u/jwk) — check path traversal / SQLi in kid or SSRF/self-signed JWK');

            let forgedNoneToken = null;
            let forgedHmacToken = null;
            if (forgeClaims && typeof forgeClaims === 'object') {
                const nextPayload = { ...payload, ...forgeClaims };
                const pB64 = b64UrlEncode(Buffer.from(JSON.stringify(nextPayload), 'utf8'));
                const noneHdr = b64UrlEncode(Buffer.from(JSON.stringify({ ...header, alg: 'none' }), 'utf8'));
                forgedNoneToken = `${noneHdr}.${pB64}.`;
                const signSec = secretKey || verifiedSecret;
                if (signSec !== null && signSec !== '') {
                    const hsAlg = /^HS(?:256|384|512)$/.test(algUpper) ? algUpper : 'HS256';
                    const hsHdr = b64UrlEncode(Buffer.from(JSON.stringify({ ...header, alg: hsAlg }), 'utf8'));
                    const sig = signJwtHmac(hsAlg, `${hsHdr}.${pB64}`, signSec);
                    forgedHmacToken = `${hsHdr}.${pB64}.${sig}`;
                }
            }
            info.jwt = {
                header,
                payload,
                signaturePresent: Boolean(jwtMatch[3]),
                ...(verifiedSecret !== null ? { verifiedSecret } : {}),
                ...(forgedNoneToken ? { forgedNoneToken } : {}),
                ...(forgedHmacToken ? { forgedHmacToken } : {}),
                warnings,
            };
        }
        catch { }
    }

    // 2. Flask itsdangerous Session Cookie (`eyJ... . <ts> . <sig>` or zlib `.eJ... . <ts> . <sig>`)
    if (!info.jwt) {
        const flaskMatch = s.match(/^(\.?[A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]{3,12})\.([A-Za-z0-9_-]{24,48})$/);
        if (flaskMatch) {
            try {
                const [, p1, p2, p3] = flaskMatch;
                const compressed = p1.startsWith('.');
                const rawPayload = b64UrlDecodeBuf(compressed ? p1.slice(1) : p1);
                const payloadBuf = compressed ? zlib.inflateSync(rawPayload, { maxOutputLength: MAX_ZLIB_BYTES }) : rawPayload;
                const payloadText = payloadBuf.toString('utf8');
                const parsedPayload = JSON.parse(payloadText);

                const tsBuf = b64UrlDecodeBuf(p2);
                let tsVal = 0;
                for (const b of tsBuf) tsVal = tsVal * 256 + b;
                // itsdangerous <2.0 used epoch 2014-01-01 (1388534400); >=2.0 uses Unix epoch
                const unixSec = tsVal > 0 && tsVal < 1_000_000_000 ? tsVal + 1388534400 : tsVal;
                const issuedUtc = unixSec > 946684800 && unixSec < 4102444800 ? new Date(unixSec * 1000).toISOString() : null;

                let verifiedSecret = null;
                const msg = `${p1}.${p2}`;
                for (const candSec of secretsToTry) {
                    if (!candSec) continue;
                    if (signFlaskCookieValue(msg, candSec) === p3) {
                        verifiedSecret = candSec;
                        break;
                    }
                }
                let forgedCookie = null;
                const useSec = secretKey || verifiedSecret;
                if (forgeClaims && typeof forgeClaims === 'object' && useSec) {
                    const merged = (parsedPayload && typeof parsedPayload === 'object' && !Array.isArray(parsedPayload))
                        ? { ...parsedPayload, ...forgeClaims }
                        : forgeClaims;
                    const newP1 = b64UrlEncode(Buffer.from(JSON.stringify(merged), 'utf8'));
                    const newMsg = `${newP1}.${p2}`;
                    forgedCookie = `${newMsg}.${signFlaskCookieValue(newMsg, useSec)}`;
                }
                info.flaskSession = {
                    compressed,
                    payload: parsedPayload,
                    ...(issuedUtc ? { issuedUtc } : {}),
                    ...(verifiedSecret ? { verifiedSecret } : {}),
                    ...(forgedCookie ? { forgedCookie } : {}),
                };
            }
            catch { }
        }
    }

    // Standalone Flask/JWT forging when user passes `jwt_claims` + `cipher_key` without an existing token
    if (!info.jwt && !info.flaskSession && forgeClaims && typeof forgeClaims === 'object' && (!s || s === '{}')) {
        const pB64 = b64UrlEncode(Buffer.from(JSON.stringify(forgeClaims), 'utf8'));
        const noneHdr = b64UrlEncode(Buffer.from('{"alg":"none","typ":"JWT"}', 'utf8'));
        const hsHdr = b64UrlEncode(Buffer.from('{"alg":"HS256","typ":"JWT"}', 'utf8'));
        const tsPart = encodeFlaskTimestamp(Math.floor(Date.now() / 1000));
        info.jwt = {
            header: { alg: secretKey ? 'HS256' : 'none', typ: 'JWT' },
            payload: forgeClaims,
            signaturePresent: Boolean(secretKey),
            forgedNoneToken: `${noneHdr}.${pB64}.`,
            ...(secretKey ? {
                verifiedSecret: secretKey,
                forgedHmacToken: `${hsHdr}.${pB64}.${signJwtHmac('HS256', `${hsHdr}.${pB64}`, secretKey)}`,
                forgedFlaskCookie: `${pB64}.${tsPart}.${signFlaskCookieValue(`${pB64}.${tsPart}`, secretKey)}`,
            } : {}),
            warnings: [],
        };
    }

    // 3. PHP serialize() payload inspection
    const php = inspectPhpSerialized(s);
    if (php) info.phpSerialized = php;

    // Numeric epoch / WebKit / Windows FILETIME
    if (/^\d{10,18}$/.test(s)) {
        const n = BigInt(s);
        if (s.length === 10) {
            const d = new Date(Number(n) * 1000);
            if (d.getUTCFullYear() >= 1990 && d.getUTCFullYear() <= 2100)
                info.timestamps.push({ kind: 'Unix Epoch (seconds)', utc: d.toISOString() });
        }
        else if (s.length === 13) {
            const d = new Date(Number(n));
            if (d.getUTCFullYear() >= 1990 && d.getUTCFullYear() <= 2100)
                info.timestamps.push({ kind: 'Unix Epoch (milliseconds)', utc: d.toISOString() });
        }
        else if (s.length === 17 && n > 11644473600000000n) {
            const ms = Number((n - 11644473600000000n) / 1000n);
            const d = new Date(ms);
            if (d.getUTCFullYear() >= 1990 && d.getUTCFullYear() <= 2100)
                info.timestamps.push({ kind: 'Chrome / WebKit Timestamp (μs since 1601-01-01)', utc: d.toISOString() });
        }
        else if (s.length === 18 && n > 116444736000000000n) {
            const ms = Number((n - 116444736000000000n) / 10000n);
            const d = new Date(ms);
            if (d.getUTCFullYear() >= 1990 && d.getUTCFullYear() <= 2100)
                info.timestamps.push({ kind: 'Windows FILETIME (100ns since 1601-01-01)', utc: d.toISOString() });
        }
    }

    return info;
}

// ───────────────────────── Individual Decoders ─────────────────────────

function tryHex(text) {
    let clean = text.trim();
    if (clean.startsWith('0x') || clean.startsWith('0X')) clean = clean.slice(2);
    if (/^(?:\\x[0-9a-fA-F]{2}){4,}$/.test(clean))
        clean = clean.replace(/\\x/g, '');
    else
        clean = clean.replace(/[\s:-]+/g, '');
    if (clean.length < 8 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean))
        return null;
    return Buffer.from(clean, 'hex');
}

function tryBase64(text) {
    const clean = text.replace(/\s+/g, '');
    if (clean.length < 8) return null;
    const isUrlSafe = clean.includes('-') || clean.includes('_');
    if (isUrlSafe) {
        if (!/^[A-Za-z0-9_-]+={0,2}$/.test(clean)) return null;
    }
    else {
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
        if (!/[+/=]/.test(clean) && (/^[0-9a-fA-F]+$/.test(clean) || !(/[a-z]/.test(clean) && /[A-Z]/.test(clean))))
            return null;
    }
    if (clean.length % 4 === 1) return null;
    const norm = clean.replace(/-/g, '+').replace(/_/g, '/');
    const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
    const out = Buffer.from(padded, 'base64');
    if (!out.length) return null;
    if (out.toString('base64').replace(/=+$/, '') !== norm.replace(/=+$/, ''))
        return null;
    return out;
}

function tryBase32(text) {
    const clean = text.replace(/\s+/g, '').toUpperCase();
    if (clean.length < 8 || !/^[A-Z2-7]+=*$/.test(clean)) return null;
    if (!/[2-7=]/.test(clean) && text !== text.toUpperCase()) return null;
    const stripped = clean.replace(/=+$/, '');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0;
    let value = 0;
    const bytes = [];
    for (const ch of stripped) {
        const idx = alphabet.indexOf(ch);
        if (idx < 0) return null;
        value = (value << 5) | idx;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((value >>> bits) & 0xff);
        }
    }
    return bytes.length ? Buffer.from(bytes) : null;
}

function tryBase58(text) {
    const clean = text.trim();
    if (clean.length < 8 || clean.length > 4096 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(clean))
        return null;
    if (/^[0-9a-fA-F]+$/.test(clean)) return null;
    let num = 0n;
    for (const ch of clean) {
        const v = BASE58_MAP.get(ch);
        if (v === undefined) return null;
        num = num * 58n + v;
    }
    let hex = num.toString(16);
    if (hex.length % 2) hex = '0' + hex;
    let leadingZeros = 0;
    for (const ch of clean) {
        if (ch === '1') leadingZeros++;
        else break;
    }
    const body = num === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
    return Buffer.concat([Buffer.alloc(leadingZeros), body]);
}

function tryBase85(text) {
    let s = text.trim();
    if (s.startsWith('<~') && s.endsWith('~>'))
        s = s.slice(2, -2);
    s = s.replace(/\s+/g, '');
    if (s.length < 5 || s.length > 16384) return null;
    if (!/^[!-uz]+$/.test(s)) return null;
    if (!/[!-"#$%&'()*+,\-./:;<=>?@[\\\]^_`']/.test(s)) return null;
    const out = [];
    let group = [];
    for (const ch of s) {
        if (ch === 'z' && group.length === 0) {
            out.push(0, 0, 0, 0);
            continue;
        }
        const code = ch.charCodeAt(0) - 33;
        if (code < 0 || code > 84) return null;
        group.push(code);
        if (group.length === 5) {
            let val = 0;
            for (const d of group) val = val * 85 + d;
            if (val > 0xffffffff) return null;
            out.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
            group = [];
        }
    }
    if (group.length === 1) return null;
    if (group.length > 1) {
        const origLen = group.length;
        while (group.length < 5) group.push(84);
        let val = 0;
        for (const d of group) val = val * 85 + d;
        if (val > 0xffffffff) return null;
        const tmp = [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
        for (let i = 0; i < origLen - 1; i++) out.push(tmp[i]);
    }
    return out.length ? Buffer.from(out) : null;
}

function tryBase91(text) {
    const s = text.replace(/\s+/g, '');
    if (s.length < 10 || s.length > 16384) return null;
    if (!/[!#$%&()*+,./:;<=>?@[\]^_`{|}~"]/.test(s)) return null;
    let v = -1;
    let b = 0;
    let n = 0;
    const out = [];
    for (let i = 0; i < s.length; i++) {
        const c = BASE91_MAP.get(s[i]);
        if (c === undefined) return null;
        if (v < 0) v = c;
        else {
            v += c * 91;
            b |= v << n;
            n += (v & 8191) > 88 ? 13 : 14;
            do {
                out.push(b & 0xff);
                b >>>= 8;
                n -= 8;
            } while (n > 7);
            v = -1;
        }
    }
    if (v + 1) out.push((b | (v << n)) & 0xff);
    return out.length ? Buffer.from(out) : null;
}

function tryUuencode(text) {
    const lines = text.trim().split(/\r?\n/).map(l => l.trimEnd());
    let bodyLines = lines;
    if (lines[0]?.startsWith('begin ')) {
        const endIdx = lines.findIndex((l, idx) => idx > 0 && l === 'end');
        bodyLines = lines.slice(1, endIdx > 0 ? endIdx : lines.length);
    }
    else if (lines.length !== 1 || lines[0].length < 8) {
        return null;
    }
    const out = [];
    for (const line of bodyLines) {
        if (!line || line === '`' || line === ' ') continue;
        const lenByte = (line.charCodeAt(0) - 32) & 0x3f;
        if (lenByte <= 0 || lenByte > 45) return null;
        const expectedChars = Math.ceil(lenByte / 3) * 4 + 1;
        if (line.length < expectedChars) return null;
        let produced = 0;
        for (let i = 1; i < line.length && produced < lenByte; i += 4) {
            const c0 = ((line.charCodeAt(i) || 32) - 32) & 0x3f;
            const c1 = ((line.charCodeAt(i + 1) || 32) - 32) & 0x3f;
            const c2 = ((line.charCodeAt(i + 2) || 32) - 32) & 0x3f;
            const c3 = ((line.charCodeAt(i + 3) || 32) - 32) & 0x3f;
            if (produced < lenByte) { out.push((c0 << 2) | (c1 >> 4)); produced++; }
            if (produced < lenByte) { out.push(((c1 & 0x0f) << 4) | (c2 >> 2)); produced++; }
            if (produced < lenByte) { out.push(((c2 & 0x03) << 6) | c3); produced++; }
        }
    }
    return out.length >= 4 ? Buffer.from(out) : null;
}

const XXENCODE_ALPHABET = '+-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const XXENCODE_MAP = new Map([...XXENCODE_ALPHABET].map((c, i) => [c, i]));

function tryXxencode(text) {
    const lines = text.trim().split(/\r?\n/).map(l => l.trimEnd());
    let bodyLines = lines;
    if (lines[0]?.startsWith('begin ')) {
        const endIdx = lines.findIndex((l, idx) => idx > 0 && l === 'end');
        bodyLines = lines.slice(1, endIdx > 0 ? endIdx : lines.length);
    }
    else if (lines.length !== 1 || lines[0].length < 8) {
        return null;
    }
    const out = [];
    for (const line of bodyLines) {
        if (!line || line === '+') continue;
        const lenByte = XXENCODE_MAP.get(line[0]);
        if (lenByte === undefined || lenByte <= 0 || lenByte > 45) return null;
        const expectedChars = Math.ceil(lenByte / 3) * 4 + 1;
        if (line.length < expectedChars) return null;
        for (let i = 1; i < expectedChars; i++) {
            if (!XXENCODE_MAP.has(line[i])) return null;
        }
        let produced = 0;
        for (let i = 1; i < expectedChars && produced < lenByte; i += 4) {
            const c0 = XXENCODE_MAP.get(line[i]) ?? 0;
            const c1 = XXENCODE_MAP.get(line[i + 1]) ?? 0;
            const c2 = XXENCODE_MAP.get(line[i + 2]) ?? 0;
            const c3 = XXENCODE_MAP.get(line[i + 3]) ?? 0;
            if (produced < lenByte) { out.push((c0 << 2) | (c1 >> 4)); produced++; }
            if (produced < lenByte) { out.push(((c1 & 0x0f) << 4) | (c2 >> 2)); produced++; }
            if (produced < lenByte) { out.push(((c2 & 0x03) << 6) | c3); produced++; }
        }
    }
    return out.length >= 4 ? Buffer.from(out) : null;
}

function tryQuotedPrintable(text) {
    if (!/=[0-9A-Fa-f]{2}/.test(text)) return null;
    const hits = text.match(/=[0-9A-Fa-f]{2}/g);
    if (!hits || hits.length < 2) return null;
    const joined = text.replace(/=\r?\n/g, '');
    const bytes = [];
    for (let i = 0; i < joined.length; i++) {
        if (joined[i] === '=' && i + 2 < joined.length && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
            bytes.push(parseInt(joined.slice(i + 1, i + 3), 16));
            i += 2;
        }
        else {
            bytes.push(joined.charCodeAt(i) & 0xff);
        }
    }
    return bytes.length >= 4 ? Buffer.from(bytes) : null;
}

function tryPunycode(text) {
    if (!/\bxn--[a-z0-9-]+/i.test(text)) return null;
    const converted = text.replace(/\bxn--[a-z0-9-]+(?:\.[a-z0-9-]+)*/gi, m => {
        try {
            return domainToUnicode(m) || m;
        }
        catch {
            return m;
        }
    });
    return converted !== text ? Buffer.from(converted, 'utf8') : null;
}

/** 与佛论禅 V1（佛曰：128+12 字表 → AES-256-CBC → UTF-16LE）与 V2（如是我闻：256 字表 → AES-256-CBC → UTF-8 / UTF-16LE / 7z） */
function decryptTudouAes(cipherBytes, preferUtf8 = false) {
    if (cipherBytes.length < 16 || cipherBytes.length % 16 !== 0) return null;
    try {
        const decipher = crypto.createDecipheriv('aes-256-cbc', FOYUE_KEY, FOYUE_IV);
        decipher.setAutoPadding(false);
        let dec = Buffer.concat([decipher.update(Buffer.from(cipherBytes)), decipher.final()]);
        const pad = dec[dec.length - 1];
        if (pad >= 1 && pad <= 16 && dec.length >= pad && dec.subarray(dec.length - pad).every(b => b === pad))
            dec = dec.subarray(0, dec.length - pad);
        if (!dec.length) return null;
        // KeyFC V2 may wrap inner payload in 7z archive (`37 7a bc af 27 1c`)
        if (dec.length >= 6 && dec[0] === 0x37 && dec[1] === 0x7a && dec[2] === 0xbc && dec[3] === 0xaf) {
            return Buffer.from(`[KeyFC-V2 7z payload (${dec.length}B) hex=${dec.toString('hex')}]`, 'utf8');
        }
        if (preferUtf8) {
            try {
                const u8 = new TextDecoder('utf-8', { fatal: true }).decode(dec);
                if (u8 && !u8.includes('\u0000')) return Buffer.from(u8, 'utf8');
            }
            catch { }
        }
        if (dec.length % 2 === 0) {
            const u16 = dec.toString('utf16le');
            if (u16 && !u16.includes('\ufffd')) return Buffer.from(u16, 'utf8');
        }
        return dec;
    }
    catch {
        return null;
    }
}

function tryFoYue(text) {
    let body = text.trim();
    const isExplicitV2 = /^(?:如是我闻|新佛曰)\s*[:：]/u.test(body);
    if (/^(?:佛曰|如是我闻|新佛曰)\s*[:：]/u.test(body))
        body = body.replace(/^(?:佛曰|如是我闻|新佛曰)\s*[:：]\s*/u, '');
    body = body.replace(/[\s\u3000]+/g, '');
    const chars = [...body];
    if (chars.length < 16) return null;

    // Try KeyFC V1 (128-char + 12-mark) unless explicitly 如是我闻 and V2 succeeds first
    const tryV1 = () => {
        const bytes = [];
        for (let i = 0; i < chars.length; i++) {
            if (FOYUE_BYTEMARK.has(chars[i])) {
                i++;
                if (i >= chars.length) return null;
                const idx = FOYUE_MAP.get(chars[i]);
                if (idx === undefined) return null;
                bytes.push((idx + 128) & 0xff);
            }
            else {
                const idx = FOYUE_MAP.get(chars[i]);
                if (idx === undefined) return null;
                bytes.push(idx);
            }
        }
        return decryptTudouAes(bytes, false);
    };

    const tryV2 = () => {
        const bytes = [];
        for (const ch of chars) {
            const idx = FOYUE_V2_MAP.get(ch);
            if (idx === undefined) return null;
            bytes.push(idx);
        }
        return decryptTudouAes(bytes, true);
    };

    return isExplicitV2 ? (tryV2() || tryV1()) : (tryV1() || tryV2());
}

/** OpenSSL EVP_BytesToKey (MD5) helper for CryptoJS Salted__ AES-256-CBC */
function evpBytesToKey(passwordBuf, salt, keyLen = 32, ivLen = 16, digest = 'md5') {
    const chunks = [];
    let prev = Buffer.alloc(0);
    let total = 0;
    while (total < keyLen + ivLen) {
        prev = crypto.createHash(digest).update(Buffer.concat([prev, passwordBuf, salt])).digest();
        chunks.push(prev);
        total += prev.length;
    }
    const derived = Buffer.concat(chunks);
    return { key: derived.subarray(0, keyLen), iv: derived.subarray(keyLen, keyLen + ivLen) };
}

/** CryptoJS / OpenSSL `Salted__` (`U2FsdGVkX1...`) container decryptor (EVP_BytesToKey MD5/SHA256 + PBKDF2-SHA256) */
function tryOpenSslSalted(bufOrText, customPass = '') {
    let raw = null;
    if (Buffer.isBuffer(bufOrText) && bufOrText.length >= 32 && bufOrText.subarray(0, 8).toString('ascii') === 'Salted__') {
        raw = bufOrText;
    }
    else {
        const s = String(bufOrText || '').trim().replace(/\s+/g, '');
        if (s.startsWith('U2FsdGVkX1') && s.length >= 24) {
            try {
                const b = Buffer.from(s, 'base64');
                if (b.length >= 32 && b.subarray(0, 8).toString('ascii') === 'Salted__') raw = b;
            }
            catch { }
        }
    }
    if (!raw) return null;
    const salt = raw.subarray(8, 16);
    const ct = raw.subarray(16);
    if (!ct.length || ct.length % 16 !== 0) return null;

    const passList = [...new Set([customPass, '', 'password', 'secret', 'admin', '123456', 'flag', 'ctf', 'key', 'takuron.top'].filter((v, idx) => idx === 0 ? Boolean(v) : true))];
    for (const pw of passList) {
        const pwBuf = Buffer.from(pw, 'utf8');
        const kdfs = [
            evpBytesToKey(pwBuf, salt, 32, 16, 'md5'),
            evpBytesToKey(pwBuf, salt, 32, 16, 'sha256'),
            (() => { const dk = crypto.pbkdf2Sync(pwBuf, salt, 10000, 48, 'sha256'); return { key: dk.subarray(0, 32), iv: dk.subarray(32, 48) }; })(),
        ];
        for (const { key, iv } of kdfs) {
            for (const [alg, kSlice] of [['aes-256-cbc', key], ['aes-128-cbc', key.subarray(0, 16)]]) {
                try {
                    const dec = crypto.createDecipheriv(alg, kSlice, iv);
                    const out = Buffer.concat([dec.update(ct), dec.final()]);
                    if (!out.length) continue;
                    // Verify high printable/UTF-8 fidelity so wrong password never produces lucky PKCS#7 0x01 garbage
                    const txt = new TextDecoder('utf-8', { fatal: true }).decode(out);
                    let printable = 0;
                    for (let i = 0; i < Math.min(out.length, 256); i++) {
                        const c = out[i];
                        if ((c >= 0x20 && c <= 0x7e) || c === 0x09 || c === 0x0a || c === 0x0d || c >= 0x80) printable++;
                    }
                    if (!txt.includes('\u0000') && printable / Math.min(out.length, 256) >= 0.9) {
                        return out;
                    }
                }
                catch { }
            }
        }
    }
    return null;
}

/** 佛又曰（takuron talk-with-buddha：OpenSSL Salted__ AES-256-CBC + 65 字替换） */
function tryFoYouYue(text, customPass = '') {
    let body = text.trim();
    if (body.startsWith('佛又曰：') || body.startsWith('佛又曰:'))
        body = body.slice(4).trim();
    else
        return null;
    let b64Body = '';
    for (const ch of body.replace(/\s+/g, '')) {
        const mapped = FOYOUYUE_MAP.get(ch);
        if (!mapped) return null;
        b64Body += mapped;
    }
    const rawCipher = Buffer.from('U2FsdGVkX1' + b64Body, 'base64');
    if (rawCipher.length < 32 || rawCipher.subarray(0, 8).toString('ascii') !== 'Salted__')
        return null;
    const salt = rawCipher.subarray(8, 16);
    const ct = rawCipher.subarray(16);
    if (ct.length % 16 !== 0) return null;
    for (const pw of [customPass, 'takuron.top', ''].filter((v, idx, a) => a.indexOf(v) === idx)) {
        if (!pw && customPass) continue;
        try {
            const { key, iv } = evpBytesToKey(Buffer.from(pw, 'utf8'), salt);
            const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
            const dec = Buffer.concat([decipher.update(ct), decipher.final()]);
            if (dec.length) return dec;
        }
        catch { }
    }
    return null;
}

/** 社会主义核心价值观编码（duo-hexadecimal 12 词组 → UTF-8） */
function tryCoreValues(text) {
    const clean = text.replace(/\s+/g, '');
    if (clean.length < 16 || clean.length % 2 !== 0) return null;
    const digits = [];
    for (let i = 0; i < clean.length; i += 2) {
        const idx = CORE_VALUES_MAP.get(clean.slice(i, i + 2));
        if (idx === undefined) return null;
        digits.push(idx);
    }
    let hex = '';
    for (let i = 0; i < digits.length; i++) {
        const d = digits[i];
        if (d < 10) {
            hex += d.toString(16);
        }
        else if (d === 10) {
            i++;
            if (i >= digits.length) return null;
            hex += ((digits[i] + 10) & 0x0f).toString(16);
        }
        else {
            i++;
            if (i >= digits.length) return null;
            hex += ((digits[i] + 6) & 0x0f).toString(16);
        }
    }
    if (hex.length < 4 || hex.length % 2 !== 0) return null;
    return Buffer.from(hex, 'hex');
}

/** 兽音译者（~呜嗷啊 4 字符动态四进制 → UTF-16BE） */
function tryBeastCipher(text) {
    const s = [...text.trim()];
    // 标准格式：3 字符头 + 正文 + 1 字符尾，共 4n + 4 个字符（例如 ~呜嗷...啊，字典顺序为 [s[3_header_tail], s[1], s[2], s[0]]）
    if (s.length < 12 || s.length % 4 !== 0) return null;
    const tailChar = s[s.length - 1];
    const dict = [tailChar, s[1], s[2], s[0]];
    if (new Set(dict).size !== 4) return null;
    // 仅当包含典型兽音符号（~呜嗷啊喵汪嘎）时触发，避免误匹配普通 4 倍长文本
    if (!/[~呜嗷啊喵汪嘎嚎]/u.test(text)) return null;
    const body = s.slice(3, -1);
    if (body.length % 4 !== 0) return null;
    const codeUnits = [];
    for (let i = 0; i < body.length; i += 4) {
        let val = 0;
        for (let j = 0; j < 4; j++) {
            const pos = dict.indexOf(body[i + j]);
            if (pos < 0) return null;
            const digit = (pos - ((i + j) % 4) + 4) % 4;
            val = (val << 2) | digit;
        }
        // 每 2 个字节需要 8 个兽音字符（即 4 个四进制对拼成 16-bit UTF-16）
        codeUnits.push(val);
    }
    if (codeUnits.length % 2 !== 0) return null;
    let out = '';
    for (let i = 0; i < codeUnits.length; i += 2) {
        out += String.fromCharCode((codeUnits[i] << 8) | codeUnits[i + 1]);
    }
    return out ? Buffer.from(out, 'utf8') : null;
}

/** 零宽字符隐写提取（Unicode Zero-Width Steganography：\u200b \u200c \u200d \ufeff \u200e \u200f） */
function tryZeroWidthStego(text) {
    const zwChars = [...text].filter(c => '\u200b\u200c\u200d\ufeff\u200e\u200f'.includes(c));
    if (zwChars.length < 16) return [];
    const results = [];
    const uniq = [...new Set(zwChars)];

    // 模式 A：双字符直接 8-bit / 7-bit 二进制流
    if (uniq.length === 2) {
        for (const [zeroCh, oneCh] of [[uniq[0], uniq[1]], [uniq[1], uniq[0]]]) {
            const bits = zwChars.map(c => (c === zeroCh ? '0' : '1')).join('');
            for (const width of [8, 7]) {
                if (bits.length >= width * 4) {
                    const bytes = [];
                    for (let i = 0; i + width <= bits.length; i += width)
                        bytes.push(parseInt(bits.slice(i, i + width), 2));
                    results.push({ step: `ZeroWidth-Binary(${width}b)`, buf: Buffer.from(bytes) });
                }
            }
        }
    }
    // 模式 B：三字符（分隔符 + 0/1，如 unicode-steganography 标准：\u200d / \ufeff 作字符分隔，\u200b=1, \u200c=0）
    else if (uniq.length === 3) {
        for (const sep of uniq) {
            const [a, b] = uniq.filter(x => x !== sep);
            const groups = zwChars.join('').split(sep).filter(Boolean);
            if (groups.length >= 4) {
                for (const [z, o] of [[a, b], [b, a]]) {
                    const chars = groups.map(g => parseInt([...g].map(x => (x === z ? '0' : '1')).join(''), 2));
                    if (chars.every(cp => cp >= 9 && cp <= 0x10ffff)) {
                        const decoded = String.fromCodePoint(...chars);
                        results.push({ step: 'ZeroWidth-Stego', buf: Buffer.from(decoded, 'utf8') });
                    }
                }
            }
        }
    }
    return results;
}

/** Brainfuck & Ook! 安全沙箱解释器（上限 400,000 步） */
function tryBrainfuckOrOok(text) {
    let ops = '';
    const trimmed = text.trim();
    if (/Ook[.?!]/i.test(trimmed)) {
        const tokens = trimmed.match(/Ook[.?!]/gi);
        if (!tokens || tokens.length < 10 || tokens.length % 2 !== 0) return null;
        const ookMap = {
            '.?': '>', '?.': '<', '..': '+', '!!': '-',
            '!.': '.', '.!': ',', '!?': '[', '?!': ']',
        };
        for (let i = 0; i < tokens.length; i += 2) {
            const k = tokens[i][3] + tokens[i + 1][3];
            if (ookMap[k]) ops += ookMap[k];
        }
    }
    else {
        if (!/^[+\-<>.,[\]\s]+$/.test(trimmed)) return null;
        ops = trimmed.replace(/\s+/g, '');
        if (ops.length < 12 || !ops.includes('.')) return null;
    }

    // Match brackets
    const jump = new Int32Array(ops.length);
    const stack = [];
    for (let i = 0; i < ops.length; i++) {
        if (ops[i] === '[') stack.push(i);
        else if (ops[i] === ']') {
            if (!stack.length) return null;
            const open = stack.pop();
            jump[open] = i;
            jump[i] = open;
        }
    }
    if (stack.length) return null;

    const tape = new Uint8Array(32768);
    let ptr = 0;
    let pc = 0;
    let steps = 0;
    const out = [];
    while (pc < ops.length && steps < 400_000 && out.length < 8192) {
        steps++;
        switch (ops[pc]) {
            case '>': ptr = (ptr + 1) & 32767; break;
            case '<': ptr = (ptr - 1) & 32767; break;
            case '+': tape[ptr] = (tape[ptr] + 1) & 0xff; break;
            case '-': tape[ptr] = (tape[ptr] - 1) & 0xff; break;
            case '.': out.push(tape[ptr]); break;
            case ',': tape[ptr] = 0; break;
            case '[': if (tape[ptr] === 0) pc = jump[pc]; break;
            case ']': if (tape[ptr] !== 0) pc = jump[pc]; break;
        }
        pc++;
    }
    if (!out.length || steps >= 400_000) return null;
    return { step: /Ook/i.test(trimmed) ? 'Ook!-VM' : 'Brainfuck-VM', buf: Buffer.from(out) };
}

/** Affine 仿射密码破解（E(x) = (ax + b) mod 26, gcd(a,26)=1, a != 1） */
const AFFINE_INV = [
    [3, 9], [5, 21], [7, 15], [9, 3], [11, 19], [15, 7],
    [17, 23], [19, 11], [21, 5], [23, 17], [25, 25], // a=1 is Caesar
];
function findBestAffine(text, cribs) {
    if (text.length < 8 || text.length > 4096) return null;
    let best = null;
    for (const [a, aInv] of AFFINE_INV) {
        if (a === 25) continue; // a=25, b=25 is Atbash (already covered)
        for (let b = 0; b < 26; b++) {
            let dec = '';
            for (let i = 0; i < text.length; i++) {
                const c = text.charCodeAt(i);
                if (c >= 65 && c <= 90) dec += String.fromCharCode((((aInv * ((c - 65 - b + 26) % 26)) % 26) + 65));
                else if (c >= 97 && c <= 122) dec += String.fromCharCode((((aInv * ((c - 97 - b + 26) % 26)) % 26) + 97));
                else dec += text[i];
            }
            const buf = Buffer.from(dec, 'utf8');
            const sc = scoreBuffer(buf, cribs);
            if (!best || sc > best.sc)
                best = { a, b, buf, sc };
        }
    }
    return best && best.sc >= 750 ? { step: `Affine(a=${best.a},b=${best.b})`, buf: best.buf } : null;
}

function tryBinaryBits(text) {
    const clean = text.trim().replace(/[\s,]+/g, '');
    if (clean.length < 24 || clean.length % 8 !== 0 || !/^[01]+$/.test(clean))
        return null;
    const bytes = [];
    for (let i = 0; i < clean.length; i += 8)
        bytes.push(parseInt(clean.slice(i, i + 8), 2));
    return Buffer.from(bytes);
}

function tryNumericAscii(text) {
    const parts = text.trim().split(/[\s,;]+/).filter(Boolean);
    if (parts.length < 5 || parts.length > 10000) return [];
    const results = [];
    if (parts.every(p => /^\d{2,3}$/.test(p))) {
        const dec = parts.map(p => parseInt(p, 10));
        if (dec.every(n => n >= 9 && n <= 126))
            results.push({ step: 'Decimal ASCII', buf: Buffer.from(dec) });
        if (parts.every(p => /^[0-7]{2,3}$/.test(p))) {
            const oct = parts.map(p => parseInt(p, 8));
            if (oct.every(n => n >= 9 && n <= 126))
                results.push({ step: 'Octal ASCII', buf: Buffer.from(oct) });
        }
    }
    return results;
}

function tryUrlDecode(text) {
    const matches = text.match(/%[0-9a-fA-F]{2}/g);
    if (!matches || matches.length < 2) return null;
    try {
        const dec = decodeURIComponent(text.replace(/\+/g, '%20'));
        return dec !== text ? Buffer.from(dec, 'utf8') : null;
    }
    catch {
        const raw = text.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
        return raw !== text ? Buffer.from(raw, 'latin1') : null;
    }
}

function tryHtmlEntities(text) {
    if (!/&(?:#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/i.test(text)) return null;
    const dec = text
        .replace(/&#x([0-9a-fA-F]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
        .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&amp;/gi, '&');
    return dec !== text ? Buffer.from(dec, 'utf8') : null;
}

function tryEscapes(text) {
    if (!/(?:\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2})/.test(text)) return null;
    const dec = text
        .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    return dec !== text ? Buffer.from(dec, 'utf8') : null;
}

function tryDecompress(buf) {
    if (buf.length < 4) return null;
    try {
        if (buf[0] === 0x1f && buf[1] === 0x8b) {
            return { step: 'Gunzip', buf: zlib.gunzipSync(buf, { maxOutputLength: MAX_ZLIB_BYTES }) };
        }
        if (buf[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda, 0x20, 0x7d, 0xbb, 0xf9].includes(buf[1])) {
            return { step: 'Zlib Inflate', buf: zlib.inflateSync(buf, { maxOutputLength: MAX_ZLIB_BYTES }) };
        }
    }
    catch { }
    return null;
}

function caesarShift(text, shift) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c >= 65 && c <= 90) out += String.fromCharCode(((c - 65 + shift) % 26) + 65);
        else if (c >= 97 && c <= 122) out += String.fromCharCode(((c - 97 + shift) % 26) + 97);
        else out += text[i];
    }
    return out;
}

function rot47(text) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c >= 33 && c <= 126) out += String.fromCharCode(33 + ((c - 33 + 47) % 94));
        else out += text[i];
    }
    return out;
}

function atbash(text) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c >= 65 && c <= 90) out += String.fromCharCode(90 - (c - 65));
        else if (c >= 97 && c <= 122) out += String.fromCharCode(122 - (c - 97));
        else out += text[i];
    }
    return out;
}

function tryMorse(text) {
    const clean = text.trim();
    if (clean.length < 8 || !/^[.\-\s/|]+$/.test(clean) || !clean.includes('.') || !clean.includes('-'))
        return null;
    const words = clean.split(/\s*(?:\/|\||\s{2,})\s*/);
    const outWords = [];
    for (const w of words) {
        const letters = w.trim().split(/\s+/).filter(Boolean);
        let word = '';
        for (const l of letters) {
            const ch = MORSE_MAP[l];
            if (!ch) return null;
            word += ch;
        }
        if (word) outWords.push(word);
    }
    return outWords.length ? Buffer.from(outWords.join(' ').toLowerCase(), 'utf8') : null;
}

function tryBaconian(text) {
    const lettersOnly = text.replace(/[^aAbB01]/g, '');
    if (lettersOnly.length < 20 || lettersOnly.length % 5 !== 0) return null;
    const unique = new Set([...lettersOnly.toUpperCase()]);
    if (!(unique.size === 2 && ((unique.has('A') && unique.has('B')) || (unique.has('0') && unique.has('1')))))
        return null;
    const norm = lettersOnly.toUpperCase().replace(/A/g, '0').replace(/B/g, '1');
    const out26 = [];
    for (let i = 0; i < norm.length; i += 5) {
        const v = parseInt(norm.slice(i, i + 5), 2);
        if (v > 25) return null;
        out26.push(String.fromCharCode(97 + v));
    }
    return Buffer.from(out26.join(''), 'utf8');
}

function railFenceDecrypt(text, rails) {
    const n = text.length;
    if (rails < 2 || rails >= n || n > 4096) return null;
    const pattern = new Array(n);
    let r = 0;
    let dir = 1;
    for (let i = 0; i < n; i++) {
        pattern[i] = r;
        if (r === 0) dir = 1;
        else if (r === rails - 1) dir = -1;
        r += dir;
    }
    const counts = new Array(rails).fill(0);
    for (const p of pattern) counts[p]++;
    const rows = [];
    let pos = 0;
    for (let row = 0; row < rails; row++) {
        rows.push(text.slice(pos, pos + counts[row]));
        pos += counts[row];
    }
    const idx = new Array(rails).fill(0);
    let out = '';
    for (let i = 0; i < n; i++) {
        const row = pattern[i];
        out += rows[row][idx[row]++];
    }
    return out;
}

function parseXorKey(xorKey) {
    const raw = String(xorKey || '').trim();
    if (!raw) return null;
    if (/^utf8:/i.test(raw)) return Buffer.from(raw.slice(5), 'utf8');
    const hex = raw.replace(/^0x/i, '').replace(/\s+/g, '');
    if (hex.length >= 2 && hex.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(hex))
        return Buffer.from(hex, 'hex');
    return Buffer.from(raw, 'utf8');
}

function xorWithKey(buf, keyBuf) {
    const out = Buffer.allocUnsafe(buf.length);
    for (let i = 0; i < buf.length; i++)
        out[i] = buf[i] ^ keyBuf[i % keyBuf.length];
    return out;
}

function findSingleByteXorCandidates(buf, cribs) {
    if (buf.length < 5 || buf.length > 131072) return [];
    const hits = [];
    const cribLower = cribs.map(c => c.toLowerCase());

    for (let k = 1; k <= 255; k++) {
        let printable = 0;
        const sampleLen = Math.min(buf.length, 4096);
        const chars = new Array(sampleLen);
        for (let i = 0; i < sampleLen; i++) {
            const b = buf[i] ^ k;
            if ((b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09) printable++;
            chars[i] = String.fromCharCode(b);
        }
        const previewLower = chars.join('').toLowerCase();
        const hasCrib = cribLower.some(c => previewLower.includes(c));
        const ratio = printable / sampleLen;
        if (hasCrib || ratio >= 0.94) {
            hits.push({
                step: `XOR(0x${k.toString(16).padStart(2, '0')})`,
                buf: xorWithKey(buf, Buffer.from([k])),
                priority: hasCrib ? 2 : ratio,
            });
        }
    }
    return hits.sort((a, b) => b.priority - a.priority).slice(0, 3);
}

function popcount8(x) {
    x = x - ((x >> 1) & 0x55);
    x = (x & 0x33) + ((x >> 2) & 0x33);
    return (x + (x >> 4)) & 0x0f;
}

/**
 * 1.9.0：无密钥多字节循环异或（Repeating-Key XOR，keyLen = 2..24）自动破译：
 * 利用归一化汉明距离挑选候选周期 + 逐列可打印/英文/Base64 字符频率打分还原密钥，
 * 即使内层还是 Base64/Hex 或普通英文段落（尚未直接裸露 `flag{`）也能一步剥开交给后续层继续解码。
 */
function findKeylessRepeatingXorCandidates(buf) {
    if (buf.length < 24 || buf.length > 32768) return [];
    // Skip if already mostly printable ASCII (e.g. Base64/Hex text) — repeating XOR is for binary/high-bit ciphertexts
    let highOrCtrl = 0;
    const probeLen = Math.min(buf.length, 512);
    for (let i = 0; i < probeLen; i++) {
        const b = buf[i];
        if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) highOrCtrl++;
        else if (b > 0x7e) highOrCtrl++;
    }
    if (highOrCtrl < probeLen * 0.08) return [];

    const maxK = Math.min(24, Math.floor(buf.length / 4));
    if (maxK < 2) return [];
    const distScores = [];
    for (let k = 2; k <= maxK; k++) {
        const blocks = Math.min(8, Math.floor(buf.length / k) - 1);
        if (blocks < 2) continue;
        let bits = 0;
        for (let b = 0; b < blocks; b++) {
            const off1 = b * k;
            const off2 = (b + 1) * k;
            for (let i = 0; i < k; i++) bits += popcount8(buf[off1 + i] ^ buf[off2 + i]);
        }
        distScores.push({ k, norm: bits / (blocks * k) });
    }
    distScores.sort((a, b) => a.norm - b.norm);

    const out = [];
    const seenHex = new Set();
    for (const { k } of distScores.slice(0, 4)) {
        const key = Buffer.allocUnsafe(k);
        let possible = true;
        for (let col = 0; col < k; col++) {
            let bestByte = 0;
            let bestScore = -1e9;
            for (let kb = 0; kb <= 255; kb++) {
                let sc = 0;
                let count = 0;
                for (let idx = col; idx < buf.length && count < 256; idx += k, count++) {
                    const p = buf[idx] ^ kb;
                    if (p === 0x20) sc += 3.2;
                    else if ((p >= 0x61 && p <= 0x7a) || (p >= 0x41 && p <= 0x5a)) sc += 2.6;
                    else if (p >= 0x30 && p <= 0x39) sc += 1.9;
                    else if (p === 0x2b || p === 0x2f || p === 0x3d || p === 0x5f || p === 0x7b || p === 0x7d || p === 0x0a) sc += 1.4;
                    else if (p >= 0x21 && p <= 0x7e) sc += 0.6;
                    else if (p === 0x0d || p === 0x09) sc += 0.2;
                    else sc -= 8.0;
                }
                if (sc > bestScore) {
                    bestScore = sc;
                    bestByte = kb;
                }
            }
            if (bestScore <= 0) { possible = false; break; }
            key[col] = bestByte;
        }
        if (!possible || key.every(b => b === key[0])) continue;
        const hex = key.toString('hex');
        if (seenHex.has(hex)) continue;
        const decoded = xorWithKey(buf, key);
        let printable = 0;
        const n = Math.min(decoded.length, 1024);
        for (let i = 0; i < n; i++) {
            const c = decoded[i];
            if ((c >= 0x20 && c <= 0x7e) || c === 0x09 || c === 0x0a || c === 0x0d) printable++;
        }
        if (printable / n >= 0.94) {
            seenHex.add(hex);
            const keyAscii = key.every(b => b >= 0x20 && b <= 0x7e) ? `"${key.toString('utf8')}"` : `0x${hex}`;
            out.push({ step: `Repeating-XOR(${keyAscii})`, buf: decoded });
            if (out.length >= 2) break;
        }
    }
    return out;
}

function findRepeatingXorFromCribs(buf, cribs) {
    if (buf.length < 8 || buf.length > 65536) return [];
    const out = [];
    const seen = new Set();
    for (const c of cribs) {
        if (c.length < 5 || !c.endsWith('{')) continue;
        for (const tplStr of [c.toLowerCase(), c.toUpperCase()]) {
            const tpl = Buffer.from(tplStr, 'ascii');
            for (const period of [2, 3, 4]) {
                if (tpl.length <= period) continue;
                const inv = tpl[0] ^ tpl[period];
                for (let i = 0; i <= buf.length - (tpl.length + 4); i++) {
                    if ((buf[i] ^ buf[i + period]) !== inv) continue;
                    const key = Buffer.alloc(period);
                    for (let j = 0; j < period; j++) key[(i + j) % period] = buf[i + j] ^ tpl[j];
                    let ok = true;
                    for (let j = period; j < tpl.length; j++) {
                        if ((buf[i + j] ^ key[(i + j) % period]) !== tpl[j]) { ok = false; break; }
                    }
                    if (!ok) continue;
                    if (key.every(b => b === key[0])) continue;
                    const hex = key.toString('hex');
                    if (seen.has(hex)) continue;
                    const decoded = xorWithKey(buf, key);
                    let printable = 0;
                    const checkLen = Math.min(decoded.length, 1024);
                    for (let p = 0; p < checkLen; p++) {
                        const db = decoded[p];
                        if ((db >= 0x20 && db <= 0x7e) || db === 0x09 || db === 0x0a || db === 0x0d) printable++;
                    }
                    if (printable / checkLen < 0.94) continue;
                    const txt = decoded.toString('latin1');
                    if (extractFlags(txt, cribs).length) {
                        seen.add(hex);
                        out.push({ step: `Repeating-XOR(0x${hex})`, buf: decoded });
                        if (out.length >= 3) return out;
                    }
                }
            }
        }
    }
    return out;
}

// ───────────────────────── Candidate Scoring & Beam Search ─────────────────────────

function scoreBuffer(buf, cribs) {
    if (!buf || !buf.length) return -1000;
    if (buf.length >= 4 && ((buf[0] === 0x1f && buf[1] === 0x8b) || (buf[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(buf[1]))))
        return 420;
    const text = safeUtf8(buf);
    const lower = text.toLowerCase();
    const flags = extractFlags(text, cribs);
    if (flags.length) {
        const hasCanonicalCrib = cribs.some(c => c && lower.includes(c.toLowerCase()));
        return (hasCanonicalCrib ? 1600 : 1200) + flags[0].length;
    }

    for (const c of cribs) {
        if (lower.includes(c.toLowerCase())) return 750;
    }

    // Check valid UTF-8 CJK + ASCII readability (e.g. decoded Chinese plaintext from 佛曰 / 核心价值观 / 兽音)
    let cjk = 0;
    for (const ch of text.slice(0, 1024)) {
        const cp = ch.codePointAt(0) ?? 0;
        if (cp >= 0x4e00 && cp <= 0x9fff) cjk++;
    }
    if (cjk >= 4 && !text.includes('\ufffd'))
        return 145 + Math.min(60, cjk * 3);

    let printable = 0;
    let alphaNum = 0;
    let ctrl = 0;
    const len = Math.min(buf.length, 4096);
    for (let i = 0; i < len; i++) {
        const b = buf[i];
        if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) {
            printable++;
            if ((b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a))
                alphaNum++;
        }
        else {
            ctrl++;
        }
    }
    const printRatio = printable / len;
    if (printRatio < 0.75) return -200 - ctrl;

    let bonus = printRatio * 100 + (alphaNum / len) * 35;
    const trimmed = text.trim();
    if (/^[0-9a-fA-F]{16,}$/.test(trimmed) && trimmed.length % 2 === 0) bonus += 95;
    else if (/^[A-Za-z0-9+/]{12,}={0,2}$/.test(trimmed) && trimmed.length % 4 === 0) bonus += 90;
    else if (/^[A-Z2-7]{16,}={0,6}$/.test(trimmed)) bonus += 85;
    else if (/^[.\-\s/]{15,}$/.test(trimmed) && trimmed.includes('.') && trimmed.includes('-')) bonus += 85;
    if (/\b(?:the|and|flag|key|secret|password|admin|http|select|function|return)\b/i.test(trimmed)) bonus += 80;
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) bonus += 60;
    if (trimmed.length >= 100 && /^[A-Za-z\s]+$/.test(trimmed) && tryLetterFrequencyRank(trimmed)) bonus += 180;
    return bonus;
}

const STD_B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function tryCustomAlphabetDecode(text, alphabetRaw) {
    const alpha = String(alphabetRaw || '').trim();
    if (!alpha) return null;
    let table = alpha;
    let pad = '=';
    if (alpha.length === 65) {
        table = alpha.slice(0, 64);
        pad = alpha[64];
    }
    const clean = text.replace(/\s+/g, '');
    if (clean.length < 4) return null;

    if (table.length === 64 && new Set(table).size === 64) {
        let stripped = clean;
        while (stripped.length > 0 && stripped[stripped.length - 1] === pad) stripped = stripped.slice(0, -1);
        if (!stripped.length) return null;
        let mapped = '';
        for (const ch of stripped) {
            const idx = table.indexOf(ch);
            if (idx < 0) return null;
            mapped += STD_B64_ALPHABET[idx];
        }
        mapped += '='.repeat((4 - (mapped.length % 4)) % 4);
        const out = Buffer.from(mapped, 'base64');
        return out.length ? { step: 'Custom-Base64', buf: out } : null;
    }
    if (table.length === 32 && new Set(table).size === 32) {
        let stripped = clean;
        while (stripped.length > 0 && stripped[stripped.length - 1] === pad) stripped = stripped.slice(0, -1);
        let bits = 0, val = 0;
        const bytes = [];
        for (const ch of stripped) {
            const idx = table.indexOf(ch);
            if (idx < 0) return null;
            val = (val << 5) | idx;
            bits += 5;
            if (bits >= 8) { bits -= 8; bytes.push((val >>> bits) & 0xff); }
        }
        return bytes.length ? { step: 'Custom-Base32', buf: Buffer.from(bytes) } : null;
    }
    if (table.length === 58 && new Set(table).size === 58) {
        let num = 0n;
        for (const ch of clean) {
            const idx = table.indexOf(ch);
            if (idx < 0) return null;
            num = num * 58n + BigInt(idx);
        }
        let hex = num.toString(16);
        if (hex.length % 2) hex = '0' + hex;
        let zeros = 0;
        for (const ch of clean) { if (ch === table[0]) zeros++; else break; }
        const body = num === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
        return { step: 'Custom-Base58', buf: Buffer.concat([Buffer.alloc(zeros), body]) };
    }
    if (table.length === 62 && new Set(table).size === 62) {
        const map62 = new Map([...table].map((c, i) => [c, BigInt(i)]));
        let num = 0n;
        for (const ch of clean) {
            const v = map62.get(ch);
            if (v === undefined) return null;
            num = num * 62n + v;
        }
        let hex = num === 0n ? '' : num.toString(16);
        if (hex.length % 2) hex = '0' + hex;
        let zeros = 0;
        for (const ch of clean) { if (ch === table[0]) zeros++; else break; }
        const body = num === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
        return { step: 'Custom-Base62', buf: Buffer.concat([Buffer.alloc(zeros), body]) };
    }
    if (table.length === 16 && new Set(table).size === 16 && clean.length % 2 === 0) {
        const bytes = [];
        for (let i = 0; i < clean.length; i += 2) {
            const hi = table.indexOf(clean[i]);
            const lo = table.indexOf(clean[i + 1]);
            if (hi < 0 || lo < 0) return null;
            bytes.push((hi << 4) | lo);
        }
        return bytes.length ? { step: 'Custom-Hex16', buf: Buffer.from(bytes) } : null;
    }
    return null;
}

/**
 * 自动识别文本中同时给出的「64字符自定义Base64码表 + 密文」（常见于 Reverse/Misc 题面或反编译摘录）。
 */
function tryInlineCustomBase64Pair(text) {
    const tokens = text.match(/[!-~]{8,4096}/g);
    if (!tokens || tokens.length < 2) return null;
    const tables = [];
    for (const tok of tokens) {
        const cleaned = tok.replace(/^["'`]+|["'`,;]+$/g, '');
        if ((cleaned.length === 64 || cleaned.length === 65) && new Set(cleaned.slice(0, 64)).size === 64 && cleaned.slice(0, 64) !== STD_B64_ALPHABET) {
            tables.push(cleaned);
        }
    }
    if (!tables.length) return null;
    for (const tbl of tables) {
        for (const tok of tokens) {
            const ct = tok.replace(/^["'`]+|["'`,;]+$/g, '');
            if (ct === tbl || ct.length < 8) continue;
            const res = tryCustomAlphabetDecode(ct, tbl);
            if (res && res.buf.length >= 4) {
                return { step: `Auto-Custom-Base64(${tbl.slice(0, 10)}…)`, buf: res.buf };
            }
        }
    }
    return null;
}

/**
 * 1.7.0：错位/头部混入 1~3 个噪声字符的 Base64 自动对齐恢复（如 [ACTF2020]frequency 需丢弃前 3 字符才从乱码恢复 100% 可读文本）。
 */
function tryUnalignedBase64(trimmed, stdDecoded) {
    const clean = trimmed.replace(/\s+/g, '');
    if (clean.length < 24 || clean.length > 262_144) return [];
    if (stdDecoded && stdDecoded.length >= 8) {
        let pr = 0;
        for (let i = 0; i < Math.min(stdDecoded.length, 512); i++) {
            const b = stdDecoded[i];
            if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) pr++;
        }
        if (pr / Math.min(stdDecoded.length, 512) >= 0.75) return [];
    }
    const out = [];
    for (const drop of [1, 2, 3]) {
        const sliced = clean.slice(drop);
        if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(sliced)) continue;
        const sub = sliced.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
        if (sub.length < 16) continue;
        const padded = sub + '='.repeat((4 - (sub.length % 4)) % 4);
        const dec = Buffer.from(padded, 'base64');
        if (dec.length < 12) continue;
        const isZlib = (dec[0] === 0x1f && dec[1] === 0x8b) || (dec[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(dec[1]));
        let pr = 0;
        const chk = Math.min(dec.length, 1024);
        for (let i = 0; i < chk; i++) {
            const b = dec[i];
            if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) pr++;
        }
        if (isZlib || pr / chk >= 0.9) {
            out.push({ step: `Base64(drop+${drop})`, buf: dec });
        }
    }
    return out;
}

/**
 * 1.7.0：纯字母长文本「字频降序排列 = Flag」破译器（如 [ACTF2020]frequency：统计字频降序得到 actfplokmijnuhbygvrdxeszwq → flag{plokmijnuhbygvrdxeszwq}）。
 */
function tryLetterFrequencyRank(text) {
    if (text.length < 100 || text.length > 524_288) return null;
    const nonSpace = text.replace(/\s+/g, '');
    if (nonSpace.length < 100) return null;
    const counts = new Map();
    let alpha = 0;
    for (let i = 0; i < nonSpace.length; i++) {
        const c = nonSpace.charCodeAt(i);
        if (c >= 65 && c <= 90) { alpha++; const ch = String.fromCharCode(c + 32); counts.set(ch, (counts.get(ch) || 0) + 1); }
        else if (c >= 97 && c <= 122) { alpha++; const ch = nonSpace[i]; counts.set(ch, (counts.get(ch) || 0) + 1); }
    }
    if (alpha / nonSpace.length < 0.9 || counts.size < 10) return null;
    const sorted = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
    const rankStr = sorted.map(e => e[0]).join('');
    const mPref = /^(actf|flag|sctf|pctf|bctf|hctf|qctf|wctf|mrctf|utflag|dasctf|ctf)(.{6,})$/.exec(rankStr);
    if (mPref) {
        const summary = `Frequency-Rank: ${rankStr} → flag{${mPref[2]}} (${mPref[1]}{${mPref[2]}})`;
        return { step: 'Frequency-Rank', buf: Buffer.from(summary, 'utf8') };
    }
    // Also support direct frequency-rank without prefix when all counts are strictly distinct (classic frequency staircase cipher)
    const distinctFreqs = new Set(sorted.map(e => e[1])).size;
    if (sorted.length >= 12 && distinctFreqs === sorted.length) {
        return { step: 'Frequency-Rank', buf: Buffer.from(`Frequency-Rank: flag{${rankStr}} (${rankStr})`, 'utf8') };
    }
    return null;
}

const Z85_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#';
const Z85_MAP = new Map([...Z85_ALPHABET].map((c, i) => [c, i]));
const BASE62_ALPHABETS = [
    ['Base62', '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'],
    ['Base62(lower-first)', '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'],
];
const ITA2_LTRS = ['', 'E', '\n', 'A', ' ', 'S', 'I', 'U', '\r', 'D', 'R', 'J', 'N', 'F', 'C', 'K', 'T', 'Z', 'L', 'W', 'H', 'Y', 'P', 'Q', 'O', 'B', 'G', '', 'M', 'X', 'V', ''];
const ITA2_FIGS = ['', '3', '\n', '-', ' ', "'", '8', '7', '\r', '$', '4', '\x07', ',', '!', ':', '(', '5', '"', ')', '2', '#', '6', '0', '1', '9', '?', '&', '', '.', '/', ';', ''];

/**
 * 2.6.0：Unicode Tags (U+E0001..U+E007F) 与 Emoji 变体选择符隐写 (Emoji Smuggling: U+FE00..U+FE0F + U+E0100..U+E01EF) 自动解码。
 */
function tryUnicodeTagAndVariationStego(text) {
    if (!text || text.length < 4) return [];
    const tagBytes = [];
    const vsAll = [];
    const vs16Only = [];
    let hasSuppVs = false;
    for (const ch of text) {
        const cp = ch.codePointAt(0);
        if (cp >= 0xe0001 && cp <= 0xe007f) {
            if (cp >= 0xe0009 && cp <= 0xe007e) tagBytes.push(cp - 0xe0000);
        }
        else if (cp >= 0xfe00 && cp <= 0xfe0f) {
            const v = cp - 0xfe00;
            vsAll.push(v);
            vs16Only.push(v);
        }
        else if (cp >= 0xe0100 && cp <= 0xe01ef) {
            hasSuppVs = true;
            vsAll.push(cp - 0xe0100 + 16);
        }
    }
    const out = [];
    if (tagBytes.length >= 4) {
        out.push({ step: 'Unicode-Tags', buf: Buffer.from(tagBytes) });
    }
    if (vsAll.length >= 4 && hasSuppVs) {
        out.push({ step: 'Emoji-Variation-256B', buf: Buffer.from(vsAll) });
    }
    if (!hasSuppVs && vs16Only.length >= 8) {
        const uniq = [...new Set(vs16Only)];
        if (uniq.length === 2) {
            for (const [z, o] of [[uniq[0], uniq[1]], [uniq[1], uniq[0]]]) {
                const bits = vs16Only.map(v => (v === z ? '0' : '1')).join('');
                for (const w of [8, 7]) {
                    if (bits.length >= w * 4) {
                        const bytes = [];
                        for (let i = 0; i + w <= bits.length; i += w) bytes.push(parseInt(bits.slice(i, i + w), 2));
                        out.push({ step: `Variation-Selector-Binary(${w}b)`, buf: Buffer.from(bytes) });
                    }
                }
            }
        }
        if (vs16Only.length % 2 === 0) {
            const nibBytes = [];
            for (let i = 0; i + 1 < vs16Only.length; i += 2) {
                nibBytes.push(((vs16Only[i] & 0x0f) << 4) | (vs16Only[i + 1] & 0x0f));
            }
            out.push({ step: 'Variation-Selector-Nibbles', buf: Buffer.from(nibBytes) });
        }
    }
    return out;
}

/**
 * 2.6.0：ZeroMQ RFC 32 Z85 编码解码器（85 可打印字符集，每 5 字符映射 4 字节大端无符号整数，兼容尾部 2~4 字符块）。
 */
function tryZ85(trimmed) {
    const clean = trimmed.replace(/\s+/g, '');
    if (clean.length < 5 || clean.length > 131072) return null;
    const rem = clean.length % 5;
    if (rem === 1) return null;
    // Avoid colliding with pure alphanumeric Base64/Base62 unless exact 5-char blocks AND either Z85 punctuation appears or Base64 isn't padded
    const hasZ85Punct = /[.\-:+=^!/*?&<>()[\]{}@%$#]/.test(clean);
    if (!hasZ85Punct && rem !== 0) return null;
    for (let i = 0; i < clean.length; i++) {
        if (!Z85_MAP.has(clean[i])) return null;
    }
    const padded = rem === 0 ? clean : clean + '#'.repeat(5 - rem);
    const out = [];
    for (let i = 0; i < padded.length; i += 5) {
        let val = 0;
        for (let j = 0; j < 5; j++) {
            val = val * 85 + Z85_MAP.get(padded[i + j]);
        }
        if (val > 0xffffffff) return null;
        const take = (i + 5 === padded.length && rem !== 0) ? (rem - 1) : 4;
        const b0 = Math.floor(val / 16777216) & 0xff;
        const b1 = (val >>> 16) & 0xff;
        const b2 = (val >>> 8) & 0xff;
        const b3 = val & 0xff;
        const chunk = [b0, b1, b2, b3];
        for (let k = 0; k < take; k++) out.push(chunk[k]);
    }
    if (out.length < 4) return null;
    const buf = Buffer.from(out);
    const isZlib = (buf[0] === 0x1f && buf[1] === 0x8b) || (buf[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(buf[1]));
    if (!hasZ85Punct && !isZlib) {
        let pr = 0;
        for (let i = 0; i < buf.length; i++) {
            const b = buf[i];
            if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) pr++;
        }
        if (pr / buf.length < 0.92) return null;
    }
    return buf;
}

/**
 * 2.6.0：Base62 大整数编码解码器（同时支持 0-9A-Za-z 与 0-9a-zA-Z 两种主流码表）。
 */
function tryBase62Candidates(trimmed) {
    const clean = trimmed.replace(/\s+/g, '');
    if (clean.length < 8 || clean.length > 4096 || !/^[0-9A-Za-z]+$/.test(clean) || /^[0-9a-fA-F]+$/.test(clean)) return [];
    const out = [];
    for (const [stepName, alpha] of BASE62_ALPHABETS) {
        const res = tryCustomAlphabetDecode(clean, alpha);
        if (!res || res.buf.length < 4) continue;
        const b = res.buf;
        const isZlib = (b[0] === 0x1f && b[1] === 0x8b) || (b[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(b[1]));
        let pr = 0;
        for (let i = 0; i < b.length; i++) {
            const x = b[i];
            if ((x >= 0x20 && x <= 0x7e) || x === 0x09 || x === 0x0a || x === 0x0d) pr++;
        }
        if (isZlib || pr / b.length >= 0.88) {
            out.push({ step: stepName, buf: b });
        }
    }
    return out;
}

/**
 * 2.6.0：5-bit Baudot / ITA2 电传打字机纸带编码解码器（支持 LTRS=31 / FIGS=27 状态切换与正反孔序自动判别）。
 */
function tryBaudotIta2(trimmed, cribs = []) {
    if (trimmed.length < 15 || trimmed.length > 16384) return null;
    let codes = null;
    const binTokens = trimmed.split(/[\s,|/]+/).filter(Boolean);
    if (binTokens.length >= 5 && binTokens.every(t => t.length === 5 && /^[01.oO*●○]+$/.test(t))) {
        codes = binTokens.map(t => parseInt([...t].map(c => ('1*oO●'.includes(c) ? '1' : '0')).join(''), 2));
    }
    else if (/^[01]+$/.test(trimmed) && trimmed.length >= 25 && trimmed.length % 5 === 0 && trimmed.length % 8 !== 0) {
        codes = [];
        for (let i = 0; i < trimmed.length; i += 5) codes.push(parseInt(trimmed.slice(i, i + 5), 2));
    }
    else if (binTokens.length >= 6 && binTokens.every(t => /^\d{1,2}$/.test(t) && Number(t) >= 0 && Number(t) <= 31) && binTokens.some(t => Number(t) >= 16)) {
        codes = binTokens.map(Number);
    }
    if (!codes || codes.length < 5) return null;

    const decodeSeq = seq => {
        let figs = false;
        let s = '';
        for (const v of seq) {
            if (v === 0x1f) { figs = false; continue; }
            if (v === 0x1b) { figs = true; continue; }
            if (v === 0x00) continue;
            const ch = figs ? ITA2_FIGS[v] : ITA2_LTRS[v];
            if (ch) s += ch;
        }
        return s;
    };
    const rev5 = v => (((v & 1) << 4) | ((v & 2) << 2) | (v & 4) | ((v & 8) >> 2) | ((v & 16) >> 4));
    const normBuf = Buffer.from(decodeSeq(codes), 'utf8');
    const revBuf = Buffer.from(decodeSeq(codes.map(rev5)), 'utf8');
    const scNorm = normBuf.length >= 4 ? scoreBuffer(normBuf, cribs) : -1;
    const scRev = revBuf.length >= 4 ? scoreBuffer(revBuf, cribs) : -1;
    if (Math.max(scNorm, scRev) < 80) return null;
    return scNorm >= scRev
        ? { step: 'Baudot-ITA2', buf: normBuf }
        : { step: 'Baudot-ITA2(rev5)', buf: revBuf };
}

function expandNeighbors(buf, { cribs, explicitXorKey, cipherKey = '', alphabet = '', depth }) {
    const out = [];
    const push = (step, nextBuf) => {
        if (nextBuf && nextBuf.length > 0 && nextBuf.length <= MAX_ZLIB_BYTES)
            out.push({ step, buf: nextBuf });
    };

    const decomp = tryDecompress(buf);
    if (decomp) {
        push(decomp.step, decomp.buf);
        return out;
    }

    if (explicitXorKey && depth <= 3)
        push(`XOR(0x${explicitXorKey.toString('hex')})`, xorWithKey(buf, explicitXorKey));

    const text = safeUtf8(buf);
    const trimmed = text.trim();

    if (alphabet && depth <= 2) {
        const cust = tryCustomAlphabetDecode(trimmed, alphabet);
        if (cust) push(cust.step, cust.buf);
    }
    else if (depth === 0) {
        const autoPair = tryInlineCustomBase64Pair(text);
        if (autoPair) push(autoPair.step, autoPair.buf);
    }

    // Chinese CTF esoteric, OpenSSL Salted__, zero-width stego & Brainfuck/Ook VM
    push('OpenSSL-Salted(AES)', tryOpenSslSalted(buf, cipherKey) || tryOpenSslSalted(trimmed, cipherKey));
    push('FoYue(与佛论禅V1/V2)', tryFoYue(trimmed));
    push('FoYouYue(佛又曰)', tryFoYouYue(trimmed, cipherKey));
    push('CoreValues(核心价值观)', tryCoreValues(trimmed));
    push('BeastCipher(兽音)', tryBeastCipher(trimmed));
    for (const zw of tryZeroWidthStego(text)) push(zw.step, zw.buf);
    for (const uv of tryUnicodeTagAndVariationStego(text)) push(uv.step, uv.buf);
    const bf = tryBrainfuckOrOok(trimmed);
    if (bf) push(bf.step, bf.buf);

    const hexDecoded = tryHex(trimmed);
    if (hexDecoded && trimmed.length >= 24 && !/^01+$/.test(trimmed)) {
        push('Hex', hexDecoded);
        return out;
    }
    const b64Decoded = tryBase64(trimmed);
    const unalignedB64 = tryUnalignedBase64(trimmed, b64Decoded);
    const b32Decoded = tryBase32(trimmed);
    push('Hex', hexDecoded);
    push('Base64', b64Decoded);
    for (const ub of unalignedB64) push(ub.step, ub.buf);
    push('Base32', b32Decoded);
    const freqRank = tryLetterFrequencyRank(trimmed);
    if (freqRank) push(freqRank.step, freqRank.buf);
    push('Base58', tryBase58(trimmed));
    for (const b62 of tryBase62Candidates(trimmed)) push(b62.step, b62.buf);
    push('Base85', tryBase85(trimmed));
    push('Z85', tryZ85(trimmed));
    push('Base91', tryBase91(trimmed));
    push('UUencode', tryUuencode(text));
    push('XXencode', tryXxencode(text));
    push('Quoted-Printable', tryQuotedPrintable(text));
    push('Punycode', tryPunycode(text));
    push('Binary(8-bit)', tryBinaryBits(trimmed));
    const ita2 = tryBaudotIta2(trimmed, cribs);
    if (ita2) push(ita2.step, ita2.buf);
    for (const numHit of tryNumericAscii(trimmed)) push(numHit.step, numHit.buf);
    push('URL-Decode', tryUrlDecode(text));
    push('HTML-Entities', tryHtmlEntities(text));
    push('Unescape(\\x/\\u)', tryEscapes(text));
    push('Morse', tryMorse(trimmed));
    push('Baconian', tryBaconian(trimmed));

    const isCleanWrapper = Boolean(hexDecoded && trimmed.length >= 24)
        || Boolean(b64Decoded && /[+/=]/.test(trimmed) && trimmed.length >= 24)
        || Boolean(unalignedB64.length > 0 && trimmed.length >= 32);
    const isPaddedBase = Boolean((b64Decoded && /[+/=]/.test(trimmed) && trimmed.length >= 24) || (unalignedB64.length > 0 && trimmed.length >= 32) || (b32Decoded && /=/.test(trimmed) && trimmed.length >= 24));

    if (!isPaddedBase && trimmed.length >= 5 && trimmed.length <= 16384 && /^[\x09\x0a\x0d\x20-\x7e]+$/.test(text)) {
        push('ROT13', Buffer.from(caesarShift(text, 13), 'utf8'));
        push('ROT47', Buffer.from(rot47(text), 'utf8'));
        push('Atbash', Buffer.from(atbash(text), 'utf8'));
        const rev = [...text].reverse().join('');
        if (rev !== text) push('Reverse', Buffer.from(rev, 'utf8'));

        let bestCaesar = null;
        for (let s = 1; s <= 25; s++) {
            if (s === 13) continue;
            const cand = caesarShift(text, s);
            if (cand === text) continue;
            const b = Buffer.from(cand, 'utf8');
            const sc = scoreBuffer(b, cribs);
            if (!bestCaesar || sc > bestCaesar.sc)
                bestCaesar = { s, b, sc };
        }
        if (bestCaesar && bestCaesar.sc >= 160)
            push(`Caesar(+${bestCaesar.s})`, bestCaesar.b);

        if (depth <= 1) {
            const aff = findBestAffine(trimmed, cribs);
            if (aff) push(aff.step, aff.buf);
        }

        if (trimmed.includes('{') && trimmed.includes('}') && trimmed.length <= 512) {
            for (let rails = 2; rails <= 6; rails++) {
                const rf = railFenceDecrypt(trimmed, rails);
                if (rf && rf !== trimmed) push(`RailFence(${rails})`, Buffer.from(rf, 'utf8'));
            }
        }
    }

    if (depth <= 1 && buf.length >= 5 && buf.length <= 65536 && !isCleanWrapper) {
        const swapped = Buffer.allocUnsafe(buf.length);
        for (let i = 0; i < buf.length; i++) swapped[i] = ((buf[i] & 0x0f) << 4) | (buf[i] >>> 4);
        if (scoreBuffer(swapped, cribs) >= 200)
            push('Nibble-Swap', swapped);
    }

    if (depth <= 2 && !isCleanWrapper) {
        for (const xh of findSingleByteXorCandidates(buf, cribs))
            push(xh.step, xh.buf);
        for (const rx of findRepeatingXorFromCribs(buf, cribs))
            push(rx.step, rx.buf);
        if (depth <= 1) {
            for (const kx of findKeylessRepeatingXorCandidates(buf))
                push(kx.step, kx.buf);
        }
    }

    return out;
}

function compressOnionSteps(steps) {
    if (!steps.length) return [];
    const out = [];
    let i = 0;
    while (i < steps.length) {
        if (i + 3 < steps.length && steps[i] === steps[i + 2] && steps[i + 1] === steps[i + 3] && steps[i] !== steps[i + 1]) {
            const a = steps[i], b = steps[i + 1];
            let pairs = 0;
            while (i + 1 < steps.length && steps[i] === a && steps[i + 1] === b) {
                pairs++;
                i += 2;
            }
            out.push(`(${a}→${b})×${pairs}`);
            continue;
        }
        const cur = steps[i];
        let run = 1;
        while (i + run < steps.length && steps[i + run] === cur) run++;
        if (run >= 3) out.push(`${cur}×${run}`);
        else out.push(...Array(run).fill(cur));
        i += run;
    }
    return out;
}

/**
 * 2.6.57：深度套娃洋葱编码剥离器（最多 64 层，解决 BUUCTF「被压缩的 base64 ×10 + 核心价值观」与 20~50 重 Base64/Hex/Zlib/Gzip 题型）。
 * 仅对具备严格校验特征的无歧义封装层（Gzip / Zlib 头部与 Adler32 校验、严格对齐且解出合法容器或高可读文本的 Base64 / Hex / Base32）做线性剥离。
 */
export function peelMatryoshkaOnion(startBuf, { maxLayers = 64, cribs = DEFAULT_CRIBS } = {}) {
    let cur = startBuf;
    const steps = [];
    const seen = new Set([sha256Hex(cur)]);
    const hasZlibOrGzipMagic = b => b && b.length >= 4 && ((b[0] === 0x1f && b[1] === 0x8b) || (b[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(b[1])));

    for (let layer = 0; layer < maxLayers; layer++) {
        let next = null;
        if (hasZlibOrGzipMagic(cur)) {
            const dec = tryDecompress(cur);
            if (dec?.buf?.length) {
                next = { step: dec.step, buf: dec.buf };
            }
        }
        if (!next && cur.length >= 12 && cur.length <= MAX_ZLIB_BYTES) {
            const text = safeUtf8(cur);
            const trimmed = text.trim();
            if (trimmed.length >= 24 && /^[0-9a-fA-F\s]+$/.test(trimmed)) {
                const hBuf = tryHex(trimmed);
                if (hBuf && (hasZlibOrGzipMagic(hBuf) || scoreBuffer(hBuf, cribs) >= 75)) {
                    next = { step: 'Hex', buf: hBuf };
                }
            }
            if (!next && trimmed.length >= 12 && /^[A-Za-z0-9+/\s]+={0,2}$/.test(trimmed)) {
                const b64 = tryBase64(trimmed);
                if (b64 && (hasZlibOrGzipMagic(b64) || scoreBuffer(b64, cribs) >= 75)) {
                    next = { step: 'Base64', buf: b64 };
                }
            }
            if (!next && trimmed.length >= 16 && /^[A-Z2-7\s]+={0,6}$/.test(trimmed)) {
                const b32 = tryBase32(trimmed);
                if (b32 && (hasZlibOrGzipMagic(b32) || scoreBuffer(b32, cribs) >= 75)) {
                    next = { step: 'Base32', buf: b32 };
                }
            }
        }
        if (!next || !next.buf?.length || next.buf.length > MAX_ZLIB_BYTES) break;
        const h = sha256Hex(next.buf);
        if (seen.has(h)) break;
        seen.add(h);
        steps.push(next.step);
        cur = next.buf;
    }

    if (steps.length < 4) return null;
    return {
        buf: cur,
        rawSteps: steps,
        layerCount: steps.length,
        recipe: compressOnionSteps(steps),
    };
}

/**
 * 执行多层自动解码（Beam Search）并返回最佳配方链、候选结果、提取出的 Flag 与令牌分类。
 */
export function cyberDecode(rawInput, { maxDepth = 6, beamWidth = 10, xorKey = '', cipherKey = '', alphabet = '', jwtClaims = null, cribs = [] } = {}) {
    const t0 = performance.now();
    const startBuf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(String(rawInput ?? ''), 'utf8');
    const startText = safeUtf8(startBuf);
    const allCribs = [...new Set([...DEFAULT_CRIBS, ...cribs.map(s => String(s || '').trim()).filter(Boolean)])];
    const explicitXorKey = parseXorKey(xorKey);
    const depthCap = Math.min(8, Math.max(1, Number(maxDepth) || 6));

    let parsedClaims = null;
    if (jwtClaims && typeof jwtClaims === 'object') parsedClaims = jwtClaims;
    else if (typeof jwtClaims === 'string' && jwtClaims.trim()) {
        try { parsedClaims = JSON.parse(jwtClaims); } catch { }
    }

    const classification = classifyArtifact(startText, { secretKey: cipherKey, forgeClaims: parsedClaims });
    const visited = new Set([sha256Hex(startBuf)]);
    const candidates = [];

    const initialFlags = new Set(extractFlags(startText, allCribs));
    if (classification.jwt) {
        for (const f of extractFlags(JSON.stringify(classification.jwt.payload), allCribs))
            initialFlags.add(f);
    }
    if (classification.flaskSession) {
        for (const f of extractFlags(JSON.stringify(classification.flaskSession.payload), allCribs))
            initialFlags.add(f);
    }
    if (classification.phpSerialized) {
        for (const f of extractFlags(classification.phpSerialized.stringsSample.join('\n'), allCribs))
            initialFlags.add(f);
    }

    let frontier = [{ buf: startBuf, recipe: [], score: scoreBuffer(startBuf, allCribs) }];
    const onion = peelMatryoshkaOnion(startBuf, { maxLayers: 64, cribs: allCribs });
    if (onion) {
        const onionDigest = sha256Hex(onion.buf);
        visited.add(onionDigest);
        const onionScore = scoreBuffer(onion.buf, allCribs);
        const onionNode = { buf: onion.buf, recipe: onion.recipe, score: Math.max(80, onionScore) };
        if (onionScore >= 40)
            candidates.push({ buf: onion.buf, recipe: onion.recipe, score: onionScore });
        frontier.unshift(onionNode);
    }

    for (let depth = 0; depth < depthCap && frontier.length > 0; depth++) {
        const nextPool = [];
        for (const node of frontier) {
            const neighbors = expandNeighbors(node.buf, { cribs: allCribs, explicitXorKey, cipherKey, alphabet, depth });
            for (const nb of neighbors) {
                if (visited.size >= 360) break;
                const digest = sha256Hex(nb.buf);
                if (visited.has(digest)) continue;
                visited.add(digest);
                const rawScore = scoreBuffer(nb.buf, allCribs);
                // 1.9.0：外层编码（Base64/Hex/Base32/Base85）剥开后若内层是二进制密文（如 Gzip、XOR("LordCasser")、Repeating-XOR），
                // 允许其以基础分进入下一层 Beam Search，避免在 depth=0 因不可打印字节被提前剪枝丢弃！
                const isBinaryContainerStep = depth <= 1 && /^(?:Base64|Base32|Base58|Base62(?:\(lower-first\))?|Base85|Z85|Hex|Quoted-Printable|XXencode|UUencode|Emoji-Variation-256B|Unicode-Tags)$/.test(nb.step);
                if (rawScore < 40 && !isBinaryContainerStep) continue;
                const formatBonus = rawScore >= 40 && /^(?:Punycode|Quoted-Printable|XXencode|UUencode|Z85|Emoji-Variation-256B|Unicode-Tags|Baudot-ITA2(?:\(rev5\))?)$/.test(nb.step) ? 90 : 0;
                const score = (rawScore < 40 ? 42 : rawScore) + formatBonus;
                const entry = {
                    buf: nb.buf,
                    recipe: [...node.recipe, nb.step],
                    score,
                };
                if (rawScore >= 40)
                    candidates.push(entry);
                nextPool.push(entry);
            }
        }
        nextPool.sort((a, b) => (b.score - a.score) || (a.recipe.length - b.recipe.length));
        frontier = nextPool.slice(0, beamWidth);
        if (depth <= 2) {
            for (const sItem of nextPool) {
                const last = sItem.recipe.at(-1) || '';
                if (((depth === 0 && /^(?:Base64|Hex|Base32|Base85)$/.test(last)) || (explicitXorKey && last.startsWith('XOR('))) && !frontier.includes(sItem))
                    frontier.push(sItem);
            }
        }
        if (frontier[0]?.score >= 1200)
            break;
    }

    candidates.sort((a, b) => (b.score - a.score) || (a.recipe.length - b.recipe.length));

    const top = candidates.slice(0, 5).map(c => {
        const text = safeUtf8(c.buf);
        return {
            recipe: c.recipe,
            recipeText: c.recipe.join(' → '),
            score: Math.round(c.score * 10) / 10,
            byteLength: c.buf.length,
            plaintext: text.slice(0, 4000),
            flags: extractFlags(text, allCribs),
        };
    });

    const allFlags = new Set([...initialFlags]);
    for (const item of top) {
        for (const f of item.flags) allFlags.add(f);
    }

    return {
        elapsedMs: Math.max(1, Math.round(performance.now() - t0)),
        inputBytes: startBuf.length,
        exploredStates: visited.size,
        classification,
        best: top[0] ?? null,
        alternatives: top.slice(1),
        flags: [...allFlags],
    };
}
