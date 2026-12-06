---
name: ctf-misc
label: Misc 杂项
description: misc / 杂项题，或一时归不了类的题时加载：编码解码、各种隐写、二维码 / 条码、音频（频谱 / Morse / DTMF / SSTV）、图里的文字（OCR）、加密压缩包、esolang / 脑洞、pyjail / bash jail、流量里的杂项。核心思维：先把题归到一个套路再按清单走；数据一层套一层就对新数据重新识别一遍。
---

# Misc / 杂项 方法论

Misc 的本质是**套路识别**：题目故意不告诉你类型，你要先认出它属于哪一类，再按那一类的清单走。两条贯穿始终的原则：

1. **先识别，再动手**：每拿到一段新数据（文件、字符串、解出来的 blob），先问“这是什么”——`file`、magic bytes、`xxd | head`、`strings`、长度 / 字符集特征、`binwalk`。扩展名会骗人，以内容为准。
2. **一层套一层**：misc 最爱嵌套——编码里套编码、图里藏压缩包、压缩包里又是一张图。解出任何新东西都**回到第 1 步重新识别**，直到出 flag。拿到疑似 flag 先按本题格式核验再交。

## 分流：认出套路，优先上 Solo 内置零依赖引擎

| 你看到的 | 多半是 | 第一步直接调用（毫秒级免装包） |
|---|---|---|
| 一串乱码 / 错位 Base64 / 纯字母频次 / 小整数哈希表 / `U2FsdGVkX1` / 佛曰·如是我闻 / 核心价值观 / 兽音 / 零宽 / `+-<>[]` | 多层编码 / 字频降序 / OpenSSL `Salted__` / KeyFC V1·V2 / esolang | **`CyberDecode(input=..., cipher_key="...")`** 或 `CryptoSolve(action="classical")` |
| 图片（PNG/JPG/GIF/BMP） | 宽高篡改 / **GIF 帧延迟·多帧分片隐写** / 原始像素磁盘镜像 / 行列循环移位噪点 / LSB / 盲水印 / 套娃 | **`StegoMedia(path=...)`** + **`action="gif_frames"`（GIF 多帧合成与网格拼图）** + **`action="deshuffle"`** + **`action="blind_watermark"`** + **`action="polyglot"`** |
| 游戏存档 / Web 泄漏元数据（`.dat` NBT / `.git/index` / `.DS_Store`） | Minecraft NBT 牌子·书本·命令方块 / Git 暂存区对象哈希 / macOS 目录泄漏 | **`StegoMedia(path=...)`**（原生解析 Gzip/Zlib `NBT`、`DIRC` `.git/index` 与 `Bud1` `.DS_Store`！） |
| 音频（WAV/MP3/FLAC/XOR 损坏音频） | 宽带频谱藏字 / 拨号音 DTMF / 慢扫电视 SSTV / 方波 01 流 / 摩斯 / 单字节 XOR 容器 | **`StegoMedia(path=..., repair_out=...)`** + **`action="spectrogram"`（传 `zoom_tiles=3` 放大读字）** + **`action="sstv"`（同步看 `.raw_lines.png`）** + **`action="waveform"`** |
| PDF / Word 97 `.doc`（OLE2） | PDF `3 Tr` 隐形字·白字·空白隐写 / OLE2 `WordDocument`+`SummaryInformation` 隐藏串 | **`StegoMedia(path=...)`**（原生支持 PDF 与 OLE2 `.doc` 全流提取！） |
| pcap / pcapng | Webshell 混淆流量 / DNS-TXT 双向通道·ICMP 分片传输·协议头隐蔽位 / USB 键鼠轨迹 | **`Pcap(action="webshell", file=...)`** + **`Pcap(action="covert", file=...)`**（自动判别截断包 `TRUNCATED_CAPTURE`）+ **`Pcap(action="usb_hid", file=...)`** |
| 加密 / 损坏 zip | 伪加密 / `<=7B` CRC32 小文件 / 口令在别处 | **`StegoMedia(path=..., repair_out="unmasked.zip")`** + **`FastScan(action="crc32", path=...)`** |
| 坐标流 / G-code (`G0/G1`) / SVG 路径 | 绘图题 | **`StegoMedia(path=..., action="stroke_render", out_png="plot.png")`** 后用 `Read`/`OcrRead` 读图 |
| 二维码 / 一维条码（含红笔涂抹·列抖动） | QR / Code128 / Code39 / OCR | 一维条码调 **`StegoMedia(path=..., action="barcode")`**；二维码跑 **`qrtool decode img.png`** + 内置 **`OcrRead`** |
| 未知二进制块 / 蓝牙 `btsnoop` / 容器 | 异或混淆 / 嵌套结构 | **`FastScan(action="xor"\|"scan", path=...)`** + Shell **`fq . file`** / **`hexyl`** |

## OCR / 二维码 / 读图里的文字

- **能看图的模型 + 内置 `OcrRead`**：先 `Read`（损坏/篡改 PNG 会自动拦截并提示用 `StegoMedia` 修复，套娃 JPG 会自动剥离干净图块）或直接调内置 `OcrRead`。
- **二维码 / Micro-QR**：本机已预装 Rust 原生 **`qrtool`**（已在 `PATH`），直接运行 `qrtool decode img.png`（无需安装易报错的 `pyzbar`/`zxingcpp`）；残缺定位角可用 Python PIL 补齐后再喂给 `qrtool decode`。
- **多语言扫描件**：`tesseract img.png stdout -l eng+chi_sim`（已在 `PATH`）。

## 音频
- **第一步必跑内置 `StegoMedia`（免 `sox`/`scipy`）**：
  1. `StegoMedia(path="in.wav")`：自动检测并解码 CW 电报长短音摩斯电码，同时提取 8/16-bit PCM LSB 隐写。
  2. `StegoMedia(path="in.wav", action="spectrogram", out_png="spec.png")`：纯 Node STFT 直接生成高清频谱图 PNG（可传 `min_hz`/`max_hz` 局部放大），随后 `Read("spec.png")` 一眼读出频谱藏字！
- 非 WAV 格式（mp3/flac/ogg）先用已在 `PATH` 的 `ffmpeg -i in.mp3 out.wav` 转成 WAV 再喂给 `StegoMedia`。

## 压缩包（加密 zip/rar/7z）
口令几乎总在别处，不要上来就盲目爆破：
- **第 1 步测伪加密与小文件 CRC32**：先跑 `StegoMedia(path="x.zip")`：
  - 若报单头或双头伪加密，直接 `StegoMedia(path="x.zip", repair_out="clean.zip")` 无损去伪加密后 `7z x clean.zip`；
  - 若包内存在 `<= 7` 字节的加密小文件，直接调 **`FastScan(action="crc32", path="x.zip")`**（24 核代数回退几毫秒内反推全部小文件明文并自动拼接 Flag）！
  - 真加密时留意 `StegoMedia` 报告的 `encryptionScheme`（`zipcrypto` vs `winzip-aes`）及 `checkByte`（`bit 3` 置位时校验字节来自 `modTime>>8` 而非 `crc32>>24`）。
- **明文攻击**（已知包内某文件 ≥12 字节原文，且为 `zipcrypto`）：用 `bkcrack`。
- 先在题目其它附件、图片 `8BIM`/EXIF 元数据（`fq` / `exiftool`）、压缩包注释里找口令；确有掩码结构再挂后台跑 `hashcat` / `john`。

## esolang / 专有编码
- **Brainfuck（`+-<>[].,`）、Ook!、佛曰（与佛论禅）、新佛曰、核心价值观、兽音译者（`~呜嗷啊`）、Unicode 零宽字符隐写**：直接把文本传给内置 **`CyberDecode(input=...)`** 离线秒解，无需联网找解释器！
- 其它冷门 esolang（Whitespace、Malbolge、JSFuck）再查解释器或用 Node/Python 跑。

## pyjail / bash jail
给你一个受限 python / shell，要你逃出来读 flag：
- 先摸清过滤：哪些字符 / 关键字 / 内建被 ban，长度限制，是 `eval`/`exec` 还是 `input()`。
- python 常用路径：`__builtins__`、`().__class__.__base__.__subclasses__()` 找到能 import / 开进程的类、`__import__`、f-string / `breakpoint()` / `help()`、属性拼接绕关键字过滤、unicode 同形字绕 ban。
- bash 常用：`${IFS}` 代空格、`$'\x..'`/拼接 / 变量展开绕过滤、`cat</etc/..`、通配符 `/???/??t`、`$(…)`。
- 这类要在**交互会话**里试（用 Interactive 工具保持连接），一次次喂 payload 看回显。危险操作只在题目靶机范围内。

## 收尾：记证据 + 核验 flag
- 每解出一层就用 Notes 记：这层是什么编码 / 隐写、用的命令、解出的中间结果；多道题用 topic 分开。
- flag 别直接交就完事：核对本题格式、确认是从原始数据正经解出来的（不是撞对的）、能复现；交 / 过校验器后在 Notes 标 confirmed，错了标 ruled_out。
- 工具没装先 `which`/`--version`，没有就装（apt/pip/pipx/go），装不了再自己写脚本；把装了什么、命令是什么记进证据。
