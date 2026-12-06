// 轻量 Markdown 渲染 + 代码高亮（全部先转义，再加标签，不会注入 HTML）
import { esc } from './dom.js';
const KW = {
    js: 'break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield async await of static get set true false null undefined interface type enum implements private public protected readonly as from declare namespace abstract keyof satisfies',
    py: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self match case',
    go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false',
    rust: 'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while Some None Ok Err',
    c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while class public private protected virtual namespace using template typename new delete this true false nullptr bool string var override final abstract interface extends implements package import throws throw try catch finally static readonly async await',
    sh: 'if then else elif fi for while do done case esac function in return export local echo cd exit set unset source alias sudo',
    sql: 'select from where insert into update delete create table drop alter join left right inner outer on group by order having limit as and or not null values set primary key foreign references index distinct union all case when then else end',
};
const LANG = {
    js: 'js', javascript: 'js', ts: 'js', typescript: 'js', jsx: 'js', tsx: 'js', mjs: 'js', cjs: 'js', json: 'json', jsonc: 'json',
    py: 'py', python: 'py', go: 'go', golang: 'go', rs: 'rust', rust: 'rust',
    c: 'c', h: 'c', cpp: 'c', 'c++': 'c', cs: 'c', csharp: 'c', java: 'c', kotlin: 'c', kt: 'c', swift: 'c', php: 'c', dart: 'c', scala: 'c',
    sh: 'sh', bash: 'sh', zsh: 'sh', shell: 'sh', powershell: 'sh', ps1: 'sh', bat: 'sh', cmd: 'sh', console: 'sh',
    sql: 'sql', yaml: 'yaml', yml: 'yaml', toml: 'yaml', ini: 'yaml', html: 'html', xml: 'html', vue: 'html', svg: 'html', css: 'css', scss: 'css', less: 'css',
};
export function highlight(code, lang) {
    const fam = LANG[lang.toLowerCase()] ?? '';
    if (!fam)
        return esc(code);
    if (fam === 'html') {
        return esc(code).replace(/(&lt;\/?)([\w:-]+)/g, '$1<span class="hl-t">$2</span>').replace(/([\w:-]+)(=)(&quot;.*?&quot;)/g, '<span class="hl-f">$1</span>$2<span class="hl-s">$3</span>');
    }
    const hashComment = fam === 'py' || fam === 'sh' || fam === 'yaml';
    const parts = [
        hashComment ? '#[^\\n]*' : fam === 'sql' ? '--[^\\n]*' : fam === 'json' ? '(?!)' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/',
        '"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'' + (fam === 'js' || fam === 'go' ? '|`(?:\\\\.|[^`\\\\])*`' : ''),
        '\\b\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b|\\b0x[0-9a-fA-F]+\\b',
        KW[fam] ? `\\b(?:${KW[fam].split(' ').join('|')})\\b` : '(?!)',
        '\\b[A-Za-z_$][\\w$]*(?=\\s*\\()',
    ];
    if (fam === 'css')
        parts[3] = '[.#]?[\\w-]+(?=\\s*\\{)|[\\w-]+(?=\\s*:)';
    if (fam === 'yaml')
        parts[3] = '^[\\t ]*[\\w.-]+(?=\\s*[:=])';
    const re = new RegExp(parts.map(p => `(${p})`).join('|'), fam === 'sql' ? 'gmi' : 'gm');
    let out = '';
    let last = 0;
    for (const m of code.matchAll(re)) {
        out += esc(code.slice(last, m.index));
        const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'n' : m[4] ? 'k' : 'f';
        out += `<span class="hl-${cls}">${esc(m[0])}</span>`;
        last = m.index + m[0].length;
    }
    return out + esc(code.slice(last));
}
function inline(src) {
    // 先把行内代码拿出来，避免里面的符号被当成格式
    const codes = [];
    let s = src.replace(/`([^`\n]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
    s = esc(s);
    // 0.99.53（参考 Claude Code 2.1.329 “markdown 渲染遇到很长 / 写坏的输入会卡死”）：链接文字以前是 [^\]]+ ——
    // 一长串没有 ] 的 [ 时每个 [ 都吃到全文末尾再回退（平方级：4 万个 [ 要 0.36 秒，10 万个 2 秒多，界面整个卡住）。
    // 链接文字不会跨行、也不会很长：限在一行、500 字以内
    s = s.replace(/!\[([^\]\n]{0,500})\]\((https?:[^)\s]+|data:image\/[^)\s]+)\)/g, '<img alt="$1" src="$2">');
    s = s.replace(/\[([^\]\n]{1,500})\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
    s = s.replace(/(^|[\s(（：:，,、])(https?:\/\/[^\s<)）]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer">$2</a>');
    s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>').replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
}
function renderList(lines, start) {
    // 按缩进处理嵌套列表
    const items = [];
    let i = start;
    for (; i < lines.length; i++) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (m) {
            items.push({ indent: m[1].replace(/\t/g, '  ').length, ordered: /\d/.test(m[2]), num: parseInt(m[2]) || 1, text: m[3] });
            continue;
        }
        if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) {
            items[items.length - 1].text += '\n' + lines[i].trim();
            continue;
        }
        break;
    }
    const build = (from, indent) => {
        const ordered = items[from].ordered;
        let html = ordered ? `<ol${items[from].num !== 1 ? ` start="${items[from].num}"` : ''}>` : '<ul>';
        let k = from;
        while (k < items.length && items[k].indent >= indent) {
            if (items[k].indent > indent) {
                const sub = build(k, items[k].indent);
                html = html.replace(/<\/li>$/, '') + sub.html + '</li>';
                k = sub.end;
                continue;
            }
            const t = items[k].text.replace(/^\[( |x|X)\]\s+/, (_, c) => (c === ' ' ? '☐ ' : '☑ '));
            html += `<li>${inline(t).replace(/\n/g, '<br>')}</li>`;
            k++;
        }
        return { html: html + (ordered ? '</ol>' : '</ul>'), end: k };
    };
    let html = '';
    let k = 0;
    while (k < items.length) {
        const r = build(k, items[k].indent);
        html += r.html;
        k = r.end;
    }
    return { html, next: i };
}
/**
 * 流式渲染用：从 pos 往后扫描完整的行，返回“代码块外最后一个空行”之后的位置 boundary（没有为 -1）和扫描到的位置。
 * 在 boundary 处切开，两边分别 markdown() 的结果拼起来和整体 markdown() 一样。
 * 判断规则和 markdown() 保持一致：列表项后面缩进的行（哪怕看起来像 ```）算列表内容，不算代码块。
 */
export function scanBlocks(text, pos, st) {
    let boundary = -1;
    for (let nl = text.indexOf('\n', pos); nl >= 0; nl = text.indexOf('\n', pos)) {
        const line = text.slice(pos, nl);
        pos = nl + 1;
        if (st.fence) {
            if (line.trim().startsWith(st.fence))
                st.fence = null;
            continue;
        }
        if (!line.trim()) {
            st.list = false;
            boundary = pos;
            continue;
        }
        if (st.list && /^\s{2,}\S/.test(line))
            continue;
        const f = line.match(/^\s*(```+|~~~+)/);
        if (f) {
            st.fence = f[1];
            st.list = false;
            continue;
        }
        // 列表里的每一行都按列表项算；列表外的 “- - -” 是分隔线，不是列表
        const item = /^\s*([-*+]|\d+[.)])\s+/.test(line);
        st.list = st.list ? item : item && !/^\s*([-*_])(\s*\1){2,}\s*$/.test(line);
    }
    return { boundary, pos };
}
/** 0.99.53：引用块嵌套超过这么多层就不再往里递归（以前上万个 > 会把调用栈撑爆，这条消息显示不出来） */
const MAX_QUOTE_DEPTH = 40;
/** 2.6.72：判断是否为可一键填入终端执行的命令语言标签 */
export function isShellCodeLang(lang) {
    return /^(?:sh|bash|zsh|shell|console|powershell|ps1|pwsh|cmd|bat)$/i.test(String(lang ?? '').trim());
}
/** 2.6.72：清洗终端代码块中的提示符前缀与续行符，生成可直接填入终端单行输入框的命令 */
export function cleanShellSnippet(raw) {
    const unwrapped = String(raw ?? '')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]*[\\`][ \t]*\n\s*/g, ' ');
    const cmds = [];
    for (const line of unwrapped.split('\n')) {
        const trimmed = line.replace(/^\s*(?:\$|❯|PS(?: [^>\r\n]{0,120})?>)\s+/, '').trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        cmds.push(trimmed);
    }
    return cmds.join(' ; ');
}
export function markdown(src, depth = 0) {
    const lines = src.replace(/\r\n/g, '\n').split('\n');
    let html = '';
    let para = [];
    const flush = () => {
        if (para.length)
            html += `<p>${para.map(inline).join('<br>')}</p>`;
        para = [];
    };
    for (let i = 0; i < lines.length;) {
        const line = lines[i];
        const fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
        if (fence) {
            flush();
            const close = fence[1];
            const lang = fence[2] || '';
            const body = [];
            i++;
            while (i < lines.length && !lines[i].trim().startsWith(close))
                body.push(lines[i++]);
            i++;
            const code = body.join('\n');
            const lineCount = body.length;
            const meta = lineCount >= 2 ? `<span class="cb-meta">${lineCount} 行</span>` : '';
            const foldBtn = lineCount >= 24 ? `<button class="icon-btn sm" data-fold title="折叠 / 展开代码块"><svg class="i" viewBox="0 0 24 24"><path d="M7 10l5 5 5-5"/></svg></button>` : '';
            const termBtn = isShellCodeLang(lang) ? `<button class="icon-btn sm" data-send-term title="填入底部终端（不自动执行，确认后按回车）"><svg class="i" viewBox="0 0 24 24"><path d="M4 17l6-5-6-5M12 19h8"/></svg></button>` : '';
            const saveBtn = `<button class="icon-btn sm" data-save-code title="保存代码到文件"><svg class="i" viewBox="0 0 24 24"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg></button>`;
            const copyBtn = `<button class="icon-btn sm" data-copy title="复制"><svg class="i" viewBox="0 0 24 24"><path d="M9 9h11v11H9zM5 15H4V4h11v1"/></svg></button>`;
            html += `<div class="codeblock" data-lang="${esc(lang)}"><div class="head"><span class="cb-lang">${esc(lang || '代码')}${meta}</span><span class="cb-actions">${foldBtn}${termBtn}${saveBtn}${copyBtn}</span></div><pre><code>${highlight(code, lang)}</code></pre></div>`;
            continue;
        }
        if (!line.trim()) {
            flush();
            i++;
            continue;
        }
        const hd = line.match(/^(#{1,6})\s+(.*)$/);
        if (hd) {
            flush();
            const n = Math.min(hd[1].length, 4);
            html += `<h${n}>${inline(hd[2])}</h${n}>`;
            i++;
            continue;
        }
        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
            flush();
            html += '<hr>';
            i++;
            continue;
        }
        if (/^\s*>/.test(line)) {
            flush();
            const q = [];
            while (i < lines.length && /^\s*>/.test(lines[i]))
                q.push(lines[i++].replace(/^\s*>\s?/, ''));
            html += `<blockquote>${depth < MAX_QUOTE_DEPTH ? markdown(q.join('\n'), depth + 1) : `<p>${esc(q.join('\n')).replace(/\n/g, '<br>')}</p>`}</blockquote>`;
            continue;
        }
        if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
            flush();
            const r = renderList(lines, i);
            html += r.html;
            i = r.next;
            continue;
        }
        if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
            flush();
            const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
            const head = cells(line);
            i += 2;
            let t = `<table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>`;
            while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]))
                t += `<tr>${cells(lines[i++]).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`;
            html += t + '</tbody></table>';
            continue;
        }
        para.push(line);
        i++;
    }
    flush();
    return html;
}
