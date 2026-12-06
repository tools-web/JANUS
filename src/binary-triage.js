/**
 * Solo Desktop 原生零依赖二进制结构与安全防护静态分诊引擎（BinaryTriage）
 *
 * 在不依赖 WSL / checksec / IDA / Python pefile 的前提下，毫秒级只读解析：
 *   1. ELF (32/64-bit, LSB/MSB)：架构、PIE、NX、RELRO（Partial/Full）、Stack Canary、FORTIFY、Stripped、
 *      RWX 可写可执行段、动态链接器 PT_INTERP、RPATH/RUNPATH 劫持风险、Go/Rust 语言特征、Pwn 危险函数与沙箱符号（seccomp/ptrace）
 *   2. PE / PE32+ (.exe/.dll/.sys/.efi)：架构、子系统、UTC 编译时间戳异常（未来/归零/Delphi 伪造）、
 *      ASLR / HighEntropyVA / DEP(NX) / CFG / Authenticode 签名目录、PDB 调试路径泄漏、TLS 反调试回调、
 *      节区香农熵与壳特征（UPX / VMProtect / Themida / RWX 节 / 尾随 Overlay）、Win32 敏感导入 API → MITRE ATT&CK 映射
 *   3. Mach-O（含 Fat Universal Binary）、Android DEX / APK / WebAssembly 基础头部与原生库清单
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const MAX_READ_BYTES = 32 * 1024 * 1024; // 最多读取前 32MB 做结构与符号扫描，大文件流式算 SHA-256

export function shannonEntropy(buf, offset = 0, length = buf.length - offset) {
    const end = Math.min(buf.length, offset + Math.max(0, length));
    const total = end - offset;
    if (total <= 0) return 0;
    const freq = new Uint32Array(256);
    for (let i = offset; i < end; i++) freq[buf[i]]++;
    let h = 0;
    for (let i = 0; i < 256; i++) {
        const c = freq[i];
        if (!c) continue;
        const p = c / total;
        h -= p * Math.log2(p);
    }
    return Number(h.toFixed(2));
}

function readCString(buf, offset, maxLen = 256) {
    if (offset < 0 || offset >= buf.length) return '';
    const end = Math.min(buf.length, offset + maxLen);
    let i = offset;
    while (i < end && buf[i] !== 0) i++;
    return buf.subarray(offset, i).toString('utf8').replace(/[^\x20-\x7e]/g, '');
}

async function computeFileSha256(filePath, headBuf, totalSize) {
    if (totalSize <= headBuf.length) {
        return crypto.createHash('sha256').update(headBuf).digest('hex');
    }
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const rs = fs.createReadStream(filePath);
        rs.on('data', chunk => hash.update(chunk));
        rs.on('error', reject);
        rs.on('end', () => resolve(hash.digest('hex')));
    });
}

// ───────────────────────── ELF 解析（内置原生 checksec + Pwn 审计） ─────────────────────────

const ELF_MACHINES = {
    0x03: 'x86 (i386)',
    0x08: 'MIPS',
    0x14: 'PowerPC',
    0x15: 'PowerPC64',
    0x28: 'ARM',
    0x3e: 'x86_64 (AMD64)',
    0xb7: 'AArch64 (ARM64)',
    0xf3: 'RISC-V',
};

const ELF_TYPES = {
    1: 'ET_REL (Relocatable .o)',
    2: 'ET_EXEC (Executable)',
    3: 'ET_DYN (Shared Object / PIE)',
    4: 'ET_CORE (Core Dump)',
};

const ELF_DANGEROUS_SINKS = [
    'gets', 'strcpy', 'strcat', 'sprintf', 'vsprintf', 'scanf', '__isoc99_scanf', 'fscanf',
    'system', 'popen', 'execve', 'execl', 'execvp', 'dlopen', 'mprotect', 'mmap', 'fgets', 'read', 'printf',
];

const ELF_SANDBOX_SYMS = [
    'seccomp_init', 'seccomp_rule_add', 'prctl', 'ptrace', 'chroot', 'setuid', 'setresuid', 'alarm',
];

export function parseElfBuffer(buf) {
    if (buf.length < 52) throw new Error('ELF 文件头过短');
    const eiClass = buf[4]; // 1 = 32-bit, 2 = 64-bit
    const eiData = buf[5];  // 1 = little-endian, 2 = big-endian
    const is64 = eiClass === 2;
    const le = eiData !== 2;

    const u16 = off => (le ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
    const u32 = off => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
    const u64 = off => Number(le ? buf.readBigUInt64LE(off) : buf.readBigUInt64BE(off));
    const s64 = off => Number(le ? buf.readBigInt64LE(off) : buf.readBigInt64BE(off));

    const eType = u16(16);
    const eMachine = u16(18);
    const entry = is64 ? u64(24) : u32(24);
    const phOff = is64 ? u64(32) : u32(28);
    const shOff = is64 ? u64(40) : u32(32);
    const phEntSize = u16(is64 ? 54 : 42);
    const phNum = u16(is64 ? 56 : 44);
    const shEntSize = u16(is64 ? 58 : 46);
    const shNum = u16(is64 ? 60 : 48);
    const shStrNdx = u16(is64 ? 62 : 50);

    let hasGnuStack = false;
    let gnuStackExec = false;
    let hasRelro = false;
    let interp = '';
    const loadSegments = [];
    const rwxSegments = [];
    let dynOffset = 0;
    let dynSize = 0;

    // 1. Program Headers
    if (phOff > 0 && phEntSize >= (is64 ? 56 : 32) && phNum > 0 && phNum <= 512) {
        for (let i = 0; i < phNum; i++) {
            const base = phOff + i * phEntSize;
            if (base + phEntSize > buf.length) break;
            const pType = u32(base);
            const pFlags = is64 ? u32(base + 4) : u32(base + 24);
            const pOffset = is64 ? u64(base + 8) : u32(base + 4);
            const pVaddr = is64 ? u64(base + 16) : u32(base + 8);
            const pFilesz = is64 ? u64(base + 32) : u32(base + 16);
            const pMemsz = is64 ? u64(base + 40) : u32(base + 20);

            if (pType === 1) { // PT_LOAD
                loadSegments.push({ vaddr: pVaddr, offset: pOffset, filesz: pFilesz, memsz: pMemsz, flags: pFlags });
                if ((pFlags & 0x7) === 0x7) {
                    rwxSegments.push(`0x${pVaddr.toString(16)} (filesz=${pFilesz}B)`);
                }
            } else if (pType === 2) { // PT_DYNAMIC
                dynOffset = pOffset;
                dynSize = pFilesz;
            } else if (pType === 3) { // PT_INTERP
                if (pOffset + pFilesz <= buf.length && pFilesz > 0 && pFilesz < 512) {
                    interp = readCString(buf, pOffset, pFilesz);
                }
            } else if (pType === 0x6474e551) { // PT_GNU_STACK
                hasGnuStack = true;
                gnuStackExec = Boolean(pFlags & 0x1); // PF_X
            } else if (pType === 0x6474e552) { // PT_GNU_RELRO
                hasRelro = true;
            }
        }
    }

    const vaddrToOffset = vaddr => {
        for (const seg of loadSegments) {
            if (vaddr >= seg.vaddr && vaddr < seg.vaddr + Math.max(seg.filesz, 1)) {
                return seg.offset + (vaddr - seg.vaddr);
            }
        }
        return -1;
    };

    // 2. Section Headers
    let stripped = true;
    const sectionNames = [];
    const sectionsMeta = [];
    const stringTableRanges = [];
    const symSections = [];
    const relSections = [];
    const noteRanges = [];
    for (let i = 0; i < phNum && phOff > 0 && phEntSize >= (is64 ? 56 : 32); i++) {
        const base = phOff + i * phEntSize;
        if (base + phEntSize > buf.length) break;
        if (u32(base) === 4) { // PT_NOTE
            const pOffset = is64 ? u64(base + 8) : u32(base + 4);
            const pFilesz = is64 ? u64(base + 32) : u32(base + 16);
            if (pOffset > 0 && pFilesz > 0 && pFilesz <= 262144 && pOffset + pFilesz <= buf.length)
                noteRanges.push({ offset: pOffset, size: pFilesz });
        }
    }
    let shStrOff = -1;
    let shStrSize = 0;
    if (shOff > 0 && shEntSize >= (is64 ? 64 : 40) && shNum > 0 && shNum <= 4096) {
        if (shStrNdx < shNum) {
            const sb = shOff + shStrNdx * shEntSize;
            if (sb + shEntSize <= buf.length) {
                shStrOff = is64 ? u64(sb + 24) : u32(sb + 16);
                shStrSize = is64 ? u64(sb + 32) : u32(sb + 20);
            }
        }
        for (let i = 0; i < shNum; i++) {
            const base = shOff + i * shEntSize;
            if (base + shEntSize > buf.length) break;
            const shNameIdx = u32(base);
            const shType = u32(base + 4);
            const sVaddr = is64 ? u64(base + 16) : u32(base + 12);
            const sOff = is64 ? u64(base + 24) : u32(base + 16);
            const sSize = is64 ? u64(base + 32) : u32(base + 20);
            const shLink = u32(base + (is64 ? 40 : 24));
            const sEntSz = is64 ? u64(base + 56) : u32(base + 36);
            let name = '';
            if (shStrOff >= 0 && shNameIdx < shStrSize && shStrOff + shNameIdx < buf.length) {
                name = readCString(buf, shStrOff + shNameIdx, 96);
            }
            sectionsMeta.push({ name, shType, vaddr: sVaddr, offset: sOff, size: sSize, link: shLink, entSize: sEntSz });
            if (name) sectionNames.push(name);
            if (shType === 2) stripped = false; // SHT_SYMTAB
            if ((shType === 2 || shType === 11) && sOff > 0 && sSize > 0 && sOff < buf.length) {
                symSections.push({ name, shType, offset: sOff, size: Math.min(sSize, buf.length - sOff), link: shLink, entSize: sEntSz || (is64 ? 24 : 16) });
            }
            if ((shType === 4 || shType === 9) && sOff > 0 && sSize > 0 && sOff < buf.length) {
                relSections.push({ name, shType, offset: sOff, size: Math.min(sSize, buf.length - sOff), link: shLink, entSize: sEntSz || (shType === 4 ? (is64 ? 24 : 12) : (is64 ? 16 : 8)) });
            }
            if (shType === 7 && sOff > 0 && sSize > 0 && sSize <= 262144 && sOff + sSize <= buf.length) {
                noteRanges.push({ offset: sOff, size: sSize });
            }
            if (shType === 3 && sOff > 0 && sSize > 0 && sOff < buf.length) { // SHT_STRTAB (.dynstr / .strtab)
                if (name !== '.shstrtab') {
                    stringTableRanges.push({ name, offset: sOff, size: Math.min(sSize, buf.length - sOff) });
                }
            }
            if (shType === 6 && !dynOffset) { // SHT_DYNAMIC fallback
                dynOffset = sOff;
                dynSize = sSize;
            }
        }
    }

    // 3. Dynamic Table (.dynamic): BIND_NOW, PIE flag, NEEDED libs, RPATH / RUNPATH
    let bindNow = false;
    let df1Pie = false;
    const dtNeededIdx = [];
    const rpathIdx = [];
    const runpathIdx = [];
    let dynStrVaddr = 0;
    if (dynOffset > 0 && dynSize > 0 && dynOffset < buf.length) {
        const entSz = is64 ? 16 : 8;
        const limit = Math.min(buf.length, dynOffset + dynSize);
        for (let p = dynOffset; p + entSz <= limit; p += entSz) {
            const tag = is64 ? s64(p) : buf.readInt32LE(p);
            const val = is64 ? u64(p + 8) : u32(p + 4);
            if (tag === 0) break; // DT_NULL
            if (tag === 1) dtNeededIdx.push(val); // DT_NEEDED
            else if (tag === 5) dynStrVaddr = val; // DT_STRTAB
            else if (tag === 15) rpathIdx.push(val); // DT_RPATH
            else if (tag === 29) runpathIdx.push(val); // DT_RUNPATH
            else if (tag === 24) bindNow = true; // DT_BIND_NOW
            else if (tag === 30 && (val & 0x8)) bindNow = true; // DT_FLAGS & DF_BIND_NOW
            else if (tag === 0x6ffffffb) { // DT_FLAGS_1
                if (val & 0x1) bindNow = true; // DF_1_NOW
                if (val & 0x08000000) df1Pie = true; // DF_1_PIE
            }
        }
    }

    let dynStrFileOff = dynStrVaddr ? vaddrToOffset(dynStrVaddr) : -1;
    if (dynStrFileOff < 0) {
        const ds = stringTableRanges.find(r => r.name === '.dynstr');
        if (ds) dynStrFileOff = ds.offset;
    }

    const neededLibs = [];
    const rpaths = [];
    if (dynStrFileOff >= 0 && dynStrFileOff < buf.length) {
        for (const idx of dtNeededIdx.slice(0, 32)) {
            const s = readCString(buf, dynStrFileOff + idx, 128);
            if (s) neededLibs.push(s);
        }
        for (const idx of rpathIdx) {
            const s = readCString(buf, dynStrFileOff + idx, 256);
            if (s) rpaths.push(`RPATH=${s}`);
        }
        for (const idx of runpathIdx) {
            const s = readCString(buf, dynStrFileOff + idx, 256);
            if (s) rpaths.push(`RUNPATH=${s}`);
        }
    }

    // 4. Symbol / String Table Scanning (Canary, FORTIFY, Dangerous Sinks, Sandbox)
    const allSyms = new Set();
    for (const r of stringTableRanges) {
        const end = Math.min(buf.length, r.offset + Math.min(r.size, 2 * 1024 * 1024));
        let cur = r.offset;
        for (let i = r.offset; i < end; i++) {
            if (buf[i] === 0) {
                if (i > cur && i - cur <= 96) {
                    const sym = buf.subarray(cur, i).toString('utf8');
                    const clean = sym.split('@@')[0].split('@')[0];
                    if (clean) allSyms.add(clean);
                }
                cur = i + 1;
            }
        }
    }
    // Stripped static/sstrip fallback: lightweight ASCII probe if no string tables
    const rawAscii = stringTableRanges.length === 0 ? buf.subarray(0, Math.min(buf.length, 4 * 1024 * 1024)).toString('latin1') : '';
    const hasSym = name => allSyms.has(name) || (rawAscii ? rawAscii.includes(name) : false);

    const canary = hasSym('__stack_chk_fail') || hasSym('__stack_chk_guard') || hasSym('__intel_security_cookie');
    let fortify = false;
    for (const s of allSyms) {
        if (/^__[a-z0-9_]+_chk$/.test(s)) {
            fortify = true;
            break;
        }
    }

    const dangerousImports = ELF_DANGEROUS_SINKS.filter(hasSym);
    const sandboxIndicators = ELF_SANDBOX_SYMS.filter(hasSym);

    // Mitigations summary (checksec parity)
    const relro = hasRelro ? (bindNow ? 'Full RELRO' : 'Partial RELRO') : 'No RELRO';
    const nx = !hasGnuStack ? 'NX enabled (implicit/no PT_GNU_STACK)' : (gnuStackExec ? 'NX disabled (RWX stack!)' : 'NX enabled');
    const pie = eType === 3
        ? (interp || df1Pie ? 'PIE enabled' : 'DSO (Shared Library, position-independent)')
        : (eType === 2 ? `No PIE (fixed base 0x${(loadSegments[0]?.vaddr ?? entry).toString(16)})` : ELF_TYPES[eType] || `type=${eType}`);

    const langHints = [];
    if (sectionNames.some(s => s.includes('gopclntab') || s.includes('go.buildinfo')) || hasSym('runtime.main')) langHints.push('Go');
    if (sectionNames.some(s => s.includes('.rustc')) || [...allSyms].some(s => s.startsWith('_ZN4core') || s.includes('rust_eh_personality'))) langHints.push('Rust');
    if ([...allSyms].some(s => s.startsWith('_ZSt') || s.includes('__gxx_personality'))) langHints.push('C++');
    if (!langHints.length) langHints.push('C / Native');

    const hijackedRpath = rpaths.filter(r => /(?:^|=|:)(?:\.|\$ORIGIN|\.\.|\/tmp|\/var\/tmp)(?::|\/|$)/.test(r));

    // 1.7.0：Go 静态/动态二进制自动提取用户包符号（main.*）与非标准库 .go 源码路径（加速 chugga_chugga 类约束逆向）
    let goMetadata = null;
    if (langHints.includes('Go')) {
        const goScanText = buf.subarray(0, Math.min(buf.length, 8 * 1024 * 1024)).toString('latin1');
        const mainFuncs = new Set();
        for (const m of goScanText.matchAll(/\bmain\.([A-Za-z0-9_]{2,64})\b/g)) {
            const fn = m[1];
            if (!/^(?:init(?:\.\d+)?|inittask|stmp_\d+|statictmp_\d+)$/.test(fn))
                mainFuncs.add(`main.${fn}`);
            if (mainFuncs.size >= 30) break;
        }
        const goSources = new Set();
        for (const m of goScanText.matchAll(/(?:\/[A-Za-z0-9_.-]+){2,}\/[A-Za-z0-9_.-]+\.go\b/g)) {
            const p = m[0];
            if (!/\/(?:usr\/local\/go|go\/pkg\/mod|go\/src|golang\.org|runtime|internal|reflect|syscall|fmt|os|io|sync|net)\//.test(p))
                goSources.add(p);
            if (goSources.size >= 12) break;
        }
        if (mainFuncs.size || goSources.size) {
            goMetadata = {
                mainFunctions: [...mainFuncs],
                sourceFiles: [...goSources],
            };
        }
    }

    // 1.8.0：ELF GNU Build-ID、用户自定义符号虚拟地址表（.symtab/.dynsym）、GOT 重定位表与关键常量地址定位
    let buildId = '';
    for (const nr of noteRanges) {
        let p = nr.offset;
        const end = nr.offset + nr.size;
        while (p + 12 <= end && !buildId) {
            const namesz = u32(p);
            const descsz = u32(p + 4);
            const ntype = u32(p + 8);
            const nameOff = p + 12;
            const descOff = nameOff + ((namesz + 3) & ~3);
            const nextOff = descOff + ((descsz + 3) & ~3);
            if (nextOff > end || nextOff <= p) break;
            if (ntype === 3 && namesz === 4 && descsz >= 8 && descsz <= 64 && buf.subarray(nameOff, nameOff + 3).toString('ascii') === 'GNU') {
                buildId = buf.subarray(descOff, descOff + descsz).toString('hex');
                break;
            }
            p = nextOff;
        }
    }

    const SKIP_BOILERPLATE_SYMS = new Set([
        '_start', '_init', '_fini', '__libc_csu_init', '__libc_csu_fini',
        'deregister_tm_clones', 'register_tm_clones', '__do_global_dtors_aux', 'frame_dummy',
        '_IO_stdin_used', '__dso_handle', '__TMC_END__', '__bss_start', '_edata', '_end',
        '_DYNAMIC', '_GLOBAL_OFFSET_TABLE_', '__data_start', 'data_start', 'completed.0', 'completed.7698', 'completed.8061',
    ]);
    const LIBC_PROFILE_SYMS = new Set([
        'system', 'execve', 'puts', 'printf', 'read', 'write', 'open', 'openat',
        'mprotect', 'mmap', '__malloc_hook', '__free_hook', '__realloc_hook',
        '_IO_2_1_stdout_', '_IO_2_1_stdin_', '_IO_2_1_stderr_', 'environ', '__environ', '__libc_start_main',
    ]);
    const libcSymMap = new Map();
    const userSymbols = [];
    const seenUserSym = new Set();
    const dynsymBySec = new Map();

    for (const ss of symSections) {
        const strSec = sectionsMeta[ss.link];
        const strOff = strSec && strSec.offset > 0 && strSec.offset < buf.length ? strSec.offset : (ss.shType === 11 ? dynStrFileOff : -1);
        if (strOff < 0 || ss.entSize < (is64 ? 24 : 16)) continue;
        const namesByIdx = [];
        const maxEntries = Math.min(Math.floor(ss.size / ss.entSize), 8192);
        for (let idx = 0; idx < maxEntries; idx++) {
            const eb = ss.offset + idx * ss.entSize;
            if (eb + ss.entSize > buf.length) break;
            const stName = u32(eb);
            const stInfo = is64 ? buf[eb + 4] : buf[eb + 12];
            const stShndx = is64 ? u16(eb + 6) : u16(eb + 14);
            const stValue = is64 ? u64(eb + 8) : u32(eb + 4);
            const stSize = is64 ? u64(eb + 16) : u32(eb + 8);
            const rawName = stName > 0 ? readCString(buf, strOff + stName, 96) : '';
            const cleanName = rawName.split('@@')[0].split('@')[0];
            namesByIdx.push(cleanName);

            const stType = stInfo & 0x0f;
            if (stShndx !== 0 && stShndx < 0xff00 && stValue > 0 && cleanName) {
                if (LIBC_PROFILE_SYMS.has(cleanName) && !libcSymMap.has(cleanName)) {
                    libcSymMap.set(cleanName, stValue);
                }
                if (!SKIP_BOILERPLATE_SYMS.has(cleanName) && !cleanName.startsWith('_ZSt') && !cleanName.startsWith('__gmon') && (stType === 2 || stType === 1 || stType === 0)) {
                    if (!seenUserSym.has(cleanName)) {
                        seenUserSym.add(cleanName);
                        userSymbols.push({
                            name: cleanName,
                            kind: stType === 2 ? 'func' : (stType === 1 ? 'obj' : 'sym'),
                            address: `0x${stValue.toString(16)}`,
                            size: stSize,
                        });
                    }
                }
            }
        }
        const secIdx = sectionsMeta.findIndex(m => m.offset === ss.offset && m.shType === ss.shType);
        if (secIdx >= 0) dynsymBySec.set(secIdx, namesByIdx);
    }
    const PRIORITY_SYM_RE = /^(?:main|vuln|win|backdoor|shell|get_?shell|flag|read_?flag|print_?flag|gift|hint|secret|magic|menu|add|del|delete|edit|show|check|verify)$/i;
    userSymbols.sort((a, b) => (Number(PRIORITY_SYM_RE.test(b.name)) - Number(PRIORITY_SYM_RE.test(a.name))) || a.address.localeCompare(b.address));

    const gotEntries = [];
    const seenGot = new Set();
    for (const rs of relSections) {
        const symNames = dynsymBySec.get(rs.link);
        if (!symNames || rs.entSize < (is64 ? 16 : 8)) continue;
        const count = Math.min(Math.floor(rs.size / rs.entSize), 512);
        for (let k = 0; k < count && gotEntries.length < 32; k++) {
            const rb = rs.offset + k * rs.entSize;
            if (rb + rs.entSize > buf.length) break;
            const rOff = is64 ? u64(rb) : u32(rb);
            const symIdx = is64
                ? Number((le ? buf.readBigUInt64LE(rb + 8) : buf.readBigUInt64BE(rb + 8)) >> 32n)
                : (u32(rb + 4) >>> 8);
            const symName = symNames[symIdx];
            if (rOff > 0 && symName && !symName.startsWith('__gmon') && !seenGot.has(symName)) {
                seenGot.add(symName);
                gotEntries.push({ name: symName, got: `0x${rOff.toString(16)}` });
            }
        }
    }

    const notableStrings = [];
    for (const needle of ['/bin/sh', 'cat flag', 'flag.txt', '/flag']) {
        const nb = Buffer.from(`${needle}\0`, 'ascii');
        const idx = buf.indexOf(nb);
        if (idx >= 0) {
            let vaddr = -1;
            for (const seg of loadSegments) {
                if (idx >= seg.offset && idx < seg.offset + seg.filesz) {
                    vaddr = seg.vaddr + (idx - seg.offset);
                    break;
                }
            }
            notableStrings.push({
                value: needle,
                fileOffset: `0x${idx.toString(16)}`,
                ...(vaddr >= 0 ? { address: `0x${vaddr.toString(16)}` } : {}),
            });
        }
    }

    // 2.3.0：glibc 共享库版本指纹与导出符号页尾偏移表（免 readelf / strings 快速定位动态库版本）
    let libcInsights = null;
    const libcBannerOff = buf.indexOf('GNU C Library ', 0, 'ascii');
    if (libcBannerOff >= 0 || (eType === 3 && libcSymMap.size >= 5 && libcSymMap.has('system') && libcSymMap.has('__libc_start_main'))) {
        const bannerRaw = libcBannerOff >= 0 ? readCString(buf, libcBannerOff, 180) : '';
        const verMatch = bannerRaw.match(/release version (\d+)\.(\d+)/i) || bannerRaw.match(/GLIBC[ _-](\d+)\.(\d+)/i);
        const major = verMatch ? Number(verMatch[1]) : 0;
        const minor = verMatch ? Number(verMatch[2]) : 0;
        const glibcVersion = verMatch ? `${major}.${minor}` : '';
        let allocatorProfile = '';
        if (major === 2) {
            if (minor <= 25) allocatorProfile = 'ptmalloc2 (pre-tcache, classic unsorted/fastbin, allocation hooks present)';
            else if (minor <= 28) allocatorProfile = 'tcache v1 (per-thread cache without double-free key, allocation hooks present)';
            else if (minor <= 31) allocatorProfile = 'tcache v2 (tcache key double-free check enabled, allocation hooks present)';
            else if (minor <= 33) allocatorProfile = 'tcache + safe-linking (fd pointer mangled with ASLR >> 12, allocation hooks present)';
            else allocatorProfile = 'modern glibc >= 2.34 (__malloc_hook/__free_hook removed, safe-linking enabled)';
        }
        const symbols = {};
        for (const [sName, sVal] of libcSymMap) {
            symbols[sName] = {
                offset: `0x${sVal.toString(16)}`,
                pageTail: `0x${(sVal & 0xfff).toString(16).padStart(3, '0')}`,
            };
        }
        const binShHit = notableStrings.find(ns => ns.value === '/bin/sh');
        if (binShHit) {
            const rawAddr = binShHit.address || binShHit.fileOffset;
            symbols['/bin/sh'] = { offset: rawAddr };
        }
        libcInsights = {
            ...(glibcVersion ? { glibcVersion } : {}),
            ...(bannerRaw ? { banner: bannerRaw.slice(0, 140) } : {}),
            ...(allocatorProfile ? { allocatorProfile } : {}),
            symbols,
        };
    }

    // 2.3.0：静态解析 ELF 内嵌 Linux seccomp 经典 BPF (struct sock_filter) 沙箱系统调用规则表
    const seccompBpf = (eType !== 4 && (sandboxIndicators.length > 0 || buf.length <= 2 * 1024 * 1024))
        ? parseElfSeccompBpf(buf, le)
        : null;

    // 2.6.14：Linux ELF Core Dump (ET_CORE, e_type === 4) 崩溃进程现场与内存环境变量/Flag 提取
    let coreDumpInsights = null;
    if (eType === 4) {
        coreDumpInsights = parseElfCoreDump(buf, { is64, u16, u32, u64, noteRanges, loadSegments });
    }

    return {
        format: is64 ? 'ELF64' : 'ELF32',
        endian: le ? 'Little-Endian' : 'Big-Endian',
        arch: ELF_MACHINES[eMachine] || `machine=0x${eMachine.toString(16)}`,
        type: ELF_TYPES[eType] || `0x${eType.toString(16)}`,
        entryPoint: `0x${entry.toString(16)}`,
        interpreter: interp || '(statically linked / none)',
        ...(buildId ? { buildId } : {}),
        languages: langHints,
        ...(goMetadata ? { goMetadata } : {}),
        ...(libcInsights ? { libcInsights } : {}),
        ...(seccompBpf ? { seccompBpf } : {}),
        ...(coreDumpInsights ? { coreDumpInsights } : {}),
        ...(coreDumpInsights?.flagHits?.length ? { flagHits: coreDumpInsights.flagHits } : {}),
        ...(userSymbols.length ? { userSymbols: userSymbols.slice(0, 32) } : {}),
        ...(gotEntries.length ? { gotEntries } : {}),
        ...(notableStrings.length ? { notableStrings } : {}),
        mitigations: {
            relro,
            canary: canary ? 'Canary found' : 'No canary found',
            nx,
            pie,
            fortify: fortify ? 'FORTIFY enabled' : 'No FORTIFY',
            stripped: stripped ? 'Stripped' : 'Not stripped (has .symtab)',
            rwxSegments,
            rpaths,
            hijackableRpath: hijackedRpath,
        },
        neededLibs,
        dangerousImports,
        sandboxIndicators,
        sectionCount: shNum,
        sectionsSample: sectionNames.slice(0, 24),
    };
}

const CORE_SIGNAL_NAMES = {
    4: 'SIGILL (4)', 5: 'SIGTRAP (5)', 6: 'SIGABRT (6)', 7: 'SIGBUS (7)',
    8: 'SIGFPE (8)', 9: 'SIGKILL (9)', 11: 'SIGSEGV (11)', 15: 'SIGTERM (15)',
};

function parseElfCoreDump(buf, { is64, u16, u32, u64, noteRanges, loadSegments }) {
    let pid = 0;
    let signal = '';
    let processName = '';
    let commandLine = '';
    const mappedFiles = [];
    const seenFiles = new Set();

    for (const nr of noteRanges) {
        let p = nr.offset;
        const end = Math.min(buf.length, nr.offset + nr.size);
        while (p + 12 <= end) {
            const namesz = u32(p);
            const descsz = u32(p + 4);
            const ntype = u32(p + 8);
            const nameOff = p + 12;
            const descOff = nameOff + ((namesz + 3) & ~3);
            const nextOff = descOff + ((descsz + 3) & ~3);
            if (nextOff > end || nextOff <= p) break;
            const noteName = namesz > 0 ? buf.subarray(nameOff, Math.min(descOff, nameOff + Math.max(0, namesz - 1))).toString('ascii').replace(/\0+$/, '') : '';
            if (noteName === 'CORE') {
                if (ntype === 1 && descsz >= 32) { // NT_PRSTATUS
                    const sigNum = u16(descOff + 12);
                    if (sigNum > 0) signal = CORE_SIGNAL_NAMES[sigNum] || `SIG_${sigNum}`;
                    if (!pid && descsz >= (is64 ? 36 : 28)) pid = u32(descOff + (is64 ? 32 : 24));
                }
                else if (ntype === 3 && descsz >= (is64 ? 128 : 116)) { // NT_PRPSINFO
                    pid = u32(descOff + (is64 ? 24 : 12)) || pid;
                    processName = readCString(buf, descOff + (is64 ? 40 : 28), 16) || processName;
                    commandLine = readCString(buf, descOff + (is64 ? 56 : 44), 80).trim() || commandLine;
                }
                else if (ntype === 0x46494c45) { // NT_FILE ('FILE')
                    const word = is64 ? 8 : 4;
                    const readW = off => (is64 ? u64(off) : u32(off));
                    if (descsz >= 2 * word) {
                        const count = Math.min(readW(descOff), 256);
                        let strPos = descOff + 2 * word + count * 3 * word;
                        for (let i = 0; i < count && strPos < nextOff; i++) {
                            const startVa = readW(descOff + 2 * word + i * 3 * word);
                            const endVa = readW(descOff + 2 * word + i * 3 * word + word);
                            const fp = readCString(buf, strPos, Math.min(256, nextOff - strPos));
                            strPos += fp.length + 1;
                            if (fp && !seenFiles.has(fp)) {
                                seenFiles.add(fp);
                                mappedFiles.push({ path: fp, start: `0x${startVa.toString(16)}`, end: `0x${endVa.toString(16)}` });
                            }
                        }
                    }
                }
            }
            p = nextOff;
        }
    }

    const envVars = [];
    const seenEnv = new Set();
    const flagHits = new Set();
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;
    const envRe = /(?:^|\0)((?:FLAG|DASCTF|CTF\w*|SECRET\w*|API_KEY\w*|TOKEN\w*|PASS(?:WORD|WD)?\w*|LD_PRELOAD|USER|HOME|PWD|HOSTNAME|SSH_\w+)=[ -~]{1,220})(?=\0|$)/gi;

    let scannedBytes = 0;
    const scanSegments = loadSegments.length ? loadSegments : [{ offset: 0, filesz: Math.min(buf.length, 8 * 1024 * 1024) }];
    for (const seg of scanSegments) {
        if (scannedBytes >= 16 * 1024 * 1024) break;
        if (seg.offset < 0 || seg.offset >= buf.length || seg.filesz <= 0) continue;
        const take = Math.min(seg.filesz, buf.length - seg.offset, 16 * 1024 * 1024 - scannedBytes);
        scannedBytes += take;
        const sliceStr = buf.subarray(seg.offset, seg.offset + take).toString('latin1');
        for (const fm of sliceStr.matchAll(flagRe)) flagHits.add(fm[0]);
        for (const em of sliceStr.matchAll(envRe)) {
            const kv = em[1];
            if (!seenEnv.has(kv) && envVars.length < 32) {
                seenEnv.add(kv);
                envVars.push(kv);
                for (const fm of kv.matchAll(flagRe)) flagHits.add(fm[0]);
            }
        }
    }
    if (commandLine) {
        for (const fm of commandLine.matchAll(flagRe)) flagHits.add(fm[0]);
    }

    return {
        ...(pid ? { pid } : {}),
        ...(signal ? { signal } : {}),
        ...(processName ? { processName } : {}),
        ...(commandLine ? { commandLine } : {}),
        mappedFiles: mappedFiles.slice(0, 40),
        envVars,
        flagHits: [...flagHits],
    };
}

const X64_SYSCALL_NAMES = {
    0: 'read', 1: 'write', 2: 'open', 3: 'close', 4: 'stat', 5: 'fstat',
    9: 'mmap', 10: 'mprotect', 11: 'munmap', 12: 'brk', 16: 'ioctl',
    17: 'pread64', 18: 'pwrite64', 19: 'readv', 20: 'writev', 32: 'dup', 33: 'dup2',
    40: 'sendfile', 41: 'socket', 42: 'connect', 56: 'clone', 57: 'fork', 58: 'vfork',
    59: 'execve', 60: 'exit', 72: 'fcntl', 80: 'chdir', 101: 'ptrace', 102: 'getuid',
    157: 'prctl', 231: 'exit_group', 257: 'openat', 267: 'readlinkat', 322: 'execveat',
    425: 'io_uring_setup', 437: 'openat2',
};

const SECCOMP_RET_NAMES = {
    0x0000: 'KILL_THREAD',
    0x8000: 'KILL_PROCESS',
    0x0003: 'TRAP',
    0x0005: 'ERRNO',
    0x7ff0: 'TRACE',
    0x7ffc: 'LOG',
    0x7fff: 'ALLOW',
};

function parseElfSeccompBpf(buf, le = true) {
    const u16 = off => (le ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
    const u32 = off => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
    const VALID_OP = new Set([0x00, 0x20, 0x05, 0x15, 0x25, 0x35, 0x45, 0x06, 0x04, 0x14, 0x24, 0x34, 0x44, 0x54, 0x64, 0x74, 0x84, 0x02, 0x60]);
    const cap = Math.min(buf.length - 32, 4 * 1024 * 1024);

    for (let pos = 64; pos <= cap; pos += 4) {
        if (u16(pos) !== 0x20 || buf[pos + 2] !== 0 || buf[pos + 3] !== 0) continue;
        const firstK = u32(pos + 4);
        if (firstK !== 4 && firstK !== 0) continue;

        const rawInsns = [];
        for (let i = 0; i < 64 && pos + (i + 1) * 8 <= buf.length; i++) {
            const base = pos + i * 8;
            const code = u16(base);
            const jt = buf[base + 2];
            const jf = buf[base + 3];
            const k = u32(base + 4);
            if (!VALID_OP.has(code)) break;
            if (code === 0x06) {
                const hi = (k >>> 16) & 0xffff;
                if (jt !== 0 || jf !== 0 || !(hi in SECCOMP_RET_NAMES)) break;
            }
            else if (code === 0x20 && (jt !== 0 || jf !== 0 || k > 64 || (k & 3) !== 0)) {
                break;
            }
            rawInsns.push({ code, jt, jf, k });
        }
        if (rawInsns.length < 4) continue;

        let validLen = 0;
        for (let len = rawInsns.length; len >= 4; len--) {
            if (rawInsns[len - 1].code !== 0x06) continue;
            let hasJump = false;
            let allInBounds = true;
            const retTypes = new Set();
            for (let i = 0; i < len; i++) {
                const ins = rawInsns[i];
                if (ins.code === 0x06) {
                    retTypes.add((ins.k >>> 16) & 0xffff);
                    if (i < len - 1) {
                        // Ensure instructions after an early RET are reachable via some jump from 0..i-1
                        let jumpedPast = false;
                        for (let j = 0; j < i; j++) {
                            const pIns = rawInsns[j];
                            if ((pIns.code === 0x15 || pIns.code === 0x25 || pIns.code === 0x35 || pIns.code === 0x45) && (j + 1 + pIns.jt > i || j + 1 + pIns.jf > i)) jumpedPast = true;
                            if (pIns.code === 0x05 && j + 1 + pIns.k > i) jumpedPast = true;
                        }
                        if (!jumpedPast) { allInBounds = false; break; }
                    }
                }
                else if (ins.code === 0x15 || ins.code === 0x25 || ins.code === 0x35 || ins.code === 0x45) {
                    hasJump = true;
                    if (i + 1 + ins.jt >= len || i + 1 + ins.jf >= len) { allInBounds = false; break; }
                }
                else if (ins.code === 0x05) {
                    hasJump = true;
                    if (ins.k > 64 || i + 1 + ins.k >= len) { allInBounds = false; break; }
                }
            }
            if (allInBounds && hasJump && retTypes.size >= 1) {
                validLen = len;
                break;
            }
        }
        if (!validLen) continue;

        const prog = rawInsns.slice(0, validLen);
        const evalSyscall = (nr, arch = 0xc000003e) => {
            let A = 0;
            let pc = 0;
            for (let step = 0; step < 64 && pc >= 0 && pc < prog.length; step++) {
                const ins = prog[pc];
                if (ins.code === 0x20) {
                    A = ins.k === 0 ? (nr >>> 0) : ins.k === 4 ? (arch >>> 0) : 0;
                    pc++;
                }
                else if (ins.code === 0x00) { A = ins.k >>> 0; pc++; }
                else if (ins.code === 0x05) { pc += 1 + ins.k; }
                else if (ins.code === 0x15) { pc += 1 + ((A >>> 0) === (ins.k >>> 0) ? ins.jt : ins.jf); }
                else if (ins.code === 0x25) { pc += 1 + ((A >>> 0) > (ins.k >>> 0) ? ins.jt : ins.jf); }
                else if (ins.code === 0x35) { pc += 1 + ((A >>> 0) >= (ins.k >>> 0) ? ins.jt : ins.jf); }
                else if (ins.code === 0x45) { pc += 1 + (((A & ins.k) >>> 0) !== 0 ? ins.jt : ins.jf); }
                else if (ins.code === 0x54) { A = (A & ins.k) >>> 0; pc++; }
                else if (ins.code === 0x06) {
                    const hi = (ins.k >>> 16) & 0xffff;
                    const name = SECCOMP_RET_NAMES[hi] || `RET_0x${ins.k.toString(16)}`;
                    return hi === 0x0005 ? `ERRNO(${ins.k & 0xffff})` : name;
                }
                else { pc++; }
            }
            return 'UNKNOWN';
        };

        const defaultAction = evalSyscall(9999);
        const allowedSyscalls = [];
        const blockedSyscalls = [];
        for (const [nrStr, sName] of Object.entries(X64_SYSCALL_NAMES)) {
            const act = evalSyscall(Number(nrStr));
            if (act === 'ALLOW') allowedSyscalls.push(`${sName}(${nrStr})`);
            else blockedSyscalls.push(`${sName}(${nrStr}:${act})`);
        }
        const disassembly = prog.slice(0, 32).map((ins, idx) => {
            const pfx = String(idx).padStart(2, '0');
            if (ins.code === 0x20) return `${pfx}: LD [${ins.k === 0 ? 'seccomp_data.nr' : ins.k === 4 ? 'seccomp_data.arch' : `off=${ins.k}`}]`;
            if (ins.code === 0x06) {
                const hi = (ins.k >>> 16) & 0xffff;
                const nm = SECCOMP_RET_NAMES[hi] || `0x${ins.k.toString(16)}`;
                return `${pfx}: RET ${hi === 0x0005 ? `ERRNO(${ins.k & 0xffff})` : nm}`;
            }
            if (ins.code === 0x15 || ins.code === 0x25 || ins.code === 0x35 || ins.code === 0x45) {
                const op = { 0x15: 'JEQ', 0x25: 'JGT', 0x35: 'JGE', 0x45: 'JSET' }[ins.code];
                const kDesc = ins.k === 0xc000003e ? 'AUDIT_ARCH_X86_64' : (X64_SYSCALL_NAMES[ins.k] ? `${ins.k} (${X64_SYSCALL_NAMES[ins.k]})` : `0x${ins.k.toString(16)}`);
                return `${pfx}: ${op} ${kDesc} ? ->${idx + 1 + ins.jt} : ->${idx + 1 + ins.jf}`;
            }
            if (ins.code === 0x05) return `${pfx}: JA ->${idx + 1 + ins.k}`;
            return `${pfx}: OP_0x${ins.code.toString(16)} k=0x${ins.k.toString(16)}`;
        });

        return {
            fileOffset: `0x${pos.toString(16)}`,
            instructionCount: prog.length,
            defaultAction,
            allowedSyscalls,
            blockedSyscalls,
            disassembly,
        };
    }
    return null;
}

// ───────────────────────── PE / PE32+ 解析（Windows EXE/DLL/SYS + ATT&CK 映射） ─────────────────────────

const PE_MACHINES = {
    0x014c: 'x86 (I386)',
    0x8664: 'x64 (AMD64)',
    0xaa64: 'ARM64',
    0x01c4: 'ARMv7 Thumb-2',
};

const PE_SUBSYSTEMS = {
    1: 'Native / Kernel Driver',
    2: 'Windows GUI',
    3: 'Windows Console (CUI)',
    9: 'Windows CE',
    10: 'EFI Application',
    11: 'EFI Boot Service Driver',
};

const PE_ATTACK_SIGNATURES = [
    { attack: 'T1055 (Process Injection)', apis: ['VirtualAllocEx', 'WriteProcessMemory', 'CreateRemoteThread', 'NtMapViewOfSection', 'QueueUserAPC', 'SetWindowsHookEx', 'NtUnmapViewOfSection'] },
    { attack: 'T1003 (Credential Dumping)', apis: ['MiniDumpWriteDump', 'LsaRegisterLogonProcess', 'SamIConnect', 'CredEnumerate'] },
    { attack: 'T1622 / T1497 (Anti-Debug & Evasion)', apis: ['IsDebuggerPresent', 'CheckRemoteDebuggerPresent', 'NtQueryInformationProcess', 'AddVectoredExceptionHandler', 'SetUnhandledExceptionFilter'] },
    { attack: 'T1486 (Data Encrypted for Impact / Crypto)', apis: ['CryptEncrypt', 'BCryptEncrypt', 'CryptAcquireContext', 'CryptGenKey'] },
    { attack: 'T1071 / T1105 (C2 & Ingress Transfer)', apis: ['InternetOpen', 'InternetConnect', 'HttpSendRequest', 'WinHttpOpen', 'URLDownloadToFile', 'WSAStartup'] },
    { attack: 'T1059 / T1543 (Execution & Service Persistence)', apis: ['WinExec', 'ShellExecute', 'CreateProcess', 'CreateService', 'StartServiceCtrlDispatcher', 'RegSetValueEx'] },
];

export function parsePeBuffer(buf, totalFileSize = buf.length) {
    if (buf.length < 0x40) throw new Error('PE DOS 头过短');
    const lfanew = buf.readUInt32LE(0x3c);
    if (lfanew + 24 > buf.length || buf.subarray(lfanew, lfanew + 4).toString('ascii') !== 'PE\0\0') {
        throw new Error('无效的 PE 签名');
    }

    const coff = lfanew + 4;
    const machine = buf.readUInt16LE(coff);
    const numSections = buf.readUInt16LE(coff + 2);
    const timeDateStamp = buf.readUInt32LE(coff + 4);
    const sizeOfOptionalHeader = buf.readUInt16LE(coff + 16);
    const characteristics = buf.readUInt16LE(coff + 18);

    const isDll = Boolean(characteristics & 0x2000);
    const compileIso = new Date(timeDateStamp * 1000).toISOString();
    const nowSec = Math.floor(Date.now() / 1000);
    let timestampAnomaly = '';
    if (timeDateStamp === 0) timestampAnomaly = 'Zeroed timestamp (1970-01-01 — wiped or reproducible build)';
    else if (timeDateStamp === 0x2a425e19) timestampAnomaly = 'Delphi fixed compiler timestamp (1992-06-19)';
    else if (timeDateStamp > nowSec + 86400 * 2) timestampAnomaly = `Future timestamp (${compileIso} — likely timestomped / deterministic Brepro hash)`;
    else if (timeDateStamp < 631152000) timestampAnomaly = `Pre-1990 timestamp (${compileIso} — forged header)`;

    const opt = coff + 20;
    if (opt + 2 > buf.length) throw new Error('PE Optional Header 截断');
    const optMagic = buf.readUInt16LE(opt);
    const is64 = optMagic === 0x20b;

    const entryRva = buf.readUInt32LE(opt + 16);
    const imageBase = is64 ? `0x${buf.readBigUInt64LE(opt + 24).toString(16)}` : `0x${buf.readUInt32LE(opt + 28).toString(16)}`;
    const subsystem = buf.readUInt16LE(opt + 68);
    const dllChars = buf.readUInt16LE(opt + 70);
    const numRvaAndSizes = buf.readUInt32LE(opt + (is64 ? 108 : 92));
    const dataDirOff = opt + (is64 ? 112 : 96);

    const readDir = idx => {
        if (idx >= numRvaAndSizes) return { rva: 0, size: 0 };
        const p = dataDirOff + idx * 8;
        if (p + 8 > buf.length) return { rva: 0, size: 0 };
        return { rva: buf.readUInt32LE(p), size: buf.readUInt32LE(p + 4) };
    };

    const importDir = readDir(1);
    const certDir = readDir(4);   // 注意：Certificate Table 的 rva 字段实际是文件偏移
    const debugDir = readDir(6);
    const tlsDir = readDir(9);
    const clrDir = readDir(14);

    // Section Table
    const secTableOff = opt + sizeOfOptionalHeader;
    const sections = [];
    const rwxSections = [];
    const packerHints = [];
    let maxRawEnd = 0;

    for (let i = 0; i < Math.min(numSections, 96); i++) {
        const sb = secTableOff + i * 40;
        if (sb + 40 > buf.length) break;
        const name = buf.subarray(sb, sb + 8).toString('utf8').replace(/\0+$/g, '').replace(/[^\x20-\x7e]/g, '?');
        const virtualSize = buf.readUInt32LE(sb + 8);
        const virtualAddress = buf.readUInt32LE(sb + 12);
        const rawSize = buf.readUInt32LE(sb + 16);
        const rawPtr = buf.readUInt32LE(sb + 20);
        const ch = buf.readUInt32LE(sb + 36);

        const r = Boolean(ch & 0x40000000);
        const w = Boolean(ch & 0x80000000);
        const x = Boolean(ch & 0x20000000);
        const perms = `${r ? 'R' : '-'}${w ? 'W' : '-'}${x ? 'X' : '-'}`;
        const entropy = rawPtr > 0 && rawSize > 0 && rawPtr < buf.length
            ? shannonEntropy(buf, rawPtr, Math.min(rawSize, buf.length - rawPtr))
            : 0;

        if (rawPtr + rawSize > maxRawEnd) maxRawEnd = rawPtr + rawSize;
        if (r && w && x) rwxSections.push(`${name || '(unnamed)'} (${perms}, H=${entropy})`);

        const low = name.toLowerCase();
        if (low.startsWith('upx') || low === '.upx0' || low === '.upx1') packerHints.push(`UPX section (${name})`);
        else if (low.startsWith('.vmp')) packerHints.push(`VMProtect section (${name})`);
        else if (low.includes('themida') || low === '.winlice') packerHints.push(`Themida/WinLicense section (${name})`);
        else if (low === '.mpress1' || low === '.mpress2') packerHints.push(`MPRESS section (${name})`);
        else if (low === '.aspack' || low === '.adata') packerHints.push(`ASPack section (${name})`);
        else if (x && entropy >= 7.25 && rawSize > 2048) packerHints.push(`High-entropy executable section ${name} (H=${entropy} ≥ 7.25, possibly packed/encrypted)`);
        else if (x && rawSize === 0 && virtualSize >= 4096) packerHints.push(`Zero-raw-size executable section ${name} (vsize=${virtualSize}B, runtime unpacking stub)`);

        sections.push({ name, virtualAddress, virtualSize, rawPtr, rawSize, perms, entropy });
    }

    const rvaToOff = rva => {
        if (!rva) return -1;
        for (const s of sections) {
            const span = Math.max(s.virtualSize, s.rawSize);
            if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
                const off = s.rawPtr + (rva - s.virtualAddress);
                return off >= 0 && off < buf.length ? off : -1;
            }
        }
        return -1;
    };

    // Debug PDB Path (RSDS)
    let pdbPath = '';
    if (debugDir.rva > 0 && debugDir.size >= 28) {
        const dbgOff = rvaToOff(debugDir.rva);
        if (dbgOff >= 0 && dbgOff + 28 <= buf.length) {
            const entries = Math.min(8, Math.floor(debugDir.size / 28));
            for (let i = 0; i < entries; i++) {
                const eb = dbgOff + i * 28;
                if (eb + 28 > buf.length) break;
                const dbgType = buf.readUInt32LE(eb + 12);
                const ptrRaw = buf.readUInt32LE(eb + 24);
                if (dbgType === 2 && ptrRaw > 0 && ptrRaw + 24 < buf.length) { // IMAGE_DEBUG_TYPE_CODEVIEW
                    if (buf.subarray(ptrRaw, ptrRaw + 4).toString('ascii') === 'RSDS') {
                        pdbPath = readCString(buf, ptrRaw + 24, 260);
                        break;
                    }
                }
            }
        }
    }

    // Import Table Parsing (DLLs + Imported APIs)
    const importedDlls = [];
    const importedApis = new Set();
    if (importDir.rva > 0) {
        const impOff = rvaToOff(importDir.rva);
        if (impOff >= 0) {
            for (let i = 0; i < 128; i++) {
                const d = impOff + i * 20;
                if (d + 20 > buf.length) break;
                const origFirstThunk = buf.readUInt32LE(d);
                const nameRva = buf.readUInt32LE(d + 12);
                const firstThunk = buf.readUInt32LE(d + 16);
                if (!origFirstThunk && !nameRva && !firstThunk) break;
                const nameOff = rvaToOff(nameRva);
                if (nameOff >= 0) {
                    const dllName = readCString(buf, nameOff, 128);
                    if (dllName) importedDlls.push(dllName);
                }
                const thunkRva = origFirstThunk || firstThunk;
                let thunkOff = rvaToOff(thunkRva);
                if (thunkOff >= 0) {
                    const step = is64 ? 8 : 4;
                    for (let j = 0; j < 512; j++) {
                        const tp = thunkOff + j * step;
                        if (tp + step > buf.length) break;
                        const val = is64 ? buf.readBigUInt64LE(tp) : BigInt(buf.readUInt32LE(tp));
                        if (val === 0n) break;
                        const ordinalMask = is64 ? (1n << 63n) : (1n << 31n);
                        if (val & ordinalMask) continue;
                        const hintNameOff = rvaToOff(Number(val & 0x7fffffffn));
                        if (hintNameOff >= 0 && hintNameOff + 2 < buf.length) {
                            const fn = readCString(buf, hintNameOff + 2, 128);
                            if (fn) importedApis.add(fn);
                        }
                    }
                }
            }
        }
    }

    // Map suspicious Win32 APIs (strip trailing A/W variants) to MITRE ATT&CK
    const normalizedSet = new Set();
    for (const api of importedApis) {
        normalizedSet.add(api);
        if (/[AW]$/.test(api) && api.length > 4) normalizedSet.add(api.slice(0, -1));
    }
    const attackFindings = [];
    for (const rule of PE_ATTACK_SIGNATURES) {
        const matched = rule.apis.filter(a => normalizedSet.has(a));
        if (matched.length) {
            attackFindings.push({ attack: rule.attack, apis: matched });
        }
    }
    if (tlsDir.rva > 0 && tlsDir.size > 0) {
        attackFindings.push({ attack: 'T1622 (TLS Pre-Main Callback / Anti-Debug)', apis: [`TLS Directory RVA=0x${tlsDir.rva.toString(16)}`] });
    }

    const certEnd = certDir.rva > 0 && certDir.size > 0 ? certDir.rva + certDir.size : 0;
    const expectedEnd = Math.max(maxRawEnd, certEnd);
    const overlayBytes = totalFileSize > expectedEnd && maxRawEnd > 0 ? totalFileSize - expectedEnd : 0;
    const dotnetMetadata = clrDir.rva > 0 ? parseDotnetClrMetadata(buf, clrDir.rva, rvaToOff) : null;

    return {
        format: is64 ? 'PE32+ (64-bit)' : 'PE32 (32-bit)',
        kind: isDll ? 'DLL / Shared Library' : (subsystem === 1 ? 'Kernel Driver (.sys)' : 'Executable (.exe)'),
        arch: PE_MACHINES[machine] || `0x${machine.toString(16)}`,
        subsystem: PE_SUBSYSTEMS[subsystem] || `subsystem=${subsystem}`,
        imageBase,
        entryPointRva: `0x${entryRva.toString(16)}`,
        compileTimeUtc: compileIso,
        timestampAnomaly: timestampAnomaly || null,
        dotnetAssembly: clrDir.rva > 0,
        ...(dotnetMetadata ? { dotnetMetadata } : {}),
        pdbPath: pdbPath || null,
        authenticodePresent: certDir.rva > 0 && certDir.size > 0,
        overlayBytes,
        mitigations: {
            aslr: Boolean(dllChars & 0x0040),
            highEntropyVA: is64 ? Boolean(dllChars & 0x0020) : false,
            depNx: Boolean(dllChars & 0x0100),
            cfg: Boolean(dllChars & 0x4000),
            forceIntegrity: Boolean(dllChars & 0x0080),
            noSeh: Boolean(dllChars & 0x0400),
            tlsCallbacks: tlsDir.rva > 0 && tlsDir.size > 0,
            rwxSections,
        },
        packerHints,
        sections,
        importedDlls,
        importedApiCount: importedApis.size,
        attackFindings,
    };
}

// ───────────────────────── .NET CLR ECMA-335 BSJB Metadata & #US Extractor ─────────────────────────

function parseDotnetClrMetadata(buf, clrRva, rvaToOff) {
    try {
        const corOff = rvaToOff(clrRva);
        if (corOff < 0 || corOff + 16 > buf.length) return null;
        const metaRva = buf.readUInt32LE(corOff + 8);
        const metaSize = buf.readUInt32LE(corOff + 12);
        const metaOff = rvaToOff(metaRva);
        if (metaOff < 0 || metaOff + 20 > buf.length || buf.readUInt32LE(metaOff) !== 0x424a5342) return null; // 'BSJB'

        const verLen = buf.readUInt32LE(metaOff + 12);
        const alignedVer = (verLen + 3) & ~3;
        if (metaOff + 16 + alignedVer + 4 > buf.length) return null;
        const runtimeVersion = readCString(buf, metaOff + 16, Math.min(verLen, 64));
        const streamCount = buf.readUInt16LE(metaOff + 16 + alignedVer + 2);
        let shPos = metaOff + 16 + alignedVer + 4;
        const streams = {};

        for (let i = 0; i < Math.min(streamCount, 16) && shPos + 8 < buf.length; i++) {
            const sOff = buf.readUInt32LE(shPos);
            const sSize = buf.readUInt32LE(shPos + 4);
            shPos += 8;
            const nameStart = shPos;
            while (shPos < buf.length && buf[shPos] !== 0 && shPos - nameStart < 32) shPos++;
            const sName = buf.subarray(nameStart, shPos).toString('ascii');
            shPos = (shPos + 4) & ~3; // 4-byte aligned after null byte
            if (sName && metaOff + sOff + sSize <= buf.length) {
                streams[sName] = buf.subarray(metaOff + sOff, metaOff + sOff + sSize);
            }
        }

        // 1. Parse #US (User Strings UTF-16LE heap — ldstr constants!)
        const userStrings = [];
        const us = streams['#US'];
        if (us && us.length > 1) {
            let p = 1; // offset 0 is empty blob
            while (p < us.length && userStrings.length < 80) {
                let blobLen = 0;
                const b0 = us[p++];
                if ((b0 & 0x80) === 0) blobLen = b0;
                else if ((b0 & 0xc0) === 0x80 && p < us.length) blobLen = ((b0 & 0x3f) << 8) | us[p++];
                else if ((b0 & 0xe0) === 0xc0 && p + 2 < us.length) {
                    blobLen = ((b0 & 0x1f) << 24) | (us[p] << 16) | (us[p + 1] << 8) | us[p + 2];
                    p += 3;
                }
                else break;
                if (blobLen >= 3 && p + blobLen <= us.length) {
                    // Last byte of #US entry is a 0/1 ASCII-only flag; UTF-16LE bytes are blobLen - 1
                    const utf16Bytes = us.subarray(p, p + blobLen - 1);
                    const str = utf16Bytes.toString('utf16le').trim();
                    if (str.length >= 2) userStrings.push(str.slice(0, 240));
                }
                p += blobLen;
            }
        }

        // 2. Parse #Strings (UTF-8 Type / Method / Field identifier heap)
        const userIdentifiers = [];
        const strHeap = streams['#Strings'];
        if (strHeap && strHeap.length > 1) {
            let p = 1;
            const skipRe = /^(?:<Module>|\.?c?tor|System(?:\.|$)|Microsoft(?:\.|$)|UnityEngine(?:\.|$)|mscorlib|netstandard|value__|Invoke|BeginInvoke|EndInvoke|Object|String|Int32|Byte|Boolean|Void|Main|Program)$/;
            while (p < strHeap.length && userIdentifiers.length < 60) {
                const nul = strHeap.indexOf(0, p);
                if (nul < 0) break;
                if (nul - p >= 3 && nul - p <= 96) {
                    const id = strHeap.subarray(p, nul).toString('utf8');
                    if (/^[A-Za-z_][A-Za-z0-9_<>`$.]{2,90}$/.test(id) && !skipRe.test(id)) {
                        userIdentifiers.push(id);
                    }
                }
                p = nul + 1;
            }
        }

        const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;
        const flagHits = new Set();
        for (const s of userStrings) {
            for (const m of s.matchAll(flagRe)) flagHits.add(m[0]);
            if (/^[A-Za-z0-9+/]{12,}={0,2}$/.test(s) && s.length % 4 === 0) {
                try {
                    const dec = Buffer.from(s, 'base64').toString('utf8');
                    for (const m of dec.matchAll(flagRe)) flagHits.add(`${m[0]} (base64 in #US)`);
                }
                catch { }
            }
        }

        return {
            runtimeVersion,
            metadataBytes: metaSize,
            streams: Object.keys(streams),
            userStrings: [...new Set(userStrings)],
            userIdentifiers: [...new Set(userIdentifiers)].slice(0, 50),
            flagHits: [...flagHits],
        };
    }
    catch {
        return null;
    }
}

// ───────────────────────── Mach-O / DEX / APK 轻量解析 ─────────────────────────

const MACHO_CPUS = {
    7: 'x86',
    0x01000007: 'x86_64',
    12: 'ARM',
    0x0100000c: 'ARM64 (Apple Silicon / iOS)',
};

export function parseMachOBuffer(buf) {
    const m = buf.readUInt32BE(0);
    if (m === 0xcafebabe && buf.length >= 28) {
        const nfat = buf.readUInt32BE(4);
        if (nfat > 0 && nfat <= 16) {
            const slices = [];
            for (let i = 0; i < nfat; i++) {
                const off = 8 + i * 20;
                if (off + 20 > buf.length) break;
                const cpu = buf.readUInt32BE(off);
                slices.push(MACHO_CPUS[cpu] || `cpu=0x${cpu.toString(16)}`);
            }
            return { format: 'Mach-O Universal (Fat Binary)', architectures: slices };
        }
    }
    const le = m === 0xcefaedfe || m === 0xcffaedfe;
    const is64 = m === 0xfeedfacf || m === 0xcffaedfe;
    const u32 = o => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
    const cpu = u32(4);
    const fileType = u32(12);
    const ncmds = u32(16);
    const flags = u32(24);
    return {
        format: is64 ? 'Mach-O 64-bit' : 'Mach-O 32-bit',
        arch: MACHO_CPUS[cpu] || `0x${cpu.toString(16)}`,
        fileType,
        loadCommands: ncmds,
        mitigations: {
            pie: Boolean(flags & 0x200000), // MH_PIE
            allowStackExec: Boolean(flags & 0x20000), // MH_ALLOW_STACK_EXECUTION
            noHeapExec: Boolean(flags & 0x1000000), // MH_NO_HEAP_EXECUTION
        },
    };
}

function readUleb128(buf, pos) {
    let result = 0, shift = 0, p = pos;
    while (p < buf.length && shift < 35) {
        const b = buf[p++];
        result |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
    }
    return { value: result >>> 0, nextPos: p };
}

const DEX_FRAMEWORK_PREFIX_RE = /^L(?:android\/|androidx\/|java\/|javax\/|kotlin\/|kotlinx\/|dalvik\/|com\/google\/android\/|org\/jetbrains\/|org\/intellij\/)/;
const DEX_FLAG_RE = /\b[A-Za-z0-9_]{2,16}\{[!-~]{4,140}\}/g;

function extractDexInsights(buf) {
    const stringIdsSize = buf.length >= 64 ? buf.readUInt32LE(56) : 0;
    const stringIdsOff = buf.length >= 64 ? buf.readUInt32LE(60) : 0;
    const typeIdsSize = buf.length >= 72 ? buf.readUInt32LE(64) : 0;
    const typeIdsOff = buf.length >= 72 ? buf.readUInt32LE(68) : 0;

    const allStrings = [];
    const maxStrs = Math.min(stringIdsSize, 30000);
    if (stringIdsOff > 0 && stringIdsOff + maxStrs * 4 <= buf.length) {
        for (let i = 0; i < maxStrs; i++) {
            const dataOff = buf.readUInt32LE(stringIdsOff + i * 4);
            if (dataOff <= 0 || dataOff >= buf.length) { allStrings.push(''); continue; }
            const { nextPos } = readUleb128(buf, dataOff);
            let end = nextPos;
            const cap = Math.min(buf.length, nextPos + 512);
            while (end < cap && buf[end] !== 0) end++;
            allStrings.push(buf.subarray(nextPos, end).toString('utf8'));
        }
    }

    const appClasses = [];
    const maxTypes = Math.min(typeIdsSize, 10000);
    if (typeIdsOff > 0 && typeIdsOff + maxTypes * 4 <= buf.length) {
        for (let i = 0; i < maxTypes && appClasses.length < 40; i++) {
            const idx = buf.readUInt32LE(typeIdsOff + i * 4);
            const desc = allStrings[idx] || '';
            if (desc.startsWith('L') && desc.endsWith(';') && desc.length >= 5 && !desc.includes('$') && !DEX_FRAMEWORK_PREFIX_RE.test(desc)) {
                appClasses.push(desc.slice(1, -1).replace(/\//g, '.'));
            }
        }
    }

    const flagHits = new Set();
    const urls = new Set();
    const interesting = new Set();
    for (const s of allStrings) {
        if (!s || s.length < 4 || s.length > 300) continue;
        for (const m of s.matchAll(DEX_FLAG_RE)) {
            if (!/^\d+\{|[{][0-9,\s]+[}]$/.test(m[0])) flagHits.add(m[0]);
        }
        if (/^[A-Za-z0-9+/]{16,}={0,2}$/.test(s) && s.length % 4 === 0) {
            try {
                const dec = Buffer.from(s, 'base64').toString('utf8');
                for (const m of dec.matchAll(DEX_FLAG_RE)) flagHits.add(`${m[0]} (base64 in DEX)`);
            }
            catch { }
        }
        if (/^https?:\/\/[^\s"'<>]{6,200}$/i.test(s) && !/schemas\.android\.com|www\.w3\.org|apache\.org|xmlpull\.org/i.test(s)) {
            urls.add(s);
        }
        if (interesting.size < 35 && !s.startsWith('L') && !s.startsWith('[') && (
            /(?:flag|secret|cipher|decrypt|encrypt|aes|des|rc4|sm4|hmac|password|passwd|admin|token|native|\.dex\b|System\.loadLibrary)/i.test(s)
            || (/^[A-Za-z0-9+/]{24,}={0,2}$/.test(s) && s.length % 4 === 0)
            || (/^[0-9a-fA-F]{32,128}$/.test(s) && s.length % 2 === 0)
        )) {
            interesting.add(s);
        }
    }
    return {
        appClasses,
        flagHits: [...flagHits].slice(0, 20),
        urls: [...urls].slice(0, 16),
        interestingStrings: [...interesting].slice(0, 30),
    };
}

function parseAndroidBinaryXmlStrings(buf) {
    if (!buf || buf.length < 36 || buf.readUInt32LE(0) !== 0x00080003) return [];
    if (buf.readUInt16LE(8) !== 0x0001) return []; // RES_STRING_POOL_TYPE
    const chunkSize = buf.readUInt32LE(12);
    const stringCount = Math.min(buf.readUInt32LE(16), 4000);
    const flags = buf.readUInt32LE(24);
    const isUtf8 = (flags & 0x100) !== 0;
    const stringsStart = 8 + buf.readUInt32LE(28);
    const offsetsBase = 8 + 28;
    const out = [];
    for (let i = 0; i < stringCount && offsetsBase + (i + 1) * 4 <= buf.length; i++) {
        const strOff = stringsStart + buf.readUInt32LE(offsetsBase + i * 4);
        if (strOff < stringsStart || strOff >= Math.min(buf.length, 8 + chunkSize)) continue;
        let s = '';
        if (isUtf8) {
            const p1 = readUleb128(buf, strOff).nextPos; // char len
            const { value: byteLen, nextPos: p2 } = readUleb128(buf, p1);
            if (p2 + byteLen <= buf.length) s = buf.subarray(p2, p2 + byteLen).toString('utf8');
        }
        else if (strOff + 2 <= buf.length) {
            let u16Len = buf.readUInt16LE(strOff);
            let p = strOff + 2;
            if (u16Len & 0x8000) {
                if (p + 2 > buf.length) continue;
                u16Len = ((u16Len & 0x7fff) << 16) | buf.readUInt16LE(p);
                p += 2;
            }
            const byteLen = Math.min(u16Len * 2, 512);
            if (p + byteLen <= buf.length) s = buf.subarray(p, p + byteLen).toString('utf16le');
        }
        if (s && s.length >= 3 && !/^(?:http:\/\/schemas\.android\.com|android\.(?:intent|permission|hardware|app|view|widget)|manifest|application|activity|uses-sdk|intent-filter|action|category|name|label|icon|theme|versionCode|versionName|compileSdkVersion|platformBuildVersion)/.test(s)) {
            out.push(s);
        }
    }
    return [...new Set(out)];
}

export function parseDexBuffer(buf) {
    const ver = buf.subarray(4, 7).toString('ascii');
    const fileSize = buf.length >= 36 ? buf.readUInt32LE(32) : buf.length;
    const stringIds = buf.length >= 60 ? buf.readUInt32LE(56) : 0;
    const methodIds = buf.length >= 92 ? buf.readUInt32LE(88) : 0;
    const classDefs = buf.length >= 100 ? buf.readUInt32LE(96) : 0;
    const dexInsights = extractDexInsights(buf);
    return {
        format: `Android Dalvik DEX (v${ver})`,
        declaredSize: fileSize,
        stringCount: stringIds,
        methodCount: methodIds,
        classCount: classDefs,
        ...dexInsights,
    };
}

function inflateZipEntryFromBuffer(buf, localOff) {
    if (localOff < 0 || localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) return null;
    const method = buf.readUInt16LE(localOff + 8);
    const compSize = buf.readUInt32LE(localOff + 18);
    const nameLen = buf.readUInt16LE(localOff + 26);
    const extraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + nameLen + extraLen;
    if (dataStart > buf.length) return null;
    return { method, compSize, dataStart };
}

export function parseZipApkBuffer(buf) {
    const entries = [];
    const entryMeta = new Map();

    // Prefer Central Directory (handles data-descriptor Android APKs where local header compSize == 0!)
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd >= 0) {
        const cdSize = buf.readUInt32LE(eocd + 12);
        const cdOff = buf.readUInt32LE(eocd + 16);
        let p = cdOff;
        const cdEnd = Math.min(buf.length, cdOff + cdSize);
        while (p + 46 <= cdEnd && entries.length < 800) {
            if (buf.readUInt32LE(p) !== 0x02014b50) break;
            const method = buf.readUInt16LE(p + 10);
            const compSize = buf.readUInt32LE(p + 20);
            const uncompSize = buf.readUInt32LE(p + 24);
            const nLen = buf.readUInt16LE(p + 28);
            const exLen = buf.readUInt16LE(p + 30);
            const cmLen = buf.readUInt16LE(p + 32);
            const localOff = buf.readUInt32LE(p + 42);
            const name = buf.subarray(p + 46, Math.min(buf.length, p + 46 + nLen)).toString('utf8');
            if (name) {
                entries.push(name);
                entryMeta.set(name, { method, compSize, uncompSize, localOff });
            }
            p += 46 + nLen + exLen + cmLen;
        }
    }
    else {
        let pos = 0;
        while (pos + 30 <= buf.length && entries.length < 400) {
            if (buf.readUInt32LE(pos) !== 0x04034b50) break;
            const method = buf.readUInt16LE(pos + 8);
            const compSize = buf.readUInt32LE(pos + 18);
            const uncompSize = buf.readUInt32LE(pos + 22);
            const nameLen = buf.readUInt16LE(pos + 26);
            const extraLen = buf.readUInt16LE(pos + 28);
            const name = buf.subarray(pos + 30, Math.min(buf.length, pos + 30 + nameLen)).toString('utf8');
            if (name) {
                entries.push(name);
                entryMeta.set(name, { method, compSize, uncompSize, localOff: pos });
            }
            const next = pos + 30 + nameLen + extraLen + compSize;
            if (next <= pos) break;
            pos = next;
        }
    }

    const extractEntryBytes = name => {
        const meta = entryMeta.get(name);
        if (!meta || meta.uncompSize > 24 * 1024 * 1024) return null;
        const loc = inflateZipEntryFromBuffer(buf, meta.localOff);
        if (!loc || loc.dataStart + meta.compSize > buf.length) return null;
        const raw = buf.subarray(loc.dataStart, loc.dataStart + meta.compSize);
        try {
            if (meta.method === 0) return raw;
            if (meta.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: 24 * 1024 * 1024 });
        }
        catch { }
        return null;
    };

    const isApk = entries.includes('AndroidManifest.xml') || entries.some(e => /^classes\d*\.dex$/.test(e));
    const pklEntries = entries.filter(e => /(?:^|\/)data\.pkl$|\.pkl$|\.pickle$/i.test(e));
    const isPyTorchZip = !isApk && pklEntries.length > 0 && entries.some(e => /(?:^|\/)(?:data\.pkl|version|byteorder)$/i.test(e));
    const npyEntries = !isApk ? entries.filter(e => /\.npy$/i.test(e)) : [];
    const dexFiles = entries.filter(e => /\.dex$/i.test(e));
    const nativeLibs = entries.filter(e => /^lib\/[^/]+\/[^/]+\.so$/i.test(e));

    let pickleInsights = null;
    if (!isApk && pklEntries.length > 0) {
        const pklBuf = extractEntryBytes(pklEntries[0]);
        if (pklBuf && isLikelyPickleBuffer(pklBuf)) {
            pickleInsights = parsePickleBuffer(pklBuf);
        }
    }

    let numpyInsights = null;
    if (npyEntries.length > 0) {
        const arrays = [];
        const decodedCandidates = [];
        const flagHits = new Set();
        for (const nm of npyEntries.slice(0, 16)) {
            const nb = extractEntryBytes(nm);
            if (!nb || nb[0] !== 0x93 || nb.subarray(1, 6).toString('ascii') !== 'NUMPY') continue;
            try {
                const parsed = parseNumpyBuffer(nb);
                arrays.push({ name: nm, dtype: parsed.dtype, shape: parsed.shape, dataBytes: parsed.dataBytes });
                for (const dc of parsed.decodedCandidates ?? []) decodedCandidates.push({ array: nm, ...dc });
                for (const fh of parsed.flagHits ?? []) flagHits.add(fh);
            }
            catch { }
        }
        if (arrays.length > 0) {
            numpyInsights = {
                arrays,
                ...(decodedCandidates.length ? { decodedCandidates } : {}),
                ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
            };
        }
    }

    let apkInsights = null;
    if (isApk) {
        const manifestStrings = entries.includes('AndroidManifest.xml')
            ? parseAndroidBinaryXmlStrings(extractEntryBytes('AndroidManifest.xml')).slice(0, 35)
            : [];
        const appClasses = new Set();
        const flagHits = new Set();
        const urls = new Set();
        const interestingStrings = new Set();

        for (const ms of manifestStrings) {
            for (const fm of ms.matchAll(DEX_FLAG_RE)) flagHits.add(fm[0]);
        }
        for (const dexName of dexFiles.slice(0, 4)) {
            const dexBuf = extractEntryBytes(dexName);
            if (!dexBuf || dexBuf.subarray(0, 4).toString('ascii') !== 'dex\n') continue;
            const ins = extractDexInsights(dexBuf);
            for (const c of ins.appClasses) if (appClasses.size < 45) appClasses.add(c);
            for (const f of ins.flagHits) flagHits.add(f);
            for (const u of ins.urls) urls.add(u);
            for (const s of ins.interestingStrings) if (interestingStrings.size < 35) interestingStrings.add(s);
        }
        apkInsights = {
            manifestStrings,
            appClasses: [...appClasses],
            flagHits: [...flagHits],
            urls: [...urls],
            interestingStrings: [...interestingStrings],
        };
    }

    return {
        format: isApk ? 'Android APK Package (ZIP)' : isPyTorchZip ? 'PyTorch / Pickle Model Archive (.pt/.pth)' : numpyInsights ? 'NumPy Compressed Archive (.npz)' : 'ZIP Archive',
        sampledEntries: entries.length,
        hasAndroidManifest: entries.includes('AndroidManifest.xml'),
        dexFiles,
        nativeLibs,
        ...(apkInsights ? { apkInsights } : {}),
        ...(pickleInsights ? { pickleInsights } : {}),
        ...(numpyInsights ? { numpyInsights, ...(numpyInsights.flagHits ? { flagHits: numpyInsights.flagHits } : {}) } : {}),
    };
}

// ───────────────────────── Safe Static Python Pickle (Protocol 0..5) & Pickle-VM Disassembler ─────────────────────────

export function isLikelyPickleBuffer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
    if (buf[0] === 0x80 && buf[1] >= 1 && buf[1] <= 5) {
        const next = buf[2];
        // Valid opcode right after PROTO: FRAME(0x95), MARK(0x28), EMPTY_DICT(0x7d), EMPTY_LIST(0x5d), GLOBAL(0x63), SHORT_BINUNICODE(0x8c), BINUNICODE(0x58), BININT*(K/M/J), STOP(0x2e), etc.
        return [0x95, 0x28, 0x29, 0x5d, 0x7d, 0x8f, 0x63, 0x8c, 0x58, 0x55, 0x54, 0x43, 0x42, 0x4b, 0x4d, 0x4a, 0x4e, 0x88, 0x89, 0x2e].includes(next);
    }
    const head = buf.subarray(0, Math.min(32, buf.length)).toString('latin1');
    return /^(?:\(dp\d|\(lp\d|c(?:__builtin__|builtins|os|posix|nt|operator|collections|torch)\r?\n)/.test(head);
}

export function parsePickleBuffer(buf) {
    let protocol = 0;
    let pos = 0;
    if (buf[0] === 0x80 && buf[1] >= 1 && buf[1] <= 5) {
        protocol = buf[1];
        pos = 2;
    }
    const MARK = Symbol('MARK');
    const stack = [];
    const memo = new Map();
    let memoAuto = 0;
    const globals = new Set();
    const strings = new Set();
    const intArrays = [];
    const indexedPairs = [];
    const reduceCalls = [];
    let opcodeCount = 0;

    const readLine = () => {
        const nl = buf.indexOf(0x0a, pos);
        if (nl < 0) { pos = buf.length; return ''; }
        const s = buf.subarray(pos, nl).toString('latin1').replace(/\r$/, '');
        pos = nl + 1;
        return s;
    };
    const recordStr = s => {
        if (typeof s === 'string' && s.length >= 2 && strings.size < 80)
            strings.add(s.slice(0, 300));
    };
    const recordArr = arr => {
        if (!Array.isArray(arr)) return;
        if (arr.length === 2 && Number.isInteger(arr[0]) && arr[0] >= 0 && arr[0] < 256) {
            if (typeof arr[1] === 'string' && arr[1].length === 1)
                indexedPairs.push([arr[0], arr[1].charCodeAt(0)]);
            else if (Number.isInteger(arr[1]) && arr[1] >= 0 && arr[1] <= 255)
                indexedPairs.push([arr[0], arr[1]]);
        }
        if (arr.length >= 5 && arr.length <= 512 && arr.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) {
            intArrays.push(arr.slice());
        }
    };
    const popMark = () => {
        const out = [];
        while (stack.length > 0) {
            const top = stack.pop();
            if (top === MARK) break;
            out.push(top);
        }
        return out.reverse();
    };

    while (pos < buf.length && opcodeCount < 200_000) {
        const op = buf[pos++];
        opcodeCount++;
        if (op === 0x2e) break; // '.' STOP
        switch (op) {
            case 0x80: { protocol = Math.max(protocol, buf[pos++] ?? 0); break; }
            case 0x95: { pos += 8; break; } // FRAME (8B uint64 length; opcodes follow inline)
            case 0x28: { stack.push(MARK); break; } // '(' MARK
            case 0x4e: { stack.push(null); break; } // 'N' NONE
            case 0x88: { stack.push(true); break; } // NEWTRUE
            case 0x89: { stack.push(false); break; } // NEWFALSE
            case 0x29: { stack.push([]); break; } // ')' EMPTY_TUPLE
            case 0x5d: { stack.push([]); break; } // ']' EMPTY_LIST
            case 0x7d: { stack.push({}); break; } // '}' EMPTY_DICT
            case 0x8f: { stack.push([]); break; } // EMPTY_SET
            case 0x4b: { if (pos + 1 > buf.length) { pos = buf.length; break; } stack.push(buf[pos++]); break; } // 'K' BININT1
            case 0x4d: { if (pos + 2 > buf.length) { pos = buf.length; break; } stack.push(buf.readUInt16LE(pos)); pos += 2; break; } // 'M' BININT2
            case 0x4a: { if (pos + 4 > buf.length) { pos = buf.length; break; } stack.push(buf.readInt32LE(pos)); pos += 4; break; } // 'J' BININT
            case 0x49: // 'I' INT
            case 0x4c: { // 'L' LONG
                const s = readLine().replace(/L$/i, '');
                const n = Number(s);
                stack.push(Number.isSafeInteger(n) ? n : s);
                break;
            }
            case 0x8a: { // LONG1
                if (pos >= buf.length) break;
                const n = buf[pos++];
                if (pos + n > buf.length) { pos = buf.length; break; }
                let v = 0n;
                for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(buf[pos + i]);
                if (n > 0 && (buf[pos + n - 1] & 0x80)) v -= 1n << BigInt(n * 8);
                pos += n;
                stack.push(v >= -9007199254740991n && v <= 9007199254740991n ? Number(v) : v.toString(10));
                break;
            }
            case 0x8b: { // LONG4
                if (pos + 4 > buf.length) { pos = buf.length; break; }
                const n = buf.readInt32LE(pos); pos += 4;
                if (n < 0 || pos + n > buf.length) { pos = buf.length; break; }
                pos += n;
                stack.push('<long4>');
                break;
            }
            case 0x47: { pos += 8; stack.push(0.0); break; } // 'G' BINFLOAT
            case 0x46: { readLine(); stack.push(0.0); break; } // 'F' FLOAT
            case 0x8c: // SHORT_BINUNICODE
            case 0x55: // 'U' SHORT_BINSTRING
            case 0x43: { // 'C' SHORT_BINBYTES
                if (pos >= buf.length) break;
                const len = buf[pos++];
                if (pos + len > buf.length) { pos = buf.length; break; }
                const s = buf.subarray(pos, pos + len).toString(op === 0x8c ? 'utf8' : 'latin1');
                pos += len;
                recordStr(s);
                stack.push(s);
                break;
            }
            case 0x58: // 'X' BINUNICODE
            case 0x54: // 'T' BINSTRING
            case 0x42: { // 'B' BINBYTES
                if (pos + 4 > buf.length) { pos = buf.length; break; }
                const len = buf.readUInt32LE(pos); pos += 4;
                if (len > 16 * 1024 * 1024 || pos + len > buf.length) { pos = buf.length; break; }
                const s = buf.subarray(pos, pos + Math.min(len, 4096)).toString(op === 0x58 ? 'utf8' : 'latin1');
                pos += len;
                recordStr(s);
                stack.push(s);
                break;
            }
            case 0x8d: // BINUNICODE8
            case 0x8e: // BINBYTES8
            case 0x96: { // BYTEARRAY8
                if (pos + 8 > buf.length) { pos = buf.length; break; }
                const len = Number(buf.readBigUInt64LE(pos)); pos += 8;
                if (len < 0 || pos + len > buf.length) { pos = buf.length; break; }
                const s = buf.subarray(pos, pos + Math.min(len, 4096)).toString('utf8');
                pos += len;
                recordStr(s);
                stack.push(s);
                break;
            }
            case 0x53: // 'S' STRING
            case 0x56: { // 'V' UNICODE
                let s = readLine();
                if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"')))
                    s = s.slice(1, -1);
                recordStr(s);
                stack.push(s);
                break;
            }
            case 0x63: { // 'c' GLOBAL
                const mod = readLine();
                const name = readLine();
                const full = `${mod}.${name}`;
                globals.add(full);
                stack.push({ _global: full });
                break;
            }
            case 0x93: { // STACK_GLOBAL
                const name = stack.pop();
                const mod = stack.pop();
                const full = `${String(mod ?? '?')}.${String(name ?? '?')}`;
                globals.add(full);
                stack.push({ _global: full });
                break;
            }
            case 0x85: { const a = stack.pop(); const t = [a]; recordArr(t); stack.push(t); break; } // TUPLE1
            case 0x86: { const b = stack.pop(), a = stack.pop(); const t = [a, b]; recordArr(t); stack.push(t); break; } // TUPLE2
            case 0x87: { const c = stack.pop(), b = stack.pop(), a = stack.pop(); const t = [a, b, c]; recordArr(t); stack.push(t); break; } // TUPLE3
            case 0x74: // 't' TUPLE
            case 0x6c: // 'l' LIST
            case 0x90: { // FROZENSET
                const arr = popMark();
                recordArr(arr);
                stack.push(arr);
                break;
            }
            case 0x61: { // 'a' APPEND
                const val = stack.pop();
                const lst = stack.at(-1);
                if (Array.isArray(lst)) { lst.push(val); recordArr(lst); }
                break;
            }
            case 0x65: // 'e' APPENDS
            case 0x91: { // ADDITEMS
                const items = popMark();
                const lst = stack.at(-1);
                if (Array.isArray(lst)) { lst.push(...items); recordArr(lst); }
                break;
            }
            case 0x73: { // 's' SETITEM
                const v = stack.pop(), k = stack.pop();
                recordArr([k, v]);
                break;
            }
            case 0x75: // 'u' SETITEMS
            case 0x64: { // 'd' DICT
                const kv = popMark();
                for (let i = 0; i + 1 < kv.length; i += 2) recordArr([kv[i], kv[i + 1]]);
                if (op === 0x64) stack.push({});
                break;
            }
            case 0x71: { if (pos < buf.length) memo.set(buf[pos++], stack.at(-1)); break; } // 'q' BINPUT
            case 0x72: { if (pos + 4 <= buf.length) { memo.set(buf.readUInt32LE(pos), stack.at(-1)); pos += 4; } break; } // 'r' LONG_BINPUT
            case 0x94: { memo.set(memoAuto++, stack.at(-1)); break; } // MEMOIZE
            case 0x70: { memo.set(readLine(), stack.at(-1)); break; } // 'p' PUT
            case 0x68: { if (pos < buf.length) stack.push(memo.get(buf[pos++])); break; } // 'h' BINGET
            case 0x6a: { if (pos + 4 <= buf.length) { stack.push(memo.get(buf.readUInt32LE(pos))); pos += 4; } break; } // 'j' LONG_BINGET
            case 0x67: { stack.push(memo.get(readLine())); break; } // 'g' GET
            case 0x30: { stack.pop(); break; } // '0' POP
            case 0x31: { popMark(); break; } // '1' POP_MARK
            case 0x32: { if (stack.length) stack.push(stack.at(-1)); break; } // '2' DUP
            case 0x52: // 'R' REDUCE
            case 0x81: { // NEWOBJ
                const args = stack.pop();
                const fnObj = stack.pop();
                const fnName = fnObj?._global || String(fnObj ?? '?');
                if (reduceCalls.length < 40) {
                    reduceCalls.push(`${fnName}(${JSON.stringify(args)?.slice(0, 120) ?? ''})`);
                }
                stack.push({ _resultOf: fnName });
                break;
            }
            case 0x92: { stack.pop(); const a = stack.pop(), f = stack.pop(); stack.push({ _resultOf: f?._global || '?' }); void a; break; } // NEWOBJ_EX
            case 0x69: { // 'i' INST
                const args = popMark();
                const mod = readLine(), name = readLine();
                const full = `${mod}.${name}`;
                globals.add(full);
                if (reduceCalls.length < 40) reduceCalls.push(`${full}(${JSON.stringify(args)?.slice(0, 120) ?? ''})`);
                stack.push({ _resultOf: full });
                break;
            }
            case 0x6f: { const all = popMark(); stack.push({ _resultOf: all[0]?._global || 'OBJ' }); break; } // 'o' OBJ
            case 0x62: { stack.pop(); break; } // 'b' BUILD
            default: {
                // Unknown/unsupported opcode: stop cleanly to preserve already-parsed facts
                pos = buf.length;
                break;
            }
        }
    }

    const decodedCandidates = [];
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/;
    for (const s of strings) {
        const m = flagRe.exec(s);
        if (m) decodedCandidates.push({ mode: 'pickle_string_flag', preview: m[0] });
    }
    // Reconstruct shuffled `(index, char_code)` Pickle-VM flag checkers!
    if (indexedPairs.length >= 6) {
        const byIdx = new Map();
        for (const [idx, code] of indexedPairs) {
            if (!byIdx.has(idx) && code >= 0x20 && code <= 0x7e) byIdx.set(idx, code);
        }
        const maxIdx = Math.max(-1, ...byIdx.keys());
        if (byIdx.size >= 6 && maxIdx < 200) {
            const chars = [];
            for (let i = 0; i <= maxIdx; i++) {
                if (byIdx.has(i)) chars.push(String.fromCharCode(byIdx.get(i)));
            }
            const joined = chars.join('');
            if (joined.length >= 6) {
                decodedCandidates.push({ mode: 'pickle_vm_indexed_chars', preview: joined });
            }
        }
    }
    // Check 0..255 int arrays for direct ASCII, 1-byte XOR, or additive shifts
    for (const arr of intArrays.slice(0, 20)) {
        const direct = Buffer.from(arr).toString('latin1');
        if (/^[ -~]{5,}$/.test(direct)) {
            decodedCandidates.push({ mode: 'pickle_int_array_ascii', preview: direct.slice(0, 180) });
        }
        for (let k = 1; k <= 255; k++) {
            const xs = Buffer.from(arr.map(b => b ^ k)).toString('latin1');
            if (flagRe.test(xs)) {
                decodedCandidates.push({ mode: `pickle_int_array_xor_0x${k.toString(16).padStart(2, '0')}`, preview: xs.slice(0, 180) });
                break;
            }
        }
    }

    const dangerousGlobals = [...globals].filter(g => /^(?:os|posix|nt|subprocess|builtins\.(?:eval|exec|__import__)|__builtin__\.(?:eval|exec)|commands|pty|socket|webbrowser)\b/.test(g));

    return {
        format: `Python Pickle Stream (Protocol ${protocol})`,
        arch: `Pickle v${protocol}`,
        protocol,
        opcodeCount,
        globals: [...globals],
        dangerousGlobals,
        reduceCalls,
        stringConstants: [...strings].slice(0, 40),
        intArrayCount: intArrays.length,
        decodedCandidates,
    };
}

// ───────────────────────── Python .pyc Bytecode Header & Marshal Constant Extractor ─────────────────────────

function mapPycMagicToVersion(magicU16) {
    if (magicU16 === 62211) return '2.7';
    if (magicU16 >= 3000 && magicU16 < 3160) return '3.0-3.1';
    if (magicU16 >= 3160 && magicU16 < 3200) return '3.2';
    if (magicU16 >= 3200 && magicU16 < 3250) return '3.3';
    if (magicU16 >= 3250 && magicU16 < 3320) return '3.4';
    if (magicU16 >= 3320 && magicU16 < 3360) return '3.5';
    if (magicU16 >= 3360 && magicU16 < 3390) return '3.6';
    if (magicU16 >= 3390 && magicU16 < 3400) return '3.7';
    if (magicU16 >= 3400 && magicU16 < 3420) return '3.8';
    if (magicU16 >= 3420 && magicU16 < 3430) return '3.9';
    if (magicU16 >= 3430 && magicU16 < 3450) return '3.10';
    if (magicU16 >= 3450 && magicU16 < 3510) return '3.11';
    if (magicU16 >= 3510 && magicU16 < 3550) return '3.12';
    if (magicU16 >= 3550 && magicU16 < 3600) return '3.13';
    if (magicU16 >= 3600 && magicU16 < 3700) return '3.14';
    return `magic=${magicU16}`;
}

function isLikelyPycHeader(buf) {
    if (buf.length < 24 || buf[2] !== 0x0d || buf[3] !== 0x0a) return false;
    for (const hdrLen of [16, 12, 8]) {
        if (hdrLen < buf.length && (buf[hdrLen] & 0x7f) === 0x63) return true;
    }
    return false;
}

export function parsePycBuffer(buf) {
    const magicU16 = buf.readUInt16LE(0);
    const pyVersion = mapPycMagicToVersion(magicU16);
    let hdrLen = 16;
    for (const cand of [16, 12, 8]) {
        if (cand < buf.length && (buf[cand] & 0x7f) === 0x63) {
            hdrLen = cand;
            break;
        }
    }

    const refs = [];
    const strings = new Set();
    const names = new Set();
    const byteBlobs = [];
    const intArrays = [];
    const codeObjects = [];
    let pos = hdrLen;

    const findCodeBodyOffsets = (codeStart) => {
        // Across Python 2.7..3.14, TYPE_CODE has 4, 5, or 6 int32 fields (16, 20, or 24 bytes) before co_code ('s'/0x73|0xf3) + co_consts ('('|')')
        for (const skip of [20, 24, 16, 28]) {
            const p = codeStart + skip;
            if (p + 6 > buf.length) continue;
            const tCode = buf[p] & 0x7f;
            if (tCode !== 0x73) continue; // co_code is always TYPE_STRING (bytes)
            const cLen = buf.readUInt32LE(p + 1);
            const q = p + 5 + cLen;
            if (cLen >= 0 && q < buf.length) {
                const tConsts = buf[q] & 0x7f;
                if (tConsts === 0x29 || tConsts === 0x28) return { coCodePos: p, skipInts: skip / 4 };
            }
        }
        return null;
    };

    const readMarshal = (depth = 0) => {
        if (pos >= buf.length || depth > 24) return undefined;
        const rawByte = buf[pos++];
        const flagRef = (rawByte & 0x80) !== 0;
        const type = rawByte & 0x7f;
        const refIdx = flagRef ? refs.length : -1;
        if (flagRef) refs.push(undefined);

        const save = (val) => {
            if (refIdx >= 0) refs[refIdx] = val;
            return val;
        };

        switch (type) {
            case 0x30: // '0' NULL
            case 0x4e: // 'N' None
            case 0x53: // 'S' StopIteration
            case 0x2e: // '.' Ellipsis
                return save(null);
            case 0x54: // 'T' True
                return save(true);
            case 0x46: // 'F' False
                return save(false);
            case 0x69: { // 'i' int32
                if (pos + 4 > buf.length) { pos = buf.length; return save(0); }
                const v = buf.readInt32LE(pos); pos += 4;
                return save(v);
            }
            case 0x49: { // 'I' int64
                if (pos + 8 > buf.length) { pos = buf.length; return save(0); }
                const v = Number(buf.readBigInt64LE(pos)); pos += 8;
                return save(v);
            }
            case 0x6c: { // 'l' PyLong (15-bit digits)
                if (pos + 4 > buf.length) { pos = buf.length; return save(0n); }
                const nDigitsSigned = buf.readInt32LE(pos); pos += 4;
                const count = Math.abs(nDigitsSigned);
                if (pos + count * 2 > buf.length) { pos = buf.length; return save(0n); }
                let big = 0n;
                for (let k = 0; k < count; k++) {
                    big |= BigInt(buf.readUInt16LE(pos + k * 2)) << BigInt(15 * k);
                }
                pos += count * 2;
                return save(nDigitsSigned < 0 ? -big : big);
            }
            case 0x67: { // 'g' binary float (8B)
                if (pos + 8 > buf.length) { pos = buf.length; return save(0); }
                const f = buf.readDoubleLE(pos); pos += 8;
                return save(f);
            }
            case 0x79: { // 'y' binary complex (16B)
                pos = Math.min(buf.length, pos + 16);
                return save(null);
            }
            case 0x73: { // 's' bytes / Py2 str (4B length)
                if (pos + 4 > buf.length) { pos = buf.length; return save(Buffer.alloc(0)); }
                const len = buf.readUInt32LE(pos); pos += 4;
                const slice = buf.subarray(pos, Math.min(buf.length, pos + len));
                pos = Math.min(buf.length, pos + len);
                if (slice.length >= 4 && slice.length <= 512) byteBlobs.push(slice);
                return save(slice);
            }
            case 0x74: // 't' interned
            case 0x75: // 'u' unicode
            case 0x61: // 'a' ascii
            case 0x41: { // 'A' ascii interned (4B length)
                if (pos + 4 > buf.length) { pos = buf.length; return save(''); }
                const len = buf.readUInt32LE(pos); pos += 4;
                const str = buf.subarray(pos, Math.min(buf.length, pos + len)).toString('utf8');
                pos = Math.min(buf.length, pos + len);
                if (str.length >= 2 && str.length <= 400) strings.add(str);
                return save(str);
            }
            case 0x7a: // 'z' short ascii
            case 0x5a: { // 'Z' short ascii interned (1B length)
                if (pos + 1 > buf.length) { pos = buf.length; return save(''); }
                const len = buf[pos++];
                const str = buf.subarray(pos, Math.min(buf.length, pos + len)).toString('utf8');
                pos = Math.min(buf.length, pos + len);
                if (str.length >= 2 && str.length <= 400) strings.add(str);
                return save(str);
            }
            case 0x29: // ')' small tuple (1B count)
            case 0x28: // '(' tuple (4B count)
            case 0x5b: { // '[' list (4B count)
                let n = 0;
                if (type === 0x29) {
                    if (pos + 1 > buf.length) { pos = buf.length; return save([]); }
                    n = buf[pos++];
                }
                else {
                    if (pos + 4 > buf.length) { pos = buf.length; return save([]); }
                    n = buf.readUInt32LE(pos); pos += 4;
                }
                const arr = [];
                if (refIdx >= 0) refs[refIdx] = arr;
                for (let k = 0; k < Math.min(n, 4096) && pos < buf.length; k++) {
                    arr.push(readMarshal(depth + 1));
                }
                if (arr.length >= 5 && arr.length <= 256 && arr.every(x => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 255)) {
                    intArrays.push(arr);
                }
                return arr;
            }
            case 0x3c: // '<' set
            case 0x3e: { // '>' frozenset
                if (pos + 4 > buf.length) { pos = buf.length; return save([]); }
                const n = buf.readUInt32LE(pos); pos += 4;
                const arr = [];
                for (let k = 0; k < Math.min(n, 1024) && pos < buf.length; k++) arr.push(readMarshal(depth + 1));
                return save(arr);
            }
            case 0x72: { // 'r' reference (4B index)
                if (pos + 4 > buf.length) { pos = buf.length; return undefined; }
                const idx = buf.readUInt32LE(pos); pos += 4;
                return refs[idx];
            }
            case 0x63: { // 'c' PyCodeObject!
                const sync = findCodeBodyOffsets(pos);
                if (!sync) { pos = buf.length; return save(null); }
                pos = sync.coCodePos;
                const coCode = readMarshal(depth + 1); // bytes
                const coConsts = readMarshal(depth + 1); // tuple
                const coNames = readMarshal(depth + 1); // tuple
                if (Array.isArray(coNames)) {
                    for (const nm of coNames) if (typeof nm === 'string') names.add(nm);
                }
                // Read remaining metadata objects of this code object depending on Python version
                const extraObjs = magicU16 >= 3490 ? 6 : 5; // varnames/locals, free/kinds, cell/filename, name, qualname...
                const metaStrs = [];
                for (let k = 0; k < extraObjs && pos < buf.length; k++) {
                    const m = readMarshal(depth + 1);
                    if (typeof m === 'string') metaStrs.push(m);
                    else if (Array.isArray(m)) {
                        for (const item of m) if (typeof item === 'string') names.add(item);
                    }
                }
                // co_firstlineno (int32) + co_lnotab/co_linetable (bytes) + optional co_exceptiontable (bytes in 3.11+)
                if (pos + 4 <= buf.length) {
                    pos += 4; // co_firstlineno
                    readMarshal(depth + 1); // lnotab / linetable
                    if (magicU16 >= 3490 && pos < buf.length && (buf[pos] & 0x7f) === 0x73) {
                        readMarshal(depth + 1); // co_exceptiontable
                    }
                }
                const info = {
                    name: metaStrs[metaStrs.length - 1] || '<code?>',
                    bytecodeBytes: Buffer.isBuffer(coCode) ? coCode.length : 0,
                    constCount: Array.isArray(coConsts) ? coConsts.length : 0,
                    _rawCode: Buffer.isBuffer(coCode) ? coCode : null,
                };
                codeObjects.push(info);
                return save(info);
            }
            default:
                pos = buf.length;
                return undefined;
        }
    };

    try {
        readMarshal(0);
    }
    catch { }

    // 1.9.0: Version-independent Python `.pyc` Stegosaurus bytecode steganography extractor!
    // In Python 3.6+ wordcode (`magicU16 >= 3360`), instructions are 2-byte `[opcode, arg]` pairs and opcodes `< 90` (`HAVE_ARGUMENT`)
    // normally carry `arg === 0`. `stegosaurus` embeds 1..8 LSB bits per eligible instruction into those unused `arg` bytes!
    const rawCodeList = codeObjects.map(c => c._rawCode).filter(Boolean);
    for (const c of codeObjects) delete c._rawCode;
    const stegosaurusHits = [];
    if (rawCodeList.length && magicU16 >= 3360) {
        const unusedArgs = [];
        let nonZeroUnused = 0;
        for (const cb of rawCodeList) {
            for (let i = 0; i + 1 < cb.length; i += 2) {
                const op = cb[i];
                const arg = cb[i + 1];
                // Exclude EXTENDED_ARG (144) and opcodes >= 90 (`HAVE_ARGUMENT` in Python 3.6–3.11; in 3.12+ CACHE=0 has arg=0)
                if (op > 0 && op < 90) {
                    unusedArgs.push(arg);
                    if (arg !== 0) nonZeroUnused++;
                }
            }
        }
        if (nonZeroUnused >= 4) {
            const seenStego = new Set();
            for (let bitsPerInst = 8; bitsPerInst >= 1; bitsPerInst--) {
                const mask = (1 << bitsPerInst) - 1;
                let acc = 0;
                let accBits = 0;
                const outBytes = [];
                for (const arg of unusedArgs) {
                    acc = (acc << bitsPerInst) | (arg & mask);
                    accBits += bitsPerInst;
                    while (accBits >= 8) {
                        accBits -= 8;
                        const byte = (acc >> accBits) & 0xff;
                        if (byte === 0) break;
                        outBytes.push(byte);
                    }
                    if (outBytes.length >= 4 && ((acc >> accBits) & 0xff) === 0 && accBits === 0 && arg === 0) {
                        // Null-terminated stegosaurus payload reached
                        break;
                    }
                    if (outBytes.length >= 512) break;
                }
                // Trim trailing non-printable tail after first null/garbage
                let cleanLen = 0;
                while (cleanLen < outBytes.length && outBytes[cleanLen] >= 0x20 && outBytes[cleanLen] <= 0x7e) cleanLen++;
                if (cleanLen >= 4) {
                    const txt = Buffer.from(outBytes.slice(0, cleanLen)).toString('utf8');
                    if (!seenStego.has(txt)) {
                        seenStego.add(txt);
                        stegosaurusHits.push({ mode: `pyc_stegosaurus_${bitsPerInst}bit`, preview: txt });
                    }
                }
            }
            // Also check direct concatenation of all non-zero unused arg bytes
            const nzBuf = Buffer.from(unusedArgs.filter(a => a >= 0x20 && a <= 0x7e));
            if (nzBuf.length >= 4) {
                const nzTxt = nzBuf.toString('utf8');
                if (!seenStego.has(nzTxt)) {
                    stegosaurusHits.push({ mode: 'pyc_unused_arg_nonzero', preview: nzTxt.slice(0, 200) });
                }
            }
        }
    }

    // Analyze integer arrays (0..255) for direct ASCII, 1-byte XOR, or additive shifts!
    const decodedArrays = [...stegosaurusHits];
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/;
    for (const arr of intArrays.slice(0, 24)) {
        const rawBuf = Buffer.from(arr);
        const directStr = rawBuf.toString('latin1');
        if (/^[ -~]{5,}$/.test(directStr)) {
            decodedArrays.push({ mode: 'direct_ascii', preview: directStr.slice(0, 160), raw: arr.slice(0, 32) });
        }
        // Single-byte XOR sweep 1..255 looking for flag{ / ctf{ or all-printable identifiers
        for (let k = 1; k <= 255; k++) {
            const xStr = Buffer.from(arr.map(b => b ^ k)).toString('latin1');
            if (flagRe.test(xStr)) {
                decodedArrays.push({ mode: `xor_0x${k.toString(16).padStart(2, '0')}`, preview: xStr.slice(0, 160) });
                break;
            }
        }
        // Additive shift -64..+64 looking for flag{ / ctf{
        for (let shift = -64; shift <= 64; shift++) {
            if (shift === 0) continue;
            const sStr = Buffer.from(arr.map(b => (b + shift) & 0xff)).toString('latin1');
            if (flagRe.test(sStr)) {
                decodedArrays.push({ mode: `add_${shift > 0 ? `+${shift}` : shift}`, preview: sStr.slice(0, 160) });
                break;
            }
        }
    }

    // Also check raw byteBlobs (excluding bytecode instructions) for printable/XOR flags
    for (const b of byteBlobs) {
        for (let k = 0; k <= 255; k++) {
            const s = (k === 0 ? b : Buffer.from(b.map(v => v ^ k))).toString('latin1');
            const m = flagRe.exec(s);
            if (m) {
                decodedArrays.push({ mode: k === 0 ? 'bytes_const' : `bytes_xor_0x${k.toString(16).padStart(2, '0')}`, preview: m[0] });
                break;
            }
        }
    }

    const userStrings = [...strings].filter(s => !names.has(s) && !/^<module>$|^<listcomp>$|^<lambda>$/.test(s));
    return {
        format: `Python Bytecode (.pyc · Python ${pyVersion})`,
        arch: `CPython ${pyVersion} VM (magic=${magicU16}, header=${hdrLen}B)`,
        pycMagic: magicU16,
        pythonVersion: pyVersion,
        codeObjectCount: codeObjects.length,
        identifiers: [...names].slice(0, 60),
        stringConstants: userStrings.slice(0, 60),
        intArrayCount: intArrays.length,
        intArraysSample: intArrays.slice(0, 8).map(a => `[${a.slice(0, 40).join(', ')}${a.length > 40 ? ', ...' : ''}] (len=${a.length})`),
        decodedCandidates: decodedArrays.slice(0, 12),
    };
}

const STD_B64_TABLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL_B64_TABLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const CRYPTO_MAGIC_PATTERNS = [
    { name: 'AES Rijndael S-Box', solverHint: 'CryptoSolve(action="symmetric", cipher="aes")', pattern: Buffer.from('637c777bf26b6fc53001672bfed7ab76', 'hex') },
    { name: 'AES Inverse S-Box', solverHint: 'CryptoSolve(action="symmetric", cipher="aes")', pattern: Buffer.from('52096ad53036a538bf40a39e81f3d7fb', 'hex') },
    { name: 'SM4 S-Box (GM/T 0002-2012)', solverHint: 'CryptoSolve(action="symmetric", cipher="sm4")', pattern: Buffer.from('d690e9fecce13db716b614c228fb2c05', 'hex') },
    { name: 'SM4 System FK (0xa3b1bac6)', solverHint: 'CryptoSolve(action="symmetric", cipher="sm4")', pattern: Buffer.from('c6bab1a3', 'hex') },
    { name: 'DES S-Box 1', solverHint: 'CryptoSolve(action="symmetric", cipher="des")', pattern: Buffer.from('0e040d01020f0b08030a060c05090007', 'hex') },
    { name: 'TEA / XTEA / XXTEA Delta (0x9e3779b9 LE)', solverHint: 'CryptoSolve(action="symmetric", cipher="xxtea"|"xtea"|"tea")', pattern: Buffer.from('b979379e', 'hex') },
    { name: 'TEA / XTEA / XXTEA Neg-Delta (-0x61c88647 LE)', solverHint: 'CryptoSolve(action="symmetric", cipher="xxtea"|"xtea"|"tea")', pattern: Buffer.from('4786c861', 'hex') },
    { name: 'TEA 32-Round Sum (0xc6ef3720 LE)', solverHint: 'CryptoSolve(action="symmetric", cipher="tea")', pattern: Buffer.from('2037efc6', 'hex') },
    { name: 'ChaCha20 / Salsa20 Sigma ("expand 32-byte k")', solverHint: 'ChaCha20/Salsa20 stream cipher', pattern: Buffer.from('expand 32-byte k', 'ascii') },
    { name: 'RC4 Identity S-Box (0x00..0xff)', solverHint: 'CryptoSolve(action="symmetric", cipher="rc4")', pattern: Buffer.from(Array.from({ length: 256 }, (_, i) => i)) },
];

/**
 * 1.6.0：扫描二进制常量区中的对称密码 S-Box / 魔数（AES / SM4 / TEA / XTEA / XXTEA / DES / RC4）与自定义 64 字符 Base64 换表。
 */
export function scanBinaryCryptoAndTables(buf) {
    const limit = Math.min(buf.length, 8 * 1024 * 1024);
    const slice = buf.subarray(0, limit);
    const cryptoSignatures = [];
    const seenAlg = new Set();

    for (const sig of CRYPTO_MAGIC_PATTERNS) {
        const off = slice.indexOf(sig.pattern);
        if (off >= 0) {
            const family = sig.name.split(' ')[0];
            if (!seenAlg.has(sig.name)) {
                seenAlg.add(sig.name);
                cryptoSignatures.push({
                    name: sig.name,
                    family,
                    fileOffset: `0x${off.toString(16)}`,
                    solverHint: sig.solverHint,
                });
            }
        }
    }

    // Scan printable ASCII runs for 64-unique-char custom Base64 lookup tables
    const customBase64Tables = [];
    const seenTables = new Set([STD_B64_TABLE, URL_B64_TABLE]);
    const isAlphaNum = c => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
    const isB64Like = c => isAlphaNum(c) || c === 0x2b || c === 0x2f || c === 0x2d || c === 0x5f || c === 0x3d || c === 0x21 || c === 0x40 || c === 0x23 || c === 0x24 || c === 0x3f || c === 0x7e;

    const checkCandidate64 = (startOff, str64, padChar = '') => {
        if (str64.length !== 64 || seenTables.has(str64)) return;
        const uniq = new Set(str64);
        if (uniq.size !== 64) return;
        let alnum = 0;
        for (let k = 0; k < 64; k++) {
            if (isAlphaNum(str64.charCodeAt(k))) alnum++;
        }
        if (alnum >= 48 && customBase64Tables.length < 6) {
            seenTables.add(str64);
            customBase64Tables.push({
                fileOffset: `0x${startOff.toString(16)}`,
                alphabet: str64,
                ...(padChar ? { pad: padChar } : {}),
            });
        }
    };

    let i = 0;
    while (i < limit && customBase64Tables.length < 6) {
        if (slice[i] < 0x21 || slice[i] > 0x7e) { i++; continue; }
        const runStart = i;
        while (i < limit && slice[i] >= 0x21 && slice[i] <= 0x7e) i++;
        const runLen = i - runStart;
        if (runLen === 64) {
            checkCandidate64(runStart, slice.subarray(runStart, i).toString('ascii'));
        }
        else if (runLen === 65) {
            const full = slice.subarray(runStart, i).toString('ascii');
            checkCandidate64(runStart, full.slice(0, 64), full[64]);
        }
        else if (runLen > 65 && runLen <= 512) {
            // Handle non-null-terminated string tables (e.g. Go/Rust .rodata) with stricter B64 charset check
            for (let w = runStart; w + 64 <= i; w++) {
                let b64Count = 0;
                for (let k = 0; k < 64; k++) {
                    if (isB64Like(slice[w + k])) b64Count++;
                }
                if (b64Count >= 62) {
                    checkCandidate64(w, slice.subarray(w, w + 64).toString('ascii'));
                }
            }
        }
    }

    return { cryptoSignatures, customBase64Tables };
}

// ───────────────────────── 1.7.0: Godot PCK / PyInstaller / Unity Game & Bundle Triage ─────────────────────────

let _smallHashCache = null;
function getSmallHashLookup() {
    if (_smallHashCache) return _smallHashCache;
    const sha256 = new Map();
    const md5 = new Map();
    const addVal = s => {
        const b = Buffer.from(s, 'utf8');
        sha256.set(crypto.createHash('sha256').update(b).digest('hex'), s);
        md5.set(crypto.createHash('md5').update(b).digest('hex'), s);
    };
    for (let i = 0; i <= 1024; i++) addVal(String(i));
    for (let c = 32; c <= 126; c++) addVal(String.fromCharCode(c));
    _smallHashCache = { sha256, md5 };
    return _smallHashCache;
}

function findPlausibleGodotPckHeader(buf, baseFileOffset = 0) {
    let idx = 0;
    while (idx >= 0 && idx + 96 <= buf.length) {
        idx = buf.indexOf('GDPC', idx, 'ascii');
        if (idx < 0 || idx + 96 > buf.length) break;
        const packFormat = buf.readUInt32LE(idx + 4);
        const verMajor = buf.readUInt32LE(idx + 8);
        const verMinor = buf.readUInt32LE(idx + 12);
        const verPatch = buf.readUInt32LE(idx + 16);
        if (packFormat === 1 && verMajor >= 2 && verMajor <= 4 && verMinor < 50 && verPatch < 200) {
            const fileCount = buf.readUInt32LE(idx + 84);
            if (fileCount >= 1 && fileCount <= 100_000) {
                return {
                    headerBufOffset: idx,
                    pckFileOffset: baseFileOffset + idx,
                    packFormat,
                    godotVersion: `${verMajor}.${verMinor}.${verPatch}`,
                    packFlags: 0,
                    fileBase: 0,
                    fileCount,
                    dirBufOffset: idx + 88,
                };
            }
        }
        else if ((packFormat === 2 || packFormat === 3) && verMajor >= 4 && verMajor <= 5 && verMinor < 50 && idx + 100 <= buf.length) {
            const packFlags = buf.readUInt32LE(idx + 20);
            const fileBase = Number(buf.readBigUInt64LE(idx + 24));
            const fileCount = buf.readUInt32LE(idx + 96);
            if (fileCount >= 1 && fileCount <= 100_000) {
                return {
                    headerBufOffset: idx,
                    pckFileOffset: baseFileOffset + idx,
                    packFormat,
                    godotVersion: `${verMajor}.${verMinor}.${verPatch}`,
                    packFlags,
                    fileBase,
                    fileCount,
                    dirBufOffset: idx + 100,
                };
            }
        }
        idx += 4;
    }
    return null;
}

function parseGodotPckEntriesFromDirBuffer(dirBuf, hdr, totalFileSize, readSliceFn, extractDir = '') {
    const entries = [];
    let p = 0;
    const cap = Math.min(hdr.fileCount, 5000);
    for (let i = 0; i < cap && p + 4 <= dirBuf.length; i++) {
        const pathLen = dirBuf.readUInt32LE(p);
        p += 4;
        if (pathLen === 0 || pathLen > 2048 || p + pathLen + 32 > dirBuf.length) break;
        const resPath = dirBuf.subarray(p, p + pathLen).toString('utf8').replace(/\0+$/g, '');
        p += pathLen;
        const rawOff = Number(dirBuf.readBigUInt64LE(p));
        const size = Number(dirBuf.readBigUInt64LE(p + 8));
        p += 32; // offset(8) + size(8) + md5(16)
        if (hdr.packFormat >= 2) {
            if (p + 4 > dirBuf.length) break;
            p += 4; // entry_flags(u32) in Godot 4.x
        }
        let absOff = hdr.packFormat >= 2 ? (hdr.pckFileOffset + hdr.fileBase + rawOff) : rawOff;
        if (hdr.packFormat === 1 && hdr.pckFileOffset > 0 && absOff + size > totalFileSize && hdr.pckFileOffset + rawOff + size <= totalFileSize) {
            absOff = hdr.pckFileOffset + rawOff;
        }
        else if (hdr.packFormat === 1 && hdr.pckFileOffset === 0 && absOff >= totalFileSize) {
            continue;
        }
        entries.push({ path: resPath, fileOffset: absOff, size });
    }

    const extractedFiles = [];
    const scriptHints = [];
    const flagHits = new Set();
    const hashTableReversals = [];
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[^{}\s"\\]{4,120}\}/g;
    const inspectableRe = /\.(?:gd|gdc|tscn|tres|cfg|ini|json|txt|xml|shader)$/i;

    if (extractDir && entries.length) {
        fs.mkdirSync(extractDir, { recursive: true });
    }

    let inspectedBytes = 0;
    for (const e of entries) {
        if (e.fileOffset < 0 || e.size < 0 || e.fileOffset + e.size > totalFileSize) continue;
        const shouldExtract = Boolean(extractDir && e.size <= 32 * 1024 * 1024 && extractedFiles.length < 500);
        const shouldInspect = inspectableRe.test(e.path) && e.size > 0 && e.size <= 512 * 1024 && inspectedBytes < 4 * 1024 * 1024;
        if (!shouldExtract && !shouldInspect) continue;

        const data = readSliceFn(e.fileOffset, e.size);
        if (!data) continue;

        if (shouldExtract) {
            const safeName = e.path.replace(/^res:\/\//i, '').replace(/\\/g, '/').split('/').filter(seg => seg && seg !== '.' && seg !== '..').join('_') || `entry_${extractedFiles.length}`;
            const outPath = path.join(extractDir, safeName);
            fs.writeFileSync(outPath, data);
            extractedFiles.push(outPath);
        }

        if (shouldInspect) {
            inspectedBytes += data.length;
            const asciiRuns = [];
            for (const m of data.toString('latin1').matchAll(/[ -~]{5,240}/g)) {
                asciiRuns.push(m[0]);
            }
            const joined = asciiRuns.join('\n');
            for (const fm of joined.matchAll(flagRe)) flagHits.add(fm[0]);

            const shaHits = [...joined.matchAll(/\b[0-9a-f]{64}\b/gi)].map(m => m[0].toLowerCase());
            const md5Hits = shaHits.length >= 4 ? [] : [...joined.matchAll(/\b[0-9a-f]{32}\b/gi)].map(m => m[0].toLowerCase());
            if (shaHits.length >= 3 || md5Hits.length >= 4) {
                const lut = getSmallHashLookup();
                const resolved = [];
                for (const h of shaHits.slice(0, 32)) {
                    const v = lut.sha256.get(h);
                    if (v !== undefined) resolved.push(`${h.slice(0, 8)}…→"${v}"`);
                }
                for (const h of md5Hits.slice(0, 32)) {
                    const v = lut.md5.get(h);
                    if (v !== undefined) resolved.push(`${h.slice(0, 8)}…→"${v}"`);
                }
                if (resolved.length) {
                    hashTableReversals.push({ file: e.path, count: resolved.length, values: resolved });
                }
            }
            if (e.path.endsWith('.gd') || e.path.endsWith('.gdc')) {
                const interesting = asciiRuns.filter(s => !/^res:\/\//.test(s) && /[A-Za-z0-9_]{4,}/.test(s)).slice(0, 8);
                if (interesting.length) scriptHints.push({ file: e.path, strings: interesting });
            }
        }
    }

    return {
        pckOffset: `0x${hdr.pckFileOffset.toString(16)}`,
        packFormat: hdr.packFormat,
        godotVersion: hdr.godotVersion,
        declaredFiles: hdr.fileCount,
        parsedFiles: entries.length,
        filesSample: entries.slice(0, 30).map(e => `${e.path} (${e.size}B)`),
        ...(extractedFiles.length ? { extractDir, extractedCount: extractedFiles.length } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
        ...(hashTableReversals.length ? { hashTableReversals } : {}),
        ...(scriptHints.length ? { scriptHints: scriptHints.slice(0, 10) } : {}),
    };
}

function pyversToMagic4(pyvers) {
    const v = Number(pyvers) || 0;
    const norm = v >= 300 ? v : (v >= 20 && v < 40 ? Math.floor(v / 10) * 100 + (v % 10) : 311);
    const magicMap = {
        207: 62211, 306: 3379, 307: 3394, 308: 3413, 309: 3425,
        310: 3439, 311: 3495, 312: 3531, 313: 3571, 314: 3621,
    };
    const m16 = magicMap[norm] ?? 3495;
    const b = Buffer.allocUnsafe(4);
    b.writeUInt16LE(m16, 0);
    b[2] = 0x0d;
    b[3] = 0x0a;
    return { magic4: b, magicU16: m16 };
}

function buildPycHeader(magic4) {
    const m16 = magic4.readUInt16LE(0);
    const hdrLen = m16 >= 3390 && m16 < 10000 ? 16 : (m16 >= 3200 && m16 < 10000 ? 12 : 8);
    const hdr = Buffer.alloc(hdrLen, 0);
    magic4.copy(hdr, 0);
    return hdr;
}

function parsePyInstallerArchive(buf, { totalSize = buf.length, tailBuf = null, sliceReader, extractDir = '' } = {}) {
    const tail = tailBuf || buf.subarray(Math.max(0, buf.length - 65536));
    const tailBase = tailBuf && totalSize > buf.length ? (totalSize - tailBuf.length) : Math.max(0, buf.length - tail.length);
    const pyiMagic = Buffer.from([0x4d, 0x45, 0x49, 0x0c, 0x0b, 0x0a, 0x0b, 0x0e]);
    const relIdx = tail.lastIndexOf(pyiMagic);
    if (relIdx < 0 || relIdx + 24 > tail.length) return null;

    const cookieAbs = tailBase + relIdx;
    const pkgLen = tail.readInt32BE(relIdx + 8);
    const tocOff = tail.readInt32BE(relIdx + 12);
    const tocLen = tail.readInt32BE(relIdx + 16);
    const pyvers = tail.readInt32BE(relIdx + 20);
    if (pkgLen <= 24 || pkgLen > totalSize || tocOff < 0 || tocLen <= 0 || tocLen > 16 * 1024 * 1024) return null;

    let cookieSize = 24;
    let pylibname = '';
    if (relIdx + 88 <= tail.length && cookieAbs + 88 - pkgLen >= 0) {
        const candStart88 = cookieAbs + 88 - pkgLen;
        const probe88 = sliceReader(candStart88 + tocOff, 18);
        if (probe88 && probe88.length === 18) {
            const esz = probe88.readInt32BE(0);
            if (esz >= 18 && esz <= 2048) {
                cookieSize = 88;
                pylibname = readCString(tail, relIdx + 24, 64);
            }
        }
    }
    const pkgStart = cookieAbs + cookieSize - pkgLen;
    if (pkgStart < 0 || pkgStart + tocOff + tocLen > totalSize) return null;

    const tocBuf = sliceReader(pkgStart + tocOff, tocLen);
    if (!tocBuf || tocBuf.length < 18) return null;

    const tocEntries = [];
    let p = 0;
    while (p + 18 <= tocBuf.length && tocEntries.length < 4000) {
        const entrySize = tocBuf.readInt32BE(p);
        if (entrySize < 18 || p + entrySize > tocBuf.length) break;
        const dataOff = tocBuf.readUInt32BE(p + 4);
        const compLen = tocBuf.readUInt32BE(p + 8);
        const uncompLen = tocBuf.readUInt32BE(p + 12);
        const compFlag = tocBuf[p + 16];
        const typeCode = String.fromCharCode(tocBuf[p + 17]);
        const rawName = tocBuf.subarray(p + 18, p + entrySize);
        const nul = rawName.indexOf(0);
        const name = (nul >= 0 ? rawName.subarray(0, nul) : rawName).toString('utf8');
        tocEntries.push({ name, absOff: pkgStart + dataOff, compLen, uncompLen, compFlag, typeCode });
        p += entrySize;
    }
    if (!tocEntries.length) return null;

    let { magic4 } = pyversToMagic4(pyvers);
    const pyzModules = [];
    const pyzEntry = tocEntries.find(e => (e.typeCode === 'z' || e.typeCode === 'Z') && e.compLen >= 16 && e.compLen <= 32 * 1024 * 1024);
    if (pyzEntry) {
        const pyzHead = sliceReader(pyzEntry.absOff, Math.min(pyzEntry.compLen, 512 * 1024));
        if (pyzHead && pyzHead.length >= 12 && pyzHead.subarray(0, 4).toString('ascii') === 'PYZ\0') {
            if (pyzHead[6] === 0x0d && pyzHead[7] === 0x0a) {
                magic4 = Buffer.from(pyzHead.subarray(4, 8));
            }
            const pyzTocOff = pyzHead.readInt32BE(8);
            const tocSlice = pyzTocOff > 0 && pyzTocOff < pyzEntry.compLen
                ? sliceReader(pyzEntry.absOff + pyzTocOff, Math.min(512 * 1024, pyzEntry.compLen - pyzTocOff))
                : null;
            if (tocSlice) {
                for (const m of tocSlice.toString('latin1').matchAll(/[A-Za-z_][A-Za-z0-9_.]{1,80}/g)) {
                    const mod = m[0];
                    if (!/^(?:importlib|encodings|collections|urllib|zipfile|tarfile|logging|unittest|email|http|xml|html|ctypes|asyncio|concurrent|multiprocessing)\b/.test(mod)) {
                        if (!pyzModules.includes(mod) && pyzModules.length < 40) pyzModules.push(mod);
                    }
                }
            }
        }
    }

    const pycHdr = buildPycHeader(magic4);
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;
    const entryScripts = [];
    const decodedCandidates = [];
    const stringConstants = [];
    const identifiers = [];
    const flagHits = new Set();
    const extractedFiles = [];

    if (extractDir) {
        fs.mkdirSync(extractDir, { recursive: true });
    }

    for (const e of tocEntries) {
        const isUserScript = e.typeCode === 's' && !/^pyi(?:boot|_rth_)/i.test(e.name);
        const isModule = e.typeCode === 'M' || e.typeCode === 'm';
        const shouldExtract = Boolean(extractDir && (e.typeCode === 's' || isModule || e.typeCode === 'x' || e.typeCode === 'd') && e.compLen <= 16 * 1024 * 1024 && extractedFiles.length < 300);
        if (!isUserScript && !shouldExtract) continue;
        if (e.absOff < 0 || e.compLen <= 0 || e.absOff + e.compLen > totalSize) continue;

        const rawSlice = sliceReader(e.absOff, e.compLen);
        if (!rawSlice) continue;
        let data = rawSlice;
        if (e.compFlag === 1) {
            try {
                data = zlib.inflateSync(rawSlice, { maxOutputLength: Math.max(65536, (e.uncompLen || e.compLen * 8) + 4096) });
            }
            catch { continue; }
        }

        let outBuf = data;
        if ((e.typeCode === 's' || isModule) && !isLikelyPycHeader(data) && data.length > 8 && (data[0] & 0x7f) === 0x63) {
            outBuf = Buffer.concat([pycHdr, data]);
        }

        if (shouldExtract) {
            const safeBase = e.name.replace(/\\/g, '/').split('/').filter(seg => seg && seg !== '.' && seg !== '..').join('_') || `entry_${extractedFiles.length}`;
            const ext = (e.typeCode === 's' || isModule) && !safeBase.endsWith('.pyc') ? '.pyc' : '';
            const outPath = path.join(extractDir, safeBase + ext);
            fs.writeFileSync(outPath, outBuf);
            extractedFiles.push(outPath);
        }

        if (isUserScript) {
            entryScripts.push(e.name);
            if (isLikelyPycHeader(outBuf)) {
                try {
                    const pycRep = parsePycBuffer(outBuf);
                    for (const dc of pycRep.decodedCandidates ?? []) {
                        decodedCandidates.push({ script: e.name, ...dc });
                        for (const fm of String(dc.preview ?? '').matchAll(flagRe)) flagHits.add(fm[0]);
                    }
                    for (const sc of pycRep.stringConstants ?? []) {
                        if (stringConstants.length < 30 && !stringConstants.includes(sc)) stringConstants.push(sc);
                        for (const fm of sc.matchAll(flagRe)) flagHits.add(fm[0]);
                    }
                    for (const id of pycRep.identifiers ?? []) {
                        if (identifiers.length < 40 && !identifiers.includes(id)) identifiers.push(id);
                    }
                }
                catch { }
            }
        }
    }

    return {
        pythonVersion: mapPycMagicToVersion(magic4.readUInt16LE(0)),
        pyvers,
        ...(pylibname ? { pylibname } : {}),
        packageOffset: `0x${pkgStart.toString(16)}`,
        tocEntries: tocEntries.length,
        entryScripts,
        ...(pyzModules.length ? { pyzModules: pyzModules.slice(0, 25) } : {}),
        ...(decodedCandidates.length ? { decodedCandidates: decodedCandidates.slice(0, 16) } : {}),
        ...(stringConstants.length ? { stringConstants } : {}),
        ...(identifiers.length ? { identifiers } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
        ...(extractedFiles.length ? { extractDir, extractedCount: extractedFiles.length } : {}),
    };
}

function parseWasmBuffer(buf) {
    const version = buf.length >= 8 ? buf.readUInt32LE(4) : 1;
    let pos = 8;
    const imports = [];
    const exports = [];
    const customSections = [];
    const dataStrings = [];
    const decodedCandidates = [];
    const flagHits = new Set();
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;

    const readUleb = () => {
        let val = 0;
        let shift = 0;
        while (pos < buf.length && shift < 35) {
            const b = buf[pos++];
            val |= (b & 0x7f) << shift;
            if ((b & 0x80) === 0) break;
            shift += 7;
        }
        return val >>> 0;
    };
    const readName = (limit) => {
        const len = readUleb();
        if (len > 512 || pos + len > limit) { pos = limit; return ''; }
        const s = buf.subarray(pos, pos + len).toString('utf8');
        pos += len;
        return s;
    };

    const KIND_NAMES = ['func', 'table', 'mem', 'global', 'tag'];
    while (pos < buf.length) {
        const secId = buf[pos++];
        const secLen = readUleb();
        if (secLen < 0 || pos + secLen > buf.length) break;
        const secEnd = pos + secLen;

        if (secId === 0) { // Custom
            const cname = readName(secEnd);
            if (cname) customSections.push(cname);
        }
        else if (secId === 2) { // Import
            const cnt = Math.min(readUleb(), 256);
            for (let i = 0; i < cnt && pos < secEnd; i++) {
                const mod = readName(secEnd);
                const field = readName(secEnd);
                if (pos >= secEnd) break;
                const kind = buf[pos++];
                if (kind === 0) readUleb();
                else if (kind === 1) { pos++; const f = readUleb(); readUleb(); if (f & 1) readUleb(); }
                else if (kind === 2) { const f = readUleb(); readUleb(); if (f & 1) readUleb(); }
                else if (kind === 3) { pos += 2; }
                else break;
                if (mod || field) imports.push(`${mod}.${field}(${KIND_NAMES[kind] || kind})`);
            }
        }
        else if (secId === 7) { // Export
            const cnt = Math.min(readUleb(), 256);
            for (let i = 0; i < cnt && pos < secEnd; i++) {
                const nm = readName(secEnd);
                if (pos >= secEnd) break;
                const kind = buf[pos++];
                const idx = readUleb();
                if (nm) exports.push(`${nm} (${KIND_NAMES[kind] || kind}#${idx})`);
            }
        }
        else if (secId === 11) { // Data segments (linear memory initializers)
            const segBytes = buf.subarray(pos, secEnd);
            for (const m of segBytes.toString('latin1').matchAll(/[ -~]{4,200}/g)) {
                const s = m[0];
                if (dataStrings.length < 40 && !dataStrings.includes(s)) dataStrings.push(s);
                for (const fm of s.matchAll(flagRe)) flagHits.add(fm[0]);
            }
            if (segBytes.length <= 65536) {
                const xorFlagRe = /\b[A-Za-z0-9_]{0,16}(?:flag|ctf\d*|dasctf|bjd|qwb|hctf|actf|sctf)\{[A-Za-z0-9_!@.?+-]{4,160}\}/i;
                for (let k = 1; k <= 255; k++) {
                    const xStr = Buffer.from(segBytes.map(b => b ^ k)).toString('latin1');
                    const fh = xStr.match(xorFlagRe);
                    if (fh) {
                        flagHits.add(fh[0]);
                        decodedCandidates.push({ mode: `wasm_data_xor_0x${k.toString(16).padStart(2, '0')}`, preview: fh[0] });
                    }
                }
            }
        }
        pos = secEnd;
    }

    return {
        format: 'WebAssembly Binary (.wasm)',
        arch: `Wasm v${version}`,
        version,
        imports,
        exports,
        customSections,
        dataStrings,
        ...(decodedCandidates.length ? { decodedCandidates } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function isLikelySafeTensors(buf, totalSize = buf.length) {
    if (!Buffer.isBuffer(buf) || buf.length < 16) return false;
    const hdrLen = Number(buf.readBigUInt64LE(0));
    if (!Number.isSafeInteger(hdrLen) || hdrLen < 2 || hdrLen > 16 * 1024 * 1024 || 8 + hdrLen > totalSize) return false;
    if (buf[8] !== 0x7b || buf[9] !== 0x22) return false;
    const probe = buf.subarray(8, Math.min(buf.length, 8 + Math.min(hdrLen, 512))).toString('utf8');
    return probe.includes('"__metadata__"') || (probe.includes('"dtype"') && probe.includes('"data_offsets"'));
}

function parseSafeTensorsBuffer(buf, { totalSize = buf.length, sliceReader = null } = {}) {
    const hdrLen = Number(buf.readBigUInt64LE(0));
    const read = sliceReader || ((off, len) => (off >= 0 && off + len <= buf.length ? buf.subarray(off, off + len) : null));
    const hdrBuf = read(8, hdrLen);
    if (!hdrBuf) throw new Error('SafeTensors header truncated');
    const header = JSON.parse(hdrBuf.toString('utf8'));
    const metadata = header.__metadata__ && typeof header.__metadata__ === 'object' ? header.__metadata__ : {};
    const tensors = [];
    const flagHits = new Set();
    const decodedCandidates = [];
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;

    for (const [k, v] of Object.entries(metadata)) {
        const s = `${k}=${v}`;
        for (const fm of s.matchAll(flagRe)) flagHits.add(fm[0]);
    }

    const dataBase = 8 + hdrLen;
    for (const [name, info] of Object.entries(header)) {
        if (name === '__metadata__' || !info || typeof info !== 'object') continue;
        for (const fm of name.matchAll(flagRe)) flagHits.add(fm[0]);
        const [start, end] = Array.isArray(info.data_offsets) ? info.data_offsets : [0, 0];
        const byteLen = Math.max(0, Number(end) - Number(start));
        tensors.push({ name, dtype: String(info.dtype ?? ''), shape: info.shape ?? [], bytes: byteLen });

        if (byteLen >= 5 && byteLen <= 4096 && /^(?:U8|I8|I32|U32|BOOL)$/i.test(String(info.dtype ?? '')) && dataBase + end <= totalSize) {
            const tBytes = read(dataBase + start, byteLen);
            if (tBytes) {
                const compact = /^I32|U32$/i.test(String(info.dtype))
                    ? Buffer.from(Array.from({ length: Math.floor(tBytes.length / 4) }, (_, i) => tBytes.readInt32LE(i * 4) & 0xff))
                    : tBytes;
                const txt = compact.toString('latin1');
                if (/^[ -~]{5,}$/.test(txt)) {
                    decodedCandidates.push({ mode: `tensor_ascii(${name})`, preview: txt.slice(0, 160) });
                }
                for (const fm of txt.matchAll(flagRe)) flagHits.add(fm[0]);
                const xorFlagRe = /\b[A-Za-z0-9_]{0,16}(?:flag|ctf\d*|dasctf|bjd|qwb|hctf|actf|sctf)\{[A-Za-z0-9_!@.?+-]{4,160}\}/i;
                for (let xk = 1; xk <= 255; xk++) {
                    const xs = Buffer.from(compact.map(b => b ^ xk)).toString('latin1');
                    const fh = xs.match(xorFlagRe);
                    if (fh) {
                        flagHits.add(fh[0]);
                        decodedCandidates.push({ mode: `tensor_xor_0x${xk.toString(16).padStart(2, '0')}(${name})`, preview: fh[0] });
                    }
                }
            }
        }
    }

    return {
        format: 'SafeTensors Model (.safetensors)',
        arch: `${tensors.length} tensor(s)`,
        tensorCount: tensors.length,
        modelMetadata: metadata,
        tensorsSample: tensors.slice(0, 30),
        ...(decodedCandidates.length ? { decodedCandidates } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

function parseGgufBuffer(buf) {
    if (buf.length < 24) throw new Error('GGUF header too short');
    const version = buf.readUInt32LE(4);
    const tensorCount = Number(buf.readBigUInt64LE(8));
    const kvCount = Number(buf.readBigUInt64LE(16));
    let pos = 24;
    const metadata = {};
    const specialTokens = [];
    const flagHits = new Set();
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;

    const readStr = () => {
        if (pos + 8 > buf.length) { pos = buf.length; return ''; }
        const len = Number(buf.readBigUInt64LE(pos)); pos += 8;
        if (len < 0 || len > 1024 * 1024 || pos + len > buf.length) { pos = buf.length; return ''; }
        const s = buf.subarray(pos, pos + len).toString('utf8');
        pos += len;
        return s;
    };
    const skipScalar = (t) => {
        const sizes = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
        if (t === 8) return readStr();
        const sz = sizes[t];
        if (!sz || pos + sz > buf.length) { pos = buf.length; return undefined; }
        let v;
        if (t === 4) v = buf.readUInt32LE(pos);
        else if (t === 5) v = buf.readInt32LE(pos);
        else if (t === 6) v = Number(buf.readFloatLE(pos).toFixed(4));
        else if (t === 7) v = buf[pos] !== 0;
        else if (t === 10) v = Number(buf.readBigUInt64LE(pos));
        pos += sz;
        return v;
    };

    for (let i = 0; i < Math.min(kvCount, 256) && pos < buf.length; i++) {
        const key = readStr();
        if (pos + 4 > buf.length) break;
        const valType = buf.readUInt32LE(pos); pos += 4;
        for (const fm of key.matchAll(flagRe)) flagHits.add(fm[0]);

        if (valType === 9) { // Array
            if (pos + 12 > buf.length) break;
            const elemType = buf.readUInt32LE(pos);
            const arrLen = Number(buf.readBigUInt64LE(pos + 4));
            pos += 12;
            const sample = [];
            for (let k = 0; k < Math.min(arrLen, 200_000) && pos < buf.length; k++) {
                const elem = skipScalar(elemType);
                if (typeof elem === 'string') {
                    for (const fm of elem.matchAll(flagRe)) {
                        flagHits.add(fm[0]);
                        specialTokens.push(elem);
                    }
                    if (sample.length < 12) sample.push(elem);
                }
                else if (sample.length < 12 && elem !== undefined) sample.push(elem);
            }
            metadata[key] = `[array len=${arrLen}, sample=${JSON.stringify(sample.slice(0, 6))}]`;
        }
        else {
            const val = skipScalar(valType);
            if (val !== undefined) {
                const s = String(val);
                metadata[key] = s.slice(0, 300);
                for (const fm of s.matchAll(flagRe)) flagHits.add(fm[0]);
            }
        }
    }

    return {
        format: `GGUF Model (v${version})`,
        arch: `${tensorCount} tensor(s), ${kvCount} KV entries`,
        version,
        tensorCount,
        kvCount,
        modelMetadata: metadata,
        ...(specialTokens.length ? { specialTokens: specialTokens.slice(0, 20) } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function parseNumpyBuffer(buf) {
    if (buf.length < 12 || buf[0] !== 0x93 || buf.subarray(1, 6).toString('ascii') !== 'NUMPY') {
        throw new Error('Invalid NumPy .npy header');
    }
    const major = buf[6];
    const hdrLen = major >= 2 ? buf.readUInt32LE(8) : buf.readUInt16LE(8);
    const dataOff = (major >= 2 ? 12 : 10) + hdrLen;
    if (dataOff > buf.length) throw new Error('Truncated NumPy .npy header');
    const hdrStr = buf.subarray(major >= 2 ? 12 : 10, dataOff).toString('utf8').trim();
    const descr = hdrStr.match(/'descr'\s*:\s*'([^']+)'/)?.[1] ?? '';
    const shapeRaw = hdrStr.match(/'shape'\s*:\s*\(([^)]*)\)/)?.[1] ?? '';
    const shape = shapeRaw.split(',').map(s => s.trim()).filter(Boolean).map(Number).filter(Number.isFinite);
    const dataBuf = buf.subarray(dataOff);
    const elemCount = shape.length ? shape.reduce((a, b) => a * b, 1) : dataBuf.length;

    const decodedCandidates = [];
    const flagHits = new Set();
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;

    if (elemCount >= 4 && elemCount <= 4096 && dataBuf.length > 0) {
        let bytes = null;
        if (/^[|<>=]?[ui]1$/.test(descr)) {
            bytes = dataBuf.subarray(0, elemCount);
        }
        else if (/^<[ui]2$/.test(descr) && dataBuf.length >= elemCount * 2) {
            bytes = Buffer.from(Array.from({ length: elemCount }, (_, i) => dataBuf.readUInt16LE(i * 2) & 0xff));
        }
        else if (/^<[ui]4$/.test(descr) && dataBuf.length >= elemCount * 4) {
            bytes = Buffer.from(Array.from({ length: elemCount }, (_, i) => dataBuf.readInt32LE(i * 4) & 0xff));
        }
        else if (/^<[ui]8$/.test(descr) && dataBuf.length >= elemCount * 8) {
            bytes = Buffer.from(Array.from({ length: elemCount }, (_, i) => Number(dataBuf.readBigInt64LE(i * 8) & 0xffn)));
        }
        if (bytes) {
            const direct = bytes.toString('latin1');
            if (/^[ -~]{5,}$/.test(direct)) {
                decodedCandidates.push({ mode: 'numpy_direct_ascii', preview: direct.slice(0, 160) });
            }
            for (const fm of direct.matchAll(flagRe)) flagHits.add(fm[0]);
            const xorFlagRe = /\b[A-Za-z0-9_]{0,16}(?:flag|ctf\d*|dasctf|bjd|qwb|hctf|actf|sctf)\{[A-Za-z0-9_!@.?+-]{4,160}\}/i;
            for (let k = 1; k <= 255; k++) {
                const xs = Buffer.from(bytes.map(b => b ^ k)).toString('latin1');
                const fh = xs.match(xorFlagRe) ?? (/^[ -~]{6,}$/.test(xs) ? xs.match(flagRe) : null);
                if (fh) {
                    flagHits.add(fh[0]);
                    decodedCandidates.push({ mode: `numpy_xor_0x${k.toString(16).padStart(2, '0')}`, preview: fh[0] });
                }
            }
        }
    }

    return {
        format: `NumPy Array (.npy v${major})`,
        arch: `dtype=${descr}, shape=[${shape.join(', ')}]`,
        dtype: descr,
        shape,
        dataBytes: dataBuf.length,
        ...(decodedCandidates.length ? { decodedCandidates } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function parseSqliteBuffer(buf, totalSize = buf.length) {
    if (buf.length < 100 || buf.subarray(0, 16).toString('ascii') !== 'SQLite format 3\0') {
        throw new Error('Invalid SQLite3 header');
    }
    const rawPageSize = buf.readUInt16BE(16);
    const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
    const declaredPages = buf.readUInt32BE(28) || Math.floor(totalSize / Math.max(512, pageSize));
    const freelistTrunk = buf.readUInt32BE(32);
    const freelistTotal = buf.readUInt32BE(36);
    const textEncoding = ({ 1: 'UTF-8', 2: 'UTF-16LE', 3: 'UTF-16BE' })[buf.readUInt32BE(56)] || 'UTF-8';
    const sqliteVer = buf.readUInt32BE(96);
    const verStr = sqliteVer > 3_000_000
        ? `${Math.floor(sqliteVer / 1_000_000)}.${Math.floor((sqliteVer % 1_000_000) / 1_000)}.${sqliteVer % 1_000}`
        : String(sqliteVer || 'unknown');

    const readVarint = (b, start) => {
        let v = 0;
        let p = start;
        for (let i = 0; i < 9 && p < b.length; i++) {
            const byte = b[p++];
            if (i === 8) { v = v * 256 + byte; break; }
            v = v * 128 + (byte & 0x7f);
            if ((byte & 0x80) === 0) break;
        }
        return [v, p];
    };

    const availablePages = Math.min(Math.floor(buf.length / pageSize), 16_384);
    const freelistPages = new Set();
    let trunkPg = freelistTrunk;
    let guard = 0;
    while (trunkPg >= 1 && trunkPg <= availablePages && guard++ < 512) {
        freelistPages.add(trunkPg);
        const off = (trunkPg - 1) * pageSize;
        if (off + 8 > buf.length) break;
        const nextTrunk = buf.readUInt32BE(off);
        const leafCount = Math.min(buf.readUInt32BE(off + 4), Math.floor((pageSize - 8) / 4));
        for (let i = 0; i < leafCount; i++) {
            const lp = buf.readUInt32BE(off + 8 + i * 4);
            if (lp >= 1 && lp <= availablePages) freelistPages.add(lp);
        }
        trunkPg = nextTrunk;
    }

    const schemas = [];
    const activeStrings = new Set();
    const deletedFragments = [];
    const flagHits = new Set();
    const deletedFlagHits = new Set();
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;

    // Extract CREATE TABLE / VIEW DDL from first pages
    const headLatin = buf.subarray(0, Math.min(buf.length, pageSize * 8)).toString('utf8');
    for (const m of headLatin.matchAll(/CREATE\s+(?:TABLE|VIEW)\s+[^\x00-\x08;]{4,400}/gi)) {
        const ddl = m[0].replace(/\s+/g, ' ').trim();
        if (schemas.length < 24 && !schemas.includes(ddl)) schemas.push(ddl);
    }

    for (let pg = 1; pg <= availablePages; pg++) {
        const pOff = (pg - 1) * pageSize;
        const page = buf.subarray(pOff, pOff + pageSize);
        if (freelistPages.has(pg)) {
            for (const m of page.toString('utf8').matchAll(/[ -~]{5,240}/g)) {
                const s = m[0].trim();
                if (s && deletedFragments.length < 40 && !deletedFragments.includes(s)) deletedFragments.push(s);
                for (const fm of s.matchAll(flagRe)) {
                    flagHits.add(fm[0]);
                    deletedFlagHits.add(fm[0]);
                }
            }
            continue;
        }

        const hdrOff = pg === 1 ? 100 : 0;
        if (hdrOff + 8 > page.length) continue;
        const pType = page[hdrOff];
        if (pType !== 0x0d) continue; // Table B-tree leaf page

        const firstFree = page.readUInt16BE(hdrOff + 1);
        const cellCount = page.readUInt16BE(hdrOff + 3);
        const rawContentStart = page.readUInt16BE(hdrOff + 5);
        const contentStart = rawContentStart === 0 ? 65536 : rawContentStart;
        const ptrEnd = hdrOff + 8 + cellCount * 2;
        if (ptrEnd > page.length) continue;

        // Mask active cells so we cleanly isolate deleted/unallocated bytes on this leaf page!
        const activeMask = new Uint8Array(page.length);
        for (let i = 0; i < ptrEnd; i++) activeMask[i] = 1;
        for (let c = 0; c < cellCount; c++) {
            const cellOff = page.readUInt16BE(hdrOff + 8 + c * 2);
            if (cellOff < ptrEnd || cellOff >= page.length) continue;
            const [payloadLen, afterLen] = readVarint(page, cellOff);
            const [, afterRowId] = readVarint(page, afterLen);
            const endCell = Math.min(page.length, afterRowId + Math.min(payloadLen, pageSize));
            for (let k = cellOff; k < endCell; k++) activeMask[k] = 1;
            const cellTxt = page.subarray(afterRowId, endCell).toString('utf8');
            for (const m of cellTxt.matchAll(/[ -~]{5,240}/g)) activeStrings.add(m[0].trim());
            for (const fm of cellTxt.matchAll(flagRe)) flagHits.add(fm[0]);
        }

        // Walk explicit intra-page freeblock chain + unallocated gap `[ptrEnd .. contentStart]`
        let fb = firstFree;
        let fbGuard = 0;
        while (fb >= ptrEnd && fb + 4 <= page.length && fbGuard++ < 256) {
            const nextFb = page.readUInt16BE(fb);
            const fbSize = page.readUInt16BE(fb + 2);
            if (fbSize >= 4 && fb + fbSize <= page.length) {
                for (let k = fb; k < fb + fbSize; k++) activeMask[k] = 0;
            }
            if (!nextFb || nextFb <= fb) break;
            fb = nextFb;
        }

        const unallocBytes = Buffer.allocUnsafe(page.length);
        for (let i = 0; i < page.length; i++) {
            unallocBytes[i] = activeMask[i] ? 0 : page[i];
        }
        for (const m of unallocBytes.toString('utf8').matchAll(/[ -~]{5,240}/g)) {
            const s = m[0].trim();
            if (!s || activeStrings.has(s) || /^CREATE\s+(?:TABLE|INDEX)/i.test(s)) continue;
            if (deletedFragments.length < 40 && !deletedFragments.includes(s)) deletedFragments.push(s);
            for (const fm of s.matchAll(flagRe)) {
                flagHits.add(fm[0]);
                deletedFlagHits.add(fm[0]);
            }
        }
    }

    return {
        format: `SQLite 3 Database (v${verStr})`,
        arch: `pageSize=${pageSize}B, pages=${declaredPages}, ${textEncoding}`,
        pageSize,
        declaredPages,
        freelistTotal,
        freelistCarvedPages: freelistPages.size,
        textEncoding,
        schemas,
        ...(deletedFragments.length ? { deletedRecords: deletedFragments } : {}),
        ...(deletedFlagHits.size ? { deletedFlagHits: [...deletedFlagHits] } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

function scanEmbeddedAppBundles(buf, { totalSize = buf.length, tailBuf = null, readSliceFn = null, extractDir = '' } = {}) {
    const bundleHints = [];
    let godotPck = null;
    let pyinstallerArchive = null;

    const sliceReader = readSliceFn || ((off, len) => (off >= 0 && off + len <= buf.length ? buf.subarray(off, off + len) : null));
    let gdHdr = findPlausibleGodotPckHeader(buf, 0);
    if (!gdHdr && tailBuf && totalSize > buf.length) {
        const tailBase = totalSize - tailBuf.length;
        gdHdr = findPlausibleGodotPckHeader(tailBuf, tailBase);
    }
    if (gdHdr) {
        const dirStartOff = gdHdr.pckFileOffset + (gdHdr.dirBufOffset - gdHdr.headerBufOffset);
        const dirRead = sliceReader(dirStartOff, Math.min(2 * 1024 * 1024, Math.max(0, totalSize - dirStartOff)));
        if (dirRead && dirRead.length >= 4) {
            godotPck = parseGodotPckEntriesFromDirBuffer(dirRead, gdHdr, totalSize, sliceReader, extractDir);
            bundleHints.push(`Godot Engine ${gdHdr.godotVersion} PCK resource pack @ 0x${gdHdr.pckFileOffset.toString(16)} (${gdHdr.fileCount} files)`);
        }
    }

    // 2.1.0: Native PyInstaller CArchive ("MEI\x0c\x0b\x0a\x0b\x0e") + PYZ unpacker & .pyc header reconstructor!
    pyinstallerArchive = parsePyInstallerArchive(buf, { totalSize, tailBuf, sliceReader, extractDir });
    if (pyinstallerArchive) {
        bundleHints.push(`PyInstaller CArchive (Python ${pyinstallerArchive.pythonVersion}, ${pyinstallerArchive.tocEntries} TOC entries, scripts=[${pyinstallerArchive.entryScripts.join(', ')}])`);
    }

    // Unity / IL2CPP hints
    if (buf.readUInt32LE(0) === 0xfab11baf || buf.readUInt32BE(0) === 0xaf1bb1fa) {
        bundleHints.push('Unity IL2CPP global-metadata.dat (0xaf1bb1fa)');
    }
    else if (buf.subarray(0, 7).toString('ascii') === 'UnityFS') {
        bundleHints.push('UnityFS AssetBundle container');
    }
    else if (buf.indexOf('UnityEngine', 0, 'ascii') >= 0 || buf.indexOf('globalgamemanagers', 0, 'ascii') >= 0) {
        bundleHints.push('Unity Engine executable/library');
    }

    return { bundleHints, godotPck, pyinstallerArchive };
}

const LNK_CLSID_HEX = '0114020000000000c000000000000046';

function filetimeToIsoUtc(ft) {
    const EPOCH_DIFF = 116444736000000000n;
    if (typeof ft !== 'bigint' || ft <= EPOCH_DIFF || ft > 260000000000000000n)
        return '';
    const ms = Number((ft - EPOCH_DIFF) / 10000n);
    if (!Number.isFinite(ms) || ms <= 0)
        return '';
    try { return new Date(ms).toISOString(); } catch { return ''; }
}

export function isLikelyEvtx(buf) {
    return Buffer.isBuffer(buf) && buf.length >= 4096 && buf.subarray(0, 8).toString('ascii') === 'ElfFile\0';
}

export function parseEvtxBuffer(buf) {
    if (!isLikelyEvtx(buf))
        throw new Error('Invalid Windows Event Log (.evtx) header');
    const declaredChunks = buf.readUInt16LE(42);
    const headerFlags = buf.readUInt32LE(120);
    const EVTX_NOTABLE_IDS = {
        1: 'Sysmon ProcessCreate',
        3: 'Sysmon NetworkConnect',
        11: 'Sysmon FileCreate',
        22: 'Sysmon DNSEvent',
        104: 'System Log Cleared',
        1102: 'Security Audit Log Cleared',
        4103: 'PowerShell Module Logging',
        4104: 'PowerShell ScriptBlock Logging',
        4624: 'Logon Success',
        4625: 'Logon Failed',
        4648: 'Explicit Credentials Logon',
        4672: 'Special Privileges Assigned',
        4688: 'Process Creation',
        4697: 'Service Installed (Security)',
        4698: 'Scheduled Task Created',
        4720: 'User Account Created',
        4732: 'Member Added to Security Group',
        7045: 'New Service Installed (System)',
    };

    const flagRe = /(?:flag|ctf\d*|dasctf|hctf|actf|sctf|bjd|qwb|wmctf|rctf|0ctf)\{[^{}\r\n\0]{4,160}\}|\b(?!VOLUME\{)[A-Za-z0-9-]{2,16}\{[^{}\r\n\0]{4,160}\}/gi;
    const flagHits = new Set();
    const decodedCandidates = [];
    const eventCounts = new Map();
    const securityHighlights = [];
    const scriptBlocks = [];
    const singleCharValues = [];
    let recordCount = 0;
    let chunkScanned = 0;
    let firstUtc = '';
    let lastUtc = '';

    const scanTextForFlagsAndB64 = (txt, srcLabel) => {
        if (!txt) return;
        for (const fm of txt.matchAll(flagRe)) flagHits.add(fm[0]);
        for (const bm of txt.matchAll(/[A-Za-z0-9+/]{16,}={0,2}/g)) {
            if (bm[0].length % 4 !== 0) continue;
            try {
                const rawB = Buffer.from(bm[0], 'base64');
                for (const enc of ['utf16le', 'utf8']) {
                    const dec = rawB.toString(enc).replace(/\0+$/g, '');
                    for (const fm of dec.matchAll(flagRe)) {
                        flagHits.add(fm[0]);
                        decodedCandidates.push({ mode: `EVTX Base64(${enc}) @ ${srcLabel}`, preview: fm[0] });
                    }
                }
            }
            catch { }
        }
    };

    const parseBinXmlRecord = (chunkBuf, recOffInChunk, binXml) => {
        let eventId = null;
        const strings = [];

        // 1) Parse BinXml TemplateInstance (token 0x0c after optional 4B FragmentHeader 0x0f 0x01 0x01 0x00)
        let p = 0;
        if (binXml.length >= 14 && binXml[0] === 0x0f && binXml[1] === 0x01) p = 4;
        if (p + 10 <= binXml.length && (binXml[p] & 0x0f) === 0x0c) {
            const tplDefOff = binXml.readUInt32LE(p + 6);
            const curChunkRel = recOffInChunk + 24 + p + 10;
            let instPos = p + 10;
            if (tplDefOff === curChunkRel && instPos + 24 <= binXml.length) {
                const tplDataSize = binXml.readUInt32LE(instPos + 20);
                instPos += 24 + tplDataSize;
            }
            if (instPos + 4 <= binXml.length) {
                const numVals = binXml.readUInt32LE(instPos);
                const descStart = instPos + 4;
                let dataPos = descStart + numVals * 4;
                if (numVals > 0 && numVals <= 256 && dataPos <= binXml.length) {
                    for (let i = 0; i < numVals && dataPos <= binXml.length; i++) {
                        const vSize = binXml.readUInt16LE(descStart + i * 4);
                        const vType = binXml[descStart + i * 4 + 2] & 0x7f;
                        if (dataPos + vSize > binXml.length) break;
                        const slice = binXml.subarray(dataPos, dataPos + vSize);
                        dataPos += vSize;
                        if (vType === 0x01 && vSize >= 2) { // UnicodeString
                            const s = slice.toString('utf16le').replace(/\0+$/g, '').trim();
                            if (s) strings.push(s);
                        }
                        else if (vType === 0x02 && vSize >= 1) { // AnsiString
                            const s = slice.toString('utf8').replace(/\0+$/g, '').trim();
                            if (s) strings.push(s);
                        }
                        else if (vType === 0x06 && vSize === 2) { // UInt16 (EventID in <System>!)
                            const u16 = slice.readUInt16LE(0);
                            if (eventId === null && u16 > 0 && (EVTX_NOTABLE_IDS[u16] || (i >= 1 && i <= 5))) {
                                eventId = u16;
                            }
                        }
                        else if (vType === 0x08 && vSize === 4 && eventId === null && i >= 1 && i <= 4) {
                            const u32 = slice.readUInt32LE(0);
                            if (u32 > 0 && u32 <= 65535 && EVTX_NOTABLE_IDS[u32]) eventId = u32;
                        }
                    }
                }
            }
        }

        // 2) Also harvest inline ValueText (0x05 0x01 charLen u16LE) & UTF-16LE strings inside chunk/record
        const u16Full = binXml.toString('utf16le');
        for (const m of u16Full.matchAll(/[ -~\u4e00-\u9fff]{4,400}/g)) {
            const s = m[0].trim();
            if (s && !strings.includes(s) && strings.length < 48) strings.push(s);
        }
        return { eventId, strings };
    };

    const maxBytes = Math.min(buf.length, 32 * 1024 * 1024);
    for (let chunkOff = 0x1000; chunkOff + 0x200 <= maxBytes; chunkOff += 0x10000) {
        if (buf.subarray(chunkOff, chunkOff + 8).toString('ascii') !== 'ElfChnk\0')
            continue;
        chunkScanned++;
        const chunkEnd = Math.min(maxBytes, chunkOff + 0x10000);
        const chunkBuf = buf.subarray(chunkOff, chunkEnd);
        let recPos = 0x200;
        while (recPos + 28 <= chunkBuf.length && recordCount < 25_000) {
            if (chunkBuf.readUInt32LE(recPos) !== 0x00002a2a)
                break;
            const recSize = chunkBuf.readUInt32LE(recPos + 4);
            if (recSize < 28 || recPos + recSize > chunkBuf.length)
                break;
            recordCount++;
            const recId = Number(chunkBuf.readBigUInt64LE(recPos + 8));
            const tsUtc = filetimeToIsoUtc(chunkBuf.readBigUInt64LE(recPos + 16));
            if (tsUtc) {
                if (!firstUtc || tsUtc < firstUtc) firstUtc = tsUtc;
                if (!lastUtc || tsUtc > lastUtc) lastUtc = tsUtc;
            }
            const binXml = chunkBuf.subarray(recPos + 24, recPos + recSize - 4);
            const { eventId, strings } = parseBinXmlRecord(chunkBuf, recPos, binXml);
            const eidKey = eventId !== null ? String(eventId) : 'other';
            eventCounts.set(eidKey, (eventCounts.get(eidKey) ?? 0) + 1);

            for (const s of strings) {
                scanTextForFlagsAndB64(s, `Record#${recId}(EID=${eidKey})`);
                if (s.length === 1 && singleCharValues.length < 256) {
                    singleCharValues.push(s);
                }
            }
            if (eventId === 4104 && strings.length) {
                const longest = [...strings].sort((a, b) => b.length - a.length)[0];
                if (longest && scriptBlocks.length < 40) scriptBlocks.push(longest);
            }
            if ((eventId !== null && EVTX_NOTABLE_IDS[eventId]) && securityHighlights.length < 35) {
                const preview = strings.filter(s => !/^S-1-5-|^\{[0-9a-fA-F-]{36}\}$/.test(s)).slice(0, 4).join(' | ');
                securityHighlights.push({
                    recordId: recId,
                    timeUtc: tsUtc || '-',
                    eventId,
                    label: EVTX_NOTABLE_IDS[eventId],
                    detail: preview.slice(0, 260),
                });
            }
            recPos += recSize;
        }
    }

    // Reassemble concatenated PowerShell 4104 blocks & single-char split streams (classic EVTX CTF trick!)
    if (scriptBlocks.length >= 2) {
        const joinedPs = scriptBlocks.join('');
        scanTextForFlagsAndB64(joinedPs, 'Concatenated-EID4104');
        const quotedParts = [...joinedPs.matchAll(/["']([^"'\r\n]{1,160})["']/g)].map(m => m[1]).join('');
        if (quotedParts.length >= 8) {
            scanTextForFlagsAndB64(quotedParts, 'Concatenated-EID4104-Literals');
        }
    }
    if (singleCharValues.length >= 6) {
        const joinedChars = singleCharValues.join('');
        scanTextForFlagsAndB64(joinedChars, 'Concatenated-1Char-Events');
    }

    const topEventIds = [...eventCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 16)
        .map(([id, cnt]) => ({ eventId: id, label: EVTX_NOTABLE_IDS[Number(id)] || '', count: cnt }));

    return {
        format: 'Windows Event Log (.evtx)',
        arch: `${chunkScanned}/${declaredChunks || chunkScanned} chunk(s), ${recordCount} event record(s)`,
        chunkCount: chunkScanned,
        declaredChunks,
        recordCount,
        dirtyLog: (headerFlags & 0x01) !== 0,
        timelineRangeUtc: firstUtc ? { startUtc: firstUtc, endUtc: lastUtc } : null,
        topEventIds,
        ...(securityHighlights.length ? { securityHighlights } : {}),
        ...(decodedCandidates.length ? { decodedCandidates: decodedCandidates.slice(0, 12) } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function isLikelyRegf(buf) {
    return Buffer.isBuffer(buf) && buf.length >= 4096 && buf.subarray(0, 4).toString('ascii') === 'regf';
}

export function parseRegfBuffer(buf) {
    if (!isLikelyRegf(buf))
        throw new Error('Invalid Windows Registry Hive (regf) header');
    const seq1 = buf.readUInt32LE(4);
    const seq2 = buf.readUInt32LE(8);
    const dirty = seq1 !== seq2;
    const lastWrittenUtc = filetimeToIsoUtc(buf.readBigUInt64LE(12));
    const major = buf.readUInt32LE(20);
    const minor = buf.readUInt32LE(24);
    const rootCellRel = buf.readUInt32LE(36);
    const hiveDataSize = buf.readUInt32LE(40);
    const hiveEmbeddedName = buf.subarray(48, 112).toString('utf16le').split('\0')[0].trim();

    const HBIN_BASE = 0x1000;
    const TYPE_NAMES = {
        0: 'REG_NONE', 1: 'REG_SZ', 2: 'REG_EXPAND_SZ', 3: 'REG_BINARY',
        4: 'REG_DWORD', 5: 'REG_DWORD_BE', 6: 'REG_LINK', 7: 'REG_MULTI_SZ', 11: 'REG_QWORD',
    };
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;
    const xorFlagRe = /\b[A-Za-z0-9_]{0,16}(?:flag|ctf\d*|dasctf|bjd|qwb|hctf|actf|sctf)\{[A-Za-z0-9_!@.?+-]{4,160}\}/i;
    const allocMask = new Uint8Array(Math.min(buf.length, 16 * 1024 * 1024));
    allocMask.fill(1, 0, Math.min(allocMask.length, HBIN_BASE));

    const readCell = (relOff) => {
        if (!Number.isFinite(relOff) || relOff < 0 || relOff >= 0x7fffffff)
            return null;
        const abs = HBIN_BASE + relOff;
        if (abs + 6 > buf.length)
            return null;
        const rawSz = buf.readInt32LE(abs);
        const len = Math.abs(rawSz);
        if (len < 6 || abs + len > buf.length)
            return null;
        if (abs < allocMask.length)
            allocMask.fill(1, abs, Math.min(allocMask.length, abs + len));
        return buf.subarray(abs + 4, abs + len);
    };

    const readSubkeyOffsets = (listRel, depth = 0) => {
        if (depth > 4) return [];
        const cell = readCell(listRel);
        if (!cell || cell.length < 4) return [];
        const sig = cell.subarray(0, 2).toString('ascii');
        const cnt = Math.min(cell.readUInt16LE(2), 2048);
        const out = [];
        if (sig === 'lf' || sig === 'lh') {
            for (let i = 0; i < cnt && 4 + i * 8 + 4 <= cell.length; i++)
                out.push(cell.readUInt32LE(4 + i * 8));
        }
        else if (sig === 'li') {
            for (let i = 0; i < cnt && 4 + i * 4 + 4 <= cell.length; i++)
                out.push(cell.readUInt32LE(4 + i * 4));
        }
        else if (sig === 'ri') {
            for (let i = 0; i < cnt && 4 + i * 4 + 4 <= cell.length; i++)
                out.push(...readSubkeyOffsets(cell.readUInt32LE(4 + i * 4), depth + 1));
        }
        return out;
    };

    const flagHits = new Set();
    const deletedFlagHits = new Set();
    const decodedCandidates = [];
    const notableValues = [];
    const persistenceEntries = [];
    const samUsers = [];
    const classHints = [];
    let keyCount = 0;
    let valueCount = 0;
    const visited = new Set();

    const inspectTextForFlags = (txt, label) => {
        if (!txt) return;
        for (const fm of txt.matchAll(flagRe)) flagHits.add(fm[0]);
        const b64m = txt.match(/\b[A-Za-z0-9+/]{16,}={0,2}\b/);
        if (b64m && b64m[0].length % 4 === 0) {
            try {
                const rawB = Buffer.from(b64m[0], 'base64');
                for (const enc of ['utf8', 'utf16le']) {
                    const dec = rawB.toString(enc);
                    for (const fm of dec.matchAll(flagRe)) {
                        flagHits.add(fm[0]);
                        decodedCandidates.push({ mode: `Registry Base64(${enc}) @ ${label}`, preview: fm[0] });
                    }
                }
            }
            catch { }
        }
    };

    const decodeVk = (vkRel, keyPath) => {
        const vk = readCell(vkRel);
        if (!vk || vk.length < 20 || vk.subarray(0, 2).toString('ascii') !== 'vk')
            return;
        valueCount++;
        const nameLen = vk.readUInt16LE(2);
        const rawDataLen = vk.readUInt32LE(4);
        const isInline = (rawDataLen & 0x80000000) !== 0;
        const dataLen = rawDataLen & 0x7fffffff;
        const dataRef = vk.readUInt32LE(8);
        const valType = vk.readUInt32LE(12);
        const vkFlags = vk.readUInt16LE(16);
        const vName = nameLen === 0
            ? '(Default)'
            : ((vkFlags & 0x0001)
                ? vk.subarray(20, Math.min(vk.length, 20 + nameLen)).toString('latin1')
                : vk.subarray(20, Math.min(vk.length, 20 + nameLen)).toString('utf16le')).replace(/\0+$/g, '');
        inspectTextForFlags(vName, keyPath);

        let dataBytes = Buffer.alloc(0);
        if (dataLen > 0) {
            if (isInline) {
                dataBytes = vk.subarray(8, 8 + Math.min(4, dataLen));
            }
            else {
                const dc = readCell(dataRef);
                if (dc) {
                    if (dc.length >= 8 && dc.subarray(0, 2).toString('ascii') === 'db') {
                        const segCnt = Math.min(dc.readUInt16LE(2), 32);
                        const segList = readCell(dc.readUInt32LE(4));
                        if (segList) {
                            const parts = [];
                            for (let s = 0; s < segCnt && s * 4 + 4 <= segList.length; s++) {
                                const seg = readCell(segList.readUInt32LE(s * 4));
                                if (seg) parts.push(seg);
                            }
                            dataBytes = Buffer.concat(parts).subarray(0, dataLen);
                        }
                    }
                    else {
                        dataBytes = dc.subarray(0, Math.min(dc.length, dataLen));
                    }
                }
            }
        }

        let formatted = '';
        if ((valType === 1 || valType === 2) && dataBytes.length >= 2) {
            formatted = dataBytes.toString('utf16le').replace(/\0+$/g, '');
        }
        else if (valType === 7 && dataBytes.length >= 2) {
            formatted = dataBytes.toString('utf16le').split('\0').filter(Boolean).join(' | ');
        }
        else if (valType === 4 && dataBytes.length >= 4) {
            const dv = dataBytes.readUInt32LE(0);
            formatted = `0x${dv.toString(16).padStart(8, '0')} (${dv})`;
        }
        else if (valType === 5 && dataBytes.length >= 4) {
            const dv = dataBytes.readUInt32BE(0);
            formatted = `0x${dv.toString(16).padStart(8, '0')} (${dv})`;
        }
        else if (valType === 11 && dataBytes.length >= 8) {
            formatted = `0x${dataBytes.readBigUInt64LE(0).toString(16)}`;
        }
        else if (dataBytes.length > 0) {
            const asc = dataBytes.toString('latin1');
            if (/^[ -~]{4,}$/.test(asc)) {
                formatted = asc;
            }
            else {
                formatted = `hex:${dataBytes.subarray(0, 48).toString('hex')}${dataBytes.length > 48 ? '…' : ''}`;
            }
            inspectTextForFlags(asc, `${keyPath}\\${vName}`);
            inspectTextForFlags(dataBytes.toString('utf16le'), `${keyPath}\\${vName}`);
            if (dataBytes.length >= 5 && dataBytes.length <= 2048) {
                for (let xk = 1; xk <= 255; xk++) {
                    const xs = Buffer.from(dataBytes.map(b => b ^ xk)).toString('latin1');
                    const fh = xs.match(xorFlagRe);
                    if (fh) {
                        flagHits.add(fh[0]);
                        decodedCandidates.push({ mode: `Registry REG_BINARY XOR 0x${xk.toString(16).padStart(2, '0')} (${keyPath}\\${vName})`, preview: fh[0] });
                    }
                }
            }
        }

        inspectTextForFlags(formatted, `${keyPath}\\${vName}`);
        const fullLabel = `${keyPath}\\${vName}`;
        const tName = TYPE_NAMES[valType] || `TYPE_${valType}`;
        if (/\\(?:Run|RunOnce|RunServices|Winlogon|Image File Execution Options[^\\]*)(?:$|\\)/i.test(keyPath)) {
            if (persistenceEntries.length < 30)
                persistenceEntries.push(`${fullLabel} [${tName}] = ${formatted.slice(0, 220)}`);
        }
        if (/ComputerName|HostName|ProductName|CurrentBuild|RegisteredOwner|DefaultUserName|DefaultPassword|Environment|TypedPaths|MountedDevices|USBSTOR|flag|ctf|secret|hint|pass|token|key/i.test(fullLabel) || flagRe.test(formatted)) {
            flagRe.lastIndex = 0;
            if (notableValues.length < 50)
                notableValues.push({ path: fullLabel, type: tName, value: formatted.slice(0, 260) });
        }
        else if (notableValues.length < 20 && formatted) {
            notableValues.push({ path: fullLabel, type: tName, value: formatted.slice(0, 220) });
        }
    };

    const walkNk = (nkRel, parentPath, depth) => {
        if (depth > 20 || keyCount >= 6000 || visited.has(nkRel))
            return;
        visited.add(nkRel);
        const nk = readCell(nkRel);
        if (!nk || nk.length < 76 || nk.subarray(0, 2).toString('ascii') !== 'nk')
            return;
        keyCount++;
        const nkFlags = nk.readUInt16LE(2);
        const subkeyCount = nk.readUInt32LE(20);
        const subkeyListRel = nk.readUInt32LE(28);
        const valCnt = Math.min(nk.readUInt32LE(36), 512);
        const valListRel = nk.readUInt32LE(40);
        const classRel = nk.readUInt32LE(48);
        const nameLen = nk.readUInt16LE(72);
        const classLen = nk.readUInt16LE(74);
        const rawName = (nkFlags & 0x0020)
            ? nk.subarray(76, Math.min(nk.length, 76 + nameLen)).toString('latin1')
            : nk.subarray(76, Math.min(nk.length, 76 + nameLen)).toString('utf16le');
        const kName = rawName.replace(/\0+$/g, '');
        const curPath = depth === 0 ? (kName || 'ROOT') : `${parentPath}\\${kName}`;
        inspectTextForFlags(kName, curPath);

        if (classLen > 0 && classLen <= 256 && classRel !== 0xffffffff) {
            const clsCell = readCell(classRel);
            if (clsCell) {
                const clsStr = clsCell.subarray(0, Math.min(clsCell.length, classLen)).toString('utf16le').replace(/\0+$/g, '');
                if (clsStr && classHints.length < 24) {
                    classHints.push(`${curPath} [class="${clsStr}"]`);
                    inspectTextForFlags(clsStr, `${curPath}:class`);
                }
            }
        }

        if (/\\Domains\\Account\\Users\\Names\\[^\\]+$/i.test(curPath) && kName) {
            let ridHex = '';
            if (valCnt > 0 && valListRel !== 0xffffffff) {
                const vl = readCell(valListRel);
                const vk0 = vl && vl.length >= 4 ? readCell(vl.readUInt32LE(0)) : null;
                if (vk0 && vk0.length >= 16)
                    ridHex = ` (RID=0x${vk0.readUInt32LE(12).toString(16)})`;
            }
            samUsers.push(`${kName}${ridHex}`);
        }

        if (valCnt > 0 && valListRel !== 0xffffffff) {
            const vl = readCell(valListRel);
            if (vl) {
                for (let i = 0; i < valCnt && i * 4 + 4 <= vl.length; i++) {
                    decodeVk(vl.readUInt32LE(i * 4), curPath);
                }
            }
        }

        if (subkeyCount > 0 && subkeyListRel !== 0xffffffff) {
            for (const childRel of readSubkeyOffsets(subkeyListRel)) {
                walkNk(childRel, curPath, depth + 1);
            }
        }
    };

    walkNk(rootCellRel, '', 0);

    // Carve unallocated / deleted / unlinked cells across hbin blocks via active-tree mask!
    const deletedFragments = [];
    const maxScan = Math.min(allocMask.length, HBIN_BASE + Math.max(hiveDataSize, buf.length - HBIN_BASE));
    let binOff = HBIN_BASE;
    while (binOff + 32 <= maxScan) {
        if (buf.subarray(binOff, binOff + 4).toString('ascii') === 'hbin') {
            allocMask.fill(1, binOff, Math.min(maxScan, binOff + 32));
            const binSize = buf.readUInt32LE(binOff + 8) || 0x1000;
            const binEnd = Math.min(maxScan, binOff + Math.max(0x1000, binSize));
            const unalloc = Buffer.allocUnsafe(binEnd - binOff);
            for (let i = binOff; i < binEnd; i++) {
                unalloc[i - binOff] = allocMask[i] ? 0 : buf[i];
            }
            for (const s of [unalloc.toString('latin1'), unalloc.toString('utf16le')]) {
                for (const fm of s.matchAll(flagRe)) {
                    flagHits.add(fm[0]);
                    deletedFlagHits.add(fm[0]);
                }
                for (const m of s.matchAll(/[ -~]{6,180}/g)) {
                    const clean = m[0].trim();
                    if (clean && !/^(?:nk|vk|lf|lh|li|ri|sk|hbin)$/i.test(clean) && deletedFragments.length < 30 && !deletedFragments.includes(clean)) {
                        deletedFragments.push(clean);
                    }
                }
            }
            binOff = binEnd;
        }
        else {
            binOff += 0x1000;
        }
    }

    return {
        format: `Windows Registry Hive (regf v${major}.${minor})`,
        arch: `${keyCount} key(s), ${valueCount} value(s)${dirty ? ', dirty-seq' : ''}`,
        hiveName: hiveEmbeddedName || '(unnamed hive)',
        lastWrittenUtc: lastWrittenUtc || 'unknown',
        dirtySequence: dirty,
        keyCount,
        valueCount,
        ...(samUsers.length ? { samUsers } : {}),
        ...(persistenceEntries.length ? { persistenceEntries } : {}),
        ...(classHints.length ? { classHints } : {}),
        ...(notableValues.length ? { notableValues: notableValues.slice(0, 35) } : {}),
        ...(deletedFragments.length ? { deletedRegistryRecords: deletedFragments } : {}),
        ...(deletedFlagHits.size ? { deletedFlagHits: [...deletedFlagHits] } : {}),
        ...(decodedCandidates.length ? { decodedCandidates: decodedCandidates.slice(0, 12) } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function isLikelyLnk(buf) {
    return Buffer.isBuffer(buf)
        && buf.length >= 76
        && buf.readUInt32LE(0) === 0x4c
        && buf.subarray(4, 20).toString('hex') === LNK_CLSID_HEX;
}

export function parseLnkBuffer(buf) {
    if (!isLikelyLnk(buf))
        throw new Error('Invalid Windows Shell Link (.lnk) header');
    const linkFlags = buf.readUInt32LE(20);
    const creationUtc = filetimeToIsoUtc(buf.readBigUInt64LE(28));
    const accessUtc = filetimeToIsoUtc(buf.readBigUInt64LE(36));
    const writeUtc = filetimeToIsoUtc(buf.readBigUInt64LE(44));
    const targetFileSize = buf.readUInt32LE(52);
    const showCmdRaw = buf.readUInt32LE(60);
    const showCommand = ({
        1: 'SW_SHOWNORMAL',
        3: 'SW_SHOWMAXIMIZED',
        7: 'SW_SHOWMINNOACTIVE (Minimized/Stealth)',
    })[showCmdRaw] || `0x${showCmdRaw.toString(16)}`;
    const isUnicode = (linkFlags & 0x80) !== 0;

    let pos = 76;
    if ((linkFlags & 0x01) && pos + 2 <= buf.length) { // HasLinkTargetIDList
        const idListSz = buf.readUInt16LE(pos);
        pos += 2 + idListSz;
    }

    let localBasePath = '';
    let networkSharePath = '';
    let volumeSerial = '';
    if ((linkFlags & 0x02) && pos + 28 <= buf.length) { // HasLinkInfo
        const liSize = buf.readUInt32LE(pos);
        const liHdrSize = buf.readUInt32LE(pos + 4);
        const liFlags = buf.readUInt32LE(pos + 8);
        const volIdOff = buf.readUInt32LE(pos + 12);
        const localBaseOff = buf.readUInt32LE(pos + 16);
        const netRelOff = buf.readUInt32LE(pos + 20);
        const commonSuffixOff = buf.readUInt32LE(pos + 24);
        const liEnd = Math.min(buf.length, pos + liSize);

        const readAnsiZ = (off) => {
            if (off <= 0 || pos + off >= liEnd) return '';
            const end = buf.indexOf(0, pos + off);
            return buf.subarray(pos + off, end >= 0 && end <= liEnd ? end : liEnd).toString('latin1');
        };
        const readUtf16Z = (off) => {
            if (off <= 0 || pos + off + 2 > liEnd) return '';
            let p = pos + off;
            while (p + 2 <= liEnd && buf.readUInt16LE(p) !== 0) p += 2;
            return buf.subarray(pos + off, p).toString('utf16le');
        };

        if ((liFlags & 0x01) && volIdOff > 0 && pos + volIdOff + 16 <= liEnd) {
            const vs = buf.readUInt32LE(pos + volIdOff + 8);
            volumeSerial = `${((vs >>> 16) & 0xffff).toString(16).toUpperCase().padStart(4, '0')}-${(vs & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
            if (liHdrSize >= 0x24 && pos + 32 <= liEnd) {
                localBasePath = readUtf16Z(buf.readUInt32LE(pos + 28));
            }
            if (!localBasePath)
                localBasePath = readAnsiZ(localBaseOff);
            const suffix = (liHdrSize >= 0x24 && pos + 36 <= liEnd ? readUtf16Z(buf.readUInt32LE(pos + 32)) : '') || readAnsiZ(commonSuffixOff);
            if (suffix && localBasePath && !localBasePath.endsWith(suffix))
                localBasePath = `${localBasePath}${localBasePath.endsWith('\\') ? '' : '\\'}${suffix}`;
        }
        if ((liFlags & 0x02) && netRelOff > 0 && pos + netRelOff + 20 <= liEnd) {
            const netNameOff = buf.readUInt32LE(pos + netRelOff + 8);
            if (netNameOff > 0)
                networkSharePath = readAnsiZ(netRelOff + netNameOff);
        }
        pos = liEnd;
    }

    const readCountedStr = () => {
        if (pos + 2 > buf.length) return '';
        const count = buf.readUInt16LE(pos);
        pos += 2;
        const byteLen = isUnicode ? count * 2 : count;
        const slice = buf.subarray(pos, Math.min(buf.length, pos + byteLen));
        pos = Math.min(buf.length, pos + byteLen);
        return (isUnicode ? slice.toString('utf16le') : slice.toString('latin1')).replace(/\0+$/g, '');
    };

    const stringData = {};
    if (linkFlags & 0x04) stringData.description = readCountedStr();
    if (linkFlags & 0x08) stringData.relativePath = readCountedStr();
    if (linkFlags & 0x10) stringData.workingDir = readCountedStr();
    if (linkFlags & 0x20) stringData.commandLineArgs = readCountedStr();
    if (linkFlags & 0x40) stringData.iconLocation = readCountedStr();

    let machineId = '';
    let trackerMac = '';
    let envTarget = '';
    while (pos + 4 <= buf.length) {
        const blkSz = buf.readUInt32LE(pos);
        if (blkSz < 4) { pos += 4; break; }
        if (pos + blkSz > buf.length || blkSz < 8) break;
        const sig = buf.readUInt32LE(pos + 4);
        if (sig === 0xa0000003 && blkSz >= 0x60) { // TrackerDataBlock
            machineId = buf.subarray(pos + 16, pos + 32).toString('latin1').split('\0')[0].trim();
            // UUID v1 node ID (last 6 bytes of Droid / DroidBirth Object ID at +48..64 / +80..96)
            const macSlice = buf.subarray(pos + 90, pos + 96);
            if (macSlice.some(b => b !== 0)) {
                trackerMac = [...macSlice].map(b => b.toString(16).padStart(2, '0')).join(':');
            }
        }
        else if (sig === 0xa0000001 && blkSz >= 0x314) { // EnvironmentVariableDataBlock
            envTarget = buf.subarray(pos + 268, pos + 788).toString('utf16le').split('\0')[0].trim()
                || buf.subarray(pos + 8, pos + 268).toString('latin1').split('\0')[0].trim();
        }
        pos += blkSz;
    }
    const overlayBytes = Math.max(0, buf.length - pos);

    const flagRe = /(?:flag|ctf\d*|dasctf|hctf|actf|sctf|bjd|qwb|wmctf|rctf|0ctf)\{[^{}\r\n\0]{4,160}\}|\b(?!VOLUME\{)[A-Za-z0-9-]{2,16}\{[^{}\r\n\0]{4,160}\}/gi;
    const flagHits = new Set();
    const decodedCandidates = [];
    const allFields = [localBasePath, networkSharePath, envTarget, machineId, ...Object.values(stringData)].filter(Boolean);
    for (const s of allFields) {
        for (const fm of s.matchAll(flagRe)) flagHits.add(fm[0]);
        // Auto-decode PowerShell -enc / Base64 blobs inside .lnk arguments!
        for (const bm of s.matchAll(/[A-Za-z0-9+/]{16,}={0,2}/g)) {
            if (bm[0].length % 4 !== 0) continue;
            try {
                const rawB = Buffer.from(bm[0], 'base64');
                for (const enc of ['utf16le', 'utf8']) {
                    const dec = rawB.toString(enc).replace(/\0+$/g, '');
                    if (/^[ -~\r\n\t]{6,}$/.test(dec)) {
                        decodedCandidates.push({ mode: `LNK Base64(${enc})`, preview: dec.slice(0, 220) });
                    }
                    for (const fm of dec.matchAll(flagRe)) flagHits.add(fm[0]);
                }
            }
            catch { }
        }
    }
    if (overlayBytes > 0) {
        const tailStr = buf.subarray(pos).toString('latin1');
        for (const fm of tailStr.matchAll(flagRe)) flagHits.add(fm[0]);
    }

    return {
        format: 'Windows Shell Link (.lnk)',
        arch: localBasePath || envTarget || stringData.relativePath || 'MS-SHLLINK',
        timestamps: { creationUtc, accessUtc, writeUtc },
        targetFileSize,
        showCommand,
        ...(localBasePath ? { localBasePath } : {}),
        ...(networkSharePath ? { networkSharePath } : {}),
        ...(envTarget ? { envTarget } : {}),
        ...(volumeSerial ? { volumeSerial } : {}),
        ...(Object.keys(stringData).length ? { stringData } : {}),
        ...(machineId || trackerMac ? { tracker: { machineId, ...(trackerMac ? { macAddress: trackerMac } : {}) } } : {}),
        ...(overlayBytes ? { overlayBytes } : {}),
        ...(decodedCandidates.length ? { decodedCandidates: decodedCandidates.slice(0, 8) } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function isLikelyPrefetch(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 0x6c) return false;
    if ([17, 23, 26, 30].includes(buf.readUInt32LE(0)) && buf.subarray(4, 8).toString('ascii') === 'SCCA') {
        return true;
    }
    if (buf.length >= 268 && buf[0] === 0x4d && buf[1] === 0x41 && buf[2] === 0x4d && (buf[3] === 0x04 || buf[3] === 0x84)) {
        const uncompSz = buf.readUInt32LE(4);
        return uncompSz >= 0x84 && uncompSz <= 16 * 1024 * 1024;
    }
    return false;
}

export function decompressXpressHuffman(compBuf, uncompSize) {
    const out = Buffer.allocUnsafe(uncompSize);
    let outPos = 0;
    let inPos = 0;
    const lens = new Uint8Array(512);
    const table = new Int32Array(32768);

    while (outPos < uncompSize) {
        if (inPos + 256 > compBuf.length) throw new Error('Truncated XPRESS Huffman symbol table');
        for (let i = 0; i < 256; i++) {
            const b = compBuf[inPos + i];
            lens[i * 2] = b & 0x0f;
            lens[i * 2 + 1] = b >>> 4;
        }
        inPos += 256;

        table.fill(-1);
        let code = 0;
        let singleSym = -1;
        let nonZeroCount = 0;
        for (let bl = 1; bl <= 15; bl++) {
            for (let sym = 0; sym < 512; sym++) {
                if (lens[sym] !== bl) continue;
                nonZeroCount++;
                singleSym = sym;
                const fillCount = 1 << (15 - bl);
                const start = code << (15 - bl);
                if (start + fillCount > 32768) throw new Error('Invalid XPRESS Huffman tree');
                const entry = (sym << 5) | bl;
                table.fill(entry, start, start + fillCount);
                code++;
            }
            code <<= 1;
        }
        if (nonZeroCount === 0) throw new Error('Empty XPRESS Huffman tree');
        if (nonZeroCount === 1 && table[32767] === -1) {
            table.fill((singleSym << 5) | lens[singleSym]);
        }

        const readU16 = () => {
            if (inPos + 2 <= compBuf.length) {
                const v = compBuf.readUInt16LE(inPos);
                inPos += 2;
                return v;
            }
            if (inPos < compBuf.length) return compBuf[inPos++];
            return 0;
        };

        let bitBuf = ((readU16() << 16) | readU16()) >>> 0;
        let bitCount = 16;

        const consume = n => {
            bitBuf = (bitBuf << n) >>> 0;
            bitCount -= n;
            if (bitCount < 0) {
                const w = readU16();
                bitBuf = (bitBuf | (w << (-bitCount))) >>> 0;
                bitCount += 16;
            }
        };

        const blockEnd = Math.min(uncompSize, outPos + 65536);
        while (outPos < blockEnd) {
            const entry = table[(bitBuf >>> 17) & 0x7fff];
            if (entry < 0) throw new Error('Unmapped XPRESS Huffman symbol');
            const sym = entry >>> 5;
            consume(entry & 31);

            if (sym < 256) {
                out[outPos++] = sym;
            }
            else {
                if (sym === 256 && inPos >= compBuf.length && outPos >= uncompSize) break;
                const spec = sym - 256;
                const offsetBits = (spec >>> 4) & 0x0f;
                let matchLen = spec & 0x0f;
                if (matchLen === 15) {
                    const b1 = inPos < compBuf.length ? compBuf[inPos++] : 0xff;
                    if (b1 !== 0xff) {
                        matchLen = 15 + b1;
                    }
                    else {
                        const w2 = inPos + 2 <= compBuf.length ? compBuf.readUInt16LE(inPos) : 0;
                        inPos += 2;
                        if (w2 !== 0) {
                            matchLen = w2;
                        }
                        else {
                            matchLen = inPos + 4 <= compBuf.length ? compBuf.readUInt32LE(inPos) : 0;
                            inPos += 4;
                        }
                    }
                }
                matchLen += 3;

                let lowOff = 0;
                if (offsetBits > 0) {
                    lowOff = (bitBuf >>> (32 - offsetBits)) & ((1 << offsetBits) - 1);
                    consume(offsetBits);
                }
                const offset = (1 << offsetBits) + lowOff;
                if (offset <= 0 || offset > outPos) throw new Error(`Invalid XPRESS LZ77 offset ${offset} at ${outPos}`);
                const copyEnd = Math.min(uncompSize, outPos + matchLen);
                while (outPos < copyEnd) {
                    out[outPos] = out[outPos - offset];
                    outPos++;
                }
            }
        }
        if (outPos >= uncompSize) break;
        const peekEntry = table[(bitBuf >>> 17) & 0x7fff];
        if ((peekEntry >>> 5) === 256) consume(peekEntry & 31);
    }
    return out;
}

function pfFiletimeToUtc(buf, off) {
    if (off + 8 > buf.length) return '';
    const ft = buf.readBigUInt64LE(off);
    if (ft <= 116444736000000000n || ft >= 210000000000000000n) return '';
    const ms = Number((ft - 116444736000000000n) / 10000n);
    return new Date(ms).toISOString();
}

export function parsePrefetchBuffer(rawBuf) {
    let buf = rawBuf;
    let mamCompressed = false;
    if (rawBuf[0] === 0x4d && rawBuf[1] === 0x41 && rawBuf[2] === 0x4d && (rawBuf[3] === 0x04 || rawBuf[3] === 0x84)) {
        const uncompSz = rawBuf.readUInt32LE(4);
        const hdrOff = (rawBuf[3] & 0x80) ? 12 : 8;
        buf = decompressXpressHuffman(rawBuf.subarray(hdrOff), uncompSz);
        mamCompressed = true;
    }
    if (buf.length < 0x6c || buf.subarray(4, 8).toString('ascii') !== 'SCCA') {
        throw new Error('Decompressed Prefetch stream does not contain a valid SCCA signature');
    }

    const sccaVersion = buf.readUInt32LE(0);
    const verLabel = {
        17: 'Windows XP/2003 (v17)',
        23: 'Windows Vista/7 (v23)',
        26: 'Windows 8/8.1 (v26)',
        30: 'Windows 10/11 (v30)',
    }[sccaVersion] || `SCCA v${sccaVersion}`;

    const executableName = buf.subarray(16, 76).toString('utf16le').split('\0')[0].trim();
    const prefetchHash = '0x' + buf.readUInt32LE(76).toString(16).toUpperCase().padStart(8, '0');
    const metricsOffset = buf.readUInt32LE(0x54);
    const metricsCount = buf.readUInt32LE(0x58);
    const filenameStringsOffset = buf.readUInt32LE(0x64);
    const filenameStringsSize = buf.readUInt32LE(0x68);
    const volumesInfoOffset = buf.readUInt32LE(0x6c);
    const volumesCount = buf.readUInt32LE(0x70);

    const lastRunTimesUtc = [];
    let runCount = 0;
    if (sccaVersion === 17) {
        const t = pfFiletimeToUtc(buf, 0x78);
        if (t) lastRunTimesUtc.push(t);
        if (0x94 <= buf.length) runCount = buf.readUInt32LE(0x90);
    }
    else if (sccaVersion === 23) {
        const t = pfFiletimeToUtc(buf, 0x80);
        if (t) lastRunTimesUtc.push(t);
        if (0x9c <= buf.length) runCount = buf.readUInt32LE(0x98);
    }
    else {
        for (let i = 0; i < 8; i++) {
            const t = pfFiletimeToUtc(buf, 0x80 + i * 8);
            if (t) lastRunTimesUtc.push(t);
        }
        const rcOff = (sccaVersion === 30 && metricsOffset === 0x128) ? 0xc8 : 0xd0;
        if (rcOff + 4 <= buf.length) runCount = buf.readUInt32LE(rcOff);
    }

    const referencedFiles = [];
    if (filenameStringsOffset > 0 && filenameStringsSize > 0 && filenameStringsOffset < buf.length) {
        const end = Math.min(buf.length, filenameStringsOffset + filenameStringsSize);
        const rawUtf16 = buf.subarray(filenameStringsOffset, end).toString('utf16le');
        for (const entry of rawUtf16.split('\0')) {
            const clean = entry.trim();
            if (clean) referencedFiles.push(clean);
        }
    }

    let volumeDevicePath = '';
    let volumeCreatedUtc = '';
    let volumeSerial = '';
    if (volumesInfoOffset > 0 && volumesCount > 0 && volumesInfoOffset + 24 <= buf.length) {
        const devOff = buf.readUInt32LE(volumesInfoOffset);
        const devChars = buf.readUInt32LE(volumesInfoOffset + 4);
        volumeCreatedUtc = pfFiletimeToUtc(buf, volumesInfoOffset + 8);
        volumeSerial = buf.readUInt32LE(volumesInfoOffset + 16).toString(16).toUpperCase().padStart(8, '0');
        const absDev = volumesInfoOffset + devOff;
        if (devChars > 0 && devChars <= 260 && absDev + devChars * 2 <= buf.length) {
            volumeDevicePath = buf.subarray(absDev, absDev + devChars * 2).toString('utf16le').replace(/\0+$/, '');
        }
    }

    const flagRe = /(?:flag|ctf\d*|dasctf|hctf|actf|sctf|bjd|qwb|wmctf|rctf|0ctf)\{[^{}\r\n\0]{4,160}\}|\b(?!VOLUME\{)[A-Za-z0-9-]{2,16}\{[^{}\r\n\0]{4,160}\}/gi;
    const flagHits = new Set();
    for (const fm of executableName.matchAll(flagRe)) flagHits.add(fm[0]);
    const notablePaths = [];
    for (const rf of referencedFiles) {
        for (const fm of rf.matchAll(flagRe)) flagHits.add(fm[0]);
        if (/(?:\\USERS\\|\\TEMP\\|\\TMP\\|\\DESKTOP\\|\\DOWNLOADS\\|\\PUBLIC\\|\\PROGRAMDATA\\|\.(?:PS1|BAT|CMD|VBS|JS|HTA|PY|ZIP|RAR|7Z|TXT|KEY|FLAG)\b|FLAG)/i.test(rf)) {
            if (notablePaths.length < 32) notablePaths.push(rf);
        }
    }

    return {
        format: 'Windows Prefetch (.pf)',
        arch: `${executableName || 'UNKNOWN.EXE'} (${prefetchHash}) · ${verLabel}${mamCompressed ? ' [MAM LZXPRESS-Huffman]' : ''}`,
        sccaVersion,
        versionLabel: verLabel,
        mamCompressed,
        uncompressedSize: buf.length,
        executableName,
        prefetchHash,
        runCount,
        lastRunTimesUtc,
        metricsCount,
        referencedFileCount: referencedFiles.length,
        referencedFiles: referencedFiles.slice(0, 80),
        ...(notablePaths.length ? { notablePaths } : {}),
        ...(volumeSerial ? { volume: { devicePath: volumeDevicePath, serial: volumeSerial, createdUtc: volumeCreatedUtc } } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function isLikelyJavaClass(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 24) return false;
    if (buf.readUInt32BE(0) !== 0xcafebabe) return false;
    const major = buf.readUInt16BE(6);
    const fatCount = buf.readUInt32BE(4);
    // Mach-O Universal (Fat) has nfat_arch in 1..20 (minor=0, major<=20); JVM .class has major version >= 45 (JDK 1.1..JDK 26+)
    return major >= 45 && major <= 85 && fatCount > 32;
}

export function parseJavaClassBuffer(buf) {
    const minor = buf.readUInt16BE(4);
    const major = buf.readUInt16BE(6);
    const jdkVer = major >= 45 ? (major <= 48 ? `1.${major - 44}` : `${major - 44}`) : `major=${major}`;
    const cpCount = buf.readUInt16BE(8);
    let pos = 10;
    const cp = new Array(cpCount).fill(null);
    const intConstants = [];

    for (let i = 1; i < cpCount && pos < buf.length; i++) {
        const tag = buf[pos++];
        if (tag === 1) { // CONSTANT_Utf8
            if (pos + 2 > buf.length) break;
            const len = buf.readUInt16BE(pos);
            pos += 2;
            if (pos + len > buf.length) break;
            cp[i] = { tag, text: buf.subarray(pos, pos + len).toString('utf8') };
            pos += len;
        }
        else if (tag === 3) { // Integer
            if (pos + 4 > buf.length) break;
            const val = buf.readInt32BE(pos);
            cp[i] = { tag, val };
            if (val >= 0 && val <= 255) intConstants.push(val);
            pos += 4;
        }
        else if (tag === 4) { pos += 4; } // Float
        else if (tag === 5 || tag === 6) { pos += 8; i++; } // Long / Double consume 2 slots
        else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) {
            if (pos + 2 > buf.length) break;
            cp[i] = { tag, idx: buf.readUInt16BE(pos) };
            pos += 2;
        }
        else if (tag === 9 || tag === 10 || tag === 11 || tag === 12 || tag === 17 || tag === 18) {
            if (pos + 4 > buf.length) break;
            cp[i] = { tag, idx1: buf.readUInt16BE(pos), idx2: buf.readUInt16BE(pos + 2) };
            pos += 4;
        }
        else if (tag === 15) { pos += 3; } // MethodHandle
        else break;
    }

    const utf8Of = idx => (idx > 0 && idx < cp.length && cp[idx]?.tag === 1 ? cp[idx].text : '');
    const classOf = idx => (idx > 0 && idx < cp.length && cp[idx]?.tag === 7 ? utf8Of(cp[idx].idx).replace(/\//g, '.') : '');

    let className = '';
    let superClass = '';
    const methods = [];
    const fields = [];
    const pushedByteArrays = [];

    if (pos + 6 <= buf.length) {
        className = classOf(buf.readUInt16BE(pos + 2));
        superClass = classOf(buf.readUInt16BE(pos + 4));
        pos += 6;
        if (pos + 2 <= buf.length) {
            const ifaceCount = buf.readUInt16BE(pos);
            pos += 2 + ifaceCount * 2;
        }
        const readMembers = (targetArr, scanCode = false) => {
            if (pos + 2 > buf.length) return;
            const count = buf.readUInt16BE(pos);
            pos += 2;
            for (let m = 0; m < count && pos + 8 <= buf.length; m++) {
                const nameIdx = buf.readUInt16BE(pos + 2);
                const descIdx = buf.readUInt16BE(pos + 4);
                const attrCount = buf.readUInt16BE(pos + 6);
                pos += 8;
                const mName = utf8Of(nameIdx);
                const mDesc = utf8Of(descIdx);
                if (mName && !mName.startsWith('<clinit>') && targetArr.length < 40) {
                    targetArr.push(`${mName}${mDesc}`);
                }
                for (let a = 0; a < attrCount && pos + 6 <= buf.length; a++) {
                    const aName = utf8Of(buf.readUInt16BE(pos));
                    const aLen = buf.readUInt32BE(pos + 2);
                    pos += 6;
                    if (pos + aLen > buf.length) { pos = buf.length; break; }
                    if (scanCode && aName === 'Code' && aLen >= 12) {
                        const codeLen = buf.readUInt32BE(pos + 4);
                        const codeStart = pos + 8;
                        if (codeLen > 0 && codeLen <= 65536 && codeStart + codeLen <= pos + aLen) {
                            const code = buf.subarray(codeStart, codeStart + codeLen);
                            // Scan JVM array-init idioms (BIPUSH 0x10 / SIPUSH 0x11 / ICONST_0..5 0x03..0x08 followed by BASTORE 0x54 / CASTORE 0x55 / IASTORE 0x4f)
                            const vals = [];
                            for (let ci = 0; ci < code.length; ci++) {
                                const op = code[ci];
                                if (op >= 0x03 && op <= 0x08) vals.push(op - 0x03);
                                else if (op === 0x10 && ci + 1 < code.length) { vals.push(code[ci + 1]); ci += 1; }
                                else if (op === 0x11 && ci + 2 < code.length) {
                                    const sv = code.readInt16BE(ci + 1);
                                    if (sv >= 0 && sv <= 255) vals.push(sv);
                                    ci += 2;
                                }
                            }
                            if (vals.length >= 8 && pushedByteArrays.length < 6) {
                                // Every array store typically pushes [index, value], so check both full sequence and odd-indexed elements!
                                pushedByteArrays.push(vals);
                                if (vals.length >= 16) {
                                    pushedByteArrays.push(vals.filter((_, idx) => idx % 2 === 1));
                                }
                            }
                        }
                    }
                    pos += aLen;
                }
            }
        };
        readMembers(fields, false);
        readMembers(methods, true);
    }

    const stringLiterals = [];
    for (let i = 1; i < cp.length; i++) {
        if (cp[i]?.tag === 8) {
            const s = utf8Of(cp[i].idx);
            if (s && !stringLiterals.includes(s) && stringLiterals.length < 60) {
                stringLiterals.push(s);
            }
        }
    }

    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;
    const xorFlagRe = /\b[A-Za-z0-9_]{0,16}(?:flag|ctf\d*|dasctf|bjd|qwb|hctf|actf|sctf)\{[A-Za-z0-9_!@.?+-]{4,160}\}/i;
    const flagHits = new Set();
    const decodedCandidates = [];

    for (const s of stringLiterals) {
        for (const fm of s.matchAll(flagRe)) flagHits.add(fm[0]);
        if (/^[A-Za-z0-9+/]{12,}={0,2}$/.test(s) && s.length % 4 === 0) {
            try {
                const dec = Buffer.from(s, 'base64').toString('utf8');
                for (const fm of dec.matchAll(flagRe)) {
                    flagHits.add(fm[0]);
                    decodedCandidates.push({ mode: 'Base64 literal', preview: fm[0] });
                }
            }
            catch { }
        }
    }

    for (const arr of pushedByteArrays) {
        const raw = Buffer.from(arr.map(x => x & 0xff));
        const direct = raw.toString('latin1');
        const dHit = direct.match(xorFlagRe);
        if (dHit) {
            flagHits.add(dHit[0]);
            decodedCandidates.push({ mode: 'JVM byte[] literal', preview: dHit[0] });
        }
        for (let k = 1; k <= 255; k++) {
            const xStr = Buffer.from(raw.map(b => b ^ k)).toString('latin1');
            const fh = xStr.match(xorFlagRe);
            if (fh) {
                flagHits.add(fh[0]);
                decodedCandidates.push({ mode: `JVM byte[] XOR 0x${k.toString(16).padStart(2, '0')}`, preview: fh[0] });
            }
        }
    }

    return {
        format: `Java Class Bytecode (JDK ${jdkVer}, v${major}.${minor})`,
        arch: 'JVM Bytecode',
        className: className || '(anonymous)',
        superClass: superClass || 'java.lang.Object',
        constantPoolCount: cpCount,
        methods,
        fields,
        stringLiterals,
        ...(decodedCandidates.length ? { decodedCandidates: decodedCandidates.slice(0, 12) } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function isLikelyBeamBuffer(buf) {
    return Buffer.isBuffer(buf) && buf.length >= 20
        && buf.subarray(0, 4).toString('ascii') === 'FOR1'
        && buf.subarray(8, 12).toString('ascii') === 'BEAM';
}

export function isLikelyLuaBytecode(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12 || buf[0] !== 0x1b || buf[1] !== 0x4c)
        return false;
    // \x1bLua (Lua 5.1..5.4) or \x1bLJ\x01 / \x1bLJ\x02 (LuaJIT 2.0 / 2.1)
    if (buf[2] === 0x75 && buf[3] === 0x61 && buf[4] >= 0x50 && buf[4] <= 0x55)
        return true;
    if (buf[2] === 0x4a && (buf[3] === 0x01 || buf[3] === 0x02))
        return true;
    return false;
}

export function parseBeamBuffer(buf) {
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;
    const xorFlagRe = /\b[A-Za-z0-9_]{0,16}(?:flag|ctf\d*|dasctf|bjd|qwb|hctf|actf|sctf)\{[A-Za-z0-9_!@.?+-]{4,160}\}/i;
    const atoms = [];
    const exportsList = [];
    const importsList = [];
    const stringLiterals = [];
    const seenStr = new Set();
    const byteArrays = [];
    const chunks = [];
    const flagHits = new Set();
    const decodedCandidates = [];

    const addStr = s => {
        const clean = String(s || '').trim();
        if (clean.length >= 3 && !seenStr.has(clean) && stringLiterals.length < 80) {
            seenStr.add(clean);
            stringLiterals.push(clean);
        }
        for (const m of String(s || '').matchAll(flagRe)) flagHits.add(m[0]);
    };

    const rawchunks = new Map();
    let pos = 12;
    while (pos + 8 <= buf.length && chunks.length < 64) {
        const tag = buf.subarray(pos, pos + 4).toString('ascii');
        const len = buf.readUInt32BE(pos + 4);
        if (len > buf.length - (pos + 8)) break;
        const payload = buf.subarray(pos + 8, pos + 8 + len);
        chunks.push(`${tag}(${len}B)`);
        rawchunks.set(tag, payload);
        pos += 8 + ((len + 3) & ~3);
    }

    // 1. Parse Atom / AtU8 table (supports both classic [u32BE count + u8 len] and OTP 26+ negative count compact-term lengths)
    const atomChunk = rawchunks.get('AtU8') || rawchunks.get('Atom');
    if (atomChunk && atomChunk.length >= 4) {
        const rawCount = atomChunk.readInt32BE(0);
        let o = 4;
        if (rawCount >= 0) {
            for (let i = 0; i < rawCount && o < atomChunk.length && i < 4096; i++) {
                const n = atomChunk[o++];
                if (o + n > atomChunk.length) break;
                const a = atomChunk.subarray(o, o + n).toString('utf8');
                atoms.push(a);
                addStr(a);
                o += n;
            }
        }
        else {
            const count = Math.min(-rawCount, 4096);
            for (let i = 0; i < count && o < atomChunk.length; i++) {
                const b = atomChunk[o++];
                let n = 0;
                if ((b & 0x08) === 0) n = b >>> 4;
                else if ((b & 0x10) === 0) {
                    if (o >= atomChunk.length) break;
                    n = ((b >>> 5) << 8) | atomChunk[o++];
                }
                else break;
                if (o + n > atomChunk.length) break;
                const a = atomChunk.subarray(o, o + n).toString('utf8');
                atoms.push(a);
                addStr(a);
                o += n;
            }
        }
    }

    // 2. Parse ExpT & ImpT using resolved atom names (1-based)
    const expChunk = rawchunks.get('ExpT');
    if (expChunk && expChunk.length >= 4) {
        const cnt = Math.min(expChunk.readUInt32BE(0), 256);
        for (let i = 0; i < cnt && 4 + (i + 1) * 12 <= expChunk.length; i++) {
            const aIdx = expChunk.readUInt32BE(4 + i * 12);
            const arity = expChunk.readUInt32BE(4 + i * 12 + 4);
            const name = atoms[aIdx - 1] || `atom_${aIdx}`;
            if (name !== 'module_info') exportsList.push(`${name}/${arity}`);
        }
    }
    const impChunk = rawchunks.get('ImpT');
    if (impChunk && impChunk.length >= 4) {
        const cnt = Math.min(impChunk.readUInt32BE(0), 256);
        for (let i = 0; i < cnt && 4 + (i + 1) * 12 <= impChunk.length; i++) {
            const mIdx = impChunk.readUInt32BE(4 + i * 12);
            const fIdx = impChunk.readUInt32BE(4 + i * 12 + 4);
            const arity = impChunk.readUInt32BE(4 + i * 12 + 8);
            importsList.push(`${atoms[mIdx - 1] || mIdx}:${atoms[fIdx - 1] || fIdx}/${arity}`);
        }
    }

    // 3. StrT string pool
    const strChunk = rawchunks.get('StrT');
    if (strChunk?.length) {
        for (const s of (strChunk.toString('utf8').match(/[ -~]{4,200}/g) || [])) addStr(s);
    }

    // 4. LitT (Zlib-compressed or raw Erlang External Term Format 0x83 literals)
    const scanEtfPayload = etfBuf => {
        for (const s of (etfBuf.toString('latin1').match(/[ -~]{4,200}/g) || [])) addStr(s);
        for (let i = 0; i < etfBuf.length - 4 && byteArrays.length < 32; i++) {
            // 0x6b STRING_EXT: [0x6b][u16BE len][bytes...] (Erlang encodes 0..255 int lists as STRING_EXT!)
            if (etfBuf[i] === 0x6b) {
                const len = etfBuf.readUInt16BE(i + 1);
                if (len >= 6 && len <= 256 && i + 3 + len <= etfBuf.length) {
                    byteArrays.push(etfBuf.subarray(i + 3, i + 3 + len));
                    i += 2 + len;
                }
            }
            // 0x6d BINARY_EXT: [0x6d][u32BE len][bytes...]
            else if (etfBuf[i] === 0x6d && i + 5 <= etfBuf.length) {
                const len = etfBuf.readUInt32BE(i + 1);
                if (len >= 6 && len <= 256 && i + 5 + len <= etfBuf.length) {
                    byteArrays.push(etfBuf.subarray(i + 5, i + 5 + len));
                    i += 4 + len;
                }
            }
            // 0x6c LIST_EXT of 0x61 SMALL_INTEGER_EXT / 0x62 INTEGER_EXT
            else if (etfBuf[i] === 0x6c && i + 5 <= etfBuf.length) {
                const cnt = etfBuf.readUInt32BE(i + 1);
                if (cnt >= 6 && cnt <= 256) {
                    const vals = [];
                    let p = i + 5;
                    let ok = true;
                    for (let k = 0; k < cnt; k++) {
                        if (p >= etfBuf.length) { ok = false; break; }
                        if (etfBuf[p] === 0x61 && p + 2 <= etfBuf.length) {
                            vals.push(etfBuf[p + 1]);
                            p += 2;
                        }
                        else if (etfBuf[p] === 0x62 && p + 5 <= etfBuf.length) {
                            vals.push(etfBuf.readInt32BE(p + 1) & 0xff);
                            p += 5;
                        }
                        else { ok = false; break; }
                    }
                    if (ok && vals.length === cnt) byteArrays.push(Buffer.from(vals));
                }
            }
        }
    };

    const litChunk = rawchunks.get('LitT');
    if (litChunk && litChunk.length > 4) {
        const uncompSz = litChunk.readUInt32BE(0);
        try {
            const litBody = uncompSz === 0
                ? litChunk.subarray(4)
                : zlib.inflateSync(litChunk.subarray(4), { maxOutputLength: 16 * 1024 * 1024 });
            scanEtfPayload(litBody);
        }
        catch { }
    }

    // 5. Dbgi / Abst optional debug AST (often contains zlib-compressed Elixir/Erlang source AST)
    for (const dbgName of ['Dbgi', 'Abst']) {
        const dbg = rawchunks.get(dbgName);
        if (!dbg || dbg.length < 8) continue;
        scanEtfPayload(dbg);
        for (let off = 0; off < Math.min(dbg.length - 4, 64); off++) {
            if (dbg[off] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(dbg[off + 1])) {
                try {
                    const inf = zlib.inflateSync(dbg.subarray(off), { maxOutputLength: 16 * 1024 * 1024 });
                    scanEtfPayload(inf);
                    break;
                }
                catch { }
            }
        }
    }

    for (const raw of byteArrays) {
        const direct = raw.toString('latin1');
        const dh = direct.match(xorFlagRe);
        if (dh) {
            flagHits.add(dh[0]);
            decodedCandidates.push({ mode: 'BEAM literal list', preview: dh[0] });
        }
        for (let k = 1; k <= 255; k++) {
            const xStr = Buffer.from(raw.map(b => b ^ k)).toString('latin1');
            const fh = xStr.match(xorFlagRe);
            if (fh) {
                flagHits.add(fh[0]);
                decodedCandidates.push({ mode: `BEAM int-list XOR 0x${k.toString(16).padStart(2, '0')}`, preview: fh[0] });
            }
        }
        for (let s = -16; s <= 16; s++) {
            if (s === 0) continue;
            const sStr = Buffer.from(raw.map(b => (b + s) & 0xff)).toString('latin1');
            const fh = sStr.match(xorFlagRe);
            if (fh) {
                flagHits.add(fh[0]);
                decodedCandidates.push({ mode: `BEAM int-list shift ${s > 0 ? `+${s}` : s}`, preview: fh[0] });
            }
        }
    }

    const moduleName = atoms[0] || '(unknown)';
    return {
        format: `Erlang BEAM Bytecode (module: ${moduleName})`,
        arch: 'BEAM VM (Erlang / Elixir)',
        beamInsights: {
            moduleName,
            chunks,
            atomCount: atoms.length,
            atoms: atoms.slice(0, 40),
            exports: exportsList.slice(0, 30),
            imports: importsList.slice(0, 30),
        },
        stringLiterals,
        ...(decodedCandidates.length ? { decodedCandidates: decodedCandidates.slice(0, 12) } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function parseLuaBytecodeBuffer(buf) {
    const flagRe = /[A-Za-z0-9_!@#$%^&*+-]{2,20}\{[!-~]{4,160}\}/g;
    const xorFlagRe = /\b[A-Za-z0-9_]{0,16}(?:flag|ctf\d*|dasctf|bjd|qwb|hctf|actf|sctf)\{[A-Za-z0-9_!@.?+-]{4,160}\}/i;
    const isJit = buf[2] === 0x4a;
    const versionLabel = isJit
        ? `LuaJIT 2.${buf[3] === 2 ? '1' : '0'} (v${buf[3]})`
        : `Lua ${(buf[4] >>> 4)}.${buf[4] & 0x0f}`;
    const endian = isJit ? 'Little-Endian' : (buf[6] === 0 ? 'Big-Endian' : 'Little-Endian');
    const stringLiterals = [];
    const seen = new Set();
    const flagHits = new Set();
    const decodedCandidates = [];

    for (const s of (buf.toString('utf8').match(/[ -~]{4,200}/g) || [])) {
        const clean = s.trim();
        if (clean.length >= 4 && !seen.has(clean) && stringLiterals.length < 80) {
            seen.add(clean);
            stringLiterals.push(clean);
        }
        for (const m of clean.matchAll(flagRe)) flagHits.add(m[0]);
    }

    // Scan for contiguous small-integer / byte constant sequences (e.g. Lua 5.3/5.4 TNUMINT 0x13 + 8-byte int64 or 4-byte int32 or raw byte tables)
    const intRuns = [];
    for (const tag of [0x13, 0x03]) {
        let i = 12;
        while (i + 9 <= buf.length && intRuns.length < 16) {
            if (buf[i] === tag) {
                const run = [];
                let p = i;
                while (p + 9 <= buf.length && buf[p] === tag && run.length < 128) {
                    const lo = buf.readUInt32LE(p + 1);
                    const hi = buf.readUInt32LE(p + 5);
                    if (hi === 0 && lo <= 255) {
                        run.push(lo);
                        p += 9;
                    }
                    else break;
                }
                if (run.length >= 6) {
                    intRuns.push(Buffer.from(run));
                    i = p;
                    continue;
                }
            }
            i++;
        }
    }
    for (const raw of intRuns) {
        const dh = raw.toString('latin1').match(xorFlagRe);
        if (dh) {
            flagHits.add(dh[0]);
            decodedCandidates.push({ mode: 'Lua int64 constant array', preview: dh[0] });
        }
        for (let k = 1; k <= 255; k++) {
            const xStr = Buffer.from(raw.map(b => b ^ k)).toString('latin1');
            const fh = xStr.match(xorFlagRe);
            if (fh) {
                flagHits.add(fh[0]);
                decodedCandidates.push({ mode: `Lua constant array XOR 0x${k.toString(16).padStart(2, '0')}`, preview: fh[0] });
            }
        }
    }

    return {
        format: `${versionLabel} Compiled Bytecode`,
        arch: `${isJit ? 'LuaJIT VM' : 'Lua VM'} (${endian})`,
        luaInsights: {
            engine: versionLabel,
            isLuaJit: isJit,
            endian,
            decompilerHint: isJit ? 'luajit-decompiler-v2 / ljd' : 'unluac.jar / luadec',
        },
        stringLiterals,
        ...(decodedCandidates.length ? { decodedCandidates: decodedCandidates.slice(0, 12) } : {}),
        ...(flagHits.size ? { flagHits: [...flagHits] } : {}),
    };
}

export function triageBinaryBuffer(buf, { totalSize = buf.length, sha256 = '', tailBuf = null, readSliceFn = null, extractDir = '' } = {}) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) {
        throw new Error('输入文件为空或不足 4 字节，无法解析二进制头');
    }
    const overallEntropy = shannonEntropy(buf, 0, Math.min(buf.length, 4 * 1024 * 1024));
    let details;
    let scanCrypto = false;
    if (buf.subarray(0, 4).toString('ascii') === 'GDPC') {
        details = { format: 'Godot Engine Resource Pack (.pck)', arch: 'GDPC Container' };
    } else if (isLikelyEvtx(buf)) {
        details = parseEvtxBuffer(buf);
    } else if (isLikelyPrefetch(buf)) {
        details = parsePrefetchBuffer(buf);
    } else if (isLikelyRegf(buf)) {
        details = parseRegfBuffer(buf);
    } else if (isLikelyLnk(buf)) {
        details = parseLnkBuffer(buf);
    } else if (buf.length >= 100 && buf.subarray(0, 16).toString('ascii') === 'SQLite format 3\0') {
        details = parseSqliteBuffer(buf, totalSize);
    } else if (buf.length >= 12 && buf[0] === 0x93 && buf.subarray(1, 6).toString('ascii') === 'NUMPY') {
        details = parseNumpyBuffer(buf);
    } else if (buf.subarray(0, 4).toString('ascii') === 'GGUF') {
        details = parseGgufBuffer(buf);
    } else if (isLikelySafeTensors(buf, totalSize)) {
        details = parseSafeTensorsBuffer(buf, { totalSize, sliceReader: readSliceFn });
    } else if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
        details = parseElfBuffer(buf);
        scanCrypto = true;
    } else if (buf[0] === 0x4d && buf[1] === 0x5a && buf.length >= 0x40) {
        try {
            details = parsePeBuffer(buf, totalSize);
            scanCrypto = true;
        } catch (e) {
            details = { format: 'MZ / DOS Executable (Non-PE or Corrupted PE)', note: e.message };
        }
    } else if (isLikelyJavaClass(buf)) {
        details = parseJavaClassBuffer(buf);
    } else if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(buf.readUInt32BE(0))) {
        details = parseMachOBuffer(buf);
        scanCrypto = true;
    } else if (buf.subarray(0, 4).toString('ascii') === 'dex\n') {
        details = parseDexBuffer(buf);
        scanCrypto = true;
    } else if (buf.readUInt32LE(0) === 0x04034b50) {
        details = parseZipApkBuffer(buf);
    } else if (buf[0] === 0x00 && buf[1] === 0x61 && buf[2] === 0x73 && buf[3] === 0x6d) {
        details = parseWasmBuffer(buf);
        scanCrypto = true;
    } else if (isLikelyPycHeader(buf)) {
        details = parsePycBuffer(buf);
    } else if (isLikelyPickleBuffer(buf)) {
        details = parsePickleBuffer(buf);
    } else if (isLikelyBeamBuffer(buf)) {
        details = parseBeamBuffer(buf);
    } else if (isLikelyLuaBytecode(buf)) {
        details = parseLuaBytecodeBuffer(buf);
        scanCrypto = true;
    } else {
        details = {
            format: 'Unknown / Raw Binary',
            magicHex: buf.subarray(0, Math.min(16, buf.length)).toString('hex'),
        };
        scanCrypto = buf.length <= 4 * 1024 * 1024;
    }
    const cryptoScan = scanCrypto ? scanBinaryCryptoAndTables(buf) : { cryptoSignatures: [], customBase64Tables: [] };
    const bundleScan = scanEmbeddedAppBundles(buf, { totalSize, tailBuf, readSliceFn, extractDir });
    return {
        sizeBytes: totalSize,
        sha256,
        overallEntropy,
        ...details,
        ...(bundleScan.bundleHints.length ? { bundleHints: bundleScan.bundleHints } : {}),
        ...(bundleScan.godotPck ? { godotPck: bundleScan.godotPck } : {}),
        ...(bundleScan.pyinstallerArchive ? { pyinstallerArchive: bundleScan.pyinstallerArchive } : {}),
        ...(cryptoScan.cryptoSignatures.length ? { cryptoSignatures: cryptoScan.cryptoSignatures } : {}),
        ...(cryptoScan.customBase64Tables.length ? { customBase64Tables: cryptoScan.customBase64Tables } : {}),
    };
}

export async function triageBinaryFile(filePath, { extractDir = '' } = {}) {
    const st = await fs.promises.stat(filePath);
    if (!st.isFile()) throw new Error(`目标不是普通文件：${filePath}`);
    const fd = fs.openSync(filePath, 'r');
    let headBuf;
    let tailBuf = null;
    try {
        const len = Math.min(st.size, MAX_READ_BYTES);
        headBuf = Buffer.allocUnsafe(len);
        const bytesRead = fs.readSync(fd, headBuf, 0, len, 0);
        headBuf = headBuf.subarray(0, bytesRead);

        if (st.size > headBuf.length) {
            // Check Godot embedded trailer `[u64 pck_size]["GDPC"]` at EOF-12 OR read last 512 KB for PyInstaller/appended packs
            let tailLen = Math.min(512 * 1024, st.size - headBuf.length);
            if (st.size >= 16) {
                const eof12 = Buffer.allocUnsafe(12);
                fs.readSync(fd, eof12, 0, 12, st.size - 12);
                if (eof12.subarray(8, 12).toString('ascii') === 'GDPC') {
                    const pckSz = Number(eof12.readBigUInt64LE(0));
                    if (pckSz > 96 && pckSz <= st.size) {
                        const pckStart = st.size - 12 - pckSz;
                        const probeStart = pckStart >= 0 ? pckStart : (st.size - pckSz);
                        if (probeStart >= headBuf.length && st.size - probeStart <= 8 * 1024 * 1024) {
                            tailLen = st.size - probeStart;
                        }
                        else if (probeStart >= headBuf.length) {
                            // Read 512 KB starting right at embedded GDPC header so >32MB Godot ELFs (like 43MB trolley.x86_64) parse 100%!
                            const hdrProbe = Buffer.allocUnsafe(Math.min(512 * 1024, st.size - probeStart));
                            const n = fs.readSync(fd, hdrProbe, 0, hdrProbe.length, probeStart);
                            tailBuf = hdrProbe.subarray(0, n);
                        }
                    }
                }
            }
            if (!tailBuf && tailLen > 0) {
                const tb = Buffer.allocUnsafe(tailLen);
                const n = fs.readSync(fd, tb, 0, tailLen, st.size - tailLen);
                tailBuf = tb.subarray(0, n);
            }
        }
        const sha256 = await computeFileSha256(filePath, headBuf, st.size);
        const readSliceFn = (off, sz) => {
            if (off < 0 || sz < 0 || off + sz > st.size || sz > 32 * 1024 * 1024) return null;
            if (off + sz <= headBuf.length) return headBuf.subarray(off, off + sz);
            const b = Buffer.allocUnsafe(sz);
            const n = fs.readSync(fd, b, 0, sz, off);
            return b.subarray(0, n);
        };
        return triageBinaryBuffer(headBuf, { totalSize: st.size, sha256, tailBuf, readSliceFn, extractDir });
    }
    finally {
        try { fs.closeSync(fd); } catch { }
    }
}

export function formatBinaryTriageMarkdown(report, displayPath = '') {
    const lines = [
        `## BinaryTriage 静态结构与安全防护分诊${displayPath ? `：\`${displayPath}\`` : ''}`,
        `- **格式**：${report.format}${report.kind ? ` · ${report.kind}` : ''}${report.arch ? ` · **架构**：${report.arch}` : ''}`,
        `- **大小**：${report.sizeBytes.toLocaleString()} bytes · **香农熵**：${report.overallEntropy}/8.00${report.sha256 ? ` · **SHA-256**：\`${report.sha256}\`` : ''}`,
    ];

    if (report.format?.startsWith('ELF')) {
        const m = report.mitigations;
        lines.push(
            `- **入口与链接器**：Entry \`${report.entryPoint}\` · Interp \`${report.interpreter}\` · 语言特征：${report.languages.join(', ')}`,
            '',
            '### 1. Checksec 防护矩阵（Native ELF Security）',
            `- **RELRO**：${m.relro}`,
            `- **Stack Canary**：${m.canary}`,
            `- **NX (Non-Executable Stack)**：${m.nx}`,
            `- **PIE**：${m.pie}`,
            `- **FORTIFY**：${m.fortify} · **符号表**：${m.stripped}`,
        );
        if (m.rwxSegments?.length) {
            lines.push(`- **⚠️ RWX 可写可执行段（Shellcode 着陆区）**：${m.rwxSegments.join(', ')}`);
        }
        if (m.hijackableRpath?.length) {
            lines.push(`- **⚠️ RPATH/RUNPATH 提权/劫持风险**：\`${m.hijackableRpath.join(', ')}\``);
        } else if (m.rpaths?.length) {
            lines.push(`- **动态库搜索路径**：\`${m.rpaths.join(', ')}\``);
        }
        if (report.neededLibs?.length) {
            lines.push(`- **依赖动态库 (DT_NEEDED)**：${report.neededLibs.map(x => `\`${x}\``).join(', ')}`);
        }
        if (report.dangerousImports?.length || report.sandboxIndicators?.length || report.userSymbols?.length || report.gotEntries?.length || report.notableStrings?.length || report.buildId) {
            lines.push('', '### 2. Pwn / 逆向关键符号与静态地址表（Symbol & GOT Map）');
            if (report.buildId) {
                lines.push(`- **GNU Build-ID**：\`${report.buildId}\``);
            }
            if (report.dangerousImports?.length) {
                lines.push(`- **危险/输入输出 Sink 符号**：${report.dangerousImports.map(x => `\`${x}\``).join(', ')}`);
            }
            if (report.sandboxIndicators?.length) {
                lines.push(`- **沙箱 / 进程控制符号**：${report.sandboxIndicators.map(x => `\`${x}\``).join(', ')}`);
            }
            if (report.userSymbols?.length) {
                lines.push(`- **用户函数 / 全局对象符号 (${report.userSymbols.length})**：${report.userSymbols.slice(0, 24).map(s => `\`${s.name}@${s.address}\`${s.size ? `(${s.size}B)` : ''}`).join(', ')}`);
            }
            if (report.gotEntries?.length) {
                lines.push(`- **GOT 重定位槽位 (${report.gotEntries.length})**：${report.gotEntries.slice(0, 24).map(g => `\`${g.name}@got=${g.got}\``).join(', ')}`);
            }
            if (report.notableStrings?.length) {
                lines.push(`- **关键目标字符串地址**：${report.notableStrings.map(s => `\`"${s.value}"\` @ \`${s.address || s.fileOffset}\``).join(', ')}`);
            }
        }
        if (report.libcInsights) {
            const lc = report.libcInsights;
            lines.push('', '### 3. GNU C Library (glibc) 版本指纹与符号页尾偏移表（Libc Profile）');
            if (lc.glibcVersion || lc.banner) {
                lines.push(`- **识别版本**：\`GLIBC ${lc.glibcVersion || 'unknown'}\`${lc.banner ? `（\`${lc.banner}\`）` : ''}`);
            }
            if (lc.allocatorProfile) {
                lines.push(`- **分配器代际特征**：${lc.allocatorProfile}`);
            }
            const symList = Object.entries(lc.symbols ?? {}).map(([k, v]) => `\`${k}=${v.offset}\`${v.pageTail ? `(tail ${v.pageTail})` : ''}`);
            if (symList.length) {
                lines.push(`- **关键导出符号偏移 (${symList.length})**：${symList.join(', ')}`);
            }
        }
        if (report.seccompBpf) {
            const sb = report.seccompBpf;
            lines.push('', `### 4. Linux Seccomp BPF 沙箱规则静态反汇编（Offset \`${sb.fileOffset}\`, ${sb.instructionCount} 条指令）`);
            lines.push(`- **默认兜底策略**：\`${sb.defaultAction}\``);
            if (sb.allowedSyscalls?.length) {
                lines.push(`- **放行系统调用 (ALLOW)**：${sb.allowedSyscalls.map(x => `\`${x}\``).join(', ')}`);
            }
            if (sb.blockedSyscalls?.length) {
                lines.push(`- **拦截/受限调用**：${sb.blockedSyscalls.slice(0, 16).map(x => `\`${x}\``).join(', ')}`);
            }
            if (sb.disassembly?.length) {
                lines.push('- **BPF 指令摘要**：');
                for (const d of sb.disassembly.slice(0, 20)) lines.push(`  - \`${d}\``);
            }
        }
        if (report.goMetadata) {
            lines.push('', '### Go 用户函数与源码路径线索（Go Reverse Metadata）');
            if (report.goMetadata.mainFunctions?.length) {
                lines.push(`- **用户包函数 (\`main.*\`)**：${report.goMetadata.mainFunctions.map(x => `\`${x}\``).join(', ')}`);
            }
            if (report.goMetadata.sourceFiles?.length) {
                lines.push(`- **原始源码路径**：${report.goMetadata.sourceFiles.map(x => `\`${x}\``).join(', ')}`);
            }
        }
        if (report.coreDumpInsights) {
            const cd = report.coreDumpInsights;
            lines.push('', '### Core Dump 进程崩溃现场与内存取证（ET_CORE Forensics）');
            lines.push(`- **崩溃进程**：\`${cd.processName || '-'}\`${cd.pid ? ` (PID ${cd.pid})` : ''}${cd.signal ? ` · **触发信号**：\`${cd.signal}\`` : ''}`);
            if (cd.commandLine) {
                lines.push(`- **完整命令行 (NT_PRPSINFO)**：\`${cd.commandLine}\``);
            }
            if (cd.flagHits?.length) {
                lines.push(`- **🎯 内存页 / 环境变量 Flag 命中**：${cd.flagHits.map(f => `\`${f}\``).join(', ')}`);
            }
            if (cd.envVars?.length) {
                lines.push(`- **进程环境变量提取 (${cd.envVars.length})**：${cd.envVars.slice(0, 20).map(e => `\`${e}\``).join(', ')}`);
            }
            if (cd.mappedFiles?.length) {
                lines.push(`- **内存映射文件表 (NT_FILE, ${cd.mappedFiles.length})**：${cd.mappedFiles.slice(0, 20).map(f => `\`${f.path}\` (${f.start}..${f.end})`).join(', ')}`);
            }
        }
    } else if (report.format?.startsWith('PE32')) {
        const m = report.mitigations;
        lines.push(
            `- **基址与入口**：ImageBase \`${report.imageBase}\` · EntryRVA \`${report.entryPointRva}\` · 子系统：${report.subsystem}${report.dotnetAssembly ? ' · **.NET CLR 程序集**' : ''}`,
            `- **编译时间 (UTC)**：\`${report.compileTimeUtc}\`${report.timestampAnomaly ? ` ⚠️ **${report.timestampAnomaly}**` : ''}`,
            `- **数字签名目录**：${report.authenticodePresent ? '存在 Authenticode 证书表（可用 `$SOLO_TOOL_SIGCHECK` 核验信任链）' : '无 Authenticode 签名'}${report.overlayBytes ? ` · **尾随数据 (Overlay)**：${report.overlayBytes.toLocaleString()} bytes` : ''}`,
        );
        if (report.pdbPath) {
            lines.push(`- **PDB 调试路径线索**：\`${report.pdbPath}\``);
        }
        lines.push(
            '',
            '### 1. Windows Exploit Mitigations',
            `- **ASLR**：${m.aslr ? '开启' : '关闭'}${m.highEntropyVA ? ' (HighEntropyVA 64-bit)' : ''} · **DEP/NX**：${m.depNx ? '开启' : '关闭'} · **CFG**：${m.cfg ? '开启' : '关闭'} · **SEH**：${m.noSeh ? 'NoSEH' : '启用'}`,
        );
        if (m.tlsCallbacks) {
            lines.push('- **⚠️ TLS Callbacks**：存在主函数前执行的 TLS 回调（常见于反调试 / 恶意样本自解密）');
        }
        if (m.rwxSections?.length) {
            lines.push(`- **⚠️ RWX 节区**：${m.rwxSections.join(', ')}`);
        }
        if (report.packerHints?.length) {
            lines.push('', '### 2. 加壳 / 混淆特征检测');
            for (const p of report.packerHints) lines.push(`- ${p}`);
        }
        if (report.sections?.length) {
            lines.push('', `### 3. PE 节区表（${report.sections.length} 个节）`);
            for (const s of report.sections.slice(0, 16)) {
                lines.push(`- \`${(s.name || '(none)').padEnd(8)}\` ${s.perms}  RVA=0x${s.virtualAddress.toString(16)}  Raw=${s.rawSize}B  Entropy=${s.entropy}`);
            }
        }
        if (report.attackFindings?.length) {
            lines.push('', '### 4. 敏感导入 API → MITRE ATT&CK 行为线索');
            for (const f of report.attackFindings) {
                lines.push(`- **${f.attack}**：${f.apis.map(a => `\`${a}\``).join(', ')}`);
            }
        }
        if (report.dotnetMetadata) {
            const dn = report.dotnetMetadata;
            lines.push('', `### 5. .NET CLR 程序集元数据（Runtime \`${dn.runtimeVersion}\`, Streams: ${dn.streams.join(', ')}）`);
            if (dn.flagHits?.length) {
                lines.push(`- **🎯 #US Flag 候选**：${dn.flagHits.map(f => `\`${f}\``).join(', ')}`);
            }
            if (dn.userIdentifiers?.length) {
                lines.push(`- **类 / 方法 / 字段符号 (${dn.userIdentifiers.length})**：${dn.userIdentifiers.slice(0, 35).map(s => `\`${s}\``).join(', ')}`);
            }
            if (dn.userStrings?.length) {
                lines.push(`- **#US 用户字符串字面量 (${dn.userStrings.length})**：`);
                for (const us of dn.userStrings.slice(0, 30)) {
                    lines.push(`  - \`${us.replace(/\r?\n/g, '\\n')}\``);
                }
            }
        }
    } else if (report.format?.startsWith('Mach-O')) {
        if (report.architectures) {
            lines.push(`- **包含架构切片**：${report.architectures.join(', ')}`);
        } else if (report.mitigations) {
            lines.push(`- **防护标志**：PIE=${report.mitigations.pie ? '开启' : '关闭'} · StackExec=${report.mitigations.allowStackExec ? '允许(危险)' : '禁止'} · NoHeapExec=${report.mitigations.noHeapExec ? '开启' : '默认'}`);
        }
    } else if (report.format?.includes('APK') || report.format?.includes('DEX')) {
        if (report.dexFiles) {
            lines.push(`- **DEX 字节码**：${report.dexFiles.join(', ') || '无'} · **Native SO 库（${report.nativeLibs.length}）**：${report.nativeLibs.slice(0, 10).join(', ') || '无'}`);
        } else {
            lines.push(`- **DEX 统计**：类 ${report.classCount} · 方法 ${report.methodCount} · 字符串 ${report.stringCount}`);
        }
        const ins = report.apkInsights || report;
        if (ins.flagHits?.length) {
            lines.push(`- **🎯 DEX / Manifest Flag 命中**：${ins.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        if (ins.manifestStrings?.length) {
            lines.push(`- **AndroidManifest AXML 关键组件/属性**：${ins.manifestStrings.slice(0, 20).map(s => `\`${s}\``).join(', ')}`);
        }
        if (ins.appClasses?.length) {
            lines.push(`- **应用业务类 (${ins.appClasses.length})**：${ins.appClasses.slice(0, 25).map(c => `\`${c}\``).join(', ')}`);
        }
        if (ins.urls?.length) {
            lines.push(`- **内嵌 URL / 接口端点**：${ins.urls.map(u => `\`${u}\``).join(', ')}`);
        }
        if (ins.interestingStrings?.length) {
            lines.push(`- **DEX 敏感常量 / 密钥 / Base64 字符串**：${ins.interestingStrings.slice(0, 20).map(s => `\`${s.replace(/\r?\n/g, '\\n').slice(0, 100)}\``).join(', ')}`);
        }
    } else if (report.format?.startsWith('Python Bytecode')) {
        lines.push(`- **CPython 版本与头**：\`${report.arch}\` · 代码对象数：${report.codeObjectCount}`);
        if (report.decodedCandidates?.length) {
            lines.push('', '### 1. 自动还原的字节/整数数组 Flag 与明文候选');
            for (const c of report.decodedCandidates) {
                lines.push(`- **[${c.mode}]**：\`${c.preview}\``);
            }
        }
        if (report.identifiers?.length) {
            lines.push('', `### 2. 符号表与函数/变量名 (${report.identifiers.length})`);
            lines.push(`- ${report.identifiers.slice(0, 40).map(s => `\`${s}\``).join(', ')}`);
        }
        if (report.stringConstants?.length) {
            lines.push('', `### 3. 字符串常量池 (${report.stringConstants.length})`);
            for (const s of report.stringConstants.slice(0, 25)) {
                lines.push(`- \`${s.replace(/\r?\n/g, '\\n').slice(0, 180)}\``);
            }
        }
        if (report.intArraysSample?.length) {
            lines.push('', `### 4. 0..255 整数数组常量 (${report.intArrayCount} 组，常见于 XOR/查表校验)`);
            for (const a of report.intArraysSample) lines.push(`- \`${a}\``);
        }
    } else if (report.format?.startsWith('Python Pickle') || report.pickleInsights) {
        const pk = report.pickleInsights ?? report;
        lines.push(`- **Pickle 协议版本**：v${pk.protocol} · 扫描指令数：${pk.opcodeCount}`);
        if (pk.dangerousGlobals?.length) {
            lines.push(`- **⚠️ 高危 RCE 调用 Gadget**：${pk.dangerousGlobals.map(g => `\`${g}\``).join(', ')}（切勿直接 \`pickle.loads\`！）`);
        }
        if (pk.decodedCandidates?.length) {
            lines.push('', '### 1. 自动还原的 Pickle-VM / 整数数组明文与 Flag');
            for (const c of pk.decodedCandidates) lines.push(`- **[${c.mode}]**：\`${c.preview}\``);
        }
        if (pk.globals?.length) {
            lines.push('', `### 2. 导入的模块与函数符号 (${pk.globals.length})`);
            lines.push(`- ${pk.globals.map(g => `\`${g}\``).join(', ')}`);
        }
        if (pk.reduceCalls?.length) {
            lines.push('', `### 3. REDUCE / NEWOBJ 静态调用链摘要 (${pk.reduceCalls.length})`);
            for (const rc of pk.reduceCalls.slice(0, 15)) lines.push(`- \`${rc}\``);
        }
        if (pk.stringConstants?.length) {
            lines.push('', `### 4. 字符串与字节常量 (${pk.stringConstants.length})`);
            lines.push(`- ${pk.stringConstants.slice(0, 25).map(s => `\`${s.replace(/\r?\n/g, '\\n').slice(0, 100)}\``).join(', ')}`);
        }
    } else if (report.format?.startsWith('WebAssembly')) {
        if (report.flagHits?.length) {
            lines.push(`- **🎯 Wasm 线性内存 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        if (report.decodedCandidates?.length) {
            for (const dc of report.decodedCandidates) lines.push(`- **[${dc.mode}]**：\`${dc.preview}\``);
        }
        if (report.exports?.length) {
            lines.push(`- **导出符号 (${report.exports.length})**：${report.exports.slice(0, 30).map(e => `\`${e}\``).join(', ')}`);
        }
        if (report.imports?.length) {
            lines.push(`- **导入接口 (${report.imports.length})**：${report.imports.slice(0, 25).map(i => `\`${i}\``).join(', ')}`);
        }
        if (report.dataStrings?.length) {
            lines.push(`- **Data 段初始化字符串 (${report.dataStrings.length})**：${report.dataStrings.slice(0, 25).map(s => `\`${s.slice(0, 100)}\``).join(', ')}`);
        }
    } else if (report.format?.startsWith('SafeTensors') || report.format?.startsWith('GGUF')) {
        if (report.flagHits?.length) {
            lines.push(`- **🎯 模型元数据 / 张量 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        if (report.decodedCandidates?.length) {
            for (const dc of report.decodedCandidates) lines.push(`- **[${dc.mode}]**：\`${dc.preview}\``);
        }
        if (report.modelMetadata && Object.keys(report.modelMetadata).length) {
            lines.push('', '### 1. 模型头部 KV 元数据（Model Metadata）');
            for (const [k, v] of Object.entries(report.modelMetadata).slice(0, 25)) {
                lines.push(`- \`${k}\`: \`${String(v).slice(0, 200)}\``);
            }
        }
        if (report.tensorsSample?.length) {
            lines.push('', `### 2. 张量结构样本 (${report.tensorCount} tensors)`);
            for (const t of report.tensorsSample.slice(0, 20)) {
                lines.push(`- \`${t.name}\` [${t.dtype}, shape=${JSON.stringify(t.shape)}, ${t.bytes}B]`);
            }
        }
        if (report.specialTokens?.length) {
            lines.push(`- **特殊词表 Token 命中**：${report.specialTokens.map(t => `\`${t}\``).join(', ')}`);
        }
    } else if (report.format?.startsWith('SQLite 3')) {
        lines.push(`- **空闲页 (Freelist)**：声明 ${report.freelistTotal} 页（已扫描 ${report.freelistCarvedPages} 页）`);
        if (report.deletedFlagHits?.length) {
            lines.push(`- **🎯 已删除记录 / 未分配页槽恢复 Flag**：${report.deletedFlagHits.map(f => `\`${f}\``).join(', ')}`);
        } else if (report.flagHits?.length) {
            lines.push(`- **🎯 库内 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        if (report.schemas?.length) {
            lines.push('', `### 1. 数据表结构 DDL (${report.schemas.length})`);
            for (const s of report.schemas) lines.push(`- \`${s}\``);
        }
        if (report.deletedRecords?.length) {
            lines.push('', `### 2. B-Tree 未分配区 / Freelist 已删除记录雕琢 (${report.deletedRecords.length})`);
            for (const d of report.deletedRecords.slice(0, 25)) lines.push(`- \`${d.slice(0, 180)}\``);
        }
    } else if (report.format === 'Windows Event Log (.evtx)') {
        const tr = report.timelineRangeUtc;
        lines.push(`- **事件统计**：扫描 ${report.chunkCount} 个 ElfChnk 块 · 共 ${report.recordCount} 条记录${tr ? ` · **时间跨度 (UTC)**：\`${tr.startUtc}\` → \`${tr.endUtc}\`` : ''}`);
        if (report.flagHits?.length) {
            lines.push(`- **🎯 事件日志 / 脚本块 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        for (const dc of report.decodedCandidates ?? []) {
            lines.push(`- **[${dc.mode}]**：\`${dc.preview}\``);
        }
        if (report.topEventIds?.length) {
            lines.push(`- **Event ID 分布**：${report.topEventIds.map(e => `\`${e.eventId}\`${e.label ? `(${e.label})` : ''}×${e.count}`).join(', ')}`);
        }
        if (report.securityHighlights?.length) {
            lines.push('', `### 高价值安全与应急响应事件 (${report.securityHighlights.length})`);
            for (const h of report.securityHighlights.slice(0, 25)) {
                lines.push(`- **[#${h.recordId} · EID ${h.eventId} ${h.label}]** \`${h.timeUtc}\`：\`${h.detail}\``);
            }
        }
    } else if (report.format === 'Windows Prefetch (.pf)') {
        lines.push(`- **可执行程序**：\`${report.executableName}\` · **Prefetch Hash**：\`${report.prefetchHash}\` · **运行次数**：${report.runCount}`);
        if (report.lastRunTimesUtc?.length) {
            lines.push(`- **最近执行时间线 (UTC, ${report.lastRunTimesUtc.length})**：${report.lastRunTimesUtc.map(t => `\`${t}\``).join(', ')}`);
        }
        if (report.volume) {
            lines.push(`- **卷信息**：\`${report.volume.devicePath || '-'}\` · 序列号 \`${report.volume.serial}\`${report.volume.createdUtc ? ` · 创建时间 \`${report.volume.createdUtc}\`` : ''}`);
        }
        if (report.flagHits?.length) {
            lines.push(`- **🎯 Prefetch 路径 / 字符串 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        if (report.notablePaths?.length) {
            lines.push('', `### 1. 高关注用户目录 / 脚本 / 临时文件访问路径 (${report.notablePaths.length})`);
            for (const p of report.notablePaths) lines.push(`- \`${p}\``);
        }
        if (report.referencedFiles?.length) {
            lines.push('', `### 2. 关联加载文件与 DLL 样本 (共 ${report.referencedFileCount} 项)`);
            for (const rf of report.referencedFiles.slice(0, 25)) lines.push(`- \`${rf}\``);
        }
    } else if (report.format?.startsWith('Windows Registry Hive')) {
        lines.push(`- **注册表配置单元**：\`${report.hiveName}\` · **最后写入 (UTC)**：\`${report.lastWrittenUtc}\`${report.dirtySequence ? ' · ⚠️ 序列号未同步 (Dirty Hive)' : ''}`);
        if (report.deletedFlagHits?.length) {
            lines.push(`- **🎯 已删除注册表项雕琢 Flag**：${report.deletedFlagHits.map(f => `\`${f}\``).join(', ')}`);
        } else if (report.flagHits?.length) {
            lines.push(`- **🎯 注册表键值 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        for (const dc of report.decodedCandidates ?? []) {
            lines.push(`- **[${dc.mode}]**：\`${dc.preview}\``);
        }
        if (report.samUsers?.length) {
            lines.push(`- **SAM 本地账户 (${report.samUsers.length})**：${report.samUsers.map(u => `\`${u}\``).join(', ')}`);
        }
        if (report.persistenceEntries?.length) {
            lines.push('', `### 1. 自启动与持久化注册表项 (${report.persistenceEntries.length})`);
            for (const p of report.persistenceEntries) lines.push(`- \`${p}\``);
        }
        if (report.classHints?.length) {
            lines.push(`- **Key Class 隐藏属性（如 SysKey）**：${report.classHints.slice(0, 12).map(c => `\`${c}\``).join(', ')}`);
        }
        if (report.notableValues?.length) {
            lines.push('', `### 2. 关键系统 / 取证键值 (${report.notableValues.length})`);
            for (const nv of report.notableValues.slice(0, 25)) {
                lines.push(`- \`${nv.path}\` [${nv.type}] = \`${nv.value}\``);
            }
        }
        if (report.deletedRegistryRecords?.length) {
            lines.push('', `### 3. hbin 未分配单元已删除记录恢复 (${report.deletedRegistryRecords.length})`);
            for (const dr of report.deletedRegistryRecords.slice(0, 20)) lines.push(`- \`${dr}\``);
        }
    } else if (report.format === 'Windows Shell Link (.lnk)') {
        const ts = report.timestamps ?? {};
        lines.push(`- **窗口模式**：\`${report.showCommand}\` · **目标大小**：${report.targetFileSize}B${report.volumeSerial ? ` · **卷序列号**：\`${report.volumeSerial}\`` : ''}`);
        lines.push(`- **MAC 时间戳 (UTC)**：创建 \`${ts.creationUtc || '-'}\` · 访问 \`${ts.accessUtc || '-'}\` · 修改 \`${ts.writeUtc || '-'}\``);
        if (report.localBasePath || report.envTarget || report.networkSharePath) {
            lines.push(`- **目标路径**：\`${report.localBasePath || report.envTarget || report.networkSharePath}\``);
        }
        if (report.stringData?.commandLineArgs) {
            lines.push(`- **⚠️ 命令行参数 (COMMAND_LINE_ARGUMENTS)**：\`${report.stringData.commandLineArgs}\``);
        }
        if (report.stringData?.workingDir || report.stringData?.relativePath || report.stringData?.iconLocation) {
            lines.push(`- **工作目录 / 相对路径 / 图标**：${[report.stringData.workingDir, report.stringData.relativePath, report.stringData.iconLocation].filter(Boolean).map(x => `\`${x}\``).join(' · ')}`);
        }
        if (report.tracker) {
            lines.push(`- **Tracker 主机溯源 (0xA0000003)**：主机名 \`${report.tracker.machineId || '-'}\`${report.tracker.macAddress ? ` · 网卡 MAC \`${report.tracker.macAddress}\`` : ''}`);
        }
        if (report.flagHits?.length) {
            lines.push(`- **🎯 快捷方式内嵌 / 解码 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        for (const dc of report.decodedCandidates ?? []) {
            lines.push(`- **[${dc.mode}]**：\`${dc.preview}\``);
        }
    } else if (report.format?.startsWith('Java Class Bytecode')) {
        lines.push(`- **类名**：\`${report.className}\`（父类 \`${report.superClass}\`）· 常量池项数：${report.constantPoolCount}`);
        if (report.flagHits?.length) {
            lines.push(`- **🎯 字节码 / 常量池 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        if (report.decodedCandidates?.length) {
            for (const dc of report.decodedCandidates) lines.push(`- **[${dc.mode}]**：\`${dc.preview}\``);
        }
        if (report.methods?.length) {
            lines.push(`- **方法签名 (${report.methods.length})**：${report.methods.slice(0, 25).map(m => `\`${m}\``).join(', ')}`);
        }
        if (report.stringLiterals?.length) {
            lines.push(`- **字符串字面量 (${report.stringLiterals.length})**：${report.stringLiterals.slice(0, 30).map(s => `\`${s.replace(/\r?\n/g, '\\n').slice(0, 120)}\``).join(', ')}`);
        }
    } else if (report.format?.startsWith('NumPy') || report.numpyInsights) {
        const np = report.numpyInsights;
        if (report.flagHits?.length) {
            lines.push(`- **🎯 NumPy 数组 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        }
        const cands = report.decodedCandidates ?? np?.decodedCandidates ?? [];
        for (const dc of cands) lines.push(`- **[${dc.array ? `${dc.array}:` : ''}${dc.mode}]**：\`${dc.preview}\``);
        if (np?.arrays?.length) {
            lines.push('', `### NumPy 压缩归档数组清单 (${np.arrays.length})`);
            for (const a of np.arrays) lines.push(`- \`${a.name}\` [dtype=\`${a.dtype}\`, shape=${JSON.stringify(a.shape)}, ${a.dataBytes}B]`);
        }
    } else if (report.beamInsights) {
        const bm = report.beamInsights;
        lines.push(`- **Erlang/Elixir BEAM 模块**：\`${bm.moduleName}\` · Chunks: ${bm.chunks.join(', ')}`);
        if (bm.exports?.length) lines.push(`- **导出函数 (${bm.exports.length})**：${bm.exports.map(e => `\`${e}\``).join(', ')}`);
        if (bm.imports?.length) lines.push(`- **外部调用 (${bm.imports.length})**：${bm.imports.slice(0, 20).map(e => `\`${e}\``).join(', ')}`);
        if (report.flagHits?.length) lines.push(`- **🎯 BEAM 字节码 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        for (const dc of report.decodedCandidates ?? []) lines.push(`- **🔓 [${dc.mode}]**：\`${dc.preview}\``);
        if (report.stringLiterals?.length) lines.push(`- **Atom / LitT 字符串常量 (${report.stringLiterals.length})**：${report.stringLiterals.slice(0, 30).map(s => `\`${s.slice(0, 100)}\``).join(', ')}`);
    } else if (report.luaInsights) {
        const lu = report.luaInsights;
        lines.push(`- **Lua 虚拟机字节码**：\`${lu.engine}\` (${lu.endian}) · 推荐反编译器：\`${lu.decompilerHint}\``);
        if (report.flagHits?.length) lines.push(`- **🎯 Lua 字节码 Flag 命中**：${report.flagHits.map(f => `\`${f}\``).join(', ')}`);
        for (const dc of report.decodedCandidates ?? []) lines.push(`- **🔓 [${dc.mode}]**：\`${dc.preview}\``);
        if (report.stringLiterals?.length) lines.push(`- **常量池字符串 (${report.stringLiterals.length})**：${report.stringLiterals.slice(0, 30).map(s => `\`${s.slice(0, 100)}\``).join(', ')}`);
    }

    if (report.bundleHints?.length || report.godotPck || report.pyinstallerArchive) {
        lines.push('', '### 游戏引擎 / 打包容器特征与内嵌资源解包（Game & App Bundle Analysis）');
        for (const bh of report.bundleHints ?? []) {
            lines.push(`- **📦 ${bh}**`);
        }
        if (report.pyinstallerArchive) {
            const pyi = report.pyinstallerArchive;
            lines.push(`- **🐍 PyInstaller 原生解包详情**：Offset \`${pyi.packageOffset}\` · Python \`${pyi.pythonVersion}\` · TOC ${pyi.tocEntries} 项 · 入口脚本：${pyi.entryScripts.map(s => `\`${s}\``).join(', ') || '无'}${pyi.extractedCount ? `（已补齐 .pyc 头并导出 ${pyi.extractedCount} 个文件至 \`${pyi.extractDir}\`）` : '（传入 `extract_dir` 可一键导出全部已修复头部的 `.pyc` 文件）'}`);
            if (pyi.flagHits?.length) {
                lines.push(`- **🎯 入口脚本字节码常量 Flag 命中**：${pyi.flagHits.map(f => `\`${f}\``).join(', ')}`);
            }
            if (pyi.decodedCandidates?.length) {
                for (const dc of pyi.decodedCandidates.slice(0, 8)) {
                    lines.push(`- **🔓 \`${dc.script}\` [${dc.mode}]**：\`${dc.preview}\``);
                }
            }
            if (pyi.stringConstants?.length) {
                lines.push(`- **入口脚本字符串常量**：${pyi.stringConstants.slice(0, 20).map(s => `\`${s.replace(/\r?\n/g, '\\n').slice(0, 100)}\``).join(', ')}`);
            }
            if (pyi.pyzModules?.length) {
                lines.push(`- **PYZ 归档用户模块**：${pyi.pyzModules.slice(0, 20).map(m => `\`${m}\``).join(', ')}`);
            }
        }
        if (report.godotPck) {
            const gp = report.godotPck;
            lines.push(`- **🎮 Godot PCK 详情**：Offset \`${gp.pckOffset}\` · Godot \`${gp.godotVersion}\` (format v${gp.packFormat}) · 共 ${gp.declaredFiles} 个资源文件${gp.extractedCount ? `（已解包 ${gp.extractedCount} 个至 \`${gp.extractDir}\`）` : '（传入 `extract_dir` 可一键解包全部资源）'}`);
            if (gp.flagHits?.length) {
                lines.push(`- **🎯 脚本/资源明文 Flag 命中**：${gp.flagHits.map(f => `\`${f}\``).join(', ')}`);
            }
            if (gp.hashTableReversals?.length) {
                for (const hr of gp.hashTableReversals) {
                    lines.push(`- **🔓 脚本哈希校验表小整数/字符反查 (\`${hr.file}\`, ${hr.count} 项)**：${hr.values.map(v => `\`${v}\``).join(', ')}`);
                }
            }
            if (gp.scriptHints?.length) {
                for (const sh of gp.scriptHints.slice(0, 6)) {
                    lines.push(`- **📜 \`${sh.file}\` 字符串常量**：${sh.strings.map(s => `\`${s.slice(0, 80)}\``).join(', ')}`);
                }
            }
            if (gp.filesSample?.length) {
                lines.push(`- **文件清单样本**：${gp.filesSample.slice(0, 16).map(f => `\`${f}\``).join(', ')}`);
            }
        }
    }

    if (report.cryptoSignatures?.length || report.customBase64Tables?.length) {
        lines.push('', '### 逆向密码算法常量与自定义编码表识别（Native Crypto & Alphabet Signatures）');
        for (const sig of report.cryptoSignatures ?? []) {
            lines.push(`- **🔐 ${sig.name}** @ \`${sig.fileOffset}\` → 推荐直接调用 \`${sig.solverHint}\``);
        }
        for (const tbl of report.customBase64Tables ?? []) {
            lines.push(`- **🔤 自定义 64 字符 Base64 码表** @ \`${tbl.fileOffset}\`：\`${tbl.alphabet}\`${tbl.pad ? ` (pad=\`${tbl.pad}\`)` : ''} → 推荐直接传 \`CyberDecode(alphabet="${tbl.alphabet}", input=...)\``);
        }
    }

    return lines.join('\n');
}
