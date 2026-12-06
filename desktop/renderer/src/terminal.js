// 底部终端面板 v2：在项目目录里跑命令（非交互式；SSH 项目在服务器上跑），支持拖拽调高、
// 运行状态胶囊与一键停止、复制输出、以及一键「问 solo」将输出带入对话排查。
import { call } from './api.js';
import { h, icon, iconBtn, locLabel } from './dom.js';
import { cleanShellSnippet } from './markdown.js';
import { copyText, errorToast, toast } from './ui.js';

const MAX_LAST_OUT_CHARS = 16_000;

/** 2.6.75：为失败命令构造精炼的「让 JANUS 诊断报错」提示词（纯函数，便于单测） */
export function formatTerminalFixPrompt(cmd, exitCode, output, maxChars = 4000) {
    const cleanCmd = String(cmd ?? '').trim();
    const raw = String(output ?? '').trim();
    const snippet = raw.length > maxChars ? `…（已截取末尾 ${maxChars} 字符）\n${raw.slice(-maxChars)}` : raw;
    if (Number.isFinite(exitCode) && exitCode !== 0 && cleanCmd) {
        return `这条终端命令执行失败（退出码 ${exitCode}），请帮我定位原因并给出修复命令或代码改动：\n- 命令：\`${cleanCmd}\`\n\`\`\`text\n${snippet || '(无输出)'}\n\`\`\`\n`;
    }
    return `帮我看看这段终端输出：\n\`\`\`text\n${snippet}\n\`\`\`\n`;
}

/** 2.6.75：在命令历史中反向模糊搜索匹配项（供 Ctrl+R 使用） */
export function findHistoryMatch(history, query, startIdx = 0) {
    const list = Array.isArray(history) ? history : [];
    const q = String(query ?? '').trim().toLowerCase();
    if (!list.length) return -1;
    const from = Math.max(0, startIdx);
    if (!q) return from < list.length ? from : 0;
    for (let i = from; i < list.length; i++) {
        if (String(list[i]).toLowerCase().includes(q)) return i;
    }
    for (let i = 0; i < from && i < list.length; i++) {
        if (String(list[i]).toLowerCase().includes(q)) return i;
    }
    return -1;
}

export class Terminal {
    el;
    out = h('div', { class: 'tout' });
    input = h('input', { placeholder: '输入命令，回车运行（Ctrl+C 停止，↑/↓ 翻历史，Ctrl+R 搜历史）', spellcheck: false });
    cwdEl = h('span', { class: 'mono', style: 'overflow:hidden; text-overflow:ellipsis; white-space:nowrap' });
    runPill = h('span', { class: 'term-run-pill', hidden: true }, h('i'), h('span', null, '运行中'));
    revBar;
    revInput;
    revMatchEl;
    revIdx = -1;
    revOpen = false;
    stopBtn;
    rerunBtn;
    askBtn;
    tid = null;
    history = [];
    hi = -1;
    lastCmd = '';
    lastCmdOut = '';
    lastExitCode = null;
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
        this.rerunBtn = h('button', {
            class: 'btn sm ghost term-rerun',
            type: 'button',
            hidden: true,
            title: '重新运行上一条命令',
            onclick: () => void this.rerunLast(),
        }, icon('history'), '重跑');
        this.askBtn = this.onSendToChat ? h('button', {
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
        this.revInput = h('input', {
            class: 'term-rev-in',
            placeholder: '搜索历史命令（Ctrl+R 下一条 · Enter 填入 · Esc 退出）',
            spellcheck: false,
        });
        this.revMatchEl = h('span', { class: 'term-rev-match mono' });
        this.revBar = h('div', { class: 'term-rev-bar', hidden: true },
            h('span', { class: 'term-rev-lbl' }, '历史快搜'),
            this.revInput,
            this.revMatchEl,
            iconBtn('x', '关闭历史搜索', () => this.closeReverseSearch(), 'sm'));
        this.revInput.addEventListener('input', () => this.updateReverseSearch(0));
        this.revInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                this.closeReverseSearch();
            }
            else if (e.key.toLowerCase() === 'r' && e.ctrlKey) {
                e.preventDefault();
                this.updateReverseSearch(this.revIdx + 1);
            }
            else if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                const hit = this.revIdx >= 0 ? this.history[this.revIdx] : '';
                this.closeReverseSearch();
                if (hit) {
                    this.input.value = hit;
                    try { this.input.setSelectionRange?.(hit.length, hit.length); } catch { }
                }
            }
        });
        this.el = h('div', { class: 'terminal', hidden: true },
            resizer,
            h('div', { class: 'thead' },
                icon('terminal', 'term-ic'),
                h('span', null, '终端'),
                this.cwdEl,
                this.runPill,
                h('span', { class: 'grow' }),
                this.stopBtn,
                this.rerunBtn,
                this.askBtn,
                copyBtn,
                iconBtn('trash', '清空', () => {
                    this.out.replaceChildren();
                    this.lastCmdOut = '';
                    this.lastExitCode = null;
                    this.syncRunning();
                }, 'sm'),
                iconBtn('x', '关闭（Ctrl+`）', close, 'sm')),
            this.out,
            this.revBar,
            h('div', { class: 'tin' }, h('span', { style: 'color: var(--accent-ink)' }, '❯'), this.input));
        this.input.addEventListener('keydown', e => {
            if (e.key === 'Enter' && !e.isComposing)
                void this.run();
            else if (e.key === 'c' && e.ctrlKey && this.tid && !this.input.selectionEnd)
                void call('term.kill', this.tid);
            else if (e.key.toLowerCase() === 'r' && e.ctrlKey) {
                e.preventDefault();
                this.openReverseSearch();
            }
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                if (!this.history.length)
                    return;
                this.hi = Math.max(-1, Math.min(this.history.length - 1, this.hi + (e.key === 'ArrowUp' ? 1 : -1)));
                this.input.value = this.hi < 0 ? '' : this.history[this.hi];
            }
        });
    }
    openReverseSearch() {
        if (!this.history.length) return toast('当前终端还没有历史命令');
        this.revOpen = true;
        this.revBar.hidden = false;
        this.revInput.value = '';
        this.updateReverseSearch(0);
        this.revInput.focus();
    }
    updateReverseSearch(startIdx = 0) {
        const idx = findHistoryMatch(this.history, this.revInput.value, startIdx);
        this.revIdx = idx;
        this.revMatchEl.textContent = idx >= 0 ? this.history[idx] : '（无匹配）';
    }
    closeReverseSearch() {
        this.revOpen = false;
        this.revBar.hidden = true;
        this.input.focus();
    }
    syncRunning() {
        const running = Boolean(this.tid);
        this.runPill.hidden = !running;
        this.stopBtn.hidden = !running;
        this.rerunBtn.hidden = running || !this.lastCmd;
        if (this.askBtn) {
            const failed = !running && Number.isFinite(this.lastExitCode) && this.lastExitCode !== 0 && Boolean(this.lastCmd);
            this.askBtn.classList.toggle('term-ask-err', failed);
            this.askBtn.replaceChildren(icon(failed ? 'alert' : 'spark'), failed ? `诊断报错 (${this.lastExitCode})` : '问 JANUS');
            this.askBtn.title = failed
                ? `一键把失败命令「${this.lastCmd.slice(0, 60)}」与报错输出发给 JANUS 诊断修复`
                : '把终端最近输出带入对话输入框，让 JANUS 帮忙分析';
        }
    }
    async rerunLast() {
        if (this.tid || !this.lastCmd) return;
        this.input.value = this.lastCmd;
        await this.run();
    }
    sendOutputToChat(preferFailure = true) {
        if (preferFailure && Number.isFinite(this.lastExitCode) && this.lastExitCode !== 0 && this.lastCmd) {
            const payload = this.lastCmdOut.trim() || (this.out.textContent ?? '').trim();
            this.onSendToChat?.(formatTerminalFixPrompt(this.lastCmd, this.lastExitCode, payload));
            return;
        }
        const raw = (this.out.textContent ?? '').trim();
        if (!raw)
            return toast('终端还没有输出');
        this.onSendToChat?.(formatTerminalFixPrompt('', 0, raw));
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
        if (this.history[0] !== cmd)
            this.history.unshift(cmd);
        if (this.history.length > 200)
            this.history.length = 200;
        this.hi = -1;
        this.input.value = '';
        this.cwdEl.textContent = locLabel(this.cwd());
        if (cmd === 'clear' || cmd === 'cls') {
            this.out.replaceChildren();
            this.lastCmdOut = '';
            this.lastExitCode = null;
            this.syncRunning();
            return;
        }
        this.lastCmd = cmd;
        this.lastCmdOut = '';
        this.lastExitCode = null;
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
        if (chunk) {
            this.print(chunk);
            this.lastCmdOut = (this.lastCmdOut + chunk).slice(-MAX_LAST_OUT_CHARS);
        }
        if (exit !== undefined) {
            this.lastExitCode = Number(exit);
            if (exit) {
                const failedCmd = this.lastCmd;
                const failedOut = this.lastCmdOut;
                const line = h('span', { class: 'cmdline term-exit-err' }, `[退出码 ${exit}] `);
                if (this.onSendToChat) {
                    line.append(h('button', {
                        type: 'button',
                        class: 'term-inline-fix',
                        onclick: () => this.onSendToChat?.(formatTerminalFixPrompt(failedCmd, Number(exit), failedOut)),
                    }, '让 JANUS 诊断 →'));
                }
                line.append(document.createTextNode('\n'));
                this.out.append(line);
                this.out.scrollTop = this.out.scrollHeight;
            }
            this.tid = null;
            this.syncRunning();
        }
    }
}
