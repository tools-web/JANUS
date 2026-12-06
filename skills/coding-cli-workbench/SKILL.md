---
name: coding-cli-workbench
description: Work · 编程开发 CLI 工具链速查：结合 Ripgrep、fd、ast-grep、Ruff、uv、Git、GitHub CLI、Node 与 Docker 做极速代码定位、AST 结构化重构、静态质量与密钥审计；同时适配本地模型与联网模型。
---

# 编程开发 CLI 工作台（Work · Coding）

适用场景：大型仓库精准定位、重构调用点核验、Python/JS 静态检查、PR/Issue 协同、代码安全自检与容器复现。所有工具路径已自动通过 `$SOLO_TOOL_*` 注入本机 Shell（未设置时可回退至 `PATH` 命令）。

## 1. 极速定位（本地模型省上下文铁律）
严禁无过滤整仓遍历或一次读完整份大文件，优先用 Rust CLI 缩到具体文件与行号：
- **找文件**（自动忽略 `.git`/`node_modules`/构建产物）：
  ```powershell
  & $env:SOLO_TOOL_FD "<关键词或扩展名>" "<目录>"
  ```
- **搜符号 / 定义 / 引用**：
  ```powershell
  & $env:SOLO_TOOL_RG -n --max-count 30 "<正则>" "<目录>"
  ```
- **查历史变更溯源**（谁什么时候改坏的）：
  ```powershell
  & $env:SOLO_TOOL_GIT log -n 10 --oneline -- "<文件>"
  & $env:SOLO_TOOL_GIT log -S "<符号>" --oneline -n 10
  ```

## 2. AST 结构化检索与安全重构（`ast-grep`）
重命名接口、查所有调用点、排查危险函数调用（不被注释和字符串误伤）：
```powershell
# 例：查找 JS/TS 里所有 eval(...) 或 innerHTML 赋值
& $env:SOLO_TOOL_ASTGREP --pattern 'eval($$$ARGS)' "<目录>"
& $env:SOLO_TOOL_ASTGREP --pattern '$EL.innerHTML = $VAL' "<目录>"
# 查找 Python 中所有 subprocess(..., shell=True)
& $env:SOLO_TOOL_ASTGREP --lang python --pattern 'subprocess.$FN($$$, shell=True, $$$)' "<目录>"
```
改完后务必再用 `$SOLO_TOOL_RG` 核验残留旧符号，并运行项目原有单元测试。

## 3. 静态质量、依赖与密钥门禁
- **Python 毫秒级 Lint / 格式核验**（不擅自自动修改未涉改动文件）：
  ```powershell
  & $env:SOLO_TOOL_RUFF check "<改动文件或目录>"
  ```
- **Python 隔离运行与依赖环境**：
  ```powershell
  & $env:SOLO_TOOL_UV run pytest -q
  ```
- **密钥与硬编码凭据防泄漏自检**（提交 / 发布前必跑）：
  ```powershell
  & $env:SOLO_TOOL_GITLEAKS detect --source "<目录>" --no-git --redact
  ```
- **Node 轻量原生单测**：
  ```powershell
  & $env:SOLO_TOOL_NODE --test "<测试文件>"
  ```

## 4. GitHub 协作与容器复现
- **PR / CI 日志快速拉取**（只读查询，推送/发 PR 前须确认）：
  ```powershell
  & $env:SOLO_TOOL_GH pr status
  & $env:SOLO_TOOL_GH run list --limit 5
  ```
- **容器隔离复现**：使用 `$SOLO_TOOL_DOCKER` 查看 `ps` / `logs` / `compose` 状态，只读诊断优先，绝不误删用户卷或镜像。

## 5. 本地模型 vs 联网模型执行节奏
- **本地模型**：严格「先 `fd`/`rg` 锁 3–5 处目标 → 只读目标行范围 → 一次改一个模块 → 立刻跑对应单测」。
- **联网模型**：可先并行核查架构、调用点与测试基线，再统一收束做最小修改与全量回归。
