import path from 'node:path';
import { createHash } from 'node:crypto';
import { HUMAN_OCR_TOOL } from './evidence-store.js';

export const OCR_REVIEW_LIMITS = Object.freeze({ bytes: 8 * 1024 * 1024, chars: 80_000, pages: 10, list: 100 });
const SCHEMA = 'solo-ocr-correction/v1';
const TOOL = HUMAN_OCR_TOOL;
const hash = value => createHash('sha256').update(value).digest('hex');
const isId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const originalOcr = e => e.kind === 'derived' && e.data.tool?.name === 'Solo local OCR';
const correctionOf = (e, id) => e.kind === 'derived' && e.data.tool?.name === TOOL && e.data.tool.parameters?.originalRecordId === id;
const fail = message => { throw new Error(message); };
function object(value, keys, name) {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).some(k => !keys.includes(k))) fail(`${name} 包含无效字段。`);
}
function identity(input) {
    if (!isId(input?.recordId) || !isHash(input.expectedHash)) fail('OCR 记录标识无效。');
}
function pagesOf(result) {
    if (!Number.isSafeInteger(result?.totalPages) || result.totalPages < 1 || !Array.isArray(result.pages) || !result.pages.length || result.pages.length > OCR_REVIEW_LIMITS.pages) fail('OCR 页信息无效。');
    const seen = new Set(); let chars = 0, rawChars = 0;
    return result.pages.map(p => {
        if (!Number.isSafeInteger(p?.page) || p.page < 1 || p.page > result.totalPages || seen.has(p.page)) fail('OCR 页号无效或重复。');
        seen.add(p.page);
        if (typeof p.text !== 'string' || (p.rawText !== undefined && typeof p.rawText !== 'string')) fail('OCR 文字无效。');
        chars += p.text.length; rawChars += (p.rawText ?? p.text).length;
        if (chars > OCR_REVIEW_LIMITS.chars || rawChars > OCR_REVIEW_LIMITS.chars) fail('OCR 文字超过校对上限。');
        if (typeof p.language !== 'string' || p.language.length > 128 || ![0, 90, 180, 270].includes(p.rotation)
            || !(p.confidence === null || (Number.isFinite(p.confidence) && p.confidence >= 0 && p.confidence <= 100))
            || typeof p.requiresReview !== 'boolean' || typeof p.confidenceSource !== 'string' || p.confidenceSource.length > 256) fail('OCR 识别元数据无效。');
        if (!p.region || !['x', 'y', 'width', 'height'].every(k => Number.isSafeInteger(p.region[k]) && p.region[k] >= 0) || p.region.width < 1 || p.region.height < 1) fail('OCR 区域无效。');
        return { page: p.page, recognizedText: p.text, rawText: p.rawText ?? p.text, language: p.language, region: { x: p.region.x, y: p.region.y, width: p.region.width, height: p.region.height },
            rotation: p.rotation, confidence: p.confidence, confidenceSource: p.confidenceSource, requiresReview: p.requiresReview };
    });
}
function parseOriginal(saved) {
    const { record, entries, bytes } = saved;
    if (!originalOcr(record) || record.data.parents?.length !== 1) fail('该记录不是原始 OCR 派生件。');
    const parent = entries.find(e => e.id === record.data.parents[0] && e.kind === 'inspection');
    const origin = record.data.origin, source = parent?.data.source;
    if (!parent || parent.data.analysis?.tool !== 'Solo local OCR' || origin?.hostId !== 'local' || source?.hostId !== 'local'
        || !isHash(origin.sha256) || origin.path !== source.path || origin.sha256 !== source.sha256 || origin.size !== source.size || origin.modified !== source.modified) fail('OCR 来源与父证据不一致。');
    let result;
    try { result = JSON.parse(bytes.toString('utf8')); } catch { fail('OCR 派生文件无法解析。'); }
    if (result.source !== origin.path || result.originalSha256 !== origin.sha256 || result.verifiedSha256 !== origin.sha256 || result.unchanged !== true || result.derived !== true
        || result.sourceStat?.size !== origin.size || result.sourceStat?.modified !== origin.modified) fail('OCR 派生文件的来源身份不一致。');
    return { pages: pagesOf(result), source: { filename: path.basename(source.path), sha256: source.sha256, size: source.size, modified: source.modified, inspectionId: parent.id, inspectionHash: parent.hash }, totalPages: result.totalPages };
}
function latest(entries, originalId) { return entries.filter(e => correctionOf(e, originalId)).at(-1) ?? null; }
function revisionIdentity(revision, entries, original) {
    const earlier = entries.filter(e => e.sequence < revision.sequence && correctionOf(e, original.id)).at(-1) ?? null;
    const expectedParents = earlier ? [original.id, earlier.id] : [original.id];
    if (revision.data.reviewOrigin !== 'desktop-user' || JSON.stringify(revision.data.parents) !== JSON.stringify(expectedParents)
        || revision.data.tool.parameters.originalRecordHash !== original.hash
        || revision.data.tool.parameters.previousRevisionId !== (earlier?.id ?? null)
        || ['path', 'host', 'hostId', 'sha256', 'size', 'modified'].some(key => revision.data.origin?.[key] !== original.data.origin?.[key])) fail('OCR 校订父链或人工来源无效。');
    return earlier;
}

/** Desktop-only review boundary: callers supply IDs/text, never filesystem paths or parent metadata. */
export class OcrReviewService {
    constructor({ store, sessionId }) {
        if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId) || !store || store.sessionHash !== hash(sessionId)) fail('OCR 校对会话不匹配。');
        this.store = store;
    }
    async list({ signal } = {}) {
        const state = await this.store.snapshot({ signal });
        const all = state.entries.filter(originalOcr);
        return { verified: true, total: all.length, truncated: all.length > OCR_REVIEW_LIMITS.list, items: all.slice(-OCR_REVIEW_LIMITS.list).reverse().map(e => {
            const revision = latest(state.entries, e.id);
            return { id: e.id, hash: e.hash, filename: path.basename(e.data.filename), createdAt: e.createdAt, revisionCount: state.entries.filter(r => correctionOf(r, e.id)).length,
                latestRevisionId: revision?.id ?? null };
        }) };
    }
    async read(input, { signal } = {}) {
        object(input, ['recordId', 'expectedHash'], 'OCR 读取请求'); identity(input);
        const saved = await this.store.readDerived(input.recordId, { expectedHash: input.expectedHash, maxBytes: OCR_REVIEW_LIMITS.bytes, signal });
        const parsed = parseOriginal(saved), revision = latest(saved.entries, saved.record.id);
        let correction;
        if (revision) {
            const reviewed = await this.store.readDerived(revision.id, { expectedHash: revision.hash, maxBytes: OCR_REVIEW_LIMITS.bytes, signal });
            const earlier = revisionIdentity(reviewed.record, reviewed.entries, saved.record);
            try { correction = JSON.parse(reviewed.bytes.toString('utf8')); } catch { fail('OCR 校订文件无法解析。'); }
            if (correction.schemaVersion !== SCHEMA || correction.originalRecordId !== saved.record.id || correction.originalRecordHash !== saved.record.hash
                || correction.previousRevisionId !== (earlier?.id ?? null) || correction.previousRevisionHash !== (earlier?.hash ?? null)
                || correction.review?.kind !== 'human-edit' || correction.review?.independentlyVerified !== false || correction.review?.originalRechecked !== false
                || Object.keys(parsed.source).some(key => correction.source?.[key] !== parsed.source[key])
                || correction.totalPages !== parsed.totalPages || !Array.isArray(correction.pages) || correction.pages.length !== parsed.pages.length) fail('OCR 校订来源身份不一致。');
            let count = 0;
            for (let i = 0; i < parsed.pages.length; i++) {
                const p = correction.pages[i], original = parsed.pages[i];
                if (p.page !== original.page || p.recognizedText !== original.recognizedText || p.rawText !== original.rawText || typeof p.correctedText !== 'string') fail('OCR 校订页与原始结果不一致。');
                count += p.correctedText.length;
            }
            if (count > OCR_REVIEW_LIMITS.chars) fail('OCR 校订文字超过上限。');
        }
        return { recordId: saved.record.id, recordHash: saved.record.hash, source: parsed.source, totalPages: parsed.totalPages,
            revisionId: revision?.id ?? null, revisionHash: revision?.hash ?? null, verified: true, originalRechecked: false,
            pages: parsed.pages.map((p, i) => ({ ...p, correctedText: correction?.pages[i].correctedText ?? p.recognizedText })),
            notice: '校订作为新派生件保存；原识别文本保留。来源哈希记录于 OCR 时，本次不重新读取原文件。人工校订不会改变引擎置信度，也不代表独立核实。' };
    }
    async save(input, { signal } = {}) {
        object(input, ['recordId', 'expectedHash', 'revisionId', 'revisionHash', 'pages'], 'OCR 保存请求'); identity(input);
        if (!(input.revisionId === null && input.revisionHash === null) && !(isId(input.revisionId) && isHash(input.revisionHash))) fail('OCR 校订版本标识无效。');
        const current = await this.read({ recordId: input.recordId, expectedHash: input.expectedHash }, { signal });
        if (current.revisionId !== input.revisionId || current.revisionHash !== input.revisionHash) fail('OCR 已有新校订，请重新载入后保存。');
        if (!Array.isArray(input.pages) || input.pages.length !== current.pages.length) fail('须保存全部已识别页的校订文字。');
        let total = 0;
        const pages = current.pages.map((p, i) => {
            const edit = input.pages[i]; object(edit, ['page', 'text'], 'OCR 校订页');
            if (edit.page !== p.page || typeof edit.text !== 'string' || (total += edit.text.length) > OCR_REVIEW_LIMITS.chars) fail('OCR 校订页号或文字无效。');
            return { ...p, correctedText: edit.text };
        });
        const fresh = await this.store.readDerived(input.recordId, { expectedHash: input.expectedHash, maxBytes: OCR_REVIEW_LIMITS.bytes, signal });
        parseOriginal(fresh);
        if ((latest(fresh.entries, input.recordId)?.id ?? null) !== input.revisionId) fail('OCR 已有新校订，请重新载入后保存。');
        const payload = { schemaVersion: SCHEMA, originalRecordId: input.recordId, originalRecordHash: input.expectedHash,
            previousRevisionId: input.revisionId, previousRevisionHash: input.revisionHash, source: current.source, totalPages: current.totalPages, pages,
            review: { kind: 'human-edit', savedAt: new Date().toISOString(), independentlyVerified: false, originalRechecked: false } };
        const bytes = Buffer.from(JSON.stringify(payload, null, 2));
        if (bytes.length > OCR_REVIEW_LIMITS.bytes) fail('OCR 校订文件超过上限。');
        signal?.throwIfAborted();
        const derived = await this.store.appendOcrCorrection({ bytes, filename: `${current.source.filename}.ocr-reviewed.json`, parents: input.revisionId ? [input.recordId, input.revisionId] : [input.recordId],
            origin: fresh.record.data.origin, tool: { name: TOOL, version: 'solo/0.58.0', parameters: { originalRecordId: input.recordId, originalRecordHash: input.expectedHash, previousRevisionId: input.revisionId } } },
            { signal, expectedHeadHash: fresh.headHash });
        // A successful append is not a successful delivery until the exact saved bytes reopen.
        try {
            const reopened = await this.store.readDerived(derived.id, { expectedHash: derived.hash, maxBytes: OCR_REVIEW_LIMITS.bytes, signal });
            if (!reopened.bytes.equals(bytes)) fail('OCR 校订重开内容不一致。');
            return { verified: true, recordId: derived.id, recordHash: derived.hash, originalRecordId: input.recordId, sha256: derived.data.sha256, pages: pages.length };
        } catch (error) { throw new Error(`校订可能已写入，但重开核验失败；请保留当前文字并重新载入记录（${error.message}）。`); }
    }
}
