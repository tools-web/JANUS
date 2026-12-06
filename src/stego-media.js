// StegoMedia：Solo Desktop 1.1 零外部依赖图像/音频/压缩包隐写与结构异常取证引擎。
// 覆盖 CTF Misc / 数字取证高频痛点（Windows 原生免 Ruby zsteg / 免 Audacity）：
//   1. PNG 深度结构审计 + IHDR CRC32 宽高篡改毫秒级自动爆破恢复（可导出修复副本供 Read/OcrRead 查看隐藏下半截 Flag）+ tEXt/zTXt/iTXt 元数据解压 + IEND 尾随隐藏数据识别
//   2. 纯 Node.js PNG（支持 None/Sub/Up/Average/Paeth 五种扫描线滤波器还原）与 24/32-bit BMP 最低有效位（LSB Bit-0）多通道（RGB/BGR/RGBA/R/G/B/A × MSB/LSB）隐写提取
//   3. WAV 音频取证：8/16-bit PCM 采样点 LSB 隐写提取 + CW/蜂鸣电报包络自适应摩斯电码（Audio Morse）自动解码
//   4. ZIP 伪加密（单头 CenFlag 篡改 + 双头 LocFlag&CenFlag 同时置位但实际未加密）精准检测与无损去伪加密副本生成
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { extractFlags } from './cyber-decode.js';

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[i] = c >>> 0;
    }
    return t;
})();

export function crc32(buf, init = 0xffffffff) {
    let c = init >>> 0;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function sha256Hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

const MORSE_DECODE = {
    '.-': 'A', '-...': 'B', '-.-.': 'C', '-..': 'D', '.': 'E', '..-.': 'F',
    '--.': 'G', '....': 'H', '..': 'I', '.---': 'J', '-.-': 'K', '.-..': 'L',
    '--': 'M', '-.': 'N', '---': 'O', '.--.': 'P', '--.-': 'Q', '.-.': 'R',
    '...': 'S', '-': 'T', '..-': 'U', '...-': 'V', '.--': 'W', '-..-': 'X',
    '-.--': 'Y', '--..': 'Z', '-----': '0', '.----': '1', '..---': '2',
    '...--': '3', '....-': '4', '.....': '5', '-....': '6', '--...': '7',
    '---..': '8', '----.': '9', '.-.-.-': '.', '--..--': ',', '..--..': '?',
    '-..-.': '/', '-....-': '-', '..--.-': '_', '.--.-.': '@', '-...-': '=',
};

// ───────────────────────── Bit-Plane & LSB Helpers ─────────────────────────

function packBits(bits, msbFirst = true) {
    const byteLen = Math.floor(bits.length / 8);
    const out = Buffer.allocUnsafe(byteLen);
    let pos = 0;
    for (let i = 0; i < byteLen; i++) {
        let b = 0;
        if (msbFirst) {
            for (let k = 0; k < 8; k++) b = (b << 1) | (bits[pos++] & 1);
        }
        else {
            for (let k = 0; k < 8; k++) b |= (bits[pos++] & 1) << k;
        }
        out[i] = b;
    }
    return out;
}

function inspectLsbBytes(label, buf, extraCribs = []) {
    const findings = [];
    const flags = extractFlags(buf.toString('latin1'), extraCribs);
    if (flags.length) {
        findings.push({ channel: label, kind: 'flag', detail: flags.join(', '), flags });
    }
    // Check embedded file magics at offset 0..8
    const hexStart = buf.subarray(0, 16).toString('hex');
    if (hexStart.startsWith('89504e470d0a1a0a'))
        findings.push({ channel: label, kind: 'magic', detail: 'Embedded PNG header at LSB offset 0', flags: [] });
    else if (hexStart.startsWith('504b0304'))
        findings.push({ channel: label, kind: 'magic', detail: 'Embedded ZIP archive at LSB offset 0', flags: [] });
    else if (hexStart.startsWith('ffd8ff'))
        findings.push({ channel: label, kind: 'magic', detail: 'Embedded JPEG image at LSB offset 0', flags: [] });
    else if (hexStart.startsWith('255044462d'))
        findings.push({ channel: label, kind: 'magic', detail: 'Embedded PDF document at LSB offset 0', flags: [] });

    // Leading printable ASCII run (>= 10 chars)
    let asciiRun = '';
    for (let i = 0; i < Math.min(buf.length, 320); i++) {
        const c = buf[i];
        if ((c >= 0x20 && c <= 0x7e) || c === 0x0a || c === 0x0d || c === 0x09) asciiRun += String.fromCharCode(c);
        else break;
    }
    const cleanRun = asciiRun.trim();
    if (cleanRun.length >= 10 && /[A-Za-z0-9{}_]{6,}/.test(cleanRun)) {
        findings.push({ channel: label, kind: 'ascii', detail: cleanRun.slice(0, 200), flags: extractFlags(cleanRun, extraCribs) });
    }
    return findings;
}

function paethPredictor(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
}

// ───────────────────────── 1. PNG Inspector, CRC32 Brute-Forcer & LSB ─────────────────────────

function bruteForcePngDimensions(origW, origH, tail5, targetCrc) {
    // Pre-seed CRC after "IHDR" (4 bytes)
    let baseCrc = 0xffffffff;
    for (const b of [0x49, 0x48, 0x44, 0x52])
        baseCrc = CRC_TABLE[(baseCrc ^ b) & 0xff] ^ (baseCrc >>> 8);

    const checkWH = (w, h) => {
        let c = baseCrc;
        c = CRC_TABLE[(c ^ ((w >>> 24) & 0xff)) & 0xff] ^ (c >>> 8);
        c = CRC_TABLE[(c ^ ((w >>> 16) & 0xff)) & 0xff] ^ (c >>> 8);
        c = CRC_TABLE[(c ^ ((w >>> 8) & 0xff)) & 0xff] ^ (c >>> 8);
        c = CRC_TABLE[(c ^ (w & 0xff)) & 0xff] ^ (c >>> 8);
        c = CRC_TABLE[(c ^ ((h >>> 24) & 0xff)) & 0xff] ^ (c >>> 8);
        c = CRC_TABLE[(c ^ ((h >>> 16) & 0xff)) & 0xff] ^ (c >>> 8);
        c = CRC_TABLE[(c ^ ((h >>> 8) & 0xff)) & 0xff] ^ (c >>> 8);
        c = CRC_TABLE[(c ^ (h & 0xff)) & 0xff] ^ (c >>> 8);
        for (let i = 0; i < 5; i++)
            c = CRC_TABLE[(c ^ tail5[i]) & 0xff] ^ (c >>> 8);
        return ((c ^ 0xffffffff) >>> 0) === targetCrc;
    };

    // Fast pass 1: same width, tampered height (covers >90% of CTF PNG height-truncation challenges in <0.2ms!)
    if (origW >= 1 && origW <= 16384) {
        for (let h = 1; h <= 8192; h++) {
            if (checkWH(origW, h)) return { width: origW, height: h };
        }
    }
    // Fast pass 2: same height, tampered width
    if (origH >= 1 && origH <= 16384) {
        for (let w = 1; w <= 8192; w++) {
            if (checkWH(w, origH)) return { width: w, height: origH };
        }
    }
    // Full 2D sweep up to 2048 x 2048 (~20ms in V8)
    for (let w = 1; w <= 2048; w++) {
        for (let h = 1; h <= 2048; h++) {
            if (checkWH(w, h)) return { width: w, height: h };
        }
    }
    return null;
}

function analyzePng(buf, { repairOut = '', outDir = '', extraCribs = [] } = {}) {
    const chunks = [];
    const metadata = [];
    const anomalies = [];
    const idatParts = [];
    let plteData = null;
    let trnsData = null;
    let apngActl = null;
    const apngFctls = [];
    const apngHiddenFrames = [];
    let currentFdatFrame = null;
    let seenIdat = false;
    let pos = 8;
    let ihdr = null;
    let iendEnd = buf.length;

    while (pos + 12 <= buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
        const dataStart = pos + 8;
        const dataEnd = dataStart + len;
        if (dataEnd + 4 > buf.length) {
            anomalies.push(`Truncated PNG chunk "${type}" at 0x${pos.toString(16)} (declared ${len}B)`);
            break;
        }
        const data = buf.subarray(dataStart, dataEnd);
        const storedCrc = buf.readUInt32BE(dataEnd);
        const calcCrc = crc32(buf.subarray(pos + 4, dataEnd));
        chunks.push({ type, offset: pos, length: len, crcOk: storedCrc === calcCrc });

        if (type === 'IHDR' && len === 13) {
            const width = data.readUInt32BE(0);
            const height = data.readUInt32BE(4);
            const bitDepth = data[8];
            const colorType = data[9];
            const compression = data[10];
            const filter = data[11];
            const interlace = data[12];
            ihdr = { width, height, bitDepth, colorType, compression, filter, interlace, storedCrc, calcCrc, crcOk: storedCrc === calcCrc, recovered: null };
            if (!ihdr.crcOk) {
                const rec = bruteForcePngDimensions(width, height, data.subarray(8, 13), storedCrc);
                ihdr.recovered = rec;
                if (rec) {
                    anomalies.push(`IHDR CRC32 mismatch (0x${calcCrc.toString(16)} != stored 0x${storedCrc.toString(16)}) — exact original dimensions recovered via CRC32 brute-force: ${rec.width}×${rec.height} (was ${width}×${height})!`);
                }
                else {
                    anomalies.push(`IHDR CRC32 mismatch (0x${calcCrc.toString(16)} != stored 0x${storedCrc.toString(16)})`);
                }
            }
        }
        else if (type === 'PLTE') {
            plteData = data;
        }
        else if (type === 'tRNS') {
            trnsData = data;
        }
        else if (type === 'acTL' && len === 8) {
            apngActl = { numFrames: data.readUInt32BE(0), numPlays: data.readUInt32BE(4) };
        }
        else if (type === 'fcTL' && len === 26) {
            const delayNum = data.readUInt16BE(20);
            const delayDen = data.readUInt16BE(22) || 100;
            const fctl = {
                seq: data.readUInt32BE(0),
                width: data.readUInt32BE(4),
                height: data.readUInt32BE(8),
                xOffset: data.readUInt32BE(12),
                yOffset: data.readUInt32BE(16),
                delayNum,
                delayDen,
                delayMs: Math.round((delayNum * 1000) / delayDen),
                disposeOp: data[24],
                blendOp: data[25],
                usesIdat: !seenIdat && idatParts.length === 0 && apngFctls.length === 0,
            };
            apngFctls.push(fctl);
            if (seenIdat) {
                currentFdatFrame = { fctl, fdatParts: [] };
                apngHiddenFrames.push(currentFdatFrame);
            }
        }
        else if (type === 'IDAT') {
            seenIdat = true;
            idatParts.push(data);
        }
        else if (type === 'fdAT' && len > 4) {
            seenIdat = true;
            if (!currentFdatFrame) {
                currentFdatFrame = {
                    fctl: {
                        seq: data.readUInt32BE(0),
                        width: ihdr?.width ?? 0,
                        height: ihdr?.height ?? 0,
                        xOffset: 0,
                        yOffset: 0,
                        delayNum: 10,
                        delayDen: 100,
                        delayMs: 100,
                        disposeOp: 0,
                        blendOp: 0,
                        usesIdat: false,
                    },
                    fdatParts: [],
                };
                apngHiddenFrames.push(currentFdatFrame);
            }
            currentFdatFrame.fdatParts.push(data.subarray(4));
        }
        else if (type === 'tEXt') {
            const nul = data.indexOf(0);
            const k = nul >= 0 ? data.subarray(0, nul).toString('latin1') : 'tEXt';
            const v = (nul >= 0 ? data.subarray(nul + 1) : data).toString('utf8');
            metadata.push({ key: k, value: v.slice(0, 600) });
        }
        else if (type === 'zTXt') {
            const nul = data.indexOf(0);
            if (nul >= 0 && nul + 2 <= data.length) {
                const k = data.subarray(0, nul).toString('latin1');
                try {
                    const inf = zlib.inflateSync(data.subarray(nul + 2), { maxOutputLength: 256 * 1024 }).toString('utf8');
                    metadata.push({ key: `zTXt:${k}`, value: inf.slice(0, 600) });
                }
                catch { }
            }
        }
        else if (type === 'iTXt') {
            const txt = data.toString('utf8').replace(/\0+/g, ' ').trim();
            if (txt) metadata.push({ key: 'iTXt', value: txt.slice(0, 600) });
        }
        else if (type === 'IEND') {
            iendEnd = dataEnd + 4;
            break;
        }
        pos = dataEnd + 4;
    }

    const trailingBytes = buf.length - iendEnd;
    let trailingPreview = '';
    if (trailingBytes > 0) {
        const tail = buf.subarray(iendEnd);
        const headHex = tail.subarray(0, 16).toString('hex');
        anomalies.push(`${trailingBytes} trailing byte(s) appended after IEND @ 0x${iendEnd.toString(16)} (head=${headHex})`);
        trailingPreview = tail.subarray(0, 256).toString('latin1');
    }

    let repairedFile = null;
    if (repairOut && ihdr?.recovered) {
        const patched = Buffer.from(buf);
        patched.writeUInt32BE(ihdr.recovered.width, 16);
        patched.writeUInt32BE(ihdr.recovered.height, 20);
        fs.mkdirSync(path.dirname(repairOut), { recursive: true });
        fs.writeFileSync(repairOut, patched);
        repairedFile = { path: repairOut, width: ihdr.recovered.width, height: ihdr.recovered.height, sha256: sha256Hex(patched) };
    }

    // LSB bit-plane + raw-pixel container + column/row cyclic shift check on non-interlaced 8-bit PNG
    const lsbHits = [];
    let rawPixelContainer = null;
    let shuffleHint = null;
    const effW = ihdr?.recovered?.width ?? ihdr?.width ?? 0;
    const effH = ihdr?.recovered?.height ?? ihdr?.height ?? 0;
    const bppMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
    const bpp = ihdr ? bppMap[ihdr.colorType] : undefined;
    if (ihdr && ihdr.bitDepth === 8 && ihdr.interlace === 0 && bpp && effW > 0 && effH > 0 && effW * effH <= 4_000_000 && idatParts.length) {
        try {
            const concatIdat = Buffer.concat(idatParts);
            const infInfo = zlib.inflateSync(concatIdat, { info: true, maxOutputLength: 24 * 1024 * 1024 });
            const raw = infInfo.buffer;
            const consumedIdat = infInfo.engine?.bytesWritten ?? concatIdat.length;
            const stride = effW * bpp;
            const expectedScanBytes = effH * (1 + stride);
            // 1.5.0: Check extra bytes hidden AFTER the primary zlib stream inside IDAT (e.g. concatenated 2nd zlib or ZIP)
            if (consumedIdat > 0 && consumedIdat < concatIdat.length) {
                const extraIdat = concatIdat.subarray(consumedIdat);
                anomalies.push(`${extraIdat.length} extra byte(s) hidden inside IDAT after primary zlib stream (head=0x${extraIdat.subarray(0, 16).toString('hex')})`);
                let extraDecoded = extraIdat;
                if (extraIdat[0] === 0x78) {
                    try { extraDecoded = zlib.inflateSync(extraIdat, { maxOutputLength: 8 * 1024 * 1024 }); } catch { }
                }
                for (const f of extractFlags(extraDecoded.toString('latin1'), extraCribs))
                    lsbHits.push({ channel: 'IDAT-ExtraStream', kind: 'flag', detail: f, flags: [f] });
                if (repairOut && !ihdr.recovered) {
                    fs.mkdirSync(path.dirname(repairOut), { recursive: true });
                    fs.writeFileSync(repairOut, extraDecoded);
                    repairedFile = { path: repairOut, extractedFrom: 'IDAT-ExtraStream', bytes: extraDecoded.length, sha256: sha256Hex(extraDecoded) };
                }
            }
            // 1.9.0: Check extra decompressed bytes hidden inside primary IDAT stream after the last scanline!
            // Distinguishes TWO critical cases:
            //   (a) Valid-CRC Truncated-Height PNG: author shrank IHDR.height AND recomputed a valid IHDR CRC32, hiding extra pixel rows (e.g. 577668 = 276×2093 vs 452088 = 216×2093)!
            //   (b) Trailing non-pixel payload appended inside the zlib stream after scanline `effH - 1`.
            const rowSpan = 1 + stride;
            let fullDecodeRows = Math.min(effH, Math.floor(raw.length / rowSpan));
            if (raw.length > expectedScanBytes) {
                const extraRaw = raw.subarray(expectedScanBytes);
                const totalExactRows = raw.length % rowSpan === 0 ? (raw.length / rowSpan) : 0;
                let extraRowsValidFilter = totalExactRows > effH;
                if (extraRowsValidFilter) {
                    for (let r = effH; r < totalExactRows; r++) {
                        if (raw[r * rowSpan] > 4) { extraRowsValidFilter = false; break; }
                    }
                }
                if (extraRowsValidFilter) {
                    const hiddenRows = totalExactRows - effH;
                    fullDecodeRows = totalExactRows;
                    anomalies.push(`PNG Hidden Scanlines inside IDAT: IHDR height=${effH} (with valid CRC!) hides +${hiddenRows} extra pixel row(s) — true full image is ${effW}×${totalExactRows} (${raw.length}B = ${totalExactRows}×${rowSpan}B)! Pass repair_out="repaired.png" to render the full ${effW}×${totalExactRows} PNG.`);
                    if (repairOut && !ihdr.recovered && !repairedFile) {
                        const newIhdr = Buffer.allocUnsafe(13);
                        newIhdr.writeUInt32BE(effW, 0);
                        newIhdr.writeUInt32BE(totalExactRows, 4);
                        newIhdr[8] = ihdr.bitDepth;
                        newIhdr[9] = ihdr.colorType;
                        newIhdr[10] = ihdr.compression;
                        newIhdr[11] = ihdr.filter;
                        newIhdr[12] = ihdr.interlace;
                        // Rebuild valid PNG preserving PLTE/tRNS/IDAT chunks with updated IHDR height & fresh CRC32
                        const outChunks = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), makePngChunk('IHDR', newIhdr)];
                        let cPos = 8;
                        while (cPos + 12 <= buf.length) {
                            const cLen = buf.readUInt32BE(cPos);
                            const cType = buf.subarray(cPos + 4, cPos + 8).toString('ascii');
                            if (cPos + 12 + cLen > buf.length) break;
                            if (cType !== 'IHDR') {
                                outChunks.push(buf.subarray(cPos, cPos + 12 + cLen));
                            }
                            if (cType === 'IEND') break;
                            cPos += 12 + cLen;
                        }
                        const fullPng = Buffer.concat(outChunks);
                        fs.mkdirSync(path.dirname(repairOut), { recursive: true });
                        fs.writeFileSync(repairOut, fullPng);
                        repairedFile = { path: repairOut, extractedFrom: 'IDAT-HiddenScanlines', width: effW, height: totalExactRows, hiddenRows, bytes: fullPng.length, sha256: sha256Hex(fullPng) };
                    }
                }
                else {
                    anomalies.push(`${extraRaw.length} extra decompressed byte(s) inside IDAT after image scanlines (head=0x${extraRaw.subarray(0, 16).toString('hex')})`);
                    if (repairOut && !ihdr.recovered && !repairedFile) {
                        fs.mkdirSync(path.dirname(repairOut), { recursive: true });
                        fs.writeFileSync(repairOut, extraRaw);
                        repairedFile = { path: repairOut, extractedFrom: 'IDAT-TrailingDecompressed', bytes: extraRaw.length, sha256: sha256Hex(extraRaw) };
                    }
                }
                for (const f of extractFlags(extraRaw.toString('latin1'), extraCribs))
                    lsbHits.push({ channel: 'IDAT-TrailingDecompressed', kind: 'flag', detail: f, flags: [f] });
            }
            const rowsAvailable = fullDecodeRows;
            if (rowsAvailable > 0) {
                const fullPixels = Buffer.allocUnsafe(rowsAvailable * stride);
                let prevRow = new Uint8Array(stride);
                for (let y = 0; y < rowsAvailable; y++) {
                    const rowOff = y * (1 + stride);
                    const ftype = raw[rowOff];
                    const cur = fullPixels.subarray(y * stride, (y + 1) * stride);
                    for (let x = 0; x < stride; x++) {
                        const val = raw[rowOff + 1 + x];
                        const left = x >= bpp ? cur[x - bpp] : 0;
                        const up = prevRow[x];
                        const upLeft = x >= bpp ? prevRow[x - bpp] : 0;
                        if (ftype === 0) cur[x] = val;
                        else if (ftype === 1) cur[x] = (val + left) & 0xff;
                        else if (ftype === 2) cur[x] = (val + up) & 0xff;
                        else if (ftype === 3) cur[x] = (val + ((left + up) >> 1)) & 0xff;
                        else if (ftype === 4) cur[x] = (val + paethPredictor(left, up, upLeft)) & 0xff;
                        else cur[x] = val;
                    }
                    prevRow = cur;
                }

                // 1.7.0: Check if raw de-filtered pixel byte stream ITSELF is a disk image (FAT12/16/32/NTFS/ext2 — e.g. BSidesSF diskimage) or archive!
                const checkRawStream = (chanName, streamBuf) => {
                    if (streamBuf.length >= 512 && streamBuf[510] === 0x55 && streamBuf[511] === 0xaa) {
                        const hdrAscii = streamBuf.subarray(0, 96).toString('latin1');
                        if (/FAT12|FAT16|FAT32|NTFS|MSDOS|mkfs|mkdosfs/i.test(hdrAscii) || streamBuf[0] === 0xeb || streamBuf[0] === 0xe9) {
                            return { kind: 'FAT/NTFS Bootable Disk Image', channel: chanName, ext: 'img', buf: streamBuf };
                        }
                    }
                    if (streamBuf.length >= 2048 && streamBuf.readUInt16LE(0x438) === 0xef53) {
                        return { kind: 'Linux ext2/ext3/ext4 Filesystem Image', channel: chanName, ext: 'img', buf: streamBuf };
                    }
                    if (streamBuf.length >= 32) {
                        if (streamBuf.readUInt32LE(0) === 0x04034b50) return { kind: 'ZIP Archive', channel: chanName, ext: 'zip', buf: streamBuf };
                        if (streamBuf[0] === 0x1f && streamBuf[1] === 0x8b && streamBuf[2] === 0x08) return { kind: 'GZIP Stream', channel: chanName, ext: 'gz', buf: streamBuf };
                        if (streamBuf.subarray(0, 5).toString('ascii') === '%PDF-') return { kind: 'PDF Document', channel: chanName, ext: 'pdf', buf: streamBuf };
                        if (streamBuf[0] === 0x7f && streamBuf[1] === 0x45 && streamBuf[2] === 0x4c && streamBuf[3] === 0x46) return { kind: 'ELF Executable', channel: chanName, ext: 'elf', buf: streamBuf };
                    }
                    return null;
                };
                const rawHit = checkRawStream(`raw-${bpp * 8}bpp`, fullPixels);
                if (rawHit) {
                    rawPixelContainer = { kind: rawHit.kind, channel: rawHit.channel, ext: rawHit.ext, byteLength: rawHit.buf.length };
                    anomalies.push(`PNG raw pixel stream (${rawHit.channel}, ${rawHit.buf.length}B) IS a ${rawHit.kind} — pass repair_out="raw_pixels.${rawHit.ext}" to dump it!`);
                    for (const f of extractFlags(rawHit.buf.toString('latin1'), extraCribs))
                        lsbHits.push({ channel: rawHit.channel, kind: 'flag', detail: f, flags: [f] });
                    if (repairOut && !ihdr.recovered && !repairedFile) {
                        fs.mkdirSync(path.dirname(repairOut), { recursive: true });
                        fs.writeFileSync(repairOut, rawHit.buf);
                        repairedFile = { path: repairOut, extractedFrom: rawHit.channel, bytes: rawHit.buf.length, sha256: sha256Hex(rawHit.buf) };
                    }
                }

                // 1.7.0: Detect column-roll / row-roll cyclic shift geometry (e.g. [b01lers2020]image_adjustments)
                if (bpp >= 3 && effW >= 32 && rowsAvailable >= 32) {
                    const stepX = Math.max(1, Math.floor(effW / 256));
                    const stepY = Math.max(1, Math.floor(rowsAvailable / 256));
                    let hDiff = 0, hCnt = 0, vDiff = 0, vCnt = 0;
                    for (let y = 1; y < rowsAvailable; y += stepY) {
                        for (let x = 1; x < effW; x += stepX) {
                            const p = (y * effW + x) * bpp;
                            const pL = p - bpp;
                            const pU = p - effW * bpp;
                            hDiff += Math.abs(fullPixels[p] - fullPixels[pL]) + Math.abs(fullPixels[p + 1] - fullPixels[pL + 1]) + Math.abs(fullPixels[p + 2] - fullPixels[pL + 2]);
                            hCnt++;
                            vDiff += Math.abs(fullPixels[p] - fullPixels[pU]) + Math.abs(fullPixels[p + 1] - fullPixels[pU + 1]) + Math.abs(fullPixels[p + 2] - fullPixels[pU + 2]);
                            vCnt++;
                        }
                    }
                    const meanH = hCnt ? hDiff / (hCnt * 3) : 0;
                    const meanV = vCnt ? vDiff / (vCnt * 3) : 0;
                    if (meanH > 32 && meanH > Math.max(meanV * 2.4, 12)) {
                        shuffleHint = `Column-roll cyclic shift perturbation suspected (horizDiff=${meanH.toFixed(1)} >> vertDiff=${meanV.toFixed(1)})`;
                        anomalies.push(`${shuffleHint} — run StegoMedia(action="deshuffle", out_png="aligned.png")!`);
                    }
                    else if (meanV > 32 && meanV > Math.max(meanH * 2.4, 12)) {
                        shuffleHint = `Row-roll cyclic shift perturbation suspected (vertDiff=${meanV.toFixed(1)} >> horizDiff=${meanH.toFixed(1)})`;
                        anomalies.push(`${shuffleHint} — run StegoMedia(action="deshuffle", out_png="aligned.png")!`);
                    }
                }

                const maxPixels = Math.min(effW * rowsAvailable, 65536);
                const pixels = fullPixels.subarray(0, maxPixels * bpp);
                const pCount = Math.min(maxPixels, Math.floor(pixels.length / bpp));
                const extractOrder = (name, indices) => {
                    const bits = new Uint8Array(pCount * indices.length);
                    let w = 0;
                    for (let p = 0; p < pCount; p++) {
                        const base = p * bpp;
                        for (const cIdx of indices) bits[w++] = pixels[base + cIdx] & 1;
                    }
                    for (const msb of [true, false]) {
                        const packed = packBits(bits, msb);
                        lsbHits.push(...inspectLsbBytes(`${name} (${msb ? 'MSB' : 'LSB'})`, packed, extraCribs));
                    }
                };

                if (bpp === 1 || bpp === 2) {
                    extractOrder('Gray/Index-b0', [0]);
                }
                else if (bpp === 3) {
                    extractOrder('RGB-b0', [0, 1, 2]);
                    extractOrder('BGR-b0', [2, 1, 0]);
                    extractOrder('R-b0', [0]);
                    extractOrder('G-b0', [1]);
                    extractOrder('B-b0', [2]);
                }
                else if (bpp === 4) {
                    extractOrder('RGB-b0', [0, 1, 2]);
                    extractOrder('RGBA-b0', [0, 1, 2, 3]);
                    extractOrder('BGR-b0', [2, 1, 0]);
                    extractOrder('R-b0', [0]);
                    extractOrder('G-b0', [1]);
                    extractOrder('B-b0', [2]);
                    extractOrder('A-b0', [3]);
                }
            }
        }
        catch { }
    }

    // 2.6.15: APNG (`acTL` + `fcTL` + `fdAT`) hidden-frame reconstruction, pixel LSB scan & frame-delay timing stego
    let apng = null;
    if (apngActl || apngHiddenFrames.length > 0 || apngFctls.length > 0) {
        const extractedFrames = [];
        const validHidden = apngHiddenFrames.filter(fr => fr.fdatParts.length > 0 && fr.fctl.width > 0 && fr.fctl.height > 0);
        const totalFrames = apngActl?.numFrames ?? (1 + validHidden.length);
        const delaysMs = apngFctls.map(f => f.delayMs);
        if (validHidden.length > 0) {
            anomalies.push(`Animated PNG (APNG) detected: ${totalFrames} total frame(s), including ${validHidden.length} hidden fdAT frame(s) invisible to static PNG viewers!${outDir || repairOut ? '' : ' Pass out_dir="./apng_frames" or repair_out="frame1.png" to extract standalone frame PNGs.'}`);
        }
        // Check binary timing steganography across fcTL delays (2 distinct delay values over >= 8 frames)
        const uniqDelays = [...new Set(delaysMs)].sort((a, b) => a - b);
        if (delaysMs.length >= 8 && uniqDelays.length === 2) {
            for (const zeroVal of uniqDelays) {
                const bits = Uint8Array.from(delaysMs.map(d => (d === zeroVal ? 0 : 1)));
                for (const msb of [true, false]) {
                    const packed = packBits(bits, msb);
                    lsbHits.push(...inspectLsbBytes(`APNG-DelayTiming(${zeroVal}ms=0,${msb ? 'MSB' : 'LSB'})`, packed, extraCribs));
                }
                // 7-bit ASCII check
                if (bits.length >= 28) {
                    let s7 = '';
                    for (let i = 0; i + 7 <= bits.length; i += 7) {
                        let v = 0;
                        for (let k = 0; k < 7; k++) v = (v << 1) | bits[i + k];
                        if (v >= 0x20 && v <= 0x7e) s7 += String.fromCharCode(v);
                        else break;
                    }
                    if (s7.length >= 5) {
                        const fl7 = extractFlags(s7, extraCribs);
                        if (fl7.length || /^[A-Za-z0-9{}_-]+$/.test(s7)) {
                            lsbHits.push({ channel: `APNG-DelayTiming-7bit(${zeroVal}ms=0)`, kind: fl7.length ? 'flag' : 'ascii', detail: s7.slice(0, 200), flags: fl7 });
                        }
                    }
                }
            }
        }

        if (ihdr) {
            for (let idx = 0; idx < validHidden.length; idx++) {
                const fr = validHidden[idx];
                const fw = fr.fctl.width;
                const fh = fr.fctl.height;
                const fdatZlib = Buffer.concat(fr.fdatParts);
                const fIhdr = Buffer.allocUnsafe(13);
                fIhdr.writeUInt32BE(fw, 0);
                fIhdr.writeUInt32BE(fh, 4);
                fIhdr[8] = ihdr.bitDepth;
                fIhdr[9] = ihdr.colorType;
                fIhdr[10] = ihdr.compression;
                fIhdr[11] = ihdr.filter;
                fIhdr[12] = ihdr.interlace;
                const pngParts = [
                    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
                    makePngChunk('IHDR', fIhdr),
                ];
                if (plteData) pngParts.push(makePngChunk('PLTE', plteData));
                if (trnsData) pngParts.push(makePngChunk('tRNS', trnsData));
                pngParts.push(makePngChunk('IDAT', fdatZlib), makePngChunk('IEND', Buffer.alloc(0)));
                const framePng = Buffer.concat(pngParts);

                if (outDir) {
                    fs.mkdirSync(outDir, { recursive: true });
                    const fp = path.join(outDir, `apng_frame_${idx + 1}.png`);
                    fs.writeFileSync(fp, framePng);
                    extractedFrames.push({ frameIndex: idx + 1, width: fw, height: fh, delayMs: fr.fctl.delayMs, path: fp, sha256: sha256Hex(framePng) });
                }
                if (idx === 0 && repairOut && !repairedFile) {
                    fs.mkdirSync(path.dirname(repairOut), { recursive: true });
                    fs.writeFileSync(repairOut, framePng);
                    repairedFile = { path: repairOut, extractedFrom: 'APNG-fdAT-Frame1', width: fw, height: fh, bytes: framePng.length, sha256: sha256Hex(framePng) };
                    if (!outDir) {
                        extractedFrames.push({ frameIndex: 1, width: fw, height: fh, delayMs: fr.fctl.delayMs, path: repairOut, sha256: repairedFile.sha256 });
                    }
                }

                // Inflate & unfilter hidden fdAT scanlines to catch raw/LSB flags inside frame 1..N
                if (ihdr.bitDepth === 8 && ihdr.interlace === 0 && bpp && fw * fh <= 4_000_000) {
                    try {
                        const fRaw = zlib.inflateSync(fdatZlib, { maxOutputLength: 16 * 1024 * 1024 });
                        for (const f of extractFlags(fRaw.toString('latin1'), extraCribs))
                            lsbHits.push({ channel: `APNG-Frame#${idx + 1}-Raw`, kind: 'flag', detail: f, flags: [f] });
                        const fStride = fw * bpp;
                        const fRows = Math.min(fh, Math.floor(fRaw.length / (1 + fStride)));
                        if (fRows > 0) {
                            const fPixels = Buffer.allocUnsafe(fRows * fStride);
                            let fPrev = new Uint8Array(fStride);
                            for (let y = 0; y < fRows; y++) {
                                const rOff = y * (1 + fStride);
                                const ft = fRaw[rOff];
                                const cur = fPixels.subarray(y * fStride, (y + 1) * fStride);
                                for (let x = 0; x < fStride; x++) {
                                    const val = fRaw[rOff + 1 + x];
                                    const left = x >= bpp ? cur[x - bpp] : 0;
                                    const up = fPrev[x];
                                    const upLeft = x >= bpp ? fPrev[x - bpp] : 0;
                                    if (ft === 0) cur[x] = val;
                                    else if (ft === 1) cur[x] = (val + left) & 0xff;
                                    else if (ft === 2) cur[x] = (val + up) & 0xff;
                                    else if (ft === 3) cur[x] = (val + ((left + up) >> 1)) & 0xff;
                                    else if (ft === 4) cur[x] = (val + paethPredictor(left, up, upLeft)) & 0xff;
                                    else cur[x] = val;
                                }
                                fPrev = cur;
                            }
                            for (const f of extractFlags(fPixels.toString('latin1'), extraCribs))
                                lsbHits.push({ channel: `APNG-Frame#${idx + 1}-Pixels`, kind: 'flag', detail: f, flags: [f] });
                            const fMaxP = Math.min(fw * fRows, 32768);
                            const chanOrders = bpp === 4 ? [['RGB-b0', [0, 1, 2]], ['RGBA-b0', [0, 1, 2, 3]], ['R-b0', [0]]]
                                : bpp === 3 ? [['RGB-b0', [0, 1, 2]], ['R-b0', [0]]]
                                    : [['Gray-b0', [0]]];
                            for (const [cName, cIdxList] of chanOrders) {
                                const bits = new Uint8Array(fMaxP * cIdxList.length);
                                let w = 0;
                                for (let p = 0; p < fMaxP; p++) {
                                    const base = p * bpp;
                                    for (const ci of cIdxList) bits[w++] = fPixels[base + ci] & 1;
                                }
                                lsbHits.push(...inspectLsbBytes(`APNG-Frame#${idx + 1}-${cName} (MSB)`, packBits(bits, true), extraCribs));
                            }
                        }
                    }
                    catch { }
                }
            }
        }
        apng = {
            numFrames: totalFrames,
            numPlays: apngActl?.numPlays ?? 0,
            hiddenFrameCount: validHidden.length,
            delaysMs,
            extractedFrames,
        };
    }

    const flags = new Set();
    for (const m of metadata) for (const f of extractFlags(m.value, extraCribs)) flags.add(f);
    if (trailingPreview) for (const f of extractFlags(trailingPreview, extraCribs)) flags.add(f);
    for (const h of lsbHits) for (const f of h.flags || []) flags.add(f);

    return {
        format: 'PNG',
        ihdr,
        ...(apng ? { apng } : {}),
        chunkCount: chunks.length,
        trailingBytes,
        metadata,
        anomalies,
        lsbHits,
        ...(rawPixelContainer ? { rawPixelContainer } : {}),
        ...(shuffleHint ? { shuffleHint } : {}),
        repairedFile,
        flags: [...flags],
    };
}

// ───────────────────────── 2. BMP LSB Inspector ─────────────────────────

function analyzeBmp(buf, { extraCribs = [] } = {}) {
    if (buf.length < 54) throw new Error('Truncated BMP header');
    const pixelOffset = buf.readUInt32LE(10);
    const width = buf.readInt32LE(18);
    const rawHeight = buf.readInt32LE(22);
    const height = Math.abs(rawHeight);
    const bitCount = buf.readUInt16LE(28);
    const compression = buf.readUInt32LE(30);
    const anomalies = [];
    const lsbHits = [];
    const declaredSize = buf.readUInt32LE(2);
    if (buf.length > declaredSize + 4) {
        anomalies.push(`${buf.length - declaredSize} trailing byte(s) after BMP bfSize (${declaredSize}B)`);
    }

    if ((bitCount === 24 || bitCount === 32) && compression === 0 && width > 0 && height > 0 && pixelOffset < buf.length) {
        const bpp = bitCount / 8;
        const rowStride = Math.ceil((width * bpp) / 4) * 4;
        const maxRows = Math.min(height, Math.floor((buf.length - pixelOffset) / rowStride));
        const maxPixels = Math.min(width * maxRows, 65536);

        // Both visual top-to-bottom order and raw bottom-up file storage order are common in CTF BMP LSB!
        for (const [orderTag, topDown] of [['VisualTopDown', true], ['RawFileOrder', false]]) {
            const orderedBytes = [];
            for (let r = 0; r < maxRows && orderedBytes.length / bpp < maxPixels; r++) {
                const fileRow = topDown && rawHeight > 0 ? (height - 1 - r) : r;
                if (fileRow < 0 || fileRow >= maxRows) continue;
                const start = pixelOffset + fileRow * rowStride;
                for (let x = 0; x < width && orderedBytes.length / bpp < maxPixels; x++) {
                    const pOff = start + x * bpp;
                    for (let c = 0; c < bpp; c++) orderedBytes.push(buf[pOff + c]);
                }
            }
            const pCount = Math.floor(orderedBytes.length / bpp);
            for (const [chName, indices] of [['BGR-b0', [0, 1, 2]], ['RGB-b0', [2, 1, 0]], ['B-b0', [0]], ['G-b0', [1]], ['R-b0', [2]]]) {
                const bits = new Uint8Array(pCount * indices.length);
                let w = 0;
                for (let p = 0; p < pCount; p++) {
                    for (const idx of indices) bits[w++] = orderedBytes[p * bpp + idx] & 1;
                }
                const packed = packBits(bits, true);
                lsbHits.push(...inspectLsbBytes(`${orderTag}:${chName}`, packed, extraCribs));
            }
        }
    }

    const flags = new Set();
    if (buf.length > declaredSize) {
        for (const f of extractFlags(buf.subarray(declaredSize).toString('latin1'), extraCribs)) flags.add(f);
    }
    for (const h of lsbHits) for (const f of h.flags || []) flags.add(f);

    return {
        format: 'BMP',
        dimensions: { width, height, bitCount, bottomUp: rawHeight > 0 },
        anomalies,
        lsbHits,
        flags: [...flags],
    };
}

// ───────────────────────── 3. WAV Audio Forensics (LSB + CW Morse Envelope) ─────────────────────────

function analyzeWav(buf, { extraCribs = [] } = {}) {
    if (buf.length < 44) throw new Error('Truncated WAV header');
    let pos = 12;
    let fmt = null;
    let dataSlice = null;
    const anomalies = [];
    const metadata = [];

    while (pos + 8 <= buf.length) {
        const id = buf.subarray(pos, pos + 4).toString('ascii');
        const sz = buf.readUInt32LE(pos + 4);
        const start = pos + 8;
        const end = Math.min(buf.length, start + sz);
        if (id === 'fmt ' && sz >= 16) {
            fmt = {
                audioFormat: buf.readUInt16LE(start),
                channels: buf.readUInt16LE(start + 2),
                sampleRate: buf.readUInt32LE(start + 4),
                bitsPerSample: buf.readUInt16LE(start + 14),
            };
        }
        else if (id === 'data') {
            dataSlice = buf.subarray(start, end);
        }
        else if (id !== 'JUNK' && id !== 'PAD ') {
            const preview = buf.subarray(start, Math.min(end, start + 256)).toString('utf8').replace(/\0+/g, ' ').trim();
            if (preview) metadata.push({ key: `chunk:${id}`, value: preview });
        }
        pos = start + sz + (sz % 2);
    }

    const lsbHits = [];
    let morseDecoded = null;
    let dtmfDecoded = null;

    if (fmt && dataSlice && dataSlice.length >= 32 && fmt.audioFormat === 1) {
        const bytesPerSample = fmt.bitsPerSample / 8;
        if (bytesPerSample === 1 || bytesPerSample === 2) {
            const totalSamples = Math.floor(dataSlice.length / bytesPerSample);
            const takeSamples = Math.min(totalSamples, 131072);
            const bits = new Uint8Array(takeSamples);
            for (let i = 0; i < takeSamples; i++) {
                bits[i] = dataSlice[i * bytesPerSample] & 1; // LSB of 8-bit or 16-bit LE PCM!
            }
            for (const msb of [true, false]) {
                lsbHits.push(...inspectLsbBytes(`WAV-PCM-${fmt.bitsPerSample}b-LSB (${msb ? 'MSB' : 'LSB'})`, packBits(bits, msb), extraCribs));
            }

            // 1.5.0: Goertzel DTMF Touch-Tone Decoder (697/770/852/941 x 1209/1336/1477/1633 Hz)
            const frameCount = Math.floor(dataSlice.length / (bytesPerSample * fmt.channels));
            const frameStride = bytesPerSample * fmt.channels;
            if (fmt.sampleRate >= 4000 && frameCount >= Math.round(fmt.sampleRate * 0.08) && frameCount <= fmt.sampleRate * 300) {
                const dtmfWin = Math.max(64, Math.round(fmt.sampleRate * 0.030)); // 30ms Goertzel window
                const dtmfHop = Math.max(24, Math.round(fmt.sampleRate * 0.010)); // 10ms hop
                const lows = [697, 770, 852, 941];
                const highs = [1209, 1336, 1477, 1633];
                const keyGrid = [['1', '2', '3', 'A'], ['4', '5', '6', 'B'], ['7', '8', '9', 'C'], ['*', '0', '#', 'D']];
                const lowCoeff = lows.map(f => 2 * Math.cos((2 * Math.PI * f) / fmt.sampleRate));
                const highCoeff = highs.map(f => 2 * Math.cos((2 * Math.PI * f) / fmt.sampleRate));
                const frameKeys = [];
                const seg = new Float64Array(dtmfWin);
                for (let start = 0; start + dtmfWin <= frameCount; start += dtmfHop) {
                    let energy = 0;
                    for (let k = 0; k < dtmfWin; k++) {
                        const off = (start + k) * frameStride;
                        const s = bytesPerSample === 2 ? dataSlice.readInt16LE(off) / 32768 : (dataSlice[off] - 128) / 128;
                        seg[k] = s;
                        energy += s * s;
                    }
                    const meanSq = energy / dtmfWin;
                    if (meanSq < 0.002) { frameKeys.push(''); continue; }
                    const goertzelPow = c => {
                        let s1 = 0, s2 = 0;
                        for (let k = 0; k < dtmfWin; k++) {
                            const s0 = seg[k] + c * s1 - s2;
                            s2 = s1; s1 = s0;
                        }
                        return (s1 * s1 + s2 * s2 - c * s1 * s2) / (dtmfWin * dtmfWin);
                    };
                    const lp = lowCoeff.map(goertzelPow);
                    const hp = highCoeff.map(goertzelPow);
                    let bestL = 0, secL = 0, bestH = 0, secH = 0;
                    for (let i = 1; i < 4; i++) {
                        if (lp[i] > lp[bestL]) { secL = lp[bestL]; bestL = i; } else if (lp[i] > secL) secL = lp[i];
                        if (hp[i] > hp[bestH]) { secH = hp[bestH]; bestH = i; } else if (hp[i] > secH) secH = hp[i];
                    }
                    // Dual-tone energy must dominate both sub-groups AND represent >30% of total signal power
                    if (lp[bestL] > Math.max(1e-5, secL * 3.5) && hp[bestH] > Math.max(1e-5, secH * 3.5) && (lp[bestL] + hp[bestH]) * 2 >= meanSq * 0.30) {
                        frameKeys.push(keyGrid[bestL][bestH]);
                    }
                    else {
                        frameKeys.push('');
                    }
                }
                const digits = [];
                let curK = '', run = 0;
                for (const k of [...frameKeys, '']) {
                    if (k === curK) run++;
                    else {
                        if (curK && run >= 3) digits.push(curK); // >= 30ms stable tone
                        curK = k; run = 1;
                    }
                }
                if (digits.length >= 3) {
                    const seqStr = digits.join('');
                    dtmfDecoded = { digits: seqStr, count: digits.length, flags: extractFlags(seqStr, extraCribs) };
                }
            }

            // CW / Beep Audio Morse Envelope Decoder
            const winFrames = Math.max(8, Math.round(fmt.sampleRate * 0.005)); // 5ms RMS window
            const numWins = Math.floor(frameCount / winFrames);
            if (numWins >= 20 && numWins <= 120_000) {
                const rms = new Float32Array(numWins);
                let minRms = Infinity;
                let maxRms = 0;
                for (let w = 0; w < numWins; w++) {
                    let sumSq = 0;
                    const base = w * winFrames * frameStride;
                    for (let f = 0; f < winFrames; f++) {
                        const off = base + f * frameStride;
                        const s = bytesPerSample === 2 ? dataSlice.readInt16LE(off) / 32768 : (dataSlice[off] - 128) / 128;
                        sumSq += s * s;
                    }
                    const v = Math.sqrt(sumSq / winFrames);
                    rms[w] = v;
                    if (v < minRms) minRms = v;
                    if (v > maxRms) maxRms = v;
                }

                if (maxRms > 0.05 && maxRms > minRms * 5) {
                    const thr = minRms + (maxRms - minRms) * 0.35;
                    const runs = [];
                    let curState = rms[0] >= thr;
                    let curLen = 1;
                    for (let w = 1; w < numWins; w++) {
                        const st = rms[w] >= thr;
                        if (st === curState) curLen++;
                        else {
                            runs.push({ on: curState, len: curLen });
                            curState = st;
                            curLen = 1;
                        }
                    }
                    runs.push({ on: curState, len: curLen });

                    const onLens = runs.filter(r => r.on && r.len >= 2).map(r => r.len).sort((a, b) => a - b);
                    if (onLens.length >= 4) {
                        // 2-means cluster split on ON durations into dit vs dah
                        let c1 = onLens[0];
                        let c2 = onLens[onLens.length - 1];
                        for (let iter = 0; iter < 8; iter++) {
                            let s1 = 0, n1 = 0, s2 = 0, n2 = 0;
                            const mid = (c1 + c2) / 2;
                            for (const v of onLens) {
                                if (v <= mid) { s1 += v; n1++; }
                                else { s2 += v; n2++; }
                            }
                            if (n1) c1 = s1 / n1;
                            if (n2) c2 = s2 / n2;
                        }
                        const dit = c1;
                        const splitOn = c2 >= c1 * 2.0 ? (c1 + c2) / 2 : c1 * 2.0;
                        let morse = '';
                        for (const r of runs) {
                            if (r.on) {
                                if (r.len < 2) continue;
                                morse += r.len < splitOn ? '.' : '-';
                            }
                            else {
                                if (!morse) continue;
                                if (r.len >= dit * 5.2) morse += ' / ';
                                else if (r.len >= dit * 2.0) morse += ' ';
                            }
                        }
                        morse = morse.trim().replace(/(?:\s*\/\s*)+$/g, '');
                        const words = morse.split(/\s*\/\s*/).filter(Boolean);
                        let decoded = '';
                        let validChars = 0;
                        let totalChars = 0;
                        for (const w of words) {
                            const letters = w.trim().split(/\s+/).filter(Boolean);
                            const outL = [];
                            for (const l of letters) {
                                totalChars++;
                                if (MORSE_DECODE[l]) { outL.push(MORSE_DECODE[l]); validChars++; }
                                else outL.push('?');
                            }
                            if (outL.length) decoded += (decoded ? ' ' : '') + outL.join('');
                        }
                        if (totalChars >= 3 && validChars / totalChars >= 0.8) {
                            morseDecoded = { morse, plaintext: decoded, flags: extractFlags(decoded, extraCribs) };
                        }
                    }
                }
            }
        }
    }

    const flags = new Set();
    for (const m of metadata) for (const f of extractFlags(m.value, extraCribs)) flags.add(f);
    for (const h of lsbHits) for (const f of h.flags || []) flags.add(f);
    if (morseDecoded) for (const f of morseDecoded.flags) flags.add(f);
    if (dtmfDecoded) for (const f of dtmfDecoded.flags) flags.add(f);

    return {
        format: 'WAV',
        audio: fmt,
        dataBytes: dataSlice?.length ?? 0,
        metadata,
        anomalies,
        lsbHits,
        morseDecoded,
        dtmfDecoded,
        flags: [...flags],
    };
}

// ───────────────────────── 4. ZIP Pseudo-Encryption Detector & Unmasker ─────────────────────────

const COMMON_ZIP_PASSWORDS = [
    'password', '123456', '12345678', '123456789', '1234567890', '000000', '111111', '666666', '888888', '999999',
    'admin', 'root', 'flag', 'ctf', 'dasctf', 'secret', 'zip', 'test', 'pass', 'key', 'qwerty', 'abc123', '654321',
    '112233', '123123', '123321', '5201314', 'iloveyou', 'welcome', 'letmein', 'monkey', 'dragon', 'master',
    'infected', 'malware', 'virus', 'forensics', 'stego', 'misc', 'crypto', 'reverse', 'web', 'pwn',
];

function zipCryptoInitKeys(pwBytes) {
    let k0 = 0x12345678;
    let k1 = 0x23456789;
    let k2 = 0x34567890;
    for (let i = 0; i < pwBytes.length; i++) {
        k0 = (CRC_TABLE[(k0 ^ pwBytes[i]) & 0xff] ^ (k0 >>> 8)) >>> 0;
        k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
        k2 = (CRC_TABLE[(k2 ^ (k1 >>> 24)) & 0xff] ^ (k2 >>> 8)) >>> 0;
    }
    return [k0, k1, k2];
}

function zipCryptoDecryptEntry(payload, pwBytes, checkBytes, method, uncompSize, expectedCrc) {
    if (payload.length < 12) return null;
    let [k0, k1, k2] = zipCryptoInitKeys(pwBytes);
    let lastHdrByte = 0;
    for (let i = 0; i < 12; i++) {
        const t = ((k2 | 2) & 0xffff);
        const stream = (Math.imul(t, t ^ 1) >>> 8) & 0xff;
        const p = payload[i] ^ stream;
        lastHdrByte = p;
        k0 = (CRC_TABLE[(k0 ^ p) & 0xff] ^ (k0 >>> 8)) >>> 0;
        k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
        k2 = (CRC_TABLE[(k2 ^ (k1 >>> 24)) & 0xff] ^ (k2 >>> 8)) >>> 0;
    }
    if (!checkBytes.includes(lastHdrByte)) return null;

    const bodyLen = payload.length - 12;
    const dec = Buffer.allocUnsafe(bodyLen);
    for (let i = 0; i < bodyLen; i++) {
        const t = ((k2 | 2) & 0xffff);
        const stream = (Math.imul(t, t ^ 1) >>> 8) & 0xff;
        const p = payload[12 + i] ^ stream;
        dec[i] = p;
        k0 = (CRC_TABLE[(k0 ^ p) & 0xff] ^ (k0 >>> 8)) >>> 0;
        k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
        k2 = (CRC_TABLE[(k2 ^ (k1 >>> 24)) & 0xff] ^ (k2 >>> 8)) >>> 0;
    }
    try {
        let rawOut = null;
        if (method === 0) rawOut = dec;
        else if (method === 8) rawOut = zlib.inflateRawSync(dec, { maxOutputLength: Math.max(65536, uncompSize + 1024) });
        if (rawOut && rawOut.length === uncompSize && crc32(rawOut) === expectedCrc) {
            return rawOut;
        }
    }
    catch { }
    return null;
}

function buildUnencryptedZip(entriesWithRaw, comment = '') {
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const item of entriesWithRaw) {
        const nameBuf = Buffer.from(item.name, 'utf8');
        const raw = item.raw;
        const crc = crc32(raw);
        const comp = raw.length >= 64 ? zlib.deflateRawSync(raw) : raw;
        const useDeflate = comp.length < raw.length;
        const data = useDeflate ? comp : raw;
        const method = useDeflate ? 8 : 0;

        const loc = Buffer.allocUnsafe(30 + nameBuf.length);
        loc.writeUInt32LE(0x04034b50, 0);
        loc.writeUInt16LE(20, 4);
        loc.writeUInt16LE(0, 6);
        loc.writeUInt16LE(method, 8);
        loc.writeUInt16LE(item.modTime || 0, 10);
        loc.writeUInt16LE(0, 12);
        loc.writeUInt32LE(crc, 14);
        loc.writeUInt32LE(data.length, 18);
        loc.writeUInt32LE(raw.length, 22);
        loc.writeUInt16LE(nameBuf.length, 26);
        loc.writeUInt16LE(0, 28);
        nameBuf.copy(loc, 30);

        const cen = Buffer.allocUnsafe(46 + nameBuf.length);
        cen.writeUInt32LE(0x02014b50, 0);
        cen.writeUInt16LE(20, 4);
        cen.writeUInt16LE(20, 6);
        cen.writeUInt16LE(0, 8);
        cen.writeUInt16LE(method, 10);
        cen.writeUInt16LE(item.modTime || 0, 12);
        cen.writeUInt16LE(0, 14);
        cen.writeUInt32LE(crc, 16);
        cen.writeUInt32LE(data.length, 20);
        cen.writeUInt32LE(raw.length, 24);
        cen.writeUInt16LE(nameBuf.length, 28);
        cen.writeUInt16LE(0, 30);
        cen.writeUInt16LE(0, 32);
        cen.writeUInt16LE(0, 34);
        cen.writeUInt16LE(0, 36);
        cen.writeUInt32LE(0, 38);
        cen.writeUInt32LE(offset, 42);
        nameBuf.copy(cen, 46);

        localParts.push(loc, data);
        centralParts.push(cen);
        offset += loc.length + data.length;
    }
    const cdBuf = Buffer.concat(centralParts);
    const cmtBuf = Buffer.from(comment || '', 'utf8');
    const eocd = Buffer.allocUnsafe(22 + cmtBuf.length);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entriesWithRaw.length, 8);
    eocd.writeUInt16LE(entriesWithRaw.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(cmtBuf.length, 20);
    cmtBuf.copy(eocd, 22);
    return Buffer.concat([...localParts, cdBuf, eocd]);
}

function tryCrackZipCryptoFast(target, hintWords = []) {
    const { payload, checkBytes, method, uncompSize, expectedCrc } = target;
    if (!payload || payload.length < 12 || (method !== 0 && method !== 8) || uncompSize > 2 * 1024 * 1024) return null;

    const testPw = (pw) => {
        const raw = zipCryptoDecryptEntry(payload, Buffer.from(pw, 'utf8'), checkBytes, method, uncompSize, expectedCrc);
        return raw ? { password: pw, raw } : null;
    };

    const seen = new Set();
    for (const w of [...hintWords, ...COMMON_ZIP_PASSWORDS]) {
        if (!w || seen.has(w)) continue;
        seen.add(w);
        const hit = testPw(w);
        if (hit) return hit;
    }

    // YYYYMMDD calendar dates (1970..2030)
    for (let y = 1970; y <= 2030; y++) {
        const ys = String(y);
        for (let m = 1; m <= 12; m++) {
            const ms = m < 10 ? `0${m}` : String(m);
            for (let d = 1; d <= 31; d++) {
                const pw = `${ys}${ms}${d < 10 ? `0${d}` : d}`;
                const hit = testPw(pw);
                if (hit) return hit;
            }
        }
    }

    // 1..5 digit numeric PINs (incl. zero-padded 2..5 digits like 0007, 01234)
    for (let len = 1; len <= 5; len++) {
        const max = 10 ** len;
        for (let n = 0; n < max; n++) {
            const pw = String(n).padStart(len, '0');
            if (seen.has(pw)) continue;
            const hit = testPw(pw);
            if (hit) return hit;
        }
    }
    return null;
}

function analyzeZip(buf, { filePath = '', repairOut = '', extraCribs = [] } = {}) {
    // Locate End of Central Directory (PK\x05\x06) from end
    let eocd = -1;
    const minOff = Math.max(0, buf.length - 65558);
    for (let i = buf.length - 22; i >= minOff; i--) {
        if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error('EOCD signature not found in ZIP archive');

    const totalEntries = buf.readUInt16LE(eocd + 10);
    const cdSize = buf.readUInt32LE(eocd + 12);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    const commentLen = buf.readUInt16LE(eocd + 20);
    const comment = commentLen > 0 ? buf.subarray(eocd + 22, eocd + 22 + commentLen).toString('utf8') : '';

    const entries = [];
    const zipCryptoTargets = [];
    const unencryptedRaws = new Map();
    const extraTexts = [];
    const pseudoOffsets = []; // offsets of 2-byte gpFlag fields to clear bit 0
    const anomalies = [];
    let pos = cdOffset;

    for (let idx = 0; idx < totalEntries && pos + 46 <= buf.length; idx++) {
        if (buf.readUInt32LE(pos) !== 0x02014b50) break;
        const cenFlag = buf.readUInt16LE(pos + 8);
        const method = buf.readUInt16LE(pos + 10);
        const modTime = buf.readUInt16LE(pos + 12);
        const expectedCrc = buf.readUInt32LE(pos + 16);
        const compSize = buf.readUInt32LE(pos + 20);
        const uncompSize = buf.readUInt32LE(pos + 24);
        const nameLen = buf.readUInt16LE(pos + 28);
        const extraLen = buf.readUInt16LE(pos + 30);
        const cmtLen = buf.readUInt16LE(pos + 32);
        const localOff = buf.readUInt32LE(pos + 42);
        const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
        if (extraLen > 0 && pos + 46 + nameLen + extraLen <= buf.length) {
            const exStr = buf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen).toString('latin1');
            const cleanEx = (exStr.match(/[ -~]{5,}/g) ?? []).join(' ');
            if (cleanEx) extraTexts.push(`CenExtra(${name}): ${cleanEx.slice(0, 200)}`);
        }
        if (cmtLen > 0 && pos + 46 + nameLen + extraLen + cmtLen <= buf.length) {
            const eCmt = buf.subarray(pos + 46 + nameLen + extraLen, pos + 46 + nameLen + extraLen + cmtLen).toString('utf8');
            if (eCmt.trim()) extraTexts.push(`EntryComment(${name}): ${eCmt.trim().slice(0, 200)}`);
        }

        let locFlag = 0;
        let isPseudoEncrypted = false;
        let encryptionScheme = 'none';
        let zipCryptoCheckByte = null;
        let extractedPreview = '';

        if (localOff + 30 <= buf.length && buf.readUInt32LE(localOff) === 0x04034b50) {
            locFlag = buf.readUInt16LE(localOff + 6);
            const locModTime = buf.readUInt16LE(localOff + 10) || modTime;
            const locNameLen = buf.readUInt16LE(localOff + 26);
            const locExtraLen = buf.readUInt16LE(localOff + 28);
            const dataStart = localOff + 30 + locNameLen + locExtraLen;
            const payload = buf.subarray(dataStart, Math.min(buf.length, dataStart + compSize));
            if (locExtraLen > 0 && localOff + 30 + locNameLen + locExtraLen <= buf.length) {
                const lexStr = buf.subarray(localOff + 30 + locNameLen, localOff + 30 + locNameLen + locExtraLen).toString('latin1');
                const cleanLex = (lexStr.match(/[ -~]{5,}/g) ?? []).join(' ');
                if (cleanLex) extraTexts.push(`LocExtra(${name}): ${cleanLex.slice(0, 200)}`);
            }

            const anyEncBit = (cenFlag & 1) !== 0 || (locFlag & 1) !== 0;
            if (!anyEncBit && compSize > 0 && uncompSize <= 65536) {
                try {
                    const rawOut = method === 0 ? payload : (method === 8 ? zlib.inflateRawSync(payload, { maxOutputLength: 65536 }) : null);
                    if (rawOut && rawOut.length === uncompSize) {
                        unencryptedRaws.set(entries.length, rawOut);
                        if (!rawOut.subarray(0, 256).includes(0)) {
                            extractedPreview = rawOut.subarray(0, 512).toString('utf8');
                        }
                    }
                }
                catch { }
            }
            if (anyEncBit && compSize > 0 && uncompSize <= 8 * 1024 * 1024) {
                // Verify whether payload actually decompresses & matches CRC32 WITHOUT a 12-byte PKZIP encryption header!
                try {
                    let rawOut = null;
                    if (method === 0 && payload.length === uncompSize) rawOut = payload;
                    else if (method === 8) rawOut = zlib.inflateRawSync(payload, { maxOutputLength: 8 * 1024 * 1024 });
                    if (rawOut && rawOut.length === uncompSize && crc32(rawOut) === expectedCrc) {
                        isPseudoEncrypted = true;
                        encryptionScheme = 'pseudo';
                        pseudoOffsets.push(pos + 8, localOff + 6);
                        extractedPreview = rawOut.subarray(0, 512).toString('utf8');
                        anomalies.push(`ZIP Pseudo-Encryption confirmed on "${name}" (cenFlag=0x${cenFlag.toString(16)}, locFlag=0x${locFlag.toString(16)}, unencrypted payload CRC32 0x${expectedCrc.toString(16)} verified!)`);
                    }
                }
                catch { }
                if (!isPseudoEncrypted && (cenFlag & 1) !== 0 && (locFlag & 1) === 0) {
                    isPseudoEncrypted = true;
                    encryptionScheme = 'pseudo';
                    pseudoOffsets.push(pos + 8);
                    anomalies.push(`ZIP CenFlag Pseudo-Encryption on "${name}" (cenFlag bit0=1, locFlag bit0=0)`);
                }
            }
            if (anyEncBit && !isPseudoEncrypted) {
                if (method === 99) {
                    encryptionScheme = 'winzip-aes';
                }
                else {
                    encryptionScheme = 'zipcrypto';
                    const usesDataDesc = (locFlag & 0x08) !== 0;
                    const crcChk = (expectedCrc >>> 24) & 0xff;
                    const timeChk = (locModTime >>> 8) & 0xff;
                    const checkVal = usesDataDesc ? timeChk : crcChk;
                    zipCryptoCheckByte = `0x${checkVal.toString(16).padStart(2, '0')} (${usesDataDesc ? 'from modTime>>8 because bit3 data-descriptor is set' : 'from crc32>>24'})`;
                    zipCryptoTargets.push({
                        entryIdx: entries.length,
                        name,
                        payload,
                        checkBytes: [...new Set([checkVal, crcChk, timeChk])],
                        method,
                        uncompSize,
                        expectedCrc,
                        modTime: locModTime,
                    });
                    if (uncompSize >= 1 && uncompSize <= 7) {
                        anomalies.push(`Encrypted small entry "${name}" (${uncompSize}B, CRC=0x${expectedCrc.toString(16).padStart(8, '0')}): solvable directly via FastScan(action="crc32")!`);
                    }
                }
            }
        }

        entries.push({
            name,
            method,
            modTime,
            crc32: `0x${expectedCrc.toString(16).padStart(8, '0')}`,
            compSize,
            uncompSize,
            encryptedBit: Boolean((cenFlag & 1) || (locFlag & 1)),
            pseudoEncrypted: isPseudoEncrypted,
            encryptionScheme,
            ...(zipCryptoCheckByte ? { zipCryptoCheckByte } : {}),
            preview: extractedPreview.slice(0, 240),
        });
        pos += 46 + nameLen + extraLen + cmtLen;
    }

    // 2.1.0: Instant ZipCrypto recovery for 1..5 digit PINs, YYYYMMDD dates, comment/filename hints & common passwords!
    let crackedPassword = null;
    const decryptedEntries = new Map();
    if (zipCryptoTargets.length > 0) {
        const smallest = [...zipCryptoTargets].sort((a, b) => a.uncompSize - b.uncompSize)[0];
        const stem = filePath ? path.basename(filePath, path.extname(filePath)) : '';
        const hintWords = [
            stem,
            ...entries.map(e => path.basename(e.name, path.extname(e.name))),
            ...(comment.match(/[A-Za-z0-9_!@#$%^&*.-]{2,32}/g) ?? []),
            ...extraCribs,
        ].filter(Boolean);
        const cracked = tryCrackZipCryptoFast(smallest, hintWords);
        if (cracked) {
            crackedPassword = cracked.password;
            anomalies.push(`ZipCrypto Weak/Numeric/Date Password Cracked Instantly: password="${crackedPassword}" (verified via CRC32 on "${smallest.name}")!`);
            const pwBytes = Buffer.from(crackedPassword, 'utf8');
            for (const tgt of zipCryptoTargets) {
                const decRaw = tgt === smallest
                    ? cracked.raw
                    : zipCryptoDecryptEntry(tgt.payload, pwBytes, tgt.checkBytes, tgt.method, tgt.uncompSize, tgt.expectedCrc);
                if (decRaw) {
                    decryptedEntries.set(tgt.entryIdx, decRaw);
                    entries[tgt.entryIdx].crackedPassword = crackedPassword;
                    entries[tgt.entryIdx].preview = decRaw.subarray(0, 320).toString('utf8').slice(0, 240);
                }
            }
        }
    }

    let repairedFile = null;
    if (repairOut && pseudoOffsets.length > 0) {
        const patched = Buffer.from(buf);
        for (const off of pseudoOffsets) {
            const f = patched.readUInt16LE(off);
            patched.writeUInt16LE(f & ~1, off);
        }
        fs.mkdirSync(path.dirname(repairOut), { recursive: true });
        fs.writeFileSync(repairOut, patched);
        repairedFile = { path: repairOut, clearedEntries: entries.filter(e => e.pseudoEncrypted).length, sha256: sha256Hex(patched) };
    }
    else if (repairOut && crackedPassword && decryptedEntries.size > 0) {
        const rebuiltList = [];
        for (let i = 0; i < entries.length; i++) {
            const raw = decryptedEntries.get(i) ?? unencryptedRaws.get(i);
            if (raw) rebuiltList.push({ name: entries[i].name, raw, modTime: entries[i].modTime });
        }
        if (rebuiltList.length > 0) {
            const cleanZip = buildUnencryptedZip(rebuiltList, comment);
            fs.mkdirSync(path.dirname(repairOut), { recursive: true });
            fs.writeFileSync(repairOut, cleanZip);
            repairedFile = { path: repairOut, decryptedEntries: decryptedEntries.size, password: crackedPassword, sha256: sha256Hex(cleanZip) };
        }
    }

    const flags = new Set(extractFlags(comment, extraCribs));
    for (const ex of extraTexts) {
        for (const f of extractFlags(ex, extraCribs)) flags.add(f);
    }
    for (const e of entries) {
        for (const f of extractFlags(e.name, extraCribs)) flags.add(f);
        if (e.preview) for (const f of extractFlags(e.preview, extraCribs)) flags.add(f);
    }
    for (const decRaw of decryptedEntries.values()) {
        for (const f of extractFlags(decRaw.toString('latin1'), extraCribs)) flags.add(f);
    }

    const metadata = extraTexts.slice(0, 12).map((t, i) => ({ key: `ZIP:Extra#${i + 1}`, value: t }));
    if (crackedPassword) {
        metadata.unshift({ key: 'ZIP:CrackedPassword', value: crackedPassword });
    }

    return {
        format: 'ZIP',
        entryCount: entries.length,
        comment: comment.slice(0, 500),
        ...(crackedPassword ? { crackedPassword } : {}),
        cdSize,
        entries: entries.slice(0, 80),
        ...(metadata.length ? { metadata } : {}),
        anomalies,
        repairedFile,
        flags: [...flags],
    };
}

// ───────────────────────── 5. Pure-Node PNG Encoder, WAV STFT Spectrogram, Polyglot Carver & Stroke Plotter ─────────────────────────

function makePngChunk(typeAscii, dataBuf) {
    const typeBuf = Buffer.from(typeAscii, 'ascii');
    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32BE(dataBuf.length, 0);
    const crcInput = Buffer.concat([typeBuf, dataBuf]);
    const crcBuf = Buffer.allocUnsafe(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

export function encodeRgbPng(width, height, rgbBytes) {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.allocUnsafe(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // 8-bit
    ihdr[9] = 2; // Truecolor RGB
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const stride = width * 3;
    const rawScanlines = Buffer.allocUnsafe((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const dstOff = y * (stride + 1);
        rawScanlines[dstOff] = 0; // Filter None
        rgbBytes.copy(rawScanlines, dstOff + 1, y * stride, (y + 1) * stride);
    }
    const idat = zlib.deflateSync(rawScanlines, { level: 6 });
    return Buffer.concat([
        sig,
        makePngChunk('IHDR', ihdr),
        makePngChunk('IDAT', idat),
        makePngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function fftRadix2(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            [re[i], re[j]] = [re[j], re[i]];
            [im[i], im[j]] = [im[j], im[i]];
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        const wlenRe = Math.cos(ang);
        const wlenIm = Math.sin(ang);
        const half = len >> 1;
        for (let i = 0; i < n; i += len) {
            let wRe = 1;
            let wIm = 0;
            for (let j = 0; j < half; j++) {
                const uRe = re[i + j];
                const uIm = im[i + j];
                const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
                const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
                re[i + j] = uRe + vRe;
                im[i + j] = uIm + vIm;
                re[i + j + half] = uRe - vRe;
                im[i + j + half] = uIm - vIm;
                const nextWRe = wRe * wlenRe - wIm * wlenIm;
                wIm = wRe * wlenIm + wIm * wlenRe;
                wRe = nextWRe;
            }
        }
    }
}

function magmaColor(t) {
    const v = Math.max(0, Math.min(1, t));
    // High-contrast dark-navy -> purple -> orange -> bright white-yellow LUT for crisp spectrogram glyphs
    if (v < 0.25) {
        const u = v / 0.25;
        return [Math.round(12 + 68 * u), Math.round(10 + 14 * u), Math.round(36 + 96 * u)];
    }
    if (v < 0.55) {
        const u = (v - 0.25) / 0.30;
        return [Math.round(80 + 125 * u), Math.round(24 + 38 * u), Math.round(132 - 22 * u)];
    }
    if (v < 0.82) {
        const u = (v - 0.55) / 0.27;
        return [Math.round(205 + 48 * u), Math.round(62 + 128 * u), Math.round(110 - 75 * u)];
    }
    const u = (v - 0.82) / 0.18;
    return [255, Math.round(190 + 65 * u), Math.round(35 + 215 * u)];
}

export function renderWavSpectrogram(buf, { outPng, fftSize = 1024, minHz = 0, maxHz = 0, zoomTiles = 0 } = {}) {
    if (!outPng) throw new Error('renderWavSpectrogram requires outPng path');
    if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
        throw new Error('Input file is not a RIFF/WAVE audio file');
    }
    let pos = 12;
    let fmt = null;
    let dataSlice = null;
    while (pos + 8 <= buf.length) {
        const id = buf.subarray(pos, pos + 4).toString('ascii');
        const sz = buf.readUInt32LE(pos + 4);
        const body = buf.subarray(pos + 8, Math.min(buf.length, pos + 8 + sz));
        if (id === 'fmt ' && body.length >= 16) {
            fmt = {
                audioFormat: body.readUInt16LE(0),
                channels: body.readUInt16LE(2),
                sampleRate: body.readUInt32LE(4),
                bitsPerSample: body.readUInt16LE(14),
            };
        }
        else if (id === 'data') {
            dataSlice = body;
        }
        pos += 8 + sz + (sz & 1);
    }
    if (!fmt || !dataSlice) throw new Error('WAV missing fmt or data chunk');
    const bytesPerSample = Math.max(1, Math.floor(fmt.bitsPerSample / 8));
    const frameStride = bytesPerSample * Math.max(1, fmt.channels);
    const totalFrames = Math.floor(dataSlice.length / frameStride);
    if (totalFrames < 64) throw new Error('WAV audio too short for spectrogram');

    const samples = new Float64Array(totalFrames);
    for (let i = 0; i < totalFrames; i++) {
        const off = i * frameStride;
        if (fmt.bitsPerSample === 8) samples[i] = (dataSlice[off] - 128) / 128;
        else if (fmt.bitsPerSample === 16) samples[i] = dataSlice.readInt16LE(off) / 32768;
        else if (fmt.bitsPerSample === 24) {
            const v = dataSlice[off] | (dataSlice[off + 1] << 8) | (dataSlice[off + 2] << 16);
            samples[i] = ((v & 0x800000) ? (v | ~0xffffff) : v) / 8388608;
        }
        else if (fmt.bitsPerSample === 32 && fmt.audioFormat === 3) samples[i] = dataSlice.readFloatLE(off);
        else if (fmt.bitsPerSample === 32) samples[i] = dataSlice.readInt32LE(off) / 2147483648;
    }

    let N = 1024;
    for (const cand of [256, 512, 1024, 2048, 4096]) {
        if (cand === fftSize) N = cand;
    }
    if (totalFrames < N) N = 256;
    const halfBins = N >> 1;
    const nyquist = fmt.sampleRate / 2;
    const loHz = Math.max(0, Number(minHz) || 0);
    const hiHz = (Number(maxHz) > loHz && Number(maxHz) <= nyquist) ? Number(maxHz) : nyquist;
    const binLo = Math.max(0, Math.floor((loHz / nyquist) * halfBins));
    const binHi = Math.min(halfBins - 1, Math.max(binLo + 8, Math.ceil((hiHz / nyquist) * halfBins)));
    const binSpan = binHi - binLo + 1;

    const nTiles = Math.max(0, Math.min(8, Number(zoomTiles) || 0));
    const maxColsCap = nTiles >= 2 ? 1200 * nTiles : 1400;
    const targetCols = Math.min(maxColsCap, Math.max(160, Math.floor(totalFrames / (N >> 2))));
    const hop = Math.max(1, Math.floor(Math.max(1, totalFrames - N) / Math.max(1, targetCols - 1)));
    const cols = Math.min(maxColsCap, Math.max(1, Math.floor((totalFrames - N) / hop) + 1));
    const rows = Math.min(512, Math.max(240, binSpan));

    const hann = new Float64Array(N);
    for (let i = 0; i < N; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));

    const dbGrid = new Float32Array(cols * binSpan);
    let maxDb = -140;
    const bandEnergy = new Float64Array(halfBins);
    const re = new Float64Array(N);
    const im = new Float64Array(N);

    for (let col = 0; col < cols; col++) {
        const start = col * hop;
        for (let i = 0; i < N; i++) {
            re[i] = (samples[start + i] || 0) * hann[i];
            im[i] = 0;
        }
        fftRadix2(re, im);
        for (let b = binLo; b <= binHi; b++) {
            const mag = Math.hypot(re[b], im[b]) / N;
            bandEnergy[b] += mag;
            const db = 20 * Math.log10(mag + 1e-10);
            dbGrid[col * binSpan + (b - binLo)] = db;
            if (db > maxDb) maxDb = db;
        }
    }

    // 1.7.0: Adaptive dynamic range for wideband buzz spectrograms (e.g. UTCTF2020 spectogram where brightness modulation sits on top of broadband buzz)
    const sampleStep = Math.max(1, Math.floor(dbGrid.length / 8192));
    const sampledDbs = [];
    for (let i = 0; i < dbGrid.length; i += sampleStep) sampledDbs.push(dbGrid[i]);
    sampledDbs.sort((a, b) => a - b);
    const p55 = sampledDbs[Math.floor(sampledDbs.length * 0.55)] ?? (maxDb - 72);
    const p997 = sampledDbs[Math.min(sampledDbs.length - 1, Math.floor(sampledDbs.length * 0.997))] ?? maxDb;
    const widebandBuzz = (p997 - p55) > 2 && (maxDb - p55) < 28;
    const effMaxDb = widebandBuzz ? p997 + 0.5 : maxDb;
    const effMinDb = widebandBuzz ? p55 - 3 : (maxDb - 72);
    const dbRange = Math.max(6, effMaxDb - effMinDb);

    const rgb = Buffer.allocUnsafe(cols * rows * 3);
    for (let y = 0; y < rows; y++) {
        // y=0 is top (hiHz), y=rows-1 is bottom (loHz)
        const frac = 1 - y / Math.max(1, rows - 1);
        const bIdx = Math.min(binSpan - 1, Math.max(0, Math.round(frac * (binSpan - 1))));
        for (let x = 0; x < cols; x++) {
            const db = dbGrid[x * binSpan + bIdx];
            const norm = (db - effMinDb) / dbRange;
            const [r, g, b] = magmaColor(norm);
            const p = (y * cols + x) * 3;
            rgb[p] = r;
            rgb[p + 1] = g;
            rgb[p + 2] = b;
        }
    }

    // Find top 3 dominant frequency peaks
    const peaks = [];
    for (let b = 2; b < halfBins - 2; b++) {
        if (bandEnergy[b] > bandEnergy[b - 1] && bandEnergy[b] >= bandEnergy[b + 1] && bandEnergy[b] > 0) {
            peaks.push({ hz: Math.round((b * nyquist) / halfBins), energy: bandEnergy[b] });
        }
    }
    peaks.sort((a, b) => b.energy - a.energy);

    const pngBuf = encodeRgbPng(cols, rows, rgb);
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    fs.writeFileSync(outPng, pngBuf);

    const tilePngs = [];
    if (nTiles >= 2 && cols >= nTiles * 32) {
        const stem = outPng.replace(/\.png$/i, '');
        const tileW = Math.ceil(cols / nTiles);
        for (let t = 0; t < nTiles; t++) {
            const x0 = t * tileW;
            const x1 = Math.min(cols, x0 + tileW);
            const w = x1 - x0;
            if (w <= 0) break;
            const scale = 2;
            const zw = w * scale, zh = rows * scale;
            const zRgb = Buffer.allocUnsafe(zw * zh * 3);
            for (let zy = 0; zy < zh; zy++) {
                const sy = Math.min(rows - 1, zy >> 1);
                for (let zx = 0; zx < zw; zx++) {
                    const sx = x0 + Math.min(w - 1, zx >> 1);
                    const sp = (sy * cols + sx) * 3;
                    const dp = (zy * zw + zx) * 3;
                    zRgb[dp] = rgb[sp]; zRgb[dp + 1] = rgb[sp + 1]; zRgb[dp + 2] = rgb[sp + 2];
                }
            }
            const tPath = `${stem}.tile${t + 1}.png`;
            fs.writeFileSync(tPath, encodeRgbPng(zw, zh, zRgb));
            tilePngs.push(tPath);
        }
    }

    return {
        format: 'WAV_SPECTROGRAM',
        audio: fmt,
        durationSec: Number((totalFrames / fmt.sampleRate).toFixed(2)),
        bandHz: [Math.round((binLo * nyquist) / halfBins), Math.round((binHi * nyquist) / halfBins)],
        contrastMode: widebandBuzz ? 'adaptive-percentile' : 'standard-72dB',
        dimensions: { width: cols, height: rows },
        dominantPeaksHz: peaks.slice(0, 5).map(p => p.hz),
        outPng,
        ...(tilePngs.length ? { tilePngs } : {}),
        pngBytes: pngBuf.length,
        sha256: sha256Hex(pngBuf),
    };
}

export function carvePolyglot(buf, { outDir = '', extraCribs = [] } = {}) {
    const findings = [];
    const carvedFiles = [];
    const flags = new Set(extractFlags(buf.toString('latin1'), extraCribs));

    // 1. Check JPEG EOI & APP13 (Photoshop 8BIM resource blocks)
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
        let p = 2;
        let firstEoi = -1;
        while (p + 1 < buf.length) {
            if (buf[p] !== 0xff) { p++; continue; }
            while (p < buf.length && buf[p] === 0xff) p++;
            if (p >= buf.length) break;
            const marker = buf[p++];
            if (marker === 0xd9) {
                firstEoi = p;
                break;
            }
            if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
            if (p + 2 > buf.length) break;
            const segLen = buf.readUInt16BE(p);
            if (segLen < 2 || p + segLen > buf.length) break;
            if (marker === 0xed && segLen > 16) {
                const seg = buf.subarray(p + 2, p + segLen);
                findings.push({ offset: p - 2, kind: 'JPEG_APP13_8BIM', size: segLen, detail: `Photoshop APP13 segment (${segLen}B)` });
            }
            if (marker === 0xda) {
                // Entropy-coded scan: scan forward for unescaped FF D9
                let s = p + segLen;
                while (s + 1 < buf.length) {
                    if (buf[s] === 0xff && buf[s + 1] === 0xd9) {
                        firstEoi = s + 2;
                        break;
                    }
                    s++;
                }
                break;
            }
            p += segLen;
        }
        if (firstEoi > 0 && firstEoi < buf.length) {
            const trailLen = buf.length - firstEoi;
            findings.push({
                offset: firstEoi,
                hexOffset: '0x' + firstEoi.toString(16),
                kind: 'JPEG_TRAILING_DATA',
                size: trailLen,
                detail: `${trailLen} bytes appended after JPEG EOI (head=0x${buf.subarray(firstEoi, Math.min(buf.length, firstEoi + 16)).toString('hex')})`,
            });
            // Scan 8BIM blocks inside trailing region (like bluetrace/yuji.jpg!)
            let bPos = firstEoi;
            let bimCount = 0;
            while (bPos + 12 <= buf.length && bimCount < 30) {
                const idx = buf.indexOf('8BIM', bPos, 'ascii');
                if (idx < 0 || idx + 12 > buf.length) break;
                const resId = buf.readUInt16BE(idx + 4);
                const pascalLen = buf[idx + 6];
                const namePad = (pascalLen + 1 + 1) & ~1;
                if (idx + 6 + namePad + 4 > buf.length) break;
                const dataSz = buf.readUInt32BE(idx + 6 + namePad);
                const dataOff = idx + 6 + namePad + 4;
                if (dataOff + dataSz > buf.length) break;
                const preview = buf.subarray(dataOff, Math.min(dataOff + dataSz, dataOff + 80)).toString('latin1').replace(/[^\x20-\x7e]/g, '.');
                findings.push({
                    offset: idx,
                    hexOffset: '0x' + idx.toString(16),
                    kind: `8BIM_0x${resId.toString(16).padStart(4, '0')}`,
                    size: dataSz,
                    detail: `Photoshop 8BIM id=0x${resId.toString(16).padStart(4, '0')} (${dataSz}B): "${preview}"`,
                });
                bimCount++;
                bPos = dataOff + dataSz + (dataSz & 1);
            }
        }
    }

    // 2. Scan embedded container signatures beyond offset 0
    const sigs = [
        { ext: 'zip', name: 'ZIP', magic: Buffer.from([0x50, 0x4b, 0x03, 0x04]) },
        { ext: 'png', name: 'PNG', magic: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
        { ext: 'rar', name: 'RAR', magic: Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]) },
        { ext: '7z', name: '7Z', magic: Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) },
        { ext: 'pdf', name: 'PDF', magic: Buffer.from('%PDF-', 'ascii') },
        { ext: 'gz', name: 'GZIP', magic: Buffer.from([0x1f, 0x8b, 0x08]) },
    ];

    const carveCandidates = [];
    for (const s of sigs) {
        let searchFrom = 4;
        while (searchFrom < buf.length && carveCandidates.length < 24) {
            const idx = buf.indexOf(s.magic, searchFrom);
            if (idx < 0) break;
            searchFrom = idx + s.magic.length;
            // Basic sanity filter for GZIP / ZIP to avoid false 3-byte hits
            if (s.ext === 'zip' && idx + 30 <= buf.length) {
                const ver = buf.readUInt16LE(idx + 4);
                const method = buf.readUInt16LE(idx + 8);
                const nlen = buf.readUInt16LE(idx + 26);
                if (ver > 100 || ![0, 8, 9, 12, 14, 99].includes(method) || nlen === 0 || nlen > 512) continue;
            }
            if (s.ext === 'gz' && idx + 10 <= buf.length) {
                if (buf[idx + 3] > 0x1f) continue;
            }
            carveCandidates.push({ offset: idx, ...s });
        }
    }
    carveCandidates.sort((a, b) => a.offset - b.offset);

    // Deduplicate overlapping ZIP local headers belonging to the same appended ZIP archive
    const filteredCarves = [];
    let skipZipUntil = -1;
    for (const c of carveCandidates) {
        if (c.ext === 'zip' && c.offset < skipZipUntil) continue;
        if (c.ext === 'zip') {
            // Find EOCD after c.offset
            let endPos = buf.length;
            for (let i = buf.length - 22; i >= c.offset; i--) {
                if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
                    const cmt = buf.readUInt16LE(i + 20);
                    endPos = Math.min(buf.length, i + 22 + cmt);
                    break;
                }
            }
            skipZipUntil = endPos;
            filteredCarves.push({ ...c, endOffset: endPos });
        }
        else if (c.ext === 'png') {
            const iend = buf.indexOf(Buffer.from('IEND\xae\x42\x60\x82', 'binary'), c.offset + 8);
            const endPos = iend > 0 ? iend + 8 : buf.length;
            filteredCarves.push({ ...c, endOffset: endPos });
        }
        else {
            filteredCarves.push({ ...c, endOffset: buf.length });
        }
    }

    if (outDir && filteredCarves.length) {
        fs.mkdirSync(outDir, { recursive: true });
    }

    for (let i = 0; i < filteredCarves.length; i++) {
        const c = filteredCarves[i];
        const slice = buf.subarray(c.offset, c.endOffset);
        findings.push({
            offset: c.offset,
            hexOffset: '0x' + c.offset.toString(16),
            kind: `EMBEDDED_${c.name}`,
            size: slice.length,
            detail: `Embedded ${c.name} container @ 0x${c.offset.toString(16)} (${slice.length} bytes)`,
        });
        if (outDir) {
            const outFile = path.join(outDir, `carved_${i}_0x${c.offset.toString(16)}.${c.ext}`);
            fs.writeFileSync(outFile, slice);
            carvedFiles.push({ path: outFile, kind: c.name, offset: c.offset, size: slice.length, sha256: sha256Hex(slice) });
        }
    }

    return {
        format: 'POLYGLOT_CARVE',
        findings,
        carvedFiles,
        flags: [...flags],
    };
}

export function renderStrokePath(text, { outPng, width = 1000, height = 360, flipY = true } = {}) {
    if (!outPng) throw new Error('renderStrokePath requires outPng path');
    const segments = []; // [x0, y0, x1, y1]
    let curX = 0, curY = 0, hasPos = false, penDown = false;

    const lines = String(text || '').split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(';') || line.startsWith('#') || line.startsWith('//')) {
            penDown = false;
            continue;
        }
        // G-code support (G0/G00 rapid move = pen up, G1/G01 linear move = pen down unless Z > 0)
        if (/^[GM]\d+/i.test(line)) {
            const gMatch = /^G0*(\d+)/i.exec(line);
            const xm = /X([+-]?\d+(?:\.\d+)?)/i.exec(line);
            const ym = /Y([+-]?\d+(?:\.\d+)?)/i.exec(line);
            const zm = /Z([+-]?\d+(?:\.\d+)?)/i.exec(line);
            if (zm) penDown = Number(zm[1]) <= 0;
            else if (gMatch) penDown = Number(gMatch[1]) === 1 || Number(gMatch[1]) === 2 || Number(gMatch[1]) === 3;
            const nx = xm ? Number(xm[1]) : curX;
            const ny = ym ? Number(ym[1]) : curY;
            if (xm || ym) {
                if (hasPos && penDown) segments.push([curX, curY, nx, ny]);
                curX = nx; curY = ny; hasPos = true;
            }
            continue;
        }
        // SVG path commands (M / L / m / l / Z)
        if (/^[MLHVZmlhvz][\s\d.,+-]+/.test(line)) {
            const tokens = line.match(/[MLZmlz]|[+-]?\d+(?:\.\d+)?/g) || [];
            let cmd = 'M';
            let subStart = [0, 0];
            for (let i = 0; i < tokens.length;) {
                if (/^[A-Za-z]$/.test(tokens[i])) {
                    cmd = tokens[i++];
                    if (cmd === 'Z' || cmd === 'z') {
                        if (hasPos) segments.push([curX, curY, subStart[0], subStart[1]]);
                        curX = subStart[0]; curY = subStart[1];
                    }
                    continue;
                }
                if (i + 1 >= tokens.length) break;
                const v1 = Number(tokens[i++]);
                const v2 = Number(tokens[i++]);
                if (cmd === 'M') { curX = v1; curY = v2; subStart = [curX, curY]; hasPos = true; cmd = 'L'; }
                else if (cmd === 'm') { curX += v1; curY += v2; subStart = [curX, curY]; hasPos = true; cmd = 'l'; }
                else if (cmd === 'L') { if (hasPos) segments.push([curX, curY, v1, v2]); curX = v1; curY = v2; hasPos = true; }
                else if (cmd === 'l') { const nx = curX + v1, ny = curY + v2; if (hasPos) segments.push([curX, curY, nx, ny]); curX = nx; curY = ny; hasPos = true; }
            }
            continue;
        }
        if (/pen\s*up|penup|move/i.test(line) && !/\d/.test(line)) {
            penDown = false;
            continue;
        }
        const nums = (line.match(/[+-]?\d+(?:\.\d+)?/g) || []).map(Number);
        if (nums.length >= 4 && /line|seg/i.test(line)) {
            segments.push([nums[0], nums[1], nums[2], nums[3]]);
            curX = nums[2]; curY = nums[3]; hasPos = true;
        }
        else if (nums.length >= 2) {
            const [nx, ny] = nums;
            const down = nums.length >= 3 ? nums[2] > 0 : penDown;
            if (hasPos && down) segments.push([curX, curY, nx, ny]);
            curX = nx; curY = ny; hasPos = true;
            penDown = nums.length >= 3 ? nums[2] > 0 : true;
        }
    }

    if (!segments.length) throw new Error('No drawable coordinate segments, G-code moves, or SVG path commands found');

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x0, y0, x1, y1] of segments) {
        if (x0 < minX) minX = x0; if (x1 < minX) minX = x1;
        if (x0 > maxX) maxX = x0; if (x1 > maxX) maxX = x1;
        if (y0 < minY) minY = y0; if (y1 < minY) minY = y1;
        if (y0 > maxY) maxY = y0; if (y1 > maxY) maxY = y1;
    }
    const spanX = Math.max(1e-6, maxX - minX);
    const spanY = Math.max(1e-6, maxY - minY);
    const pad = 24;
    const w = Math.max(160, Math.min(2400, Number(width) || 1000));
    const h = Math.max(120, Math.min(1600, Number(height) || Math.round(((w - pad * 2) * (spanY / spanX)) + pad * 2)));
    const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);

    const rgb = Buffer.alloc(w * h * 3, 14); // Dark slate background
    const putDot = (px, py) => {
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                const xx = px + dx, yy = py + dy;
                if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
                const off = (yy * w + xx) * 3;
                const val = (dx === 0 && dy === 0) ? 255 : 190;
                if (rgb[off] < val) { rgb[off] = val; rgb[off + 1] = val; rgb[off + 2] = val; }
            }
        }
    };

    for (const [x0, y0, x1, y1] of segments) {
        let px0 = Math.round(pad + (x0 - minX) * scale);
        let px1 = Math.round(pad + (x1 - minX) * scale);
        let py0 = Math.round(pad + (flipY ? (maxY - y0) : (y0 - minY)) * scale);
        let py1 = Math.round(pad + (flipY ? (maxY - y1) : (y1 - minY)) * scale);
        const steps = Math.max(1, Math.hypot(px1 - px0, py1 - py0) * 1.5);
        for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            putDot(Math.round(px0 + (px1 - px0) * t), Math.round(py0 + (py1 - py0) * t));
        }
    }

    const pngBuf = encodeRgbPng(w, h, rgb);
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    fs.writeFileSync(outPng, pngBuf);

    return {
        format: 'STROKE_PLOT',
        segmentCount: segments.length,
        bounds: { minX, maxX, minY, maxY },
        dimensions: { width: w, height: h },
        outPng,
        pngBytes: pngBuf.length,
        sha256: sha256Hex(pngBuf),
    };
}

// ───────────────────────── 6. StegoMedia 3.0: 2D-FFT Blind Watermark, WAV Waveform Bitstream & PDF Stego ─────────────────────────

function decodeImagePixels(buf) {
    // 1. 8-bit non-interlaced PNG (ColorType 0, 2, 3, 4, 6)
    if (buf.length >= 33 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        let pos = 8;
        let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
        let plte = null;
        const idat = [];
        while (pos + 12 <= buf.length) {
            const len = buf.readUInt32BE(pos);
            const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
            const data = buf.subarray(pos + 8, Math.min(buf.length, pos + 8 + len));
            if (type === 'IHDR' && data.length >= 13) {
                width = data.readUInt32BE(0);
                height = data.readUInt32BE(4);
                bitDepth = data[8];
                colorType = data[9];
                interlace = data[12];
                const storedCrc = buf.readUInt32BE(pos + 8 + len);
                const calcCrc = crc32(buf.subarray(pos + 4, pos + 8 + len));
                if (storedCrc !== calcCrc) {
                    const rec = bruteForcePngDimensions(width, height, data.subarray(8, 13), storedCrc);
                    if (rec) { width = rec.width; height = rec.height; }
                }
            }
            else if (type === 'PLTE') plte = data;
            else if (type === 'IDAT') idat.push(data);
            else if (type === 'IEND') break;
            pos += 12 + len;
        }
        const bppMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
        const bpp = bppMap[colorType];
        if (!bpp || bitDepth !== 8 || interlace !== 0 || width <= 0 || height <= 0 || width * height > 16_000_000) {
            throw new Error(`Unsupported PNG pixel format for 2D analysis (${width}x${height}, bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`);
        }
        const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: 64 * 1024 * 1024 });
        const stride = width * bpp;
        const rows = Math.min(height, Math.floor(raw.length / (1 + stride)));
        const unfilt = new Uint8Array(rows * stride);
        let prevRow = new Uint8Array(stride);
        for (let y = 0; y < rows; y++) {
            const rowOff = y * (1 + stride);
            const ftype = raw[rowOff];
            const cur = unfilt.subarray(y * stride, (y + 1) * stride);
            for (let x = 0; x < stride; x++) {
                const val = raw[rowOff + 1 + x];
                const left = x >= bpp ? cur[x - bpp] : 0;
                const up = prevRow[x];
                const upLeft = x >= bpp ? prevRow[x - bpp] : 0;
                if (ftype === 0) cur[x] = val;
                else if (ftype === 1) cur[x] = (val + left) & 0xff;
                else if (ftype === 2) cur[x] = (val + up) & 0xff;
                else if (ftype === 3) cur[x] = (val + ((left + up) >> 1)) & 0xff;
                else if (ftype === 4) cur[x] = (val + paethPredictor(left, up, upLeft)) & 0xff;
                else cur[x] = val;
            }
            prevRow = cur;
        }
        const rgb = new Uint8Array(width * rows * 3);
        const gray = new Float64Array(width * rows);
        for (let i = 0; i < width * rows; i++) {
            let r = 0, g = 0, b = 0;
            if (colorType === 0 || colorType === 4) {
                r = g = b = unfilt[i * bpp];
            }
            else if (colorType === 3) {
                const idx = unfilt[i] * 3;
                if (plte && idx + 2 < plte.length) { r = plte[idx]; g = plte[idx + 1]; b = plte[idx + 2]; }
                else { r = g = b = unfilt[i]; }
            }
            else {
                r = unfilt[i * bpp];
                g = unfilt[i * bpp + 1];
                b = unfilt[i * bpp + 2];
            }
            rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
            gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        }
        return { width, height: rows, rgb, gray };
    }

    // 2. 24/32-bit uncompressed BMP
    if (buf.length >= 54 && buf[0] === 0x42 && buf[1] === 0x4d) {
        const pixelOffset = buf.readUInt32LE(10);
        const width = buf.readInt32LE(18);
        const rawHeight = buf.readInt32LE(22);
        const height = Math.abs(rawHeight);
        const bitCount = buf.readUInt16LE(28);
        const bpp = bitCount / 8;
        if ((bitCount !== 24 && bitCount !== 32) || width <= 0 || height <= 0) {
            throw new Error(`Unsupported BMP format (${width}x${height}, ${bitCount}-bit)`);
        }
        const rowStride = Math.ceil((width * bpp) / 4) * 4;
        const rows = Math.min(height, Math.floor((buf.length - pixelOffset) / rowStride));
        const rgb = new Uint8Array(width * rows * 3);
        const gray = new Float64Array(width * rows);
        for (let y = 0; y < rows; y++) {
            const fileRow = rawHeight > 0 ? (rows - 1 - y) : y;
            const start = pixelOffset + fileRow * rowStride;
            for (let x = 0; x < width; x++) {
                const off = start + x * bpp;
                const b = buf[off], g = buf[off + 1], r = buf[off + 2];
                const dst = y * width + x;
                rgb[dst * 3] = r; rgb[dst * 3 + 1] = g; rgb[dst * 3 + 2] = b;
                gray[dst] = 0.299 * r + 0.587 * g + 0.114 * b;
            }
        }
        return { width, height: rows, rgb, gray };
    }

    throw new Error('Blind watermark pixel decoder supports 8-bit PNG and 24/32-bit BMP (convert JPEG via ffmpeg -i in.jpg out.png if needed)');
}

function choosePow2Dim(v) {
    let p = 64;
    while (p < v && p < 512) p <<= 1;
    return p;
}

function compute2dFftGrid(gray, srcW, srcH, W, H) {
    const re = new Float64Array(W * H);
    const im = new Float64Array(W * H);
    for (let y = 0; y < H; y++) {
        const sy = Math.min(srcH - 1, Math.floor((y * srcH) / H));
        for (let x = 0; x < W; x++) {
            const sx = Math.min(srcW - 1, Math.floor((x * srcW) / W));
            re[y * W + x] = gray[sy * srcW + sx];
        }
    }
    const rowRe = new Float64Array(W);
    const rowIm = new Float64Array(W);
    for (let y = 0; y < H; y++) {
        const off = y * W;
        for (let x = 0; x < W; x++) { rowRe[x] = re[off + x]; rowIm[x] = 0; }
        fftRadix2(rowRe, rowIm);
        for (let x = 0; x < W; x++) { re[off + x] = rowRe[x]; im[off + x] = rowIm[x]; }
    }
    const colRe = new Float64Array(H);
    const colIm = new Float64Array(H);
    for (let x = 0; x < W; x++) {
        for (let y = 0; y < H; y++) { colRe[y] = re[y * W + x]; colIm[y] = im[y * W + x]; }
        fftRadix2(colRe, colIm);
        for (let y = 0; y < H; y++) { re[y * W + x] = colRe[y]; im[y * W + x] = colIm[y]; }
    }
    return { re, im };
}

// CPython 3.x compatible MT19937 `random.Random(seed).shuffle` permutation generator for Chishaxie BlindWaterMark!
function pythonRandomPermutation(length, seedInt) {
    const N = 624;
    const mt = new Uint32Array(N);
    mt[0] = 19650218 >>> 0;
    for (let mti = 1; mti < N; mti++) {
        mt[mti] = (Math.imul(1812433253, mt[mti - 1] ^ (mt[mti - 1] >>> 30)) + mti) >>> 0;
    }
    let absSeed = BigInt(Math.abs(Math.trunc(Number(seedInt) || 0)));
    const key = [];
    if (absSeed === 0n) key.push(0);
    while (absSeed > 0n) {
        key.push(Number(absSeed & 0xffffffffn) >>> 0);
        absSeed >>= 32n;
    }
    let i = 1, j = 0;
    for (let k = Math.max(N, key.length); k > 0; k--) {
        mt[i] = ((mt[i] ^ Math.imul(mt[i - 1] ^ (mt[i - 1] >>> 30), 1664525)) + key[j] + j) >>> 0;
        i++; j++;
        if (i >= N) { mt[0] = mt[N - 1]; i = 1; }
        if (j >= key.length) j = 0;
    }
    for (let k = N - 1; k > 0; k--) {
        mt[i] = ((mt[i] ^ Math.imul(mt[i - 1] ^ (mt[i - 1] >>> 30), 1566083941)) - i) >>> 0;
        i++;
        if (i >= N) { mt[0] = mt[N - 1]; i = 1; }
    }
    mt[0] = 0x80000000 >>> 0;
    let idx = N;

    const genU32 = () => {
        if (idx >= N) {
            for (let kk = 0; kk < N; kk++) {
                const y = ((mt[kk] & 0x80000000) | (mt[(kk + 1) % N] & 0x7fffffff)) >>> 0;
                mt[kk] = (mt[(kk + 397) % N] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0)) >>> 0;
            }
            idx = 0;
        }
        let y = mt[idx++];
        y ^= y >>> 11;
        y ^= (y << 7) & 0x9d2c5680;
        y ^= (y << 15) & 0xefc60000;
        y ^= y >>> 18;
        return y >>> 0;
    };

    const randBelow = (n) => {
        if (n <= 1) return 0;
        const k = 32 - Math.clz32(n - 1);
        for (;;) {
            const r = genU32() >>> (32 - k);
            if (r < n) return r;
        }
    };

    const arr = Array.from({ length }, (_, k) => k);
    for (let cur = length - 1; cur >= 1; cur--) {
        const pick = randBelow(cur + 1);
        const tmp = arr[cur];
        arr[cur] = arr[pick];
        arr[pick] = tmp;
    }
    return arr;
}

function normalizeGridToRgb(vals, w, h) {
    const sorted = Float64Array.from(vals).sort();
    const lo = sorted[Math.floor(sorted.length * 0.02)] ?? 0;
    const hi = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.996))] ?? 1;
    const span = Math.max(1e-9, hi - lo);
    const rgb = Buffer.allocUnsafe(w * h * 3);
    for (let i = 0; i < w * h; i++) {
        const v = Math.max(0, Math.min(255, Math.round(((vals[i] - lo) / span) * 255)));
        rgb[i * 3] = v; rgb[i * 3 + 1] = v; rgb[i * 3 + 2] = v;
    }
    return rgb;
}

export function analyzeBlindWatermark(buf1, { buf2 = null, outPng, seed = 20160930 } = {}) {
    if (!outPng) throw new Error('analyzeBlindWatermark requires outPng path');
    const img1 = decodeImagePixels(buf1);

    // Single-image mode: 2D-FFT fftshift log-magnitude spectrum (reveals frequency-domain text watermarks!)
    if (!buf2) {
        const W = choosePow2Dim(img1.width);
        const H = choosePow2Dim(img1.height);
        const { re, im } = compute2dFftGrid(img1.gray, img1.width, img1.height, W, H);
        const mag = new Float64Array(W * H);
        const halfW = W >> 1, halfH = H >> 1;
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const sx = (x + halfW) % W;
                const sy = (y + halfH) % H;
                // Attenuate DC 3x3 spike at center so surrounding watermark glyphs normalize cleanly
                const isDc = Math.abs(sx - halfW) <= 1 && Math.abs(sy - halfH) <= 1;
                mag[sy * W + sx] = isDc ? 0 : Math.log1p(Math.hypot(re[y * W + x], im[y * W + x]));
            }
        }
        const rgb = normalizeGridToRgb(mag, W, H);
        const pngBuf = encodeRgbPng(W, H, rgb);
        fs.mkdirSync(path.dirname(outPng), { recursive: true });
        fs.writeFileSync(outPng, pngBuf);
        return {
            format: 'BLIND_WATERMARK_FFT_SPECTRUM',
            mode: 'single_image_fft2d',
            sourceDimensions: { width: img1.width, height: img1.height },
            outputDimensions: { width: W, height: H },
            outPng,
            pngBytes: pngBuf.length,
            sha256: sha256Hex(pngBuf),
        };
    }

    // Dual-image mode: Spatial Diff/XOR + 2D-FFT Spectral Difference + Python-seed Unshuffled BWM!
    const img2 = decodeImagePixels(buf2);
    const minW = Math.min(img1.width, img2.width);
    const minH = Math.min(img1.height, img2.height);
    let diffNonZero = 0;
    const spatialDiff = new Float64Array(minW * minH);
    for (let y = 0; y < minH; y++) {
        for (let x = 0; x < minW; x++) {
            const p1 = (y * img1.width + x) * 3;
            const p2 = (y * img2.width + x) * 3;
            const d = Math.abs(img2.rgb[p2] - img1.rgb[p1]) + Math.abs(img2.rgb[p2 + 1] - img1.rgb[p1 + 1]) + Math.abs(img2.rgb[p2 + 2] - img1.rgb[p1 + 2]);
            if (d > 0) diffNonZero++;
            spatialDiff[y * minW + x] = d;
        }
    }

    const W = choosePow2Dim(minW);
    const H = choosePow2Dim(minH);
    const f1 = compute2dFftGrid(img1.gray, img1.width, img1.height, W, H);
    const f2 = compute2dFftGrid(img2.gray, img2.width, img2.height, W, H);
    const halfH = H >> 1;
    const halfW = W >> 1;

    // Shifted spectral difference (for unshuffled frequency watermarks)
    const specDiff = new Float64Array(W * halfH);
    // Unshifted upper-half complex difference unshuffled via CPython MT19937 seed (Chishaxie bwm.py!)
    const rawHalfDiff = new Float64Array(W * halfH);
    for (let y = 0; y < halfH; y++) {
        for (let x = 0; x < W; x++) {
            rawHalfDiff[y * W + x] = Math.hypot(f2.re[y * W + x] - f1.re[y * W + x], f2.im[y * W + x] - f1.im[y * W + x]);
            const sy = (y + halfH) % H;
            const sx = (x + halfW) % W;
            specDiff[y * W + x] = Math.hypot(f2.re[sy * W + sx] - f1.re[sy * W + sx], f2.im[sy * W + sx] - f1.im[sy * W + sx]);
        }
    }

    const rowPerm = pythonRandomPermutation(halfH, seed);
    const colPerm = pythonRandomPermutation(W, seed);
    const unshuffled = new Float64Array(W * halfH);
    for (let y = 0; y < halfH; y++) {
        for (let x = 0; x < W; x++) {
            unshuffled[rowPerm[y] * W + colPerm[x]] = rawHalfDiff[y * W + x];
        }
    }

    // Stack 3 clean panels vertically (1: Spatial Diff/XOR resampled to W x halfH, 2: Direct FFT Diff, 3: Seed-Unshuffled BWM)
    const spatialResampled = new Float64Array(W * halfH);
    for (let y = 0; y < halfH; y++) {
        const sy = Math.min(minH - 1, Math.floor((y * minH) / halfH));
        for (let x = 0; x < W; x++) {
            const sx = Math.min(minW - 1, Math.floor((x * minW) / W));
            spatialResampled[y * W + x] = spatialDiff[sy * minW + sx];
        }
    }
    const pSpatial = normalizeGridToRgb(spatialResampled, W, halfH);
    const pSpec = normalizeGridToRgb(specDiff, W, halfH);
    const pBwm = normalizeGridToRgb(unshuffled, W, halfH);
    const sep = Buffer.alloc(W * 2 * 3, 60);
    const combinedRgb = Buffer.concat([pSpatial, sep, pSpec, sep, pBwm]);
    const totalH = halfH * 3 + 4;
    const pngBuf = encodeRgbPng(W, totalH, combinedRgb);
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    fs.writeFileSync(outPng, pngBuf);

    return {
        format: 'BLIND_WATERMARK_DUAL_RECOVERY',
        mode: 'dual_image_spatial_and_fft_bwm',
        seed,
        differingSpatialPixels: diffNonZero,
        panels: ['Top: Spatial Pixel Diff/XOR', 'Middle: Direct 2D-FFT Spectral Diff', `Bottom: CPython MT19937(seed=${seed}) Unshuffled BlindWaterMark`],
        outputDimensions: { width: W, height: totalH },
        outPng,
        pngBytes: pngBuf.length,
        sha256: sha256Hex(pngBuf),
    };
}

function tryBitsToAsciiCandidates(bits, label, extraCribs = []) {
    const out = [];
    for (const invert of [false, true]) {
        const eff = invert ? bits.map(b => b ^ 1) : bits;
        for (const width of [8, 7]) {
            for (let off = 0; off < width && off + width * 4 <= eff.length; off++) {
                let s = '';
                let printable = 0;
                let total = 0;
                for (let p = off; p + width <= eff.length && total < 256; p += width) {
                    let v = 0;
                    for (let k = 0; k < width; k++) v = (v << 1) | (eff[p + k] & 1);
                    total++;
                    if (v >= 0x20 && v <= 0x7e) { s += String.fromCharCode(v); printable++; }
                    else if (v === 0x0a || v === 0x0d) { s += ' '; printable++; }
                    else s += '.';
                }
                if (total >= 4 && printable / total >= 0.85 && /[A-Za-z0-9{}_]{4,}/.test(s)) {
                    out.push({
                        encoding: `${label}:${width}bit${invert ? ':inv' : ''}:off${off}`,
                        text: s.trim(),
                        flags: extractFlags(s, extraCribs),
                    });
                }
            }
        }
    }
    return out;
}

export function renderWavWaveform(buf, { outPng, extraCribs = [] } = {}) {
    if (!outPng) throw new Error('renderWavWaveform requires outPng path');
    if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
        throw new Error('Input file is not a RIFF/WAVE audio file');
    }
    let pos = 12, fmt = null, dataSlice = null;
    while (pos + 8 <= buf.length) {
        const id = buf.subarray(pos, pos + 4).toString('ascii');
        const sz = buf.readUInt32LE(pos + 4);
        const body = buf.subarray(pos + 8, Math.min(buf.length, pos + 8 + sz));
        if (id === 'fmt ' && body.length >= 16) {
            fmt = { audioFormat: body.readUInt16LE(0), channels: body.readUInt16LE(2), sampleRate: body.readUInt32LE(4), bitsPerSample: body.readUInt16LE(14) };
        }
        else if (id === 'data') dataSlice = body;
        pos += 8 + sz + (sz & 1);
    }
    if (!fmt || !dataSlice) throw new Error('WAV missing fmt or data chunk');
    const bytesPerSample = Math.max(1, Math.floor(fmt.bitsPerSample / 8));
    const stride = bytesPerSample * Math.max(1, fmt.channels);
    const totalFrames = Math.floor(dataSlice.length / stride);
    if (totalFrames < 8) throw new Error('WAV too short for waveform analysis');

    const samples = new Float64Array(totalFrames);
    for (let i = 0; i < totalFrames; i++) {
        const off = i * stride;
        if (fmt.bitsPerSample === 8) samples[i] = (dataSlice[off] - 128) / 128;
        else if (fmt.bitsPerSample === 16) samples[i] = dataSlice.readInt16LE(off) / 32768;
        else if (fmt.bitsPerSample === 24) {
            const v = dataSlice[off] | (dataSlice[off + 1] << 8) | (dataSlice[off + 2] << 16);
            samples[i] = ((v & 0x800000) ? (v | ~0xffffff) : v) / 8388608;
        }
        else if (fmt.bitsPerSample === 32 && fmt.audioFormat === 3) samples[i] = dataSlice.readFloatLE(off);
        else samples[i] = dataSlice.readInt32LE(off) / 2147483648;
    }

    // Render 1200x300 crisp amplitude waveform PNG
    const W = 1200, H = 300;
    const rgb = Buffer.alloc(W * H * 3, 16);
    const midY = H >> 1;
    for (let x = 0; x < W; x++) {
        const axis = (midY * W + x) * 3;
        rgb[axis] = 55; rgb[axis + 1] = 65; rgb[axis + 2] = 80;
        const s0 = Math.floor((x * totalFrames) / W);
        const s1 = Math.max(s0 + 1, Math.floor(((x + 1) * totalFrames) / W));
        let lo = 1, hi = -1;
        for (let i = s0; i < s1 && i < totalFrames; i++) {
            const v = Math.max(-1, Math.min(1, samples[i]));
            if (v < lo) lo = v;
            if (v > hi) hi = v;
        }
        const yTop = Math.max(4, Math.min(H - 5, Math.round(midY - hi * (midY - 12))));
        const yBot = Math.max(4, Math.min(H - 5, Math.round(midY - lo * (midY - 12))));
        for (let y = Math.min(yTop, yBot); y <= Math.max(yTop, yBot); y++) {
            const off = (y * W + x) * 3;
            rgb[off] = 45; rgb[off + 1] = 225; rgb[off + 2] = 255;
        }
    }
    const pngBuf = encodeRgbPng(W, H, rgb);
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    fs.writeFileSync(outPng, pngBuf);

    // Decode square-wave / OOK / bipolar amplitude bitstreams!
    const decodedCandidates = [];
    // Pass A: Bipolar square wave (sign > 0 vs sign <= 0 run-length quantized by shortest symbol duration)
    const signRuns = [];
    let curBit = samples[0] >= 0 ? 1 : 0;
    let curLen = 1;
    for (let i = 1; i < totalFrames; i++) {
        const b = samples[i] >= 0 ? 1 : 0;
        if (b === curBit) curLen++;
        else { signRuns.push({ b: curBit, len: curLen }); curBit = b; curLen = 1; }
    }
    signRuns.push({ b: curBit, len: curLen });

    // Also Pass B: Envelope OOK (high amplitude vs low amplitude in short 2ms windows)
    const win = Math.max(1, Math.round(fmt.sampleRate * 0.002));
    const nWin = Math.floor(totalFrames / win);
    const envRuns = [];
    if (nWin >= 16) {
        const env = new Float64Array(nWin);
        let maxE = 0, minE = Infinity;
        for (let w = 0; w < nWin; w++) {
            let peak = 0;
            for (let k = 0; k < win; k++) peak = Math.max(peak, Math.abs(samples[w * win + k]));
            env[w] = peak;
            if (peak > maxE) maxE = peak;
            if (peak < minE) minE = peak;
        }
        if (maxE > 0.05 && maxE > minE * 2.5) {
            const thr = (maxE + minE) / 2;
            let eb = env[0] >= thr ? 1 : 0, el = 1;
            for (let w = 1; w < nWin; w++) {
                const nb = env[w] >= thr ? 1 : 0;
                if (nb === eb) el++;
                else { envRuns.push({ b: eb, len: el }); eb = nb; el = 1; }
            }
            envRuns.push({ b: eb, len: el });
        }
    }

    for (const [label, runs] of [['BipolarSign', signRuns], ['AmplitudeOOK', envRuns]]) {
        const nonTrivial = runs.filter(r => r.len >= 2);
        if (nonTrivial.length < 16 || nonTrivial.length > 20_000) continue;
        const sortedLens = nonTrivial.map(r => r.len).sort((a, b) => a - b);
        const unit = sortedLens[Math.floor(sortedLens.length * 0.15)] || sortedLens[0];
        if (unit <= 0) continue;
        const bits = [];
        for (const r of nonTrivial) {
            const count = Math.max(1, Math.min(32, Math.round(r.len / unit)));
            for (let k = 0; k < count; k++) bits.push(r.b);
        }
        decodedCandidates.push(...tryBitsToAsciiCandidates(bits, label, extraCribs));
        // Manchester differential check (pair of half-bits `01`->1, `10`->0)
        for (const phase of [0, 1]) {
            const manBits = [];
            for (let p = phase; p + 1 < bits.length; p += 2) {
                if (bits[p] === 0 && bits[p + 1] === 1) manBits.push(1);
                else if (bits[p] === 1 && bits[p + 1] === 0) manBits.push(0);
            }
            if (manBits.length >= 32) {
                decodedCandidates.push(...tryBitsToAsciiCandidates(manBits, `${label}:Manchester(p${phase})`, extraCribs));
            }
        }
    }

    const flags = [...new Set(decodedCandidates.flatMap(c => c.flags || []))];
    return {
        format: 'WAV_WAVEFORM',
        audio: fmt,
        durationSec: Number((totalFrames / fmt.sampleRate).toFixed(3)),
        dimensions: { width: W, height: H },
        decodedCandidates: decodedCandidates.slice(0, 8),
        flags,
        outPng,
        pngBytes: pngBuf.length,
        sha256: sha256Hex(pngBuf),
    };
}

function unescapePdfLiteral(str) {
    let out = '';
    for (let i = 0; i < str.length; i++) {
        if (str[i] !== '\\') { out += str[i]; continue; }
        i++;
        if (i >= str.length) break;
        const c = str[i];
        if (c === 'n') out += '\n';
        else if (c === 'r') out += '\r';
        else if (c === 't') out += '\t';
        else if (c === 'b') out += '\b';
        else if (c === 'f') out += '\f';
        else if (c >= '0' && c <= '7') {
            let oct = c;
            if (str[i + 1] >= '0' && str[i + 1] <= '7') oct += str[++i];
            if (str[i + 1] >= '0' && str[i + 1] <= '7') oct += str[++i];
            out += String.fromCharCode(parseInt(oct, 8));
        }
        else out += c;
    }
    return out;
}

function extractTextFromPdfTjExpr(expr) {
    const parts = [];
    for (const m of expr.matchAll(/\((?:\\.|[^\\)])*\)|<([0-9a-fA-F\s]+)>/g)) {
        if (m[1] !== undefined) {
            const hex = m[1].replace(/\s+/g, '');
            const padded = hex.length % 2 === 1 ? hex + '0' : hex;
            const b = Buffer.from(padded, 'hex');
            parts.push(b.length >= 2 && b[0] === 0xfe && b[1] === 0xff ? b.subarray(2).swap16().toString('utf16le') : b.toString('latin1'));
        }
        else {
            parts.push(unescapePdfLiteral(m[0].slice(1, -1)));
        }
    }
    return parts.join('');
}

export function analyzePdfStego(buf, { outDir = '', extraCribs = [] } = {}) {
    const rawLatin = buf.toString('latin1');
    const findings = [];
    const hiddenTexts = [];
    const metadata = [];
    const flags = new Set(extractFlags(rawLatin, extraCribs));

    // 1. Extract /Info dictionary & /JavaScript strings
    for (const m of rawLatin.matchAll(/\/(Title|Author|Subject|Keywords|Creator|Producer|JS|JavaScript)\s*(\((?:\\.|[^\\)])*\)|<[0-9a-fA-F\s]+>)/g)) {
        const val = extractTextFromPdfTjExpr(m[2]).trim();
        if (val) {
            metadata.push({ key: m[1], value: val.slice(0, 500) });
            for (const f of extractFlags(val, extraCribs)) flags.add(f);
        }
    }

    // 2. Inflate all PDF streams & audit hidden text operators (3 Tr, white 1 1 1 rg / 1 g, tiny <=1.5pt Tf, off-page Td/Tm)
    let searchPos = 0;
    let streamIdx = 0;
    const allStreamText = [];
    while (searchPos < rawLatin.length && streamIdx < 200) {
        const sIdx = rawLatin.indexOf('stream', searchPos);
        if (sIdx < 0) break;
        // Must be preceded by `>>` or whitespace and followed by `\r\n` or `\n`
        const after = rawLatin.slice(sIdx + 6, sIdx + 8);
        if (!after.startsWith('\n') && !after.startsWith('\r\n')) {
            searchPos = sIdx + 6;
            continue;
        }
        const dataStart = sIdx + 6 + (after.startsWith('\r\n') ? 2 : 1);
        const eIdx = rawLatin.indexOf('endstream', dataStart);
        if (eIdx < 0) break;
        let dataEnd = eIdx;
        if (buf[dataEnd - 1] === 0x0a) dataEnd--;
        if (buf[dataEnd - 1] === 0x0d) dataEnd--;
        const dictHeader = rawLatin.slice(Math.max(0, sIdx - 320), sIdx);
        const rawSlice = buf.subarray(dataStart, Math.max(dataStart, dataEnd));
        streamIdx++;
        searchPos = eIdx + 9;

        let decoded = rawSlice;
        if (/\/FlateDecode\b/.test(dictHeader) && rawSlice.length > 2) {
            try { decoded = zlib.inflateSync(rawSlice, { maxOutputLength: 16 * 1024 * 1024 }); }
            catch {
                try { decoded = zlib.inflateRawSync(rawSlice, { maxOutputLength: 16 * 1024 * 1024 }); }
                catch { continue; }
            }
        }
        const stText = decoded.toString('latin1');
        allStreamText.push(stText);
        for (const f of extractFlags(stText, extraCribs)) flags.add(f);

        // Parse PDF content stream operators line-by-line / token-by-token
        if (/\bBT\b/.test(stText)) {
            let renderMode = 0;
            let whiteFill = false;
            let fontSize = 12;
            const opRe = /(?:([+-]?\d+(?:\.\d+)?)\s+Tr\b)|(?:([01](?:\.\d+)?)\s+([01](?:\.\d+)?)\s+([01](?:\.\d+)?)\s+rg\b)|(?:([01](?:\.\d+)?)\s+g\b)|(?:\/[^\s/]+\s+([+-]?\d+(?:\.\d+)?)\s+Tf\b)|(\[(?:\\.|[^\]])*\]\s*TJ|\((?:\\.|[^\\)])*\)\s*(?:Tj|'|")|<[0-9a-fA-F\s]+>\s*Tj)/g;
            for (const om of stText.matchAll(opRe)) {
                if (om[1] !== undefined) renderMode = Number(om[1]);
                else if (om[2] !== undefined) whiteFill = Number(om[2]) >= 0.98 && Number(om[3]) >= 0.98 && Number(om[4]) >= 0.98;
                else if (om[5] !== undefined) whiteFill = Number(om[5]) >= 0.98;
                else if (om[6] !== undefined) fontSize = Math.abs(Number(om[6]));
                else if (om[7] !== undefined) {
                    const txt = extractTextFromPdfTjExpr(om[7]);
                    if (!txt) continue;
                    const reasons = [];
                    if (renderMode === 3 || renderMode === 7) reasons.push(`Invisible renderMode (${renderMode} Tr)`);
                    if (whiteFill) reasons.push('White-on-white fill (1 1 1 rg / 1 g)');
                    if (fontSize <= 1.5) reasons.push(`Microscopic font (${fontSize}pt Tf)`);
                    if (reasons.length) {
                        hiddenTexts.push({ stream: streamIdx, reason: reasons.join(', '), text: txt });
                        for (const f of extractFlags(txt, extraCribs)) flags.add(f);
                    }
                    else {
                        allStreamText.push(txt);
                        for (const f of extractFlags(txt, extraCribs)) flags.add(f);
                    }
                }
            }
        }
    }

    if (hiddenTexts.length) {
        const joinedHidden = hiddenTexts.map(h => h.text).join('');
        for (const f of extractFlags(joinedHidden, extraCribs)) flags.add(f);
        findings.push({
            kind: 'PDF_HIDDEN_TEXT',
            count: hiddenTexts.length,
            detail: `${hiddenTexts[0].reason}: "${joinedHidden.slice(0, 240)}"`,
        });
    }

    // 3. Trailing space/tab whitespace steganography (wbStego / snow style) in raw PDF lines or inflated streams
    const wsBits = [];
    for (const line of `${rawLatin}\n${allStreamText.join('\n')}`.split(/\r?\n/)) {
        const m = /([ \t]+)$/.exec(line);
        if (m && m[1].length >= 1) {
            for (const ch of m[1]) wsBits.push(ch === '\t' ? 1 : 0);
        }
    }
    const wsDecoded = wsBits.length >= 32 ? tryBitsToAsciiCandidates(wsBits, 'PDF-TrailingWhitespace', extraCribs) : [];
    for (const w of wsDecoded) {
        findings.push({ kind: 'PDF_WHITESPACE_STEGO', detail: `${w.encoding}: "${w.text.slice(0, 200)}"` });
        for (const f of w.flags || []) flags.add(f);
    }

    // 4. Polyglot / trailing bytes after %%EOF
    const poly = carvePolyglot(buf, { outDir, extraCribs });
    for (const pf of poly.findings) findings.push(pf);
    for (const f of poly.flags) flags.add(f);

    return {
        format: 'PDF',
        streamCount: streamIdx,
        metadata,
        hiddenTexts: hiddenTexts.slice(0, 40),
        whitespaceCandidates: wsDecoded.slice(0, 6),
        findings,
        anomalies: findings.map(f => f.detail || f.kind),
        carvedFiles: poly.carvedFiles,
        flags: [...flags],
    };
}

// ───────────────────────── 7. Pure-Node Audio SSTV Decoder (Robot36/72, Martin1/2, Scottie1/2, PD120) ─────────────────────────

const SSTV_MODES = {
    robot36: { vis: 8, width: 320, height: 240, lineMs: 150.0, syncMs: 9.0, porchMs: 3.0, yMs: 88.0, sepMs: 6.0, uvMs: 44.0, color: 'yuv420' },
    robot72: { vis: 12, width: 320, height: 240, lineMs: 300.0, syncMs: 9.0, porchMs: 3.0, yMs: 138.0, sepMs: 6.0, uvMs: 69.0, color: 'yuv422' },
    martin1: { vis: 44, width: 320, height: 256, lineMs: 446.446, syncMs: 4.862, porchMs: 0.572, chMs: 146.432, sepMs: 0.572, color: 'gbr' },
    martin2: { vis: 40, width: 320, height: 256, lineMs: 226.798, syncMs: 4.862, porchMs: 0.572, chMs: 73.216, sepMs: 0.572, color: 'gbr' },
    scottie1: { vis: 60, width: 320, height: 256, lineMs: 428.22, syncMs: 9.0, porchMs: 1.5, chMs: 138.24, sepMs: 1.5, color: 'scottie_gbr' },
    scottie2: { vis: 56, width: 320, height: 256, lineMs: 277.692, syncMs: 9.0, porchMs: 1.5, chMs: 88.064, sepMs: 1.5, color: 'scottie_gbr' },
    pd120: { vis: 95, width: 640, height: 496, lineMs: 508.48, syncMs: 20.0, porchMs: 2.08, yMs: 121.6, uvMs: 121.6, color: 'pd120' },
};

function ifftRadix2(re, im) {
    const n = re.length;
    for (let i = 0; i < n; i++) im[i] = -im[i];
    fftRadix2(re, im);
    for (let i = 0; i < n; i++) {
        re[i] /= n;
        im[i] = -im[i] / n;
    }
}

function estimateInstFreqHz(samples, sampleRate) {
    // Decimate high sample rates down to ~8..12 kHz for crisp 1100..2300 Hz analytic Hilbert demodulation
    const decim = Math.max(1, Math.floor(sampleRate / 9600));
    const nDec = Math.floor(samples.length / decim);
    const dec = new Float64Array(nDec);
    const fs = sampleRate / decim;
    for (let i = 0; i < nDec; i++) {
        let s = 0;
        for (let k = 0; k < decim; k++) s += samples[i * decim + k];
        dec[i] = s / decim;
    }

    // Overlap-save Hilbert transform in blocks of N = 4096 (keep middle 2048 valid samples)
    const N = 4096, valid = 2048, pad = 1024;
    const zRe = new Float64Array(nDec);
    const zIm = new Float64Array(nDec);
    const bRe = new Float64Array(N);
    const bIm = new Float64Array(N);
    for (let outPos = 0; outPos < nDec; outPos += valid) {
        const inStart = outPos - pad;
        for (let i = 0; i < N; i++) {
            const idx = inStart + i;
            bRe[i] = idx >= 0 && idx < nDec ? dec[idx] : 0;
            bIm[i] = 0;
        }
        fftRadix2(bRe, bIm);
        // Analytic filter H: H[0]=1, H[1..N/2-1]=2, H[N/2]=1, H[N/2+1..N-1]=0
        for (let i = 1; i < (N >> 1); i++) { bRe[i] *= 2; bIm[i] *= 2; }
        for (let i = (N >> 1) + 1; i < N; i++) { bRe[i] = 0; bIm[i] = 0; }
        ifftRadix2(bRe, bIm);
        const take = Math.min(valid, nDec - outPos);
        for (let i = 0; i < take; i++) {
            zRe[outPos + i] = bRe[pad + i];
            zIm[outPos + i] = bIm[pad + i];
        }
    }

    const hz = new Float32Array(nDec);
    const scale = fs / (2 * Math.PI);
    for (let i = 1; i < nDec; i++) {
        // arg(z[i] * conj(z[i-1]))
        const crossRe = zRe[i] * zRe[i - 1] + zIm[i] * zIm[i - 1];
        const crossIm = zIm[i] * zRe[i - 1] - zRe[i] * zIm[i - 1];
        const f = Math.atan2(crossIm, crossRe) * scale;
        hz[i] = Math.max(800, Math.min(2600, f));
    }
    hz[0] = hz[1] || 1500;
    // 3-sample smoothing filter
    const smooth = new Float32Array(nDec);
    smooth[0] = hz[0]; smooth[nDec - 1] = hz[nDec - 1];
    for (let i = 1; i + 1 < nDec; i++) smooth[i] = (hz[i - 1] + hz[i] * 2 + hz[i + 1]) * 0.25;
    return { hz: smooth, fs };
}

function detectSstvVisAndSync(hz, fs) {
    const ms = v => Math.max(1, Math.round((v / 1000) * fs));
    const avgHz = (start, len) => {
        let s = 0, e = Math.min(hz.length, start + len);
        if (start >= e) return 1500;
        for (let i = start; i < e; i++) s += hz[i];
        return s / (e - start);
    };

    // Scan for VIS header: ~300ms 1900Hz leader -> 10ms 1200Hz break -> ~300ms 1900Hz -> 30ms 1200Hz start bit -> 8x 30ms bits (1100=1, 1300=0) -> 30ms 1200Hz stop bit
    const step = ms(5);
    const win30 = ms(30);
    for (let p = ms(200); p + ms(350) < Math.min(hz.length, Math.round(fs * 6)); p += step) {
        const pre = avgHz(p - ms(150), ms(140));
        const startBit = avgHz(p, win30);
        const stopBit = avgHz(p + 9 * win30, win30);
        if (pre >= 1820 && pre <= 1980 && startBit >= 1130 && startBit <= 1270 && stopBit >= 1130 && stopBit <= 1270) {
            let code = 0;
            let validBits = true;
            for (let b = 0; b < 8; b++) {
                const bf = avgHz(p + (1 + b) * win30, win30);
                if (bf < 1020 || bf > 1380) { validBits = false; break; }
                if (bf < 1200) code |= (1 << b);
            }
            if (validBits) {
                const vis7 = code & 0x7f;
                const matched = Object.entries(SSTV_MODES).find(([, spec]) => spec.vis === vis7);
                if (matched) {
                    return { modeName: matched[0], spec: matched[1], dataStartIdx: p + 10 * win30, detectedVia: `VIS(0x${vis7.toString(16)})` };
                }
            }
        }
    }

    // Fallback: estimate line period from 1200Hz sync pulses (>= 4ms below 1280Hz)
    const minSync = ms(4);
    const pulses = [];
    let run = 0;
    for (let i = 0; i < hz.length; i++) {
        if (hz[i] >= 1120 && hz[i] <= 1275) run++;
        else {
            if (run >= minSync) pulses.push(i - run);
            run = 0;
        }
    }
    const diffsMs = [];
    for (let i = 1; i < pulses.length; i++) {
        const dMs = ((pulses[i] - pulses[i - 1]) / fs) * 1000;
        if (dMs >= 130 && dMs <= 530) diffsMs.push(dMs);
    }
    if (diffsMs.length >= 6) {
        diffsMs.sort((a, b) => a - b);
        const med = diffsMs[diffsMs.length >> 1];
        let best = ['robot36', SSTV_MODES.robot36, Infinity];
        for (const [name, spec] of Object.entries(SSTV_MODES)) {
            const err = Math.abs(spec.lineMs - med);
            if (err < best[2]) best = [name, spec, err];
        }
        return { modeName: best[0], spec: best[1], dataStartIdx: pulses[0] || 0, detectedVia: `SyncSpacing(${med.toFixed(1)}ms)` };
    }
    return { modeName: 'robot36', spec: SSTV_MODES.robot36, dataStartIdx: 0, detectedVia: 'default(robot36)' };
}

export function decodeWavSstv(buf, { outPng, mode = 'auto' } = {}) {
    if (!outPng) throw new Error('decodeWavSstv requires outPng path');
    if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
        throw new Error('Input file is not a RIFF/WAVE audio file');
    }
    let pos = 12, fmt = null, dataSlice = null;
    while (pos + 8 <= buf.length) {
        const id = buf.subarray(pos, pos + 4).toString('ascii');
        const sz = buf.readUInt32LE(pos + 4);
        const body = buf.subarray(pos + 8, Math.min(buf.length, pos + 8 + sz));
        if (id === 'fmt ' && body.length >= 16) {
            fmt = { audioFormat: body.readUInt16LE(0), channels: body.readUInt16LE(2), sampleRate: body.readUInt32LE(4), bitsPerSample: body.readUInt16LE(14) };
        }
        else if (id === 'data') dataSlice = body;
        pos += 8 + sz + (sz & 1);
    }
    if (!fmt || !dataSlice) throw new Error('WAV missing fmt or data chunk');
    const bytesPerSample = Math.max(1, Math.floor(fmt.bitsPerSample / 8));
    const stride = bytesPerSample * Math.max(1, fmt.channels);
    const totalFrames = Math.floor(dataSlice.length / stride);
    if (totalFrames < fmt.sampleRate) throw new Error('WAV audio too short (<1s) for SSTV image frame');

    const samples = new Float64Array(totalFrames);
    for (let i = 0; i < totalFrames; i++) {
        const off = i * stride;
        if (fmt.bitsPerSample === 8) samples[i] = (dataSlice[off] - 128) / 128;
        else if (fmt.bitsPerSample === 16) samples[i] = dataSlice.readInt16LE(off) / 32768;
        else if (fmt.bitsPerSample === 24) {
            const v = dataSlice[off] | (dataSlice[off + 1] << 8) | (dataSlice[off + 2] << 16);
            samples[i] = ((v & 0x800000) ? (v | ~0xffffff) : v) / 8388608;
        }
        else if (fmt.bitsPerSample === 32 && fmt.audioFormat === 3) samples[i] = dataSlice.readFloatLE(off);
        else samples[i] = dataSlice.readInt32LE(off) / 2147483648;
    }

    const { hz, fs: effRate } = estimateInstFreqHz(samples, fmt.sampleRate);
    const autoDet = detectSstvVisAndSync(hz, effRate);
    const chosenName = mode && mode !== 'auto' && SSTV_MODES[mode.toLowerCase()] ? mode.toLowerCase() : autoDet.modeName;
    const spec = SSTV_MODES[chosenName];
    const startIdx = autoDet.dataStartIdx;

    const W = spec.width, H = spec.height;
    const rgb = Buffer.alloc(W * H * 3, 0);
    const hzToByte = f => Math.max(0, Math.min(255, Math.round(((f - 1500) / 800) * 255)));
    const sampleLineChannel = (lineSampleBase, offsetMs, durMs, widthPx) => {
        const out = new Uint8Array(widthPx);
        const base = lineSampleBase + (offsetMs / 1000) * effRate;
        const span = (durMs / 1000) * effRate;
        for (let x = 0; x < widthPx; x++) {
            const sIdx = Math.round(base + ((x + 0.5) / widthPx) * span);
            out[x] = sIdx >= 0 && sIdx < hz.length ? hzToByte(hz[sIdx]) : 0;
        }
        return out;
    };
    const yuvToRgb = (Y, U, V) => {
        const y = Y - 16, u = U - 128, v = V - 128;
        const r = Math.max(0, Math.min(255, Math.round(1.164 * y + 1.596 * v)));
        const g = Math.max(0, Math.min(255, Math.round(1.164 * y - 0.392 * u - 0.813 * v)));
        const b = Math.max(0, Math.min(255, Math.round(1.164 * y + 2.017 * u)));
        return [r, g, b];
    };

    const lineSamples = (spec.lineMs / 1000) * effRate;
    let prevU = new Uint8Array(W).fill(128);
    let prevV = new Uint8Array(W).fill(128);

    // 1.7.0: Also render raw stacked demodulated scanlines (<stem>.raw_lines.png) — reveals GBR 3-band B&W text cleanly even under clock skew!
    const rawW = 720;
    const rawRgb = Buffer.alloc(rawW * H * 3, 0);
    for (let y = 0; y < H; y++) {
        const lBase = startIdx + y * lineSamples;
        if (lBase >= hz.length) break;
        const rowVals = sampleLineChannel(lBase, 0, spec.lineMs, rawW);
        for (let rx = 0; rx < rawW; rx++) {
            const v = rowVals[rx];
            const rp = (y * rawW + rx) * 3;
            rawRgb[rp] = v; rawRgb[rp + 1] = v; rawRgb[rp + 2] = v;
        }
    }
    const rawLinesPng = `${outPng.replace(/\.png$/i, '')}.raw_lines.png`;

    for (let y = 0; y < H; y++) {
        const lBase = startIdx + y * lineSamples;
        if (lBase >= hz.length) break;
        if (spec.color === 'gbr') {
            const gOff = spec.syncMs + spec.porchMs;
            const bOff = gOff + spec.chMs + spec.sepMs;
            const rOff = bOff + spec.chMs + spec.sepMs;
            const G = sampleLineChannel(lBase, gOff, spec.chMs, W);
            const B = sampleLineChannel(lBase, bOff, spec.chMs, W);
            const R = sampleLineChannel(lBase, rOff, spec.chMs, W);
            for (let x = 0; x < W; x++) {
                const p = (y * W + x) * 3;
                rgb[p] = R[x]; rgb[p + 1] = G[x]; rgb[p + 2] = B[x];
            }
        }
        else if (spec.color === 'scottie_gbr') {
            const gOff = spec.sepMs;
            const bOff = gOff + spec.chMs + spec.sepMs;
            const rOff = bOff + spec.chMs + spec.syncMs + spec.porchMs;
            const G = sampleLineChannel(lBase, gOff, spec.chMs, W);
            const B = sampleLineChannel(lBase, bOff, spec.chMs, W);
            const R = sampleLineChannel(lBase, rOff, spec.chMs, W);
            for (let x = 0; x < W; x++) {
                const p = (y * W + x) * 3;
                rgb[p] = R[x]; rgb[p + 1] = G[x]; rgb[p + 2] = B[x];
            }
        }
        else if (spec.color === 'yuv422') {
            const yOff = spec.syncMs + spec.porchMs;
            const vOff = yOff + spec.yMs + spec.sepMs;
            const uOff = vOff + spec.uvMs + spec.sepMs;
            const Y = sampleLineChannel(lBase, yOff, spec.yMs, W);
            const V = sampleLineChannel(lBase, vOff, spec.uvMs, W);
            const U = sampleLineChannel(lBase, uOff, spec.uvMs, W);
            for (let x = 0; x < W; x++) {
                const [r, g, b] = yuvToRgb(Y[x], U[x], V[x]);
                const p = (y * W + x) * 3;
                rgb[p] = r; rgb[p + 1] = g; rgb[p + 2] = b;
            }
        }
        else if (spec.color === 'pd120') {
            if (y % 2 === 1) continue;
            const pairBase = startIdx + (y >> 1) * lineSamples;
            const y0Off = spec.syncMs + spec.porchMs;
            const vOff = y0Off + spec.yMs;
            const uOff = vOff + spec.uvMs;
            const y1Off = uOff + spec.uvMs;
            const Y0 = sampleLineChannel(pairBase, y0Off, spec.yMs, W);
            const V = sampleLineChannel(pairBase, vOff, spec.uvMs, W);
            const U = sampleLineChannel(pairBase, uOff, spec.uvMs, W);
            const Y1 = sampleLineChannel(pairBase, y1Off, spec.yMs, W);
            for (let x = 0; x < W; x++) {
                const [r0, g0, b0] = yuvToRgb(Y0[x], U[x], V[x]);
                const p0 = (y * W + x) * 3;
                rgb[p0] = r0; rgb[p0 + 1] = g0; rgb[p0 + 2] = b0;
                if (y + 1 < H) {
                    const [r1, g1, b1] = yuvToRgb(Y1[x], U[x], V[x]);
                    const p1 = ((y + 1) * W + x) * 3;
                    rgb[p1] = r1; rgb[p1 + 1] = g1; rgb[p1 + 2] = b1;
                }
            }
        }
        else {
            // Robot36 yuv420 (even lines send R-Y = V, odd lines send B-Y = U)
            const yOff = spec.syncMs + spec.porchMs;
            const cOff = yOff + spec.yMs + spec.sepMs;
            const Y = sampleLineChannel(lBase, yOff, spec.yMs, W);
            const C = sampleLineChannel(lBase, cOff, spec.uvMs, W);
            if (y % 2 === 0) prevV = C;
            else prevU = C;
            for (let x = 0; x < W; x++) {
                const [r, g, b] = yuvToRgb(Y[x], prevU[x], prevV[x]);
                const p = (y * W + x) * 3;
                rgb[p] = r; rgb[p + 1] = g; rgb[p + 2] = b;
            }
        }
    }

    const pngBuf = encodeRgbPng(W, H, rgb);
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    fs.writeFileSync(outPng, pngBuf);
    fs.writeFileSync(rawLinesPng, encodeRgbPng(rawW, H, rawRgb));

    return {
        format: 'WAV_SSTV_IMAGE',
        mode: chosenName,
        detectedVia: autoDet.detectedVia,
        dimensions: { width: W, height: H },
        outPng,
        rawLinesPng,
        pngBytes: pngBuf.length,
        sha256: sha256Hex(pngBuf),
    };
}

// ───────────────────────── 8. StegoMedia 5.0: Column/Row Deshuffle, Jitter-Safe Code128/Code39 Barcode, OLE2 & XOR Unmasker ─────────────────────────

export function deshuffleImage(buf, { outPng, axis = 'auto', markerColor = '', lineLen = 0, basePos = -1 } = {}) {
    if (!outPng) throw new Error('deshuffleImage requires outPng path');
    const { width: W, height: H, rgb } = decodeImagePixels(buf);
    if (W < 4 || H < 4) throw new Error('Image too small for column/row deshuffle');

    let chosenAxis = axis === 'col' || axis === 'row' ? axis : 'col';
    if (axis === 'auto') {
        let hDiff = 0, vDiff = 0;
        const sx = Math.max(1, Math.floor(W / 256));
        const sy = Math.max(1, Math.floor(H / 256));
        for (let y = 1; y < H; y += sy) {
            for (let x = 1; x < W; x += sx) {
                const p = (y * W + x) * 3;
                const pL = p - 3, pU = p - W * 3;
                hDiff += Math.abs(rgb[p] - rgb[pL]) + Math.abs(rgb[p + 1] - rgb[pL + 1]) + Math.abs(rgb[p + 2] - rgb[pL + 2]);
                vDiff += Math.abs(rgb[p] - rgb[pU]) + Math.abs(rgb[p + 1] - rgb[pU + 1]) + Math.abs(rgb[p + 2] - rgb[pU + 2]);
            }
        }
        chosenAxis = hDiff >= vDiff ? 'col' : 'row';
    }

    const sliceCount = chosenAxis === 'col' ? W : H;
    const sliceLen = chosenAxis === 'col' ? H : W;
    const getPx = (sIdx, pos) => {
        const off = chosenAxis === 'col' ? (pos * W + sIdx) * 3 : (sIdx * W + pos) * 3;
        return [rgb[off], rgb[off + 1], rgb[off + 2]];
    };
    const setPx = (dst, sIdx, pos, r, g, b) => {
        const off = chosenAxis === 'col' ? (pos * W + sIdx) * 3 : (sIdx * W + pos) * 3;
        dst[off] = r; dst[off + 1] = g; dst[off + 2] = b;
    };

    let targetRgb = null;
    if (markerColor) {
        const parts = String(markerColor).split(',').map(x => Number(x.trim()));
        if (parts.length === 3 && parts.every(v => Number.isFinite(v) && v >= 0 && v <= 255))
            targetRgb = parts;
    }

    // Auto-detect marker color: frequent non-white, non-black, non-dominant-background color with consistent run-length mode across >=50% slices
    if (!targetRgb) {
        const colorCounts = new Map();
        const totalPx = W * H;
        const step = Math.max(1, Math.floor(totalPx / 65536));
        for (let i = 0; i < totalPx; i += step) {
            const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
            const key = (r << 16) | (g << 8) | b;
            colorCounts.set(key, (colorCounts.get(key) || 0) + 1);
        }
        const topColors = [...colorCounts.entries()].sort((a, b) => b[1] - a[1]);
        const bgKey = topColors[0]?.[0] ?? -1;
        for (const [key] of topColors.slice(0, 14)) {
            if (key === 0xffffff || key === 0x000000 || key === bgKey) continue;
            const cr = (key >> 16) & 0xff, cg = (key >> 8) & 0xff, cb = key & 0xff;
            let slicesWithRun = 0;
            for (let s = 0; s < sliceCount; s++) {
                let found = false;
                for (let p = 0; p < sliceLen; p++) {
                    const [r, g, b] = getPx(s, p);
                    if (r === cr && g === cg && b === cb) { found = true; break; }
                }
                if (found) slicesWithRun++;
            }
            if (slicesWithRun >= sliceCount * 0.55) {
                targetRgb = [cr, cg, cb];
                break;
            }
        }
    }

    const out = Buffer.alloc(W * H * 3);
    let method = 'adjacent-correlation';
    let modeLen = 0;
    let alignedSlices = 0;

    if (targetRgb) {
        const [mr, mg, mb] = targetRgb;
        const runHist = new Map();
        const perSliceRuns = [];
        for (let s = 0; s < sliceCount; s++) {
            const runs = [];
            let p = 0;
            while (p < sliceLen) {
                const [r, g, b] = getPx(s, p);
                if (r === mr && g === mg && b === mb) {
                    const start = p;
                    while (p < sliceLen) {
                        const [r2, g2, b2] = getPx(s, p);
                        if (r2 === mr && g2 === mg && b2 === mb) p++;
                        else break;
                    }
                    const len = p - start;
                    runs.push([start, len]);
                }
                else p++;
            }
            // Merge circular wrap-around run spanning [lastStart..sliceLen-1] + [0..firstLen-1]!
            if (runs.length >= 2 && runs[0][0] === 0 && (runs[runs.length - 1][0] + runs[runs.length - 1][1] === sliceLen)) {
                const tailRun = runs.pop();
                runs[0] = [tailRun[0], tailRun[1] + runs[0][1]];
            }
            for (const [, len] of runs) runHist.set(len, (runHist.get(len) || 0) + 1);
            perSliceRuns.push(runs);
        }
        const sortedHist = [...runHist.entries()].sort((a, b) => b[1] - a[1]);
        modeLen = Number(lineLen) > 0 ? Number(lineLen) : (sortedHist[0]?.[0] || 0);
        if (modeLen >= 1 && modeLen <= Math.floor(sliceLen * 0.7)) {
            method = 'marker-line-mode';
            const effBase = basePos >= 0 ? basePos : (sliceLen - modeLen);
            for (let s = 0; s < sliceCount; s++) {
                const runs = perSliceRuns[s];
                let shift = 0;
                if (runs.length) {
                    let best = runs[0];
                    for (const r of runs) {
                        const curD = Math.abs(r[1] - modeLen), bestD = Math.abs(best[1] - modeLen);
                        if (curD < bestD || (curD === bestD && r[1] > best[1])) best = r;
                    }
                    shift = (((effBase - best[0]) % sliceLen) + sliceLen) % sliceLen;
                    alignedSlices++;
                }
                for (let p = 0; p < sliceLen; p++) {
                    const [r, g, b] = getPx(s, p);
                    setPx(out, s, (p + shift) % sliceLen, r, g, b);
                }
            }
        }
    }

    if (method !== 'marker-line-mode') {
        // Fallback: circular L1 cross-correlation between adjacent columns/rows
        const prevSlice = new Uint8Array(sliceLen * 3);
        for (let p = 0; p < sliceLen; p++) {
            const [r, g, b] = getPx(0, p);
            setPx(out, 0, p, r, g, b);
            prevSlice[p * 3] = r; prevSlice[p * 3 + 1] = g; prevSlice[p * 3 + 2] = b;
        }
        alignedSlices = 1;
        const stepP = Math.max(1, Math.floor(sliceLen / 128));
        for (let s = 1; s < sliceCount; s++) {
            let bestShift = 0, bestCost = Infinity;
            for (let sh = 0; sh < sliceLen; sh++) {
                let cost = 0;
                for (let p = 0; p < sliceLen; p += stepP) {
                    const [r, g, b] = getPx(s, p);
                    const q = ((p + sh) % sliceLen) * 3;
                    cost += Math.abs(r - prevSlice[q]) + Math.abs(g - prevSlice[q + 1]) + Math.abs(b - prevSlice[q + 2]);
                    if (cost >= bestCost) break;
                }
                if (cost < bestCost) { bestCost = cost; bestShift = sh; }
            }
            for (let p = 0; p < sliceLen; p++) {
                const [r, g, b] = getPx(s, p);
                const dstP = (p + bestShift) % sliceLen;
                setPx(out, s, dstP, r, g, b);
                prevSlice[dstP * 3] = r; prevSlice[dstP * 3 + 1] = g; prevSlice[dstP * 3 + 2] = b;
            }
            alignedSlices++;
        }
    }

    const pngBuf = encodeRgbPng(W, H, out);
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    fs.writeFileSync(outPng, pngBuf);
    return {
        format: 'IMAGE_DESHUFFLED',
        axis: chosenAxis,
        method,
        ...(targetRgb ? { markerColor: targetRgb, lineLen: modeLen } : {}),
        alignedSlices,
        totalSlices: sliceCount,
        dimensions: { width: W, height: H },
        outPng,
        pngBytes: pngBuf.length,
        sha256: sha256Hex(pngBuf),
    };
}

// ISO/IEC 15417 Code 128 width patterns (values 0..105 = 11 modules; 106 = Stop = 13 modules)
const CODE128_PATTERNS = [
    '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
    '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
    '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
    '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
    '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
    '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
    '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
    '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
    '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
    '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
    '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const CODE128_BITS = CODE128_PATTERNS.map(pat => {
    const bits = [];
    for (let i = 0; i < pat.length; i++) {
        const w = pat.charCodeAt(i) - 48;
        const val = (i % 2 === 0) ? 1 : -1; // bar = +1 (dark), space = -1 (light)
        for (let k = 0; k < w; k++) bits.push(val);
    }
    return bits;
});

function decodeCode128Codewords(codes) {
    if (codes.length < 3) return null;
    const start = codes[0];
    if (start !== 103 && start !== 104 && start !== 105) return null;
    const check = codes[codes.length - 1];
    let sum = start;
    for (let i = 1; i < codes.length - 1; i++) sum += i * codes[i];
    if ((sum % 103) !== check) return null;

    let set = start === 103 ? 'A' : start === 104 ? 'B' : 'C';
    let out = '';
    let shiftNext = false;
    for (let i = 1; i < codes.length - 1; i++) {
        const c = codes[i];
        const curSet = shiftNext ? (set === 'A' ? 'B' : 'A') : set;
        shiftNext = false;
        if (curSet === 'C') {
            if (c < 100) out += String(c).padStart(2, '0');
            else if (c === 100) set = 'B';
            else if (c === 101) set = 'A';
        }
        else if (curSet === 'B') {
            if (c < 95) out += String.fromCharCode(32 + c);
            else if (c === 98) shiftNext = true;
            else if (c === 99) set = 'C';
            else if (c === 101) set = 'A';
        }
        else {
            if (c < 64) out += String.fromCharCode(32 + c);
            else if (c < 96) out += String.fromCharCode(c - 64);
            else if (c === 98) shiftNext = true;
            else if (c === 99) set = 'C';
            else if (c === 100) set = 'B';
        }
    }
    return out;
}

function tryDecodeCode128Profile(dark) {
    const W = dark.length;
    // Build prefix sum of centered darkness (dark - 0.5) for O(1) continuous sub-pixel module integration!
    const pref = new Float64Array(W + 1);
    for (let i = 0; i < W; i++) pref[i + 1] = pref[i] + (dark[i] - 0.5);
    const integrate = (a, b) => {
        const x0 = Math.max(0, Math.min(W, a));
        const x1 = Math.max(0, Math.min(W, b));
        if (x1 <= x0) return 0;
        const i0 = Math.floor(x0), i1 = Math.floor(x1);
        if (i0 === i1) return (x1 - x0) * (dark[Math.min(W - 1, i0)] - 0.5);
        let s = (i0 + 1 - x0) * (dark[i0] - 0.5);
        if (i1 > i0 + 1) s += pref[i1] - pref[i0 + 1];
        if (i1 < W) s += (x1 - i1) * (dark[i1] - 0.5);
        return s / (x1 - x0);
    };

    let firstBar = -1, lastBar = -1;
    for (let x = 0; x < W; x++) { if (dark[x] >= 0.42) { firstBar = x; break; } }
    for (let x = W - 1; x >= 0; x--) { if (dark[x] >= 0.42) { lastBar = x + 1; break; } }
    if (firstBar < 0 || lastBar - firstBar < 35) return null;

    const rawSpan = lastBar - firstBar;
    let bestHit = null;

    for (let kSyms = 3; kSyms <= 84; kSyms++) {
        const totalMods = 11 * kSyms + 13;
        const approxU = rawSpan / totalMods;
        if (approxU < 0.85 || approxU > 48) continue;

        for (const trimL of [-0.6, 0, 0.6]) {
            for (const trimR of [-0.6, 0, 0.6]) {
                const x0 = firstBar + trimL;
                const x1 = lastBar + trimR;
                const u = (x1 - x0) / totalMods;
                if (u < 0.85) continue;

                // Quick check Stop pattern (106) at x0 + 11*kSyms*u
                const stopBase = x0 + 11 * kSyms * u;
                let stopScore = 0;
                for (let m = 0; m < 13; m++) stopScore += integrate(stopBase + m * u, stopBase + (m + 1) * u) * CODE128_BITS[106][m];
                if (stopScore / 13 < 0.14) continue;

                const codes = [];
                let totalScore = stopScore / 13;
                let curBase = x0;
                let aborted = false;

                for (let sym = 0; sym < kSyms; sym++) {
                    const nominalBase = x0 + sym * 11 * u;
                    let bestCode = -1, bestSymScore = -Infinity, bestPhase = nominalBase;
                    const phaseShifts = sym === 0 ? [0] : [-0.3 * u, 0, 0.3 * u];
                    const center = sym === 0 ? nominalBase : 0.65 * nominalBase + 0.35 * curBase;
                    for (const dp of phaseShifts) {
                        const sb = center + dp;
                        const modVals = new Float64Array(11);
                        for (let m = 0; m < 11; m++) modVals[m] = integrate(sb + m * u, sb + (m + 1) * u);
                        const cStart = sym === 0 ? 103 : 0;
                        const cEnd = sym === 0 ? 105 : 105;
                        for (let c = cStart; c <= cEnd; c++) {
                            const tpl = CODE128_BITS[c];
                            let sc = 0;
                            for (let m = 0; m < 11; m++) sc += modVals[m] * tpl[m];
                            if (sc > bestSymScore) {
                                bestSymScore = sc;
                                bestCode = c;
                                bestPhase = sb;
                            }
                        }
                    }
                    if (bestCode < 0 || bestSymScore / 11 < 0.12) { aborted = true; break; }
                    codes.push(bestCode);
                    totalScore += bestSymScore / 11;
                    curBase = bestPhase + 11 * u;
                }
                if (aborted) continue;
                const text = decodeCode128Codewords(codes);
                if (text !== null) {
                    const avgConf = totalScore / (kSyms + 1);
                    if (!bestHit || avgConf > bestHit.confidence) {
                        bestHit = { symbology: 'Code128', text, moduleWidthPx: Number(u.toFixed(3)), confidence: Number(avgConf.toFixed(3)), codewords: codes };
                    }
                }
            }
        }
    }
    return bestHit;
}

const CODE39_TABLE = {
    '101001101101': '0', '110100101011': '1', '101100101011': '2', '110110010101': '3',
    '101001101011': '4', '110100110101': '5', '101100110101': '6', '101001011011': '7',
    '110100101101': '8', '101100101101': '9', '110101001011': 'A', '101101001011': 'B',
    '110110100101': 'C', '101011001011': 'D', '110101100101': 'E', '101101100101': 'F',
    '101010011011': 'G', '110101001101': 'H', '101101001101': 'I', '101011001101': 'J',
    '110101010011': 'K', '101101010011': 'L', '110110101001': 'M', '101011010011': 'N',
    '110101101001': 'O', '101101101001': 'P', '101010110011': 'Q', '110101011001': 'R',
    '101101011001': 'S', '101011011001': 'T', '110010101011': 'U', '100110101011': 'V',
    '110011010101': 'W', '100101101011': 'X', '110010110101': 'Y', '100110110101': 'Z',
    '100101011011': '-', '110010101101': '.', '100110101101': ' ', '100100100101': '$',
    '100100101001': '/', '100101001001': '+', '101001001001': '%', '100101101101': '*',
};

function tryDecodeCode39Profile(dark) {
    const runs = [];
    let i = 0;
    while (i < dark.length && dark[i] < 0.45) i++;
    while (i < dark.length) {
        const b = dark[i] >= 0.45 ? 1 : 0;
        const s = i;
        while (i < dark.length && (dark[i] >= 0.45 ? 1 : 0) === b) i++;
        runs.push({ b, len: i - s });
    }
    while (runs.length && runs[runs.length - 1].b === 0) runs.pop();
    if (runs.length < 29 || (runs.length + 1) % 10 !== 0) return null;
    const nChars = (runs.length + 1) / 10;
    let out = '';
    for (let c = 0; c < nChars; c++) {
        const slice = runs.slice(c * 10, c * 10 + 9);
        if (slice.length < 9 || slice[0].b !== 1) return null;
        const totalW = slice.reduce((acc, r) => acc + r.len, 0);
        const u = totalW / 12;
        let bits = '';
        for (const r of slice) {
            const m = r.len > u * 1.55 ? 2 : 1;
            bits += String(r.b).repeat(m);
        }
        const ch = CODE39_TABLE[bits];
        if (!ch) return null;
        out += ch;
    }
    if (out.length >= 3 && out.startsWith('*') && out.endsWith('*')) {
        return { symbology: 'Code39', text: out.slice(1, -1), confidence: 0.85 };
    }
    return null;
}

export function decode1dBarcode(buf, { outPng = '', extraCribs = [] } = {}) {
    const { width: W, height: H, rgb, gray } = decodeImagePixels(buf);
    if (W < 35 || H < 2) throw new Error('Image too small for 1D barcode analysis');

    // Automatically locate candidate horizontal bands (full image, middle 50%, upper/lower thirds, and highest contrast band)
    const bands = [
        [0, H],
        [Math.floor(H * 0.2), Math.ceil(H * 0.8)],
        [Math.floor(H * 0.35), Math.ceil(H * 0.65)],
        [Math.floor(H * 0.6), H],
        [0, Math.ceil(H * 0.4)],
    ];
    // Also detect the 10%-height strip with highest horizontal gradient (catches barcodes tucked at bottom of badge images like BSidesSF barcoder!)
    if (H >= 60) {
        const stripH = Math.max(8, Math.floor(H * 0.08));
        let bestY = 0, bestGrad = -1;
        for (let y0 = 0; y0 + stripH <= H; y0 += Math.max(4, stripH >> 1)) {
            let g = 0;
            for (let y = y0; y < y0 + stripH; y += 2) {
                for (let x = 1; x < W; x += 2) {
                    const p = (y * W + x) * 3;
                    // Use R channel gradient so red pen occlusion doesn't dominate
                    g += Math.abs(rgb[p] - rgb[p - 3]);
                }
            }
            if (g > bestGrad) { bestGrad = g; bestY = y0; }
        }
        bands.unshift([bestY, Math.min(H, bestY + stripH)]);
    }

    const candidates = [];
    let cleanProfileForPng = null;

    for (const [y0, y1] of bands) {
        if (y1 - y0 < 1) continue;
        const nonColorDark = new Float64Array(W);
        const redDark = new Float64Array(W);
        const lumDark = new Float64Array(W);

        for (let x = 0; x < W; x++) {
            let neutralCnt = 0, neutralDark = 0, rSum = 0, lSum = 0;
            const nRows = y1 - y0;
            for (let y = y0; y < y1; y++) {
                const idx = y * W + x;
                const r = rgb[idx * 3], g = rgb[idx * 3 + 1], b = rgb[idx * 3 + 2];
                const sat = Math.max(r, g, b) - Math.min(r, g, b);
                if (sat <= 55) {
                    neutralCnt++;
                    if (gray[idx] < 128) neutralDark++;
                }
                rSum += 1 - r / 255;
                lSum += 1 - gray[idx] / 255;
            }
            nonColorDark[x] = neutralCnt > 0 ? (neutralDark / neutralCnt) : (rSum / nRows);
            redDark[x] = rSum / nRows;
            lumDark[x] = lSum / nRows;
        }

        for (const [modeName, prof] of [
            [`NonColorOcclusion[y=${y0}..${y1}]`, nonColorDark],
            [`RedChannel[y=${y0}..${y1}]`, redDark],
            [`Luminance[y=${y0}..${y1}]`, lumDark],
        ]) {
            const c128 = tryDecodeCode128Profile(prof);
            if (c128) {
                candidates.push({ channel: modeName, ...c128 });
                if (!cleanProfileForPng) cleanProfileForPng = prof;
            }
            const c39 = tryDecodeCode39Profile(prof);
            if (c39) {
                candidates.push({ channel: modeName, ...c39 });
                if (!cleanProfileForPng) cleanProfileForPng = prof;
            }
        }
        if (candidates.some(c => c.confidence >= 0.42)) break;
    }

    candidates.sort((a, b) => b.confidence - a.confidence);
    const dedup = [];
    const seenTxt = new Set();
    for (const c of candidates) {
        const k = `${c.symbology}:${c.text}`;
        if (!seenTxt.has(k)) { seenTxt.add(k); dedup.push(c); }
    }

    if (outPng) {
        const prof = cleanProfileForPng || (() => {
            const p = new Float64Array(W);
            for (let x = 0; x < W; x++) p[x] = 1 - rgb[(Math.floor(H / 2) * W + x) * 3] / 255;
            return p;
        })();
        const stripH = 120;
        const sRgb = Buffer.alloc(W * stripH * 3, 255);
        for (let x = 0; x < W; x++) {
            const v = prof[x] >= 0.45 ? 0 : 255;
            for (let y = 10; y < stripH - 10; y++) {
                const off = (y * W + x) * 3;
                sRgb[off] = v; sRgb[off + 1] = v; sRgb[off + 2] = v;
            }
        }
        fs.mkdirSync(path.dirname(outPng), { recursive: true });
        fs.writeFileSync(outPng, encodeRgbPng(W, stripH, sRgb));
    }

    const flags = new Set();
    for (const c of dedup) {
        for (const f of extractFlags(c.text, extraCribs)) flags.add(f);
    }

    return {
        format: 'BARCODE_1D',
        dimensions: { width: W, height: H },
        decoded: dedup[0] || null,
        candidates: dedup.slice(0, 6),
        ...(outPng ? { outPng } : {}),
        flags: [...flags],
    };
}

// Pure-Node Microsoft OLE2 Compound File Binary (MS-CFB: .doc / .xls / .ppt / .msg) Forensics
export function analyzeOle2(buf, { extraCribs = [] } = {}) {
    if (buf.length < 512 || buf.readUInt32BE(0) !== 0xd0cf11e0 || buf.readUInt32BE(4) !== 0xa1b11ae1) {
        throw new Error('Not a valid OLE2 Compound File Binary');
    }
    const sectorShift = buf.readUInt16LE(0x1e);
    const miniShift = buf.readUInt16LE(0x20);
    const sectorSize = 1 << sectorShift;
    const miniSectorSize = 1 << miniShift;
    const firstDirSec = buf.readUInt32LE(0x30);
    const miniCutoff = buf.readUInt32LE(0x38) || 4096;
    const firstMiniFatSec = buf.readUInt32LE(0x3c);
    const numMiniFatSecs = buf.readUInt32LE(0x40);
    const firstDifatSec = buf.readUInt32LE(0x44);
    const numDifatSecs = buf.readUInt32LE(0x48);

    const secOffset = secId => (secId + 1) * sectorSize;
    const fatSecs = [];
    for (let i = 0; i < 109; i++) {
        const s = buf.readUInt32LE(0x4c + i * 4);
        if (s < 0xfffffffa) fatSecs.push(s);
    }
    let difatSec = firstDifatSec;
    for (let d = 0; d < Math.min(numDifatSecs, 256) && difatSec < 0xfffffffa; d++) {
        const off = secOffset(difatSec);
        if (off + sectorSize > buf.length) break;
        const perSec = (sectorSize >> 2) - 1;
        for (let i = 0; i < perSec; i++) {
            const s = buf.readUInt32LE(off + i * 4);
            if (s < 0xfffffffa) fatSecs.push(s);
        }
        difatSec = buf.readUInt32LE(off + perSec * 4);
    }

    const fat = [];
    for (const fsId of fatSecs) {
        const off = secOffset(fsId);
        if (off + sectorSize > buf.length) continue;
        for (let i = 0; i < (sectorSize >> 2); i++) fat.push(buf.readUInt32LE(off + i * 4));
    }

    const readSectorChain = (startSec, maxBytes = 16 * 1024 * 1024) => {
        const chunks = [];
        let cur = startSec;
        let total = 0;
        const seen = new Set();
        while (cur < 0xfffffffa && !seen.has(cur) && total < maxBytes) {
            seen.add(cur);
            const off = secOffset(cur);
            if (off < 0 || off + sectorSize > buf.length) break;
            chunks.push(buf.subarray(off, off + sectorSize));
            total += sectorSize;
            cur = fat[cur] ?? 0xfffffffe;
        }
        return Buffer.concat(chunks);
    };

    const dirRaw = readSectorChain(firstDirSec, 2 * 1024 * 1024);
    const dirEntries = [];
    let rootEntry = null;
    for (let p = 0; p + 128 <= dirRaw.length; p += 128) {
        const nameBytes = dirRaw.readUInt16LE(p + 0x40);
        const objType = dirRaw[p + 0x42];
        if (objType === 0 || nameBytes < 2 || nameBytes > 64) continue;
        const rawName = dirRaw.subarray(p, p + nameBytes - 2).toString('utf16le').replace(/^[\x00-\x1f]+/, '');
        const startSec = dirRaw.readUInt32LE(p + 0x74);
        const sizeLo = dirRaw.readUInt32LE(p + 0x78);
        const entry = { name: rawName || `(type=${objType})`, objType, startSec, size: sizeLo };
        if (objType === 5 && !rootEntry) rootEntry = entry;
        else if (objType === 2 && sizeLo > 0) dirEntries.push(entry);
    }

    const miniFatRaw = (firstMiniFatSec < 0xfffffffa && numMiniFatSecs > 0) ? readSectorChain(firstMiniFatSec, 1024 * 1024) : Buffer.alloc(0);
    const miniFat = [];
    for (let i = 0; i + 4 <= miniFatRaw.length; i += 4) miniFat.push(miniFatRaw.readUInt32LE(i));
    const miniStream = rootEntry && rootEntry.startSec < 0xfffffffa ? readSectorChain(rootEntry.startSec, 8 * 1024 * 1024) : Buffer.alloc(0);

    const readMiniChain = (startMini, size) => {
        const chunks = [];
        let cur = startMini;
        let rem = size;
        const seen = new Set();
        while (cur < 0xfffffffa && !seen.has(cur) && rem > 0) {
            seen.add(cur);
            const off = cur * miniSectorSize;
            if (off + miniSectorSize > miniStream.length) break;
            const take = Math.min(miniSectorSize, rem);
            chunks.push(miniStream.subarray(off, off + take));
            rem -= take;
            cur = miniFat[cur] ?? 0xfffffffe;
        }
        return Buffer.concat(chunks);
    };

    const oleStreams = [];
    const metadata = [];
    const anomalies = [];
    const flags = new Set();
    const allB64Chunks = [];

    for (const e of dirEntries.slice(0, 40)) {
        const streamBuf = (e.size < miniCutoff && miniStream.length > 0)
            ? readMiniChain(e.startSec, e.size)
            : readSectorChain(e.startSec, Math.min(e.size + sectorSize, 8 * 1024 * 1024)).subarray(0, e.size);

        const asciiRuns = [...streamBuf.toString('latin1').matchAll(/[ -~]{8,8192}/g)].map(m => m[0]);
        // Also extract UTF-16LE runs (Word unicode text / SummaryInformation UTF-16 strings)
        const utf16Runs = [];
        let uRun = '';
        for (let i = 0; i + 1 < streamBuf.length; i += 2) {
            const c = streamBuf[i], hi = streamBuf[i + 1];
            if (hi === 0 && ((c >= 0x20 && c <= 0x7e) || c === 0x0a || c === 0x0d)) uRun += String.fromCharCode(c);
            else {
                if (uRun.length >= 10) utf16Runs.push(uRun);
                uRun = '';
            }
        }
        if (uRun.length >= 10) utf16Runs.push(uRun);

        const b64Hits = [];
        for (const run of [...asciiRuns, ...utf16Runs]) {
            for (const f of extractFlags(run, extraCribs)) flags.add(f);
            for (const bm of run.matchAll(/[A-Za-z0-9+/]{36,}={0,2}/g)) {
                b64Hits.push(bm[0]);
                allB64Chunks.push({ stream: e.name, chunk: bm[0] });
            }
        }
        const preview = [...asciiRuns, ...utf16Runs].filter(s => /[A-Za-z0-9]{4,}/.test(s)).slice(0, 6).join(' | ').slice(0, 500);
        if (preview) metadata.push({ key: `OLE2:${e.name}`, value: preview });
        oleStreams.push({
            name: e.name,
            size: streamBuf.length,
            textRunsCount: asciiRuns.length + utf16Runs.length,
            ...(b64Hits.length ? { base64Candidates: b64Hits.map(b => b.slice(0, 120) + (b.length > 120 ? `…(${b.length}c)` : '')) } : {}),
        });
    }

    if (allB64Chunks.length) {
        anomalies.push(`OLE2 streams contain ${allB64Chunks.length} long Base64 segment(s) across [${[...new Set(allB64Chunks.map(x => x.stream))].join(', ')}] — pass combined string to CyberDecode!`);
        // Auto-test merged Base64 (including 0..3 leading-char trim for ACTF2020 frequency!)
        const mergedRaw = allB64Chunks.map(x => x.chunk).join('');
        for (let drop = 0; drop <= 3; drop++) {
            const sub = mergedRaw.slice(drop);
            if (sub.length < 16) continue;
            const dec = Buffer.from(sub, 'base64');
            let pr = 0;
            for (const b of dec) if ((b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d) pr++;
            if (dec.length >= 12 && pr / dec.length >= 0.94) {
                const txt = dec.toString('latin1');
                metadata.push({ key: `OLE2:MergedBase64(drop=${drop}, ${ txt.length }B)`, value: txt.slice(0, 600) });
                for (const f of extractFlags(txt, extraCribs)) flags.add(f);
                // Check frequency-rank cipher directly on pure-letter decoded payload!
                const lettersOnly = [...txt.toLowerCase()].filter(c => c >= 'a' && c <= 'z');
                if (lettersOnly.length >= 120 && lettersOnly.length >= txt.trim().length * 0.9) {
                    const freq = new Map();
                    for (const ch of lettersOnly) freq.set(ch, (freq.get(ch) || 0) + 1);
                    const rank = [...freq.entries()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0])).map(e => e[0]).join('');
                    metadata.push({ key: 'OLE2:LetterFrequencyRank', value: rank });
                    const mPref = /^(actf|flag|sctf|pctf|bctf|hctf|qctf|wctf|mrctf)(.+)$/.exec(rank);
                    if (mPref && mPref[2].length >= 6) {
                        flags.add(`${mPref[1]}{${mPref[2]}}`);
                        flags.add(`flag{${mPref[2]}}`);
                    }
                }
                break;
            }
        }
    }

    return {
        format: 'OLE2',
        oleStreams,
        metadata,
        anomalies,
        lsbHits: [],
        flags: [...flags],
    };
}

const XOR_CONTAINER_SPECS = [
    { name: 'PNG', ext: 'png', off: 0, magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
    { name: 'ZIP', ext: 'zip', off: 0, magic: [0x50, 0x4b, 0x03, 0x04] },
    { name: 'PDF', ext: 'pdf', off: 0, magic: [0x25, 0x50, 0x44, 0x46, 0x2d] },
    { name: 'WAV', ext: 'wav', off: 0, magic: [0x52, 0x49, 0x46, 0x46] },
    { name: 'MP4/M4A', ext: 'm4a', off: 4, magic: [0x66, 0x74, 0x79, 0x70] },
    { name: 'OLE2', ext: 'doc', off: 0, magic: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] },
    { name: 'RAR', ext: 'rar', off: 0, magic: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] },
    { name: '7Z', ext: '7z', off: 0, magic: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
    { name: 'GZIP', ext: 'gz', off: 0, magic: [0x1f, 0x8b, 0x08] },
    { name: 'ELF', ext: 'elf', off: 0, magic: [0x7f, 0x45, 0x4c, 0x46] },
    { name: 'JPEG', ext: 'jpg', off: 0, magic: [0xff, 0xd8, 0xff, 0xe0] },
    { name: 'JPEG', ext: 'jpg', off: 0, magic: [0xff, 0xd8, 0xff, 0xe1] },
];

function detectAndUnmaskXorContainer(buf, { repairOut = '', outDir = '', extraCribs = [] } = {}) {
    if (buf.length < 16) return null;
    for (const spec of XOR_CONTAINER_SPECS) {
        if (buf.length < spec.off + spec.magic.length + 4) continue;
        const key = buf[spec.off] ^ spec.magic[0];
        if (key === 0) continue;
        let ok = true;
        for (let i = 1; i < spec.magic.length; i++) {
            if ((buf[spec.off + i] ^ key) !== spec.magic[i]) { ok = false; break; }
        }
        if (!ok) continue;
        if (spec.name === 'MP4/M4A') {
            const boxSz = (((buf[0] ^ key) << 24) | ((buf[1] ^ key) << 16) | ((buf[2] ^ key) << 8) | (buf[3] ^ key)) >>> 0;
            if (boxSz < 12 || boxSz > 128) continue;
        }
        if (spec.name === 'WAV') {
            const wave = String.fromCharCode(buf[8] ^ key, buf[9] ^ key, buf[10] ^ key, buf[11] ^ key);
            if (wave !== 'WAVE' && wave !== 'AVI ') continue;
        }
        if (spec.name === 'ZIP') {
            const ver = (buf[4] ^ key) | ((buf[5] ^ key) << 8);
            if (ver === 0 || ver > 100) continue;
        }
        const unmasked = Buffer.allocUnsafe(buf.length);
        for (let i = 0; i < buf.length; i++) unmasked[i] = buf[i] ^ key;
        const keyHex = `0x${key.toString(16).padStart(2, '0')}`;
        let repairedFile = null;
        if (repairOut) {
            fs.mkdirSync(path.dirname(repairOut), { recursive: true });
            fs.writeFileSync(repairOut, unmasked);
            repairedFile = { path: repairOut, xorKey: keyHex, unmaskedFormat: spec.name, bytes: unmasked.length, sha256: sha256Hex(unmasked) };
        }
        // If unmasked container is supported by StegoMedia, inspect it in-memory too!
        let inner = null;
        if (['PNG', 'WAV', 'ZIP', 'PDF', 'OLE2'].includes(spec.name)) {
            try { inner = analyzeStegoMedia(unmasked, { outDir, extraCribs }); } catch { }
        }
        const flags = new Set(extractFlags(unmasked.subarray(0, Math.min(unmasked.length, 262144)).toString('latin1'), extraCribs));
        for (const f of inner?.flags ?? []) flags.add(f);
        return {
            format: `XOR_${spec.name}`,
            xorKey: keyHex,
            unmaskedFormat: spec.name,
            anomalies: [
                `Whole-file 1-byte XOR obfuscation (key=${keyHex}) over ${spec.name} container!${repairedFile ? ` Unmasked file written to ${repairOut}.` : ' Pass repair_out to save unmasked file.'}`,
                ...(inner?.anomalies ?? []),
            ],
            metadata: inner?.metadata ?? [],
            lsbHits: inner?.lsbHits ?? [],
            ...(inner?.entries ? { entryCount: inner.entryCount, entries: inner.entries } : {}),
            ...(repairedFile ? { repairedFile } : {}),
            flags: [...flags],
        };
    }
    return null;
}

// ───────────────────────── 1.8.0: GIF87a/GIF89a Multi-Frame LZW & Timing Stego + NBT + .git/index + .DS_Store ─────────────────────────

const GIF_MORSE_MAP = {
    '.-': 'A', '-...': 'B', '-.-.': 'C', '-..': 'D', '.': 'E', '..-.': 'F',
    '--.': 'G', '....': 'H', '..': 'I', '.---': 'J', '-.-': 'K', '.-..': 'L',
    '--': 'M', '-.': 'N', '---': 'O', '.--.': 'P', '--.-': 'Q', '.-.': 'R',
    '...': 'S', '-': 'T', '..-': 'U', '...-': 'V', '.--': 'W', '-..-': 'X',
    '-.--': 'Y', '--..': 'Z', '-----': '0', '.----': '1', '..---': '2',
    '...--': '3', '....-': '4', '.....': '5', '-....': '6', '--...': '7',
    '---..': '8', '----.': '9', '..--.-': '_', '-....-': '-',
};

function gifLzwDecode(minCodeSize, compBuf, maxPixels = 2_000_000) {
    if (minCodeSize < 2 || minCodeSize > 11) return new Uint8Array(0);
    const clearCode = 1 << minCodeSize;
    const eoiCode = clearCode + 1;
    let codeSize = minCodeSize + 1;
    let nextCode = eoiCode + 1;
    const prefix = new Int32Array(4096);
    const suffix = new Uint8Array(4096);
    const stack = new Uint8Array(4096);
    for (let i = 0; i < clearCode; i++) { prefix[i] = -1; suffix[i] = i; }

    const out = new Uint8Array(maxPixels);
    let outPos = 0;
    let bitPos = 0;
    const totalBits = compBuf.length * 8;
    const readCode = () => {
        if (bitPos + codeSize > totalBits) return -1;
        let code = 0;
        for (let b = 0; b < codeSize; b++) {
            const idx = bitPos + b;
            if ((compBuf[idx >>> 3] >>> (idx & 7)) & 1) code |= (1 << b);
        }
        bitPos += codeSize;
        return code;
    };

    let oldCode = -1;
    let firstChar = 0;
    while (outPos < maxPixels) {
        const code = readCode();
        if (code < 0 || code === eoiCode) break;
        if (code === clearCode) {
            codeSize = minCodeSize + 1;
            nextCode = eoiCode + 1;
            oldCode = -1;
            continue;
        }
        let inCode = code;
        let sp = 0;
        if (code >= nextCode) {
            if (oldCode < 0) break;
            stack[sp++] = firstChar;
            inCode = oldCode;
        }
        while (inCode >= clearCode && sp < 4095) {
            stack[sp++] = suffix[inCode];
            inCode = prefix[inCode];
            if (inCode < 0) break;
        }
        if (inCode < 0 || inCode >= clearCode) break;
        firstChar = suffix[inCode];
        stack[sp++] = firstChar;
        while (sp > 0 && outPos < maxPixels) out[outPos++] = stack[--sp];

        if (oldCode >= 0 && nextCode < 4096) {
            prefix[nextCode] = oldCode;
            suffix[nextCode] = firstChar;
            nextCode++;
            if (nextCode === (1 << codeSize) && codeSize < 12) codeSize++;
        }
        oldCode = code;
    }
    return out.subarray(0, outPos);
}

function decodeBitsToAsciiCandidates(bitsStr, labelPrefix, extraCribs = []) {
    const out = [];
    for (const [tag, bStr] of [[`${labelPrefix}(0/1)`, bitsStr], [`${labelPrefix}(inv)`, [...bitsStr].map(b => b === '0' ? '1' : '0').join('')]]) {
        for (const width of [8, 7]) {
            for (let off = 0; off < Math.min(width, bStr.length - width * 4); off++) {
                const bytes = [];
                for (let i = off; i + width <= bStr.length; i += width) {
                    bytes.push(parseInt(bStr.slice(i, i + width), 2));
                }
                if (bytes.length < 4) continue;
                let pr = 0;
                for (const v of bytes) if ((v >= 0x20 && v <= 0x7e) || v === 0x0a || v === 0x0d) pr++;
                const txt = Buffer.from(bytes).toString('latin1');
                const fl = extractFlags(txt, extraCribs);
                if (fl.length || (off === 0 && pr / bytes.length >= 0.88)) {
                    out.push({ channel: `${tag}-${width}bit${off ? `+${off}` : ''}`, text: txt.replace(/[^\x20-\x7e]/g, '.').slice(0, 240), flags: fl });
                    if (fl.length) break;
                }
            }
        }
    }
    return out;
}

export function analyzeGif(buf, { outPng = '', extraCribs = [] } = {}) {
    const ver = buf.subarray(0, 6).toString('ascii');
    if (ver !== 'GIF87a' && ver !== 'GIF89a') throw new Error('Not a valid GIF87a/GIF89a file');
    if (buf.length < 14) throw new Error('Truncated GIF header');

    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    const packed = buf[10];
    const hasGct = (packed & 0x80) !== 0;
    const gctCount = 1 << ((packed & 0x07) + 1);
    let pos = 13;
    let gct = null;
    if (hasGct && pos + gctCount * 3 <= buf.length) {
        gct = buf.subarray(pos, pos + gctCount * 3);
        pos += gctCount * 3;
    }

    const readSubBlocks = () => {
        const chunks = [];
        while (pos < buf.length) {
            const sz = buf[pos++];
            if (sz === 0) break;
            chunks.push(buf.subarray(pos, Math.min(buf.length, pos + sz)));
            pos = Math.min(buf.length, pos + sz);
        }
        return Buffer.concat(chunks);
    };

    const comments = [];
    const frames = [];
    let pendingDelay = 0;
    let pendingTrans = -1;
    let pendingDisposal = 0;
    let trailerOffset = -1;

    while (pos < buf.length && frames.length < 600) {
        const intro = buf[pos++];
        if (intro === 0x3b) { trailerOffset = pos; break; }
        if (intro === 0x21) {
            if (pos >= buf.length) break;
            const extLabel = buf[pos++];
            if (extLabel === 0xf9 && pos + 6 <= buf.length && buf[pos] === 4) {
                const gcePacked = buf[pos + 1];
                pendingDisposal = (gcePacked >>> 2) & 0x07;
                pendingDelay = buf.readUInt16LE(pos + 2);
                pendingTrans = (gcePacked & 0x01) ? buf[pos + 4] : -1;
                pos += 6; // blockSize(1) + 4 bytes + terminator(1)
            }
            else if (extLabel === 0xfe) {
                const cBuf = readSubBlocks();
                const cTxt = cBuf.toString('utf8').trim();
                if (cTxt) comments.push(cTxt);
            }
            else {
                readSubBlocks();
            }
        }
        else if (intro === 0x2c) {
            if (pos + 9 > buf.length) break;
            const left = buf.readUInt16LE(pos);
            const top = buf.readUInt16LE(pos + 2);
            const fw = buf.readUInt16LE(pos + 4);
            const fh = buf.readUInt16LE(pos + 6);
            const fPacked = buf[pos + 8];
            pos += 9;
            let lct = null;
            if (fPacked & 0x80) {
                const lctCount = 1 << ((fPacked & 0x07) + 1);
                if (pos + lctCount * 3 <= buf.length) {
                    lct = buf.subarray(pos, pos + lctCount * 3);
                    pos += lctCount * 3;
                }
            }
            if (pos >= buf.length) break;
            const minCode = buf[pos++];
            const compData = readSubBlocks();
            frames.push({
                index: frames.length,
                left, top, width: fw, height: fh,
                interlaced: (fPacked & 0x40) !== 0,
                delayCs: pendingDelay,
                transIndex: pendingTrans,
                disposal: pendingDisposal,
                palette: lct || gct,
                minCode,
                compData,
            });
            pendingDelay = 0;
            pendingTrans = -1;
            pendingDisposal = 0;
        }
        else {
            break;
        }
    }

    const flags = new Set();
    const anomalies = [];
    const metadata = [];
    const timingHits = [];

    for (const c of comments) {
        metadata.push({ key: 'GIF:Comment', value: c.slice(0, 500) });
        for (const f of extractFlags(c, extraCribs)) flags.add(f);
    }
    if (trailerOffset > 0 && trailerOffset < buf.length) {
        const trail = buf.subarray(trailerOffset);
        anomalies.push(`GIF has ${trail.length} trailing byte(s) after 0x3B trailer (head=0x${trail.subarray(0, Math.min(16, trail.length)).toString('hex')})`);
        for (const f of extractFlags(trail.toString('latin1'), extraCribs)) flags.add(f);
    }

    // 1. Frame-delay timing stego analysis
    const delays = frames.map(f => f.delayCs);
    const uniqDelays = [...new Set(delays)].sort((a, b) => a - b);
    if (frames.length >= 8 && uniqDelays.length >= 2 && uniqDelays.length <= 5) {
        anomalies.push(`Animated GIF (${frames.length} frames) uses discrete frame delays [${uniqDelays.join(', ')} cs] — checking timing bitstream/Morse!`);
        if (uniqDelays.length === 2) {
            const [d0, d1] = uniqDelays;
            const bits = delays.map(d => (d === d0 ? '0' : '1')).join('');
            for (const cand of decodeBitsToAsciiCandidates(bits, `GIF-Delay(${d0}/${d1}cs)`, extraCribs)) {
                timingHits.push(cand);
                for (const f of cand.flags) flags.add(f);
            }
        }
        else if (uniqDelays.length === 3) {
            // Morse over frame delays: shortest = '.', middle = '-', longest = separator ' '
            const [dDot, dDash, dSep] = uniqDelays;
            const morseTokens = delays.map(d => (d === dDot ? '.' : d === dDash ? '-' : ' ')).join('').split(/\s+/).filter(Boolean);
            if (morseTokens.length >= 4 && morseTokens.every(t => GIF_MORSE_MAP[t])) {
                const pt = morseTokens.map(t => GIF_MORSE_MAP[t]).join('');
                const fl = extractFlags(pt, extraCribs);
                timingHits.push({ channel: `GIF-Delay-Morse(${dDot}=.,${dDash}=-,${dSep}=sep)`, text: pt, flags: fl });
                for (const f of fl) flags.add(f);
            }
        }
    }

    // 2. Decode pixel frames & render composite / XOR / contact-sheet PNG when multi-frame or outPng requested
    let montageFile = null;
    const canRenderPixels = width > 0 && height > 0 && width * height <= 1_500_000 && frames.length >= 1;
    if (canRenderPixels && (frames.length >= 2 || outPng)) {
        const pixCount = width * height;
        const canvas = new Uint8Array(pixCount * 3).fill(255);
        const minComp = new Uint8Array(pixCount * 3).fill(255);
        const maxComp = new Uint8Array(pixCount * 3).fill(0);
        const xorComp = new Uint8Array(pixCount * 3).fill(0);
        const frameSnapshots = [];
        const frameLumaBits = [];

        for (const fr of frames.slice(0, 512)) {
            const indices = gifLzwDecode(fr.minCode, fr.compData, fr.width * fr.height);
            const pal = fr.palette;
            let lumaSum = 0;
            let drawn = 0;
            for (let fy = 0; fy < fr.height; fy++) {
                const gy = fr.top + fy;
                if (gy < 0 || gy >= height) continue;
                for (let fx = 0; fx < fr.width; fx++) {
                    const gx = fr.left + fx;
                    if (gx < 0 || gx >= width) continue;
                    const idx = indices[fy * fr.width + fx] ?? 0;
                    if (idx === fr.transIndex) continue;
                    const r = pal && idx * 3 + 2 < pal.length ? pal[idx * 3] : (idx ? 255 : 0);
                    const g = pal && idx * 3 + 2 < pal.length ? pal[idx * 3 + 1] : (idx ? 255 : 0);
                    const b = pal && idx * 3 + 2 < pal.length ? pal[idx * 3 + 2] : (idx ? 255 : 0);
                    const p3 = (gy * width + gx) * 3;
                    canvas[p3] = r; canvas[p3 + 1] = g; canvas[p3 + 2] = b;
                    if (r < minComp[p3]) minComp[p3] = r;
                    if (g < minComp[p3 + 1]) minComp[p3 + 1] = g;
                    if (b < minComp[p3 + 2]) minComp[p3 + 2] = b;
                    if (r > maxComp[p3]) maxComp[p3] = r;
                    if (g > maxComp[p3 + 1]) maxComp[p3 + 1] = g;
                    if (b > maxComp[p3 + 2]) maxComp[p3 + 2] = b;
                    xorComp[p3] ^= r; xorComp[p3 + 1] ^= g; xorComp[p3 + 2] ^= b;
                    lumaSum += (r * 299 + g * 587 + b * 114) / 1000;
                    drawn++;
                }
            }
            frameLumaBits.push(drawn > 0 && (lumaSum / drawn) >= 128 ? '1' : '0');
            if (outPng && frameSnapshots.length < 36 && pixCount <= 262_144) {
                frameSnapshots.push(Uint8Array.from(canvas));
            }
            if (fr.disposal === 2) {
                for (let fy = 0; fy < fr.height; fy++) {
                    const gy = fr.top + fy;
                    if (gy < 0 || gy >= height) continue;
                    for (let fx = 0; fx < fr.width; fx++) {
                        const gx = fr.left + fx;
                        if (gx < 0 || gx >= width) continue;
                        const p3 = (gy * width + gx) * 3;
                        canvas[p3] = 255; canvas[p3 + 1] = 255; canvas[p3 + 2] = 255;
                    }
                }
            }
        }

        if (frameLumaBits.length >= 16 && frameLumaBits.includes('0') && frameLumaBits.includes('1')) {
            for (const cand of decodeBitsToAsciiCandidates(frameLumaBits.join(''), 'GIF-FrameLuma', extraCribs)) {
                timingHits.push(cand);
                for (const f of cand.flags) flags.add(f);
            }
        }

        if (outPng) {
            const gap = 4;
            const topW = width * 3 + gap * 2;
            const gridCols = frameSnapshots.length > 1 ? Math.min(6, frameSnapshots.length) : 0;
            const gridRows = gridCols > 0 ? Math.ceil(frameSnapshots.length / gridCols) : 0;
            const gridW = gridCols > 0 ? gridCols * width + (gridCols - 1) * gap : 0;
            const outW = Math.max(topW, gridW);
            const outH = height + (gridRows > 0 ? gap * 2 + gridRows * height + (gridRows - 1) * gap : 0);
            const outRgb = Buffer.alloc(outW * outH * 3, 30);

            const blit = (src, dstX, dstY) => {
                for (let y = 0; y < height; y++) {
                    const srcOff = y * width * 3;
                    const dstOff = ((dstY + y) * outW + dstX) * 3;
                    outRgb.set(src.subarray(srcOff, srcOff + width * 3), dstOff);
                }
            };
            blit(minComp, 0, 0);
            blit(maxComp, width + gap, 0);
            blit(xorComp, (width + gap) * 2, 0);
            for (let k = 0; k < frameSnapshots.length; k++) {
                const gx = (k % gridCols) * (width + gap);
                const gy = height + gap * 2 + Math.floor(k / gridCols) * (height + gap);
                blit(frameSnapshots[k], gx, gy);
            }
            const pngBytes = encodeRgbPng(outW, outH, outRgb);
            fs.mkdirSync(path.dirname(outPng), { recursive: true });
            fs.writeFileSync(outPng, pngBytes);
            montageFile = {
                path: outPng,
                layout: 'Top row: [Dark-Min Composite | Bright-Max Composite | Frame-XOR] + Bottom: Frame Grid',
                dimensions: { width: outW, height: outH },
                bytes: pngBytes.length,
                sha256: sha256Hex(pngBytes),
            };
        }
    }

    for (const th of timingHits) {
        metadata.push({ key: th.channel, value: th.text });
    }
    if (frames.length >= 2 && !outPng) {
        anomalies.push(`Multi-frame GIF (${frames.length} frames, ${width}×${height}) — run StegoMedia(path=..., action="gif_frames", out_png="gif_montage.png") to render composite overlay & frame contact sheet!`);
    }

    return {
        format: ver,
        dimensions: { width, height },
        frameCount: frames.length,
        uniqueDelaysCs: uniqDelays,
        timingCandidates: timingHits,
        ...(montageFile ? { repairedFile: montageFile, montageFile } : {}),
        metadata,
        anomalies,
        lsbHits: [],
        flags: [...flags],
    };
}

function tryDecompressNbt(buf) {
    if (buf.length < 4) return null;
    let raw = null;
    try {
        if (buf[0] === 0x1f && buf[1] === 0x8b) raw = zlib.gunzipSync(buf, { maxOutputLength: 16 * 1024 * 1024 });
        else if (buf[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(buf[1])) raw = zlib.inflateSync(buf, { maxOutputLength: 16 * 1024 * 1024 });
        else if (buf[0] === 0x0a) raw = buf;
    }
    catch { return null; }
    if (!raw || raw.length < 4 || raw[0] !== 0x0a) return null;
    const rootNameLen = raw.readUInt16BE(1);
    if (rootNameLen > 128 || 3 + rootNameLen >= raw.length) return null;
    const nextTag = raw[3 + rootNameLen];
    if (nextTag > 12) return null;
    return raw;
}

export function analyzeNbt(buf, { extraCribs = [] } = {}) {
    const raw = tryDecompressNbt(buf);
    if (!raw) return null;
    let pos = 0;
    let nodes = 0;
    const stringEntries = [];
    const flags = new Set();

    const readStr = () => {
        if (pos + 2 > raw.length) { pos = raw.length; return ''; }
        const len = raw.readUInt16BE(pos); pos += 2;
        const s = raw.subarray(pos, Math.min(raw.length, pos + len)).toString('utf8');
        pos = Math.min(raw.length, pos + len);
        return s;
    };

    const readPayload = (tag, keyPath, depth) => {
        if (pos > raw.length || depth > 28 || ++nodes > 30000) { pos = raw.length; return; }
        switch (tag) {
            case 1: pos += 1; break;
            case 2: pos += 2; break;
            case 3: case 5: pos += 4; break;
            case 4: case 6: pos += 8; break;
            case 7: { // Byte_Array
                if (pos + 4 > raw.length) { pos = raw.length; break; }
                const len = raw.readInt32BE(pos); pos += 4;
                if (len < 0 || pos + len > raw.length) { pos = raw.length; break; }
                const sub = raw.subarray(pos, pos + len); pos += len;
                if (len >= 4 && len <= 4096) {
                    const txt = sub.toString('latin1');
                    for (const f of extractFlags(txt, extraCribs)) flags.add(f);
                }
                break;
            }
            case 8: { // String
                const val = readStr();
                if (val) {
                    for (const f of extractFlags(val, extraCribs)) flags.add(f);
                    if (stringEntries.length < 60 && (val.length >= 2 || /Text|Command|CustomName|pages|author|title|flag/i.test(keyPath))) {
                        stringEntries.push({ key: keyPath || 'root', value: val.slice(0, 300) });
                    }
                }
                break;
            }
            case 9: { // List
                if (pos + 5 > raw.length) { pos = raw.length; break; }
                const elemTag = raw[pos++];
                const count = raw.readInt32BE(pos); pos += 4;
                for (let i = 0; i < Math.min(Math.max(0, count), 8192) && pos < raw.length; i++) {
                    readPayload(elemTag, `${keyPath}[${i}]`, depth + 1);
                }
                break;
            }
            case 10: { // Compound
                while (pos < raw.length) {
                    const childTag = raw[pos++];
                    if (childTag === 0) break;
                    const childName = readStr();
                    readPayload(childTag, keyPath ? `${keyPath}.${childName}` : childName, depth + 1);
                }
                break;
            }
            case 11: { // Int_Array
                if (pos + 4 > raw.length) { pos = raw.length; break; }
                const count = raw.readInt32BE(pos); pos += 4;
                if (count < 0 || pos + count * 4 > raw.length) { pos = raw.length; break; }
                if (count >= 4 && count <= 256) {
                    const ints = [];
                    for (let i = 0; i < count; i++) ints.push(raw.readInt32BE(pos + i * 4));
                    if (ints.every(v => v >= 0x20 && v <= 0x7e)) {
                        const s = String.fromCharCode(...ints);
                        stringEntries.push({ key: `${keyPath}(IntArrayASCII)`, value: s });
                        for (const f of extractFlags(s, extraCribs)) flags.add(f);
                    }
                }
                pos += count * 4;
                break;
            }
            case 12: { // Long_Array
                if (pos + 4 > raw.length) { pos = raw.length; break; }
                const count = raw.readInt32BE(pos); pos += 4;
                if (count < 0) { pos = raw.length; break; }
                pos = Math.min(raw.length, pos + count * 8);
                break;
            }
            default:
                pos = raw.length;
        }
    };

    const rootTag = raw[pos++];
    const rootName = readStr();
    readPayload(rootTag, rootName, 0);

    return {
        format: 'NBT',
        uncompressedBytes: raw.length,
        nodeCount: nodes,
        metadata: stringEntries.map(e => ({ key: `NBT:${e.key}`, value: e.value })),
        anomalies: stringEntries.length ? [`Parsed Minecraft/Binary NBT Compound (${nodes} tags, ${stringEntries.length} string entries)`] : [],
        lsbHits: [],
        flags: [...flags],
    };
}

export function analyzeGitIndex(buf, { extraCribs = [] } = {}) {
    if (buf.length < 12 || buf.subarray(0, 4).toString('ascii') !== 'DIRC') return null;
    const version = buf.readUInt32BE(4);
    const entryCount = Math.min(buf.readUInt32BE(8), 2000);
    if (version < 2 || version > 4) return null;

    let pos = 12;
    let prevPath = '';
    const gitEntries = [];
    const flags = new Set();

    for (let i = 0; i < entryCount && pos + 62 <= buf.length; i++) {
        const entryStart = pos;
        const mode = buf.readUInt32BE(pos + 24);
        const fileSize = buf.readUInt32BE(pos + 36);
        const sha1 = buf.subarray(pos + 40, pos + 60).toString('hex');
        const flagsU16 = buf.readUInt16BE(pos + 60);
        pos += 62;
        if (version >= 3 && (flagsU16 & 0x4000)) pos += 2; // extended flags

        let filePath = '';
        if (version === 4) {
            let stripLen = 0, b = buf[pos++];
            stripLen = b & 0x7f;
            while (b & 0x80 && pos < buf.length) { b = buf[pos++]; stripLen = ((stripLen + 1) << 7) | (b & 0x7f); }
            const nul = buf.indexOf(0, pos);
            if (nul < 0) break;
            const suffix = buf.subarray(pos, nul).toString('utf8');
            pos = nul + 1;
            filePath = prevPath.slice(0, Math.max(0, prevPath.length - stripLen)) + suffix;
        }
        else {
            const nul = buf.indexOf(0, pos);
            if (nul < 0) break;
            filePath = buf.subarray(pos, nul).toString('utf8');
            const used = (nul - entryStart) + 1;
            const pad = (8 - (used % 8)) % 8;
            pos = nul + 1 + pad;
        }
        prevPath = filePath;
        for (const f of extractFlags(filePath, extraCribs)) flags.add(f);
        gitEntries.push({
            path: filePath,
            sha1,
            objectPath: `.git/objects/${sha1.slice(0, 2)}/${sha1.slice(2)}`,
            size: fileSize,
            mode: `0${mode.toString(8)}`,
        });
    }

    return {
        format: `GIT_INDEX_v${version}`,
        entryCount: gitEntries.length,
        gitEntries,
        metadata: gitEntries.slice(0, 30).map(e => ({ key: e.path, value: `${e.objectPath} (${e.size}B)` })),
        anomalies: [`Parsed .git/index v${version} (${gitEntries.length} staged files) — fetch .git/objects/<2>/<38> and zlib-inflate!`],
        lsbHits: [],
        flags: [...flags],
    };
}

const DS_STORE_CODES = new Set(['Iloc', 'bwsp', 'fwi0', 'fwsw', 'fwvh', 'icvp', 'lsvp', 'lsvP', 'vSrn', 'cmmt', 'ptbL', 'ptbN', 'lg1S', 'logS', 'modD', 'moDD', 'ph1S', 'phyS', 'BKGD', 'ICVO']);

export function analyzeDsStore(buf, { extraCribs = [] } = {}) {
    if (buf.length < 36 || buf.readUInt32BE(0) !== 1 || buf.subarray(4, 8).toString('ascii') !== 'Bud1') return null;
    const names = new Set();
    const comments = [];
    const flags = new Set();

    for (let i = 32; i + 12 <= buf.length; i++) {
        const charLen = buf.readUInt32BE(i);
        if (charLen < 1 || charLen > 128) continue;
        const strEnd = i + 4 + charLen * 2;
        if (strEnd + 8 > buf.length) continue;
        const code = buf.subarray(strEnd, strEnd + 4).toString('ascii');
        if (!DS_STORE_CODES.has(code)) continue;
        const typeTag = buf.subarray(strEnd + 4, strEnd + 8).toString('ascii');
        if (!/^(?:blob|bool|long|shor|ustr|comp|dutc|type)$/.test(typeTag)) continue;

        // Decode UTF-16BE filename
        const u16 = Buffer.allocUnsafe(charLen * 2);
        for (let k = 0; k < charLen; k++) {
            u16[k * 2] = buf[i + 4 + k * 2 + 1];
            u16[k * 2 + 1] = buf[i + 4 + k * 2];
        }
        const name = u16.toString('utf16le');
        if (!/^[\x20-\x7e\u4e00-\u9fff._-]+$/.test(name)) continue;
        names.add(name);
        for (const f of extractFlags(name, extraCribs)) flags.add(f);

        if (code === 'cmmt' && typeTag === 'ustr' && strEnd + 12 <= buf.length) {
            const cLen = Math.min(buf.readUInt32BE(strEnd + 8), 256);
            if (strEnd + 12 + cLen * 2 <= buf.length) {
                const cu = Buffer.allocUnsafe(cLen * 2);
                for (let k = 0; k < cLen; k++) {
                    cu[k * 2] = buf[strEnd + 12 + k * 2 + 1];
                    cu[k * 2 + 1] = buf[strEnd + 12 + k * 2];
                }
                const cStr = cu.toString('utf16le');
                comments.push(`${name}: ${cStr}`);
                for (const f of extractFlags(cStr, extraCribs)) flags.add(f);
            }
        }
        i = strEnd + 7;
    }

    const fileList = [...names];
    return {
        format: 'MACOS_DS_STORE',
        discoveredFiles: fileList,
        metadata: [
            ...(fileList.length ? [{ key: 'DS_Store:Files', value: fileList.join(', ') }] : []),
            ...comments.map(c => ({ key: 'DS_Store:SpotlightComment', value: c })),
        ],
        anomalies: [`Parsed macOS .DS_Store (Bud1): ${fileList.length} leaked file/folder name(s) [${fileList.slice(0, 12).join(', ')}]`],
        lsbHits: [],
        flags: [...flags],
    };
}

function readRar5Vint(buf, start) {
    let val = 0n;
    let shift = 0n;
    let pos = start;
    for (let i = 0; i < 10 && pos < buf.length; i++) {
        const b = buf[pos++];
        val |= BigInt(b & 0x7f) << shift;
        if ((b & 0x80) === 0)
            return [Number(val), pos, val];
        shift += 7n;
    }
    return [Number(val), pos, val];
}

function encodeRar5Vint(nVal) {
    let v = BigInt(nVal);
    if (v < 0n) v = 0n;
    const bytes = [];
    do {
        let b = Number(v & 0x7fn);
        v >>= 7n;
        if (v > 0n) b |= 0x80;
        bytes.push(b);
    } while (v > 0n);
    return Buffer.from(bytes);
}

export function analyzeRar(buf, { repairOut = '', extraCribs = [] } = {}) {
    const isRar5 = buf.length >= 8 && buf.subarray(0, 8).toString('hex') === '526172211a070100';
    const isRar4 = !isRar5 && buf.length >= 7 && buf.subarray(0, 7).toString('hex') === '526172211a0700';
    if (!isRar4 && !isRar5)
        throw new Error('Invalid RAR4/RAR5 signature');

    const entries = [];
    const anomalies = [];
    const metadata = [];
    const flags = new Set();
    let repairedFile = null;

    if (isRar4) {
        let pos = 7;
        let mainEncFlagOff = -1;
        let mainHdrRange = null;
        const pseudoFilePatches = [];
        let sawUnencryptedFileHdr = false;

        while (pos + 7 <= buf.length && entries.length < 500) {
            const headCrc = buf.readUInt16LE(pos);
            const headType = buf[pos + 2];
            const headFlags = buf.readUInt16LE(pos + 3);
            const headSize = buf.readUInt16LE(pos + 5);
            if (headSize < 7 || pos + headSize > buf.length)
                break;
            const hdrEnd = pos + headSize;
            const calcCrc16 = crc32(buf.subarray(pos + 2, hdrEnd)) & 0xffff;
            const crcOk = headCrc === calcCrc16;
            if (!crcOk) {
                // If MAIN_HEAD had MHD_PASSWORD and subsequent bytes are truly AES-encrypted, CRC won't match
                if (mainEncFlagOff >= 0 && !sawUnencryptedFileHdr) {
                    anomalies.push('RAR4 uses genuine Archive Header Encryption (MHD_PASSWORD=0x0080)');
                }
                else {
                    anomalies.push(`RAR4 block @ 0x${pos.toString(16)} header CRC16 mismatch (stored=0x${headCrc.toString(16)}, calc=0x${calcCrc16.toString(16)})`);
                }
                break;
            }

            let addSize = (headFlags & 0x8000) && pos + 11 <= hdrEnd ? buf.readUInt32LE(pos + 7) : 0;
            if (headType === 0x73) { // MAIN_HEAD
                if (headFlags & 0x0080) {
                    mainEncFlagOff = pos + 3;
                    mainHdrRange = [pos, hdrEnd];
                }
            }
            else if (headType === 0x74 && headSize >= 32) { // FILE_HEAD
                sawUnencryptedFileHdr = true;
                const packLow = buf.readUInt32LE(pos + 7);
                const unpLow = buf.readUInt32LE(pos + 11);
                const fileCrc = buf.readUInt32LE(pos + 16);
                const method = buf[pos + 25]; // 0x30 = Store
                const nameSize = buf.readUInt16LE(pos + 26);
                let nameOff = 32;
                let packSize = packLow;
                let unpSize = unpLow;
                if ((headFlags & 0x0100) && headSize >= 40) {
                    packSize += buf.readUInt32LE(pos + 32) * 0x100000000;
                    unpSize += buf.readUInt32LE(pos + 36) * 0x100000000;
                    nameOff = 40;
                }
                addSize = packSize;
                const nameBytes = buf.subarray(pos + nameOff, Math.min(hdrEnd, pos + nameOff + nameSize));
                const nul = nameBytes.indexOf(0);
                const name = (nul >= 0 ? nameBytes.subarray(0, nul) : nameBytes).toString('utf8');
                for (const f of extractFlags(name, extraCribs)) flags.add(f);

                const isPassFlag = (headFlags & 0x0004) !== 0;
                const hasSalt = (headFlags & 0x0400) !== 0;
                const dataSlice = buf.subarray(hdrEnd, Math.min(buf.length, hdrEnd + packSize));
                const storedCrcMatch = method === 0x30 && dataSlice.length === unpSize && crc32(dataSlice) === fileCrc;
                const pseudoEncrypted = isPassFlag && (storedCrcMatch || !hasSalt || (packSize > 0 && packSize % 16 !== 0));
                let preview = '';
                if (method === 0x30 && (!isPassFlag || storedCrcMatch) && dataSlice.length > 0 && dataSlice.length <= 65536) {
                    const txt = dataSlice.toString('utf8');
                    for (const f of extractFlags(txt, extraCribs)) flags.add(f);
                    if (/^[\x09\x0a\x0d\x20-\x7e\u4e00-\u9fff]{1,400}/.test(txt))
                        preview = txt.slice(0, 240);
                }
                if (pseudoEncrypted) {
                    anomalies.push(`RAR4 File Header Pseudo-Encryption detected on "${name}" (LHD_PASSWORD=0x0004 set without valid AES salt/padding${storedCrcMatch ? ', raw CRC32 matches!' : ''})`);
                    pseudoFilePatches.push({ hdrStart: pos, hdrEnd });
                }
                entries.push({
                    name,
                    uncompSize: unpSize,
                    compSize: packSize,
                    crc32: `0x${fileCrc.toString(16).padStart(8, '0')}`,
                    method: method === 0x30 ? 'Store' : `RAR-v2.9(0x${method.toString(16)})`,
                    encryptionScheme: pseudoEncrypted ? 'pseudo-encrypted (RAR4 LHD_PASSWORD tampered)' : (isPassFlag ? 'RAR4-AES128' : 'none'),
                    pseudoEncrypted,
                    ...(preview ? { preview } : {}),
                });
            }
            else if (headType === 0x7a && headSize >= 32) { // SUB_HEAD (e.g. CMT comment)
                sawUnencryptedFileHdr = true;
                const packLow = buf.readUInt32LE(pos + 7);
                const method = buf[pos + 25];
                const nameSize = buf.readUInt16LE(pos + 26);
                addSize = packLow;
                const subName = buf.subarray(pos + 32, Math.min(hdrEnd, pos + 32 + nameSize)).toString('ascii');
                const dataSlice = buf.subarray(hdrEnd, Math.min(buf.length, hdrEnd + packLow));
                if (subName === 'CMT' && method === 0x30 && dataSlice.length > 0) {
                    const cmt = dataSlice.toString('utf8').replace(/\0+$/g, '').trim();
                    if (cmt) {
                        metadata.push({ key: 'RAR4:Comment', value: cmt.slice(0, 500) });
                        for (const f of extractFlags(cmt, extraCribs)) flags.add(f);
                    }
                }
            }
            else if (headType === 0x7b) { // ENDARC_HEAD
                const afterEnd = hdrEnd + addSize;
                if (afterEnd < buf.length) {
                    const trail = buf.subarray(afterEnd);
                    anomalies.push(`RAR4 has ${trail.length} trailing byte(s) after ENDARC`);
                    for (const f of extractFlags(trail.toString('latin1'), extraCribs)) flags.add(f);
                }
                break;
            }
            pos = hdrEnd + addSize;
        }

        const headerPseudo = mainEncFlagOff >= 0 && sawUnencryptedFileHdr;
        if (headerPseudo) {
            anomalies.push('RAR4 Archive Header Pseudo-Encryption detected (MHD_PASSWORD=0x0080 set in MAIN_HEAD while FILE_HEAD blocks are unencrypted!)');
        }
        if (repairOut && (headerPseudo || pseudoFilePatches.length > 0)) {
            const fixed = Buffer.from(buf);
            if (headerPseudo && mainHdrRange) {
                const [ms, me] = mainHdrRange;
                fixed.writeUInt16LE(fixed.readUInt16LE(ms + 3) & ~0x0080, ms + 3);
                fixed.writeUInt16LE(crc32(fixed.subarray(ms + 2, me)) & 0xffff, ms);
            }
            for (const fp of pseudoFilePatches) {
                fixed.writeUInt16LE(fixed.readUInt16LE(fp.hdrStart + 3) & ~0x0004, fp.hdrStart + 3);
                fixed.writeUInt16LE(crc32(fixed.subarray(fp.hdrStart + 2, fp.hdrEnd)) & 0xffff, fp.hdrStart);
            }
            fs.mkdirSync(path.dirname(repairOut), { recursive: true });
            fs.writeFileSync(repairOut, fixed);
            repairedFile = { path: repairOut, bytes: fixed.length, sha256: sha256Hex(fixed) };
        }

        return {
            format: 'RAR4',
            entryCount: entries.length,
            entries,
            ...(repairedFile ? { repairedFile } : {}),
            metadata,
            anomalies,
            lsbHits: [],
            flags: [...flags],
        };
    }

    // RAR5 parser + pseudo-encryption detector/unmasker
    let pos = 8;
    const outChunks = [buf.subarray(0, 8)];
    let modifiedRar5 = false;

    while (pos + 7 <= buf.length && entries.length < 500) {
        const blkStart = pos;
        const headCrc = buf.readUInt32LE(pos);
        const [hdrSize, bodyStart] = readRar5Vint(buf, pos + 4);
        const hdrEnd = bodyStart + hdrSize;
        if (hdrSize <= 0 || hdrEnd > buf.length)
            break;
        const calcCrc = crc32(buf.subarray(bodyStart, hdrEnd));
        if (headCrc !== calcCrc) {
            anomalies.push(`RAR5 block @ 0x${pos.toString(16)} header CRC32 mismatch (or encrypted headers follow)`);
            outChunks.push(buf.subarray(blkStart));
            break;
        }
        const [hdrType, p2] = readRar5Vint(buf, bodyStart);
        const [hdrFlags, p3] = readRar5Vint(buf, p2);
        let p = p3;
        let extraSize = 0;
        let dataSize = 0;
        if (hdrFlags & 0x01) [extraSize, p] = readRar5Vint(buf, p);
        if (hdrFlags & 0x02) [dataSize, p] = readRar5Vint(buf, p);
        const blkEnd = Math.min(buf.length, hdrEnd + dataSize);

        if (hdrType === 4) { // Archive encryption header
            // Check if the NEXT block has a valid unencrypted RAR5 header CRC -> fake Archive Encryption Header!
            let nextValidUnenc = false;
            if (blkEnd + 7 <= buf.length) {
                const nCrc = buf.readUInt32LE(blkEnd);
                const [nSz, nBody] = readRar5Vint(buf, blkEnd + 4);
                if (nSz > 0 && nBody + nSz <= buf.length && crc32(buf.subarray(nBody, nBody + nSz)) === nCrc) {
                    nextValidUnenc = true;
                }
            }
            if (nextValidUnenc) {
                anomalies.push('RAR5 Archive Encryption Header Pseudo-Encryption detected (type=4 header precedes unencrypted plain headers!)');
                modifiedRar5 = true;
                pos = blkEnd;
                continue; // Drop fake encryption header in repaired output!
            }
            anomalies.push('RAR5 uses genuine AES-256 Archive Header Encryption (type=4)');
            outChunks.push(buf.subarray(blkStart));
            break;
        }

        if (hdrType === 2 || hdrType === 3) { // File (2) or Service (3, e.g. CMT)
            const coreFieldStart = p;
            let fp = p;
            const [fileFlags, fp1] = readRar5Vint(buf, fp); fp = fp1;
            const [unpSize, fp2] = readRar5Vint(buf, fp); fp = fp2;
            const [, fp3] = readRar5Vint(buf, fp); fp = fp3; // attr
            if (fileFlags & 0x02) fp += 4; // mtime
            let dataCrc = null;
            if ((fileFlags & 0x04) && fp + 4 <= hdrEnd) {
                dataCrc = buf.readUInt32LE(fp);
                fp += 4;
            }
            const [compInfo, fp4] = readRar5Vint(buf, fp); fp = fp4;
            const compMethod = (compInfo >> 7) & 0x07;
            const [, fp5] = readRar5Vint(buf, fp); fp = fp5; // hostOs
            const [nameLen, fp6] = readRar5Vint(buf, fp); fp = fp6;
            const name = buf.subarray(fp, Math.min(hdrEnd, fp + nameLen)).toString('utf8');
            const coreFieldEnd = Math.min(hdrEnd, fp + nameLen);

            // Inspect Extra Area for File Encryption record (type = 0x01)
            let hasEncRecord = false;
            const keptExtraRecs = [];
            if (extraSize > 0 && hdrEnd - extraSize >= coreFieldEnd) {
                let ep = hdrEnd - extraSize;
                while (ep < hdrEnd) {
                    const recStart = ep;
                    const [recSz, rBody] = readRar5Vint(buf, ep);
                    if (recSz <= 0 || rBody + recSz > hdrEnd) break;
                    const [recType] = readRar5Vint(buf, rBody);
                    if (recType === 0x01) hasEncRecord = true;
                    else keptExtraRecs.push(buf.subarray(recStart, rBody + recSz));
                    ep = rBody + recSz;
                }
            }

            const dataSlice = buf.subarray(hdrEnd, blkEnd);
            if (hdrType === 3 && name === 'CMT' && compMethod === 0 && !hasEncRecord && dataSlice.length > 0) {
                const cmt = dataSlice.toString('utf8').replace(/\0+$/g, '').trim();
                if (cmt) {
                    metadata.push({ key: 'RAR5:Comment', value: cmt.slice(0, 500) });
                    for (const f of extractFlags(cmt, extraCribs)) flags.add(f);
                }
            }
            else if (hdrType === 2) {
                for (const f of extractFlags(name, extraCribs)) flags.add(f);
                const storedCrcMatch = compMethod === 0 && dataCrc !== null && dataSlice.length === unpSize && crc32(dataSlice) === dataCrc;
                const pseudoEncrypted = hasEncRecord && (storedCrcMatch || (dataSize > 0 && dataSize % 16 !== 0));
                let preview = '';
                if (compMethod === 0 && (!hasEncRecord || storedCrcMatch) && dataSlice.length > 0 && dataSlice.length <= 65536) {
                    const txt = dataSlice.toString('utf8');
                    for (const f of extractFlags(txt, extraCribs)) flags.add(f);
                    if (/^[\x09\x0a\x0d\x20-\x7e\u4e00-\u9fff]{1,400}/.test(txt))
                        preview = txt.slice(0, 240);
                }
                if (pseudoEncrypted) {
                    anomalies.push(`RAR5 File Encryption Pseudo-Encryption detected on "${name}" (extra recType=0x01 present while ${storedCrcMatch ? 'plain CRC32 matches raw payload' : 'payload size is not 16B AES block-aligned'}!)`);
                    const newExtra = Buffer.concat(keptExtraRecs);
                    const newHdrFlags = newExtra.length > 0 ? (hdrFlags | 0x01) : (hdrFlags & ~0x01);
                    const coreFields = buf.subarray(coreFieldStart, coreFieldEnd);
                    const bodyParts = [
                        encodeRar5Vint(hdrType),
                        encodeRar5Vint(newHdrFlags),
                        ...(newExtra.length > 0 ? [encodeRar5Vint(newExtra.length)] : []),
                        ...((hdrFlags & 0x02) ? [encodeRar5Vint(dataSize)] : []),
                        coreFields,
                        newExtra,
                    ];
                    const newBody = Buffer.concat(bodyParts);
                    const sizeVint = encodeRar5Vint(newBody.length);
                    const crcBuf = Buffer.allocUnsafe(4);
                    crcBuf.writeUInt32LE(crc32(newBody), 0);
                    outChunks.push(crcBuf, sizeVint, newBody, dataSlice);
                    modifiedRar5 = true;
                    entries.push({
                        name, uncompSize: unpSize, compSize: dataSize,
                        crc32: dataCrc !== null ? `0x${dataCrc.toString(16).padStart(8, '0')}` : 'none',
                        method: compMethod === 0 ? 'Store' : `RAR5-m${compMethod}`,
                        encryptionScheme: 'pseudo-encrypted (RAR5 extra record tampered)',
                        pseudoEncrypted: true,
                        ...(preview ? { preview } : {}),
                    });
                    pos = blkEnd;
                    continue;
                }
                entries.push({
                    name, uncompSize: unpSize, compSize: dataSize,
                    crc32: dataCrc !== null ? `0x${dataCrc.toString(16).padStart(8, '0')}` : 'none',
                    method: compMethod === 0 ? 'Store' : `RAR5-m${compMethod}`,
                    encryptionScheme: hasEncRecord ? 'RAR5-AES256' : 'none',
                    pseudoEncrypted: false,
                    ...(preview ? { preview } : {}),
                });
            }
        }
        else if (hdrType === 5) { // End of archive
            outChunks.push(buf.subarray(blkStart, blkEnd));
            if (blkEnd < buf.length) {
                const trail = buf.subarray(blkEnd);
                anomalies.push(`RAR5 has ${trail.length} trailing byte(s) after ENDARC`);
                outChunks.push(trail);
                for (const f of extractFlags(trail.toString('latin1'), extraCribs)) flags.add(f);
            }
            break;
        }

        outChunks.push(buf.subarray(blkStart, blkEnd));
        pos = blkEnd;
    }

    if (repairOut && modifiedRar5) {
        const fixed = Buffer.concat(outChunks);
        fs.mkdirSync(path.dirname(repairOut), { recursive: true });
        fs.writeFileSync(repairOut, fixed);
        repairedFile = { path: repairOut, bytes: fixed.length, sha256: sha256Hex(fixed) };
    }

    return {
        format: 'RAR5',
        entryCount: entries.length,
        entries,
        ...(repairedFile ? { repairedFile } : {}),
        metadata,
        anomalies,
        lsbHits: [],
        flags: [...flags],
    };
}

export function analyze7z(buf, { extraCribs = [] } = {}) {
    if (buf.length < 32 || buf.subarray(0, 6).toString('hex') !== '377abcaf271c')
        throw new Error('Invalid 7z signature header');
    const major = buf[6];
    const minor = buf[7];
    const startHeaderCrc = buf.readUInt32LE(8);
    const calcStartCrc = crc32(buf.subarray(12, 32));
    const startCrcOk = startHeaderCrc === calcStartCrc;
    const nextHeaderOffset = Number(buf.readBigUInt64LE(12));
    const nextHeaderSize = Number(buf.readBigUInt64LE(20));
    const nextHeaderCrc = buf.readUInt32LE(28);

    const anomalies = [];
    const metadata = [];
    const flags = new Set();
    const discoveredFiles = [];

    if (!startCrcOk) {
        anomalies.push(`7z StartHeader CRC32 mismatch (stored=0x${startHeaderCrc.toString(16)}, calc=0x${calcStartCrc.toString(16)})`);
    }

    const nhStart = 32 + nextHeaderOffset;
    const nhEnd = nhStart + nextHeaderSize;
    let headerMode = 'unknown';
    const codecs = [];

    if (nextHeaderOffset >= 0 && nextHeaderSize > 0 && nhEnd <= buf.length) {
        const nh = buf.subarray(nhStart, nhEnd);
        const calcNhCrc = crc32(nh);
        if (calcNhCrc !== nextHeaderCrc) {
            anomalies.push(`7z NextHeader CRC32 mismatch (stored=0x${nextHeaderCrc.toString(16)}, calc=0x${calcNhCrc.toString(16)})`);
        }
        headerMode = nh[0] === 0x01 ? 'UnencodedHeader' : nh[0] === 0x17 ? 'EncodedHeader' : `0x${nh[0].toString(16)}`;
        if (nh.indexOf(Buffer.from([0x06, 0xf1, 0x07, 0x01])) >= 0) {
            codecs.push('7zAES (AES-256-SHA256)');
        }
        if (nh.indexOf(Buffer.from([0x03, 0x01, 0x01])) >= 0) codecs.push('LZMA');
        if (nh.includes(0x21)) codecs.push('LZMA2');

        // Extract UTF-16LE filenames if header is unencoded (or partially unencrypted)
        const u16 = nh.toString('utf16le');
        for (const m of u16.matchAll(/[\w\-. /\\()\u4e00-\u9fff]{3,120}\.[A-Za-z0-9]{1,8}/g)) {
            const fn = m[0].trim();
            if (discoveredFiles.length < 40 && !discoveredFiles.includes(fn))
                discoveredFiles.push(fn);
            for (const f of extractFlags(fn, extraCribs)) flags.add(f);
        }
        for (const f of extractFlags(u16, extraCribs)) flags.add(f);

        // If single tiny stored file is inside `[32 .. nhStart]` without AES/LZMA, scan plain text!
        if (headerMode === 'UnencodedHeader' && !codecs.includes('7zAES (AES-256-SHA256)') && nhStart > 32 && nhStart - 32 <= 65536) {
            const packData = buf.subarray(32, nhStart).toString('utf8');
            for (const f of extractFlags(packData, extraCribs)) flags.add(f);
        }

        if (nhEnd < buf.length) {
            const trail = buf.subarray(nhEnd);
            anomalies.push(`7z archive has ${trail.length} trailing byte(s) after NextHeader (expected EOF=${nhEnd}, actual=${buf.length})`);
            for (const f of extractFlags(trail.toString('latin1'), extraCribs)) flags.add(f);
        }
    }
    else if (nhEnd > buf.length) {
        anomalies.push(`7z NextHeader points past EOF (offset=${nhStart}, size=${nextHeaderSize}, fileSize=${buf.length})`);
    }

    if (discoveredFiles.length) {
        metadata.push({ key: '7z:Files', value: discoveredFiles.join(', ') });
    }
    if (codecs.length) {
        metadata.push({ key: '7z:Codecs', value: codecs.join(', ') });
    }

    return {
        format: `7Z_v${major}.${minor}`,
        headerMode,
        codecs,
        discoveredFiles,
        nextHeaderOffset,
        nextHeaderSize,
        startCrcOk,
        metadata,
        anomalies,
        lsbHits: [],
        flags: [...flags],
    };
}

function parseJpegSofDimensions(buf) {
    let p = 2;
    while (p + 4 <= buf.length) {
        if (buf[p] !== 0xff) { p++; continue; }
        while (p < buf.length && buf[p] === 0xff) p++;
        if (p >= buf.length) break;
        const m = buf[p++];
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
        if (m === 0xd9 || m === 0xda) break;
        if (p + 2 > buf.length) break;
        const sLen = buf.readUInt16BE(p);
        if (sLen < 2 || p + sLen > buf.length) break;
        if ((m === 0xc0 || m === 0xc1 || m === 0xc2) && sLen >= 8) {
            return { precision: buf[p + 2], height: buf.readUInt16BE(p + 3), width: buf.readUInt16BE(p + 5), components: buf[p + 7], progressive: m === 0xc2 };
        }
        p += sLen;
    }
    return null;
}

function parseExifTiffSegment(tiff, metadata, extraCribs, flags) {
    if (tiff.length < 8) return { thumbBuf: null };
    const order = tiff.subarray(0, 2).toString('ascii');
    if (order !== 'II' && order !== 'MM') return { thumbBuf: null };
    const le = order === 'II';
    const r16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
    const r32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
    if (r16(2) !== 0x002a) return { thumbBuf: null };

    const TAG_NAMES = {
        0x010e: 'Exif:ImageDescription',
        0x010f: 'Exif:Make',
        0x0110: 'Exif:Model',
        0x0131: 'Exif:Software',
        0x0132: 'Exif:DateTime',
        0x013b: 'Exif:Artist',
        0x8298: 'Exif:Copyright',
        0x9003: 'Exif:DateTimeOriginal',
        0x9286: 'Exif:UserComment',
        0x9c9b: 'Exif:XPTitle',
        0x9c9c: 'Exif:XPComment',
        0x9c9d: 'Exif:XPAuthor',
        0x9c9e: 'Exif:XPKeywords',
        0x9c9f: 'Exif:XPSubject',
        0xa420: 'Exif:ImageUniqueID',
        0xa430: 'Exif:CameraOwnerName',
        0xa431: 'Exif:BodySerialNumber',
    };
    const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
    const visited = new Set();
    let thumbOffset = 0;
    let thumbLength = 0;

    const walkIfd = (ifdOff) => {
        if (!ifdOff || ifdOff < 8 || ifdOff + 2 > tiff.length || visited.has(ifdOff) || visited.size >= 8) return 0;
        visited.add(ifdOff);
        const count = r16(ifdOff);
        if (count > 512) return 0;
        let ePos = ifdOff + 2;
        for (let i = 0; i < count && ePos + 12 <= tiff.length; i++, ePos += 12) {
            const tag = r16(ePos);
            const typ = r16(ePos + 2);
            const cnt = r32(ePos + 4);
            const valOrOff = r32(ePos + 8);
            if (tag === 0x8769 || tag === 0x8825) {
                walkIfd(valOrOff);
                continue;
            }
            if (tag === 0x0201) { thumbOffset = valOrOff; continue; }
            if (tag === 0x0202) { thumbLength = valOrOff; continue; }

            const unit = TYPE_SIZES[typ] ?? 0;
            if (!unit || cnt === 0 || cnt > 65536) continue;
            const byteLen = cnt * unit;
            let valSlice = null;
            if (byteLen <= 4) {
                valSlice = tiff.subarray(ePos + 8, ePos + 8 + byteLen);
            }
            else if (valOrOff + byteLen <= tiff.length) {
                valSlice = tiff.subarray(valOrOff, valOrOff + byteLen);
            }
            if (!valSlice) continue;

            if (tag >= 0x9c9b && tag <= 0x9c9f) {
                const txt = valSlice.toString('utf16le').replace(/\0+$/g, '').trim();
                if (txt) {
                    metadata.push({ key: TAG_NAMES[tag], value: txt.slice(0, 600) });
                    for (const f of extractFlags(txt, extraCribs)) flags.add(f);
                }
            }
            else if (tag === 0x9286) {
                let body = valSlice;
                let text = '';
                if (body.length >= 8) {
                    const hdr = body.subarray(0, 8).toString('ascii');
                    if (hdr.startsWith('UNICODE')) text = body.subarray(8).toString(le ? 'utf16le' : 'utf8');
                    else if (hdr.startsWith('ASCII') || hdr === '\0\0\0\0\0\0\0\0') text = body.subarray(8).toString('utf8');
                    else text = body.toString('utf8');
                }
                else {
                    text = body.toString('utf8');
                }
                text = text.replace(/\0+/g, ' ').trim();
                if (text) {
                    metadata.push({ key: 'Exif:UserComment', value: text.slice(0, 600) });
                    for (const f of extractFlags(text, extraCribs)) flags.add(f);
                }
            }
            else if (typ === 2 || TAG_NAMES[tag]) {
                const txt = valSlice.toString('utf8').replace(/\0+/g, ' ').trim();
                if (txt && /[ -~]/.test(txt)) {
                    metadata.push({ key: TAG_NAMES[tag] || `Exif:0x${tag.toString(16)}`, value: txt.slice(0, 600) });
                    for (const f of extractFlags(txt, extraCribs)) flags.add(f);
                }
            }
        }
        return ePos + 4 <= tiff.length ? r32(ePos) : 0;
    };

    const ifd0Off = r32(4);
    const ifd1Off = walkIfd(ifd0Off);
    if (ifd1Off) walkIfd(ifd1Off);

    let thumbBuf = null;
    if (thumbOffset > 0 && thumbLength > 8 && thumbOffset + thumbLength <= tiff.length) {
        const cand = tiff.subarray(thumbOffset, thumbOffset + thumbLength);
        if (cand[0] === 0xff && cand[1] === 0xd8 && cand[2] === 0xff) thumbBuf = cand;
    }
    if (!thumbBuf) {
        const nestedJpg = tiff.indexOf(Buffer.from([0xff, 0xd8, 0xff]), 8);
        if (nestedJpg >= 8) {
            const nestedEoi = tiff.lastIndexOf(Buffer.from([0xff, 0xd9]));
            if (nestedEoi > nestedJpg + 16) thumbBuf = tiff.subarray(nestedJpg, nestedEoi + 2);
        }
    }
    return { thumbBuf };
}

function analyzeJpeg(buf, { repairOut = '', outDir = '', extraCribs = [] } = {}) {
    const metadata = [];
    const anomalies = [];
    const flags = new Set();
    let dimensions = null;
    let dqtCount = 0;
    let eoiEnd = buf.length;
    let exifThumbnail = null;
    let repairedFile = null;

    let pos = 2;
    while (pos < buf.length) {
        if (buf[pos] !== 0xff) { pos++; continue; }
        while (pos < buf.length && buf[pos] === 0xff) pos++;
        if (pos >= buf.length) break;
        const marker = buf[pos++];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (marker === 0xd9) {
            eoiEnd = pos;
            break;
        }
        if (pos + 2 > buf.length) {
            anomalies.push(`Truncated JPEG marker 0xff${marker.toString(16)} at 0x${(pos - 2).toString(16)}`);
            break;
        }
        const segLen = buf.readUInt16BE(pos);
        if (segLen < 2 || pos + segLen > buf.length) {
            anomalies.push(`Truncated JPEG segment 0xff${marker.toString(16)} (declared ${segLen}B at 0x${pos.toString(16)})`);
            break;
        }
        const seg = buf.subarray(pos + 2, pos + segLen);

        if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && seg.length >= 6) {
            dimensions = {
                precision: seg[0],
                height: seg.readUInt16BE(1),
                width: seg.readUInt16BE(3),
                components: seg[5],
                progressive: marker === 0xc2,
            };
        }
        else if (marker === 0xdb) {
            dqtCount++;
        }
        else if (marker === 0xfe && seg.length > 0) {
            const com = seg.toString('utf8').replace(/\0+/g, ' ').trim();
            if (com) {
                metadata.push({ key: 'JPEG:COM', value: com.slice(0, 600) });
                for (const f of extractFlags(com, extraCribs)) flags.add(f);
            }
        }
        else if (marker === 0xe1 && seg.length >= 6) {
            if (seg.subarray(0, 6).toString('ascii') === 'Exif\0\0') {
                const tiff = seg.subarray(6);
                const { thumbBuf } = parseExifTiffSegment(tiff, metadata, extraCribs, flags);
                for (const f of extractFlags(tiff.toString('latin1'), extraCribs)) flags.add(f);
                if (thumbBuf) {
                    const thumbDim = parseJpegSofDimensions(thumbBuf);
                    exifThumbnail = {
                        bytes: thumbBuf.length,
                        ...(thumbDim ? { width: thumbDim.width, height: thumbDim.height } : {}),
                        sha256: sha256Hex(thumbBuf),
                    };
                    anomalies.push(`Embedded EXIF secondary JPEG thumbnail detected (${thumbBuf.length}B${thumbDim ? `, ${thumbDim.width}×${thumbDim.height}` : ''}) — may show pre-crop or alternate hidden image!${repairOut || outDir ? '' : ' Pass repair_out="exif_thumb.jpg" to extract it.'}`);
                    for (const f of extractFlags(thumbBuf.toString('latin1'), extraCribs)) flags.add(f);
                    if (outDir) {
                        fs.mkdirSync(outDir, { recursive: true });
                        const tp = path.join(outDir, 'exif_thumbnail.jpg');
                        fs.writeFileSync(tp, thumbBuf);
                        exifThumbnail.savedPath = tp;
                    }
                    if (repairOut && !repairedFile) {
                        fs.mkdirSync(path.dirname(repairOut), { recursive: true });
                        fs.writeFileSync(repairOut, thumbBuf);
                        repairedFile = { path: repairOut, extractedFrom: 'EXIF-Thumbnail-JPEG', bytes: thumbBuf.length, sha256: exifThumbnail.sha256 };
                    }
                }
            }
            else if (seg.toString('latin1').startsWith('http://ns.adobe.com/xap/1.0/')) {
                const xmp = seg.toString('utf8').replace(/\0+/g, ' ').replace(/\s+/g, ' ').trim();
                metadata.push({ key: 'JPEG:XMP', value: xmp.slice(0, 600) });
                for (const f of extractFlags(xmp, extraCribs)) flags.add(f);
            }
        }
        else if (marker === 0xed && seg.length > 14 && seg.subarray(0, 13).toString('ascii') === 'Photoshop 3.0') {
            const psRuns = (seg.subarray(14).toString('latin1').match(/[ -~]{5,}/g) ?? []).join(' · ');
            if (psRuns) metadata.push({ key: 'JPEG:Photoshop-8BIM', value: psRuns.slice(0, 600) });
            for (const f of extractFlags(seg.toString('latin1'), extraCribs)) flags.add(f);
        }

        pos += segLen;

        if (marker === 0xda) {
            // Scan entropy-coded SOS stream until unescaped non-RST marker (especially FF D9 EOI)
            while (pos < buf.length) {
                const ff = buf.indexOf(0xff, pos);
                if (ff < 0 || ff + 1 >= buf.length) { pos = buf.length; break; }
                let mIdx = ff + 1;
                while (mIdx < buf.length && buf[mIdx] === 0xff) mIdx++;
                if (mIdx >= buf.length) { pos = buf.length; break; }
                const nextM = buf[mIdx];
                if (nextM === 0x00 || (nextM >= 0xd0 && nextM <= 0xd7)) {
                    pos = mIdx + 1;
                    continue;
                }
                if (nextM === 0xd9) {
                    eoiEnd = mIdx + 1;
                    pos = eoiEnd;
                    break;
                }
                pos = mIdx - 1;
                break;
            }
            if (eoiEnd < buf.length && buf[eoiEnd - 2] === 0xff && buf[eoiEnd - 1] === 0xd9) break;
        }
    }

    const trailingBytes = Math.max(0, buf.length - eoiEnd);
    if (trailingBytes > 0) {
        const tail = buf.subarray(eoiEnd);
        let tailKind = `head=0x${tail.subarray(0, 16).toString('hex')}`;
        if (tail.length >= 4 && tail.readUInt32LE(0) === 0x04034b50) tailKind = 'embedded ZIP archive';
        else if (tail.length >= 6 && tail.subarray(0, 6).toString('hex') === '526172211a07') tailKind = 'embedded RAR archive';
        else if (tail.length >= 6 && tail.subarray(0, 6).toString('hex') === '377abcaf271c') tailKind = 'embedded 7z archive';
        else if (tail.length >= 4 && tail[0] === 0x89 && tail[1] === 0x50 && tail[2] === 0x4e && tail[3] === 0x47) tailKind = 'second appended PNG image';
        else if (tail.length >= 3 && tail[0] === 0xff && tail[1] === 0xd8 && tail[2] === 0xff) tailKind = 'second appended JPEG image';
        else if (tail.length >= 5 && tail.subarray(0, 5).toString('ascii') === '%PDF-') tailKind = 'appended PDF document';
        anomalies.push(`${trailingBytes} trailing byte(s) appended after JPEG EOI @ 0x${eoiEnd.toString(16)} (${tailKind}) — pass action="polyglot", out_dir="./carved" or repair_out to extract!`);
        for (const f of extractFlags(tail.toString('latin1'), extraCribs)) flags.add(f);
        const asciiTail = tail.subarray(0, 512).toString('utf8').replace(/\0+/g, ' ').trim();
        if (asciiTail && /^[ -~\r\n\t]{6,}$/.test(asciiTail)) {
            metadata.push({ key: 'JPEG:PostEOI-Text', value: asciiTail.slice(0, 500) });
        }
        if (repairOut && !repairedFile) {
            fs.mkdirSync(path.dirname(repairOut), { recursive: true });
            fs.writeFileSync(repairOut, tail);
            repairedFile = { path: repairOut, extractedFrom: 'JPEG-PostEOI', bytes: tail.length, sha256: sha256Hex(tail) };
        }
    }

    return {
        format: 'JPEG',
        dimensions,
        dqtCount,
        trailingBytes,
        ...(exifThumbnail ? { exifThumbnail } : {}),
        metadata,
        anomalies,
        lsbHits: [],
        repairedFile,
        flags: [...flags],
    };
}

export function unwrapWavFromZip(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 30 || buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04)
        return null;
    const allEntries = [];
    let encrypted = false;
    // Prefer Central Directory so Data-Descriptor (bit 3) entries have accurate compressedSize & localOffset
    let eocdPos = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            eocdPos = i;
            break;
        }
    }
    const candidates = [];
    if (eocdPos >= 0) {
        const cdSize = buf.readUInt32LE(eocdPos + 12);
        const cdOff = buf.readUInt32LE(eocdPos + 16);
        let p = cdOff;
        const end = Math.min(buf.length, cdOff + cdSize);
        while (p + 46 <= end && buf.readUInt32LE(p) === 0x02014b50) {
            const flags = buf.readUInt16LE(p + 8);
            const method = buf.readUInt16LE(p + 10);
            const compSize = buf.readUInt32LE(p + 20);
            const uncompSize = buf.readUInt32LE(p + 24);
            const fnLen = buf.readUInt16LE(p + 28);
            const exLen = buf.readUInt16LE(p + 30);
            const cmLen = buf.readUInt16LE(p + 32);
            const locOff = buf.readUInt32LE(p + 42);
            const name = buf.subarray(p + 46, p + 46 + fnLen).toString('utf8');
            if (!name.endsWith('/')) {
                allEntries.push(name);
                if (flags & 1) encrypted = true;
                if (locOff + 30 <= buf.length && buf.readUInt32LE(locOff) === 0x04034b50) {
                    const lFn = buf.readUInt16LE(locOff + 26);
                    const lEx = buf.readUInt16LE(locOff + 28);
                    const dataOff = locOff + 30 + lFn + lEx;
                    if (dataOff + compSize <= buf.length && uncompSize <= 64 * 1024 * 1024) {
                        candidates.push({ name, method, compSlice: buf.subarray(dataOff, dataOff + compSize), isWavExt: /\.wav$/i.test(name) });
                    }
                }
            }
            p += 46 + fnLen + exLen + cmLen;
        }
    }
    else {
        let p = 0;
        while (p + 30 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
            const flags = buf.readUInt16LE(p + 6);
            const method = buf.readUInt16LE(p + 8);
            const compSize = buf.readUInt32LE(p + 18);
            const uncompSize = buf.readUInt32LE(p + 22);
            const fnLen = buf.readUInt16LE(p + 26);
            const exLen = buf.readUInt16LE(p + 28);
            const name = buf.subarray(p + 30, p + 30 + fnLen).toString('utf8');
            const dataOff = p + 30 + fnLen + exLen;
            if (!name.endsWith('/')) {
                allEntries.push(name);
                if (flags & 1) encrypted = true;
                if (compSize > 0 && dataOff + compSize <= buf.length && uncompSize <= 64 * 1024 * 1024) {
                    candidates.push({ name, method, compSlice: buf.subarray(dataOff, dataOff + compSize), isWavExt: /\.wav$/i.test(name) });
                }
            }
            if (compSize === 0 && (flags & 8)) break;
            p = dataOff + compSize;
        }
    }
    candidates.sort((a, b) => Number(b.isWavExt) - Number(a.isWavExt));
    for (const c of candidates) {
        try {
            let raw = null;
            if (c.method === 0) raw = c.compSlice;
            else if (c.method === 8) raw = zlib.inflateRawSync(c.compSlice, { maxOutputLength: 64 * 1024 * 1024 });
            if (raw && raw.length >= 44 && raw.subarray(0, 4).toString('ascii') === 'RIFF' && raw.subarray(8, 12).toString('ascii') === 'WAVE') {
                return { wavBuf: raw, entryName: c.name, allEntries, encrypted: false };
            }
        }
        catch { }
    }
    return { wavBuf: null, entryName: '', allEntries, encrypted };
}

const SWF_TAG_NAMES = {
    0: 'End', 1: 'ShowFrame', 6: 'DefineBits', 11: 'DefineText', 12: 'DoAction', 14: 'DefineSound',
    20: 'DefineBitsLossless', 21: 'DefineBitsJPEG2', 33: 'DefineText2', 35: 'DefineBitsJPEG3',
    36: 'DefineBitsLossless2', 37: 'DefineEditText', 59: 'DoInitAction', 69: 'FileAttributes',
    76: 'SymbolClass', 77: 'Metadata', 82: 'DoABC', 87: 'DefineBinaryData', 90: 'DefineBitsJPEG4',
};

function analyzeSwf(buf, { outDir = '', extraCribs = [] } = {}) {
    const sig = buf.subarray(0, 3).toString('ascii');
    const version = buf[3];
    const declaredLen = buf.readUInt32LE(4);
    const anomalies = [];
    const metadata = [];
    const flags = new Set();

    let body = null;
    if (sig === 'FWS') {
        body = buf;
    }
    else if (sig === 'CWS') {
        try {
            const inflated = zlib.inflateSync(buf.subarray(8), { maxOutputLength: 64 * 1024 * 1024 });
            body = Buffer.concat([buf.subarray(0, 8), inflated]);
        }
        catch (e) {
            anomalies.push(`CWS zlib stream inflate failed (${e?.message || 'corrupted stream'})`);
            body = buf;
        }
    }
    else {
        anomalies.push('ZWS uses LZMA compression — header inspected; decompress body with Python lzma or JPEXS ffdec for deep ActionScript decompilation.');
        for (const f of extractFlags(buf.toString('latin1'), extraCribs)) flags.add(f);
        return {
            format: `SWF (${sig} v${version})`,
            swfInfo: { compression: sig, version, declaredBytes: declaredLen, frameCount: 0, frameRate: 0, tagCount: 0, tagSummary: [], actionStrings: [], carvedAssets: [] },
            metadata,
            anomalies,
            lsbHits: [],
            flags: [...flags],
        };
    }

    for (const f of extractFlags(body.toString('latin1'), extraCribs)) flags.add(f);

    let frameRate = 0, frameCount = 0, pos = 8;
    if (body.length >= 13) {
        const nBits = body[8] >>> 3;
        const rectBytes = Math.ceil((5 + 4 * nBits) / 8);
        if (8 + rectBytes + 4 <= body.length) {
            frameRate = Math.round((body.readUInt16LE(8 + rectBytes) / 256) * 100) / 100;
            frameCount = body.readUInt16LE(8 + rectBytes + 2);
            pos = 8 + rectBytes + 4;
        }
    }

    const tagCounts = new Map();
    const actionStrings = [];
    const seenStr = new Set();
    const carvedAssets = [];
    let tagCount = 0;

    while (pos + 2 <= body.length && tagCount < 20_000) {
        const hdr = body.readUInt16LE(pos);
        const tagCode = hdr >>> 6;
        let len = hdr & 0x3f;
        let dataStart = pos + 2;
        if (len === 0x3f) {
            if (pos + 6 > body.length) break;
            len = body.readUInt32LE(pos + 2);
            dataStart = pos + 6;
        }
        if (len < 0 || dataStart + len > body.length) {
            anomalies.push(`Truncated SWF tag #${tagCode} at offset ${pos}`);
            break;
        }
        tagCount++;
        const tName = SWF_TAG_NAMES[tagCode] || `Tag_${tagCode}`;
        tagCounts.set(tName, (tagCounts.get(tName) || 0) + 1);
        const payload = body.subarray(dataStart, dataStart + len);

        if ([12, 37, 59, 76, 77, 82].includes(tagCode) && payload.length > 0) {
            const matches = payload.toString('utf8').match(/[ -~]{5,180}/g) || [];
            for (const s of matches) {
                const clean = s.trim();
                if (clean.length >= 5 && !seenStr.has(clean) && actionStrings.length < 40) {
                    seenStr.add(clean);
                    actionStrings.push(clean);
                }
                for (const f of extractFlags(clean, extraCribs)) flags.add(f);
            }
        }
        if ([6, 14, 20, 21, 35, 36, 87, 90].includes(tagCode) && payload.length > 6) {
            const charId = payload.readUInt16LE(0);
            if (outDir && carvedAssets.length < 32) {
                fs.mkdirSync(outDir, { recursive: true });
                let assetBuf = null, ext = 'bin';
                const jpgIdx = payload.indexOf(Buffer.from([0xff, 0xd8, 0xff]), 2);
                const pngIdx = payload.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 2);
                if (jpgIdx >= 0) { assetBuf = payload.subarray(jpgIdx); ext = 'jpg'; }
                else if (pngIdx >= 0) { assetBuf = payload.subarray(pngIdx); ext = 'png'; }
                else if (tagCode === 14 && payload.length > 9) {
                    const sndFmt = payload[2] >>> 4;
                    ext = sndFmt === 2 ? 'mp3' : 'snd';
                    assetBuf = payload.subarray(sndFmt === 2 ? 9 : 7);
                }
                else if (tagCode === 87 && payload.length > 6) {
                    assetBuf = payload.subarray(6);
                }
                if (assetBuf?.length) {
                    const outFile = path.join(outDir, `swf_${tName}_id${charId}.${ext}`);
                    fs.writeFileSync(outFile, assetBuf);
                    carvedAssets.push({ tag: tName, charId, path: outFile, bytes: assetBuf.length });
                }
            }
        }
        pos = dataStart + len;
        if (tagCode === 0) break;
    }

    if (actionStrings.length) {
        metadata.push({ key: 'SWF:ActionScript/Symbol Strings', value: actionStrings.slice(0, 15).join(' | ') });
    }
    const tagSummary = [...tagCounts.entries()].map(([k, v]) => `${k}×${v}`);
    if ([6, 14, 20, 21, 35, 36, 87, 90].some(c => tagCounts.has(SWF_TAG_NAMES[c])) && !outDir) {
        anomalies.push('SWF embeds media/binary tags (DefineSound / DefineBitsJPEG / DefineBitsLossless / DefineBinaryData) — pass out_dir="./swf_assets" (or use JPEXS ffdec / swfextract) to extract embedded frames/audio!');
    }

    return {
        format: `SWF (${sig} v${version})`,
        swfInfo: {
            compression: sig,
            version,
            declaredBytes: declaredLen,
            inflatedBytes: body.length,
            frameCount,
            frameRate,
            tagCount,
            tagSummary,
            actionStrings,
            carvedAssets,
        },
        metadata,
        anomalies,
        lsbHits: [],
        flags: [...flags],
    };
}

export function analyzeStegoMedia(buf, { filePath = '', repairOut = '', outDir = '', extraCribs = [] } = {}) {
    if (!Buffer.isBuffer(buf) || buf.length < 8)
        throw new Error('Input buffer is empty or too short for media/archive stego inspection');
    if (repairOut && filePath && path.resolve(repairOut).toLowerCase() === path.resolve(filePath).toLowerCase())
        throw new Error('repair_out must be a separate output path — never overwrite original evidence');

    let res;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
        res = analyzePng(buf, { repairOut, outDir, extraCribs });
    else if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
        res = analyzeJpeg(buf, { repairOut, outDir, extraCribs });
    else if (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')
        res = analyzeGif(buf, { outPng: repairOut, extraCribs });
    else if (buf[0] === 0x42 && buf[1] === 0x4d)
        res = analyzeBmp(buf, { extraCribs });
    else if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE')
        res = analyzeWav(buf, { extraCribs });
    else if (buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05))
        res = analyzeZip(buf, { filePath, repairOut, extraCribs });
    else if (buf.length >= 7 && buf.subarray(0, 6).toString('hex') === '526172211a07')
        res = analyzeRar(buf, { repairOut, extraCribs });
    else if (buf.length >= 32 && buf.subarray(0, 6).toString('hex') === '377abcaf271c')
        res = analyze7z(buf, { extraCribs });
    else if (buf.subarray(0, 5).toString('ascii') === '%PDF-')
        res = analyzePdfStego(buf, { outDir, extraCribs });
    else if (buf.readUInt32BE(0) === 0xd0cf11e0 && buf.readUInt32BE(4) === 0xa1b11ae1)
        res = analyzeOle2(buf, { extraCribs });
    else if (buf.subarray(0, 4).toString('ascii') === 'DIRC')
        res = analyzeGitIndex(buf, { extraCribs });
    else if (buf.length >= 36 && buf.readUInt32BE(0) === 1 && buf.subarray(4, 8).toString('ascii') === 'Bud1')
        res = analyzeDsStore(buf, { extraCribs });
    else if (buf.length >= 12 && ['FWS', 'CWS', 'ZWS'].includes(buf.subarray(0, 3).toString('ascii')) && buf[3] >= 1 && buf[3] <= 50)
        res = analyzeSwf(buf, { outDir, extraCribs });
    else {
        const nbt = analyzeNbt(buf, { extraCribs });
        if (nbt) res = nbt;
        else {
            const xorUnmasked = detectAndUnmaskXorContainer(buf, { repairOut, outDir, extraCribs });
            if (xorUnmasked) res = xorUnmasked;
            else throw new Error(`Unsupported media/archive signature (0x${buf.subarray(0, 4).toString('hex')}); StegoMedia supports PNG/APNG, JPEG, GIF, BMP, WAV, PDF, ZIP, RAR, 7z, OLE2 (.doc/.xls), NBT (.dat), .git/index, .DS_Store, and 1-byte XORed containers.`);
        }
    }

    return {
        ...res,
        size: buf.length,
        sha256: sha256Hex(buf),
    };
}
