// Pcap Covert Header, Bidirectional DNS-TXT Shell & ICMP Payload Reassembly Scanner (Solo Desktop 1.7.0)
// 纯 Node.js 零外部依赖（无需安装 tshark，且免疫 Wireshark 误判协议导致 data.data 为空的问题）扫描 .pcap / .pcapng：
//   1. IPv4 头位/字节隐写：RFC 3514 Evil Bit (ip.flags.rb)、DF 位、IP Identification 低字节/高字节/LSB、TTL 奇偶/LSB/偏移 ASCII
//   2. TCP 头位隐写：ISN/SEQ LSB、Window Size LSB
//   3. ICMP 隐写与文件重组：Echo Request 首/末字节与载荷长度隐写 + Request/Reply 完整分片去重重组（Raw / Base64 / Hex → Gzip/Zlib/PNG/ZIP）+ 截断抓包取证诊断（TRUNCATED_CAPTURE）
//   4. DNS 隧道与双向 DNS TXT Shell：解析查询子域 Hex/Base32/Base64 渗出 + 完整多段 TXT 应答 RDATA 拼接（解决 tshark -e dns.txt 仅取首段的坑）！
import zlib from 'node:zlib';
import { extractFlags } from './cyber-decode.js';

function parseCovertPacketRecords(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 24) return [];
    const magicBE = buf.readUInt32BE(0);
    const packets = [];

    if (magicBE === 0xd4c3b2a1 || magicBE === 0x4d3cb2a1 || magicBE === 0xa1b2c3d4 || magicBE === 0xa1b23c4d) {
        const le = magicBE === 0xd4c3b2a1 || magicBE === 0x4d3cb2a1;
        const r32 = off => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
        const linkType = r32(20);
        let pos = 24;
        while (pos + 16 <= buf.length && packets.length < 20_000) {
            const inclLen = r32(pos + 8);
            const start = pos + 16;
            if (inclLen === 0 || start + inclLen > buf.length) break;
            packets.push({ linkType, data: buf.subarray(start, start + inclLen) });
            pos = start + inclLen;
        }
        return packets;
    }

    if (magicBE === 0x0a0d0d0a) {
        let pos = 0, le = true;
        const ifaceLt = [];
        while (pos + 12 <= buf.length && packets.length < 20_000) {
            if (buf.readUInt32BE(pos) === 0x0a0d0d0a) {
                le = buf.readUInt32LE(pos + 8) === 0x1a2b3c4d;
                ifaceLt.length = 0;
            }
            const r32 = off => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
            const r16 = off => (le ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
            const bt = r32(pos);
            const bl = r32(pos + 4);
            if (bl < 12 || pos + bl > buf.length) break;
            if (bt === 1 && bl >= 20) ifaceLt.push(r16(pos + 8));
            else if (bt === 6 && bl >= 32) {
                const ifId = r32(pos + 8);
                const capLen = r32(pos + 20);
                if (pos + 28 + capLen <= pos + bl - 4) {
                    packets.push({ linkType: ifaceLt[ifId] ?? 1, data: buf.subarray(pos + 28, pos + 28 + capLen) });
                }
            }
            pos += (bl + 3) & ~3;
        }
    }
    return packets;
}

function ipOffsetOf(pkt) {
    const d = pkt.data;
    if (pkt.linkType === 1) {
        if (d.length < 14) return -1;
        let et = d.readUInt16BE(12), off = 14;
        if ((et === 0x8100 || et === 0x88a8) && d.length >= 18) { et = d.readUInt16BE(16); off = 18; }
        return et === 0x0800 ? off : -1;
    }
    if (pkt.linkType === 113 && d.length >= 16 && d.readUInt16BE(14) === 0x0800) return 16;
    if (pkt.linkType === 276 && d.length >= 20 && d.readUInt16BE(0) === 0x0800) return 20;
    if ([101, 12, 228].includes(pkt.linkType)) return 0;
    if (pkt.linkType === 0 && d.length >= 24) return 4;
    return -1;
}

function scorePrintableAscii(bytes, extraCribs = []) {
    if (!bytes.length) return null;
    let printable = 0;
    let s = '';
    for (let i = 0; i < Math.min(bytes.length, 512); i++) {
        const b = bytes[i];
        if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) {
            printable++;
            s += String.fromCharCode(b);
        }
        else {
            s += '.';
        }
    }
    const n = Math.min(bytes.length, 512);
    const ratio = printable / n;
    const flags = extractFlags(s, extraCribs);
    if (flags.length || (n >= 5 && ratio >= 0.85 && /[A-Za-z0-9{}_]{4,}/.test(s))) {
        return { text: s.trim(), printableRatio: Number(ratio.toFixed(3)), flags };
    }
    return null;
}

function checkBitStream(channel, bits, extraCribs = []) {
    const hits = [];
    if (bits.length < 32) return hits;
    // Skip constant all-0 or all-1 bitstreams!
    if (bits.every(b => b === bits[0])) return hits;

    for (const inv of [false, true]) {
        const eff = inv ? bits.map(b => b ^ 1) : bits;
        for (const [msb, tag] of [[true, '8b-MSB'], [false, '8b-LSB']]) {
            for (let off = 0; off < 8 && off + 40 <= eff.length; off++) {
                const out = [];
                for (let p = off; p + 8 <= eff.length && out.length < 256; p += 8) {
                    let v = 0;
                    if (msb) for (let k = 0; k < 8; k++) v = (v << 1) | eff[p + k];
                    else for (let k = 0; k < 8; k++) v |= eff[p + k] << k;
                    out.push(v);
                }
                const sc = scorePrintableAscii(out, extraCribs);
                if (sc) {
                    hits.push({ channel: `${channel} (${tag}${inv ? ':inv' : ''}${off ? `:off${off}` : ''})`, ...sc });
                    if (sc.flags.length) return hits;
                }
            }
        }
        // Also check 7-bit ASCII MSB
        const out7 = [];
        for (let p = 0; p + 7 <= eff.length && out7.length < 256; p += 7) {
            let v = 0;
            for (let k = 0; k < 7; k++) v = (v << 1) | eff[p + k];
            out7.push(v);
        }
        const sc7 = scorePrintableAscii(out7, extraCribs);
        if (sc7) hits.push({ channel: `${channel} (7b-MSB${inv ? ':inv' : ''})`, ...sc7 });
    }
    return hits;
}

function readDnsName(buf, startPos) {
    const labels = [];
    let pos = startPos;
    let nextPos = -1;
    let jumps = 0;
    while (pos < buf.length && jumps < 16 && labels.length < 24) {
        const len = buf[pos];
        if (len === 0) {
            if (nextPos < 0) nextPos = pos + 1;
            break;
        }
        if ((len & 0xc0) === 0xc0) {
            if (pos + 1 >= buf.length) return null;
            if (nextPos < 0) nextPos = pos + 2;
            pos = ((len & 0x3f) << 8) | buf[pos + 1];
            jumps++;
            continue;
        }
        if ((len & 0xc0) !== 0 || pos + 1 + len > buf.length) return null;
        labels.push(buf.subarray(pos + 1, pos + 1 + len).toString('ascii'));
        pos += 1 + len;
    }
    if (nextPos < 0) nextPos = pos;
    return { labels, nextPos };
}

function trySmartChunkDecode(str) {
    const s = String(str || '').trim();
    if (!s) return null;
    if (/^[0-9a-fA-F]{4,}$/.test(s) && s.length % 2 === 0) {
        const b = Buffer.from(s, 'hex');
        if (b.every(x => (x >= 0x20 && x <= 0x7e) || x === 0x09 || x === 0x0a || x === 0x0d))
            return b.toString('utf8').trim();
    }
    if (/^[A-Za-z0-9+/_-]{4,}={0,2}$/.test(s)) {
        try {
            const norm = s.replace(/-/g, '+').replace(/_/g, '/');
            const b = Buffer.from(norm + '='.repeat((4 - (norm.length % 4)) % 4), 'base64');
            if (b.length > 0) {
                let pr = 0;
                for (const x of b) if ((x >= 0x20 && x <= 0x7e) || x === 0x09 || x === 0x0a || x === 0x0d) pr++;
                if (pr / b.length >= 0.85) return b.toString('utf8').trim();
            }
        }
        catch { }
    }
    return null;
}

function parseDnsPacket(udpPayload) {
    if (udpPayload.length < 12) return null;
    const txid = udpPayload.readUInt16BE(0);
    const flags = udpPayload.readUInt16BE(2);
    const isResponse = (flags & 0x8000) !== 0;
    const isTruncatedFlag = (flags & 0x0200) !== 0;
    const qdCount = udpPayload.readUInt16BE(4);
    const anCount = udpPayload.readUInt16BE(6);
    if (qdCount < 1 || qdCount > 8) return null;

    let pos = 12;
    let firstLabels = null;
    for (let q = 0; q < qdCount; q++) {
        const nm = readDnsName(udpPayload, pos);
        if (!nm || nm.nextPos + 4 > udpPayload.length) return null;
        if (q === 0) firstLabels = nm.labels;
        pos = nm.nextPos + 4;
    }

    const txtRecords = [];
    if (isResponse && anCount > 0) {
        for (let a = 0; a < Math.min(anCount, 16) && pos < udpPayload.length; a++) {
            const nm = readDnsName(udpPayload, pos);
            if (!nm || nm.nextPos + 10 > udpPayload.length) break;
            const rtype = udpPayload.readUInt16BE(nm.nextPos);
            const rdLen = udpPayload.readUInt16BE(nm.nextPos + 8);
            const rdataStart = nm.nextPos + 10;
            const rdataEnd = Math.min(udpPayload.length, rdataStart + rdLen);
            pos = rdataStart + rdLen;
            if (rtype === 16 && rdataStart < rdataEnd) { // TXT RR: concatenate ALL <character-string> segments!
                const segs = [];
                let rp = rdataStart;
                let exactFit = true;
                while (rp < rdataEnd) {
                    const slen = udpPayload[rp++];
                    if (rp + slen > rdataEnd) { exactFit = false; segs.push(udpPayload.subarray(rp, rdataEnd)); break; }
                    segs.push(udpPayload.subarray(rp, rp + slen));
                    rp += slen;
                }
                const fullTxt = Buffer.concat(segs).toString('latin1');
                txtRecords.push({
                    raw: fullTxt,
                    decoded: trySmartChunkDecode(fullTxt),
                    rdLength: rdLen,
                    segmentCount: segs.length,
                    packetTruncated: isTruncatedFlag || !exactFit || rdataStart + rdLen > udpPayload.length,
                });
            }
        }
    }

    return { txid, isResponse, isTruncatedFlag, labels: firstLabels, txtRecords };
}

function tryDecodeDnsSubdomains(subLabels, extraCribs = []) {
    if (!subLabels.length) return [];
    const dedup = [];
    for (const l of subLabels) {
        if (dedup[dedup.length - 1] !== l) dedup.push(l);
    }
    const joined = dedup.join('');
    const results = [];

    // 1. Hex-encoded DNS subdomain labels
    if (/^[0-9a-fA-F]{10,}$/.test(joined) && joined.length % 2 === 0) {
        const b = Buffer.from(joined, 'hex');
        const sc = scorePrintableAscii(b, extraCribs);
        if (sc) results.push({ channel: 'DNS-Subdomain (Hex)', ...sc });
    }
    // 2. Base32 DNS subdomain labels
    if (/^[A-Za-z2-7]+=*$/.test(joined) && joined.length >= 10) {
        const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        let bits = 0, val = 0;
        const out = [];
        for (const ch of joined.toUpperCase().replace(/=+$/, '')) {
            const idx = alpha.indexOf(ch);
            if (idx < 0) break;
            val = (val << 5) | idx;
            bits += 5;
            if (bits >= 8) { bits -= 8; out.push((val >>> bits) & 0xff); }
        }
        const sc = scorePrintableAscii(out, extraCribs);
        if (sc) results.push({ channel: 'DNS-Subdomain (Base32)', ...sc });
    }
    // 3. Base64 / URL-safe Base64 DNS subdomain labels
    if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(joined) && joined.length >= 12) {
        try {
            const norm = joined.replace(/-/g, '+').replace(/_/g, '/');
            const b = Buffer.from(norm + '='.repeat((4 - (norm.length % 4)) % 4), 'base64');
            const sc = scorePrintableAscii(b, extraCribs);
            if (sc) results.push({ channel: 'DNS-Subdomain (Base64)', ...sc });
        }
        catch { }
    }
    // 4. Direct ASCII labels
    const scRaw = scorePrintableAscii(Buffer.from(joined, 'latin1'), extraCribs);
    if (scRaw && scRaw.flags.length) results.push({ channel: 'DNS-Subdomain (Direct)', ...scRaw });
    return results;
}

function analyzeIcmpPayloadTransfer(icmpPayloads, extraCribs = []) {
    const findings = [];
    const truncationDiagnostics = [];
    if (!icmpPayloads.length) return { findings, truncationDiagnostics };

    const reqChunks = icmpPayloads.filter(p => p.type === 8).map(p => p.payload);
    const repChunks = icmpPayloads.filter(p => p.type === 0).map(p => p.payload);

    // Deduplicate consecutive identical echo retries within each direction
    const dedupBufs = arr => {
        const out = [];
        for (const b of arr) {
            if (!out.length || !out[out.length - 1].equals(b)) out.push(b);
        }
        return out;
    };

    const streams = [];
    const dReq = dedupBufs(reqChunks);
    const dRep = dedupBufs(repChunks);
    if (dReq.length) streams.push(['ICMP.EchoRequest.Stream', dReq]);
    // Include EchoReply stream if req was empty OR reply payloads differ from request payloads (e.g. UTCTF2020 icmp-file-transfer!)
    if (dRep.length && (!dReq.length || !Buffer.concat(dRep).equals(Buffer.concat(dReq)))) {
        streams.push(['ICMP.EchoReply.Stream', dRep]);
    }

    const inspectDecodedBlob = (label, blob, chunkList) => {
        if (!blob || blob.length < 4) return;
        const sc = scorePrintableAscii(blob, extraCribs);
        if (sc) findings.push({ channel: label, ...sc });

        const isGzip = blob[0] === 0x1f && blob[1] === 0x8b && blob[2] === 0x08;
        const isZlib = blob[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(blob[1]);
        if (isGzip || isZlib) {
            try {
                const inf = isGzip
                    ? zlib.gunzipSync(blob, { maxOutputLength: 16 * 1024 * 1024 })
                    : zlib.inflateSync(blob, { maxOutputLength: 16 * 1024 * 1024 });
                const kind = (inf[0] === 0x89 && inf[1] === 0x50) ? 'PNG' : (inf[0] === 0x50 && inf[1] === 0x4b) ? 'ZIP' : 'Data';
                const innerFlags = extractFlags(inf.toString('latin1'), extraCribs);
                findings.push({
                    channel: `${label}→${isGzip ? 'Gzip' : 'Zlib'}(${kind}, ${inf.length}B)`,
                    text: innerFlags.length ? innerFlags.join(', ') : inf.subarray(0, 200).toString('latin1').replace(/[^\x20-\x7e]/g, '.'),
                    printableRatio: 1,
                    flags: innerFlags,
                });
            }
            catch (err) {
                truncationDiagnostics.push(
                    `TRUNCATED_CAPTURE [${label}]: valid ${isGzip ? 'GZIP (0x1f8b08)' : 'Zlib'} header across ${chunkList.length} ICMP chunk(s) (${blob.length} decoded bytes), `
                    + `but decompression failed ("${err.message}") — packet capture is missing remaining fragments!`,
                );
            }
        }
    };

    for (const [label, chunks] of streams) {
        const joined = Buffer.concat(chunks);
        inspectDecodedBlob(label, joined, chunks);

        const asciiJoined = joined.toString('latin1').replace(/\s+/g, '');
        if (/^[A-Za-z0-9+/_-]{12,}={0,4}$/.test(asciiJoined)) {
            const norm = asciiJoined.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
            const dec = Buffer.from(norm + '='.repeat((4 - (norm.length % 4)) % 4), 'base64');
            inspectDecodedBlob(`${label}(Base64)`, dec, chunks);
        }
        else if (/^[0-9a-fA-F]{16,}$/.test(asciiJoined) && asciiJoined.length % 2 === 0) {
            inspectDecodedBlob(`${label}(Hex)`, Buffer.from(asciiJoined, 'hex'), chunks);
        }
    }

    return { findings, truncationDiagnostics };
}

export function analyzeCovertPcapBuffer(buf, { extraCribs = [] } = {}) {
    const packets = parseCovertPacketRecords(buf);
    const bitStreams = {
        'IPv4.EvilBit(RFC3514)': [],
        'IPv4.DF': [],
        'IPv4.ID.LSB': [],
        'IPv4.TTL.LSB': [],
        'TCP.SEQ.LSB': [],
        'TCP.WIN.LSB': [],
    };
    const byteStreams = {
        'IPv4.ID.LowByte': [],
        'IPv4.ID.HighByte': [],
        'IPv4.TTL.Direct': [],
        'IPv4.TTL-64': [],
        'IPv4.TTL-100': [],
        'ICMP.Request.FirstByte': [],
        'ICMP.Request.LastByte': [],
        'ICMP.Request.PayloadLen': [],
    };
    const dnsSubLabels = [];
    const dnsTxtExchanges = [];
    const icmpPayloads = [];
    let ipv4Count = 0, tcpCount = 0, icmpCount = 0, dnsQueryCount = 0;

    for (const pkt of packets) {
        const ipOff = ipOffsetOf(pkt);
        const d = pkt.data;
        if (ipOff < 0 || ipOff + 20 > d.length || (d[ipOff] >> 4) !== 4) continue;
        const ihl = (d[ipOff] & 0x0f) * 4;
        if (ihl < 20 || ipOff + ihl > d.length) continue;
        ipv4Count++;
        const totalLen = Math.min(d.length - ipOff, d.readUInt16BE(ipOff + 2) || (d.length - ipOff));
        const ipEnd = ipOff + totalLen;
        const ipId = d.readUInt16BE(ipOff + 4);
        const flagsFrag = d.readUInt16BE(ipOff + 6);
        const ttl = d[ipOff + 8];
        const proto = d[ipOff + 9];

        bitStreams['IPv4.EvilBit(RFC3514)'].push((flagsFrag >>> 15) & 1);
        bitStreams['IPv4.DF'].push((flagsFrag >>> 14) & 1);
        bitStreams['IPv4.ID.LSB'].push(ipId & 1);
        bitStreams['IPv4.TTL.LSB'].push(ttl & 1);

        byteStreams['IPv4.ID.LowByte'].push(ipId & 0xff);
        byteStreams['IPv4.ID.HighByte'].push((ipId >>> 8) & 0xff);
        byteStreams['IPv4.TTL.Direct'].push(ttl);
        if (ttl >= 64) byteStreams['IPv4.TTL-64'].push(ttl - 64);
        if (ttl >= 100) byteStreams['IPv4.TTL-100'].push(ttl - 100);

        const l4Off = ipOff + ihl;
        if (proto === 6 && l4Off + 20 <= ipEnd) {
            tcpCount++;
            bitStreams['TCP.SEQ.LSB'].push(d.readUInt32BE(l4Off + 4) & 1);
            bitStreams['TCP.WIN.LSB'].push(d.readUInt16BE(l4Off + 14) & 1);
        }
        else if (proto === 1 && l4Off + 8 <= ipEnd) {
            icmpCount++;
            const icmpType = d[l4Off];
            const pay = d.subarray(l4Off + 8, ipEnd);
            if ((icmpType === 8 || icmpType === 0) && pay.length > 0 && icmpPayloads.length < 4096) {
                icmpPayloads.push({
                    type: icmpType,
                    id: d.readUInt16BE(l4Off + 4),
                    seq: d.readUInt16BE(l4Off + 6),
                    payload: pay,
                });
            }
            if (icmpType === 8 && pay.length > 0) {
                byteStreams['ICMP.Request.FirstByte'].push(pay[0]);
                byteStreams['ICMP.Request.LastByte'].push(pay[pay.length - 1]);
                byteStreams['ICMP.Request.PayloadLen'].push(pay.length & 0xff);
            }
        }
        else if (proto === 17 && l4Off + 8 <= ipEnd) {
            const srcPort = d.readUInt16BE(l4Off);
            const dstPort = d.readUInt16BE(l4Off + 2);
            if (dstPort === 53 || srcPort === 53) {
                const dns = parseDnsPacket(d.subarray(l4Off + 8, ipEnd));
                if (dns) {
                    if (!dns.isResponse && dns.labels && dns.labels.length >= 3) {
                        dnsQueryCount++;
                        dnsSubLabels.push(dns.labels[0]);
                    }
                    else if (dns.isResponse && dns.txtRecords.length > 0 && dnsTxtExchanges.length < 128) {
                        const qSub = dns.labels?.[0] || '';
                        const decQ = trySmartChunkDecode(qSub);
                        for (const tr of dns.txtRecords) {
                            dnsTxtExchanges.push({
                                txid: dns.txid,
                                queryLabel: qSub,
                                ...(decQ ? { decodedQuery: decQ } : {}),
                                txtRaw: tr.raw,
                                ...(tr.decoded ? { decodedTxt: tr.decoded } : {}),
                                rdLength: tr.rdLength,
                                segmentCount: tr.segmentCount,
                                ...(tr.packetTruncated ? { packetTruncated: true } : {}),
                            });
                        }
                    }
                }
            }
        }
    }

    const findings = [];
    for (const [name, bits] of Object.entries(bitStreams)) {
        findings.push(...checkBitStream(name, bits, extraCribs));
    }
    for (const [name, bytes] of Object.entries(byteStreams)) {
        if (bytes.length < 5 || bytes.every(b => b === bytes[0])) continue;
        const sc = scorePrintableAscii(bytes, extraCribs);
        if (sc) findings.push({ channel: name, ...sc });
    }
    findings.push(...tryDecodeDnsSubdomains(dnsSubLabels, extraCribs));

    if (dnsTxtExchanges.length) {
        const txtSummary = dnsTxtExchanges.map(e => `${e.decodedQuery || e.queryLabel} => ${e.decodedTxt || e.txtRaw}`).join(' | ');
        const txtFlags = extractFlags(txtSummary, extraCribs);
        findings.push({
            channel: `DNS-TXT-Bidirectional(${dnsTxtExchanges.length} resp)`,
            text: txtSummary.slice(0, 600),
            printableRatio: 1,
            flags: txtFlags,
        });
    }

    const icmpStream = analyzeIcmpPayloadTransfer(icmpPayloads, extraCribs);
    findings.push(...icmpStream.findings);

    findings.sort((a, b) => (b.flags.length - a.flags.length) || (b.printableRatio - a.printableRatio));
    const flags = [...new Set(findings.flatMap(f => f.flags || []))];
    return {
        packetCount: packets.length,
        ipv4Count,
        tcpCount,
        icmpCount,
        dnsQueryCount,
        ...(dnsTxtExchanges.length ? { dnsTxtExchanges } : {}),
        ...(icmpStream.truncationDiagnostics.length ? { truncationDiagnostics: icmpStream.truncationDiagnostics } : {}),
        findings: findings.slice(0, 18),
        flags,
    };
}
