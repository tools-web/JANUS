// 0.99.34：桌面端的缩图实现（Electron nativeImage，能解 PNG / JPEG，Windows 上还有 BMP / ICO）。
// 长边缩到 maxEdge；原来是 PNG 且放得下就还是 PNG（截图文字更清楚），否则转 JPEG 逐级降质量。
import { nativeImage } from 'electron';

export function nativeImageFitter(buf, mediaType, { maxEdge, maxBytes }) {
    let img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty())
        return null; // GIF / WebP 等解不了：交回去按原图处理
    const { width, height } = img.getSize();
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    if (scale < 1)
        img = img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' });
    if (mediaType === 'image/png') {
        const png = img.toPNG();
        if (png.length <= maxBytes)
            return { data: png, mediaType: 'image/png' };
    }
    for (const q of [88, 78, 65, 50]) {
        const jpg = img.toJPEG(q);
        if (jpg.length <= maxBytes)
            return { data: jpg, mediaType: 'image/jpeg' };
    }
    return null;
}
