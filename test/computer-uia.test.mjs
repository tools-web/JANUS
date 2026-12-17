import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const helper = fileURLToPath(new URL('../desktop/main/computer-uia.ps1', import.meta.url));

test('the Windows UIA helper preserves its UTF-8 BOM for Windows PowerShell 5.1', () => {
    assert.equal(readFileSync(helper, 'utf8').charCodeAt(0), 0xfeff);
});

// Exercise the actual argument binding, dispatch and validation with in-memory
// windows. Never enumerate the user's desktop, take focus or send any input.
const fixture = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$source = [IO.File]::ReadAllText($env:JANUS_TEST_UIA_SOURCE).Replace([string][char]13, '')
$tokens = $null
$errors = $null
[void][System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
if ($errors) { throw $errors[0].Message }
$header = $source.IndexOf('try {')
$select = $source.IndexOf('function Find-WindowMatch')
$read = $source.IndexOf('function Read-WindowTree')
$hit = $source.IndexOf('function Test-ControlPoint')
$resolve = $source.IndexOf('function Resolve-Control')
if ($header -lt 1 -or $select -le $header -or $read -le $select -or $hit -le $read -or $resolve -le $hit) {
    throw 'Unexpected helper layout'
}

# Only compile the production declarations. Do not execute any native calls.
$native = [regex]::Match($source,'(?s)\$win32 = @"\n(.*?)\n"@')
if (!$native.Success) { throw 'Missing native declarations' }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type -TypeDefinition $native.Groups[1].Value -Language CSharp
class FixtureWindows {
    static [object[]] $Windows
    static [bool] $AllowFocus
    static [int] $FocusAttempts
    static [bool] $Foreground
    static [int] $Style
    static [bool] $EditFocus
    static [object[]] ListWindows() { return [FixtureWindows]::Windows }
    static [int] EditStyle([IntPtr]$root, [int]$processId, [IntPtr]$child, [string]$name) {
        if ($root.ToInt64() -ne 200 -or $processId -ne 20 -or $child.ToInt64() -ne 220) { return 0 }
        return [FixtureWindows]::Style
    }
    static [bool] EditFocused([IntPtr]$root, [int]$processId, [IntPtr]$child) {
        return [FixtureWindows]::EditFocus
    }
    static [bool] Matches([IntPtr]$handle, [int]$processId) { return $handle.ToInt64() -eq 200 -and $processId -eq 20 }
    static [bool] FocusWindow([IntPtr]$handle, [int]$processId) {
        [FixtureWindows]::FocusAttempts++
        if (![FixtureWindows]::AllowFocus) { return $false }
        [FixtureWindows]::Windows[1].fg = $true
        return $true
    }
    static [bool] OnTop([IntPtr]$handle, [int]$processId) { return [FixtureWindows]::Foreground }
    static [bool] MoveWindow([IntPtr]$handle, [int]$left, [int]$top, [int]$width, [int]$height, [bool]$paint) {
        $window = [FixtureWindows]::Windows[1]
        $window.x = $left
        $window.y = $top
        $window.w = $width
        $window.h = $height
        return $true
    }
}
$stub = 'function Test-ControlPoint($Target, $Identity, $AtX, $AtY) { return $canHit }'
$mock = $source.Substring(0,$header) + $source.Substring($select,$hit-$select) + $stub + [char]10 + $source.Substring($resolve)
$mock = $mock.Replace('[SoloWin32]', '[FixtureWindows]')
$mock = $mock.Replace('[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Target.hwnd)', '$rootFixture')
$mock = $mock.Replace('[System.Windows.Automation.TreeWalker]::ControlViewWalker', '$walkerFixture')
if ($mock -match 'SoloWin32|DllImport|::FromHandle|::FromPoint|GetForegroundWindow|::ControlViewWalker') {
    throw 'Unexpected native call'
}
$run = [scriptblock]::Create($mock)

$current = [PSCustomObject]@{
    IsPassword=$false; IsEnabled=$true; IsOffscreen=$false; HasKeyboardFocus=$true
    Name='Example'; AutomationId='editor'; ControlType=@{ProgrammaticName='ControlType.Edit'}
    BoundingRectangle=@{IsEmpty=$false; X=-400; Y=60; Width=120; Height=32}
}
$rootFixture = [PSCustomObject]@{ root=$true }
$walkerFixture = [PSCustomObject]@{}
$walkerFixture | Add-Member ScriptMethod GetFirstChild { if ($args[0].root) { return $elementFixture } }
$walkerFixture | Add-Member ScriptMethod GetNextSibling { return $null }
$elementFixture = [PSCustomObject]@{ Current=$current; Cached=$current; reads=0 }
$elementFixture | Add-Member ScriptMethod GetRuntimeId { return [int[]]@(42, -3, 7) }
$elementFixture | Add-Member ScriptMethod TryGetCurrentPattern { $this.reads++; return $false }
$elementFixture | Add-Member ScriptMethod TryGetClickablePoint { return $false }
$target = [PSCustomObject]@{ hwnd=200L; pid=20; title='Editor'; process='edit'; fg=$false; minimized=$false; x=30; y=60; w=480; h=360 }
[FixtureWindows]::Windows = @([PSCustomObject]@{ hwnd=100L; pid=10; title='Editor preview'; process='edit'; fg=$true }, $target)
$canHit = $true
[FixtureWindows]::Foreground = $true
$ref = @{ Action='resolve_element'; Hwnd=200; TargetPid=20; RuntimeId='rid:42,-3,7' }
$results = [ordered]@{}
$results.notFound = & $run -Action ui_tree -Title 'Missing' | ConvertFrom-Json
$results.conflict = & $run -Action ui_tree -Hwnd 200 -TargetPid 10 | ConvertFrom-Json
$results.ambiguous = & $run -Action ui_tree -Title 'edit' | ConvertFrom-Json
$results.tree = & $run -Action ui_tree -Title 'Editor' | ConvertFrom-Json
$selector = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"id":"editor","role":"Edit","name":"Example"}'))
$other = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"name":"example"}'))
$results.select = & $run -Action ui_tree -Hwnd 200 -Selector $selector | ConvertFrom-Json
$results.wrongCase = & $run -Action ui_tree -Hwnd 200 -Selector $other | ConvertFrom-Json
$results.allWindows = & $run -Action list_windows -AllWindows | ConvertFrom-Json
$current.ControlType.ProgrammaticName = 'ControlType.Text'
$label = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"role":"Text","name":"Example"}'))
$results.label = & $run -Action ui_tree -Hwnd 200 -Selector $label | ConvertFrom-Json
$current.ControlType.ProgrammaticName = 'ControlType.Edit'
$results.blockedFocus = & $run -Action focus_window -Hwnd 200 | ConvertFrom-Json
[FixtureWindows]::FocusAttempts = 0
[FixtureWindows]::AllowFocus = $true
$results.noFocus = & $run @ref | ConvertFrom-Json
$results.stale = & $run -Action resolve_element -Hwnd 200 -TargetPid 20 -RuntimeId 'rid:99' -Focus | ConvertFrom-Json
$current.IsPassword = $true
$results.password = & $run @ref -Focus | ConvertFrom-Json
$results.passwordTree = & $run -Action ui_tree -Hwnd 200 | ConvertFrom-Json
$results.reads = $elementFixture.reads
$current.IsPassword = $false
$results.filtered = & $run -Action ui_tree -Hwnd 200 -Query 'no such item' | ConvertFrom-Json
$current.IsEnabled = $false
$results.disabled = & $run @ref -Focus | ConvertFrom-Json
$current.IsEnabled = $true
$results.earlyFocus = [FixtureWindows]::FocusAttempts
$results.hit = & $run @ref -Focus | ConvertFrom-Json
$results.exactHit = & $run @ref -Selector $selector | ConvertFrom-Json
$results.drift = & $run @ref -Selector $other | ConvertFrom-Json
$results.attempts = [FixtureWindows]::FocusAttempts
$canHit = $false
$results.obstructed = & $run @ref | ConvertFrom-Json
$canHit = $true
$current.IsOffscreen = $true
$results.offscreen = & $run @ref | ConvertFrom-Json
$current.IsOffscreen = $false
[FixtureWindows]::Foreground = $false
$results.lostFocus = & $run @ref | ConvertFrom-Json
$results.resize = & $run -Action window_action -Hwnd 200 -SubAction resize -W 600 -H 350 | ConvertFrom-Json
$results.move = & $run -Action window_action -Hwnd 200 -SubAction move -X 0 -Y -100 | ConvertFrom-Json
[FixtureWindows]::Foreground = $true
$current.ControlType.ProgrammaticName = 'ControlType.Pane'
$current | Add-Member NoteProperty NativeWindowHandle 220
$current | Add-Member NoteProperty IsKeyboardFocusable $false
$current | Add-Member NoteProperty ClassName 'WindowsForms10.BUTTON.app.0.100f9f1_r8_ad1'
$results.button = & $run -Action ui_tree -Hwnd 200 | ConvertFrom-Json
$current.ClassName += '.unexpected'
$results.lookalike = & $run -Action ui_tree -Hwnd 200 | ConvertFrom-Json
$current.ClassName = 'WindowsForms10.EDIT.app.0.100f9f1_r8_ad1'
$current | Add-Member NoteProperty nameReads 0
$current | Add-Member ScriptProperty Name { $this.nameReads++; return 'excluded' } -Force
$elementFixture.reads = 0
[FixtureWindows]::Style = 0x50000000
$results.edit = & $run -Action ui_tree -Hwnd 200 | ConvertFrom-Json
[FixtureWindows]::EditFocus = $true
$current.HasKeyboardFocus = $false
$results.editFocus = & $run @ref | ConvertFrom-Json
$target.fg = $false
[FixtureWindows]::FocusAttempts = 0
[FixtureWindows]::Style = 0x50000020
$results.secret = & $run -Action ui_tree -Hwnd 200 | ConvertFrom-Json
$results.deniedSecret = & $run @ref -Focus | ConvertFrom-Json
[FixtureWindows]::Style = 0
$results.unknownStyle = & $run @ref -Focus | ConvertFrom-Json
$results.focusTries = [FixtureWindows]::FocusAttempts
$results.editReads = $elementFixture.reads + $current.nameReads
$results | ConvertTo-Json -Depth 8 -Compress`;

test('Windows UIA selects exact windows, validates controls and preserves physical coordinates',
    { skip: process.platform !== 'win32' }, () => {
        const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
            Buffer.from(fixture, 'utf16le').toString('base64')], {
            encoding: 'utf8', windowsHide: true, timeout: 30000,
            env: { ...process.env, JANUS_TEST_UIA_SOURCE: helper },
        });
        assert.equal(result.status, 0, result.error?.message ?? result.stderr);
        const r = JSON.parse(result.stdout.trim());
        for (const key of ['notFound', 'conflict', 'ambiguous', 'blockedFocus', 'noFocus', 'stale',
            'password', 'disabled', 'obstructed', 'offscreen', 'lostFocus', 'deniedSecret', 'unknownStyle']) {
            assert.equal(r[key].ok, false, key);
            assert.ok(r[key].error, key);
        }
        assert.equal(r.blockedFocus.activated, false);
        assert.equal(r.tree.window.hwnd, 200);
        assert.equal(r.tree.visited, 2);
        assert.equal(r.tree.truncated, false);
        assert.deepEqual(r.filtered.elements, []);
        assert.equal(r.tree.elements[0].runtimeId, 'rid:42,-3,7');
        assert.equal(r.tree.elements[0].name, 'Example');
        assert.deepEqual(r.allWindows.windows.map(w => w.hwnd), [100, 200]);
        assert.deepEqual(r.wrongCase.elements, []);
        assert.equal(r.select.elements[0].id, 'editor');
        assert.equal(r.label.elements[0].type, 'Text');
        assert.equal(r.exactHit.ok, true, r.exactHit.error);
        assert.equal(r.drift.ok, false);
        assert.equal(r.passwordTree.elements[0].password, true);
        assert.equal(r.passwordTree.elements[0].value, '');
        assert.equal(r.passwordTree.elements[0].name, '');
        assert.equal(r.reads, 1, 'only the non-password tree read may request a value');
        assert.equal(r.earlyFocus, 0, 'explicit focus still requires a matching, enabled, non-password control');
        assert.equal(r.attempts, 1);
        assert.equal(r.hit.ok, true, r.hit.error);
        assert.deepEqual([r.hit.element.clickX, r.hit.element.clickY], [-340, 76]);
        const geometry = ({ window: w }) => [w.x, w.y, w.w, w.h];
        assert.deepEqual(geometry(r.resize), [30, 60, 600, 350]);
        assert.deepEqual(geometry(r.move), [0, -100, 600, 350]);
        assert.equal(r.button.elements[0].type, 'Button');
        assert.equal(r.button.elements[0].name, 'Example');
        assert.deepEqual(r.lookalike.elements, []);
        assert.equal(r.edit.elements[0].type, 'Edit');
        assert.equal(r.edit.elements[0].focused, false, 'UIA claimed focus but the native focus check failed');
        assert.equal(r.editFocus.element.focused, true, 'native thread focus overrides legacy UIA focus');
        assert.equal(r.secret.elements[0].password, true);
        assert.equal(r.secret.elements[0].enabled, false);
        assert.equal(r.focusTries, 0, 'unknown styles and password edits must not refocus the window');
        assert.equal(r.editReads, 0, 'legacy edit names and values must never be fetched');
    });
