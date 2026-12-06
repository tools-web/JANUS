---
name: dfir-competition
label: 电子取证比武方法论
description: 电子数据取证比武（美亚杯/DFIR）总控方法论：证据链优先、检材定位硬顺序（检索库→只读挂载→镜像挂载→原件）、12 类检材分流路由、比武输出规范 Q<n>｜答案｜思路 与防死磕跳过红线。
---

# 电子取证比武与 DFIR 总控方法论

本技能适用于多检材案件研判、美亚杯 / 电子数据取证比武及应急事件响应（DFIR）。

## 1. 五条取证红线（绝不可违背）

1. **证据链优先**：每条结论必须指向可复核出处（文件路径、数据库表/字段/主键、偏移/行号、`Goldeneyes://` 句柄或命令输出 + SHA-256）。
2. **只读优先、保持原始性**：绝不修改原始检材；任何提取、解密或 WAL 读取都在临时副本或独立工作目录完成。
3. **严禁臆造证据**：未检出就写「未检出」，不确定标「待核/推断」，绝不凭记忆或题目措辞猜答案、补全不存在的日志或哈希。
4. **时间戳标注时区与来源**：明确标出 UTC / UTC+8 / 文件系统时间 / Apple CoreData(+978307200) / FILETIME，不私自混算。
5. **严禁全盘递归扫描**：禁止执行 `Get-ChildItem -Recurse C:\`、`dir /s E:\`、`find / -name …`。

## 2. 检材定位硬顺序（不许跳步）

1. **检材检索库优先**：先调用 `ForensicsIndex(action="list")` / `chain_check` 核查本机 `.solo-index/case-index.db`，用 `evidences` / `search` / `entities` / `timeline` / `cite` 快速命中并取得溯源引用。
   - 若某检材在检索库里的 `record_count` 远小于预期（仅元数据，如 iOS 全量提取或 E01 镜像），立即转入第 2 步或第 3 步。
2. **火眼只读挂载目录**：若存在火眼挂载目录（如 `C:\hlnet\<eid>-<hash>` 或 `ges status --json` 返回的挂载点），直接只读浏览与检索，无需重复挂载。
3. **镜像只读挂载 / Disk 工具**：对 `.E01` / `.dd` / `.raw` / `.vmdk` / `.vhdx` / `.qcow2`：
   - 本机优先用内置 `Disk` 工具（`layout`/`fsstat`/`list`/`cat`/`recover`/`carve`）；
   - 如已在「设置 → 电子取证」配置 `lovelycarve-cli.exe` 并挂载只读盘符，查看 `$SOLO_MOUNTS_FILE` 直接读取盘符。
4. **原始文件按需只读**：最后才按明确路径读取单个原始文件。

## 3. 开场三步（认案 · 认题 · 认时）

- **认案**：确认当前案件目录/编号与检材清单（`eid ↔ 检材名 ↔ 类型`），固定范围，不混案。
- **认题**：把用户给出的全部题目一次性编号 `Q1…Qn`，标出每题对应检材类别，2–3 步能定案的题优先速出，阻塞难题留尾。
- **认时**：确认设备/系统时区（常见 `Asia/Shanghai` / `UTC+8`），后续时间线换算保持统一。

## 4. 七大模块工作流与 24 项工具分流路由

> 面对单一主模块题组（尤其是使用**本地模型**时），优先直接运行对应专项工作流（步数精简、每步上下文小、Case 落盘可续接）；面对 20+ 问的跨检材综合赛题，用本工作流 `dfir-competition` 总控联动。

| 模块 / 检材类别 | 推荐专项工作流 ID | 首选内置工具 & `$SOLO_TOOL_*` 工具箱 | 高频 Writeup 考点 |
| --- | --- | --- | --- |
| **服务器 / Web / 容器 / DB** | `server-forensics` | `Case` / Docker / MySQL / Redis / `$SOLO_TOOL_YARAX` / `$SOLO_TOOL_HAYABUSA` / `$SOLO_TOOL_SEVENZIP` | 环境重构、`overlay2` 恢复、Webshell、数据库字段口径、SSH/RDP 入侵痕迹 |
| **磁盘 / 计算机 / 加密卷** | `disk-forensics` | `Disk` / `$SOLO_TOOL_LOVELYCARVE` / `$SOLO_TOOL_HAYABUSA` / `$SOLO_TOOL_CHAINSAW` / `$SOLO_TOOL_HASHCAT` / `$SOLO_TOOL_JOHN` / `$SOLO_TOOL_EXIFTOOL` | MBR/GPT、`$MFT`/`$UsnJrnl`、已删恢复、BitLocker/VeraCrypt、注册表 USB/LNK/Prefetch |
| **内存镜像取证** | `memory-forensics` | `$SOLO_TOOL_STARMEM` / `Memory`（Vol3）/ `$SOLO_TOOL_LOVELYMEM` / `$SOLO_TOOL_LOVELYCARVE`（VMK）/ `$SOLO_TOOL_FLOSS` / `$SOLO_TOOL_CAPA` | 隐藏进程、外连 C2、注入导出、凭据 hashdump、BitLocker VMK、剪贴板/命令行 |
| **网络流量分析** | `traffic-analysis` | `Pcap` / `$SOLO_TOOL_TSHARK` / `$SOLO_TOOL_LOVELYSPARK` / `$SOLO_TOOL_PYTHON` / `$SOLO_TOOL_YARAX` | 蚁剑/冰蝎/哥斯拉解密、SQLi 盲注、DNS/ICMP 隧道、TLS keylog、USB HID、对象导出 |
| **手机取证（iOS/Android）** | `mobile-forensics` | `ForensicsIndex` / `MobileForensics` / `$SOLO_TOOL_LOVELYCARVE` / `$SOLO_TOOL_SQLITE3` / `$SOLO_TOOL_EXIFTOOL` / `$SOLO_TOOL_ADB` | IMEI Luhn15、微信/WhatsApp/Telegram、SQLite 已删记录、Photos GPS/连续性、Safari |
| **APK 与恶意程序逆向** | `apk-malware-reverse` | `$SOLO_TOOL_DIEC` / `$SOLO_TOOL_JADX` / `$SOLO_TOOL_APKTOOL` / `$SOLO_TOOL_CAPA` / `$SOLO_TOOL_FLOSS` / `$SOLO_TOOL_GHIDRA` / `$SOLO_TOOL_IDA` / `$SOLO_TOOL_YARAX` | 查壳/权限/签名、C2/硬编码密钥、AES/RC4 加密还原、裸聊勒索/远控逻辑、SO 逆向 |
| **数据研判 · 日志与资金** | `data-crypto-forensics` | `ForensicsIndex` / `$SOLO_TOOL_PYTHON` / `$SOLO_TOOL_HAYABUSA` / `$SOLO_TOOL_CHAINSAW` / `$SOLO_TOOL_GES` / `$SOLO_TOOL_SQLITE3` | 脚本算金额/人数/去重口径、USDT/ETH/BTC 资金图谱、EVTX 时间线、跨案实体碰撞 |

## 5. 比武作答格式与防死磕跳过规则

- **逐题一行输出**（简洁可核对，不堆砌废话）：
  `Q<n>｜<明确结论>｜<2~4 个短句：关键命令/库表/字段/路径/行号>`
  - 计数/占比必须用脚本算出并写清口径（如 `分子=__, 分母=__`）；
  - 时间线题可附紧凑小表：`时间｜来源｜事件`；
  - 出处精确到可复核：`JC-01 路径:行号`、`Photos.sqlite Z_PK=14` 或 `Goldeneyes://<案号>/<节点>#<行>`。
- **跳过红线（触发即停，绝不死磕猜答案）**：
  满足以下任一条件直接标记跳过：缺检材/样本/密钥/密码字典穷举未果、同一工具连续报错 2 次、同题试完 2 条以上路径无命中、加密容器无密码。
  格式：`⏭️ Q<n>：跳过：缺 <具体缺失项>`
