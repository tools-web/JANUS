import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { checkRemoteUpdate, compareSemver, downloadUpdate, parseSemver, verifyDownloadedUpdate } from '../../src/updater.js';

export function readDiskVersion(file) {
    try {
        const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).version;
        return typeof value === 'string' ? parseSemver(value)?.raw ?? null : null;
    } catch { return null; }
}
export function pendingVersion(running, disk) {
    return parseSemver(disk) && parseSemver(running) && compareSemver(disk, running) > 0 ? disk : null;
}

// Electron app.getVersion() reads package.json, not the Windows VERSIONINFO.
// Read the resource without executing the target or interpolating its path into code.
export async function readWindowsProductVersion(file) {
    if (process.platform !== 'win32' || !process.env.SystemRoot) return null;
    const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return new Promise(resolve => {
        execFile(exe, ['-NoLogo','-NoProfile','-NonInteractive','-Command',
            '[System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:JANUS_VERSION_TARGET).ProductVersion'],
            {windowsHide:true, timeout:5000, maxBuffer:8192, env:{...process.env, JANUS_VERSION_TARGET:file}},
            (err, stdout) => resolve(err ? null : parseSemver(stdout)?.raw ?? null));
    // execFile may throw before registering a callback (e.g. launch denied).
    // An unavailable PE value must not discard the rest of update.status.
    }).catch(() => null);
}

const stale = () => new Error('更新源或检查结果已变化，请重新检查后再操作。');
const samePackage = (a,b) => a && b && ['latestVersion','downloadUrl','fileName','sha256','size','hasUpdate']
    .every(k => a[k] === b[k]);

// One authoritative selection per desktop process. Never trust an old renderer
// button, an earlier fetch response or a past checksum as permission to launch.
export function createUpdateController({ version, disk, source, launch, emit = () => {},
    check = checkRemoteUpdate, download = downloadUpdate, verify = verifyDownloadedUpdate,
    installerVersion = null }) {
    let lastCheck = null, downloaded = null, selectedSource = '', checking = null, transfer = null;
    let installing = false, launched = false;
    const currentSource = () => String(source() ?? '').trim();
    function announce() {
        emit({ type:'remote-update-available', version:lastCheck?.hasUpdate ? lastCheck.latestVersion : null, info:lastCheck });
    }
    function reset() {
        checking?.abort(); transfer?.abort();
        checking = transfer = lastCheck = downloaded = null;
        selectedSource = '';
        announce();
    }
    function syncSource() {
        if (selectedSource && selectedSource !== currentSource()) reset();
    }
    function status() {
        syncSource();
        if (downloaded && !fs.existsSync(downloaded.filePath)) downloaded = null;
        const diskVersion = disk();
        return { version, diskVersion, diskPending:pendingVersion(version,diskVersion),
            lastCheck:checking ? null : lastCheck, downloaded:checking ? null : downloaded };
    }
    function selection(id) {
        syncSource();
        if (checking || !id || id !== lastCheck?.selectionId || !lastCheck.hasUpdate || !lastCheck.downloadUrl)
            throw stale();
        return lastCheck;
    }
    function readyToInstall(id) {
        const info = selection(id);
        if (!downloaded || downloaded.selectionId !== id) throw stale();
        const installed = disk();
        if (!installed || installed !== version)
            throw new Error('磁盘业务版本未知或与运行版本不同，请先保存工作、核对版本并重启。');
        if (!parseSemver(info.latestVersion) || compareSemver(info.latestVersion,version) <= 0)
            throw new Error('目标并非更高版本，已停止自动安装。');
        return info;
    }
    return {
        reset, status,
        async check(requested, automatic = false) {
            syncSource();
            if (automatic && (checking || transfer || installing || launched)) return null;
            if (installing || launched) throw new Error('更新程序正在启动。');
            const src = currentSource();
            if (!src || (requested != null && String(requested).trim() !== src)) throw stale();
            checking?.abort(); transfer?.abort(); transfer = null;
            const ac = checking = new AbortController();
            selectedSource = src;
            try {
                const result = await check({currentVersion:version,source:src,signal:ac.signal});
                if (checking !== ac || src !== currentSource()) throw stale();
                const keep = samePackage(lastCheck,result);
                if (!keep) downloaded = null;
                lastCheck = {...result,selectionId:keep ? lastCheck.selectionId : crypto.randomUUID()};
                checking = null;
                announce();
                return lastCheck;
            } catch (err) {
                if (checking === ac) reset();
                throw err;
            }
        },
        async download(id) {
            const info = selection(id);
            if (installing || launched || transfer) throw new Error('已有更新操作正在进行。');
            downloaded = null;
            const ac = transfer = new AbortController();
            try {
                const result = await download({
                    downloadUrl:info.downloadUrl, version:info.latestVersion, fileName:info.fileName,
                    expectedSha256:info.sha256, expectedSize:info.size, signal:ac.signal,
                    onProgress:ev => {
                        if (transfer === ac && !ac.signal.aborted)
                            emit({...ev,type:'update-progress',version:info.latestVersion,selectionId:id});
                    }
                });
                if (transfer !== ac || ac.signal.aborted || selection(id) !== info) throw stale();
                downloaded = {...result,version:info.latestVersion,selectionId:id};
                return downloaded;
            } finally { if (transfer === ac) transfer = null; }
        },
        cancel(id) {
            if (!transfer || id !== lastCheck?.selectionId) return false;
            transfer.abort(); transfer = null; downloaded = null;
            return true;
        },
        async install(id) {
            if (installing || launched || transfer) throw new Error('已有更新操作正在进行。');
            const info = readyToInstall(id), dl = downloaded;
            if (!dl.verified) throw new Error('安装包未通过 SHA-256 校验，不能自动安装。');
            installing = true;
            try {
                if (installerVersion) {
                    let actual;
                    try { actual = await installerVersion(dl.filePath); }
                    catch { actual = null; }
                    if (!actual)
                        throw new Error('无法读取安装包产品版本，已停止安装。请检查文件读取权限和 Windows 版本查询是否可用，再重新检查更新。');
                    if (actual !== info.latestVersion)
                        throw new Error('安装包产品版本与清单不一致，已停止安装。请重新核对发布文件。');
                }
                if (await verify(dl,info) !== true) throw new Error('安装前复核未通过。');
                if (readyToInstall(id) !== info || downloaded !== dl) throw stale();
                // launch must resolve only after Windows accepts process creation.
                await launch(dl.filePath);
                launched = true;
                return {launched:true,version:dl.version};
            } catch (err) {
                if (downloaded === dl) downloaded = null;
                throw err;
            } finally { installing = false; }
        },
    };
}

