// BinaryTriage 工具：零外部依赖原生解析 ELF / PE / Mach-O / DEX / APK 结构、防护矩阵（内置跨平台 checksec）与 MITRE ATT&CK 敏感导入映射。
import fs from 'node:fs';
import path from 'node:path';
import { triageBinaryFile, formatBinaryTriageMarkdown } from '../binary-triage.js';
import { resolveWorkspaceFile } from './fsutil.js';

export function makeBinaryTriageTool(host) {
    const abs = (p, cwd) => host.resolve(cwd, String(p ?? ''));
    return {
        name: 'BinaryTriage',
        description: `Zero-dependency native static binary header, crypto constant/table detector, Godot PCK / PyInstaller / .NET / Go reverse analyzer, Python .pyc bytecode & security mitigation analyzer.
- ELF (32/64-bit & \`ET_CORE\` Core Dumps): architecture, PIE, NX, RELRO (Full/Partial), Stack Canary, FORTIFY, stripped status, GNU Build-ID, **user function/global virtual addresses (\`.symtab\`/\`.dynsym\`), GOT relocation map (\`puts@got\`), \`/bin/sh\` & \`flag\` string addresses, \`libc.so.6\` GLIBC version & symbol page-tail profiler, static Linux \`seccomp\` classic BPF (\`sock_filter\`) syscall rule disassembler, and \`ET_CORE\` Core Dump \`NT_PRPSINFO\`/\`NT_FILE\`/memory \`FLAG=\` forensics**, RWX segments, dynamic interpreter, hijackable RPATH/RUNPATH, Go \`main.*\` user functions & \`.go\` source paths, dangerous C/pwn sinks, and seccomp/ptrace sandbox symbols.
- PE / PE32+ (.exe/.dll/.sys): architecture, UTC compile timestamp & timestomping anomalies, ASLR/HighEntropyVA/DEP/CFG, Authenticode presence, PDB path, TLS anti-debug callbacks, per-section Shannon entropy & packer hints, suspicious Win32 API imports mapped to MITRE ATT&CK, AND native **.NET CLR (ECMA-335 BSJB)** \`#US\` UTF-16LE user string pool & Type/Method identifier extraction.
- Android APK & Dalvik DEX Deep Static Inspector: zero-JVM in-memory inflation of \`classes*.dex\` & binary \`AndroidManifest.xml\` (AXML \`0x00080003\`), extracting app class names, manifest components, hardcoded URLs, cipher keys, and \`flag{...}\` strings without waiting for \`jadx\`!
- Game & App Bundle Extractor (Godot \`GDPC\` \`.pck\` & ELF/PE-appended packs, **native PyInstaller \`MEI\` CArchive + \`PYZ\` unpacker & \`.pyc\` header reconstructor**, plus Unity): detects and extracts embedded Godot 3.x/4.x \`GDPC\` resource packs AND PyInstaller CArchives (reconstructing CPython 2.7..3.14 \`.pyc\` magic headers and running in-memory bytecode/XOR-array analysis on entry scripts!) when \`extract_dir\` is provided!
- Reverse Crypto & Custom Base64 Detector: automatically spots AES / SM4 / DES / RC4 S-Boxes, TEA/XTEA/XXTEA \`0x9e3779b9\` deltas, ChaCha20 constants, AND custom 64-char Base64 lookup tables inside \`.rodata\`/\`.rdata\`/\`.data\` with ready-to-run \`CryptoSolve\` & \`CyberDecode\` hints!
- Python Bytecode (.pyc, Python 2.7..3.14), Safe Static Pickle / PyTorch (.pkl / .pickle / .pt / .pth), WebAssembly (.wasm), **Windows Prefetch (\`.pf\` \`SCCA\` v17–v30 & Win10/11 \`MAM\\x04\` \`LZXPRESS Huffman\` native decompressor), Event Log (\`.evtx\` \`ElfFile\\0\` BinXml substitution & PowerShell 4104 reassembler), Registry Hive (\`regf\` SAM/SYSTEM/SOFTWARE/NTUSER.DAT incl. \`hbin\` deleted-cell carving) & Shell Link (\`.lnk\` command-line/Tracker MAC forensics)**, SQLite3 Deleted-Row Forensics (.db / .sqlite) & AI/Scientific Artifacts (.safetensors / .gguf / .npy / .npz): exact CPython \`.pyc\` marshal + \`stegosaurus\` unused-arg stego extraction, 100% non-executing Python Pickle Protocol 0..5 opcode disassembler, WebAssembly Export/Import/Data inspector, Windows \`.pf\` / \`.evtx\` / \`regf\` / \`.lnk\` static forensics, **SQLite 3 B-tree unallocated cell & freelist deleted-row carver**, and SafeTensors / GGUF / NumPy \`.npy\`&\`.npz\` header & small-tensor flag extractor!
- Mach-O (incl. Fat Universal), **Java \`.class\` Constant Pool & JVM \`byte[]\` XOR inspector**, **Erlang/Elixir \`BEAM\` (\`FOR1....BEAM\` atoms, \`LitT\` ETF literals, exports & \`Dbgi\` AST)**, **Lua 5.1–5.4 / LuaJIT (\`\\x1bLua\` / \`\\x1bLJ\`) bytecode constants & XOR solver**, & Android DEX / APK: CPU slices, PIE/NX flags, JVM/BEAM/Lua constant pool strings, DEX counts, and native .so libraries.`,
        schema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Path to the binary, .evtx event log, registry hive, shortcut, database, or model file (ELF, libc.so.6, PE .exe/.dll/.sys, Windows .evtx, regf SAM/SYSTEM/NTUSER.DAT, .lnk, Java .class, Godot .pck, PyInstaller binary, Python .pyc, .pkl/.pt, .db/.sqlite, .npy/.npz, .safetensors, .gguf, Mach-O, .dex, .apk, .wasm)' },
                extract_dir: { type: 'string', description: 'Optional directory to extract embedded Godot GDPC (.pck) resources or PyInstaller (.pyc) scripts' },
                json: { type: 'boolean', description: 'Return structured JSON alongside Markdown summary (default false)' },
            },
            required: ['path'],
        },
        readOnly: i => !i?.extract_dir,
        label: i => (i?.path ? path.basename(String(i.path)) : 'binary'),
        paths: (i, cwd) => [
            ...(i?.path ? [abs(i.path, cwd)] : []),
            ...(i?.extract_dir ? [abs(i.extract_dir, cwd)] : []),
        ],
        async run(input, ctx) {
            if (!input?.path) throw new Error('BinaryTriage requires a "path" parameter.');
            const rawInputPath = String(input.path).trim();
            const resolved = host?.kind !== 'ssh'
                ? resolveWorkspaceFile(ctx.cwd, rawInputPath)
                : { path: abs(rawInputPath, ctx.cwd), resolvedFromBare: false, candidates: [] };
            if (resolved.candidates.length > 1) {
                throw new Error(`File "${rawInputPath}" was not found directly, and multiple matches exist in subdirectories: ${resolved.candidates.slice(0, 6).join(', ')}. Pass the exact relative path.`);
            }
            const targetPath = resolved.path;
            if (host?.kind !== 'ssh' && !fs.existsSync(targetPath) && resolved.siblings?.length) {
                throw new Error(`File not found: ${targetPath}. Existing entries in ${path.dirname(targetPath)}: ${resolved.siblings.join(', ')}.`);
            }
            const resolvedNote = resolved.resolvedFromBare
                ? `> *(Auto-resolved${/[\\/:]/.test(rawInputPath) ? '' : ' bare filename'} \`${rawInputPath}\` → \`${host.display(ctx.cwd, targetPath)}\`)*\n\n`
                : '';
            const extractDir = input.extract_dir ? abs(input.extract_dir, ctx.cwd) : '';
            const shown = host.display(ctx.cwd, targetPath);
            const report = await triageBinaryFile(targetPath, { extractDir });
            const md = resolvedNote + formatBinaryTriageMarkdown(report, shown);
            const content = input.json ? `${md}\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`` : md;
            const summaryBits = [report.format];
            if (report.arch) summaryBits.push(report.arch);
            if (report.mitigations?.pie) summaryBits.push(String(report.mitigations.pie).split(' ')[0]);
            if (report.attackFindings?.length) summaryBits.push(`${report.attackFindings.length} ATT&CK`);
            if (report.packerHints?.length) summaryBits.push('疑似加壳');
            return {
                content,
                display: `🔬 ${summaryBits.join(' · ')}`,
            };
        },
    };
}
