// 0.16.0 Recall 工具：取回之前被清理（microcompact / 压缩）掉的工具结果原文。
// 清理时每条结果存进了一个归档文件，占位文字里带着文件名和 "=== <id> ===" 标题；Recall 按 id 直接定位那一节，
// 可以只看含关键字的行或某个行范围，比 Grep/Read 整个归档更省。参考 Scroll（arXiv 2608.21690）的可导航淘汰。
const MAX_CHARS = 30_000;
const SECTION_RE = /^=== (\S+) ===$/;
/** 从归档文件文字里取出某个 id 那一节的正文（去掉开头的 "=== id ===" 和紧跟的工具调用行） */
function extractSection(text, id) {
    const lines = text.split('\n');
    let start = -1;
    for (let i = 0; i < lines.length; i++) {
        const m = SECTION_RE.exec(lines[i]);
        if (m && m[1] === id) {
            start = i;
            break;
        }
    }
    if (start < 0)
        return null;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++)
        if (SECTION_RE.test(lines[i])) {
            end = i;
            break;
        }
    // 第一行是 "=== id ==="，下一非空行通常是 "tool(args)"；正文从其后开始，但都原样返回也无妨
    return lines.slice(start + 1, end).join('\n');
}
export function makeRecallTool(host) {
    return {
        name: 'Recall',
        description: `Bring back the full original text of a tool result that was cleared from context to save space. Cleared results leave a placeholder naming a file and an id like "a1b2.3"; Recall fetches that result in full.
- id: the id shown in the placeholder (required). file: the archive path, only if several are in play (defaults to the most recent).
- pattern: return only lines matching this (case-insensitive substring or /regex/). offset + limit: a 1-based line range (within the filtered lines when pattern is given). Use these for a big result instead of pulling it whole.
- Prefer this over re-running the original command: it's free and exact. If the id isn't found (a newer compaction rewrote the archive), Grep or Read the file named in the placeholder.`,
        schema: {
            type: 'object',
            properties: {
                id: { type: 'string', description: 'The cleared result id, e.g. "a1b2.3"' },
                file: { type: 'string', description: 'Archive file path (only needed if the placeholder named a specific one)' },
                pattern: { type: 'string', description: 'Keep only matching lines (substring, or /regex/ with optional flags)' },
                offset: { type: 'integer', description: '1-based first line to return' },
                limit: { type: 'integer', description: 'Maximum lines to return' },
            },
            required: ['id'],
        },
        readOnly: true,
        label: i => `#${i.id ?? ''}${i.pattern ? ` /${i.pattern}/` : ''}`,
        async run(input, ctx) {
            const id = String(input.id ?? '').trim();
            if (!id)
                throw new Error('id is required (the identifier shown in the cleared-result placeholder)');
            // 0.99.2：没指定文件时按 id 在所有已知归档里找（最近的优先）——同一批清理只有第一条占位写了路径
            const candidates = input.file ? [String(input.file).trim()] : [...new Set([ctx.lastArchive?.(), ...(ctx.archives?.() ?? [])].filter(Boolean))];
            if (!candidates.length)
                throw new Error('No archive file is known yet. Grep or Read the file named in the placeholder instead.');
            let file = candidates[0];
            let body = null;
            let readError = null;
            for (const f of candidates) {
                let raw;
                try {
                    raw = (await host.readFile(f)).toString('utf8');
                }
                catch (e) {
                    readError = readError ?? `Can't read the archive file ${f}: ${e?.message ?? e}.`;
                    continue;
                }
                const hit = extractSection(raw, id);
                if (hit != null) {
                    file = f;
                    body = hit;
                    break;
                }
            }
            if (body == null) {
                if (input.file && readError)
                    throw new Error(`${readError} Read the path shown in the placeholder.`);
                throw new Error(`No section "=== ${id} ===" in ${candidates.length === 1 ? candidates[0] : `any of ${candidates.length} archives (${candidates.join(', ')})`} (a later compaction may have moved it). Grep those files for what you need.`);
            }
            let note = '';
            let lines = body === '' ? [] : body.split('\n');
            if (input.pattern) {
                let test;
                const rx = /^\/(.*)\/([a-z]*)$/.exec(String(input.pattern));
                try {
                    test = rx ? new RegExp(rx[1], rx[2].includes('i') ? rx[2] : rx[2] + 'i') : null;
                }
                catch { test = null; }
                const pat = String(input.pattern).toLowerCase();
                const hit = lines.filter(l => {
                    if (!test) return l.toLowerCase().includes(pat);
                    test.lastIndex = 0;
                    return test.test(l);
                });
                note = ` (${hit.length} of ${lines.length} lines match)`;
                lines = hit;
            }
            if (input.offset || input.limit) {
                const off = Math.max(1, Number(input.offset) || 1);
                const lim = input.limit ? Math.max(1, Number(input.limit)) : lines.length;
                lines = lines.slice(off - 1, off - 1 + lim);
                if (lines.length)
                    note += ` (lines ${off}–${off + lines.length - 1}${input.pattern ? ' of filtered results' : ''})`;
            }
            if (!lines.length) note += ' (0 lines returned)';
            body = lines.join('\n');
            let display = `取回 #${id}`;
            if (body.length > MAX_CHARS) {
                body = `${body.slice(0, MAX_CHARS)}\n… [truncated; narrow with pattern or offset/limit, or Read the file]`;
                display += '（已截断）';
            }
            return { content: `Recalled result ${id} from ${file}${note}:\n\n${lines.length ? body : '(no matching lines)'}`, display };
        },
    };
}
