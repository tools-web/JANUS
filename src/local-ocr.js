import { runHelper } from './bundled-helper.js';
import { inspectImageIntegrity } from './image-fit.js';

const languageTag = tag => typeof tag === 'string' && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(tag) && tag.length <= 64;

function checkCancelled(signal) {
    if (signal?.aborted)
        throw Object.assign(new Error('已取消本地文字识别。'), { name: 'AbortError' });
}

async function readResult(bytes, signal) {
    try {
        const output = await runHelper('ocr', bytes, signal);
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

export async function recognizeText(pngBuffer, signal) {
    checkCancelled(signal);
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

    const result = await readResult(image.cleanSlice ?? pngBuffer, signal);
    if (result?.available === false)
        throw new Error('Windows 缺少可用的识别语言，请检查语言包或改用窗口控件。');
    if (!languageTag(result?.language) || typeof result.text !== 'string' ||
        result.text.length > 8000 || typeof result.truncated !== 'boolean')
        throw new Error('本地文字识别失败，请检查 Windows 识别组件或改用窗口控件。');

    // Windows OCR inserts spaces between individual Chinese characters.
    const text = result.text.replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, '');
    return { text, language: result.language, truncated: result.truncated };
}
