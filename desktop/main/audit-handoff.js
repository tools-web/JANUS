import { Worker } from 'node:worker_threads';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { auditScope } from '../../src/audit-ledger.js';

function collectCsv(options, directory) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('../../src/audit-export-worker.js', import.meta.url), {
            workerData: { options, directory }, execArgv: [],
        });
        let result, settled = false;
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(value);
        };
        const timer = setTimeout(() => {
            void worker.terminate();
            finish(reject, new Error('审计导出超时，请缩小日期范围后重试'));
        }, 30_000);
        worker.once('message', message => { result = message; });
        worker.once('error', error => finish(reject, error));
        worker.once('exit', code => {
            if (code === 0 && result) finish(resolve, result);
            else finish(reject, new Error('审计导出线程未完成'));
        });
    });
}

// Only the native chooser supplies a destination. A cancelled or failed scan never touches it.
export function createAuditHandoff(choosePath, sourceDirectory = () => undefined) {
    let busy = false;
    return async (options = {}) => {
        if (busy) throw new Error('已有导出正在进行');
        const allowed = ['tool', 'outcome', 'sessionId', 'fromDay', 'toDay', 'includeDetails'];
        if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(k => !allowed.includes(k)))
            throw new TypeError('无法识别导出条件');
        const { includeDetails = false } = options;
        if (typeof includeDetails !== 'boolean') throw new TypeError('明细选项必须是布尔值');
        const scope = auditScope(options);
        busy = true;
        try {
            const destination = await choosePath();
            if (!destination) return null;
            if (path.extname(destination).toLowerCase() !== '.csv') throw new Error('请选择 .csv 文件');
            const directory = sourceDirectory();
            if (directory !== undefined) {
                const stat = await fs.lstat(directory);
                if (!stat.isDirectory() || stat.isSymbolicLink())
                    throw new Error('审计来源必须是本地普通目录');
            }
            const { csv, count, truncated, verified, redactedCount } = await collectCsv({ ...scope, includeDetails }, directory);
            const temp = path.join(path.dirname(destination), '.solo-export-' + randomUUID() + '.tmp');
            const file = await fs.open(temp, 'wx', 0o600);
            try {
                try { await file.writeFile(csv, 'utf8'); } finally { await file.close(); }
                await fs.rename(temp, destination);
            } finally { await fs.rm(temp, { force: true }); }
            return { path: destination, count, truncated, verified, redactedCount };
        } finally { busy = false; }
    };
}
