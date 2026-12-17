import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const helper = fileURLToPath(new URL('../desktop/main/computer-uia.ps1', import.meta.url));

// Preserve the real PowerShell dispatch and native geometry/hit routines, but
// compile them against in-memory Win32 fixtures. No real windows are inspected.
const fixture = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$src = [IO.File]::ReadAllText($env:JANUS_TEST_UIA_SOURCE)
$start = $src.IndexOf('    static bool Uncovered(')
$end = $src.IndexOf('    public static bool FocusWindow(')
$methods = $src.Substring($start,$end-$start)
$win = @"
using System;
using System.Text;
public static class SoloWin32 {
    public struct POINT { public int X,Y; }
    public struct RECT { public int Left,Top,Right,Bottom; }
    public static string Mode = "";
    public static int Checks;
    public static object[] Windows;
    public static object[] ListWindows() { return Windows; }
    static void EnableDpi() {}
    public static bool HitTest(IntPtr h, int pid, int x, int y) { return true; }
    public static bool OnTop(IntPtr h, int pid) { return h.ToInt64()==80 && pid==81 && Mode!="inactive"; }
    static bool IsWindowVisible(IntPtr h) { return true; }
    static bool IsWindowEnabled(IntPtr h) { return h.ToInt64()!=82 || Mode!="disabledChild"; }
    static bool IsIconic(IntPtr h) { return false; }
    public static bool Matches(IntPtr h,int pid) { return h.ToInt64()!=90 && pid==81; }
    static IntPtr GetAncestor(IntPtr h, int kind) { return new IntPtr(80); }
    static IntPtr GetWindow(IntPtr h, int cmd) {
        if (cmd==5 && h.ToInt64()==80) return new IntPtr(82);
        return new IntPtr(cmd==3 && Mode=="overlay" && h.ToInt64()==80 ? 90 : 0);
    }
    static int DwmGetWindowAttribute(IntPtr h, int attr, out int cloaked, int len) {
        cloaked = Mode=="cloaked" ? 1 : 0; return 0;
    }
    static bool GetWindowRect(IntPtr h, out RECT r) {
        ++Checks;
        r=new RECT { Left=-100, Top=-70, Right=200, Bottom=200 };
        return true;
    }
    static bool GetClientRect(IntPtr h, out RECT r) {
        r=new RECT { Right=270, Bottom=190 }; return true;
    }
    static bool ClientToScreen(IntPtr h, ref POINT p) {
        p.X-=Mode=="moved" && Checks>1 ? 89 : 90; p.Y-=20; return true;
    }
    static int GetWindowText(IntPtr h, StringBuilder b, int n) { b.Append("Fixture"); return 7; }
    static IntPtr WindowFromPoint(POINT p) {
        return new IntPtr(Mode=="foreignHit" || Mode=="lostHit" && Checks>1 ? 90 : 80);
    }
    static int GetClassName(IntPtr h, StringBuilder name, int size) {
        name.Clear().Append(h.ToInt64()==82 && Mode.StartsWith("native") ? "Edit" : "Canvas");
        return name.Length;
    }
    static int GetWindowLong(IntPtr h, int idx) {
        return 0x50000000 | (Mode=="nativePassword" ? 32 : Mode=="nativeReadOnly" ? 2048 : 0);
    }
$methods
}
"@
if ($win -match 'DllImport') { throw 'Unexpected live native code' }
Add-Type -TypeDefinition $win -Language CSharp
$mock = $src.Substring(0,$src.IndexOf('try {')) + $src.Substring($src.IndexOf('function Find-WindowMatch'))
$mock = $mock.Replace('[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Target.hwnd)', '$rootFixture')
$mock = $mock.Replace('[System.Windows.Automation.AutomationElement]::FromPoint($point)', '$leaf')
$mock = $mock.Replace('[System.Windows.Automation.TreeWalker]::RawViewWalker', '$walker')
$mock = $mock.Replace('[System.Windows.Automation.TreeWalker]::ControlViewWalker', '$walker')
if ($mock -match 'DllImport|::FromHandle|::FromPoint|::ControlViewWalker|::RawViewWalker') { throw 'Real UIA call' }
$run = [scriptblock]::Create($mock)
$cur = [PSCustomObject]@{
    ClassName='Panel'; ControlType=@{ ProgrammaticName='ControlType.Pane' }
    NativeWindowHandle=82; ProcessId=81; IsPassword=$false; IsEnabled=$true; IsOffscreen=$false
    HasKeyboardFocus=$true; AutomationId='field'; BoundingRectangle=[System.Windows.Rect]::new(-80,-10,60,20)
}
$leaf = [PSCustomObject]@{ Current=$cur; Cached=$cur; reads=0; readOnly=$false }
$leaf | Add-Member ScriptMethod GetRuntimeId { return [int[]]@(4,8,2) }
$leaf | Add-Member ScriptMethod TryGetCurrentPattern { $this.reads++; return $false }
$leaf | Add-Member ScriptMethod GetCurrentPropertyValue {
    if ($args[0] -ne [System.Windows.Automation.ValuePattern]::IsReadOnlyProperty) { $this.reads++ }
    return $this.readOnly
}
$rootFixture = [PSCustomObject]@{ Current=[PSCustomObject]@{
    NativeWindowHandle=80; ProcessId=81; IsPassword=$false; IsEnabled=$true; IsOffscreen=$false
    ControlType=@{ ProgrammaticName='ControlType.Window' }
}}
$walker = [PSCustomObject]@{}
$walker | Add-Member ScriptMethod GetParent { if ($args[0] -eq $leaf) { return $rootFixture } }
$walker | Add-Member ScriptMethod GetFirstChild { if ($args[0] -eq $rootFixture) { return $leaf } }
$walker | Add-Member ScriptMethod GetNextSibling { return $null }
[SoloWin32]::Windows=@([PSCustomObject]@{ hwnd=80L; pid=81; title='Fixture'; fg=$true; minimized=$false })
$results = @{}
$target = @{ Action='screen_target'; Hwnd=80; TargetPid=81 }
$results.client = & $run @target -Title 'fixture' | ConvertFrom-Json
$results.partial = & $run @target -X 0 | ConvertFrom-Json
$results.focus = & $run @target -Focus | ConvertFrom-Json
$results.title = & $run @target -Title 'Fixt' | ConvertFrom-Json
$results.wrongPid = & $run -Action screen_target -Hwnd 80 -TargetPid 23 | ConvertFrom-Json
$results.missingPid = & $run -Action screen_target -Hwnd 80 | ConvertFrom-Json
$results.noEditPoint = & $run @target -SubAction edit | ConvertFrom-Json
$results.bounds = & $run @target -X 180 -Y 0 | ConvertFrom-Json
$results.chrome = & $run @target -X -45 -Y -21 | ConvertFrom-Json
$target.X=-45
$target.Y=0
$results.canvas = & $run @target | ConvertFrom-Json
$results.noEdit = & $run @target -SubAction edit | ConvertFrom-Json
foreach ($mode in 'overlay','cloaked','inactive','moved','lostHit','foreignHit','disabledChild','nativeEdit') {
    [SoloWin32]::Mode=$mode
    [SoloWin32]::Checks=0
    $results[$mode] = & $run @target | ConvertFrom-Json
}
[SoloWin32]::Mode=''
$rootFixture.Current.IsEnabled=$false
$results.parentDisabled = & $run @target | ConvertFrom-Json
$rootFixture.Current.IsEnabled=$true
$rootFixture.Current.ProcessId=88
$results.badParent = & $run @target | ConvertFrom-Json
$rootFixture.Current.ProcessId=81
$cur | Add-Member NoteProperty Name 'Ready'
$cur.ClassName='WindowsForms10.STATIC.app.0.b3f458_r8_ad1'
$selector = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"name":"Ready","role":"Text"}'))
$results.label = & $run -Action ui_tree -Hwnd 80 -Selector $selector | ConvertFrom-Json
$results.list = & $run -Action ui_tree -Hwnd 80 | ConvertFrom-Json
$cur.ClassName+='.extra'
$results.lookalike = & $run -Action ui_tree -Hwnd 80 -Selector $selector | ConvertFrom-Json
$cur.ClassName='normal'
$cur | Add-Member ScriptProperty Name { $leaf.reads++; return 'excluded' } -Force
$cur.ControlType.ProgrammaticName='ControlType.Edit'
$results.clickEdit = & $run @target | ConvertFrom-Json
$target.SubAction='edit'
$results.edit = & $run @target | ConvertFrom-Json
$ref = @{ Action='resolve_element'; SubAction='edit'; Hwnd=80; TargetPid=81; RuntimeId='rid:4,8,2' }
$results.recheck = & $run @ref | ConvertFrom-Json
[SoloWin32]::Mode='nativePassword'
$results.changedEdit = & $run @ref | ConvertFrom-Json
[SoloWin32]::Mode=''
$cur.IsPassword=$true
$results.password = & $run @target | ConvertFrom-Json
$cur.IsPassword=$false
$leaf.readOnly=$true
$results.readOnly = & $run @target | ConvertFrom-Json
$leaf.readOnly=$false
$cur.IsOffscreen=$true
$results.hidden = & $run @target | ConvertFrom-Json
$cur.IsOffscreen=$false
$target.X=-10
$results.missedEdit = & $run @target | ConvertFrom-Json
$target.X=-45
foreach ($mode in 'nativePassword','nativeReadOnly') {
    [SoloWin32]::Mode=$mode
    $results[$mode] = & $run @target | ConvertFrom-Json
}
$results.reads=$leaf.reads
$rootFixture=$null
$results.missing = & $run -Action ui_tree -Hwnd 80 | ConvertFrom-Json
$results | ConvertTo-Json -Depth 8 -Compress`;

test('Windows OCR fallback verifies the physical client, native hit, UIA ancestry and edit identity',
    { skip: process.platform !== 'win32' }, () => {
        const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
            Buffer.from(fixture, 'utf16le').toString('base64')], {
            encoding: 'utf8', windowsHide: true, timeout: 30000,
            env: { ...process.env, JANUS_TEST_UIA_SOURCE: helper },
        });
        assert.equal(result.status, 0, result.error?.message ?? result.stderr);
        const r = JSON.parse(result.stdout.trim());
        assert.equal(r.client.ok, true, r.client.error);
        assert.deepEqual(r.client.client, { x: -90, y: -20, w: 270, h: 190 });
        assert.equal(r.client.point, undefined);
        assert.equal(r.canvas.ok, true, r.canvas.error);
        assert.deepEqual(r.canvas.point, { x: -45, y: 0 });
        assert.equal(r.canvas.window.title, undefined);
        assert.equal(r.canvas.element, undefined);
        assert.equal(r.edit.ok, true, r.edit.error);
        assert.equal(r.edit.element.runtimeId, 'rid:4,8,2');
        assert.equal(r.recheck.ok, true, r.recheck.error);
        assert.equal(r.recheck.element.focused, true);
        assert.equal(r.recheck.element.name, '');
        assert.equal(r.edit.element.id, 'field');
        assert.equal(r.edit.element.name, '');
        assert.equal(r.edit.element.value, '');
        assert.equal(r.reads, 0);
        assert.equal(r.label.elements[0].type, 'Text');
        assert.deepEqual(r.list.elements, []);
        assert.deepEqual(r.lookalike.elements, []);
        assert.equal(r.missing.unavailable, true);
        for (const key of ['partial', 'focus', 'title', 'wrongPid', 'missingPid', 'noEditPoint', 'bounds',
            'chrome', 'noEdit', 'overlay', 'cloaked', 'inactive', 'moved', 'lostHit', 'foreignHit',
            'disabledChild', 'nativeEdit', 'parentDisabled', 'badParent', 'clickEdit', 'password',
            'readOnly', 'hidden', 'missedEdit', 'nativePassword', 'nativeReadOnly', 'changedEdit']) {
            assert.equal(r[key].ok, false, key);
            assert.equal(r[key].point, undefined, key);
            assert.equal(r[key].element, undefined, key);
            assert.ok(r[key].error, key);
        }
    });
