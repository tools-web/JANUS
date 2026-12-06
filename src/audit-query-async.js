import { Worker } from 'node:worker_threads';

export function createAuditQuery(directory, {
    timeoutMs = 15_000,
    workerURL = new URL('./audit-query-worker.js', import.meta.url),
} = {}) {
    return function query(options) {
        return new Promise((resolve, reject) => {
            const worker = new Worker(workerURL, { execArgv: [], workerData: { options, directory } });
            let result, settled = false;
            const finish = (fn, value) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            };
            const timer = setTimeout(() => {
                void worker.terminate();
                finish(reject, new Error('审计查询超时，请缩小日期范围后重试'));
            }, timeoutMs);
            worker.once('message', value => { result = value; });
            worker.once('error', error => finish(reject, error));
            worker.once('exit', code => {
                if (code !== 0) finish(reject, new Error('审计查询线程未完成'));
                else if (result === undefined) finish(reject, new Error('审计查询线程没有返回结果'));
                else finish(resolve, result);
            });
        });
    };
}
