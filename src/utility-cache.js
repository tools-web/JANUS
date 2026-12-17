// Standalone Windows x64 executables. Pin the upstream GitHub Release asset,
// its byte size and SHA-256 together. Neither prompts nor diagnostics are URLs.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveSoloHome } from './solo-home.js';

export const utilityCatalog = Object.freeze([
    {
        id: 'jq', version: '1.8.2', size: 1035264,
        sha256: 'a6fc67fedaf9128a3309a1e2ebb8b986aeccf70122ee46d2cb4849e423f0c627',
        url: 'https://github.com/jqlang/jq/releases/download/jq-1.8.2/jq-windows-amd64.exe',
    },
    {
        id: 'yq', version: '4.55.1', size: 16006656,
        sha256: 'a9d709afb70d6ac5dc1a4e710560158c856b62041ca2759aa7fdb2b1f8929878',
        url: 'https://github.com/mikefarah/yq/releases/download/v4.55.1/yq_windows_amd64.exe',
    },
    {
        id: 'dasel', version: '3.12.1', size: 13168128,
        sha256: '29d73c87bec630fe3188309f043e022d3a1dcb5e282609a1f5727b57f36f2c5a',
        url: 'https://github.com/TomWright/dasel/releases/download/v3.12.1/dasel_windows_amd64.exe',
    },
    {
        id: 'shfmt', version: '3.15.0', size: 3917824,
        sha256: '78a8d36b2e43fb791f47e34a8185f0252da0111dba89f86bc66482d0815859a5',
        url: 'https://github.com/mvdan/sh/releases/download/v3.15.0/shfmt_v3.15.0_windows_amd64.exe',
    },
].map(Object.freeze));

const inFlight = new Map();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const cacheError = () => new Error('本地小工具缓存目录不安全或不可用。');
const integrityError = () => new Error('小工具大小或 SHA-256 校验失败，未安装。');

async function stat(file) {
    try { return await fs.lstat(file); }
    catch (e) { if (e.code === 'ENOENT') return null; throw cacheError(); }
}

// Walk before creating any component. mkdir({recursive:true}) could create an
// unexpected directory below a pre-existing Windows junction.
async function directory(dir, create) {
    let current = path.parse(dir).root;
    for (const name of dir.slice(current.length).split(path.sep)) {
        current = path.join(current, name);
        let info = await stat(current);
        if (!info) {
            if (!create) return false;
            try { await fs.mkdir(current, { mode: 0o700 }); }
            catch (e) { if (e.code !== 'EEXIST') throw cacheError(); }
            info = await stat(current);
        }
        if (!info?.isDirectory() || info.isSymbolicLink()) throw cacheError();
    }
    if (path.relative(dir, await fs.realpath(dir))) throw cacheError();
    return true;
}

async function verified(file, spec, signal) {
    // Do not launch beside an unexpected program, shim or side-loaded library.
    // Parallel JANUS downloads can temporarily share this directory.
    const entries = await fs.readdir(path.dirname(file));
    if (entries.some(name => name !== spec.id + '.exe' && !/^[a-f\d-]{36}\.part$/.test(name)))
        throw cacheError();
    const info = await stat(file);
    if (!info) return false;
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw cacheError();
    if (info.size !== spec.size) return false;
    signal?.throwIfAborted();
    const bytes = await fs.readFile(file, { signal });
    return bytes.length === spec.size && digest(bytes) === spec.sha256;
}

function releaseAsset(location) {
    try {
        const u = new URL(location);
        if (u.origin === 'https://release-assets.githubusercontent.com' &&
            u.pathname.startsWith('/github-production-release-asset/') && !u.username && !u.password)
            return u.href;
    } catch { /* Keep signed redirect targets out of errors. */ }
    throw new Error('小工具下载来源不符合预期。');
}

async function download(spec, signal, fetchImpl) {
    const get = async url => {
        signal.throwIfAborted();
        try {
            return await fetchImpl(url, {
                redirect: 'manual', signal, credentials: 'omit',
                headers: { 'User-Agent': 'JANUS-Desktop' },
            });
        } catch {
            signal.throwIfAborted();
            throw new Error('无法连接小工具发布站点。');
        }
    };
    let response = await get(spec.url);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel().catch(() => {});
        response = await get(releaseAsset(response.headers.get('location')));
    }
    const declared = response.headers.get('content-length');
    if (response.status !== 200 || !response.body || response.redirected ||
        (declared !== null && Number(declared) !== spec.size)) {
        await response.body?.cancel().catch(() => {});
        throw response.status === 200 ? integrityError() : new Error('小工具下载失败，请稍后重试。');
    }
    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
        const bytes = Buffer.alloc(spec.size);
        let n = 0;
        while (true) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            if (n + value.byteLength > spec.size) throw integrityError();
            bytes.set(value, n);
            n += value.byteLength;
        }
        signal.throwIfAborted();
        if (n !== spec.size || digest(bytes) !== spec.sha256) throw integrityError();
        return bytes;
    } catch {
        cancel();
        signal.throwIfAborted();
        throw integrityError();
    } finally {
        signal.removeEventListener('abort', cancel);
        reader.releaseLock();
    }
}

async function install(file, spec, signal, fetchImpl) {
    const dir = path.dirname(file);
    if (await directory(dir, false) && await verified(file, spec, signal)) return file;
    const bytes = await download(spec, signal, fetchImpl);
    signal.throwIfAborted();
    await directory(dir, true);
    const temp = path.join(dir, randomUUID() + '.part');
    try {
        await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o700, signal });
        if (!await directory(dir, false) || !await verified(temp, spec, signal)) throw integrityError();
        if (await verified(file, spec, signal)) return file;
        signal.throwIfAborted();
        try { await fs.rename(temp, file); }
        catch { if (!await verified(file, spec, signal)) throw cacheError(); }
        if (!await directory(dir, false) || !await verified(file, spec, signal)) throw integrityError();
        return file;
    } finally {
        if (await directory(dir, false).catch(() => false)) await fs.unlink(temp).catch(() => {});
    }
}

// Each caller has its own deadline. Only the last cancellation stops a download.
async function join(file, spec, signal, fetchImpl) {
    const key = file;
    let entry = inFlight.get(key);
    if (!entry) {
        const controller = new AbortController();
        entry = { controller, users: 0, task: install(file, spec, controller.signal, fetchImpl) };
        inFlight.set(key, entry);
    }
    entry.users++;
    let onAbort;
    try {
        return await Promise.race([entry.task, new Promise((_, reject) => {
            onAbort = () => reject(signal.reason);
            signal.addEventListener('abort', onAbort, { once: true });
        })]);
    } finally {
        signal.removeEventListener('abort', onAbort);
        if (--entry.users === 0) {
            inFlight.delete(key);
            entry.controller.abort();
        }
    }
}

export function utilityPath(id, home = resolveSoloHome()) {
    const spec = utilityCatalog.find(entry => entry.id === id);
    if (!spec) throw new Error('未知小工具。');
    if (process.platform !== 'win32' || process.arch !== 'x64') return null;
    if (typeof home !== 'string' || !path.isAbsolute(home) || home.split(/[\\/]/).includes('..') ||
        !/^[a-z]:[\\/]/i.test(home) || home.slice(2).includes(':')) throw cacheError();
    return path.resolve(home, 'helpers', 'cli', spec.id + '-' + spec.sha256, spec.id + '.exe');
}

export async function ensureUtility(id, {
    home = resolveSoloHome(), signal, allowDownload = true, timeoutMs = 120000, fetchImpl = globalThis.fetch,
} = {}) {
    const file = utilityPath(id, home);
    if (!file) return null;
    const spec = utilityCatalog.find(entry => entry.id === id);
    signal?.throwIfAborted();
    if (allowDownload !== true) {
        const cached = await directory(path.dirname(file), false) && await verified(file, spec, signal);
        signal?.throwIfAborted();
        return cached ? file : null;
    }
    const timeout = AbortSignal.timeout(Number.isSafeInteger(timeoutMs) ? Math.max(1, Math.min(timeoutMs, 300000)) : 120000);
    return join(file, spec, signal ? AbortSignal.any([signal, timeout]) : timeout, fetchImpl);
}
