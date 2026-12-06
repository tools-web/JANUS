// 0.99.53（参考 Claude Code 2.1.329 “MCP 服务器或网站以 application/octet-stream 发来的 PDF、图片、docx/xlsx/pptx
// 被存成 .bin，Claude 读不了”）：按文件头认出常见格式，存盘时给对扩展名 —— Read 是按扩展名决定怎么打开的。
/** 按开头的字节认格式，返回扩展名（带点）；认不出返回 undefined。可执行文件不给 .exe 之类（免得被双击运行） */
export function sniffExt(buf) {
    if (!buf || buf.length < 4)
        return undefined;
    const b = (i) => buf[i];
    const ascii = (from, to) => buf.subarray(from, to).toString('latin1');
    if (ascii(0, 5) === '%PDF-')
        return '.pdf';
    if (b(0) === 0x89 && ascii(1, 4) === 'PNG')
        return '.png';
    if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff)
        return '.jpg';
    if (ascii(0, 4) === 'GIF8')
        return '.gif';
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP')
        return '.webp';
    if (ascii(0, 2) === 'BM' && buf.length > 26)
        return '.bmp';
    if (b(0) === 0x50 && b(1) === 0x4b && b(2) === 0x03 && b(3) === 0x04) {
        // Office Open XML 也是 zip：看里面的目录名（文件名在 zip 的本地文件头里是明文）
        const head = ascii(0, Math.min(buf.length, 64 * 1024));
        if (head.includes('word/'))
            return '.docx';
        if (head.includes('xl/'))
            return '.xlsx';
        if (head.includes('ppt/'))
            return '.pptx';
        return '.zip';
    }
    if (b(0) === 0x1f && b(1) === 0x8b)
        return '.gz';
    if (ascii(0, 6) === '7z\xbc\xaf\x27\x1c')
        return '.7z';
    if (ascii(0, 4) === 'Rar!')
        return '.rar';
    if (ascii(257, 262) === 'ustar')
        return '.tar';
    // 1.1.3（参考 OpenCode 2.4.2）：PDF 规范允许文件头前有最多 1024 字节别的数据（CTF 题常故意在前面塞东西）。
    // 放在最后：开头就是 PNG / ZIP 等签名的（多格式拼接文件）按开头的算
    if (buf.subarray(0, 1024).includes('%PDF-'))
        return '.pdf';
    return undefined;
}
const SAME = { '.jpeg': '.jpg', '.tif': '.tiff', '.htm': '.html' };
const norm = (e) => SAME[e.toLowerCase()] ?? e.toLowerCase();
/** 名字的扩展名和内容对不上（download.php 其实是 PDF、没扩展名）时补上认出来的扩展名；对得上或认不出就不动 */
export function fixExt(name, buf) {
    const sniffed = sniffExt(buf);
    if (!sniffed)
        return name;
    const m = /\.[A-Za-z0-9]{1,8}$/.exec(name);
    if (m && norm(m[0]) === sniffed)
        return name;
    return name + sniffed;
}
/** Content-Disposition 里的文件名（filename*=UTF-8''… 优先），没有返回 undefined */
export function dispositionName(header) {
    const h = String(header ?? '');
    const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(h);
    if (star) {
        try {
            return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
        }
        catch { }
    }
    const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(h);
    return plain ? (plain[2] ?? plain[1]).trim() || undefined : undefined;
}
