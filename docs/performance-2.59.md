# JANUS 2.59.0 性能与复测

在 Windows x64、Node.js 24.19.0 上，用同一份脚本和相同依赖对比 [v2.58.0 的提交](https://github.com/tools-web/JANUS/commit/3ee38af474c9f499d8ee46d9c98044a590d9d377) 与 2.59.0。所有样本都是离线生成的。下面是本地函数耗时，不包含模型推理、网络请求和整页绘制。

## 结果

单位为毫秒每次调用。每轮先预热 8 次，再取 31 个样本。两版在同一台机器上交替先后顺序，各跑 5 轮。表中 P50 和 P95 分别取 5 轮对应分位数的中位数。系统磁盘缓存和后台负载会影响结果。

| 操作 | 2.58 P50 | 2.59 P50 | 2.58 P95 | 2.59 P95 |
| --- | ---: | ---: | ---: | ---: |
| 创建 48 个任务并通知订阅者 | 2.6916 | 0.0751 | 3.2185 | 0.1568 |
| 生成 512 项看板快照 | 9.1496 | 0.1760 | 9.8271 | 0.3443 |
| 筛出可执行任务 | 4.3346 | 0.1266 | 4.3674 | 0.1487 |
| 生成派发提示 | 4.6289 | 0.2150 | 4.8907 | 0.3596 |
| 生成看板提示 | 8.9833 | 0.1838 | 9.3044 | 0.2360 |
| 打开 8,192 条事件的轨迹 | 7.4969 | 0.7241 | 8.8176 | 1.1406 |
| 重复读取 160 条事件 | 0.0240 | 0.0006 | 0.0383 | 0.0030 |
| 筛选错误事件 | 0.0235 | 0.0148 | 0.0254 | 0.0248 |

- 建队基准关闭磁盘持久化，保留事件订阅。48 个任务发布的事件从 49 个减少到 1 个。看板样本含 128 条四层依赖链和 236 个文件名。两版都必须得到 128 项就绪任务和 59 项可同批派发的任务。
- 轨迹基准使用 UTF-8 JSONL。两版都必须返回第 6,993 至 8,192 条记录，含 120 条错误。重复查询在同一实例上运行，结果包含统计缓存带来的收益。微秒级查询的计时误差相对较大。
- 对比 v2.58.0，`src/`、`desktop/`、`mcp/` 下的 JS、MJS、CSS 与 HTML 合计净减 706 行。回归测试、UI 验证和基准脚本合计净增 713 行。统计包括空行和注释，排除文档、图片和版本清单。

## 设计依据

[Google Research 的多智能体实验](https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/)和[编码团队研究](https://arxiv.org/abs/2610.17471)指出任务结构与重复劳动会影响并行收益。JANUS 把短任务留在主会话，独立工作走有上限的队列。排队等待可以取消，重复分派和过期结果要经过版本核对。

[OpenAI 的子智能体指南](https://developers.openai.com/codex/subagents/)建议先并行处理彼此独立、以读取为主的工作。[依赖链研究](https://arxiv.org/abs/2612.30721)讨论了长依赖链对吞吐的限制。这里用拓扑顺序和逆序计算关键路径，前置任务完成后才放行下游。文件冲突判断只覆盖任务声明的路径，无法代替文件系统隔离。

- [任务计划](../src/team-plan.js)负责依赖、优先级和文件占用判断。[团队状态](../src/agent-team.js)在校验整批任务后持久化和通知界面。
- [子智能体并发队列](../src/subagent-slots.js)按可运行条件分配名额。[Agent](../src/agent.js)在任务改派或取消时核对版本，检查不充分的改动转入复核。
- [轨迹存储](../src/deepseek-harness.js)从文件尾部按块读取，解析完整行。界面在最近 1,200 条有效记录内向前翻页，每页 160 条。历史文件仍保留在磁盘上。
- [GitHub 连接](../mcp/github-client.mjs)复用 [gh api](https://cli.github.com/manual/gh_api)，限定仓库和 GET 操作。[插件导入](../desktop/renderer/src/mcp-import.js)在预览与写入时使用相同的解析规则。

## 复测

在包含 `package.json` 的目录运行以下命令。对比基准需要本地已有可信的 2.58.0 提交。`--from` 从 Git 读取该提交的代码，不切换分支。

```powershell
npm run verify
node scripts/bench-runtime.mjs --from 3ee38af
node scripts/bench-runtime.mjs
node --test test/runtime-team.test.mjs test/runtime-github.test.mjs
node scripts/check-size.mjs --json
```

安装 Playwright、Chromium 和桌面运行时后，可用以下命令复测 UI。单目录开发版复用现有的 `JANUS.exe`。`JANUS_SMOKE_APP_ROOT` 可指定另一份安装目录里的 `resources/app`。

```powershell
npm run ui:check -- --dark --screenshots
npm run ui:check -- --light --screenshots
```

脚本创建临时资料和 Atlas 示例项目，覆盖 540 至 1,440 像素的窗口、101 种状态栏宽度、草稿与输入法、任务依赖跳转、文件等待、512 项看板、轨迹分页、设置和插件导入。截图写入 `output/playwright`。联网查询和已授权仓库的连接另行验证，常规测试不依赖个人账号。

## 单目录预算

`npm run size` 统计整个单目录版，包含运行时、依赖、Git 历史、缓存和本机资料。超过 1,000,000,000 字节时返回失败。验证不会清理会话或附件，长期积累的资料也会占用预算。请将安装包、构建临时目录和模型权重留在应用目录之外。
