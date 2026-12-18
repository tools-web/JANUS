import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveSoloHome } from './solo-home.js';

// Only shipped resources can be installed. A diagnostic, model or file cannot
// choose the executable, PowerShell source, destination or command arguments.
const helpers = new Map([
    ['image', new URL('./image-helper.ps1', import.meta.url)],
    ['input', new URL('../desktop/main/computer-input.ps1', import.meta.url)],
    ['ocr', new URL('./local-ocr.ps1', import.meta.url)],
]);
const digest = data => createHash('sha256').update(data).digest('hex');
const preparing = new Map();

async function install(url, name, home) {
    const bundled = await fs.readFile(url);
    if (!bundled.length || bundled.length > 32768) throw new Error('内置组件不完整');
    const hash = digest(bundled);
    const dir = path.join(home, 'helpers', 'v1');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, name + '-' + hash + '.ps1');
    const verify = async () => {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size !== bundled.length) return null;
        const data = await fs.readFile(file);
        return digest(data) === hash ? data : null;
    };
    const installed = await verify().catch(() => null);
    if (installed) return installed;
    const temp = file + '.' + randomUUID() + '.part';
    try {
        await fs.writeFile(temp, bundled, { flag: 'wx', mode: 0o600 });
        await fs.rename(temp, file).catch(async error => {
            if (!await verify().catch(() => null)) throw error;
        });
        const verified = await verify();
        if (!verified) throw new Error('本地组件校验失败');
        return verified;
    } finally {
        await fs.unlink(temp).catch(() => {});
    }
}

export function ensureHelper(name, home = resolveSoloHome()) {
    const url = helpers.get(name);
    if (!url) throw new Error('未知本地组件');
    const key = JSON.stringify([home, name]);
    if (!preparing.has(key))
        preparing.set(key, install(url, name, home).finally(() => preparing.delete(key)));
    return preparing.get(key);
}

// Run the verified bytes, never a path that could change between check and use.
// Input helper source travels as a separate hash-pinned line to keep the
// PowerShell command short. The second line is JSON data, never parsed as code.
// Keep stdin open until the action ends. Closing it signals cooperative abort
// even while PowerShell is compiling, without killing a held key or button.
function inputBootstrap(bytes) {
    return `$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
$script = [Convert]::FromBase64String([Console]::In.ReadLine())
$hash = [Security.Cryptography.SHA256]::Create().ComputeHash($script)
if ([BitConverter]::ToString($hash).Replace('-','') -ne '${digest(bytes)}') { exit 1 }
& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($script).TrimStart([char]65279))) -Cooperative`;
}

export async function runHelper(name, payload, signal, { layout = false } = {}) {
    if (process.platform !== 'win32') throw new Error('此组件仅支持 Windows');
    signal?.throwIfAborted();
    const bytes = await ensureHelper(name);
    signal?.throwIfAborted();
    const input = name === 'input';
    const source = input ? inputBootstrap(bytes) : bytes.toString('utf8').replace(/^\uFEFF/, '');
    const encoded = Buffer.from(source, 'utf16le').toString('base64');
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const maxBuffer = name === 'image' ? 4 * 1024 * 1024 : name === 'ocr' ? (layout ? 512 : 64) * 1024 : 8192;
    return new Promise((resolve, reject) => {
        let cutoff, timedOut = false;
        const cancelInput = () => child.stdin.destroy();
        const child = execFile(exe, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded], {
            windowsHide: true, encoding: 'buffer', maxBuffer, timeout: 20000,
            env: name === 'ocr' ? { ...process.env, JANUS_OCR_LAYOUT: layout ? '1' : '0' } : undefined,
            signal: input ? undefined : signal,
        }, (error, output) => {
            if (input) {
                clearTimeout(cutoff);
                signal?.removeEventListener('abort', cancelInput);
                cancelInput();
            }
            if (signal?.aborted) return reject(new Error('Interrupted'));
            if (error || timedOut) return reject(new Error(timedOut || error.killed ? '本地组件超时，请核对操作结果' : '本地组件运行失败'));
            resolve(output);
        });
        child.stdin.on('error', () => {});
        if (!input) return child.stdin.end(payload);
        signal?.addEventListener('abort', cancelInput, {once:true});
        if (signal?.aborted) return cancelInput();
        // Give the helper time to run its release handlers before the 20s backstop.
        cutoff = setTimeout(() => { timedOut = true; cancelInput(); }, 18000);
        cutoff.unref();
        child.stdin.write(bytes.toString('base64') + '\n' + Buffer.from(payload).toString('base64') + '\n');
    });
}
