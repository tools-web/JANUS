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
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Write-Result($result) {
    $result | ConvertTo-Json -Depth 6 -Compress
}

try {
    # Window enumeration and focus should still work if the UIA assemblies are missing.
    if ($Action -in 'check','ui_tree','resolve_element') {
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

    public static bool HitTest(IntPtr h, int expectedPid, int x, int y) {
        var hit = WindowFromPoint(new POINT { X = x, Y = y });
        return hit != IntPtr.Zero && GetAncestor(hit, 2) == h && IsWindowEnabled(h) && OnTop(h, expectedPid);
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

Add-Type -TypeDefinition $win32 -Language CSharp
} catch {
    Write-Result @{ ok = $false; error = "无法加载 Windows 窗口或 UI Automation 组件。" }
    exit 0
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
    if ($Properties.ClassName -match '^WindowsForms10\.(BUTTON|EDIT)\.app\.\d+\.[0-9a-f]+(?:_r\d+)?(?:_ad\d+)?\z') {
        if ($Matches[1] -eq 'EDIT') { return 'Edit' }
        return 'Button'
    }
    return ''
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
    $allowText = !$password -and $nativeKind -ne 'Edit'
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
    $matchFilter = $null
    if ($Selector) {
        $matchFilter = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Selector)) | ConvertFrom-Json
        if (!$matchFilter.name -and !$matchFilter.id) { throw '缺少控件名称或 AutomationId。' }
    }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Target.hwnd)
    if (!$root) { throw '无法读取该窗口的 UI Automation 树。' }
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
    $depthLimit = if ($Identity) { 12 } else { [Math]::Max(1, [Math]::Min(12, $MaxDepth)) }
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
                    if ($interactive.Contains($kind) -or ($kind -eq 'Pane' -and (Get-WinFormsKind $props)) -or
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
        if ($depth -ge $depthLimit -and !$matchFilter) { continue }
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

function Resolve-Control($Target, [string]$Identity, [bool]$MayFocus) {
    if ($Identity -cnotmatch '^rid:-?\d+(,-?\d+)*$' -or $Identity.Length -gt 512) {
        throw '控件身份无效，请重新运行 ui_tree 获取编号。'
    }
    if (!$Target.fg -and !$MayFocus) { throw '目标窗口已失去焦点，请先切回目标窗口。' }
    $element = Read-WindowTree $Target $Identity
    if ($element.Current.IsPassword) { throw '密码控件不允许自动点击或输入，请手动操作。' }
    if (!$element.Current.IsEnabled) { throw '控件当前不可用，请等待或重新选择。' }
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
    if (![SoloWin32]::OnTop([IntPtr]$Target.hwnd, $Target.pid)) { throw '目标窗口已失去焦点。' }
    $info | Add-Member -NotePropertyMembers @{ clickX = $atX; clickY = $atY }
    return @{ ok = $true; window = $Target; element = $info }
}

function Invoke-WindowChange($Target, $Parameters) {
    $ptr = [IntPtr]$Target.hwnd
    if (![SoloWin32]::Matches($ptr, $Target.pid)) { throw '目标窗口已经关闭或改变。' }
    switch ($SubAction) {
        'minimize' { [void][SoloWin32]::ShowWindow($ptr, 6) }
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
                Write-Result @{ ok = $true; windows = @($wins | Select-Object hwnd,pid,title) }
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
            if (![SoloWin32]::Matches([IntPtr]$targetWindow.hwnd, $targetWindow.pid)) {
                throw '读取期间目标窗口已关闭或改变。'
            }
            Write-Result $tree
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
}
