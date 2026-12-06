// Pcap 4.0 Pure-Node Protocol, Credential, TLS SNI & File Carver (Zero tshark dependency)
// 原生支持 Classic PCAP / PCAPNG (Ethernet / VLAN / Linux SLL v1·v2 / Raw IP / Loopback) 双向 TCP 流重组：
//   1. 明文凭据与认证令牌提取：HTTP Basic (自动 Base64 解码) / Bearer / POST 表单、FTP USER/PASS、SMTP AUTH PLAIN/LOGIN、POP3、IMAP、Redis AUTH
//   2. 跨协议文件与附件无损还原：HTTP Chunked + Gzip/Deflate 响应体与 multipart/form-data 上传文件、FTP 227 PASV / 229 EPSV / PORT 控制流与 FTP-DATA 数据流文件名关联重组、SMTP DATA 邮件头 RFC 2047 解码与 MIME Base64/Quoted-Printable 附件剥离
//   3. 加密流量元数据画像：TLS 1.0~1.3 ClientHello 握手扩展静态解析（Server Name Indication SNI 与 ALPN 协议协商）
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { extractFlags } from './cyber-decode.js';
import { extractUdpDatagrams, reassembleBidirectionalTcpFlows } from './pcap-webshell.js';

function sha256Hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function sniffMagicMime(buf) {
    if (!buf || buf.length < 4) return { ext: '.bin', mime: 'application/octet-stream' };
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: '.png', mime: 'image/png' };
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: '.jpg', mime: 'image/jpeg' };
    if (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a') return { ext: '.gif', mime: 'image/gif' };
    if (buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05)) return { ext: '.zip', mime: 'application/zip' };
    if (buf.length >= 7 && buf.subarray(0, 6).toString('hex') === '526172211a07') return { ext: '.rar', mime: 'application/x-rar-compressed' };
    if (buf.length >= 6 && buf.subarray(0, 6).toString('hex') === '377abcaf271c') return { ext: '.7z', mime: 'application/x-7z-compressed' };
    if (buf.subarray(0, 5).toString('ascii') === '%PDF-') return { ext: '.pdf', mime: 'application/pdf' };
    if (buf[0] === 0x1f && buf[1] === 0x8b) return { ext: '.gz', mime: 'application/gzip' };
    if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return { ext: '.elf', mime: 'application/x-elf' };
    if (buf[0] === 0x4d && buf[1] === 0x5a) return { ext: '.exe', mime: 'application/x-dosexec' };
    if (buf.length >= 16 && buf.subarray(0, 15).toString('ascii') === 'SQLite format 3') return { ext: '.sqlite', mime: 'application/vnd.sqlite3' };
    return { ext: '.bin', mime: 'application/octet-stream' };
}

function decodeQuotedPrintableBuf(str) {
    const softCleaned = str.replace(/=\r?\n/g, '');
    const bytes = [];
    for (let i = 0; i < softCleaned.length; i++) {
        if (softCleaned[i] === '=' && i + 2 < softCleaned.length && /^[0-9A-Fa-f]{2}$/.test(softCleaned.slice(i + 1, i + 3))) {
            bytes.push(parseInt(softCleaned.slice(i + 1, i + 3), 16));
            i += 2;
        }
        else {
            bytes.push(softCleaned.charCodeAt(i) & 0xff);
        }
    }
    return Buffer.from(bytes);
}

function decodeRfc2047(str) {
    if (!str) return '';
    return String(str).replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_m, _cs, enc, body) => {
        try {
            if (enc.toUpperCase() === 'B') return Buffer.from(body, 'base64').toString('utf8');
            return decodeQuotedPrintableBuf(body.replace(/_/g, ' ')).toString('utf8');
        }
        catch {
            return _m;
        }
    });
}

function dechunkHttpBody(buf) {
    const chunks = [];
    let pos = 0;
    while (pos < buf.length) {
        const lineEnd = buf.indexOf('\r\n', pos);
        if (lineEnd < 0) break;
        const sizeHex = buf.subarray(pos, lineEnd).toString('ascii').split(';')[0].trim();
        if (!/^[0-9a-fA-F]+$/.test(sizeHex)) return null;
        const sz = parseInt(sizeHex, 16);
        pos = lineEnd + 2;
        if (sz === 0) break;
        if (pos + sz > buf.length) {
            chunks.push(buf.subarray(pos));
            break;
        }
        chunks.push(buf.subarray(pos, pos + sz));
        pos += sz + 2;
    }
    return chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0);
}

function parseTlsClientHello(buf) {
    if (!buf || buf.length < 46 || buf[0] !== 0x16 || buf[1] !== 0x03 || buf[5] !== 0x01)
        return null;
    const recLen = buf.readUInt16BE(3);
    const end = Math.min(buf.length, 5 + recLen);
    const hsLen = (buf[6] << 16) | (buf[7] << 8) | buf[8];
    const hsEnd = Math.min(end, 9 + hsLen);
    if (hsEnd < 43) return null;
    const verWord = buf.readUInt16BE(9);
    let pos = 43; // 9 + 2(ver) + 32(random)
    if (pos >= hsEnd) return null;
    const sessIdLen = buf[pos++];
    pos += sessIdLen;
    if (pos + 2 > hsEnd) return null;
    const csLen = buf.readUInt16BE(pos);
    pos += 2 + csLen;
    if (pos + 1 > hsEnd) return null;
    const compLen = buf[pos++];
    pos += compLen;
    if (pos + 2 > hsEnd) {
        return { version: `0x${verWord.toString(16)}`, sni: '', alpn: [] };
    }
    const extTotal = buf.readUInt16BE(pos);
    pos += 2;
    const extEnd = Math.min(hsEnd, pos + extTotal);
    let sni = '';
    const alpn = [];
    let supportedTls13 = false;

    while (pos + 4 <= extEnd) {
        const extType = buf.readUInt16BE(pos);
        const extLen = buf.readUInt16BE(pos + 2);
        pos += 4;
        if (pos + extLen > extEnd) break;
        const extBody = buf.subarray(pos, pos + extLen);
        if (extType === 0x0000 && extBody.length >= 5) { // server_name
            let sp = 2;
            while (sp + 3 <= extBody.length) {
                const nType = extBody[sp];
                const nLen = extBody.readUInt16BE(sp + 1);
                sp += 3;
                if (nType === 0 && sp + nLen <= extBody.length) {
                    sni = extBody.subarray(sp, sp + nLen).toString('utf8');
                    break;
                }
                sp += nLen;
            }
        }
        else if (extType === 0x0010 && extBody.length >= 3) { // ALPN
            let ap = 2;
            while (ap < extBody.length) {
                const pLen = extBody[ap++];
                if (pLen > 0 && ap + pLen <= extBody.length) {
                    alpn.push(extBody.subarray(ap, ap + pLen).toString('utf8'));
                }
                ap += pLen;
            }
        }
        else if (extType === 0x002b && extBody.length >= 3) { // supported_versions
            for (let vp = 1; vp + 1 < extBody.length; vp += 2) {
                if (extBody.readUInt16BE(vp) === 0x0304) supportedTls13 = true;
            }
        }
        pos += extLen;
    }

    const tlsVer = supportedTls13
        ? 'TLS 1.3'
        : verWord === 0x0303 ? 'TLS 1.2' : verWord === 0x0302 ? 'TLS 1.1' : verWord === 0x0301 ? 'TLS 1.0' : `0x${verWord.toString(16)}`;
    return { version: tlsVer, sni, alpn };
}

const NTLMSSP_SIG = Buffer.from('NTLMSSP\0', 'ascii');

function readNtlmSecBuf(msg, descOff, unicode = true) {
    if (descOff + 8 > msg.length) return Buffer.alloc(0);
    const len = msg.readUInt16LE(descOff);
    const off = msg.readUInt32LE(descOff + 4);
    if (len === 0 || off + len > msg.length) return Buffer.alloc(0);
    return msg.subarray(off, off + len);
}

function decodeNtlmText(slice, unicode = true) {
    if (!slice || !slice.length) return '';
    return (unicode ? slice.toString('utf16le') : slice.toString('utf8')).replace(/\0+/g, '').trim();
}

function parseNtlmAvPairs(buf) {
    const info = {};
    const AV_KEYS = { 1: 'nbComputer', 2: 'nbDomain', 3: 'dnsComputer', 4: 'dnsDomain', 5: 'dnsTree' };
    let p = 0;
    while (p + 4 <= buf.length) {
        const avId = buf.readUInt16LE(p);
        const avLen = buf.readUInt16LE(p + 2);
        p += 4;
        if (avId === 0 || p + avLen > buf.length) break;
        if (AV_KEYS[avId]) {
            info[AV_KEYS[avId]] = buf.subarray(p, p + avLen).toString('utf16le').replace(/\0+/g, '').trim();
        }
        p += avLen;
    }
    return info;
}

function parseSingleNtlmssp(msg) {
    if (!msg || msg.length < 12 || !msg.subarray(0, 8).equals(NTLMSSP_SIG)) return null;
    const msgType = msg.readUInt32LE(8);
    if (msgType === 2 && msg.length >= 32) {
        const negFlags = msg.readUInt32LE(20);
        const unicode = (negFlags & 0x00000001) !== 0;
        const targetName = decodeNtlmText(readNtlmSecBuf(msg, 12, unicode), unicode);
        const targetInfo = msg.length >= 48 ? parseNtlmAvPairs(readNtlmSecBuf(msg, 40, true)) : {};
        return { msgType: 2, targetName, targetInfo, negFlags };
    }
    if (msgType === 3 && msg.length >= 52) {
        const negFlags = msg.length >= 64 ? msg.readUInt32LE(60) : 0x00000001;
        const unicode = (negFlags & 0x00000001) !== 0;
        const ntResp = readNtlmSecBuf(msg, 20, false);
        const domain = decodeNtlmText(readNtlmSecBuf(msg, 28, unicode), unicode);
        const username = decodeNtlmText(readNtlmSecBuf(msg, 36, unicode), unicode);
        const workstation = decodeNtlmText(readNtlmSecBuf(msg, 44, unicode), unicode);
        const authLevel = ntResp.length === 0
            ? 'Anonymous/Empty'
            : ntResp.length === 24
                ? 'NTLMv1/LMv2 (legacy weak)'
                : 'NTLMv2';
        return {
            msgType: 3,
            domain,
            username,
            workstation,
            authLevel,
            signingNegotiated: (negFlags & 0x00000010) !== 0 || (negFlags & 0x00008000) !== 0,
        };
    }
    return null;
}

function scanStreamForNtlmssp(c2s, s2c, protoLabel, client, server) {
    const chals = [];
    let sIdx = 0;
    while (sIdx < s2c.length) {
        const found = s2c.indexOf(NTLMSSP_SIG, sIdx);
        if (found < 0) break;
        const parsed = parseSingleNtlmssp(s2c.subarray(found, Math.min(s2c.length, found + 2048)));
        if (parsed?.msgType === 2) chals.push(parsed);
        sIdx = found + 8;
    }
    const sessions = [];
    let cIdx = 0;
    while (cIdx < c2s.length) {
        const found = c2s.indexOf(NTLMSSP_SIG, cIdx);
        if (found < 0) break;
        const parsed = parseSingleNtlmssp(c2s.subarray(found, Math.min(c2s.length, found + 4096)));
        if (parsed?.msgType === 3 && (parsed.username || parsed.domain || parsed.workstation)) {
            const chal = chals[Math.min(sessions.length, Math.max(0, chals.length - 1))] ?? null;
            sessions.push({
                proto: protoLabel,
                client,
                server,
                domain: parsed.domain,
                username: parsed.username,
                workstation: parsed.workstation,
                authLevel: parsed.authLevel,
                signingNegotiated: parsed.signingNegotiated,
                ...(chal?.targetName ? { targetName: chal.targetName } : {}),
                ...(chal?.targetInfo && Object.keys(chal.targetInfo).length ? { targetInfo: chal.targetInfo } : {}),
            });
        }
        cIdx = found + 8;
    }
    return sessions;
}

const SMB2_MAGIC = Buffer.from([0xfe, 0x53, 0x4d, 0x42]); // \xFESMB

function parseSmb2Flow(c2s, s2c) {
    if (c2s.indexOf(SMB2_MAGIC) < 0 && s2c.indexOf(SMB2_MAGIC) < 0) return null;
    const shares = new Set();
    const openedFiles = [];
    const pendingCreateByMsgId = new Map();
    const fileIdToName = new Map();
    const fileBuffers = new Map(); // fileKey -> Map<offsetNumber, Buffer>
    const pendingReadByMsgId = new Map(); // msgId -> { fileKey, offset }

    const addSlice = (fileKey, offset, slice) => {
        if (!slice || !slice.length || offset < 0 || offset > 64 * 1024 * 1024) return;
        let map = fileBuffers.get(fileKey);
        if (!map) {
            map = new Map();
            fileBuffers.set(fileKey, map);
        }
        map.set(offset, Buffer.from(slice));
    };

    const walkDir = (stream, isResponse) => {
        let pos = 0;
        while (pos + 64 <= stream.length) {
            const idx = stream.indexOf(SMB2_MAGIC, pos);
            if (idx < 0 || idx + 64 > stream.length) break;
            // Determine enclosing NetBIOS PDU end if preceded by 0x00 + 24-bit BE length
            let pduEnd = stream.length;
            if (idx >= 4 && stream[idx - 4] === 0x00) {
                const nbLen = (stream[idx - 3] << 16) | (stream[idx - 2] << 8) | stream[idx - 1];
                if (nbLen >= 64 && idx + nbLen <= stream.length) {
                    pduEnd = idx + nbLen;
                }
            }
            let cmdOff = idx;
            let chainGuard = 0;
            while (cmdOff + 64 <= pduEnd && chainGuard++ < 16) {
                if (!stream.subarray(cmdOff, cmdOff + 4).equals(SMB2_MAGIC)) break;
                const hdrLen = stream.readUInt16LE(cmdOff + 4);
                const status = stream.readUInt32LE(cmdOff + 8);
                const command = stream.readUInt16LE(cmdOff + 12);
                const flags = stream.readUInt32LE(cmdOff + 16);
                const nextCmd = stream.readUInt32LE(cmdOff + 20);
                const msgId = stream.readBigUInt64LE(cmdOff + 24).toString();
                const respFlag = (flags & 0x00000001) !== 0;
                const cmdEnd = nextCmd > 0 && cmdOff + nextCmd <= pduEnd ? cmdOff + nextCmd : pduEnd;
                const bodyOff = cmdOff + (hdrLen >= 64 ? hdrLen : 64);

                if (respFlag === isResponse && bodyOff < cmdEnd) {
                    // 0x0003 TREE_CONNECT Request
                    if (!isResponse && command === 0x0003 && bodyOff + 8 <= cmdEnd) {
                        const pathOff = stream.readUInt16LE(bodyOff + 4);
                        const pathLen = stream.readUInt16LE(bodyOff + 6);
                        if (pathOff >= 64 && pathLen > 0 && cmdOff + pathOff + pathLen <= cmdEnd) {
                            const unc = stream.subarray(cmdOff + pathOff, cmdOff + pathOff + pathLen).toString('utf16le').replace(/\0+/g, '').trim();
                            if (unc) shares.add(unc);
                        }
                    }
                    // 0x0005 CREATE Request / Response
                    else if (!isResponse && command === 0x0005 && bodyOff + 56 <= cmdEnd) {
                        const nameOff = stream.readUInt16LE(bodyOff + 44);
                        const nameLen = stream.readUInt16LE(bodyOff + 46);
                        if (nameOff >= 64 && nameLen > 0 && cmdOff + nameOff + nameLen <= cmdEnd) {
                            const fname = stream.subarray(cmdOff + nameOff, cmdOff + nameOff + nameLen).toString('utf16le').replace(/\0+/g, '').trim();
                            if (fname) {
                                openedFiles.push(fname);
                                pendingCreateByMsgId.set(msgId, fname);
                            }
                        }
                    }
                    else if (isResponse && command === 0x0005 && status === 0 && bodyOff + 80 <= cmdEnd) {
                        const fidHex = stream.subarray(bodyOff + 64, bodyOff + 80).toString('hex');
                        const fname = pendingCreateByMsgId.get(msgId);
                        if (fname) fileIdToName.set(fidHex, fname);
                    }
                    // 0x0009 WRITE Request
                    else if (!isResponse && command === 0x0009 && bodyOff + 48 <= cmdEnd) {
                        const dataOff = stream.readUInt16LE(bodyOff + 2);
                        const dataLen = stream.readUInt32LE(bodyOff + 4);
                        const fileOffset = Number(stream.readBigUInt64LE(bodyOff + 8));
                        const fidHex = stream.subarray(bodyOff + 16, bodyOff + 32).toString('hex');
                        if (dataOff >= 64 && dataLen > 0 && cmdOff + dataOff + dataLen <= cmdEnd) {
                            addSlice(`W:${fidHex}`, fileOffset, stream.subarray(cmdOff + dataOff, cmdOff + dataOff + dataLen));
                        }
                    }
                    // 0x0008 READ Request / Response
                    else if (!isResponse && command === 0x0008 && bodyOff + 48 <= cmdEnd) {
                        const fileOffset = Number(stream.readBigUInt64LE(bodyOff + 8));
                        const fidHex = stream.subarray(bodyOff + 16, bodyOff + 32).toString('hex');
                        pendingReadByMsgId.set(msgId, { fileKey: `R:${fidHex}`, offset: fileOffset });
                    }
                    else if (isResponse && command === 0x0008 && status === 0 && bodyOff + 16 <= cmdEnd) {
                        const dataOff = stream[bodyOff + 2];
                        const dataLen = stream.readUInt32LE(bodyOff + 4);
                        const reqInfo = pendingReadByMsgId.get(msgId) ?? { fileKey: `R:msg_${msgId}`, offset: 0 };
                        if (dataOff >= 64 && dataLen > 0 && cmdOff + dataOff + dataLen <= cmdEnd) {
                            addSlice(reqInfo.fileKey, reqInfo.offset, stream.subarray(cmdOff + dataOff, cmdOff + dataOff + dataLen));
                        }
                    }
                }
                if (!nextCmd || cmdOff + nextCmd <= cmdOff) break;
                cmdOff += nextCmd;
            }
            pos = pduEnd > idx ? pduEnd : idx + 64;
        }
    };

    // Walk requests first so msgId -> CREATE filename & READ offset maps are populated before responses
    walkDir(c2s, false);
    walkDir(s2c, true);

    const reconstructed = [];
    for (const [fileKey, chunkMap] of fileBuffers.entries()) {
        const fidHex = fileKey.slice(2);
        const dirTag = fileKey.startsWith('W:') ? 'SMB2-Write' : 'SMB2-Read';
        const entries = [...chunkMap.entries()].sort((a, b) => a[0] - b[0]);
        let maxEnd = 0;
        for (const [off, b] of entries) maxEnd = Math.max(maxEnd, off + b.length);
        if (maxEnd <= 0 || maxEnd > 32 * 1024 * 1024) continue;
        const out = Buffer.alloc(maxEnd);
        for (const [off, b] of entries) b.copy(out, off);
        reconstructed.push({
            proto: dirTag,
            filename: fileIdToName.get(fidHex) || `smb2_${fidHex.slice(0, 8)}`,
            data: out,
        });
    }

    return {
        shares: [...shares],
        openedFiles: [...new Set(openedFiles)],
        reconstructed,
    };
}

function parseNullTermStrings(buf, maxItems = 12) {
    const out = [];
    let start = 0;
    for (let i = 0; i < buf.length && out.length < maxItems; i++) {
        if (buf[i] === 0) {
            out.push(buf.subarray(start, i).toString('utf8'));
            start = i + 1;
        }
    }
    return out;
}

function carveUdpTftpTransfers(buf) {
    const { datagrams } = extractUdpDatagrams(buf);
    // Key pending RRQ/WRQ by `${clientIp}:${clientPort}->${serverIp}` so server's chosen ephemeral TID binds seamlessly
    const pendingByClientServer = new Map();
    const activeSessions = new Map(); // `${clientEp}<->${serverEp}` -> session
    const completed = [];

    const finalizeSession = (sess) => {
        if (sess.finalized || sess.blocks.size === 0) return;
        sess.finalized = true;
        const orderedNums = [...sess.blocks.keys()].sort((a, b) => a - b);
        const full = Buffer.concat(orderedNums.map(n => sess.blocks.get(n)));
        completed.push({
            direction: sess.direction,
            client: sess.clientEp,
            server: sess.serverEp || `${sess.serverIp}:69`,
            filename: sess.filename,
            mode: sess.mode,
            blksize: sess.blksize,
            blockCount: sess.blocks.size,
            data: full,
        });
    };

    for (const dg of datagrams) {
        const p = dg.payload;
        if (p.length < 4) continue;
        const opcode = p.readUInt16BE(0);
        const srcEp = `${dg.srcIp}:${dg.srcPort}`;
        const dstEp = `${dg.dstIp}:${dg.dstPort}`;

        if (opcode === 1 || opcode === 2) {
            const fields = parseNullTermStrings(p.subarray(2), 16);
            const filename = (fields[0] ?? '').trim();
            const mode = (fields[1] ?? '').trim().toLowerCase();
            if (!filename || !/^(?:octet|netascii|mail)$/.test(mode)) continue;
            let blksize = 512;
            for (let i = 2; i + 1 < fields.length; i += 2) {
                if (fields[i].toLowerCase() === 'blksize') {
                    const n = Number(fields[i + 1]);
                    if (n >= 8 && n <= 65464) blksize = n;
                }
            }
            const sess = {
                direction: opcode === 1 ? 'RRQ' : 'WRQ',
                clientEp: srcEp,
                serverIp: dg.dstIp,
                serverEp: '',
                filename,
                mode,
                blksize,
                epoch: 0,
                lastBlock16: 0,
                blocks: new Map(),
                finalized: false,
            };
            pendingByClientServer.set(`${srcEp}->${dg.dstIp}`, sess);
            continue;
        }

        const biA = `${srcEp}<->${dstEp}`;
        const biB = `${dstEp}<->${srcEp}`;
        let sess = activeSessions.get(biA) || activeSessions.get(biB);
        if (!sess) {
            // Bind server ephemeral TID on first OACK (6), ACK (4), or DATA (3) sent back to clientEp from serverIp
            const pendFromSrv = pendingByClientServer.get(`${dstEp}->${dg.srcIp}`);
            if (pendFromSrv && (opcode === 3 || opcode === 4 || opcode === 6)) {
                sess = pendFromSrv;
                sess.serverEp = srcEp;
                activeSessions.set(biA, sess);
                activeSessions.set(biB, sess);
                pendingByClientServer.delete(`${dstEp}->${dg.srcIp}`);
            }
        }
        if (!sess) continue;

        if (opcode === 6) {
            const opts = parseNullTermStrings(p.subarray(2), 12);
            for (let i = 0; i + 1 < opts.length; i += 2) {
                if (opts[i].toLowerCase() === 'blksize') {
                    const n = Number(opts[i + 1]);
                    if (n >= 8 && n <= 65464) sess.blksize = n;
                }
            }
        }
        else if (opcode === 3 && p.length >= 4) {
            const blk16 = p.readUInt16BE(2);
            if (blk16 === 0 && sess.lastBlock16 === 65535) sess.epoch++;
            sess.lastBlock16 = blk16;
            const absBlk = sess.epoch * 65536 + blk16;
            const chunk = p.subarray(4);
            if (!sess.blocks.has(absBlk)) {
                sess.blocks.set(absBlk, chunk);
            }
            if (chunk.length < sess.blksize) {
                finalizeSession(sess);
            }
        }
    }

    for (const sess of new Set(activeSessions.values())) {
        finalizeSession(sess);
    }
    return completed;
}

export function analyzePcapForensicsBuffer(buf, { outDir = '', maxFiles = 32, extraCribs = [] } = {}) {
    const { packetCount, streamCount, flows } = reassembleBidirectionalTcpFlows(buf);
    const credentials = [];
    const carvedFiles = [];
    const tlsSessions = [];
    const emails = [];
    const ftpTransfers = [];
    const tftpTransfers = [];
    const authSessions = [];
    const smbActivity = [];
    const flags = new Set();
    const usedNames = new Set();

    if (outDir) {
        fs.mkdirSync(outDir, { recursive: true });
    }

    const scanFlagsInBuf = (b) => {
        if (!b || !b.length) return [];
        const found = new Set();
        const scanSlice = b.length > 262_144 ? b.subarray(0, 262_144) : b;
        for (const f of extractFlags(scanSlice.toString('utf8'), extraCribs)) found.add(f);
        for (const f of extractFlags(scanSlice.toString('latin1'), extraCribs)) found.add(f);
        for (const f of found) flags.add(f);
        return [...found];
    };

    const recordCarvedFile = (proto, rawName, declaredMime, dataBuf) => {
        if (!dataBuf || dataBuf.length === 0 || carvedFiles.length >= maxFiles) return null;
        const sniff = sniffMagicMime(dataBuf);
        let safeBase = path.basename(String(rawName || '')).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').trim();
        if (!safeBase || safeBase === '.' || safeBase === '..') {
            safeBase = `${proto.toLowerCase()}_${carvedFiles.length + 1}${sniff.ext}`;
        }
        else if (!path.extname(safeBase) && sniff.ext !== '.bin') {
            safeBase += sniff.ext;
        }
        let uniqueName = safeBase;
        let idx = 1;
        while (usedNames.has(uniqueName.toLowerCase())) {
            const ext = path.extname(safeBase);
            const stem = ext ? safeBase.slice(0, -ext.length) : safeBase;
            uniqueName = `${stem}_${idx++}${ext}`;
        }
        usedNames.add(uniqueName.toLowerCase());

        let savedPath;
        if (outDir) {
            savedPath = path.join(outDir, uniqueName);
            fs.writeFileSync(savedPath, dataBuf);
        }
        const fileFlags = scanFlagsInBuf(dataBuf);
        const asTxt = dataBuf.subarray(0, Math.min(240, dataBuf.length)).toString('utf8');
        const preview = /^[\x09\x0a\x0d\x20-\x7e\u4e00-\u9fff]+$/.test(asTxt) ? asTxt.trim().slice(0, 180) : '';
        const entry = {
            proto,
            filename: uniqueName,
            mime: declaredMime || sniff.mime,
            size: dataBuf.length,
            sha256: sha256Hex(dataBuf),
            ...(savedPath ? { savedPath } : {}),
            ...(preview ? { preview } : {}),
            ...(fileFlags.length ? { flags: fileFlags } : {}),
        };
        carvedFiles.push(entry);
        return entry;
    };

    // Pending FTP passive/active data endpoints mapped from FTP control streams!
    const ftpDataMap = new Map(); // "ip:port" or ":port" -> { filename, cmd, controlServer }
    const handledFlowIndices = new Set();

    // Pass 1: TLS, FTP Control, SMTP, POP3/IMAP/Redis, HTTP
    flows.forEach((flow, flowIdx) => {
        const c2s = flow.c2sBuf;
        const s2c = flow.s2cBuf;
        scanFlagsInBuf(c2s);
        scanFlagsInBuf(s2c);

        // 1) TLS ClientHello SNI & ALPN
        const tls = parseTlsClientHello(c2s);
        if (tls) {
            handledFlowIndices.add(flowIdx);
            if (tls.sni) {
                for (const f of extractFlags(tls.sni, extraCribs)) flags.add(f);
            }
            tlsSessions.push({
                client: flow.client,
                server: flow.server,
                version: tls.version,
                sni: tls.sni || '(no SNI)',
                alpn: tls.alpn,
            });
            return;
        }

        const c2sHead = c2s.subarray(0, Math.min(c2s.length, 65536)).toString('latin1');
        const s2cHead = s2c.subarray(0, Math.min(s2c.length, 65536)).toString('latin1');
        const serverPort = Number(flow.server.split(':').pop() || 0);

        // 1.5) NTLMSSP Authentication Audit & SMB2 (\xFESMB) Share / File Carver
        const protoHint = serverPort === 445 || serverPort === 139 ? 'SMB-NTLMSSP'
            : (serverPort === 80 || serverPort === 8080 || /^HTTP\/1\./.test(s2cHead)) ? 'HTTP-NTLMSSP'
                : 'TCP-NTLMSSP';
        for (const ns of scanStreamForNtlmssp(c2s, s2c, protoHint, flow.client, flow.server)) {
            authSessions.push(ns);
            for (const f of extractFlags(`${ns.domain} ${ns.username} ${ns.workstation}`, extraCribs)) flags.add(f);
        }
        const smb2 = parseSmb2Flow(c2s, s2c);
        if (smb2) {
            handledFlowIndices.add(flowIdx);
            if (smb2.shares.length || smb2.openedFiles.length) {
                smbActivity.push({
                    client: flow.client,
                    server: flow.server,
                    shares: smb2.shares,
                    openedFiles: smb2.openedFiles,
                });
                for (const s of [...smb2.shares, ...smb2.openedFiles]) {
                    for (const f of extractFlags(s, extraCribs)) flags.add(f);
                }
            }
            for (const rf of smb2.reconstructed) {
                recordCarvedFile(rf.proto, rf.filename, '', rf.data);
            }
            return;
        }

        // 2) FTP Control Session
        if (serverPort === 21 || /^220[- ].*(?:FTP|vsFTPd|FileZilla|Pure-FTPd|ProFTPD)/im.test(s2cHead) || /^(?:USER|SYST|PASV|EPSV)\b/im.test(c2sHead) && /^(?:230|331|227|229)\s/m.test(s2cHead)) {
            handledFlowIndices.add(flowIdx);
            const user = c2sHead.match(/^USER\s+([^\r\n]+)/im)?.[1]?.trim() || '';
            const pass = c2sHead.match(/^PASS\s+([^\r\n]+)/im)?.[1]?.trim() || '';
            if (user || pass) {
                credentials.push({ proto: 'FTP', client: flow.client, server: flow.server, detail: `USER=${user} PASS=${pass}` });
            }
            // Collect PASV / EPSV ports from s2c and PORT from c2s
            const dataEndpoints = [];
            for (const m of s2cHead.matchAll(/227\s+[^\r\n]*?\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/g)) {
                const ip = `${m[1]}.${m[2]}.${m[3]}.${m[4]}`;
                const port = Number(m[5]) * 256 + Number(m[6]);
                dataEndpoints.push({ ip, port, mode: 'PASV' });
            }
            for (const m of s2cHead.matchAll(/229\s+[^\r\n]*?\(\|\|\|(\d+)\|\)/g)) {
                const srvIp = flow.server.replace(/:\d+$/, '');
                dataEndpoints.push({ ip: srvIp, port: Number(m[1]), mode: 'EPSV' });
            }
            for (const m of c2sHead.matchAll(/^PORT\s+(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/gim)) {
                const ip = `${m[1]}.${m[2]}.${m[3]}.${m[4]}`;
                const port = Number(m[5]) * 256 + Number(m[6]);
                dataEndpoints.push({ ip, port, mode: 'PORT' });
            }
            const xferCmds = [...c2sHead.matchAll(/^(RETR|STOR|LIST)\s*([^\r\n]*)/gim)].map(m => ({ cmd: m[1].toUpperCase(), filename: m[2].trim() || 'ftp_listing.txt' }));
            xferCmds.forEach((xc, idx) => {
                const ep = dataEndpoints[idx] ?? dataEndpoints.at(-1);
                const item = { controlServer: flow.server, command: xc.cmd, filename: xc.filename, mode: ep?.mode || 'FTP-DATA', ...(ep ? { dataPort: ep.port } : {}) };
                ftpTransfers.push(item);
                if (ep) {
                    ftpDataMap.set(`${ep.ip}:${ep.port}`, item);
                    ftpDataMap.set(`:${ep.port}`, item);
                }
            });
            return;
        }

        // 3) SMTP / IMF Email Session
        if ([25, 587, 2525].includes(serverPort) || /^(?:EHLO|HELO|MAIL FROM:)/im.test(c2sHead)) {
            handledFlowIndices.add(flowIdx);
            for (const m of c2sHead.matchAll(/^AUTH\s+PLAIN\s+([A-Za-z0-9+/=]+)/gim)) {
                try {
                    const dec = Buffer.from(m[1], 'base64').toString('utf8').split('\0').filter(Boolean).join(':');
                    credentials.push({ proto: 'SMTP-PLAIN', client: flow.client, server: flow.server, detail: dec });
                    for (const f of extractFlags(dec, extraCribs)) flags.add(f);
                }
                catch { }
            }
            // AUTH LOGIN: lines of Base64 right after AUTH LOGIN
            const authLoginIdx = c2sHead.search(/^AUTH\s+LOGIN\b/im);
            if (authLoginIdx >= 0) {
                const linesAfter = c2sHead.slice(authLoginIdx).split(/\r?\n/).slice(1, 4).filter(l => /^[A-Za-z0-9+/=]{4,}$/.test(l.trim()));
                if (linesAfter.length >= 2) {
                    try {
                        const u = Buffer.from(linesAfter[0].trim(), 'base64').toString('utf8');
                        const p = Buffer.from(linesAfter[1].trim(), 'base64').toString('utf8');
                        credentials.push({ proto: 'SMTP-LOGIN', client: flow.client, server: flow.server, detail: `${u}:${p}` });
                    }
                    catch { }
                }
            }

            // Parse DATA email message
            const fullC2s = c2s.toString('latin1');
            const dataMatch = /(?:^|\r\n)DATA\r\n/i.exec(fullC2s);
            if (dataMatch) {
                const msgStart = dataMatch.index + dataMatch[0].length;
                const dotEnd = fullC2s.indexOf('\r\n.\r\n', msgStart);
                const rawMail = fullC2s.slice(msgStart, dotEnd >= 0 ? dotEnd : fullC2s.length).replace(/\r\n\.\./g, '\r\n.');
                const hdrSplit = rawMail.indexOf('\r\n\r\n');
                if (hdrSplit > 0) {
                    const unfoldedHdr = rawMail.slice(0, hdrSplit).replace(/\r\n[ \t]+/g, ' ');
                    const bodyRaw = rawMail.slice(hdrSplit + 4);
                    const getHdr = name => unfoldedHdr.match(new RegExp(`^${name}:\\s*(.+)$`, 'im'))?.[1]?.trim() || '';
                    const from = decodeRfc2047(getHdr('From'));
                    const to = decodeRfc2047(getHdr('To'));
                    const subject = decodeRfc2047(getHdr('Subject'));
                    const ctype = getHdr('Content-Type');
                    for (const f of extractFlags(`${from} ${to} ${subject}`, extraCribs)) flags.add(f);

                    let attCount = 0;
                    let textPreview = '';
                    const bMatch = ctype.match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
                    const boundary = bMatch ? (bMatch[1] || bMatch[2]) : '';
                    if (boundary) {
                        const parts = bodyRaw.split(`--${boundary}`);
                        for (const part of parts.slice(1)) {
                            if (part.startsWith('--')) break;
                            const pSplit = part.indexOf('\r\n\r\n');
                            if (pSplit < 0) continue;
                            const pHdr = part.slice(0, pSplit).replace(/\r\n[ \t]+/g, ' ');
                            const pBody = part.slice(pSplit + 4).replace(/\r\n$/, '');
                            const pType = pHdr.match(/^Content-Type:\s*([^\r\n;]+)/im)?.[1]?.trim() || 'text/plain';
                            const pEnc = (pHdr.match(/^Content-Transfer-Encoding:\s*([^\r\n]+)/im)?.[1] || '').trim().toLowerCase();
                            const fnRaw = pHdr.match(/filename\*?=(?:"([^"]+)"|([^\r\n;]+))/i);
                            const filename = fnRaw ? decodeRfc2047((fnRaw[1] || fnRaw[2]).trim()) : '';

                            let decodedBuf;
                            if (pEnc === 'base64') {
                                try { decodedBuf = Buffer.from(pBody.replace(/\s+/g, ''), 'base64'); } catch { decodedBuf = Buffer.from(pBody, 'latin1'); }
                            }
                            else if (pEnc === 'quoted-printable') {
                                decodedBuf = decodeQuotedPrintableBuf(pBody);
                            }
                            else {
                                decodedBuf = Buffer.from(pBody, 'latin1');
                            }

                            if (filename || !/^text\//i.test(pType)) {
                                attCount++;
                                recordCarvedFile('SMTP', filename || `mail_part_${attCount}`, pType, decodedBuf);
                            }
                            else {
                                const pt = decodedBuf.toString('utf8');
                                scanFlagsInBuf(decodedBuf);
                                if (!textPreview) textPreview = pt.replace(/\s+/g, ' ').trim().slice(0, 220);
                            }
                        }
                    }
                    else {
                        const topEnc = (getHdr('Content-Transfer-Encoding') || '').toLowerCase();
                        const decBuf = topEnc === 'base64'
                            ? Buffer.from(bodyRaw.replace(/\s+/g, ''), 'base64')
                            : topEnc === 'quoted-printable'
                                ? decodeQuotedPrintableBuf(bodyRaw)
                                : Buffer.from(bodyRaw, 'latin1');
                        scanFlagsInBuf(decBuf);
                        textPreview = decBuf.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 220);
                    }
                    emails.push({ client: flow.client, server: flow.server, from, to, subject, preview: textPreview, attachmentCount: attCount });
                }
            }
            return;
        }

        // 4) POP3 / IMAP / Redis Cleartext Auth
        if (serverPort === 110 || /^\+OK\b/m.test(s2cHead)) {
            const u = c2sHead.match(/^USER\s+([^\r\n]+)/im)?.[1]?.trim();
            const p = c2sHead.match(/^PASS\s+([^\r\n]+)/im)?.[1]?.trim();
            if (u || p) credentials.push({ proto: 'POP3', client: flow.client, server: flow.server, detail: `USER=${u || ''} PASS=${p || ''}` });
        }
        else if (serverPort === 143 || /^\*\s+OK\b.*IMAP/im.test(s2cHead)) {
            const lg = c2sHead.match(/^\S+\s+LOGIN\s+([^\r\n]+)/im)?.[1]?.trim();
            if (lg) credentials.push({ proto: 'IMAP', client: flow.client, server: flow.server, detail: `LOGIN ${lg}` });
        }
        else if (serverPort === 6379 || /^\$[0-9]+\r\n|^\+OK\r\n/.test(s2cHead)) {
            const redisAuth = c2sHead.match(/AUTH\r\n\$\d+\r\n([^\r\n]+)/i)?.[1] || c2sHead.match(/^AUTH\s+([^\r\n]+)/im)?.[1];
            if (redisAuth) credentials.push({ proto: 'Redis', client: flow.client, server: flow.server, detail: `AUTH ${redisAuth.trim()}` });
        }

        // 5) HTTP/1.x Requests (Auth, Form Credentials, Multipart Uploads) & Responses (Files)
        if (/^(?:GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH)\s+\S+\s+HTTP\/1\./.test(c2sHead) || /^HTTP\/1\.[01]\s+\d{3}/.test(s2cHead)) {
            handledFlowIndices.add(flowIdx);
            // Parse HTTP Request(s)
            let rPos = 0;
            while (rPos < c2s.length) {
                const hEnd = c2s.indexOf('\r\n\r\n', rPos);
                if (hEnd < 0) break;
                const hdrTxt = c2s.subarray(rPos, hEnd).toString('latin1');
                const firstLine = hdrTxt.split('\r\n')[0] || '';
                const reqM = /^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+(\S+)\s+HTTP\/1\./.exec(firstLine);
                if (!reqM) break;
                const uri = reqM[2];
                const cLen = Number(hdrTxt.match(/^Content-Length:\s*(\d+)/im)?.[1] || 0);
                const cType = hdrTxt.match(/^Content-Type:\s*([^\r\n]+)/im)?.[1]?.trim() || '';
                const authHdr = hdrTxt.match(/^Authorization:\s*([^\r\n]+)/im)?.[1]?.trim() || '';
                if (authHdr) {
                    let decAuth = authHdr;
                    const basicM = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(authHdr);
                    const ntlmM = /^(?:NTLM|Negotiate)\s+([A-Za-z0-9+/=]+)$/i.exec(authHdr);
                    if (basicM) {
                        try { decAuth = `Basic ${Buffer.from(basicM[1], 'base64').toString('utf8')}`; } catch { }
                    }
                    else if (ntlmM) {
                        try {
                            const rawNtlm = Buffer.from(ntlmM[1], 'base64');
                            const parsedNtlm = parseSingleNtlmssp(rawNtlm);
                            if (parsedNtlm?.msgType === 3 && (parsedNtlm.username || parsedNtlm.domain || parsedNtlm.workstation)) {
                                authSessions.push({
                                    proto: 'HTTP-NTLMSSP',
                                    client: flow.client,
                                    server: flow.server,
                                    uri,
                                    domain: parsedNtlm.domain,
                                    username: parsedNtlm.username,
                                    workstation: parsedNtlm.workstation,
                                    authLevel: parsedNtlm.authLevel,
                                    signingNegotiated: parsedNtlm.signingNegotiated,
                                });
                                decAuth = `NTLM ${parsedNtlm.domain ? `${parsedNtlm.domain}\\` : ''}${parsedNtlm.username} (${parsedNtlm.workstation || 'workstation?'}, ${parsedNtlm.authLevel})`;
                            }
                        }
                        catch { }
                    }
                    if (!ntlmM || decAuth.startsWith('NTLM ')) {
                        credentials.push({ proto: 'HTTP-Auth', client: flow.client, server: flow.server, detail: `${uri} -> ${decAuth}` });
                    }
                    for (const f of extractFlags(decAuth, extraCribs)) flags.add(f);
                }

                const bodyStart = hEnd + 4;
                const bodyEnd = Math.min(c2s.length, bodyStart + cLen);
                const reqBody = c2s.subarray(bodyStart, bodyEnd);
                rPos = bodyEnd > bodyStart ? bodyEnd : bodyStart;

                if (reqBody.length > 0) {
                    if (/application\/x-www-form-urlencoded/i.test(cType)) {
                        const formTxt = reqBody.toString('utf8');
                        if (/(?:user|uname|login|email|pass|pwd|token|secret|key)=/i.test(formTxt)) {
                            credentials.push({ proto: 'HTTP-Form', client: flow.client, server: flow.server, detail: `${uri} -> ${ decodeURIComponent(formTxt.replace(/\+/g, ' ')).slice(0, 260) }` });
                        }
                    }
                    else if (/multipart\/form-data/i.test(cType)) {
                        const bm = cType.match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
                        const boundary = bm ? (bm[1] || bm[2]) : '';
                        if (boundary) {
                            const delim = Buffer.from(`--${boundary}`, 'latin1');
                            let mpPos = reqBody.indexOf(delim);
                            while (mpPos >= 0) {
                                const partStart = mpPos + delim.length + 2;
                                const nextMp = reqBody.indexOf(delim, partStart);
                                if (nextMp < 0) break;
                                const partSlice = reqBody.subarray(partStart, Math.max(partStart, nextMp - 2));
                                const phEnd = partSlice.indexOf('\r\n\r\n');
                                if (phEnd > 0) {
                                    const phTxt = partSlice.subarray(0, phEnd).toString('utf8');
                                    const fnM = phTxt.match(/filename="([^"]+)"/i);
                                    const pmType = phTxt.match(/^Content-Type:\s*([^\r\n]+)/im)?.[1]?.trim() || '';
                                    const pData = partSlice.subarray(phEnd + 4);
                                    if (fnM && pData.length > 0) {
                                        recordCarvedFile('HTTP-Upload', fnM[1], pmType, pData);
                                    }
                                }
                                mpPos = nextMp;
                            }
                        }
                    }
                }
                if (cLen === 0 && c2s.indexOf('HTTP/1.', rPos) < 0) break;
            }

            // Parse HTTP Response(s)
            let sPos = 0;
            let respIdx = 0;
            while (sPos < s2c.length && respIdx++ < 32) {
                const hEnd = s2c.indexOf('\r\n\r\n', sPos);
                if (hEnd < 0) break;
                const hdrTxt = s2c.subarray(sPos, hEnd).toString('latin1');
                if (!hdrTxt.startsWith('HTTP/1.')) break;
                const cType = hdrTxt.match(/^Content-Type:\s*([^\r\n;]+)/im)?.[1]?.trim() || '';
                const cDisp = hdrTxt.match(/^Content-Disposition:[^\r\n]*filename\*?=(?:"([^"]+)"|([^\r\n;]+))/im);
                const dispName = cDisp ? (cDisp[1] || cDisp[2]).trim() : '';
                const isChunked = /^Transfer-Encoding:\s*chunked/im.test(hdrTxt);
                const cEnc = (hdrTxt.match(/^Content-Encoding:\s*([^\r\n]+)/im)?.[1] || '').trim().toLowerCase();
                const cLenM = hdrTxt.match(/^Content-Length:\s*(\d+)/im);
                const bodyStart = hEnd + 4;
                let respBody;
                if (isChunked) {
                    const rest = s2c.subarray(bodyStart);
                    respBody = dechunkHttpBody(rest) ?? rest;
                    sPos = s2c.length;
                }
                else if (cLenM) {
                    const cLen = Number(cLenM[1]);
                    respBody = s2c.subarray(bodyStart, Math.min(s2c.length, bodyStart + cLen));
                    sPos = bodyStart + cLen;
                }
                else {
                    respBody = s2c.subarray(bodyStart);
                    sPos = s2c.length;
                }

                if (respBody && respBody.length > 0) {
                    if (cEnc === 'gzip') {
                        try { respBody = zlib.gunzipSync(respBody, { maxOutputLength: 16 * 1024 * 1024 }); } catch { }
                    }
                    else if (cEnc === 'deflate') {
                        try { respBody = zlib.inflateSync(respBody, { maxOutputLength: 16 * 1024 * 1024 }); } catch {
                            try { respBody = zlib.inflateRawSync(respBody, { maxOutputLength: 16 * 1024 * 1024 }); } catch { }
                        }
                    }
                    scanFlagsInBuf(respBody);
                    const magic = sniffMagicMime(respBody);
                    if (dispName || magic.ext !== '.bin' || /octet-stream|zip|pdf|rar|7z|image\/|audio\//i.test(cType)) {
                        recordCarvedFile('HTTP-Download', dispName || `http_resp_${flow.firstFrame}${magic.ext}`, cType || magic.mime, respBody);
                    }
                }
            }
        }
    });

    // Pass 2: Correlate FTP-DATA streams to FTP control RETR/STOR filenames!
    flows.forEach((flow, flowIdx) => {
        if (handledFlowIndices.has(flowIdx)) return;
        const payload = flow.s2cBuf.length >= flow.c2sBuf.length ? flow.s2cBuf : flow.c2sBuf;
        if (!payload.length) return;
        const srvPort = Number(flow.server.split(':').pop() || 0);
        const cliPort = Number(flow.client.split(':').pop() || 0);
        const matched = ftpDataMap.get(flow.server)
            || ftpDataMap.get(flow.client)
            || ftpDataMap.get(`:${srvPort}`)
            || ftpDataMap.get(`:${cliPort}`)
            || (srvPort === 20 || cliPort === 20 ? ftpTransfers.find(t => !t.matchedBytes) : null);

        if (matched) {
            matched.matchedBytes = payload.length;
            recordCarvedFile('FTP-DATA', matched.filename, '', payload);
        }
        else {
            const magic = sniffMagicMime(payload);
            if (magic.ext !== '.bin') {
                recordCarvedFile('TCP-Raw', `tcp_stream_${flow.firstFrame}${magic.ext}`, magic.mime, payload);
            }
        }
    });

    // Pass 3: Reassemble UDP TFTP (RFC 1350 RRQ/WRQ + RFC 2348 blksize) file transfers!
    for (const tf of carveUdpTftpTransfers(buf)) {
        tftpTransfers.push({
            direction: tf.direction,
            client: tf.client,
            server: tf.server,
            filename: tf.filename,
            mode: tf.mode,
            blksize: tf.blksize,
            blockCount: tf.blockCount,
            bytes: tf.data.length,
        });
        for (const f of extractFlags(tf.filename, extraCribs)) flags.add(f);
        recordCarvedFile('TFTP', tf.filename, '', tf.data);
    }

    return {
        packetCount,
        streamCount,
        credentials,
        authSessions,
        smbActivity,
        carvedFiles,
        tlsSessions,
        emails,
        ftpTransfers,
        tftpTransfers,
        flags: [...flags],
    };
}
