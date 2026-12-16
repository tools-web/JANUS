import { imageDimensions } from '../../src/ocr.js';
import { recognizeText } from '../../src/local-ocr.js';

const MAX_ATTACHMENT = 5 * 1024 * 1024;

// A partial, empty or out-of-bounds request must never turn into a full display read.
export function readingArea(region, frame) {
    if (region === undefined) return null;
    const { x, y, width, height } = region ?? {};
    if (![x, y, width, height].every(Number.isSafeInteger) ||
        x < 0 || y < 0 || width < 1 || height < 1 ||
        x + width > frame.outW || y + height > frame.outH)
        throw new Error('文字识别区域无效。请按目标屏幕的截图坐标提供完整的 x、y、width 和 height。');
    return { x, y, width, height };
}

// Scale a region in screenshot coordinates inwards, never into a neighbouring line.
export function readingImage(image, area, frame) {
    if (!area) return image;
    const { width, height } = image.getSize();
    const left = Math.ceil(area.x * width / frame.outW);
    const top = Math.ceil(area.y * height / frame.outH);
    const w = Math.floor((area.x + area.width) * width / frame.outW) - left;
    const h = Math.floor((area.y + area.height) * height / frame.outH) - top;
    if (w < 1 || h < 1) throw new Error('识别区域太小，请放大。');
    const crop = image.crop({ x: left, y: top, width: w, height: h });
    const actual = crop.getSize();
    if (actual.width !== w || actual.height !== h) throw new Error('裁切范围不匹配，已停止文字识别。');
    return crop;
}

export function ocrBitmap(image) {
    const { width, height } = image.getSize();
    if (!(width > 0 && height > 0)) throw new Error('图片为空，无法提取文字。');
    const scale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(8_000_000 / (width * height)));
    const scaled = factor => image.resize({ width: Math.max(1, Math.floor(width * factor)),
        height: Math.max(1, Math.floor(height * factor)), quality: 'best' });
    const png = (scale < 1 ? scaled(scale) : image).toPNG();
    if (png.length <= 8 * 1024 * 1024) return png;
    return scaled(Math.min(scale, Math.sqrt(1_900_000 / (width * height)))).toPNG();
}

// Attachment IPC only accepts an in-memory image. No path, URL, shell or capture.
let busy = false;
export async function extractAttachmentText(image, nativeImage, recognize = recognizeText) {
    if (busy) throw new Error('正在提取另一张图片的文字，请稍后再试。');
    const { data, media_type } = image ?? {};
    if (!['image/png', 'image/jpeg'].includes(media_type) || !data || typeof data !== 'string' ||
        data.length > 4 * Math.ceil(MAX_ATTACHMENT / 3))
        throw new Error('请选用 5 MB 以内的 PNG 或 JPEG 图片。');
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > MAX_ATTACHMENT || bytes.toString('base64') !== data)
        throw new Error('图片数据不完整，请重新添加。');
    let png;
    try {
        const size = imageDimensions(bytes);
        if (media_type !== 'image/' + size.type) throw new Error();
        const decoded = nativeImage.createFromBuffer(bytes);
        const actual = decoded.getSize();
        if (actual.width !== size.width || actual.height !== size.height) throw new Error();
        png = ocrBitmap(decoded);
    } catch {
        throw new Error('图片无法解码或超过 1600 万像素，请裁剪后重试。');
    }
    busy = true;
    try { return await recognize(png); }
    finally { busy = false; }
}
