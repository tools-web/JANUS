import path from 'node:path';
import { decodeText } from '../../src/tools/files.js';
import { imageType } from '../../src/tools/fsutil.js';
import { pdfToText } from '../../src/pdf.js';
import { isOffice, notebookToText, officeToText } from '../../src/office.js';
import { formatFileInspection, inspectFileBuffer } from '../../src/file-analysis.js';
import { fitImage, fitNote } from '../../src/image-fit.js';

function checkCancelled(signal) {
    if (signal?.aborted)
        throw new DOMException('附件分析已取消', 'AbortError');
}

export async function attachmentBlocks(l, att, { signal, analyzeWithWsl } = {}) {
    const checked = async operation => {
        checkCancelled(signal);
        const result = await operation();
        checkCancelled(signal);
        return result;
    };
    try {
        return await checked(() => readAttachmentBlocks(l, att, { signal, analyzeWithWsl, checked }));
    }
    catch (error) {
        checkCancelled(signal);
        if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR')
            throw error;
        return [{ type: 'text', text: `[无法读取附件：${path.basename(String(att?.path ?? att?.name ?? '文件'))}：${String(error?.message ?? error)}]` }];
    }
}

async function readAttachmentBlocks(l, att, { signal, analyzeWithWsl, checked }) {
    const raw = String(att.path);
    const abs = l.host.resolve(l.cwd, raw);
    const shown = l.host.display(l.cwd, abs);
    const st = await checked(() => l.host.stat(abs));
    if (!st)
        return [{ type: 'text', text: `[无法读取附件：${path.basename(raw)}]` }];
    if (st.isDir) {
        const names = (await checked(() => l.host.readdir(abs))).slice(0, 300).map(e => `${e.name}${e.isDir ? '/' : ''}`);
        return [{ type: 'text', text: `<directory path="${shown}">\n${names.join('\n')}\n</directory>` }];
    }
    const ext = path.extname(raw).toLowerCase();
    const img = imageType(raw);
    const maxImage = 40 * 1024 * 1024; // 0.99.34：大图先缩再发（以前 ≤5MB 原样发，超过 Claude 的 base64 5MB 上限会 400，而且留在历史里次次被拒）
    const maxOffice = 50 * 1024 * 1024;
    const maxPdf = 100 * 1024 * 1024;
    const maxInspect = 100 * 1024 * 1024;
    if (img && st.size <= maxImage) {
        const raw = await checked(() => l.host.readFile(abs));
        const fit = await fitImage(raw, img);
        if (fit.error)
            return [{ type: 'text', text: `[Image: ${shown} — not attached: ${fit.error}. Crop or shrink it, or use OcrRead on the file.]` }];
        return [
            { type: 'text', text: `[Image: ${shown}${fitNote(fit)}]` },
            { type: 'image', source: { type: 'base64', media_type: fit.mediaType, data: fit.data.toString('base64') } },
        ];
    }
    if (/\.pdf$/i.test(ext) && st.size <= maxPdf) {
        const data = await checked(() => l.host.readFile(abs));
        const result = await checked(() => pdfToText(data, { file: shown, maxChars: 40_000 }));
        return [{ type: 'text', text: `<file path="${shown}">\n${result.content}\n</file>` }];
    }
    if ((isOffice(raw) || ext === '.ipynb') && st.size <= maxOffice) {
        const data = await checked(() => l.host.readFile(abs));
        const result = isOffice(raw) ? officeToText(data, shown, 40_000) : notebookToText(data.toString('utf8'), shown, 40_000);
        return [{ type: 'text', text: `<file path="${shown}">\n${result.content}\n</file>` }];
    }
    if (st.size <= 256 * 1024) {
        const decoded = decodeText(await checked(() => l.host.readFile(abs)));
        if (decoded) {
            l.agent.readState.set(abs, st.mtimeMs);
            return [{ type: 'text', text: `<file path="${shown}">\n${decoded.text}\n</file>` }];
        }
    }
    if (st.size <= maxInspect) {
        const data = await checked(() => l.host.readFile(abs));
        const info = inspectFileBuffer(data, raw);
        let report = formatFileInspection(info);
        if (info.type === 'Unknown binary file' && typeof analyzeWithWsl === 'function') {
            try {
                const analysis = await checked(() => analyzeWithWsl(abs, data, signal));
                if (!analysis) {
                    report += '\n\nUbuntu WSL analysis was skipped because permission was not granted.';
                }
                else if (analysis.sha256 === info.sha256) {
                    const fields = [
                        ['Detected by', 'Ubuntu WSL (read-only)'],
                        ['Linux-side type', analysis.kind],
                        ['MIME hint', analysis.mime],
                        ['WSL SHA-256', analysis.sha256],
                    ].filter(([, value]) => value !== undefined && value !== '');
                    if (analysis.preview)
                        fields.push(['Linux-side text preview', String(analysis.preview).slice(0, 4096)]);
                    report += `\n\n${fields.map(([label, value]) => `${label}: ${value}`).join('\n')}`;
                }
                else if (analysis)
                    report += '\n\nWSL fallback was discarded because the source hash changed during analysis.';
            }
            catch (error) {
                if (error?.name === 'AbortError' || /取消/.test(String(error?.message ?? error)))
                    throw error;
                report += `\n\nUbuntu WSL analysis unavailable: ${String(error?.message ?? error)}. Windows-side read-only inspection is shown above.`;
            }
        }
        return [{ type: 'text', text: `<file path="${shown}">\n${report}\n</file>` }];
    }
    return [{ type: 'text', text: `[${shown} is too large to attach (${st.size} bytes) — use Read with offset/limit.]` }];
}
