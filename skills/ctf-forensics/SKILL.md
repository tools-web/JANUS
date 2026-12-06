---
name: ctf-forensics
label: 取证分析
description: 取证 / forensics 类任务（磁盘镜像、内存转储、流量 pcap、图片隐写、文档 / 邮件、日志、各类检材里找答案、口令、flag）时加载。两条核心：①线索点名某个文件里有答案，就先用对的工具去抠那个文件，不拿猜口令替代；②检材大（几百 MB 以上的镜像 / dump / 大 pcap）就别整个读进来，用就地读取的工具按偏移 / 过滤只取关键部分。
---

# 取证 / Forensics 方法论

做取证题的总原则：**按线索走、用对工具、大检材只读关键部分、留证据、可复现**。

## 最重要的一条：按图索骥
线索（题面、邮件、readme、聊天记录）如果点名「答案 / 口令 / key / flag 在某个文件 / 图 / 附件里」，就**立刻去抠那个文件本身**，不要：
- ❌ 拿「猜常见口令 / 爆破弱口令」替代从指定文件里提取；
- ❌ 在真正分析过那个文件之前就跑去别的地方找。

抠一个文件的顺序（优先用 Solo 内置零依赖工具 + 已并入 `PATH` 的取证 CLI）：
1. **结构与隐藏数据秒扫**：调内置 `FastScan(action="scan", path=...)`（魔数偏移、尾部附加数据、熵异常、ASCII/UTF-16LE Flag）+ `FastScan(action="xor", path=...)`；复杂二进制容器（JPEG `8BIM`、蓝牙 `btsnoop`、`pcap`、`protobuf`、`asn1`）直接在 Shell 跑 `fq . <file>`、`exiftool`、`strings -n 8`。
2. **图片 / 音频 / OLE2·PDF / ZIP·XOR 隐写**：直接调内置 **`StegoMedia`**（`inspect` 秒破 PNG 篡改宽高 CRC32、IDAT 双流隐藏数据与**原始像素软盘/磁盘镜像**、提取 PNG/BMP/WAV LSB、解码 CW 摩斯与 **DTMF 拨号音**、解析 **OLE2 `.doc` 全流**与 PDF `3 Tr` 隐形文字、脱壳**整文件单字节 XOR 容器**与伪加密 ZIP；`deshuffle` 还原行列循环移位图；`barcode` 解码抗遮挡/抗抖动 Code128·Code39 条码；`blind_watermark` 单/双图盲水印；`spectrogram`（支持 `zoom_tiles`）与 **`sstv`（同步生成 `.raw_lines.png`）**；`polyglot` 剥离隐藏归档）。二维码跑 `qrtool decode <img>` 或调 `OcrRead`。
3. **流量 / 内存 / 磁盘原生工具**：流量用内置 `Pcap`（Webshell 混淆流量调 **`Pcap(action="webshell", file=...)`**；IP Evil-Bit/IP-ID/TTL/TCP-SEQ、**DNS 多段 TXT 双向通道**与 **ICMP 载荷重组及截断取证 `TRUNCATED_CAPTURE`** 调 **`Pcap(action="covert", file=...)`**；USB 键鼠流量调 `Pcap(action="usb_hid", file=...)`；常规流量用 `overview`/`http`/`dns`/`follow`/`credentials`）；内存用 `Memory`；磁盘镜像用 `Disk`。
4. **元数据 / 数据库 / 注册表**：SQLite 用 `sqlite3` 或 `MobileForensics`；Windows 注册表/预读取/事件日志已预装 `RECmd`/`PECmd`/`EvtxECmd`/`AmcacheParser`/`SrumECmd`/`hayabusa`/`chainsaw`（均在 `PATH`）。

只有把指定文件的这些路径都走过、确实没有，才回头考虑爆破或别的来源。

## 大检材：别整个读进来，只取关键部分
检材动辄几百 MB 到几十 GB（磁盘 / 内存镜像、大 pcap、大日志）。**绝不要** `cat`、把整文件 Read 进上下文、或 `strings 整个镜像` 不加过滤——会撑爆上下文、又慢又没重点。做法：

1. **先看结构、别看内容**：`ls -lh` 看大小；`file`、`mmls`/`fdisk -l`（分区表）、`image_info`、`fls`（目录树）；内存用 `Memory info`、pcap 用 `Pcap overview`（本机会话；没有这俩工具才退回 volatility `windows.info`、`capinfos`）——先知道里面有什么、在哪，再决定取哪一块。
2. **用“就地读取”的工具按需取，不落地不上传**：
   - 磁盘：Sleuth Kit `fls` 列条目 → `icat` 只导出目标那一个 inode；`mcp__forensics__` 的 image_find / image_grep / artifact_query 直接在镜像里查，不挂载不上传。
   - 内存：**本机会话优先用 Solo 的 `Memory` 工具**（动作名就是插件：`pslist`/`cmdline`/`filescan`/`dumpfiles`/`hashdump`…，输出自动截断、dump 自动哈希，详见 **memory-forensics** 技能）；远程或没有该工具时用 volatility3，只跑需要的那个插件，别一股脑全跑。
   - 流量：**本机会话优先用 Solo 的 `Pcap` 工具**（`overview`/`filter`/`follow`/`http`/`dns`/`credentials`/`export`，输出自动截断、导出自动哈希，详见 **traffic-analysis** 技能）；远程或没有该工具时 `tshark -Y 过滤` / `--export-objects` 只取相关包 / 对象，不 Read 整个 pcap。
3. **非要 strings / grep，就带范围和过滤，一次脚本跑完只回命中行**：
   ```bash
   strings -n 8 big.img | grep -aiE 'flag|pass|BEGIN|PK\x03' | head -50
   dd if=big.img bs=1M skip=512 count=4 2>/dev/null | xxd | head   # 按偏移切一块
   xxd -s 0x8000000 -l 256 big.img                                  # 直接看某偏移
   ```
   `grep -a` 当二进制也按文本搜，`| head` 收口。要跑全盘扫描 / 雕复（photorec/foremost/bulk_extractor）就挂后台，只回传命中结果。
4. **目标导向**：题目 / 线索点名的工件（某分区、某进程、某文件、某协议、某时间段）优先直取，不做全盘地毯式。定位到一小块后再精读那一块。

## 按检材类型选工具（优先装现成工具）
- **磁盘镜像 / VHD / E01**：`qemu-nbd` / `guestmount` / `7z` 挂载；分区 `mmls`、`fls`、`icat`（Sleuth Kit）；删除恢复 `foremost`/`photorec`；BitLocker 用 `dislocker`（口令 / recovery key 来自题目线索）；加密盘先找口令来源（题目指定的那张图 / 附件 / 日志），别直接爆破。
- **内存转储**：本机会话用 Solo 的 `Memory` 工具（`pslist`/`pstree`/`cmdline`/`netscan`/`malfind`/`filescan`/`dumpfiles`/`hashdump`/`lsadump`/`printkey`，Linux/Mac 镜像走 `plugin`+`linux.*`/`mac.*`），详见 **memory-forensics** 技能；远程或没有该工具时直接 `volatility3`。
- **流量 pcap**：本机会话用 Solo 的 `Pcap` 工具（概览 / 过滤 / 追流 / HTTP / DNS / 凭据 / 导出，详见 **traffic-analysis** 技能）；远程或没有该工具时 `tshark`/`wireshark` 过滤与 `--export-objects`、`tcpflow`、追踪 TCP/HTTP 流。DNS 隐蔽信道看超长 / 高频子域（常是 base32/base64/hex 编码），`zeek` 做概览。需要多次查的大 pcap 用 `Pcap filter` 挑字段、或 `tshark -T fields … > x.csv` 导出一次再读，别反复对原始 pcap 跑同样的解析。
- **复杂 / 自定义二进制协议（RDP、MCS、私有协议）**：优先 pyshark / scapy / 现成解析库；非自己写解析器不可时，先拿一小段 + `xxd` 对照**校准字段偏移**（头长度、struct 大小、字节序），小样本通了再全量跑——别一上来就全量硬解，容易在偏移 / 库 API 上反复翻车。
- **图片 / 音频**：见上「隐写」；完整的隐写 / 频谱 / Morse / LSB 清单和「图里有文字就 OCR」加载 `ctf-misc`（references/stego.md）。
- **文档 / 邮件**：`.eml` 用 `readpst`/`extract_msg`/python `email`；附件逐个过一遍上面的流程；Office 宏用 `olevba`；PDF 用 `pdfinfo`/`pdf-parser`/`pdfimages`；扫描件 / 图片型 PDF 里的文字用 OCR（`tesseract -l eng+chi_sim`，见 `ctf-misc`）。
- **日志（ASR / EVTX / syslog）**：`evtx_dump`、`chainsaw`/`hayabusa` 找可疑事件；grep 关键字（口令、user、base64）。
- **哈希 / 口令**：`hashcat`/`john`（有明确来源和字典再爆破，不要无脑跑）。

## 记证据 + 复现
- 每确认一件事，立刻用 Notes 记下来：事实 + **证据**（用的工具、完整命令、关键输出、文件偏移 / 哈希）。拿到答案记成 answer / flag。多道题用 topic 分开。
- 子 Agent 也要把查到的证据记进 Notes（会汇到同一个证据板）。
- flag 先核验再标 confirmed：格式对不对、从原始数据能不能重新得出、校验器收不收。只有真正解出并核验过的才算答案，别拿猜的、凑格式的、爆破出来的去充数。
- **取证答案只保存、不自动提交**：取证题的答案 / flag 记进 Notes 并报告给用户，由用户确认后再提交（取证通常人工核对），不要自动往提交接口交，更不要拿多个候选反复试。（攻防 / AWD 这类有实时打分接口的才在确认后直接提交，且同样不频繁试。）

## 遇到的工具没装
先 `which` / `--version` 看有没有；没有就装（`apt`/`pip`/`pipx`/`go install`/下载已知工具），装不了再考虑自己写脚本。把装了什么、怎么用的写进证据。
