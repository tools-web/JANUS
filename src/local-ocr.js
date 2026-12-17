import { runHelper } from './bundled-helper.js';
import { inspectImageIntegrity } from './image-fit.js';

const languageTag = tag => typeof tag === 'string' && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(tag) && tag.length <= 64;

function checkCancelled(signal) {
    if (signal?.aborted)
        throw Object.assign(new Error('已取消本地文字识别。'), { name: 'AbortError' });
}

async function readResult(bytes, signal, layout = false) {
    try {
        const output = await runHelper('ocr', bytes, signal, { layout });
        checkCancelled(signal);
        return JSON.parse(output.toString('utf8'));
    } catch {
        checkCancelled(signal);
        // Never surface subprocess errors, local paths or fragments from JSON.parse.
        return null;
    }
}

// Empty stdin checks the installed engine without accessing the display.
export async function checkOcr(signal) {
    checkCancelled(signal);
    const result = await readResult(Buffer.alloc(0), signal);
    const languages = Array.isArray(result?.languages) ? result.languages.filter(languageTag) : [];
    return { available: result?.available === true && languages.length > 0, languages };
}

function validatedPng(pngBuffer) {
    if (!Buffer.isBuffer(pngBuffer) || pngBuffer.length < 33 ||
        pngBuffer.readUInt32BE(0) !== 0x89504e47 || pngBuffer.readUInt32BE(4) !== 0x0d0a1a0a)
        throw new Error('需要完整的 PNG 截图。');
    if (pngBuffer.length > 8 * 1024 * 1024)
        throw new Error('截图超过 8 MB，请缩小识别区域。');
    const width = pngBuffer.readUInt32BE(16), height = pngBuffer.readUInt32BE(20);
    if (width > 4096 || height > 4096 || width * height > 8_000_000)
        throw new Error('截图尺寸过大，请缩小识别区域。');
    const image = inspectImageIntegrity(pngBuffer, 'image/png', 64 * 1024 * 1024);
    if (!image.ok) throw new Error('截图格式异常，请重新截取 PNG 图像。');

    return { bytes: image.cleanSlice ?? pngBuffer, width, height };
}

// Windows OCR inserts spaces between individual Chinese characters.
const cleanText = text => text.replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, '');

async function recognize(pngBuffer, signal, layout) {
    checkCancelled(signal);
    const { bytes, width, height } = validatedPng(pngBuffer);
    const result = await readResult(bytes, signal, layout);
    if (result?.available === false)
        throw new Error('Windows 缺少可用的识别语言，请检查语言包或改用窗口控件。');
    if (!result || typeof result.truncated !== 'boolean')
        throw new Error('本地文字识别失败，请检查 Windows 识别组件或改用窗口控件。');
    return { result, width, height };
}

export async function recognizeText(pngBuffer, signal) {
    const { result } = await recognize(pngBuffer, signal, false);
    if (!languageTag(result.language) || typeof result.text !== 'string' || result.text.length > 8000)
        throw new Error('本地文字识别失败，请检查 Windows 识别组件或改用窗口控件。');
    return { text: cleanText(result.text), language: result.language, truncated: result.truncated };
}

function invalidLayout() {
    throw new Error('无法核实屏幕文字的位置，请缩小识别区域或改用窗口控件。');
}

// The Windows word rectangles are in the deskewed image. Map each full
// rectangle back around the image centre, retaining fractional pixel positions.
export function decodeOcrLayout(result, width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
        width < 1 || height < 1 || width > 4096 || height > 4096 || width * height > 8_000_000 ||
        result?.width !== width || result.height !== height || typeof result.truncated !== 'boolean' ||
        !Array.isArray(result.lines) || result.lines.length > 512 ||
        (result.angle !== null && (!Number.isFinite(result.angle) || Math.abs(result.angle) > 360)))
        invalidLayout();

    const radians = (result.angle ?? 0) * Math.PI / 180;
    const cos = Math.cos(radians), sin = Math.sin(radians);
    let lineChars = 0, wordChars = 0, wordCount = 0;
    const lines = result.lines.map(line => {
        if (typeof line?.text !== 'string' || !line.text.trim() ||
            !Array.isArray(line.words) || !line.words.length) invalidLayout();
        lineChars += line.text.length;
        wordCount += line.words.length;
        if (lineChars > 8000 || wordCount > 2048) invalidLayout();
        const words = line.words.map(word => {
            const { text, x, y, width: w, height: h } = word ?? {};
            if (typeof text !== 'string' || !text.trim() || ![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0)
                invalidLayout();
            wordChars += text.length;
            if (wordChars > 8000) invalidLayout();
            const dx = x + w / 2 - width / 2, dy = y + h / 2 - height / 2;
            const cx = width / 2 + cos * dx - sin * dy, cy = height / 2 + sin * dx + cos * dy;
            const rx = (Math.abs(cos) * w + Math.abs(sin) * h) / 2;
            const ry = (Math.abs(sin) * w + Math.abs(cos) * h) / 2;
            // Do not silently drop an out-of-bounds word. It might be a second match.
            if (!(cx - rx >= -1e-6 && cy - ry >= -1e-6 && cx + rx <= width + 1e-6 && cy + ry <= height + 1e-6))
                invalidLayout();
            const left = Math.max(0, cx - rx), top = Math.max(0, cy - ry);
            return { text, x: left, y: top, width: Math.min(width, cx + rx) - left, height: Math.min(height, cy + ry) - top };
        });
        if (words.map(word => word.text).join('').replace(/\s/g, '') !== line.text.replace(/\s/g, '')) invalidLayout();
        return { text: cleanText(line.text), words };
    });
    return { width, height, lines, truncated: result.truncated };
}

export async function recognizeLayout(pngBuffer, signal) {
    const { result, width, height } = await recognize(pngBuffer, signal, true);
    checkCancelled(signal);
    return decodeOcrLayout(result, width, height);
}
