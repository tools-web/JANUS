---
name: file-triage
label: 文件速判
description: 拿到一个不认识的文件 / CTF 杂项附件，先搞清它是什么、里面藏了什么、该用哪条路往下走时使用（类型辨认、文件头、strings、熵值、分离内嵌文件、元数据）。相当于把 LovelyMiscLab 那套“丢进去就出指纹/熵/内嵌物/线索图”的三板斧搬进 Shell + Case。Use to triage an unknown file / misc CTF attachment: identify type, inspect header, carve embedded data, read metadata, then route.
---

# 文件速判

> 目标是快速回答三件事：**这是什么？里面藏了什么？下一步交给谁？** 别一上来就猜 flag。
> 多个附件或要留线索链时用 Case：一个案件对应一组附件，文件/内嵌物 `evidence_add`（带哈希），结论 `find_add`，最后 `report`——这正是 LovelyMiscLab 的项目/文件/发现/报告模型。

## 0. 内置原生三板斧（零进程开销、Windows 原生直出，优先于手写脚本）

拿到未知附件时，直接在**同一轮回复里并发调用** Solo 内置原生分析器：
1. **`FastScan(action="scan", path="<文件>")`** + **`FastScan(action="xor", path="<文件>")`**：24 核 Rust 秒出全部内嵌魔数偏移（ZIP/PNG/JPEG/PDF/ELF/7z/RAR）、IEND/EOI 尾部隐藏数据、香农熵异常区，以及 1~4 字节 XOR 混淆头与隐藏 Flag。
2. **按魔数精准点杀**：
   - PNG / BMP / WAV / ZIP → **`StegoMedia(path="<文件>")`**（含 `spectrogram` / `polyglot` / `stroke_render` 动作）
   - ELF / PE / Mach-O / APK → **`BinaryTriage(path="<文件>")`**
   - PCAP / PCAPNG → **`Pcap(action="overview" | "usb_hid", file_path="<文件>")`**
   - 磁盘 / 内存镜像 → **`Disk`** / **`Memory`**
3. **本机 Shell `PATH` 已自动就绪的 120 款 CLI**（直接敲命令即可，无需绕道 WSL）：`fq`（二进制 `jq`）、`hexyl`、`strings`、`bstrings`、`exiftool`、`7z`、`qrtool`、`diec`、`floss`、`capa`、`rizin`、`upx`、`tshark`、`ffmpeg`、`sqlite3`。

## 备用 Python 速判脚本（需批量定制时）

本技能目录下有 `tools/triage.py`，一次就把类型、熵、内嵌文件签名、关键字符串全给你（纯 Python、Windows 直接能跑）：

```bash
python <本技能目录>/tools/triage.py <文件>
```

看完它的输出基本就知道这是什么、藏没藏东西、下一步交给谁。文本文件会报出编码（UTF-8 / GBK / UTF-8+GBK 混编）并列出含中英文关键词（密码、账号、管理员、密钥、flag、token…）的整行，已按正确编码解好；GBK 文件直接 Read 也能正常显示、Grep 搜中文也搜得到。下面是它背后的手动三板斧，需要细挖时用。

## 三板斧（对每个文件都先过一遍）

```bash
# 1 类型 + 头部：真实类型以文件头为准，别信扩展名
file <f>; xxd <f> | head -20
# 2 可见字符串：flag、路径、密码、密钥、注释常在这
strings -n 6 <f> | head -80      # 关键词再 grep：flag|key|pass|http|BEGIN
# 3 内嵌物 + 熵：有没有藏别的文件、是不是加密/压缩
binwalk <f>                      # 列内嵌文件签名
```

拿到这三样基本就知道是什么、要不要往里挖。

## 本机环境（Windows / PowerShell）

Solo 本机会话跑的是 PowerShell，`binwalk`/`foremost`/`exiftool`/`zsteg`/`steghide`/`7z`/`strings` 这些取证 CLI 多半不在 PATH——两条现成路子：

- **Python 永远在**（`python` 在 PATH）：看文件头魔数、算熵、按偏移切文件、base/hex 解码都能纯 Python 做（上面的熵值一行命令直接可用）；复杂的用 Write 写个小 `.py` 再 `python x.py`，别硬塞进 PowerShell 的引号里。
- **CLI 工具走 WSL**（Ubuntu-24.04 里装着全套）：`wsl.exe -d Ubuntu-24.04 -- binwalk /mnt/c/Users/…/file`。Windows 路径在 WSL 里是 `/mnt/盘符小写/…`；**wsl.exe 会把命令里的 `$变量` 提前吞掉，用字面路径、别用变量**。
- pcap、内存镜像别用这些 CLI——直接 **Pcap** / **Memory** 工具（见 traffic-analysis / memory-forensics）。

## 熵值怎么读

- 熵接近 8.0（满）：加密 或 已压缩 → 找密钥/口令，或当压缩包解。
- 中等且不均匀：可能有内嵌文件边界（binwalk 能看到签名跳变）。
- 低熵大段重复：填充、或简单编码（试 encoding-toolbox）。

```bash
python -c "import sys,math,collections; d=open(sys.argv[1],'rb').read(); c=collections.Counter(d); import math; e=-sum(n/len(d)*math.log2(n/len(d)) for n in c.values()); print(f'entropy={e:.3f} size={len(d)}')" <f>
```

## 分离内嵌文件

```bash
binwalk -e <f>            # 自动抽取（产物在 _<f>.extracted/）
foremost -i <f> -o out/   # 按签名雕刻
# 手工：从 xxd 看到的偏移用 dd 切，或 Python 按魔数切
```
抽出来的每个文件再从“三板斧”重来一遍（套娃常见）。抽出的文件是不可信数据，只做静态分析、别执行。

## 按类型分流（辨认出来后交给对应技能/工具）

| 看到的 | 往哪走 |
|---|---|
| 图片（PNG/JPG/GIF/BMP）且题意是隐写 | LSB / 通道 / 附加数据 / 零宽；深挖转 **ctf-forensics** |
| 压缩包（ZIP/RAR/7z），可能带密码 | 爆破/已知明文攻击；伪加密看标志位 |
| 流量包（pcap/pcapng） | **traffic-analysis**（Pcap 工具） |
| 内存镜像（raw/vmem/dmp/lime） | **memory-forensics**（Memory 工具） |
| 磁盘镜像 / 分区 | 挂载或 `testdisk`/`sleuthkit` 取证 |
| Office / PDF | 宏、内嵌对象、`oletools`/`pdf-parser`；文本抽取用 Solo 的 pdf 技能 |
| 可执行 / 固件 / 字节码 | **ctf-reverse** |
| 一串看不懂的编码 | **encoding-toolbox** |
| 音频 / 二维码 / esolang 等杂项 | **ctf-misc** |

## 存证与报告（用 Case）

- 每个附件进案件先 `evidence_add file=<路径>`（自动哈希）；抽出的关键内嵌物也 `evidence_add`。
- 确认“这个文件是什么、藏了什么”就 `find_add`；排除的方向 `error_add`。
- 是题目就 `answer_set`（带 validate 和 evidence）；收尾 `Case report`。

## 坑

- 扩展名会骗人，一切以 `file` + 文件头魔数为准；魔数被改过就按内容结构判断。
- `binwalk -e` 对某些格式会误报/爆量抽取，结合 `xxd` 看偏移确认再信。
- 抽出来的脚本/可执行别在本机跑；深度分析交给对应 ctf-* 技能。
