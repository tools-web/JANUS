/** FileReader data URLs must keep the MIME type of their actual image bytes. */
export function imageFromDataUrl(value) {
    const match = /^data:[^,]*;base64,([A-Za-z0-9+/=\r\n]+)$/.exec(String(value));
    if (!match)
        throw new Error('图片读取结果无效，请重新添加');
    const data = match[1].replace(/[\r\n]/g, '');
    let bytes;
    try { bytes = atob(data); }
    catch { throw new Error('图片数据损坏，请重新添加'); }
    if (bytes.length > 5 * 1024 * 1024)
        throw new Error('图片超过 5MB');
    const starts = values => values.every((value, i) => bytes.charCodeAt(i) === value);
    let media_type;
    if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        media_type = 'image/png';
    else if (starts([0xff, 0xd8, 0xff]))
        media_type = 'image/jpeg';
    else if (bytes.startsWith('GIF87a') || bytes.startsWith('GIF89a'))
        media_type = 'image/gif';
    else if (bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP')
        media_type = 'image/webp';
    else
        throw new Error('不支持或损坏的图片格式，请转换为 PNG、JPEG、GIF 或 WebP 后重试');
    return { media_type, data };
}
