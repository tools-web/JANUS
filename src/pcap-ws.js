// Pcap WebSocket / Socket.IO / Jupyter / CDP Unmasker (Solo Desktop 2.0.0)
// 纯 Node.js 零 tshark 依赖：重组双向 TCP 流，识别 HTTP 101 WebSocket 握手与 RFC 6455 掩码帧（含分片重组与 RFC 7692 permessage-deflate 解压），
// 自动还原客户端 4 字节 XOR 掩码隐藏的明文指令、Socket.IO / Engine.IO 事件、Jupyter Kernel 代码执行与 JSON-RPC / CDP 消息。
import zlib from 'node:zlib';
import { extractFlags } from './cyber-decode.js';
import { reassembleBidirectionalTcpFlows } from './pcap-webshell.js';

function parseUpgradeHeaders(buf) {
    const hdrEnd = buf.indexOf('\r\n\r\n');
    if (hdrEnd < 0 || hdrEnd > 32768) return null;
    const raw = buf.subarray(0, hdrEnd).toString('latin1');
    const lines = raw.split('\r\n');
    const first = lines[0] || '';
    const headers = {};
    for (let i = 1; i < lines.length; i++) {
        const sep = lines[i].indexOf(':');
        if (sep > 0) {
            headers[lines[i].slice(0, sep).trim().toLowerCase()] = lines[i].slice(sep + 1).trim();
        }
    }
    return { firstLine: first, headers, bodyOffset: hdrEnd + 4 };
}

function parseRfc6455Frames(streamBuf, direction, deflateEnabled = false, maxMessages = 200) {
    const messages = [];
    let pos = 0;
    let fragParts = [];
    let fragOpcode = 0;
    let fragCompressed = false;

    while (pos + 2 <= streamBuf.length && messages.length < maxMessages) {
        const b0 = streamBuf[pos];
        const b1 = streamBuf[pos + 1];
        const fin = (b0 & 0x80) !== 0;
        const rsv1 = (b0 & 0x40) !== 0;
        const rsv23 = b0 & 0x30;
        const opcode = b0 & 0x0f;
        if (rsv23 !== 0 || ![0, 1, 2, 8, 9, 10].includes(opcode)) break;

        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let hdrLen = 2;
        if (payloadLen === 126) {
            if (pos + 4 > streamBuf.length) break;
            payloadLen = streamBuf.readUInt16BE(pos + 2);
            hdrLen = 4;
        }
        else if (payloadLen === 127) {
            if (pos + 10 > streamBuf.length) break;
            const bigLen = streamBuf.readBigUInt64BE(pos + 2);
            if (bigLen > 16_777_216n) break;
            payloadLen = Number(bigLen);
            hdrLen = 10;
        }

        let maskKey = null;
        if (masked) {
            if (pos + hdrLen + 4 > streamBuf.length) break;
            maskKey = streamBuf.subarray(pos + hdrLen, pos + hdrLen + 4);
            hdrLen += 4;
        }
        if (pos + hdrLen + payloadLen > streamBuf.length) break;

        const rawPayload = streamBuf.subarray(pos + hdrLen, pos + hdrLen + payloadLen);
        pos += hdrLen + payloadLen;

        let unmasked = rawPayload;
        if (maskKey) {
            unmasked = Buffer.allocUnsafe(payloadLen);
            for (let i = 0; i < payloadLen; i++) {
                unmasked[i] = rawPayload[i] ^ maskKey[i & 3];
            }
        }

        // Control frames (Close=8, Ping=9, Pong=10) can appear mid-fragmentation
        if (opcode >= 8) {
            if (opcode === 8 && unmasked.length >= 2) {
                const closeCode = unmasked.readUInt16BE(0);
                const reason = unmasked.subarray(2).toString('utf8');
                if (reason) {
                    messages.push({ direction, opcode: 'close', masked, length: unmasked.length, protocol: 'WebSocket-Close', text: `Close(${closeCode}): ${reason}` });
                }
            }
            else if ((opcode === 9 || opcode === 10) && unmasked.length > 0) {
                const txt = unmasked.toString('utf8');
                if (/^[\x20-\x7e]+$/.test(txt)) {
                    messages.push({ direction, opcode: opcode === 9 ? 'ping' : 'pong', masked, length: unmasked.length, protocol: 'WebSocket-PingPong', text: txt });
                }
            }
            continue;
        }

        if (opcode === 1 || opcode === 2) {
            fragParts = [unmasked];
            fragOpcode = opcode;
            fragCompressed = rsv1 || (deflateEnabled && rsv1);
        }
        else if (opcode === 0 && fragParts.length) {
            fragParts.push(unmasked);
        }
        else {
            continue;
        }

        if (!fin) continue;

        let fullPayload = fragParts.length === 1 ? fragParts[0] : Buffer.concat(fragParts);
        const msgOpcode = fragOpcode;
        const wasCompressed = fragCompressed;
        fragParts = [];

        if (wasCompressed && fullPayload.length > 0) {
            try {
                // RFC 7692 permessage-deflate strips trailing 0x00 0x00 0xff 0xff sync flush marker
                const withTrailer = Buffer.concat([fullPayload, Buffer.from([0x00, 0x00, 0xff, 0xff])]);
                fullPayload = zlib.inflateRawSync(withTrailer, { maxOutputLength: 8 * 1024 * 1024 });
            }
            catch {
                try { fullPayload = zlib.inflateSync(fullPayload, { maxOutputLength: 8 * 1024 * 1024 }); } catch { }
            }
        }

        const classified = classifyWsPayload(fullPayload, msgOpcode);
        messages.push({
            direction,
            opcode: msgOpcode === 1 ? 'text' : 'binary',
            masked,
            compressed: wasCompressed,
            length: fullPayload.length,
            ...classified,
        });
    }
    return messages;
}

function classifyWsPayload(buf, opcode) {
    if (!buf.length) return { protocol: 'WebSocket', text: '' };
    let printable = 0;
    const checkN = Math.min(buf.length, 512);
    for (let i = 0; i < checkN; i++) {
        const b = buf[i];
        if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d || b >= 0x80) printable++;
    }
    if (opcode === 2 && printable / checkN < 0.75) {
        return { protocol: 'WebSocket-Binary', text: `hex:${buf.subarray(0, 128).toString('hex')}${buf.length > 128 ? '…' : ''}`, rawLatin1: buf.toString('latin1') };
    }
    const text = buf.toString('utf8');
    // 1. Socket.IO / Engine.IO framing (`0{...}`, `40`, `42["event", ...]`, `43[...]`)
    const sioMatch = /^(\d{1,2})(\[[\s\S]*\]|\{[\s\S]*\})$/.exec(text.trim());
    if (sioMatch) {
        const pktCode = sioMatch[1];
        const proto = pktCode.startsWith('4') ? `Socket.IO(${pktCode})` : `Engine.IO(${pktCode})`;
        return { protocol: proto, text: sioMatch[2] };
    }
    // 2. Jupyter Kernel / JSON-RPC / Chrome DevTools Protocol / GraphQL JSON
    if (text.trim().startsWith('{')) {
        try {
            const j = JSON.parse(text);
            if (j?.header?.msg_type && j?.content) {
                const mt = j.header.msg_type;
                const detail = j.content.code ?? j.content.text ?? j.content.data?.['text/plain'] ?? JSON.stringify(j.content);
                return { protocol: `Jupyter(${mt})`, text: String(detail) };
            }
            if (j?.method && (j?.id !== undefined || j?.params !== undefined)) {
                return { protocol: `JSON-RPC/CDP(${j.method})`, text };
            }
        }
        catch { }
    }
    return { protocol: 'WebSocket', text };
}

export function analyzeWebSocketPcapBuffer(buf, { extraCribs = [], maxMessages = 200 } = {}) {
    const { packetCount, streamCount, flows } = reassembleBidirectionalTcpFlows(buf);
    const sessions = [];
    const flagSet = new Set();

    for (const flow of flows) {
        const reqUp = parseUpgradeHeaders(flow.c2sBuf);
        const respUp = parseUpgradeHeaders(flow.s2cBuf);
        const isUpgrade = Boolean(
            reqUp && /websocket/i.test(reqUp.headers.upgrade || '')
            && respUp && /^HTTP\/1\.[01]\s+101\b/.test(respUp.firstLine),
        );
        if (!isUpgrade) continue;

        const uriMatch = /^[A-Z]+\s+(\S+)/.exec(reqUp.firstLine);
        const uri = uriMatch ? uriMatch[1] : '/';
        const host = reqUp.headers.host || flow.server;
        const ext = `${reqUp.headers['sec-websocket-extensions'] || ''} ${respUp.headers['sec-websocket-extensions'] || ''}`;
        const deflate = /permessage-deflate/i.test(ext);

        for (const f of extractFlags(JSON.stringify(reqUp.headers) + '\n' + uri, extraCribs))
            flagSet.add(f);

        const c2sMsgs = parseRfc6455Frames(flow.c2sBuf.subarray(reqUp.bodyOffset), 'C->S', deflate, maxMessages);
        const s2cMsgs = parseRfc6455Frames(flow.s2cBuf.subarray(respUp.bodyOffset), 'S->C', deflate, maxMessages);
        const allMsgs = [...c2sMsgs, ...s2cMsgs];

        for (const m of allMsgs) {
            for (const f of extractFlags(m.text || '', extraCribs)) flagSet.add(f);
            if (m.rawLatin1) {
                for (const f of extractFlags(m.rawLatin1, extraCribs)) flagSet.add(f);
            }
        }

        sessions.push({
            firstFrame: flow.firstFrame,
            client: flow.client,
            server: flow.server,
            host,
            uri,
            permessageDeflate: deflate,
            cookie: reqUp.headers.cookie || undefined,
            authorization: reqUp.headers.authorization || undefined,
            c2sCount: c2sMsgs.length,
            s2cCount: s2cMsgs.length,
            protocols: [...new Set(allMsgs.map(m => m.protocol))],
            messages: allMsgs.slice(0, maxMessages),
        });
    }

    const totalMessages = sessions.reduce((acc, s) => acc + s.c2sCount + s.s2cCount, 0);
    return {
        packetCount,
        streamCount,
        wsSessionCount: sessions.length,
        totalMessages,
        flags: [...flagSet],
        sessions,
    };
}
