// PDF 文字提取（零依赖）。只读“文字层”：
// - 对象靠扫描 “N G obj” 建索引（交叉引用表坏了也能读），支持对象流（ObjStm）
// - 过滤器：Flate（含 PNG 预测）/ LZW / ASCIIHex / ASCII85 / RunLength
// - 标准加密：空用户口令的 RC4 / AES-128 / AES-256（很多“禁止复制”的 PDF 属于这种）
// - 字体：ToUnicode → 预定义 CJK CMap（GBK/Big5/SJIS/UCS2…）→ WinAnsi/MacRoman + Differences
// - 版面：按文字矩阵和字宽推断空格、换行；处理 Form XObject、ActualText
// 扫描件（整页是图片）没有文字层，这里只能如实说明。
import zlib from 'node:zlib';
import crypto from 'node:crypto';
class Name {
    v;
    constructor(v) { this.v = v; }
}
class Ref {
    num;
    constructor(num) { this.num = num; }
}
class Op {
    v;
    constructor(v) { this.v = v; }
}
class Stream {
    dict;
    raw;
    num;
    gen;
    constructor(dict, raw, num, gen) {
        this.dict = dict;
        this.raw = raw;
        this.num = num;
        this.gen = gen;
    }
}
const isDict = (v) => v instanceof Map;
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const nameOf = (v) => (v instanceof Name ? v.v : '');
const ID = [1, 0, 0, 1, 0, 0];
const MAX_OUT = 256 * 1024 * 1024;
function mul(m, n) {
    return [
        m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
        m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
        m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
    ];
}
// ───────────────────────── 词法 ─────────────────────────
const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32])
    WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%')
    DELIM[c.charCodeAt(0)] = 1;
const HEX = new Int8Array(256).fill(-1);
for (let i = 0; i < 16; i++) {
    HEX['0123456789abcdef'.charCodeAt(i)] = i;
    HEX['0123456789ABCDEF'.charCodeAt(i)] = i;
}
const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/;
/** 读 PDF 值：数字、名字、字符串（Buffer）、数组、字典（Map）、引用（refs=true 时）、操作符（Op） */
class Lexer {
    b;
    pos;
    refs;
    constructor(b, pos = 0, refs = false) {
        this.b = b;
        this.pos = pos;
        this.refs = refs;
    }
    ws() {
        const b = this.b;
        while (this.pos < b.length) {
            const c = b[this.pos];
            if (WS[c])
                this.pos++;
            else if (c === 0x25)
                while (this.pos < b.length && b[this.pos] !== 10 && b[this.pos] !== 13)
                    this.pos++;
            else
                break;
        }
    }
    atEnd(p) {
        return p >= this.b.length || WS[this.b[p]] === 1 || DELIM[this.b[p]] === 1;
    }
    /** 读一个值；读到结尾返回 undefined */
    read(depth = 0) {
        this.ws();
        const b = this.b;
        if (this.pos >= b.length)
            return undefined;
        if (depth > 100) {
            this.pos = b.length;
            return undefined;
        }
        const c = b[this.pos];
        if (c === 0x2f)
            return this.name();
        if (c === 0x28)
            return this.literal();
        if (c === 0x3c) {
            if (b[this.pos + 1] === 0x3c) {
                this.pos += 2;
                return this.dict(depth);
            }
            return this.hex();
        }
        if (c === 0x5b) {
            this.pos++;
            const arr = [];
            for (;;) {
                this.ws();
                if (this.pos >= b.length)
                    return arr;
                if (b[this.pos] === 0x5d) {
                    this.pos++;
                    return arr;
                }
                const v = this.read(depth + 1);
                if (v === undefined)
                    return arr;
                if (!(v instanceof Op))
                    arr.push(v);
            }
        }
        if (DELIM[c]) {
            this.pos++;
            return new Op(String.fromCharCode(c));
        }
        const start = this.pos;
        while (!this.atEnd(this.pos))
            this.pos++;
        const tok = b.toString('latin1', start, this.pos);
        if (NUM_RE.test(tok)) {
            const n = parseFloat(tok);
            if (this.refs && /^\d+$/.test(tok)) {
                // “N G R” 是间接引用
                const save = this.pos;
                this.ws();
                const s2 = this.pos;
                while (this.pos < b.length && b[this.pos] >= 0x30 && b[this.pos] <= 0x39)
                    this.pos++;
                if (this.pos > s2 && this.atEnd(this.pos)) {
                    this.ws();
                    if (b[this.pos] === 0x52 && this.atEnd(this.pos + 1)) {
                        this.pos++;
                        return new Ref(n);
                    }
                }
                this.pos = save;
            }
            return n;
        }
        if (tok === 'true')
            return true;
        if (tok === 'false')
            return false;
        if (tok === 'null')
            return null;
        return new Op(tok);
    }
    name() {
        const b = this.b;
        let p = this.pos + 1;
        const out = [];
        while (!this.atEnd(p)) {
            if (b[p] === 0x23 && HEX[b[p + 1]] >= 0 && HEX[b[p + 2]] >= 0) {
                out.push(HEX[b[p + 1]] * 16 + HEX[b[p + 2]]);
                p += 3;
            }
            else
                out.push(b[p++]);
        }
        this.pos = p;
        return new Name(Buffer.from(out).toString('latin1'));
    }
    literal() {
        const b = this.b;
        let p = this.pos + 1;
        let depth = 1;
        const out = [];
        while (p < b.length) {
            const c = b[p++];
            if (c === 0x5c) {
                const d = b[p++];
                if (d === 0x6e)
                    out.push(10);
                else if (d === 0x72)
                    out.push(13);
                else if (d === 0x74)
                    out.push(9);
                else if (d === 0x62)
                    out.push(8);
                else if (d === 0x66)
                    out.push(12);
                else if (d === 0x0d) {
                    if (b[p] === 0x0a)
                        p++;
                }
                else if (d === 0x0a) { /* 续行 */ }
                else if (d >= 0x30 && d <= 0x37) {
                    let v = d - 0x30;
                    for (let k = 0; k < 2 && b[p] >= 0x30 && b[p] <= 0x37; k++)
                        v = v * 8 + b[p++] - 0x30;
                    out.push(v & 255);
                }
                else if (d !== undefined)
                    out.push(d);
            }
            else if (c === 0x28) {
                depth++;
                out.push(c);
            }
            else if (c === 0x29) {
                if (--depth === 0)
                    break;
                out.push(c);
            }
            else
                out.push(c);
        }
        this.pos = p;
        return Buffer.from(out);
    }
    hex() {
        const b = this.b;
        let p = this.pos + 1;
        const digits = [];
        while (p < b.length && b[p] !== 0x3e) {
            const v = HEX[b[p++]];
            if (v >= 0)
                digits.push(v);
        }
        this.pos = p + 1;
        if (digits.length % 2)
            digits.push(0);
        const out = Buffer.alloc(digits.length / 2);
        for (let i = 0; i < out.length; i++)
            out[i] = digits[2 * i] * 16 + digits[2 * i + 1];
        return out;
    }
    dict(depth) {
        const d = new Map();
        const b = this.b;
        const close = () => {
            this.ws();
            if (b[this.pos] === 0x3e && b[this.pos + 1] === 0x3e) {
                this.pos += 2;
                return true;
            }
            return this.pos >= b.length;
        };
        for (;;) {
            if (close())
                return d;
            const k = this.read(depth + 1);
            if (k === undefined)
                return d;
            if (!(k instanceof Name))
                continue;
            if (close())
                return d;
            const v = this.read(depth + 1);
            if (v === undefined)
                return d;
            if (!(v instanceof Op))
                d.set(k.v, v);
        }
    }
}
// ───────────────────────── 过滤器 ─────────────────────────
function inflate(data) {
    const opts = { maxOutputLength: MAX_OUT };
    try {
        return zlib.inflateSync(data, opts);
    }
    catch { }
    // 截断或尾部损坏的流：尽量拿到已解出的部分
    try {
        return zlib.inflateSync(data, { ...opts, finishFlush: zlib.constants.Z_SYNC_FLUSH });
    }
    catch { }
    try {
        return zlib.inflateRawSync(data, { ...opts, finishFlush: zlib.constants.Z_SYNC_FLUSH });
    }
    catch { }
    return null;
}
function unpredict(data, p) {
    const pred = num(p?.get('Predictor'), 1);
    if (pred < 10)
        return data;
    const colors = num(p?.get('Colors'), 1), bpc = num(p?.get('BitsPerComponent'), 8), cols = num(p?.get('Columns'), 1);
    const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
    const rowLen = Math.ceil((colors * bpc * cols) / 8);
    if (rowLen <= 0)
        return data;
    const rows = Math.floor(data.length / (rowLen + 1));
    const out = Buffer.alloc(rows * rowLen);
    for (let r = 0; r < rows; r++) {
        const ft = data[r * (rowLen + 1)];
        const src = r * (rowLen + 1) + 1;
        const dst = r * rowLen;
        for (let i = 0; i < rowLen; i++) {
            const x = data[src + i];
            const a = i >= bpp ? out[dst + i - bpp] : 0;
            const up = r ? out[dst - rowLen + i] : 0;
            const c = r && i >= bpp ? out[dst - rowLen + i - bpp] : 0;
            let v = x;
            if (ft === 1)
                v = x + a;
            else if (ft === 2)
                v = x + up;
            else if (ft === 3)
                v = x + ((a + up) >> 1);
            else if (ft === 4) {
                const pa = Math.abs(up - c), pb = Math.abs(a - c), pc = Math.abs(a + up - 2 * c);
                v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c);
            }
            out[dst + i] = v & 255;
        }
    }
    return out;
}
function asciiHex(d) {
    const digits = [];
    for (const c of d) {
        if (c === 0x3e)
            break;
        if (HEX[c] >= 0)
            digits.push(HEX[c]);
    }
    if (digits.length % 2)
        digits.push(0);
    const out = Buffer.alloc(digits.length / 2);
    for (let i = 0; i < out.length; i++)
        out[i] = digits[2 * i] * 16 + digits[2 * i + 1];
    return out;
}
function ascii85(d) {
    const out = [];
    let tuple = 0, n = 0;
    let i = d[0] === 0x3c && d[1] === 0x7e ? 2 : 0;
    for (; i < d.length; i++) {
        const c = d[i];
        if (c === 0x7e)
            break;
        if (c === 0x7a && n === 0) {
            out.push(0, 0, 0, 0);
            continue;
        }
        if (c < 0x21 || c > 0x75)
            continue;
        tuple = tuple * 85 + (c - 0x21);
        if (++n === 5) {
            out.push((tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255);
            tuple = 0;
            n = 0;
        }
    }
    if (n > 1) {
        for (let k = n; k < 5; k++)
            tuple = tuple * 85 + 84;
        out.push(...[(tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255].slice(0, n - 1));
    }
    return Buffer.from(out);
}
function lzw(data, early) {
    const parts = [];
    let table = [];
    const reset = () => {
        table = [];
        for (let i = 0; i < 256; i++)
            table.push(Uint8Array.of(i));
        table.push(new Uint8Array(0), new Uint8Array(0));
    };
    reset();
    let bits = 9, buf = 0, nbits = 0;
    let prev = null;
    for (let i = 0; i < data.length; i++) {
        buf = ((buf << 8) | data[i]) >>> 0;
        nbits += 8;
        while (nbits >= bits) {
            const code = (buf >>> (nbits - bits)) & ((1 << bits) - 1);
            nbits -= bits;
            buf &= (1 << nbits) - 1;
            if (code === 256) {
                reset();
                bits = 9;
                prev = null;
                continue;
            }
            if (code === 257)
                return Buffer.concat(parts);
            let entry;
            if (code < table.length)
                entry = table[code];
            else if (prev) {
                entry = new Uint8Array(prev.length + 1);
                entry.set(prev);
                entry[prev.length] = prev[0];
            }
            else
                continue;
            parts.push(entry);
            if (prev && table.length < 4096) {
                const ne = new Uint8Array(prev.length + 1);
                ne.set(prev);
                ne[prev.length] = entry[0];
                table.push(ne);
            }
            prev = entry;
            const next = table.length + early;
            bits = next >= 2048 ? 12 : next >= 1024 ? 11 : next >= 512 ? 10 : 9;
        }
    }
    return Buffer.concat(parts);
}
function runLength(d) {
    const out = [];
    let i = 0;
    while (i < d.length) {
        const n = d[i++];
        if (n === 128)
            break;
        if (n < 128)
            for (let k = 0; k <= n && i < d.length; k++)
                out.push(d[i++]);
        else {
            const v = d[i++];
            for (let k = 0; k < 257 - n; k++)
                out.push(v);
        }
    }
    return Buffer.from(out);
}
function applyFilter(name, data, p) {
    switch (name) {
        case 'FlateDecode':
        case 'Fl': {
            const r = inflate(data);
            return r && unpredict(r, p);
        }
        case 'LZWDecode':
        case 'LZW': return unpredict(lzw(data, num(p?.get('EarlyChange'), 1)), p);
        case 'ASCIIHexDecode':
        case 'AHx': return asciiHex(data);
        case 'ASCII85Decode':
        case 'A85': return ascii85(data);
        case 'RunLengthDecode':
        case 'RL': return runLength(data);
        case 'Crypt': return data;
        default: return null; // DCT / JPX / CCITT / JBIG2：图片，不含文字
    }
}
// ───────────────────────── 加密（标准安全处理器，空用户口令） ─────────────────────────
const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (b) => crypto.createHash('md5').update(b).digest();
export function rc4(key, data) {
    const s = new Uint8Array(256);
    for (let i = 0; i < 256; i++)
        s[i] = i;
    for (let i = 0, j = 0; i < 256; i++) {
        j = (j + s[i] + key[i % key.length]) & 255;
        const t = s[i];
        s[i] = s[j];
        s[j] = t;
    }
    const out = Buffer.alloc(data.length);
    for (let k = 0, i = 0, j = 0; k < data.length; k++) {
        i = (i + 1) & 255;
        j = (j + s[i]) & 255;
        const t = s[i];
        s[i] = s[j];
        s[j] = t;
        out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
    }
    return out;
}
function aesDecrypt(alg, key, data) {
    if (data.length < 16)
        return Buffer.alloc(0);
    const iv = data.subarray(0, 16);
    const body = data.subarray(16, 16 + Math.floor((data.length - 16) / 16) * 16);
    try {
        const d = crypto.createDecipheriv(alg, key, iv);
        return Buffer.concat([d.update(body), d.final()]);
    }
    catch {
        try {
            const d = crypto.createDecipheriv(alg, key, iv);
            d.setAutoPadding(false);
            return Buffer.concat([d.update(body), d.final()]);
        }
        catch {
            return Buffer.alloc(0);
        }
    }
}
/** PDF 2.0（R6）口令散列，算法 2.B */
function hash2B(pw, salt, udata) {
    let k = crypto.createHash('sha256').update(Buffer.concat([pw, salt, udata])).digest();
    let e = Buffer.alloc(0);
    for (let i = 0; i < 64 || e[e.length - 1] > i - 32; i++) {
        const k1 = Buffer.concat(Array(64).fill(Buffer.concat([pw, k, udata])));
        const c = crypto.createCipheriv('aes-128-cbc', k.subarray(0, 16), k.subarray(16, 32));
        c.setAutoPadding(false);
        e = Buffer.concat([c.update(k1), c.final()]);
        let sum = 0;
        for (let j = 0; j < 16; j++)
            sum += e[j];
        k = crypto.createHash(['sha256', 'sha384', 'sha512'][sum % 3]).update(e).digest();
    }
    return k.subarray(0, 32);
}
const NEED_PASSWORD = 'This PDF is password-protected; it cannot be read without the password.';
function makeDecryptor(enc, id0, resolve) {
    const filter = nameOf(resolve(enc.get('Filter')));
    if (filter !== 'Standard')
        throw new Error(`This PDF uses an unsupported security handler (${filter || 'unknown'}).`);
    const v = num(resolve(enc.get('V')));
    const r = num(resolve(enc.get('R')), 2);
    const bytes = (x) => { const b = resolve(x); return Buffer.isBuffer(b) ? b : Buffer.alloc(0); };
    const o = bytes(enc.get('O')), u = bytes(enc.get('U'));
    let method = 'rc4';
    if (v >= 4) {
        const stmf = nameOf(resolve(enc.get('StmF'))) || 'Identity';
        const cf = resolve(enc.get('CF'));
        const f = stmf === 'Identity' ? undefined : resolve(isDict(cf) ? cf.get(stmf) : undefined);
        const cfm = isDict(f) ? nameOf(resolve(f.get('CFM'))) : '';
        method = stmf === 'Identity' || cfm === 'None' ? 'none' : cfm === 'AESV2' ? 'aes' : cfm === 'AESV3' ? 'aes256' : 'rc4';
    }
    if (r >= 5) {
        const empty = Buffer.alloc(0);
        const hash = (salt) => (r === 5 ? crypto.createHash('sha256').update(salt).digest() : hash2B(empty, salt, empty));
        if (u.length < 48 || !hash(u.subarray(32, 40)).equals(u.subarray(0, 32)))
            throw new Error(NEED_PASSWORD);
        const d = crypto.createDecipheriv('aes-256-cbc', hash(u.subarray(40, 48)), Buffer.alloc(16));
        d.setAutoPadding(false);
        const key = Buffer.concat([d.update(bytes(enc.get('UE')).subarray(0, 32)), d.final()]);
        return data => (method === 'none' ? data : aesDecrypt('aes-256-cbc', key, data));
    }
    const n = method === 'aes' ? 16 : r === 2 ? 5 : Math.max(5, Math.min(16, Math.floor(num(resolve(enc.get('Length')), 40) / 8)));
    const p = Buffer.alloc(4);
    p.writeInt32LE(num(resolve(enc.get('P'))) | 0);
    const parts = [PAD, o.subarray(0, 32), p, id0];
    if (r >= 4 && resolve(enc.get('EncryptMetadata')) === false)
        parts.push(Buffer.from([255, 255, 255, 255]));
    let h = md5(Buffer.concat(parts));
    if (r >= 3)
        for (let i = 0; i < 50; i++)
            h = md5(h.subarray(0, n));
    const key = h.subarray(0, n);
    // 校验空口令是否正确
    if (r === 2) {
        if (!rc4(key, PAD).equals(u.subarray(0, 32)))
            throw new Error(NEED_PASSWORD);
    }
    else {
        let x = rc4(key, md5(Buffer.concat([PAD, id0])));
        for (let i = 1; i <= 19; i++)
            x = rc4(Buffer.from(key.map(b => b ^ i)), x);
        if (!x.equals(u.subarray(0, 16)))
            throw new Error(NEED_PASSWORD);
    }
    if (method === 'none')
        return data => data;
    return (data, objNum, gen) => {
        const ext = Buffer.alloc(5);
        ext.writeUIntLE(objNum & 0xffffff, 0, 3);
        ext.writeUIntLE(gen & 0xffff, 3, 2);
        const salt = method === 'aes' ? Buffer.from('sAlT') : Buffer.alloc(0);
        const ok = md5(Buffer.concat([key, ext, salt])).subarray(0, Math.min(n + 5, 16));
        return method === 'aes' ? aesDecrypt('aes-128-cbc', ok, data) : rc4(ok, data);
    };
}
// ───────────────────────── 编码与字形名 ─────────────────────────
const ASCII_NAMES = ('space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash ' +
    'zero one two three four five six seven eight nine colon semicolon less equal greater question at ' +
    'A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave ' +
    'a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde').split(' ');
const HIGH_NAMES = ('Euro - quotesinglbase florin quotedblbase ellipsis dagger daggerdbl circumflex perthousand Scaron guilsinglleft OE - Zcaron - ' +
    '- quoteleft quoteright quotedblleft quotedblright bullet endash emdash tilde trademark scaron guilsinglright oe - zcaron Ydieresis ' +
    'space exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron ' +
    'degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown ' +
    'Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis ' +
    'Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls ' +
    'agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis ' +
    'eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis').split(' ');
const CP1252_HIGH = '€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ';
/** WinAnsiEncoding：编码 → 字符 */
const WINANSI = Array.from({ length: 256 }, (_, c) => {
    if (c === 9 || c === 10 || c === 13)
        return c === 9 ? '\t' : '\n';
    if (c < 32 || c === 127)
        return '';
    if (c < 127)
        return String.fromCharCode(c);
    if (c < 160)
        return CP1252_HIGH[c - 128].replace('\0', '');
    return String.fromCharCode(c);
});
const GLYPHS = new Map();
ASCII_NAMES.forEach((n, i) => GLYPHS.set(n, WINANSI[32 + i]));
HIGH_NAMES.forEach((n, i) => { if (n !== '-' && !GLYPHS.has(n))
    GLYPHS.set(n, WINANSI[128 + i]); });
for (const [n, u] of Object.entries({
    fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', minus: '−', nbspace: ' ', nonbreakingspace: ' ', dotlessi: 'ı',
    Lslash: 'Ł', lslash: 'ł', fraction: '⁄', ring: '˚', caron: 'ˇ', breve: '˘', dotaccent: '˙',
    hungarumlaut: '˝', ogonek: '˛', arrowright: '→', arrowleft: '←', arrowup: '↑', arrowdown: '↓',
    lessequal: '≤', greaterequal: '≥', notequal: '≠', infinity: '∞', approxequal: '≈', summation: '∑',
    checkmark: '✓', square: '□', circle: '○', triangle: '△', apple: '',
}))
    GLYPHS.set(n, u);
function glyphUnicode(name) {
    const g = GLYPHS.get(name);
    if (g !== undefined)
        return g;
    let m = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(name);
    if (m)
        return m[1].match(/.{4}/g).map(h => String.fromCharCode(parseInt(h, 16))).join('');
    m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
    if (m) {
        const cp = parseInt(m[1], 16);
        return cp <= 0x10ffff ? String.fromCodePoint(cp) : undefined;
    }
    const dot = name.indexOf('.');
    if (dot > 0)
        return glyphUnicode(name.slice(0, dot));
    if (name.includes('_')) {
        const parts = name.split('_').map(glyphUnicode);
        if (parts.every(p => p !== undefined))
            return parts.join('');
    }
    return undefined;
}
function utf16be(b) {
    if (b.length === 1)
        return String.fromCharCode(b[0]);
    let s = '';
    for (let i = 0; i + 1 < b.length; i += 2)
        s += String.fromCharCode((b[i] << 8) | b[i + 1]);
    return s;
}
/** PDF 文本字符串（ActualText 等）：UTF-16BE / UTF-8 带 BOM，否则按 PDFDocEncoding（≈Latin-1） */
function textString(b) {
    if (b[0] === 0xfe && b[1] === 0xff)
        return utf16be(b.subarray(2));
    if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)
        return b.subarray(3).toString('utf8');
    return b.toString('latin1');
}
/** 没有 ToUnicode 的 Type0 字体：预定义 CMap 对应的文字编码 */
function legacyEncoding(e) {
    if (/^Uni.*-(UCS2|UTF16)-[HV]$/.test(e))
        return 'utf-16be';
    if (/^Uni.*-UTF8-[HV]$/.test(e))
        return 'utf-8';
    if (/^GB/.test(e))
        return 'gb18030';
    if (/B5|^CNS/.test(e))
        return 'big5';
    if (/RKSJ/.test(e))
        return 'shift_jis';
    if (/^EUC-[HV]$/.test(e))
        return 'euc-jp';
    if (/^KSC/.test(e))
        return 'euc-kr';
    return undefined;
}
const codeOf = (b) => { let c = 0; for (const x of b)
    c = c * 256 + x; return c; };
function parseCMap(data) {
    if (!data)
        return null;
    const cm = { ranges: [], map: [0, 1, 2, 3, 4].map(() => new Map()), srcLen: 0 };
    const lens = [0, 0, 0, 0, 0];
    const set = (src, dst) => {
        if (src.length < 1 || src.length > 4)
            return;
        cm.map[src.length].set(codeOf(src), dst);
        lens[src.length]++;
    };
    const dstOf = (d) => (Buffer.isBuffer(d) ? utf16be(d) : d instanceof Name ? glyphUnicode(d.v) : undefined);
    const lx = new Lexer(data);
    let stack = [];
    for (let guard = 0; guard < 5_000_000; guard++) {
        const v = lx.read();
        if (v === undefined)
            break;
        if (!(v instanceof Op)) {
            stack.push(v);
            continue;
        }
        if (v.v === 'endcodespacerange') {
            for (let i = 0; i + 1 < stack.length; i += 2) {
                const [lo, hi] = [stack[i], stack[i + 1]];
                if (Buffer.isBuffer(lo) && Buffer.isBuffer(hi) && lo.length === hi.length && lo.length >= 1 && lo.length <= 4)
                    cm.ranges.push({ lo, hi });
            }
        }
        else if (v.v === 'endbfchar') {
            for (let i = 0; i + 1 < stack.length; i += 2) {
                const dst = dstOf(stack[i + 1]);
                if (Buffer.isBuffer(stack[i]) && dst !== undefined)
                    set(stack[i], dst);
            }
        }
        else if (v.v === 'endbfrange') {
            for (let i = 0; i + 2 < stack.length; i += 3) {
                const [lo, hi, dst] = [stack[i], stack[i + 1], stack[i + 2]];
                if (!Buffer.isBuffer(lo) || !Buffer.isBuffer(hi) || lo.length !== hi.length)
                    continue;
                const a = codeOf(lo), z = Math.min(codeOf(hi), a + 0xffff);
                const src = Buffer.from(lo);
                for (let c = a; c <= z; c++) {
                    let d;
                    if (Array.isArray(dst))
                        d = dstOf(dst[c - a]);
                    else if (Buffer.isBuffer(dst)) {
                        const base = utf16be(dst);
                        d = base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - a));
                    }
                    if (d === undefined)
                        continue;
                    for (let k = src.length - 1, x = c; k >= 0; k--, x = Math.floor(x / 256))
                        src[k] = x & 255;
                    set(src, d);
                }
            }
        }
        stack = [];
    }
    cm.srcLen = lens.indexOf(Math.max(...lens));
    return cm;
}
/** 按 codespace 切出下一个字符码 */
function nextCode(b, i, ranges, dflt) {
    for (const r of ranges) {
        const len = r.lo.length;
        if (i + len > b.length)
            continue;
        let ok = true;
        for (let k = 0; k < len && ok; k++)
            ok = b[i + k] >= r.lo[k] && b[i + k] <= r.hi[k];
        if (ok)
            return [codeOf(b.subarray(i, i + len)), len];
    }
    const len = Math.max(1, Math.min(dflt, b.length - i));
    return [codeOf(b.subarray(i, i + len)), len];
}
const FALLBACK = {
    show(b) {
        let text = '', sp = 0;
        for (const c of b) {
            text += WINANSI[c];
            if (c === 32)
                sp++;
        }
        return { text, w: b.length * 500, n: b.length, sp, lost: 0 };
    },
};
// ───────────────────────── 版面输出 ─────────────────────────
const CJK = /[⺀-鿿가-힯豈-﫿＀-￯]/;
class Out {
    parts = [];
    has = false;
    ex = 0;
    ey = 0;
    size = 0;
    sx = 0;
    sy = 0;
    lastText = '';
    tail = '\n';
    text(t, x, y, ex, ey, size, dx, dy) {
        if (this.has) {
            // 伪粗体：同一段字在几乎同一位置重画一遍（偏移远小于字宽；连续两个窄字母 “ll” 不能误判）
            if (t && t === this.lastText) {
                const dist = Math.hypot(x - this.sx, y - this.sy);
                const prevW = Math.hypot(this.ex - this.sx, this.ey - this.sy);
                if (dist < Math.min(size * 0.1, prevW * 0.5))
                    return;
            }
            const vx = x - this.ex, vy = y - this.ey;
            const along = vx * dx + vy * dy;
            const across = vy * dx - vx * dy;
            const s = Math.max(size, this.size) || 1;
            if (t) {
                if (Math.abs(across) > s * 0.6 || along < -s * 6)
                    this.push('\n');
                else if (along > s * 0.15 && !/\s/.test(this.tail) && !/^\s/.test(t)) {
                    // 中文两端对齐时字间距会被拉开，不当成空格
                    if (!(CJK.test(this.tail) && CJK.test(t[0]) && along < s * 1.2))
                        this.push(' ');
                }
            }
        }
        if (t) {
            this.push(t);
            this.lastText = t;
            this.sx = x;
            this.sy = y;
        }
        this.has = true;
        this.ex = ex;
        this.ey = ey;
        this.size = size;
    }
    move(ex, ey) {
        this.ex = ex;
        this.ey = ey;
    }
    push(s) {
        if (s === '\n' && this.tail === '\n')
            return;
        this.parts.push(s);
        this.tail = s[s.length - 1];
    }
    finish() {
        return this.parts
            .join('')
            .replace(/[ﬀ-ﬆ]/g, c => c.normalize('NFKC'))
            .replace(/\r\n?/g, '\n')
            .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
            .split('\n')
            .map(l => l.replace(/\s+$/, ''))
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }
}
class Run {
    out = new Out();
    ctm = ID;
    stack = [];
    tm = ID;
    tlm = ID;
    font = FALLBACK;
    size = 0;
    tc = 0;
    tw = 0;
    th = 1;
    tl = 0;
    mc = [];
    suppress = 0;
    lost = 0;
    steps = 0;
    forms = new Set();
    save() {
        return { ctm: this.ctm, font: this.font, size: this.size, tc: this.tc, tw: this.tw, th: this.th, tl: this.tl };
    }
    restore(s) {
        Object.assign(this, s);
    }
    td(tx, ty) {
        this.tlm = mul([1, 0, 0, 1, tx, ty], this.tlm);
        this.tm = this.tlm;
    }
    advance(tx) {
        this.tm = mul([1, 0, 0, 1, tx, 0], this.tm);
    }
    /** 当前文字位置、方向、字号（设备空间） */
    where() {
        const m = mul(this.tm, this.ctm);
        const len = Math.hypot(m[0], m[1]) || 1;
        return { x: m[4], y: m[5], dx: m[0] / len, dy: m[1] / len, size: Math.abs(this.size) * (Math.hypot(m[2], m[3]) || 1) };
    }
}
class Doc {
    b;
    s;
    offsets = new Map();
    compressed = new Map();
    stmData = new Map();
    cache = new Map();
    objStmsLoaded = false;
    decrypt;
    fonts = new WeakMap();
    formData = new WeakMap();
    constructor(b) {
        this.b = b;
        this.s = b.toString('latin1');
        const re = /(?<![\d.])(\d+)\s+(\d+)\s+obj\b/g;
        for (let m; (m = re.exec(this.s));)
            this.offsets.set(Number(m[1]), m.index);
    }
    init() {
        const enc = this.resolve(this.trailerValue('Encrypt'));
        if (!isDict(enc))
            return;
        const id = this.resolve(this.trailerValue('ID'));
        const id0 = Array.isArray(id) && Buffer.isBuffer(id[0]) ? id[0] : Buffer.alloc(0);
        this.decrypt = makeDecryptor(enc, id0, v => this.resolve(v));
        // 之前为了读加密字典可能已经解析过对象流（当时还没有密钥），清掉重来
        this.cache.clear();
        this.compressed.clear();
        this.stmData.clear();
        this.objStmsLoaded = false;
    }
    resolve(v) {
        for (let i = 0; v instanceof Ref && i < 32; i++)
            v = this.obj(v.num);
        return v instanceof Ref ? null : v;
    }
    obj(n) {
        if (this.cache.has(n))
            return this.cache.get(n);
        this.cache.set(n, null); // 防循环
        let v = null;
        try {
            const off = this.offsets.get(n);
            if (off !== undefined)
                v = this.parseAt(off);
            else {
                this.loadObjStms();
                const c = this.compressed.get(n);
                const data = c && this.stmData.get(c.stm);
                if (c && data)
                    v = new Lexer(data, c.off, true).read();
            }
        }
        catch {
            v = null;
        }
        this.cache.set(n, v);
        return v;
    }
    parseAt(off) {
        const b = this.b;
        const lx = new Lexer(b, off, true);
        const n = num(lx.read()), gen = num(lx.read());
        lx.read(); // obj
        const v = lx.read();
        if (!isDict(v))
            return v;
        let p = lx.pos;
        while (p < b.length && WS[b[p]])
            p++;
        if (!this.s.startsWith('stream', p))
            return v;
        p += 6;
        if (b[p] === 13)
            p++;
        if (b[p] === 10)
            p++;
        const len = this.resolve(v.get('Length'));
        let end = -1;
        if (typeof len === 'number' && len >= 0 && p + len <= b.length) {
            let q = p + len;
            while (q < b.length && WS[b[q]])
                q++;
            if (this.s.startsWith('endstream', q))
                end = p + len;
        }
        if (end < 0) {
            const e = this.s.indexOf('endstream', p);
            end = e < 0 ? b.length : e;
            if (b[end - 1] === 10)
                end--;
            if (b[end - 1] === 13)
                end--;
        }
        return new Stream(v, b.subarray(p, Math.max(p, end)), n, gen);
    }
    /** 解开所有对象流，登记里面的对象（直接对象优先：增量更新通常追加直接对象） */
    loadObjStms() {
        if (this.objStmsLoaded)
            return;
        this.objStmsLoaded = true;
        const heads = [...this.offsets.entries()].sort((a, b) => a[1] - b[1]);
        const re = /\/Type\s*\/ObjStm\b/g;
        for (let m; (m = re.exec(this.s));) {
            let lo = 0, hi = heads.length - 1, at = -1;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (heads[mid][1] < m.index) {
                    at = mid;
                    lo = mid + 1;
                }
                else
                    hi = mid - 1;
            }
            if (at < 0)
                continue;
            const stmNum = heads[at][0];
            const st = this.obj(stmNum);
            if (!(st instanceof Stream) || nameOf(st.dict.get('Type')) !== 'ObjStm')
                continue;
            const data = this.decode(st);
            if (!data)
                continue;
            this.stmData.set(stmNum, data);
            const count = num(this.resolve(st.dict.get('N')));
            const first = num(this.resolve(st.dict.get('First')));
            const lx = new Lexer(data);
            for (let i = 0; i < count; i++) {
                const on = lx.read(), oo = lx.read();
                if (typeof on !== 'number' || typeof oo !== 'number')
                    break;
                if (!this.offsets.has(on))
                    this.compressed.set(on, { stm: stmNum, off: first + oo });
            }
        }
    }
    /** 找尾部字典里的值（trailer 或 XRef 流字典），取最后一次出现 */
    trailerValue(key) {
        const pat = '/' + key;
        let i = this.s.length;
        while (i > 0 && (i = this.s.lastIndexOf(pat, i - 1)) >= 0) {
            const c = this.b[i + pat.length];
            if (c === undefined || WS[c] || DELIM[c])
                return new Lexer(this.b, i + pat.length, true).read();
        }
        return undefined;
    }
    decode(st) {
        let data = st.raw;
        if (this.decrypt && nameOf(st.dict.get('Type')) !== 'XRef')
            data = this.decrypt(data, st.num, st.gen);
        let filters = this.resolve(st.dict.get('Filter'));
        let parms = this.resolve(st.dict.get('DecodeParms') ?? st.dict.get('DP'));
        if (!Array.isArray(filters))
            filters = filters ? [filters] : [];
        if (!Array.isArray(parms))
            parms = [parms];
        for (let i = 0; i < filters.length; i++) {
            const p = this.resolve(parms[i]);
            const out = applyFilter(nameOf(this.resolve(filters[i])), data, isDict(p) ? p : undefined);
            if (!out)
                return null;
            data = out;
        }
        return data;
    }
    allObjects() {
        this.loadObjStms();
        const direct = [...this.offsets.entries()].sort((a, b) => a[1] - b[1]).map(([n]) => n);
        return [...direct, ...this.compressed.keys()].map(n => this.obj(n));
    }
    pages() {
        const out = [];
        const seen = new Set();
        const walk = (ref, res, depth) => {
            const node = this.resolve(ref);
            if (!isDict(node) || seen.has(node) || depth > 64)
                return;
            seen.add(node);
            const r = node.has('Resources') ? node.get('Resources') : res;
            const kids = this.resolve(node.get('Kids'));
            if (Array.isArray(kids) && nameOf(node.get('Type')) !== 'Page')
                for (const k of kids)
                    walk(k, r, depth + 1);
            else
                out.push({ dict: node, res: r });
        };
        let root = this.resolve(this.trailerValue('Root'));
        if (!isDict(root))
            root = this.allObjects().find(o => isDict(o) && nameOf(o.get('Type')) === 'Catalog');
        if (isDict(root))
            walk(root.get('Pages'), undefined, 0);
        if (!out.length) {
            for (const o of this.allObjects())
                if (isDict(o) && nameOf(o.get('Type')) === 'Page')
                    out.push({ dict: o, res: o.get('Resources') });
        }
        return out;
    }
    pageText(p) {
        const run = new Run();
        const contents = this.resolve(p.dict.get('Contents'));
        const parts = [];
        for (const c of Array.isArray(contents) ? contents : [contents]) {
            const st = this.resolve(c);
            const d = st instanceof Stream ? this.decode(st) : null;
            if (d)
                parts.push(d, Buffer.from('\n'));
        }
        const res = this.resolve(p.res);
        this.runContent(Buffer.concat(parts), isDict(res) ? res : undefined, run, 0);
        return { text: run.out.finish(), lost: run.lost };
    }
    // ── 字体 ──
    fontRes(res, name) {
        const fonts = this.resolve(res?.get('Font'));
        const fd = isDict(fonts) ? this.resolve(fonts.get(name)) : undefined;
        if (!isDict(fd))
            return FALLBACK;
        let f = this.fonts.get(fd);
        if (!f) {
            try {
                f = this.makeFont(fd);
            }
            catch {
                f = FALLBACK;
            }
            this.fonts.set(fd, f);
        }
        return f;
    }
    makeFont(fd) {
        const sub = nameOf(this.resolve(fd.get('Subtype')));
        const tu = this.resolve(fd.get('ToUnicode'));
        const cmap = tu instanceof Stream ? parseCMap(this.decode(tu)) : null;
        return sub === 'Type0' ? this.type0Font(fd, cmap) : this.simpleFont(fd, sub, cmap);
    }
    type0Font(fd, cmap) {
        const enc = this.resolve(fd.get('Encoding'));
        const encName = nameOf(enc);
        let ranges = cmap?.ranges ?? [];
        if (enc instanceof Stream) {
            const e = parseCMap(this.decode(enc));
            if (e?.ranges.length)
                ranges = e.ranges;
        }
        const descs = this.resolve(fd.get('DescendantFonts'));
        const desc = this.resolve(Array.isArray(descs) ? descs[0] : undefined);
        const dw = isDict(desc) ? num(this.resolve(desc.get('DW')), 1000) : 1000;
        const widths = isDict(desc) ? this.cidWidths(this.resolve(desc.get('W'))) : new Map();
        const identity = !encName || encName.startsWith('Identity');
        const legacy = cmap?.map.some(m => m.size) ? undefined : legacyEncoding(encName);
        if (legacy) {
            let dec;
            if (legacy !== 'utf-16be')
                try {
                    dec = new TextDecoder(legacy);
                }
                catch { }
            if (legacy === 'utf-16be' || dec) {
                return {
                    show(b) {
                        const text = dec ? dec.decode(b) : utf16be(b);
                        const n = legacy === 'utf-16be' ? b.length >> 1 : [...text].length;
                        return { text, w: n * dw, n, sp: 0, lost: 0 };
                    },
                };
            }
        }
        const dflt = cmap?.srcLen || 2;
        return {
            show(b) {
                let text = '', w = 0, n = 0, lost = 0;
                for (let i = 0; i < b.length;) {
                    const [code, len] = nextCode(b, i, ranges, dflt);
                    i += len;
                    n++;
                    const u = cmap?.map[len]?.get(code);
                    if (u !== undefined)
                        text += u;
                    else
                        lost++;
                    w += identity ? (widths.get(code) ?? dw) : dw;
                }
                return { text, w, n, sp: 0, lost };
            },
        };
    }
    cidWidths(w) {
        const m = new Map();
        if (!Array.isArray(w))
            return m;
        for (let i = 0; i + 1 < w.length;) {
            const first = num(this.resolve(w[i]));
            const next = this.resolve(w[i + 1]);
            if (Array.isArray(next)) {
                next.forEach((x, k) => m.set(first + k, num(this.resolve(x))));
                i += 2;
            }
            else {
                const last = num(next), width = num(this.resolve(w[i + 2]));
                for (let c = first; c <= last && c - first < 65536; c++)
                    m.set(c, width);
                i += 3;
            }
        }
        return m;
    }
    simpleFont(fd, sub, cmap) {
        const table = WINANSI.slice();
        const enc = this.resolve(fd.get('Encoding'));
        const base = nameOf(isDict(enc) ? this.resolve(enc.get('BaseEncoding')) : enc);
        if (base === 'MacRomanEncoding') {
            try {
                const mac = new TextDecoder('macintosh');
                for (let c = 128; c < 256; c++)
                    table[c] = mac.decode(Uint8Array.of(c));
            }
            catch { }
        }
        else if (base === 'StandardEncoding') {
            table[39] = '’';
            table[96] = '‘';
        }
        if (isDict(enc)) {
            const diff = this.resolve(enc.get('Differences'));
            if (Array.isArray(diff)) {
                let code = 0;
                for (const x of diff) {
                    const v = this.resolve(x);
                    if (typeof v === 'number')
                        code = v;
                    else if (v instanceof Name) {
                        const u = glyphUnicode(v.v);
                        if (u !== undefined && code >= 0 && code < 256)
                            table[code] = u;
                        code++;
                    }
                }
            }
        }
        if (cmap) {
            for (let c = 0; c < 256; c++) {
                const u = cmap.map[1].get(c) ?? cmap.map[2].get(c);
                if (u !== undefined)
                    table[c] = u;
            }
        }
        const first = num(this.resolve(fd.get('FirstChar')));
        const ws = this.resolve(fd.get('Widths'));
        const desc = this.resolve(fd.get('FontDescriptor'));
        const missing = isDict(desc) ? num(this.resolve(desc.get('MissingWidth'))) : 0;
        let scale = 1;
        if (sub === 'Type3') {
            const fm = this.resolve(fd.get('FontMatrix'));
            if (Array.isArray(fm))
                scale = num(this.resolve(fm[0]), 0.001) * 1000;
        }
        const widths = new Float64Array(256).fill(Array.isArray(ws) ? missing : -1);
        if (Array.isArray(ws))
            ws.forEach((x, k) => { if (first + k >= 0 && first + k < 256)
                widths[first + k] = num(this.resolve(x)) * scale; });
        const mono = /Courier/i.test(nameOf(this.resolve(fd.get('BaseFont'))));
        return {
            show(b) {
                let text = '', w = 0, sp = 0;
                for (const c of b) {
                    text += table[c];
                    w += widths[c] >= 0 ? widths[c] : mono ? 600 : c === 32 ? 250 : 500;
                    if (c === 32)
                        sp++;
                }
                return { text, w, n: b.length, sp, lost: 0 };
            },
        };
    }
    // ── 内容流 ──
    show(r, b) {
        const g = r.font.show(b);
        r.lost += g.lost;
        const at = r.where();
        r.advance(((g.w / 1000) * r.size + r.tc * g.n + r.tw * g.sp) * r.th);
        const end = r.where();
        if (r.suppress)
            r.out.move(end.x, end.y);
        else
            r.out.text(g.text, at.x, at.y, end.x, end.y, at.size, at.dx, at.dy);
    }
    runContent(data, res, r, depth) {
        const lx = new Lexer(data);
        const a = [];
        const show = (x) => { if (Buffer.isBuffer(x))
            this.show(r, x); };
        for (;;) {
            if (++r.steps > 5_000_000)
                return;
            const v = lx.read();
            if (v === undefined)
                return;
            if (!(v instanceof Op)) {
                a.push(v);
                continue;
            }
            const n = a.length;
            switch (v.v) {
                case 'q':
                    r.stack.push(r.save());
                    break;
                case 'Q': {
                    const s = r.stack.pop();
                    if (s)
                        r.restore(s);
                    break;
                }
                case 'cm':
                    if (n >= 6)
                        r.ctm = mul(a.slice(n - 6).map(x => num(x)), r.ctm);
                    break;
                case 'BT':
                    r.tm = r.tlm = ID;
                    break;
                case 'Tf':
                    if (n >= 2) {
                        r.font = this.fontRes(res, nameOf(a[n - 2]));
                        r.size = num(a[n - 1]);
                    }
                    break;
                case 'Tc':
                    r.tc = num(a[n - 1]);
                    break;
                case 'Tw':
                    r.tw = num(a[n - 1]);
                    break;
                case 'Tz':
                    r.th = num(a[n - 1], 100) / 100;
                    break;
                case 'TL':
                    r.tl = num(a[n - 1]);
                    break;
                case 'Td':
                    r.td(num(a[n - 2]), num(a[n - 1]));
                    break;
                case 'TD':
                    r.tl = -num(a[n - 1]);
                    r.td(num(a[n - 2]), num(a[n - 1]));
                    break;
                case 'Tm':
                    if (n >= 6)
                        r.tm = r.tlm = a.slice(n - 6).map(x => num(x));
                    break;
                case 'T*':
                    r.td(0, -r.tl);
                    break;
                case "'":
                    r.td(0, -r.tl);
                    show(a[n - 1]);
                    break;
                case '"':
                    r.tw = num(a[n - 3]);
                    r.tc = num(a[n - 2]);
                    r.td(0, -r.tl);
                    show(a[n - 1]);
                    break;
                case 'Tj':
                    show(a[n - 1]);
                    break;
                case 'TJ': {
                    const arr = a[n - 1];
                    if (Array.isArray(arr))
                        for (const x of arr) {
                            if (typeof x === 'number')
                                r.advance((-x / 1000) * r.size * r.th);
                            else
                                show(x);
                        }
                    break;
                }
                case 'Do':
                    this.xobject(nameOf(a[n - 1]), res, r, depth);
                    break;
                case 'BMC':
                    r.mc.push(false);
                    break;
                case 'BDC': {
                    let props = a[n - 1];
                    if (props instanceof Name) {
                        const pr = this.resolve(res?.get('Properties'));
                        props = isDict(pr) ? this.resolve(pr.get(props.v)) : undefined;
                    }
                    const at = isDict(props) ? this.resolve(props.get('ActualText')) : undefined;
                    if (Buffer.isBuffer(at) && !r.suppress) {
                        const w = r.where();
                        r.out.text(textString(at), w.x, w.y, w.x, w.y, w.size, w.dx, w.dy);
                        r.mc.push(true);
                        r.suppress++;
                    }
                    else
                        r.mc.push(false);
                    break;
                }
                case 'EMC':
                    if (r.mc.pop())
                        r.suppress--;
                    break;
                case 'ID': {
                    // 内嵌图片：跳过二进制数据直到 “EI”
                    let p = lx.pos + 1;
                    for (;;) {
                        const e = data.indexOf('EI', p);
                        if (e < 0) {
                            lx.pos = data.length;
                            break;
                        }
                        if (WS[data[e - 1]] && (e + 2 >= data.length || WS[data[e + 2]])) {
                            lx.pos = e + 2;
                            break;
                        }
                        p = e + 1;
                    }
                    break;
                }
            }
            a.length = 0;
        }
    }
    xobject(name, res, r, depth) {
        const xs = this.resolve(res?.get('XObject'));
        const xo = isDict(xs) ? this.resolve(xs.get(name)) : undefined;
        if (!(xo instanceof Stream) || nameOf(xo.dict.get('Subtype')) !== 'Form' || depth >= 8 || r.forms.has(xo))
            return;
        let data = this.formData.get(xo);
        if (data === undefined)
            this.formData.set(xo, (data = this.decode(xo)));
        if (!data)
            return;
        r.forms.add(xo);
        const saved = r.save(), tm = r.tm, tlm = r.tlm, stack = r.stack.length;
        const mx = this.resolve(xo.dict.get('Matrix'));
        if (Array.isArray(mx) && mx.length === 6)
            r.ctm = mul(mx.map(x => num(this.resolve(x))), r.ctm);
        const xres = this.resolve(xo.dict.get('Resources'));
        this.runContent(data, isDict(xres) ? xres : res, r, depth + 1);
        r.stack.length = Math.min(r.stack.length, stack);
        r.restore(saved);
        r.tm = tm;
        r.tlm = tlm;
        r.forms.delete(xo);
    }
}
// ───────────────────────── 对外接口 ─────────────────────────
/** 仅供测试 */
export const pdfInternals = { lzw, ascii85, asciiHex, runLength, unpredict: (d, p) => unpredict(d, new Map(Object.entries(p))) };
/** "3" / "1-5" / "2,7-9" / "10-" → 页码（1 起） */
export function parsePages(spec, count) {
    const out = new Set();
    for (const part of spec.split(',').map(s => s.trim()).filter(Boolean)) {
        const m = /^(\d+)?\s*(?:(-)\s*(\d+)?)?$/.exec(part);
        if (!m || (!m[1] && !m[3]))
            throw new Error(`Invalid pages value "${spec}". Use e.g. "3", "1-5" or "2,7-9".`);
        const from = m[1] ? Number(m[1]) : 1;
        const to = m[2] ? (m[3] ? Number(m[3]) : count) : from;
        for (let p = Math.max(1, from); p <= Math.min(to, count); p++)
            out.add(p);
    }
    return [...out].sort((x, y) => x - y);
}
function rangesText(pages) {
    const out = [];
    for (let i = 0; i < pages.length;) {
        let j = i;
        while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1)
            j++;
        out.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
        i = j + 1;
    }
    return out.join(',');
}
/**
 * 把 PDF 转成按页分隔的文字。没指定 pages 时从第 1 页读到大约 maxChars 字为止，并提示怎么继续读。
 * 每页之间让出事件循环，避免大文件卡住界面。
 */
export async function pdfToText(buf, opts = {}) {
    if (buf.subarray(0, 1024).indexOf('%PDF-') < 0)
        throw new Error('Not a PDF file (missing %PDF- header).');
    const doc = new Doc(buf);
    doc.init();
    const pages = doc.pages();
    if (!pages.length)
        throw new Error('Could not find any pages in this PDF (the file may be damaged).');
    const max = opts.maxChars ?? 100_000;
    const wanted = opts.pages ? parsePages(opts.pages, pages.length) : pages.map((_, i) => i + 1);
    if (!wanted.length)
        throw new Error(`The PDF has only ${pages.length} page(s).`);
    const chunks = [];
    const shown = [];
    const pagesWithoutText = [];
    let total = 0, withText = 0;
    for (const p of wanted) {
        if (shown.length && total >= max)
            break;
        let text, lost = 0;
        try {
            const r = doc.pageText(pages[p - 1]);
            text = r.text;
            lost = r.lost;
        }
        catch (e) {
            text = `(failed to extract this page: ${e.message})`;
        }
        if (text)
            withText++;
        else {
            pagesWithoutText.push(p);
            text = lost ? '(text on this page uses a font without a Unicode mapping and cannot be extracted)' : '(no text on this page — probably an image or a scan)';
        }
        if (total + text.length > max + 20_000)
            text = text.slice(0, Math.max(2000, max - total)) + '\n… [page truncated]';
        chunks.push(`--- Page ${p} ---\n${text}`);
        total += text.length;
        shown.push(p);
        await new Promise(r => setImmediate(r));
    }
    const head = `PDF${opts.file ? `: ${opts.file}` : ''} (${pages.length} page${pages.length > 1 ? 's' : ''}; showing ${rangesText(shown)})`;
    let content = `${head}\n\n${chunks.join('\n\n')}`;
    const rest = wanted.filter(p => p > shown[shown.length - 1]);
    if (rest.length) {
        const next = rest.slice(0, Math.max(1, shown.length));
        content += `\n\n(Text limit reached. ${rest.length} more page(s); continue with pages: "${rangesText(next)}".)`;
    }
    if (!withText) {
        content += '\n\n(No extractable text in these pages. This reader only inspected the PDF text layer; it did not attempt OCR. For a local scanned PDF, use OcrRead if available. That tool checks installed local engines and reports missing dependencies without uploading or installing anything.)';
    }
    return { content, shown: shown.length, total: pages.length, pagesWithoutText };
}
