import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter, getEventListeners } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createProbeHost } from '../desktop/main/computer-probe.js';

function harness(t) {
    const workers = [];
    const host = createProbeHost({platform:'win32', launch(exe, args, options) {
        const child = Object.assign(new EventEmitter(), {
            exe, args, options, pid:100 + workers.length, kills:0, writes:[],
            stdin:new EventEmitter(), stdout:new EventEmitter(),
            kill() { this.kills++; },
            receive(bytes) { this.stdout.emit('data', Buffer.from(bytes)); },
            reply(result, id = this.writes.at(-1).id) {
                this.receive(JSON.stringify({id, result}) + '\r\n');
            },
        });
        child.stdin.destroy = () => {};
        child.stdin.write = (bytes, callback) => {
            child.writeDone = callback;
            child.writes.push(JSON.parse(bytes));
        };
        workers.push(child);
        return child;
    }});
    t.after(host.close);
    return {host, workers};
}

test('probe host accepts only its four Windows actions and serializes one request at a time', async t => {
    const {host, workers} = harness(t);
    for (const action of ['list_windows', 'ui_tree', 'screen_target', 'resolve_element'])
        assert.equal(host.supports(action), true);
    assert.equal(createProbeHost({platform:'linux'}).supports('ui_tree'), false);
    for (const action of ['focus_window', 'window_action', 'check', 'UI_TREE', 'unknown']) {
        assert.equal(host.supports(action), false);
        assert.equal((await host.run({action})).ok, false);
    }
    await assert.rejects(host.run({action:'ui_tree'}, AbortSignal.abort()), /Interrupted/);
    assert.equal(workers.length, 0);
    const first = host.run({action:'list_windows', all:true});
    const [child] = workers;
    assert.equal(child.options.windowsHide, true);
    assert.deepEqual(child.options.stdio, ['pipe', 'pipe', 'ignore']);
    assert.equal(child.options.env.JANUS_OBSERVE_KEY, undefined);
    assert.ok(child.args.at(-1).endsWith('computer-probe.ps1'));
    assert.equal((await host.run({action:'screen_target'})).ok, false);
    assert.deepEqual(child.writes, [{id:1, params:{Action:'list_windows', AllWindows:true}}]);
    // Even a multibyte code point or CRLF split across pipe reads is valid.
    const result = {ok:true, windows:[{title:'测试文档'}]};
    for (const byte of Buffer.from('\uFEFF' + JSON.stringify({id:1, result}) + '\r\n')) child.receive([byte]);
    assert.deepEqual(await first, result);
    const query = { action:'resolve_element', hwnd:72, pid:81, title:'中文', subAction:'edit',
        runtimeId:'rid:1', selector:{name:'保存'}, query:'界面', x:0, y:-1, w:12, h:16,
        maxElements:4, maxDepth:2, focus:true, other:'ignored' };
    const pending = host.run(query);
    assert.equal(workers.length, 1);
    assert.deepEqual(child.writes[1], {id:2, params:{Action:'resolve_element', Hwnd:'72', TargetPid:'81',
        Title:'中文', SubAction:'edit', RuntimeId:'rid:1', Query:'界面', MaxElements:'4', MaxDepth:'2',
        X:'0', Y:'-1', W:'12', H:'16', Focus:true, Selector:Buffer.from(JSON.stringify(query.selector)).toString('base64')}});
    const failure = {ok:false, error:'控件已变化'};
    child.reply(failure);
    assert.deepEqual(await pending, failure);
});

test('non-enumerable observation keys apply only to matching UIA requests', async t => {
    const {host, workers} = harness(t);
    for (const [action, subAction, length, valid] of [
        ['ui_tree','observe',32,true], ['ui_tree','observe_edit',32,true],
        ['ui_tree','observe_controls',32,true], ['ui_tree','observe_state',32,true],
        ['ui_tree','observe',31,false], ['ui_tree','',32,false], ['screen_target','observe',32,false],
    ]) {
        const key = Buffer.alloc(length, 7);
        const params = {action, subAction};
        Object.defineProperty(params, 'observeKey', {value:key});
        const pending = host.run(params);
        const [child] = workers;
        const request = child.writes.at(-1);
        assert.equal(request.key, valid ? key.toString('base64') : undefined);
        assert.equal(request.params.observeKey, undefined);
        assert.equal(child.args.join(' ').includes(key.toString('base64')), false);
        child.reply({ok:true});
        await pending;
    }
    assert.equal(workers.length, 1);
});

test('abort and close terminate a pending request and isolate old process events', async t => {
    const {host, workers} = harness(t);
    const task = new AbortController();
    const first = host.run({action:'resolve_element', focus:true}, task.signal);
    task.abort();
    await assert.rejects(first, /Interrupted/);
    const [old] = workers;
    assert.equal(old.kills, 1);
    assert.equal(getEventListeners(task.signal, 'abort').length, 0);
    const next = host.run({action:'screen_target'});
    const child = workers[1];
    old.reply({ok:true, stale:true}, child.writes[0].id);
    old.emit('close', 1);
    old.writeDone(new Error());
    assert.equal(child.kills, 0);
    child.reply({ok:true});
    assert.deepEqual(await next, {ok:true});
    const closing = host.run({action:'ui_tree'});
    host.close();
    host.close();
    await assert.rejects(closing, /Interrupted/);
    assert.equal(child.kills, 1);
    assert.equal(old.writes.length, 1);
});

test('timeout discards a probe without replay and idle workers retire within five seconds', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {host, workers} = harness(t);
    const pending = host.run({action:'resolve_element', focus:true}, undefined, 125);
    t.mock.timers.tick(125);
    assert.match((await pending).error, /超时/);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].kills, 1);
    const task = new AbortController();
    const next = host.run({action:'screen_target'}, task.signal);
    const child = workers[1];
    assert.equal(child.writes[0].params.Action, 'screen_target');
    child.reply({ok:true});
    await next;
    assert.equal(getEventListeners(task.signal, 'abort').length, 0);
    t.mock.timers.tick(4000);
    assert.equal(child.kills, 0);
    const again = host.run({action:'list_windows'});
    t.mock.timers.tick(2000);
    assert.equal(child.kills, 0);
    child.reply({ok:true});
    await again;
    t.mock.timers.tick(5000);
    assert.equal(child.kills, 1);
});

test('worker failures, oversized or uncorrelated output never leak diagnostics or trigger a retry', async t => {
    const {host, workers} = harness(t);
    for (const fail of [
        child => child.emit('error', Error('fixture-detail')),
        child => child.writeDone(Error('fixture-detail')),
        child => child.emit('close', 1),
        child => child.receive('fixture-detail\n'),
        child => child.receive(Buffer.alloc(4 * 1024 * 1024 + 1)),
        child => child.reply({ok:true}, -1),
        child => child.reply({ok:'true'}),
    ]) {
        const pending = host.run({action:'resolve_element', focus:true});
        const child = workers.at(-1);
        fail(child);
        const result = await pending;
        assert.equal(result.ok, false);
        assert.doesNotMatch(result.error, /fixture-detail/);
        assert.equal(child.writes.length, 1);
        assert.equal(child.kills, 1);
    }
});

const windows = process.platform === 'win32';
test('PowerShell worker scopes parameters, switches and observation state per request', {skip:!windows}, () => {
    // Replace the file target in memory with a pure PowerShell echo adapter.
    const worker = readFileSync(new URL('../desktop/main/computer-probe.ps1', import.meta.url), 'utf8')
        .replace(/^\uFEFF/, '').replace("$file = Join-Path $PSScriptRoot 'computer-uia.ps1'", "$file = 'Invoke-Echo'");
    assert.doesNotMatch(worker, /computer-uia|Invoke-Expression/);
    const mock = [
        'function Invoke-Echo {',
        '    param([string]$Action,[string]$SubAction,[string]$Title,[int]$X,[switch]$Focus)',
        '    @{ok=$true; title=$Title; x=$PSBoundParameters.ContainsKey("X"); focus=$Focus.IsPresent;',
        '      observing=[bool]$env:JANUS_OBSERVE_KEY} | ConvertTo-Json -Compress',
        '}',
    ].join('\n');
    const title = '测试 "$(...)"\n原样返回';
    const key = Buffer.alloc(32).toString('base64');
    const messages = [
        {id:1, params:{Action:'ui_tree', SubAction:'observe', Title:title, X:'0', Focus:true}, key},
        {id:2, params:{Action:'list_windows'}},
        {id:3, params:{Action:'screen_target', SubAction:'observe'}, key},
        {id:4, params:{Action:'focus_window'}},
        {id:5, params:{Action:'ui_tree', Other:'unexpected'}},
        {id:6, params:{Action:'resolve_element'}},
    ];
    const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const proc = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
        Buffer.from(mock + '\n' + worker, 'utf16le').toString('base64')], {
        input:messages.map(message => JSON.stringify(message) + '\n').join(''),
        windowsHide:true, encoding:'utf8', timeout:10000,
    });
    assert.equal(proc.status, 0);
    const replies = proc.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line.trim()));
    assert.deepEqual(replies.map(r => r.id), messages.map(m => m.id));
    assert.deepEqual(replies[0].result, {ok:true, title, x:true, focus:true, observing:true});
    for (const i of [1, 2, 5]) assert.deepEqual(replies[i].result,
        {ok:true, title:'', x:false, focus:false, observing:false});
    assert.equal(replies[3].result.ok, false);
    assert.equal(replies[4].result.ok, false);
});

test('real UIA script can reject successive invalid requests before any window access', {skip:!windows}, async t => {
    let launches = 0;
    const host = createProbeHost({launch(...args) { launches++; return spawn(...args); }});
    t.after(host.close);
    // Missing IDs and a negative handle fail before UIA enumerates windows.
    const first = await host.run({action:'resolve_element'});
    assert.match(first.error, /获取窗口和控件身份/);
    assert.match((await host.run({action:'ui_tree', hwnd:-1})).error, /有效的窗口句柄/);
    assert.match((await host.run({action:'screen_target'})).error, /请指定目标窗口句柄/);
    assert.deepEqual(await host.run({action:'resolve_element'}), first);
    assert.equal(launches, 1);
});
