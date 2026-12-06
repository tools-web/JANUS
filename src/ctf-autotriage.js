// 1.3.0：CTF / 攻防 / 取证附件零开销自动前置侦察（Turn-0 Native Auto-Triage）。
// 解决痛点：子 Agent 启动前在内存对题面引用的附件/工作目录做毫秒级魔数、隐写、密码参数、USB 流量与二进制保护预扫描，
// 直接把命中的异常特征与对应的 Solo 内置零依赖工具调用写成精确指引注入首轮上下文，让 AI 第 1 步就直奔正确武器。
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { analyzeStegoMedia, carvePolyglot } from './stego-media.js';
import { triageBinaryBuffer, isLikelyBeamBuffer, isLikelyEvtx, isLikelyLnk, isLikelyLuaBytecode, isLikelyPickleBuffer, isLikelyPrefetch, isLikelyRegf, isLikelySafeTensors } from './binary-triage.js';
import { inspectImageIntegrity } from './image-fit.js';
import { auditJarSinks, inspectJar, isDexBuffer } from '../mcp/java-decompiler-lib.mjs';
import { searchKb } from '../mcp/sapper-kb-lib.mjs';

export const CTF_SUBAGENT_TYPES = new Set([
    'recon', 'forensics', 'exploit', 'crypto', 'web', 'pwn', 'reverse',
    'blockchain', 'ai', 'misc', 'solver', 'steady', 'aggressive', 'trick', 'lateral',
    'scout', 'general', 'bizlogic',
]);

/** 2.6.60：仅对品类专家子 Agent 做题型纠偏（不动 explore/reviewer/verifier/recon/steady 等通用/策略角色） */
const CATEGORY_SPECIALIST_TYPES = new Set([
    'misc', 'forensics', 'crypto', 'pwn', 'reverse', 'web', 'exploit', 'blockchain', 'ai', 'solver',
]);

const TOPIC_PREFIX_RE = /^\s*[\[【]\s*([^\]】·|,，\s]+)\s*[·|,，]?\s*(\d+)?\s*[\]】]\s*(.*)$/;

export function stripTopicPrefix(topic) {
    const raw = String(topic ?? '').trim();
    const m = TOPIC_PREFIX_RE.exec(raw);
    return (m ? m[3] : raw).trim();
}

/** 2.6.60：过滤非具体赛题的元主题（如“总览”“汇总”“题单”），避免被比赛看板误统计为一道待解题 */
const META_BOARD_TOPIC_RE = /^(?:总览|概览|汇总|总结|题单|总表|目录|整体进度|全局|比赛总览|任务总览|赛题总览|进度总览|总体|全部题目|全部|overview|summary|general|global|index|meta|all|backlog|status|dashboard|report|triage)$/i;
export function isMetaBoardTopic(topic) {
    const bare = stripTopicPrefix(topic);
    if (!bare)
        return true;
    return META_BOARD_TOPIC_RE.test(bare);
}

/**
 * 2.6.60：从子 Agent 任务标题提取标准赛题 topic（如 `"解 门闩 附件题"` + `pwn` → `"[pwn] 门闩"`，
 * `"解 Crypto 醒来后的旧计数"` + `crypto` → `"[crypto] 醒来后的旧计数"`）。
 * 批量任务（如 `"reverse batch 1"` / `"10 题"`）或元主题返回空串，绝不造假题名。
 */
export function extractChallengeTopic({ description = '', agentType = '' } = {}) {
    const raw = String(description ?? '').trim();
    if (!raw || raw.length > 96)
        return '';
    // 批量/通用调度任务不自动当成单道题名
    if (/(?:batch|组|批|队列|汇总|总览|核验|侦察|复核|扫描|全量|多题|(?:\d+\s*题)|writer\s*\d+|exp\s*writer)/i.test(raw))
        return '';
    const mBracket = TOPIC_PREFIX_RE.exec(raw);
    if (mBracket) {
        const title = mBracket[3].trim();
        return title && !isMetaBoardTopic(title) ? raw : '';
    }
    let clean = raw
        .replace(/^(?:请|尝试|帮我)?(?:(?:续跑|继续|重跑|重试|重启|恢复|重新派发|resume|retry|rerun|continue)\s*[:：]?\s*)+/i, '')
        .replace(/^(?:请|尝试|帮我)?(?:求解|攻克|解决|破解|分析|逆向|排查|解|solve|attack|pwn|crack|analyze|reverse|triage)\s*[:：]?\s*/i, '')
        .replace(/^(?:[\[【][^\]】]{1,24}[\]】]\s*)+/, '')
        .replace(/^(?:ctf\s+)?(?:pwn|crypto|reverse|rev|misc|web|forensics?|blockchain|ai|密码学?|逆向|杂项|取证|二进制|链上)\s*[:：\-—/·]?\s*/i, '')
        .replace(/\s*(?:(?:pwn|crypto|reverse|rev|misc|web|forensics?|blockchain|ai|密码学?|逆向|杂项|取证|二进制)\s*)?(?:附件题|静态附件题|动态题|附件|题目|挑战题|题)\s*$/i, '')
        .trim();
    if (!clean || clean.length < 2 || clean.length > 64 || isMetaBoardTopic(clean))
        return '';
    const cat = String(agentType ?? '').trim().toLowerCase();
    const catTag = ['pwn', 'crypto', 'reverse', 'misc', 'web', 'forensics', 'blockchain', 'ai'].includes(cat) ? cat : '';
    return catTag ? `[${catTag}] ${clean}` : clean;
}

/** 轻量读取 ZIP 中央目录文件名（零解压，毫秒级），便于未解压附件题直接识别内含 libc / ELF / chall.py */
function peekZipEntryNames(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b)
        return [];
    const names = [];
    let off = 0;
    while (off + 30 <= buf.length && names.length < 40) {
        if (buf[off] === 0x50 && buf[off + 1] === 0x4b && buf[off + 2] === 0x03 && buf[off + 3] === 0x04) {
            const nameLen = buf.readUInt16LE(off + 26);
            const extraLen = buf.readUInt16LE(off + 28);
            const compSize = buf.readUInt32LE(off + 18);
            if (off + 30 + nameLen <= buf.length && nameLen > 0 && nameLen < 260) {
                names.push(buf.subarray(off + 30, off + 30 + nameLen).toString('utf8'));
            }
            const step = 30 + nameLen + extraLen + compSize;
            if (step <= 30 || off + step > buf.length)
                break;
            off += step;
        }
        else {
            break;
        }
    }
    return names;
}

function detectExplicitCategory(text) {
    const s = String(text ?? '').trim();
    if (!s)
        return '';
    const head = s.split(/\r?\n/).slice(0, 3).join(' ').slice(0, 320);
    // 1) 强显式前缀或方括号标签：如 "解 Crypto 醒来后的旧计数" / "[Pwn] 门闩" / "类别：密码"
    const rules = [
        ['crypto', /(?:^|[\s\[【(（:：/])(?:crypto|cryptography|密码学?)(?=[\s\]】)）:：·\-—,/]|$)/i],
        ['pwn', /(?:^|[\s\[【(（:：/])(?:pwn|二进制利用|栈溢出|堆利用)(?=[\s\]】)）:：·\-—,/]|$)/i],
        ['reverse', /(?:^|[\s\[【(（:：/])(?:reverse|rev|逆向工程?)(?=[\s\]】)）:：·\-—,/]|$)/i],
        ['web', /(?:^|[\s\[【(（:：/])(?:web|web安全|web渗透)(?=[\s\]】)）:：·\-—,/]|$)/i],
        ['forensics', /(?:^|[\s\[【(（:：/])(?:forensics?|dfir|取证|内存取证|磁盘取证|流量取证)(?=[\s\]】)）:：·\-—,/]|$)/i],
        ['blockchain', /(?:^|[\s\[【(（:：/])(?:blockchain|smart\s*contract|区块链|合约)(?=[\s\]】)）:：·\-—,/]|$)/i],
        ['ai', /(?:^|[\s\[【(（:：/])(?:ai\/ml|llm\s*security|对抗样本|大模型安全)(?=[\s\]】)）:：·\-—,/]|$)/i],
        ['misc', /(?:^|[\s\[【(（:：/])(?:misc|杂项)(?=[\s\]】)）:：·\-—,/]|$)/i],
    ];
    const hits = [];
    for (const [cat, re] of rules) {
        const m = re.exec(head);
        if (m)
            hits.push({ cat, idx: m.index });
    }
    if (hits.length === 1)
        return hits[0].cat;
    // 若标题自身仅含一个显式类别，以标题优先
    if (hits.length > 1) {
        hits.sort((a, b) => a.idx - b.idx);
        return hits[0].cat;
    }
    return '';
}

/**
 * 2.6.60：基于任务标题显式类别 + 本地检材魔数/符号/源码特征自动校验并纠偏 CTF 子 Agent 品类。
 * 典型修复：
 * - "解 Crypto 醒来后的旧计数" 被误派给 forensics（取证员）→ 自动纠偏为 crypto（密码手）；
 * - "解 门闩 附件题"（含 ELF + libc/setvbuf/Dockerfile/pwn 特征）被误派给 misc（杂项手）→ 自动纠偏为 pwn（Pwn 手）；
 * - 纯加密算法脚本题被误派给 forensics/misc → crypto；纯二进制逆向题被误派给 misc → reverse。
 */
export function inferCtfSubagentType({ requestedType = '', description = '', prompt = '', cwd = '', isLocal = true } = {}) {
    const req = String(requestedType ?? '').trim().toLowerCase();
    if (!req || !CATEGORY_SPECIALIST_TYPES.has(req))
        return { type: req, changed: false, reason: '' };

    const isExploitCompat = (cat, requested) => requested === 'exploit' && (cat === 'pwn' || cat === 'web' || cat === 'reverse');

    // 1. 优先看 description 里的显式题型声明（例如 "解 Crypto 醒来后的旧计数" / "[Pwn] 门闩"）
    const explicitDesc = detectExplicitCategory(description);
    if (explicitDesc) {
        if (explicitDesc !== req && !isExploitCompat(explicitDesc, req)) {
            return { type: explicitDesc, changed: true, reason: `任务标题已明确标明类别 ${explicitDesc}` };
        }
        return { type: req, changed: false, reason: '' };
    }

    // 2. 次看 prompt 前 3 行的显式声明（如 "Category: Pwn" / "类别：Crypto"）
    const explicitPromptLine = prompt.split(/\r?\n/).slice(0, 4).find(l => /(?:category|类别|题型|方向)\s*[:：]/i.test(l));
    if (explicitPromptLine) {
        const explicitPrompt = detectExplicitCategory(explicitPromptLine);
        if (explicitPrompt && explicitPrompt !== req && !isExploitCompat(explicitPrompt, req)) {
            return { type: explicitPrompt, changed: true, reason: `题面已明确标明类别 ${explicitPrompt}` };
        }
    }

    // 3. 本地检材特征嗅探（仅当原角色是容易被盲派的 misc / forensics / solver，或显式检材强烈冲突时纠偏）
    if (!isLocal || !cwd)
        return { type: req, changed: false, reason: '' };

    const candidates = new Set();
    const pathTokens = [
        ...prompt.matchAll(/["'`]((?:[A-Za-z]:[\\/]|\/[a-zA-Z]\/|\.{1,2}[\\/])[^"'`\r\n|<>*?]+)["'`]/g),
        ...prompt.matchAll(/(?:[A-Za-z]:[\\/]|\/[a-zA-Z]\/|\.{1,2}[\\/])[^\s"'`<>|*?()]+/g),
        ...prompt.matchAll(/["'`]([^"'`\r\n]{2,200}\.[A-Za-z0-9]{1,8})["'`]/g),
    ];
    for (const m of pathTokens) {
        const resolved = normalizeCandidatePath(m[1] || m[0], cwd);
        if (resolved && fs.existsSync(resolved))
            candidates.add(resolved);
    }

    const files = [];
    const walkFiles = (dir, depth = 0) => {
        if (depth > 2 || files.length >= 24)
            return;
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        if (entries.length > 40)
            return;
        for (const e of entries) {
            if (e.name.startsWith('.') || GENERATED_SKIP_RE.test(e.name))
                continue;
            const full = path.join(dir, e.name);
            if (e.isFile()) files.push(full);
            else if (e.isDirectory() && depth < 2) walkFiles(full, depth + 1);
            if (files.length >= 24)
                return;
        }
    };
    for (const c of candidates) {
        try {
            const st = fs.statSync(c);
            if (st.isFile()) files.push(c);
            else if (st.isDirectory()) walkFiles(c, 0);
        }
        catch { }
    }
    const uniqFiles = [...new Set(files)].slice(0, 24);
    if (!uniqFiles.length)
        return { type: req, changed: false, reason: '' };

    const sig = {
        elf: false, peOrMacho: false, apkOrDex: false, bytecode: false,
        libc: false, pwnService: false, elfPwnIo: false,
        cryptoStrong: false, forensicsStrong: false, webStrong: false, stegoMedia: false,
    };

    const promptLow = `${description}\n${prompt}`.toLowerCase();
    const promptHasPwn = /\b(?:nc\s+[\w.-]+\s+\d+|pwntools|rop|ret2|canary|glibc|libc|stack\s*overflow|heap|use-after-free|uaf|format\s*string)\b|栈溢出|堆利用|格式化字符串|靶机端口/i.test(promptLow);
    const promptHasWeb = /\bhttps?:\/\/[^\s/]+/i.test(prompt) && !/github\.com|csdn\.net|bing\.com/i.test(prompt);

    for (const f of uniqFiles) {
        const base = path.basename(f).toLowerCase();
        const ext = path.extname(f).toLowerCase();
        if (/^(?:libc(?:[-.][\d.]+)?\.so(?:\.\d+)?|ld-(?:linux|musl)[^/\\]*\.so(?:\.\d+)?)$/.test(base))
            sig.libc = true;
        if (/\.(?:pcap|pcapng|vmdk|e01|vhd|vhdx|raw|vmem|dmp|evtx|pf)$/.test(ext) || /^(?:ntuser\.dat|sam|system|software)$/.test(base))
            sig.forensicsStrong = true;
        if (/\.(?:png|jpe?g|gif|bmp|wav|mp3|flac|mp4|avi|mkv|swf)$/.test(ext))
            sig.stegoMedia = true;
        if (/\.(?:pem|pub|der|crt)$/.test(ext))
            sig.cryptoStrong = true;
        if (/\.(?:apk|dex)$/.test(ext))
            sig.apkOrDex = true;
        if (/\.(?:pyc|beam|luac|wasm|class)$/.test(ext))
            sig.bytecode = true;
        if (/^(?:index\.php|app\.php|wp-config\.php|pom\.xml)$/.test(base))
            sig.webStrong = true;

        let head = null;
        try { head = readHeadSync(f, 16_384).buf; } catch { continue; }
        if (!head || head.length < 4)
            continue;

        // ZIP 内部目录名透视
        if (head[0] === 0x50 && head[1] === 0x4b && ext === '.zip') {
            for (const entry of peekZipEntryNames(head)) {
                const eb = path.basename(entry).toLowerCase();
                if (/^(?:libc(?:[-.][\d.]+)?\.so(?:\.\d+)?|ld-linux[^/]*\.so(?:\.\d+)?)$/.test(eb))
                    sig.libc = true;
                if (/^(?:dockerfile|xinetd\.conf|start\.sh|run\.sh)$/.test(eb))
                    sig.pwnService = true;
                if (/(?:^|\/)(?:pwn|vuln|bof|stack|heap|babystack|babyheap)(?:$|\.)/.test(entry.toLowerCase()))
                    sig.pwnService = true;
                if (/\.(?:pcap|pcapng|vmdk|e01|evtx|vmem|raw)$/.test(eb))
                    sig.forensicsStrong = true;
                if (/\.(?:pem|pub|sage)$/.test(eb) || /(?:rsa|aes|ecc|crypto|cipher|lcg|lfsr|prng|encrypt)/i.test(eb))
                    sig.cryptoStrong = true;
            }
            continue;
        }

        // ELF 识别与 Pwn 特征（libc / Dockerfile / setvbuf+alarm+read/gets/system）
        if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
            sig.elf = true;
            // 读取最多 128KB 扫描动态符号串
            let elfSample = head;
            try { elfSample = readHeadSync(f, 131_072).buf; } catch { }
            const ascii = elfSample.toString('latin1');
            const hasInitBuf = /\b(?:setvbuf|setbuf|alarm)\b/.test(ascii);
            const hasPwnSink = /\b(?:gets|read|fgets|scanf|__isoc99_scanf|strcpy|memcpy|system|execve|mprotect|seccomp|prctl|syscall)\b/.test(ascii);
            const hasMenuOrHeap = /\b(?:malloc|calloc|realloc|free)\b/.test(ascii) || /(?:choice|option|menu|note|chunk|edit|delete|show|add|welcome)/i.test(ascii);
            if ((hasInitBuf && hasPwnSink) || (hasPwnSink && hasMenuOrHeap && !/\b(?:rust_eh_personality|go\.buildid|Py_Initialize)\b/.test(ascii)))
                sig.elfPwnIo = true;
            continue;
        }

        // PE / Mach-O
        if ((head[0] === 0x4d && head[1] === 0x5a) || [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(head.readUInt32BE(0))) {
            sig.peOrMacho = true;
            continue;
        }

        // 文本/脚本源码特征（Dockerfile / Python / Sage / C / Output）
        if (/\.(?:py|sage|txt|c|cpp|h|sh|yml|yaml|conf|js|ts|php|go|rs|md)$/.test(ext) || /^(?:dockerfile|makefile|readme|chall|task|output|out|flag|nc|desc)$/i.test(base)) {
            const txt = head.toString('utf8');
            if (/^(?:dockerfile|xinetd|start\.sh|run\.sh)/i.test(base) && /\b(?:socat|xinetd|tcp-listen|pwn|chroot|ctf)\b/i.test(txt))
                sig.pwnService = true;
            if (/\b(?:from\s+flask\b|FastAPI\(|express\(\)|<\?php|app\.route\(|django\.|http\.ListenAndServe)\b/i.test(txt))
                sig.webStrong = true;
            const cryptoImport = /\b(?:Crypto\.Util\.number|from\s+Crypto\.|from\s+Cryptodome\.|getPrime|bytes_to_long|long_to_bytes|AES\.new|EllipticCurve|gmpy2|GF\(|Matrix\(|berlekamp|LFSR|LCG|MT19937|RSA|ECC|ECDSA|ChaCha20|SM4|XXTEA|CTR\b|CBC\b|ECB\b|GCM\b|nonce|counter)\b/.test(txt);
            const cryptoParams = (txt.match(/^\s*(?:n|p|q|e|d|c|ct|iv|key|nonce|hint|gift|pubkey|enc|cipher|modulus|state)\s*[:=]\s*(?:0x[0-9a-f]{12,}|\d{18,}|b?['"][0-9a-f]{24,}['"]|\[[\d,\s]{24,}\])/gim) ?? []).length;
            if ((cryptoImport && (cryptoParams >= 1 || /\b(?:encrypt|decrypt|pow\([^)]+,\s*[^)]+,\s*[^)]+\)|getPrime|AES\.new|EllipticCurve|LFSR|LCG)\b/.test(txt))) || cryptoParams >= 2)
                sig.cryptoStrong = true;
        }
    }

    const catchAll = req === 'misc' || req === 'forensics' || req === 'solver';
    // 判定优先级：Pwn > Forensics(真实取证镜像) > Crypto > Reverse > Web
    if (sig.elf && (sig.libc || sig.pwnService || sig.elfPwnIo || promptHasPwn)) {
        if (req !== 'pwn' && req !== 'exploit' && (catchAll || req === 'reverse'))
            return { type: 'pwn', changed: true, reason: '检测到 ELF 可执行文件及 Pwn 特征（libc / 服务配置 / setvbuf+交互式输入）' };
    }
    if (!sig.elf && sig.libc && sig.pwnService && catchAll) {
        return { type: 'pwn', changed: true, reason: '检测到压缩包/目录内含 libc 与 Pwn 服务配置' };
    }
    if (sig.cryptoStrong && !sig.forensicsStrong && !sig.stegoMedia && (req === 'forensics' || req === 'misc' || req === 'solver')) {
        return { type: 'crypto', changed: true, reason: '检测到密码学脚本/大整数参数/密钥特征' };
    }
    if ((sig.elf || sig.peOrMacho || sig.apkOrDex || sig.bytecode) && !sig.forensicsStrong && !sig.stegoMedia && (req === 'misc' || req === 'solver')) {
        return { type: 'reverse', changed: true, reason: '检测到可执行二进制/字节码文件，应交由逆向专家分析' };
    }
    if (sig.forensicsStrong && (req === 'misc' || req === 'crypto' || req === 'solver')) {
        return { type: 'forensics', changed: true, reason: '检测到磁盘/内存/流量/日志等标准取证检材' };
    }
    if ((sig.webStrong || promptHasWeb) && !sig.elf && !sig.forensicsStrong && (req === 'misc' || req === 'forensics' || req === 'solver')) {
        return { type: 'web', changed: true, reason: '检测到 Web 应用源码或 HTTP 靶机入口' };
    }

    return { type: req, changed: false, reason: '' };
}

export function categoryToolHint(category = '') {
    const c = String(category ?? '').trim().toLowerCase();
    if (/crypto|密码/.test(c))
        return 'CryptoSolve(action="rsa"|"symmetric"|"prng"|"lll"|"classical"), CyberDecode(alphabet/Salted__/Frequency-Rank), FastScan(action="xor")';
    if (/misc|杂项/.test(c))
        return 'StegoMedia(inspect/gif_frames/deshuffle/barcode/blind_watermark/spectrogram/waveform/sstv/pdf_stego/polyglot/stroke_render/NBT), CyberDecode(alphabet/FoYue/Frequency-Rank), FastScan(action="crc32"|"xor"), Pcap(action="usb_hid"|"webshell"|"covert"), qrtool, fq, OcrRead';
    if (/rev|reverse|逆向/.test(c))
        return 'BinaryTriage(ELF symbols+GOT / PE / .NET #US / APK+DEX+AXML / .pyc / Godot-PCK / Go-main + crypto/S-box & custom Base64 detector), CryptoSolve(action="symmetric", cipher="sm4"|"xxtea"|"xtea"|"tea"|"rc4"|"aes"|"des"), CyberDecode(alphabet=...), FastScan(action="xor"|"scan"), rizin, floss, diec, upx';
    if (/pwn|二进制/.test(c))
        return 'BinaryTriage(checksec + ELF function/GOT/string vaddr map + BuildID), Interactive(nc/gdb), FastScan(action="scan"), rizin';
    if (/forensic|dfir|取证|traffic|流量/.test(c))
        return 'Pcap(webshell/covert/usb_hid/overview/http/dns), Memory, Disk, StegoMedia(inspect/OLE2/GIF/.DS_Store/.git/XOR), FastScan(scan/timeline/ioc), fq, bstrings';
    if (/web/.test(c))
        return 'CyberDecode(JWT/Flask-session/PHP-serialize + jwt_claims forge), StegoMedia(inspect .git/index & .DS_Store), Pcap(action="webshell"), httpx, ffuf, sqlmap, nuclei';
    return 'FastScan, CyberDecode, StegoMedia, CryptoSolve, BinaryTriage';
}

const KNOWN_XOR_HEADERS = [
    { name: 'PNG', ext: 'png', off: 0, magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
    { name: 'ZIP/DOCX/APK', ext: 'zip', off: 0, magic: [0x50, 0x4b, 0x03, 0x04] },
    { name: 'PDF', ext: 'pdf', off: 0, magic: [0x25, 0x50, 0x44, 0x46, 0x2d] },
    { name: 'RIFF/WAV', ext: 'wav', off: 0, magic: [0x52, 0x49, 0x46, 0x46] },
    { name: 'MP4/M4A (ftyp)', ext: 'm4a', off: 4, magic: [0x66, 0x74, 0x79, 0x70] },
    { name: 'RAR', ext: 'rar', off: 0, magic: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] },
    { name: '7z', ext: '7z', off: 0, magic: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
    { name: 'OLE2 (.doc/.xls)', ext: 'doc', off: 0, magic: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] },
    { name: 'ELF', ext: 'elf', off: 0, magic: [0x7f, 0x45, 0x4c, 0x46] },
    { name: 'JPEG', ext: 'jpg', off: 0, magic: [0xff, 0xd8, 0xff, 0xe0] },
    { name: 'JPEG (Exif)', ext: 'jpg', off: 0, magic: [0xff, 0xd8, 0xff, 0xe1] },
    { name: 'SQLite3', ext: 'sqlite', off: 0, magic: [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66] },
];

export function detectSingleByteXorHeader(head) {
    if (!Buffer.isBuffer(head) || head.length < 16) return null;
    for (const sig of KNOWN_XOR_HEADERS) {
        if (head.length < sig.off + sig.magic.length + 4) continue;
        const key = head[sig.off] ^ sig.magic[0];
        if (key === 0) continue;
        let ok = true;
        for (let i = 1; i < sig.magic.length; i++) {
            if ((head[sig.off + i] ^ key) !== sig.magic[i]) { ok = false; break; }
        }
        if (!ok) continue;
        if (sig.name === 'MP4/M4A (ftyp)') {
            const boxLen = ((head[0] ^ key) << 24 | (head[1] ^ key) << 16 | (head[2] ^ key) << 8 | (head[3] ^ key)) >>> 0;
            if (boxLen < 12 || boxLen > 128) continue;
        }
        if (sig.name === 'RIFF/WAV') {
            const w = [head[8] ^ key, head[9] ^ key, head[10] ^ key, head[11] ^ key];
            if (String.fromCharCode(...w) !== 'WAVE' && String.fromCharCode(...w) !== 'AVI ') continue;
        }
        if (sig.name === 'ZIP/DOCX/APK') {
            const ver = (head[4] ^ key) | ((head[5] ^ key) << 8);
            if (ver === 0 || ver > 100) continue;
        }
        if (sig.name === 'ELF') {
            const cls = head[4] ^ key, endian = head[5] ^ key;
            if ((cls !== 1 && cls !== 2) || (endian !== 1 && endian !== 2)) continue;
        }
        return { key, keyHex: `0x${key.toString(16).padStart(2, '0')}`, format: sig.name, ext: sig.ext };
    }
    return null;
}

function readHeadSync(filePath, maxBytes = 262_144) {
    const fd = fs.openSync(filePath, 'r');
    try {
        const st = fs.fstatSync(fd);
        const len = Math.min(st.size, maxBytes);
        const buf = Buffer.allocUnsafe(len);
        const n = fs.readSync(fd, buf, 0, len, 0);
        return { buf: buf.subarray(0, n), totalSize: st.size };
    }
    finally {
        fs.closeSync(fd);
    }
}

function detectPcapLinkType(head) {
    if (head.length < 24) return null;
    const magicBE = head.readUInt32BE(0);
    // Classic pcap LE (d4 c3 b2 a1 or 4d 3c b2 a1) / BE (a1 b2 c3 d4 or a1 b2 3c 4d)
    if (magicBE === 0xd4c3b2a1 || magicBE === 0x4d3cb2a1) {
        return { format: 'PCAP', linkType: head.readUInt32LE(20) };
    }
    if (magicBE === 0xa1b2c3d4 || magicBE === 0xa1b23c4d) {
        return { format: 'PCAP', linkType: head.readUInt32BE(20) };
    }
    // PCAPNG Section Header Block (0x0a0d0d0a)
    if (magicBE === 0x0a0d0d0a && head.length >= 48) {
        const le = head.readUInt32LE(8) === 0x1a2b3c4d;
        let off = le ? head.readUInt32LE(4) : head.readUInt32BE(4);
        if (off >= 28 && off + 20 <= head.length) {
            const btype = le ? head.readUInt32LE(off) : head.readUInt32BE(off);
            if (btype === 1) {
                const lt = le ? head.readUInt16LE(off + 8) : head.readUInt16BE(off + 8);
                return { format: 'PCAPNG', linkType: lt };
            }
        }
        return { format: 'PCAPNG', linkType: -1 };
    }
    return null;
}

/**
 * 对单个本地挑战文件做零子进程毫秒级特征分诊，返回一句精准的发现 + 工具调用建议。
 */
/** 2.6.75：纯 Node 解析 WebAssembly (.wasm) 头部与导出符号（零外部依赖，安全防截断） */
export function inspectWasmHeader(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
    if (buf[0] !== 0x00 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) return null;
    const version = buf.readUInt32LE(4);
    const readUleb = (pos, end) => {
        let val = 0, shift = 0, p = pos;
        while (p < end && shift < 35) {
            const b = buf[p++];
            val += (b & 0x7f) * (2 ** shift);
            if (!(b & 0x80)) return { val, next: p };
            shift += 7;
        }
        return null;
    };
    let pos = 8;
    let imports = 0, funcs = 0, dataSegs = 0;
    const exports = [];
    const customSections = [];
    let guard = 0;
    while (pos < buf.length && guard++ < 64) {
        const secId = buf[pos++];
        const lenR = readUleb(pos, buf.length);
        if (!lenR || lenR.val < 0) break;
        const secStart = lenR.next;
        const secEnd = Math.min(buf.length, secStart + lenR.val);
        if (secId === 0 && secStart < secEnd) {
            const nl = readUleb(secStart, secEnd);
            if (nl && nl.next + nl.val <= secEnd && customSections.length < 6) {
                const nm = buf.subarray(nl.next, nl.next + nl.val).toString('utf8').replace(/[^\x20-\x7e]/g, '');
                if (nm) customSections.push(nm);
            }
        }
        else if (secId === 2) {
            const c = readUleb(secStart, secEnd);
            if (c) imports = c.val;
        }
        else if (secId === 3) {
            const c = readUleb(secStart, secEnd);
            if (c) funcs = c.val;
        }
        else if (secId === 7) {
            const c = readUleb(secStart, secEnd);
            if (c) {
                let p = c.next;
                const total = Math.min(c.val, 64);
                for (let i = 0; i < total && p < secEnd; i++) {
                    const nl = readUleb(p, secEnd);
                    if (!nl || nl.next + nl.val + 1 > secEnd) break;
                    const nm = buf.subarray(nl.next, nl.next + nl.val).toString('utf8').replace(/[^\x20-\x7e]/g, '');
                    const kind = buf[nl.next + nl.val];
                    const idxR = readUleb(nl.next + nl.val + 1, secEnd);
                    if (!idxR) break;
                    p = idxR.next;
                    if (nm && exports.length < 8) {
                        exports.push(kind === 0 ? `${nm}()` : nm);
                    }
                }
            }
        }
        else if (secId === 11) {
            const c = readUleb(secStart, secEnd);
            if (c) dataSegs = c.val;
        }
        if (secStart + lenR.val > buf.length) break;
        pos = secStart + lenR.val;
    }
    return { version, imports, funcs, dataSegs, exports, customSections };
}

const SAPPER_KB_SIGNAL_RE = /\b(?:cve-\d{4}-\d{4,}|ghsa-[a-z0-9-]+|ssti|jinja2|twig|freemarker|thymeleaf|spel|fastjson|log4j|shiro|xxl-?job|jackson|hessian|commons-?collections|redis|spring|actuator|reportlab|webpack|dom\s*clobbering|gitmodules|kerberos|as-?rep|dcsync|ntlm|smb|ldap|winrm|suid|sudo|polkit|docker|kubernetes|k8s|sqli|sql\s*injection|ssrf|xxe|deserializ\w*|pickle|phar|jwt|oauth|google\s*drive|graphql|prototype\s*pollution|lfi|rfi|struts|weblogic|solr|jenkins|gitlab|tomcat|nginx|php|next\.?js|memcached|mongodb|postgres|mysql|ret2libc|tcache|fastbin|house\s+of|format\s*string|shellcode|turbofan|maglev|frida|solidity|web3|reentrancy|flash\s*loan|erc-?4626|policy\s*puppetry|jailbreak|nosql|crlf|cors|csp|xss|csrf|race\s*condition|idor|bola|zip\s*slip|symlink|icp)\b|提权|不出网|内网|横向|逃逸|反序列化|绕过|注入|内存马|伪造|越权|符号链接|软链|重入|闪电贷|备案/gi;

/** 2.6.75：零开销匹配内置 sapper-kb 离线实战卡（不消耗 Token / 不联网） */
export function matchSapperKbHints({ prompt = '', fileNames = [], bullets = [], limit = 3 } = {}) {
    const corpus = `${prompt}\n${(fileNames || []).join(' ')}\n${(bullets || []).join('\n')}`.slice(0, 6000);
    const hitsRaw = corpus.match(SAPPER_KB_SIGNAL_RE);
    if (!hitsRaw || !hitsRaw.length) return [];
    const signals = [...new Set(hitsRaw.map(s => s.trim().toLowerCase()))].slice(0, 6);
    if (!signals.length) return [];
    try {
        const best = new Map();
        for (const sig of signals) {
            for (const row of searchKb(sig, { limit: 2 })) {
                if ((row.score ?? 0) < 0.85) continue;
                const prev = best.get(row.id);
                if (!prev || row.score > prev.score) best.set(row.id, row);
            }
        }
        return [...best.values()]
            .sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id))
            .slice(0, Math.max(1, Math.min(5, limit)));
    }
    catch {
        return [];
    }
}

export function autoTriageFile(filePath) {
    let st;
    try {
        st = fs.statSync(filePath);
    }
    catch {
        return null;
    }
    if (!st.isFile() || st.size === 0)
        return null;

    const base = path.basename(filePath);
    const ext = path.extname(base).toLowerCase();
    const { buf: head, totalSize } = readHeadSync(filePath, st.size <= 8 * 1024 * 1024 ? st.size : 262_144);
    if (head.length < 4)
        return `${base} (${totalSize}B): tiny raw file`;

    // 0. Git LFS Pointer check BEFORE any extension routing (catches 132-byte .apk / .tar.xz / .zip pointers!)
    if (totalSize <= 512 && head.subarray(0, 35).toString('ascii').startsWith('version https://git-lfs.github.com/')) {
        const ptrText = head.toString('utf8');
        const oid = ptrText.match(/oid sha256:([0-9a-f]{64})/i)?.[1] || '';
        const realSz = ptrText.match(/size (\d+)/i)?.[1] || '?';
        return `${base} [Git LFS Pointer, ${totalSize}B → real size=${realSz}B${oid ? `, oid=${oid.slice(0, 12)}…` : ''}]: **GIT LFS POINTER (real binary was NOT packaged!)** → do NOT unzip/decompile this pointer; fetch the LFS blob or source/writeup from the challenge's official GitHub repo (\`gitlfs_pointer_recover.py\` / \`ctf_official_repo_flag_grep.py\`)!`;
    }

    // 1. PCAP / PCAPNG (check USB HID vs HTTP Webshell vs Network!)
    const pcap = detectPcapLinkType(head);
    if (pcap) {
        const isUsb = [189, 220, 249].includes(pcap.linkType);
        if (isUsb) {
            return `${base} [${pcap.format} · USB linkType=${pcap.linkType}, ${totalSize}B]: **USB HID keyboard/mouse traffic detected** → call \`Pcap(action="usb_hid", file="${filePath}")\` first (pure Node, no tshark needed)!`;
        }
        const headAscii = head.toString('latin1');
        if (/POST\s+\S+\.(?:php|jsp|jspx|asp|aspx)\b|@ini_set|e45e329feb5d925b/i.test(headAscii)) {
            return `${base} [${pcap.format}, ${totalSize}B]: **HTTP Webshell traffic signatures detected** → call \`Pcap(action="webshell", file="${filePath}")\` first (pure-Node AntSword/Behinder/Godzilla/Chopper auto-decryptor, zero tshark needed)!`;
        }
        return `${base} [${pcap.format}, ${totalSize}B]: network capture → call \`Pcap(action="carve", file="${filePath}")\` (pure-Node HTTP/FTP-DATA/SMTP/TFTP/SMB2 file & credential + NTLMSSP/TLS SNI carver, zero tshark needed!), \`Pcap(action="webshell", file="${filePath}")\`, or \`Pcap(action="overview", file="${filePath}")\`.`;
    }

    // 2. PNG/APNG / JPEG / GIF / BMP / WAV / PDF / OLE2 / .git/index / .DS_Store / NBT / ZIP via StegoMedia (when <= 8MB full buffer is already in `head`)
    const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
    const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    const isGif = head.length >= 14 && (head.subarray(0, 6).toString('ascii') === 'GIF87a' || head.subarray(0, 6).toString('ascii') === 'GIF89a');
    const isBmp = head[0] === 0x42 && head[1] === 0x4d && (ext === '.bmp' || ext === '.dib' || head.length >= 54);
    const isWav = head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WAVE';
    const isPdf = head.length >= 8 && head.subarray(0, 5).toString('ascii') === '%PDF-';
    const isZip = head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05);
    const isRar = head.length >= 7 && head.subarray(0, 6).toString('hex') === '526172211a07';
    const is7z = head.length >= 32 && head.subarray(0, 6).toString('hex') === '377abcaf271c';
    const isOle2 = head.length >= 8 && head.readUInt32BE(0) === 0xd0cf11e0 && head.readUInt32BE(4) === 0xa1b11ae1;
    const isGitIdx = head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'DIRC';
    const isDsStore = head.length >= 36 && head.readUInt32BE(0) === 1 && head.subarray(4, 8).toString('ascii') === 'Bud1';
    const isNbt = ext === '.nbt' || ext === '.schematic' || (ext === '.dat' && !isLikelyRegf(head) && ((head[0] === 0x1f && head[1] === 0x8b) || head[0] === 0x0a));

    // 2.6.76：防御性检测 .gitmodules 尾部 CR (\r) 与穿越路径（CVE-2025-48384）
    if (base.toLowerCase() === '.gitmodules' && totalSize <= 1024 * 1024) {
        const rawStr = head.toString('latin1');
        const flags = [];
        if (/\r(?!\n)|path\s*=[^\n]*\r/i.test(rawStr)) flags.push('**trailing CR (0x0D) detected — CVE-2025-48384 risk!**');
        else if (head.includes(0x0d)) flags.push('CRLF line endings (verify git >= 2.49.1 / 2.50.1 for CVE-2025-48384)');
        if (/path\s*=\s*[^\r\n]*(?:\.\.[\\/]|[\\/]\.git\b)/i.test(rawStr)) flags.push('**suspicious submodule path traversal / .git target**');
        if (flags.length) {
            return `${base} [Git Submodules Security Check, ${totalSize}B]: ${flags.join(' | ')} → do NOT run \`git clone --recursive\` on untrusted repos before auditing symlinks (\`git ls-files -s | grep ^120000\`, see \`kb064\`)!`;
        }
    }

    // 2.6.75：WebAssembly (.wasm) 零依赖头部与导出符号分诊
    const wasm = inspectWasmHeader(head);
    if (wasm) {
        const bits = [`v${wasm.version}`, `${wasm.funcs} funcs`, `${wasm.imports} imports`];
        if (wasm.dataSegs) bits.push(`${wasm.dataSegs} data segs`);
        if (wasm.exports.length) bits.push(`exports: ${wasm.exports.slice(0, 6).join(', ')}`);
        if (wasm.customSections.length) bits.push(`custom: ${wasm.customSections.slice(0, 3).join(', ')}`);
        return `${base} [WebAssembly · ${bits.join(' | ')}, ${(totalSize / 1024).toFixed(1)}KB]: **WASM binary detected** → disassemble with \`wasm2wat\` / \`wasm-decompile\` (wabt) or inspect JS glue + data segments for flag verifier logic!`;
    }

    // 2.6.72：独立 Android Dalvik .dex 字节码文件首轮自动分诊（引导内置 java-decompiler MCP，禁止开 jadx-gui）
    if (isDexBuffer(head) && totalSize <= 64 * 1024 * 1024) {
        try {
            const info = inspectJar(filePath, { limit: 10 });
            const audit = auditJarSinks(filePath, { limit: 8 });
            const bits = [`${info.appClassCount} app classes`];
            if (info.nativeMethodCount) bits.push(`${info.nativeMethodCount} JNI native methods`);
            const flagHit = audit.flagsAndSecrets?.find(x => x.kind === 'flag-pattern');
            if (flagHit) bits.push(`**FLAG PATTERN=${flagHit.value}**`);
            return `${base} [${info.dexVersion} · ${bits.join(' | ')}, ${(totalSize / 1024).toFixed(1)}KB]: **use built-in \`java-decompiler\` MCP FIRST** (\`jar_audit_sinks\` / \`jar_search\` / \`jar_decompile\` on \`"${filePath}"\`) — do NOT launch \`jadx\` / \`jadx-gui\`!`;
        }
        catch { }
    }

    // 2.6.71：Java JAR / WAR / EAR 归档自动首轮分诊（引导直调内置 java-decompiler MCP，禁止开 jadx-gui）
    if (isZip && (ext === '.jar' || ext === '.war' || ext === '.ear') && totalSize <= 80 * 1024 * 1024) {
        try {
            const info = inspectJar(filePath, { limit: 12 });
            const audit = auditJarSinks(filePath, { limit: 8 });
            const mainCls = info.manifest?.['Start-Class'] || info.manifest?.['Main-Class'] || info.classes?.[0]?.className || '';
            const bits = [];
            if (mainCls) bits.push(`entry=${mainCls}`);
            if (audit.routeCount) bits.push(`${audit.routeCount} route(s)`);
            if (audit.sinks?.length) bits.push(`sinks: ${[...new Set(audit.sinks.map(s => s.category))].slice(0, 3).join(', ')}`);
            if (audit.notableDeps?.length) bits.push(`deps: ${audit.notableDeps.map(d => d.jar).slice(0, 3).join(', ')}`);
            const flagHit = audit.flagsAndSecrets?.find(x => x.kind === 'flag-pattern');
            if (flagHit) bits.push(`**FLAG PATTERN=${flagHit.value}**`);
            const detail = bits.length ? ` (${bits.join(' | ')})` : '';
            return `${base} [${info.kind.toUpperCase()} · ${info.appClassCount} app classes, ${(totalSize / 1024).toFixed(1)}KB]${detail}: **use built-in \`java-decompiler\` MCP FIRST** (\`jar_audit_sinks\` / \`jar_search\` / \`jar_decompile\` / \`jar_read_resource\` on \`"${filePath}"\`, engine=${info.decompilerEngine}) — do NOT launch \`jadx\` / \`jadx-gui\`!`;
        }
        catch { }
    }

    if ((isPng || isJpeg || isGif || isBmp || isWav || isPdf || isOle2 || isGitIdx || isDsStore || isNbt || isRar || is7z || (isZip && ext !== '.apk' && ext !== '.jar' && ext !== '.war' && ext !== '.ear' && ext !== '.docx' && ext !== '.xlsx' && ext !== '.pptx')) && head.length === totalSize) {
        try {
            const r = analyzeStegoMedia(head, { filePath });
            if (isJpeg) {
                const notes = [];
                if (r.flags?.length) notes.push(`**extracted flag (${r.flags[0]})**!`);
                if (r.exifThumbnail) notes.push(`**embedded EXIF secondary JPEG thumbnail (${r.exifThumbnail.bytes}B)** → call \`StegoMedia(path="${filePath}", repair_out="exif_thumb.jpg")\` then \`Read\`!`);
                if (r.trailingBytes > 0) notes.push(`**${r.trailingBytes}B appended after JPEG EOI** → call \`StegoMedia(path="${filePath}", action="polyglot", out_dir="./carved")\`!`);
                if (r.metadata?.length) notes.push(`EXIF/COM metadata (${r.metadata.map(m => m.key).slice(0, 3).join(', ')}) → call \`StegoMedia(path="${filePath}")\``);
                return `${base} [JPEG ${r.dimensions ? `${r.dimensions.width}×${r.dimensions.height}` : ''}, ${totalSize}B]: ${notes.join(' | ') || `clean JPEG; check \`StegoMedia(path="${filePath}")\`, \`qrtool decode\`, or \`Read\``}`;
            }
            if (isGif) {
                const fl = r.flags?.length ? ` **decoded flag (${r.flags[0]})**!` : '';
                const tNote = r.timingCandidates?.length ? ` **delay/luminance bitstream hit (${r.timingCandidates[0].channel})**;` : '';
                const fNote = r.frameCount >= 2 ? ` call \`StegoMedia(path="${filePath}", action="gif_frames", out_png="gif_montage.png")\` to render composite & frame grid!` : ` call \`StegoMedia(path="${filePath}")\`!`;
                return `${base} [${r.format} ${r.dimensions?.width}×${r.dimensions?.height}, ${r.frameCount} frame(s), ${totalSize}B]:${fl}${tNote}${fNote}`;
            }
            if (isGitIdx) {
                return `${base} [${r.format} (${r.entryCount} staged files), ${totalSize}B]: **leaked .git/index detected** → call \`StegoMedia(path="${filePath}")\` to list all tracked filenames & \`.git/objects/xx/yyyy\` SHA-1 paths!`;
            }
            if (isDsStore) {
                return `${base} [macOS .DS_Store (${r.discoveredFiles?.length ?? 0} entries), ${totalSize}B]: **leaked .DS_Store B-tree** → call \`StegoMedia(path="${filePath}")\` to dump hidden filenames & Spotlight comments!`;
            }
            if (r.format === 'NBT') {
                const fl = r.flags?.length ? ` **flag hit (${r.flags[0]})**!` : '';
                return `${base} [Minecraft/Binary NBT (${r.nodeCount} tags), ${totalSize}B]:${fl} call \`StegoMedia(path="${filePath}")\` to inspect all TAG_String / Sign / Command / IntArray entries!`;
            }
            if (isOle2) {
                const flagHit = r.flags?.length ? ` **extracted flag (${r.flags[0]})**!` : '';
                const b64Hit = r.oleStreams?.some(s => s.base64Candidates?.length) ? ' **embedded Base64 stream(s) found across WordDocument/SummaryInformation** →' : ' →';
                return `${base} [OLE2 Compound Doc (${r.oleStreams?.length ?? 0} streams), ${totalSize}B]:${flagHit}${b64Hit} call \`StegoMedia(path="${filePath}")\` (and \`CyberDecode\` on extracted text)!`;
            }
            if (isPng) {
                const notes = [];
                if (r.apng?.hiddenFrameCount > 0) {
                    notes.push(`**Animated PNG (APNG) with ${r.apng.hiddenFrameCount} hidden fdAT frame(s)** → call \`StegoMedia(path="${filePath}", out_dir="./apng_frames")\` then \`Read\` extracted frames!`);
                }
                if (r.ihdr && !r.ihdr.crcOk) {
                    const rec = r.ihdr.recovered ? `${r.ihdr.recovered.width}×${r.ihdr.recovered.height}` : 'tampered';
                    notes.push(`**IHDR CRC32 MISMATCH (true dimensions: ${rec})** → call \`StegoMedia(path="${filePath}", repair_out="repaired.png")\` then \`Read\`/\`OcrRead\`!`);
                }
                if (r.rawPixelContainer)
                    notes.push(`**PNG raw pixel bytes ARE a ${r.rawPixelContainer.kind} (${r.rawPixelContainer.channel})** → call \`StegoMedia(path="${filePath}", repair_out="raw_pixels.${r.rawPixelContainer.ext}")\`!`);
                if (r.shuffleHint)
                    notes.push(`**${r.shuffleHint}** → call \`StegoMedia(path="${filePath}", action="deshuffle", out_png="aligned.png")\` then \`Read\`!`);
                if (r.lsbHits?.length)
                    notes.push(`**LSB payload detected (${r.lsbHits[0].channel}: ${r.lsbHits[0].kind})** → call \`StegoMedia(path="${filePath}")\`!`);
                if (r.anomalies?.some(a => /trailing/i.test(a)))
                    notes.push(`**Trailing data after IEND** → call \`StegoMedia(path="${filePath}", action="polyglot", out_dir="./carved")\`!`);
                if (r.metadata?.length)
                    notes.push(`embedded chunk text (${r.metadata.map(m => m.key).slice(0, 3).join(',')}) → call \`StegoMedia(path="${filePath}")\``);
                if (!notes.length && /barcod/i.test(base))
                    notes.push(`1D barcode candidate → call \`StegoMedia(path="${filePath}", action="barcode")\` or \`qrtool decode\``);
                else if (!notes.length && /qr|code|bar/i.test(base))
                    notes.push(`QR/barcode candidate → run \`qrtool decode "${filePath}"\` or \`StegoMedia(path="${filePath}", action="barcode")\``);
                return `${base} [PNG ${r.ihdr?.width}×${r.ihdr?.height}, ${totalSize}B]: ${notes.join(' | ') || `clean PNG; check \`StegoMedia(path="${filePath}")\`, \`action="deshuffle"\` (if vertical/horizontal stripe noise), \`action="barcode"\`, \`action="blind_watermark"\` (pass \`path2\` if dual-image!), \`qrtool decode\`, or \`Read\``}`;
            }
            if (isBmp) {
                const hit = r.lsbHits?.length ? `**LSB payload hit (${r.lsbHits[0].channel})** → call \`StegoMedia(path="${filePath}")\`!` : `check \`StegoMedia(path="${filePath}")\` or \`StegoMedia(action="blind_watermark")\``;
                return `${base} [BMP ${r.dimensions?.width}×${r.dimensions?.height}, ${totalSize}B]: ${hit}`;
            }
            if (isWav) {
                const notes = [];
                if (r.dtmfDecoded?.digits)
                    notes.push(`**DTMF touch-tone digits detected ("${r.dtmfDecoded.digits.slice(0, 32)}")** → call \`StegoMedia(path="${filePath}")\`!`);
                if (r.morseDecoded?.plaintext)
                    notes.push(`**CW Audio Morse detected** → call \`StegoMedia(path="${filePath}")\` to extract plaintext!`);
                if (r.lsbHits?.length)
                    notes.push(`**WAV PCM LSB payload detected** → call \`StegoMedia(path="${filePath}")\`!`);
                const sstvHint = totalSize > 200_000 || /sstv|robot|martin|scottie/i.test(base)
                    ? `, or decode SSTV via \`StegoMedia(path="${filePath}", action="sstv", out_png="sstv.png")\``
                    : '';
                notes.push(`render STFT spectrogram via \`StegoMedia(path="${filePath}", action="spectrogram", out_png="spec.png")\` / waveform OOK via \`action="waveform"\`${sstvHint}`);
                return `${base} [WAV ${r.audio?.sampleRate}Hz ${r.audio?.bitsPerSample}-bit, ${totalSize}B]: ${notes.join(' | ')}`;
            }
            if (isPdf) {
                const hiddenHint = r.hiddenTexts?.length
                    ? `**PDF hidden/invisible text detected (${r.hiddenTexts[0].reason})** → call \`StegoMedia(path="${filePath}", action="pdf_stego")\` immediately!`
                    : r.whitespaceCandidates?.length
                        ? `**PDF trailing whitespace stego detected** → call \`StegoMedia(path="${filePath}", action="pdf_stego")\`!`
                        : `audit hidden layers/streams via \`StegoMedia(path="${filePath}", action="pdf_stego")\``;
                return `${base} [PDF ${r.streamCount} streams, ${totalSize}B]: ${hiddenHint}`;
            }
            if (isZip) {
                const hasPseudo = r.entries?.some(e => e.pseudoEncrypted);
                const smallCrc = r.entries?.filter(e => e.uncompSize > 0 && e.uncompSize <= 7) ?? [];
                const schemes = [...new Set((r.entries ?? []).map(e => e.encryptionScheme))];
                if (hasPseudo) {
                    return `${base} [ZIP ${r.entryCount} entries]: **PSEUDO-ENCRYPTED ZIP DETECTED** → call \`StegoMedia(path="${filePath}", repair_out="unmasked.zip")\` immediately (do NOT brute-force)!`;
                }
                if (r.crackedPassword) {
                    const fl = r.flags?.length ? ` **flag=${r.flags[0]}**!` : '';
                    return `${base} [ZIP ${r.entryCount} entries, ZipCrypto]: **PASSWORD CRACKED INSTANTLY ("${r.crackedPassword}")**${fl} → call \`StegoMedia(path="${filePath}", repair_out="decrypted.zip")\`!`;
                }
                if (smallCrc.length > 0 && schemes.some(s => s !== 'none')) {
                    return `${base} [ZIP ${r.entryCount} entries, ${schemes.join('/')}]: **${smallCrc.length} small <=7B encrypted entries** → solve directly in ms via \`FastScan(action="crc32", path="${filePath}")\`!`;
                }
                const chk = r.entries?.find(e => e.zipCryptoCheckByte)?.zipCryptoCheckByte;
                return `${base} [ZIP ${r.entryCount} entries, scheme=${schemes.join('/') || 'none'}${chk ? `, checkByte=${chk}` : ''}]: inspect via \`StegoMedia(path="${filePath}")\`.`;
            }
            if (isRar) {
                const hasPseudo = r.entries?.some(e => e.pseudoEncrypted) || r.anomalies?.some(a => /Pseudo-Encryption/i.test(a));
                const fl = r.flags?.length ? ` **flag=${r.flags[0]}**!` : '';
                if (hasPseudo) {
                    return `${base} [${r.format} ${r.entryCount} entries]:${fl} **PSEUDO-ENCRYPTED ${r.format} DETECTED** → call \`StegoMedia(path="${filePath}", repair_out="unmasked.rar")\` immediately (do NOT brute-force)!`;
                }
                return `${base} [${r.format} ${r.entryCount} entries]:${fl} inspect member headers & comments via \`StegoMedia(path="${filePath}")\`.`;
            }
            if (is7z) {
                const fl = r.flags?.length ? ` **flag=${r.flags[0]}**!` : '';
                const crcNote = !r.startCrcOk ? ' **StartHeader CRC32 MISMATCH**;' : '';
                return `${base} [${r.format} (${r.headerMode}${r.codecs?.length ? `, ${r.codecs.join('/')}` : ''})]:${fl}${crcNote} inspect via \`StegoMedia(path="${filePath}")\` or \`7z l -slt "${filePath}"\`.`;
            }
        }
        catch { }
    }

    // 3. JPEG (check corruption, 8BIM, and EOI polyglot trailing data!)
    if (head[0] === 0xff && head[1] === 0xd8) {
        if (head.length === totalSize) {
            const integ = inspectImageIntegrity(head, 'image/jpeg');
            if (!integ.ok) {
                return `${base} [Corrupted/Tampered JPEG, ${totalSize}B]: ${integ.reason} → inspect via \`StegoMedia(path="${filePath}", action="polyglot")\` / \`hexyl\` / \`fq\`.`;
            }
            const poly = carvePolyglot(head);
            if (poly.findings.length || poly.carvedFiles.length || integ.trailingBytes) {
                return `${base} [Polyglot JPEG ${integ.width}×${integ.height}, ${totalSize}B]: **hidden data (${poly.findings.map(f => f.kind).slice(0, 3).join(', ')})** → call \`StegoMedia(path="${filePath}", action="polyglot", out_dir="./carved")\` and \`fq\`!`;
            }
            if (/qr|bar/i.test(base)) {
                return `${base} [JPEG ${integ.width}×${integ.height}]: run \`qrtool decode "${filePath}"\` or \`OcrRead\`.`;
            }
        }
        return `${base} [JPEG, ${totalSize}B]: check \`StegoMedia(path="${filePath}", action="polyglot")\` if hidden container suspected.`;
    }

    // 4. ELF / PE / Mach-O / APK / Godot .pck / Python .pyc binaries
    const isElf = head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46;
    const isPe = head[0] === 0x4d && head[1] === 0x5a && head.length >= 0x44;
    const isMacho = [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(head.readUInt32BE(0));
    const isGodotPck = head.subarray(0, 4).toString('ascii') === 'GDPC';
    const isWasm = head[0] === 0x00 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d;
    const isGguf = head.subarray(0, 4).toString('ascii') === 'GGUF';
    const isNumpy = (head.length >= 12 && head[0] === 0x93 && head.subarray(1, 6).toString('ascii') === 'NUMPY') || ext === '.npz';
    const isSafeTens = ext === '.safetensors' || isLikelySafeTensors(head, totalSize);
    const isPyc = ext === '.pyc' || (head.length >= 24 && head[2] === 0x0d && head[3] === 0x0a && [16, 12, 8].some(o => o < head.length && (head[o] & 0x7f) === 0x63));
    const isPkl = ['.pkl', '.pickle', '.pt', '.pth'].includes(ext) || isLikelyPickleBuffer(head);
    const isRegf = isLikelyRegf(head);
    const isLnk = isLikelyLnk(head);
    const isEvtx = isLikelyEvtx(head);
    const isPf = isLikelyPrefetch(head);
    const isBeam = isLikelyBeamBuffer(head);
    const isLua = isLikelyLuaBytecode(head);
    if (isElf || isPe || isMacho || isGodotPck || isWasm || isGguf || isNumpy || isSafeTens || isPyc || isPkl || isRegf || isLnk || isEvtx || isPf || isBeam || isLua || ext === '.apk') {
        try {
            let tailBuf = null;
            if ((isElf || isPe) && totalSize > head.length) {
                const fd = fs.openSync(filePath, 'r');
                try {
                    const tl = Math.min(65536, totalSize - head.length);
                    tailBuf = Buffer.allocUnsafe(tl);
                    const n = fs.readSync(fd, tailBuf, 0, tl, totalSize - tl);
                    tailBuf = tailBuf.subarray(0, n);
                    if (totalSize >= 16 && tailBuf.length >= 12 && tailBuf.subarray(tailBuf.length - 4).toString('ascii') === 'GDPC') {
                        const pckSz = Number(tailBuf.readBigUInt64LE(tailBuf.length - 12));
                        const pckOff = totalSize - 12 - pckSz;
                        if (pckOff >= head.length && pckSz > 96 && pckSz <= totalSize) {
                            const gProbe = Buffer.allocUnsafe(Math.min(4096, totalSize - pckOff));
                            const gn = fs.readSync(fd, gProbe, 0, gProbe.length, pckOff);
                            tailBuf = gProbe.subarray(0, gn);
                        }
                    }
                }
                finally { try { fs.closeSync(fd); } catch { } }
            }
            const rep = triageBinaryBuffer(head, { totalSize, sha256: '', tailBuf });
            if (rep && rep.format !== 'Unknown / Raw Binary') {
                if (isGodotPck || rep.godotPck) {
                    const gp = rep.godotPck;
                    return `${base} [${rep.format}${gp ? ` · Godot ${gp.godotVersion} PCK (${gp.declaredFiles} files @ ${gp.pckOffset})` : ''}, ${totalSize}B]: **Godot Engine resource pack detected** → call \`BinaryTriage(path="${filePath}", extract_dir="./pck_out")\` FIRST to extract all \`.gd\`/\`.gdc\`/\`.tscn\` files and auto-reverse small-integer SHA256/MD5 tables!`;
                }
                if (rep.pyinstallerArchive) {
                    const pyi = rep.pyinstallerArchive;
                    const fl = pyi.flagHits?.length ? ` **flag=${pyi.flagHits[0]}**!` : '';
                    return `${base} [${rep.format} · PyInstaller Python ${pyi.pythonVersion} (${pyi.tocEntries} TOC entries, scripts=${pyi.entryScripts.join(',')})]:${fl} **PyInstaller CArchive detected** → call \`BinaryTriage(path="${filePath}", extract_dir="./pyi_out")\` FIRST (natively unpacks & fixes \`.pyc\` headers without pyinstxtractor)!`;
                }
                if (isWasm || isGguf || isSafeTens || isNumpy || rep.numpyInsights || isRegf || isLnk || isEvtx || isPf || isBeam || isLua || rep.coreDumpInsights) {
                    const fl = rep.flagHits?.length ? ` **flag=${rep.flagHits[0]}**!` : '';
                    return `${base} [${rep.format}${rep.coreDumpInsights ? ' Core Dump' : ''}, ${totalSize}B]:${fl} call \`BinaryTriage(path="${filePath}")\` FIRST to extract static structure, execution timeline/memory artifacts, deleted records, and decoded candidates!`;
                }
                if (isPkl || rep.pickleInsights || rep.format?.startsWith('Python Pickle')) {
                    const pk = rep.pickleInsights ?? rep;
                    const pkHit = pk.decodedCandidates?.length ? ` **auto-recovered Pickle-VM candidate (${pk.decodedCandidates[0].mode}: \`${pk.decodedCandidates[0].preview.slice(0, 60)}\`)**!` : '';
                    return `${base} [${rep.format}, ${totalSize}B]:${pkHit} **SAFE STATIC PICKLE ANALYSIS (do NOT run pickle.loads!)** → call \`BinaryTriage(path="${filePath}")\` FIRST to disassemble Protocol 0..5 opcodes, \`GLOBAL\`/\`REDUCE\` calls, and Pickle-VM constraint tables!`;
                }
                if (isPyc) {
                    const decNote = rep.decodedCandidates?.length ? ` **auto-decoded constant hit (${rep.decodedCandidates[0].mode})**!` : '';
                    return `${base} [${rep.format}, ${totalSize}B]:${decNote} call \`BinaryTriage(path="${filePath}")\` first to dump marshal constants, symbol names, and 0..255 int arrays without version mismatch!`;
                }
                const pack = rep.packerHints?.length ? ` **PACKED (${rep.packerHints[0]}) → run \`upx -d\`**;` : '';
                const bndl = rep.bundleHints?.length ? ` **${rep.bundleHints[0]}**;` : '';
                const dotnet = rep.dotnetAssembly ? ` **.NET CLR Assembly (${rep.dotnetMetadata?.userStrings?.length ?? 0} #US strings) → call \`BinaryTriage(path="${filePath}")\` immediately**;` : '';
                const apkHit = rep.apkInsights ? ` **APK in-memory DEX/AXML (${rep.apkInsights.appClasses?.length ?? 0} app classes${rep.apkInsights.flagHits?.length ? `, flag=${rep.apkInsights.flagHits[0]}` : ''}) → call \`BinaryTriage(path="${filePath}")\` & \`mcp__java-decompiler__jar_audit_sinks\`/\`jar_decompile\` FIRST (NEVER open jadx-gui)**;` : '';
                const elfSyms = rep.userSymbols?.length ? ` **ELF symbols (${rep.userSymbols.slice(0, 4).map(s => `${s.name}@${s.address}`).join(', ')})**;` : '';
                const libcNote = rep.libcInsights?.glibcVersion ? ` **GLIBC ${rep.libcInsights.glibcVersion} (${rep.libcInsights.allocatorProfile?.split('(')[0]?.trim() || 'libc'})**;` : '';
                const bpfNote = rep.seccompBpf ? ` **Seccomp BPF (${rep.seccompBpf.instructionCount} insns, default=${rep.seccompBpf.defaultAction})**;` : '';
                const javaNote = rep.format?.startsWith('Java Class Bytecode') ? ` **Java ${rep.className}${rep.flagHits?.length ? ` (flag=${rep.flagHits[0]})` : ''} → call \`mcp__java-decompiler__jar_decompile(path="${filePath}")\` directly (do NOT open jadx)**;` : '';
                const goHint = rep.goMetadata?.mainFunctions?.length ? ` **Go symbols (${rep.goMetadata.mainFunctions.slice(0, 4).join(', ')})**;` : '';
                const cryp = rep.cryptoSignatures?.length ? ` **Crypto constants (${rep.cryptoSignatures.map(s => s.name).slice(0, 2).join(', ')}) → use \`${rep.cryptoSignatures[0].solverHint}\`**;` : '';
                const b64Tbl = rep.customBase64Tables?.length ? ` **Custom Base64 table ("${rep.customBase64Tables[0].alphabet}") → pass \`alphabet\` to \`CyberDecode\`**;` : '';
                const ov = rep.overlayBytes > 0 ? ` **+${rep.overlayBytes}B trailing overlay**;` : '';
                return `${base} [${rep.format} ${rep.arch || ''}, ${totalSize}B]:${dotnet}${apkHit}${javaNote}${libcNote}${bpfNote}${elfSyms}${bndl}${goHint}${cryp}${b64Tbl}${pack}${ov} call \`BinaryTriage(path="${filePath}")\` & \`FastScan(action="xor", path="${filePath}")\`, then \`rizin\` / \`floss\` / \`diec\`.`;
            }
        }
        catch { }
    }

    // 5. Disk / Memory / SQLite forensics (with B-tree deleted-row, freelist, table DDL & companion -wal pre-scan!)
    if (head.subarray(0, 15).toString('ascii') === 'SQLite format 3') {
        const extraBits = [];
        if (head.length >= 100) {
            const rawPg = head.readUInt16BE(16);
            const pageSize = rawPg === 1 ? 65536 : rawPg;
            const freelistPages = head.readUInt32BE(36);
            const ascii = head.subarray(0, Math.min(head.length, 65536)).toString('latin1');
            const tables = [...new Set([...ascii.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?([A-Za-z_][A-Za-z0-9_]{0,40})/gi)].map(m => m[1]))].slice(0, 6);
            if (pageSize) extraBits.push(`page=${pageSize}B`);
            if (tables.length) extraBits.push(`tables: ${tables.join(', ')}`);
            if (freelistPages) extraBits.push(`**${freelistPages} freelist (deleted!) pages**`);
        }
        const hasWal = fs.existsSync(`${filePath}-wal`);
        const hasJournal = fs.existsSync(`${filePath}-journal`);
        if (hasWal) extraBits.push('**companion -wal present**');
        if (hasJournal) extraBits.push('companion -journal present');
        const extraTag = extraBits.length ? ` · ${extraBits.join(' | ')}` : '';
        try {
            const sq = triageBinaryBuffer(head, { totalSize });
            if (sq.deletedFlagHits?.length) {
                return `${base} [${sq.format}${extraTag}, ${totalSize}B]: **DELETED SQLITE RECORD FLAG RECOVERED (${sq.deletedFlagHits[0]})** → call \`BinaryTriage(path="${filePath}")\` FIRST (normal SELECT misses deleted rows)!`;
            }
            if (sq.deletedRecords?.length) {
                return `${base} [${sq.format}${extraTag}, ${totalSize}B]: **${sq.deletedRecords.length} deleted B-tree/freelist fragments detected** → call \`BinaryTriage(path="${filePath}")\` FIRST to carve deleted rows, plus \`sqlite3\` for live tables!`;
            }
        }
        catch { }
        return `${base} [SQLite3 DB${extraTag}, ${totalSize}B]: call \`BinaryTriage(path="${filePath}")\` (carves deleted rows & DDL), built-in \`sqlite\` MCP, or \`sqlite3\` / \`MobileForensics(action="sqlite_query", file_path="${filePath}", sql="...")\`.`;
    }
    if (['.e01', '.ex01', '.vmdk', '.vhd', '.vhdx', '.dd', '.img'].includes(ext) && totalSize > 512 * 1024) {
        return `${base} [Disk Image, ${(totalSize / 1048576).toFixed(1)}MB]: inspect in-place via built-in \`Disk\` tool (\`layout\`/\`list\`/\`cat\`/\`recover\`).`;
    }
    if (['.vmem', '.dmp', '.lime', '.mem'].includes(ext) || (ext === '.raw' && totalSize > 16 * 1048576)) {
        return `${base} [Memory Image, ${(totalSize / 1048576).toFixed(1)}MB]: inspect via built-in \`Memory\` tool (\`info\`/\`pslist\`/\`cmdline\`/\`filescan\`).`;
    }

    // 6. Text / Crypto / Encoding / Plotter files (<= 96 KB)
    if (totalSize <= 98_304) {
        const sample = head.toString('utf8');
        if (!sample.includes('\u0000')) {
            if (/EllipticCurve\s*\(\s*GF|y\s*(?:\^|\*\*)\s*2\s*==?\s*x\s*(?:\^|\*\*)\s*3|\bSmart(?:'s)?\s+attack\b/i.test(sample) || (/\b[pP]\s*=\s*(?:0x[0-9a-fA-F]+|\d{12,})/.test(sample) && /\b[aA]\s*=\s*[-0-9xXa-fA-F]+/.test(sample) && /\b[GQP]\s*=\s*\(/.test(sample))) {
                return `${base} [ECC Curve/Params, ${totalSize}B]: **Weierstrass Elliptic Curve parameters detected** → call \`CryptoSolve(action="ecc", p=..., a=..., b=..., G="x,y", Q="x,y")\` FIRST (native Smart's anomalous #E=p lift, Singular cusp/node, Pohlig-Hellman & BSGS without Sage)!`;
            }
            if (/-----BEGIN [A-Z0-9 ]*KEY-----/.test(sample) || (/\b[nN]\s*[:=]\s*(?:0x[0-9a-fA-F]+|\d{20,})/.test(sample) && /\b[eEcC]\s*[:=]\s*(?:0x[0-9a-fA-F]+|\d+)/.test(sample))) {
                return `${base} [RSA Key/Params, ${totalSize}B]: **RSA parameters detected** → call \`CryptoSolve(action="rsa", ...)\` first (native Wiener/Fermat/Hastad/Common-Mod/dp-leak/Rabin/Pollard, zero Python deps)!`;
            }
            if (/佛曰：|如是我闻|新佛曰|富强|民主|~呜|[\u200b-\u200d\ufeff\ufe00-\ufe0f]{4}|[\u{e0001}-\u{e01ef}]{3}|(?:\+|-|<|>|\[|\]){25}|Ook[.!?]/u.test(sample)) {
                return `${base} [Esoteric/Cipher Text, ${totalSize}B]: **special encoding detected** → call \`CyberDecode(input=...)\` immediately!`;
            }
            if (/\bG0?[01]\s+[XYZ][+-]?\d/i.test(sample) || (sample.match(/^\s*[+-]?\d+(?:\.\d+)?\s*[,\s]\s*[+-]?\d+(?:\.\d+)?\s*$/gm)?.length ?? 0) >= 15) {
                return `${base} [2D Coordinates / G-code, ${totalSize}B]: **drawable stroke data** → render PNG via \`StegoMedia(path="${filePath}", action="stroke_render", out_png="strokes.png")\`!`;
            }
            if ((sample.match(/^\s*(?:0x[0-9a-fA-F]{6,}|\d{7,})\s*,?\s*$/gm)?.length ?? 0) >= 5) {
                return `${base} [PRNG Integer Sequence, ${totalSize}B]: **consecutive integer outputs** → call \`CryptoSolve(action="prng", outputs=[...])\` to test LCG (m,a,c) recovery & MT19937 untempering!`;
            }
            const trimmed = sample.trim();
            if (trimmed.length >= 20 && trimmed.length <= 16_384 && (/^[A-Za-z0-9+/=\s]+$/.test(trimmed) || /^[0-9a-fA-F\s]+$/.test(trimmed))) {
                return `${base} [Encoded Blob, ${totalSize}B]: call \`CyberDecode\` or \`CryptoSolve(action="classical", cipher="vigenere_auto")\` first!`;
            }
            if (/\.(?:py|js)$/i.test(base) && /flag-[A-Za-z0-9]{20,}|from\s+secret\s+import\s+flag/i.test(sample)) {
                return `${base} [Challenge Generator Script, ${totalSize}B]: **placeholder FLAG detected (\`flag-...\`)** — check if an output/ciphertext file exists alongside it; if missing from the archive, check the official challenge GitHub repo (\`ctf_official_repo_flag_grep.py\`)!`;
            }
            // 2.6.70：对称分组密码（AES ECB/CBC/CTR/GCM）与格密码 / LWE 自动分诊
            if (/\b(?:AES|Cipher)\.MODE_(?:ECB|CBC|CTR|GCM|CFB|OFB)\b|\b(?:pad|unpad)\s*\(|\bAES\.new\s*\(/i.test(sample)) {
                const modes = [...new Set((sample.match(/MODE_(?:ECB|CBC|CTR|GCM|CFB|OFB)/g) || []))];
                const modeNote = modes.length ? modes.join('/') : 'Block Cipher';
                const hint = modes.includes('MODE_ECB') ? 'check chosen-plaintext byte-at-a-time ECB oracle / block cut-and-paste'
                    : modes.includes('MODE_CBC') ? 'check padding oracle / IV bit-flipping / key==IV recovery'
                        : (modes.includes('MODE_CTR') || modes.includes('MODE_GCM')) ? 'check nonce/IV reuse (keystream XOR / forbidden attack)'
                            : 'inspect IV/key derivation & oracle behavior';
                return `${base} [Crypto ${modeNote}, ${totalSize}B]: **symmetric cipher challenge detected** → ${hint}; use \`CryptoSolve\` or targeted Python script!`;
            }
            if (/\b(?:LLL|BKZ|small_roots|Matrix\s*\(\s*ZZ|Coppersmith|Babai|SVP|CVP)\b|\bLWE\b/i.test(sample)) {
                return `${base} [Lattice / LWE Crypto, ${totalSize}B]: **lattice/Coppersmith parameters detected** → use \`CryptoSolve(action="lattice", ...)\` / LLL/BKZ reduction (check Sage/fpylll/z3 in WSL)!`;
            }
            // 2.6.70：Solidity 智能合约自动审计热点提取
            if (ext === '.sol' || /pragma\s+solidity\b/i.test(sample)) {
                const spots = [];
                if (/\bdelegatecall\s*\(/.test(sample)) spots.push('delegatecall（存储槽冲突/代理接管）');
                if (/\bselfdestruct\s*\(/.test(sample)) spots.push('selfdestruct（强行转 ETH 破坏余额不变量）');
                if (/\btx\.origin\b/.test(sample)) spots.push('tx.origin（钓鱼鉴权绕过）');
                if (/\becrecover\s*\(/.test(sample)) spots.push('ecrecover（签名延展性/零地址/重放）');
                if (/\.call\s*\{[^}]*value\s*:/.test(sample)) spots.push('external .call{value:}（检查重入攻击 CEI）');
                if (/\bblock\.(?:timestamp|number|prevrandao|difficulty)\b|\bblockhash\s*\(/.test(sample)) spots.push('链上伪随机数可预测');
                if (/\babi\.encodePacked\s*\(/.test(sample)) spots.push('abi.encodePacked（哈希碰撞风险）');
                if (/\bunchecked\s*\{/.test(sample)) spots.push('unchecked（整数溢出检查）');
                if (/\bassembly\s*\{/.test(sample)) spots.push('inline assembly');
                if (/\b(?:getReserves|slot0)\s*\(/.test(sample)) spots.push('AMM 即时价（闪电贷预言机操纵风险）');
                if (/\b(?:ERC4626|convertToShares|totalAssets)\b/.test(sample)) spots.push('ERC-4626 金库（首存通胀/舍入）');
                if (/\b(?:flashLoan|onFlashLoan|uniswapV\dCall)\b/.test(sample)) spots.push('FlashLoan 回调鉴权');
                if (/\b(?:upgradeTo|upgradeToAndCall|_authorizeUpgrade|initializer)\b/.test(sample)) spots.push('代理升级/未初始化实现合约');
                return `${base} [Solidity Contract, ${totalSize}B]: ${spots.length ? `**audit hotspots: ${spots.slice(0, 6).join(' · ')}** → inspect state invariants & exploit contract via Foundry/Python web3 (see \`kb067\`)!` : 'Solidity smart contract → inspect `isSolved()` condition, constructor/storage layout & external calls.'}`;
            }
            // 2.6.75：邮件取证 (.eml) 自动提取发件人、主题、SPF/DKIM 异常与 MIME 附件数
            if (ext === '.eml' || (/^From:\s+/im.test(sample.slice(0, 1500)) && /^Subject:\s+/im.test(sample.slice(0, 1500)) && /^(?:MIME-Version|Return-Path|Delivered-To):/im.test(sample.slice(0, 2000)))) {
                const from = (sample.match(/^From:\s*([^\r\n]{1,100})/im)?.[1] || '').trim();
                const subj = (sample.match(/^Subject:\s*([^\r\n]{1,100})/im)?.[1] || '').trim();
                const atts = [...sample.matchAll(/filename\*?=\s*"?([^"\r\n;]{1,80})/gi)].map(m => m[1].trim());
                const authFail = /\b(?:spf|dkim|dmarc)=(?:fail|softfail|permerror)/gi.test(sample);
                const hasB64 = /Content-Transfer-Encoding:\s*base64/i.test(sample);
                const bits = [];
                if (from) bits.push(`From: ${from.slice(0, 48)}`);
                if (subj) bits.push(`Subj: ${subj.slice(0, 48)}`);
                if (atts.length) bits.push(`**${atts.length} attachment(s): ${atts.slice(0, 4).join(', ')}**`);
                if (authFail) bits.push('**SPF/DKIM/DMARC FAIL**');
                if (hasB64) bits.push('base64 MIME body');
                return `${base} [Email .eml · ${bits.join(' | ') || 'RFC 5322'}, ${totalSize}B]: parse headers (\`Received\` hops / auth results) & carve MIME attachments with Python \`email\` stdlib (never execute untrusted attachments)!`;
            }
            // 2.6.70：CTF Web 源码与容器（Dockerfile / docker-compose / app.py / *.php / *.js / *.go）首轮漏洞面分诊
            const webHint = triageWebSourceSample(base, ext, sample, totalSize);
            if (webHint)
                return webHint;
        }
    }

    // 7. Single-byte XOR obfuscated known container (e.g. vip.m4a ^ 0xa1, XORed PNG/ZIP/PDF/WAV/OLE2)
    const xorHit = detectSingleByteXorHeader(head);
    if (xorHit) {
        return `${base} [XOR-Obfuscated ${xorHit.format}, ${totalSize}B]: **whole-file 1-byte XOR key=${xorHit.keyHex} detected** → unmask directly via \`StegoMedia(path="${filePath}", repair_out="unxored.${xorHit.ext}")\`!`;
    }

    // 8. Unknown / Obfuscated binary blob
    if (head.includes(0) && totalSize <= 16 * 1024 * 1024) {
        return `${base} [Binary Blob magic=0x${head.subarray(0, 4).toString('hex')}, ${totalSize}B]: run \`FastScan(action="scan", path="${filePath}")\` and \`FastScan(action="xor", path="${filePath}")\` to check XOR-hidden flags/headers!`;
    }
    return null;
}

/** 2.6.70：针对 CTF Web 源码与 Dockerfile / docker-compose 的零开销首轮漏洞面扫描 */
export function triageWebSourceSample(base, ext, sample, totalSize = sample.length) {
    const lowerBase = String(base || '').toLowerCase();
    const isDocker = lowerBase === 'dockerfile' || lowerBase.startsWith('dockerfile.') || /^docker-compose.*\.ya?ml$/i.test(lowerBase);
    if (isDocker) {
        const notes = [];
        const flagMatch = sample.match(/(?:\/[a-zA-Z0-9._-]*flag[a-zA-Z0-9._/-]*|\/readflag|FLAG\s*=\s*[^\s\r\n]+)/i);
        if (flagMatch) notes.push(`flag hint: \`${flagMatch[0].slice(0, 48)}\``);
        const expose = [...sample.matchAll(/^\s*EXPOSE\s+([0-9/\s]+)/gim)].map(m => m[1].trim()).filter(Boolean);
        if (expose.length) notes.push(`ports: ${expose.join(', ')}`);
        const from = sample.match(/^\s*FROM\s+([^\s]+)/im)?.[1];
        if (from) notes.push(`base=${from}`);
        if (/suid|chmod\s+[u+]*s|chmod\s+4[0-7]{3}|readflag/i.test(sample)) notes.push('SUID/readflag binary present');
        return `${base} [CTF Container Spec, ${totalSize}B]: ${notes.length ? `**${notes.join(' · ')}** → check flag location/permissions & runtime version before exploiting!` : 'container config → check base image, entrypoint, env vars & flag mount path.'}`;
    }
    // 2.6.76：依赖清单与 Spring / XXL-JOB 配置文件精准 CVE 与弱配置分诊
    if (lowerBase === 'package.json') {
        try {
            const pkg = JSON.parse(sample);
            const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
            const hits = [];
            if (deps.request) hits.push(`\`request@${deps.request}\` (CVE-2023-28155 跨协议重定向 SSRF / 已弃用，见 kb063)`);
            if (deps.webpack) {
                const wm = String(deps.webpack).match(/5\.(\d+)/);
                if (wm && Number(wm[1]) < 94) hits.push(`\`webpack@${deps.webpack}\` (CVE-2024-43788 DOM Clobbering <5.94.0，见 kb062)`);
            }
            if (deps.next) hits.push(`\`next@${deps.next}\` (核查 Middleware CVE-2025-29927 与 Server Actions 鉴权，见 kb069)`);
            if (deps['node-serialize'] || deps.vm2) hits.push(`高危依赖 \`${deps.vm2 ? 'vm2' : 'node-serialize'}\`（沙箱逃逸/反序列化）`);
            if (hits.length) {
                return `${base} [Node Dependency Audit, ${totalSize}B]: **${hits.slice(0, 4).join(' · ')}** → inspect lockfile exact version & call sites!`;
            }
        }
        catch { }
        return null;
    }
    if (/^requirements.*\.txt$/i.test(lowerBase)) {
        const hits = [];
        const rl = sample.match(/^reportlab\s*([=~<>!]+)\s*(\d+)\.(\d+)\.(\d+)/im);
        if (rl) {
            const [, , maj, min, pat] = rl;
            if (Number(maj) < 3 || (Number(maj) === 3 && (Number(min) < 6 || (Number(min) === 6 && Number(pat) < 13)))) {
                hits.push(`\`reportlab ${maj}.${min}.${pat}\` (**CVE-2023-33733** HTML-to-PDF 注入 <3.6.13，见 kb061)`);
            }
        }
        else if (/^reportlab\b/im.test(sample)) {
            hits.push('`reportlab`（未锁版本，核查 CVE-2023-33733 <3.6.13，见 kb061）');
        }
        if (/^xhtml2pdf\b/im.test(sample)) hits.push('`xhtml2pdf`（依赖 reportlab，核查 HTML-to-PDF 注入）');
        if (/^pyyaml\b/im.test(sample)) hits.push('`PyYAML`（排查 yaml.load 未指定 SafeLoader）');
        if (/^jinja2\b/im.test(sample)) hits.push('`Jinja2`（排查 render_template_string SSTI）');
        if (hits.length) {
            return `${base} [Python Dependency Audit, ${totalSize}B]: **${hits.slice(0, 4).join(' · ')}** → verify installed version & untrusted input paths!`;
        }
        return null;
    }
    if (lowerBase === 'pom.xml') {
        const hits = [];
        const fjVer = sample.match(/<artifactId>\s*fastjson\s*<\/artifactId>[\s\S]{0,160}?<version>\s*([^<\s]+)\s*<\/version>/i)?.[1];
        if (fjVer || /<artifactId>\s*fastjson\s*<\/artifactId>/i.test(sample)) hits.push(`\`fastjson${fjVer ? `:${fjVer}` : ''}\`（核查 autoType/safeMode，见 kb058）`);
        if (/<artifactId>\s*xxl-job-core\s*<\/artifactId>/i.test(sample)) hits.push('`xxl-job-core`（核查默认 default_token，见 kb059）');
        if (/<artifactId>\s*spring-boot-starter-actuator\s*<\/artifactId>/i.test(sample)) hits.push('`spring-boot-actuator`（核查暴露端点，见 kb057）');
        if (/<artifactId>\s*spring-cloud-gateway/i.test(sample)) hits.push('`spring-cloud-gateway`（核查 CVE-2022-22947 SpEL，见 kb057）');
        if (/<artifactId>\s*log4j-core\s*<\/artifactId>/i.test(sample)) hits.push('`log4j-core`（核查 Log4Shell）');
        if (/<artifactId>\s*snakeyaml\s*<\/artifactId>/i.test(sample)) hits.push('`snakeyaml`（核查 Yaml.load）');
        if (/<artifactId>\s*shiro-core\s*<\/artifactId>/i.test(sample)) hits.push('`shiro-core`（核查 RememberMe AES 密钥）');
        if (hits.length) {
            return `${base} [Maven pom.xml Audit, ${totalSize}B]: **${hits.slice(0, 5).join(' · ')}** → cross-check Spring Boot/Cloud version matrix (\`kb057\`)!`;
        }
        return null;
    }
    if (/^(?:application|bootstrap|xxl-job)[^/]*\.(?:ya?ml|properties)$/i.test(lowerBase)) {
        const hits = [];
        if (/xxl\.job\.accessToken\s*[:=]\s*(?:['"]?default_token['"]?|\s*$)/im.test(sample)) hits.push('**XXL-JOB 默认/空 accessToken (`default_token`，见 kb059)**');
        if (/exposure\.include\s*[:=]\s*['"]?\*['"]?/i.test(sample)) hits.push('**Spring Actuator 全量暴露 (`*`，见 kb057)**');
        if (/h2\.console\.enabled\s*[:=]\s*true/i.test(sample)) hits.push('H2 Console 已开启');
        if (/spring\.cloud\.gateway/i.test(sample)) hits.push('Spring Cloud Gateway 路由配置');
        if (hits.length) {
            return `${base} [Java Config Audit, ${totalSize}B]: **${hits.slice(0, 4).join(' · ')}**!`;
        }
        return null;
    }
    const isWebSrc = ['.py', '.php', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.go', '.java', '.rb', '.jsp', '.ejs', '.twig', '.html'].includes(ext);
    if (!isWebSrc)
        return null;
    const sinks = [];
    if (/\b(?:render_template_string|jinja2\.Template|ejs\.render|pug\.render|twig|Twig_Environment|Smarty|Handlebars\.compile|Velocity)\b/i.test(sample))
        sinks.push('SSTI（模板注入）');
    if (/\b(?:reportlab|rl_safe_eval|SimpleDocTemplate|xhtml2pdf|pisa\.CreatePDF)\b/i.test(sample) && /\bParagraph\s*\(|CreatePDF\s*\(/i.test(sample))
        sinks.push('ReportLab HTML-to-PDF（核查 CVE-2023-33733）');
    if (/\b(?:pickle\.loads?|cPickle|yaml\.(?:unsafe_)?load\s*\(|unserialize\s*\(|ObjectInputStream|readObject\s*\(|XMLDecoder|XStream|node-serialize|Marshal\.load|phar:\/\/)\b/i.test(sample))
        sinks.push('Deserialization（反序列化）');
    if (/\b(?:os\.system|os\.popen|subprocess\.(?:Popen|run|call|check_output)[^\n]*shell\s*=\s*True|child_process\.(?:exec|execSync)|shell_exec|passthru|proc_open|popen|system\s*\(\s*\$|eval\s*\(|exec\s*\(|assert\s*\(\s*\$|Runtime\.getRuntime\(\)\.exec)\b/i.test(sample))
        sinks.push('RCE / Command Injection');
    if (/(?:f["']\s*(?:SELECT|INSERT|UPDATE|DELETE)\b|["']\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*(?:\+\s*\w|%s|\{\w|\$_(?:GET|POST|REQUEST|COOKIE)))/i.test(sample))
        sinks.push('SQLi（拼接查询）');
    if (/\b(?:include|include_once|require|require_once)\s*\(?[^\n;]*\$|send_file\s*\(|send_from_directory\s*\(|file_get_contents\s*\([^\n)]*\$|open\s*\([^\n)]*(?:request\.|req\.)/i.test(sample))
        sinks.push('LFI / 任意文件读取');
    if (/\b(?:tarfile\.open|extractall\s*\(|ZipInputStream|os\.symlink|fs\.symlink)\b/i.test(sample))
        sinks.push('Symlink / 归档解压穿越（ZipSlip/TarSlip）');
    if (/\b(?:requests\.(?:get|post|request)|require\(['"]request['"]\)|urllib\.request\.urlopen|curl_exec|axios\.(?:get|post)|fetch\s*\()[^\n]*(?:url|target|host|req\.|request\.|\$_)/i.test(sample))
        sinks.push('SSRF（注意跨协议 302 重定向）');
    if (/\b(?:__proto__|constructor\.prototype|lodash\.merge|deepmerge|merge\s*\([^)]*req\.body)\b/i.test(sample))
        sinks.push('Prototype Pollution（原型链污染）');
    if (/\b(?:document\.currentScript|__webpack_public_path__)\b/.test(sample))
        sinks.push('DOM Clobbering（核查 Webpack CVE-2024-43788）');
    if (/['"]use server['"]/.test(sample))
        sinks.push('Next.js Server Actions（核查独立鉴权与入参校验）');
    if (/\b(?:jwt\.(?:decode|verify)|SECRET_KEY\s*=\s*['"][^'"]+['"]|verify_signature['"]?\s*:\s*False|algorithms\s*=\s*\[[^\]]*none)/i.test(sample))
        sinks.push('JWT / 硬编码密钥');
    if (/\b(?:lxml\.etree|xml\.etree|DOMDocument|LIBXML_NOENT|SimpleXMLElement|DocumentBuilderFactory|SAXReader|SAXBuilder)\b/i.test(sample))
        sinks.push('XXE');
    if (/multipart\/form-data/i.test(sample) && !/csrf|_token|x-requested-with/i.test(sample) && /\.(?:html|ejs|twig|jsp|php)$/i.test(ext))
        sinks.push('CSRF 文件上传风险（缺少 CSRF Token 核查）');
    if (!sinks.length)
        return null;
    return `${base} [Web Source Triage, ${totalSize}B]: **candidate sink(s): ${sinks.slice(0, 5).join(' · ')}** → trace untrusted input directly to these sinks before running broad scans!`;
}

function normalizeCandidatePath(raw, cwd) {
    let s = String(raw || '').trim().replace(/^['"`(]+|[)'"`,;:.]+$/g, '');
    if (!s || /^https?:\/\//i.test(s)) return '';
    if (process.platform === 'win32' && /^\/[a-zA-Z]\//.test(s)) {
        s = `${s[1]}:${s.slice(2)}`;
    }
    return path.isAbsolute(s) ? path.normalize(s) : path.resolve(cwd, s);
}

const GENERATED_SKIP_RE = /^(?:solve|exp|exploit|test_|tmp_).*\.(?:py|js|mjs|sh|ps1)$|\.(?:spectrogram|strokes|bwm|waveform|sstv)\.png$|^usb_trace\.png$/i;

const KB_STOP_TOKENS = new Set([
    'solve', 'solver', 'ctf', 'buu', 'buuctf', 'misc', 'rev', 'reverse', 'web', 'crypto', 'pwn',
    'test', 'check', 'verify', 'verified', 'dump', 'extract', 'crack', 'local', 'easy', 'baby',
    'flag', 'tool', 'tools', 'helper', 'gen', 'scan', 'decode', 'decoder', 'rebuild', 'auto',
    '2016', '2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026',
]);
const _kbIndexCache = new Map();

function loadCtfKbIndex() {
    const roots = [...new Set([
        PATHS?.home ? path.join(PATHS.home, 'skills', 'ctf-kb', 'tools') : '',
        PATHS?.portableSkills ? path.join(PATHS.portableSkills, 'ctf-kb', 'tools') : '',
    ].filter(Boolean))];
    const all = [];
    const seenName = new Set();
    const df = new Map();

    for (const dir of roots) {
        let st;
        try { st = fs.statSync(dir); } catch { continue; }
        if (!st.isDirectory()) continue;
        let cached = _kbIndexCache.get(dir);
        if (!cached || cached.mtimeMs !== st.mtimeMs) {
            let names = [];
            try { names = fs.readdirSync(dir); } catch { continue; }
            const parsed = [];
            for (const name of names) {
                if (!/\.(?:py|mjs|js|sh)$/i.test(name) || name.startsWith('_')) continue;
                const stem = name.replace(/\.[^.]+$/, '').toLowerCase();
                const tokens = [...new Set(stem.split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !KB_STOP_TOKENS.has(t)))];
                if (tokens.length) parsed.push({ name, fullPath: path.join(dir, name).replace(/\\/g, '/'), tokens });
            }
            cached = { mtimeMs: st.mtimeMs, entries: parsed };
            _kbIndexCache.set(dir, cached);
        }
        for (const e of cached.entries) {
            if (seenName.has(e.name)) continue;
            seenName.add(e.name);
            all.push(e);
            for (const t of e.tokens) df.set(t, (df.get(t) || 0) + 1);
        }
    }
    return { entries: all, df };
}

/**
 * 1.6.0：只读匹配 ctf-kb/tools 中已沉淀的同类题型/加密/隐写脚本，避免子 Agent 重复造轮子。
 */
export function matchCtfKbScripts({ prompt = '', fileNames = [], bullets = [] } = {}) {
    const { entries, df } = loadCtfKbIndex();
    if (!entries.length) return [];
    const hay = `${prompt}\n${fileNames.join(' ')}\n${bullets.join('\n')}`.toLowerCase();
    const hayWords = new Set(hay.split(/[^a-z0-9]+/).filter(w => w.length >= 3));
    if (!hayWords.size) return [];

    const scored = [];
    for (const item of entries) {
        let score = 0;
        const matched = [];
        for (const tok of item.tokens) {
            if (!hayWords.has(tok)) continue;
            const freq = df.get(tok) || 1;
            const weight = freq <= 3 && tok.length >= 5 ? 5 : freq <= 12 ? 3 : 1.5;
            score += weight;
            matched.push(tok);
        }
        if (score >= 4.5 || (matched.length >= 2 && score >= 3.5)) {
            scored.push({ ...item, score, matched });
        }
    }
    scored.sort((a, b) => (b.score - a.score) || (a.name.length - b.name.length));
    return scored.slice(0, 3);
}

/** 2.6.72：Pwn 多附件联动识别——同目录同时存在目标 ELF 可执行文件与配套 libc / ld-linux 时给出 patchelf 与偏移工具指引 */
export function correlateChallengeFiles(filePaths = []) {
    const list = Array.isArray(filePaths) ? filePaths : [];
    if (list.length < 2)
        return '';
    let libcFile = '';
    let ldFile = '';
    const elfTargets = [];
    for (const f of list) {
        const b = path.basename(f);
        if (/^libc(?:[-_.][0-9a-z.]+)?\.so(?:\.\d+)?$/i.test(b)) {
            libcFile ||= f;
            continue;
        }
        if (/^ld(?:[-_.][0-9a-z_-]+)?\.so(?:\.\d+)?$/i.test(b)) {
            ldFile ||= f;
            continue;
        }
        if (/\.so(?:\.\d+)*$/i.test(b))
            continue;
        try {
            const fd = fs.openSync(f, 'r');
            const hdr = Buffer.alloc(20);
            const n = fs.readSync(fd, hdr, 0, 20, 0);
            fs.closeSync(fd);
            if (n >= 18 && hdr[0] === 0x7f && hdr[1] === 0x45 && hdr[2] === 0x4c && hdr[3] === 0x46) {
                const eType = hdr.readUInt16LE(16);
                if (eType === 2 || eType === 3) // ET_EXEC or ET_DYN PIE binary
                    elfTargets.push(f);
            }
        }
        catch { }
    }
    if (!libcFile || !elfTargets.length)
        return '';
    const bin = path.basename(elfTargets[0]);
    const libc = path.basename(libcFile);
    const ld = ldFile ? path.basename(ldFile) : '';
    const patchCmd = ld
        ? `patchelf --set-interpreter ./${ld} --replace-needed libc.so.6 ./${libc} ./${bin}`
        : `patchelf --replace-needed libc.so.6 ./${libc} ./${bin}`;
    return `**Pwn ELF + Bundled Libc Pair Detected** (\`${bin}\` + \`${libc}\`${ld ? ` + \`${ld}\`` : ''}) → align local runtime via \`${patchCmd}\` (on a copy!) and extract exact symbols/gadgets with \`BinaryTriage(path="${libcFile}")\` / \`one_gadget\` / \`ROPgadget\`!`;
}

/**
 * 在派出 CTF / 安全 / 取证子 Agent 前，提取任务描述中的文件/目录并生成紧凑的零开销预侦察简报。
 */
export function autoTriageForTask({ prompt = '', cwd = '', agentType = '', isLocal = true, seenPaths = null } = {}) {
    if (!isLocal || !cwd)
        return '';
    const isCtfRole = CTF_SUBAGENT_TYPES.has(String(agentType || '').toLowerCase());
    const looksCtfPrompt = /\b(?:ctf|flag|challenge|stego|pcap|reverse|crypto|pwn|misc|forensic)\b|赛题|附件|隐写|逆向|流量|密码|取证/i.test(prompt);
    if (!isCtfRole && !looksCtfPrompt)
        return '';

    const candidates = new Set();
    const pathTokens = [
        ...prompt.matchAll(/["'`]((?:[A-Za-z]:[\\/]|\/[a-zA-Z]\/|\.{1,2}[\\/])[^"'`\r\n|<>*?]+)["'`]/g),
        ...prompt.matchAll(/(?:[A-Za-z]:[\\/]|\/[a-zA-Z]\/|\.{1,2}[\\/])[^\s"'`<>|*?()]+/g),
        ...prompt.matchAll(/["'`]([^"'`\r\n]{2,200}\.[A-Za-z0-9]{1,8})["'`]/g),
    ];
    for (const m of pathTokens) {
        const resolved = normalizeCandidatePath(m[1] || m[0], cwd);
        if (resolved && fs.existsSync(resolved))
            candidates.add(resolved);
    }

    const filesToInspect = [];
    const addDirFiles = dir => {
        try {
            const entries = fs.readdirSync(dir, { withFileTypes: true })
                .filter(e => e.isFile() && !e.name.startsWith('.') && !GENERATED_SKIP_RE.test(e.name));
            if (entries.length >= 1 && entries.length <= 16) {
                for (const e of entries.slice(0, 8))
                    filesToInspect.push(path.join(dir, e.name));
            }
        }
        catch { }
    };

    for (const c of candidates) {
        try {
            const st = fs.statSync(c);
            if (st.isFile() && !GENERATED_SKIP_RE.test(path.basename(c)))
                filesToInspect.push(c);
            else if (st.isDirectory())
                addDirFiles(c);
        }
        catch { }
    }

    if (!filesToInspect.length) {
        // Fallback: if cwd itself is a small challenge folder (1..12 files, no package.json/.git), inspect it!
        try {
            if (!fs.existsSync(path.join(cwd, '.git')) && !fs.existsSync(path.join(cwd, 'package.json')))
                addDirFiles(cwd);
        }
        catch { }
    }

    const uniqFiles = [...new Set(filesToInspect)].slice(0, 8);
    if (!uniqFiles.length)
        return '';

    const bullets = [];
    for (const f of uniqFiles) {
        if (seenPaths instanceof Set) seenPaths.add(path.normalize(f));
        const line = autoTriageFile(f);
        if (line)
            bullets.push(`- ${line}`);
    }
    const pairHint = correlateChallengeFiles(uniqFiles);
    if (pairHint)
        bullets.push(`- ${pairHint}`);
    const kbHits = matchCtfKbScripts({
        prompt,
        fileNames: uniqFiles.map(f => path.basename(f)),
        bullets,
    });
    if (kbHits.length) {
        bullets.push(`- **Reusable \`ctf-kb/tools\` match**: ${kbHits.map(h => `\`${h.fullPath}\``).join(', ')} — inspect/adapt if the same trick applies!`);
    }
    const sapperHits = matchSapperKbHints({
        prompt,
        fileNames: uniqFiles.map(f => path.basename(f)),
        bullets,
        limit: 3,
    });
    if (sapperHits.length) {
        bullets.push(`- **Offline \`sapper-kb\` matches** (zero-cost local playbooks): ${sapperHits.map(h => `\`[${h.id}]\` ${h.title.slice(0, 48)}`).join(' · ')} → call \`mcp__sapper-kb__kb_get(id=...)\` before guessing!`);
    }
    if (!bullets.length)
        return '';

    const note = [
        '<auto-triage>',
        '[Solo Native Turn-0 Pre-Scan — deterministic in-memory header/stego/crypto/binary check of challenge files. Execute the recommended built-in tool call FIRST (its tool_use_id directly satisfies Competition flag verification) instead of reinventing parsers or installing missing Python packages:]',
        ...bullets,
        '</auto-triage>',
    ].join('\n');
    return note.length > 2200 ? `${note.slice(0, 2150)}\n…\n</auto-triage>` : note;
}

const SHELL_ACQUIRE_RE = /\b(?:curl|wget|Invoke-WebRequest|iwr|7z|7za|unzip|tar|unrar|expand-archive|git\s+clone|cp|mv)\b|-o\s*["'`]?[^\s"'`]+/i;
const BORING_SOURCE_EXT = new Set(['.py', '.js', '.mjs', '.cjs', '.sh', '.ps1', '.md', '.json', '.c', '.cpp', '.h']);

/**
 * 1.5.0：子 Agent 在运行中途通过 Bash 下载或解压赛题附件后，自动扫描新落盘的检材并即时给出内置引擎指引。
 */
export function autoTriageAfterShell({ command = '', cwd = '', seenPaths = new Set() } = {}) {
    if (!command || !cwd || !SHELL_ACQUIRE_RE.test(command))
        return '';
    const dirsAndFiles = new Set();
    const matches = [
        ...command.matchAll(/-o\s*["'`]?((?:[A-Za-z]:[\\/]|\/[a-zA-Z]\/|\.{0,2}[\\/])?[^\s"'`;|&<>]+)/g),
        ...command.matchAll(/\bcd\s+["'`]?([^"'`;|&<>]+)["'`]?/g),
        ...command.matchAll(/["'`]((?:[A-Za-z]:[\\/]|\/[a-zA-Z]\/|\.{1,2}[\\/])[^"'`\r\n|<>*?]+)["'`]/g),
        ...command.matchAll(/(?:[A-Za-z]:[\\/]|\/[a-zA-Z]\/)[^\s"'`<>|*?;&)]+/g),
    ];
    for (const m of matches) {
        const p = normalizeCandidatePath(m[1] || m[0], cwd);
        if (!p) continue;
        if (fs.existsSync(p)) dirsAndFiles.add(p);
        else {
            const parent = path.dirname(p);
            if (parent && fs.existsSync(parent)) dirsAndFiles.add(parent);
        }
    }
    if (!dirsAndFiles.size && !fs.existsSync(path.join(cwd, '.git')) && !fs.existsSync(path.join(cwd, 'package.json'))) {
        dirsAndFiles.add(cwd);
    }

    const candidates = [];
    const collectDir = (dir, depth = 0) => {
        if (depth > 2 || candidates.length >= 10) return;
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        if (entries.length > 24) return;
        for (const e of entries) {
            if (e.name.startsWith('.')) continue;
            const full = path.normalize(path.join(dir, e.name));
            if (e.isDirectory()) collectDir(full, depth + 1);
            else if (e.isFile() && !GENERATED_SKIP_RE.test(e.name) && !seenPaths.has(full)) {
                candidates.push(full);
            }
        }
    };

    for (const p of dirsAndFiles) {
        try {
            const st = fs.statSync(p);
            const norm = path.normalize(p);
            if (st.isFile() && !GENERATED_SKIP_RE.test(path.basename(norm)) && !seenPaths.has(norm))
                candidates.push(norm);
            else if (st.isDirectory())
                collectDir(norm, 0);
        }
        catch { }
    }

    const bullets = [];
    for (const f of [...new Set(candidates)].slice(0, 6)) {
        seenPaths.add(f);
        const ext = path.extname(f).toLowerCase();
        const line = autoTriageFile(f);
        if (!line) continue;
        if (BORING_SOURCE_EXT.has(ext) && !/\*\*|PRNG|RSA|Coordinates|Esoteric/.test(line)) continue;
        bullets.push(`- ${line}`);
    }
    const pairAfter = correlateChallengeFiles(candidates.slice(0, 8));
    if (pairAfter)
        bullets.push(`- ${pairAfter}`);
    if (!bullets.length)
        return '';
    return `<auto-triage>\n[Post-Extract Native Auto-Triage — newly downloaded/extracted challenge files detected; run the matching Solo built-in engine FIRST:]\n${bullets.join('\n')}\n</auto-triage>`;
}
