import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./freefall-interrupt.ps1', import.meta.url));
const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// A short-lived helper per active desktop task. Detection is best effort, so
// startup failures return an inactive handle and never hold up the task.
export function startInterruptWatch({ onPause, onStop, signal } = {}, {
    platform = process.platform, launch = spawn,
} = {}) {
    return new Promise(resolve => {
        let child, timer, ready = false, done = false, pending = '';
        const watch = {
            get active() { return ready && !done; },
            refresh() {
                if (!watch.active) return false;
                arm(90000);
                return true;
            },
            dispose() {
                if (done) return;
                done = true;
                clearTimeout(timer);
                signal?.removeEventListener('abort', watch.dispose);
                child?.stdout?.off('data', receive);
                try { if (child?.pid && child.exitCode == null && child.signalCode == null) child.kill(); }
                catch { /* The native watcher also exits on parent loss or its own deadline. */ }
                resolve(watch);
            },
        };
        function arm(ms) {
            clearTimeout(timer);
            timer = setTimeout(watch.dispose, ms);
            timer.unref?.();
        }
        function receive(data) {
            if (done) return;
            if (data.length + pending.length > 64) return watch.dispose();
            pending += data.toString('utf8');
            let end;
            while (!done && (end = pending.indexOf('\n')) >= 0) {
                const message = pending.slice(0, end).replace(/\r$/, '');
                pending = pending.slice(end + 1);
                if (!ready && message === 'ready') {
                    ready = true;
                    watch.refresh();
                    resolve(watch);
                    continue;
                }
                watch.dispose();
                if (!ready || signal?.aborted || (message !== 'pause' && message !== 'stop')) return;
                const notify = message === 'pause' ? onPause : onStop;
                try { Promise.resolve(notify?.()).catch(() => {}); }
                catch { /* A stale task cannot keep a watcher alive. */ }
            }
        }

        if (platform !== 'win32' || signal?.aborted) return watch.dispose();
        try {
            child = launch(shell, [
                '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
                '-File', helper, '-OwnerId', String(process.pid),
            ], { windowsHide:true, stdio:['ignore', 'pipe', 'ignore'] });
            child.on('error', watch.dispose);
            child.once('close', watch.dispose);
            child.stdout.on('error', watch.dispose);
            child.stdout.on('data', receive);
            signal?.addEventListener('abort', watch.dispose, {once:true});
            if (signal?.aborted) return watch.dispose();
            arm(3000);
        } catch {
            watch.dispose();
        }
    });
}
