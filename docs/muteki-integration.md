# JANUS × Muteki

JANUS 通过 `MutekiBridge` 对接 Muteki 的控制面。适配层保持外部边界，不复制 Muteki 源码。JANUS 负责本机工具、Windows/WSL、取证证据和子 Agent，Muteki 负责可选的多模型调度、共享运行上下文、worker 并行和运行记录。

## 本地启用

在运行 JANUS 的环境中设置以下变量。变量只描述控制面位置和运行上下文，不把模型密钥写入 handoff。

```powershell
$env:MUTEKI_ENABLE = '1'
$env:MUTEKI_BASE_URL = 'http://127.0.0.1:8100'
$env:MUTEKI_WORKSPACE = 'C:\case\muteki-workspace'
$env:MUTEKI_RUN_ID = 'case-2026-01'
```

在 JANUS 中调用 `MutekiBridge` 的 `status` 会探测 `GET /api/health`。调用 `handoff` 会在当前响应中生成 `janus.muteki.handoff/v1` JSON。它包含工作域、worker 角色、共享证据目录、SHA-256、来源记录、并行度、验收条件和破坏性操作审批要求。

## Harness

Harness 中可以把 `MUTEKI_ENABLE`、`MUTEKI_BASE_URL`、`MUTEKI_WORKSPACE`、`MUTEKI_RUN_ID` 做成平台环境变量映射。只有竞赛平台提供的 Muteki 地址才加入放行域名。平台没有 Muteki 时保持为空，JANUS 仍能独立运行。

推荐工作流是先用 `LocalCapabilities`、`WslEnvironment` 和 Muteki handoff 固化环境，再并行侦察、取证或编程分支，最后由 verifier 复核证据后汇报。

## 边界

适配器不内嵌 Muteki 的 AGPL 源码，也不上传凭据。Muteki 作为独立服务运行时，按其项目文档部署并单独维护版本。JANUS 只依赖公开的健康检查路径和本地 handoff 格式，Muteki 未启动时不会阻塞本机模式。

\n