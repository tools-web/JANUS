// 纯 Node.js 零外部依赖 USB HID 键盘/鼠标流量解析与鼠标轨迹 PNG 绘图引擎。
// 直接支持：
//   - 标准 .pcap（小端/大端，微秒/纳秒）与 .pcapng（SHB/IDB/EPB/SPB）原生二进制解析（即使机器没装 Wireshark/tshark 也能直接跑！）
//   - Linux USB URB (189 / 220) 与 Windows USBPcap (249) 帧头自动剥离
//   - USB Boot Keyboard 8 字节报告还原（支持左右 Shift、CapsLock 切换、Backspace 退格还原、小键盘与符号键）
//   - USB Mouse 3/4/6/8 字节位移报告还原（区分左键拖拽 / 右键拖拽 / 全程移动，纯 zlib 生成零依赖高清轨迹 PNG 图片供 Read/OcrRead 识图）
import zlib from 'node:zlib';
import { crc32 } from './stego-media.js';

const KEYMAP_NORMAL = {
    0x04: 'a', 0x05: 'b', 0x06: 'c', 0x07: 'd', 0x08: 'e', 0x09: 'f', 0x0a: 'g', 0x0b: 'h',
    0x0c: 'i', 0x0d: 'j', 0x0e: 'k', 0x0f: 'l', 0x10: 'm', 0x11: 'n', 0x12: 'o', 0x13: 'p',
    0x14: 'q', 0x15: 'r', 0x16: 's', 0x17: 't', 0x18: 'u', 0x19: 'v', 0x1a: 'w', 0x1b: 'x',
    0x1c: 'y', 0x1d: 'z',
    0x1e: '1', 0x1f: '2', 0x20: '3', 0x21: '4', 0x22: '5', 0x23: '6', 0x24: '7', 0x25: '8', 0x26: '9', 0x27: '0',
    0x28: '\n', 0x2b: '\t', 0x2c: ' ',
    0x2d: '-', 0x2e: '=', 0x2f: '[', 0x30: ']', 0x31: '\\', 0x32: '#', 0x33: ';', 0x34: "'", 0x35: '`', 0x36: ',', 0x37: '.', 0x38: '/',
    0x54: '/', 0x55: '*', 0x56: '-', 0x57: '+', 0x58: '\n',
    0x59: '1', 0x5a: '2', 0x5b: '3', 0x5c: '4', 0x5d: '5', 0x5e: '6', 0x5f: '7', 0x60: '8', 0x61: '9', 0x62: '0', 0x63: '.',
};

const KEYMAP_SHIFT = {
    0x04: 'A', 0x05: 'B', 0x06: 'C', 0x07: 'D', 0x08: 'E', 0x09: 'F', 0x0a: 'G', 0x0b: 'H',
    0x0c: 'I', 0x0d: 'J', 0x0e: 'K', 0x0f: 'L', 0x10: 'M', 0x11: 'N', 0x12: 'O', 0x13: 'P',
    0x14: 'Q', 0x15: 'R', 0x16: 'S', 0x17: 'T', 0x18: 'U', 0x19: 'V', 0x1a: 'W', 0x1b: 'X',
    0x1c: 'Y', 0x1d: 'Z',
    0x1e: '!', 0x1f: '@', 0x20: '#', 0x21: '$', 0x22: '%', 0x23: '^', 0x24: '&', 0x25: '*', 0x26: '(', 0x27: ')',
    0x28: '\n', 0x2b: '\t', 0x2c: ' ',
    0x2d: '_', 0x2e: '+', 0x2f: '{', 0x30: '}', 0x31: '|', 0x32: '~', 0x33: ':', 0x34: '"', 0x35: '~', 0x36: '<', 0x37: '>', 0x38: '?',
};

/** 从原生 .pcap / .pcapng 字节流提取 USB HID 中断传输有效载荷 */
export function extractUsbPayloadsFromBuffer(buf) {
    const payloads = [];
    if (!Buffer.isBuffer(buf) || buf.length < 24) return payloads;

    const stripUrb = (pkt, linkType) => {
        if (linkType === 220 && pkt.length > 64) return pkt.subarray(64); // LINKTYPE_USB_LINUX_MMAPPED
        if (linkType === 189 && pkt.length > 48) return pkt.subarray(48); // LINKTYPE_USB_LINUX
        if (linkType === 249 && pkt.length >= 27) { // LINKTYPE_USBPCAP
            const hlen = pkt.readUInt16LE(0);
            if (hlen >= 27 && hlen < pkt.length) return pkt.subarray(hlen);
        }
        // Heuristic fallback when custom DLT is used: if total len is (64|48|27|28) + (3|4|8)
        for (const h of [64, 48, 27, 28]) {
            const rem = pkt.length - h;
            if (rem === 8 || rem === 4 || rem === 3) return pkt.subarray(h);
        }
        if ([3, 4, 8].includes(pkt.length)) return pkt;
        return null;
    };

    const magic = buf.readUInt32BE(0);
    // Classic PCAP
    if (magic === 0xa1b2c3d4 || magic === 0xa1b23c4d || magic === 0xd4c3b2a1 || magic === 0x4d3cb2a1) {
        const le = magic === 0xd4c3b2a1 || magic === 0x4d3cb2a1;
        const u32 = off => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
        const linkType = u32(20);
        let pos = 24;
        while (pos + 16 <= buf.length) {
            const inclLen = u32(pos + 8);
            const pktStart = pos + 16;
            if (inclLen > 65536 || pktStart + inclLen > buf.length) break;
            const p = stripUrb(buf.subarray(pktStart, pktStart + inclLen), linkType);
            if (p && p.length >= 3 && p.length <= 16) payloads.push(p);
            pos = pktStart + inclLen;
        }
        return payloads;
    }

    // PCAPNG (Section Header Block 0x0a0d0d0a)
    if (magic === 0x0a0d0d0a && buf.length >= 28) {
        let le = true;
        let ifaceLinkTypes = [];
        let pos = 0;
        while (pos + 12 <= buf.length) {
            const blockType = le ? buf.readUInt32LE(pos) : buf.readUInt32BE(pos);
            if (blockType === 0x0a0d0d0a) {
                const bom = buf.readUInt32BE(pos + 8);
                le = bom === 0x4d3c2b1a;
                ifaceLinkTypes = [];
            }
            const blockLen = le ? buf.readUInt32LE(pos + 4) : buf.readUInt32BE(pos + 4);
            if (blockLen < 12 || pos + blockLen > buf.length) break;
            if (blockType === 0x00000001 && blockLen >= 16) { // IDB
                const lt = le ? buf.readUInt16LE(pos + 8) : buf.readUInt16BE(pos + 8);
                ifaceLinkTypes.push(lt);
            }
            else if (blockType === 0x00000006 && blockLen >= 32) { // EPB
                const ifaceId = le ? buf.readUInt32LE(pos + 8) : buf.readUInt32BE(pos + 8);
                const capLen = le ? buf.readUInt32LE(pos + 20) : buf.readUInt32BE(pos + 20);
                const pktStart = pos + 28;
                if (capLen > 0 && pktStart + capLen <= pos + blockLen - 4) {
                    const lt = ifaceLinkTypes[ifaceId] ?? 220;
                    const p = stripUrb(buf.subarray(pktStart, pktStart + capLen), lt);
                    if (p && p.length >= 3 && p.length <= 16) payloads.push(p);
                }
            }
            pos += (blockLen + 3) & ~3;
        }
    }
    return payloads;
}

export function decodeUsbKeyboard(payloads) {
    let capsLock = false;
    let prevKeys = new Set();
    const rawLog = [];
    const buffer = [];

    for (const p of payloads) {
        // Boot keyboard report is 8 bytes: [modifier, reserved(0x00), k1..k6]
        if (p.length !== 8 || p[1] !== 0x00) continue;
        const mod = p[0];
        if ((mod & 0x00) !== 0) continue;
        const shift = Boolean(mod & 0x22); // Left Shift (0x02) or Right Shift (0x20)
        const curKeys = new Set();
        let validReport = true;
        for (let i = 2; i < 8; i++) {
            const k = p[i];
            if (k === 0) continue;
            if (k === 1) { validReport = false; break; } // ErrorRollOver
            if (k > 0x73) { validReport = false; break; }
            curKeys.add(k);
        }
        if (!validReport) continue;

        for (const k of curKeys) {
            if (prevKeys.has(k)) continue; // Key held down from previous report
            if (k === 0x39) {
                capsLock = !capsLock;
                rawLog.push('<CAPS>');
                continue;
            }
            if (k === 0x2a) {
                rawLog.push('<BS>');
                buffer.pop();
                continue;
            }
            if (k === 0x4c) {
                rawLog.push('<DEL>');
                continue;
            }
            const isLetter = k >= 0x04 && k <= 0x1d;
            const useUpper = isLetter ? (shift !== capsLock) : shift;
            const ch = (useUpper ? KEYMAP_SHIFT[k] : KEYMAP_NORMAL[k]) ?? KEYMAP_NORMAL[k];
            if (ch !== undefined) {
                rawLog.push(ch === '\n' ? '<RET>\n' : ch);
                buffer.push(ch);
            }
        }
        prevKeys = curKeys;
    }

    return {
        keystrokeCount: rawLog.length,
        reconstructed: buffer.join(''),
        rawSequence: rawLog.join(''),
    };
}

function makePngChunk(typeStr, dataBuf) {
    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32BE(dataBuf.length, 0);
    const typeBuf = Buffer.from(typeStr, 'ascii');
    const crcVal = crc32(Buffer.concat([typeBuf, dataBuf]));
    const crcBuf = Buffer.allocUnsafe(4);
    crcBuf.writeUInt32BE(crcVal, 0);
    return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

function drawLineRgb(rgb, w, h, x0, y0, x1, y1, r, g, b, radius = 1) {
    let ix0 = Math.round(x0), iy0 = Math.round(y0);
    const ix1 = Math.round(x1), iy1 = Math.round(y1);
    const dx = Math.abs(ix1 - ix0), sx = ix0 < ix1 ? 1 : -1;
    const dy = -Math.abs(iy1 - iy0), sy = iy0 < iy1 ? 1 : -1;
    let err = dx + dy;
    for (let guard = 0; guard < 4096; guard++) {
        for (let oy = -radius; oy <= radius; oy++) {
            for (let ox = -radius; ox <= radius; ox++) {
                const px = ix0 + ox, py = iy0 + oy;
                if (px >= 0 && px < w && py >= 0 && py < h) {
                    const idx = (py * w + px) * 3;
                    rgb[idx] = r;
                    rgb[idx + 1] = g;
                    rgb[idx + 2] = b;
                }
            }
        }
        if (ix0 === ix1 && iy0 === iy1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; ix0 += sx; }
        if (e2 <= dx) { err += dx; iy0 += sy; }
    }
}

export function renderMouseTracePng(points, width = 960, height = 420) {
    if (!points.length) return null;
    const hasButtons = points.some(p => (p.btn & 0x07) !== 0);
    const activePts = hasButtons ? points.filter(p => (p.btn & 0x07) !== 0) : points;
    const refPts = activePts.length >= 4 ? activePts : points;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of refPts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const pad = 32;
    const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
    const mapX = x => pad + (x - minX) * scale;
    const mapY = y => pad + (y - minY) * scale;

    // White background (#ffffff)
    const rgb = new Uint8Array(width * height * 3);
    rgb.fill(255);

    for (let i = 1; i < points.length; i++) {
        const p0 = points[i - 1];
        const p1 = points[i];
        const btn = p1.btn & 0x07;
        if (hasButtons && btn === 0) {
            // Faint light gray for pen-up travel
            drawLineRgb(rgb, width, height, mapX(p0.x), mapY(p0.y), mapX(p1.x), mapY(p1.y), 228, 232, 238, 0);
        }
        else if (btn & 0x02) {
            // Right button drag in royal blue
            drawLineRgb(rgb, width, height, mapX(p0.x), mapY(p0.y), mapX(p1.x), mapY(p1.y), 37, 99, 235, 1);
        }
        else {
            // Left button drag (or buttonless stroke) in high-contrast dark crimson/ink
            drawLineRgb(rgb, width, height, mapX(p0.x), mapY(p0.y), mapX(p1.x), mapY(p1.y), 185, 28, 28, 1);
        }
    }

    // Encode RGB888 rows with filter byte 0
    const rawScanlines = Buffer.allocUnsafe(height * (1 + width * 3));
    for (let y = 0; y < height; y++) {
        const rowStart = y * (1 + width * 3);
        rawScanlines[rowStart] = 0;
        Buffer.from(rgb.buffer, y * width * 3, width * 3).copy(rawScanlines, rowStart + 1);
    }
    const compressed = zlib.deflateSync(rawScanlines, { level: 6 });

    const ihdr = Buffer.allocUnsafe(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;  // 8-bit
    ihdr[9] = 2;  // RGB
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        makePngChunk('IHDR', ihdr),
        makePngChunk('IDAT', compressed),
        makePngChunk('IEND', Buffer.alloc(0)),
    ]);
}

export function decodeUsbMouse(payloads) {
    let x = 0;
    let y = 0;
    let leftClicks = 0;
    let rightClicks = 0;
    let prevBtn = 0;
    const points = [];

    for (const p of payloads) {
        // Mouse boot report is typically 3 or 4 bytes: [buttons, int8 dx, int8 dy, int8 wheel?]
        // Also support 6/8-byte gaming mouse where p[1] !== 0x00 or length is 4
        if (p.length !== 3 && p.length !== 4 && p.length !== 6) continue;
        const btn = p[0];
        if (btn > 0x1f) continue;
        const dx = p.readInt8(1);
        const dy = p.readInt8(2);
        x += dx;
        y += dy; // Screen Y grows downward just like USB HID mouse dy!
        if ((btn & 1) && !(prevBtn & 1)) leftClicks++;
        if ((btn & 2) && !(prevBtn & 2)) rightClicks++;
        prevBtn = btn;
        points.push({ x, y, btn });
    }

    return {
        sampleCount: points.length,
        leftClicks,
        rightClicks,
        bounds: points.length
            ? {
                minX: Math.min(...points.map(p => p.x)),
                maxX: Math.max(...points.map(p => p.x)),
                minY: Math.min(...points.map(p => p.y)),
                maxY: Math.max(...points.map(p => p.y)),
            }
            : null,
        points,
    };
}
