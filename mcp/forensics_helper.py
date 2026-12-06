# solo 内置取证 MCP 的 Python 辅助脚本：用 fox-it/dissect（Apache-2.0 / AGPL-3.0，见各包）直接读取磁盘镜像。
# 由 forensics.mjs 调用，不需要单独运行。镜像只读打开，不会被修改。
# 支持：E01/Ex01/S01/L01、raw/dd/img/001、VMDK、VHD/VHDX、QCOW2、VDI，以及 NTFS/FAT/exFAT/ext/XFS/Btrfs 等文件系统。
import argparse
import fnmatch
import hashlib
import os
import re
import sys
import shutil
import stat as statmod
from datetime import datetime, timezone

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

import logging

logging.disable(logging.WARNING)


def die(msg, code=2):
    print(msg, file=sys.stderr)
    sys.exit(code)


def open_target(image):
    try:
        from dissect.target import Target
    except ImportError:
        die("dissect is not installed in this Python. Run the forensics_setup tool first.")
    if not os.path.exists(image):
        die(f"Image not found: {image}")
    return Target.open(image)


def ts(v):
    if v is None:
        return "-"
    try:
        if isinstance(v, (int, float)):
            v = datetime.fromtimestamp(v, tz=timezone.utc)
        return v.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return str(v)


def human(n):
    try:
        n = float(n)
    except Exception:
        return str(n)
    for u in ("B", "K", "M", "G", "T"):
        if n < 1024 or u == "T":
            return f"{n:.0f}{u}" if u == "B" else f"{n:.1f}{u}"
        n /= 1024


def tpath(t, p):
    p = (p or "/").replace("\\", "/")
    # "C:/x" 和 "c:/x" 都可以；dissect 里 Windows 盘符挂载为小写 "c:"
    m = re.match(r"^([A-Za-z]):(/.*)?$", p)
    if m:
        p = m.group(1).lower() + ":" + (m.group(2) or "/")
    return t.fs.path(p)


def entry_line(p, base=None):
    try:
        st = p.lstat()
        kind = "d" if statmod.S_ISDIR(st.st_mode) else ("l" if statmod.S_ISLNK(st.st_mode) else "f")
        size = st.st_size if kind == "f" else ""
        mtime = ts(getattr(st, "st_mtime", None))
    except Exception as e:
        kind, size, mtime = "?", "", f"(stat error: {e})"
    name = str(p) if base is None else str(p)
    return f"{kind}  {str(size):>12}  {mtime}  {name}{'/' if kind == 'd' else ''}"


def cmd_info(a):
    t = open_target(a.image)
    print(f"Image: {a.image}")
    for i, d in enumerate(t.disks):
        print(f"Disk {i}: {d.__class__.__name__.replace('Container', '')}  size={human(getattr(d, 'size', 0))} ({getattr(d, 'size', '?')} bytes)")
    print("\nVolumes:")
    if not t.volumes:
        print("  (none detected)")
    for v in t.volumes:
        fs = v.fs.__type__ if getattr(v, "fs", None) else "-"
        enc = " encrypted" if getattr(v, "encrypted", False) else ""
        print(f"  #{v.number}  offset={v.offset}  size={human(v.size)}  fs={fs}{enc}  name={v.name}")
    print("\nMounts (use these as path prefixes):")
    try:
        for k, fs in t.fs.mounts.items():
            print(f"  /{k}" if not k.endswith(":") else f"  {k}/", f" ({getattr(fs, '__type__', '?')})")
    except Exception:
        pass
    print("\nOS detection:")
    for name in ("os", "os_family", "hostname", "domain", "version", "architecture", "timezone", "install_date", "activity", "ips", "language"):
        try:
            val = getattr(t, name)
            if callable(val):
                val = val()
            if val not in (None, "", []):
                print(f"  {name}: {val}")
        except Exception:
            pass
    try:
        users = list(t.users())
        if users:
            print("  users:")
            for u in users[:50]:
                print(f"    {getattr(u, 'name', '?')}  sid/uid={getattr(u, 'sid', getattr(u, 'uid', ''))}  home={getattr(u, 'home', '')}")
    except Exception:
        pass


def cmd_ls(a):
    t = open_target(a.image)
    root = tpath(t, a.path)
    if not root.exists():
        die(f"Not found in image: {a.path}")
    if not root.is_dir():
        print(entry_line(root))
        return
    count = 0

    def walk(p, depth):
        nonlocal count
        try:
            items = sorted(p.iterdir(), key=lambda x: str(x).lower())
        except Exception as e:
            print(f"!  cannot list {p}: {e}")
            return
        for c in items:
            if count >= a.limit:
                return
            print(entry_line(c))
            count += 1
            if depth > 1:
                try:
                    if c.is_dir() and not c.is_symlink():
                        walk(c, depth - 1)
                except Exception:
                    pass

    walk(root, a.depth)
    if count >= a.limit:
        print(f"... stopped at {a.limit} entries (raise limit or narrow the path)")


def cmd_stat(a):
    t = open_target(a.image)
    p = tpath(t, a.path)
    if not p.exists():
        die(f"Not found in image: {a.path}")
    st = p.lstat()
    print(f"path:  {p}")
    print(f"type:  {'dir' if p.is_dir() else 'symlink' if p.is_symlink() else 'file'}")
    print(f"size:  {st.st_size} ({human(st.st_size)})")
    for k in ("st_mode", "st_ino", "st_uid", "st_gid", "st_nlink"):
        if hasattr(st, k):
            print(f"{k[3:]:6} {getattr(st, k)}")
    for k, label in (("st_mtime", "modified"), ("st_atime", "accessed"), ("st_ctime", "changed"), ("st_birthtime", "created")):
        if getattr(st, k, None) is not None:
            print(f"{label:9} {ts(getattr(st, k))} UTC")
    if p.is_symlink():
        try:
            print(f"target: {p.readlink()}")
        except Exception:
            pass
    try:
        entry = p.get()
        streams = []
        if hasattr(entry, "dereference"):
            entry = entry.dereference()
        ne = getattr(entry, "entry", None)
        if ne is not None and hasattr(ne, "attributes"):
            for at in ne.attributes.DATA if hasattr(ne.attributes, "DATA") else []:
                if getattr(at, "name", ""):
                    streams.append(at.name)
        if streams:
            print("ADS:   " + ", ".join(streams) + "  (read with path:streamname)")
    except Exception:
        pass


def hexdump(data, base=0):
    out = []
    for i in range(0, len(data), 16):
        chunk = data[i:i + 16]
        hx = " ".join(f"{b:02x}" for b in chunk)
        asc = "".join(chr(b) if 32 <= b < 127 else "." for b in chunk)
        out.append(f"{base + i:08x}  {hx:<47}  {asc}")
    return "\n".join(out)


def cmd_cat(a):
    t = open_target(a.image)
    p = tpath(t, a.path)
    if not p.exists() or p.is_dir():
        die(f"Not a file in image: {a.path}")
    size = p.lstat().st_size
    with p.open("rb") as f:
        f.seek(a.offset)
        data = f.read(a.length)
    print(f"# {p}  size={size}  showing bytes {a.offset}-{a.offset + len(data)}")
    text = None
    if not a.hex:
        if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
            try:
                text = data.decode("utf-16")
            except Exception:
                text = None
        if text is None and b"\x00" not in data[:4096]:
            for enc in ("utf-8", "gbk"):
                try:
                    text = data.decode(enc)
                    break
                except Exception:
                    pass
    print(text if text is not None else hexdump(data, a.offset))
    if a.offset + len(data) < size:
        print(f"\n... {size - a.offset - len(data)} more bytes (use offset/length, or export the file)")


def iter_tree(root):
    stack = [root]
    while stack:
        p = stack.pop()
        try:
            items = list(p.iterdir())
        except Exception:
            continue
        for c in items:
            yield c
            try:
                if c.is_dir() and not c.is_symlink():
                    stack.append(c)
            except Exception:
                pass


def cmd_find(a):
    t = open_target(a.image)
    root = tpath(t, a.path)
    pat = re.compile(a.regex, re.I) if a.regex else None
    globs = [g.strip().lower() for g in (a.name or "").split(",") if g.strip()]
    n = 0
    for c in iter_tree(root):
        name = c.name
        if globs and not any(fnmatch.fnmatch(name.lower(), g) for g in globs):
            continue
        if pat and not pat.search(str(c)):
            continue
        try:
            isdir = c.is_dir()
        except Exception:
            isdir = False
        if a.type == "f" and isdir or a.type == "d" and not isdir:
            continue
        if a.min_size or a.max_size:
            try:
                s = c.lstat().st_size
            except Exception:
                continue
            if isdir or (a.min_size and s < a.min_size) or (a.max_size and s > a.max_size):
                continue
        print(entry_line(c))
        n += 1
        if n >= a.limit:
            print(f"... stopped at {a.limit} matches")
            break
    if n == 0:
        print("(no matches)")


def cmd_grep(a):
    t = open_target(a.image)
    root = tpath(t, a.path)
    flags = re.I if a.ignore_case else 0
    rx = re.compile(a.pattern.encode("utf-8"), flags)
    rx16 = None
    if a.utf16:
        try:
            rx16 = re.compile(re.escape(a.pattern).encode("utf-16-le"), flags)
        except Exception:
            rx16 = None
    globs = [g.strip().lower() for g in (a.name or "").split(",") if g.strip()]
    files = [root] if root.is_file() else (c for c in iter_tree(root))
    hits = 0
    scanned = 0
    for c in files:
        try:
            if not c.is_file():
                continue
            if globs and not any(fnmatch.fnmatch(c.name.lower(), g) for g in globs):
                continue
            size = c.lstat().st_size
            if size > a.max_file_mb * 1024 * 1024:
                continue
            data = c.read_bytes()
        except Exception:
            continue
        scanned += 1
        for r in [rx] + ([rx16] if rx16 else []):
            for m in r.finditer(data):
                s = max(0, m.start() - 40)
                ctx = data[s:m.end() + 40]
                if r is rx16:
                    ctx = ctx.decode("utf-16-le", "replace")
                else:
                    ctx = ctx.decode("utf-8", "replace")
                ctx = re.sub(r"[\x00-\x08\x0b-\x1f]", ".", ctx).replace("\n", "\\n")
                print(f"{c}:{m.start()}: {ctx}")
                hits += 1
                if hits >= a.limit:
                    print(f"... stopped at {a.limit} hits")
                    return
    print(f"# scanned {scanned} files, {hits} hits")


def safe_part(s):
    return re.sub(r'[<>:"|?*\x00-\x1f]', "_", s).rstrip(" .") or "_"


def cmd_export(a):
    t = open_target(a.image)
    src = tpath(t, a.path)
    if not src.exists():
        die(f"Not found in image: {a.path}")
    out = os.path.abspath(a.out)
    os.makedirs(out, exist_ok=True)
    files = 0
    total = 0
    errors = 0

    def copy_file(p, dest):
        nonlocal files, total, errors
        try:
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with p.open("rb") as fi, open(dest, "wb") as fo:
                shutil.copyfileobj(fi, fo, 1024 * 1024)
            files += 1
            total += os.path.getsize(dest)
        except Exception as e:
            errors += 1
            print(f"!  {p}: {e}")

    if src.is_file():
        dest = os.path.join(out, safe_part(src.name))
        copy_file(src, dest)
    else:
        base = str(src).rstrip("/")
        top = safe_part(src.name or "root")
        for c in iter_tree(src):
            try:
                if not c.is_file():
                    continue
            except Exception:
                continue
            rel = str(c)[len(base):].lstrip("/")
            dest = os.path.join(out, top, *[safe_part(x) for x in rel.split("/")])
            copy_file(c, dest)
            if files >= a.limit:
                print(f"... stopped at {a.limit} files")
                break
    print(f"Exported {files} files ({human(total)}) to {out}" + (f", {errors} errors" if errors else ""))


def cmd_hash(a):
    t = open_target(a.image)
    p = tpath(t, a.path)
    hs = [hashlib.md5(), hashlib.sha1(), hashlib.sha256()]
    with p.open("rb") as f:
        while True:
            b = f.read(1024 * 1024)
            if not b:
                break
            for h in hs:
                h.update(b)
    print(f"{p}\nmd5    {hs[0].hexdigest()}\nsha1   {hs[1].hexdigest()}\nsha256 {hs[2].hexdigest()}")


def cmd_check(a):
    print(f"python: {sys.executable} ({sys.version.split()[0]})")
    for mod in ("dissect.target", "dissect.evidence", "volatility3", "Crypto"):
        try:
            m = __import__(mod, fromlist=["x"])
            ver = getattr(m, "__version__", "")
            if not ver:
                try:
                    from importlib.metadata import version
                    ver = version({"Crypto": "pycryptodome"}.get(mod, mod))
                except Exception:
                    ver = "installed"
            print(f"{mod}: {ver}")
        except Exception:
            print(f"{mod}: MISSING")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("check")
    s.set_defaults(fn=cmd_check)
    s = sub.add_parser("info")
    s.add_argument("image")
    s.set_defaults(fn=cmd_info)
    s = sub.add_parser("ls")
    s.add_argument("image")
    s.add_argument("path", nargs="?", default="/")
    s.add_argument("--depth", type=int, default=1)
    s.add_argument("--limit", type=int, default=3000)
    s.set_defaults(fn=cmd_ls)
    s = sub.add_parser("stat")
    s.add_argument("image")
    s.add_argument("path")
    s.set_defaults(fn=cmd_stat)
    s = sub.add_parser("cat")
    s.add_argument("image")
    s.add_argument("path")
    s.add_argument("--offset", type=int, default=0)
    s.add_argument("--length", type=int, default=65536)
    s.add_argument("--hex", action="store_true")
    s.set_defaults(fn=cmd_cat)
    s = sub.add_parser("find")
    s.add_argument("image")
    s.add_argument("path", nargs="?", default="/")
    s.add_argument("--name", default="")
    s.add_argument("--regex", default="")
    s.add_argument("--type", choices=["f", "d", "any"], default="any")
    s.add_argument("--min-size", type=int, default=0)
    s.add_argument("--max-size", type=int, default=0)
    s.add_argument("--limit", type=int, default=500)
    s.set_defaults(fn=cmd_find)
    s = sub.add_parser("grep")
    s.add_argument("image")
    s.add_argument("path")
    s.add_argument("pattern")
    s.add_argument("--name", default="")
    s.add_argument("--ignore-case", action="store_true")
    s.add_argument("--utf16", action="store_true")
    s.add_argument("--max-file-mb", type=int, default=50)
    s.add_argument("--limit", type=int, default=200)
    s.set_defaults(fn=cmd_grep)
    s = sub.add_parser("export")
    s.add_argument("image")
    s.add_argument("path")
    s.add_argument("out")
    s.add_argument("--limit", type=int, default=100000)
    s.set_defaults(fn=cmd_export)
    s = sub.add_parser("hash")
    s.add_argument("image")
    s.add_argument("path")
    s.set_defaults(fn=cmd_hash)
    a = ap.parse_args()
    try:
        a.fn(a)
    except BrokenPipeError:
        pass
    except SystemExit:
        raise
    except Exception as e:
        die(f"{type(e).__name__}: {e}", 1)


if __name__ == "__main__":
    main()
