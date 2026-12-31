<p align="center"><img src="desktop/assets/icon.png" width="84" alt="JANUS"></p>
<h1 align="center">JANUS Desktop</h1>

<p align="center"><strong>给队员分派任务，沿依赖图追踪交付，用运行记录核对验收结果。</strong></p>
<p align="center">
  <a href="https://github.com/tools-web/JANUS/releases/download/v2.61.0/JANUS-Setup.exe"><strong>下载 Windows x64 安装程序</strong></a> ·
  <a href="https://github.com/tools-web/JANUS/releases/tag/v2.61.0">v2.61.0 发布说明</a> ·
  <a href="docs/performance-2.61.md">性能与复测</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>
<p align="center">Windows x64 · 非商业学习交流 · <a href="https://github.com/tools-web">tools-web</a></p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/map-261-light.png">
  <img src="docs/images/map-261.png" alt="JANUS 2.61.0 协作图。T2 依赖已完成的 T1，通过后能解锁 T5，T6 还在等待 T3。">
</picture>

**批准 T2 后，谁能继续工作？** 在这个列表渲染示例中，T5 可以开始。T6 还在等 T3，所以连线是虚线。点击 T6 就能追到缺少的前置任务，点「交接复核」可以核对当前交付的文件和检查结果。截图来自 Windows 安装版中的离线演示项目。

[安装与更新](#安装与更新) · [第一次使用](#第一次使用) · [协作图](#协作图) · [交接复核](#交接复核) · [运行时架构](#运行时架构) · [连接 GitHub](#连接-github) · [插件市场](#插件市场) · [从 GitHub 选装技能](#从-github-选装技能) · [团队工作台](#团队工作台) · [从源码运行](#从源码运行) · [常见问题](#常见问题)

> [!CAUTION]
> **本产品仅供学习交流，禁止商用。严禁用于任何违法行为、未经授权的攻击或测试。**
>
> 本人公开 JANUS 源码与安装包，是为了交流 Agent 的设计与实现，不授权任何人以本人名义开展攻击。**使用者或第三方自行使用、修改、部署或传播本产品所实施的攻击行为，以及由此产生的安全问题，均与本人无关。相关安全事故、数据泄露、财产损失及法律责任，由实际行为人依法承担。** 委托 AI、子 Agent 或第三方工具自动执行，不改变使用者核实授权和监督操作的义务。
>
> 上述声明在适用法律允许的最大范围内有效，不排除依法不得免除的责任。使用前请阅读 [完整免责声明](DISCLAIMER.md)、[非商业使用许可](LICENSE) 和 [安全指南](SECURITY.md)。

## 安装与更新

| 文件 | 用途 |
| --- | --- |
| [JANUS-Setup.exe](https://github.com/tools-web/JANUS/releases/download/v2.61.0/JANUS-Setup.exe) | Windows x64 全量安装程序，含桌面运行时与卸载程序。首次安装可直接使用。 |
| [JANUS-Setup.exe.sha256](https://github.com/tools-web/JANUS/releases/download/v2.61.0/JANUS-Setup.exe.sha256) | 对照 `Get-FileHash .\JANUS-Setup.exe -Algorithm SHA256` 的输出检查下载是否完整。 |
| [latest.json](https://github.com/tools-web/JANUS/releases/download/v2.61.0/latest.json) | 客户端使用的版本、文件大小、摘要和更新说明。 |

**已有安装版**可在「设置 → 关于与更新」选择「立即检查更新」，再选择「下载并校验」和「立即升级并重启」。更新源为 `tools-web/JANUS`。客户端会读取 [GitHub 最新发布](https://github.com/tools-web/JANUS/releases/latest)，遇到 API 限流时可回退到更新清单。自动检查可以在同一页关闭。

**已有单目录开发版**若包含 `resources/app/.git`，请使用[单目录开发版说明](#单目录开发版)保留本机资料和 Git 工作区。[v2.58.0](https://github.com/tools-web/JANUS/releases/tag/v2.58.0) 是源码发布，已在 2.60.0 安装版上验证覆盖升级，模拟会话、偏好和笔记均保留。

> [!NOTE]
> 本次 Windows 安装包面向通用编程和研究，未附带私人配置、模型权重、私有知识库、专用攻防工具或密码求解组件。源码和历史记录可包含其他模块。安装包未做 Windows 代码签名，请核对下载来源和摘要。

## 第一次使用

1. 在「设置 → 模型服务」选择服务和协议，确认请求地址再填入密钥。可以使用兼容的云端接口或已启动的本地模型服务。
2. 选择一个只含示例文件的工作目录，在「设置 → 常规」确认权限模式。第一次使用建议选择「询问权限」。主工作台能读写文件、运行命令和访问网络。
3. 先试一个能逐项核对的任务。完成后展开右侧运行概览，查看修改之后的检查结果。

> 读项目里的 README 和测试目录，找出两条尚未被测试覆盖的使用说明。列出依据和建议用例，先不要改动文件。

<details>
<summary>工作台、模型服务、权限和行动复核截图</summary>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/workbench-light.png">
  <img src="docs/images/workbench.png" alt="工作台的任务收件箱、项目输入区与最近会话">
</picture>

[窄窗口首页](docs/images/workbench-compact.png) · [模型服务](docs/images/providers.png) · [模型直聊](docs/images/text-chat.png) · [权限设置](docs/images/permissions.png) · [会话验收](docs/images/checks-261.png) · [只读复核](docs/images/review-only.png)

「模型直聊」只发送你提交给模型的内容。需要核对实际操作时，进入「设置 → 行动复核」按时间、工具和结果筛选。导出前请脱敏。

</details>

## 协作图

按 `Alt+T` 选择「协作图」，或用 `Ctrl+K` 搜索。也可以直接输入 `/team map`。

1. **找到任务。** 用编号、文件名或队员名搜索，在「关键路径」和「待处理」之间切换。按 `↑` `↓` 浏览结果。
2. **追踪依赖。** 中间是当前任务，两边是上游和下游。实线表示前置条件已满足，或当前任务通过即可解锁。虚线表示还有依赖未完成。相邻任务较多时可以翻页。
3. **决定下一步。** 点「定位任务」回到看板操作，或打开交接复核。窄窗口保留列表和详情，见[窄窗协作图](docs/images/map-261-compact.png)。

创建或编辑任务时，可以把 **测试、类型检查、代码规范、构建** 设为必验项。下方是可以直接交给队长的示例。

> 把列表渲染和键盘导航分给不同队员，写清各自要修改的文件。两项都需要通过测试和类型检查。让复核员在两项交付后一起验证滚动位置和焦点顺序。

<details>
<summary>查看任务编辑器和交接记录</summary>

![编辑任务时选择必验项](docs/images/required-261.png)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/deliveries-261-light.png">
  <img src="docs/images/deliveries-261.png" alt="交接复核按状态筛选，右侧显示检查记录、文件和依赖。">
</picture>

</details>

## 交接复核

在会话里按 `Alt+T` 选择 **交接复核**，也可按 `Ctrl+K` 搜索「交接复核」或输入 `/team review`。左侧列表按状态、任务编号、队员或交付文件筛选。按 `↑` `↓` 切换记录，复核意见跟随当前交付版本。人工放行会记录复核人和依据，同时保留原来的检查缺口。窄窗口可在[列表与详情](docs/images/deliveries-261-compact.png)之间往返。

1. **看检查结果。** 图中 T3 的必验项是测试，队员只交付了代码规范检查记录。JANUS 标出「缺少测试」，你可以写明原因退回，或在独立核验后填写人工复核依据。
2. **看文件和依赖。** 核实改动是否覆盖任务要求，再看哪些后续任务仍有其他前置条件。队员在同一工作目录继续修改时，较早的检查会失效。
3. **通过或退回。** 交付人不能自行复核通过。遇到新版本或团队已经解散时，旧窗口无法提交原决定。点击「下一项待复核」继续，或在右侧运行概览查看最近的分项检查。

<details>
<summary>查看 T3 的检查缺口和复核表单</summary>

![T3 只记录了代码规范检查，缺少测试。填写复核依据前，确认通过按钮保持禁用。](docs/images/review-261.png)

</details>

## 运行时架构

按 `Alt+G` 打开架构工作台。选择「验证与交接」，查看哪些检查仍对当前修改有效。用方向键切换节点，右侧的方案和下方的预算、记忆、动作分布会留在原位。点击「刷新」获取最新记录。图中用离线样例展示检查过期和预算曲线。

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/studio-261-light.png">
  <img src="docs/images/studio-261.png" alt="运行时架构的九个节点。右侧显示本次测试和类型检查通过，上一版代码规范检查已过期。">
</picture>

**验收期间文件又变了怎么办？** 同一工作目录的其他队员继续编辑后，先前通过的检查可能已经过期。目标如果在验收过程中遇到修改，会显示「待重新验收」。等改动稳定后，点击目标栏重新确认并保存。同一目标被同时唤醒时只执行一次检查。

## 连接 GitHub

1. 安装 [GitHub CLI](https://cli.github.com/)，在终端执行 [`gh auth login`](https://cli.github.com/manual/gh_auth_login)。如果已经登录，可以跳过这一步。
2. 打开 **设置 → MCP 插件 → GitHub 仓库**，填写 `tools-web/JANUS` 或完整仓库主页网址，点击「验证并连接」。
3. 核对仓库名和可见性后确认绑定。可以试问「这个仓库最近发布了哪些版本？请对照最近提交列出待核对的变化」。

内置 `github-local` 复用 [GitHub CLI 的登录](https://cli.github.com/manual/gh_api)。它只查询已绑定仓库的概况、开放 Issue、开放 PR、近期提交和发布记录。绑定适用于启用了该插件的会话，查询结果可能发送给所选模型服务。需要切换或断开时回到同一页操作。

原有 [GitHub 官方 MCP](https://github.com/github/github-mcp-server) 仍可单独添加。它使用独立授权，操作范围取决于权限设置。请勿在聊天、Issue 或公开配置中粘贴令牌。

## 插件市场

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/plugins-259-light.png">
  <img src="docs/images/plugins-259.png" alt="MCP 插件市场。顶部连接 GitHub，下方提供搜索、接入方式筛选、联网查找和导入 JSON。">
</picture>

- **本地推荐**支持关键词和接入方式筛选，包含 [Microsoft Learn](https://learn.microsoft.com/en-us/training/support/mcp)、[DeepWiki](https://docs.devin.ai/work-with-devin/deepwiki-mcp) 等。测试或添加推荐项前，请核对命令、远程地址与授权。
- **联网查找**只在点击时把当前关键词发给 [MCP 官方注册表](https://registry.modelcontextprotocol.io/)。目录仅提供元数据。核对发布者和服务地址后选择「预览导入」。还可在 [GitHub MCP 目录](https://github.com/mcp) 浏览项目。
- **导入 JSON**支持 `mcpServers`、`servers` 及含单个远程地址的 [server.json](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/registry/remote-servers.mdx)。一次最多 20 个 HTTPS 服务，整批遇到同名项会停止。导入后到「我的插件」逐项启用。密钥、额外请求头和本机命令请在手动添加页单独配置。

<details>
<summary>可导入的 Microsoft Learn 示例</summary>

```json
{
  "mcpServers": {
    "learn-docs": {
      "type": "http",
      "url": "https://learn.microsoft.com/api/mcp"
    }
  }
}
```

</details>

## 从 GitHub 选装技能

MCP 插件提供工具，Skill 提供完成任务的方法。以 [pstack](https://github.com/backnotprop/pstack) 为例，可以只选你需要的工程技能。

1. 打开 **设置 → Skills → 从 GitHub 安装**，点「pstack」填入仓库目录，再点「浏览技能」。默认匿名读取公开仓库。遇到限流时，可勾选「使用本机 gh」重试。
2. 搜索 `principle-`，勾选 `principle-experience-first` 和 `principle-prove-it-works`。换筛选词会保留选择。「仅看已选」可以核对完整名单。
3. 点「预览安装」，核对固定提交、技能名称、脚本和同名覆盖提示。确认后安装到个人技能库，供所有项目使用。安装时不会执行脚本。
4. 在会话中输入 `/principle-prove-it-works 验证这次改动是否修复了问题`。标注「仅手动」的技能支持 `/名称` 和 `$名称`，不会进入模型自动选择列表。

![从 pstack 目录筛选工程技能，查看所选数量后再预览安装](docs/images/skills-259.png)

一次最多选择 50 项，每项最多 300 个文件、20 MiB。超限项会单独标示。示例仓库[本次验证的版本](https://github.com/backnotprop/pstack/tree/dc8edf6e5e0dcff3bfd5ab6e4390916df0ad0c44/skills)有 60 个顶层技能，其中 `statechart` 有 499 个文件，超过单项上限。示例链接只填入地址，不会自动安装。

## 团队工作台

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/team-261-light.png">
  <img src="docs/images/team-261.png" alt="团队看板的四层依赖图和文件占用提示，下面保留待执行、执行中、交叉复核、已完成与受阻四列。">
</picture>

看板示例中，T2 和 T3 都要修改 `src/list.ts`。本轮先安排高优先级的 T2，T3 等待文件释放。队长一次最多派发 16 项，更多可执行任务会保留在看板里。选择「连续派发」可在设定的波次上限内继续，遇到需要复核的阻塞时先处理交付。单槽本机模型顺序执行。

| 想查看什么 | 操作 |
| --- | --- |
| 哪些任务可以同时执行 | 按 `Alt+T`，选择「可派发」。在依赖图中点击节点，或按任务、队员和文件筛选。 |
| 为什么任务在等待 | 查看依赖和文件占用说明。路径判断只覆盖任务声明的文件。 |
| 如何调整队员 | 在「队员与邮箱」选择模型和思考力度。每个队员有独立的对话草稿。 |
| 哪些结果仍需确认 | 在「交叉复核」点击「查看交接」，按文件或队员查看[具体依据](#交接复核)。 |
| 时间花在哪了 | 按 `Alt+J`，查看工具累计耗时和错误率，筛选失败记录，或向前翻页。 |
| 如何追踪下游依赖 | 在[协作图](#协作图)里点击相邻任务，查看还要等谁。 |
| 如何查看架构关系 | 按 `Alt+G` 打开[运行时架构](#运行时架构)，选择节点查看记录。 |

[窄窗口看板](docs/images/team-261-compact.png) · [队员与邮箱](docs/images/roster-261.png) · [轨迹与耗时](docs/images/trajectory-261.png) · [模型工具调用体检](docs/model-tool-check.md)

与 2.60.0 对照，512 项任务板上 32 项认领与交付的写盘中位耗时从 **136.89 ms 降到 24.87 ms**，重载多 1.09 ms。架构工作台连续切换九个节点从 **30.8 ms 降到 14.9 ms**，任务板刷新多 1.0 ms。五轮离线测试均未计入云端推理。[查看性能数据、内存开销与复测命令](docs/performance-2.61.md)。

## 从源码运行

### 单目录开发版

如果已有完整的 JANUS 文件夹，直接启动 `JANUS.exe`。代码仓库位于 `resources/app`，用户资料存放在仓库外的 `profile`。请整体移动 JANUS 文件夹。在 PowerShell 中从 `JANUS.exe` 所在目录运行以下命令可以核对当前版本和用量。已有运行时和依赖的目录无需重复安装 Electron。

```powershell
Set-Location -LiteralPath .\resources\app
git status --short --branch
npm run verify
npm run bench:team
```

`npm run size` 按十进制 1 GB 计算整个目录，包括 Git 历史、依赖、缓存和本机资料。超过上限会返回失败，检查过程不会删除文件。[了解验证和存储规则](docs/performance-2.61.md)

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

以下两个启动参数分别打开模型直聊和只读复核窗口。

```powershell
npm start -- --text-chat     # 模型直聊，不调用 Agent 工具
npm start -- --review-only   # 只读复核，不启动模型任务
```

仓库源码不附带模型权重、个人配置、API 密钥、预编译加速器或外部工具链。部分内部目录和配置沿用历史名称 `solo`。更多开发说明见 [源码结构与运行说明](docs/DEVELOPMENT.md)。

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

**作者** [tools-web](https://github.com/tools-web) · [Releases 下载](https://github.com/tools-web/JANUS/releases/latest) · [更新日志](CHANGELOG.md) · [贡献说明](CONTRIBUTING.md) · [第三方声明](THIRD_PARTY_NOTICES.md) · [非商业使用许可](LICENSE)
