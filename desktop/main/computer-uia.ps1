param(
    [Parameter(Mandatory=$true)][string]$Action,
    [string]$SubAction = "",
    [long]$Hwnd = 0,
    [int]$TargetPid = 0,
    [string]$Title = "",
    [string]$Query = "",
    [int]$MaxElements = 120,
    [int]$MaxDepth = 8,
    [int]$X = 0,
    [int]$Y = 0,
    [int]$W = 0,
    [int]$H = 0
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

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
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int awareness);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

    public static void EnableDpi() {
        try { SetProcessDpiAwareness(2); } catch { try { SetProcessDPIAware(); } catch {} }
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

    public static bool FocusWindow(IntPtr h) {
        EnableDpi();
        if (IsIconic(h)) ShowWindow(h, 9); // SW_RESTORE
        IntPtr fg = GetForegroundWindow();
        uint curTid = GetCurrentThreadId();
        uint dummy;
        uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
        uint tgtTid = GetWindowThreadProcessId(h, out dummy);
        if (fgTid != 0 && fgTid != curTid) AttachThreadInput(curTid, fgTid, true);
        if (tgtTid != 0 && tgtTid != curTid) AttachThreadInput(curTid, tgtTid, true);
        BringWindowToTop(h);
        bool ok = SetForegroundWindow(h);
        if (tgtTid != 0 && tgtTid != curTid) AttachThreadInput(curTid, tgtTid, false);
        if (fgTid != 0 && fgTid != curTid) AttachThreadInput(curTid, fgTid, false);
        return ok;
    }
}
"@

Add-Type -TypeDefinition $win32 -Language CSharp

function Find-TargetWindow {
    param([long]$h, [int]$p, [string]$t)
    $wins = [SoloWin32]::ListWindows()
    if ($h -ne 0) {
        $m = $wins | Where-Object { $_.hwnd -eq $h } | Select-Object -First 1
        if ($m) { return $m }
    }
    if ($p -gt 0) {
        $m = $wins | Where-Object { $_.pid -eq $p } | Select-Object -First 1
        if ($m) { return $m }
    }
    if ($t) {
        $tl = $t.ToLowerInvariant()
        $m = $wins | Where-Object { $_.title.ToLowerInvariant().Contains($tl) -or $_.process.ToLowerInvariant().Contains($tl) } | Select-Object -First 1
        if ($m) { return $m }
    }
    return $wins | Where-Object { $_.fg } | Select-Object -First 1
}

if ($Action -eq 'check') {
    [SoloWin32]::EnableDpi()
    $wins = [SoloWin32]::ListWindows()
    $fg = $wins | Where-Object { $_.fg } | Select-Object -First 1
    @{ ok = $true; windowCount = $wins.Count; foreground = if ($fg) { $fg.title } else { "" } } | ConvertTo-Json -Compress
    exit 0
}

if ($Action -eq 'list_windows') {
    $wins = [SoloWin32]::ListWindows()
    $res = @($wins | Select-Object -First 50)
    @{ windows = $res } | ConvertTo-Json -Depth 4 -Compress
    exit 0
}

if ($Action -eq 'focus_window') {
    $w = Find-TargetWindow -h $Hwnd -p $TargetPid -t $Title
    if (-not $w) {
        @{ ok = $false; error = "找不到匹配的窗口" } | ConvertTo-Json -Compress
        exit 0
    }
    $ok = [SoloWin32]::FocusWindow([IntPtr]$w.hwnd)
    @{ ok = $true; activated = $ok; window = $w } | ConvertTo-Json -Depth 4 -Compress
    exit 0
}

if ($Action -eq 'window_action') {
    $w = Find-TargetWindow -h $Hwnd -p $TargetPid -t $Title
    if (-not $w) {
        @{ ok = $false; error = "找不到匹配的窗口" } | ConvertTo-Json -Compress
        exit 0
    }
    $ptr = [IntPtr]$w.hwnd
    switch ($SubAction) {
        'minimize' { [void][SoloWin32]::ShowWindow($ptr, 6) }
        'maximize' { [void][SoloWin32]::ShowWindow($ptr, 3) }
        'restore'  { [void][SoloWin32]::ShowWindow($ptr, 9) }
        'close'    { [void][SoloWin32]::PostMessage($ptr, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
        'move'     { [void][SoloWin32]::MoveWindow($ptr, $X, $Y, $(if ($W -gt 0) { $W } else { $w.w }), $(if ($H -gt 0) { $H } else { $w.h }), $true) }
        'resize'   { [void][SoloWin32]::MoveWindow($ptr, $(if ($X -ne 0) { $X } else { $w.x }), $(if ($Y -ne 0) { $Y } else { $w.y }), $(if ($W -gt 0) { $W } else { $w.w }), $(if ($H -gt 0) { $H } else { $w.h }), $true) }
        default {
            @{ ok = $false; error = "未知窗口操作：$SubAction" } | ConvertTo-Json -Compress
            exit 0
        }
    }
    @{ ok = $true; subAction = $SubAction; window = $w } | ConvertTo-Json -Depth 4 -Compress
    exit 0
}

if ($Action -eq 'ui_tree') {
    [SoloWin32]::EnableDpi()
    $w = Find-TargetWindow -h $Hwnd -p $TargetPid -t $Title
    if (-not $w) {
        @{ ok = $false; error = "找不到可读取 UI 树的窗口" } | ConvertTo-Json -Compress
        exit 0
    }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$w.hwnd)
    if (-not $root) {
        @{ ok = $false; error = "无法读取该窗口的 UI Automation 树" } | ConvertTo-Json -Compress
        exit 0
    }

    $interactiveTypes = [System.Collections.Generic.HashSet[string]]::new([string[]]@(
        'Button','Edit','Document','ComboBox','CheckBox','RadioButton','MenuItem','TabItem',
        'ListItem','TreeItem','Hyperlink','Slider','SplitButton','DataItem','SpinButton','MenuBar'
    ))
    $ql = if ($Query) { $Query.ToLowerInvariant() } else { "" }
    $tw = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $queue = [System.Collections.Generic.Queue[object]]::new()
    $queue.Enqueue(@{ el = $root; depth = 0 })
    $items = [System.Collections.Generic.List[object]]::new()
    $visited = 0
    $maxVisited = 1400

    while ($queue.Count -gt 0 -and $items.Count -lt $MaxElements -and $visited -lt $maxVisited) {
        $node = $queue.Dequeue()
        $el = $node.el
        $depth = $node.depth
        $visited++

        try {
            $cur = $el.Current
            $off = $cur.IsOffscreen
            $rect = $cur.BoundingRectangle
            $ctype = $cur.ControlType.ProgrammaticName.Replace('ControlType.', '')
            $name = if ($cur.Name) { $cur.Name.Trim() } else { "" }
            $aid = if ($cur.AutomationId) { $cur.AutomationId.Trim() } else { "" }

            $validRect = (-not $rect.IsEmpty) -and ($rect.Width -ge 4) -and ($rect.Height -ge 4) -and ($rect.Width -lt 10000) -and ($rect.Height -lt 10000)
            $isInteresting = $interactiveTypes.Contains($ctype) -or (($ctype -eq 'Text' -or $ctype -eq 'Custom' -or $ctype -eq 'Group') -and $name.Length -gt 0 -and $name.Length -le 80 -and $cur.IsKeyboardFocusable)

            if ($depth -gt 0 -and (-not $off) -and $validRect -and $isInteresting) {
                $val = ""
                try {
                    $vp = $null
                    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
                        $v = $vp.Current.Value
                        if ($v) { $val = $v.ToString().Substring(0, [Math]::Min(80, $v.ToString().Length)) }
                    }
                } catch {}
                $matched = $true
                if ($ql) {
                    $matched = ($name.ToLowerInvariant().Contains($ql) -or $aid.ToLowerInvariant().Contains($ql) -or $ctype.ToLowerInvariant().Contains($ql) -or $val.ToLowerInvariant().Contains($ql))
                }
                if ($matched) {
                    $items.Add([PSCustomObject]@{
                        type = $ctype
                        name = if ($name.Length -gt 90) { $name.Substring(0, 90) } else { $name }
                        id = if ($aid.Length -gt 60) { $aid.Substring(0, 60) } else { $aid }
                        value = $val
                        enabled = [bool]$cur.IsEnabled
                        focused = [bool]$cur.HasKeyboardFocus
                        x = [int]$rect.X
                        y = [int]$rect.Y
                        w = [int]$rect.Width
                        h = [int]$rect.Height
                    })
                }
            }

            if ($depth -lt $MaxDepth) {
                $child = $tw.GetFirstChild($el)
                $childCount = 0
                while ($child -and $childCount -lt 80) {
                    $queue.Enqueue(@{ el = $child; depth = $depth + 1 })
                    $child = $tw.GetNextSibling($child)
                    $childCount++
                }
            }
        } catch {}
    }

    @{ ok = $true; window = $w; elements = $items; visited = $visited } | ConvertTo-Json -Depth 5 -Compress
    exit 0
}

@{ ok = $false; error = "未知动作：$Action" } | ConvertTo-Json -Compress
