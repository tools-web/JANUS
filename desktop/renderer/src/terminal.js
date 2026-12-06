// 底部终端面板 v2：在项目目录里跑命令（非交互式；SSH 项目在服务器上跑），支持拖拽调高、
// 运行状态胶囊与一键停止、复制输出、以及一键「问 solo」将输出带入对话排查。
import { call } from './api.js';
import { h, icon, iconBtn, locLabel } from './dom.js';
import { cleanShellSnippet } from './markdown.js';
import { copyText, errorToast, toast } from './ui.js';

export class Terminal {
    el;
    out = h('div', { class: 'tout' });
    input = h('input', { placeholder: '输入命令，回车运行（Ctrl+C 停止，↑/↓ 翻历史）', spellcheck: false });
    cwdEl = h('span', { class: 'mono', style: 'overflow:hidden; text-overflow:ellipsis; white-space:nowrap' });
    runPill = h('span', { class: 'term-run-pill', hidden: true }, h('i'), h('span', null, '运行中'));
    stopBtn;
    tid = null;
    history = [];
    hi = -1;
    cwd;
    onSendToChat;
    constructor(cwd, close, opts = {}) {
        this.cwd = cwd;
        this.onSendToChat = opts.sendToChat ?? null;
        const resizer = h('div', {
            class: 'term-resizer',
            role: 'separator',
            'aria-orientation': 'horizontal',
            'aria-label': '调整终端高度',
            title: '拖动调整高度（双击重置）',
        });
        const clampHeight = (y) => {
            const vh = globalThis.innerHeight || 800;
            const max = Math.max(140, Math.min(560, Math.floor(vh * 0.62)));
            return Math.max(140, Math.min(max, Math.round(vh - y)));
        };
        resizer.addEventListener('pointerdown', (e) => {
            if (e.button !== 0)
                return;
            e.preventDefault();
            let dragging = true;
            try { resizer.setPointerCapture?.(e.pointerId); } catch { }
            document.body?.classList.add('resizing-v');
            const move = (ev) => {
                if (!dragging || !Number.isFinite(ev.clientY))
                    return;
                this.el.style.setProperty('--term-h', `${clampHeight(ev.clientY)}px`);
            };
            const finish = () => {
                if (!dragging)
                    return;
                dragging = false;
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', finish);
                window.removeEventListener('pointercancel', finish);
                document.body?.classList.remove('resizing-v');
            };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', finish);
            window.addEventListener('pointercancel', finish);
        });
        resizer.addEventListener('dblclick', () => this.el.style.setProperty('--term-h', '260px'));
        this.stopBtn = h('button', {
            class: 'btn sm term-stop',
            type: 'button',
            hidden: true,
            title: '停止正在运行的命令（Ctrl+C）',
            onclick: () => this.tid && void call('term.kill', this.tid),
        }, icon('stop'), '停止');
        const askBtn = this.onSendToChat ? h('button', {
            class: 'btn sm ghost term-ask',
            type: 'button',
            title: '把终端最近输出带入对话输入框，让 JANUS 帮忙分析',
            onclick: () => this.sendOutputToChat(),
        }, icon('spark'), '问 JANUS') : null;
        const copyBtn = iconBtn('copy', '复制终端输出', () => {
            const t = this.out.textContent?.trim();
            if (!t)
                return toast('终端还没有输出');
            void copyText(t);
        }, 'sm');
        this.el = h('div', { class: 'terminal', hidden: true },
            resizer,
            h('div', { class: 'thead' },
                icon('terminal', 'term-ic'),
                h('span', null, '终端'),
                this.cwdEl,
                this.runPill,
                h('span', { class: 'grow' }),
                this.stopBtn,
                askBtn,
                copyBtn,
                iconBtn('trash', '清空', () => this.out.replaceChildren(), 'sm'),
                iconBtn('x', '关闭（Ctrl+`）', close, 'sm')),
            this.out,
            h('div', { class: 'tin' }, h('span', { style: 'color: var(--accent-ink)' }, '❯'), this.input));
        this.input.addEventListener('keydown', e => {
            if (e.key === 'Enter' && !e.isComposing)
                void this.run();
            else if (e.key === 'c' && e.ctrlKey && this.tid && !this.input.selectionEnd)
                void call('term.kill', this.tid);
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                if (!this.history.length)
                    return;
                this.hi = Math.max(-1, Math.min(this.history.length - 1, this.hi + (e.key === 'ArrowUp' ? 1 : -1)));
                this.input.value = this.hi < 0 ? '' : this.history[this.hi];
            }
        });
    }
    syncRunning() {
        const running = Boolean(this.tid);
        this.runPill.hidden = !running;
        this.stopBtn.hidden = !running;
    }
    sendOutputToChat() {
        const raw = (this.out.textContent ?? '').trim();
        if (!raw)
            return toast('终端还没有输出');
        const snippet = raw.length > 4000 ? `…（已截取末尾 4000 字符）\n${raw.slice(-4000)}` : raw;
        this.onSendToChat?.(`帮我看看这段终端输出：\n\`\`\`text\n${snippet}\n\`\`\`\n`);
    }
    show() {
        this.el.hidden = false;
        this.cwdEl.textContent = locLabel(this.cwd());
        this.input.focus();
    }
    /** 2.6.72：将对话中的命令片段清洗后安全填入终端输入框（不自动回车执行） */
    fillCommand(raw) {
        const cmd = cleanShellSnippet(raw);
        this.show();
        if (!cmd)
            return false;
        this.input.value = cmd;
        this.input.focus();
        try { this.input.setSelectionRange?.(cmd.length, cmd.length); } catch { }
        return true;
    }
    hide() {
        this.el.hidden = true;
    }
    print(text, cls = '') {
        const atBottom = this.out.scrollTop + this.out.clientHeight >= this.out.scrollHeight - 30;
        this.out.append(cls ? h('span', { class: cls }, text) : document.createTextNode(text));
        if (atBottom)
            this.out.scrollTop = this.out.scrollHeight;
    }
    async run() {
        const cmd = this.input.value.trim();
        if (!cmd || this.tid)
            return;
        this.history.unshift(cmd);
        this.hi = -1;
        this.input.value = '';
        this.cwdEl.textContent = locLabel(this.cwd());
        if (cmd === 'clear' || cmd === 'cls')
            return void this.out.replaceChildren();
        this.print(`❯ ${cmd}\n`, 'cmdline');
        try {
            this.tid = await call('term.run', this.cwd(), cmd);
            this.syncRunning();
        }
        catch (e) {
            this.tid = null;
            this.syncRunning();
            errorToast(e);
        }
    }
    onEvent(tid, chunk, exit) {
        if (tid !== this.tid)
            return;
        if (chunk)
            this.print(chunk);
        if (exit !== undefined) {
            if (exit)
                this.print(`[退出码 ${exit}]\n`, 'cmdline');
            this.tid = null;
            this.syncRunning();
        }
    }
}
