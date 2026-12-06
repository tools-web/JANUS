// Pcap Webshell Traffic Analyzer (Solo Desktop 1.4.0)
// 纯 Node.js 零外部依赖（无需安装 tshark/Wireshark）PCAP / PCAPNG TCP 流重组 + HTTP 解析 + 四大主流 Webshell 混淆流量自动识别与解密引擎：
//   1. 蚁剑 (AntSword)：@ini_set 特征识别、多参数 Base64/rot13/chr 载荷还原、自动剥离 substr($_POST[...], N) 随机前缀字节与响应前后分界符
//   2. 冰蝎 (Behinder v2/v3/v4)：内置默认密钥 e45e329feb5d925b + 自动从流量上传的 .php/.jsp 样本提取自定义 16 字节密钥，支持 AES-128-ECB / AES-128-CBC(0-IV) / PHP XOR 解密及内层 eval(base64_decode(...)) 与 JSON status/msg 自动展开
//   3. 哥斯拉 (Godzilla)：支持 PHP_EVAL_XOR_BASE64 / AES_BASE64 请求载荷与 md5(pass+key)[0:16] 包裹的 Gzip+XOR/AES 响应流自动解包
//   4. 中国菜刀 (China Chopper) / 通用一句话木马：eval / assert / system / passthru / base64_decode / z0/z1/z2 参数还原
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { extractFlags } from './cyber-decode.js';

const DEFAULT_BEHINDER_KEYS = [
    'e45e329feb5d925b', // md5('rebeyond')[0:16]
    '21232f297a57a5a7', // md5('admin')[0:16]
    '1a1dc91c907325c6', // md5('pass')[0:16]
    'e10adc3949ba59ab', // md5('123456')[0:16]
    '3c6e0b8a9c15224a', // md5('key')[0:16]
    '327a6c4304ad5938', // md5('flag')[0:16]
    '74b87337454200d4', // md5('aaaa')[0:16]
];

function md5Hex16(s) {
    return crypto.createHash('md5').update(String(s), 'utf8').digest('hex').slice(0, 16);
}

// ───────────────────────── 1. Pure-Node PCAP / PCAPNG TCP Stream Reassembler ─────────────────────────

function parsePacketRecords(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 24) return [];
    const magicBE = buf.readUInt32BE(0);
    const packets = [];

    // Classic PCAP
    if (magicBE === 0xd4c3b2a1 || magicBE === 0x4d3cb2a1 || magicBE === 0xa1b2c3d4 || magicBE === 0xa1b23c4d) {
        const le = magicBE === 0xd4c3b2a1 || magicBE === 0x4d3cb2a1;
        const r32 = (off) => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
        const linkType = r32(20);
        let pos = 24;
        let frameNo = 0;
        while (pos + 16 <= buf.length) {
            const inclLen = r32(pos + 8);
            const start = pos + 16;
            if (inclLen === 0 || start + inclLen > buf.length) break;
            frameNo++;
            packets.push({ frameNo, linkType, data: buf.subarray(start, start + inclLen) });
            pos = start + inclLen;
        }
        return packets;
    }

    // PCAPNG
    if (magicBE === 0x0a0d0d0a) {
        let pos = 0;
        let le = true;
        const ifaceLinkTypes = [];
        let frameNo = 0;
        while (pos + 12 <= buf.length) {
            const bTypeProbe = buf.readUInt32BE(pos);
            if (bTypeProbe === 0x0a0d0d0a && pos + 12 <= buf.length) {
                le = buf.readUInt32LE(pos + 8) === 0x1a2b3c4d;
                ifaceLinkTypes.length = 0;
            }
            const r32 = (off) => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
            const r16 = (off) => (le ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
            const blockType = r32(pos);
            const blockLen = r32(pos + 4);
            if (blockLen < 12 || pos + blockLen > buf.length) break;

            if (blockType === 0x00000001 && blockLen >= 20) {
                // Interface Description Block
                ifaceLinkTypes.push(r16(pos + 8));
            }
            else if (blockType === 0x00000006 && blockLen >= 32) {
                // Enhanced Packet Block
                const ifaceId = r32(pos + 8);
                const capLen = r32(pos + 20);
                const dataStart = pos + 28;
                if (dataStart + capLen <= pos + blockLen - 4) {
                    frameNo++;
                    packets.push({
                        frameNo,
                        linkType: ifaceLinkTypes[ifaceId] ?? 1,
                        data: buf.subarray(dataStart, dataStart + capLen),
                    });
                }
            }
            else if (blockType === 0x00000003 && blockLen >= 16) {
                // Simple Packet Block
                const origLen = r32(pos + 8);
                const capLen = Math.min(origLen, blockLen - 16);
                if (capLen > 0) {
                    frameNo++;
                    packets.push({
                        frameNo,
                        linkType: ifaceLinkTypes[0] ?? 1,
                        data: buf.subarray(pos + 12, pos + 12 + capLen),
                    });
                }
            }
            pos += (blockLen + 3) & ~3;
        }
        return packets;
    }

    return [];
}

function parseTcpSegment(pkt) {
    const d = pkt.data;
    let ipOff = -1;
    if (pkt.linkType === 1) {
        // Ethernet II (+ optional 802.1Q VLAN)
        if (d.length < 14) return null;
        let ethType = d.readUInt16BE(12);
        ipOff = 14;
        if ((ethType === 0x8100 || ethType === 0x88a8) && d.length >= 18) {
            ethType = d.readUInt16BE(16);
            ipOff = 18;
        }
        if (ethType !== 0x0800 && ethType !== 0x86dd) return null;
    }
    else if (pkt.linkType === 113) {
        // Linux Cooked SLL v1
        if (d.length < 16) return null;
        const proto = d.readUInt16BE(14);
        if (proto !== 0x0800 && proto !== 0x86dd) return null;
        ipOff = 16;
    }
    else if (pkt.linkType === 276) {
        // Linux Cooked SLL v2
        if (d.length < 20) return null;
        const proto = d.readUInt16BE(0);
        if (proto !== 0x0800 && proto !== 0x86dd) return null;
        ipOff = 20;
    }
    else if (pkt.linkType === 101 || pkt.linkType === 12 || pkt.linkType === 228) {
        ipOff = 0;
    }
    else if (pkt.linkType === 0 && d.length >= 24) {
        // BSD Loopback NULL
        ipOff = 4;
    }
    else {
        return null;
    }

    if (ipOff < 0 || ipOff + 20 > d.length) return null;
    const ver = d[ipOff] >> 4;
    let srcIp = '', dstIp = '', tcpOff = -1, ipEnd = d.length;

    if (ver === 4) {
        const ihl = (d[ipOff] & 0x0f) * 4;
        if (ihl < 20 || ipOff + ihl > d.length) return null;
        if (d[ipOff + 9] !== 6) return null; // TCP only
        const totalLen = d.readUInt16BE(ipOff + 2);
        ipEnd = Math.min(d.length, ipOff + (totalLen >= ihl ? totalLen : d.length - ipOff));
        srcIp = `${d[ipOff + 12]}.${d[ipOff + 13]}.${d[ipOff + 14]}.${d[ipOff + 15]}`;
        dstIp = `${d[ipOff + 16]}.${d[ipOff + 17]}.${d[ipOff + 18]}.${d[ipOff + 19]}`;
        tcpOff = ipOff + ihl;
    }
    else if (ver === 6) {
        if (ipOff + 40 > d.length || d[ipOff + 6] !== 6) return null;
        const payloadLen = d.readUInt16BE(ipOff + 4);
        ipEnd = Math.min(d.length, ipOff + 40 + payloadLen);
        srcIp = d.subarray(ipOff + 8, ipOff + 24).toString('hex').match(/.{1,4}/g).join(':');
        dstIp = d.subarray(ipOff + 24, ipOff + 40).toString('hex').match(/.{1,4}/g).join(':');
        tcpOff = ipOff + 40;
    }
    else {
        return null;
    }

    if (tcpOff < 0 || tcpOff + 20 > ipEnd) return null;
    const srcPort = d.readUInt16BE(tcpOff);
    const dstPort = d.readUInt16BE(tcpOff + 2);
    const seq = d.readUInt32BE(tcpOff + 4);
    const flags = d[tcpOff + 13];
    const dataOff = ((d[tcpOff + 12] >> 4) & 0x0f) * 4;
    if (dataOff < 20 || tcpOff + dataOff > ipEnd) return null;
    const payload = d.subarray(tcpOff + dataOff, ipEnd);

    return {
        frameNo: pkt.frameNo,
        srcIp,
        srcPort,
        dstIp,
        dstPort,
        seq,
        syn: (flags & 0x02) !== 0 && (flags & 0x10) === 0,
        payload,
    };
}

function parseUdpDatagram(pkt) {
    const d = pkt.data;
    let ipOff = -1;
    if (pkt.linkType === 1) {
        if (d.length < 14) return null;
        let ethType = d.readUInt16BE(12);
        ipOff = 14;
        if ((ethType === 0x8100 || ethType === 0x88a8) && d.length >= 18) {
            ethType = d.readUInt16BE(16);
            ipOff = 18;
        }
        if (ethType !== 0x0800 && ethType !== 0x86dd) return null;
    }
    else if (pkt.linkType === 113) {
        if (d.length < 16) return null;
        const proto = d.readUInt16BE(14);
        if (proto !== 0x0800 && proto !== 0x86dd) return null;
        ipOff = 16;
    }
    else if (pkt.linkType === 276) {
        if (d.length < 20) return null;
        const proto = d.readUInt16BE(0);
        if (proto !== 0x0800 && proto !== 0x86dd) return null;
        ipOff = 20;
    }
    else if (pkt.linkType === 101 || pkt.linkType === 12 || pkt.linkType === 228) {
        ipOff = 0;
    }
    else if (pkt.linkType === 0 && d.length >= 24) {
        ipOff = 4;
    }
    else {
        return null;
    }

    if (ipOff < 0 || ipOff + 20 > d.length) return null;
    const ver = d[ipOff] >> 4;
    let srcIp = '', dstIp = '', udpOff = -1, ipEnd = d.length;
    if (ver === 4) {
        const ihl = (d[ipOff] & 0x0f) * 4;
        if (ihl < 20 || ipOff + ihl > d.length || d[ipOff + 9] !== 17) return null;
        const totalLen = d.readUInt16BE(ipOff + 2);
        ipEnd = Math.min(d.length, ipOff + (totalLen >= ihl ? totalLen : d.length - ipOff));
        srcIp = `${d[ipOff + 12]}.${d[ipOff + 13]}.${d[ipOff + 14]}.${d[ipOff + 15]}`;
        dstIp = `${d[ipOff + 16]}.${d[ipOff + 17]}.${d[ipOff + 18]}.${d[ipOff + 19]}`;
        udpOff = ipOff + ihl;
    }
    else if (ver === 6) {
        if (ipOff + 40 > d.length || d[ipOff + 6] !== 17) return null;
        const payloadLen = d.readUInt16BE(ipOff + 4);
        ipEnd = Math.min(d.length, ipOff + 40 + payloadLen);
        srcIp = d.subarray(ipOff + 8, ipOff + 24).toString('hex').match(/.{1,4}/g).join(':');
        dstIp = d.subarray(ipOff + 24, ipOff + 40).toString('hex').match(/.{1,4}/g).join(':');
        udpOff = ipOff + 40;
    }
    else {
        return null;
    }

    if (udpOff < 0 || udpOff + 8 > ipEnd) return null;
    const srcPort = d.readUInt16BE(udpOff);
    const dstPort = d.readUInt16BE(udpOff + 2);
    const udpLen = d.readUInt16BE(udpOff + 4);
    const end = udpLen >= 8 ? Math.min(ipEnd, udpOff + udpLen) : ipEnd;
    return {
        frameNo: pkt.frameNo,
        srcIp,
        srcPort,
        dstIp,
        dstPort,
        payload: d.subarray(udpOff + 8, end),
    };
}

export function extractUdpDatagrams(buf) {
    const packets = parsePacketRecords(buf);
    const datagrams = [];
    for (const pkt of packets) {
        const dg = parseUdpDatagram(pkt);
        if (dg && dg.payload.length > 0) datagrams.push(dg);
    }
    return { packetCount: packets.length, datagrams };
}

function reassembleDirection(segments) {
    if (!segments.length) return Buffer.alloc(0);
    // Sort by relative sequence number from first segment
    const baseSeq = segments[0].seq;
    const ordered = segments
        .map((s, idx) => ({ ...s, relSeq: ((s.seq - baseSeq) >>> 0), idx }))
        .filter(s => s.relSeq < 0x40000000) // ignore wrap-behind outliers
        .sort((a, b) => a.relSeq - b.relSeq || a.idx - b.idx);

    const chunks = [];
    let cursor = ordered[0].relSeq;
    for (const seg of ordered) {
        const end = seg.relSeq + seg.payload.length;
        if (end <= cursor) continue; // duplicate / retransmission
        if (seg.relSeq < cursor) {
            chunks.push(seg.payload.subarray(cursor - seg.relSeq));
        }
        else {
            chunks.push(seg.payload);
        }
        cursor = end;
    }
    return Buffer.concat(chunks);
}

export function reassembleBidirectionalTcpFlows(buf) {
    const packets = parsePacketRecords(buf);
    const flows = new Map();

    for (const pkt of packets) {
        const seg = parseTcpSegment(pkt);
        if (!seg) continue;
        const epA = `${seg.srcIp}:${seg.srcPort}`;
        const epB = `${seg.dstIp}:${seg.dstPort}`;
        const biKey = epA < epB ? `${epA}<->${epB}` : `${epB}<->${epA}`;
        let flow = flows.get(biKey);
        if (!flow) {
            flow = { client: epA, server: epB, c2s: [], s2c: [], firstFrame: seg.frameNo };
            flows.set(biKey, flow);
        }
        if (seg.syn) {
            flow.client = epA;
            flow.server = epB;
        }
        if (seg.payload.length > 0) {
            if (!flow.c2s.length && !flow.s2c.length && seg.payload.subarray(0, 5).toString('ascii') === 'HTTP/') {
                flow.server = epA;
                flow.client = epB;
            }
            if (epA === flow.client) flow.c2s.push(seg);
            else flow.s2c.push(seg);
        }
    }

    const out = [];
    for (const flow of flows.values()) {
        out.push({
            firstFrame: flow.firstFrame,
            client: flow.client,
            server: flow.server,
            c2sBuf: reassembleDirection(flow.c2s),
            s2cBuf: reassembleDirection(flow.s2c),
        });
    }
    return { packetCount: packets.length, streamCount: flows.size, flows: out };
}

function extractHttpExchangesFromTcpStreams(buf) {
    const { packetCount, streamCount, flows } = reassembleBidirectionalTcpFlows(buf);
    const exchanges = [];
    for (const flow of flows) {
        const reqStream = flow.c2sBuf;
        const respStream = flow.s2cBuf;
        if (reqStream.length < 16) continue;
        const reqs = parseHttpMessages(reqStream, true);
        const resps = parseHttpMessages(respStream, false);
        for (let i = 0; i < reqs.length; i++) {
            exchanges.push({
                firstFrame: flow.firstFrame,
                client: flow.client,
                server: flow.server,
                request: reqs[i],
                response: resps[i] ?? null,
            });
        }
    }
    return { packetCount, streamCount, exchanges };
}

// ───────────────────────── 2. HTTP/1.x Parser (Chunked + Gzip/Deflate) ─────────────────────────

function dechunkBuffer(buf, startOff) {
    const parts = [];
    let pos = startOff;
    while (pos < buf.length) {
        const lineEnd = buf.indexOf('\r\n', pos);
        if (lineEnd < 0) break;
        const sizeHex = buf.subarray(pos, lineEnd).toString('ascii').split(';')[0].trim();
        if (!/^[0-9a-fA-F]+$/.test(sizeHex)) break;
        const sz = parseInt(sizeHex, 16);
        pos = lineEnd + 2;
        if (sz === 0) {
            pos = Math.min(buf.length, pos + 2);
            break;
        }
        if (pos + sz > buf.length) {
            parts.push(buf.subarray(pos));
            pos = buf.length;
            break;
        }
        parts.push(buf.subarray(pos, pos + sz));
        pos += sz + 2;
    }
    return { body: Buffer.concat(parts), nextOffset: pos };
}

function maybeDecompressHttpBody(body, headers) {
    const enc = (headers['content-encoding'] || '').toLowerCase();
    if (!body.length) return body;
    try {
        if (enc.includes('gzip') || (body.length >= 3 && body[0] === 0x1f && body[1] === 0x8b && body[2] === 0x08)) {
            return zlib.gunzipSync(body, { maxOutputLength: 16 * 1024 * 1024 });
        }
        if (enc.includes('deflate')) {
            try { return zlib.inflateSync(body, { maxOutputLength: 16 * 1024 * 1024 }); }
            catch { return zlib.inflateRawSync(body, { maxOutputLength: 16 * 1024 * 1024 }); }
        }
    }
    catch { }
    return body;
}

function parseHttpMessages(stream, isRequest) {
    const msgs = [];
    let pos = 0;
    const methodRe = /^(GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH)\s+(\S+)\s+HTTP\/1\.[01]/;
    const statusRe = /^HTTP\/1\.[01]\s+(\d{3})/;

    while (pos < stream.length && msgs.length < 256) {
        // Advance to next valid HTTP start line
        let startIdx = -1;
        if (isRequest) {
            for (const m of ['POST ', 'GET ', 'PUT ', 'HEAD ', 'OPTIONS ']) {
                const idx = stream.indexOf(m, pos, 'ascii');
                if (idx >= 0 && (startIdx < 0 || idx < startIdx)) startIdx = idx;
            }
        }
        else {
            startIdx = stream.indexOf('HTTP/1.', pos, 'ascii');
        }
        if (startIdx < 0) break;
        const hdrEnd = stream.indexOf('\r\n\r\n', startIdx, 'ascii');
        if (hdrEnd < 0) break;

        const hdrText = stream.subarray(startIdx, hdrEnd).toString('latin1');
        const lines = hdrText.split('\r\n');
        const firstLine = lines[0] || '';
        const headers = {};
        for (let i = 1; i < lines.length; i++) {
            const colon = lines[i].indexOf(':');
            if (colon > 0) {
                headers[lines[i].slice(0, colon).trim().toLowerCase()] = lines[i].slice(colon + 1).trim();
            }
        }

        const bodyStart = hdrEnd + 4;
        let rawBody = Buffer.alloc(0);
        let nextPos = bodyStart;

        if ((headers['transfer-encoding'] || '').toLowerCase().includes('chunked')) {
            const dc = dechunkBuffer(stream, bodyStart);
            rawBody = dc.body;
            nextPos = Math.max(bodyStart, dc.nextOffset);
        }
        else if (headers['content-length'] !== undefined) {
            const cl = Math.max(0, parseInt(headers['content-length'], 10) || 0);
            const end = Math.min(stream.length, bodyStart + cl);
            rawBody = stream.subarray(bodyStart, end);
            nextPos = end;
        }
        else if (!isRequest) {
            const nextHttp = stream.indexOf('HTTP/1.', bodyStart, 'ascii');
            const end = nextHttp >= 0 ? nextHttp : stream.length;
            rawBody = stream.subarray(bodyStart, end);
            nextPos = end;
        }

        const body = maybeDecompressHttpBody(rawBody, headers);
        if (isRequest) {
            const mm = methodRe.exec(firstLine);
            if (!mm) { pos = startIdx + 4; continue; }
            msgs.push({ method: mm[1], uri: mm[2], host: headers.host || '', headers, body });
        }
        else {
            const sm = statusRe.exec(firstLine);
            if (!sm) { pos = startIdx + 7; continue; }
            msgs.push({ status: Number(sm[1]), headers, body });
        }
        pos = Math.max(nextPos, startIdx + 1);
    }
    return msgs;
}

// ───────────────────────── 3. Webshell Decoders (AntSword / Behinder / Godzilla / Chopper) ─────────────────────────

function safeUrlDecode(s) {
    const plusFixed = String(s).replace(/\+/g, ' ');
    try {
        return decodeURIComponent(plusFixed);
    }
    catch {
        return plusFixed.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    }
}

function parseFormFields(bodyStr) {
    const map = new Map();
    if (!bodyStr || !bodyStr.includes('=')) return map;
    for (const part of bodyStr.split('&')) {
        const eq = part.indexOf('=');
        if (eq <= 0) continue;
        const k = safeUrlDecode(part.slice(0, eq));
        const v = safeUrlDecode(part.slice(eq + 1));
        map.set(k, v);
    }
    return map;
}

function printableRatio(buf) {
    if (!buf || !buf.length) return 0;
    let good = 0;
    const n = Math.min(buf.length, 512);
    for (let i = 0; i < n; i++) {
        const c = buf[i];
        if ((c >= 0x20 && c <= 0x7e) || c === 0x09 || c === 0x0a || c === 0x0d || c >= 0x80) good++;
    }
    return good / n;
}

function tryBase64WithOffset(val, maxPrefixStrip = 6) {
    const clean = String(val || '').trim();
    if (clean.length < 8) return [];
    const out = [];
    for (let strip = 0; strip <= Math.min(maxPrefixStrip, clean.length - 4); strip++) {
        const sub = clean.slice(strip).replace(/\s+/g, '');
        if (!/^[A-Za-z0-9+/=_-]{6,}$/.test(sub)) continue;
        try {
            const norm = sub.replace(/-/g, '+').replace(/_/g, '/');
            const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
            const buf = Buffer.from(padded, 'base64');
            if (!buf.length) continue;
            const text = buf.toString('utf8');
            if (!text.includes('\ufffd') && printableRatio(buf) >= 0.88) {
                out.push({ strip, text: text.trim(), buf });
            }
        }
        catch { }
    }
    return out;
}

function rot13(s) {
    return String(s).replace(/[A-Za-z]/g, ch => {
        const base = ch <= 'Z' ? 65 : 97;
        return String.fromCharCode(base + ((ch.charCodeAt(0) - base + 13) % 26));
    });
}

function decodePhpChrChain(s) {
    if (!/chr\s*\(\s*\d+/i.test(s)) return '';
    const chars = [];
    for (const m of s.matchAll(/chr\s*\(\s*(0x[0-9a-fA-F]+|\d+)\s*\)/gi)) {
        chars.push(String.fromCharCode(Number(m[1]) & 0xff));
    }
    return chars.length >= 6 ? chars.join('') : '';
}

function cleanAntSwordResponse(respText) {
    const s = String(respText || '').trim();
    if (!s) return '';
    // Pattern 1: [S]...output...[E]
    const se = /\[S\]([\s\S]*?)\[E\]/.exec(s);
    if (se) return se[1].trim();
    // Pattern 2: ->|...output...|<- (China Chopper / older AntSword)
    const cc = /->\|([\s\S]*?)\|<-/.exec(s);
    if (cc) return cc[1].trim();
    // Pattern 3: AntSword v2 random token delimiter (4..12 hex/alnum repeated twice wrapping output)
    const tok = /^([A-Za-z0-9]{0,8}?)([0-9a-f]{5,12})([\s\S]*)\2([A-Za-z0-9]{0,8}?)$/.exec(s);
    if (tok) return tok[3].trim();
    return s.slice(0, 2400);
}

function harvestDynamicKeys(exchanges, userKey = '') {
    const keys = new Set(DEFAULT_BEHINDER_KEYS);
    const passwords = new Set(['rebeyond', 'pass', 'admin', 'key', 'cmd', 'shell']);
    if (userKey) {
        const k = String(userKey).trim();
        if (/^[0-9a-fA-F]{16}$/.test(k)) keys.add(k.toLowerCase());
        else {
            keys.add(md5Hex16(k));
            passwords.add(k);
        }
    }

    for (const ex of exchanges) {
        for (const buf of [ex.request?.body, ex.response?.body]) {
            if (!buf || !buf.length || buf.length > 262_144) continue;
            const txt = buf.toString('latin1');
            // Match 16-hex-char keys in PHP/JSP/C# source (`$k="e45e329feb5d925b"`, `xc="3c6e0b8a9c15224a"`)
            for (const m of txt.matchAll(/['"]([0-9a-fA-F]{16})['"]/g)) {
                keys.add(m[1].toLowerCase());
            }
            // Match md5("secret") or $_POST['secret']
            for (const m of txt.matchAll(/(?:md5\s*\(\s*['"]([^'"]{1,48})['"]|\$_(?:POST|GET|REQUEST)\s*\[\s*['"]([^'"]{1,32})['"]\s*\])/gi)) {
                const pw = m[1] || m[2];
                if (pw) {
                    passwords.add(pw);
                    keys.add(md5Hex16(pw));
                }
            }
        }
    }
    // Godzilla also uses md5(pass + key)[0:16]
    const baseList = [...passwords].slice(0, 12);
    for (const p of baseList) {
        for (const k of baseList) {
            keys.add(md5Hex16(p + k));
        }
    }
    return [...keys];
}

function tryAes128Decrypt(cipherBuf, keyAscii16) {
    if (!cipherBuf || cipherBuf.length < 16 || cipherBuf.length % 16 !== 0) return null;
    const keyBuf = Buffer.from(keyAscii16, 'utf8');
    if (keyBuf.length !== 16) return null;
    const zeroIv = Buffer.alloc(16, 0);

    for (const mode of ['cbc', 'ecb']) {
        for (const autoPad of [true, false]) {
            try {
                const dec = mode === 'cbc'
                    ? crypto.createDecipheriv('aes-128-cbc', keyBuf, zeroIv)
                    : crypto.createDecipheriv('aes-128-ecb', keyBuf, null);
                dec.setAutoPadding(autoPad);
                const out = Buffer.concat([dec.update(cipherBuf), dec.final()]);
                // Strip trailing zero/PKCS7 padding if autoPad=false
                let end = out.length;
                if (!autoPad && end > 0) {
                    const last = out[end - 1];
                    if (last >= 1 && last <= 16 && out.subarray(end - last, end).every(b => b === last)) end -= last;
                    else while (end > 0 && out[end - 1] === 0) end--;
                }
                const clean = out.subarray(0, end);
                if (clean.length >= 2) return { buf: clean, mode: `AES-128-${mode.toUpperCase()}` };
            }
            catch { }
        }
    }
    return null;
}

function behinderXor(buf, keyAscii16) {
    const out = Buffer.allocUnsafe(buf.length);
    for (let i = 0; i < buf.length; i++) {
        out[i] = buf[i] ^ keyAscii16.charCodeAt((i + 1) & 15);
    }
    return out;
}

function godzillaXor(buf, keyAscii16) {
    const out = Buffer.allocUnsafe(buf.length);
    for (let i = 0; i < buf.length; i++) {
        out[i] = buf[i] ^ keyAscii16.charCodeAt(i % keyAscii16.length);
    }
    return out;
}

function summarizeDecryptedPayload(buf) {
    if (!buf || !buf.length) return null;

    // 1. Check Gzip (Godzilla payloads & responses!)
    if (buf.length >= 4 && buf[0] === 0x1f && buf[1] === 0x8b && buf[2] === 0x08) {
        try {
            const unz = zlib.gunzipSync(buf, { maxOutputLength: 8 * 1024 * 1024 });
            return summarizeGodzillaUnzipped(unz);
        }
        catch { }
    }

    // 2. Check Java .class bytecode (Behinder / Godzilla Java payload: 0xCAFEBABE)
    if (buf.length >= 16 && buf.readUInt32BE(0) === 0xcafebabe) {
        const strs = [];
        for (const m of buf.toString('latin1').matchAll(/[ -~]{5,300}/g)) {
            const s = m[0];
            if (!/^(?:java\/|javax\/|sun\/|Code$|LineNumberTable|SourceFile|\()/.test(s)) strs.push(s);
        }
        if (strs.length) return `[Java Class Payload] ${strs.slice(0, 12).join(' | ')}`;
    }

    const txt = buf.toString('utf8');
    if (printableRatio(buf) < 0.78) return null;

    // 3. Behinder JSON response `{"status":"...","msg":"..."}` where values are Base64!
    if (txt.trim().startsWith('{') && /"status"\s*:/.test(txt)) {
        try {
            const obj = JSON.parse(txt.trim());
            const decodedObj = {};
            for (const [k, v] of Object.entries(obj)) {
                if (typeof v === 'string') {
                    const b64 = tryBase64WithOffset(v, 0)[0];
                    decodedObj[k] = b64 ? b64.text : v;
                }
                else decodedObj[k] = v;
            }
            return JSON.stringify(decodedObj);
        }
        catch { }
    }

    // 4. Behinder PHP payload: `@error_reporting(0);function main($cmd, ...){...} $cmd="base64..."; main($cmd);`
    const b64Literals = [];
    for (const m of txt.matchAll(/(?:base64_decode\s*\(\s*['"]([A-Za-z0-9+/=]{8,})['"]\s*\)|\$(?:cmd|path|content|mode|args)\s*=\s*['"]([A-Za-z0-9+/=]{4,})['"])/g)) {
        const rawB64 = m[1] || m[2];
        const dec = tryBase64WithOffset(rawB64, 0)[0];
        if (dec && dec.text) b64Literals.push(dec.text);
    }
    if (b64Literals.length) {
        return `${b64Literals.join(' ; ')} (from PHP wrapper)`;
    }

    return txt.trim().slice(0, 2400);
}

function summarizeGodzillaUnzipped(unz) {
    const txt = unz.toString('utf8');
    // Godzilla key=value parameter format: key + 0x02 + 4-byte-LE-or-BE-len + bytes, or text `methodName=...`
    const readable = [];
    for (const m of unz.toString('latin1').matchAll(/[A-Za-z0-9_./\\:=\s"-]{4,400}/g)) {
        const s = m[0].trim();
        if (s.length >= 4) readable.push(s);
    }
    if (!txt.includes('\ufffd') && printableRatio(unz) >= 0.85) {
        return txt.trim().slice(0, 2400);
    }
    return readable.slice(0, 10).join(' | ');
}

function tryDecryptBehinderOrGodzillaBody(rawBody, candidateKeys) {
    if (!rawBody || rawBody.length < 8) return null;
    const rawStr = rawBody.toString('latin1').trim();

    // Candidate cipher buffers: Base64-decoded body OR raw binary body, plus Godzilla 16-char MD5 wrapper stripped!
    const cipherVariants = [];
    // Check Godzilla response wrapper: 16-hex-prefix + base64 + 16-hex-suffix
    if (rawStr.length > 40 && /^[0-9a-fA-F]{16}[A-Za-z0-9+/=\r\n]+[0-9a-fA-F]{16}$/.test(rawStr)) {
        const innerB64 = rawStr.slice(16, -16).replace(/\s+/g, '');
        try {
            cipherVariants.push({ tag: 'Godzilla-MD5Wrap', buf: Buffer.from(innerB64, 'base64') });
        }
        catch { }
    }
    if (/^[A-Za-z0-9+/=\r\n]{16,}$/.test(rawStr)) {
        try {
            const b = Buffer.from(rawStr.replace(/\s+/g, ''), 'base64');
            if (b.length >= 8) cipherVariants.push({ tag: 'Base64', buf: b });
        }
        catch { }
    }
    cipherVariants.push({ tag: 'Raw', buf: rawBody });

    for (const cv of cipherVariants) {
        for (const key of candidateKeys) {
            // 1. AES-128 (Behinder v2/v3/v4 & Godzilla AES)
            if (cv.buf.length >= 16 && cv.buf.length % 16 === 0) {
                const aes = tryAes128Decrypt(cv.buf, key);
                if (aes) {
                    const summary = summarizeDecryptedPayload(aes.buf);
                    if (summary && (/@error_reporting|function\s+main|"status"|Java Class|cmd|flag\{|ctf\{/i.test(summary) || cv.tag === 'Godzilla-MD5Wrap' || summary.length >= 6)) {
                        // Extra guard against random printable 16-byte garbage: require high ASCII printable confidence
                        if (aes.buf[0] === 0x1f || aes.buf.readUInt32BE(0) === 0xcafebabe || printableRatio(aes.buf) >= 0.92) {
                            return { family: cv.tag === 'Godzilla-MD5Wrap' ? 'Godzilla' : 'Behinder', cipher: `${aes.mode}(key=${key})`, text: summary };
                        }
                    }
                }
            }
            // 2. Godzilla XOR + Gzip
            const gzXor = godzillaXor(cv.buf, key);
            if (gzXor.length >= 4 && gzXor[0] === 0x1f && gzXor[1] === 0x8b && gzXor[2] === 0x08) {
                const summary = summarizeDecryptedPayload(gzXor);
                if (summary) {
                    return { family: 'Godzilla', cipher: `XOR+Gzip(key=${key})`, text: summary };
                }
            }
            // 3. Behinder PHP XOR (`(i+1)&15`)
            const bhXor = behinderXor(cv.buf, key);
            if (printableRatio(bhXor) >= 0.94) {
                const summary = summarizeDecryptedPayload(bhXor);
                if (summary && (/@error_reporting|function\s+main|"status"|base64_decode/i.test(summary))) {
                    return { family: 'Behinder', cipher: `Behinder-XOR(key=${key})`, text: summary };
                }
            }
        }
    }
    return null;
}

function analyzeSingleExchange(ex, candidateKeys) {
    const req = ex.request;
    const resp = ex.response;
    const reqStr = req.body.toString('utf8');
    const respStr = resp ? resp.body.toString('utf8') : '';

    // Case A: Form-encoded POST (AntSword / China Chopper / Godzilla form / plain cmd)
    const fields = parseFormFields(reqStr);
    // Also include URL query parameters (`?cmd=cat+/flag`)
    const qIdx = req.uri.indexOf('?');
    if (qIdx >= 0) {
        for (const [k, v] of parseFormFields(req.uri.slice(qIdx + 1))) {
            if (!fields.has(k)) fields.set(k, v);
        }
    }

    if (fields.size > 0) {
        let family = '';
        let launcherHint = '';
        let explicitStrip = null;
        const decodedParams = [];

        for (const [k, v] of fields.entries()) {
            let expanded = v;
            const chrDec = decodePhpChrChain(v);
            if (chrDec) expanded += `\n${chrDec}`;
            if (/str_rot13/i.test(v)) expanded += `\n${rot13(v)}`;

            // Detect AntSword substr offset: `base64_decode(substr($_POST['x'], 2))`
            const subMatch = /substr\s*\(\s*\$_(?:POST|REQUEST)\s*\[\s*['"]?[^'")\]]+['"]?\s*\]\s*,\s*(\d+)/i.exec(expanded);
            if (subMatch) explicitStrip = Number(subMatch[1]);

            if (/@ini_set\s*\(\s*["']display_errors["']/i.test(expanded)) {
                family = 'AntSword';
                launcherHint = `${k}=${expanded.slice(0, 140)}`;
            }
            else if (/(?:eval|assert|system|passthru|shell_exec)\s*\(/i.test(expanded)) {
                family ||= 'ChinaChopper/PHP-Eval';
                launcherHint = `${k}=${expanded.slice(0, 140)}`;
                // Extract inner base64_decode('...') inside launcher itself!
                for (const bm of expanded.matchAll(/base64_decode\s*\(\s*['"]([A-Za-z0-9+/=]{8,})['"]\s*\)/gi)) {
                    const hit = tryBase64WithOffset(bm[1], 0)[0];
                    if (hit) decodedParams.push(`${k}(b64): ${hit.text}`);
                }
            }

            // Try Godzilla form parameter (`pass=<base64(xor(gzip(...)))>`)
            if (v.length >= 16) {
                const gz = tryDecryptBehinderOrGodzillaBody(Buffer.from(v, 'latin1'), candidateKeys);
                if (gz) {
                    family = gz.family;
                    decodedParams.push(`${k} [${gz.cipher}]: ${gz.text}`);
                    continue;
                }
            }

            // Try Base64 with 0..6 random prefix strip (AntSword auxiliary params / z0 / z1 / hex)
            if (!/@ini_set/i.test(v) && v.length >= 8) {
                const cands = explicitStrip !== null
                    ? [...tryBase64WithOffset(v, explicitStrip).filter(c => c.strip === explicitStrip), ...tryBase64WithOffset(v, 4)]
                    : tryBase64WithOffset(v, 4);
                const best = cands.find(c => /(?:cd\s+"|echo\s+\[S\]|\/bin\/|cmd\.exe|whoami|cat\s+|ls\s+|dir\s+|flag|[\/\\])/i.test(c.text)) || cands[0];
                if (best && !/@ini_set\("display_errors"/i.test(best.text)) {
                    decodedParams.push(`${k}${best.strip ? `(strip=${best.strip}B)` : '(b64)'}: ${best.text}`);
                    if (/echo\s+\[S\]|\[E\]/.test(best.text)) family = 'AntSword';
                }
                else if (/^(?:0x)?[0-9a-fA-F]{12,}$/.test(v.trim()) && v.trim().length % 2 === 0) {
                    const hexClean = v.trim().replace(/^0x/i, '');
                    const hb = Buffer.from(hexClean, 'hex');
                    if (printableRatio(hb) >= 0.9) {
                        decodedParams.push(`${k}(hex): ${hb.toString('utf8').trim()}`);
                    }
                }
                else if (/(?:whoami|cat\s+|flag|ifconfig|ipconfig|uname|ls\s+-)/i.test(v)) {
                    decodedParams.push(`${k}: ${v}`);
                    family ||= 'Plain-Webshell';
                }
            }
        }

        if (family || decodedParams.length > 0) {
            let cleanResp = '';
            if (resp && resp.body.length) {
                const decResp = tryDecryptBehinderOrGodzillaBody(resp.body, candidateKeys);
                cleanResp = decResp ? `[${decResp.cipher}] ${decResp.text}` : cleanAntSwordResponse(respStr);
            }
            return {
                family: family || 'HTTP-Command',
                uri: req.uri,
                method: req.method,
                command: decodedParams.join(' | ') || launcherHint,
                response: cleanResp,
            };
        }
    }

    // Case B: Raw encrypted POST body (Behinder v2/v3/v4 or Godzilla raw)
    if (req.body.length >= 16) {
        const decReq = tryDecryptBehinderOrGodzillaBody(req.body, candidateKeys);
        const decResp = resp && resp.body.length >= 16 ? tryDecryptBehinderOrGodzillaBody(resp.body, candidateKeys) : null;
        if (decReq || decResp) {
            return {
                family: decReq?.family || decResp?.family || 'Behinder',
                uri: req.uri,
                method: req.method,
                cipher: decReq?.cipher || decResp?.cipher,
                command: decReq ? decReq.text : `(encrypted ${req.body.length}B request)`,
                response: decResp ? decResp.text : cleanAntSwordResponse(respStr),
            };
        }
    }

    return null;
}

export function analyzeWebshellPcapBuffer(buf, { key = '', extraCribs = [], maxEvents = 60 } = {}) {
    const { packetCount, streamCount, exchanges } = extractHttpExchangesFromTcpStreams(buf);
    const candidateKeys = harvestDynamicKeys(exchanges, key);
    const sessions = [];
    const flags = new Set();

    for (const ex of exchanges) {
        // Scan raw bodies for flags too (e.g. uploaded webshell comments or HTTP headers)
        for (const f of extractFlags(ex.request.body.toString('latin1'), extraCribs)) flags.add(f);
        if (ex.response) {
            for (const f of extractFlags(ex.response.body.toString('latin1'), extraCribs)) flags.add(f);
        }

        const hit = analyzeSingleExchange(ex, candidateKeys);
        if (hit) {
            for (const f of extractFlags(hit.command || '', extraCribs)) flags.add(f);
            for (const f of extractFlags(hit.response || '', extraCribs)) flags.add(f);
            // Also scan base64 tokens inside decrypted outputs (e.g. `cat flag.php | base64` or PHP source read via webshell!)
            for (const src of [hit.command || '', hit.response || '']) {
                for (const bm of src.matchAll(/[A-Za-z0-9+/]{16,}={0,2}/g)) {
                    const dec = tryBase64WithOffset(bm[0], 0)[0];
                    if (dec?.text) {
                        for (const f of extractFlags(dec.text, extraCribs)) flags.add(f);
                    }
                }
            }
            sessions.push({
                frame: ex.firstFrame,
                client: ex.client,
                server: ex.server,
                status: ex.response?.status ?? null,
                ...hit,
            });
        }
    }

    const families = [...new Set(sessions.map(s => s.family))];
    return {
        packetCount,
        streamCount,
        httpExchangeCount: exchanges.length,
        webshellEventCount: sessions.length,
        detectedFamilies: families,
        testedKeyCount: candidateKeys.length,
        events: sessions.slice(0, maxEvents),
        flags: [...flags],
    };
}
