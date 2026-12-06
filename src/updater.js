// JANUS Desktop 更新：GitHub Releases 或自定义 latest.json。
// SHA-256 核对的是清单与文件是否一致，不替代对发布源的信任。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function parseSemver(raw) {
    if (typeof raw !== 'string') return null;
    const clean = raw.trim().replace(/^v/i, '');
    const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.exec(clean);
    if (!m || m[4]?.split('.').some(id => /^0\d+$/.test(id))) return null;
    const [major, minor, patch] = m.slice(1, 4).map(Number);
    if (![major, minor, patch].every(Number.isSafeInteger)) return null;
    return { major, minor, patch, pre: m[4] || '', raw: clean };
}

export function compareSemver(a, b) {
    const pa = parseSemver(a), pb = parseSemver(b);
    if (!pa || !pb) return 0; // Older callers expect equality. Validate separately at trust boundaries.
    for (const k of ['major', 'minor', 'patch']) {
        if (pa[k] !== pb[k]) return pa[k] > pb[k] ? 1 : -1;
    }
    if (!pa.pre || !pb.pre) return Number(!pa.pre) - Number(!pb.pre);
    const left = pa.pre.split('.'), right = pb.pre.split('.');
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
        const x = left[i], y = right[i];
        if (x === y) continue;
        const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
        if (xn !== yn) return xn ? -1 : 1;
        if (xn && x.length !== y.length) return x.length > y.length ? 1 : -1;
        return x > y ? 1 : -1; // ASCII order; numeric identifiers of equal length sort lexically.
    }
    return Math.sign(left.length - right.length);
}

/** 2.6.64：默认官方 GitHub Releases 更新源 */
export const OFFICIAL_UPDATE_SOURCE = 'tools-web/JANUS';

/** 规范化用户或发行版配置的更新源（支持 owner/repo、GitHub URL 或自定义 latest.json URL） */
export function parseUpdateSource(raw) {
    const s = String(raw || '').trim();
    if (!s)
        return null;
    if (/^https?:\/\/.+\.json(?:[?#].*)?$/i.test(s))
        return { kind: 'feed', feedUrl: s, label: s };
    const ghShort = s.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
    if (ghShort) {
        const repo = `${ghShort[1]}/${ghShort[2].replace(/\.git$/i, '')}`;
        return { kind: 'github', repo, apiUrl: `https://api.github.com/repos/${repo}/releases/latest`, fallbackFeedUrl: `https://github.com/${repo}/releases/latest/download/latest.json`, label: `GitHub · ${repo}` };
    }
    const ghUrl = s.match(/^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git|\/releases.*|\/)?$/i);
    if (ghUrl) {
        const repo = `${ghUrl[1]}/${ghUrl[2]}`;
        return { kind: 'github', repo, apiUrl: `https://api.github.com/repos/${repo}/releases/latest`, fallbackFeedUrl: `https://github.com/${repo}/releases/latest/download/latest.json`, label: `GitHub · ${repo}` };
    }
    if (/^https?:\/\//i.test(s)) {
        const feedUrl = /\.json(?:[?#].*)?$/i.test(s) ? s : `${s.replace(/\/+$/, '')}/latest.json`;
        return { kind: 'feed', feedUrl, label: feedUrl };
    }
    return null;
}

class IntegrityError extends Error {}
function versionOf(value) {
    const parsed = parseSemver(value);
    if (!parsed) throw new IntegrityError('更新版本号格式无效');
    return parsed.raw;
}

function sizeOf(value) {
    if (value === undefined || value === 0) return 0; // Historical feeds use 0 for unknown.
    if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) value = Number(value);
    if (!Number.isSafeInteger(value) || value <= 0) throw new IntegrityError('安装包大小必须是有效的字节数');
    return value;
}

function hashOf(value) {
    if (value === undefined || value === '') return '';
    if (typeof value !== 'string' || !/^[\da-f]{64}$/i.test(value.trim()))
        throw new IntegrityError('安装包 SHA-256 格式无效');
    return value.trim().toLowerCase();
}

function installerName(name, version) {
    if (typeof name !== 'string' || name !== name.trim() || !/^.+\.exe$/i.test(name) ||
        /[\\/:*?"<>|\x00-\x1f]/.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name))
        throw new IntegrityError('安装包文件名无效，请在清单中指定单个 .exe 文件名');
    const embedded = /^(?:janus|solo)-setup-(v?\d+\.\d+\.\d+)\.exe$/i.exec(name);
    if (embedded && versionOf(embedded[1]) !== version.split('+')[0])
        throw new IntegrityError('安装包文件名版本与更新清单不一致');
    return name;
}

function httpURL(raw, base) {
    try {
        if (typeof raw === 'string' && raw.trim()) {
            const u = new URL(raw, base);
            if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return u.href;
        }
    } catch { }
    throw new IntegrityError('更新地址无效，仅支持 HTTP(S) 下载地址');
}

function urlFileName(downloadUrl) {
    try { return decodeURIComponent(new URL(downloadUrl).pathname.split('/').at(-1)); }
    catch { throw new IntegrityError('安装包下载地址文件名编码无效'); }
}

function checkUrlName(downloadUrl, fileName) {
    const basename = urlFileName(downloadUrl);
    if (/\.exe$/i.test(basename) && basename.toLowerCase() !== fileName.toLowerCase())
        throw new IntegrityError('安装包文件名与清单下载地址不一致');
}

function singleHash(values) {
    const hashes = new Set(values.filter(Boolean).map(hashOf));
    if (hashes.size > 1) throw new IntegrityError('同一安装包的 SHA-256 声明互相矛盾');
    return [...hashes][0] || '';
}

// Named records from sha256sum or a bare hash in the exact sibling sidecar.
// Never borrow a hash from another executable, an arbitrary asset or release prose.
function namedHash(text, name, bare = false) {
    const matches = [];
    for (const line of text.trim().split(/\r?\n/)) {
        const m = /^([\da-f]{64})\s+\*?(?:\.\/)?(.+)$/i.exec(line.trim());
        if (m && m[2].toLowerCase() === name.toLowerCase()) matches.push(m[1]);
        else if (bare && /^[\da-f]{64}$/i.test(line.trim())) matches.push(line.trim());
    }
    return singleHash(matches);
}

async function githubInstaller(assets, version, notes, get) {
    const installers = assets.filter(a => /(?:^|[-_. ])(?:setup|installer)\b.*\.exe$/i.test(a?.name));
    let choices = assets.filter(a => /^janus-setup.*\.exe$/i.test(a?.name));
    if (!choices.length) choices = assets.filter(a => /^solo-setup-.*\.exe$/i.test(a?.name));
    if (!choices.length) choices = installers;
    if (choices.length !== 1) throw new IntegrityError('GitHub Release 未找到唯一的 Windows 安装包');
    const exe = choices[0], fileName = installerName(exe.name, version);
    const downloadUrl = httpURL(exe.browser_download_url);
    checkUrlName(downloadUrl, fileName);
    const size = sizeOf(exe.size);
    const sidecars = assets.filter(a => [fileName + '.sha256', fileName + '.sha256.txt']
        .some(n => n.toLowerCase() === String(a?.name).toLowerCase()));
    const sums = sidecars.length ? sidecars : assets.filter(a => /^(?:sha256sums?|checksums\.sha256)(?:\.txt)?$/i.test(a?.name));
    const hashes = [];
    if (exe.digest != null) {
        if (typeof exe.digest !== 'string' || !/^sha256:/i.test(exe.digest)) throw new IntegrityError('GitHub 安装包摘要格式无效');
        const digest = hashOf(exe.digest.slice(7));
        if (!digest) throw new IntegrityError('GitHub 安装包摘要为空');
        hashes.push(digest);
    }
    for (const asset of sums) {
        const res = await get(httpURL(asset.browser_download_url));
        if (!res.ok) throw new IntegrityError('读取安装包校验文件失败（HTTP ' + res.status + '）');
        const hash = namedHash(await res.text(), fileName, sidecars.length > 0);
        if (!hash) throw new IntegrityError('校验文件没有对应所选安装包的 SHA-256');
        hashes.push(hash);
    }
    if (!hashes.length) {
        hashes.push(namedHash(notes, fileName));
        // Historical single-installer releases explicitly labelled the digest.
        if (!hashes[0] && installers.length === 1 && installers[0] === exe) {
            for (const match of notes.matchAll(/^[ \t]*SHA-?256:[ \t]*([\da-f]{64})[ \t]*\r?$/gim)) hashes.push(match[1]);
        }
    }
    return { fileName, downloadUrl, size, sha256: singleHash(hashes) };
}

function feedInstaller(data, version, base) {
    const explicit = data.fileName ?? data.file;
    const target = data.url ?? data.downloadUrl ?? explicit;
    if (!target) throw new IntegrityError('更新清单缺少安装包下载地址或文件名');
    const downloadUrl = httpURL(target, base);
    const basename = urlFileName(downloadUrl);
    const fileName = installerName(explicit ?? (/\.exe$/i.test(basename) ? basename : 'solo-setup-' + version + '.exe'), version);
    checkUrlName(downloadUrl, fileName);
    return { fileName, downloadUrl, size: sizeOf(data.size), sha256: hashOf(data.sha256) };
}

export async function checkRemoteUpdate({ currentVersion, source, fetchImpl = fetch, signal } = {}) {
    const parsed = parseUpdateSource(source);
    if (!parsed) throw new Error('尚未配置有效的更新源（请填写 GitHub 仓库 owner/repo 或 latest.json 地址）');
    const current = versionOf(currentVersion);
    let github = parsed.kind === 'github';
    let feedBase = parsed.feedUrl || '';
    const headers = { 'User-Agent': 'JANUS-desktop/' + current, Accept: 'application/json' };
    const get = url => fetchImpl(url, { headers, redirect: 'follow', signal });
    let res = await get(httpURL(github ? parsed.apiUrl : parsed.feedUrl));
    // 2.6.64：GitHub API 匿名 IP 容易撞 60 次/小时限流（HTTP 403/429）或短暂 5xx，自动降级直读零限流的 releases/latest/download/latest.json
    if (!res.ok && github && parsed.fallbackFeedUrl && (res.status === 403 || res.status === 429 || res.status >= 500)) {
        const fbRes = await get(httpURL(parsed.fallbackFeedUrl)).catch(() => null);
        if (fbRes?.ok) {
            res = fbRes;
            github = false;
            feedBase = fbRes.url && /^https?:\/\//i.test(fbRes.url) ? fbRes.url : parsed.fallbackFeedUrl;
        }
    }
    if (!res.ok) throw new Error('获取更新清单失败（HTTP ' + res.status + '）');
    let data;
    try { data = await res.json(); }
    catch { checkAbort(signal); throw new IntegrityError('更新清单不是有效的 JSON，请检查更新源'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new IntegrityError('更新清单格式无效');
    const latestVersion = versionOf(github ? data.tag_name ?? data.name : data.version ?? data.tag_name);
    const notes = String(github ? data.body ?? '' : data.notes ?? data.changelog ?? '').trim();
    const installer = github
        ? await githubInstaller(Array.isArray(data.assets) ? data.assets : [], latestVersion, notes, get)
        : feedInstaller(data, latestVersion, feedBase);
    return {
        ok: true, hasUpdate: compareSemver(latestVersion, current) > 0, currentVersion: current,
        latestVersion, ...installer, notes, publishedAt: String(data.publishedAt ?? data.published_at ?? ''),
        sourceLabel: parsed.label, checkedAt: Date.now(),
    };
}

export function sha256File(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const rs = fs.createReadStream(filePath);
        rs.on('error', reject);
        rs.on('data', chunk => hash.update(chunk));
        rs.on('end', () => resolve(hash.digest('hex')));
    });
}

function checkSize(actual, expected) {
    if (expected && actual !== expected) throw new IntegrityError('安装包大小不匹配（期望 ' + expected + ' 字节，实际 ' + actual + ' 字节）');
    if (actual < 1024) throw new IntegrityError('安装包过小，请检查网络或更新源');
}

async function inspectFile(filePath) {
    const before = await fs.promises.lstat(filePath);
    if (!before.isFile()) throw new IntegrityError('安装包不是普通文件');
    const sha256 = await sha256File(filePath);
    const after = await fs.promises.lstat(filePath);
    if (!after.isFile() || ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(k => before[k] !== after[k]))
        throw new IntegrityError('安装包在校验期间发生变化，请重新下载');
    return { size: after.size, sha256 };
}

// Never rely on a "verified" flag saved by an earlier download. Re-read immediately before launch.
export async function verifyDownloadedUpdate(downloaded, info) {
    if (downloaded?.verified !== true || !info?.sha256)
        throw new IntegrityError('安装包未通过 SHA-256 校验，不能自动安装');
    const version = versionOf(info.latestVersion);
    if (versionOf(downloaded.version) !== version) throw new IntegrityError('下载版本与更新清单不一致');
    const name = installerName(info.fileName, version);
    const filePath = downloaded.filePath;
    if (typeof filePath !== 'string' || path.basename(filePath).toLowerCase() !== name.toLowerCase())
        throw new IntegrityError('下载文件名与更新清单不一致');
    const wantHash = hashOf(info.sha256);
    if (hashOf(downloaded.sha256) !== wantHash) throw new IntegrityError('下载记录与更新清单 SHA-256 不一致');
    let disk;
    try { disk = await inspectFile(filePath); }
    catch (e) { throw new IntegrityError('无法复核安装包，请重新下载：' + e.message); }
    checkSize(disk.size, sizeOf(info.size));
    checkSize(disk.size, sizeOf(downloaded.size));
    if (disk.sha256 !== wantHash) throw new IntegrityError('安装前 SHA-256 校验失败，文件已变化，请重新下载');
    return true;
}

function checkAbort(signal) {
    if (signal?.aborted) throw new IntegrityError('更新下载已取消');
}

async function* chunks(res) {
    if (res.body?.getReader) {
        const reader = res.body.getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                yield value;
            }
        } finally {
            await reader.cancel?.().catch(() => {});
            reader.releaseLock?.();
        }
    } else if (res.body?.[Symbol.asyncIterator]) yield* res.body;
    else yield Buffer.from(await res.arrayBuffer());
}

async function stageDownload(res, part, expected, wantHash, signal, onProgress) {
    const encoding = res.headers?.get?.('content-encoding');
    const length = res.headers?.get?.('content-length');
    // HTTP Content-Length describes wire bytes, not the decoded installer, when compressed.
    const declared = length != null && (!encoding || /^identity$/i.test(encoding)) ? sizeOf(length) : 0;
    if (declared && expected && declared !== expected) {
        await res.body?.cancel?.().catch(() => {});
        throw new IntegrityError('下载响应大小与更新清单不一致');
    }
    const totalBytes = expected || declared;
    const hash = crypto.createHash('sha256');
    let size = 0, lastEmit = 0;
    const handle = await fs.promises.open(part, 'wx', 0o600);
    try {
        for await (const chunk of chunks(res)) {
            checkAbort(signal);
            const bytes = Buffer.from(chunk);
            size += bytes.length;
            if (totalBytes && size > totalBytes) throw new IntegrityError('下载文件超过声明大小');
            hash.update(bytes);
            await handle.writeFile(bytes);
            const now = Date.now();
            if (now - lastEmit >= 120 || size === totalBytes) {
                lastEmit = now;
                const percent = totalBytes ? Math.min(98, Math.round(size / totalBytes * 98)) : 50;
                onProgress({ stage: 'downloading', percent, downloadedBytes: size, totalBytes,
                    message: '正在下载更新包（' + (size / 1048576).toFixed(1) + ' MB）…' });
            }
            checkAbort(signal);
        }
        checkSize(size, totalBytes);
        const sha256 = hash.digest('hex');
        if (wantHash && sha256 !== wantHash) throw new IntegrityError('SHA-256 校验失败，已丢弃受损文件');
        await handle.sync();
        return { size, sha256 };
    } finally {
        await handle.close();
    }
}

/** 每次尝试独占临时文件，完成并校验后才替换缓存。 */
export async function downloadUpdate({
    downloadUrl, version, fileName, expectedSha256 = '', expectedSize = 0,
    destDir = path.join(os.tmpdir(), 'solo-updates'), fetchImpl = fetch, signal, onProgress = () => {},
} = {}) {
    const url = httpURL(downloadUrl);
    version = versionOf(version);
    const basename = urlFileName(url);
    const name = installerName(fileName ?? (/\.exe$/i.test(basename) ? basename : 'solo-setup-' + version + '.exe'), version);
    checkUrlName(url, name);
    const filePath = path.join(destDir, name);
    const wantHash = hashOf(expectedSha256), expected = sizeOf(expectedSize);
    const verified = Boolean(wantHash);
    function finish({ size, sha256 }, cached) {
        onProgress({ stage: verified ? 'verified' : 'unverified', percent: 100, downloadedBytes: size, totalBytes: size,
            message: verified ? (cached ? '已命中本地缓存，' : '下载完成，') + 'SHA-256 校验通过' : '下载完成，缺少 SHA-256，不能自动安装' });
        return { version, filePath, sha256, size, verified, cached };
    }

    checkAbort(signal);
    await fs.promises.mkdir(destDir, { recursive: true });
    if (wantHash) {
        const disk = await inspectFile(filePath).catch(e => { if (e.code !== 'ENOENT') throw e; });
        if (disk?.sha256 === wantHash) {
            checkAbort(signal);
            checkSize(disk.size, expected);
            return finish(disk, true);
        }
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
        checkAbort(signal);
        const part = filePath + '.' + crypto.randomUUID() + '.part';
        let result;
        try {
            onProgress({ stage: 'downloading', percent: 0, downloadedBytes: 0, totalBytes: expected,
                message: '正在连接更新源（第 ' + attempt + ' 次尝试）…' });
            checkAbort(signal);
            const res = await fetchImpl(url, { headers: { 'User-Agent': 'JANUS-updater' }, redirect: 'follow', signal });
            if (!res.ok) throw new Error('下载更新包失败（HTTP ' + res.status + '）');
            result = await stageDownload(res, part, expected, wantHash, signal, onProgress);
            checkAbort(signal);
            fs.renameSync(part, filePath);
        } catch (e) {
            if (e.code !== 'EEXIST') await fs.promises.rm(part, { force: true });
            checkAbort(signal);
            if (e instanceof IntegrityError || attempt === 3) throw e;
            await delay(1200 * attempt, undefined, { signal }).catch(err => { checkAbort(signal); throw err; });
            continue;
        }
        return finish(result, false);
    }
}

/** 构建标准 latest.json 发布清单。 */
export function buildLatestManifest({ version, fileName, sha256, size, notes = '', downloadBaseUrl = '' }) {
    version = versionOf(version);
    const file = installerName(fileName ?? ('solo-setup-' + version + '.exe'), version);
    const url = downloadBaseUrl ? httpURL(encodeURIComponent(file), String(downloadBaseUrl).replace(/\/+$/, '') + '/') : file;
    return { version, fileName: file, url, sha256: hashOf(sha256), size: sizeOf(size),
        publishedAt: new Date().toISOString(), notes: String(notes || '').trim() };
}

