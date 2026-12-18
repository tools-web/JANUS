import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter, getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { startInterruptWatch } from '../desktop/main/freefall-interrupt.js';

function setup({platform = 'win32', aborted = false, fail = false} = {}) {
    const task = new AbortController();
    if (aborted) task.abort();
    const events = [];
    const child = Object.assign(new EventEmitter(), {
        stdout:new EventEmitter(), pid:1, kills:0, kill() { this.kills++; },
    });
    const launches = [];
    const watch = startInterruptWatch({
        signal:task.signal, onPause:() => events.push('pause'), onStop:() => events.push('stop'),
    }, {platform, launch(...args) {
        launches.push(args);
        if (fail) throw new Error('No PowerShell');
        return child;
    }});
    return {watch, launches, child, events, task, send:text => child.stdout.emit('data', Buffer.from(text))};
}

test('takeover watcher exposes only a single pause or stop and never passes through helper data', async () => {
    for (const reason of ['pause', 'stop']) {
        const { watch, launches, child, events, task, send } = setup();
        const [[exe, args, options]] = launches;
        assert.ok(exe.endsWith('powershell.exe'));
        assert.ok(args.includes('Hidden'));
        assert.equal(options.windowsHide, true);
        assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore']);
        assert.deepEqual(args.slice(-2), ['-OwnerId', String(process.pid)]);
        send('re');
        send('ady\r\n');
        const handle = await watch;
        assert.equal(handle.active, true);
        assert.equal(handle.refresh(), true);
        send(reason + '\r\nstop\n');
        send('pause\n');
        assert.deepEqual(events, [reason]);
        assert.equal(handle.active, false);
        assert.equal(handle.refresh(), false);
        handle.dispose();
        task.abort();
        assert.equal(child.kills, 1);
        assert.equal(child.stdout.listenerCount('data'), 0);
        assert.equal(getEventListeners(task.signal, 'abort').length, 0);
    }
});

test('takeover watcher tolerates unavailable Windows support and a cancelled startup', async () => {
    for (const options of [{platform:'linux'}, {aborted:true}, {fail:true}]) {
        const { watch, launches } = setup(options);
        assert.equal((await watch).active, false);
        assert.equal(launches.length, options.fail ? 1 : 0);
    }
    for (const event of ['abort', 'close', 'error', 'stream']) {
        const { watch, child, events, task, send } = setup();
        if (event === 'abort') task.abort();
        if (event === 'close') { child.exitCode = 1; child.emit('close'); }
        if (event === 'error') child.emit('error', new Error());
        if (event === 'stream') child.stdout.emit('error', new Error());
        assert.equal((await watch).active, false);
        send('ready\npause\n');
        assert.deepEqual(events, []);
        assert.equal(child.kills, event === 'close' ? 0 : 1);
    }
});

test('takeover watcher ignores malformed, unexpected or oversized helper output', async () => {
    for (const sample of ['pause\n', 'stop\n', 'ready\nready\n', 'ready\nunknown\nstop\n', 'X'.repeat(65)]) {
        const { watch, events, send, child } = setup();
        send(sample);
        assert.equal((await watch).active, false);
        assert.equal(child.kills, 1);
        assert.deepEqual(events, []);
    }
});

test('task completion and cancellation both stop an active watcher and discard late messages', async () => {
    for (const cancel of [true, false]) {
        const { watch, task, send, child, events } = setup();
        send('ready\n');
        const handle = await watch;
        if (cancel) task.abort();
        else handle.dispose();
        send('stop\n');
        assert.equal(handle.active, false);
        assert.deepEqual(events, []);
        assert.equal(child.kills, 1);
        assert.equal(getEventListeners(task.signal, 'abort').length, 0);
    }
});

test('watcher startup and idle time are bounded and refresh covers model calls', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const hung = setup();
    t.mock.timers.tick(3000);
    assert.equal((await hung.watch).active, false);
    assert.equal(hung.child.kills, 1);
    const { watch, send, child, events } = setup();
    send('ready\n');
    const handle = await watch;
    t.mock.timers.tick(89000);
    assert.equal(handle.refresh(), true);
    t.mock.timers.tick(89999);
    assert.equal(handle.active, true);
    t.mock.timers.tick(1);
    assert.equal(handle.active, false);
    assert.equal(child.kills, 1);
    assert.deepEqual(events, []);
});

// Compile the real source but exercise only its pure state machine. Never run
// the helper's entrypoint, create a window, register input or read a key.
test('native gesture filter rejects jitter, synthetic packets, held and slow Escape', {
    skip:process.platform !== 'win32',
}, () => {
    const script = readFileSync(new URL('../desktop/main/freefall-interrupt.ps1', import.meta.url), 'utf8');
    const source = script.match(/-TypeDefinition @'\r?\n([\s\S]+?)\r?\n'@/)[1];
    const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const check = [
        '$ErrorActionPreference="Stop"',
        'Add-Type -ReferencedAssemblies "System.Windows.Forms","System" -TypeDefinition ([Console]::In.ReadToEnd())',
        '$g = [TakeoverGesture]::new($true)',
        '$g.DoubleEscape($true,0)',    // held at startup
        '$g.DoubleEscape($false,10)',
        '$g.DoubleEscape($true,20)',   // first press
        '$g.DoubleEscape($true,40)',   // held
        '$g.DoubleEscape($false,60)',
        '$g.DoubleEscape($true,1021)', // 1001 ms later
        '$g.DoubleEscape($false,1031)',
        '$g.DoubleEscape($true,2021)', // exactly 1 second
        '$g.Mouse($false,0,1,99,99,0)', // device-less
        '$g.Mouse($true,1,0,1024,768,10)', // absolute
        '$g.Mouse($true,0,2,0,0,20)', // button up
        '$g.Mouse($true,0,0,15,0,30)',
        '$g.Mouse($true,0,0,-15,0,40)',
        '$g.Mouse($true,0,0,20,0,50)',
        '$g.Mouse($true,0,0,20,0,350)', // previous movement decayed
        '$g.Mouse($true,0,0,12,0,360)',
        '$g.Mouse($true,0,1,0,0,370)', // button down
        '$g.Mouse($true,0,1024,0,0,380)', // wheel
    ].join('; ');
    const result = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', check],
        { input:source, encoding:'utf8', windowsHide:true, timeout:15000, maxBuffer:8192 });
    assert.deepEqual(result.trim().split(/\s+/), [
        ...Array(7).fill('False'), 'True', ...Array(7).fill('False'), 'True', 'True', 'True',
    ]);
});
