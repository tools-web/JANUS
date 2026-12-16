// Offline recovery of a single provider-rejected image. Never read a path,
// fetch a URL, or run commands from an error message or from an image block.
import { imageSize, inspectImageIntegrity, MAX_IMAGE_B64, MAX_IMAGE_EDGE, MAX_IMAGE_RAW, reencodeImage } from './image-fit.js';
import { repairWithHelper } from './image-helper.js';

const omitted = () => ({ type: 'text', text: '[This image could not be decoded by the model. Do not assume its contents or repeat actions already recorded in the tool result.]' });
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex');

function imageBytes(source) {
    const raw = source?.type === 'url' ? source.url : source?.data;
    if (typeof raw !== 'string' || !raw || raw.length > MAX_IMAGE_B64 + 128) return null;
    const prefix = raw.match(/^data:image\/[a-z0-9.+-]{1,32};base64,/i)?.[0];
    if (!prefix && source.type !== 'base64') return null;
    const b64 = raw.slice(prefix?.length ?? 0).replace(/[\r\n\t ]+/g, '');
    if (!b64 || b64.length > MAX_IMAGE_B64 || !/^[a-z0-9+/]+={0,2}$/i.test(b64)) return null;
    const bytes = Buffer.from(b64, 'base64');
    return bytes.toString('base64').replace(/=+$/, '') === b64.replace(/=+$/, '') ? bytes : null;
}

function inspect(bytes, output = false) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 16 ||
        bytes.length > (output ? MAX_IMAGE_RAW : MAX_IMAGE_B64 * 0.75)) return null;
    const mime = bytes.readUInt32BE(0) === 0x89504e47 ? 'image/png' :
        bytes.readUInt16BE(0) === 0xffd8 ? 'image/jpeg' : null;
    if (!mime) return null;
    const size = imageSize(bytes);
    if (!size?.width || !size.height || size.width * size.height > 16_000_000 ||
        Math.max(size.width, size.height) > (output ? MAX_IMAGE_EDGE : 8192)) return null;
    // Limit inflation even when tiny declared dimensions hide a huge compressed stream.
    // Eight bytes per pixel covers RGBA16, with room for the seven Adam7 passes.
    const maxInflated = 8 * size.width * size.height + 14 * size.height;
    let check = inspectImageIntegrity(bytes, mime, maxInflated);
    // A damaged chunk checksum can leave a perfectly valid zlib stream.
    // Fix only this checksum on a copy. The full parser still verifies the
    // independent zlib checksum, pixel length, other chunks and decode budget.
    if (!output && check.idatChecksum) {
        const candidate = Buffer.from(bytes);
        candidate.writeUInt32BE(check.idatChecksum.expected, check.idatChecksum.offset);
        check = inspectImageIntegrity(candidate, mime, maxInflated);
        if (!check.ok) return null;
        bytes = candidate;
    }
    // A missing PNG end marker is recoverable only if all pixel data is still intact.
    if (!output && !check.ok && check.reason === 'truncated PNG missing IEND chunk' &&
        bytes.length + pngEnd.length <= MAX_IMAGE_B64 * 0.75) {
        bytes = Buffer.concat([bytes, pngEnd]);
        check = inspectImageIntegrity(bytes, mime, maxInflated);
    }
    if (!check.ok || check.width !== size.width || check.height !== size.height) return null;
    return { bytes: check.cleanSlice ?? bytes, mime, ...size };
}

export async function repairImageBlock(block, { encode = reencodeImage, helper = repairWithHelper, signal } = {}) {
    signal?.throwIfAborted();
    const source = block?.source;
    const input = inspect(imageBytes(source));
    if (!input) return null;
    const normalized = output => {
        if (!output) return null;
        const data = output.bytes.toString('base64');
        if (source.type === 'base64' && source.media_type === output.mime && source.data === data) return null;
        return { ...block, source: { type: 'base64', media_type: output.mime, data } };
    };
    // A changed format label, data URI prefix, or container suffix can be
    // corrected losslessly. Prefer keeping those bytes over a lossy conversion.
    const fixed = input.bytes.length <= MAX_IMAGE_RAW && Math.max(input.width, input.height) <= MAX_IMAGE_EDGE && normalized(input);
    if (fixed) return { block: fixed, method: 'normalize' };
    for (const method of ['native', 'helper']) {
        signal?.throwIfAborted();
        let result;
        try {
            result = method === 'native' ? (await encode(input.bytes, input.mime))?.data : await helper(input.bytes, signal);
        } catch { /* A missing decoder should not stop a text conversation. */ }
        signal?.throwIfAborted();
        const rebuilt = normalized(inspect(result, true));
        if (rebuilt) return { block: rebuilt, method };
    }
    return null;
}

// Provider paths can use dot or bracket indices. Never scan or interpret the
// model's text, tool arguments, URLs, filesystem metadata or unrelated fields.
function* images(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (!Array.isArray(message?.content)) continue;
        for (let j = message.content.length - 1; j >= 0; j--) {
            const outer = message.content[j];
            if (outer?.type === 'image') yield { i, j, message, image: outer };
            if (outer?.type !== 'tool_result' || !Array.isArray(outer.content)) continue;
            for (let k = outer.content.length - 1; k >= 0; k--) {
                if (outer.content[k]?.type === 'image') yield { i, j, k, message, image: outer.content[k] };
            }
        }
    }
}

function locate(messages, error) {
    if (!Array.isArray(messages)) return null;
    const path = String(error ?? '').slice(0, 2048).replace(/\[(\d+)\]/g, '.$1')
        .match(/\bmessages\.(\d+)(?:\.content\.(\d+)(?:\.content\.(\d+))?)?/i);
    const [mi, bi, xi] = [1, 2, 3].map(i => path?.[i] !== undefined ? Number(path[i]) : undefined);
    let best, bestScore = -1;
    for (const candidate of images(messages)) {
        const { i, j, k, image } = candidate;
        if (i === mi && j === bi && k === xi) return candidate;
        // System or tool messages may shift indices. Prefer a visible defect
        // over discarding an unrelated screenshot, without decoding every image.
        const { media_type, data } = image.source ?? {};
        const suspect = typeof data === 'string' && (data.length < 24 || data.startsWith('data:') ||
            (media_type === 'image/png' && !data.startsWith('iVBORw0KGgo')) ||
            (media_type === 'image/jpeg' && !data.startsWith('/9j/')));
        const score = (i === mi ? j === bi ? 4 : 2 : 0) + Number(suspect);
        if (score > bestScore) {
            best = candidate;
            bestScore = score;
        }
    }
    return best;
}

function replace(messages, target, replacement) {
    const { i, j, k, message, image } = target;
    if (messages[i] !== message) return false;
    const content = message.content.slice();
    const original = content[j];
    if (k === undefined) {
        if (original !== image) return false;
        content[j] = replacement;
    } else {
        if (original?.content?.[k] !== image) return false;
        const inner = original.content.slice();
        inner[k] = replacement;
        content[j] = { ...original, content: inner };
    }
    messages[i] = { ...message, content };
    return true;
}

export function stripCorruptImagesFromMessages(messages, error = '') {
    const target = locate(messages, error);
    return target && replace(messages, target, omitted()) ? 1 : 0;
}

export async function recoverRejectedImage(messages, error, repaired, options) {
    const target = locate(messages, error);
    if (!target) return null;
    // A second rejection of this same block must never dispatch the codec again.
    const result = repaired.has(target.image) ? null : await repairImageBlock(target.image, options);
    options?.signal?.throwIfAborted();
    if (!replace(messages, target, result?.block ?? omitted())) return null;
    if (result) repaired.add(result.block);
    return result?.method ?? 'omit';
}
