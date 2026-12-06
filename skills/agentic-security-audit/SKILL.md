---
name: agentic-security-audit
label: Agent & MCP 安全审计（OWASP 2026）
description: 依据 OWASP Top 10 for Agentic Applications (2026: ASI01-ASI10) 与 OWASP MCP Top 10 (MCP01-MCP10)，对 AI Agent 系统、MCP Server、工具权限边界与供应链开展防御性安全审计与加固。Use for auditing AI agents, MCP servers, tool schemas, prompt injection defenses, and sandbox boundaries.
---

# AI Agent & MCP 防御性安全审计手册（OWASP 2026）

> 适用范围：代码仓库、MCP Server 实现、`mcpServers` 配置文件、工具调用链路与多 Agent 编排系统（仅限防御性代码审查、架构加固与用户明确授权的沙箱验证）。

## 一、OWASP Top 10 for Agentic Applications (2026) 核查矩阵
1. **ASI01 · Agent Goal Hijack（目标劫持）**：检查外部文档/网页/工具输出进入上下文前是否与系统指令清晰隔离；关键动作前是否有确定性边界校验而非仅靠 LLM 自觉。
2. **ASI02 · Tool Misuse & Exploitation（工具滥用）**：逐项审计高危工具（Shell / 文件写入 / 数据库 / 网络出站）的参数类型、路径白名单与破坏性操作 HITL 审批门禁。
3. **ASI03 · Identity & Privilege Abuse（权限越界）**：按最小权限核对每个工具与 MCP 的 IAM / Token 作用域，检查跨租户或越权代执风险。
4. **ASI04 · Agentic Supply Chain（供应链投毒）**：检查 `package.json` / `pyproject.toml` / `npx -y` / 外部 Skills 与第三方 MCP 是否锁定版本与哈希（配合 `$SOLO_TOOL_TRIVY` 扫描依赖 CVE）。
5. **ASI05 · Unexpected Code Execution（非预期代码执行）**：检查动态解释器、模板渲染、`eval`/`exec`、`shell: true` 与未转义参数拼接。
6. **ASI06 · Memory & Context Poisoning（记忆与上下文投毒）**：审计长期记忆、RAG 知识库写入入口是否可被不可信文本持久化植入恶意指令。
7. **ASI07 · Insecure Inter-Agent Communication（Agent 间未鉴权通信）**：核查多 Agent 消息传递是否存在伪造、越权提权或跳过父级权限策略的情况。

## 二、OWASP MCP Top 10 重点核查项
- **MCP01（凭据泄露）**：用 `$SOLO_TOOL_GITLEAKS` 与 Solo `FastScan(action="ioc")` 扫描 `mcp.json`、`.env`、日志与错误回显中是否暴露硬编码密钥。
- **MCP02（根目录过度授权）**：检查 Filesystem / DB MCP 是否挂载 `/`、`C:\` 或全库写权限。
- **MCP03（Tool Poisoning 工具投毒）**：审查第三方 MCP 的 `tools/list` 元数据与 JSON Schema 描述，拦截 `<IMPORTANT>` 隐藏指令与不可见 Unicode 控制字符（Solo 已在 `src/mcp-security.js` 开启运行时拦截）。
- **MCP05（命令注入）**：检查 STDIO/HTTP 传输参数拼接与子进程调用是否过滤 `&&`、`|`、`;`、`$()`。
- **MCP07 & MCP09（未鉴权远程端点 & 影子 MCP）**：核查远程 HTTP/SSE MCP 是否强制 HTTPS + Authorization 鉴权，并盘点本机未受控后台 MCP 进程。

## 三、交付标准
每条发现必须给出：`OWASP 编号（ASIxx / MCPxx）+ 文件路径与行号 + 严重级别 + 复现/触发条件 + 最小确定性修复方案`。
