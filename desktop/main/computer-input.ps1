# Single, bounded Windows input request. No input data goes into the C# source or argv.
param([switch]$Cooperative)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (!$Cooperative) { [Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true) }
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$failure = '电脑操作参数无效。'

function Assert-Integer($value) {
    if ($value -isnot [int] -and $value -isnot [long]) { throw 'integer' }
    if ($value -lt [int]::MinValue -or $value -gt [int]::MaxValue) { throw 'range' }
}
try {
    $raw = if ($Cooperative) {
        [Console]::InputEncoding.GetString([Convert]::FromBase64String([Console]::In.ReadLine()))
    } else { [Console]::In.ReadToEnd() }
    if ($raw.Length -gt 262144 -or !$raw.TrimStart().StartsWith('{')) { throw 'size' }
    $q = ConvertFrom-Json -InputObject $raw
    $action = $q.action
    if ($action -isnot [string] -or $action -cnotmatch '\A[a-z_]+\z') { throw 'action' }
    $click = $action -cin 'left_click','right_click','middle_click','double_click','triple_click'
    $drag = $action -ceq 'left_click_drag'
    if (!($click -or $drag -or
        $action -cin 'check','cursor_position','mouse_move','scroll','type','key')) { throw 'action' }

    $position = $null -ne $q.x -or $null -ne $q.y
    if ($position -or $action -eq 'mouse_move' -or $drag) {
        Assert-Integer $q.x
        Assert-Integer $q.y
    }
    $guard = $null -ne $q.hwnd -or $null -ne $q.pid
    if ($guard) {
        Assert-Integer $q.hwnd
        Assert-Integer $q.pid
        if ($q.hwnd -le 0 -or $q.pid -le 0 -or
            (!$click -and !$drag -and $action -cnotin 'type','key','scroll','mouse_move') -or ($action -ne 'type' -and !$position)) { throw 'target' }
    }
    if ($drag) {
        Assert-Integer $q.to_x
        Assert-Integer $q.to_y
        $steps = 20
        if ($null -ne $q.drag_steps) {
            Assert-Integer $q.drag_steps
            if ($q.drag_steps -lt 4 -or $q.drag_steps -gt 40) { throw 'steps' }
            $steps = $q.drag_steps
        }
    }
    $keys = @()
    if ($null -ne $q.keys) {
        if ($q.keys -isnot [array] -or $q.keys.Length -gt 12) { throw 'keys' }
        foreach ($key in $q.keys) {
            Assert-Integer $key
            if ($key -lt 1 -or $key -gt 254 -or $keys -contains $key) { throw 'key' }
            if ($action -ne 'key' -and $key -notin 16,17,18,91,92,160,161,162,163,164,165) { throw 'modifier' }
            $keys += $key
        }
    }
    if ($action -eq 'key' -and !$keys.Length) { throw 'missing keys' }
    if ($action -eq 'type' -and ($q.text -isnot [string] -or $q.text.Length -gt 65536)) { throw 'text' }
    if ($action -eq 'scroll') {
        Assert-Integer $q.amount
        if ($q.direction -isnot [string] -or $q.direction -cnotin 'left','right','up','down' -or
            $q.amount -lt 1 -or $q.amount -gt 20) { throw 'scroll' }
    }

    $failure = 'Windows 内置键鼠接口无法加载。请检查 Windows PowerShell 是否可用。'
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text;

public static class JanusInput {
    [StructLayout(LayoutKind.Sequential)]
    public struct Point { public int x,y; public Point(int x,int y) { this.x=x; this.y=y; } }
    [StructLayout(LayoutKind.Sequential)]
    struct Mouse { public int x,y,data; public uint flags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct Key { public ushort code,scan; public uint flags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)]
    struct Data {
        [FieldOffset(0)] public Mouse mouse;
        [FieldOffset(0)] public Key key;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint type; public Data data; }
    static readonly int size = Marshal.SizeOf(typeof(Input));

    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] static extern bool SetPhysicalCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out Point p);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point p, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int mode);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint process);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
    [StructLayout(LayoutKind.Sequential)]
    struct Gui {
        public uint size, flags;
        public IntPtr active, focus, capture, menu, moving, caret;
        public int left, top, right, bottom;
    }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint id, ref Gui info);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll")] static extern bool PeekNamedPipe(IntPtr pipe, IntPtr buf, uint size, IntPtr read, out uint available, IntPtr rest);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)] static extern int GetClassNameW(IntPtr h, StringBuilder value, int count);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)] static extern bool QueryFullProcessImageNameW(IntPtr h, uint flags, StringBuilder path, ref uint count);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)] static extern int GetPackageFamilyName(IntPtr h, ref uint count, StringBuilder value);

    // A packaged CoreWindow can be owned by a different process than its
    // system frame. Pin the exact child for this action, never a process name.
    static IntPtr hosted;
    static uint hostedPid;
    static bool nativeTarget;
    static bool HasClass(IntPtr h, string expected) {
        var value = new StringBuilder(256);
        return GetClassNameW(h,value,value.Capacity) == expected.Length && value.ToString() == expected;
    }
    static bool IsSystemFrame(uint pid) {
        IntPtr h = OpenProcess(0x1000,false,pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (h == IntPtr.Zero) return false;
        try {
            var value = new StringBuilder(1024);
            uint n = (uint)value.Capacity;
            string expected = System.IO.Path.Combine(Environment.SystemDirectory,"ApplicationFrameHost.exe");
            return QueryFullProcessImageNameW(h,0,value,ref n) && n == expected.Length &&
                String.Equals(value.ToString(),expected,StringComparison.OrdinalIgnoreCase);
        } finally { CloseHandle(h); }
    }
    static bool IsPackaged(uint pid) {
        IntPtr h = OpenProcess(0x1000,false,pid);
        if (h == IntPtr.Zero) return false;
        try {
            var value = new StringBuilder(128);
            uint n = (uint)value.Capacity;
            return GetPackageFamilyName(h,ref n,value)==0 && n>1 && n==value.Length+1;
        } finally { CloseHandle(h); }
    }
    static void CheckTarget(IntPtr root, uint pid, IntPtr hit) {
        uint child = 0;
        Require(hit!=IntPtr.Zero && GetAncestor(hit,2)==root && IsWindowEnabled(hit) &&
            GetWindowThreadProcessId(hit,out child)!=0);
        if (child == pid) {
            Require(hosted==IntPtr.Zero);
            nativeTarget = true;
            return;
        }
        Require(!nativeTarget && child!=0 && (hosted==IntPtr.Zero || (hosted==hit && hostedPid==child)) &&
            IsWindowVisible(root) && IsWindowVisible(hit) && GetAncestor(hit,1)==root &&
            HasClass(root,"ApplicationFrameWindow") && HasClass(hit,"Windows.UI.Core.CoreWindow") &&
            IsSystemFrame(pid) && IsPackaged(child));
        uint current;
        Require(GetForegroundWindow()==root && GetWindowThreadProcessId(root,out current)!=0 && current==pid &&
            GetAncestor(hit,2)==root && GetWindowThreadProcessId(hit,out current)!=0 && current==child);
        hosted = hit;
        hostedPid = child;
    }
    static IntPtr pipe, focus;
    static long owner;
    static uint processId;
    static bool pinFocus;
    public static void Begin(bool cooperative, long hwnd, uint pid, bool text, bool key) {
        pipe = cooperative ? GetStdHandle(-10) : IntPtr.Zero;
        if (cooperative && pipe == IntPtr.Zero) throw new InvalidOperationException();
        owner = hwnd;
        processId = pid;
        focus = hosted = IntPtr.Zero;
        hostedPid = 0;
        nativeTarget = false;
        pinFocus = text || (key && hwnd!=0 && HasClass(new IntPtr(hwnd),"ApplicationFrameWindow"));
        Check();
    }
    static void Check() {
        uint available;
        if (pipe != IntPtr.Zero && (!PeekNamedPipe(pipe,IntPtr.Zero,0,IntPtr.Zero,out available,IntPtr.Zero) ||
                available != 0)) throw new OperationCanceledException();
        if (owner != 0) Guard(owner,processId,false,0,0);
    }
    static void CheckPoint(int x, int y) {
        Check();
        if (owner != 0) Guard(owner,processId,true,x,y);
    }
    static void CheckPointer(int x, int y) {
        CheckPoint(x,y);
        if (owner == 0) return;
        Point p = Cursor();
        Require(p.x == x && p.y == y);
    }
    public static void Guard(long hwnd, uint pid, bool atPoint, int x, int y) {
        IntPtr root = new IntPtr(hwnd);
        uint process;
        if (GetForegroundWindow()!=root || !IsWindowEnabled(root) ||
                GetWindowThreadProcessId(root,out process)==0 || process!=pid) throw new InvalidOperationException();
        // A user can change edit controls without switching the top-level window.
        if (pinFocus) {
            var gui = new Gui { size = (uint)Marshal.SizeOf(typeof(Gui)) };
            if (!GetGUIThreadInfo(0, ref gui) || gui.active != root || gui.focus == IntPtr.Zero ||
                gui.menu != IntPtr.Zero ||
                (focus != IntPtr.Zero && gui.focus != focus)) throw new InvalidOperationException();
            CheckTarget(root,pid,gui.focus);
            focus = gui.focus;
        } else if (!atPoint && hosted != IntPtr.Zero) CheckTarget(root,pid,hosted);
        if (atPoint) {
            Validate(x,y);
            IntPtr hit=WindowFromPhysicalPoint(new Point(x,y));
            CheckTarget(root,pid,hit);
        }
    }
    public static void Initialize() {
        if (size != (IntPtr.Size == 8 ? 40 : 28)) throw new InvalidOperationException();
        try {
            if (SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return;
            if (SetThreadDpiAwarenessContext(new IntPtr(-3)) != IntPtr.Zero) return;
        } catch (EntryPointNotFoundException) {}
        if (SetProcessDpiAwareness(2) != 0) throw new InvalidOperationException();
    }
    public static Point Cursor() {
        Point p;
        if (!GetPhysicalCursorPos(out p)) throw new InvalidOperationException();
        return p;
    }
    public static void Validate(int x, int y) {
        if (MonitorFromPoint(new Point(x,y),0) == IntPtr.Zero) throw new ArgumentOutOfRangeException();
    }
    public static void Move(int x, int y) {
        Validate(x,y);
        CheckPoint(x,y);
        if (!SetPhysicalCursorPos(x,y)) throw new InvalidOperationException();
        Point p = Cursor();
        if (p.x != x || p.y != y) throw new InvalidOperationException();
    }
    static Input MouseEvent(uint flags, int data) {
        var i = new Input();
        i.data.mouse.flags = flags;
        i.data.mouse.data = data;
        return i;
    }
    static Input KeyEvent(ushort code, uint flags, ushort scan) {
        var i = new Input();
        i.type = 1;
        i.data.key.code = code;
        i.data.key.scan = scan;
        if ((code>=33 && code<=40) || code==44 || code==45 || code==46 ||
            (code>=91 && code<=93) || code==111 || code==144 || code==163 || code==165) flags |= 1;
        i.data.key.flags = flags;
        return i;
    }
    static bool Send(Input input) { return SendInput(1,new Input[]{input},size) == 1; }
    static void Require(bool sent) { if (!sent) throw new InvalidOperationException(); }
    public static void TypeText(string text) {
        text = text.Replace("\r\n","\r").Replace("\n","\r");
        for (int pos=0; pos<text.Length;) {
            int n = Math.Min(text.Length-pos,64);
            if (n>1 && Char.IsHighSurrogate(text[pos+n-1])) n--;
            Input[] stream = new Input[n*2];
            for (int j=0;j<n;j++) {
                ushort c = text[pos++];
                stream[j*2] = KeyEvent(0,4,c);
                stream[j*2+1] = KeyEvent(0,6,c);
            }
            Check();
            uint sent=0;
            try { sent=SendInput((uint)stream.Length,stream,size); }
            finally { if (sent%2==1) Require(Send(stream[sent])); }
            Require(sent == stream.Length);
        }
    }
    public static void Act(string action, ushort[] keys, int x, int y, int tx, int ty, string direction, int amount) {
        int down=0;
        try {
            for (;down<keys.Length;down++) {
                Check();
                Require(Send(KeyEvent(keys[down],0,0)));
            }
            if (action == "key") return;
            if (action == "scroll") {
                bool horizontal = direction=="right" || direction=="left";
                int sign = direction=="right" || direction=="up" ? 1 : -1;
                CheckPointer(x,y);
                Require(Send(MouseEvent(horizontal ? 4096u : 2048u,120*sign*amount)));
                return;
            }
            uint button = action=="right_click" ? 8u : action=="middle_click" ? 32u : 2u;
            int count = action=="double_click" ? 2 : action=="triple_click" ? 3 : 1;
            for (int k=0;k<count;k++) {
                if (k>0) Thread.Sleep(50);
                CheckPointer(x,y);
                Require(Send(MouseEvent(button,0)));
                try {
                    if (action=="left_click_drag") {
                        int lastX = x, lastY = y;
                        int steps=Math.Max(4,Math.Min(amount,40));
                        for (int step=1;step<=steps;step++) {
                            Thread.Sleep(10);
                            if (owner != 0) CheckPointer(lastX,lastY);
                            int px = x+(int)Math.Round((tx-(double)x)*step/steps);
                            int py = y+(int)Math.Round((ty-(double)y)*step/steps);
                            if (owner != 0 || step==steps || MonitorFromPoint(new Point(px,py),0)!=IntPtr.Zero) {
                                Move(px,py);
                                lastX = px;
                                lastY = py;
                            } else Check();
                        }
                    }
                } finally { Require(Send(MouseEvent(button<<1,0))); }
            }
        } finally {
            bool ok=true;
            while (down>0) ok &= Send(KeyEvent(keys[--down],2,0));
            Require(ok);
        }
    }
}
'@
    [JanusInput]::Initialize()
    $result = @{ok=$true}
    $failure = '无法操作当前桌面。请解锁 Windows 并检查目标窗口。'
    if ($guard) { $failure = '目标窗口或输入焦点已改变，操作已停止，请核对当前界面。' }
    [JanusInput]::Begin([bool]$Cooperative,$q.hwnd,$q.pid,($action -eq 'type'),($action -eq 'key'))
    if ($guard -and $action -ne 'type') {
        [JanusInput]::Guard($q.hwnd,$q.pid,$true,$q.x,$q.y)
        if ($drag) { [JanusInput]::Guard($q.hwnd,$q.pid,$true,$q.to_x,$q.to_y) }
    }
    if ($action -eq 'cursor_position') {
        $p = [JanusInput]::Cursor()
        $result.x = $p.x
        $result.y = $p.y
    } elseif ($action -eq 'type') {
        if ($guard -and $q.clear -eq $true) {
            [JanusInput]::Act('key',@(162,65),0,0,0,0,'',0)
            # Let the target process Ctrl+A. New text replaces the selection
            # directly, avoiding a destructive Backspace if the action stops.
            [Threading.Thread]::Sleep(35)
            if (!$q.text.Length) { [JanusInput]::Act('key',@(8),0,0,0,0,'',0) }
        }
        if ($guard) { [JanusInput]::Guard($q.hwnd,$q.pid,$false,0,0) }
        [JanusInput]::TypeText($q.text)
        if ($guard -and $q.submit -eq $true) {
            [Threading.Thread]::Sleep(35)
            [JanusInput]::Guard($q.hwnd,$q.pid,$false,0,0)
            [JanusInput]::Act('key',@(13),0,0,0,0,'',0)
        }
    } elseif ($action -ne 'check') {
        if ($position -and ($click -or $drag -or $action -in 'mouse_move','scroll')) {
            $failure = '指针无法到达目标坐标。请重新截屏并核对显示器。'
            if ($drag) { [JanusInput]::Validate($q.to_x,$q.to_y) }
            [JanusInput]::Move($q.x,$q.y)
            if ($guard) {
                $failure = '指针移动后目标窗口或焦点已改变，已停止操作。'
                [JanusInput]::Guard($q.hwnd,$q.pid,$true,$q.x,$q.y)
                $p = [JanusInput]::Cursor()
                if ($p.x -ne $q.x -or $p.y -ne $q.y) { throw 'cursor' }
            }
        }
        if ($action -ne 'mouse_move') {
            $failure = 'Windows 未完成输入。请核对目标窗口及其权限。'
            $amount = if ($drag) { $steps } else { $q.amount }
            [JanusInput]::Act($action,$keys,$q.x,$q.y,$q.to_x,$q.to_y,$q.direction,$amount)
        }
    }
} catch {
    $result = @{ok=$false; error=$failure}
}
[Console]::WriteLine(($result | ConvertTo-Json -Compress))
