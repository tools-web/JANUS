---
name: encoding-toolbox
label: 编码加解密盒
description: 遇到不认识的编码串、要做进制/编码转换、经典密码、异或、哈希辨认、RSA 小技巧，或 CTF 里一层层套娃的编码时使用——给本地模型一套现成的 Shell/Python 一行命令，省得自己硬推。相当于把 EBCTFCodeBox 那类编码盒搬进 Shell。Use for encoding/decoding, classical ciphers, XOR, hash identification and quick crypto in a terminal.
---

# 编码加解密盒

> 不用再开 CyberChef 那类工具：这些操作用 Shell 跑一行 Python 就行（Python 到处都有，最稳）。
> **本机是 Windows + PowerShell**：`python` 在 PATH 直接能跑；但 `python -c "…"` 里带引号时容易和 PowerShell 的引号打架——payload 复杂就用 Write 写个小 `.py` 再 `python x.py`，省得为转义反复试。
> 原则：**先辨认再动手**——看字符集、长度、结尾 `=`、前缀，判断最可能的编码，再解；套娃就一层层剥，每层都认一下结果像不像下一种编码。

## 0. 内置零依赖神器优先（毫秒级自动解套娃，无需手写一行 Python！）

- **多层嵌套编码 + 专有编码一把梭**：直接调用内置工具 **`CyberDecode(input="<串>")`** —— 25ms 内通过 Beam Search 自动剥开 1~6 层 Base64/32/58/85/91、Hex、二进制、URL/HTML、Gzip/Zlib、ROT13/47/Caesar/Affine/Atbash/摩斯/培根/栅栏、单/多字节 XOR、JWT（含 `alg:none` 审计），并离线秒解**与佛论禅（佛曰）、新佛论禅（佛又曰）、核心价值观、兽音译者、Unicode 零宽隐写、Brainfuck / Ook!**！
- **古典密码与 RSA 数学攻击**：直接调用内置 **`CryptoSolve`**（`action="classical"` 自动破译无密钥维吉尼亚、Playfair、2×2/3×3 Hill 矩阵、Autokey、棋盘密码；`action="rsa"` 原生 BigInt 求解 Wiener/Fermat/共模/Håstad/`dp` 泄露/小 `e`/Rabin/Pollard）。
- **二进制文件异或 / 小文件 CRC32**：直接调用内置 **`FastScan(action="xor" | "crc32", path=...)`**。

## 备用脚本一把梭（需自定义改写时）

本技能目录下有 `tools/decode.py`，自动试 base64/base64url/base32/base85/hex/url/rot13/二进制/十进制并挑出"解出来像明文"的那条：

```bash
python <本技能目录>/tools/decode.py "<串>"         # 单层，列出所有像明文的解码
python <本技能目录>/tools/decode.py --deep "<串>"   # 自动逐层剥（套娃），跟着最可读的分支到 flag
```

解出来是中文也认得：UTF-8 直接显示；GBK（中文 Web 题常见的 `%C4%E3%BA%C3` 这种 URL 编码、GBK 字节的 base64/hex）会标“按 GBK 解码”。不用再自己 `.decode('gbk')` 一个个试。

异或 / 经典密码 / 带 key 的那几种它不猜（见下文手动命令）。

## 先辨认

| 线索 | 很可能是 |
|---|---|
| `A-Za-z0-9+/` 结尾可能有 `=` | Base64（`-_` 则是 base64url） |
| 全大写 `A-Z2-7` 结尾 `=` | Base32 |
| 只有 `0-9a-fA-F`、偶数长 | Hex |
| `0x`/`\x`/`%` 前缀 | Hex / URL 编码 |
| `.-` 和空格/斜杠 | Morse |
| 一堆 emoji / 零宽字符 | 隐写编码（零宽、Base1024 emoji） |
| 看着像英文但位移了 | Caesar/ROT、Vigenère |
| 32/40/64 位 hex | MD5 / SHA1 / SHA256（是哈希不是编码，见下） |
| `{` `}` 里包着、带 `flag`/题名前缀 | 很可能已经是 flag，别再解 |

`file` 命令、`strings`、或直接肉眼看字符集最快。拿不准就把串贴进下面的“自动尝试”。

## 一行命令（Python 3，经 Shell 跑）

```bash
# Base 系列（解码）
python -c "import base64,sys; print(base64.b64decode(sys.argv[1]).decode('utf8','replace'))" "<b64>"
python -c "import base64,sys; print(base64.b32decode(sys.argv[1]).decode('utf8','replace'))" "<b32>"
python -c "import base64,sys; print(base64.b85decode(sys.argv[1]).decode('utf8','replace'))" "<b85>"
python -c "import base64,sys; print(base64.urlsafe_b64decode(sys.argv[1]+'==').decode('utf8','replace'))" "<b64url>"
# Hex / URL / 转义
python -c "import sys; print(bytes.fromhex(sys.argv[1]).decode('utf8','replace'))" "<hex>"
python -c "import urllib.parse,sys; print(urllib.parse.unquote(sys.argv[1]))" "<url>"
# ROT/Caesar 全 26 位都看一遍
python -c "import sys; s=sys.argv[1]; [print(n,''.join(chr((ord(c)-97+n)%26+97) if c.islower() else chr((ord(c)-65+n)%26+65) if c.isupper() else c for c in s)) for n in range(26)]" "<text>"
# ROT13 / Atbash
python -c "import codecs,sys; print(codecs.decode(sys.argv[1],'rot13'))" "<text>"
python -c "import sys; print(''.join(chr(155-ord(c)) if c.isupper() else chr(219-ord(c)) if c.islower() else c for c in sys.argv[1]))" "<atbash>"
# 单字节异或爆破（看哪个 key 出可读文本）
python -c "import sys; d=bytes.fromhex(sys.argv[1]); [print(k,bytes(b^k for b in d)) for k in range(256)]" "<hexdata>"
# 多字节异或（已知 key）
python -c "import sys; d=bytes.fromhex(sys.argv[1]); k=sys.argv[2].encode(); print(bytes(b^k[i%len(k)] for i,b in enumerate(d)))" "<hexdata>" "<key>"
# Morse
python -c "import sys; M={'.-':'A','-...':'B','-.-.':'C','-..':'D','.':'E','..-.':'F','--.':'G','....':'H','..':'I','.---':'J','-.-':'K','.-..':'L','--':'M','-.':'N','---':'O','.--.':'P','--.-':'Q','.-.':'R','...':'S','-':'T','..-':'U','...-':'V','.--':'W','-..-':'X','-.--':'Y','--..':'Z','-----':'0','.----':'1','..---':'2','...--':'3','....-':'4','.....':'5','-....':'6','--...':'7','---..':'8','----.':'9'}; print(''.join(M.get(c,'?') for c in sys.argv[1].split()))" ".... .."
```

编码（反向）把 `b64decode`→`b64encode`、`fromhex`→`.hex()` 即可。

## 哈希与 RSA

- **哈希辨认**：长度定类型（16→MD5 半/32→MD5/40→SHA1/64→SHA256/128→SHA512）。哈希是单向的，不能“解码”；查彩虹表/爆破用 `hashcat`/`john` 或在线库，别假装能逆。
- **RSA 小技巧**（CTF 常见弱点，拿到 n,e,c 后）：`e` 很小且 `m^e < n` 直接开 e 次方根；`n` 能分解（小因子、`p≈q`、已知 p/q）就正常解；多组同 e 小 e → 中国剩余定理（Håstad）。重活用 Python `pycryptodome` + `sympy`/`gmpy2`，或转 **ctf-crypto** 技能。

## 套娃与自动尝试

CTF 常是 base64→hex→异或→... 一层层。每解一层就辨认结果像不像下一种编码，像就接着解，直到出现 flag 或可读明文。拿不准整串时，写个小脚本按 base64/base32/hex/url 挨个试、打印“解出来像文本”的分支。

深密码学（格、LWE、ECC、padding oracle、AES/GCM 细节）转 **ctf-crypto**；杂项编码谜题（esolang、QR、音频、unicode 花活）转 **ctf-misc**。
