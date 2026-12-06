---
name: ir-triage-containment
label: 应急分诊与遏制（NIST 800-61r3）
description: 遵循 2026 NIST SP 800-61 Rev. 3 × CSF 2.0 开展安全事件现场分诊、易失性证据固定、MITRE ATT&CK 映射、分层止血遏制与业务恢复核验。Use for NIST SP 800-61r3 incident triage, containment planning, blast-radius assessment, and recovery verification.
---

# 应急响应分诊与遏制手册（NIST SP 800-61r3）

## 核心原则
1. **易失证据优先**：内存、网络连接、运行进程、已登录会话、剪贴板与临时目录稍纵即逝，先采集固化再做隔离。
2. **遏制必过审批（HITL）**：任何可能影响线上业务的操作（杀进程、改防火墙、禁用账号、删服务、重启主机）必须先写明影响范围与回滚命令，经人工批准后再执行。
3. **事实与推论分离**：每条结论必须附带原始日志行、文件绝对路径、UTC 时间戳与 SHA-256 哈希；无证据支撑的推断一律标为「待核查」。

## 阶段一：快速分诊与易失现场采集（Detect & Identify）
- **Rust 极速初筛**：
  - 对导出的日志、Web 目录或样本目录先跑 `FastScan(action="ioc")` 秒提公/私网 IP、URL、Email、SHA-256/MD5 与脱敏泄漏密钥；
  - 再跑 `FastScan(action="timeline")` 检出小时级批量写入爆发窗口与 Timestomping 异常（`future_mtime` / `mtime < ctime`）。
- **Windows 活体/离线分诊**：
  - `$SOLO_TOOL_OSQUERY`（SQL 查 `processes` / `process_open_sockets` / `startup_items` / `scheduled_tasks` / `logged_in_users`）；
  - `$SOLO_TOOL_SYSINTERNALS`（`autorunsc.exe -accepteula -a * -c -h -s -v` 一键导出全部持久化签名与哈希）；
  - `$SOLO_TOOL_HAYABUSA` / `$SOLO_TOOL_ZIRCOLITE` 秒扫 EVTX 告警与 Sigma 命中。
- **Linux 活体分诊**：`ps auxf`、`ss -tunap`、`last -F`、`crontab -l`、`systemctl list-timers --all`、`/etc/ld.so.preload`、近 7 天新增可执行文件与 Webshell 排查。

## 阶段二：MITRE ATT&CK × MITRE D3FEND 映射与 CSF 2.0 定级
遵循 **NIST SP 800-61 Rev. 3（CSF 2.0 六大职能：Govern / Identify / Protect / Detect / Respond / Recover）** 与 **CISA Incident Response Playbooks**：
- **ATT&CK 攻击映射**：标注战术 / 技术 ID（如初始访问 `T1190`、命令执行 `T1059.001`、持久化 `T1053.005` / `T1505.003`、凭据访问 `T1003`、横向移动 `T1021`、清空日志 `T1070.001`、勒索 `T1486`、外带 `T1041`）；
- **MITRE D3FEND 防御对策映射**：为每条 ATT&CK 同步给出标准蓝队防御技术（如 `D3-PSA` 进程树分析、`D3-SJA` 计划任务审计、`D3-FA` 静态文件分析、`D3-NI` 网络隔离、`D3-CR` 凭据轮换、`D3-AL` 审计日志保护）；
- **影响面与治理定级（Govern / Identify）**：明确失陷资产级别、受波及账号清单、是否触发合规/管理层通报边界。

## 阶段三：分层遏制与回滚方案（Respond · Containment）
按可逆优先级给出三层方案供人工审批：
1. **网络层（首选可逆）**：边界/主机防火墙精准封禁 C2 IP 与恶意端口，阻断外联并保留排障管理通道；
2. **身份层**：冻结可疑/新建高权账号、吊销泄露的 Token/API Key/SSH `authorized_keys`、强制轮换凭据；
3. **主机与持久化层**：先对可疑文件计算 SHA-256 并备份到隔离目录，再清除计划任务/服务/注册表 Run 键/Webshell/恶意 cron。

## 阶段四：恢复验收与复盘报告（Recover）
- 复查端口、进程、自启动项与业务健康度，确认无二次回连；
- 使用 Solo「导出专业报告 → 应急响应报告」交付带 SHA-256 校验章的正式报告。
