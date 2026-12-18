import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

test('native key and scroll recheck the physical target and reject lost ownership before sending', {
    skip: process.platform !== 'win32',
}, () => {
    const fixtures = {
        SendInput: 'total += count; return count;',
        SetPhysicalCursorPos: 'position = new Point(x,y); moved = true; return true;',
        GetPhysicalCursorPos: 'p = position; return true;',
        MonitorFromPoint: 'return new IntPtr(p.x == -2 ? 0 : 1);',
        SetThreadDpiAwarenessContext: 'return new IntPtr(1);',
        SetProcessDpiAwareness: 'return 0;',
        GetForegroundWindow: 'return new IntPtr(72);',
        GetWindowThreadProcessId: 'process = h.ToInt32() == 96 ? 82u : 81u; return 1;',
        WindowFromPhysicalPoint: 'return new IntPtr(p.x == -4 ? 96 : 94);',
        GetAncestor: 'if (moved && position.x == -5) position.y++; return new IntPtr(moved && position.x == -3 ? 73 : 72);',
        IsWindowEnabled: 'return true;',
    };
    const helper = readFileSync(new URL('../desktop/main/computer-input.ps1', import.meta.url), 'utf8').slice(1);
    const mocked = helper.replace(/\[DllImport\("[^"]+"\)\] static extern (\w+ (\w+)\(.*?\));/g,
        (_, signature, name) => {
            assert.ok(Object.hasOwn(fixtures, name));
            return 'static ' + signature + '{' + fixtures[name] + '}';
        })
        .replace('public static class JanusInput {', 'public static class JanusInput { public static uint total; public static bool moved; static Point position;')
        .replace('[Console]::In.ReadToEnd()', '$json')
        .replace('Add-Type -TypeDefinition', "if (!('JanusInput' -as [type])) { Add-Type -TypeDefinition")
        .replace('[JanusInput]::Initialize()', '}\n    [JanusInput]::Initialize()');
    assert.doesNotMatch(mocked, /DllImport|\bextern\b|user32\.dll/i);
    const testScript = [
        "$ErrorActionPreference = 'Stop'",
        '[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)',
        '$fixture = [Console]::In.ReadToEnd() | ConvertFrom-Json',
        '$act = [scriptblock]::Create($fixture.source)',
        'foreach ($json in $fixture.requests) {',
        '    & $act',
        '    [Console]::WriteLine("$([JanusInput]::total) $([JanusInput]::moved)")',
        '    [JanusInput]::total = 0',
        '    [JanusInput]::moved = $false',
        '}',
    ].join('\n');
    const key = { action: 'key', hwnd: 72, pid: 81, x: -600, y: 200, keys: [162, 70] };
    const scroll = { action: 'scroll', hwnd: 72, pid: 81, x: -600, y: 200, direction: 'down', amount: 4 };
    const cases = [
        [key, true, '4 False'], [scroll, true, '1 True'],
        [{ ...key, pid: 82 }, false, '0 False'], [{ ...scroll, hwnd: 73 }, false, '0 False'],
        [{ ...key, x: -2 }, false, '0 False'], [{ ...key, x: -4 }, false, '0 False'],
        [{ ...scroll, x: -4 }, false, '0 False'], [{ ...scroll, x: -3 }, false, '0 True'],
        [{ ...scroll, x: -5 }, false, '0 True'],
        [{ ...key, x: undefined, y: undefined }, false, '0 False'],
        [{ ...scroll, x: undefined, y: undefined }, false, '0 False'],
        [{ ...key, action: 'left_click', keys: [] }, true, '2 True'],
        [{ action: 'type', hwnd: 72, pid: 81, text: '示例' }, true, '4 False'],
    ];
    const res = spawnSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-EncodedCommand',
        Buffer.from(testScript, 'utf16le').toString('base64')], {
        windowsHide: true, encoding: 'utf8', timeout: 20000,
        input: JSON.stringify({ source: mocked, requests: cases.map(([params]) => JSON.stringify(params)) }),
    });
    assert.equal(res.status, 0, res.stderr);
    const rows = res.stdout.trim().split(/\r?\n/);
    assert.equal(rows.length, cases.length * 2);
    for (const [i, [, ok, events]] of cases.entries()) {
        assert.equal(JSON.parse(rows[i * 2]).ok, ok, 'status for case ' + i);
        assert.equal(rows[i * 2 + 1], events, 'events for case ' + i);
    }
});
