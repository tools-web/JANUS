param([Parameter(Mandatory=$true)][int] $OwnerId)

$ErrorActionPreference = 'Stop'
try {
    Add-Type -ReferencedAssemblies 'System.Windows.Forms','System' -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public sealed class TakeoverGesture {
    private bool down;
    private long previous = -1001;
    private long windowStart = -250, dx, dy;

    public TakeoverGesture(bool held) { down = held; }

    public bool DoubleEscape(bool pressed, long now) {
        if (down == pressed) return false;
        down = pressed;
        if (!down) return false;
        bool twice = now - previous <= 1000;
        previous = now;
        return twice;
    }

    public bool Mouse(bool device, ushort flags, ushort buttons, int x, int y, long now) {
        // Ignore device-less packets (including some touchpads). Button down or
        // wheel activity counts immediately. An absolute position is not motion.
        if (!device) return false;
        if ((buttons & 0x0D55) != 0) return true;
        if ((flags & 1) != 0) return false;
        if (now - windowStart >= 250) {
            windowStart = now;
            dx = dy = 0;
        }
        dx += x;
        dy += y;
        return Math.Abs(dx) + Math.Abs(dy) >= 32;
    }
}

public sealed class DesktopTakeover : NativeWindow {
    [StructLayout(LayoutKind.Sequential)]
    private struct Device {
        public ushort Page, Usage;
        public uint Flags;
        public IntPtr Target;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Header {
        public uint Type, Size;
        public IntPtr Device, Param;
    }
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct Mouse {
        [FieldOffset(0)] public ushort Flags;
        [FieldOffset(4)] public ushort Buttons;
        [FieldOffset(12)] public int X;
        [FieldOffset(16)] public int Y;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Packet {
        public Header Header;
        public Mouse Mouse;
    }

    [DllImport("user32.dll")]
    private static extern bool RegisterRawInputDevices(ref Device devices, uint count, uint size);
    [DllImport("user32.dll")]
    private static extern uint GetRawInputData(IntPtr data, uint command, out Packet packet, ref uint size, uint header);
    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);

    private static readonly uint packetSize = (uint)Marshal.SizeOf(typeof(Packet));
    private static readonly uint headerSize = (uint)Marshal.SizeOf(typeof(Header));
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private readonly TakeoverGesture gesture = new TakeoverGesture(EscapeDown());
    private bool finished;
    private static bool EscapeDown() { return GetAsyncKeyState(27) < 0; }

    private void Finish(string reason) {
        if (finished) return;
        finished = true;
        if (reason != null) {
            Console.WriteLine(reason);
            Console.Out.Flush();
        }
        Application.ExitThread();
    }

    protected override void WndProc(ref Message message) {
        if (!finished && message.Msg == 0x00FF) { // WM_INPUT
            Packet packet;
            uint size = packetSize;
            if (GetRawInputData(message.LParam, 0x10000003, out packet, ref size, headerSize) == packetSize &&
                packet.Header.Type == 0 && gesture.Mouse(packet.Header.Device != IntPtr.Zero,
                    packet.Mouse.Flags, packet.Mouse.Buttons, packet.Mouse.X, packet.Mouse.Y, clock.ElapsedMilliseconds))
                Finish("pause");
        }
        base.WndProc(ref message);
    }

    public static void Watch(int ownerId) {
        using (Process owner = Process.GetProcessById(ownerId))
        using (Timer tick = new Timer { Interval = 20 }) {
            DesktopTakeover sink = new DesktopTakeover();
            sink.CreateHandle(new CreateParams { Parent = new IntPtr(-3) }); // HWND_MESSAGE
            // RIDEV_INPUTSINK for generic desktop mouse only. No keyboard
            // registration, hooks, input suppression, coordinate or key output.
            Device device = new Device { Page = 1, Usage = 2, Flags = 0x100, Target = sink.Handle };
            uint size = (uint)Marshal.SizeOf(typeof(Device));
            try {
                if (owner.HasExited || !RegisterRawInputDevices(ref device, 1, size)) return;
                long checkOwner = 0;
                tick.Tick += delegate {
                    long now = sink.clock.ElapsedMilliseconds;
                    if (now >= checkOwner) {
                        if (now >= 600000 || owner.HasExited) { sink.Finish(null); return; }
                        checkOwner = now + 500;
                    }
                    if (sink.gesture.DoubleEscape(EscapeDown(), now)) sink.Finish("stop");
                };
                tick.Start();
                Console.WriteLine("ready");
                Console.Out.Flush();
                Application.Run();
            } finally {
                tick.Stop();
                device.Flags = 1; // RIDEV_REMOVE
                device.Target = IntPtr.Zero;
                RegisterRawInputDevices(ref device, 1, size);
                sink.DestroyHandle();
            }
        }
    }
}
'@
    [DesktopTakeover]::Watch($OwnerId)
} catch {
    exit 1
}
