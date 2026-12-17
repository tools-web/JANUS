// Standalone Windows x64 executables. Pin the upstream GitHub Release asset,
// its byte size and SHA-256 together. Neither prompts nor diagnostics are URLs.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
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
    {
        id: 'fd', version: '10.5.2', size: 4163584,
        sha256: '2fe8ed92c57e0d1b3a84b66cf69ec8fac15330d0012147a64b4be521bbddfa83',
        url: 'https://github.com/sharkdp/fd/releases/download/v10.5.2/fd-v10.5.2-x86_64-pc-windows-msvc.zip',
        zip: Object.freeze({ size: 1564536, offset: 32275, length: 1515024,
            sha256: '7edac75ef96b7e9a01ebb251a21ee86ea365a09adcfb865f1ec3346a906153b6' }),
    },
    {
        id: 'bat', version: '0.27.0', size: 8411136,
        sha256: '2bbc1d075854847671e92646fa3b8df65265683d82a4e0011dfbcd87e94b40f4',
        url: 'https://github.com/sharkdp/bat/releases/download/v0.27.0/bat-v0.27.0-x86_64-pc-windows-msvc.zip',
        zip: Object.freeze({ size: 4014447, offset: 16765, length: 3952834,
            sha256: '3c0b0a9765bd4679de82a1f2772c522025eea5a1de5f7b97c6fa119c25721b1b' }),
    },
    {
        id: 'mlr', version: '6.24.0', size: 18583552,
        sha256: 'c1cb9e32ecb2ad4917f6aab11b40ab6493d2f1c6bd5748fa574a72e183ba7e9c',
        url: 'https://github.com/johnkerl/miller/releases/download/v6.24.0/miller-6.24.0-windows-amd64.zip',
        zip: Object.freeze({ size: 6429768, offset: 9115, length: 6420339,
            sha256: 'c3f4bfc178b0263dc4cdb4d7da1cf605a16e0ee29b4b0efbce4f459101e5d189' }),
    },
    {
        id: 'scc', version: '4.1.0', size: 18639360,
        sha256: 'b22c38e5bd888d98cdc3987cd125b0041fa1154ed4ef59238052d156461324e8',
        url: 'https://github.com/boyter/scc/releases/download/v4.1.0/scc_Windows_x86_64.zip',
        zip: Object.freeze({ size: 7244303, offset: 33981, length: 7210096,
            sha256: '4a433984f45ff29c94eeb3af6db5b511c58f5bf74063dccedafcbf473cb8ff31' }),
    },
    {
        id: 'dust', version: '1.2.8', size: 2889728,
        sha256: 'af5813e77b7e65ba68d13052fd61bb97074e96eae530148b1693783454a5333f',
        url: 'https://github.com/bootandy/dust/releases/download/v1.2.8/dust-v1.2.8-x86_64-pc-windows-msvc.zip',
        zip: Object.freeze({ size: 1098572, offset: 73, length: 1090633,
            sha256: 'adfbdab0765c72e5e3a8c43ae9e92f4076cdb30c6364b68817301fb85fe44ecd' }),
    },
    {
        id: 'typos', version: '1.53.0', size: 10979840,
        sha256: 'cc23163b983dc2434d2c6fb1e98ef7f2a7601d1057f3c2d6395a148c4c997ed6',
        url: 'https://github.com/crate-ci/typos/releases/download/v1.53.0/typos-v1.53.0-x86_64-pc-windows-msvc.zip',
        zip: Object.freeze({ size: 3277960, offset: 69756, length: 3207034,
            sha256: '275d91f4f695cd26a1f296154e4073ff1efbbe7ebbdd6d041ed5cd5dd96ebf1b' }),
    },
    {
        id: 'sd', version: '1.1.0', size: 2290176,
        sha256: '68a3be6e02d688ff8ecaf80ef6473cf2516442f01070a4d1a5eb69daa3db5234',
        url: 'https://github.com/chmln/sd/releases/download/v1.1.0/sd-v1.1.0-x86_64-pc-windows-msvc.zip',
        zip: Object.freeze({ size: 888027, offset: 12222, length: 874263,
            sha256: '59837c2e7c911099aca1cc46b663bcdc5a949fd3e9fbbaf34fc73e5d5d71007c' }),
    },
    {
        id: 'duf', version: '0.9.1', size: 3410432,
        sha256: 'd30824f5487f7bdaea54df214aa5eb26ec3b85f41c02f706598773e79ce03611',
        url: 'https://github.com/muesli/duf/releases/download/v0.9.1/duf_0.9.1_windows_x86_64.zip',
        zip: Object.freeze({ size: 1362804, offset: 1560, length: 1361084,
            sha256: '503934be81f847d9ddb1b739834217480633435ad16515dd199e372c0b2e1afc' }),
    },
].map(Object.freeze));

const inflate = promisify(inflateRaw);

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
    // A status refresh can check the whole catalog at once. Stream instead of
    // retaining every executable in memory, and cap reads if the file changes.
    const hash = createHash('sha256');
    let length = 0;
    for await (const chunk of createReadStream(file, { signal, end: spec.size })) {
        hash.update(chunk);
        length += chunk.length;
    }
    return length === spec.size && hash.digest('hex') === spec.sha256;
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
    const asset = spec.zip ?? spec;
    const declared = response.headers.get('content-length');
    if (response.status !== 200 || !response.body || response.redirected ||
        (declared !== null && Number(declared) !== asset.size)) {
        await response.body?.cancel().catch(() => {});
        throw response.status === 200 ? integrityError() : new Error('小工具下载失败，请稍后重试。');
    }
    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
        const bytes = Buffer.alloc(asset.size);
        let n = 0;
        while (true) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            if (n + value.byteLength > asset.size) throw integrityError();
            bytes.set(value, n);
            n += value.byteLength;
        }
        signal.throwIfAborted();
        if (n !== asset.size || digest(bytes) !== asset.sha256) throw integrityError();
        if (!spec.zip) return bytes;

        // For this exact upstream ZIP, pin the raw DEFLATE stream of the one
        // x64 .exe. Offset = local header offset + 30 + name and extra lengths.
        // No archive-supplied paths, scripts or other entries are ever used.
        const { offset, length } = spec.zip;
        const exe = await inflate(bytes.subarray(offset, offset + length), { maxOutputLength: spec.size });
        signal.throwIfAborted();
        if (exe.length !== spec.size || digest(exe) !== spec.sha256) throw integrityError();
        return exe;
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
