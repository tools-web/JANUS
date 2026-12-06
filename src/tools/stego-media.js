// StegoMedia 3.0 工具封装：PNG 宽高 CRC32 爆破修复、PNG/BMP/WAV LSB 隐写提取、2D-FFT 频域/双图盲水印恢复、WAV 频谱图与波形图比特流解码、PDF 隐形文字/空白符隐写审计、多格式 Polyglot 剥离、坐标/G-code 绘图与 ZIP 伪加密修复。
import path from 'node:path';
import { analyzeBlindWatermark, analyzeGif, analyzePdfStego, analyzeStegoMedia, carvePolyglot, decode1dBarcode, decodeWavSstv, deshuffleImage, renderStrokePath, renderWavSpectrogram, renderWavWaveform, unwrapWavFromZip } from '../stego-media.js';
import { resolveWorkspaceFile } from './fsutil.js';

function formatStegoReport(r, shownPath) {
    const lines = [
        `### StegoMedia Forensics: \`${shownPath}\` [${r.format}] (${r.size} bytes, SHA-256: \`${r.sha256.slice(0, 16)}…\`)`,
    ];

    if (r.ihdr) {
        const h = r.ihdr;
        lines.push(`- **PNG IHDR**: ${h.width}×${h.height}, ${h.bitDepth}-bit, colorType=${h.colorType}, interlace=${h.interlace}, CRC=${h.crcOk ? 'OK' : `MISMATCH (recovered: ${h.recovered ? `${h.recovered.width}×${h.recovered.height}` : 'unmatched'})`}`);
    }
    if (r.apng) {
        lines.push(`- **APNG Animation**: ${r.apng.numFrames} total frame(s), ${r.apng.hiddenFrameCount} hidden \`fdAT\` frame(s), delays=[${(r.apng.delaysMs ?? []).slice(0, 12).join(', ')}] ms${r.apng.extractedFrames?.length ? ` · Extracted: ${r.apng.extractedFrames.map(f => `\`${f.path}\``).join(', ')}` : ''}`);
    }
    if (r.format === 'JPEG') {
        const d = r.dimensions;
        lines.push(`- **JPEG Geometry**: ${d ? `${d.width}×${d.height} (${d.components} ch, ${d.progressive ? 'progressive SOF2' : 'baseline SOF0'})` : 'header-only'}, DQT=${r.dqtCount ?? 0}${r.exifThumbnail ? ` · **Embedded EXIF Thumbnail**: ${r.exifThumbnail.bytes}B${r.exifThumbnail.width ? ` (${r.exifThumbnail.width}×${r.exifThumbnail.height})` : ''}` : ''}`);
    }
    if (r.format === 'GIF87a' || r.format === 'GIF89a') {
        lines.push(`- **GIF Animation**: ${r.dimensions?.width}×${r.dimensions?.height}, ${r.frameCount} frame(s), delays=[${(r.uniqueDelaysCs ?? []).join(', ')}] cs`);
    }
    else if (r.dimensions && r.format !== 'JPEG') {
        const d = r.dimensions;
        lines.push(`- **BMP Geometry**: ${d.width}×${d.height}, ${d.bitCount}-bit (${d.bottomUp ? 'bottom-up' : 'top-down'})`);
    }
    if (r.audio) {
        const a = r.audio;
        lines.push(`- **WAV PCM**: ${a.sampleRate} Hz, ${a.channels} ch, ${a.bitsPerSample}-bit (${r.dataBytes} data bytes)`);
    }
    if (r.format === 'ZIP') {
        lines.push(`- **ZIP Archive**: ${r.entryCount} entries${r.crackedPassword ? ` · **Cracked Password**: \`${r.crackedPassword}\`` : ''}${r.comment ? ` · Comment: \`${r.comment}\`` : ''}`);
    }
    if (r.format === 'RAR4' || r.format === 'RAR5') {
        lines.push(`- **${r.format} Archive**: ${r.entryCount} member(s)`);
    }
    if (r.format?.startsWith('7Z_')) {
        lines.push(`- **7-Zip Archive (${r.format})**: NextHeader=${r.headerMode} (${r.nextHeaderSize}B @ +${r.nextHeaderOffset})${r.codecs?.length ? ` · Codecs: ${r.codecs.join(', ')}` : ''}`);
    }
    if (r.format === 'PDF') {
        lines.push(`- **PDF Document**: ${r.streamCount} stream(s) inflated & audited`);
    }
    if (r.format === 'OLE2' && r.oleStreams) {
        lines.push(`- **OLE2 Compound File**: ${r.oleStreams.length} stream(s) (${r.oleStreams.map(s => `${s.name}:${s.size}B`).slice(0, 8).join(', ')})`);
    }
    if (r.format === 'NBT') {
        lines.push(`- **Binary NBT Tree**: ${r.nodeCount} tag(s) (${r.uncompressedBytes} uncompressed bytes)`);
    }
    if (r.gitEntries?.length) {
        lines.push(`- **Git Index (${r.format})**: ${r.entryCount} staged file(s)`);
    }
    if (r.discoveredFiles?.length) {
        lines.push(`- **macOS .DS_Store**: ${r.discoveredFiles.length} filename(s)`);
    }
    if (r.swfInfo) {
        const s = r.swfInfo;
        lines.push(`- **Adobe Flash SWF**: ${s.compression} v${s.version}, ${s.frameCount} frame(s) @ ${s.frameRate} fps, ${s.tagCount} tag(s) (${s.tagSummary.slice(0, 8).join(', ')})${s.carvedAssets?.length ? ` · Carved ${s.carvedAssets.length} asset(s)` : ''}`);
    }
    if (r.xorKey) {
        lines.push(`- **XOR Container Unmask**: key=\`${r.xorKey}\` → \`${r.unmaskedFormat}\``);
    }

    if (r.flags?.length) {
        lines.push('', `#### Extracted Flag Candidates (${r.flags.length})`);
        for (const f of r.flags) lines.push(`- \`${f}\``);
    }

    if (r.hiddenTexts?.length) {
        lines.push('', `#### PDF Hidden / Invisible Text Layers (${r.hiddenTexts.length})`);
        for (const h of r.hiddenTexts.slice(0, 12)) {
            lines.push(`- **[stream #${h.stream} · ${h.reason}]**: \`${h.text}\``);
        }
    }

    if (r.anomalies?.length) {
        lines.push('', `#### Structural & Stego Anomalies (${r.anomalies.length})`);
        for (const a of r.anomalies) lines.push(`- **ANOMALY**: ${a}`);
    }

    if (r.repairedFile) {
        lines.push('', '#### Repaired Copy Written');
        lines.push(`- **Output Path**: \`${r.repairedFile.path}\``);
        lines.push(`- **SHA-256**: \`${r.repairedFile.sha256}\``);
    }

    if (r.morseDecoded) {
        lines.push('', '#### Decoded CW / Beep Audio Morse');
        lines.push(`- **Morse**: \`${r.morseDecoded.morse}\``);
        lines.push(`- **Plaintext**: \`${r.morseDecoded.plaintext}\``);
    }

    if (r.dtmfDecoded) {
        lines.push('', `#### Decoded DTMF Touch-Tone Sequence (${r.dtmfDecoded.count} tones)`);
        lines.push(`- **Dialed Digits**: \`${r.dtmfDecoded.digits}\``);
    }

    if (r.lsbHits?.length) {
        lines.push('', `#### LSB Bit-Plane Hits (${r.lsbHits.length})`);
        for (const h of r.lsbHits.slice(0, 12)) {
            lines.push(`- **[${h.channel}]** (${h.kind}): \`${h.detail}\``);
        }
    }

    if (r.metadata?.length) {
        lines.push('', '#### Embedded Text / Compressed Metadata');
        for (const m of r.metadata.slice(0, 15))
            lines.push(`- **${m.key}**: \`${m.value}\``);
    }

    if (r.entries?.length) {
        lines.push('', `#### Archive Entry Encryption & Header Diagnostics (${Math.min(r.entries.length, 20)}/${r.entries.length})`);
        for (const e of r.entries.slice(0, 20)) {
            const checkNote = e.zipCryptoCheckByte ? `, checkByte=${e.zipCryptoCheckByte}` : '';
            lines.push(`- **${e.name}** (${e.uncompSize}B, CRC=\`${e.crc32}\`, scheme=\`${e.encryptionScheme}\`${checkNote})`);
        }
        const pseudo = r.entries.filter(e => (e.pseudoEncrypted || e.crackedPassword || e.encryptionScheme === 'none') && e.preview);
        if (pseudo.length) {
            lines.push('', '#### Extracted / Unmasked / Cracked Archive Entry Previews');
            for (const p of pseudo.slice(0, 8)) {
                lines.push(`- **${p.name}** (${p.uncompSize}B${p.crackedPassword ? `, pw=\`${p.crackedPassword}\`` : ''}): \`${p.preview.replace(/\r?\n/g, ' ⏎ ')}\``);
            }
        }
    }

    if (!r.anomalies?.length && !r.lsbHits?.length && !r.morseDecoded && !r.dtmfDecoded && !r.metadata?.length && !r.flags?.length) {
        lines.push('', '(No structural tampering, LSB hidden payloads, audio Morse/DTMF, or pseudo-encryption detected.)');
    }

    return lines.join('\n');
}

export function makeStegoMediaTool(host) {
    const target = (i, cwd) => host.resolve(cwd, String(i.path ?? ''));
    return {
        name: 'StegoMedia',
        description: `Zero-dependency built-in steganography, animated GIF multi-frame/timing analyzer, column/row deshuffle, jitter-safe 1D barcode decoder, blind watermark, audio spectrogram/waveform/SSTV, PDF/OLE2/NBT/.git/.DS_Store inspector, polyglot carver, XOR unmasker & plotter tool.
- action "inspect" (default):
  - **PNG / APNG / JPEG / BMP / GIF**: PNG CRC32 dimension recovery, **Animated PNG (\`APNG\`: \`acTL\`/\`fcTL\`/\`fdAT\`) hidden-frame PNG reconstruction (\`out_dir\`/\`repair_out\`), \`fdAT\` pixel LSB & frame-delay timing stego**, raw-pixel FAT12/NTFS/ext2 detection, column/row shift detection, RGB/RGBA LSB; **JPEG (\`FF D8 FF\`)** SOF geometry, \`COM\`/\`XMP\`/\`8BIM\` metadata, **EXIF TIFF tag & embedded secondary EXIF JPEG thumbnail carver (\`repair_out\`/\`out_dir\`)**, and post-EOI data; **GIF87a/GIF89a** multi-frame LZW decoding, **frame-delay timing binary/Morse stego**, and 1×1 luminance bitstreams!
  - **WAV**: extracts 8/16-bit PCM LSB payloads AND automatically decodes CW/beep audio Morse & DTMF touch-tones.
  - **PDF, OLE2 (.doc/.xls), NBT (.dat), .git/index & .DS_Store**: PDF \`/FlateDecode\` invisible (\`3 Tr\`)/white/whitespace stego; OLE2 \`WordDocument\`/\`SummaryInformation\` split Base64; **Minecraft/Gzip NBT** compound strings; **\`.git/index\` (\`DIRC\`)** staged paths + SHA-1 object paths; **macOS \`.DS_Store\` (\`Bud1\`)** leaked filenames!
  - **ZIP, RAR4/RAR5, 7z & 1-Byte XOR Containers**: unmasks single/double-header pseudo-encrypted ZIPs, **RAR4/RAR5 header/entry pseudo-encryption**, inspects **7z** NextHeader/AES/CRC anomalies, AND unmasks whole-file 1-byte XORed containers via \`repair_out\`!
- action "gif_frames": decodes all animated GIF LZW frames, extracts delay/luminance bitstreams, and renders a **[Dark-Min Composite | Bright-Max Composite | Frame-XOR] + Frame Contact Sheet PNG** (\`out_png\`) to reveal split QR codes or multi-frame flags in 1 step!
- action "deshuffle": restores images scrambled by random per-column (\`axis="col"\`) or per-row (\`axis="row"\`/\`"auto"\`) cyclic pixel rolls (\`out_png\`)!
- action "barcode": jitter-tolerant & color-occlusion-proof **Code 128 (with mod-103 checksum) & Code 39** 1D barcode decoder!
- action "blind_watermark": 2D-FFT frequency-domain & dual-image (\`path\`+\`path2\`, CPython MT19937 \`seed\`) blind watermark analyzer (\`out_png\`).
- action "spectrogram": renders adaptive-contrast STFT spectrogram PNG (\`out_png\`, optional \`min_hz\`/\`max_hz\`/\`zoom_tiles\`).
- action "waveform": renders WAV amplitude waveform PNG (\`out_png\`) AND decodes square-wave / OOK / Manchester bitstreams.
- action "sstv": pure-Node Hilbert-analytic SSTV image decoder (Robot36/72, Martin1/2, Scottie1/2, PD120 → \`out_png\` + companion \`.raw_lines.png\`!).
- action "pdf_stego": dedicated deep PDF steganography audit.
- action "polyglot": carves embedded ZIP/PNG/RAR/7z/PDF/GZIP & JPEG EOI/\`8BIM\` blocks (\`out_dir\`).
- action "stroke_render": renders 2D \`(x, y)\`, G-code (\`G0/G1\`), or SVG \`M/L\` strokes (\`out_png\`).`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['inspect', 'gif_frames', 'deshuffle', 'barcode', 'blind_watermark', 'spectrogram', 'waveform', 'sstv', 'pdf_stego', 'polyglot', 'stroke_render'], description: 'Operation mode (default: "inspect")' },
                path: { type: 'string', description: 'Path to the primary media, GIF, PDF, OLE2 .doc, NBT .dat, .git/index, .DS_Store, archive, XORed blob, polyglot, or coordinate/G-code file' },
                path2: { type: 'string', description: 'Optional second (watermarked) image path for dual-image action "blind_watermark"' },
                seed: { type: 'integer', description: 'Optional PRNG shuffle seed for dual-image action "blind_watermark" (default: 20160930)' },
                axis: { type: 'string', enum: ['auto', 'col', 'row'], description: 'Axis for action "deshuffle" (default: "auto")' },
                marker_color: { type: 'string', description: 'Optional RGB marker line color "R,G,B" (e.g. "255,0,0") for action "deshuffle"' },
                sstv_mode: { type: 'string', enum: ['auto', 'robot36', 'robot72', 'martin1', 'martin2', 'scottie1', 'scottie2', 'pd120'], description: 'Optional SSTV mode override for action "sstv" (default: "auto")' },
                repair_out: { type: 'string', description: 'Optional output file path (repaired PNG/ZIP/raw-pixels/XOR-unmasked file for inspect, or output PNG)' },
                out_png: { type: 'string', description: 'Output PNG path for "deshuffle", "barcode", "blind_watermark", "spectrogram", "waveform", "sstv", or "stroke_render"' },
                out_dir: { type: 'string', description: 'Optional directory to extract carved embedded archives for "polyglot" or "pdf_stego"' },
                min_hz: { type: 'number', description: 'Optional minimum frequency in Hz for action "spectrogram"' },
                max_hz: { type: 'number', description: 'Optional maximum frequency in Hz for action "spectrogram"' },
                zoom_tiles: { type: 'integer', description: 'Optional number of horizontal 2x zoomed spectrogram tiles (2..8) for reading small spectrogram text' },
                flip_y: { type: 'boolean', description: 'Flip Y-axis for action "stroke_render" (default true)' },
                cribs: { type: 'string', description: 'Optional comma-separated extra flag prefixes (e.g. "QCTF{,WMCTF{")' },
            },
            required: ['path'],
        },
        readOnly: input => !input?.repair_out && !input?.out_png && !input?.out_dir,
        label: (i, cwd) => `${i?.action && i.action !== 'inspect' ? `${i.action} ` : ''}${host.display(cwd, target(i, cwd))}`,
        paths: (i, cwd) => [
            target(i, cwd),
            ...(i?.path2 ? [host.resolve(cwd, String(i.path2))] : []),
            ...(i?.repair_out ? [host.resolve(cwd, String(i.repair_out))] : []),
            ...(i?.out_png ? [host.resolve(cwd, String(i.out_png))] : []),
            ...(i?.out_dir ? [host.resolve(cwd, String(i.out_dir))] : []),
        ],
        async run(input, ctx) {
            const action = String(input.action || 'inspect').toLowerCase();
            const rawPath = String(input.path ?? '').trim();
            const resolved = host?.kind !== 'ssh'
                ? resolveWorkspaceFile(ctx.cwd, rawPath)
                : { path: target(input, ctx.cwd), resolvedFromBare: false, candidates: [] };
            if (resolved.candidates.length > 1) {
                throw new Error(`File "${rawPath}" was not found directly, and multiple matches exist in subdirectories: ${resolved.candidates.slice(0, 6).join(', ')}. Pass the exact relative path.`);
            }
            const abs = resolved.path;
            const st = await host.stat(abs);
            if (!st && resolved.siblings?.length)
                throw new Error(`File not found: ${abs}. Existing entries in ${path.dirname(abs)}: ${resolved.siblings.join(', ')}.`);
            if (!st || st.isDir)
                throw new Error(`Not a regular file: ${abs}`);
            if (st.size > 64 * 1024 * 1024)
                throw new Error(`File exceeds 64 MB limit for StegoMedia (${st.size} bytes).`);
            let buf = await host.readFile(abs);
            const repairOut = input.repair_out ? host.resolve(ctx.cwd, String(input.repair_out)) : '';
            const outPng = input.out_png ? host.resolve(ctx.cwd, String(input.out_png)) : repairOut;
            const outDir = input.out_dir ? host.resolve(ctx.cwd, String(input.out_dir)) : '';
            const extraCribs = input.cribs ? String(input.cribs).split(',').map(s => s.trim()).filter(Boolean) : [];
            const shown = host.display(ctx.cwd, abs);

            let unwrappedFromZip = '';
            if ((action === 'spectrogram' || action === 'waveform' || action === 'sstv') && buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
                const zw = unwrapWavFromZip(buf);
                if (zw?.wavBuf) {
                    buf = zw.wavBuf;
                    unwrappedFromZip = zw.entryName;
                }
                else {
                    const entryHint = zw?.allEntries?.length ? ` (${zw.allEntries.length} entries: ${zw.allEntries.slice(0, 8).join(', ')})` : '';
                    throw new Error(`"${shown}" is a ZIP archive${entryHint}${zw?.encrypted ? ' [encrypted]' : ''}, not a raw WAV file, and contains no directly extractable PCM WAV stream. Extract/decrypt the archive first (and convert MP3/FLAC/OGG to WAV with ffmpeg if needed).`);
                }
            }

            if (action === 'gif_frames') {
                const pngTarget = outPng || path.join(path.dirname(abs), `${path.basename(abs, path.extname(abs))}.gif_montage.png`);
                const gif = analyzeGif(buf, { outPng: pngTarget, extraCribs });
                return {
                    content: JSON.stringify(gif, null, 2),
                    display: `🎞️ GIF 多帧合成 (${gif.frameCount} 帧) · ${gif.flags.length ? `命中 ${gif.flags[0]}` : `${gif.dimensions.width}×${gif.dimensions.height}`}`,
                };
            }
            if (action === 'deshuffle') {
                const pngTarget = outPng || path.join(path.dirname(abs), `${path.basename(abs, path.extname(abs))}.aligned.png`);
                const dsh = deshuffleImage(buf, { outPng: pngTarget, axis: input.axis || 'auto', markerColor: input.marker_color || '' });
                return {
                    content: JSON.stringify(dsh, null, 2),
                    display: `🧩 图像移位还原 (${dsh.axis}/${dsh.method}) · ${dsh.dimensions.width}×${dsh.dimensions.height}`,
                };
            }
            if (action === 'barcode') {
                const bc = decode1dBarcode(buf, { outPng, extraCribs });
                return {
                    content: JSON.stringify(bc, null, 2),
                    display: `📊 条码解码 · ${bc.decoded ? `${bc.decoded.symbology}: ${bc.decoded.text.slice(0, 32)}` : '未命中'}`,
                };
            }
            if (action === 'blind_watermark') {
                const buf2 = input.path2 ? await host.readFile(host.resolve(ctx.cwd, String(input.path2))) : null;
                const pngTarget = outPng || path.join(path.dirname(abs), `${path.basename(abs, path.extname(abs))}.bwm.png`);
                const bwm = analyzeBlindWatermark(buf, { buf2, outPng: pngTarget, seed: input.seed ?? 20160930 });
                return {
                    content: JSON.stringify(bwm, null, 2),
                    display: `🔍 盲水印 · ${bwm.outputDimensions.width}×${bwm.outputDimensions.height}`,
                };
            }
            if (action === 'spectrogram') {
                const pngTarget = outPng || path.join(path.dirname(abs), `${path.basename(abs, path.extname(abs))}.spectrogram.png`);
                const spec = renderWavSpectrogram(buf, { outPng: pngTarget, minHz: input.min_hz, maxHz: input.max_hz, zoomTiles: input.zoom_tiles });
                if (unwrappedFromZip) spec.unwrappedFromZip = unwrappedFromZip;
                return {
                    content: JSON.stringify(spec, null, 2),
                    display: `🎵 频谱图${unwrappedFromZip ? ` (${unwrappedFromZip})` : ''} · ${spec.dimensions.width}×${spec.dimensions.height}${spec.tilePngs?.length ? ` (+${spec.tilePngs.length} 放大切片)` : ''}`,
                };
            }
            if (action === 'waveform') {
                const pngTarget = outPng || path.join(path.dirname(abs), `${path.basename(abs, path.extname(abs))}.waveform.png`);
                const wf = renderWavWaveform(buf, { outPng: pngTarget, extraCribs });
                if (unwrappedFromZip) wf.unwrappedFromZip = unwrappedFromZip;
                return {
                    content: JSON.stringify(wf, null, 2),
                    display: `📈 波形分析${unwrappedFromZip ? ` (${unwrappedFromZip})` : ''} · ${wf.flags.length ? `命中 ${wf.flags[0]}` : `${wf.decodedCandidates.length} 组候选`}`,
                };
            }
            if (action === 'sstv') {
                const pngTarget = outPng || path.join(path.dirname(abs), `${path.basename(abs, path.extname(abs))}.sstv.png`);
                const sstv = decodeWavSstv(buf, { outPng: pngTarget, mode: input.sstv_mode || 'auto' });
                if (unwrappedFromZip) sstv.unwrappedFromZip = unwrappedFromZip;
                return {
                    content: JSON.stringify(sstv, null, 2),
                    display: `📺 SSTV (${sstv.mode}) · ${sstv.dimensions.width}×${sstv.dimensions.height}`,
                };
            }
            if (action === 'pdf_stego') {
                const pdf = analyzePdfStego(buf, { outDir, extraCribs });
                return {
                    content: JSON.stringify(pdf, null, 2),
                    display: `📄 PDF 隐写 · ${pdf.flags.length ? `${pdf.flags.length} flag` : `${pdf.findings.length} 处线索`}`,
                };
            }
            if (action === 'polyglot') {
                const poly = carvePolyglot(buf, { outDir, extraCribs });
                return {
                    content: JSON.stringify(poly, null, 2),
                    display: `🧩 Polyglot · ${poly.carvedFiles.length ? `剥离 ${poly.carvedFiles.length} 个` : `${poly.findings.length} 处特征`}`,
                };
            }
            if (action === 'stroke_render') {
                const pngTarget = outPng || path.join(path.dirname(abs), `${path.basename(abs, path.extname(abs))}.strokes.png`);
                const plot = renderStrokePath(buf.toString('utf8'), { outPng: pngTarget, flipY: input.flip_y !== false });
                return {
                    content: JSON.stringify(plot, null, 2),
                    display: `✏️ 轨迹图 · ${plot.segmentCount} 段`,
                };
            }

            const res = analyzeStegoMedia(buf, { filePath: abs, repairOut, outDir, extraCribs });
            if (res.format === 'JPEG' && outDir && res.trailingBytes > 0) {
                try {
                    const poly = carvePolyglot(buf, { outDir, extraCribs });
                    for (const f of poly.flags ?? []) {
                        if (!res.flags.includes(f)) res.flags.push(f);
                    }
                }
                catch { }
            }
            const badge = res.flags.length
                ? `${res.format} · ${res.flags.length} flag`
                : res.repairedFile
                    ? `${res.format} · 已生成修复副本`
                    : res.anomalies.length
                        ? `${res.format} · ${res.anomalies.length} 处异常`
                        : `${res.format} · 无隐写异常`;
            return {
                content: formatStegoReport(res, shown),
                display: `🖼️ ${badge}`,
            };
        },
    };
}
