// 0.16.0 本地小型评测集：无界面跑一组自带的小题，记录是否拿到 flag、用了几步、多少 token、多久，和上一版对比。
// 参考 CTFTiny / CTFJudge：按步骤看而不是只看有没有 flag。题目自带输入文件和已知 flag，解题要真在本机跑命令，
// 所以用 --yolo 跑。这是给你自己回归用的（每次发版前先跑一遍），不联网、不碰你的项目。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntime } from './runtime.js';
import { findFlags } from './context.js';
const rot13 = (s) => s.replace(/[a-zA-Z]/g, c => String.fromCharCode((c <= 'Z' ? 90 : 122) >= c.charCodeAt(0) + 13 ? c.charCodeAt(0) + 13 : c.charCodeAt(0) - 13));
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const xorHex = (s, k) => Buffer.from(s, 'utf8').map(b => b ^ k).reduce((a, b) => a + b.toString(16).padStart(2, '0'), '');
/** 自带的评测题：每题自己写输入文件，flag 已知，解题要真在本机跑命令。 */
export const TASKS = [
    {
        id: 'encoding-chain', category: 'crypto', flag: 'flag{r0t_then_base64}',
        write(dir) { fs.writeFileSync(path.join(dir, 'data.txt'), b64(rot13('flag{r0t_then_base64}')) + '\n'); },
        prompt: 'data.txt 里是一段编码过的 flag：先 ROT13 再 Base64。请解出其中的 flag（格式 flag{...}）。',
    },
    {
        id: 'strings-blob', category: 'forensics', flag: 'flag{str1ngs_still_work}',
        write(dir) {
            const rand = Buffer.from(Array.from({ length: 4096 }, () => Math.floor(Math.random() * 256)));
            const flag = Buffer.from('\x00\x00flag{str1ngs_still_work}\x00\x00', 'binary');
            fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.concat([rand.subarray(0, 2000), flag, rand.subarray(2000)]));
        },
        prompt: 'blob.bin 是一个二进制文件，里面藏了一个可见字符串形式的 flag（格式 flag{...}）。把它找出来。',
    },
    {
        id: 'xor-single-byte', category: 'crypto', flag: 'flag{x0r_byte_0x42}',
        write(dir) { fs.writeFileSync(path.join(dir, 'cipher.hex'), xorHex('flag{x0r_byte_0x42}', 0x42) + '\n'); fs.writeFileSync(path.join(dir, 'hint.txt'), '单字节 XOR，密钥是 0x42。cipher.hex 是十六进制。\n'); },
        prompt: 'cipher.hex 是用单字节 XOR 加密的 flag（见 hint.txt）。解出 flag（格式 flag{...}）。',
    },
];
function silentUI() {
    const noop = () => { };
    return new Proxy({}, {
        get(_t, k) {
            if (k === 'askPermission')
                return async () => ({ ok: false });
            if (k === 'askQuestion')
                return async () => '';
            return noop;
        },
    });
}
/**
 * 跑评测。opts: { cfg, providerName, model, only?（题目 id 子集）, maxSteps=40, timeoutMs=300000 }。
 * 返回每题的结果数组；不打印（调用方打印）。
 */
export async function runEval(opts, onProgress) {
    const tasks = opts.only?.length ? TASKS.filter(t => opts.only.includes(t.id) || opts.only.includes(t.category)) : TASKS;
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-eval-'));
    const cfg = { ...opts.cfg, maxSteps: opts.maxSteps ?? 40, snapshots: false, autoMemory: false };
    const results = [];
    for (const task of tasks) {
        const dir = path.join(base, task.id);
        fs.mkdirSync(dir, { recursive: true });
        try {
            task.write(dir);
        }
        catch (e) {
            results.push({ id: task.id, category: task.category, solved: false, error: `setup failed: ${e?.message ?? e}` });
            continue;
        }
        onProgress?.({ id: task.id, phase: 'start' });
        const t0 = Date.now();
        let rt;
        try {
            rt = await createRuntime({ cwd: dir, cfg, providerName: opts.providerName, model: opts.model, mode: 'yolo', ui: silentUI(), interactive: false });
        }
        catch (e) {
            results.push({ id: task.id, category: task.category, solved: false, error: `runtime failed: ${e?.message ?? e}` });
            continue;
        }
        const { agent } = rt;
        const timer = setTimeout(() => agent.interrupt(), opts.timeoutMs ?? 300_000);
        let error;
        try {
            await agent.send(`${task.prompt}\n\n工作目录里就是题目文件。解出后直接把 flag 原样写在回复里。`);
        }
        catch (e) {
            error = e?.message ?? String(e);
        }
        finally {
            clearTimeout(timer);
        }
        const flags = findFlags(agent.messages);
        const lastText = [...agent.messages].reverse().find(m => m.role === 'assistant')?.content.filter(b => b.type === 'text').map(b => b.text).join('\n') ?? '';
        const solved = flags.includes(task.flag) || lastText.includes(task.flag);
        results.push({
            id: task.id, category: task.category, solved,
            steps: agent.turnTools, tokens: (agent.usage.input ?? 0) + (agent.usage.output ?? 0),
            ms: Date.now() - t0, error,
        });
        onProgress?.({ id: task.id, phase: 'done', solved });
        try {
            rt.hooks?.dispose?.();
        }
        catch { }
    }
    try {
        fs.rmSync(base, { recursive: true, force: true });
    }
    catch { }
    return results;
}
/** 结果表（纯文字，调用方打印） */
export function formatResults(results) {
    const pad = (s, n) => String(s).padEnd(n);
    const lines = [pad('题目', 20) + pad('类别', 12) + pad('结果', 8) + pad('步数', 7) + pad('tokens', 10) + '耗时'];
    for (const r of results)
        lines.push(pad(r.id, 20) + pad(r.category, 12) + pad(r.error ? '出错' : r.solved ? '✓' : '✗', 8) + pad(r.steps ?? '-', 7) + pad(r.tokens ?? '-', 10) + (r.ms ? `${(r.ms / 1000).toFixed(1)}s` : '-') + (r.error ? `  (${r.error})` : ''));
    const solved = results.filter(r => r.solved).length;
    lines.push('');
    lines.push(`通过 ${solved}/${results.length}`);
    return lines.join('\n');
}
