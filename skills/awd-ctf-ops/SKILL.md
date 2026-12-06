---
name: awd-ctf-ops
description: Work · 攻防安全实战手册：面向授权 AWD/AWDP 靶场与应急响应，融合 Gitleaks、ast-grep、Ripgrep、HTTPX、FFUF、Nuclei、Hayabusa、Chainsaw 与 YARA-X 的快速排漏、最小加固与溯源闭环。
---

# 攻防实战 · 加固与应急速查（Work · Security）

**授权铁律**：所有扫描、抓包、修补与验证动作仅限用户明确授权的靶场（CTF / AWD / AWDP）或自有受控系统；绝不扫描范围外主机，绝不破坏正常业务功能，未经明确确认不自动上传补丁或提交平台。

## 1. AWD / AWDP 开场 3 分钟极速摸底
1. **先备份原件**：所有源码/二进制改动先落独立副本或走 `AwdpPatch prepare`，保留原始 SHA-256 与可秒回滚基线。
2. **极速查高危漏洞汇点**：
   - 硬编码凭据 / 弱口令 / 后门密钥：
     ```powershell
     & $env:SOLO_TOOL_GITLEAKS detect --source "<源码目录>" --no-git --redact=false
     ```
   - 危险执行 / SQL 拼接 / 反序列化 / 文件包含：
     ```powershell
     & $env:SOLO_TOOL_RG -n "(eval|assert|system|exec|passthru|shell_exec|unserialize|pickle\.loads|yaml\.load|child_process)" "<源码目录>"
     & $env:SOLO_TOOL_ASTGREP --pattern 'eval($$$)' "<源码目录>"
     ```
   - Webshell / 已知恶意特征快扫：
     ```powershell
     & $env:SOLO_TOOL_YARAX scan "<规则.yar>" "<源码目录>"
     ```
3. **最小热修补原则**：
   - 优先修根因（参数化查询、白名单校验、禁用危险反序列化、修复越权/路径穿越），**禁止**靠粗暴拦截关键字破坏正常业务（AWD/AWDP checker 扣分极惨）。
   - 每修一处立刻跑健康检查（`AwdpPatch verify` 或本地功能回归脚本），确认正常请求 200 且攻击 PoC 被拦截。

## 2. 应急响应与入侵溯源速攻
遇到疑似失陷主机、异常外连或导出日志/内存/流量时，按「**证据固定 → 时间线 → 入口与持久化 → 清除加固**」四步推进：
- **Windows EVTX 极速狩猎**：
  ```powershell
  & $env:SOLO_TOOL_HAYABUSA csv-timeline -d "<EVTX目录>" -o "<timeline.csv>" -p standard --no-wizard
  & $env:SOLO_TOOL_CHAINSAW hunt "<EVTX目录>"
  ```
- **内存与未知样本静态剖析**（严禁运行未知样本）：
  - 进程/网络/注入：`$SOLO_TOOL_STARMEM` 或内置 `Memory` 工具；
  - 样本查壳/能力/隐藏 C2：`$SOLO_TOOL_DIEC` → `$SOLO_TOOL_CAPA` → `$SOLO_TOOL_FLOSS` → `$SOLO_TOOL_YARAX`。
- **流量与外带核验**：使用内置 `Pcap` / `$SOLO_TOOL_TSHARK` 还原攻击源 IP、载荷与落地文件 SHA-256。

## 3. 本地模型 vs 联网模型执行策略
- **本地模型**：每次只盯 1 个高危入口或 1 条攻击链，把已确认证据与排除路径记入 `Case` / Notes，防止上下文膨胀。
- **联网模型**：可先并行排查源码高危汇点与日志/流量告警，再集中复现验证与输出加固方案。
