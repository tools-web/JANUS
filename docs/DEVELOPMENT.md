# 运行与源码导览

本目录对应 JANUS Desktop 2.61.0 源码版。先读 [用途与责任声明](../DISCLAIMER.md)。开发和复测环境使用 Windows、Node.js 24、npm 和 Electron 44.5.1。若使用单目录开发版，请在 `resources/app` 中修改代码，从上两级目录启动 `JANUS.exe`。

[2.61.0 性能对比和验证方法](performance-2.61.md)包含基准数据、UI 预览和复测命令。日常更新可运行 `npm run verify`。用 `npm run bench:team` 测量任务交接、共享笔记和历史记录索引，用 `npm run ui:check -- --dark --deliveries` 验证完整复核流程。只检查整个目录的占用时，运行 `npm run size` 或打开「设置 → 关于与更新 → 检查目录体积」。

团队调度从 [team-plan.js](../src/team-plan.js) 进入，子智能体并发队列见 [subagent-slots.js](../src/subagent-slots.js)。[插件市场](../desktop/renderer/src/mcp-market.js)与[清单解析](../desktop/renderer/src/mcp-import.js)分开维护。新插件或 UI 改动请复测窄窗口、两种主题和无账号场景。应用目录体积按十进制 1 GB 验收，安装包在开发目录之外构建。

[GitHub 技能导入](../src/skillinstall.js)按提交建立目录索引，预览时才读取所选定义。桌面进程保留本次预览，界面只提交一次性确认编号。重新浏览或更换预览会使旧编号失效。[运行时](../src/runtime.js)分开维护用户可点名的全部技能与允许模型调用的子集。热加载后，两者都会更新。

## 2.61.0 协作与验收

| 要调整的行为 | 代码入口 | 回归依据 |
| --- | --- | --- |
| 任务派发、交付、独立复核 | [AgentTeam](../src/agent-team.js) 和 [AgentTeam 工具](../src/tools/agent-team.js) | [任务与恢复测试](../test/runtime-team.test.mjs) |
| 工作目录发生修改后让旧证据失效 | [检查记录](../src/spec-oracle.js) 和 [目标验收](../src/goal.js) | [运行时测试](../test/runtime-harness.test.mjs) |
| 统一请求、超时和重试时的限额信息 | [模型请求](../src/providers/model-request.js) 和 [消息缓存](../src/prompt-cache-guard.js) | [离线响应测试](../test/runtime-transport.test.mjs) |
| 协作图、交付列表和任务定位 | [共享列表](../desktop/renderer/src/team-explorer.js)、[关系索引](../desktop/renderer/src/team-board-model.js)和[任务连线](../desktop/renderer/src/team-map.js) | [交接操作](../scripts/smoke-deliveries.cjs) |
| 运行时架构、检查状态与预算 | [架构工作台](../desktop/renderer/src/arch-studio-modal.js)和[工作流状态](../desktop/renderer/src/workflow-status.js) | [架构和运行卡片](../scripts/smoke-studio.cjs) |

**必验项。** 模型调用 AgentTeam 时使用 `required_checks`。内部任务使用 `requiredChecks`，可选值由[同一份列表](../desktop/renderer/src/checks.js)定义。检查通过后再次编辑会让旧证据失效。同一目录的父子会话只共享修改计数，各自保留检查记录和文件归属。人工放行会留下复核意见和原先的检查缺口。

**恢复。** [任务存储](../src/team-store.js)按一个会话一个写入者设计。少于 64 项的任务板直接写入完整快照。更大的任务板把认领、提交、复核等单项变更追加到旁边的 `.json.changes`，结构变化或达到 64 条、128 KiB 上限时换用新快照。恢复时校对快照标识和记录顺序，只接受有换行结尾的完整记录。迁移用户数据时请先退出应用，并将两个文件一起迁移。旧版本只读完整快照，回退版本前请保留增量文件。

**源码接口。** `buildWaveDispatchPrompt()` 返回 `readyCount` 表示就绪总数。`dispatchIds` 是本轮实际派发的编号，需要整个队列时读 `snapshot().readyTaskIds`。桌面与 CLI 共用 [目标命令解析](../desktop/renderer/src/goal-command.js)。目标推进由 [Agent.pursueGoal](../src/agent.js) 驱动，已移除没有调用方的 `createPersistentGoalController` 及其配套导出。

## 从干净配置开始

在普通用户的独立练习环境里按 [首页](../README.md) 安装。若要与已有配置分开，可在新的 PowerShell 窗口中进入项目目录后执行：

```powershell
$lab = Join-Path $env:LOCALAPPDATA ("JANUS-Lab-" + [guid]::NewGuid().ToString("N"))
$env:SOLO_HOME = Join-Path $lab "home"
$env:SOLO_PREVIEW_PROFILE = "1"
npm start -- "--user-data-dir=$lab\chromium"
```

这只分开应用资料和浏览器配置，**不是沙箱**，不会阻止读取当前用户有权访问的文件或环境变量。请另选练习目录，检查已有环境变量、网络和工具权限。不要提交生成的资料目录。

## 从哪里读代码

| 路径 | 内容 |
| --- | --- |
| [desktop/main](../desktop/main/) | Electron 启动、会话、设置、调度和窗口 |
| [desktop/renderer](../desktop/renderer/) | 工作台、模型直聊与行动复核界面 |
| [src](../src/) | Agent 运行、模型适配、权限、工具和审计 |
| [skills](../skills/) 与 [mcp](../mcp/) | 技能说明及 MCP 服务实现 |
| [chrome-extension](../chrome-extension/) | 可选浏览器扩展，需要手动配对 |
| [native/solo-accel](../native/solo-accel/) | 可选 Rust 加速器源码与构建脚本 |
| [test](../test/) | 本次选入的回归测试 |

在新建的纯源码环境里，`npm ci` 按锁文件安装应用依赖，`npm install --no-save electron@44.5.1` 单独安装桌面运行时。若重新执行 `npm ci`，请重新安装 Electron。首次下载运行时失败时，检查网络与 npm 输出，必要时运行 `npx install-electron --no`。不要关闭证书校验。

外部分析工具、WSL、浏览器扩展和 Rust 加速器按需准备，不是打开直聊所必需的。源码仓库不含原 Windows 安装器工程的完整发布环境，不能据此推断可逐字节重建安装包。应用中的历史更新记录可能描述未随本仓库分发的组件。

## 工作区与语言选型

- **首页**：输入框一直由窗口持有，列表更新不替换编辑节点。下方按项目和状态筛选最近会话，进行中优先展示待回应项。工作流可切换收藏；收起两列只改变显示，不停止任务。分栏按组件宽度重排，窄栏通过「更多」访问辅助操作。
- **Ctrl + K**：Alt + 1 到 4 分别切换全部、会话、操作、工作流。切换项目后丢弃过期的会话查询结果。**F8 → MCP** 只呈现注册状态快照，未连接的服务不一定能列出工具，刷新不会主动连接。
- **运行状态**：等待用户输入和本轮结束分开处理。工作流确认弹窗记录会话、运行批次、阶段和步骤，确认时重新比较。界面显示的结果不作为授权依据。

### 为什么保留 Electron、Node.js 和原生 JavaScript

当前问题集中在启动依赖、跨组件状态和重复绘制。改写桌面宿主或整体换框架并不能自动解决这些问题，还需要重新对接窗口、IPC 和 Windows 安装更新流程。这一版保留原生 ES 模块，把状态计算与 DOM 操作拆开。Rust 仍是可选加速层；是否迁移更多计算，应由后续性能采样决定。

| 入口 | 边界 |
| --- | --- |
| [start-workspace.js](../desktop/renderer/src/start-workspace.js) / [start-model.js](../desktop/renderer/src/start-model.js) | 视图与会话筛选、草稿拼接分开 |
| [composer-layout.js](../desktop/renderer/src/composer-layout.js) | 复用输入控件，按实际宽度收纳次要操作 |
| [command-center.js](../desktop/renderer/src/command-center.js) / [command-index.js](../desktop/renderer/src/command-index.js) | 键盘交互与搜索索引分开 |
| [settings-gateway.js](../desktop/renderer/src/settings-gateway.js) / [appearance.js](../desktop/renderer/src/appearance.js) | 启动时应用外观，首次打开设置时再加载页面 |
| [run-policy.js](../desktop/renderer/src/run-policy.js) / [workflow-target.js](../desktop/renderer/src/workflow-target.js) | 运行策略和确认对象校验不依赖 DOM |
| [mcp-catalog.js](../desktop/renderer/src/mcp-catalog.js) | 只读取现有状态，投影为可展示的服务、工具与提示 |

[tsconfig.check.json](../tsconfig.check.json) 对 appearance、start-model、inbox-model、command-index、run-policy、workflow-target 等模块启用严格的 JavaScript 类型检查。已有 TypeScript 编译器的开发环境可在仓库根目录运行 `tsc -p tsconfig.check.json`。只做静态分析，不生成文件，运行应用不需要安装 TypeScript。这不是全仓类型检查。

与 2.16.0 相比，从 `desktop/renderer/src/main.js` 沿静态 ES 模块导入去重统计，Git 中的源码由 2,113,249 字节降至 1,602,648 字节，减少约 24.2%。不计动态导入、CSS、主进程或运行时。该数值不代表启动耗时、帧率或内存占用的变化。

设计参考：[VS Code 欢迎页的最近项目列表](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStarted.ts)、[Zed 项目选择器](https://github.com/zed-industries/zed/blob/main/crates/recent_projects/src/recent_projects.rs)、[MDN 容器查询](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Containment/Container_queries)、[Electron 性能指南](https://www.electronjs.org/docs/latest/tutorial/performance) 和 [TypeScript 的 JavaScript 类型检查](https://www.typescriptlang.org/docs/handbook/intro-to-js-ts.html)。

## 工具管理和会话顶栏

- `desktop/main/existing-tool.js` 只接收目录内的工具 ID。主进程负责弹出系统文件选择器、校验和保存单项路径。选择文件不会启动它。
- `src/forensics-env.js` 解析工具路径并管理缓存。`src/tool-installer.js` 处理安装任务、复查和进度事件。
- `desktop/renderer/src/tool-setup-model.js` 管理选择和队列状态，`tool-setup-wizard.js` 展示工具列表，`tool-setup-progress.js` 订阅当前任务的事件。`tool-setup.css` 负责弹窗布局。
- `desktop/renderer/src/session-toolbar.js` 复用会话已有操作，`session-toolbar.css` 按容器宽度决定哪些操作收进菜单。

## 工作区布局与流式显示

下列模块都位于 `desktop/renderer/src/`。分栏布局样式位于 `desktop/renderer/workspace.css`，会话列表样式位于 `desktop/renderer/sidebar-sessions.css`。

| 模块 | 职责 |
| --- | --- |
| `workspace-layout.js` | 根据左右导航栏和主区可用宽度分配空间，区分首选宽度、拖动预览和临时限幅。 |
| `workspace-splitter.js` | 统一处理分隔线的指针捕获、取消、键盘调整和辅助技术读数。 |
| `session-reading.js` | 按会话 ID 保存最多 20 个阅读位置。缓存只包含 ID 和定位信息，用户滚动时解除临时定位。 |
| `sidebar-list.js` | 按会话和分组标识复用列表节点。 |
| `transcript-stream.js` | 追加未完成的正文或代码，收到完整答复后以 Markdown 解析结果为准。 |
| `turn-navigator.js` | 根据当前可见消息定位轮次，更新活动刻度。 |

## 路线预演和项目预设

- `workflow-graph.js` 把目标标识解析为步骤序号，预演、静态连线和运行器使用同一实现。每次到达分支单独选择。只有预演限制 256 次节点访问。选择记录仅存在于当前运行窗口中。
- `workflow-form.js` 用项目原始标识、作用域和工作流 ID 计算本机查找键。按模板定义和字段顺序另外计算版本摘要。两者通过 Web Crypto 在窗口内生成。应用时重新核对空项和已有旗标。
- `run-presets.js` 将所有预设作为一份带格式版本的加密文件写入。保存和删除都比较读取时的版本，在写锁内再次核对。等待系统加密服务期间不占用锁。预设不会写入项目目录。旧 `solo.wfLastInputs` 只支持手动读取和确认后清理。
- 复测时使用独立配置。先保存两个字段和一个复核点，重启，手动编辑其中一项后应用。确认只填空项。改动模板后重新打开，再检查同名工作流无法复用旧值。选择分支、保存或应用都不应创建会话。

## Windows 电脑操作和组件恢复

`desktop/main/computer.js` 使用 `computer-backend.js` 串行安排桌面操作。Windows UI Automation 在 `computer-uia.ps1` 中核对窗口、控件身份和焦点。会话授权只保存在当前工具实例，停用即清除。不能把普通命令的权限模式当作电脑操作授权。

`src/bundled-helper.js` 只识别随包提供的 input 和 image 两种组件。源码目录和安装包都需要包含 `desktop/main/computer-input.ps1` 和 `src/image-helper.ps1`。首次需要时把随包副本复制到应用数据目录下的 helpers/v1，按 SHA-256 验证后运行。调用参数经标准输入传入。`src/image-recovery.js` 在模型拒绝解码图片时优先尝试修正格式和应用编码器，必要时调用后备组件。

运行 `node --test "test/computer*.test.mjs" test/image-recovery.test.mjs`。无桌面输入的 Windows 测试仅做组件自检和模拟控件测试。实际鼠标、键盘与屏幕测试请使用隔离桌面及无隐私数据的测试程序。

## 任务看板

F7 和命令面板共用 `desktop/renderer/src/inbox.js`。列表与看板都从 `inbox-model.js` 读取任务摘要，先按项目、搜索词和关注筛选，再由 `inbox-board.js` 分列、分页和计算方向键的目标。单个状态的网格宽度取自 CSS 变量 `--cols`。工作流可能跳转或重复，步骤圆点只标记当前索引。

`inbox-board-ui.js` 只把手动选择的布局写入 `janus.inbox.layout.v1`。关注的会话 ID 放在当前窗口的 Set 中。卡片沿用收件箱的状态核对和会话跳转，不新增 IPC 或执行入口。改动后运行 `node --test test/inbox-board.test.mjs test/task-inbox.test.mjs test/inbox-projects.test.mjs`，再用桌面端检查多列翻页、窄窗键盘导航和任务状态变化时的焦点。

## 桌面命令权限

- 新建本机交互会话由 `newLocalMode` 读取配置和发行版默认值，缺省为 `direct`。旧会话优先恢复原模式。未记录模式的旧会话继续使用原有回退值。
- `Agent.permit` 在已有拒绝和风险检查之后判断本地命令。主进程用原请求回调再次检查资格，仅处理当前会话中符合条件的卡片。渲染进程只收到能否展示操作的标记。
- 用 `node --test test/command-mode.test.mjs test/permission-card.test.mjs test/public-defaults.test.mjs` 检查权限边界、批量放行与脱敏。参阅[命令直行](command-mode.md)。

## 工作流草稿与版本比较

- `desktop/main/workflow-drafts.js` 只接受模板编辑字段，允许缺少名称和步骤正文。列表返回摘要，对比按步骤 ID 返回字段标签。打开副本时生成新 ID，已有模板的来源、路径和修订号不随副本传递。模板落盘前仍由 `normalize` 校验。
- `encrypted-records.js` 为草稿和启动表单复用读写逻辑，各自使用独立的格式标记、容量限制和目录。写入前完成加密，在锁内核对密文摘要。Windows 重试改名之前再次核对，失败后清理临时文件。锁约束遵守同一协议的写入方。
- 在仓库根目录执行 `node --test test/workflow-drafts.test.mjs` 检查字段兼容、比较返回值、并发、容量和加密故障。单元测试使用模拟密钥服务。另用隔离配置在 Windows 上实测保存、重启、比较、缩放窗口、另存及删除，核对会话数和原模板内容。
- 交互参考 [n8n 的工作流历史](https://docs.n8n.io/workflows/history/) 和 [VS Code 的本地历史](https://code.visualstudio.com/updates/v1_66#_local-history)。加密接口见 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)。[图解与容量说明](workflow-drafts.md)。

## 窄窗与工作流库

- `window-bounds.js` 允许 560 × 600 的主窗口。屏幕工作区不足时仍以可用区域为准。`session-drawer.js` 根据媒体查询切换会话栏，使用同一份列表和搜索状态。临时显示不能写入桌面偏好。实时会话覆盖预览时，避免重复挂载输入框、抢走焦点。
- `workspace-small.css` 为原生标题栏按钮留出空间。测试时用真实窗口尺寸检查 `navigator.windowControlsOverlay.getTitlebarAreaRect()` 和弹窗按钮位置。单看页面截图会漏掉 Windows 的系统按钮。
- `workflow-catalog.js` 仅匹配模板名、说明和步骤标题。按空格分词，所有词都要命中。结构筛选不评估模型工具调用。收藏写入前比对用户看到的顺序，确认替换后再次读取。浏览器存储不提供跨窗口事务。
- 回归测试可用两个文档会话，先延迟真实记录返回，打开会话筛选，再释放结果，检查焦点、草稿和选区。用 560 × 600 的窗口验证标题栏、弹窗和 Ctrl+B，正常退出后检查宽度恢复。图例见[工作流库](workflow-library.md)。

## 工作流编辑与保存

- `workflow-edit.js` 以修改前的步骤 ID 同时解析所有编号引用，复用 `workflow-preflight.js` 的变量语法和字段列表。对每个被引用的步骤，从入口沿 `workflowEdges` 遍历，遇到该步骤即停止向后。如果仍可到达读取结果的步骤，则提示检查这条路径。普通引用有非空默认值时允许跳过。图上的路径不代表模型实际选择。
- `workflow-editor-ui.js` 把本次编辑历史限制在窗口内，连续输入按字段合并，最多保留 40 次撤销。退出提示只接收未保存标记。模板正文不写入浏览器缓存。
- `workflow-edits.js` 在主进程重新解析模板来源。个人模板使用文件名和文件内容的 SHA-256 校验本次编辑，Windows 文件占用重试时再次检查。新建使用独占写入，项目文件不作为目标。原件检查和文件系统替换是两个操作，不能替代跨进程事务锁。
- 以隔离的配置和模拟项目测试。覆盖重排、分支绕过、带默认值的变量、重名导入、重试期间外部修改、退出提示与输入法。图例见[工作流编辑](workflow-editor.md)。

## 技能与命令

- `skill-library.js` 保留输入节点，分页渲染。筛选只读取元数据。批量选择独立于筛选和分页，提交前以全量列表生成实际变更并展示筛选外数量。
- `loadSkills` 在同一轮遍历中报告各来源的候选项。`skill-index.js` 保留运行时选中的条目，按加载顺序逆序列出同名副本。预览后若接替来源、开关或目标目录变化，旧确认不能继续使用。
- `skill-changes.js` 只接受已核对的内置项，写入前重读配置，拒绝过期或重复操作，保留未知名称。读取配置出错时只返回固定提示。技能管理调用只接受主窗口请求。
- `skill-archive.js` 接受个人或共享根目录下直接子目录内的 `SKILL.md`。移出时用新建的独占目录保存原目录，恢复时只从受控记录中推导原位置。跨盘、目录重定向、目标占用或来源校验失败时停止。没有递归清除步骤。
- 用独立的桌面配置、系统用户目录和模拟项目验证移出与恢复。至少覆盖目录带子文件、共享来源、同名覆盖、确认期间改动、重启和恢复冲突。操作示例见[技能整理说明](skill-library.md)。

## 任务收件箱与工作流复核点

[使用示例](workflow-review.md)覆盖 F7、F8、复核点选择和退出后继续。开发时请注意以下边界。

- `inbox-projects.js` 用全路径生成筛选键，在显示名称冲突时逐层补足父目录。菜单统计以未筛选的任务和标记为准，选项不会更改当前工作目录。
- `turn-marks.js` 分开处理浏览器索引、定位、批量校验和回答归属。标记仅保存定位元数据和摘要。只校验真实用户提问，排除步骤和子任务。重复时间戳或摘要不符时不得按轮次猜测。
- `turn-preview.js` 在主进程核对后才返回一段经现有规则遮盖的文本和附件数量。预览不调用会话打开接口。会话切换、重新筛选和关闭弹窗后要忽略迟到的响应。复测时可用独立目录，标记若干轮后重启，插入一条更早的消息，再检查旧轮次和当前轮次。
- `inbox-model.js` 把会话摘要整理为待处理、运行中、可恢复和近期结果。待授权或待回答优先。每个会话只列一次，排队数附在同一行。Windows 本地盘符与 UNC 路径忽略大小写，远程路径保留服务器名与路径大小写。
- `src/session.js` 按修改时间和文件大小缓存摘要。新增字段只记录状态、计数和步骤序号。较旧的中断摘要按需补齐，读取不再挤占打开会话的预读缓存。
- `workflow-target.js` 同时供启动窗口、主进程和运行器使用。启动时核对模板和选中的步骤。后续操作核对会话、运行版本、步骤及访问次数，防止切换会话或回环后误用旧按钮。
- `src/workflow.js` 在进入节点前保存复核点并退出运行器。用户确认继续只放行当次访问，分支再次回到该节点仍会暂停。暂停时间从累计运行耗时扣除。复核点与权限询问各自独立。
- `desktop/main/manager.js` 在创建和恢复桌面会话时读取 MCP 暂停设置和排除名单。`mcp-selection.js` 对注册名计算摘要，在调用服务的 `asTools()` 前过滤。重连结果必须仍属于同一会话、同一运行环境和最近一次刷新。分叉和续接继承当前选择，常用方案不携带服务名单。
- `workflowRunSummaries` 在主进程返回运行历史之前逐项筛选字段，排除路径、输入、输出和旧备注。历史文件保留原有优化功能需要的记录。新记录使用模板摘要和开始时间，`workflow-compare.js` 只配对两侧唯一且有效的节点标识。

## 暂存与关闭窗口

- `held-messages.js` 核对原会话、队列和版本。只移走主进程确认保存的原消息，写入期间后来加入的同文消息仍留在队列。取回只填入空编辑器，不调用发送接口。
- `desktop/main/queue-shelf.js` 使用 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 的异步加密接口。系统加密不可用时保留原队列。Windows 的新配置需要等待首次写入的本地状态文件出现，参见 [Electron 首次写入问题](https://github.com/electron/electron/issues/55978)。这里只检查文件元数据。
- 暂存文件名包含会话标识，首字节保存条数。摘要列表无需解密。读原文时再次核对会话标识和条数。写入时核对旧文件摘要，先同步临时文件再替换。加密只覆盖暂存正文，填入输入框后还会产生普通草稿副本。
- `draft-close.js` 在尝试关闭时等候一次带标识的回执。提示只使用待发数量和状态，超时不会视为保存成功。编辑器、后台会话和重连中的队列在窗口卸载前再次检查。

## 运行方案和队列策略

首页的「运行方案」、会话输入框的权限菜单和 F8 打开同一个面板。下面的预设只请求相应的会话参数，模型服务决定实际支持的思考力度。

| 方案 | 权限 | 思考力度 |
| --- | --- | --- |
| 快速查阅 | 计划模式 | 低 |
| 深度规划 | 计划模式 | 高 |
| 协作执行 | 询问权限 | 中 |

只想调整队列时可以不选方案。网页工具开关默认保持现状，勾选关闭只影响内置网页搜索和抓取。模型服务、MCP 和终端的网络访问由各自配置控制。工作流启动窗口使用独立的模型和权限选项。

- `run-policy.js` 只输出相对当前会话的差异。常用方案只保存预设编号、队列偏好、关闭网页工具和暂停 MCP 的选项，使用时需显式载入并应用。载入常用方案不会恢复已暂停的 MCP 工具。
- `run-setup.js` 展示运行前后的差异，通过现有状态接口读取 MCP 注册数量。读取时不发起模型请求。服务已连接不代表其中的每个工具都能成功调用。
- `input-queue.js` 以会话队列对象区分界面状态。未暂存的排队消息、逐条确认选项和撤销记录保留在当前窗口内存中。最近一次移除后 20 秒内最多可撤销 5 条。退出前请处理未发送消息。
- `main.js` 在运行转为空闲时判断是否接续。停止、错误、等待响应、未成功完成的工作流、需在本地处理的指令都会暂停自动发送。空输入框显式发送时，逐条确认仅处理队首一条。普通对话运行期间可能将消息补充进本轮，工作流运行期间不接受队列插入。
- `workflow-launch.js` 负责核对和定位输入、显示阶段及预览。工具管理的检索和选中状态由 `tool-setup-model.js` 分开维护，`tool-setup-review.js` 负责安装前确认。

## 架构设计原则

- 窄窗布局保留左侧导航栏并支持临时展开会话抽屉，标题栏采用 Electron 自定义标题栏与 CSS 环境变量适配窗口控件区域。
- 将工作流模板改动与单次运行记录分离，编辑模板时支持比对改动并另存副本。
- 技能管理采用渐进式披露，先展示名称、来源和摘要，展开后再查看路径与具体操作。
- 工作流在关键决策点设置显式停点，将等待状态保存在原会话中由用户按需介入。
- 按工作模式动态组织扩展入口与工具视图，并将普通自由会话与固定步骤工作流清晰分离，统一复用现有权限体系。
- 消息队列明确区分排队与运行中补充，支持逐条确认、键盘排序与撤销操作。
- 工具展示采用筛选与摘要机制控制上下文体积；Windows 本地工具探测按常见包管理与标准安装目录自动发现，并保留版本核对机制。

## 如何验证

运行 `npm test`。若只检查任务排序、暂存、关窗保护、工作流与 MCP 隔离，可运行以下命令。

```powershell
node --test test/workflow-route.test.mjs test/run-presets.test.mjs test/workflow-form.test.mjs
node --test test/task-inbox.test.mjs test/workflow-checkpoints.test.mjs test/session-mcp.test.mjs test/desktop-review-ui.test.mjs
node --test test/workspace-compact.test.mjs test/session-drawer.test.mjs test/workflow-library.test.mjs
node --test test/workflow-edit.test.mjs test/workflow-edits.test.mjs test/workflow-route.test.mjs
node --test test/skill-catalog.test.mjs test/skill-index.test.mjs test/skill-changes.test.mjs test/skill-archive.test.mjs
node --test test/inbox-projects.test.mjs test/turn-marks.test.mjs test/turn-preview.test.mjs
node --test test/held-messages.test.mjs test/queue-shelf.test.mjs test/close-queue.test.mjs test/workflow-comparison.test.mjs
```

完整测试还覆盖部分草稿保存、账本与导出、上下文和直聊行为。测试通过不表示每个外部工具、模型、工作流或系统均可用，也不构成安全认证。提交问题前请先移除日志、请求头、路径和截图中的私人信息。
