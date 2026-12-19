param(
    [Parameter(Mandatory=$true)][string]$Action,
    [string]$SubAction = "",
    [long]$Hwnd = 0,
    [int]$TargetPid = 0,
    [string]$Title = "",
    [string]$Query = "",
    [string]$Selector = "",
    [switch]$AllWindows,
    [int]$MaxElements = 120,
    [int]$MaxDepth = 8,
    [int]$X = 0,
    [int]$Y = 0,
    [int]$W = 0,
    [int]$H = 0,
    [string]$RuntimeId = "",
    [switch]$Focus
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# Only the observation subprocess receives a short-lived key. Clear it before
# Add-Type starts any compiler. A normal ui_tree never gets a content tag.
$observing = $Action -eq 'ui_tree' -and $SubAction -in 'observe','observe_edit','observe_controls','observe_state'
$observation = $null

function Write-Result($result) {
    $result | ConvertTo-Json -Depth 6 -Compress
}

try {
    if ($env:JANUS_OBSERVE_KEY) {
        $keyBytes = $null
        try {
            if ($observing -and !$Selector -and !$Query -and $env:JANUS_OBSERVE_KEY.Length -eq 44) {
                $keyBytes = [Convert]::FromBase64String($env:JANUS_OBSERVE_KEY)
                if ($keyBytes.Length -eq 32) {
                    $observation = @{ mac=[Security.Cryptography.HMACSHA256]::new($keyBytes); labels=0; edit=$false }
                }
            }
        } catch { $observation = $null }
        finally {
            $env:JANUS_OBSERVE_KEY = $null
            if ($keyBytes) { [Array]::Clear($keyBytes,0,$keyBytes.Length) }
        }
    }
    # Window enumeration and focus should still work if the UIA assemblies are missing.
    if ($Action -in 'check','ui_tree','resolve_element','screen_target') {
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    }

$win32 = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class SoloWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT pt);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hWnd, ref POINT pt);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out int value, int size);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int awareness);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO {
        public uint size, flags;
        public IntPtr active, focus, capture, menuOwner, moveSize, caret;
        public RECT caretBox;
    }

    public static void EnableDpi() {
        // Windows PowerShell may already have a process-wide DPI mode.
        try { if (SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return; } catch {}
        try { if (SetProcessDpiAwareness(2) == 0) return; } catch {}
        try { SetProcessDPIAware(); } catch {}
    }

    public class WinInfo {
        public long hwnd;
        public int pid;
        public string process;
        public string title;
        public bool fg;
        public bool minimized;
        public bool maximized;
        public int x, y, w, h;
    }

    public static List<WinInfo> ListWindows() {
        EnableDpi();
        IntPtr fg = GetForegroundWindow();
        var list = new List<WinInfo>();
        EnumWindows((h, l) => {
            if (!IsWindowVisible(h)) return true;
            int ex = GetWindowLong(h, -20);
            if ((ex & 0x00000080) != 0) return true; // WS_EX_TOOLWINDOW
            var sb = new StringBuilder(512);
            GetWindowText(h, sb, sb.Capacity);
            string title = sb.ToString().Trim();
            if (string.IsNullOrEmpty(title)) return true;
            RECT r;
            if (!GetWindowRect(h, out r)) return true;
            bool min = IsIconic(h);
            int w = r.Right - r.Left, ht = r.Bottom - r.Top;
            if (!min && (w < 40 || ht < 40)) return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            string pname = "";
            try { pname = Process.GetProcessById((int)pid).ProcessName; } catch {}
            list.Add(new WinInfo {
                hwnd = h.ToInt64(), pid = (int)pid, process = pname, title = title,
                fg = (h == fg), minimized = min, maximized = IsZoomed(h),
                x = r.Left, y = r.Top, w = w, h = ht
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static bool Matches(IntPtr h, int expectedPid) {
        uint pid;
        return GetWindowThreadProcessId(h, out pid) != 0 && pid == (uint)expectedPid && IsWindowVisible(h);
    }

    public static bool OnTop(IntPtr h, int expectedPid) {
        return Matches(h, expectedPid) && GetForegroundWindow() == h && !IsIconic(h);
    }

    public static int EditStyle(IntPtr root, int pid, IntPtr child, string expectedClass) {
        if (child == IntPtr.Zero || !Matches(child, pid) || GetAncestor(child, 2) != root) return 0;
        var name = new StringBuilder(256);
        if (GetClassName(child, name, name.Capacity) == 0 ||
            !String.Equals(name.ToString(), expectedClass, StringComparison.OrdinalIgnoreCase)) return 0;
        return GetWindowLong(child, -16); // GWL_STYLE; a genuine child must have WS_CHILD.
    }

    public static bool EditFocused(IntPtr root, int expectedPid, IntPtr child) {
        uint pid;
        uint tid = GetWindowThreadProcessId(child, out pid);
        if (tid == 0 || pid != (uint)expectedPid || !OnTop(root, expectedPid)) return false;
        var info = new GUITHREADINFO();
        info.size = (uint)Marshal.SizeOf(typeof(GUITHREADINFO));
        return GetGUIThreadInfo(tid, ref info) && info.active == root && info.focus == child;
    }

    [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", ExactSpelling=true)]
    static extern IntPtr EditQuery(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out UIntPtr result);

    // Legacy WinForms may expose neither UIA text pattern. In that case
    // measure selection, length and modified state without requesting text.
    public static string EditMarker(IntPtr root, int pid, IntPtr child, string cls) {
        if (String.IsNullOrEmpty(cls) || !(cls.Equals("Edit", StringComparison.OrdinalIgnoreCase) ||
            cls.StartsWith("WindowsForms10.EDIT.app.", StringComparison.OrdinalIgnoreCase))) return null;
        int style = EditStyle(root, pid, child, cls);
        if ((style & 0x48000020) != 0x40000000 || !EditFocused(root, pid, child)) return null;
        UIntPtr mask, length, selection, modified;
        const uint flags = 0x22; // SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT
        IntPtr zero = IntPtr.Zero;
        if (EditQuery(child, 0xD2, zero, zero, flags, 50, out mask) == zero || mask != UIntPtr.Zero ||
            EditQuery(child, 0x0E, zero, zero, flags, 50, out length) == zero ||
            EditQuery(child, 0xB0, zero, zero, flags, 50, out selection) == zero ||
            EditQuery(child, 0xB8, zero, zero, flags, 50, out modified) == zero ||
            EditStyle(root, pid, child, cls) != style || !EditFocused(root, pid, child)) return null;
        return length.ToUInt64() + "/" + selection.ToUInt64() + "/" + modified.ToUInt64();
    }

    public static bool HitTest(IntPtr h, int expectedPid, int x, int y) {
        var hit = WindowFromPoint(new POINT { X = x, Y = y });
        return hit != IntPtr.Zero && GetAncestor(hit, 2) == h && IsWindowEnabled(h) && OnTop(h, expectedPid);
    }

    // Return physical client coordinates only. Avoid collecting unrelated titles.
    static bool Uncovered(IntPtr root, int left, int top, int right, int bottom) {
        // WindowFromPoint skips disabled and transparent windows. Those can still
        // obscure pixels in the screenshot, so check windows above the client too.
        int limit = 512;
        for (IntPtr other = GetWindow(root, 3); other != IntPtr.Zero; other = GetWindow(other, 3)) { // GW_HWNDPREV
            if (--limit < 0) return false;
            if (!IsWindowVisible(other) || IsIconic(other)) continue;
            RECT r;
            if (!GetWindowRect(other, out r)) return false;
            if (r.Left >= right || r.Right <= left || r.Top >= bottom || r.Bottom <= top ||
                r.Right <= r.Left || r.Bottom <= r.Top) continue;
            int cloaked;
            if (DwmGetWindowAttribute(other, 14, out cloaked, 4) != 0 || cloaked == 0) return false;
        }
        return true;
    }

    public static int[] ScreenArea(IntPtr root, int pid, string title) {
        EnableDpi();
        int cloaked;
        RECT frame, client;
        if (!OnTop(root, pid) || !IsWindowEnabled(root) || GetAncestor(root, 2) != root ||
            DwmGetWindowAttribute(root, 14, out cloaked, 4) != 0 || cloaked != 0 ||
            !GetWindowRect(root, out frame) || !GetClientRect(root, out client)) return null;
        if (!String.IsNullOrEmpty(title)) {
            var text = new StringBuilder(512);
            if (GetWindowText(root, text, text.Capacity) == 0 ||
                !String.Equals(title, text.ToString().Trim(), StringComparison.OrdinalIgnoreCase)) return null;
        }
        var a = new POINT { X = client.Left, Y = client.Top };
        var b = new POINT { X = client.Right, Y = client.Bottom };
        if (!ClientToScreen(root, ref a) || !ClientToScreen(root, ref b)) return null;
        int left = Math.Min(a.X,b.X), top = Math.Min(a.Y,b.Y);
        int right = Math.Max(a.X,b.X), bottom = Math.Max(a.Y,b.Y);
        if (left >= right || top >= bottom || left < frame.Left || right > frame.Right ||
            top < frame.Top || bottom > frame.Bottom || !Uncovered(root,left,top,right,bottom) ||
            !OnTop(root, pid)) return null;
        return new int[] { frame.Left, frame.Top, frame.Right - frame.Left, frame.Bottom - frame.Top,
                           left, top, right - left, bottom - top };
    }

    public static bool ScreenHit(IntPtr root, int pid, int x, int y, bool edit) {
        var point = new POINT { X = x, Y = y };
        var hit = WindowFromPoint(point);
        if (!OnTop(root,pid) || !Matches(hit,pid) || GetAncestor(hit,2) != root) return false;
        // Descend including disabled children. An inactive child must not be
        // mistaken for an exposed part of its enabled parent.
        var current = root;
        bool sawHit = false;
        int remaining = 512;
        var name = new StringBuilder(256);
        for (int i = 0; i < 40; ++i) {
            if (!Matches(current,pid) || !IsWindowEnabled(current) ||
                GetClassName(current,name,name.Capacity) == 0) return false;
            var cls = name.ToString().ToUpperInvariant();
            if (cls == "EDIT" || cls.StartsWith("RICHEDIT") ||
                cls.StartsWith("WINDOWSFORMS10.EDIT.") || cls.StartsWith("WINDOWSFORMS10.RICHEDIT")) {
                int style = GetWindowLong(current,-16);
                if (!edit || style == 0 || (style & 0x0820) != 0) return false; // ES_PASSWORD | ES_READONLY
            }
            if (current == hit) sawHit = true;
            // Keep the same physical coordinate space at every level, even for
            // mirrored windows or children with a different DPI awareness.
            IntPtr child = GetWindow(current,5); // GW_CHILD
            for (; child != IntPtr.Zero; child = GetWindow(child,2)) { // GW_HWNDNEXT
                if (--remaining < 0) return false;
                if (!IsWindowVisible(child)) continue;
                RECT r;
                if (!GetWindowRect(child,out r)) return false;
                if (x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom) break;
            }
            if (child == IntPtr.Zero) return sawHit && OnTop(root,pid);
            current = child;
        }
        return false;
    }

    public static bool FocusWindow(IntPtr h, int expectedPid) {
        EnableDpi();
        if (!Matches(h, expectedPid) || !IsWindowEnabled(h)) return false;
        if (OnTop(h, expectedPid)) return true;
        if (IsIconic(h)) ShowWindow(h, 9); // SW_RESTORE
        IntPtr fg = GetForegroundWindow();
        uint curTid = GetCurrentThreadId();
        uint dummy;
        uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
        uint tgtTid = GetWindowThreadProcessId(h, out dummy);
        bool attachedFg = false, attachedTarget = false;
        try {
            if (fgTid != 0 && fgTid != curTid) attachedFg = AttachThreadInput(curTid, fgTid, true);
            if (tgtTid != 0 && tgtTid != curTid && tgtTid != fgTid)
                attachedTarget = AttachThreadInput(curTid, tgtTid, true);
            if (!Matches(h, expectedPid)) return false;
            BringWindowToTop(h);
            SetForegroundWindow(h);
        } finally {
            if (attachedTarget) AttachThreadInput(curTid, tgtTid, false);
            if (attachedFg) AttachThreadInput(curTid, fgTid, false);
        }
        for (int i = 0; i < 8 && !OnTop(h, expectedPid); i++)
            System.Threading.Thread.Sleep(25);
        return OnTop(h, expectedPid);
    }
}
"@

if (!('SoloWin32' -as [type])) { Add-Type -TypeDefinition $win32 -Language CSharp }
} catch {
    Write-Result @{ ok = $false; error = "无法加载 Windows 窗口或 UI Automation 组件。" }
    if ($observation) { $observation.mac.Dispose() }
    return
}

# PowerShell variables are case-insensitive. In particular $W remains a width,
# never a place to store a WinInfo object.
function Find-WindowMatch {
    param($Windows, [long]$Handle, [int]$ProcessId, [string]$Caption)
    $matchesFound = @($Windows)
    if ($Handle) { $matchesFound = @($matchesFound | Where-Object { $_.hwnd -eq $Handle }) }
    if ($ProcessId) { $matchesFound = @($matchesFound | Where-Object { $_.pid -eq $ProcessId }) }
    if ($Caption) {
        $needle = $Caption.Trim()
        if (!$needle) { throw '请提供有效的窗口标题。' }
        $exact = @($matchesFound | Where-Object { $_.title -eq $needle })
        if ($exact.Count) {
            $matchesFound = $exact
        } else {
            $matchesFound = @($matchesFound | Where-Object {
                $_.title.IndexOf($needle, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
                $_.process.IndexOf($needle, [StringComparison]::OrdinalIgnoreCase) -ge 0
            })
        }
    }
    if (!$Handle -and !$ProcessId -and !$Caption) {
        $matchesFound = @($matchesFound | Where-Object { $_.fg })
    }
    if (!$matchesFound.Count) { throw '没有匹配的可见窗口，请重新调用 list_windows 核对目标。' }
    if ($matchesFound.Count -gt 1) { throw '有多个匹配窗口，请用 list_windows 中的 hwnd 指定一个窗口。' }
    return $matchesFound[0]
}

function Get-TargetWindow {
    return Find-WindowMatch ([SoloWin32]::ListWindows()) $Hwnd $TargetPid $Title
}

function Get-CurrentWindow($Target) {
    return Find-WindowMatch ([SoloWin32]::ListWindows()) $Target.hwnd $Target.pid ''
}

function Confirm-WindowFocus($Target) {
    if (![SoloWin32]::FocusWindow([IntPtr]$Target.hwnd, $Target.pid)) {
        throw '无法将目标窗口切到前台。请检查窗口是否被对话框阻挡，或手动切换后重试。'
    }
    $current = Get-CurrentWindow $Target
    if (!$current.fg -or $current.minimized) { throw '窗口焦点已变化，请重新选择目标。' }
    return $current
}

function Get-ControlIdentity($Element) {
    try {
        $parts = $Element.GetRuntimeId()
        if ($parts -and $parts.Length) { return 'rid:' + ($parts -join ',') }
    } catch {}
    return ''
}

function Get-WinFormsKind($Properties) {
    if ($Properties.ClassName -match '^WindowsForms10\.(BUTTON|EDIT|STATIC)\.app\.\d+\.[0-9a-f]+(?:_r\d+)?(?:_ad\d+)?\z') {
        if ($Matches[1] -eq 'EDIT') { return 'Edit' }
        if ($Matches[1] -eq 'STATIC') { return 'Text' }
        return 'Button'
    }
    return ''
}

function Test-ReadOnlyEdit($Element) {
    $readOnly = $Element.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::IsReadOnlyProperty, $true)
    return $readOnly -is [bool] -and $readOnly
}

# Measure only verified native controls belonging to the foreground window.
# Never put the text, its length, or a per-control digest into the UIA tree.
function Add-ObservedText($Element, $Properties, $Target, $Kind) {
    $bytes = $null
    try {
        if (!$observation -or !$Target.fg -or $Target.minimized -or $Properties.IsOffscreen -or
            !$Properties.IsEnabled -or $Properties.IsPassword -isnot [bool] -or $Properties.IsPassword) { return }
        $class = $Properties.ClassName
        $label = $Kind -eq 'Text'
        $calcOutput = $label -and $Properties.AutomationId -ceq 'CalculatorResults' -and
            $Target.process -in 'ApplicationFrameHost','CalculatorApp','Calculator' -and $Target.title -match '^(计算器|計算機|Calculator)$'
        if ($calcOutput) {
            # A UIA result may be virtual with no child HWND. Only its keyed
            # digest is needed for change detection, never the value or history.
            if (![SoloWin32]::OnTop([IntPtr]$Target.hwnd,$Target.pid)) { return }
            $sample = [string]$Element.Current.Name
            if (!$sample -or $sample.Length -gt 128) { return }
        } elseif ($label) {
            if ($observation.labels -ge 6 -or ($class -ne 'Static' -and (Get-WinFormsKind $Properties) -ne 'Text')) { return }
        } else {
            $notepad = $Target.process -eq 'notepad' -and $class -match '^RichEdit(?:D2D(?:PT)?|[0-9]+W)$'
            if ($observation.edit -or ($Kind -ne 'Edit' -and !($Kind -eq 'Document' -and $notepad)) -or
                (!$notepad -and $class -ne 'Edit' -and (Get-WinFormsKind $Properties) -ne 'Edit')) { return }
        }
        if (!$calcOutput) {
        $root = [IntPtr]$Target.hwnd
        $child = [IntPtr]$Properties.NativeWindowHandle
        $style = [SoloWin32]::EditStyle($root,$Target.pid,$child,$class)
        if (!($style -band 0x40000000) -or ($style -band 0x08000000)) { return }
        if ($label) {
            if (![SoloWin32]::OnTop($root,$Target.pid)) { return }
            $sample = [string]$Element.Current.Name
            if ($sample.Length -gt 256) { $sample = $sample.Substring(0,256) }
        } else {
            # Independently check ES_PASSWORD, current UIA classification,
            # native ownership and keyboard focus before requesting any text.
            if (($style -band 0x20) -or ![SoloWin32]::EditFocused($root,$Target.pid,$child)) { return }
            $secret = $Element.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsPasswordProperty, $true)
            $pattern = $null
            if ($secret -isnot [bool]) {
                # No text access for an indeterminate provider. The native
                # fallback independently checks the style and password mask.
                $sample = [SoloWin32]::EditMarker($root,$Target.pid,$child,$class)
            } elseif ($secret) { return }
            elseif ($Element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$pattern)) {
                $sample = $pattern.DocumentRange.GetText(1024)
                if ($sample.Length -ge 1024) {
                    # For longer Notepad documents also sample around the caret.
                    $selection = $pattern.GetSelection()
                    if ($selection.Length) {
                        $part = $selection[0].Clone()
                        $start = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start
                        $end = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End
                        $unit = [System.Windows.Automation.Text.TextUnit]::Character
                        $part.MoveEndpointByRange($start,$part,$end)
                        [void]$part.MoveEndpointByUnit($start,$unit,-256)
                        [void]$part.MoveEndpointByUnit($end,$unit,256)
                        $sample += $part.GetText(512)
                    }
                }
            } elseif ($Kind -eq 'Edit' -and $Element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)) {
                $sample = $pattern.Current.Value
                if ($sample.Length -gt 2048) { $sample = $sample.Substring(0,1024) + $sample.Substring($sample.Length-1024) }
            } else { $sample = [SoloWin32]::EditMarker($root,$Target.pid,$child,$class) }
        }
        }
        if ($null -eq $sample) { return }
        $bytes = [Text.Encoding]::Unicode.GetBytes($sample)
        $prefix = [BitConverter]::GetBytes([int]$bytes.Length)
        [void]$observation.mac.TransformBlock($prefix,0,$prefix.Length,$prefix,0)
        if ($bytes.Length) { [void]$observation.mac.TransformBlock($bytes,0,$bytes.Length,$bytes,0) }
        if ($label) { $observation.labels++ } else { $observation.edit = $true }
    } catch {
        # An unavailable provider must not surface the text through an error.
    } finally {
        if ($bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
        $sample = $null
    }
}

function Get-ControlInfo($Element, $Properties, [bool]$IncludeValue, $Target) {
    $box = $Properties.BoundingRectangle
    if ($Properties.IsOffscreen -or $box.IsEmpty -or $box.Width -lt 4 -or $box.Height -lt 4 -or
        $box.Width -gt 32000 -or $box.Height -gt 32000) { return }
    $kind = $Properties.ControlType.ProgrammaticName.Replace('ControlType.', '')
    $nativeKind = Get-WinFormsKind $Properties
    if ($nativeKind -and $kind -eq 'Pane') { $kind = $nativeKind }
    $password = [bool]$Properties.IsPassword
    $enabled = [bool]$Properties.IsEnabled
    $focused = [bool]$Properties.HasKeyboardFocus
    if ($nativeKind -eq 'Edit') {
        $handle = [IntPtr]$Properties.NativeWindowHandle
        $style = [SoloWin32]::EditStyle([IntPtr]$Target.hwnd, $Target.pid, $handle, $Properties.ClassName)
        # Legacy providers sometimes report every edit as a non-password pane.
        # Missing WS_CHILD means the style could not be verified. ES_PASSWORD is 0x20.
        $password = $password -or !($style -band 0x40000000) -or [bool]($style -band 0x20)
        $enabled = $enabled -and !$password -and !($style -band 0x08000000)
        $focused = $enabled -and [SoloWin32]::EditFocused([IntPtr]$Target.hwnd, $Target.pid, $handle)
    }
    $allowText = !$password -and $nativeKind -ne 'Edit' -and $SubAction -ne 'edit'
    # The normal UIA output must never include edit values during observation.
    if ($observing) {
        $IncludeValue = $false
        if ($observation -and $enabled -and !$password -and $kind -in 'Edit','Document') {
            Add-ObservedText $Element $Properties $Target $kind
        }
        $allowText = $allowText -and $SubAction -in 'observe','observe_controls' -and $enabled -and
            $kind -in 'Button','SplitButton','MenuItem','CheckBox','RadioButton','TabItem'
    }
    $name = if ($allowText) { ([string]$Element.Current.Name).Trim() } else { '' }
    $aid = if ($Properties.AutomationId) { $Properties.AutomationId.Trim() } else { '' }
    $value = ''
    if ($IncludeValue -and $allowText) {
        try {
            $pattern = $null
            if ($Element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
                $text = [string]$pattern.Current.Value
                $value = $text.Substring(0, [Math]::Min(80, $text.Length))
            }
        } catch {}
    }
    return [PSCustomObject]@{
        type = $kind
        name = $name.Substring(0, [Math]::Min(90, $name.Length))
        id = $aid.Substring(0, [Math]::Min(60, $aid.Length))
        nameTruncated = $name.Length -gt 90
        idTruncated = $aid.Length -gt 60
        value = $value
        runtimeId = Get-ControlIdentity $Element
        password = $password
        enabled = $enabled
        focused = $focused
        x = [int]$box.X
        y = [int]$box.Y
        w = [int]$box.Width
        h = [int]$box.Height
    }
}

function Read-WindowTree($Target, [string]$Identity = '') {
    $calculator = $Target.process -in 'ApplicationFrameHost','CalculatorApp','Calculator' -and $Target.title -match '^(计算器|計算機|Calculator)$'
    $staticOnly = $Action -eq 'ui_tree' -and $SubAction -eq 'visible_text'
    if ($staticOnly -and ($Identity -or $Selector -or !$Target.fg -or $Target.minimized)) {
        throw '读取窗口文字需要唯一的前台窗口。'
    }
    $matchFilter = $null
    if ($Selector) {
        $matchFilter = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Selector)) | ConvertFrom-Json
        if (!$matchFilter.name -and !$matchFilter.id) { throw '缺少控件名称或 AutomationId。' }
    }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Target.hwnd)
    if (!$root) {
        if (!$Identity) { return @{ ok=$false; unavailable=$true; error='无法读取该窗口的 UI Automation 树。' } }
        throw '无法核实控件身份，请重新读取窗口。'
    }
    $interactive = [System.Collections.Generic.HashSet[string]]::new([string[]]@(
        'Button','Edit','Document','ComboBox','CheckBox','RadioButton','MenuItem','TabItem',
        'ListItem','TreeItem','Hyperlink','Slider','SplitButton','DataItem','SpinButton','MenuBar'
    ))
    $search = $Query.Trim().ToLowerInvariant()
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $cache = [System.Windows.Automation.CacheRequest]::new()
    # Legacy edits may expose their contents as Name even when IsPassword is false.
    foreach ($prop in 'ControlType','IsOffscreen','BoundingRectangle','IsKeyboardFocusable','IsPassword',
                      'AutomationId','ClassName','NativeWindowHandle','IsEnabled','HasKeyboardFocus') {
        $field = $prop + 'Property'
        $cache.Add([System.Windows.Automation.AutomationElement]::$field)
    }
    $queue = [System.Collections.Generic.Queue[object]]::new()
    $queue.Enqueue(@{ element = $root; depth = 0 })
    $items = [System.Collections.Generic.List[object]]::new()
    $limit = [Math]::Max(1, [Math]::Min(200, $MaxElements))
    if ($matchFilter) { $limit = 2 }
    $depthLimit = if ($staticOnly) { 20 } elseif ($Identity) { 12 } else { [Math]::Max(1, [Math]::Min(12, $MaxDepth)) }
    $visited = 0
    $truncated = $false
    while ($queue.Count -gt 0 -and $items.Count -lt $limit -and $visited -lt 1400) {
        $node = $queue.Dequeue()
        $el = $node.element
        $depth = $node.depth
        $visited++
        if ($depth -gt 0) {
            if ($Identity -and !$matchFilter) {
                if ((Get-ControlIdentity $el) -ceq $Identity) { return $el }
            } else {
                try {
                    $props = $el.Cached
                    $kind = $props.ControlType.ProgrammaticName.Replace('ControlType.', '')
                    # Legacy WinForms labels are exposed as Pane. Include them
                    # only in explicit static text lookups, never as click targets.
                    $native = if ($kind -eq 'Pane') { Get-WinFormsKind $props } else { '' }
                    if ($observation -and $observation.labels -lt 6 -and ($native -eq 'Text' -or $kind -eq 'Text')) {
                        Add-ObservedText $el $props $Target 'Text'
                    }
                    if ($staticOnly) {
                        # Exclude complete edit subtrees. Never request ValuePattern, document
                        # contents, or clickable identities in this read-only projection.
                        if ($props.IsPassword -or $kind -in 'Edit','ComboBox','Spinner' -or $native -eq 'Edit') { continue }
                        if (($kind -eq 'Text' -or $native -eq 'Text') -and !$props.IsOffscreen -and
                            (!$calculator -or $props.AutomationId -ceq 'CalculatorResults')) {
                            $box = $props.BoundingRectangle
                            if ($box.IsEmpty -or $box.Width -lt 1 -or $box.Height -lt 1 -or
                                $box.Right -le $Target.x -or $box.Bottom -le $Target.y -or
                                $box.Left -ge ($Target.x+$Target.w) -or $box.Top -ge ($Target.y+$Target.h)) { continue }
                            $name = ([string]$el.Current.Name).Trim()
                            if ($name -and (!$search -or $name.ToLowerInvariant().Contains($search))) {
                                $items.Add([PSCustomObject]@{ type='Text'; name=$name.Substring(0,[Math]::Min(360,$name.Length))
                                    nameTruncated=$name.Length -gt 360; password=$false; x=[int]$box.X; y=[int]$box.Y
                                    id=$(if ($calculator) { 'CalculatorResults' } else { '' })
                                    w=[int]$box.Width; h=[int]$box.Height })
                            }
                        }
                    } elseif ($interactive.Contains($kind) -or $native -in 'Edit','Button' -or
                        ($native -eq 'Text' -and $matchFilter.role -eq 'Text' -and !$Identity) -or
                        ($kind -eq 'Text' -and $matchFilter.role -eq 'Text') -or
                        ($kind -in 'Text','Custom','Group' -and $props.IsKeyboardFocusable)) {
                        $info = Get-ControlInfo $el $props (!$matchFilter) $Target
                        # A selector never needs ValuePattern or a prefix match.
                        if ($matchFilter) {
                            if ($info -and (!$matchFilter.role -or $info.type -eq $matchFilter.role) -and
                                (!$matchFilter.name -or (!$info.nameTruncated -and $info.name.Equals([string]$matchFilter.name))) -and
                                (!$matchFilter.id -or (!$info.idTruncated -and $info.id.Equals([string]$matchFilter.id)))) {
                                $items.Add($info)
                                $candidate = $el
                            }
                        } elseif ($info -and (!$search -or
                            ($info.name + ' ' + $info.id + ' ' + $info.type + ' ' + $info.value).ToLowerInvariant().Contains($search))) {
                            $items.Add($info)
                        }
                    }
                } catch {
                    # A transient node may disappear between the walker and the property read.
                    $truncated = $true
                }
            }
        }
        if ($depth -ge $depthLimit -and !$matchFilter -and !$staticOnly) { continue }
        try {
            $child = $walker.GetFirstChild($el, $cache)
            if ($depth -ge $depthLimit) {
                if ($child) { $truncated = $true }
                continue
            }
            $children = 0
            while ($child -and $children -lt 100 -and ($queue.Count + $visited) -lt 1400) {
                $queue.Enqueue(@{ element = $child; depth = $depth + 1 })
                $children++
                $child = $walker.GetNextSibling($child, $cache)
            }
            if ($child) { $truncated = $true }
        } catch {
            if (!$depth) { throw '目标窗口未提供可访问的控件树，请尝试截屏定位。' }
            $truncated = $true
        }
    }
    if ($Identity -and $matchFilter) {
        # Re-check uniqueness and identity together immediately before the hit test.
        if ($items.Count -gt 1) { throw '有多个匹配控件，请补充定位条件。' }
        if ($truncated -or $queue.Count) { throw '控件树不完整，无法确认唯一目标。' }
        if ($items.Count -eq 1 -and $items[0].runtimeId -ceq $Identity) { return $candidate }
    }
    if ($Identity) { throw '原控件已变化或无法定位，请重新运行 ui_tree。' }
    return @{ ok = $true; window = $Target; elements = $items.ToArray(); visited = $visited;
              truncated = ($truncated -or $queue.Count -gt 0) }
}

# A child element (such as text inside a button) may own the point.
# Require both the native root window and the UIA ancestry to agree.
function Test-ControlPoint($Target, $Identity, [int]$AtX, [int]$AtY) {
    if (![SoloWin32]::HitTest([IntPtr]$Target.hwnd, $Target.pid, $AtX, $AtY)) { return $false }
    try {
        $point = [System.Windows.Point]::new($AtX, $AtY)
        $hit = [System.Windows.Automation.AutomationElement]::FromPoint($point)
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        for ($i = 0; $hit -and $i -lt 20; $i++) {
            if ($hit.Current.IsPassword -or !$hit.Current.IsEnabled) { return $false }
            if ((Get-WinFormsKind $hit.Current) -eq 'Edit') {
                $info = Get-ControlInfo $hit $hit.Current $false $Target
                if (!$info -or $info.password -or !$info.enabled) { return $false }
            }
            if ((Get-ControlIdentity $hit) -ceq $Identity) { return $true }
            if ($hit.Current.NativeWindowHandle -eq $Target.hwnd) { break }
            $hit = $walker.GetParent($hit)
        }
    } catch {}
    return $false
}

# Screen OCR supplies a physical point, never an instruction to click. Validate
# native ownership and the raw UIA ancestry without requesting text or focus.
function Confirm-ScreenPoint($Target, [bool]$Edit) {
    $ptr = [IntPtr]$Target.hwnd
    if (![SoloWin32]::ScreenHit($ptr, $Target.pid, $X, $Y, $Edit)) {
        throw '文字位置被遮挡、控件受保护或窗口已变化。'
    }
    $point = [System.Windows.Point]::new($X,$Y)
    $hit = [System.Windows.Automation.AutomationElement]::FromPoint($point)
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $field = $null
    for ($i = 0; $hit -and $i -lt 40; $i++) {
        $p = $hit.Current
        if ($p.IsPassword -or !$p.IsEnabled -or $p.IsOffscreen) {
            throw '文字位置是密码框、不可用或已隐藏的控件，已停止操作。'
        }
        $kind = $p.ControlType.ProgrammaticName.Replace('ControlType.', '')
        if ($kind -eq 'Edit' -or (Get-WinFormsKind $p) -eq 'Edit') {
            if (!$Edit -or $field) { throw '识别位置属于输入框，请先确认目标。' }
            $field = Get-ControlInfo $hit $p $false $Target
            if (!$field -or $field.type -ne 'Edit' -or $field.password -or !$field.enabled -or
                $field.runtimeId -cnotmatch '^rid:-?\d+(,-?\d+)*$' -or $field.runtimeId.Length -gt 512 -or
                !$p.BoundingRectangle.Contains($point) -or (Test-ReadOnlyEdit $hit)) {
                throw '未能确认可写的非密码输入框，已停止输入。'
            }
        } elseif ($kind -in 'ComboBox','Spinner') {
            throw '文字位置属于复合输入控件，请用控件编号操作。'
        }
        if ($p.NativeWindowHandle -eq $Target.hwnd) {
            if ($p.ProcessId -ne $Target.pid) { break }
            if ($Edit -and !$field) { throw '文字位置没有可核实的输入框。' }
            return $field
        }
        $hit = $walker.GetParent($hit)
    }
    throw '无法核实文字位置属于目标窗口，已停止操作。'
}

function Get-ScreenTarget($Parameters) {
    $hasPoint = $Parameters.ContainsKey('X')
    $edit = $SubAction -eq 'edit'
    if (!$Hwnd -or !$TargetPid -or $Focus -or $hasPoint -ne $Parameters.ContainsKey('Y') -or
        ($SubAction -and !$edit) -or ($edit -and !$hasPoint)) {
        throw '请指定目标窗口句柄和进程号，检查位置时须同时提供 x 和 y。'
    }
    $ptr = [IntPtr]$Hwnd
    $rects = [SoloWin32]::ScreenArea($ptr,$TargetPid,$Title)
    if (!$rects) { throw '请确保目标窗口仍在前台，未最小化且客户区没有被遮挡。' }
    $target = @{ hwnd=$Hwnd; pid=$TargetPid; fg=$true; minimized=$false
                 x=$rects[0]; y=$rects[1]; w=$rects[2]; h=$rects[3] }
    $client = @{ x=$rects[4]; y=$rects[5]; w=$rects[6]; h=$rects[7] }
    $result = @{ ok=$true; window=$target; client=$client }
    if ($hasPoint) {
        if ($X -lt $client.x -or $Y -lt $client.y -or $X -ge $client.x + $client.w -or $Y -ge $client.y + $client.h) {
            throw '指定位置超出窗口客户区。'
        }
        $element = Confirm-ScreenPoint $target $edit
        # UIA providers can be slow. Recheck native geometry and hit after the read.
        if (($rects -join ',') -ne ([SoloWin32]::ScreenArea($ptr,$TargetPid,$Title) -join ',') -or
            ![SoloWin32]::ScreenHit($ptr,$TargetPid,$X,$Y,$edit)) {
            throw '确认期间窗口或控件已变化，请重新定位。'
        }
        $result.point = @{ x=$X; y=$Y }
        if ($edit) { $result.element = $element }
    }
    return $result
}

function Resolve-Control($Target, [string]$Identity, [bool]$MayFocus) {
    if ($Identity -cnotmatch '^rid:-?\d+(,-?\d+)*$' -or $Identity.Length -gt 512) {
        throw '控件身份无效，请重新运行 ui_tree 获取编号。'
    }
    if ($SubAction -eq 'edit') { $MayFocus = $false }
    if (!$Target.fg -and !$MayFocus) { throw '目标窗口已失去焦点，请先切回目标窗口。' }
    $element = Read-WindowTree $Target $Identity
    if ($element.Current.IsPassword) { throw '密码控件不允许自动点击或输入，请手动操作。' }
    if (!$element.Current.IsEnabled) { throw '控件当前不可用，请等待或重新选择。' }
    if ((Get-WinFormsKind $element.Current) -eq 'Text') { throw '静态文字只用于等待。' }
    if ((Get-WinFormsKind $element.Current) -eq 'Edit') {
        $before = Get-ControlInfo $element $element.Current $false $Target
        if (!$before -or $before.password -or !$before.enabled) {
            throw '编辑框可能受密码保护、不可用或无法核实，请手动操作。'
        }
    }
    if (!$Target.fg -or $Target.minimized) {
        if (!$MayFocus) { throw '目标窗口不在前台。' }
        $Target = Confirm-WindowFocus $Target
    }
    $info = Get-ControlInfo $element $element.Current $false $Target
    if (!$info -or !$info.enabled -or $info.password -or $info.runtimeId -cne $Identity) {
        throw '控件已隐藏、禁用或发生变化，请重新运行 ui_tree。'
    }
    if ($SubAction -eq 'edit' -and ($info.type -ne 'Edit' -or (Test-ReadOnlyEdit $element))) {
        throw '当前控件不是可写输入框。'
    }
    $atX = [int][Math]::Round($info.x + $info.w / 2)
    $atY = [int][Math]::Round($info.y + $info.h / 2)
    if (!(Test-ControlPoint $Target $Identity $atX $atY)) {
        # The provider may know a safe point for irregularly shaped controls.
        $point = [System.Windows.Point]::new(0, 0)
        if (!$element.TryGetClickablePoint([ref]$point)) { throw '目标控件被遮挡或没有可点击位置。' }
        $atX = [int]$point.X
        $atY = [int]$point.Y
        if ($atX -lt $info.x -or $atX -ge $info.x + $info.w -or $atY -lt $info.y -or $atY -ge $info.y + $info.h -or
            !(Test-ControlPoint $Target $Identity $atX $atY)) {
            throw '目标控件被遮挡或当前焦点已变化，请重新核对。'
        }
    }
    if ($SubAction -eq 'edit' -and ![SoloWin32]::ScreenHit([IntPtr]$Target.hwnd,$Target.pid,$atX,$atY,$true)) {
        throw '待输入控件被遮挡或已改变，已停止输入。'
    }
    if (![SoloWin32]::OnTop([IntPtr]$Target.hwnd, $Target.pid)) { throw '目标窗口已失去焦点。' }
    $info | Add-Member -NotePropertyMembers @{ clickX = $atX; clickY = $atY }
    return @{ ok = $true; window = $Target; element = $info }
}

function Invoke-WindowChange($Target, $Parameters) {
    $ptr = [IntPtr]$Target.hwnd
    if (![SoloWin32]::Matches($ptr, $Target.pid)) { throw '目标窗口已经关闭或改变。' }
    switch ($SubAction) {
        'minimize' {
            if ($Target.process -eq 'ApplicationFrameHost' -and $Target.fg -and !$Target.minimized) {
                # Let the frame process the standard minimize command. A direct
                # ShowWindow can leave an iconic frame owning the foreground.
                if (![SoloWin32]::PostMessage($ptr, 0x0112, [IntPtr]0xF020, [IntPtr]::Zero)) {
                    throw '目标应用未接受最小化请求。'
                }
                for ($i=0; $i -lt 20; $i++) {
                    Start-Sleep -Milliseconds 50
                    $state = Get-CurrentWindow $Target
                    if ($state.minimized -and !$state.fg) { break }
                }
                if ($state.fg) { throw '窗口仍占用前台，请先核对焦点。' }
            } else { [void][SoloWin32]::ShowWindow($ptr, 6) }
        }
        'maximize' { [void][SoloWin32]::ShowWindow($ptr, 3) }
        'restore'  { [void][SoloWin32]::ShowWindow($ptr, 9) }
        'close' {
            if (![SoloWin32]::PostMessage($ptr, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) {
                throw '窗口没有接受关闭请求。'
            }
            return @{ ok = $true; subAction = $SubAction; requested = $true; window = $Target }
        }
        { $_ -in 'move','resize' } {
            $hasX = $Parameters.ContainsKey('X')
            $hasY = $Parameters.ContainsKey('Y')
            if ($hasX -ne $hasY -or ($SubAction -eq 'move' -and !$hasX)) {
                throw '移动窗口需要同时提供 x 和 y。'
            }
            if (($SubAction -eq 'resize' -and ($W -le 0 -or $H -le 0)) -or $W -lt 0 -or $H -lt 0) {
                throw '调整窗口大小需要有效的宽度和高度。'
            }
            if ($Target.minimized -or $Target.maximized) { throw '请先用 restore 还原窗口，再移动或调整它的大小。' }
            $left = if ($hasX) { $X } else { $Target.x }
            $top = if ($hasY) { $Y } else { $Target.y }
            $width = if ($W -gt 0) { $W } else { $Target.w }
            $height = if ($H -gt 0) { $H } else { $Target.h }
            if (![SoloWin32]::MoveWindow($ptr, $left, $top, $width, $height, $true)) {
                throw 'Windows 未能移动窗口或调整窗口大小。'
            }
        }
        default { throw '未知窗口操作。' }
    }
    $current = Get-CurrentWindow $Target
    if (($SubAction -eq 'minimize' -and !$current.minimized) -or
        ($SubAction -eq 'maximize' -and !$current.maximized) -or
        ($SubAction -eq 'restore' -and ($current.minimized -or $current.maximized))) {
        throw '窗口没有切换到请求的状态。'
    }
    return @{ ok = $true; subAction = $SubAction; window = $current }
}

try {
    if (($PSBoundParameters.ContainsKey('Hwnd') -and $Hwnd -le 0) -or
        ($PSBoundParameters.ContainsKey('TargetPid') -and $TargetPid -le 0)) {
        throw '请使用有效的窗口句柄和进程号。'
    }
    switch ($Action) {
        'check' {
            $wins = [SoloWin32]::ListWindows()
            $fg = $wins | Where-Object { $_.fg } | Select-Object -First 1
            Write-Result @{ ok = $true; windowCount = $wins.Count; foreground = if ($fg) { $fg.title } else { '' } }
        }
        'list_windows' {
            $wins = [SoloWin32]::ListWindows()
            if ($AllWindows) {
                Write-Result @{ ok = $true; windows = @($wins | Select-Object hwnd,pid,title,process,fg,minimized) }
            } else {
                Write-Result @{ ok = $true; windows = @($wins | Select-Object -First 50) }
            }
        }
        'focus_window' {
            if (!$Hwnd -and !$TargetPid -and !$Title) { throw '请指定要聚焦的窗口。' }
            $targetWindow = Confirm-WindowFocus (Get-TargetWindow)
            Write-Result @{ ok = $true; activated = $true; window = $targetWindow }
        }
        'window_action' {
            Write-Result (Invoke-WindowChange (Get-TargetWindow) $PSBoundParameters)
        }
        'ui_tree' {
            $targetWindow = Get-TargetWindow
            $tree = Read-WindowTree $targetWindow
            if ($SubAction -eq 'visible_text') {
                $again = Get-CurrentWindow $targetWindow
                if (!$again.fg -or $again.minimized -or $again.title -cne $targetWindow.title -or
                    $again.x -ne $targetWindow.x -or $again.y -ne $targetWindow.y -or
                    $again.w -ne $targetWindow.w -or $again.h -ne $targetWindow.h) {
                    throw '文字读取期间窗口发生变化，请重新确认。'
                }
            }
            if (![SoloWin32]::Matches([IntPtr]$targetWindow.hwnd, $targetWindow.pid)) {
                throw '读取期间目标窗口已关闭或改变。'
            }
            if ($tree.ok -and $observation -and ($observation.edit -or $observation.labels) -and
                [SoloWin32]::OnTop([IntPtr]$targetWindow.hwnd,$targetWindow.pid)) {
                [void]$observation.mac.TransformFinalBlock([byte[]]@(),0,0)
                $tree['observedText'] = [Convert]::ToBase64String($observation.mac.Hash)
            }
            # Reuse this helper for the pre-capture check. Explicit null means
            # the current frame is unsafe; the caller must skip the capture.
            if ($tree.ok -and $SubAction -in 'observe','observe_edit') {
                $tree['observedClient'] = $null
                if ($targetWindow.fg -and !$targetWindow.minimized -and $targetWindow.title.Length -le 510) {
                    $bounds = [SoloWin32]::ScreenArea([IntPtr]$targetWindow.hwnd,$targetWindow.pid,$targetWindow.title)
                    if ($bounds -and $bounds[0] -eq $targetWindow.x -and $bounds[1] -eq $targetWindow.y -and
                        $bounds[2] -eq $targetWindow.w -and $bounds[3] -eq $targetWindow.h) {
                        $tree['observedClient'] = @{ x=$bounds[4]; y=$bounds[5]; w=$bounds[6]; h=$bounds[7] }
                    }
                }
            }
            Write-Result $tree
        }
        'screen_target' {
            Write-Result (Get-ScreenTarget $PSBoundParameters)
        }
        'resolve_element' {
            if (!$Hwnd -or !$TargetPid -or !$RuntimeId) { throw '请先运行 ui_tree 获取窗口和控件身份。' }
            Write-Result (Resolve-Control (Get-TargetWindow) $RuntimeId $Focus.IsPresent)
        }
        default { throw '未知的 Windows 桌面操作。' }
    }
} catch {
    # Keep provider exceptions, untrusted window text and command arguments out of errors.
    $message = if ($_.Exception.GetType() -eq [System.Management.Automation.RuntimeException] -and
                   $_.FullyQualifiedErrorId -ceq $_.Exception.Message) { $_.Exception.Message }
               else { 'Windows 无法核对窗口或控件状态，请刷新后重试。' }
    Write-Result @{ ok = $false; activated = $false; error = $message }
} finally {
    if ($observation) { $observation.mac.Dispose() }
}
