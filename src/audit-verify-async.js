import { Worker } from 'node:worker_threads';

// One in-flight full verification per controller. Never reuse a completed verdict.
export function createAuditVerifier(workerURL = new URL('./audit-verify-worker.js', import.meta.url), directory, timeoutMs = 30_000) {
    let active;
    return function verify() {
        if (active) return active;
        const run = new Promise((resolve, reject) => {
            const worker = new Worker(workerURL, { execArgv: [], workerData: { directory } });
            let result, settled = false;
            const finish = (fn, value) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            };
            const timer = setTimeout(() => {
                void worker.terminate();
                finish(reject, new Error('审计核验超时，请缩小账本范围后重试'));
            }, timeoutMs);
            worker.once('message', value => { result = value; });
            worker.once('error', error => finish(reject, error));
            worker.once('exit', code => {
                if (code !== 0) finish(reject, new Error('Audit verification worker exited: ' + code));
                else if (result === undefined) finish(reject, new Error('Audit verification worker returned no result'));
                else finish(resolve, result);
            });
        });
        active = run.finally(() => { active = undefined; });
        return active;
    };
}

export const verifyAuditLedgerAsync = createAuditVerifier();
