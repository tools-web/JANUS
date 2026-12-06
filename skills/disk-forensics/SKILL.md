---
name: disk-forensics
label: 磁盘取证
description: 分析磁盘镜像 / 文件系统镜像 / U 盘·手机·光盘镜像时使用（CTF 磁盘取证、应急取证、恢复删除文件）。用 Solo 自带的 Disk 工具跑本机 The Sleuth Kit（fls/icat/mmls/fsstat/tsk_recover）+ foremost 雕刻——看分区、浏览文件、按 inode 抠内容、恢复已删文件、按签名雕刻、建时间线，不用再开 Autopsy；多问或要留证据链时配 Case 工具。Use for disk / filesystem image forensics with the built-in Disk tool.
---

# 磁盘取证

> 底层是 The Sleuth Kit（+ foremost）。Windows 上这些工具在已装好的 WSL Ubuntu 里跑，Disk 工具自动套 `wsl.exe --exec` 并转换路径；Linux/macOS 直接跑。只读检材，输出自动截断存盘，恢复/雕刻的文件自动哈希。
> 原则：**先 layout 看分区→fsstat 确认文件系统→list 浏览（含已删）→icat 抠你要的 inode；要批量恢复用 recover，没文件系统就 carve。** 证据不打码。

## 开局

1. `Disk layout`（image=镜像路径）：看分区表。
   - 有分区表（整盘镜像）：记下每个分区的 **Start 扇区号**，后面所有动作都带 `offset=<那个扇区号>`。
   - 没分区表（单一文件系统镜像，常见于 CTF）：直接对镜像用后续动作，不用 offset。
2. `Disk fsstat`（带 offset）确认文件系统类型（Ext/NTFS/FAT/HFS…）和 offset 对不对。
3. 多问、要留证据链、或可能跨会话，就 `Case init` 建案，把镜像路径和 SHA-256 `evidence_add` 存一份（Disk 不自动写案件，证据由你确认后入库）。

> **大活交给工作流**：一整套磁盘取证题、要留证据链、可能跨会话的，可以用 `Workflow` 工具（`run`，id `disk-forensics`）在新会话里起「磁盘取证」工作流按步骤跑完（会请用户确认）；一两个问题直接在这做。已经在工作流里就别再起。

## 题型 → 动作

| 想知道的 | 动作 |
|---|---|
| 这镜像有几个分区、各在哪 | `layout`（mmls + img_stat）；记 Start 扇区当 offset |
| 是什么文件系统、卷标、时间 | `fsstat`（带 offset） |
| 有哪些文件 / 目录，哪些被删了 | `list`（fls -r -p；每行开头是 inode，`*` = 已删）；只看某目录传 `inode` |
| 某个文件（含已删）的内容 | `cat`（配 `inode`，从 list 取）。文本直接显示，二进制自动存文件 + SHA-256 |
| 某 inode 的元数据（删没删、大小、时间、块） | `istat`（配 `inode`） |
| 谁在什么时候动了文件（时间线） | `timeline`（fls + mactime，含已删，CSV） |
| 批量恢复文件（含已删） | `recover`（`all=true` 连已删/未分配一起捞到分析目录） |
| 没有文件系统 / 坏盘 / 未分配空间里按签名捞文件 | `carve`（foremost） |
| 在 slack / 未分配空间里找 flag 或关键字 | `strings`（配 `contains` 只留含该子串的行） |
| E01 的案件号 / 检验员 / 证据号 / 备注 / 采集时间 / 原始哈希 | `layout`（E01 会带出 ewfinfo 的采集元数据和存储的 MD5/SHA1） |
| 检材有没有被改过（完整性校验） | E01：用 Shell 在 WSL 里跑 `wsl.exe -d Ubuntu-24.04 --exec ewfverify /mnt/<盘>/<路径>.E01`，看 “stored” 与 “calculated” 两个 MD5 是否一致、结尾 SUCCESS；会重读整个镜像，大镜像放后台跑。raw 镜像没有内置哈希，和题目或案件里记录的哈希比对 |

## 典型解题顺序

`layout`（记 offset）→ `fsstat` 确认 → `list` 浏览，盯 `*` 已删项和可疑文件名 → 对目标 `cat inode=…` 抠内容（flag 常在已删文件里）→ 抠不到完整内容就 `recover all=true` 批量恢复、或 `istat` 看块是否被覆盖 → 还找不到就 `strings contains="flag{"` 扫未分配空间、或 `carve` 按签名雕 → 要还原操作顺序用 `timeline`。每确认一步 `Case evidence_add`，是题就 `answer_set`。

## 存证与核验

- 确认结论立刻 `Case evidence_add`（命令类记动作+关键行；文件类记 recover/carve/cat 存出的路径，自动哈希）。两条独立来源一致（如 list 见删除项 + recover 捞出同一文件）标 `multi_source_verified`。
- 是题目就 `Case answer_set`，带 validate（md5/sha1/sha256/regex:）和 evidence。
- 收尾 `Case check` + `Case report`，报告讲清文件系统、关键文件/已删文件、时间线，每个结论挂动作+inode/offset、文件哈希。

## 坑

- **整盘 vs 单一文件系统**：mmls 报不出分区表通常不是坏了，是这本来就是单个文件系统的镜像——直接用，别纠结 offset。反过来，整盘镜像忘了带 offset，fls/fsstat 会报 “Cannot determine file system type”。
- **offset 单位是扇区（512 字节）**，直接用 mmls 的 Start 列数字，不用自己乘。
- **恢复/雕刻的产物**在分析目录（案件 `raw/` 或 `~/.solo/disk/`），是潜在恶意文件，只做静态分析（file-triage / strings / 反汇编），别在本机执行。
- **.E01（EnCase）/ .vmdk / .vhd / .aff 直接读，别先转 raw**：这套 sleuthkit 链接了 libewf / libvmdk / libvhdi / afflib，镜像格式自动识别（`layout` 里的 Image Type 会写 ewf / vmdk / vhdi）。E01（单段和分卷）、VMDK、VHD 里套 NTFS 都已实测直接 list / cat 恢复已删文件。只有换到没带这些库的机器、`layout` 打不开时，才需要转 raw。
- **分卷 E01（.E01 .E02 .E03…）只给第一段** `image=xxx.E01`，后面的段会自动找到；各段要放在同一个目录、文件名前缀一致。
- **NTFS 的 inode 是三段式**（如 `67-128-2` = MFT 项-属性类型-属性号），原样传给 cat/istat。小文件（几百字节内）数据就存在 MFT 项里（resident），删掉后多半还能 cat 出完整内容。
- **`$OrphanFiles` 下的 `OrphanFile-N`** 是找不到父目录的元数据项，NTFS 新盘就有一串系统保留项（MFT 16–23）。先看带完整路径的已删文件，别一上来就翻孤儿项。
- **大文件别用 cat**：icat 会把整文件读进内存；大文件用 `recover` 直接落盘。
- 不认识恢复出来的文件 → `file-triage`；深度逆向/解密 → `apk-malware-reverse` / `ctf-reverse`；镜像里还套着流量包或内存镜像 → `traffic-analysis` / `memory-forensics`。

## 大赛高频扩展工具箱（`$SOLO_TOOL_*` 直调）

当内置 `Disk` 工具需要进一步加速（加密卷、Windows 日志/注册表/USN、SQLite 删除记录、密码恢复）时直接调用已注入的外部 CLI：
- **LovelyCarve CLI（`$SOLO_TOOL_LOVELYCARVE`）**：支持 E01/VMDK/VHDX/RAW/AD1/Android eMMC：
  - 看分区/卷：`& $env:SOLO_TOOL_LOVELYCARVE -q images open "<镜像>"`
  - 解锁 BitLocker：`& $env:SOLO_TOOL_LOVELYCARVE -i "<镜像>" bitlocker unlock <分区ID> --recovery-password <48位恢复密钥>`（或内存抽 VMK：`bitlocker vmks scan "<内存镜像>" --partition-id <N>`）
  - 解锁 VeraCrypt / LUKS：`& $env:SOLO_TOOL_LOVELYCARVE -i "<镜像>" encrypted-volumes unlock --options '<json>'`
  - 恢复 SQLite 删除记录 / 读 NTFS `$UsnJrnl`：`files sqlite deleted-records list`、`files usn-journal records list`
- **Windows 日志与系统痕迹**：提取 `Windows/System32/winevt/Logs` 后用 `$SOLO_TOOL_HAYABUSA csv-timeline -d <目录> -o timeline.csv -p standard --no-wizard` 秒出攻击时间线；`$MFT` / SRUM / Shimcache 用 `$SOLO_TOOL_CHAINSAW` 快速狩猎。
- **密码恢复与压缩包**：AES-256 Zip 用 `$SOLO_TOOL_SEVENZIP`；提取哈希用 `$SOLO_TOOL_JOHN` 同目录的 `bitlocker2john`/`zip2john`/`office2john`，GPU 字典/掩码爆破用 `$SOLO_TOOL_HASHCAT`（BitLocker `-m 22100`、VeraCrypt `-m 13711..13773`、Zip `-m 13600/17200`）。
- **媒体/文档元数据**：`$SOLO_TOOL_EXIFTOOL "<文件>"`。
