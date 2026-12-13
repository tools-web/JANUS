# 运行与源码导览

本目录对应 JANUS Desktop 2.15.0 的公开学习版。先读 [用途与责任声明](../DISCLAIMER.md)。示例以 Windows、Node.js 24、npm 和 Electron 44.5.1 为准，其他组合未在本次发布中验证。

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

`npm ci` 按锁文件安装应用依赖，`npm install --no-save electron@44.5.1` 单独安装桌面运行时。若重新执行 `npm ci`，请重新安装 Electron。首次下载运行时失败时，检查网络与 npm 输出，必要时运行 `npx install-electron --no`。不要关闭证书校验。

外部分析工具、WSL、浏览器扩展和 Rust 加速器按需准备，不是打开直聊所必需的。源码仓库不含原 Windows 安装器工程的完整发布环境，不能据此推断可逐字节重建安装包。应用中的历史更新记录可能描述未随本仓库分发的组件。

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

## 如何验证

运行 `npm test`。这组测试覆盖部分草稿保存、账本与导出、上下文和直聊行为。测试通过不表示每个外部工具、模型、工作流或系统均可用，也不构成安全认证。提交问题前请先移除日志、请求头、路径和截图中的私人信息。
