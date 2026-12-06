import { createHash } from 'node:crypto';
import path from 'node:path';

const signatures = [
    { type: 'PDF document', mime: 'application/pdf', test: b => b.subarray(0, 1024).includes(Buffer.from('%PDF-')) },
    { type: 'PNG image', mime: 'image/png', test: b => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
    { type: 'JPEG image', mime: 'image/jpeg', test: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { type: 'GIF image', mime: 'image/gif', test: b => ['GIF87a', 'GIF89a'].some(s => b.subarray(0, 6).toString('ascii') === s) },
    { type: 'WebP image', mime: 'image/webp', test: b => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
    { type: 'ZIP archive', mime: 'application/zip', test: b => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && [3, 5, 7].includes(b[2]) && [4, 6, 8].includes(b[3]) },
    { type: 'Gzip archive', mime: 'application/gzip', test: b => b[0] === 0x1f && b[1] === 0x8b },
    { type: '7-Zip archive', mime: 'application/x-7z-compressed', test: b => b.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) },
    { type: 'RAR archive', mime: 'application/vnd.rar', test: b => b.subarray(0, 7).toString('hex') === '526172211a0700' || b.subarray(0, 8).toString('hex') === '526172211a070100' },
    { type: 'OLE compound document', mime: 'application/x-ole-storage', test: b => b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) },
    { type: 'ELF core dump', mime: 'application/x-coredump', test: b => b.length >= 20 && b.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) && (b[5] === 2 ? b.readUInt16BE(16) : b.readUInt16LE(16)) === 4 },
    { type: 'ELF executable', mime: 'application/x-elf', test: b => b.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) },
    { type: 'Windows executable or DLL', mime: 'application/vnd.microsoft.portable-executable', test: b => b.subarray(0, 2).toString('ascii') === 'MZ' },
    { type: 'Windows Prefetch', mime: 'application/x-ms-prefetch', test: b => (b.length >= 8 && [17, 23, 26, 30].includes(b.readUInt32LE(0)) && b.subarray(4, 8).toString('ascii') === 'SCCA') || (b.length >= 8 && b[0] === 0x4d && b[1] === 0x41 && b[2] === 0x4d && (b[3] === 0x04 || b[3] === 0x84)) },
    { type: 'Windows Shell Link (.lnk)', mime: 'application/x-ms-shortcut', test: b => b.length >= 20 && b.readUInt32LE(0) === 0x0000004c && b.readUInt32LE(4) === 0x00021401 },
    { type: 'PCAPNG capture', mime: 'application/x-pcapng', test: b => b.subarray(0, 4).equals(Buffer.from([0x0a, 0x0d, 0x0d, 0x0a])) },
    { type: 'PCAP capture', mime: 'application/vnd.tcpdump.pcap', test: b => ['a1b2c3d4', 'd4c3b2a1', 'a1b23c4d', '4d3cb2a1'].includes(b.subarray(0, 4).toString('hex')) },
    { type: 'Windows Event Log', mime: 'application/x-ms-evtx', test: b => b.subarray(0, 8).equals(Buffer.from('ElfFile\0', 'binary')) },
    { type: 'Windows minidump', mime: 'application/x-ms-minidump', test: b => b.subarray(0, 4).toString('ascii') === 'MDMP' },
    { type: 'Windows registry hive', mime: 'application/x-windows-registry-hive', test: b => b.subarray(0, 4).toString('ascii') === 'regf' },
    { type: 'Java class bytecode', mime: 'application/java-vm', test: b => b.length >= 8 && b.readUInt32BE(0) === 0xcafebabe && b.readUInt16BE(6) >= 45 && b.readUInt16BE(6) <= 85 && b.readUInt32BE(4) > 32 },
    { type: 'Mach-O binary', mime: 'application/x-mach-binary', test: b => b.length >= 4 && [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(b.readUInt32BE(0)) },
    { type: 'Dalvik DEX bytecode', mime: 'application/vnd.android.dex', test: b => b.subarray(0, 4).toString('ascii') === 'dex\n' },
    { type: 'WebAssembly binary', mime: 'application/wasm', test: b => b.subarray(0, 4).equals(Buffer.from([0x00, 0x61, 0x73, 0x6d])) },
    { type: 'GGUF model', mime: 'application/x-gguf', test: b => b.subarray(0, 4).toString('ascii') === 'GGUF' },
    { type: 'NumPy array', mime: 'application/x-npy', test: b => b.length >= 10 && b[0] === 0x93 && b.subarray(1, 6).toString('ascii') === 'NUMPY' },
    { type: 'ISO 9660 image', mime: 'application/x-iso9660-image', test: b => b.length >= 0x8006 && b.subarray(0x8001, 0x8006).toString('ascii') === 'CD001' },
    { type: 'QCOW2 disk image', mime: 'application/x-qemu-disk', test: b => b.subarray(0, 4).equals(Buffer.from('QFI\xfb', 'binary')) },
    { type: 'SQLite database', mime: 'application/vnd.sqlite3', test: b => b.subarray(0, 16).toString('ascii') === 'SQLite format 3\0' },
    { type: 'WAVE audio', mime: 'audio/wav', test: b => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WAVE' },
    { type: 'MP3 audio', mime: 'audio/mpeg', test: b => b.subarray(0, 3).toString('ascii') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
];

function archiveNames(buf, maxEntries = 40) {
    const start = Math.max(0, buf.length - 65_557);
    let eocd = -1;
    for (let i = buf.length - 22; i >= start; i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0 || eocd + 22 > buf.length)
        return null;
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    if (p >= eocd)
        return null;
    const names = [];
    for (let n = 0; n < count && n < 10_000 && p + 46 <= eocd; n++) {
        if (buf.readUInt32LE(p) !== 0x02014b50)
            break;
        const nameLength = buf.readUInt16LE(p + 28);
        const extraLength = buf.readUInt16LE(p + 30);
        const commentLength = buf.readUInt16LE(p + 32);
        const next = p + 46 + nameLength + extraLength + commentLength;
        if (next > eocd || next <= p)
            break;
        if (names.length < maxEntries)
            names.push(buf.toString('utf8', p + 46, p + 46 + nameLength).replace(/[\u0000-\u001f\u007f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
        p = next;
    }
    return { count, names };
}

export function inspectFileBuffer(buf, filename = '') {
    const matched = signatures.find(s => s.test(buf));
    const ext = path.extname(filename).toLowerCase();
    const binaryExtension = /^\.(?:zip|7z|rar|gz|bz2|xz|zst|exe|dll|sys|so|dylib|pdf|doc|docx|docm|xls|xlsx|xlsm|ppt|pptx|pptm|sqlite|db|pcap|pcapng|evtx|pf|lnk|class|wasm|dex|npy|npz|dmp|raw|iso)$/i.test(ext);
    let textPreview = '';
    if (!binaryExtension && buf.length && !buf.subarray(0, Math.min(buf.length, 8192)).includes(0)) {
        try {
            const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, 4096));
            const controls = [...decoded].filter(c => /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(c)).length;
            if (controls < decoded.length / 100)
                textPreview = decoded.replace(/\s+/g, ' ').trim().slice(0, 500);
        }
        catch { }
    }
    const type = matched?.type ?? (textPreview ? 'UTF-8 text or source file' : 'Unknown binary file');
    const mime = matched?.mime ?? (textPreview ? 'text/plain' : 'application/octet-stream');
    const archive = matched?.type === 'ZIP archive' ? archiveNames(buf) : null;
    return {
        filename: path.basename(filename), extension: ext || '(none)', type, mime,
        size: buf.length,
        sha256: createHash('sha256').update(buf).digest('hex'),
        headerHex: buf.subarray(0, 32).toString('hex').replace(/(..)/g, '$1 ').trim(),
        textPreview, archive,
        note: 'Read-only inspection only. No attachment content was executed or decompressed.',
    };
}

export function formatFileInspection(info) {
    const lines = [
        `File analysis: ${info.filename || '(unnamed)'}`,
        `Detected type: ${info.type} (${info.mime})`,
        `Extension: ${info.extension}`,
        `Size: ${info.size} bytes`,
        `SHA-256: ${info.sha256}`,
        `Header (first ${Math.min(32, info.size)} bytes): ${info.headerHex || '(empty)'}`,
    ];
    if (info.textPreview)
        lines.push(`Text preview (up to 500 characters): ${info.textPreview}`);
    if (info.archive) {
        lines.push(`ZIP entries: ${info.archive.count} total; listing at most ${info.archive.names.length}:`);
        lines.push(...info.archive.names.map(name => `  ${JSON.stringify(name)}`));
        if (info.archive.count > info.archive.names.length)
            lines.push('  … listing truncated');
    }
    lines.push(info.note);
    return lines.join('\n');
}

export function makeEvidenceRecord(info, { sourcePath, host, hostId, modified, verification, analyzedAt = new Date(), provenance = 'File supplied to the Read tool' } = {}) {
    const verified = verification
        && verification.before?.sha256 === info.sha256
        && verification.after?.sha256 === info.sha256
        && verification.before?.size === info.size
        && verification.after?.size === info.size
        && verification.before?.modified === modified
        && verification.after?.modified === modified;
    if (!verified)
        throw new Error('Evidence record requires matching pre/post-analysis hash and metadata verification.');
    return {
        schemaVersion: 'solo-file-evidence/v1',
        source: {
            path: sourcePath,
            filename: info.filename,
            host,
            ...(hostId ? { hostId } : {}),
            origin: provenance,
            original: true,
            timestampTimezone: 'UTC',
            originalEventTimezone: 'unknown',
            size: info.size,
            modified,
            sha256: info.sha256,
        },
        analysis: {
            tool: 'Solo bounded file inspection',
            toolVersion: 'solo/0.58.0:file-inspection/1',
            runtimeVersion: process.version,
            parameters: { mode: 'analyze', maxInputBytes: 104857600, headerBytes: 32, previewCharacters: 500, maxZipEntries: 40 },
            method: 'magic-byte identification, bounded text preview, and bounded ZIP directory listing',
            detectedType: info.type,
            mime: info.mime,
            analyzedAt: analyzedAt.toISOString(),
            readOnly: true,
            contentExecuted: false,
            archivesExtracted: false,
        },
        findings: [
            { category: 'observation', text: `SHA-256 ${info.sha256}; size ${info.size} bytes`, location: { artifact: 'whole-file SHA-256 and size' } },
            { category: 'observation', text: info.headerHex || '(empty input)', location: { offset: 0, length: Math.min(32, info.size) } },
            { category: 'inference', text: `Signature classifier reports ${info.type} (${info.mime})`, location: { artifact: 'bounded magic-byte classifier result' } },
        ],
        integrity: {
            verifiedUnchangedAfterAnalysis: true,
            verification: {
                method: 'SHA-256, size, and modification time compared before and after analysis',
                before: verification.before,
                after: verification.after,
            },
        },
    };
}
