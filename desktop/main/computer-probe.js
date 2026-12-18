import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const script = fileURLToPath(new URL('./computer-probe.ps1', import.meta.url));
const actions = new Set(['list_windows', 'ui_tree', 'screen_target', 'resolve_element']);
const invalid = 'UI Automation 未返回有效结果';
const unavailable = 'Windows 窗口组件启动失败，请在设置中检测操控环境';
const timeout = '窗口控件读取超时';
const fields = {
    subAction:'SubAction', runtimeId:'RuntimeId', hwnd:'Hwnd', pid:'TargetPid',
    title:'Title', query:'Query', maxElements:'MaxElements', maxDepth:'MaxDepth',
    x:'X', y:'Y', w:'W', h:'H',
};

// Match runUiaScript's binding semantics, including absent vs zero coordinates.
// Never forward an arbitrary PowerShell parameter or serialize the whole object.
function encode(id, params) {
    const p = { Action:params.action };
    for (const [key, name] of Object.entries(fields)) {
        const value = params[key];
        if (value != null && value !== '') p[name] = String(value);
    }
    if (params.focus === true) p.Focus = true;
    if (params.all === true) p.AllWindows = true;
    if (params.selector) p.Selector = Buffer.from(JSON.stringify(params.selector)).toString('base64');
    const key = params.observeKey;
    const observe = p.Action === 'ui_tree' && /^observe(?:_edit|_controls|_state)?$/.test(p.SubAction) &&
        Buffer.isBuffer(key) && key.length === 32;
    return Buffer.from(JSON.stringify({id, params:p, key:observe ? key.toString('base64') : undefined}) + '\n');
}

// One scoped worker per Computer, with no queue or automatic replay. Each
// callback owns its original worker, even while the old process is exiting.
export function createProbeHost({ platform = process.platform, launch = spawn } = {}) {
    let current, serial = 0;
    const supports = action => platform === 'win32' && actions.has(action);

    function finish(worker, result) {
        const job = worker.job;
        if (!job) return;
        worker.job = null;
        clearTimeout(job.timer);
        job.signal?.removeEventListener('abort', job.abort);
        if (result) job.resolve(result);
        else job.reject(new Error('Interrupted'));
    }
    function retire(worker, error) {
        if (!worker || worker !== current) return;
        current = null;
        clearTimeout(worker.idle);
        finish(worker, error ? {ok:false, error} : null);
        const child = worker.child;
        child.stdin?.destroy();
        try { if (child.pid && child.exitCode == null && child.signalCode == null) child.kill(); }
        catch { /* The worker also exits on EOF or idle timeout. */ }
    }
    function receive(worker, chunk) {
        if (worker !== current) return;
        const job = worker.job;
        if (!job || (job.size += chunk.length) > 4 * 1024 * 1024) return retire(worker, invalid);
        job.parts.push(chunk);
        const end = chunk.indexOf(10);
        if (end < 0) return;
        if (end !== chunk.length - 1) return retire(worker, invalid);
        let reply;
        try {
            const line = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(job.parts, job.size));
            reply = JSON.parse(line);
        } catch { return retire(worker, invalid); }
        if (reply?.id !== job.id || typeof reply.result?.ok !== 'boolean') return retire(worker, invalid);
        finish(worker, reply.result);
        worker.idle = setTimeout(() => retire(worker), 4500);
        worker.idle.unref?.();
    }
    function start() {
        const env = {...process.env};
        delete env.JANUS_OBSERVE_KEY;
        const child = launch(shell, ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
            '-File', script], {windowsHide:true, stdio:['pipe', 'pipe', 'ignore'], env});
        const worker = current = {child, job:null};
        const failed = () => retire(worker, unavailable);
        child.on('error', failed);
        child.once('close', failed);
        child.stdin.on('error', failed);
        child.stdout.on('error', failed);
        child.stdout.on('data', chunk => receive(worker, chunk));
        return worker;
    }
    async function run(params, signal, timeoutMs = 8000) {
        if (signal?.aborted) throw new Error('Interrupted');
        if (!supports(params?.action)) return {ok:false, error:'不支持此窗口查询'};
        if (current?.job) return {ok:false, error:'已有窗口查询正在执行'};
        const id = ++serial;
        let request;
        try { request = encode(id, params); }
        catch { return {ok:false, error:invalid}; }
        if (request.length > 65536) return {ok:false, error:invalid};
        let worker;
        try { worker = current ?? start(); }
        catch { retire(current, unavailable); return {ok:false, error:unavailable}; }
        clearTimeout(worker.idle);
        return new Promise((resolve, reject) => {
            const abort = () => retire(worker);
            const job = worker.job = {id, resolve, reject, abort, signal, parts:[], size:0};
            job.timer = setTimeout(() => retire(worker, timeout), Math.max(1, Math.min(30000, timeoutMs)));
            signal?.addEventListener('abort', abort, {once:true});
            if (signal?.aborted) return abort();
            try {
                worker.child.stdin.write(request, error => {
                    if (error && worker.job === job) retire(worker, unavailable);
                });
            } catch { retire(worker, unavailable); }
        });
    }
    return {supports, run, close:() => retire(current)};
}
