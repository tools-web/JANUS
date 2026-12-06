// 终端输入：行编辑 + 历史 + Tab 补全 + 粘贴多行；运行中监听 Esc / Ctrl+C；权限询问的单键选择。
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { PATHS } from '../config.js';
import { c } from './term.js';
const stdin = process.stdin;
const stdout = process.stdout;
export class Input {
    history = [];
    keyHandler;
    watching = false;
    constructor() {
        try {
            this.history = fs.readFileSync(PATHS.history, 'utf8').split('\n').filter(Boolean).reverse().slice(0, 1000);
        }
        catch { }
        readline.emitKeypressEvents(stdin);
    }
    saveHistory() {
        try {
            fs.mkdirSync(path.dirname(PATHS.history), { recursive: true });
            fs.writeFileSync(PATHS.history, [...this.history].slice(0, 1000).reverse().join('\n') + '\n');
        }
        catch { }
    }
    /**
     * 读一条输入。连续快速到达的多行（粘贴）合并为一条；行尾 \ 续行。
     * 返回 null 表示退出（Ctrl+D 或连按两次 Ctrl+C）。
     */
    readLine(prompt, completer) {
        return new Promise(resolve => {
            const rl = readline.createInterface({
                input: stdin,
                output: stdout,
                terminal: true,
                prompt,
                history: this.history,
                historySize: 1000,
                removeHistoryDuplicates: true,
                completer,
                tabSize: 2,
            });
            const lines = [];
            let timer;
            let finished = false;
            let ctrlC = false;
            const finish = (v) => {
                if (finished)
                    return;
                finished = true;
                clearTimeout(timer);
                const h = rl.history;
                if (h) {
                    // 多行粘贴不进历史，单行保留
                    if (lines.length > 1)
                        h.splice(0, lines.length);
                    this.history = h;
                }
                rl.close();
                this.saveHistory();
                resolve(v);
            };
            rl.on('line', line => {
                lines.push(line);
                ctrlC = false;
                clearTimeout(timer);
                timer = setTimeout(() => {
                    const last = lines[lines.length - 1];
                    if (last.endsWith('\\')) {
                        lines[lines.length - 1] = last.slice(0, -1);
                        rl.setPrompt(c.dim('… '));
                        rl.prompt();
                        return;
                    }
                    finish(lines.join('\n'));
                }, 30);
            });
            rl.on('SIGINT', () => {
                if (rl.line) {
                    rl.write(null, { ctrl: true, name: 'e' });
                    rl.write(null, { ctrl: true, name: 'u' });
                    return;
                }
                if (lines.length) {
                    // 取消正在续行的多行输入
                    lines.length = 0;
                    rl.setPrompt(prompt);
                    stdout.write('\n');
                    rl.prompt();
                    return;
                }
                if (ctrlC)
                    return finish(null);
                ctrlC = true;
                stdout.write(`\n${c.dim('再按一次 Ctrl+C 退出')}\n`);
                rl.prompt();
            });
            rl.on('close', () => finish(lines.length ? lines.join('\n') : null));
            rl.prompt();
        });
    }
    /** agent 运行期间：接管按键，Esc / Ctrl+C 触发打断。返回停止函数 */
    watch(onInterrupt) {
        if (!stdin.isTTY)
            return () => { };
        this.watching = true;
        stdin.setRawMode(true);
        stdin.resume();
        const h = (s, key) => {
            if (this.keyHandler)
                return this.keyHandler(s, key ?? {});
            if (key?.name === 'escape' || (key?.ctrl && key.name === 'c'))
                onInterrupt();
        };
        stdin.on('keypress', h);
        return () => {
            stdin.off('keypress', h);
            this.watching = false;
            stdin.setRawMode(false);
            stdin.pause();
        };
    }
    /** 等待一个按键（运行期间调用；未在 watch 状态时临时开启 raw 模式） */
    key() {
        return new Promise(resolve => {
            const temp = !this.watching;
            let h;
            if (temp) {
                stdin.setRawMode(true);
                stdin.resume();
                h = (s, key) => this.keyHandler?.(s, key ?? {});
                stdin.on('keypress', h);
            }
            this.keyHandler = (s, key) => {
                this.keyHandler = undefined;
                if (temp && h) {
                    stdin.off('keypress', h);
                    stdin.setRawMode(false);
                    stdin.pause();
                }
                resolve({ ch: s ?? '', key });
            };
        });
    }
    /** 在运行期间临时读一行（例如权限被拒时输入修改意见） */
    async lineDuringRun(prompt, initial = '') {
        const wasWatching = this.watching;
        this.keyHandler = () => { }; // 吞掉 watch 的按键处理，交给 readline
        const rl = readline.createInterface({ input: stdin, output: stdout, terminal: true, prompt });
        const answer = await new Promise(resolve => {
            rl.on('line', l => resolve(l));
            rl.on('SIGINT', () => resolve(''));
            rl.on('close', () => resolve(''));
            rl.prompt();
            if (initial)
                rl.write(initial);
        });
        rl.close();
        this.keyHandler = undefined;
        if (wasWatching && stdin.isTTY) {
            stdin.setRawMode(true);
            stdin.resume();
        }
        return answer;
    }
    /** 输入密钥：回显为 * */
    secret(prompt) {
        return new Promise(resolve => {
            stdout.write(prompt);
            if (!stdin.isTTY) {
                const rl = readline.createInterface({ input: stdin });
                rl.once('line', l => {
                    rl.close();
                    resolve(l.trim());
                });
                return;
            }
            let buf = '';
            stdin.setRawMode(true);
            stdin.resume();
            const h = (s, key) => {
                if (key?.name === 'return' || key?.name === 'enter') {
                    done();
                }
                else if (key?.ctrl && key.name === 'c') {
                    buf = '';
                    done();
                }
                else if (key?.name === 'backspace') {
                    if (buf) {
                        buf = buf.slice(0, -1);
                        stdout.write('\b \b');
                    }
                }
                else if (s && !key?.ctrl && !key?.meta && s.length >= 1 && s >= ' ') {
                    buf += s;
                    stdout.write('*'.repeat(s.length));
                }
            };
            const done = () => {
                stdin.off('keypress', h);
                stdin.setRawMode(false);
                stdin.pause();
                stdout.write('\n');
                resolve(buf.trim());
            };
            stdin.on('keypress', h);
        });
    }
}
/** Tab 补全：/命令 和 @路径 */
export function makeCompleter(cwd, commands) {
    return (line) => {
        if (/^\/\S*$/.test(line)) {
            const all = commands().map(n => `/${n}`);
            const hits = all.filter(n => n.startsWith(line));
            return [hits.length ? hits : all, line];
        }
        const m = line.match(/@([^\s@]*)$/);
        if (m) {
            const partial = m[1];
            const dirPart = partial.includes('/') ? partial.slice(0, partial.lastIndexOf('/') + 1) : '';
            const base = partial.slice(dirPart.length);
            try {
                const entries = fs.readdirSync(path.resolve(cwd, dirPart || '.'), { withFileTypes: true })
                    .filter(e => e.name.startsWith(base) && (base.startsWith('.') || !e.name.startsWith('.')))
                    .map(e => `@${dirPart}${e.name}${e.isDirectory() ? '/' : ''}`);
                return [entries, `@${partial}`];
            }
            catch {
                return [[], line];
            }
        }
        return [[], line];
    };
}
