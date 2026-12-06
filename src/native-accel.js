// Solo Desktop Rust 原生加速侧车桥接层（Electron + Node 编排核心 + Rust 计算热点混合架构）。
// 绑定 <app>/vendor/accel/solo-accel.exe（或 POSIX solo-accel），零外部依赖，支持：
//   - repomap：多线程并行代码符号抽取 + 跨文件引用重要度排序 + query 聚焦
//   - scan：流式 4MB 分块二进制/取证扫描（16+ 魔数偏移、PNG IEND/JPEG EOI 尾随隐藏数据检测、4KB 香农熵热点、ASCII/UTF-16LE Flag 与实体提取）
//   - hash：多核并行 SHA-256 证据清单与重复文件分组
//   - bench：工作区实时吞吐测速
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { localHasRg, rgBin } from './host.js';
import { resolveForensicsTools } from './forensics-env.js';

const APP_ROOT = path.resolve(fileURLToPath(import.meta.url), '..', '..');
const BUNDLED_ACCEL = path.join(APP_ROOT, 'vendor', 'accel', process.platform === 'win32' ? 'solo-accel.exe' : 'solo-accel');

let cachedInfo;

export function accelBin() {
    if (process.env.SOLO_ACCEL_BIN)
        return process.env.SOLO_ACCEL_BIN;
    return fs.existsSync(BUNDLED_ACCEL) ? BUNDLED_ACCEL : null;
}

export function resetAccelCache() {
    cachedInfo = undefined;
}

/** 探测 solo-accel 是否可用并返回版本/CPU 线程数/能力元数据（首次探测后缓存） */
export function accelInfo() {
    if (process.env.SOLO_NO_ACCEL === '1')
        return null;
    if (cachedInfo !== undefined)
        return cachedInfo;
    const bin = accelBin();
    if (!bin || !fs.existsSync(bin))
        return (cachedInfo = null);
    try {
        const r = spawnSync(bin, ['version'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
        if (r.status !== 0 || !r.stdout?.trim())
            return (cachedInfo = null);
        const j = JSON.parse(r.stdout.trim());
        if (!j?.ok)
            return (cachedInfo = null);
        const size = fs.statSync(bin).size;
        cachedInfo = { ...j, bin, size };
        return cachedInfo;
    }
    catch {
        return (cachedInfo = null);
    }
}

export function localHasAccel() {
    return Boolean(accelInfo());
}

/** 执行 solo-accel 子命令并解析 JSON 输出（支持 AbortSignal 与 stdin 传文件列表） */
export function runAccel(args, { stdin, cwd, signal, timeout = 30_000, maxBuffer = 25_000_000 } = {}) {
    return new Promise((resolve, reject) => {
        const bin = accelBin();
        if (!bin || process.env.SOLO_NO_ACCEL === '1')
            return reject(new Error('solo-accel binary is not available'));
        if (signal?.aborted)
            return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));

        const child = spawn(bin, args, {
            cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
            windowsHide: true,
            stdio: [stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        });

        const outChunks = [];
        const errChunks = [];
        let outBytes = 0;
        let settled = false;
        let timer;

        const finish = (err, val) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            if (err)
                reject(err);
            else
                resolve(val);
        };

        const onAbort = () => {
            try { child.kill(); } catch { }
            finish(Object.assign(new Error('solo-accel aborted'), { name: 'AbortError' }));
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        if (timeout > 0) {
            timer = setTimeout(() => {
                try { child.kill(); } catch { }
                finish(new Error(`solo-accel timed out after ${Math.round(timeout / 1000)}s`));
            }, timeout);
        }

        child.stdout.on('data', chunk => {
            if (outBytes + chunk.length <= maxBuffer) {
                outChunks.push(chunk);
                outBytes += chunk.length;
            }
        });
        child.stderr.on('data', chunk => {
            if (errChunks.length < 32)
                errChunks.push(chunk);
        });
        child.on('error', err => finish(err));
        child.on('close', code => {
            const stdout = Buffer.concat(outChunks).toString('utf8').trim();
            const stderr = Buffer.concat(errChunks).toString('utf8').trim();
            if (code !== 0 && !stdout.startsWith('{'))
                return finish(new Error(stderr || `solo-accel exited with code ${code}`));
            try {
                const parsed = JSON.parse(stdout);
                if (parsed?.ok === false)
                    return finish(new Error(parsed.error || 'solo-accel returned error'));
                finish(null, parsed);
            }
            catch (e) {
                finish(new Error(`Invalid JSON from solo-accel: ${e.message}`));
            }
        });

        if (stdin !== undefined) {
            try {
                child.stdin.end(stdin, 'utf8');
            }
            catch { }
        }
    });
}

/** 运行工作区实时基准测速（供设置面板一键验收 Rust 原生引擎吞吐） */
export async function runAccelBench(root) {
    const dir = root && fs.existsSync(root) ? root : APP_ROOT;
    return runAccel(['bench', '--root', dir], { timeout: 15_000 });
}

/** 汇总混合架构（Electron + Node 编排 + Rust 原生热点）的实时引擎状态 */
export function nativeStackStatus() {
    const accel = accelInfo();
    const hasRg = localHasRg();
    const rgPath = hasRg ? rgBin() : null;
    let fd = null;
    let astGrep = null;
    try {
        const tools = resolveForensicsTools();
        const fdItem = tools.find(t => t.id === 'fd' && t.found);
        const sgItem = tools.find(t => t.id === 'astgrep' && t.found);
        if (fdItem) fd = { found: true, path: fdItem.path || fdItem.resolvedPath, version: fdItem.version || '' };
        if (sgItem) astGrep = { found: true, path: sgItem.path || sgItem.resolvedPath, version: sgItem.version || '' };
    }
    catch { }
    return {
        architecture: 'Electron + Node.js Orchestrator + Rust Native Sidecar',
        accel: accel
            ? { found: true, version: accel.version, threads: accel.threads, arch: accel.arch, sizeKb: Math.round(accel.size / 1024), capabilities: accel.capabilities, path: accel.bin }
            : { found: false },
        ripgrep: { found: hasRg, path: rgPath },
        fd: fd ?? { found: false },
        astGrep: astGrep ?? { found: false },
    };
}
