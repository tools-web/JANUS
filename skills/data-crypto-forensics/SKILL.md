---
name: data-crypto-forensics
label: 数据研判 · 日志与虚拟币资金追踪
description: 电子取证大赛中的资金流水清洗与口径统计、USDT/ETH/BTC 虚拟币地址关联、海量 Windows EVTX / Web / SSH 日志时间线重建、多检材跨案碰撞时使用。铁律：所有计数/求和/去重/占比必须写 Python 脚本算出并打印分子分母口径，严禁心算。
---

# 数据研判 · 日志与虚拟币资金追踪

> 原则：**先索引聚合，再脚本精算，最后双源核对。绝不心算金额、人数或占比！**
> 工具链已自动注入：内置 `ForensicsIndex`（`.solo-index` FTS5 + 自动实体抽取）与 `Case` 工具，以及 `$SOLO_TOOL_PYTHON`、`$SOLO_TOOL_HAYABUSA`、`$SOLO_TOOL_CHAINSAW`、`$SOLO_TOOL_SQLITE3`、`$SOLO_TOOL_GES`、`$SOLO_TOOL_LOVELYSPARK`。

## 场景一：多检材快速检索与跨案实体碰撞

1. 先查已有检材检索库：`ForensicsIndex(action="list")`。若目标导出目录尚未建库，先执行 `ForensicsIndex(action="build", target="<目录>")`（只读原件，生成 `.solo-index/case-index.db`）。
2. 一键聚合涉案实体：`ForensicsIndex(action="entities", kind="wallet_trx")` / `wallet_eth` / `wallet_btc` / `phone` / `wxid` / `email` / `ip`（设 `min_evidences=2` 直接找出跨设备重合实体！）。
3. 精确溯源：命中记录后必调 `ForensicsIndex(action="cite", record_id=<id>)` 获取 `Goldeneyes://` 句柄或 `文件:行号`。

## 场景二：资金流水分析与虚拟币追踪（美亚杯 / 长安杯 / FIC 高频大题）

1. **先摸清表结构与口径**（不要上来就 SUM 整列！）：
   - 用 `$SOLO_TOOL_PYTHON` 打印表头、前 5 行、状态列枚举值（`成功`/`失败`/`退款`/`已撤销`/`测试`）、交易方向（`充值`/`提现`/`转入`/`转出`/`返佣`）、去重键（订单号 / 交易哈希 `txid`）、币种与单位（元/分/USDT/TRX）。
2. **脚本精算模板**（所有统计题必须保留脚本与 stdout 进 `Case evidence_add`）：
   - 明确打印：**总行数、去重后行数、筛选条件（如 `status=='成功'`）、分子、分母、精确值与题目要求的小数位**。
   - 若涉及多表关联（如用户表 + 银行流水表 + 后台订单表 + 代理返佣表），务必先查清外键关联关系（UID / 卡号 / 手机号）并做抽样交叉验证。
3. **虚拟币资金流图谱（USDT-TRC20 / ERC20 / BTC）**：
   - 正则 / `ForensicsIndex(entities)` 抽取全部地址：
     - TRON（TRC20）：`T[1-9A-HJ-NP-Za-km-z]{33}`
     - Ethereum（ERC20）：`0x[a-fA-F0-9]{40}`
     - Bitcoin：`(?:bc1|[13])[a-zA-HJ-NP-Z0-9]{25,42}`
   - 按「**受害人充值地址 → 中转/分流地址 → 归集大户地址 → 交易所热钱包 / OTC 提现地址**」梳理有向边，统计各地址入账笔数、总金额、首次/末次活跃时间（统一换算为题目指定时区，常见 UTC+8）。

## 场景三：海量日志与 Windows EVTX 应急时间线

```powershell
# 1. Windows EVTX 目录一键 Sigma 告警 + CSV 时间线（极快，秒级定位入侵链）
& $env:SOLO_TOOL_HAYABUSA csv-timeline -d "<EVTX目录>" -o "<工作目录>\evtx_timeline.csv" -p standard --no-wizard

# 2. Chainsaw 针对性狩猎 EVTX / $MFT / SRUM / Shimcache
& $env:SOLO_TOOL_CHAINSAW search "<关键词或IP>" "<EVTX目录>"
```

### Windows 高频事件 ID 速查
- `4624` / `4625`：登录成功 / 失败（LogonType: `3`=网络/SMB、`10`=RDP、`2`=交互）
- `4778` / `4779`：RDP 会话重连 / 断开
- `4720` / `4732`：新建账户 / 加入管理员组（影子账号/提权）
- `7045` / `4697`：安装新服务（PsExec / 恶意服务持久化）
- `4698`：创建计划任务
- `4104`：PowerShell 脚本块日志（含编码命令）
- `1102` / `104`：审计日志 / 系统日志被清除

### Web / SSH / 数据库日志分析
- 用 `$SOLO_TOOL_PYTHON` 或 `$SOLO_TOOL_LOVELYSPARK` 批量统计 TOP IP、4xx/5xx 爆破峰段、POST 敏感接口（登录/上传/eval/cmd）、状态码 200 的 Webshell 路径，输出紧凑时间线表 `时间(UTC+8)｜来源｜IP/主体｜事件`。

## 核验红线

- **金额/人数/占比必须二次核对**：检查是否存在重复订单、负值退款、测试账号、时间区间闭开边界（`>=` vs `>`）。
- **时间统一时区**：UTC、UTC+8、Unix 秒/毫秒、ISO8601 换算必须在脚本里显式写清并在报告标明。
