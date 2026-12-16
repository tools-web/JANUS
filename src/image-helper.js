import { runHelper } from './bundled-helper.js';
import { imageSize, MAX_IMAGE_RAW, MAX_IMAGE_EDGE, MAX_IMAGE_B64 } from './image-fit.js';

export async function repairWithHelper(buffer, signal) {
    if (process.platform !== 'win32' || !Buffer.isBuffer(buffer) || buffer.length < 16 ||
        buffer.length > MAX_IMAGE_B64 * 0.75) return null;
    if (buffer.readUInt32BE(0) !== 0x89504e47 && buffer.readUInt16BE(0) !== 0xffd8) return null;
    const size = imageSize(buffer);
    if (!(size?.width > 0 && size.height > 0 && size.width <= 8192 && size.height <= 8192 &&
        size.width * size.height <= 16000000)) return null;
    try {
        const result = await runHelper('image', buffer, signal);
        const out = imageSize(result);
        if (result.length > MAX_IMAGE_RAW || !out?.width || !out.height ||
            Math.max(out.width, out.height) > MAX_IMAGE_EDGE) return null;
        return result;
    } catch {
        signal?.throwIfAborted();
        return null;
    }
}
