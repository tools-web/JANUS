import { decodeText } from './tools/files.js';
import { imageType, isBinary, specialFileMessage, unreadableSpecial } from './tools/fsutil.js';
import { pdfToText } from './pdf.js';
import { isOffice, notebookToText, officeToText } from './office.js';
import { fitImage, fitNote } from './image-fit.js';
const MAX_TEXT = 256 * 1024;
const MAX_IMAGE = 40 * 1024 * 1024;
const MAX_DIR_ENTRIES = 300;
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} bytes`);
const hex = (buf) => [...buf.subarray(0, 16)].map(b => b.toString(16).padStart(2, '0')).join(' ');
/**
 * 0.99.46（参考 Claude Code 2.1.332 “@ 提到的文件被悄悄丢掉”）：以前这几种情况模型什么都收不到，连用户提了个文件都不知道 ——
 * 二进制文件（CTF 的 .bin / .elf / .pcap 最常见）、读失败（Windows 上被别的程序占用）。现在都留一行说明：
 * 多大、开头几个字节、该用什么工具看。目录超过 300 项写明还有多少没列；图片先缩进模型上限（以前 ≥5MB 的图
 * 被说成“太大，用 Read 的 offset/limit”）。
 */
function binaryNote(shown, bytes, head) {
    return `[${shown} is a binary file (${size(bytes)}), not attached as text${head?.length ? `; first bytes: ${hex(head)}` : ''}. Inspect it with tools (e.g. Bash: file / xxd / strings, or the analysis tools).]`;
}
/** 0.99.47（参考 Claude Code 2.1.331）：@file#10-12 / @file#L10-L12 / @file#42 只附这几行（以前找一个叫 “file#10-12” 的文件，找不到就悄悄跳过） */
const RANGE = /^(.+?)#L?(\d+)(?:-L?(\d+))?$/i;
const MAX_RANGE_LINES = 2000;
function lineRange(shown, text, from, to) {
    const all = text.split(/\r?\n/);
    if (from > all.length)
        return `[${shown} has only ${all.length} lines; line ${from} does not exist.]`;
    const end = Math.min(to, all.length, from + MAX_RANGE_LINES - 1);
    const body = all.slice(from - 1, end).map((l, i) => `${from + i}\t${l}`).join('\n');
    const cut = end < to && to <= all.length ? `\n[… only the first ${MAX_RANGE_LINES} lines of the range are shown — use Read with offset/limit for the rest]` : '';
    return `<file path="${shown}" lines="${from}-${end}" total_lines="${all.length}">\n${body}${cut}\n</file>`;
}
export async function expandMentions(text, host, cwd, readState) {
    const blocks = [{ type: 'text', text }];
    const seen = new Set();
    for (const m of text.matchAll(/(?:^|\s)@("[^"]+"|[^\s"'`]+)/g)) {
        const raw = m[1].replace(/^"|"$/g, '').replace(/[,.;:!?，。；：！？）)]+$/, '');
        let abs = host.resolve(cwd, raw);
        let st = await host.stat(abs).catch(() => null);
        let range;
        const rm = !st && raw.match(RANGE);
        if (rm) {
            const base = host.resolve(cwd, rm[1]);
            const bst = await host.stat(base).catch(() => null);
            if (bst && !bst.isDir) {
                abs = base;
                st = bst;
                const a = Number(rm[2]), b = Number(rm[3] ?? rm[2]);
                range = [Math.max(1, Math.min(a, b)), Math.max(1, a, b)];
            }
        }
        const key = range ? `${abs}#${range.join('-')}` : abs;
        if (seen.has(key))
            continue;
        seen.add(key);
        if (!st)
            continue;
        const shown = host.display(cwd, abs);
        // 2.6.4：@ 到命名管道 / 设备 / FIFO：不读（会一直挂住或读不完），告诉模型为什么
        const special = !st.isDir && unreadableSpecial(abs, st);
        if (special) {
            blocks.push({ type: 'text', text: `[${specialFileMessage(shown, special)}]` });
            continue;
        }
        try {
            if (range && st.size > 50 * 1024 * 1024)
                blocks.push({ type: 'text', text: `[${shown} is too large (${size(st.size)}) to cut lines ${range.join('-')} from here — use Read with offset ${range[0]} and limit ${range[1] - range[0] + 1}.]` });
            else if (range) {
                const buf = await host.readFile(abs);
                const d = decodeText(buf);
                blocks.push({ type: 'text', text: d ? lineRange(shown, d.text, range[0], range[1]) : binaryNote(shown, st.size, buf) });
                if (d)
                    readState.set(abs, st.mtimeMs);
            }
            else if (st.isDir) {
                const all = await host.readdir(abs);
                const names = all.slice(0, MAX_DIR_ENTRIES).map(e => e.name + (e.isDir ? '/' : ''));
                const more = all.length > MAX_DIR_ENTRIES ? `\n… (${all.length - MAX_DIR_ENTRIES} more entries not shown — use Glob / LS to see them)` : '';
                blocks.push({ type: 'text', text: `<directory path="${shown}">\n${names.join('\n')}${more}\n</directory>` });
            }
            else if (imageType(abs) && st.size <= MAX_IMAGE) {
                const fit = await fitImage(await host.readFile(abs), imageType(abs));
                if (fit.error)
                    blocks.push({ type: 'text', text: `[Image ${shown} not attached: ${fit.error}. Crop the region of interest (e.g. Python PIL) or run OcrRead on it.]` });
                else {
                    blocks.push({ type: 'text', text: `[Image: ${shown}${fitNote(fit)}]` });
                    blocks.push({ type: 'image', source: { type: 'base64', media_type: fit.mediaType, data: fit.data.toString('base64') } });
                }
            }
            else if (/\.pdf$/i.test(abs) && st.size <= 100 * 1024 * 1024) {
                const r = await pdfToText(await host.readFile(abs), { file: shown, maxChars: 40_000 });
                blocks.push({ type: 'text', text: `<file path="${shown}">\n${r.content}\n</file>` });
            }
            else if ((isOffice(abs) || /\.ipynb$/i.test(abs)) && st.size <= 50 * 1024 * 1024) {
                const buf = await host.readFile(abs);
                const r = isOffice(abs) ? officeToText(buf, shown, 40_000) : notebookToText(buf.toString('utf8'), shown, 40_000);
                blocks.push({ type: 'text', text: `<file path="${shown}">\n${r.content}\n</file>` });
            }
            else if (st.size <= MAX_TEXT) {
                const buf = await host.readFile(abs);
                const d = decodeText(buf);
                if (!d) {
                    blocks.push({ type: 'text', text: binaryNote(shown, st.size, buf) });
                    continue;
                }
                readState.set(abs, st.mtimeMs);
                blocks.push({ type: 'text', text: `<file path="${shown}">\n${d.text}\n</file>` });
            }
            else {
                // 太大：只看开头判断是不是二进制（几 GB 的镜像不整个读进来）
                const head = await host.readHead?.(abs, 8000).catch(() => null);
                blocks.push({ type: 'text', text: head && isBinary(head) ? binaryNote(shown, st.size, head)
                    : `[${shown} is too large to attach (${size(st.size)}) — use Read with offset/limit, or Grep to find the relevant part.]` });
            }
        }
        catch (e) {
            blocks.push({ type: 'text', text: `[Could not attach ${shown}: ${String(e?.message ?? e).slice(0, 200)}. Try reading it with tools.]` });
        }
    }
    return blocks;
}
