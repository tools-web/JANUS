#!/usr/bin/env python3
"""One-shot unknown-file triage: type, entropy, embedded files, interesting strings.
Usage: python triage.py <file>   (stdlib only; works on Windows where python is on PATH)
Gives the local model everything from the "三板斧" in a single bounded call."""
import sys, os, math, re, collections, codecs
try: sys.stdout.reconfigure(encoding="utf-8")  # 保证中文输出是 UTF-8，别被 Windows 控制台码页搞花
except Exception: pass

def _printable_ratio(t):
    return sum(1 for c in t if c.isprintable() or c in "\t\n\r") / len(t) if t else 0.0

def _gb2312_ratio(t):
    """非 ASCII 字符里，GB2312 常用字/符号占多少。GB18030 几乎能把任意字节解成字，真 GBK 中文绝大多数落在 GB2312 里，随机字节不会。"""
    wide = [c for c in t if ord(c) > 0x7f]
    if not wide: return 0.0
    ok = 0
    for c in wide:
        try: c.encode("gb2312"); ok += 1
        except UnicodeEncodeError: pass
    return ok / len(wide)

def sniff_text(data):
    """没有已知文件头时：是不是文本、什么编码（中文题常见 GBK）。返回 (标签, 解码后的文本) 或 (None, None)。
    以前这里一律报 unknown，GBK / UTF-8 文本都拿不到“这是文本”的提示。"""
    sample = data[:65536]
    final = len(data) <= 65536   # 截断处被切断的半个多字节字符不算错
    if sample.startswith(b"\xef\xbb\xbf"):
        return "UTF-8 text (BOM)", data.decode("utf-8-sig", "replace")
    if sample.startswith((b"\xff\xfe", b"\xfe\xff")):
        return "UTF-16 text (BOM)", data.decode("utf-16", "replace")
    if b"\x00" in sample:
        return None, None
    try:
        t = codecs.getincrementaldecoder("utf-8")("strict").decode(sample, final)
        if _printable_ratio(t) >= 0.95:
            return ("ASCII text" if t.isascii() else "UTF-8 text"), data.decode("utf-8", "replace")
    except UnicodeDecodeError:
        pass
    try:
        t = codecs.getincrementaldecoder("gb18030")("strict").decode(sample, final)
        if _printable_ratio(t) >= 0.95 and _gb2312_ratio(t) >= 0.9:
            return "GBK/GB18030 text (中文；Read 能正确显示)", data.decode("gb18030", "replace")
    except UnicodeDecodeError:
        pass
    # 混编：UTF-8 日志里被别的程序追加了几行 GBK。逐行判（与 Solo 的 decodeMixed 同规则：合法 UTF-8 且含 U+0800 以上字符 → UTF-8，否则 GBK）
    lines, utf8, gbk = [], 0, 0
    for raw in data.split(b"\n"):
        try:
            s = raw.decode("utf-8")
            if s.isascii() or any(ord(c) >= 0x800 for c in s):
                lines.append(s); utf8 += not s.isascii(); continue
        except UnicodeDecodeError:
            pass
        lines.append(raw.decode("gb18030", "replace")); gbk += 1
    t = "\n".join(lines)
    if utf8 and gbk and _printable_ratio(t[:65536]) >= 0.95:
        return "mixed UTF-8 + GBK text (逐行解码；Read 能正确显示)", t
    return None, None

# 文本里的关键词：中英文都看（ASCII 扫描看不到“密码”“账号”“flag{中文}”）
KEYWORDS = re.compile(r"(?i)(flag|ctf|key|pass|secret|token|BEGIN|http|密码|口令|账号|帐号|用户名|管理员|密钥|私钥|秘钥|令牌|验证码|身份证|手机号|邮箱)")

MAGIC = [  # (signature bytes, label)
    (b"\x89PNG\r\n\x1a\n", "PNG image"), (b"\xff\xd8\xff", "JPEG image"),
    (b"GIF87a", "GIF image"), (b"GIF89a", "GIF image"), (b"BM", "BMP image"),
    (b"PK\x03\x04", "ZIP / Office / APK / JAR"), (b"PK\x05\x06", "ZIP (empty)"),
    (b"Rar!\x1a\x07", "RAR archive"), (b"7z\xbc\xaf\x27\x1c", "7z archive"),
    (b"\x1f\x8b", "gzip"), (b"BZh", "bzip2"), (b"\xfd7zXZ\x00", "xz"),
    (b"%PDF", "PDF document"), (b"\x7fELF", "ELF executable"), (b"MZ", "PE/DOS executable"),
    (b"\xca\xfe\xba\xbe", "Java class / Mach-O fat"), (b"\xcf\xfa\xed\xfe", "Mach-O 64"),
    (b"\xd0\xcf\x11\xe0", "OLE / legacy Office (doc/xls/msi)"),
    (b"SQLite format 3", "SQLite database"), (b"\xd4\xc3\xb2\xa1", "pcap capture"),
    (b"\xa1\xb2\xc3\xd4", "pcap capture (BE)"), (b"\x0a\x0d\x0d\x0a", "pcapng capture"),
    (b"OggS", "Ogg"), (b"RIFF", "RIFF (WAV/AVI/WebP)"), (b"ID3", "MP3 (ID3)"),
    (b"ustar", "tar archive"), (b"-----BEGIN", "PEM / key / cert"),
]

def entropy(b):
    if not b: return 0.0
    c = collections.Counter(b)
    n = len(b)
    return -sum(k / n * math.log2(k / n) for k in c.values())

def human(n):
    for u in "B KB MB GB TB".split():
        if n < 1024: return f"{n:.0f}{u}" if u == "B" else f"{n:.1f}{u}"
        n /= 1024
    return f"{n:.1f}PB"

def main():
    if len(sys.argv) < 2:
        print("usage: python triage.py <file>"); return 2
    p = sys.argv[1]
    if not os.path.isfile(p):
        print("not a file:", p); return 2
    size = os.path.getsize(p)
    with open(p, "rb") as f:
        head = f.read(64)
        f.seek(0); data = f.read(min(size, 64 * 1024 * 1024))  # cap 64MB for entropy/scan
    # type by header
    t = next((lbl for sig, lbl in MAGIC if head.startswith(sig)), None)
    text = None
    if not t:
        t, text = sniff_text(data)
    if not t:  # 2 字节签名（MZ / BM / gzip 1f8b）在随机数据里很容易碰巧出现，和下面的 embedded 扫描一样跳过，免得给假线索
        t = next((f"contains {lbl} (not at offset 0)" for sig, lbl in MAGIC if len(sig) >= 3 and sig in data[:4096]), "unknown")
    print(f"file       : {p}")
    print(f"size       : {human(size)} ({size} bytes)")
    print(f"type guess : {t}")
    print(f"head hex   : {head[:24].hex(' ')}")
    e = entropy(data)
    note = "≈加密/已压缩" if e > 7.5 else ("可能有编码/结构" if e > 5 else "低熵/多重复")
    print(f"entropy    : {e:.3f}/8  {note}")
    # embedded signatures beyond offset 0 (carve candidates)
    emb = []
    for sig, lbl in MAGIC:
        if len(sig) < 3:  # skip 2-byte sigs to cut false positives
            continue
        off = data.find(sig, 1)
        if off != -1:
            emb.append((off, lbl))
    emb.sort()
    if emb:
        print("embedded   : (signatures past offset 0 — carve candidates)")
        for off, lbl in emb[:15]:
            print(f"   0x{off:08x}  {lbl}")
    else:
        print("embedded   : (no extra file signatures found)")
    # interesting strings
    hits = []
    if text is not None:  # 文本：按解码后的整行找中英文关键词
        for n, line in enumerate(text.splitlines(), 1):
            if KEYWORDS.search(line):
                hits.append(f"L{n}: {line.strip()}")
                if len(hits) >= 25: break
        label = "lines      : (含关键词的行，已按上面的编码解码)"
    else:
        for m in re.finditer(rb"[\x20-\x7e]{6,}", data):
            s = m.group()
            if re.search(rb"(?i)flag|ctf|key|pass|secret|token|BEGIN|http|\.zip|\.png|/bin/|cmd|user", s):
                hits.append(s.decode("latin1"))
                if len(hits) >= 25: break
        label = "strings    : (interesting ascii)"
    if hits:
        print(label)
        for s in hits:
            print("   " + (s if len(s) <= 120 else s[:117] + "…"))
    else:
        print("strings    : (no obvious keyword hits in first 64MB)")
    print("\nnext: 文本→直接 Read（GBK 文件也能正确显示）; ZIP/图片→对应隐写/解压; pcap→Pcap 工具; 内存→Memory 工具; 高熵→找密钥/当压缩包; 有 embedded→binwalk -e 或按偏移 dd 切。")
    return 0

if __name__ == "__main__":
    sys.exit(main())
