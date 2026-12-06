#!/usr/bin/env python3
"""Auto-try common decodings on a string and show the ones that yield readable text.
Usage: python decode.py "<string>"        # one layer, show all plausible decodes
       python decode.py --deep "<string>"  # recurse up to 6 layers, follow the best readable branch
Stdlib only; works on Windows. Saves the local model from guessing which encoding it is."""
import sys, base64, binascii, codecs, urllib.parse, re, string
try: sys.stdout.reconfigure(encoding="utf-8")  # 中文输出固定 UTF-8，跨 shell 不乱码
except Exception: pass

PRINTABLE = set(bytes(string.printable, "ascii"))

def _printable_ratio(t):
    return sum(1 for c in t if c.isprintable() or c in "\t\n\r") / len(t) if t else 0.0

def _gb2312(c):
    try:
        c.encode("gb2312"); return True
    except UnicodeEncodeError:
        return False

def as_text(b):
    """把解出来的字节当文本读，返回 (文本, 可读度, 编码)。以前只数 ASCII 可打印字节——flag{你好世界} 只有 6/19 个 ASCII，
    被当成乱码丢掉；GBK 结果也只会按 latin1 显示。现在 UTF-8 优先，不行再试 GBK。GB18030 几乎能把任意随机字节“解”成生僻字，
    所以 GBK 只认 GB2312 常用字（免得 base85 之类的误解码冒出一串假中文）。编码：utf-8 / gbk / bytes。"""
    if not b:
        return "", 0.0, "bytes"
    try:
        t = b.decode("utf-8")
        return t, _printable_ratio(t), "utf-8"
    except UnicodeDecodeError:
        pass
    try:
        t = b.decode("gb18030")
        if any(ord(c) > 0x7f for c in t) and all(ord(c) < 0x80 or _gb2312(c) for c in t):
            return t, _printable_ratio(t), "gbk"
    except UnicodeDecodeError:
        pass
    return b.decode("latin1"), sum(1 for c in b if c in PRINTABLE) / len(b), "bytes"

def readable(b):
    return as_text(b)[1]

def try_all(s):
    """Return list of (name, result_bytes) for decodings that produce mostly-printable output."""
    out = []
    raw = s.strip()
    b = raw.encode("latin1", "ignore")
    def add(name, fn):
        try:
            r = fn()
            if r and r != b and readable(r) >= 0.9 and len(r) >= 2:
                out.append((name, r))
        except Exception:
            pass
    compact = re.sub(r"\s+", "", raw)
    add("base64", lambda: base64.b64decode(compact + "=" * (-len(compact) % 4)))
    add("base64url", lambda: base64.urlsafe_b64decode(compact + "=" * (-len(compact) % 4)))
    add("base32", lambda: base64.b32decode(compact.upper() + "=" * (-len(compact) % 8)))
    add("base85", lambda: base64.b85decode(compact))
    add("ascii85", lambda: base64.a85decode(compact))
    if re.fullmatch(r"[0-9a-fA-F\s]+", raw) and len(compact) % 2 == 0:
        add("hex", lambda: bytes.fromhex(compact))
    if "%" in raw:
        add("url", lambda: urllib.parse.unquote_to_bytes(raw))
    add("rot13", lambda: codecs.decode(raw, "rot13").encode("latin1", "ignore"))
    if re.fullmatch(r"[01\s]+", raw) and len(compact) % 8 == 0:
        add("binary", lambda: bytes(int(compact[i:i+8], 2) for i in range(0, len(compact), 8)))
    if re.fullmatch(r"[\d\s]+", raw):  # decimal bytes
        add("dec-bytes", lambda: bytes(int(x) for x in raw.split()))
    # dedupe by result
    seen, uniq = set(), []
    for name, r in out:
        if r not in seen:
            seen.add(r); uniq.append((name, r))
    return uniq

def show(b):
    t, _, enc = as_text(b)
    t = t if len(t) <= 200 else t[:197] + "…"
    return t + ("   (按 GBK 解码)" if enc == "gbk" else "")

FLAG = re.compile(r"(?i)(flag|ctf|key|{.{2,}})")

def main():
    args = sys.argv[1:]
    deep = False
    if args and args[0] == "--deep":
        deep = True; args = args[1:]
    if not args:
        print('usage: python decode.py [--deep] "<string>"'); return 2
    s = args[0]
    if not deep:
        res = try_all(s)
        if not res:
            print("没有可信的单层解码（可能本身就是明文/flag，或是异或/经典密码——那几种得带 key，见技能正文）。")
            return 0
        for name, r in res:
            tag = "  ← 像 flag/明文" if FLAG.search(show(r)) else ""
            print(f"[{name:9}] {show(r)}{tag}")
        return 0
    # deep: greedily follow the most-readable branch, print the chain
    chain, cur, layers = [], s, 0
    while layers < 6:
        res = try_all(cur)
        if not res: break
        name, r = max(res, key=lambda nr: readable(nr[1]))
        txt = show(r)
        chain.append(f"{name}: {txt}")
        if FLAG.search(txt):
            chain[-1] += "   ← 命中 flag/明文，停"
            break
        cur = txt; layers += 1
    if chain:
        for i, step in enumerate(chain, 1):
            print(f"{i}. {step}")
    else:
        print("解不动（非这几种编码，或需要 key）。")
    return 0

if __name__ == "__main__":
    sys.exit(main())
