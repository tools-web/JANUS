import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++)
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
}

function crc32(buffer) {
    let c = 0xffffffff;
    for (const byte of buffer)
        c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function zip(entries) {
    const local = [];
    const central = [];
    let offset = 0;
    const stamp = new Date();
    const dosTime = (stamp.getHours() << 11) | (stamp.getMinutes() << 5) | (stamp.getSeconds() >> 1);
    const dosDate = ((stamp.getFullYear() - 1980) << 9) | ((stamp.getMonth() + 1) << 5) | stamp.getDate();
    for (const [name, value] of entries) {
        const filename = Buffer.from(name, 'utf8');
        const data = Buffer.from(value, 'utf8');
        const compressed = zlib.deflateRawSync(data);
        const checksum = crc32(data);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(0x0800, 6);
        header.writeUInt16LE(8, 8);
        header.writeUInt16LE(dosTime, 10);
        header.writeUInt16LE(dosDate, 12);
        header.writeUInt32LE(checksum, 14);
        header.writeUInt32LE(compressed.length, 18);
        header.writeUInt32LE(data.length, 22);
        header.writeUInt16LE(filename.length, 26);
        header.writeUInt16LE(0, 28);
        local.push(header, filename, compressed);

        const record = Buffer.alloc(46);
        record.writeUInt32LE(0x02014b50, 0);
        record.writeUInt16LE(0x0314, 4);
        record.writeUInt16LE(20, 6);
        record.writeUInt16LE(0x0800, 8);
        record.writeUInt16LE(8, 10);
        record.writeUInt16LE(dosTime, 12);
        record.writeUInt16LE(dosDate, 14);
        record.writeUInt32LE(checksum, 16);
        record.writeUInt32LE(compressed.length, 20);
        record.writeUInt32LE(data.length, 24);
        record.writeUInt16LE(filename.length, 28);
        record.writeUInt16LE(0, 30);
        record.writeUInt16LE(0, 32);
        record.writeUInt16LE(0, 34);
        record.writeUInt16LE(0, 36);
        record.writeUInt32LE(0, 38);
        record.writeUInt32LE(offset, 42);
        central.push(record, filename);
        offset += header.length + filename.length + compressed.length;
    }
    const centralBytes = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralBytes.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);
    return Buffer.concat([...local, centralBytes, end]);
}

const xmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
// With the Unicode flag, the surrogate range matches only unpaired UTF-16 units.
const xmlCharsToEscape = /[&<>"'\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu;

function xml(value) {
    return String(value).replace(xmlCharsToEscape, char => xmlEntities[char] ?? '\ufffd');
}

function docxInlineRuns(text) {
    const out = [];
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
        if (m.index > last)
            out.push(`<w:r><w:t xml:space="preserve">${xml(text.slice(last, m.index))}</w:t></w:r>`);
        const tok = m[1];
        if (tok.startsWith('**'))
            out.push(`<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${xml(tok.slice(2, -2))}</w:t></w:r>`);
        else
            out.push(`<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F1F3F5"/></w:rPr><w:t xml:space="preserve">${xml(tok.slice(1, -1))}</w:t></w:r>`);
        last = re.lastIndex;
    }
    if (last < text.length)
        out.push(`<w:r><w:t xml:space="preserve">${xml(text.slice(last))}</w:t></w:r>`);
    return out.length ? out.join('') : '<w:r><w:t xml:space="preserve"></w:t></w:r>';
}

function isTableRow(line) {
    const t = line.trim();
    return t.startsWith('|') && t.endsWith('|') && t.includes('|');
}

function isTableSep(line) {
    const t = line.trim();
    return /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(t);
}

function splitTableCells(line) {
    return line.trim().slice(1, -1).split('|').map(c => c.trim());
}

function docxTable(rows) {
    const trs = rows.map((cells, idx) => {
        const isHead = idx === 0;
        const tcs = cells.map(cell => `<w:tc><w:tcPr>${isHead ? '<w:shd w:val="clear" w:color="auto" w:fill="EEF2F6"/>' : ''}<w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr><w:p>${isHead ? `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${xml(cell)}</w:t></w:r>` : docxInlineRuns(cell)}</w:p></w:tc>`).join('');
        return `<w:tr>${tcs}</w:tr>`;
    }).join('');
    return `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:color="E2E8F0"/><w:insideV w:val="single" w:sz="4" w:color="E2E8F0"/></w:tblBorders></w:tblPr>${trs}</w:tbl>`;
}

export function createDocx(markdown) {
    const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
    const chunks = [];
    let inCode = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*```/.test(line)) {
            inCode = !inCode;
            continue;
        }
        if (inCode) {
            chunks.push(`<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/><w:ind w:left="240"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${xml(line)}</w:t></w:r></w:p>`);
            continue;
        }
        if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
            const tableRows = [splitTableCells(line)];
            i += 2;
            while (i < lines.length && isTableRow(lines[i])) {
                tableRows.push(splitTableCells(lines[i]));
                i++;
            }
            i--;
            chunks.push(docxTable(tableRows));
            continue;
        }
        const heading = line.match(/^(#{1,4})\s+(.*)$/);
        if (heading) {
            const lv = Math.min(3, heading[1].length);
            chunks.push(`<w:p><w:pPr><w:pStyle w:val="Heading${lv}"/></w:pPr><w:r><w:t xml:space="preserve">${xml(heading[2])}</w:t></w:r></w:p>`);
            continue;
        }
        if (!line.trim()) {
            chunks.push('<w:p/>');
            continue;
        }
        if (line.startsWith('> ')) {
            chunks.push(`<w:p><w:pPr><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="64748B"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:r><w:rPr><w:color w:val="475569"/></w:rPr><w:t xml:space="preserve">${xml(line.slice(2))}</w:t></w:r></w:p>`);
            continue;
        }
        const bullet = line.match(/^\s*[-*]\s+(.*)$/);
        if (bullet) {
            chunks.push(`<w:p><w:pPr><w:ind w:left="360"/></w:pPr><w:r><w:t xml:space="preserve">• </w:t></w:r>${docxInlineRuns(bullet[1])}</w:p>`);
            continue;
        }
        chunks.push(`<w:p>${docxInlineRuns(line)}</w:p>`);
    }
    const body = chunks.join('');
    return zip([
        ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'],
        ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
        ['word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
        ['word/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI" w:eastAsia="Microsoft YaHei"/><w:sz w:val="21"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/><w:spacing w:before="280" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="0F172A"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/><w:spacing w:before="220" w:after="90"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="1E293B"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="2"/><w:spacing w:before="160" w:after="60"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:color w:val="334155"/></w:rPr></w:style></w:styles>'],
        ['word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`],
    ]);
}

export function createXlsx(markdown) {
    const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
    const maxRows = 100_000;
    const selected = [];
    let segmented = false;
    let capped = false;
    outer: for (let line = 0; line < lines.length; line++) {
        const value = lines[line];
        let start = 0, part = 0;
        do {
            if (selected.length >= maxRows) { capped = true; break outer; }
            let end = Math.min(start + 32767, value.length);
            // Avoid separating the UTF-16 pair for an emoji at a cell boundary.
            if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
            selected.push({line:line+1,part:++part,text:value.slice(start,end)});
            start=end;
        } while(start < value.length);
        if (part > 1) segmented = true;
    }
    if (capped) selected[maxRows-1] = {line:0,part:0,text:`[导出已截断：最多 ${maxRows-1} 数据行；原文共 ${lines.length} 行]`};
    const rows = [`<row r="1"><c r="A1" t="inlineStr"><is><t>行</t></is></c><c r="B1" t="inlineStr"><is><t>会话内容</t></is></c>${segmented?'<c r="C1" t="inlineStr"><is><t>分段（同一原文行按顺序拼接）</t></is></c>':''}</row>`];
    for (let i = 0; i < selected.length; i++) {
        const row = i + 2;
        const {line,part,text} = selected[i];
        rows.push(`<row r="${row}"><c r="A${row}"><v>${line}</v></c><c r="B${row}" t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>${segmented?`<c r="C${row}"><v>${part}</v></c>`:''}</row>`);
    }
    return zip([
        ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
        ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
        ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="会话记录" sheetId="1" r:id="rId1"/></sheets></workbook>'],
        ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
        ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="10" customWidth="1"/><col min="2" max="2" width="100" customWidth="1"/></cols><sheetData>${rows.join('')}</sheetData><autoFilter ref="A1:${segmented?'C':'B'}${rows.length}"/></worksheet>`],
    ]);
}

function inlineMarkdown(text) {
    return text.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

export const REPORT_TEMPLATES = {
    forensics: { id: 'forensics', badge: 'DFIR · 电子取证调查报告', accent: '#6d28d9', desc: '保留完整取证链元信息与内容 SHA-256 完整性指纹' },
    ir: { id: 'ir', badge: 'IR · 应急响应与止血处置报告', accent: '#e11d48', desc: '对标 NIST SP 800-61r3：含 ATT&CK 映射、IOC 清单、遏制记录与 SHA-256 校验章' },
    security: { id: 'security', badge: 'SEC · 攻防安全测试报告', accent: '#b45309', desc: '面向授权渗透 / CTF 复盘 / 漏洞验证交付报告' },
    coding: { id: 'coding', badge: 'DEV · 代码工程审计与变更报告', accent: '#047857', desc: '汇总架构设计、代码改造与验证测试证据' },
    daily: { id: 'daily', badge: 'CHAT · 调研分析与任务纪要', accent: '#0369a1', desc: '适合文档整理、专题研究与团队同步分享' },
};

/** 统计报告正文中的引用溯源覆盖度与待核验标记（Grounded Citation Audit） */
export function analyzeCitationGrounding(text) {
    const raw = String(text || '');
    const urls = new Set([...raw.matchAll(/https?:\/\/[^\s)>"'`]+/gi)].map(m => m[0]));
    const dois = new Set([...raw.matchAll(/\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/g)].map(m => m[0]));
    const handles = new Set([...raw.matchAll(/Goldeneyes:\/\/[^\s)>"'`]+/gi)].map(m => m[0]));
    const unverified = [...raw.matchAll(/\[待核验\]|\[未核实\]|证据未提供|待人工复核/g)].length;
    return {
        urlCount: urls.size,
        doiCount: dois.size,
        forensicHandleCount: handles.size,
        totalCitations: urls.size + dois.size + handles.size,
        unverifiedCount: unverified,
    };
}

/** 将原始会话 Markdown 包装为带领域封面元信息与 SHA-256 校验章的专业报告 */
export function formatSessionReport(rawMarkdown, {
    domain = 'coding',
    scope = 'full',
    title = '',
    cwd = '',
    model = '',
    exportedAt = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
} = {}) {
    const tpl = REPORT_TEMPLATES[domain] || REPORT_TEMPLATES.coding;
    let body = String(rawMarkdown || '').replace(/\r\n/g, '\n').trim();
    if (scope === 'conclusions') {
        // 精简结论版：仅保留助手结论段落（过滤原始用户提问与冗长工具细节）
        const sections = body.split(/\n(?=##\s+)/);
        const kept = sections.filter((s, idx) => (idx === 0 && !/^##\s+/.test(s.trim())) || /^##\s+(?:solo|助手|assistant)/i.test(s.trim()));
        if (kept.length)
            body = kept.join('\n\n');
    }
    const bodyHash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
    const cite = analyzeCitationGrounding(body);
    const citeSummary = `${cite.totalCitations} 处出处（URL ${cite.urlCount} · DOI ${cite.doiCount}${cite.forensicHandleCount ? ` · 检材句柄 ${cite.forensicHandleCount}` : ''}）${cite.unverifiedCount ? ` · ⚠️ ${cite.unverifiedCount} 处 [待核验]` : ''}`;
    const cleanTitle = String(title || '').trim() || tpl.badge;
    const metaRows = [
        `| 项目 | 详情 |`,
        `| --- | --- |`,
        `| 报告类型 | ${tpl.badge} |`,
        `| 导出范围 | ${scope === 'conclusions' ? '精简结论版（助手关键结论）' : '完整过程版（含全过程与证据）'} |`,
        cwd ? `| 工作目录 | \`${cwd}\` |` : '',
        model ? `| 使用模型 | \`${model}\` |` : '',
        `| 导出时间 | ${exportedAt} |`,
        `| 引文溯源统计 | ${citeSummary} |`,
        `| 内容 SHA-256 | \`${bodyHash}\` |`,
    ].filter(Boolean).join('\n');
    return `# ${cleanTitle}\n\n${metaRows}\n\n---\n\n${body}\n\n---\n\n> **完整性校验声明**：本报告由 JANUS Desktop 自动导出，正文内容 SHA-256 摘要为 \`${bodyHash}\`。\n`;
}

export function markdownHtml(markdown, meta = null) {
    const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
    const output = [];
    let code = false;
    let list = false;
    const closeList = () => {
        if (list) output.push('</ul>');
        list = false;
    };
    for (let i = 0; i < lines.length; i++) {
        const source = lines[i];
        if (/^\s*```/.test(source)) {
            closeList();
            output.push(code ? '</code></pre>' : '<pre><code>');
            code = !code;
            continue;
        }
        if (code) {
            output.push(`${escapeHtml(source)}\n`);
            continue;
        }
        if (isTableRow(source) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
            closeList();
            const headCells = splitTableCells(source);
            i += 2;
            const bodyRows = [];
            while (i < lines.length && isTableRow(lines[i])) {
                bodyRows.push(splitTableCells(lines[i]));
                i++;
            }
            i--;
            output.push(`<table><thead><tr>${headCells.map(c => `<th>${inlineMarkdown(escapeHtml(c))}</th>`).join('')}</tr></thead><tbody>${bodyRows.map(r => `<tr>${r.map(c => `<td>${inlineMarkdown(escapeHtml(c))}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
            continue;
        }
        const heading = source.match(/^(#{1,4})\s+(.*)$/);
        const item = source.match(/^\s*[-*]\s+(.*)$/);
        if (heading) {
            closeList();
            const level = heading[1].length;
            output.push(`<h${level}>${inlineMarkdown(escapeHtml(heading[2]))}</h${level}>`);
        }
        else if (item) {
            if (!list) output.push('<ul>');
            list = true;
            output.push(`<li>${inlineMarkdown(escapeHtml(item[1]))}</li>`);
        }
        else if (/^---+$/.test(source.trim())) {
            closeList();
            output.push('<hr>');
        }
        else {
            closeList();
            if (!source.trim()) output.push('<div class="spacer"></div>');
            else if (source.startsWith('> ')) output.push(`<blockquote>${inlineMarkdown(escapeHtml(source.slice(2)))}</blockquote>`);
            else output.push(`<p>${inlineMarkdown(escapeHtml(source))}</p>`);
        }
    }
    closeList();
    if (code) output.push('</code></pre>');
    const tpl = meta?.domain ? (REPORT_TEMPLATES[meta.domain] || REPORT_TEMPLATES.coding) : null;
    const accent = tpl?.accent || '#047857';
    const banner = tpl
        ? `<div class="banner"><span class="badge">${escapeHtml(tpl.badge)}</span><span class="stamp">Solo Desktop Report</span></div>`
        : '';
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"><title>${escapeHtml(meta?.title || 'Solo Report')}</title><style>@page{size:A4;margin:18mm 16mm}body{max-width:860px;margin:24px auto;padding:0 24px 40px;font:10.8pt/1.62 "Microsoft YaHei","Segoe UI",sans-serif;color:#18181b;background:#fff}.banner{display:flex;align-items:center;justify-content:space-between;padding-bottom:10px;margin-bottom:18px;border-bottom:2px solid ${accent}}.badge{display:inline-block;padding:3px 10px;border-radius:999px;background:${accent};color:#fff;font-size:9pt;font-weight:600;letter-spacing:.02em}.stamp{color:#64748b;font-size:9pt}h1,h2,h3,h4{line-height:1.28;margin:1.15em 0 .45em;color:#0f172a}h1{font-size:20pt}h2{font-size:14.5pt;border-bottom:1px solid #e2e8f0;padding-bottom:4px}h3{font-size:12pt}p{margin:.38em 0;overflow-wrap:anywhere}li{margin:.2em 0;overflow-wrap:anywhere}ul{padding-left:1.5em}hr{border:0;border-top:1px solid #e2e8f0;margin:16px 0}blockquote{border-left:3px solid ${accent};background:#f8fafc;padding:8px 12px;color:#334155;margin:.6em 0;border-radius:0 6px 6px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f5f7;border:1px solid #e2e8f0;border-radius:6px;padding:10px 12px;font:9pt/1.45 Consolas,monospace}code{font-family:Consolas,monospace;background:#f1f5f9;padding:1px 4px;border-radius:3px;font-size:.92em}table{width:100%;border-collapse:collapse;margin:.8em 0;font-size:9.8pt}th,td{border:1px solid #cbd5e1;padding:6px 10px;text-align:left;vertical-align:top}th{background:#f1f5f9;font-weight:600;color:#0f172a}.spacer{height:.5em}@media print{body{margin:0;padding:0;max-width:none}}</style></head><body>${banner}${output.join('')}</body></html>`;
}

export function createHtmlReport(markdown, meta = {}) {
    return markdownHtml(markdown, meta);
}

function escapeHtml(value) {
    return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export async function exportPdfWithChromium(markdown, outputPath, BrowserWindow) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-export-'));
    const htmlPath = path.join(dir, 'document.html');
    let view;
    let pdf;
    try {
        view = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
        fs.writeFileSync(htmlPath, markdownHtml(markdown), 'utf8');
        await view.loadFile(htmlPath);
        pdf = await view.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.7, bottom: 0.7, left: 0.65, right: 0.65 } });
        if (!Buffer.isBuffer(pdf) || !pdf.subarray(0, 5).equals(Buffer.from('%PDF-')))
            throw new Error('Chromium 未返回有效 PDF 数据');
        fs.writeFileSync(outputPath, pdf, { flag: 'w' });
    }
    finally {
        if (view && !view.isDestroyed()) view.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    return { path: outputPath, sha256: crypto.createHash('sha256').update(pdf).digest('hex') };
}
