// Offsets refer to the original reply, not a normalized Markdown document.
// The renderer can copy one selected slice or select it in the existing text node.
const SCAN_LIMIT = 256 * 1024, BLOCK_LIMIT = 32;
export function fencedCodeRanges(text) {
    const blocks = [];
    if (typeof text !== 'string') return blocks;
    const limit = Math.min(text.length, SCAN_LIMIT);
    let line = 0, opener = null;
    while (line < limit && blocks.length < BLOCK_LIMIT) {
        let end = line;
        while (end < limit && text[end] !== '\r' && text[end] !== '\n') ++end;
        if (end === limit && end !== text.length) break; // not a complete line
        let next = end;
        if (next < limit) {
            ++next;
            if (text[end] === '\r' && next < limit && text[next] === '\n') ++next;
        }
        let pos = line;
        while (pos < end && pos - line < 3 && text[pos] === ' ') ++pos;
        const mark = text[pos];
        if (pos < end && (mark === '`' || mark === '~') && (!opener || mark === opener.mark)) {
            const first = pos;
            while (pos < end && text[pos] === mark) ++pos;
            const width = pos - first;
            if (opener && width >= opener.width) {
                while (pos < end && (text[pos] === ' ' || text[pos] === '\t')) ++pos;
                if (pos === end) {
                    if (opener.start < line) blocks.push({start:opener.start, end:line, language:opener.language});
                    opener = null;
                }
            } else if (!opener && width >= 3) {
                const info = text.slice(pos, end);
                if (mark !== '`' || !info.includes('`')) {
                    const label = info.trim();
                    const language = /^[A-Za-z0-9][A-Za-z0-9_+#.-]{0,31}$/.test(label) ? label : '';
                    opener = {mark, width, start:next, language};
                }
            }
        }
        line = next;
    }
    return blocks;
}
