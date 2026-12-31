<p align="center"><img src="desktop/assets/icon.png" width="88" alt="JANUS 图标"></p>

<h1 align="center">JANUS Desktop</h1>

<p align="center"><strong>把代码分析、CTF 练习、数字取证和行动复核放在同一个桌面工作台。</strong></p>
<p align="center">
  <a href="https://github.com/tools-web/JANUS/releases/latest"><img src="https://img.shields.io/github/v/release/tools-web/JANUS?label=Latest%20Release&color=10b981&style=flat-square" alt="Latest Release"></a>
  <a href="https://github.com/tools-web/JANUS/releases/latest"><img src="https://img.shields.io/badge/Windows%20x64-JANUS--Setup.exe-2563eb?style=flat-square" alt="Windows Installer"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Non--Commercial-f59e0b?style=flat-square" alt="Non-Commercial License"></a>
</p>
<p align="center">Windows x64 · v2.58.0 源码版 · 作者 <a href="https://github.com/tools-web">tools-web</a></p>

> [!CAUTION]
> **本产品仅供学习交流，禁止商用。严禁用于任何违法行为、未经授权的攻击或测试。**
>
> 本人公开 JANUS 源码与安装包，是为了交流 Agent 的设计与实现，不授权任何人以本人名义开展攻击。**使用者或第三方自行使用、修改、部署或传播本产品所实施的攻击行为，以及由此产生的安全问题，均与本人无关。相关安全事故、数据泄露、财产损失及法律责任，由实际行为人依法承担。** 委托 AI、子 Agent 或第三方工具自动执行，不改变使用者核实授权和监督操作的义务。
>
> 上述声明在适用法律允许的最大范围内有效，不排除依法不得免除的责任。使用前请阅读 [完整免责声明](DISCLAIMER.md)、[非商业使用许可](LICENSE) 和 [安全指南](SECURITY.md)。

[下载与在线更新](#下载安装与在线自动更新) · [核心亮点](#核心能力与近期重点更新) · [界面与功能](#界面与功能) · [模型工具调用体检](docs/model-tool-check.md) · [从源码运行](#从源码运行) · [第一次使用](#第一次使用) · [常见问题](#常见问题) · [更新日志](CHANGELOG.md)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/workbench-light.png">
  <img alt="JANUS 编程工作台。首页同时展示任务收件箱、输入区、最近会话和工作流。" src="docs/images/workbench.png">
</picture>

**v2.58.0 源码版**　打开项目即可继续最近的会话，也可以在任务简报里写清目标和验收条件。任务运行后，展开右侧的验收记录，查看最近四次检查。旧版本的检查会单独标明，某项失败后需重跑对应检查。

[查看窄窗口](docs/images/workbench-compact.png) · [会话与验收](docs/images/session-checks.png) · [性能数据与复测方法](docs/performance-2.58.md) · [完整版本记录](CHANGELOG.md)

我做 JANUS，是想把一次任务里的三个问题放在一起：**让模型做什么、允许它动什么、事后怎么核对它究竟做了什么。** 如果只需要问答，可以不开工具；需要动手时，再选工作目录、模型和权限。任务结束后，除了看回答，还可以回到行动记录核对结果。

---

## 下载安装与在线自动更新

### Windows 离线全量安装包

源码与安装包独立发布。已包含 `JANUS.exe`、`profile` 和 `resources/app/.git` 的开发目录请使用[单目录更新方式](#单目录开发版)，保留本机设置与运行时。

前往 [GitHub Releases](https://github.com/tools-web/JANUS/releases/latest) 下载最新正式版全量离线安装包，支持**首次全新安装**与**覆盖热升级**（保留所有本地配置与会话历史），并自带配套 `Uninstall.exe` 卸载器：

| 文件 | 用途 |
| --- | --- |
| `JANUS-Setup.exe` | Windows x64 统一离线全量安装包（双击安装，或由客户端自动更新调用原地静默升级）。 |
| `JANUS-Setup.exe.sha256` | 官方 SHA-256 校验文件，可用 `Get-FileHash JANUS-Setup.exe -Algorithm SHA256` 核对。 |
| `latest.json` | 在线自动更新清单，包含版本号、SHA-256、文件字节数与更新说明。 |

### 内置在线自动更新（v2.6.64 起开箱即用）

从 **`v2.6.64`** 起，JANUS 默认接入官方更新源 **`tools-web/JANUS`**，无需手动重下安装包：

1. **自动静默检测**：应用启动 8 秒后后台静默检查 GitHub Releases 最新版本（后续每 6 小时自动检测一次），发现新版会在左侧栏底部弹出提醒。
2. **API 限流零中断降级**：当匿名访问 GitHub API 触发 60 次/小时限流（HTTP 403/429）时，客户端自动无缝降级直读 `releases/latest/download/latest.json`，依然保持完整校验。
3. **双重校验 + 一键热升级**：在 **「设置 → 关于与更新」** 点击 **「立即检查更新」→「下载并校验」→「立即升级并重启」**，客户端会在下载后与启动安装前两次核验 **SHA-256、字节大小与 Windows 产品版本**，确认一致后原地静默替换并自动重启至最新版。
4. **自定义镜像源 / 随时关闭**：同样支持填写自建静态服务器 `latest.json` 地址，或在设置中取消勾选「启动时自动检查」/ 清空更新源。

---

## 核心能力与近期重点更新

| 入口 | 用法 |
| --- | --- |
| **工作台** | 用 **Ctrl+K** 搜索会话、命令和模板。最近会话可按本项目、全部或活跃筛选，工作流支持展开与收藏。 |
| **任务收件箱** | 点击首页的待处理、运行中或可恢复计数，直接查看这组任务。按 **F7** 进入[任务看板](docs/task-board.md)。 |
| **运行方案** | 用 **F8** 查看本次任务可用的工具和运行选项。支持[工作流库](docs/workflow-library.md)、[编辑模板](docs/workflow-editor.md)和[草稿比较](docs/workflow-drafts.md)。 |
| **协作** | **Alt+G** 查看架构图，**Alt+T** 打开团队看板，**Alt+J** 回看运行记录。 |
| **验收** | 右侧运行概览同时展示阶段、预算、缓存和工具耗时。检查记录显示时间、类型和所对应的改动。 |
| **个性化** | 按 **Alt+P** 调整外观，按 **F9** 进入专注模式。缩放窗口或切换列表时可以继续编辑草稿。 |
| **本机工具** | [电脑操作](docs/computer-control.md) · [文字识别](docs/desktop-ocr.md) · [小工具](docs/desktop-utilities.md) · [技能管理](docs/skill-library.md) |
| **设置 → 关于与更新** | 按版本或关键词查找历史变更，按需检查项目占用。 |

---

## 界面与功能

| 想做什么 | 在 JANUS 里怎么做 |
| --- | --- |
| 读代码、理解项目 | 从编程工作台进入，先让 Agent 说明入口、依赖和验证思路，再决定是否允许修改。 |
| 分工处理复杂任务 | 用子 Agent 并行拆解线索、互相核验，在右侧「子 Agent」面板实时查看步骤、耗时与一键续跑。 |
| 在授权靶场练习 CTF | 按题目自动分诊与登记看板、顶部实时播报捕获到的候选 Flag、开启防主办方反 AI 陷阱保护；提交前仍需人工核对赛规与结果。 |
| 练习数字取证与应急分析 | 在脱敏副本上分析磁盘/内存/流量/日志，整理时间线与证据链，保留原件与哈希。 |
| 接入已有工具生态 | 按需配置 MCP（如 `ghidra-mcp`、`ida-pro-mcp`、`gdb-mdb-mcp`、`github` 等）、WSL 或浏览器扩展；只信任自己检查过的服务。 |

### 选择模型，或只聊天

在「设置 → 模型服务」配置接口。支持主流云端协议（Anthropic / OpenAI 兼容等），也可以连接本机 Ollama、LM Studio 等本地服务。模型、算力和 API 额度由使用者自行准备。**在本机运行桌面程序，不代表请求不会离开本机。**

![模型服务设置：选择服务和协议](docs/images/providers.png)

如果只是想读一段代码或解释一段脱敏日志，建议先用独立的「模型直聊」。这个窗口不调用 Agent 工具，但会把你发送的内容交给所选模型服务。

<details>
<summary>查看模型直聊截图</summary>

![模型直聊的连接设置、上下文选项与输入区](docs/images/text-chat.png)

</details>

### 先看权限，再发任务

**主工作台能够实际读写文件、运行命令并发出网络请求。** 新建本机交互会话默认使用「命令直行」。如需逐次核对普通命令，请在「设置 → 常规」选择「询问权限」。已有配置、旧会话和工作流可能使用不同模式，每次发送前请确认输入框旁的实际状态。只想看方案时选「计划模式」；只想问答时用独立直聊。

![常规设置中的默认权限模式、危险命令确认和项目外写入确认选项](docs/images/permissions.png)

### 回看实际操作

从「设置 → 行动复核」查看记录，或单独打开只读复核窗口。可按时间、工具、会话和结果筛选，检查本地账本一致性，导出前先做脱敏。**本地一致性检查不是第三方存证，也不能证明每一步都正确。**

![行动复核：筛选、行动时间线、账本一致性与 CSV 导出](docs/images/review-only.png)

---

## 从源码运行

### 单目录开发版

如果已有完整的 JANUS 文件夹，直接启动 `JANUS.exe`。代码仓库位于 `resources/app`，用户资料存放在仓库外的 `profile`。请整体移动 JANUS 文件夹。在 PowerShell 中从 `JANUS.exe` 所在目录运行以下命令可以核对当前版本和用量。已有运行时和依赖的目录无需重复安装 Electron。

```powershell
Set-Location -LiteralPath .\resources\app
git status --short --branch
npm run verify
```

`npm run size` 按十进制 1 GB 计算整个目录，包括 Git 历史、依赖、缓存和本机资料。超过上限会返回失败，检查过程不会删除文件。[了解验证和存储规则](docs/performance-2.58.md)

### 新建源码环境

使用 Windows PowerShell、**Node.js 24**、npm 和 Git，在独立的源码目录内安装依赖和桌面运行时。

```powershell
git clone https://github.com/tools-web/JANUS.git
Set-Location -LiteralPath JANUS
npm ci
npm install --no-save electron@44.5.1
npm run verify
npm start
```

只需要其中一个独立窗口时，可用下面的命令代替 `npm start`：

```powershell
npm start -- --text-chat     # 模型直聊，不调用 Agent 工具
npm start -- --review-only   # 只读复核，不启动模型任务
```

仓库源码不附带模型权重、个人配置、API 密钥、预编译加速器或外部取证工具链；部分内部目录和配置沿用历史名称 `solo`。更多开发说明见 [源码结构与运行说明](docs/DEVELOPMENT.md)。

---

## 第一次使用

1. **建一个空的练习目录。** 只放一份不含隐私的示例文件，不要直接选择用户主目录、生产项目或原始检材。
2. **核对模型地址和权限。** 先确认请求发给谁，再填密钥。选择「计划模式」或「询问权限」，不需要的联网、浏览器、电脑控制和 MCP 保持关闭，并设置预算避免长任务持续计费。
3. **从一个能亲自核对的小任务开始。** 例如，把下面这段话发给 Agent：

   > 只阅读练习目录里的 README.md。用三句话说明项目用途，每句话附原文依据。不要修改文件、执行命令、联网或调用外部服务。找不到依据就明确说不知道。

4. **核对结果。** 对照原文和行动记录；如果出现预期外的工具请求，拒绝并检查目标与权限。文字要求不能代替系统隔离或权限设置。

> [!WARNING]
> **授权必须来自对目标有权授权的人。** 只在自有实验环境或已明确获准的范围内学习。参赛不等于可以测试赛事平台、其他队伍或第三方服务。发现越界、误操作或凭据泄露，立即停止任务，核查后台进程，撤销相关权限并通知受影响方。不要把未经脱敏的记录发到公开 Issue。

---

## 常见问题

**可以商用、接单、放进公司业务或做成收费服务吗？**

不可以。本次许可仅供学习交流。改名、二次开发、套壳、免费引流或不单独收费都不改变限制。任何超出许可的用途均须事先取得相应权利人的明确书面授权。

**能 Fork 或分享修改版吗？**

可以在 [许可](LICENSE) 范围内用于非商业学习交流。保留署名、许可、风险提示和第三方声明，标明修改内容，不得冒充官方版本。第三方组件按各自许可处理。由于禁止商用，本项目属于**源码公开（Source Available）**，不是允许自由商用的标准开源项目。

**AI 自己执行的操作由谁负责？**

使用者负责选择目标、配置权限、审查输出和监督执行。作者未因发布源码或安装包而批准任何具体行动。责任边界见 [免责声明](DISCLAIMER.md)。

**在线更新下载失败或校验不通过怎么办？**

客户端拒绝安装任何未通过 SHA-256 或 Windows 产品版本校验的文件；若网络访问 GitHub 不稳定，可在「设置 → 代理」配置系统/HTTP 代理，或在「设置 → 关于与更新」重新点击检查更新，也可直接前往 [Releases 页面](https://github.com/tools-web/JANUS/releases/latest) 手动下载并核对 `.sha256` 文件。

**发现问题怎么反馈？**

普通问题请附版本号、最小复现步骤和脱敏后的现象提交 Issue。涉及安全漏洞、凭据或个人数据时，请先看 [安全报告流程](SECURITY.md)，不要公开敏感细节。

---

**作者：** [tools-web](https://github.com/tools-web) · [Releases 下载](https://github.com/tools-web/JANUS/releases/latest) · [更新日志](CHANGELOG.md) · [贡献说明](CONTRIBUTING.md) · [第三方声明](THIRD_PARTY_NOTICES.md) · [非商业使用许可](LICENSE)
