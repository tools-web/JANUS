// 用 rename 原子替换文件时的 Windows 瞬时错误处理。
// Windows 上 rename 覆盖一个**正被别的进程打开**的目标会报 EPERM（libuv 用 MoveFileEx 替换，目标有打开句柄就替换不了）；
// 刚写完的源文件被杀软扫描时也会这样。会话 / 案件 / 配置 / 检查点 / 证据库都靠“写临时文件 + rename”保存，
// 而这些文件的“别的读者”现实里就有：命令行版 solo（同一份会话数据）、Windows 搜索索引、杀软、备份同步软件、
// WSL 里的 Hermes fcase（同一个案件目录）。
// 实测（0.75）：一个写者 + 一个并发读者，300 次 4MB 保存里 252 次 rename 报 EPERM；加上这里的重试后 299/300 成功，
// 16MB × 150 次全部成功。这类错误等几十毫秒就消失；直接抛出会让保存失败——退出前最后一次落盘失败就是静默丢改动。
import fs from 'node:fs';

export const TRANSIENT_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);
const CELL = new Int32Array(new SharedArrayBuffer(4));
/** 同步小睡：只在出错重试时用到（Atomics.wait 在 Node / Electron 主进程可用；渲染进程不加载 src/） */
export function sleepSync(ms) { Atomics.wait(CELL, 0, 0, ms); }
/**
 * fs.renameSync 的替身：首次成功零开销，行为与原来完全一样；只对瞬时错误重试（默认最多 20 次 × 25ms ≈ 0.5s），
 * 其余错误立刻照常抛出。注意 fs.renameSync 在调用时才从 node:fs 对象上取——测试替换它仍能拦截到。
 */
export function renameSyncRetry(from, to, { attempts = 20, delayMs = 25, beforeAttempt } = {}) {
    for (let i = 0; ; i++) {
        // Re-check optimistic edit tokens even after a transient sharing violation.
        beforeAttempt?.();
        try { fs.renameSync(from, to); return; }
        catch (error) {
            if (!TRANSIENT_FS_ERRORS.has(error?.code) || i >= attempts) throw error;
            sleepSync(delayMs);
        }
    }
}
/**
 * 0.99.28：异步原子 rename 重试（使用 setTimeout，绝不用 Atomics.wait 阻塞 Electron 主进程事件循环）。
 */
export async function renameAsyncRetry(from, to, { attempts = 20, delayMs = 25, beforeAttempt } = {}) {
    for (let i = 0; ; i++) {
        if (beforeAttempt) await beforeAttempt();
        try {
            await fs.promises.rename(from, to);
            return;
        }
        catch (error) {
            if (!TRANSIENT_FS_ERRORS.has(error?.code) || i >= attempts)
                throw error;
            await new Promise(r => setTimeout(r, delayMs));
        }
    }
}
