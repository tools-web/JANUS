import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

test('native input rechecks the target, aborts on focus change and releases held keys and buttons', {
    skip: process.platform !== 'win32',
}, () => {
    const fixtures = {
        SendInput: `foreach (var item in inputs) {
            if (item.type == 1) held += (item.data.key.flags & 2) == 0 ? 1 : -1;
            else if (item.data.mouse.flags == 2) held++;
            else if (item.data.mouse.flags == 4) held--;
        }
        total += count; return count;`,
        SetPhysicalCursorPos: 'position = new Point(x,y); moved = true; moves++; return true;',
        GetPhysicalCursorPos: 'p = position; if (scenario == "moved" && total == 1 && moves >= 3 && ++reads == 2) p.x++; return true;',
        MonitorFromPoint: 'return new IntPtr(p.x == -2 ? 0 : 1);',
        SetThreadDpiAwarenessContext: 'return new IntPtr(1);',
        SetProcessDpiAwareness: 'return 0;',
        GetForegroundWindow: 'return new IntPtr(moved && scenario == "app-lost" ? 73 : 72);',
        GetWindowThreadProcessId: `process = h.ToInt32() >= 96 ? 82u : 81u;
            if (h.ToInt32() == 96 && moved && scenario == "app-pid") process++;
            return 1;`,
        WindowFromPhysicalPoint: `if (moved && scenario == "app-swap") return new IntPtr(97);
            if (moved && scenario == "app-frame") return new IntPtr(94);
            if (!moved && scenario == "app-appears") return new IntPtr(94);
            return new IntPtr(p.x == -4 || isApp ? 96 : 94);`,
        GetAncestor: `if (moved && position.x == -5) position.y++;
            if (flags == 1 && scenario == "app-nested") return new IntPtr(74);
            return new IntPtr((moved && position.x == -3) || scenario == "app-orphan" ? 73 : 72);`,
        IsWindowEnabled: 'return h.ToInt32() != 96 || scenario != "app-disabled";',
        IsWindowVisible: 'return h.ToInt32() != 96 || scenario != "app-hidden";',
        GetClassNameW: `if (!isApp) return 0;
            if (h.ToInt32() == 72)
                value.Append(scenario == "app-wrong-root" ? "OtherFrame" : "ApplicationFrameWindow");
            else value.Append(scenario == "app-wrong-child" ? "OtherView" : "Windows.UI.Core.CoreWindow");
            return value.Length;`,
        OpenProcess: `if (inherit || access != 0x1000 || scenario == "app-denied") return IntPtr.Zero;
            handles++; return new IntPtr(pid);`,
        CloseHandle: 'handles--; return true;',
        QueryFullProcessImageNameW: `if (h.ToInt32()!=81 || flags!=0) return false;
            path.Append(System.IO.Path.Combine(scenario == "app-wrong-exe" ? "Other" : Environment.SystemDirectory,
                "ApplicationFrameHost.exe"));
            count = (uint)path.Length;
            return true;`,
        GetPackageFamilyName: `if (h.ToInt32()!=82 || scenario == "app-unpackaged") return 15700;
            if (scenario != "app-empty-package") value.Append("Example_123456789abcd");
            count = (uint)value.Length+1;
            return 0;`,
        GetGUIThreadInfo: `info.active = new IntPtr(72);
            info.focus = new IntPtr(isApp ? (scenario == "app-key-focus" || (scenario == "app-blur" && total >= 4) ? 97 : 96) :
                (total >= 4 && scenario == "blur" ? 95 : 94));
            return true;`,
        GetStdHandle: 'return new IntPtr(1);',
        PeekNamedPipe: `available = 0;
            if (scenario == "cancel" || (scenario == "app-cancel" && moved)) return false;
            if (scenario == "key-down" && total >= 1) return false;
            if (scenario == "dragging" && moves >= 3) return false;
            return true;`,
    };
    const helper = readFileSync(new URL('../desktop/main/computer-input.ps1', import.meta.url), 'utf8').slice(1);
    const mocked = helper.replace(/\[DllImport\("[^"]+"(?:, CharSet=CharSet.Unicode, ExactSpelling=true)?\)\] static extern (\w+ (\w+)\(.*?\));/g,
        (_, signature, name) => {
            assert.ok(Object.hasOwn(fixtures, name));
            return 'static ' + signature + '{' + fixtures[name] + '}';
        })
        .replace('public static class JanusInput {', 'public static class JanusInput { public static uint total; public static bool moved; static Point position; public static string scenario; public static int moves, held, reads, handles; static bool isApp { get { return scenario != null && scenario.StartsWith("app-"); } }')
        .replace('[Console]::In.ReadToEnd()', '$json')
        .replace('Add-Type -TypeDefinition', "if (!('JanusInput' -as [type])) { Add-Type -TypeDefinition")
        .replace('[JanusInput]::Initialize()', '}\n    [JanusInput]::Initialize()\n    [JanusInput]::scenario = $q.scenario')
        .replace('[bool]$Cooperative,$q.hwnd', '$true,$q.hwnd');
    assert.doesNotMatch(mocked, /DllImport|\bextern\b|user32\.dll/i);
    const testScript = [
        "$ErrorActionPreference = 'Stop'",
        '[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)',
        '$fixture = [Console]::In.ReadToEnd() | ConvertFrom-Json',
        '$act = [scriptblock]::Create($fixture.source)',
        'foreach ($json in $fixture.requests) {',
        '    & $act',
        '    [Console]::WriteLine("$([JanusInput]::total) $([JanusInput]::moved)")',
        '    if ([JanusInput]::handles -ne 0) {throw "unclosed process handles"}',
        '    if ([JanusInput]::held -ne 0) {throw "unreleased input"}',
        '    if ([JanusInput]::scenario -eq "moved" -and [JanusInput]::moves -ne 3) {throw "pointer overridden"}',
        '    [JanusInput]::moves = 0',
        '    [JanusInput]::reads = 0',
        '    [JanusInput]::total = 0',
        '    [JanusInput]::moved = $false',
        '}',
    ].join('\n');
    const key = { action: 'key', hwnd: 72, pid: 81, x: -600, y: 200, keys: [162, 70] };
    const scroll = { action: 'scroll', hwnd: 72, pid: 81, x: -600, y: 200, direction: 'down', amount: 4 };
    const move = { action:'mouse_move', hwnd:72, pid:81, x:120, y:160 };
    const drag = { ...move, action:'left_click_drag', to_x:240, to_y:260 };
    const type = { action:'type', hwnd:72, pid:81, text:'示例' };
    const click = { ...move, action:'left_click' };
    const cases = [
        [key, true, '4 False'], [scroll, true, '1 True'],
        [{ ...key, pid: 82 }, false, '0 False'], [{ ...scroll, hwnd: 73 }, false, '0 False'],
        [{ ...key, x: -2 }, false, '0 False'], [{ ...key, x: -4 }, false, '0 False'],
        [{ ...scroll, x: -4 }, false, '0 False'], [{ ...scroll, x: -3 }, false, '0 True'],
        [{ ...scroll, x: -5 }, false, '0 True'],
        [{ ...key, x: undefined, y: undefined }, false, '0 False'],
        [{ ...scroll, x: undefined, y: undefined }, false, '0 False'],
        [{ ...key, action: 'left_click', keys: [] }, true, '2 True'],
        [move, true, '0 True'], [drag, true, '2 True'],
        [{...drag, drag_steps:4}, true, '2 True'],
        [{...drag, drag_steps:41}, false, '0 False'],
        [{...move, x:-4}, false, '0 False'], [{...drag, to_x:-4}, false, '0 False'],
        [{...drag, x:-3}, false, '0 True'],
        [{...move, scenario:'cancel'}, false, '0 False'],
        [{...drag, scenario:'dragging'}, false, '2 True'],
        [{...drag, scenario:'moved'}, false, '2 True'],
        [{...key, scenario:'key-down'}, false, '2 False'],
        [{...scroll, scenario:'cancel'}, false, '0 False'],
        [{...type, scenario:'cancel'}, false, '0 False'],
        [type, true, '4 False'],
        [{...type, clear:true, submit:true}, true, '10 False'],
        [{...type, clear:true, text:''}, true, '6 False'],
        [{...type, clear:true, scenario:'blur'}, false, '4 False'],
        [{...type, clear:true, text:'', scenario:'blur'}, false, '4 False'],
        [{...type, submit:true, scenario:'blur'}, false, '4 False'],
        [{...type, text:'x'.repeat(128), scenario:'blur'}, false, '128 False'],
        [{...click, scenario:'app-valid'}, true, '2 True'],
        [{...key, scenario:'app-valid'}, true, '4 False'],
        [{...key, scenario:'app-key-focus'}, false, '0 False'],
        [{...scroll, scenario:'app-valid'}, true, '1 True'],
        [{...type, scenario:'app-valid'}, true, '4 False'],
        [{...type, scenario:'app-blur', clear:true}, false, '4 False'],
        ...['wrong-root','wrong-child','wrong-exe','unpackaged','empty-package','denied','orphan',
            'nested','disabled','hidden'].map(s => [{...click, scenario:'app-'+s}, false, '0 False']),
        ...['pid','swap','frame','appears','lost','cancel'].map(s => [{...click, scenario:'app-'+s}, false, '0 True']),
        [click, true, '2 True'], // hosted binding must not carry over to the next operation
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
