import { lineDiff } from '../diff.js';
const out = process.stdout;
const color = out.isTTY && !process.env.NO_COLOR;
const wrap = (a, b) => (s) => (color ? `\x1b[${a}m${s}\x1b[${b}m` : s);
export const c = {
    bold: wrap(1, 22), dim: wrap(2, 22), italic: wrap(3, 23), strike: wrap(9, 29),
    red: wrap(31, 39), green: wrap(32, 39), yellow: wrap(33, 39), blue: wrap(34, 39),
    magenta: wrap(35, 39), cyan: wrap(36, 39), gray: wrap(90, 39),
};
const RESET = color ? '\x1b[0m' : '';
const ESC = (code) => (color ? `\x1b[${code}m` : '');
const cols = () => out.columns || 100;
/** 流式 Markdown：逐字符处理，**粗体**、`代码`、# 标题、``` 代码块、- 列表 */
export class MdStream {
    atStart = true;
    hold = '';
    fenceLine = false;
    inFence = false;
    heading = false;
    bold = false;
    code = false;
    star = false;
    write(s) {
        let o = '';
        for (const ch of s)
            o += this.ch(ch);
        return o;
    }
    flush() {
        let o = '';
        const held = this.hold;
        this.hold = '';
        this.atStart = false;
        for (const x of held)
            o += this.inline(x);
        if (this.star)
            o += '*';
        this.star = false;
        const styled = this.bold || this.code || this.heading || this.fenceLine;
        this.bold = this.code = this.heading = this.fenceLine = false;
        this.atStart = true;
        return o + (styled ? RESET : '');
    }
    style() {
        return RESET + (this.heading ? ESC('1;36') : '') + (this.bold ? ESC('1') : '') + (this.code ? ESC('36') : '');
    }
    ch(ch) {
        if (ch === '\n')
            return this.endLine();
        if (this.atStart) {
            this.hold += ch;
            const h = this.hold;
            if (/^ *$/.test(h) || /^ *`{1,2}$/.test(h) || /^ *#{1,6}$/.test(h) || /^ *[-*+]$/.test(h))
                return '';
            this.atStart = false;
            this.hold = '';
            if (/^ *```$/.test(h)) {
                this.fenceLine = true;
                return ESC('2') + h;
            }
            if (!this.inFence) {
                let m = h.match(/^( *)#{1,6} $/);
                if (m) {
                    this.heading = true;
                    return m[1] + this.style();
                }
                m = h.match(/^( *)[-*+] $/);
                if (m)
                    return m[1] + c.dim('•') + ' ';
            }
            let o = '';
            for (const x of h)
                o += this.inline(x);
            return o;
        }
        if (this.fenceLine)
            return ch;
        return this.inline(ch);
    }
    inline(ch) {
        if (this.inFence)
            return ch;
        let pre = '';
        if (this.star) {
            this.star = false;
            if (ch === '*') {
                this.bold = !this.bold;
                return this.style();
            }
            pre = '*';
        }
        if (ch === '*' && !this.code) {
            this.star = true;
            return pre;
        }
        if (ch === '`') {
            this.code = !this.code;
            return pre + this.style();
        }
        return pre + ch;
    }
    endLine() {
        let o = '';
        if (this.atStart && this.hold) {
            const held = this.hold;
            this.hold = '';
            this.atStart = false;
            for (const x of held)
                o += this.inline(x);
        }
        if (this.star)
            o += '*';
        this.star = false;
        if (this.fenceLine) {
            this.fenceLine = false;
            this.inFence = !this.inFence;
            o += RESET;
        }
        if (this.heading || this.bold || this.code) {
            this.heading = this.bold = this.code = false;
            o += RESET;
        }
        this.atStart = true;
        return o + '\n';
    }
}
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
class Spinner {
    timer;
    text = '';
    t0 = 0;
    i = 0;
    start(text) {
        if (!out.isTTY)
            return;
        if (!this.timer) {
            this.t0 = Date.now();
            this.timer = setInterval(() => this.render(), 100);
        }
        this.text = text;
        this.render();
    }
    render() {
        const secs = Math.floor((Date.now() - this.t0) / 1000);
        const line = `${this.text} ${secs}s · esc 打断`.slice(0, Math.max(10, cols() - 4));
        out.write(`\r\x1b[2K${c.magenta(FRAMES[this.i++ % FRAMES.length])} ${c.dim(line)}`);
    }
    stop() {
        if (!this.timer)
            return;
        clearInterval(this.timer);
        this.timer = undefined;
        out.write('\r\x1b[2K');
    }
}
function renderDiff(lines, max = 40) {
    const w = String(Math.max(0, ...lines.map(l => l.n ?? 0))).length;
    const shown = lines.slice(0, max).map(l => {
        if (l.t === '…')
            return c.dim(`    ${' '.repeat(w)} …`);
        const n = String(l.n ?? '').padStart(w);
        const text = l.s.length > cols() - w - 10 ? l.s.slice(0, cols() - w - 11) + '…' : l.s;
        if (l.t === '+')
            return `    ${c.dim(n)} ${c.green('+ ' + text)}`;
        if (l.t === '-')
            return `    ${c.dim(n)} ${c.red('- ' + text)}`;
        return `    ${c.dim(n)}   ${c.dim(text)}`;
    });
    if (lines.length > max)
        shown.push(c.dim(`    … 还有 ${lines.length - max} 行`));
    return shown.join('\n');
}
export function renderTodos(list) {
    return list.map(t => {
        if (t.status === 'completed')
            return `    ${c.green('☑')} ${c.dim(c.strike(t.content))}`;
        if (t.status === 'in_progress')
            return `    ${c.yellow('◼')} ${c.bold(t.content)}`;
        return `    ${c.dim('☐')} ${t.content}`;
    }).join('\n');
}
/** 交互式终端 UI */
export class TerminalUI {
    md = new MdStream();
    spinner = new Spinner();
    streaming = null;
    progress = { lines: 0, partial: '', capped: false };
    /** 工具结束时要附带显示的内容（diff、任务清单），按调用 id 存放 */
    pending = new Map();
    parallel = new Map();
    permQueue = Promise.resolve();
    input;
    constructor(input) {
        this.input = input;
    }
    w(s) {
        out.write(s);
    }
    text(d) {
        this.spinner.stop();
        if (this.streaming !== 'text') {
            if (this.streaming === 'thinking')
                this.w(RESET + '\n');
            this.w('\n');
            this.streaming = 'text';
        }
        this.w(this.md.write(d));
    }
    thinking(d) {
        this.spinner.stop();
        if (this.streaming !== 'thinking') {
            if (this.streaming === 'text')
                this.w(this.md.flush() + '\n');
            this.w('\n' + c.dim('✻ '));
            this.streaming = 'thinking';
        }
        this.w(c.dim(c.italic(d)));
    }
    endStream() {
        if (this.streaming === 'text')
            this.w(this.md.flush() + '\n');
        else if (this.streaming === 'thinking')
            this.w(RESET + '\n');
        this.streaming = null;
    }
    toolLine(name, label) {
        const shown = name === 'GoalCheck' ? '目标检查' : name.replace(/^mcp__([^_]+)__/, '$1·');
        const max = Math.max(20, cols() - shown.length - 6);
        const lbl = label.length > max ? label.slice(0, max - 1) + '…' : label;
        this.w(`\n${c.green('●')} ${c.bold(shown)} ${c.dim(lbl)}\n`);
    }
    toolStart(name, label, call) {
        this.spinner.stop();
        this.endStream();
        if (call?.parentId) {
            // 子 agent 的步骤：一行带缩进的提示
            this.w(c.dim(`  ↳ ${name} ${label.slice(0, Math.max(20, cols() - name.length - 8))}`) + '\n');
            this.spinner.start('子 agent 运行中');
            return;
        }
        if (call?.parallel) {
            // 并行调用：等结束时再把开始行和结果一起打印，避免交错
            this.parallel.set(call.id, { name, label });
            this.spinner.start('运行中');
            return;
        }
        this.toolLine(name, label);
        this.progress = { lines: 0, partial: '', capped: false };
        this.spinner.start('运行中');
    }
    toolProgress(chunk, call) {
        if (call?.parallel || call?.parentId)
            return;
        this.spinner.stop();
        const p = this.progress;
        const text = (p.partial + chunk).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
        const parts = text.split(/\r?\n/);
        p.partial = parts.pop() ?? '';
        for (const raw of parts) {
            const line = raw.includes('\r') ? raw.slice(raw.lastIndexOf('\r') + 1) : raw;
            if (p.lines < 12)
                this.w(c.dim(`  │ ${line.slice(0, cols() - 6)}`) + '\n');
            else if (!p.capped) {
                p.capped = true;
                this.w(c.dim('  │ …') + '\n');
            }
            p.lines++;
        }
    }
    toolEnd(name, o, ms, call) {
        if (call?.parentId)
            return;
        this.spinner.stop();
        if (call?.parallel) {
            const s = this.parallel.get(call.id);
            this.parallel.delete(call.id);
            this.toolLine(name, s?.label ?? '');
        }
        else {
            const p = this.progress;
            if (p.partial && p.lines < 12)
                this.w(c.dim(`  │ ${p.partial.slice(0, cols() - 6)}`) + '\n');
        }
        this.progress = { lines: 0, partial: '', capped: false };
        const time = ms > 1500 ? c.dim(` · ${(ms / 1000).toFixed(1)}s`) : '';
        if (o.isError) {
            const msg = o.display ?? (typeof o.content === 'string' ? o.content : '').split('\n').slice(0, 4).join('\n    ').slice(0, 400);
            this.w(`  ${c.dim('⎿')} ${c.red(msg || '失败')}${time}\n`);
        }
        else if (o.display) {
            this.w(`  ${c.dim('⎿')} ${c.dim(o.display)}${time}\n`);
        }
        if (o.flag)
            this.w(`  ${c.yellow(`⚠ ${o.flag}`)}\n`);
        if (call?.approval?.by === 'auto' && !call.approval.denied)
            this.w(`  ${c.dim(`✓ 自动模式：AI 审核后放行${call.approval.reason ? `（${call.approval.reason}）` : ''}`)}\n`);
        const key = call?.id ?? '';
        const extra = this.pending.get(key);
        if (extra)
            this.w(extra + '\n');
        this.pending.delete(key);
        if (this.parallel.size)
            this.spinner.start('运行中');
    }
    diff(_path, before, after, call) {
        if (call?.parentId)
            return;
        const d = lineDiff(before, after);
        if (d.lines.length)
            this.pending.set(call?.id ?? '', renderDiff(d.lines));
    }
    todos(list, call) {
        this.pending.set(call?.id ?? '', renderTodos(list));
    }
    status(text) {
        if (text)
            this.spinner.start(text);
        else
            this.spinner.stop();
    }
    info(msg) {
        this.spinner.stop();
        this.endStream();
        this.w(c.dim(msg) + '\n');
    }
    warn(msg) {
        this.spinner.stop();
        this.endStream();
        this.w(c.yellow(`⚠ ${msg}`) + '\n');
    }
    error(msg) {
        this.spinner.stop();
        this.endStream();
        this.w(c.red(`✗ ${msg}`) + '\n');
    }
    /** 所有询问排队：并行工具、多个子 agent 同时请求时一次只问一个 */
    askPermission(req) {
        const next = this.permQueue.then(() => this.ask(req));
        this.permQueue = next.catch(() => undefined);
        return next;
    }
    async ask(req) {
        if (req.alreadyAllowed?.())
            return 'yes';
        this.spinner.stop();
        this.endStream();
        const label = req.label.length > 600 ? req.label.slice(0, 600) + '…' : req.label;
        this.w(`\n${c.yellow('?')} ${c.bold(`允许 ${req.tool}`)} ${label}\n`);
        if (req.danger)
            this.w(`  ${c.red(`⚠ 注意：${req.danger}`)}\n`);
        this.w(`  ${c.green('[y]')} 允许   ${c.cyan('[a]')} 本次会话总是允许 ${c.dim(req.alwaysRule)}   ${c.red('[n]')} 拒绝   ${c.dim('或直接输入修改意见')}\n`);
        for (;;) {
            const { ch, key } = await this.input.key();
            const k = (key.name ?? ch).toLowerCase();
            if (k === 'y' || k === 'return' || k === 'enter') {
                this.w(c.dim('  → 允许\n'));
                return 'yes';
            }
            if (k === 'a') {
                this.w(c.dim(`  → 总是允许 ${req.alwaysRule}\n`));
                return 'always';
            }
            if (k === 'n' || k === 'escape' || (key.ctrl && key.name === 'c')) {
                this.w(c.dim('  → 拒绝\n'));
                return 'no';
            }
            if (ch && ch >= ' ' && !key.ctrl && !key.meta) {
                const fb = (await this.input.lineDuringRun(c.cyan('  修改意见 › '), ch)).trim();
                if (fb)
                    return { feedback: fb };
                this.w(c.dim('  （未输入，请重新选择 y / a / n）\n'));
            }
        }
    }
    /** 模型提问：数字键选选项，或直接输入回答（和权限询问同一个队列） */
    askQuestion(q) {
        const next = this.permQueue.then(async () => {
            this.spinner.stop();
            this.endStream();
            this.w(`\n${c.cyan('?')} ${c.bold(q.question)}\n`);
            q.options.forEach((o, i) => this.w(`  ${c.cyan(`[${i + 1}]`)} ${o}\n`));
            this.w(c.dim('  按数字选择，或直接输入你的回答\n'));
            for (;;) {
                const { ch, key } = await this.input.key();
                const n = Number(ch);
                if (n >= 1 && n <= q.options.length) {
                    this.w(c.dim(`  → ${q.options[n - 1]}\n`));
                    return q.options[n - 1];
                }
                if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
                    this.w(c.dim('  → 跳过\n'));
                    return '(the user skipped this question; decide yourself and say what you chose)';
                }
                if (ch && ch >= ' ' && !key.ctrl && !key.meta) {
                    const ans = (await this.input.lineDuringRun(c.cyan('  回答 › '), ch)).trim();
                    if (ans)
                        return ans;
                }
            }
        });
        this.permQueue = next.catch(() => undefined);
        return next;
    }
}
/** 非交互模式（-p）：回答文本写到 stdout，过程信息写到 stderr */
export class PrintUI {
    errors = 0;
    err = (s) => process.stderr.write(s);
    dimErr = process.stderr.isTTY ? (s) => `\x1b[2m${s}\x1b[22m` : (s) => s;
    text(d) {
        out.write(d);
    }
    thinking() { }
    endStream() {
        out.write('\n');
    }
    toolStart(name, label, call) {
        this.err(this.dimErr(`${call?.parentId ? '  ↳' : '●'} ${name} ${label}`) + '\n');
    }
    toolEnd(_n, o, _ms, call) {
        if (o.isError && !call?.parentId)
            this.err(this.dimErr(`  ⎿ ${(o.display ?? (typeof o.content === 'string' ? o.content : '')).split('\n')[0].slice(0, 200)}`) + '\n');
        if (o.flag && !call?.parentId)
            this.err(`  ⚠ ${o.flag}\n`);
    }
    toolProgress() { }
    diff() { }
    todos() { }
    status(t) {
        if (t && t.includes('重试'))
            this.err(this.dimErr(`… ${t}`) + '\n');
    }
    info(m) {
        this.err(this.dimErr(m) + '\n');
    }
    warn(m) {
        this.err(`⚠ ${m}\n`);
    }
    error(m) {
        this.errors++;
        this.err(`✗ ${m}\n`);
    }
    async askPermission() {
        return 'no';
    }
}
