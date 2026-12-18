# Single, bounded Windows input request. No input data goes into the C# source or argv.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$failure = '电脑操作参数无效。'

function Assert-Integer($value) {
    if ($value -isnot [int] -and $value -isnot [long]) { throw 'integer' }
    if ($value -lt [int]::MinValue -or $value -gt [int]::MaxValue) { throw 'range' }
}
try {
    $raw = [Console]::In.ReadToEnd()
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
            (!$click -and $action -cnotin 'type','key','scroll') -or ($action -ne 'type' -and !$position)) { throw 'target' }
    }
    if ($drag) {
        Assert-Integer $q.to_x
        Assert-Integer $q.to_y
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
    public static void Guard(long hwnd, uint pid, bool atPoint, int x, int y) {
        IntPtr root = new IntPtr(hwnd);
        uint process;
        if (GetForegroundWindow()!=root || !IsWindowEnabled(root) ||
                GetWindowThreadProcessId(root,out process)==0 || process!=pid) throw new InvalidOperationException();
        if (atPoint) {
            Validate(x,y);
            IntPtr hit=WindowFromPhysicalPoint(new Point(x,y));
            if (hit==IntPtr.Zero || GetAncestor(hit,2)!=root || !IsWindowEnabled(hit) ||
                GetWindowThreadProcessId(hit,out process)==0 || process!=pid) throw new InvalidOperationException();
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
            int n = Math.Min(text.Length-pos,256);
            if (n>1 && Char.IsHighSurrogate(text[pos+n-1])) n--;
            Input[] stream = new Input[n*2];
            for (int j=0;j<n;j++) {
                ushort c = text[pos++];
                stream[j*2] = KeyEvent(0,4,c);
                stream[j*2+1] = KeyEvent(0,6,c);
            }
            uint sent=0;
            try { sent=SendInput((uint)stream.Length,stream,size); }
            finally { if (sent%2==1) Require(Send(stream[sent])); }
            Require(sent == stream.Length);
        }
    }
    public static void Act(string action, ushort[] keys, int x, int y, int tx, int ty, string direction, int amount) {
        int down=0;
        try {
            for (;down<keys.Length;down++) Require(Send(KeyEvent(keys[down],0,0)));
            if (action == "key") return;
            if (action == "scroll") {
                bool horizontal = direction=="right" || direction=="left";
                int sign = direction=="right" || direction=="up" ? 1 : -1;
                Require(Send(MouseEvent(horizontal ? 4096u : 2048u,120*sign*amount)));
                return;
            }
            uint button = action=="right_click" ? 8u : action=="middle_click" ? 32u : 2u;
            int count = action=="double_click" ? 2 : action=="triple_click" ? 3 : 1;
            for (int k=0;k<count;k++) {
                if (k>0) Thread.Sleep(50);
                Require(Send(MouseEvent(button,0)));
                try {
                    if (action=="left_click_drag") {
                        for (int step=1;step<=20;step++) {
                            Thread.Sleep(10);
                            int px = x+(int)Math.Round((tx-(double)x)*step/20);
                            int py = y+(int)Math.Round((ty-(double)y)*step/20);
                            if (step==20 || MonitorFromPoint(new Point(px,py),0)!=IntPtr.Zero)
                                Move(px,py);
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
    if ($guard) {
        $failure = '目标窗口或焦点已改变，操作已停止，请核对当前界面。'
        [JanusInput]::Guard($q.hwnd,$q.pid,($action -ne 'type'),$q.x,$q.y)
    }
    if ($action -eq 'cursor_position') {
        $p = [JanusInput]::Cursor()
        $result.x = $p.x
        $result.y = $p.y
    } elseif ($action -eq 'type') {
        if ($guard -and $q.clear -eq $true) {
            [JanusInput]::Act('key',@(162,65),0,0,0,0,'',0)
            [JanusInput]::Guard($q.hwnd,$q.pid,$false,0,0)
            [JanusInput]::Act('key',@(8),0,0,0,0,'',0)
        }
        if ($guard) { [JanusInput]::Guard($q.hwnd,$q.pid,$false,0,0) }
        [JanusInput]::TypeText($q.text)
        if ($guard -and $q.submit -eq $true) {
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
            [JanusInput]::Act($action,$keys,$q.x,$q.y,$q.to_x,$q.to_y,$q.direction,$q.amount)
        }
    }
} catch {
    $result = @{ok=$false; error=$failure}
}
[Console]::WriteLine(($result | ConvertTo-Json -Compress))
