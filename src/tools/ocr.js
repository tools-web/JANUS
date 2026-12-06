import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { createOcrBackend, formatOcrResult } from '../ocr.js';
import { resolveWorkspaceFile } from './fsutil.js';

function sleepAbortable(ms, signal) {
    if (signal?.aborted)
        return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

const filePathOf = input => String(input?.file_path ?? '').trim();
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
async function stableSource(pathname) {
    const before = await fs.stat(pathname), bytes = await fs.readFile(pathname), after = await fs.stat(pathname);
    const digest = sha256(bytes), modified = new Date(before.mtimeMs).toISOString();
    if (!before.isFile() || !after.isFile() || before.size !== bytes.length || after.size !== before.size || after.mtimeMs !== before.mtimeMs || digest.length !== 64)
        throw Object.assign(new Error('OCR evidence not saved: source changed while its identity was checked'), { code: 'OCR_SOURCE_CHANGED' });
    return { bytes, sha256: digest, size: bytes.length, modified };
}
async function persistOcrResult(result, input, ctx) {
    if (!ctx.evidenceStore) return null;
    try {
        const current = await stableSource(result.source);
        if (current.sha256 !== result.originalSha256 || current.size !== result.sourceStat.size || current.modified !== result.sourceStat.modified || result.verifiedSha256 !== current.sha256)
            throw Object.assign(new Error('OCR evidence not saved: original no longer matches the analyzed bytes'), { code: 'OCR_SOURCE_CHANGED' });
        const analyzedAt = new Date().toISOString();
        const parameters = { file_path: input.file_path, pages: input.pages ?? null, languages: input.languages ?? null, rotation: input.rotation ?? 0, region: input.region ?? null };
        const record = {
            schemaVersion: 'solo-file-evidence/v1',
            source: { path: result.source, filename: path.basename(result.source), host: 'local', hostId: 'local', origin: 'File supplied to the OcrRead tool', original: true,
                timestampTimezone: 'UTC', originalEventTimezone: 'unknown', size: current.size, modified: current.modified, sha256: current.sha256 },
            analysis: { tool: 'Solo local OCR', toolVersion: `solo/0.58.0:ocr/${result.engineVersion}`, runtimeVersion: process.version,
                parameters, method: 'Local OCR over bounded original copy; per-page language, region, rotation, word boxes and engine confidence recorded in the derived JSON.',
                engine: result.engine, engineVersion: result.engineVersion, pageCount: result.totalPages,
                pages: result.pages.map(p => ({ page: p.page, language: p.language, region: p.region, rotation: p.rotation, confidence: p.confidence,
                    confidenceSource: p.confidenceSource, requiresReview: p.requiresReview, wordCount: p.words.length, textLength: p.text.length })),
                analyzedAt, readOnly: true, contentExecuted: false, archivesExtracted: false },
            findings: result.pages.map(p => ({ category: 'observation', text: `OCR page ${p.page}: ${p.words.length} word boxes; confidence ${p.confidence === null ? 'unknown' : p.confidence.toFixed(1) + '/100'}; ${p.requiresReview ? 'manual review required' : 'no low-confidence threshold triggered'}.`, location: { artifact: 'OCR result JSON, page ' + p.page } })),
            integrity: { verifiedUnchangedAfterAnalysis: true, verification: { method: 'SHA-256, byte size and modification timestamp compared before and after OCR; source re-read before evidence commit',
                before: { sha256: current.sha256, size: current.size, modified: current.modified }, after: { sha256: current.sha256, size: current.size, modified: current.modified } } },
        };
        const inspection = await ctx.evidenceStore.appendInspection(record, { signal: ctx.signal });
        const currentAfter = await stableSource(result.source);
        if (currentAfter.sha256 !== current.sha256 || currentAfter.size !== current.size || currentAfter.modified !== current.modified)
            throw Object.assign(new Error('OCR result not returned: original changed during evidence persistence'), { code: 'OCR_SOURCE_CHANGED' });
        const { artifactDir, diagnostics, ...persistable } = result;
        persistable.pages = result.pages.map(({ image, ...page }) => page);
        const derivedBytes = Buffer.from(JSON.stringify(persistable, null, 2));
        const derived = await ctx.evidenceStore.appendDerived({ bytes: derivedBytes, filename: `${path.basename(result.source)}.ocr.json`, parents: [inspection.id],
            origin: { path: result.source, host: 'local', hostId: 'local', sha256: current.sha256, size: current.size, modified: current.modified, verifiedUnchangedAfterRead: true },
            tool: { name: 'Solo local OCR', version: result.engineVersion, parameters } }, { signal: ctx.signal });
        return { inspectionId: inspection.id, inspectionHash: inspection.hash, derivedId: derived.id, derivedHash: derived.hash };
    } catch (error) {
        throw Object.assign(new Error(`OCR finished but persistent evidence could not be verified; no OCR result was returned (${error.message})`), { code: 'OCR_EVIDENCE_PERSISTENCE_FAILED', cause: error, artifactDir: result.artifactDir });
    }
}
/** Original-file reads follow Agent.permit; only a trusted backend chooses the internal artifact root. */
export function makeOcrTool({ backend = createOcrBackend(), busyRetryMs = 250, busyWaitMaxMs = 25_000 } = {}) {
    return {
        name: 'OcrRead',
        description: `Read text from a local PNG/JPEG/BMP image or scanned PDF using an already-installed OCR engine. No uploads or engine installation. Use for scans or precise image text; ordinary image inputs can still use model vision.
Returns source SHA-256, page/language/region, recognized words and bounding boxes, numerical confidence only if the engine provides it, and manual-review warnings. It verifies the original's hash after processing. Only derived snapshots/rendered pages/results are written to an application-owned temporary folder.
At most 50 MiB per source, 24 MiB per image, 16 million pixels, 10 selected pages, 80,000 text characters, 120 seconds and 2 concurrent jobs. Default PDF selection is the first 3 pages; request additional page numbers explicitly. PDF rendering uses installed pdftoppm/pdfinfo or Windows native PDF support. Windows native OCR confidence is unknown and always requires human checking.`,
        schema: { type: 'object', properties: {
            file_path: { type: 'string', description: 'Local original file path; network paths are rejected' },
            pages: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1, maxItems: 10, description: 'Unique 1-based page numbers, up to 10; default first 3 PDF pages' },
            languages: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3, description: 'Installed languages, e.g. zh-Hans-CN or en-US (chi_sim/eng aliases accepted); Windows uses the first' },
            rotation: { type: 'integer', enum: [0, 90, 180, 270], description: 'Explicit clockwise correction after cropping, default 0' },
            region: { type: 'object', properties: { x: { type: 'integer', minimum: 0 }, y: { type: 'integer', minimum: 0 }, width: { type: 'integer', minimum: 1 }, height: { type: 'integer', minimum: 1 } }, required: ['x', 'y', 'width', 'height'], additionalProperties: false, description: 'Crop in original image pixels, or the PDF page rendered to a 2400-pixel bounding box, before rotation' },
        }, required: ['file_path'], additionalProperties: false },
        readOnly: true,
        label: input => `OCR ${path.basename(filePathOf(input))}`,
        ruleArg: filePathOf,
        paths: (input, cwd) => [path.resolve(cwd, filePathOf(input))],
        async analyze(input, ctx = {}) {
            const rawPath = filePathOf(input);
            if (!rawPath) throw new Error('file_path is required');
            if (Object.keys(input).some(key => !['file_path', 'pages', 'languages', 'rotation', 'region'].includes(key))) throw new Error('Unknown OCR input option');
            const cwd = ctx.cwd ?? process.cwd();
            const resolved = resolveWorkspaceFile(cwd, rawPath);
            if (resolved.candidates.length > 1)
                throw new Error(`File "${rawPath}" was not in working root, and multiple matches exist in subdirectories: ${resolved.candidates.slice(0, 6).join(', ')}. Pass the exact relative path.`);
            const target = resolved.path;
            const opts = { pages: input.pages, languages: input.languages, rotation: input.rotation, region: input.region, signal: ctx.signal };
            // 2.6.59：多路子 Agent 并行调 OcrRead 超过 2 并发时礼貌排队等待槽位释放（支持取消信号），不再直接抛 OCR_BUSY 失败
            const deadline = Date.now() + Math.max(0, busyWaitMaxMs);
            let wait = Math.max(10, busyRetryMs);
            for (;;) {
                try {
                    return await backend.recognize(target, opts);
                }
                catch (err) {
                    if (err?.code !== 'OCR_BUSY' || ctx.signal?.aborted || Date.now() >= deadline)
                        throw err;
                    const jitter = Math.round(wait * (0.8 + Math.random() * 0.4));
                    await sleepAbortable(Math.min(jitter, Math.max(10, deadline - Date.now())), ctx.signal);
                    wait = Math.min(1000, Math.round(wait * 1.5));
                }
            }
        },
        async run(input, ctx) {
            const result = await this.analyze(input, ctx);
            if (!result.unchanged || !result.originalSha256 || result.originalSha256 !== result.verifiedSha256) throw new Error('OCR result does not verify unchanged original bytes');
            const evidence = await persistOcrResult(result, input, ctx ?? {});
            const persistence = evidence ? `\n\nEvidence persistence: saved and reopened; inspection ${evidence.inspectionId} (${evidence.inspectionHash}); OCR result ${evidence.derivedId} (${evidence.derivedHash}).` : '\n\nEvidence persistence: unavailable in this tool context; OCR result has not been saved.';
            return { content: formatOcrResult(result) + persistence, display: `OCR · ${result.pages.length} 页${result.status === 'no_text' ? ' · 未识别到文字' : ''}` };
        },
    };
}

export function makeOcrLocalTools({ hostKind = 'local', backend } = {}) {
    return hostKind === 'local' ? [makeOcrTool({ backend })] : [];
}
