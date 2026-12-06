// 取证镜像只读挂载管理器（基于 LovelyCarve CLI v1.3+ 的镜像分区解析与 Dokan 只读盘符挂载机制）。
// E01 / DD / RAW / VMDK / VHDX / QCOW2 / ISO 通过常驻 lovelycarve-cli shell 挂载为只读盘符，退出时自动释放。
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { forensicsMountsFile, resolveForensicsTools } from '../../src/forensics-env.js';
import { writeJSON } from '../../src/config.js';

const execFileAsync = promisify(execFile);

function findFreeDriveLetter() {
    if (process.platform !== 'win32')
        return '';
    for (const ch of ['X', 'Y', 'Z', 'W', 'V', 'U', 'T', 'S', 'R', 'Q', 'P', 'M']) {
        const drive = `${ch}:\\`;
        if (!fs.existsSync(drive))
            return `${ch}:`;
    }
    return 'X:';
}

function getLovelyCarveCli() {
    const t = resolveForensicsTools().find(x => x.id === 'lovelycarve');
    return t?.found ? t.path : null;
}

function shellQuote(arg) {
    const s = String(arg ?? '');
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export class ForensicsMountManager {
    active = new Map(); // id -> { record, proc }

    persist() {
        const list = [...this.active.values()].map(x => ({
            ...x.record,
            exists: Boolean(x.record.mountPoint && fs.existsSync(x.record.mountPoint)),
        }));
        try {
            writeJSON(forensicsMountsFile(), list);
        }
        catch { }
        return list;
    }

    status() {
        const cli = getLovelyCarveCli();
        const mounts = this.persist();
        return {
            cliPath: cli,
            cliReady: Boolean(cli),
            stateFile: forensicsMountsFile(),
            defaultMountPoint: findFreeDriveLetter(),
            mounts,
        };
    }

    async inspectImage(imagePath) {
        const abs = path.resolve(String(imagePath || '').trim());
        if (!abs || !fs.existsSync(abs))
            throw new Error(`镜像文件不存在：${abs}`);
        const cli = getLovelyCarveCli();
        if (!cli)
            throw new Error('未配置 lovelycarve-cli.exe（可在下方「外部取证工具」中指定；也可直接让 AI 使用内置 Disk 工具解析镜像）');

        const { stdout } = await execFileAsync(cli, ['-q', 'images', 'open', abs], {
            timeout: 30_000,
            windowsHide: true,
            maxBuffer: 8 * 1024 * 1024,
        }).catch(e => {
            throw new Error(`LovelyCarve 解析分区失败：${e.stderr || e.message}`);
        });

        let parsed = null;
        try {
            parsed = JSON.parse(String(stdout || '').trim());
        }
        catch {
            parsed = {};
        }

        const rawParts = Array.isArray(parsed?.partitions)
            ? parsed.partitions
            : Array.isArray(parsed?.image?.partitions)
                ? parsed.image.partitions
                : Array.isArray(parsed?.volumes)
                    ? parsed.volumes
                    : [];

        return {
            path: abs,
            name: path.basename(abs),
            sizeBytes: fs.statSync(abs).size,
            partitions: rawParts.map((p, idx) => ({
                index: Number(p.index ?? p.id ?? idx),
                label: String(p.label ?? p.name ?? p.description ?? `分区 ${idx}`),
                fileSystem: String(p.fileSystem ?? p.filesystem ?? p.fs ?? p.fsType ?? ''),
                sizeBytes: Number(p.sizeBytes ?? p.size ?? 0),
                rootPath: String(p.rootPath ?? `/part:${Number(p.index ?? idx)}`),
            })),
        };
    }

    async mountImage({ imagePath, partition = 0, mountPoint } = {}) {
        const abs = path.resolve(String(imagePath || '').trim());
        if (!abs || !fs.existsSync(abs))
            throw new Error(`镜像文件不存在：${abs}`);
        const cli = getLovelyCarveCli();
        if (!cli)
            throw new Error('请先在「外部取证工具」中指定 lovelycarve-cli.exe');
        const mp = String(mountPoint || findFreeDriveLetter()).trim().replace(/\\+$/, '');
        if (!/^[A-Za-z]:$/.test(mp))
            throw new Error(`盘符格式无效：${mp}（示例：X:）`);
        if (fs.existsSync(`${mp}\\`))
            throw new Error(`盘符 ${mp} 已被占用，请换一个空闲盘符`);

        const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const partIdx = Number(partition) || 0;
        // LovelyCarve v1.3+ Dokan 挂载随进程释放，因此启动常驻 shell 会话并依次执行 images open + mounts create
        const proc = spawn(cli, ['-q', 'shell'], {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let errBuf = '';
        let outBuf = '';
        proc.stdout?.on('data', d => { outBuf = (outBuf + d.toString('utf8')).slice(-4000); });
        proc.stderr?.on('data', d => { errBuf = (errBuf + d.toString('utf8')).slice(-4000); });
        proc.on('exit', () => {
            if (this.active.has(id)) {
                this.active.delete(id);
                this.persist();
            }
        });

        proc.stdin?.write(`images open ${shellQuote(abs)}\n`);
        proc.stdin?.write(`mounts create /part:${partIdx} --mount-point ${mp}\n`);

        // 等待只读盘符就绪（最多 8 秒）
        let mounted = false;
        for (let i = 0; i < 40; i++) {
            if (proc.exitCode !== null)
                break;
            if (fs.existsSync(`${mp}\\`)) {
                mounted = true;
                break;
            }
            await new Promise(r => setTimeout(r, 200));
        }

        if (!mounted) {
            try { proc.kill(); } catch { }
            throw new Error(`挂载失败：${(errBuf || outBuf).trim() || '请确认已安装 Dokan2 驱动、分区编号正确且镜像未被占用'}`);
        }

        const record = {
            id,
            imagePath: abs,
            imageName: path.basename(abs),
            partition: partIdx,
            mountPoint: mp,
            mountedAt: new Date().toISOString(),
        };
        this.active.set(id, { record, proc });
        this.persist();
        return record;
    }

    unmount(id) {
        const item = this.active.get(id);
        if (!item)
            return false;
        this.active.delete(id);
        try { item.proc.stdin?.end(); } catch { }
        try { item.proc.kill(); } catch { }
        this.persist();
        return true;
    }

    unmountAll() {
        for (const id of [...this.active.keys()])
            this.unmount(id);
    }
}
