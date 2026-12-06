// Pcap 工具：本机流量分析，底层用 Wireshark 的 tshark（和用户的 LovelySpark 同一个引擎）。
// 目标是把本地 pcap/pcapng 的分析搬进 Solo，不必再开 LovelySpark：概览、过滤、追踪流、
// HTTP/DNS、凭据、导出传输文件、全文检索，外加一个受控的 tshark 原样入口。
// 只读检材：始终 tshark -r <文件>，从不抓包(-i)、不写包(-w)、不跑脚本(-X)；导出只写进应用自己的分析目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { PATHS, loadConfig } from '../config.js';
import { decodeOutput, cleanOutput, isWin } from '../shell.js';
import { resolveWorkspaceFile } from './fsutil.js';
import { extractUsbPayloadsFromBuffer, decodeUsbKeyboard, decodeUsbMouse, renderMouseTracePng } from '../usb-hid.js';
import { analyzeWebshellPcapBuffer } from '../pcap-webshell.js';
import { analyzeCovertPcapBuffer } from '../pcap-covert.js';
import { analyzeWebSocketPcapBuffer } from '../pcap-ws.js';
import { analyzePcapForensicsBuffer } from '../pcap-forensics.js';

const EXE = isWin ? '.exe' : '';
// 候选 tshark 位置，按优先级：Solo 配置 → LovelySpark 的 tools.json → 常见安装目录 → PATH
function candidateDirs() {
    const dirs = [];
    const add = p => { if (p && !dirs.includes(p)) dirs.push(p); };
    try {
        const cfg = loadConfig().traffic || {};
        if (cfg.tsharkPath) add(path.dirname(String(cfg.tsharkPath)));
        if (cfg.wiresharkDir) add(String(cfg.wiresharkDir));
    }
    catch { }
    try {
        const ls = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'lovelyspark', 'tools.json');
        const j = JSON.parse(fs.readFileSync(ls, 'utf8'));
        if (j.tshark_path) add(path.dirname(String(j.tshark_path)));
    }
    catch { }
    if (isWin) {
        const envDirs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432].filter(Boolean);
        for (const base of envDirs) add(path.join(base, 'Wireshark'));
        for (const d of ['C:', 'D:', 'E:'])
            for (const sub of ['\\Program Files\\Wireshark', '\\Program Files (x86)\\Wireshark', '\\Wireshark'])
                add(d + sub);
    }
    else {
        for (const base of ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/Applications/Wireshark.app/Contents/MacOS'])
            add(base);
    }
    return dirs;
}
let TOOLS = null;
function resolveTools() {
    if (TOOLS) return TOOLS;
    for (const dir of candidateDirs()) {
        const tshark = path.join(dir, `tshark${EXE}`);
        if (fs.existsSync(tshark)) {
            const near = n => (fs.existsSync(path.join(dir, `${n}${EXE}`)) ? path.join(dir, `${n}${EXE}`) : n);
            TOOLS = { dir, tshark, capinfos: near('capinfos'), editcap: near('editcap'), onPath: false };
            return TOOLS;
        }
    }
    // 退回 PATH 里的名字（Linux/macOS，或装进 PATH 的 Windows）
    TOOLS = { dir: '', tshark: `tshark${EXE}`, capinfos: `capinfos${EXE}`, editcap: `editcap${EXE}`, onPath: true };
    return TOOLS;
}
export function setToolsForTest(t) { TOOLS = t; } // 测试用：注入假 tshark

const sha256File = p => new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const EXPORT_PROTOS = ['http', 'smb', 'tftp', 'ftp-data', 'imf', 'dicom', 'x509af'];
const FOLLOW_PROTOS = ['tcp', 'udp', 'http', 'tls', 'dccp', 'http2', 'quic', 'sip'];
const CONV_PROTOS = ['eth', 'ip', 'ipv6', 'tcp', 'udp'];
const ACTIONS = ['overview', 'filter', 'packet', 'follow', 'conversations', 'endpoints', 'http', 'body', 'dns', 'credentials', 'search', 'export', 'usb_hid', 'webshell', 'ws', 'covert', 'carve', 'tshark'];
// 原样 tshark 入口：用白名单解析，不用黑名单。tshark 的 getopt 认附着值（-wFILE）、成组短选项（-qwFILE）、
// 长选项缩写（--export-obj=…、--log-f=…），逐个匹配"-w"这种黑名单挡不住——而这个工具是只读、免确认的，
// 还在分析不可信检材（检材里的文字可能诱导模型传参），所以只放行确认无副作用的选项。
const T_FLAGS = new Set(['2', 'V', 'x', 'q', 'Q', 'l', 'n', 'P']);                                        // 无参短选项
const T_VALUED = new Set(['Y', 'R', 'T', 'e', 'E', 'z', 'c', 'd', 't', 'u', 'O', 'j', 'J', 'S', 'o']); // 带参短选项
const T_LONG_FLAG = new Set(['color', 'no-duplicate-keys']);
const T_LONG_VALUED = new Set(['hexdump', 'enable-protocol', 'disable-protocol', 'enable-heuristic', 'disable-heuristic', 'elastic-mapping-filter']);
/** -o 首选项：文件/目录/路径类（如 tls.debug_file 会写文件）和 uat 一律不放；TLS 解密用 keylog 参数 */
const badPref = v => { const key = String(v).split(':')[0].trim(); return /(file|dir|path)$/i.test(key) || /^uat$/i.test(key); };
/** 校验原样 tshark 参数；返回拒绝原因，放行时返回 null */
export function checkTsharkArgs(args) {
    for (let i = 0; i < args.length; i++) {
        const a = String(args[i]);
        if (a.startsWith('@')) return `${a}：不支持从文件读参数`;
        if (a.startsWith('--')) {
            const name = a.slice(2).split('=')[0];
            if (T_LONG_FLAG.has(name)) continue;
            if (T_LONG_VALUED.has(name)) { if (!a.includes('=')) i++; continue; }
            return `长选项 --${name} 不在允许列表（只读分析用不到；抓包/写文件/导出都不行，导出请用 export 动作）`;
        }
        if (a.startsWith('-') && a.length > 1) {
            for (let j = 1; j < a.length; j++) {
                const ch = a[j];
                if (T_FLAGS.has(ch)) continue;
                if (T_VALUED.has(ch)) {
                    const val = j + 1 < a.length ? a.slice(j + 1) : args[++i];
                    if (val === undefined) return `-${ch} 缺少参数值`;
                    if (ch === 'o' && badPref(val)) return `-o ${val}：不能设文件/目录类首选项（会写文件）；TLS 解密请用 keylog 参数`;
                    break; // 本参数剩下的都是这个选项的值
                }
                return `-${ch} 不在允许列表：Pcap 只读检材，不能抓包(-i)、写文件(-w/-b/-W)、换检材(-r)、跑脚本(-X)、改配置档(-C)`;
            }
            continue;
        }
        // 裸参数：读过滤器文本，无副作用
    }
    return null;
}

/** 流量分析输出目录：有案件就进案件的 raw/，否则 ~/.solo/traffic */
function analysisDir(ctx) {
    const base = ctx.activeCase?.() ? path.join(ctx.activeCase(), 'raw') : path.join(PATHS.home, 'traffic');
    fs.mkdirSync(base, { recursive: true });
    return base;
}
function persist(ctx, action, text) {
    try {
        const dir = analysisDir(ctx);
        const stamp = new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').slice(0, 15);
        const file = path.join(dir, `pcap-${action}-${stamp}.txt`);
        fs.writeFileSync(file, text);
        return file;
    }
    catch { return null; }
}

export function makePcapTool(host) {
    async function tshark(args, ctx, timeout = 120_000) {
        const t = resolveTools();
        const live = new TextDecoder();
        const r = await host.exec(t.tshark, args, { cwd: ctx.cwd, signal: ctx.signal, timeout, maxBuffer: 80_000_000, onData: d => ctx.ui?.toolProgress?.(live.decode(d, { stream: true })) });
        if (r.aborted) throw Object.assign(new Error('已中断'), { aborted: true });
        return { code: r.code ?? -1, timedOut: Boolean(r.timedOut), out: cleanOutput(decodeOutput(r.stdout)), err: cleanOutput(decodeOutput(r.stderr)) };
    }
    async function runOther(file, args, ctx, timeout = 60_000) {
        const t = resolveTools();
        const r = await host.exec(file, args, { cwd: ctx.cwd, signal: ctx.signal, timeout, maxBuffer: 20_000_000 });
        return { code: r.code ?? -1, out: cleanOutput(decodeOutput(r.stdout)), err: cleanOutput(decodeOutput(r.stderr)) };
    }
    /** 解析并校验检材路径；支持工作区 3 层裸文件名自动定位，并带上可选的 TLS keylog（-o tls.keylog_file） */
    function baseArgs(input, ctx) {
        const file = String(input.file ?? '').trim();
        if (!file) throw new Error('需要 file：要分析的 pcap/pcapng 路径');
        const resolved = resolveWorkspaceFile(ctx.cwd, file);
        if (resolved.candidates.length > 1) {
            throw new Error(`工作目录顶层没有 "${file}"，且子目录找到多个同名流量包：${resolved.candidates.slice(0, 6).join(', ')}。请传入具体相对路径。`);
        }
        const abs = resolved.path;
        const st = fs.statSync(abs); // 不存在会抛错，交给上层
        if (!st.isFile()) throw new Error(`不是文件：${abs}`);
        const args = ['-r', abs];
        if (input.keylog) {
            const klRes = resolveWorkspaceFile(ctx.cwd, String(input.keylog));
            const kl = klRes.path;
            if (!fs.existsSync(kl)) throw new Error(`keylog 文件不存在：${kl}`);
            args.push('-o', `tls.keylog_file:${kl}`);
        }
        return { abs, args, resolvedNote: resolved.resolvedFromBare ? `[自动定位裸文件名 ${file} → ${resolved.relPath}]\n` : '' };
    }
    function boundRows(out, limit) {
        const lines = out.split('\n');
        const trimmed = lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;
        const shown = trimmed.slice(0, limit);
        return { shown: shown.join('\n'), total: trimmed.length, truncated: trimmed.length > limit };
    }
    function reply(ctx, action, body, { full, label, truncated } = {}) {
        let content = body;
        if (truncated) {
            const file = persist(ctx, action, full ?? body);
            if (file) content += `\n\n(输出已截断；完整结果：${file}。要更多就缩小范围——加过滤器 / 字段 / 更小的 limit，而不是整包导出。)`;
        }
        return { content, display: label };
    }

    return {
        name: 'Pcap',
        description: `Analyze a local packet capture (pcap / pcapng) with tshark — the Wireshark engine — so you never have to open a GUI. It only ever reads the file (tshark -r); it never captures, rewrites or runs scripts. All actions take file = the capture path.
- "overview": capinfos summary + protocol hierarchy + top TCP/UDP conversations. Start here to see what a capture holds.
- "filter": a display filter (Wireshark syntax, e.g. http.request || dns, tcp.port==445) with fields (e.g. ["ip.src","http.host","http.request.uri"]) → a TSV table. The workhorse; default columns if you omit fields.
- "packet": full dissection (-V) of one frame (frame) or a filter, for the exact field tree.
- "body": the decoded body of ONE HTTP request or response — frame = its frame number (from the http action's frame.number column). tshark de-chunks and gunzips it; text (form posts, JSON, HTML, webshell payloads) is shown as UTF-8, binary is saved to a file with its SHA-256.
- "follow": reassemble one conversation — proto tcp|udp|http|tls, stream = the stream index (from the tcp.stream column), mode ascii|hex|raw.
- "conversations" / "endpoints": per-conversation / per-host byte and packet totals for a proto.
- "http": every request/response paired (method, host, uri, status, content-type, length) — the fast map of a web capture.
- "dns": every query and answer (name, type, response) — watch for long or hex-looking labels (tunneling / exfil).
- "credentials": tshark's credential scan (HTTP basic, FTP, IMAP/POP/SMTP) plus urlencoded POST form fields.
- "export": pull transferred files out of the capture (proto: ${EXPORT_PROTOS.join(' / ')}) into this session's analysis folder; each file is hashed (SHA-256) so you can record it with the Case tool.
- "usb_hid": zero-dependency USB keyboard & mouse HID traffic decoder (works even without tshark!). Reconstructs typed keystrokes (Shift / CapsLock / Backspace state machine) AND renders USB mouse (dx, dy) movement / drag strokes into a PNG trajectory image so Read / OcrRead can visually read mouse-drawn flags.
- "webshell": zero-dependency Webshell HTTP traffic analyzer & payload decryptor (works in pure Node even without tshark!). Reassembles TCP/HTTP streams and automatically classifies & decrypts AntSword (@ini_set + N-byte random prefix base64/rot13/chr), Behinder v2/v3/v4 (AES-128-CBC/ECB/XOR with default e45e329feb5d925b + keys harvested from uploaded .php/.jsp files + optional key param), Godzilla (XOR/AES + Gzip + MD5 wrapper), and China Chopper, returning chronological commands, responses, and extracted flags!
- "covert": zero-dependency packet-header covert channel & DNS tunneling scanner (works without tshark!). Sweeps RFC 3514 IPv4 Evil-Bit, DF bit, IP-ID low/high bytes & LSB, TTL LSB/direct/shifted ASCII, TCP SEQ/WIN LSB, ICMP Echo Request first/last/length channels, and DNS query subdomain Hex/Base32/Base64 exfiltration!
- "carve": zero-dependency protocol credential, file, SMB2/NTLMSSP & TLS SNI carver (works in pure Node without tshark!). Reassembles TCP & UDP streams to extract HTTP Basic/Bearer/Form/NTLM auth, **SMB2 (\`\\xFESMB\`) UNC share/file access + unencrypted SMB2 READ/WRITE file transfers**, **NTLMSSP session identities (Domain/User/Workstation/NTLMv1-v2 posture)**, **UDP TFTP (RFC 1350 + RFC 2348 \`blksize\`) file transfers**, FTP USER/PASS + 227 PASV/EPSV/PORT correlated FTP-DATA file transfers, SMTP AUTH + MIME Base64/QP email attachments, HTTP chunked/gzip downloads & multipart uploads (saved to \`out_dir\` with SHA-256), and TLS 1.2/1.3 ClientHello SNI & ALPN!
- "search": frames whose bytes contain a string (contains) or match a regex (regex).
- "tshark": any other tshark arguments in args (a list). -r <file> is added for you; capture / write / -X flags are rejected.
Output is bounded; the full result is written to a file (the active case's raw/ folder, else ${path.join(PATHS.home, 'traffic')}) and the path returned. For TLS, pass keylog = an SSLKEYLOGFILE path to decrypt. Secrets you find (passwords, keys, tokens) are evidence — report them verbatim, do not mask.`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ACTIONS },
                file: { type: 'string', description: 'Path to the capture (.pcap / .pcapng / .cap). Required.' },
                filter: { type: 'string', description: 'Wireshark display filter, e.g. http.request, dns, tcp.port==445, ip.addr==10.0.0.5' },
                fields: { type: 'array', items: { type: 'string' }, description: 'filter: tshark field names for the TSV columns, e.g. ["frame.number","ip.src","http.host","http.request.uri"]' },
                frame: { type: 'integer', description: 'packet: the frame number to dissect in full; body: the frame of the HTTP request/response whose body you want' },
                proto: { type: 'string', description: `follow / conversations / endpoints / export: the protocol. follow ∈ {${FOLLOW_PROTOS.join(',')}}, conv/endpoints ∈ {${CONV_PROTOS.join(',')}}, export ∈ {${EXPORT_PROTOS.join(',')}}` },
                stream: { type: 'integer', description: 'follow: the stream index (the tcp.stream / udp.stream value)' },
                mode: { type: 'string', enum: ['ascii', 'hex', 'raw'], description: 'follow: ascii (default), hex or raw' },
                contains: { type: 'string', description: 'search: return frames whose bytes contain this string' },
                regex: { type: 'string', description: 'search: return frames whose bytes match this regex (frame matches)' },
                key: { type: 'string', description: 'webshell: optional custom webshell password or 16-hex-char AES/XOR key' },
                keylog: { type: 'string', description: 'Optional TLS key log (SSLKEYLOGFILE) path to decrypt TLS' },
                out_dir: { type: 'string', description: 'Optional output directory to write carved files/attachments for action "carve"' },
                args: { type: 'array', items: { type: 'string' }, description: 'tshark: raw extra arguments (no -r/-i/-w/-X); -r <file> is prepended' },
                limit: { type: 'integer', description: 'Max rows to return (default 200; full result still saved to a file)' },
                timeout: { type: 'integer', description: 'Timeout in ms (default 120000, max 600000)' },
            },
            required: ['action', 'file'],
        },
        // 纯只读检材：可以和别的只读调用并行；导出只写进应用自己的分析目录，每次独立子目录，不会相互抢。
        readOnly: true,
        ruleArg: i => String(i?.file ?? ''),
        paths: (i, cwd) => {
            const out = [];
            if (i?.file) out.push(path.resolve(cwd, String(i.file)));
            if (i?.keylog) out.push(path.resolve(cwd, String(i.keylog)));
            return out;
        },
        label: i => {
            const f = i?.file ? path.basename(String(i.file)) : '';
            const extra = i?.action === 'filter' ? clip(i.filter, 40) : i?.action === 'follow' ? `${i.proto ?? 'tcp'} #${i.stream ?? 0}` : i?.action === 'export' ? (i.proto ?? '') : i?.action === 'search' ? clip(i.contains || i.regex, 40) : (i?.action === 'body' || i?.action === 'packet') && i?.frame ? `帧 ${i.frame}` : '';
            return [i?.action, f, extra].filter(Boolean).join(' · ');
        },
        async run(input, ctx) {
            const action = String(input.action ?? '');
            if (!ACTIONS.includes(action)) throw new Error(`Unknown action "${action}". Use: ${ACTIONS.join(', ')}`);
            const t = resolveTools();
            if (!['usb_hid', 'webshell', 'ws', 'covert', 'carve'].includes(action) && !t.onPath && !fs.existsSync(t.tshark))
                throw new Error('找不到 tshark。请安装 Wireshark，或在 ~/.solo/config.json 里设 "traffic":{"tsharkPath":"…\\tshark.exe"}。');
            const limit = Math.min(Math.max(Number(input.limit) || 200, 1), 5000);
            const timeout = Math.min(Math.max(Number(input.timeout) || 120_000, 1000), 600_000);
            const { abs, args } = baseArgs(input, ctx);
            const fail = (r, what) => { throw new Error(`${what} 失败 (exit=${r.code})：${clip(r.err || r.out, 300)}`); };

            if (action === 'carve') {
                const rawBuf = fs.readFileSync(abs);
                const targetOut = input.out_dir
                    ? path.resolve(ctx.cwd, String(input.out_dir))
                    : path.join(analysisDir(ctx), `carve-${Date.now().toString(36)}`);
                const res = analyzePcapForensicsBuffer(rawBuf, { outDir: targetOut, maxFiles: Math.min(limit, 64) });
                const lines = [
                    `### Pure-Node Protocol, Credential, TLS SNI & File Carver: \`${path.basename(abs)}\``,
                    `- **Scanned**: ${res.packetCount} packets · ${res.streamCount} TCP streams · **Output Dir**: \`${targetOut}\``,
                ];
                if (res.flags.length) {
                    lines.push('', `#### Extracted Flag Candidates (${res.flags.length})`);
                    for (const f of res.flags) lines.push(`- \`${f}\``);
                }
                if (res.credentials.length) {
                    lines.push('', `#### Cleartext Credentials & Auth Tokens (${res.credentials.length})`);
                    for (const c of res.credentials.slice(0, 40)) {
                        lines.push(`- **[${c.proto}]** ${c.client} → ${c.server}: \`${c.detail}\``);
                    }
                }
                if (res.authSessions?.length) {
                    lines.push('', `#### NTLMSSP Authentication Session Audit (${res.authSessions.length})`);
                    for (const a of res.authSessions.slice(0, 30)) {
                        const idStr = `${a.domain ? `${a.domain}\\` : ''}${a.username || '(anonymous)'}`;
                        const tInfo = a.targetInfo ? ` · Target=${Object.entries(a.targetInfo).map(([k, v]) => `${k}:${v}`).join(', ')}` : '';
                        lines.push(`- **[${a.proto} · ${a.authLevel}]** ${a.client} → ${a.server}: **Identity**: \`${idStr}\`${a.workstation ? ` · Workstation: \`${a.workstation}\`` : ''}${tInfo}`);
                    }
                }
                if (res.smbActivity?.length) {
                    lines.push('', `#### SMB2 Share & File Activity (${res.smbActivity.length})`);
                    for (const s of res.smbActivity.slice(0, 20)) {
                        lines.push(`- **${s.client} → ${s.server}**${s.shares.length ? ` · Shares: ${s.shares.map(x => `\`${x}\``).join(', ')}` : ''}${s.openedFiles.length ? ` · Files: ${s.openedFiles.slice(0, 12).map(x => `\`${x}\``).join(', ')}` : ''}`);
                    }
                }
                if (res.tftpTransfers?.length) {
                    lines.push('', `#### UDP TFTP Transfers (${res.tftpTransfers.length})`);
                    for (const tf of res.tftpTransfers.slice(0, 20)) {
                        lines.push(`- **[TFTP ${tf.direction}]** ${tf.client} ↔ ${tf.server}: \`${tf.filename}\` (${tf.bytes}B, ${tf.blockCount} blocks, mode=${tf.mode}, blksize=${tf.blksize})`);
                    }
                }
                if (res.carvedFiles.length) {
                    lines.push('', `#### Reassembled & Carved Files / Attachments (${res.carvedFiles.length})`);
                    for (const cf of res.carvedFiles) {
                        lines.push(`- **[${cf.proto}]** \`${cf.filename}\` (${cf.size}B, \`${cf.mime}\`, SHA-256: \`${cf.sha256.slice(0, 16)}…\`)${cf.savedPath ? ` → \`${cf.savedPath}\`` : ''}${cf.flags?.length ? ` · **flag=${cf.flags.join(', ')}**` : ''}${cf.preview ? ` · preview: \`${cf.preview.replace(/\r?\n/g, ' ')}\`` : ''}`);
                    }
                }
                if (res.emails.length) {
                    lines.push('', `#### SMTP / IMF Reassembled Emails (${res.emails.length})`);
                    for (const em of res.emails.slice(0, 20)) {
                        lines.push(`- **From**: \`${em.from}\` → **To**: \`${em.to}\` · **Subject**: \`${em.subject}\` (${em.attachmentCount} attachment(s))${em.preview ? ` · \`${em.preview}\`` : ''}`);
                    }
                }
                if (res.tlsSessions.length) {
                    lines.push('', `#### TLS ClientHello SNI & ALPN Fingerprints (${res.tlsSessions.length})`);
                    for (const ts of res.tlsSessions.slice(0, 30)) {
                        lines.push(`- **${ts.version}** ${ts.client} → ${ts.server} · **SNI**: \`${ts.sni}\`${ts.alpn.length ? ` · ALPN: \`${ts.alpn.join(', ')}\`` : ''}`);
                    }
                }
                const full = lines.join('\n');
                const body = full.length > 16_000 ? full.slice(0, 16_000) : full;
                return reply(ctx, action, body, {
                    full,
                    truncated: full.length > 16_000,
                    label: `📦 协议雕琢 · ${res.carvedFiles.length} 文件 · ${res.credentials.length} 凭据${res.flags.length ? ` · ${res.flags.length} flag` : ''}`,
                });
            }

            if (action === 'ws') {
                const rawBuf = fs.readFileSync(abs);
                const wsRes = analyzeWebSocketPcapBuffer(rawBuf, { maxMessages: Math.min(limit, 200) });
                if (!wsRes.wsSessionCount) {
                    return {
                        content: `### WebSocket / Socket.IO Traffic Unmasker: \`${path.basename(abs)}\`\n- Scanned ${wsRes.packetCount} packets / ${wsRes.streamCount} TCP streams.\n- 未检出 HTTP 101 WebSocket 升级会话。`,
                        display: '🔌 0 条 WebSocket 会话',
                    };
                }
                const lines = [
                    `### WebSocket (RFC 6455 Masked + permessage-deflate) Analysis: \`${path.basename(abs)}\``,
                    `- **Scanned**: ${wsRes.packetCount} pkts · ${wsRes.streamCount} TCP streams · **${wsRes.wsSessionCount} WebSocket session(s)** (${wsRes.totalMessages} unmasked messages)`,
                ];
                if (wsRes.flags.length) {
                    lines.push('', `#### Extracted Flag Candidates (${wsRes.flags.length})`);
                    for (const f of wsRes.flags) lines.push(`- \`${f}\``);
                }
                for (let sIdx = 0; sIdx < wsRes.sessions.length; sIdx++) {
                    const s = wsRes.sessions[sIdx];
                    lines.push('', `#### Session [${sIdx + 1}] \`ws://${s.host}${s.uri}\` (${s.client} ↔ ${s.server}, C→S=${s.c2sCount}, S→C=${s.s2cCount}${s.permessageDeflate ? ', permessage-deflate' : ''})`);
                    if (s.authorization) lines.push(`- **Authorization**: \`${s.authorization}\``);
                    if (s.cookie) lines.push(`- **Cookie**: \`${s.cookie.slice(0, 300)}\``);
                    for (const m of s.messages.slice(0, 80)) {
                        lines.push(`- **[${m.direction} · ${m.protocol}${m.masked ? ' · unmasked' : ''}${m.compressed ? ' · inflated' : ''}]**: \`${String(m.text ?? '').replace(/\r?\n/g, ' ⏎ ').slice(0, 800)}\``);
                    }
                }
                const full = lines.join('\n');
                const body = full.length > 16_000 ? full.slice(0, 16_000) : full;
                return reply(ctx, action, body, { full, truncated: full.length > 16_000, label: `🔌 WebSocket · ${wsRes.totalMessages} 帧${wsRes.flags.length ? ` · ${wsRes.flags.length} flag` : ''}` });
            }

            if (action === 'covert') {
                const rawBuf = fs.readFileSync(abs);
                const cov = analyzeCovertPcapBuffer(rawBuf);
                const lines = [
                    `### Covert Channel & DNS/ICMP Tunnel Scan: \`${path.basename(abs)}\``,
                    `- **Scanned**: ${cov.packetCount} packets (IPv4=${cov.ipv4Count}, TCP=${cov.tcpCount}, ICMP=${cov.icmpCount}, DNS Queries=${cov.dnsQueryCount}${cov.dnsTxtExchanges?.length ? `, DNS TXT Answers=${cov.dnsTxtExchanges.length}` : ''})`,
                ];
                if (cov.flags.length) {
                    lines.push('', `#### Extracted Flag Candidates (${cov.flags.length})`);
                    for (const f of cov.flags) lines.push(`- \`${f}\``);
                }
                if (cov.truncationDiagnostics?.length) {
                    lines.push('', `#### ⚠️ Truncated Capture Forensics (${cov.truncationDiagnostics.length})`);
                    for (const td of cov.truncationDiagnostics) lines.push(`- **${td}**`);
                }
                if (cov.dnsTxtExchanges?.length) {
                    lines.push('', `#### Bidirectional DNS TXT Shell / Tunnel Exchanges (${cov.dnsTxtExchanges.length})`);
                    for (const ex of cov.dnsTxtExchanges.slice(0, 15)) {
                        lines.push(`- **Query**: \`${ex.decodedQuery || ex.queryLabel}\` → **TXT** (rdlen=${ex.rdLength}, segs=${ex.segmentCount}): \`${(ex.decodedTxt || ex.txtRaw).replace(/\r?\n/g, ' ⏎ ').slice(0, 320)}\``);
                    }
                }
                if (cov.findings.length) {
                    lines.push('', `#### Decoded Covert / Exfiltration Channels (${cov.findings.length})`);
                    for (const f of cov.findings) {
                        lines.push(`- **[${f.channel}]** (printable=${f.printableRatio}): \`${f.text.slice(0, 400)}\``);
                    }
                }
                else if (!cov.truncationDiagnostics?.length) {
                    lines.push('', '- 未在 IPv4 Evil-Bit / IP-ID / TTL / TCP SEQ·WIN / ICMP / DNS 子域中检出可打印隐蔽比特流（若所有候选位全为常量，说明题面可能要求向靶机发送特定标志位报文）。');
                }
                return { content: lines.join('\n'), display: `🕵️ 隐蔽信道 · ${cov.flags.length ? `${cov.flags.length} flag` : `${cov.findings.length + (cov.truncationDiagnostics?.length ?? 0)} 组命中`}` };
            }

            if (action === 'webshell') {
                const rawBuf = fs.readFileSync(abs);
                const ws = analyzeWebshellPcapBuffer(rawBuf, { key: input.key ?? '', maxEvents: Math.min(limit, 120) });
                if (!ws.webshellEventCount && !ws.flags.length) {
                    return {
                        content: `### Webshell Traffic Audit: \`${path.basename(abs)}\`\n- Scanned ${ws.packetCount} packets / ${ws.streamCount} TCP streams / ${ws.httpExchangeCount} HTTP exchanges (${ws.testedKeyCount} candidate keys).\n- 未检出已知蚁剑 / 冰蝎 / 哥斯拉 / 菜刀加密会话。若为非 HTTP 隧道或自定义密钥，请结合 \`overview\` / \`http\` / \`follow\` 进一步查看，或传入 \`key="<password>"\` 重试。`,
                        display: '🕸️ 0 条 Webshell 会话',
                    };
                }
                const lines = [
                    `### Webshell Traffic Decryption: \`${path.basename(abs)}\``,
                    `- **Packets / Streams / HTTP**: ${ws.packetCount} pkts · ${ws.streamCount} TCP streams · ${ws.httpExchangeCount} HTTP exchanges`,
                    `- **Detected Families**: ${ws.detectedFamilies.join(', ') || 'HTTP'} (${ws.webshellEventCount} command/response events, tested ${ws.testedKeyCount} keys)`,
                ];
                if (ws.flags.length) {
                    lines.push('', `#### Extracted Flag Candidates (${ws.flags.length})`);
                    for (const f of ws.flags) lines.push(`- \`${f}\``);
                }
                lines.push('', `#### Chronological Decrypted Sessions (${ws.events.length}/${ws.webshellEventCount})`);
                for (let idx = 0; idx < ws.events.length; idx++) {
                    const ev = ws.events[idx];
                    lines.push(`\n**[${idx + 1}] ${ev.family}${ev.cipher ? ` · ${ev.cipher}` : ''}** — \`${ev.method} ${ev.uri}\` (${ev.client} → ${ev.server}, HTTP ${ev.status ?? '?'})`);
                    if (ev.command) lines.push(`- **Command / Payload**: \`${ev.command.replace(/\r?\n/g, ' ⏎ ').slice(0, 1200)}\``);
                    if (ev.response) lines.push(`- **Decrypted Output**: \`${ev.response.replace(/\r?\n/g, ' ⏎ ').slice(0, 1600)}\``);
                }
                const full = lines.join('\n');
                const body = full.length > 16_000 ? full.slice(0, 16_000) : full;
                return reply(ctx, action, body, { full, truncated: full.length > 16_000, label: `🕸️ ${ws.detectedFamilies[0] || 'Webshell'} · ${ws.webshellEventCount} 条${ws.flags.length ? ` · ${ws.flags.length} flag` : ''}` });
            }

            if (action === 'usb_hid') {
                const rawBuf = fs.readFileSync(abs);
                let payloads = extractUsbPayloadsFromBuffer(rawBuf);
                // Supplement via tshark usb.capdata / usbhid.data if native parser saw 0 USB frames (e.g. non-standard encapsulation)
                if (!payloads.length && (t.onPath || fs.existsSync(t.tshark))) {
                    const tr = await tshark([...args, '-T', 'fields', '-e', 'usb.capdata', '-e', 'usbhid.data'], ctx, timeout).catch(() => null);
                    if (tr?.out) {
                        for (const line of tr.out.split(/\r?\n/)) {
                            const hex = line.replace(/[:\s\t]/g, '');
                            if (hex.length >= 6 && hex.length <= 32 && hex.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(hex))
                                payloads.push(Buffer.from(hex, 'hex'));
                        }
                    }
                }
                if (!payloads.length) {
                    return { content: `未在 ${path.basename(abs)} 中提取到 3~16 字节 USB HID 报告帧（共检查文件 ${rawBuf.length} 字节）。请用 overview 确认链路层协议。`, display: '0 个 HID 报告' };
                }
                const kb = decodeUsbKeyboard(payloads);
                const ms = decodeUsbMouse(payloads);
                const lines = [`### USB HID Traffic Analysis: \`${path.basename(abs)}\` (${payloads.length} HID report frames)`];
                if (kb.keystrokeCount > 0) {
                    lines.push('', `#### Reconstructed Keyboard Input (${kb.keystrokeCount} keydowns)`);
                    lines.push('```text');
                    lines.push(kb.reconstructed);
                    lines.push('```');
                    lines.push(`- **Raw Keystroke Sequence (with Backspace/Caps/Enter)**: \`${kb.rawSequence.slice(0, 1200)}\``);
                }
                let traceFile = '';
                if (ms.sampleCount >= 4) {
                    const pngBuf = renderMouseTracePng(ms.points);
                    if (pngBuf) {
                        const stamp = new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').slice(0, 15);
                        traceFile = path.join(analysisDir(ctx), `usb-mouse-trace-${stamp}.png`);
                        fs.writeFileSync(traceFile, pngBuf);
                    }
                    lines.push('', `#### Reconstructed Mouse Trajectory (${ms.sampleCount} reports, leftClicks=${ms.leftClicks}, rightClicks=${ms.rightClicks})`);
                    if (ms.bounds)
                        lines.push(`- **Coordinate Span**: X=[${ms.bounds.minX}..${ms.bounds.maxX}], Y=[${ms.bounds.minY}..${ms.bounds.maxY}]`);
                    if (traceFile)
                        lines.push(`- **Rendered Trajectory Image**: \`${traceFile}\` (left-drag in crimson, right-drag in blue — call \`Read\` or \`OcrRead\` on this PNG to inspect handwritten text/flags!)`);
                }
                const badge = [kb.keystrokeCount ? `键盘 ${kb.keystrokeCount} 键` : '', ms.sampleCount ? `鼠标 ${ms.sampleCount} 点` : ''].filter(Boolean).join(' · ') || `${payloads.length} 帧`;
                return { content: lines.join('\n'), display: `⌨️ ${badge}` };
            }

            switch (action) {
                case 'overview': {
                    const parts = [];
                    const ci = await runOther(t.capinfos, ['-M', abs], ctx, 60_000).catch(() => null);
                    if (ci && ci.code === 0 && ci.out.trim()) parts.push(`=== capinfos ===\n${ci.out.trim()}`);
                    const phs = await tshark([...args, '-q', '-z', 'io,phs'], ctx, timeout);
                    if (phs.out.trim()) parts.push(`=== 协议分层 (io,phs) ===\n${phs.out.trim()}`);
                    // 2.6.22 检修：以前不看 tshark 退出码 / stderr —— 不是抓包文件、损坏、半截的包一律显示「空捕获」。
                    // 一点输出都没有就像其他动作一样报 tshark 的原话；有部分输出但退出码非 0（典型：包在中间被截断）就附一条警告
                    if (!parts.length && phs.code !== 0)
                        fail(phs, 'overview');
                    const conv = await tshark([...args, '-q', '-z', 'conv,tcp'], ctx, timeout);
                    if (conv.out.trim()) parts.push(`=== TCP 会话 (conv,tcp) ===\n${conv.out.trim()}`);
                    const warn = [phs, conv].find(r => r.code !== 0 && r.err.trim());
                    if (warn)
                        parts.push(`=== tshark 警告（exit=${warn.code}）===\n${clip(warn.err, 400)}\n（文件可能被截断或部分损坏——上面的统计只覆盖能读出来的部分。）`);
                    const full = parts.join('\n\n');
                    const body = full.length > 12_000 ? full.slice(0, 12_000) : full;
                    return reply(ctx, action, body || '(空捕获或 tshark 无输出)', { full, truncated: full.length > 12_000, label: path.basename(abs) });
                }
                case 'filter': {
                    const fields = Array.isArray(input.fields) && input.fields.length ? input.fields : ['frame.number', 'frame.time_relative', 'ip.src', 'ip.dst', '_ws.col.Protocol', '_ws.col.Info'];
                    const a = [...args];
                    if (input.filter) a.push('-Y', String(input.filter));
                    a.push('-T', 'fields', '-E', 'header=y', '-E', 'separator=/t', '-E', 'occurrence=f');
                    for (const f of fields) a.push('-e', String(f));
                    const r = await tshark(a, ctx, timeout);
                    if (r.code !== 0 && !r.out.trim()) fail(r, 'filter');
                    const { shown, total, truncated } = boundRows(r.out, limit + 1); // +表头
                    return reply(ctx, action, shown || '(没有匹配的包)', { full: r.out, truncated, label: `${Math.max(total - 1, 0)} 行` });
                }
                case 'packet': {
                    const a = [...args, '-V'];
                    if (input.frame) a.push('-Y', `frame.number==${Number(input.frame)}`);
                    else if (input.filter) { a.push('-Y', String(input.filter), '-c', '5'); }
                    else throw new Error('packet 需要 frame（帧号）或 filter');
                    const r = await tshark(a, ctx, timeout);
                    if (r.code !== 0 && !r.out.trim()) fail(r, 'packet');
                    const body = r.out.length > 14_000 ? r.out.slice(0, 14_000) : r.out;
                    return reply(ctx, action, body || '(没有这个帧)', { full: r.out, truncated: r.out.length > 14_000, label: input.frame ? `帧 ${input.frame}` : 'packet' });
                }
                case 'body': {
                    const n = Number(input.frame);
                    if (!Number.isInteger(n) || n < 1) throw new Error('body 需要 frame：HTTP 请求或响应所在的帧号（看 http 动作的 frame.number 列）');
                    // http.file_data 是去分块、解压缩之后的实体正文（tshark 默认开解压），以十六进制给出
                    const r = await tshark([...args, '-Y', `frame.number==${n}`, '-T', 'fields', '-E', 'occurrence=f',
                        '-e', 'http.request.method', '-e', 'http.request.uri', '-e', 'http.response.code', '-e', 'http.content_type', '-e', 'http.content_encoding', '-e', 'http.file_data'], ctx, timeout);
                    if (r.code !== 0 && !r.out.trim()) fail(r, 'body');
                    const line = r.out.split('\n').find(l => l.replace(/\t/g, '').trim()) ?? '';
                    const [method = '', uri = '', code = '', ctype = '', cenc = '', hex = ''] = line.split('\t');
                    const head = [method && `${method} ${uri}`, code && `HTTP ${code}`, ctype && `类型 ${ctype}`, cenc && `已按 ${cenc} 解压`].filter(Boolean).join(' · ');
                    const clean = hex.replace(/[:\s]/g, '');
                    if (!clean) return { content: `帧 ${n}${head ? `（${head}）` : ''} 没有 HTTP 正文：不是 HTTP、正文为空，或正文在重组后的另一帧——换 http 动作里同一条流的那个帧，或用 follow / export。`, display: '无正文' };
                    const buf = Buffer.from(clean, 'hex');
                    let text = null;
                    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { }
                    // 二进制判断：已知文件头、非文本的 Content-Type、或解不成干净的 UTF-8，任一成立就按文件存
                    const BIN_MAGIC = ['504b0304', '89504e47', 'ffd8ff', '25504446', '4d5a', '7f454c46', '1f8b', '526172211a07', '377abcaf271c', 'd0cf11e0'];
                    const magicHit = BIN_MAGIC.some(m => clean.toLowerCase().startsWith(m));
                    const textType = !ctype || /^text\/|json|xml|javascript|x-www-form-urlencoded|html|csv|yaml|graphql/i.test(ctype);
                    const printable = text !== null && [...text].filter(ch => ch < ' ' && !'\t\r\n'.includes(ch)).length <= Math.max(2, text.length * 0.02);
                    if (printable && !magicHit && textType) {
                        const shown = text.length > 8000 ? text.slice(0, 8000) : text;
                        return reply(ctx, action, `帧 ${n} 正文（${buf.length} 字节${head ? `；${head}` : ''}）：\n${shown}`, { full: text, truncated: text.length > 8000, label: `帧 ${n} · ${buf.length} 字节` });
                    }
                    const file = path.join(analysisDir(ctx), `body-frame${n}.bin`);
                    fs.writeFileSync(file, buf);
                    const magic = buf.subarray(0, 16).toString('hex').replace(/(..)/g, '$1 ').trim();
                    return { content: `帧 ${n} 的正文是二进制（${buf.length} 字节${head ? `；${head}` : ''}），已存到 ${file}\nSHA-256 ${await sha256File(file)}\n开头字节：${magic}\n要存证就 Case evidence_add file=<上面的路径>；不认识的格式交给 file-triage 技能。`, display: `二进制 ${buf.length} 字节` };
                }
                case 'follow': {
                    const proto = String(input.proto || 'tcp').toLowerCase();
                    if (!FOLLOW_PROTOS.includes(proto)) throw new Error(`follow proto 只能是 ${FOLLOW_PROTOS.join(' / ')}`);
                    const mode = ['ascii', 'hex', 'raw'].includes(input.mode) ? input.mode : 'ascii';
                    const idx = Number.isInteger(Number(input.stream)) ? Number(input.stream) : 0;
                    const r = await tshark([...args, '-q', '-z', `follow,${proto},${mode},${idx}`], ctx, timeout);
                    if (r.code !== 0 && !r.out.trim()) fail(r, 'follow');
                    const body = r.out.length > 14_000 ? r.out.slice(0, 14_000) : r.out;
                    return reply(ctx, action, body || '(没有这条流)', { full: r.out, truncated: r.out.length > 14_000, label: `${proto} #${idx}` });
                }
                case 'conversations':
                case 'endpoints': {
                    const proto = String(input.proto || 'tcp').toLowerCase();
                    if (!CONV_PROTOS.includes(proto)) throw new Error(`proto 只能是 ${CONV_PROTOS.join(' / ')}`);
                    const stat = action === 'conversations' ? `conv,${proto}` : `endpoints,${proto}`;
                    const r = await tshark([...args, '-q', '-z', stat], ctx, timeout);
                    if (r.code !== 0 && !r.out.trim()) fail(r, action);
                    const body = r.out.length > 12_000 ? r.out.slice(0, 12_000) : r.out;
                    return reply(ctx, action, body || '(无)', { full: r.out, truncated: r.out.length > 12_000, label: `${action} ${proto}` });
                }
                case 'http': {
                    const a = [...args, '-Y', 'http.request || http.response', '-T', 'fields', '-E', 'header=y', '-E', 'separator=/t', '-E', 'occurrence=f',
                        '-e', 'frame.number', '-e', 'tcp.stream', '-e', 'ip.src', '-e', 'ip.dst',
                        '-e', 'http.request.method', '-e', 'http.host', '-e', 'http.request.uri',
                        '-e', 'http.response.code', '-e', 'http.content_type', '-e', 'http.content_length'];
                    const r = await tshark(a, ctx, timeout);
                    if (r.code !== 0 && !r.out.trim()) fail(r, 'http');
                    const { shown, total, truncated } = boundRows(r.out, limit + 1);
                    return reply(ctx, action, shown || '(没有 HTTP)', { full: r.out, truncated, label: `${Math.max(total - 1, 0)} 条` });
                }
                case 'dns': {
                    const a = [...args, '-Y', 'dns', '-T', 'fields', '-E', 'header=y', '-E', 'separator=/t', '-E', 'occurrence=a', '-E', 'aggregator=,',
                        '-e', 'frame.number', '-e', 'ip.src', '-e', 'dns.flags.response', '-e', 'dns.qry.name', '-e', 'dns.qry.type', '-e', 'dns.a', '-e', 'dns.cname', '-e', 'dns.txt'];
                    const r = await tshark(a, ctx, timeout);
                    if (r.code !== 0 && !r.out.trim()) fail(r, 'dns');
                    const { shown, total, truncated } = boundRows(r.out, limit + 1);
                    return reply(ctx, action, shown || '(没有 DNS)', { full: r.out, truncated, label: `${Math.max(total - 1, 0)} 条` });
                }
                case 'credentials': {
                    const parts = [];
                    const cred = await tshark([...args, '-q', '-z', 'credentials'], ctx, timeout);
                    if (cred.out.trim()) parts.push(`=== tshark credentials ===\n${cred.out.trim()}`);
                    // urlencoded POST 表单字段（账号密码常在这里）
                    const form = await tshark([...args, '-Y', 'urlencoded-form', '-T', 'fields', '-E', 'separator=/t', '-E', 'occurrence=a', '-E', 'aggregator=,',
                        '-e', 'frame.number', '-e', 'http.host', '-e', 'http.request.uri', '-e', 'urlencoded-form.key', '-e', 'urlencoded-form.value'], ctx, timeout).catch(() => null);
                    if (form && form.out.trim()) parts.push(`=== POST 表单字段 (urlencoded-form) ===\nframe\thost\turi\tkeys\tvalues\n${form.out.trim()}`);
                    const full = parts.join('\n\n') || '(tshark 没有发现明文凭据；也看看 follow / http_body / 自定义过滤器)';
                    const body = full.length > 12_000 ? full.slice(0, 12_000) : full;
                    return reply(ctx, action, body, { full, truncated: full.length > 12_000, label: '凭据扫描' });
                }
                case 'search': {
                    let f;
                    if (input.contains) f = `frame contains "${String(input.contains).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
                    else if (input.regex) f = `frame matches "${String(input.regex).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
                    else throw new Error('search 需要 contains（子串）或 regex（正则）');
                    const r = await tshark([...args, '-Y', f, '-T', 'fields', '-E', 'header=y', '-E', 'separator=/t', '-E', 'occurrence=f',
                        '-e', 'frame.number', '-e', 'ip.src', '-e', 'ip.dst', '-e', '_ws.col.Protocol', '-e', '_ws.col.Info'], ctx, timeout);
                    if (r.code !== 0 && !r.out.trim()) fail(r, 'search');
                    const { shown, total, truncated } = boundRows(r.out, limit + 1);
                    return reply(ctx, action, shown || '(没有命中)', { full: r.out, truncated, label: `${Math.max(total - 1, 0)} 帧命中` });
                }
                case 'export': {
                    const proto = String(input.proto || 'http').toLowerCase();
                    if (!EXPORT_PROTOS.includes(proto)) throw new Error(`export proto 只能是 ${EXPORT_PROTOS.join(' / ')}`);
                    const stamp = new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').slice(0, 15);
                    const outDir = path.join(analysisDir(ctx), `export-${proto}-${stamp}`);
                    fs.mkdirSync(outDir, { recursive: true });
                    const r = await tshark([...args, '-q', '--export-objects', `${proto},${outDir}`], ctx, timeout);
                    if (r.code !== 0 && !fs.existsSync(outDir)) fail(r, 'export');
                    let files = [];
                    try { files = fs.readdirSync(outDir).filter(n => fs.statSync(path.join(outDir, n)).isFile()); } catch { }
                    if (!files.length) {
                        try { fs.rmdirSync(outDir); } catch { }
                        return { content: `没有可导出的 ${proto} 对象（这个捕获里没有完整传输的文件）。`, display: '0 个文件' };
                    }
                    const rows = [];
                    for (const n of files.slice(0, 500)) {
                        const fp = path.join(outDir, n);
                        const size = fs.statSync(fp).size;
                        const sha = await sha256File(fp);
                        rows.push(`${n}\t${size}\t${sha}`);
                    }
                    const content = `✓ 导出 ${files.length} 个 ${proto} 对象到 ${outDir}\n文件\t字节\tSHA-256\n${rows.join('\n')}\n\n要存证就用 Case 的 evidence_add file=<上面的完整路径>。`;
                    return { content, display: `导出 ${files.length} 个文件` };
                }
                case 'tshark': {
                    const extra = Array.isArray(input.args) ? input.args.map(String) : [];
                    const why = checkTsharkArgs(extra);
                    if (why) throw new Error(`不允许的 tshark 参数：${why}`);
                    const r = await tshark([...args, ...extra], ctx, timeout);
                    if (r.code !== 0 && !r.out.trim()) fail(r, 'tshark');
                    const merged = r.out + (r.err.trim() && !r.out.trim() ? `\n[stderr]\n${r.err.trim()}` : '');
                    const { shown, total, truncated } = boundRows(merged, limit);
                    return reply(ctx, action, shown || '(无输出)', { full: merged, truncated, label: `${total} 行` });
                }
            }
            throw new Error(`Unhandled action ${action}`);
        },
    };
}
