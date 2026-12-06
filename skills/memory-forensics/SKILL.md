---
name: memory-forensics
label: 内存取证
description: 分析内存镜像 / RAM dump 时使用（CTF 内存取证、应急响应抓内存）。用 Solo 自带的 Memory 工具跑本机 Volatility 3（和 lovelymem 同一套引擎与符号）——进程、网络、命令行、注入、凭据、文件、注册表，不用再开 lovelymem；多问或要留证据链时配 Case 工具。Use for memory-image (RAM dump) forensics with the built-in Memory tool.
---

# 内存取证

> 底层是 Volatility 3，Memory 工具把常用插件包成好记的动作名（不用记 `windows.xxx` 语法），输出自动截断存盘、dump 的文件自动哈希。
> 原则：**先 info 看清系统，再按一条线索钻一个插件；首跑慢是建符号缓存，不是卡死，别重试。** 证据不打码。

## 开局

1. `Memory info`（file=镜像路径）：确认这是 Windows 镜像、符号能解析。**第一次跑新镜像会慢（建符号缓存），耐心等，别以为卡住就重开。**
2. 多问、要留证据链、或可能跨会话，就 `Case init` 建案，把镜像路径和 SHA-256 `evidence_add` 存一份（Memory 不自动写案件，证据由你确认后入库）。
3. `Case next_set` 第一个单步：进程概览。

> **大活交给工作流**：一组题、要留证据链、可能跨会话的内存取证，可以用 `Workflow` 工具（`run`，id `memory-forensics`）在新会话里起「内存取证」工作流按步骤跑完（会请用户确认）；一两个问题直接在这做。已经在工作流里就别再起。

## 铁律

1. 每个结论要有插件输出支撑，写清用的动作和 `--pid`/`--key` 等参数，核验时能用 Memory 原样重跑。
2. 证据不打码：抓到的 hash、LSA secret、密码、flag 一律明文 `Case evidence_add`。
3. dump 出来的文件认哈希：Memory 返回每个文件的 SHA-256，`Case evidence_add file=<完整路径>` 存证。
4. 输出会截断（默认 60 行），完整结果写在案件 `raw/` 或 `~/.solo/memory/`。要更多就 `--pid` 聚焦一个进程、换更窄的插件、或调 limit，别整表拉回来。
5. 首跑慢 / 偶发联网下符号：别重试同一条命令刷屏；真卡住就 `error_add` 换思路。
6. 只保留一个下一步（`Case next_set`）。

## 题型 → 动作

| 想知道的 | 动作 |
|---|---|
| 这是什么系统、哪个版本 | `info` |
| 跑了哪些进程 / 可疑进程 | `pslist`（链表）、`psscan`（池扫描，找隐藏/已退出）、`pstree`（父子关系看异常） |
| 某进程的完整命令行 | `cmdline`（配 `pid`） |
| 网络连接 / 外连 C2 | `netscan`、`netstat` |
| 有没有注入 / shellcode | `malfind`（配 `pid` 聚焦；`args:["--dump"]` 把可疑内存段导出） |
| 进程加载了哪些 DLL / 句柄 | `dlllist`、`handles`（配 `pid`） |
| 跑了哪些服务 | `svcscan` |
| 攻击者敲了什么命令 | `cmdscan`、`consoles` |
| 内存里有哪些文件 | `filescan`（再 `dumpfiles` 配 `pid`，或 `args:["--virtaddr","0x…"]` 把文件抠出来） |
| 抓账号密码 | `hashdump`（SAM 用户 hash）、`lsadump`（LSA secrets）、`cachedump`（缓存域凭据） |
| 开机自启 / 持久化、注册表 | `hivelist` 看 hive，再 `printkey` `args:["--key","Software\\Microsoft\\Windows\\CurrentVersion\\Run"]` |
| Linux / Mac 镜像 | `plugin` 带 `linux.*` / `mac.*`（如 `linux.pslist`、`linux.pstree`、`linux.psaux` 看命令行、`linux.bash` 看历史、`linux.sockstat` 看网络） |
| 其它插件 / 时间线 / YARA | `plugin`（`timeliner.Timeliner`、`yarascan.YaraScan` 等），`args` 传插件参数 |

## 典型解题顺序（Windows）

`info` → `pstree`/`pslist` 找树里不该出现的进程（父子错位、可疑路径、随机名）→ 对可疑 PID 跑 `cmdline` + `netscan` 看它干了什么、连了谁 → `malfind pid=…` 找注入的代码（`--dump` 导出交给 reverse/后续解析）→ `filescan`/`dumpfiles` 把落地文件抠出来 → `hashdump`/`lsadump` 抓凭据 → `cmdscan`/`consoles` 看操作痕迹 → `printkey` 看 Run 键等持久化。每确认一步 `Case evidence_add`，是题就 `answer_set`。

## 存证与核验

- 确认结论立刻 `Case evidence_add`（命令类记动作+关键行；文件类记 dump 路径，自动哈希）。两条独立来源一致标 `multi_source_verified`（如 pslist + psscan 都见到同一进程）。
- 是题目就 `Case answer_set`，带 validate（md5/sha1/sha256/int/float/regex:）和 evidence。
- 收尾 `Case check` + `Case report`，报告讲清攻击链/时间线，每个结论挂动作和参数、dump 文件哈希。

## 坑

- **Linux/Mac 镜像需要对应内核的 ISF 符号**：没有就 `linux.*` 报 “symbol table requirement”。lovelymem 的 Tools 里有 dwarf2json/符号下载器可生成；先确认符号再钻。
- 镜像格式：raw/lime/dmp/vmem 直接 `-f` 读；混合页/压缩的崩溃转储个别插件会不稳，换 `psscan` 这类扫描式插件。
- `malfind --dump`、`dumpfiles` 的产物在分析目录，是潜在恶意文件，只做静态分析（strings/反汇编），别在本机执行。
- 深度逆向 dump 出来的注入代码、解恶意流量，转 `apk-malware-reverse` / `ctf-forensics`。

## 大赛极速双引擎与扩展工具箱（`$SOLO_TOOL_*` 直调）

- **极速初筛引擎（StarMem）**：面对大内存镜像优先用 `$SOLO_TOOL_STARMEM`（Rust 速度比纯 Python 快一个量级）快速过 `info` / `pslist` / `netscan` / `malfind` / `hashdump` / `cmdline`，疑难插件或深度导出再切 Solo 内置 `Memory`（Volatility 3）或 `$SOLO_TOOL_LOVELYMEM` 交叉印证。
- **内存提取 BitLocker VMK**：磁盘被 BitLocker 加密时直接运行 `& $env:SOLO_TOOL_LOVELYCARVE bitlocker vmks scan "<内存镜像>" --partition-id <N>`。
- **Dump 恶意样本秒判**：对 `malfind --dump` 或 `dumpfiles` 抠出的 PE/DLL/Shellcode，直接调用 `$SOLO_TOOL_DIEC`（查壳）+ `$SOLO_TOOL_CAPA`（识别 ATT&CK 行为）+ `$SOLO_TOOL_FLOSS`（抽隐藏 C2/密钥字符串）+ `$SOLO_TOOL_YARAX`（规则匹配），严禁在本机执行。
