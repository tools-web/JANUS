// Word / Excel / PowerPoint（.docx / .xlsx / .pptx）和 Jupyter 笔记本（.ipynb）转文字（零依赖）。
// Office 文件是 zip 包里的一组 XML：自己解 zip（只用 node:zlib），再从 XML 里取文字，
// Word 保留标题、列表和表格（转成 Markdown），Excel 按工作表输出表格，PPT 按幻灯片输出。
import zlib from 'node:zlib';
import path from 'node:path';
const MAX_ZIP_ENTRIES = 10_000;
const MAX_ZIP_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_DENSE_XLSX_COLUMNS = 256;
// ───────────────────────── zip ─────────────────────────
/** 读 zip 里名字满足 want 的文件（不支持 zip64 和加密，文档一般用不到） */
export function unzip(buf, want) {
    const out = new Map();
    // 中央目录结尾记录（EOCD）在文件最后 64KB 以内
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0)
        throw new Error('Not a valid Office file (zip directory not found). Old .doc/.xls/.ppt files are not supported; save as .docx/.xlsx/.pptx first.');
    if (eocd + 22 > buf.length || eocd + 22 + buf.readUInt16LE(eocd + 20) > buf.length)
        throw new Error('Office ZIP end record is truncated.');
    if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0 || buf.readUInt16LE(eocd + 8) !== buf.readUInt16LE(eocd + 10))
        throw new Error('Multi-disk Office ZIP files are not supported.');
    const count = buf.readUInt16LE(eocd + 10);
    const directoryStart = buf.readUInt32LE(eocd + 16);
    let p = directoryStart;
    const directorySize = buf.readUInt32LE(eocd + 12);
    const directoryEnd = p + directorySize;
    if (count === 0xffff || p === 0xffffffff || directorySize === 0xffffffff)
        throw new Error('ZIP64 Office files are not supported.');
    if (count > MAX_ZIP_ENTRIES)
        throw new Error(`Office ZIP contains too many entries (maximum ${MAX_ZIP_ENTRIES}).`);
    if (directoryEnd > eocd || directoryEnd < p)
        throw new Error('Office ZIP directory is out of bounds.');
    let totalBytes = 0;
    for (let n = 0; n < count; n++) {
        if (p + 46 > directoryEnd || buf.readUInt32LE(p) !== 0x02014b50)
            throw new Error('Office ZIP directory entry is invalid or truncated.');
        const method = buf.readUInt16LE(p + 10);
        const flags = buf.readUInt16LE(p + 8);
        const csize = buf.readUInt32LE(p + 20);
        const usize = buf.readUInt32LE(p + 24);
        const nlen = buf.readUInt16LE(p + 28);
        const elen = buf.readUInt16LE(p + 30);
        const clen = buf.readUInt16LE(p + 32);
        const startEntry = p;
        const local = buf.readUInt32LE(p + 42);
        p += 46 + nlen + elen + clen;
        if (p > directoryEnd || p < startEntry)
            throw new Error('Office ZIP directory entry exceeds its declared bounds.');
        const name = buf.toString('utf8', startEntry + 46, startEntry + 46 + nlen);
        if (!want(name))
            continue;
        if (flags & 1)
            throw new Error(`Office ZIP member "${name}" is encrypted and cannot be read.`);
        if (method !== 0 && method !== 8)
            throw new Error(`Office ZIP member "${name}" uses an unsupported compression method.`);
        if (csize === 0xffffffff || usize === 0xffffffff)
            throw new Error('ZIP64 Office files are not supported.');
        if (usize > MAX_ZIP_ENTRY_BYTES)
            throw new Error(`Office ZIP member "${name}" exceeds the ${MAX_ZIP_ENTRY_BYTES}-byte extraction limit.`);
        if (totalBytes + usize > MAX_ZIP_TOTAL_BYTES)
            throw new Error(`Office ZIP content exceeds the ${MAX_ZIP_TOTAL_BYTES}-byte total extraction limit.`);
        if (local + 30 > directoryStart || local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50)
            throw new Error(`Office ZIP member "${name}" has an invalid local header.`);
        const localNameLength = buf.readUInt16LE(local + 26);
        const localExtraLength = buf.readUInt16LE(local + 28);
        const dataStart = local + 30 + localNameLength + localExtraLength;
        const dataEnd = dataStart + csize;
        if (dataStart < local + 30 || dataEnd < dataStart || dataEnd > directoryStart || dataEnd > buf.length)
            throw new Error(`Office ZIP member "${name}" data is out of bounds.`);
        if (buf.toString('utf8', local + 30, local + 30 + localNameLength) !== name)
            throw new Error(`Office ZIP member "${name}" local and central names do not match.`);
        const data = buf.subarray(dataStart, dataEnd);
        try {
            const content = method === 0
                ? Buffer.from(data)
                : zlib.inflateRawSync(data, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
            if (content.length !== usize)
                throw new Error('uncompressed size does not match the directory record');
            totalBytes += content.length;
            out.set(name, content);
        }
        catch (error) {
            throw new Error(`Office ZIP member "${name}" could not be decoded: ${error.message}`);
        }
    }
    return out;
}
// ───────────────────────── XML ─────────────────────────
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function unxml(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
        if (e[0] === '#') {
            const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
        }
        return ENTITIES[e] ?? m;
    });
}
const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
/** 遍历 XML 的标签和文字：onTag(完整标签, 名字, 是不是结束标签)、onText(解码后的文字) */
function walk(xml, onTag, onText) {
    const re = /<[^>]+>|[^<]+/g;
    for (let m; (m = re.exec(xml));) {
        const s = m[0];
        if (s[0] !== '<') {
            onText(unxml(s));
            continue;
        }
        if (s.startsWith('<?') || s.startsWith('<!'))
            continue;
        const close = s[1] === '/';
        const name = /^<\/?([\w:.-]+)/.exec(s)?.[1] ?? '';
        onTag(s, name, close);
        if (!close && s.endsWith('/>'))
            onTag(s, name, true);
    }
}
// ───────────────────────── Word ─────────────────────────
function docxText(files) {
    const xml = files.get('word/document.xml')?.toString('utf8');
    if (!xml)
        throw new Error('This .docx has no word/document.xml');
    const lines = [];
    let para = '';
    let prefix = '';
    let inText = false;
    // <w:tabs><w:tab …/></w:tabs> 是段落的制表位定义，不是文字里的 tab
    let inTabStops = false;
    let tableDepth = 0;
    let row = [];
    let cell = '';
    let rowsInTable = 0;
    let explicitPageBreaks = 0;
    let breakBefore = false;
    const pageBreak = () => {
        explicitPageBreaks++;
        para += tableDepth ? ' [Page break] ' : '\n[Page break]\n';
    };
    const flushPara = () => {
        const t = (prefix + para).replace(/[ \t]+$/g, '');
        if (breakBefore) {
            if (tableDepth) cell += ' [Page break] ';
            else lines.push('[Page break]');
        }
        if (tableDepth)
            cell += (cell && para ? ' ' : '') + para;
        else if (t.trim())
            lines.push(t);
        else if (lines.length && lines[lines.length - 1] !== '')
            lines.push('');
        para = '';
        prefix = '';
        breakBefore = false;
    };
    walk(xml, (tag, name, close) => {
        if (name === 'w:t' || name === 'w:delText')
            inText = !close && name === 'w:t';
        else if (name === 'w:tabs')
            inTabStops = !close;
        else if (name === 'w:tab' && !close && !inTabStops)
            para += '\t';
        else if (name === 'w:pageBreakBefore' && !close && !/^(?:0|false|off)$/i.test(attr(tag, 'w:val') ?? '')) {
            explicitPageBreaks++;
            breakBefore = true;
        }
        else if ((name === 'w:br' || name === 'w:cr') && !close) {
            if (name === 'w:br' && attr(tag, 'w:type') === 'page') pageBreak();
            else para += tableDepth ? ' ' : '\n';
        }
        else if (name === 'w:pStyle' && !close) {
            const v = attr(tag, 'w:val') ?? '';
            const lv = /heading\s*(\d)|标题\s*(\d)|^(\d)$/i.exec(v);
            if (lv)
                prefix = `${'#'.repeat(Math.min(6, Number(lv[1] ?? lv[2] ?? lv[3]) || 1))} `;
            else if (/^title$/i.test(v))
                prefix = '# ';
        }
        else if (name === 'w:numPr' && !close && !prefix)
            prefix = '- ';
        else if (name === 'w:p' && close)
            flushPara();
        else if (name === 'w:tbl') {
            if (!close) {
                if (!tableDepth)
                    rowsInTable = 0;
                tableDepth++;
            }
            else
                tableDepth--;
            if (close && !tableDepth)
                lines.push('');
        }
        else if (name === 'w:tr' && close && tableDepth === 1) {
            lines.push(`| ${row.map(c => c.replace(/\|/g, '\\|')).join(' | ')} |`);
            if (++rowsInTable === 1)
                lines.push(`|${row.map(() => ' --- |').join('')}`);
            row = [];
        }
        else if (name === 'w:tc' && close && tableDepth === 1) {
            row.push(cell.trim());
            cell = '';
        }
    }, t => {
        if (inText)
            para += t;
    });
    return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), explicitPageBreaks };
}
// ───────────────────────── Excel ─────────────────────────
const colIndex = (ref) => {
    const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/i.exec(ref);
    if (!match || Number(match[2]) > 1048576)
        throw new Error(`Invalid Excel cell reference: ${String(ref).slice(0,40)}`);
    const letters = match[1].toUpperCase();
    let n = 0;
    for (const ch of letters)
        n = n * 26 + (ch.charCodeAt(0) - 64);
    if (n > 16384) throw new Error(`Invalid Excel column in cell reference: ${ref}`);
    return n - 1;
};
const cellReference = (column, row) => {
    let letters = '';
    for (let n=column+1; n>0; n=Math.floor((n-1)/26)) letters=String.fromCharCode(65+(n-1)%26)+letters;
    return `${letters}${row}`;
};
function xlsxText(files, maxRows, maxChars) {
    const shared = [];
    const sst = files.get('xl/sharedStrings.xml')?.toString('utf8') ?? '';
    for (const si of sst.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
        // 带格式的文字分成多个 <r><t>，注音 <rPh> 不要
        const body = si[1].replace(/<rPh[\s\S]*?<\/rPh>/g, '');
        shared.push([...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unxml(m[1])).join(''));
    }
    const wb = files.get('xl/workbook.xml')?.toString('utf8') ?? '';
    const rels = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
    const target = new Map();
    for (const r of rels.matchAll(/<Relationship\b[^>]*>/g)) {
        const id = attr(r[0], 'Id');
        const t = attr(r[0], 'Target');
        if (id && t && attr(r[0], 'TargetMode') !== 'External') {
            const resolved = path.posix.resolve('/xl', unxml(t));
            if (resolved.startsWith('/xl/worksheets/') && /^\/xl\/worksheets\/[^/]+\.xml$/.test(resolved))
                target.set(id, resolved.slice(1));
        }
    }
    const sheets = [];
    for (const s of wb.matchAll(/<sheet\b[^>]*>/g)) {
        const id = attr(s[0], 'r:id');
        const file = id && target.get(id);
        const name = unxml(attr(s[0], 'name') ?? file ?? '(unnamed)');
        if (!file) throw new Error(`Excel worksheet relationship is missing or unsupported: ${name}`);
        sheets.push({ name, file });
    }
    if (!sheets.length)
        for (const k of files.keys())
            if (/^xl\/worksheets\/sheet\d+\.xml$/.test(k))
                sheets.push({ name: k.replace(/^.*\//, '').replace('.xml', ''), file: k });
    const parts = [];
    let remaining = maxChars;
    let outputLimited = false;
    let formulaCount = 0;
    const warnings = new Set();
    const append = value => {
        if (value.length > remaining) {
            parts.push(value.slice(0, remaining));
            remaining = 0;
            outputLimited = true;
        } else {
            parts.push(value);
            remaining -= value.length;
        }
    };
    for (const sh of sheets) {
        const xml = files.get(sh.file)?.toString('utf8');
        if (!xml)
            throw new Error(`Excel worksheet is missing: ${sh.name} (${sh.file})`);
        if (!remaining) { outputLimited = true; break; }
        let total = 0;
        let width = 0;
        for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
            total++;
            let implicitColumn = 0;
            for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
                const ref = attr(c[1], 'r');
                const at = ref ? colIndex(ref) : implicitColumn;
                implicitColumn = at + 1;
                if (at >= 16384) throw new Error('Excel implicit column exceeds the worksheet limit.');
                width = Math.max(width, at + 1);
            }
        }
        if (parts.length) append('\n\n');
        append(`## Sheet: ${sh.name}${total > maxRows ? ` (first ${maxRows} of ${total} rows)` : ''}\n`);
        const sparse = width > MAX_DENSE_XLSX_COLUMNS;
        if (sparse) {
            append('| Cell | Value |\n| --- | --- |\n');
            warnings.add('Wide sheets use a cell-coordinate/value view instead of expanding empty columns.');
        }
        let visited = 0;
        let shown = 0;
        for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
            if (visited++ >= maxRows || !remaining) break;
            const cells = sparse ? [] : Array(width).fill('');
            let implicitColumn = 0;
            let rowBudget = remaining;
            for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
                if (!rowBudget) { outputLimited = true; break; }
                const head = c[1];
                const body = c[2] ?? '';
                const ref = attr(head, 'r');
                const at = ref ? colIndex(ref) : implicitColumn;
                implicitColumn = at + 1;
                const t = attr(head, 't');
                const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
                let val = '';
                if (t === 's')
                    val = shared[Number(v)] ?? '';
                else if (t === 'inlineStr')
                    val = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unxml(m[1])).join('');
                else if (t === 'b')
                    val = v === '1' ? 'TRUE' : 'FALSE';
                else
                    val = v !== undefined ? unxml(v) : '';
                const formula = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body);
                if (formula) {
                    formulaCount++;
                    const expression = formula[2] ? `=${unxml(formula[2])}` : `${attr(formula[1], 't') ?? 'shared'} formula ${attr(formula[1], 'si') ?? '(expression unavailable)'}`;
                    val = `[formula: ${expression}; cached: ${v === undefined ? '(unavailable)' : val}]`;
                }
                val = val.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
                if (val.length > rowBudget) outputLimited = true;
                const bounded = val.slice(0, rowBudget);
                if (sparse) {
                    append(`| ${ref ?? cellReference(at,visited)} | ${bounded} |\n`);
                    rowBudget = remaining;
                    shown++;
                } else {
                    cells[at] = bounded;
                    rowBudget = Math.max(0, rowBudget - bounded.length);
                }
            }
            if (sparse) continue;
            if (cells.every(c => !c.trim())) continue;
            append(`| ${cells.join(' | ')} |\n`);
            if (++shown === 1) append(`|${' --- |'.repeat(width)}\n`);
        }
        if (!shown && remaining) append('(empty)');
        if (!remaining) outputLimited = true;
    }
    if (formulaCount) warnings.add('Formula values are stored caches, not recalculated; a missing cache does not mean a blank result.');
    if (outputLimited) warnings.add(`Text output truncated at the ${maxChars}-character construction budget.`);
    return { text: parts.join('').trimEnd(), sheets: sheets.length, warnings: [...warnings] };
}
// ───────────────────────── PowerPoint ─────────────────────────
function pptxText(files) {
    const names = [...files.keys()].filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)[1]) - Number(/(\d+)\.xml$/.exec(b)[1]));
    const parts = [];
    for (const [i, k] of names.entries()) {
        const xml = files.get(k).toString('utf8');
        const paras = [];
        let cur = '';
        let inText = false;
        walk(xml, (_tag, name, close) => {
            if (name === 'a:t')
                inText = !close;
            else if (name === 'a:br' && !close)
                cur += '\n';
            else if (name === 'a:p' && close) {
                if (cur.trim())
                    paras.push(cur.trim());
                cur = '';
            }
        }, t => {
            if (inText)
                cur += t;
        });
        // 演讲者备注
        const note = files.get(`ppt/notesSlides/notesSlide${/(\d+)\.xml$/.exec(k)[1]}.xml`)?.toString('utf8');
        const notes = note ? [...note.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(m => unxml(m[1])).join(' ').replace(/\s*\d+\s*$/, '').trim() : '';
        parts.push(`--- Slide ${i + 1} ---\n${paras.join('\n') || '(no text)'}${notes ? `\n[Speaker notes] ${notes}` : ''}`);
    }
    return { text: parts.join('\n\n'), slides: names.length };
}
export const OFFICE_RE = /\.(docx|docm|xlsx|xlsm|pptx|pptm)$/i;
export const isOffice = (p) => OFFICE_RE.test(p);
/** Office 文件 → 文字（Markdown 风格）；summary 是给界面看的一句话 */
export function officeToText(buf, file, maxChars = 100_000) {
    if (!Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > 1_000_000)
        throw new Error('Office text budget must be an integer from 1 to 1000000.');
    let ext = (OFFICE_RE.exec(file)?.[1] ?? '').toLowerCase();
    if (!ext) {
        // 扩展名看不出来：按 zip 里的内容判断
        const probe = unzip(buf, n => n === 'word/document.xml' || n === 'xl/workbook.xml' || n === 'ppt/presentation.xml');
        ext = probe.has('word/document.xml') ? 'docx' : probe.has('xl/workbook.xml') ? 'xlsx' : probe.has('ppt/presentation.xml') ? 'pptx' : '';
        if (!ext)
            throw new Error('Not a Word / Excel / PowerPoint file.');
    }
    let text;
    let summary;
    let units = 0;
    let warnings = [];
    if (ext.startsWith('doc')) {
        const r = docxText(unzip(buf, n => n === 'word/document.xml'));
        text = r.text;
        summary = `Word 文档${r.explicitPageBreaks ? ` · ${r.explicitPageBreaks} 处显式分页` : ''}`;
    }
    else if (ext.startsWith('xls')) {
        const r = xlsxText(unzip(buf, n => /^xl\/(sharedStrings|workbook)\.xml$|^xl\/_rels\/workbook\.xml\.rels$|^xl\/worksheets\/[^/]+\.xml$/.test(n)), 2000, maxChars);
        text = r.text;
        warnings = r.warnings;
        units = r.sheets;
        summary = `Excel · ${r.sheets} 个工作表`;
    }
    else {
        const r = pptxText(unzip(buf, n => /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/.test(n)));
        text = r.text;
        units = r.slides;
        summary = `PPT · ${r.slides} 页`;
    }
    const total = text.length;
    if (total > maxChars)
        text = `${text.slice(0, maxChars)}\n\n… [truncated: showing ${maxChars} of ${total} characters. For the rest, convert the file with a script (e.g. python-docx / openpyxl) and Grep it.]`;
    if (!text.trim())
        text = '(no text found in this document)';
    if (ext.endsWith('m')) warnings.push('Macro-enabled file: only document XML was read; macros were not executed.');
    return { content: `${file}\n\n${text}${warnings.length ? '\n\n[Reading notes]\n'+warnings.join('\n') : ''}`, summary, units };
}
/** Jupyter 笔记本 → 按单元格输出代码、Markdown 和文字输出 */
export function notebookToText(raw, file, maxChars = 100_000) {
    let nb;
    try {
        // 0.99.47（参考 Claude Code 2.1.331）：带 BOM 的笔记本（PowerShell Out-File -Encoding utf8、部分编辑器会加）以前报“不是合法 JSON”
        nb = JSON.parse(String(raw).replace(/^﻿/, ''));
    }
    catch {
        throw new Error('This .ipynb file is not valid JSON.');
    }
    const lang = nb?.metadata?.kernelspec?.language ?? nb?.metadata?.language_info?.name ?? 'python';
    const src = (s) => (Array.isArray(s) ? s.join('') : String(s ?? ''));
    // 0.99.47：null 的单元格 / 输出（以前 o.output_type 直接抛错，整个笔记本读不了）跳过
    const cells = Array.isArray(nb?.cells) ? nb.cells.filter(c => c && typeof c === 'object') : [];
    const parts = cells.map((c, i) => {
        const head = `[Cell ${i + 1} · ${c.cell_type}${c.execution_count ? ` · In[${c.execution_count}]` : ''}]`;
        if (c.cell_type !== 'code')
            return `${head}\n${src(c.source)}`;
        const outs = [];
        for (const o of Array.isArray(c.outputs) ? c.outputs : []) {
            if (!o || typeof o !== 'object')
                continue;
            if (o.output_type === 'stream')
                outs.push(src(o.text));
            else if (o.output_type === 'error')
                outs.push(`${o.ename ?? 'Error'}${o.evalue ? `: ${o.evalue}` : ''}`); // 没有 traceback / ename 的错误输出也照样显示
            else if (o.data) {
                if (o.data['text/plain'])
                    outs.push(src(o.data['text/plain']));
                if (Object.keys(o.data).some(k => k.startsWith('image/')))
                    outs.push('[image output]');
            }
        }
        // 只去掉首尾的空行：表格输出第一行开头的空格是对齐用的
        const out = outs.join('\n').replace(/^\s*\n/, '').trimEnd();
        return `${head}\n\`\`\`${lang}\n${src(c.source)}\n\`\`\`${out ? `\nOutput:\n${out.length > 4000 ? `${out.slice(0, 4000)}… [output truncated]` : out}` : ''}`;
    });
    let text = parts.join('\n\n');
    if (text.length > maxChars)
        text = `${text.slice(0, maxChars)}\n\n… [truncated: ${cells.length} cells in total]`;
    return { content: `${file} (${cells.length} cells)\n\n${text || '(empty notebook)'}`, summary: `笔记本 · ${cells.length} 个单元格`, units: cells.length };
}
