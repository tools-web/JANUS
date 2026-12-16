// 0.99.34：发给模型的图片按各家上限收一收。
// 用户实际会碰到的：贴一张 4K 截图（PNG 常见 3–8MB）。以前附件 ≤5MB 原样发，Claude 量的是 base64 长度（≤5MB，
// 约等于原图 3.75MB），整条请求 400；这张图留在历史里，之后每次重试都一样被拒。边长超过 8000px 也直接拒；
// 一次请求超过 20 张图时，边长超过 2000px 的图被拒。
// 做法：进来时就把太大 / 太宽的图缩到长边 ≤2000px（桌面端用 Electron nativeImage，见 desktop/main/image-fitter.js），
// 缩不了的说明原因和路径；发送时 providers 再兜一层（见 common.js capImages）。
import zlib from 'node:zlib';

export const MAX_IMAGE_B64 = 5 * 1024 * 1024;
/** 原图字节上限（base64 膨胀 4/3，留一点余量） */
export const MAX_IMAGE_RAW = Math.floor(MAX_IMAGE_B64 * 0.75) - 64 * 1024;
export const MAX_IMAGE_EDGE = 2000;
let fitter = null;
/** 桌面端注册真正的缩图实现：(buf, mediaType, { maxEdge, maxBytes }) → { data, mediaType } | null */
export function setImageFitter(fn) {
    fitter = typeof fn === 'function' ? fn : null;
}
export function hasImageFitter() {
    return typeof fitter === 'function';
}
/** Force the desktop codec to decode and re-encode even a small, rejected image. */
export function reencodeImage(buf, mediaType) {
    return fitter?.(buf, mediaType, { maxEdge: MAX_IMAGE_EDGE, maxBytes: MAX_IMAGE_RAW }) ?? null;
}
const u16be = (b, o) => (b[o] << 8) | b[o + 1];
const u32be = (b, o) => b.readUInt32BE(o);

const CRC32_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++)
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[i] = c >>> 0;
    }
    return t;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++)
        c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

const PNG_VALID_DEPTHS = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
};
const PNG_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * 1.2.0：上传给多模态模型前做像素流与容器完整性预检（防 CTF 篡改宽高 CRC / 截断流 / 伪装加密文件触发服务端 HTTP 400 卡死会话，
 * 并自动剥离 JPEG EOI 或 PNG IEND 之后追加的超大 Polyglot 载荷如 8BIM+ZIP）。
 */
export function inspectImageIntegrity(buf, mediaType = '', maxInflatedBytes = 128 * 1024 * 1024) {
    if (!Buffer.isBuffer(buf) || buf.length < 8)
        return { ok: false, reason: 'empty or truncated image (<8 bytes)' };

    const isPngMagic = buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a;
    if (isPngMagic || mediaType === 'image/png') {
        if (!isPngMagic)
            return { ok: false, reason: 'invalid PNG signature (file may be encrypted, XOR-obfuscated, or misnamed)' };
        if (buf.length < 33)
            return { ok: false, reason: 'truncated PNG (<33 bytes)' };
        let o = 8;
        let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
        let sawIhdr = false, sawIend = false, endOffset = buf.length;
        const idats = [];
        let idatTotal = 0;
        while (o + 12 <= buf.length) {
            const len = buf.readUInt32BE(o);
            const type = buf.toString('latin1', o + 4, o + 8);
            if (len > 0x7fffffff || o + 12 + len > buf.length)
                return { ok: false, reason: `truncated PNG chunk ${type} at offset ${o}` };
            if (!sawIhdr) {
                if (type !== 'IHDR' || len !== 13)
                    return { ok: false, reason: 'PNG missing valid 13-byte IHDR header chunk' };
                const storedCrc = buf.readUInt32BE(o + 8 + len);
                const calcCrc = crc32(buf.subarray(o + 4, o + 8 + len));
                if (storedCrc !== calcCrc) {
                    return {
                        ok: false,
                        reason: `PNG IHDR CRC32 mismatch (stored 0x${storedCrc.toString(16).padStart(8, '0')} != calc 0x${calcCrc.toString(16).padStart(8, '0')} — likely CTF tampered width/height; repair via StegoMedia)`,
                    };
                }
                width = buf.readUInt32BE(o + 8);
                height = buf.readUInt32BE(o + 12);
                bitDepth = buf[o + 16];
                colorType = buf[o + 17];
                interlace = buf[o + 20];
                if (!width || !height || width > 32768 || height > 32768)
                    return { ok: false, reason: `invalid PNG dimensions ${width}×${height}` };
                if (!PNG_VALID_DEPTHS[colorType]?.includes(bitDepth) || (interlace !== 0 && interlace !== 1))
                    return { ok: false, reason: `invalid PNG colorType=${colorType} / bitDepth=${bitDepth} / interlace=${interlace}` };
                sawIhdr = true;
            }
            else if (type === 'IDAT') {
                const storedCrc = buf.readUInt32BE(o + 8 + len);
                const calcCrc = crc32(buf.subarray(o + 4, o + 8 + len));
                if (storedCrc !== calcCrc)
                    return { ok: false, reason: `PNG IDAT CRC32 mismatch at offset ${o}`,
                        idatChecksum: { offset: o + 8 + len, expected: calcCrc } };
                idats.push(buf.subarray(o + 8, o + 8 + len));
                idatTotal += len;
            }
            else if (type === 'IEND') {
                sawIend = true;
                endOffset = o + 12 + len;
                break;
            }
            o += 12 + len;
        }
        if (!sawIhdr || !idats.length || !sawIend)
            return { ok: false, reason: !idats.length ? 'PNG contains no IDAT pixel data' : 'truncated PNG missing IEND chunk' };
        if (idatTotal <= 12 * 1024 * 1024) {
            try {
                const raw = zlib.inflateSync(idats.length === 1 ? idats[0] : Buffer.concat(idats), { maxOutputLength: Math.min(maxInflatedBytes, 128 * 1024 * 1024) });
                if (interlace === 0) {
                    const rowBytes = 1 + Math.ceil((width * (PNG_CHANNELS[colorType] ?? 1) * bitDepth) / 8);
                    const expectedMin = height * rowBytes;
                    if (raw.length < expectedMin)
                        return { ok: false, reason: `PNG IDAT inflated ${raw.length}B < expected ${expectedMin}B for ${width}×${height}` };
                }
            }
            catch (e) {
                return { ok: false, reason: `corrupted PNG IDAT deflate stream (${e?.message || 'inflate error'})` };
            }
        }
        if (buf.length > endOffset) {
            return {
                ok: true,
                width,
                height,
                cleanSlice: buf.subarray(0, endOffset),
                trailingBytes: buf.length - endOffset,
                eoiOffset: endOffset,
            };
        }
        return { ok: true, width, height };
    }

    const isJpegMagic = buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8;
    if (isJpegMagic || mediaType === 'image/jpeg') {
        if (!isJpegMagic)
            return { ok: false, reason: 'invalid JPEG SOI header (file does not start with FF D8)' };
        let o = 2;
        let width = 0, height = 0, sawSof = false, sawSos = false, eoiOffset = 0;
        while (o < buf.length) {
            if (buf[o] !== 0xff) {
                o++;
                continue;
            }
            while (o < buf.length && buf[o] === 0xff)
                o++;
            if (o >= buf.length)
                break;
            const marker = buf[o++];
            if (marker === 0x00)
                continue;
            if (marker === 0xd9) {
                eoiOffset = o;
                break;
            }
            if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7))
                continue;
            if (o + 2 > buf.length)
                return { ok: false, reason: `truncated JPEG marker 0x${marker.toString(16)} header` };
            const segLen = (buf[o] << 8) | buf[o + 1];
            if (segLen < 2 || o + segLen > buf.length)
                return { ok: false, reason: `truncated JPEG segment 0x${marker.toString(16)} at offset ${o - 2}` };
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                if (segLen < 7)
                    return { ok: false, reason: 'corrupted JPEG SOF frame header' };
                height = (buf[o + 3] << 8) | buf[o + 4];
                width = (buf[o + 5] << 8) | buf[o + 6];
                if (!width || !height || width > 32768 || height > 32768)
                    return { ok: false, reason: `invalid JPEG dimensions ${width}×${height}` };
                sawSof = true;
            }
            o += segLen;
            if (marker === 0xda) {
                sawSos = true;
                while (o + 1 < buf.length) {
                    if (buf[o] === 0xff) {
                        let p = o + 1;
                        while (p < buf.length && buf[p] === 0xff)
                            p++;
                        if (p >= buf.length)
                            break;
                        const m2 = buf[p];
                        if (m2 === 0x00 || (m2 >= 0xd0 && m2 <= 0xd7)) {
                            o = p + 1;
                            continue;
                        }
                        o = p - 1;
                        break;
                    }
                    o++;
                }
            }
        }
        if (!sawSof || !sawSos || !eoiOffset) {
            return {
                ok: false,
                reason: !sawSof ? 'JPEG missing SOF frame header' : !sawSos ? 'JPEG missing SOS scan stream' : 'truncated JPEG missing FF D9 EOI marker',
            };
        }
        if (buf.length > eoiOffset) {
            return {
                ok: true,
                width,
                height,
                cleanSlice: buf.subarray(0, eoiOffset),
                trailingBytes: buf.length - eoiOffset,
                eoiOffset,
            };
        }
        return { ok: true, width, height };
    }

    if (mediaType === 'image/gif' || (buf.length >= 6 && (buf.toString('latin1', 0, 6) === 'GIF87a' || buf.toString('latin1', 0, 6) === 'GIF89a'))) {
        if (buf.length < 14 || (buf.toString('latin1', 0, 6) !== 'GIF87a' && buf.toString('latin1', 0, 6) !== 'GIF89a'))
            return { ok: false, reason: 'invalid or truncated GIF header' };
        const w = buf.readUInt16LE(6), h = buf.readUInt16LE(8);
        if (!w || !h)
            return { ok: false, reason: `invalid GIF dimensions ${w}×${h}` };
        return { ok: true, width: w, height: h };
    }

    if (mediaType === 'image/webp' || (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP')) {
        const sz = imageSize(buf);
        if (!sz || !sz.width || !sz.height || buf.length < 20)
            return { ok: false, reason: 'invalid or truncated WebP header' };
        return { ok: true, width: sz.width, height: sz.height };
    }

    if (mediaType === 'image/bmp' || (buf.length >= 2 && buf.toString('latin1', 0, 2) === 'BM')) {
        if (buf.length < 54 || buf.toString('latin1', 0, 2) !== 'BM')
            return { ok: false, reason: 'invalid or truncated BMP header (<54 bytes)' };
        const hdrSize = buf.readUInt32LE(14);
        const pixelOffset = buf.readUInt32LE(10);
        const bpp = buf.readUInt16LE(28);
        const compression = buf.readUInt32LE(30);
        const sz = imageSize(buf);
        if (!sz || sz.width <= 0 || sz.height <= 0 || sz.width > 16384 || sz.height > 16384)
            return { ok: false, reason: `invalid BMP dimensions ${sz?.width ?? 0}×${sz?.height ?? 0}` };
        if (hdrSize < 40 || pixelOffset < 14 + hdrSize || pixelOffset >= buf.length)
            return { ok: false, reason: `corrupted BMP data offset (${pixelOffset} vs ${buf.length}B)` };
        if (![1, 4, 8, 16, 24, 32].includes(bpp))
            return { ok: false, reason: `unsupported BMP bit depth (${bpp}-bit)` };
        if (compression === 0 || compression === 3) {
            const stride = Math.floor((bpp * sz.width + 31) / 32) * 4;
            const minBytes = pixelOffset + stride * (sz.height - 1) + Math.ceil((bpp * sz.width) / 8);
            if (buf.length < minBytes)
                return { ok: false, reason: `truncated BMP pixel array (${buf.length}B < expected ${minBytes}B for ${sz.width}×${sz.height} ${bpp}-bit)` };
        }
        return { ok: true, width: sz.width, height: sz.height };
    }

    return { ok: true };
}

function makePngChunk(type, payload) {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.allocUnsafe(4);
    len.writeUInt32BE(payload.length, 0);
    const body = Buffer.concat([t, payload]);
    const crc = Buffer.allocUnsafe(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
}

/**
 * 2.6.55：零依赖纯 Node.js BMP → PNG 无损转码（覆盖 1/4/8/16/24/32-bit BI_RGB / BI_BITFIELDS）。
 * 多模态 API（Claude / OpenAI / Gemini / DeepSeek）均拒收 image/bmp（报 HTTP 400），
 * 在 CLI 与桌面端统一转成标准 image/png，让 Read("cipher.bmp") 可直接看图识密（如 AES-ECB 轮廓图、鼠标轨迹 BMP）。
 */
export function bmpToPng(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d)
        return null;
    const pixelOffset = buf.readUInt32LE(10);
    const dibSize = buf.readUInt32LE(14);
    const width = buf.readInt32LE(18);
    const rawHeight = buf.readInt32LE(22);
    const topDown = rawHeight < 0;
    const height = Math.abs(rawHeight);
    const bpp = buf.readUInt16LE(28);
    const compression = buf.readUInt32LE(30);
    const clrUsed = buf.readUInt32LE(46);
    if (width <= 0 || height <= 0 || width > 8192 || height > 8192 || width * height > 20_000_000)
        return null;
    if (compression !== 0 && compression !== 3)
        return null;
    const stride = Math.floor((bpp * width + 31) / 32) * 4;
    const minBytes = pixelOffset + stride * (height - 1) + Math.ceil((bpp * width) / 8);
    if (buf.length < minBytes)
        return null;

    let rMask = 0x00ff0000, gMask = 0x0000ff00, bMask = 0x000000ff, aMask = 0;
    if (compression === 3 && dibSize >= 40 && 14 + dibSize + 12 <= buf.length) {
        const maskOff = dibSize >= 52 ? 54 : 14 + dibSize;
        if (maskOff + 12 <= buf.length) {
            rMask = buf.readUInt32LE(maskOff);
            gMask = buf.readUInt32LE(maskOff + 4);
            bMask = buf.readUInt32LE(maskOff + 8);
            if (dibSize >= 56 && maskOff + 16 <= buf.length)
                aMask = buf.readUInt32LE(maskOff + 12);
        }
    }
    else if (bpp === 16) {
        rMask = 0x7c00; gMask = 0x03e0; bMask = 0x001f;
    }
    const extractChan = (val, mask) => {
        if (!mask) return 255;
        let shift = 0;
        let m = mask >>> 0;
        while ((m & 1) === 0 && shift < 32) { m >>>= 1; shift++; }
        const v = (val >>> shift) & m;
        return m ? Math.round((v * 255) / m) : 0;
    };

    let palette = null;
    if (bpp <= 8) {
        const count = clrUsed > 0 ? Math.min(clrUsed, 1 << bpp) : (1 << bpp);
        const palOff = 14 + dibSize;
        palette = new Uint8Array(count * 3);
        for (let i = 0; i < count; i++) {
            const p = palOff + i * 4;
            if (p + 3 > pixelOffset || p + 3 > buf.length) break;
            palette[i * 3] = buf[p + 2];
            palette[i * 3 + 1] = buf[p + 1];
            palette[i * 3 + 2] = buf[p];
        }
    }

    const hasAlpha = bpp === 32 && (compression === 3 ? aMask !== 0 : false);
    const channels = hasAlpha ? 4 : 3;
    const rawScan = Buffer.allocUnsafe(height * (1 + width * channels));
    for (let y = 0; y < height; y++) {
        const srcY = topDown ? y : (height - 1 - y);
        const rowOff = pixelOffset + srcY * stride;
        const dstRow = y * (1 + width * channels);
        rawScan[dstRow] = 0; // filter None
        let dst = dstRow + 1;
        if (bpp === 24) {
            for (let x = 0; x < width; x++) {
                const s = rowOff + x * 3;
                rawScan[dst++] = buf[s + 2];
                rawScan[dst++] = buf[s + 1];
                rawScan[dst++] = buf[s];
            }
        }
        else if (bpp === 32) {
            for (let x = 0; x < width; x++) {
                const s = rowOff + x * 4;
                if (compression === 3) {
                    const v = buf.readUInt32LE(s);
                    rawScan[dst++] = extractChan(v, rMask);
                    rawScan[dst++] = extractChan(v, gMask);
                    rawScan[dst++] = extractChan(v, bMask);
                    if (hasAlpha) rawScan[dst++] = extractChan(v, aMask);
                }
                else {
                    rawScan[dst++] = buf[s + 2];
                    rawScan[dst++] = buf[s + 1];
                    rawScan[dst++] = buf[s];
                }
            }
        }
        else if (bpp === 16) {
            for (let x = 0; x < width; x++) {
                const v = buf.readUInt16LE(rowOff + x * 2);
                rawScan[dst++] = extractChan(v, rMask);
                rawScan[dst++] = extractChan(v, gMask);
                rawScan[dst++] = extractChan(v, bMask);
            }
        }
        else if (bpp === 8 && palette) {
            for (let x = 0; x < width; x++) {
                const idx = buf[rowOff + x] * 3;
                rawScan[dst++] = palette[idx] ?? 0;
                rawScan[dst++] = palette[idx + 1] ?? 0;
                rawScan[dst++] = palette[idx + 2] ?? 0;
            }
        }
        else if (bpp === 4 && palette) {
            for (let x = 0; x < width; x++) {
                const byte = buf[rowOff + (x >> 1)];
                const idx = ((x & 1) ? (byte & 0x0f) : (byte >> 4)) * 3;
                rawScan[dst++] = palette[idx] ?? 0;
                rawScan[dst++] = palette[idx + 1] ?? 0;
                rawScan[dst++] = palette[idx + 2] ?? 0;
            }
        }
        else if (bpp === 1 && palette) {
            for (let x = 0; x < width; x++) {
                const byte = buf[rowOff + (x >> 3)];
                const idx = ((byte >> (7 - (x & 7))) & 1) * 3;
                rawScan[dst++] = palette[idx] ?? 0;
                rawScan[dst++] = palette[idx + 1] ?? 0;
                rawScan[dst++] = palette[idx + 2] ?? 0;
            }
        }
    }

    const ihdr = Buffer.allocUnsafe(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = hasAlpha ? 6 : 2;
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    const idat = zlib.deflateSync(rawScan);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        makePngChunk('IHDR', ihdr),
        makePngChunk('IDAT', idat),
        makePngChunk('IEND', Buffer.alloc(0)),
    ]);
}
/** 只看文件头取宽高（PNG / JPEG / GIF / WebP / BMP），认不出返回 null */
export function imageSize(buf) {
    try {
        if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47)
            return { width: u32be(buf, 16), height: u32be(buf, 20) };
        if (buf.length >= 10 && buf.toString('latin1', 0, 3) === 'GIF')
            return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
        if (buf.length >= 26 && buf.toString('latin1', 0, 2) === 'BM')
            return { width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)) };
        if (buf.length >= 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
            const kind = buf.toString('latin1', 12, 16);
            if (kind === 'VP8X')
                return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
            if (kind === 'VP8L') {
                const v = buf.readUInt32LE(21);
                return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 };
            }
            if (kind === 'VP8 ')
                return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
            return null;
        }
        if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
            let o = 2;
            while (o + 9 < buf.length) {
                if (buf[o] !== 0xff) {
                    o++;
                    continue;
                }
                const marker = buf[o + 1];
                if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
                    o += 2;
                    continue;
                }
                const len = u16be(buf, o + 2);
                if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
                    return { width: u16be(buf, o + 7), height: u16be(buf, o + 5) };
                o += 2 + len;
            }
        }
    }
    catch { }
    return null;
}
/**
 * 把一张要发给模型的图收进上限。
 * 返回 { data, mediaType, resized?: { from, to } }；实在收不进（太大又没有缩图能力 / 缩了还超）返回 { error }。
 */
export async function fitImage(data, mediaType) {
    const integrity = inspectImageIntegrity(data, mediaType);
    let work = integrity.ok && integrity.cleanSlice ? integrity.cleanSlice : data;
    let effectiveMedia = mediaType;
    if (effectiveMedia === 'image/bmp' || (work.length >= 2 && work[0] === 0x42 && work[1] === 0x4d)) {
        const png = bmpToPng(work);
        if (png) {
            work = png;
            effectiveMedia = 'image/png';
        }
        else if (fitter) {
            try {
                const r = await fitter(work, 'image/png', { maxEdge: MAX_IMAGE_EDGE, maxBytes: MAX_IMAGE_RAW });
                if (r?.data?.length) {
                    work = r.data;
                    effectiveMedia = r.mediaType ?? 'image/png';
                }
            }
            catch { }
        }
        if (effectiveMedia === 'image/bmp') {
            return { error: 'BMP uses RLE/unsupported compression and could not be transcoded to PNG; convert it with Python PIL or run StegoMedia' };
        }
    }
    const polyglot = integrity.ok && integrity.trailingBytes
        ? { trailingBytes: integrity.trailingBytes, eoiOffset: integrity.eoiOffset }
        : undefined;
    const size = imageSize(work);
    const tooBig = work.length > MAX_IMAGE_RAW;
    const tooWide = Boolean(size && Math.max(size.width, size.height) > MAX_IMAGE_EDGE);
    if (!tooBig && !tooWide)
        return { data: work, mediaType: effectiveMedia, ...(polyglot ? { polyglot } : {}) };
    if (fitter) {
        try {
            const r = await fitter(work, effectiveMedia, { maxEdge: MAX_IMAGE_EDGE, maxBytes: MAX_IMAGE_RAW });
            if (r?.data?.length && r.data.length <= MAX_IMAGE_RAW) {
                const to = imageSize(r.data);
                return { data: r.data, mediaType: r.mediaType ?? effectiveMedia, resized: { from: size, to }, ...(polyglot ? { polyglot } : {}) };
            }
        }
        catch { }
    }
    if (tooBig)
        return { error: `image is ${(work.length / 1024 / 1024).toFixed(1)} MB${size ? ` (${size.width}×${size.height})` : ''}; models accept at most ~${(MAX_IMAGE_RAW / 1024 / 1024).toFixed(1)} MB` };
    return { data: work, mediaType: effectiveMedia, ...(polyglot ? { polyglot } : {}) }; // 只是宽，又缩不了：照发（多数服务端会自己缩）
}
/** 给模型看的一行说明：缩过就写原尺寸和现尺寸；若是剥离了尾载荷的 Polyglot 图则提示偏移与 StegoMedia 用法 */
export function fitNote(r) {
    const { from, to } = r.resized ?? {};
    const down = from && to ? ` (downscaled from ${from.width}×${from.height} to ${to.width}×${to.height} to fit model limits)` : '';
    const poly = r.polyglot
        ? ` [polyglot note: stripped ${r.polyglot.trailingBytes} trailing bytes after image end at offset ${r.polyglot.eoiOffset} for vision; run StegoMedia(action="polyglot") to carve hidden archives/resources]`
        : '';
    return down + poly;
}
