import { markdown, scanBlocks } from './markdown.js';

// A completed patch, the following state event and the idle status update can
// all carry the same answer. Remember its source only while this node lives.
const settled = new WeakMap();

function nodes(html) {
    if (!html) return [];
    const template = document.createElement('template');
    template.innerHTML = html;
    return [...template.content.childNodes];
}

// Only plain prose beginning with a letter qualifies. A delimiter, link or
// line break hands the whole unfinished paragraph back to the Markdown parser.
const delimiter = /[\x00\r\n:*_~\x60\[]/;
function appendTarget(st, text) {
    const last = st.tail.at(-1);
    if (!last) return null;
    if (!st.blocks.fence) {
        if (st.tail.length !== 1 || last.tagName !== 'P' || last.firstChild?.nodeType !== 3) return null;
        const tail = text.slice(st.done);
        return /^\p{L}/u.test(tail) && !delimiter.test(tail) ? { plain: last.firstChild } : null;
    }
    // Keep the toolbar and horizontal scroll position stable during long
    // code blocks. The closing fence (or final patch) restores full highlighting.
    if (!last.matches?.('.codeblock') || text.slice(st.scan).trimStart().startsWith(st.blocks.fence)) return null;
    const meta = last.querySelector('.cb-meta');
    const lines = meta ? Number.parseInt(meta.textContent, 10) : 1;
    if (lines < 24 && text.length - st.done < 2048) return null;
    const code = last.querySelector('pre code');
    return code ? { code, lines, meta, fence: st.blocks.fence } : null;
}

function appendDelta(st, text, delta) {
    const target = st.target;
    if (!target || !delta) return false;
    if (target.plain) {
        if (delimiter.test(delta)) return false;
        target.plain.appendData(delta);
        return true;
    }
    if (st.blocks.fence !== target.fence || delta.includes(target.fence) ||
        /[\r\x00]/.test(delta) || st.source.endsWith('\r') ||
        (delta.includes(target.fence[0]) && text.slice(st.scan).trimStart().startsWith(target.fence)))
        return false;
    let added = 0;
    for (let i = delta.indexOf('\n'); i >= 0; i = delta.indexOf('\n', i + 1)) added++;
    if (added) {
        // Let markdown() introduce the line counter and fold control at their
        // normal thresholds rather than duplicating the toolbar markup here.
        if (!target.meta || (target.lines < 24 && target.lines + added >= 24)) return false;
        target.lines += added;
        target.meta.textContent = target.lines + ' 行';
    }
    if (!target.suffix) target.suffix = target.code.appendChild(document.createTextNode(''));
    target.suffix.appendData(delta);
    return true;
}

// Keep the scrolling <pre>, fold state and focused buttons when the complete
// highlighter catches up. A language change needs an entirely new toolbar.
function updateCode(old, fresh) {
    if (!old?.matches?.('.codeblock') || !fresh?.matches?.('.codeblock') ||
        old.dataset.lang !== fresh.dataset.lang) return false;
    const code = old.querySelector('pre code');
    const replacement = fresh.querySelector('pre code');
    if (!code || !replacement) return false;
    if (!code.isEqualNode(replacement)) code.replaceWith(replacement);
    const meta = old.querySelector('.cb-meta');
    const nextMeta = fresh.querySelector('.cb-meta');
    const fold = fresh.querySelector('[data-fold]');
    if (!!meta !== !!nextMeta || !!old.querySelector('[data-fold]') !== !!fold) {
        if (!fold) old.classList.remove('folded');
        old.querySelector('.head').replaceWith(fresh.querySelector('.head'));
    } else if (meta && meta.textContent !== nextMeta.textContent) {
        meta.textContent = nextMeta.textContent;
    }
    return true;
}

function replaceTail(st, html) {
    if (html === st.tailHtml) return;
    const next = nodes(html);
    // Earlier siblings may include selectable paragraphs and code the reader
    // has folded. Keep the unchanged prefix attached, even on the last frame.
    let keep = 0;
    while (keep < next.length &&
        (st.tail[keep]?.isEqualNode?.(next[keep]) || updateCode(st.tail[keep], next[keep]))) {
        next[keep] = st.tail[keep];
        keep++;
    }
    for (let i = keep; i < st.tail.length; i++)
        st.tail[i].parentNode?.removeChild(st.tail[i]);
    if (next.length > keep) st.md.append(...next.slice(keep));
    st.tail = next;
    st.tailHtml = html;
}

// Only delta events reach this path. Patches and session resets discard the
// cursor; the caller owns one cursor per mounted, unfinished answer.
export function streamReply(previous, text, md) {
    let st = previous;
    if (!st || st.md !== md || text.length < st.source.length) {
        md.textContent = '';
        settled.delete(md);
        st = { md, source: '', done: 0, scan: 0, blocks: { fence: null, list: false },
            prefix: '', tail: [], tailHtml: '', target: null };
    }
    const delta = text.slice(st.source.length);
    let boundary = -1;
    if (delta.includes('\n')) {
        const scan = scanBlocks(text, st.scan, st.blocks);
        st.scan = scan.pos;
        boundary = scan.boundary;
    }
    if (boundary > st.done) {
        const html = markdown(text.slice(st.done, boundary));
        replaceTail(st, html);
        st.prefix += html;
        st.done = boundary;
        st.tail = [];
        st.tailHtml = '';
    }
    if (boundary < 0 && appendDelta(st, text, delta)) {
        st.tailHtml = null; // the DOM now contains a direct text append
    } else {
        replaceTail(st, markdown(text.slice(st.done)));
        st.target = appendTarget(st, text);
    }
    st.source = text;
    return st;
}

export function settleReply(md, text, st) {
    if (settled.get(md) === text && settled.has(md)) return md;
    const html = markdown(text);
    if (st?.md === md && html.startsWith(st.prefix)) {
        replaceTail(st, html.slice(st.prefix.length));
    } else {
        md.innerHTML = html;
    }
    settled.set(md, text);
    return md;
}
