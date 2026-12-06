// Disk 工具：本机磁盘 / 文件系统镜像取证，底层用 The Sleuth Kit（fls/icat/mmls/fsstat/tsk_recover…）
// + foremost 雕刻。补齐取证三件套里的磁盘这块（Pcap=网络、Memory=内存、Disk=磁盘）。
// Windows 上 sleuthkit 不在原生 PATH，走已装好的 WSL Ubuntu：wsl.exe -d <发行版> --exec <工具> …（argv，无 shell）；
// Linux/macOS 本机直接调。只读检材：sleuthkit 读类工具不写盘；恢复/雕刻只写进应用自己的分析目录（独立子目录）。
// 每个动作自建固定 argv（没有"原样参数"入口），加上 --exec 无 shell + 路径转换校验，检材内容无法注入命令。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PATHS, loadConfig } from '../config.js';
import { decodeOutput, cleanOutput, isWin } from '../shell.js';
import { resolveWorkspaceFile } from './fsutil.js';

// 读类 sleuthkit 工具（不写盘）。写类的 tsk_recover / foremost 单独走受控输出目录，不在这里。
const TSK_READ = ['fls', 'icat', 'istat', 'fsstat', 'mmls', 'img_stat', 'blkls', 'blkstat', 'blkcat', 'ils', 'ffind', 'ifind', 'fcat', 'srch_strings', 'jls', 'jcat', 'mactime'];
const ACTIONS = ['layout', 'fsstat', 'list', 'cat', 'istat', 'timeline', 'recover', 'carve', 'strings'];

// 已知文件头：命中就按二进制存文件（和 Pcap body 一致）
const BIN_MAGIC = ['504b0304', '89504e47', 'ffd8ff', '25504446', '4d5a', '7f454c46', '1f8b', '526172211a07', '377abcaf271c', 'd0cf11e0'];
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

// Windows 绝对路径 → WSL /mnt 路径（移植 desktop/main/wsl.js 里审过的逻辑；拒相对段 / 空字节 / 无盘符）
function winToWsl(input) {
    const value = String(input ?? '');
    if (value.includes('\0')) throw new Error('路径无效');
    const m = /^([a-z]):[\\/](.*)$/i.exec(value);
    if (!m) throw new Error(`WSL 只支持带盘符的 Windows 绝对路径：${value}`);
    const parts = m[2].split(/[\\/]+/).filter(Boolean);
    if (parts.some(p => p === '.' || p === '..')) throw new Error('路径不能包含相对目录段');
    return `/mnt/${m[1].toLowerCase()}/${parts.join('/')}`;
}

let ENGINE = null; // { kind:'wsl', distro } | { kind:'native' }
export function setEngineForTest(e) { ENGINE = e; } // 测试注入

function decodeWsl(buf) {
    let text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf ?? '');
    if (text.includes('\0')) text = Buffer.from(buf).toString('utf16le');
    return text.replace(/^﻿/, '');
}
async function detectUbuntu(host, ctx) {
    const cfg = (() => { try { return loadConfig().disk || {}; } catch { return {}; } })();
    if (cfg.distro) return String(cfg.distro);
    try {
        const r = await host.exec('wsl.exe', ['--list', '--quiet'], { cwd: ctx.cwd, signal: ctx.signal, timeout: 15_000, maxBuffer: 1_000_000 });
        const names = decodeWsl(r.stdout).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        return names.find(n => /^Ubuntu(?:[-\s].*)?$/i.test(n)) || names.find(Boolean) || null;
    }
    catch { return null; }
}
async function resolveEngine(host, ctx) {
    if (ENGINE) return ENGINE;
    if (isWin) {
        const distro = await detectUbuntu(host, ctx);
        if (!distro) throw new Error('Windows 上磁盘取证依赖 WSL：没检测到已安装的 Ubuntu 发行版（需含 sleuthkit / foremost）。装好 WSL+Ubuntu，或在 ~/.solo/config.json 里设 "disk":{"distro":"Ubuntu-24.04"}。');
        ENGINE = { kind: 'wsl', distro };
    }
    else {
        ENGINE = { kind: 'native' };
    }
    return ENGINE;
}

const sha256File = p => new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});
/** 磁盘分析输出目录：有案件进案件 raw/，否则 ~/.solo/disk */
function analysisDir(ctx) {
    const base = ctx.activeCase?.() ? path.join(ctx.activeCase(), 'raw') : path.join(PATHS.home, 'disk');
    fs.mkdirSync(base, { recursive: true });
    return base;
}
function persist(ctx, action, text) {
    try {
        const dir = analysisDir(ctx);
        const stamp = new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').slice(0, 15);
        const file = path.join(dir, `disk-${action}-${stamp}.txt`);
        fs.writeFileSync(file, text);
        return file;
    }
    catch { return null; }
}
const INODE_RE = /^\d+(-\d+){0,2}$/; // sleuthkit 元地址：12 或 12-128-1
// WSL 下的 recover：tsk_recover 先恢复进 WSL 自己的临时目录（ext4，文件名可以是任意字节），再由下面这段脚本把每个文件名按与
// decodeOutput 相同的规则（合法 UTF-8 且含 U+0800 以上字符或纯 ASCII → UTF-8；否则 → GB18030）还原后拷到 Windows 分析目录；
// 重名加 _2/_3 后缀、绝不覆盖。直接让 tsk_recover 写 /mnt 时，GBK 文件名会被 WSL 换成 �（0.77 实测“密码.txt”成了“����.txt”），
// 字节分布相同的等长名字还会互相覆盖。参数都是 argv，文件名只作为目标路径的组成部分，不进任何命令。
// 0.78：这段脚本**不再自己起 tsk_recover 子进程**——wsl.exe 被杀（点停止 / 超时）时，WSL 只会结束 --exec 直接起的那个进程，
// 它的子进程会被 init 收养、继续往 /tmp 写（实测孙进程存活、finally 不执行、临时目录残留）。现在 mkdir / tsk_recover / 本脚本 / rm
// 都是 wsl --exec 直接起的进程，跟着 wsl.exe 一起结束；临时目录由 JS 在 finally 里删。
export const RECOVER_FIXUP = String.raw`import json, os, shutil, sys
src_dir, out = sys.argv[1], sys.argv[2]
def fix(b):
    try:
        s = b.decode("utf-8")
        if all(ord(c) < 0x80 for c in s) or any(ord(c) >= 0x800 for c in s): return s, False
    except UnicodeDecodeError: pass
    try: return b.decode("gb18030"), True
    except UnicodeDecodeError: return b.decode("utf-8", "backslashreplace"), True
base_out = os.path.realpath(out)
copied, renamed, bumped, skipped = 0, [], 0, 0
src = os.fsencode(src_dir)
for root, dirs, files in os.walk(src):
    rel = os.path.relpath(root, src)
    parts = [] if rel == b"." else rel.split(b"/")
    for f in files:
        comps = [fix(p) for p in parts + [f]]
        dest = os.path.join(out, *[c for c, _ in comps])
        if not os.path.realpath(dest).startswith(base_out + os.sep):
            skipped += 1
            continue
        stem, ext = os.path.splitext(dest)
        n = 2
        while os.path.exists(dest):
            dest = stem + "_" + str(n) + ext
            n += 1
            bumped += 1
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copyfile(os.path.join(root, f), dest)
        copied += 1
        if any(g for _, g in comps): renamed.append(os.path.relpath(dest, out))
print(json.dumps({"copied": copied, "renamed": renamed[:200], "bumped": bumped, "skipped": skipped}, ensure_ascii=True))`;
// 建 WSL 临时目录前先确认有 python3（没有就直接走老路，免得白跑一遍 tsk_recover），并清掉 6 小时前残留的旧临时目录
// （兜底 Solo 被强杀、来不及清理的情况；WSL2 的 /tmp 落在虚拟磁盘上，重启不清，只会越涨越大）。$1 是 JS 生成的路径，按位置参数传入。
const RECOVER_PREP = 'command -v python3 >/dev/null 2>&1 || exit 3; find /tmp -maxdepth 1 -type d -name "solo-recover-*" -mmin +360 -exec rm -rf -- {} + 2>/dev/null; exec mkdir -p -- "$1"';
const RECOVER_TMP_RE = /^\/tmp\/solo-recover-[0-9a-f]{12}$/;
const FSTYPE_RE = /^[a-z0-9]+$/;

/**
 * 2.6.55：解析 mmls 分区表输出，提取可挂载数据分区起始扇区（跳过 Meta / Unallocated / GPT 头 / 扩展壳 / Swap / MSR）。
 * 当模型在整盘镜像（如 .vmdk / .E01 / .img）上直接调 list / cat / istat / fsstat 漏传 offset 时自动定位主分区。
 */
export function parseMmlsPartitions(mmlsOut, { inodeHint = '' } = {}) {
    const rows = [];
    const preferNtfs = /\d+-\d+/.test(String(inodeHint ?? ''));
    for (const line of String(mmlsOut ?? '').split(/\r?\n/)) {
        const m = /^\s*\d+:\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
        if (!m) continue;
        const [, slot, startStr, , lenStr, desc] = m;
        if (slot === 'Meta' || /^[-]+$/.test(slot)) continue;
        if (/^(?:Unallocated|Primary Table|Safety Table|GPT Header|Partition Table|DOS Extended|Win95 Extended|Extended\b|Microsoft reserved|Linux Swap|Swap\b)/i.test(desc)) continue;
        const start = Number(startStr);
        const length = Number(lenStr);
        if (!Number.isInteger(start) || start <= 0 || !Number.isFinite(length) || length <= 0) continue;
        const ntfsScore = preferNtfs && /NTFS|Basic data|0x07/i.test(desc) ? 1 : 0;
        rows.push({ start, length, desc, ntfsScore });
    }
    rows.sort((a, b) => (b.ntfsScore - a.ntfsScore) || (b.length - a.length) || (a.start - b.start));
    const seen = new Set();
    return rows.filter(r => !seen.has(r.start) && seen.add(r.start)).slice(0, 3);
}

export function makeDiskTool(host) {
    // 跑一个 sleuthkit 工具：WSL 下前缀 wsl.exe -d <发行版> --exec，原生下直调。argv 执行，无 shell。
    async function run(tool, toolArgs, ctx, { timeout = 120_000, maxBuffer = 64_000_000, stream = false } = {}) {
        const eng = await resolveEngine(host, ctx);
        const [file, argv] = eng.kind === 'wsl'
            ? ['wsl.exe', ['-d', eng.distro, '--exec', tool, ...toolArgs]]
            : [tool, toolArgs];
        const live = stream ? new TextDecoder() : null;
        const r = await host.exec(file, argv, {
            cwd: ctx.cwd, signal: ctx.signal, timeout, maxBuffer,
            onData: stream ? d => ctx.ui?.toolProgress?.(live.decode(d, { stream: true })) : undefined,
        });
        if (r.aborted) throw Object.assign(new Error('已中断'), { aborted: true });
        return { code: r.code ?? -1, timedOut: Boolean(r.timedOut), stdout: r.stdout, out: cleanOutput(decodeOutput(r.stdout)), err: cleanOutput(decodeOutput(r.stderr)) };
    }
    // 把本机镜像/目录路径变成工具看得到的路径（WSL 下 /mnt，原生下绝对路径）
    const toolPath = (eng, abs) => (eng.kind === 'wsl' ? winToWsl(abs) : abs);

    /** 校验检材路径存在、是文件（支持工作区 3 层裸文件名自动定位）；返回 {abs} */
    function imageOf(input, ctx) {
        const file = String(input.image ?? input.file ?? '').trim();
        if (!file) throw new Error('需要 image：磁盘 / 文件系统镜像的路径（.dd/.raw/.img/.001/.E01/.vmdk/.vhd…，都能直接读）');
        const resolved = resolveWorkspaceFile(ctx.cwd, file);
        if (resolved.candidates.length > 1) {
            throw new Error(`工作目录顶层没有 "${file}"，且子目录找到多个同名磁盘镜像：${resolved.candidates.slice(0, 6).join(', ')}。请传入具体相对路径。`);
        }
        const abs = resolved.path;
        const st = fs.statSync(abs); // 不存在会抛，交给上层
        if (!st.isFile()) throw new Error(`不是文件：${abs}`);
        return { abs };
    }
    // 组装 sleuthkit 通用前缀选项：-o 偏移、-f 文件系统类型（都是受控的类型化输入，不是原样参数）
    function common(input) {
        const a = [];
        if (input.offset !== undefined && input.offset !== null && input.offset !== '') {
            const off = Number(input.offset);
            if (!Number.isInteger(off) || off < 0) throw new Error('offset 必须是非负整数（分区起始扇区，来自 layout/mmls）');
            a.push('-o', String(off));
        }
        if (input.fstype) {
            const ft = String(input.fstype).toLowerCase();
            if (!FSTYPE_RE.test(ft)) throw new Error('fstype 只能是字母数字，如 ext4 / ntfs / fat');
            a.push('-f', ft);
        }
        return a;
    }
    function inodeOf(input) {
        const ino = String(input.inode ?? '').trim();
        if (!ino) throw new Error('需要 inode：元数据地址（看 list 动作里每行开头的编号，如 12 或 12-128-1）');
        if (!INODE_RE.test(ino)) throw new Error(`inode 格式不对：${ino}（应为 12 或 12-128-1 这样的数字）`);
        return ino;
    }
    function boundRows(out, limit) {
        const lines = out.split('\n');
        const trimmed = lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;
        return { shown: trimmed.slice(0, limit).join('\n'), total: trimmed.length, truncated: trimmed.length > limit };
    }
    function reply(ctx, action, body, { full, label, truncated } = {}) {
        let content = body;
        if (truncated) {
            const file = persist(ctx, action, full ?? body);
            if (file) content += `\n\n(输出已截断；完整结果：${file}。要更多就缩小范围——指定目录 inode / 更小的 limit，而不是整盘拉取。)`;
        }
        return { content, display: label };
    }
    const fail = (r, what, detectedParts = []) => {
        const partHint = detectedParts?.length
            ? `（检测到整盘分区表，候选 offset：${detectedParts.map(p => `${p.start} [${p.desc}]`).join('、')}）`
            : '';
        throw new Error(`${what} 失败 (exit=${r.code})：${clip(r.err || r.out, 300)}${partHint}${/not found/i.test(r.err) ? '（WSL 里可能没装 sleuthkit：sudo apt install sleuthkit foremost）' : ''}`);
    };

    return {
        name: 'Disk',
        description: `Examine a local disk or filesystem image with The Sleuth Kit (fls / icat / mmls / fsstat / tsk_recover) plus foremost carving — no GUI, read-only on the evidence. On Windows these run in the already-installed WSL Ubuntu; on Linux/macOS they run directly. Every action takes image = the image path (.dd / .raw / .img / .001 / split / .E01 / .vmdk / .vhd / .aff — all read directly, no conversion or mounting). Typical flow: layout → (note the partition offset) → list → icat the inode you want, or recover/carve for deleted data.
- "layout": mmls (partition table) + img_stat (format, size; for E01 the stored MD5) — and for an E01 also ewfinfo: case number, examiner, evidence number, notes, acquisition date, stored MD5/SHA1. START HERE on a whole-disk image to get each partition's start sector, then pass it as offset to the other actions. A single-filesystem image has no table — just use it without offset.
- "fsstat": filesystem details (type, block size, volume label, timestamps). Confirms the fs and that the offset is right.
- "list": fls -r -p — every file and directory with its inode; DELETED entries are marked with "*". Pass inode to list just one directory. This is how you browse the image and find inodes.
- "cat": icat — the content of ONE file by its inode (from list). Text is shown inline; binary is saved to a file with its SHA-256. Works on deleted files too (recovers their content if the blocks survive).
- "istat": inode metadata — allocated/deleted, size, MAC times, block list — for one inode.
- "timeline": fls + mactime — a MAC-time timeline of the whole filesystem (CSV), deleted files included. Good for "what happened when".
- "recover": tsk_recover — bulk-extract files into this session's analysis folder. all=true also recovers deleted / unallocated files (the usual forensic choice).
- "carve": foremost — recover files by signature from a raw image or unallocated space, when there is no usable filesystem. Writes into the analysis folder.
- "strings": srch_strings over the raw image (optionally only a partition via offset) — hunt for a flag / keyword in slack and unallocated space; pass contains to keep only lines with that substring.
Output is bounded; the full result is written to a file (the active case's raw/ folder, else ${path.join(PATHS.home, 'disk')}) and the path returned. Recovered / carved files are hashed (SHA-256) so you can record them with the Case tool. Secrets you find are evidence — report them verbatim, do not mask. E01 (EnCase), VMDK, VHD and AFF are opened by Sleuth Kit itself (built with libewf / libvmdk / libvhdi / afflib) — do NOT convert them to raw first; layout shows the detected Image Type. Only if a build lacks one of those libraries does layout fail to open it; then convert that image to raw.`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ACTIONS },
                image: { type: 'string', description: 'Path to the disk / filesystem image. Required.' },
                offset: { type: 'integer', description: 'Partition start sector (from layout/mmls), e.g. 2048. Omit for a single-filesystem image.' },
                inode: { type: 'string', description: 'cat / istat (required): the metadata address from list, e.g. 12 or 12-128-1. list: optional directory inode to list only that folder.' },
                fstype: { type: 'string', description: 'Optional filesystem type hint if auto-detect fails, e.g. ext4 / ntfs / fat / hfs.' },
                all: { type: 'boolean', description: 'recover: also recover deleted / unallocated files (-e). Usually true for forensics.' },
                contains: { type: 'string', description: 'strings: keep only lines containing this substring (plain text, not a regex).' },
                limit: { type: 'integer', description: 'Max rows to return (default 300; full result still saved to a file).' },
                timeout: { type: 'integer', description: 'Timeout in ms (default 120000, max 600000).' },
            },
            required: ['action', 'image'],
        },
        // 只读检材：可与别的只读调用并行；恢复/雕刻每次写进独立子目录，不相互抢。
        readOnly: true,
        ruleArg: i => String(i?.image ?? i?.file ?? ''),
        paths: (i, cwd) => (i?.image || i?.file ? [path.resolve(cwd, String(i.image ?? i.file))] : []),
        label: i => {
            const f = i?.image || i?.file ? path.basename(String(i.image ?? i.file)) : '';
            const extra = (i?.action === 'cat' || i?.action === 'istat') && i?.inode ? `inode ${i.inode}`
                : i?.action === 'strings' && i?.contains ? clip(i.contains, 30)
                : i?.offset ? `@${i.offset}` : '';
            return [i?.action, f, extra].filter(Boolean).join(' · ');
        },
        async run(input, ctx) {
            const action = String(input.action ?? '');
            if (!ACTIONS.includes(action)) throw new Error(`Unknown action "${action}". Use: ${ACTIONS.join(', ')}`);
            const eng = await resolveEngine(host, ctx);
            const limit = Math.min(Math.max(Number(input.limit) || 300, 1), 20_000);
            const timeout = Math.min(Math.max(Number(input.timeout) || 120_000, 1000), 600_000);
            const { abs } = imageOf(input, ctx);
            const img = toolPath(eng, abs);
            const co = common(input);

            const hasExplicitOffset = input.offset !== undefined && input.offset !== null && input.offset !== '';
            const autoNote = part => part ? `[自动识别分区偏移 offset=${part.start}（${part.desc}）]\n` : '';
            const tryWithAutoOffset = async (execFn, { inodeHint = '' } = {}) => {
                const first = await execFn(co);
                if (first.ok || hasExplicitOffset) return { ...first, autoPart: null, detectedParts: [] };
                const mm = await run('mmls', [img], ctx, { timeout: Math.min(timeout, 30_000) }).catch(() => null);
                const parts = mm && mm.code === 0 ? parseMmlsPartitions(mm.out, { inodeHint }) : [];
                for (const part of parts) {
                    const retry = await execFn(['-o', String(part.start), ...co]);
                    if (retry.ok) return { ...retry, autoPart: part, detectedParts: parts };
                }
                return { ...first, autoPart: null, detectedParts: parts };
            };

            switch (action) {
                case 'layout': {
                    const parts = [];
                    const mm = await run('mmls', [...co, img], ctx, { timeout });
                    if (mm.code === 0 && mm.out.trim()) parts.push(`=== mmls（分区表；用 Start 列的扇区号做 offset）===\n${mm.out.trim()}`);
                    const is = await run('img_stat', [img], ctx, { timeout }).catch(() => null);
                    if (is && is.out.trim()) parts.push(`=== img_stat（镜像格式）===\n${is.out.trim()}`);
                    // E01：img_stat 只给存储的 MD5；案件号 / 检验员 / 证据号 / 备注 / 采集时间要 ewfinfo（取证题常问）。
                    // ewfinfo 只读文件头，再大的镜像也很快；分卷给第一段即可。没装 ewf-tools 就跳过并提示，不报错。
                    if (is && /Image Type:\s*ewf/i.test(is.out)) {
                        const ei = await run('ewfinfo', [img], ctx, { timeout: 60_000 }).catch(() => null);
                        if (ei && ei.code === 0 && ei.out.trim()) parts.push(`=== ewfinfo（E01 采集元数据：案件号 / 检验员 / 证据号 / 备注 / 采集时间 / 存储的哈希）===\n${ei.out.trim()}`);
                        else parts.push('（这是 E01。装上 ewf-tools 后，这里还会显示采集元数据：案件号、检验员、证据号、备注、采集时间。）');
                    }
                    if (!parts.length) {
                        // mmls 失败通常是没有分区表（单一文件系统）——提示直接用，不必 offset
                        const hint = mm.err.trim() ? `\n（mmls：${clip(mm.err, 200)}）` : '';
                        return { content: `没读到分区表——这多半是一整个文件系统的镜像（不是整盘），直接对它用 fsstat / list，不用 offset。${hint}`, display: '无分区表 · 单一文件系统' };
                    }
                    const full = parts.join('\n\n');
                    return reply(ctx, action, full.length > 12_000 ? full.slice(0, 12_000) : full, { full, truncated: full.length > 12_000, label: path.basename(abs) });
                }
                case 'fsstat': {
                    const res = await tryWithAutoOffset(async coOpts => {
                        const r = await run('fsstat', [...coOpts, img], ctx, { timeout });
                        return { ok: !(r.code !== 0 && !r.out.trim()), r };
                    });
                    if (!res.ok) fail(res.r, 'fsstat', res.detectedParts);
                    const full = autoNote(res.autoPart) + res.r.out;
                    return reply(ctx, action, full.length > 12_000 ? full.slice(0, 12_000) : full, { full, truncated: full.length > 12_000, label: '文件系统信息' });
                }
                case 'list': {
                    const inoArg = (input.inode !== undefined && input.inode !== null && input.inode !== '') ? [inodeOf(input)] : [];
                    const res = await tryWithAutoOffset(async coOpts => {
                        const r = await run('fls', ['-r', '-p', ...coOpts, img, ...inoArg], ctx, { timeout });
                        return { ok: !(r.code !== 0 && !r.out.trim()), r };
                    }, { inodeHint: inoArg[0] || '' });
                    if (!res.ok) fail(res.r, 'list', res.detectedParts);
                    const r = res.r;
                    const { shown, total, truncated } = boundRows(r.out, limit);
                    const head = autoNote(res.autoPart) + '每行：类型 [*=已删] inode:\t路径（d/d=目录 r/r=普通文件；* 号=已删除；-/r 这类前半是 - 的，是目录项里的类型已丢失的已删项）\n';
                    // 孤儿项：找不到父目录的元数据项（NTFS 里 MFT 16-23 是系统保留项，新盘就有一串）——提示先看有完整路径的已删文件
                    const orphans = r.out.includes('$OrphanFiles/') ? '\n\n（$OrphanFiles 下的 OrphanFile-N 是找不到父目录的元数据项：多数是系统保留项或父目录已被覆盖的残留。先看上面带完整路径的已删文件，再回头翻孤儿项。）' : '';
                    return reply(ctx, action, shown ? head + shown + orphans : autoNote(res.autoPart) + '(空，或这个 offset 上没有可识别的文件系统)', { full: r.out, truncated, label: `${total} 条` });
                }
                case 'cat': {
                    const ino = inodeOf(input);
                    const res = await tryWithAutoOffset(async coOpts => {
                        const r = await run('icat', [...coOpts, img, ino], ctx, { timeout, maxBuffer: 64_000_000 });
                        return { ok: !(r.code !== 0 && (!r.stdout || !r.stdout.length)), r };
                    }, { inodeHint: ino });
                    if (!res.ok) fail(res.r, 'cat', res.detectedParts);
                    const r = res.r;
                    const notePrefix = autoNote(res.autoPart);
                    const buf = Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout ?? []);
                    if (!buf.length) return { content: `${notePrefix}inode ${ino} 没有内容（可能是空文件、纯元数据，或已删文件的数据块被覆盖了）。`, display: '空' };
                    let text = null;
                    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { }
                    const hex = buf.subarray(0, 8).toString('hex').toLowerCase();
                    const magicHit = BIN_MAGIC.some(m => hex.startsWith(m));
                    const printable = text !== null && [...text.slice(0, 4096)].filter(ch => ch < ' ' && !'\t\r\n'.includes(ch)).length <= Math.max(2, Math.min(text.length, 4096) * 0.02);
                    if (printable && !magicHit) {
                        const shown = text.length > 12_000 ? text.slice(0, 12_000) : text;
                        return reply(ctx, action, `${notePrefix}inode ${ino}（${buf.length} 字节）：\n${shown}`, { full: text, truncated: text.length > 12_000, label: `inode ${ino} · ${buf.length} 字节` });
                    }
                    const file = path.join(analysisDir(ctx), `icat-inode${ino.replace(/[^0-9-]/g, '')}.bin`);
                    fs.writeFileSync(file, buf);
                    const magic = buf.subarray(0, 16).toString('hex').replace(/(..)/g, '$1 ').trim();
                    return { content: `${notePrefix}inode ${ino} 是二进制（${buf.length} 字节），已存到 ${file}\nSHA-256 ${await sha256File(file)}\n开头字节：${magic}\n要存证就 Case evidence_add file=<上面的路径>；不认识的格式交给 file-triage 技能。`, display: `二进制 ${buf.length} 字节` };
                }
                case 'istat': {
                    const ino = inodeOf(input);
                    const res = await tryWithAutoOffset(async coOpts => {
                        const r = await run('istat', [...coOpts, img, ino], ctx, { timeout });
                        return { ok: !(r.code !== 0 && !r.out.trim()), r };
                    }, { inodeHint: ino });
                    if (!res.ok) fail(res.r, 'istat', res.detectedParts);
                    const full = autoNote(res.autoPart) + res.r.out;
                    return reply(ctx, action, full.length > 10_000 ? full.slice(0, 10_000) : full, { full, truncated: full.length > 10_000, label: `inode ${ino}` });
                }
                case 'timeline': {
                    // fls -m 产出 bodyfile → 写到分析目录 → mactime 排序成 CSV
                    const res = await tryWithAutoOffset(async coOpts => {
                        const r = await run('fls', ['-m', '/', '-r', ...coOpts, img], ctx, { timeout });
                        return { ok: !(r.code !== 0 && !r.out.trim()), r };
                    });
                    if (!res.ok) fail(res.r, 'timeline', res.detectedParts);
                    const body = res.r;
                    if (!body.out.trim()) return { content: '(没有可建时间线的文件)', display: '空' };
                    const bf = path.join(analysisDir(ctx), `bodyfile-${Date.now()}.txt`);
                    fs.writeFileSync(bf, body.out);
                    const mt = await run('mactime', ['-b', toolPath(eng, bf), '-d'], ctx, { timeout }).catch(() => null);
                    try { fs.unlinkSync(bf); } catch { }
                    const out = mt && mt.out.trim() ? mt.out : body.out; // mactime 不可用就退回 bodyfile
                    const { shown, total, truncated } = boundRows(out, limit);
                    return reply(ctx, action, autoNote(res.autoPart) + shown, { full: out, truncated, label: `${total} 行时间线` });
                }
                case 'recover': {
                    const stamp = new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').slice(0, 15);
                    // 每次调用独立子目录（带随机后缀）：同一分钟内两次 recover 不会撞目录、混文件
                    const outDir = path.join(analysisDir(ctx), `recover-${stamp}-${crypto.randomBytes(3).toString('hex')}`);
                    fs.mkdirSync(outDir, { recursive: true });
                    const flags = [];
                    if (input.all !== false) flags.push('-e'); // 默认连已删/未分配一起恢复
                    flags.push(...co);
                    const long = { timeout: Math.max(timeout, 180_000) };
                    const notes = [];
                    let r = null, info = null;
                    if (eng.kind === 'wsl') {
                        const tmp = `/tmp/solo-recover-${crypto.randomBytes(6).toString('hex')}`;
                        try {
                            const prep = await run('sh', ['-c', RECOVER_PREP, 'sh', tmp], ctx, { timeout: 60_000 });
                            if (prep.code === 0) { // 3 = WSL 里没有 python3：直接走下面的老路
                                r = await run('tsk_recover', [...flags, img, tmp], ctx, long);
                                const fx = await run('python3', ['-I', '-c', RECOVER_FIXUP, tmp, toolPath(eng, outDir)], ctx, long);
                                try { info = JSON.parse(fx.out.trim().split('\n').filter(Boolean).pop() ?? ''); } catch { info = null; }
                                if (info) Object.assign(info, { code: r.code, out: r.out, err: r.err });
                                else { // 还原脚本出错：清掉半成品，退回直接恢复（GBK 文件名会显示成 �，下面会提示）
                                    try { fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(outDir, { recursive: true }); } catch { }
                                }
                            }
                        }
                        finally {
                            // 成功、出错、被中断都要删 WSL 里的临时目录；这次清理不挂在（可能已中断的）signal 上，否则清理本身也会被取消
                            if (RECOVER_TMP_RE.test(tmp))
                                await run('rm', ['-rf', '--', tmp], { ...ctx, signal: undefined }, { timeout: 120_000 }).catch(() => { });
                        }
                    }
                    if (!info) r = await run('tsk_recover', [...flags, img, toolPath(eng, outDir)], ctx, long);
                    const claimed = Number(/Files Recovered:\s*(\d+)/.exec(info ? info.out : r.out)?.[1] ?? NaN);
                    let files = [];
                    try { files = fs.readdirSync(outDir, { recursive: true }).map(n => path.join(outDir, String(n))).filter(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }); } catch { }
                    if (!files.length) {
                        try { fs.rmdirSync(outDir, { recursive: true }); } catch { }
                        if (info && info.code !== 0) fail({ code: info.code, err: info.err, out: info.out }, 'recover');
                        if (!info && r.code !== 0) fail(r, 'recover');
                        return { content: '没有恢复出文件（这个 offset 上没有可识别的文件系统，或没有可恢复的文件）。', display: '0 个文件' };
                    }
                    if (info) {
                        if (info.renamed?.length) notes.push(`其中 ${info.renamed.length} 个文件的原文件名不是 UTF-8（GBK 编码），已按 GBK 还原成中文名${info.renamed.length <= 5 ? `：${info.renamed.join('、')}` : ''}。`);
                        if (info.bumped) notes.push(`有 ${info.bumped} 个文件与别的文件同名，已自动加 _2、_3 后缀，没有覆盖。`);
                    }
                    else {
                        if (files.some(f => path.basename(f).includes('�'))) notes.push('有文件的原文件名不是 UTF-8（多为 GBK），这里显示成了 �：原名请看 list，要可靠拿到内容就对相应 inode 用 cat 逐个抠。');
                        if (Number.isFinite(claimed) && claimed > files.length) notes.push(`tsk_recover 报告恢复了 ${claimed} 个，实际落盘只有 ${files.length} 个：有 ${claimed - files.length} 个因为文件名编码撞名被覆盖了——请对 list 里相应的 inode 用 cat 单独抠出来。`);
                    }
                    const rows = [];
                    for (const fp of files.slice(0, 500)) {
                        let size = 0; try { size = fs.statSync(fp).size; } catch { }
                        rows.push(`${path.relative(outDir, fp)}\t${size}\t${size ? await sha256File(fp) : '-'}`);
                    }
                    const extra = files.length > 500 ? `\n…另有 ${files.length - 500} 个，见目录。` : '';
                    return reply(ctx, action, `✓ 恢复 ${files.length} 个文件到 ${outDir}\n${notes.length ? `${notes.join('\n')}\n` : ''}相对路径\t字节\tSHA-256\n${rows.join('\n')}${extra}\n\n要存证就 Case evidence_add file=<完整路径>。`, { full: rows.join('\n'), truncated: false, label: `恢复 ${files.length} 个` });
                }
                case 'carve': {
                    const stamp = new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').slice(0, 15);
                    // foremost 要求输出目录不存在，交给它建；带随机后缀保证每次调用不撞
                    const outDir = path.join(analysisDir(ctx), `carve-${stamp}-${crypto.randomBytes(3).toString('hex')}`);
                    const r = await run('foremost', ['-o', toolPath(eng, outDir), '-i', img], ctx, { timeout: Math.max(timeout, 180_000) });
                    let files = [];
                    try { files = fs.readdirSync(outDir, { recursive: true }).map(n => path.join(outDir, String(n))).filter(p => { try { return fs.statSync(p).isFile() && path.basename(p) !== 'audit.txt'; } catch { return false; } }); } catch { }
                    if (!files.length) {
                        if (r.code !== 0 && !fs.existsSync(outDir)) fail(r, 'carve');
                        return { content: `foremost 没雕刻出文件（这段数据里没有它认识的文件签名）。审计见 ${path.join(outDir, 'audit.txt')}。`, display: '0 个文件' };
                    }
                    const rows = [];
                    for (const fp of files.slice(0, 500)) {
                        let size = 0; try { size = fs.statSync(fp).size; } catch { }
                        rows.push(`${path.relative(outDir, fp)}\t${size}\t${size ? await sha256File(fp) : '-'}`);
                    }
                    const extra = files.length > 500 ? `\n…另有 ${files.length - 500} 个。` : '';
                    return reply(ctx, action, `✓ 雕刻 ${files.length} 个文件到 ${outDir}\n相对路径\t字节\tSHA-256\n${rows.join('\n')}${extra}\n\n要存证就 Case evidence_add file=<完整路径>。`, { full: rows.join('\n'), truncated: false, label: `雕刻 ${files.length} 个` });
                }
                case 'strings': {
                    // srch_strings 读整个原始镜像（-o/-f 对它无意义，不传 common）；要只看某分区先 recover 再 Grep
                    const r = await run('srch_strings', ['-a', img], ctx, { timeout, maxBuffer: 80_000_000, stream: true });
                    if (r.code !== 0 && !r.out.trim()) fail(r, 'strings');
                    let out = r.out;
                    const sub = String(input.contains ?? '').trim();
                    if (sub) out = out.split('\n').filter(l => l.includes(sub)).join('\n'); // 纯子串过滤，不用正则（免 ReDoS）
                    const { shown, total, truncated } = boundRows(out, limit);
                    return reply(ctx, action, shown || (sub ? `没有包含「${sub}」的字符串。` : '(没有可打印字符串)'), { full: out, truncated, label: sub ? `含「${clip(sub, 20)}」${total} 行` : `${total} 行` });
                }
            }
            throw new Error(`Unhandled action ${action}`);
        },
    };
}
