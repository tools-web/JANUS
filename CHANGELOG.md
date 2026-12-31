# 版本说明

## 2.61.0 · 2026-12-31 · 协作图、必验项与长会话提速

- 按 Alt+T 打开「协作图」，也可以输入 /team map 或在 Ctrl+K 搜索「协作图」。选中任务即可查看前置依赖、仍在等待的任务、通过后能解锁的工作和交付文件。点击相邻任务可以沿依赖链继续查看。
- 创建和编辑任务时，可勾选测试、类型检查、代码规范和构建。缺少必验记录的交付会转入复核，人工放行须填写依据。任务模板、队员交接和团队战报保留这些要求。
- 同一工作目录里的队员继续编辑后，之前的检查会过期。目标验收期间发生修改会显示「待重新验收」。重复唤醒同一目标只运行一次检查。
- 按 Alt+G 进入运行时架构面板。用方向键切换节点，查看本轮运行指标、最近检查及其有效性。预算图使用当前会话的实际记录。
- 优化长对话请求前检查、工作流校验、子智能体调度与任务板更新。大任务板把高频变更写入有上限的增量日志，重新载入时恢复到最后一条完整记录。
- Windows x64 继续使用原有安装程序。升级前请结束正在运行的任务，保留个人配置和会话。

## 2.60.0 · 2026-12-31 · 交接复核、分项验收与子智能体协作

- 按 Alt+T 选择「交接复核」，或在 Ctrl+K 搜索「交接复核」。可按文件、队员、任务编号筛选，查看检查记录、前置任务和通过后能解锁的下游任务。方向键切换记录，窄窗口支持列表与详情往返。
- 交付说明声称测试、类型检查、代码规范检查或构建通过时，逐项比对当前修改后的执行结果。队员在同一工作目录继续编辑会使先前的检查失效。检查遇到并行修改时会提示重跑。
- 失败、改后未测、缺少通过记录、超出声明文件或缺少交付说明的任务进入复核。交付人不能自行通过，有疑问的交付需要填写复核依据。草稿按团队、任务与交付版本隔离，退回意见会传给接手的队员。
- 受派队员按需读取任务详情、上游结果和邮箱。队长可按创建顺序翻页查看全部任务。每轮最多列出 16 项可执行任务，余下任务保留在看板，可选择「连续派发」。本机单槽模型仍按顺序执行。
- 任务依赖结构、会话中的子任务索引和未变化的看板数据可复用。共享笔记仅在有覆盖操作时比较修改时间。主题切换时保留完整的时间线、依赖图与复核详情。
- 本次 Windows x64 全量安装程序支持全新安装和旧版升级。公开发行版保留 GitHub、插件市场和技能导入，不含个人配置、私有知识库、专用攻防工具和密码求解组件。

## 2.59.0 · 2026-12-31 · GitHub 与插件市场、团队看板、执行轨迹

- 在「设置 → MCP 插件」填写 GitHub 仓库，复用本机 gh 登录，只读查询概况、提交、发布、Issue 与 PR。无需把令牌交给 JANUS。原有 GitHub 官方 MCP 配置仍可使用。
- 插件市场支持本地筛选、按需查询 MCP 官方注册表、浏览 GitHub 目录及粘贴 JSON。导入远程服务前预览地址，导入后默认停用，同名配置不会被覆盖。
- 在「设置 → Skills → 从 GitHub 安装」按目录筛选技能。内置 pstack 示例入口，先选后预览，确认固定提交和覆盖项。标有「仅手动」的技能可用 /名称 或 $名称 调用，不占模型自动选择列表。单目录安装前按剩余空间检查写入量。
- 按 Alt+T 查看任务依赖、关键路径、可派发项和文件等待原因。可以搜索队员或文件，点击依赖跳到上游任务。在队员卡片设置模型和思考力度。
- 看板、派发提示和认领共用一套依赖与文件判断。整批建队成功后只写入一次。重新分配会取消旧任务，迟到结果无法覆盖新版本。编辑冲突时保留草稿。
- 子智能体交付时核对最近一次修改后的检查结果。检查失败、改动未复测或缺少交付说明的任务进入复核。切换队员时保留独立对话草稿。
- 按 Alt+J 从最新事件开始翻页、搜索或筛选失败记录。长日志从尾部读取最近 1,200 条有效事件。工具排行同时显示累计耗时和错误率。
- Windows x64 全量安装包支持全新安装与旧版覆盖升级。通用编程与研究版不附带个人设置、私有知识库、专用攻防工具或密码求解组件。

## 2.58.0 · 2026-12-31 · 编程验收、长会话性能与工作台

- 编程任务会区分前台检查、后台启动、普通命令和独立审查。再次编辑会使旧结果失效，其他检查通过也不会抹去仍失败的测试。
- 请求前只生成一组消息摘要。支持识别等长参数修改和嵌套内容变更，复用未变化的大字段摘要。桌面常驻状态与按需诊断共用报告入口。
- 首页提供按状态筛选的收件箱、任务输入、最近会话和可展开工作流。会话内可展开最近四次检查，区分当前修改与此前版本。关于页支持按版本或关键词检索更新记录，也可查看整个目录的体积。
- 新增离线回归、性能基准和 1 GB 检查。运行 `npm run verify` 可复核通用 Agent 更新。

## 2.57.0 · 2026-12-31 · 规范驱动验收预言机 · A2A 结构化交接信封 · Studio UI v9 可视化架构拓扑指挥台

引入 2026 规范驱动开发（Spec-Driven Agentic Development）与 A2A 多智能体交接协议，并打造全新 **JANUS Architecture Studio（`Alt+G` / `/arch`）** 可视化运行时拓扑指挥台：

- **规范驱动验收预言机与 A2A 结构化交接信封**（`src/spec-oracle.js`、`src/agent.js`、`src/trajectory-doctor.js`、`desktop/main/main.js`）：
  - 新增 `SpecContractEngine`：以机读规范合约锁定任务允许/禁止修改的文件边界（Scope Envelope），越界编辑时发出 `[Spec Oracle · SCOPE_DRIFT]` 提醒；追踪确定性非 LLM 验证门禁的通过/失败轮次与修复乘数 `φ`，连续失败达上限时发出 `[Spec Oracle · REPAIR_EXHAUSTED]` 升级建议并计算规范溯源 SHA-256 哈希；
  - 新增 `createA2AHandoffEnvelope()` 与 `validateA2AHandoff()`：实现符合 2026 A2A 隐蔽执行范式的结构化任务交接信封（含产物 SHA-256 摘要与 `scopeLease` 权限租约校验，阻断只读父租约向可写子信封的多跳提权）。
- **Studio UI v9 · JANUS Architecture Studio 可视化架构拓扑指挥台**（`desktop/renderer/src/arch-studio-modal.js`、`desktop/renderer/src/main.js`、`desktop/renderer/src/start-workspace.js`、`desktop/renderer/src/studio-statusbar.js`、`desktop/renderer/src/ops-cockpit.js`、`desktop/renderer/janus-studio-ui.css`）：
  - 支持通过 `Alt+G`、`/arch`、`Ctrl+K`、首屏英雄舞台按钮、底部 AI Pulse 状态栏及右栏驾驶舱一键直达；
  - 12 栏液态玻璃 Bento 布局内嵌 **9 节点交互式 SVG 运行时拓扑画布**（覆盖复杂度路由、情景记忆、LATS 假设树、规范边界 & A2A、动作风险 T0–T3、中间件 & Span、显著性提纯、6 阶段状态机与 Reflexion/PEVR 预算），点击任意节点实时下钻指标；配套 LATS 分支列表、燃速火花柱、记忆库与 T0–T3 风险分布雷达；
  - 修复右侧工作台活动栏 `.wb-rail-btn.on` 发光指示条，并统一升级设置弹窗（`.settings`/`.s-nav`/`.card`）液态玻璃质感。
- **测试**：新增 `test/janus-2570.test.mjs`，端到端验证 `SpecContractEngine` 边界漂移与修复乘数超限、A2A 多跳防提权校验、`Agent` 实时集成（`specReport`/`buildA2AHandoff`/`agentOpsSnapshot`）、`trajectory-doctor` 处方及 `arch-studio-modal` 与 Studio UI v9 接线。

## 2.56.0 · 2026-12-31 · 动作风险爆炸半径治理 · 显著性上下文提纯 · Studio UI v8 全局 AI Pulse 状态栏与流程图重塑

落地 2026 生产级 Agent 运行时安全治理与信噪比上下文工程，并补齐 Linear × Cursor × Windsurf 级全局底部遥测状态栏与对话/流程图精装视觉：

- **确定性动作风险分级与爆炸半径治理引擎**（`src/action-risk.js`、`src/agent.js`、`src/trajectory-doctor.js`、`desktop/main/main.js`）：
  - 新增 `ActionRiskEngine` 与 `assessActionRisk()`，在工具调用前零开销评定 `T0_READ` / `T1_SCOPED_WRITE` / `T2_EXTERNAL_OR_EXEC` / `T3_HIGH_BLAST` 四级风险分值；
  - 自动识别破坏性 Shell（`rm -rf`、`git reset --hard`、`git push --force`、`DROP TABLE`、`curl | sh`、`sudo`、系统权限/注册表变更）与越出当前工作区边界的写入操作，发出 `[Action Risk · T3_HIGH_BLAST]` 事前护栏提醒，并接入 `trajectory-doctor`（`HIGH_BLAST_RADIUS_ACTION`）、`/context` 控制室与实时遥测面板。
- **显著性上下文提纯与 Attention Sinks**（`src/salience-pruner.js`、`src/agent.js`）：
  - 新增 `pruneToolOutputBySalience()` 与 `SaliencePrunerStats`，对超大工具输出逐行计算 Error/FAIL/Assertion/栈帧/Diff hunk/函数签名显著性，同时保留首尾 Attention Sink 锚点与高信号行簇（±1 上下文行），折叠低信噪比重复行并实时统计节省 Token。
- **Studio UI v8 · 全局底部 AI Pulse 状态栏与对话/流程图精装视觉**（`desktop/renderer/src/studio-statusbar.js`、`desktop/renderer/src/main.js`、`desktop/renderer/src/ops-cockpit.js`、`desktop/renderer/src/context-hud-modal.js`、`desktop/renderer/janus-studio-ui.css`）：
  - 新增主列常驻 **29px 全局底部 AI Pulse 遥测状态栏**，首页与会话均实时呈现呼吸运行状态、5 阶段流水线徽章、动态复杂度档位、内联 PEVR 预算余量进度条、KV 缓存命中、动作风险护盾、记忆/提纯节省及一键直达团队（`Alt+T`）/ 遥测台（`Ctrl+J`）/ 外观（`Alt+P`）；
  - 右栏 `Agent Operations Console` 新增「风险门禁 & 提纯」Bento 卡；精修思考手风琴卡（渐变左轨 + 磨砂内衬）、工具 IO 载荷卡以及带点阵画布与发光状态边框的执行流程图节点（`.flow-wrap` / `.fn`）。
- **测试**：新增 `test/janus-2560.test.mjs`，端到端验证 `ActionRiskEngine` T0–T3 与越界写入、`pruneToolOutputBySalience` 保留中间关键报错与 Attention Sinks、`Agent` 实时集成（`riskReport`/`salienceReport`/`agentOpsSnapshot`）、`trajectory-doctor` 处方与 Studio UI v8 状态栏/样式接线。

## 2.55.0 · 2026-12-31 · 跨会话情景记忆 · LATS 假设树规划路由 · Studio UI v7 实时遥测指挥台（Agent Operations Console）

融合 2026 最新 Agentic 工程范式（跨会话三层情景/程序化记忆、LATS 有界假设树回溯与动态复杂度路由、GAN 式生成/评估分离），并推出 **Studio UI v7 旗舰 Agent Operations Console** 工作台重塑：

- **跨会话项目级情景与程序化记忆库**（`src/episodic-memory.js`、`src/agent.js`、`desktop/main/main.js`、`desktop/renderer/src/context-hud-modal.js`）：
  - 新增 `EpisodicMemoryStore`，按项目工作区哈希隔离落盘（`${SOLO_HOME}/memory/projects/<hash>.json`，上限 64 条价值淘汰、原子写入），写入前通过 `scrubEpisodeText()` 强制脱敏 API Token / JWT / 私钥块与本机私密用户名路径；
  - 自动沉淀通过验证门禁的测试/构建命令配方（`verify_recipe`）及 Reflexion 恢复经验（`procedural_fix`）；新会话发起时按中英文词项 + 文件名 + 置信度与时间衰减召回 Top-3 经验，以零前缀缓存击穿的 `<episodic-memory>` 动态块注入本轮上下文。
- **LATS 有界假设树规划器、动态复杂度路由与 GAN 评估分离守卫**（`src/branch-search.js`、`src/agent.js`、`src/trajectory-doctor.js`）：
  - 新增 `classifyTaskComplexity()` 确定性评估任务复杂度（0–100），划分 `fast` / `balanced` / `deep_reasoning` / `tree_search` 路由策略与推理档位建议；
  - 新增 `HypothesisTreePlanner` 维护有界假设树（≤12 节点、深度 ≤4），活跃分支连续失败 ≥2 次自动剪枝并基于 UCB 评分回溯切换备选方案，发出 `[Branch Search · BACKTRACK]` 结构化指引；连续自改代码 ≥3 次未经过独立测试/评审时触发 `EVALUATOR_SEPARATION_NEEDED` 处方。
- **Studio UI v7 · 2026 Agent Operations Console 旗舰工作台升级**（`desktop/renderer/src/ops-cockpit.js`、`desktop/renderer/src/panel.js`、`desktop/renderer/src/start-workspace.js`、`desktop/renderer/src/main.js`、`desktop/main/manager.js`、`desktop/renderer/janus-studio-ui.css`）：
  - **右栏实时 Agent Operations Console**：在工作台「过程」页顶部集成可折叠液态玻璃驾驶舱，实时渲染**双原生 SVG 发光环形表盘**（PEVR 上下文预算余量 + KV 缓存命中率）、5 阶段执行状态机迷你流水线、LATS 假设树 / 跨会话记忆 / Reflexion & Span P95 / 工具面健康度 2×2 Bento 卡片、热点 Span 瀑布微条与一键直达控制室/团队/轨迹按钮；
  - **首屏旗舰舞台升级**：重塑为宽幅 960px 液态玻璃英雄舞台（`.start-hero-shell`）、4 项引擎能力徽章带（`.start-arch-ribbon`）与 4 格驾驶舱快捷控制条（`.start-cockpit-bar`），同步为左/右活动栏与侧栏选中会话注入发光指示条。
- **测试**：新增 `test/janus-2550.test.mjs`，端到端验证 `EpisodicMemoryStore` 脱敏/持久化/跨会话召回、`HypothesisTreePlanner` 复杂度路由/自动剪枝回溯/GAN 守卫、`Agent` 实跑集成（`memoryReport`/`branchReport`/`agentOpsSnapshot`）、`trajectory-doctor` 处方以及 `ops-cockpit` 与 Studio UI v7 接线。

## 2.54.0 · 2026-12-30 · PEVR 预算感知合约调度器 · FinOps 燃速守卫 · Studio UI v6 全站液态玻璃精修

引入 Plan-Execute-Verify-Replan 预算治理层并完成团队工作台、命令中心与全站控件的最终视觉闭环：

- **PEVR 预算感知合约调度器与 FinOps 燃速守卫**（`src/plan-contract.js`、`src/agent.js`、`src/trajectory-doctor.js`、`desktop/main/main.js`、`desktop/renderer/src/context-hud-modal.js`）：
  - 新增 `AgentBudgetGovernor` 实时统计每轮 Token 燃速（`avgBurnPerTurn`）、预估剩余续航轮次（`estimatedTurnsRemaining`）与 18% 验收预留池状态（`reserveStatus`）；
  - 当剩余上下文低于 18% 且存在未验收代码改动时生成 `[Budget Governor · VERIFY_RESERVE_LOW]` 提前收口提醒；单轮消耗突增 ≥24k 且超剩余 35% 时记为 `BURN_SPIKE`；支持显式 `AgentContract`（`goal` / `maxSteps` / `maxTokens` / `requireVerified`）确定性状态判定，并完整接入 `trajectory-doctor` 与 `/context` 架构控制室。
- **Studio UI v6：多智能体团队工作台、命令中心与全站表单液态玻璃精修**（`desktop/renderer/janus-studio-ui.css`）：
  - 升级 `Alt+T` 多智能体工作台（分段磨砂标签栏、顶部微光横幅、悬浮卡片棱线）、`Ctrl+K` 命令中心（高透晶体浮窗、发光选中图标）以及全站 `.input`/`.select`/`.textarea` 焦点光环与 1px 顶部高光棱线。
- **测试**：新增 `test/janus-2540.test.mjs`，端到端验证 `AgentBudgetGovernor` 燃速/预留池/燃烧峰值/合约评估、`Agent.budgetReport()`、`trajectory-doctor` 预算处方及 `/context` 预算控制室与 Studio UI v6 样式接入。

## 2.53.0 · 2026-12-30 · 可组合 Agent 中间件管道 · 嵌套 Span 追踪器 · Studio UI v5 全站液态玻璃 Bento 控制室

进一步将 Agent 运行时治理与可观测性模块化，并将液态玻璃 Bento 设计系统覆盖至全站所有二级工作面：

- **可组合 Agent 中间件管道与结构化嵌套 Span 追踪器**（`src/middleware-pipeline.js`、`src/agent.js`、`src/trajectory-doctor.js`、`desktop/main/main.js`）：
  - 新增 `AgentMiddlewarePipeline`，支持按优先级注册/移除确定性 `beforeTool` / `afterTool` 钩子并做安全异常隔离；
  - 内置两层零开销生产护栏：`write_storm_guard` 检测单轮对同一文件 ≥8 次高频连续覆写并发出 `[Middleware · WRITE_STORM]` 批处理建议；`egress_dlp_guard` 在外发 `WebFetch`/`WebSearch`/`Browser`/HTTP 命令参数中发现明文私钥或 API Token 时发出 `[Middleware · EGRESS_SECRET_RISK]` 脱敏警告；
  - 新增 `ExecutionSpanTree` 结构化嵌套 Span 环（上限 120 条，零敏感原文留存），实时计算 P50 / P95 耗时、最慢调用 Top-3 与失败因果链，接入 `agent.spanReport()` 与 `trajectory-doctor` 处方。
- **`/context` Agent 架构控制室遥测升级**（`desktop/renderer/src/context-hud-modal.js`）：
  - 新增「Agent 架构控制室」板块，直观汇聚展示执行状态机阶段与门禁、Reflexion 反思与已蒸馏程序化经验、工具面 Schema 占比健康度以及嵌套 Span P50/P95 与中间件告警。
- **Studio UI v5 全站液态玻璃 Bento 质感统一**（`desktop/renderer/janus-studio-ui.css`）：
  - 将项目页（`.pcard2`）、定时任务页（`.trow`）、`/context` 控制室（`.chud-tile` / `.chud-rx` / `.chud-tbar`）与运行时洞察弹窗（`.ri-tabs` / `.ri-shield-hero` / `.ri-row`）全面升级为带 1px 顶部高光棱线、角落微光晕与平滑微浮反馈的液态玻璃 Bento 卡片体系。
- **测试**：新增 `test/janus-2530.test.mjs`，端到端验证 `AgentMiddlewarePipeline` 优先级与 `WRITE_STORM`/`EGRESS_SECRET_RISK` 护栏、`ExecutionSpanTree` P50/P95 与失败因果链、`Agent.runTools()` 集成、`trajectory-doctor` 中间件处方及 `/context` 控制室与 Studio UI v5 样式接入。

## 2.52.0 · 2026-12-30 · Reflexion 反思回滚引擎 · 动态语义工具路由 · Studio UI v4 旗舰指挥台重构

融合最新 Agentic 工程架构范式（双环 Reflexion 反思、检查点回滚恢复、程序化经验蒸馏与动态语义工具路由），并对首屏与对话界面完成 **Studio UI v4 旗舰指挥台**重构：

- **Reflexion 自我反思、检查点回滚顾问与程序化经验蒸馏**（`src/reflexion-engine.js`、`src/agent.js`、`src/context.js`）：
  - `classifyFailurePattern()` 对报错栈做毫秒级 9 类根因归类（`syntax_error` / `type_error` / `missing_module` / `assertion_failure` / `edit_mismatch` / `permission_denied` / `timeout_oom` / `network_error` / `command_not_found`）；
  - `ReflexionEngine` 在连续失败 ≥2 次或验收未过时于工具结果尾部输出结构化 `<reflexion-critique>`（零前缀缓存击穿）；改动 ≥2 个文件后若连续 2 次验证失败自动发出 `[Rollback Advisory]` 指向最近安全绿灯检查点；修复转绿后自动蒸馏可复用程序化经验并通过 `<procedural-lessons>` 跨压缩持久化防回退。
- **动态语义工具路由与工具面过载诊断**（`src/tool-router.js`、`src/trajectory-doctor.js`、`desktop/main/main.js`）：
  - `routeToolsForIntent()` 按 7 大能力分组与意图关键词对全部内置/MCP 工具做确定性相关性排序（始终保底核心读写与终端工具）；
  - `analyzeToolSurface()` 精确估算工具定义 Schema Token 占比与闲置 MCP 数量并接入 `trajectory-doctor`（`TOOL_OVERLOAD_RISK` 处方与 `harness.trajectory` 遥测）。
- **Studio UI v4 旗舰指挥台重构与旧版样式 `!important` 彻底接管**（`desktop/renderer/src/start-workspace.js`、`desktop/renderer/src/main.js`、`desktop/renderer/janus-studio-ui.css`）：
  - 首屏升级为 **Agentic Command Center**：新增实时引擎状态副标题条（含一键直达「多智能体团队 Alt+T」与「轨迹体检 Alt+J」胶囊）以及 4 格语义着色 Bento 快启任务矩阵（按编程/攻防/取证/应急/对话动态着色）；
  - 彻底覆盖旧版 `zcode-design.css` 扁平化 `!important` 规则（侧栏渐变「新建会话」CTA、Work/Chat 分段高亮、磨砂审批卡、浮层菜单/弹窗与子 Agent 发送按钮）；
  - 为对话 AI 回复新增精致 `◆ JANUS` 身份徽标与悬浮磨砂消息操作胶囊条，同步统一右侧工作台标签与面板质感。
- **测试**：新增 `test/janus-2520.test.mjs`，端到端验证 `ReflexionEngine` 根因反思/回滚建议/程序化经验蒸馏与跨压缩保留、`ToolIntentRouter` 意图路由与 `TOOL_OVERLOAD_RISK` 诊断、以及 Studio UI v4 指挥台组件与样式接管。

## 2.51.0 · 2026-12-30 · 显式 Agent 执行状态机 · 跨窗口交接蓝图 · Studio UI v3 旗舰视觉重塑与实时 5 阶段流水线

吸收现代长程 Agent 工程化最佳实践，将底层执行流升级为显式状态机，并针对桌面工作台整体质感完成 **Studio UI v3** 深度重塑：

- **显式 Agent 6 阶段执行状态机与背压护栏**（`src/execution-flow.js`、`src/agent.js`、`src/context.js`、`src/trajectory-doctor.js`）：
  - 新增纯零依赖确定性状态机 `AgentFlowMachine`，实时追踪 `intake → explore → plan → execute → verify ⇄ recovery → complete` 跃迁与每阶段统计；
  - 内置零前缀缓存击穿的尾部背压护栏：连续 6 次代码编辑未运行验证时发出 `VERIFY_DEBT` 提醒，连续 14 步纯只读探索未推进时发出 `EXPLORE_STALL` 提醒，改动 ≥3 个代码文件且未经独立只读子 Agent 复核时标记 `INDEPENDENT_REVIEW_NEEDED`；
  - 上下文压缩时自动注入结构化 `<execution-flow>` 跨窗口交接蓝图（当前阶段、已改文件、验收门禁与建议下一步），并接入 `trajectory-doctor` 与 `harness.trajectory` 诊断面板。
- **桌面实时 5 阶段执行流水线（`FlowStepper`）**（`desktop/renderer/src/flow-stepper.js`、`desktop/main/manager.js`、`desktop/renderer/src/main.js`）：
  - 在对话输入坞上方挂载磨砂透明 5 阶段流水线胶囊（`探索 → 规划 → 实施 → 验收 → 完成`），实时呈现当前活跃脉冲节点、已完成翡翠连线、验收门禁徽章（待验收 / 已验通过 / 验收未过）、改动文件数与背压提示，点击直开轨迹诊断（`Alt+J`）；空会话自动隐藏保持界面纯粹。
- **Studio UI v3 旗舰级全界面视觉重塑**（`desktop/renderer/janus-studio-ui.css`）：
  - 深化默认 `studio` 深空曜石与浅色冷瓷配色层次，首屏升级金属渐变标题、发光品牌徽章、点阵星云背景与磨砂 Bento 双卡；
  - 将对话流中的 `.activity` 工具执行组重塑为带垂直时间线轨道的磨砂步骤卡片，按工具家族赋予 6 大语义微色标（读取/搜索天蓝、编辑/写入翡翠、命令琥珀、团队/子 Agent 紫罗兰、联网/浏览器青岚、异常珊瑚红，深浅双色均做 WCAG 对比度校准），并增加参数生成流式扫光动效；
  - 全面精修 IDE 级连字代码块、3px 语义边栏 Diff 卡、紫罗兰思考链卡、侧栏渐变「新建会话」主按钮、悬浮输入坞顶缘柔光渐隐与运行中呼吸光晕，完整兼容减弱动效与系统高对比度模式。
- **测试**：新增 `test/janus-2510.test.mjs`，端到端验证 `AgentFlowMachine` 状态跃迁、`VERIFY_DEBT`/`EXPLORE_STALL` 背压护栏、`<execution-flow>` 跨压缩交接蓝图、`trajectory-doctor` 流程处方、`FlowStepper` 渲染与 Studio UI v3 关键视觉样式接入。

## 2.50.0 · 2026-12-30 · 锚点编辑漂移自愈 · DeepSeek DSML/协议容错 · 死路账本代码变更感知 · 缓存断层精细归因与约束钉扎 v2

面向连续代码编辑稳定性、DeepSeek/多网关文本工具调用兼容性、长程调试去重准确性与上下文治理保真度，对底层 Agent 架构完成 4 项精细化升级：

- **Hashline 锚点行漂移确定性自愈 + `Read` 前缀组合容错**（`src/tools/editmatch.js`、`src/tools/files.js`）：
  - `applyAnchorEdit()` 新增 `relocateAnchorSpan()`：当前序编辑导致后续锚点行号轻微漂移时，在安全边界内做严格唯一哈希重定位（多行范围 ±25 行首尾双哈希校验、单行锚点 ±12 行且限定非平凡代码行 ≥12 字符），零重试完成精准编辑并在回执中显式标注偏移量；一旦无匹配或存在 ≥2 处歧义仍立刻拒绝并返回最新锚点，绝不静默写歪；
  - `applyEdit()` 增强 `stripReadPrefix` 兜底链：剥离误复制的 `Read` 行号/Hashline 前缀后自动衔接行尾空白与缩进重排匹配，一步化解双重偏差。
- **DeepSeek V3.1/V3.2 DSML 与 ASCII 网关工具调用协议全栈容错**（`src/providers/toolparse.js`）：
  - `MARKERS` 与 `extractTextToolCalls()` 原生识别 DeepSeek 全角/ASCII DSML 标签（`<｜DSML｜function_calls>` / `<｜DSML｜invoke>` / `<|DSML|invoke>`），严格遵循参数 `string="true"` 语义避免数字字符串被误转；
  - 修复部分网关/推理引擎使用 ASCII `<|tool_call_begin|>...<|tool_sep|>...<|tool_call_end|>` 时误落入 Kimi K2 分支并返回空数组的缺陷；升级 `balanced()` 支持追踪单引号 Python 字典字面量，避免值内包含 `}` / `]` 时提前截断。
- **死路记忆（`DeadEndBuffer`）代码变更自动解冻 · Edit 位置精准区分与 Windows/PowerShell 补齐**（`src/dead-end-memory.js`、`src/agent.js`）：
  - `buildDeadEndKey()` 为 `Edit` 加入 `start_anchor` / `old_string` 短哈希签名，消除同一文件不同位置编辑失败时的误碰撞；补齐 Windows Temp 路径、UUID 归一化与 PowerShell `Invoke-WebRequest` / `Invoke-RestMethod` / `iwr` / `irm` HTTP 作用域识别；
  - 新增 `DeadEndBuffer.noteCodeMutation()` 并接入 `Agent.runTool()`：工作区 `Edit`/`Write` 成功落盘后自动清除陈旧本地测试/构建命令及该文件的旧 `Edit` 死路（避免改完代码复测 `npm test` 被误报 `[Dead-End ×2]`），同时严格保留外部 HTTP/网络/鉴权死路。
- **Prompt Cache 断层精细归因与压缩治理约束钉扎 v2**（`src/prompt-cache-guard.js`、`src/compaction-guard.js`）：
  - `PromptCacheTracker` 新增检测工具定义同集合重排（`tool_order_changed`）与零原文逐消息哈希比对定位最早分歧索引（`firstDivergedIndex`），并在 `summary()` 新增 `totalLostTokens`、`topCause` 与 `health` 健康度分级；
  - `compaction-guard.js` 升级 `extractPinnedConstraints()` 支持英文句界精准切分（不切碎文件路径/版本号）与更丰富中英文禁令表达，并在 `classifyToolResultEpistemic()` 新增 OOM（`JavaScript heap out of memory` / `ENOMEM`）、`AbortError` 与 `ETIMEDOUT` 认知确定性拦截。
- **测试**：新增 `test/janus-2500.test.mjs`，端到端验证 Hashline 多/单行漂移自愈与歧义拒绝、`Edit` 前缀+缩进组合容错、DeepSeek DSML & ASCII `<|tool_call_begin|>` & Python 字典嵌套花括号解析、`DeadEndBuffer` 代码修改解冻与 `Edit` 位置防碰撞、`PromptCacheTracker` 重排/首分歧消息诊断及 `compaction-guard` 英文句界约束提取与 OOM 拦截。

## 2.49.0 · 2026-12-30 · 工具参数零重试自愈 · 压缩保留团队/Ralph 账本 · 跨环境栈帧定位与代码地图升级

进一步打磨 Agent 首轮工具命中率、长程压缩状态连续性与多语言故障定位效率：

- **工具参数 Schema 确定性零重试自愈**（`src/validate.js`、`src/agent.js`）：
  - 新增纯函数 `coerceInputToSchema(schema, input)` 并接入 `Agent.fixToolCall()`：对内置工具调用中大模型常见的无歧义序列化偏差自动就地无损纠偏——数字字符串（`"50"` → `50`）、布尔字符串（`"true"` → `true`）、JSON 字符串化数组/对象（`'["T1","T2"]'` → `["T1","T2"]`）、数组元素标量纠偏及字符串枚举大小写唯一匹配规范化，大幅减少因参数类型小错白耗整轮重试。
- **上下文压缩跨轮无损保留活跃 `AgentTeam` DAG 与 `Ralph` 收敛账本**（`src/context.js`、`src/agent.js`）：
  - 新增 `formatTeamCompactionBlock()` 并接入 `summaryMessageText()` 与 `Agent.compact()`：当长程多智能体协作团队或 Ralph 持久化纠错循环触发自动/手动上下文压缩时，自动将团队花名册、DAG 任务节点/CAS 版本号/依赖/目标文件/产出摘要及活跃 Ralph 轮次/验收命令/已排除死路写入结构化 `<team-ledger>`，杜绝压缩后失忆或重复建团。
- **分层故障定位引擎 v2：ANSI 剥离 · Java/Kotlin 栈帧 · WSL⇄Windows 路径互通**（`src/fault-localize.js`）：
  - 解析报错栈前自动清洗 ANSI 终端颜色转义码；新增 Java / Kotlin / Scala / Groovy 无列号栈帧（`at com.app.Svc.run(Svc.java:142)`）解析并自动过滤 JDK / Spring / Hibernate 等框架噪声帧；新增 `normalizeWslFramePath()` 在 Windows 宿主机将 WSL `/mnt/<drive>/...` 路径自动转为 `<DRIVE>:\...` 精准打开源码窗口。
- **AST 代码地图（`RepoMap`）精度升级**（`src/tools/repomap.js`）：
  - 新增 `.vue` / `.svelte` 单文件组件 `<script>` 块符号大纲提取（自动保留真实文件行号偏移）；JS/TS 补齐顶层非导出箭头函数提取；Python 大纲自动携带紧邻函数/类的装饰器前缀（如 `@app.route(...)` / `@router.get(...)`），一眼定位所有路由与入口。
- **测试**：新增 `test/janus-2490.test.mjs`，端到端验证 `coerceInputToSchema` 全类纠偏与 `Agent.runTools()` 零重试执行、`formatTeamCompactionBlock` & `summaryMessageText` 团队/Ralph 跨压缩保真、`parseStackFrames` ANSI/Java/WSL 路径解析及 `extractOutline` Vue/JS/Python 装饰器提取。

## 2.48.0 · 2026-12-30 · 并发多 Key 池防误伤与指数退避 · 零失忆证据保留掩码 · 子 Agent 结构视野与轨迹诊断 v2

围绕高并发多子 Agent 场景下的请求可靠性、长程上下文保真度与全局性能诊断，对底层架构做出 4 项精细化升级：

- **多 API Key 池并发竞态修复 + `Retry-After` 尊重 + 指数退避**（`src/key-pool.js`、`src/providers/index.js`）：
  - `KeyPool.rotateOnError(statusOrCode, cooldownMs, failedKey)` 精准冷却实际报错的 `failedKey`；当并发子 Agent A/B 共享同一 `KeyPool` 且 B 已将池指针切到新健康 Key 时，A 迟到的 429 回调不再误冷却健康 Key 引发雪崩，并直接复用当前健康 Key 重试；
  - 优先尊重服务端 `Retry-After` 响应头（`retryAfterMs`，上限 30m），同一 Key 连续失败按 `min(30m, base × 2^min(failures, 4))` 指数退避；`status()` 新增 `successes` 成功计数（严格零明文泄露）。
- **Tier-1 观测掩码高价值中间段证据自动摘录**（`src/context.js`）：
  - 新增 `extractPreservedMiddleSignals()` 并集成进 `maskObservations()`：在折叠超长早期工具输出中间段前，毫秒级扫描提取其中的 `FAIL` / `AssertionError` / `Traceback` / `Error:` / `Exit code: [1-9]` / `[+]` / `VULNERABLE` / `flag{...}` 等高信号行（最多 8 行 / 900 字符）嵌入掩码块，零 LLM 消耗杜绝长日志掩码后的上下文失忆，同时保持二次掩码严格幂等。
- **内置子 Agent 结构视野补齐**（`src/agents.js`）：
  - 将纯只读的 `RepoMap` 加入 `READ_ONLY_TOOLS` 并发只读白名单，并为 `explore`、`plan`、`reviewer`、`tester` 补齐 `RepoMap` AST 结构地图能力与提示词指引（在保持 `explore`/`plan` 严格只读并发免确认的前提下显著减少盲目探索轮次）。
- **会话轨迹诊断引擎 v2**（`src/trajectory-doctor.js`、`desktop/main/main.js`）：
  - `analyzeSessionTrajectory()` 接入活跃 `AgentTeam` 快照、`toolScheduler` 与 `outputFold` 遥测，新增识别同波次写冲突（`TEAM_WRITE_CONFLICT`）、失败阻塞任务（`TEAM_FAILED_TASKS`）、超 20 分钟孤儿进行中锁（`TEAM_STALE_LOCK`）与慢工具瓶颈（`SLOW_TOOL_BOTTLENECK`，均耗 ≥15s），并汇总输出 `efficiency` 省 Token 统计。
- **测试**：新增 `test/janus-2480.test.mjs`，端到端验证 `KeyPool` 并发兄弟子 Agent 防误伤、`Retry-After` 与指数退避、`maskObservations` 中间段证据保留与幂等性、`BUILTIN_AGENTS` 只读 `RepoMap` 升级及 `trajectory-doctor` 团队/慢工具诊断。

## 2.47.0 · 2026-12-30 · Agent 核心引擎与运行时架构深度优化：只读批次去重调度 · 关键路径 DAG · 智能栈帧折叠 v2 与自诊断升级

聚焦 Agent 运行时吞吐、上下文信噪比、多智能体长程可靠性与工程排障精准度，对核心执行引擎做系统性底层优化：

- **工具并行调度器：同批次幂等只读去重合并 + 有界并发池 + 耗时遥测**（新增 `src/tool-scheduler.js`，接入 `src/agent.js`、`desktop/main/main.js`、`desktop/renderer/src/context-hud-modal.js`）：
  - 新增 `canonicalReadDedupeKey()`、`planReadBatch()`、`runWithConcurrency()` 与 `ToolSchedulerStats`：在 `Agent.runTools()` 并行只读批次中，对参数规范化一致的重复 `Read`/`Glob`/`Grep`/`RepoMap`/`LS` 仅执行首条并由后续项零 I/O 复用结果，大幅压缩模型突发重复读取带来的上下文 Token 膨胀；
  - 对并行只读批次施加默认 8 路有界并发信号量（实时响应 `AbortSignal`），避免单轮 20+ 并发调用打爆句柄或触发限流；`/context` 体检面板新增「并行调度与去重加速」遥测卡片。
- **AgentTeam 关键路径优先 DAG 调度 · 冲突安全子集与孤儿锁自愈**（`src/agent-team.js`、`src/tools/agent-team.js`、`src/agent.js`）：
  - `computeDagWaves()` 新增反向动态规划计算节点剩余链深度并输出全局 `criticalPathIds`；`getReadyTasks()` 在同优先级下自动优先排程关键路径任务缩短总完工时间（Makespan）；
  - `buildWaveDispatchPrompt()` 为关键路径任务标注 `★关键路径`，并在同波次存在 `target_files` 写冲突时自动算出最大无冲突可执行子集 `safeBatchIds` 与顺延列表 `deferredIds`；
  - 新增 `reapStaleInProgress()` 与 `AgentTeam(action="reap_stale")`：`Agent.pursueTeam()` 在无活跃后台子 Agent 时自动回收超 20 分钟无心跳的孤儿 `in_progress` 锁回 `pending` 并向队长告警，防止异常断联永久锁死下游 DAG。
- **智能终端输出折叠器 v2：安全依赖栈帧压缩与现代工具链去噪**（`src/output-fold.js`）：
  - 新增安全栈帧折叠通道：自动折叠连续 ≥4 行 `node:internal/`、`node_modules/`、`site-packages/`、`java.base/`、`jdk.internal.` 等三方/内部栈帧，**100% 保留全部用户源码栈帧、报错首行、断言 Diff 与受保护行**；
  - 扩展 `pytest`、`go test`（`--- PASS:`/`=== RUN`）、`vitest`/`jest`、`dotnet test`、`pnpm`/`uv`/`bun`、`vite`/`esbuild` 产物清单与 Docker BuildKit `CACHED`/`DONE` 层刷屏折叠。
- **Agent 自诊断错误恢复引擎 v2 与上下文预算审计对齐**（`src/harness.js`、`src/context-budget.js`）：
  - `errorHint()` 新增 6 类高频工程排障引导：`.git/index.lock` 锁文件、`not a git repository`、`ERR_REQUIRE_ESM` 模块冲突、Python PEP 668 `externally-managed-environment`、Docker Daemon 不可达与 `AgentTeam` CAS 版本冲突；
  - `analyzeContextBudget()` 新增 `foldSavedTokens` / `dedupeSavedTokens` 字段透传并统一为原生 JANUS 工程标准标识。
- **测试**：新增 `test/janus-2470.test.mjs`，端到端验证只读去重合并、8 路并发池限流、`Agent.runTools()` 真实批次去重与遥测、AgentTeam 关键路径排程/冲突分片/孤儿回收、`foldShellOutput` 内部栈帧折叠与 `errorHint` 6 类新增诊断。

## 2.46.0 · 2026-12-30 · Studio UI v2：浮层外观工作室（`Alt+P`）· 极光深空材质 · 杂志极简排版与全界面精细化重塑

在 v2.45.0 视觉系统基础上进一步扩展交互式实时换肤体验，并将磨砂层次与精细微交互全面铺开至首屏、对话流、审批卡、命令中心、终端与工作台：

- **浮层式「Studio 外观工作室」（`Alt+P`）**（新增 `desktop/renderer/src/studio-theme-popover.js`，接入 `main.js`、`rail.js`、`sidebar.js`、`start-workspace.js`、`shortcuts-modal.js`）：
  - 在首页动作条「外观风格」、最左栏主题图标右键、个人菜单、命令面板（`Ctrl+K`）或任意界面按 `Alt+P` 即可弹出悬浮磨砂实时调色盘，无需跳转设置页即可所见即所得切换明暗模式、4 套材质、6 套强调色、2 套对话排版、2 套信息密度与字号，并支持一键恢复 Studio 默认配置与智能视口防裁切定位。
- **4 材质 × 6 强调色 × 2 排版 × 2 密度视觉矩阵升级**（`desktop/renderer/janus-studio-ui.css`、`appearance.js`、`settings.js`）：
  - 新增第 4 套旗舰材质 **极光深空（`aurora`）**（午夜星河背景 + 霓虹青蓝极光光晕 + 冰晶玻璃边线）与第 6 套 WCAG 校验强调色 **青岚青（`cyan`）**；
  - 新增对话排版切换 **`data-chat-style`**：`cards`（卡片层次·默认）与 `editorial`（杂志极简，弱化边框、放宽行高至 `1.74` 聚焦长文阅读）；「设置 → 外观」共享同一数据源展示 4 套实时材质画廊与 6 色色板芯片。
- **全界面组件架构级精细化打磨**（`desktop/renderer/janus-studio-ui.css`）：
  - 首屏新增柔和点阵星云画布、磨砂 Bento 双卡面板与胶囊化动作条/状态徽标；
  - 对话区全面升级流式状态胶囊（`.status-line`）、带语义左侧色条的磨砂权限审批卡（`.ask.perm`）、计划与改动摘要卡、磨砂「回到底部」浮钮与轮次导航悬停预览卡；
  - 统一 Raycast 级磨砂命令中心（`.cc-window`）、顶部 Toast 通知、页内查找条、底部集成终端（`.terminal`）、设置侧栏发光活跃条与协作工作台渐变进度条的视觉质感，并完整兼容减弱动效与高对比度模式。
- **测试**：新增 `test/janus-2460.test.mjs`，端到端验证 `openStudioThemePopover` 交互式状态更新/关闭/重置、4 材质 × 6 强调色 × 2 排版 CSS 与 `applyAppearance` 映射，以及 `Alt+P` / 首页 / 左栏 / 个人菜单 / 命令面板全链路接线。

## 2.45.0 · 2026-12-30 · Studio UI 视觉重构与精细化大改 · 1-Click 报错恢复 · 自动 Pro→Flash 分层与附件即诊 v2

围绕界面视觉质感跃迁与高频操作零摩擦体验，对桌面端整体视觉系统进行系统性重构，并补齐出错即恢复、云端自动快慢分层与日常开发附件即诊：

- **Studio UI 视觉重构与精细化设计系统**（新增 `desktop/renderer/janus-studio-ui.css`，接入 `index.html`、`appearance.js`、`settings.js`、`rail.js`、`main.js`）：
  - 全新设计 **3 套表面材质**（默认 `studio` 曜石深蓝灰/雪瓷白配星云微光与 1px 镜面顶边、`obsidian` 极简纯黑聚焦、`paper` 温润书房护眼）× **5 套 WCAG 校验强调色**（默认 `deepseek` 极光蓝、`green` 翡翠绿、`indigo` 星辰靛、`amber` 琥珀金、`rose` 珊瑚绯）× **2 套信息密度**（`comfortable` 舒展 / `compact` 高密专业），并修复旧深色模式 `--dom` 硬编码绿色问题让 5 套强调色贯通全局；
  - 「设置 → 外观」升级为 **可视化材质预览画廊 + 5 色色板芯片**，所有改动即时生效免重启；最左栏主题图标新增 **右键外观快切菜单**（左键仍保持一键深浅切换）；
  - 精细打磨全站界面细节：首屏 Bento 双卡面板与柔和星云氛围光晕、悬浮磨砂输入框（`backdrop-filter` + 焦点光环 + 渐变主发送按钮）、磨砂顶栏与数值等宽胶囊、左侧发光活跃条、精致代码块/Markdown 引用与表头、思考过程卡、协作工作台卡片及自定义细滚动条，完整适配 `reduced-motion` 与高对比度模式。
- **1-Click 上下文报错恢复条 & 工具语义精修**（新增 `desktop/renderer/src/error-recovery.js`，接入 `transcript.js`、`main.js`、`workspace-mode.js`、`shortcuts-modal.js`）：
  - 新增纯函数 `classifyErrorRecoveryActions()`，对话报错卡片自动按 5 大类错误（402 余额/配额、401/403 鉴权、413/context length 上下文超限、422/`reasoning_content` 思考链、429/503/超时拥堵）渲染 1-Click 恢复按钮（换模型、打开服务商设置、`/prune`、`/compact`、立即重试）；
  - 对话流 `NAMES`/`VERBS`/`COUNT` 补齐 `AgentTeam`（「团队协作」）与 `RalphCheck`（「Ralph 验收」）专属显示；首页自动模式补入「多智能体协作团队」快捷卡，快捷键速查表同步更新 `/team`、`/ralph`、`/trajectory` 新语法。
- **开箱即用云端 Pro → Flash 快模型自动分层**（`src/config.js`）：
  - 新增 `defaultFastModelFor(main)` 并升级 `fastModelSpec()`：当用户未手填 `subagentModel` 时，云端旗舰主模型自动配对同族快模型承担只读探索与快速队员任务（`deepseek-v4-pro` → `deepseek-v4.1-flash`、`deepseek-reasoner` → `deepseek-chat`、`glm-5.4`/`glm-5.3` → `glm-5.3-flash`）；支持 `autoFastTier: false` 或 `subagentModel: 'inherit'` 显式关闭，对 Basalt/Strata 本机单槽模型严格返回 `undefined` 绝不跨云。
- **附件拖入 0ms 智能即诊 v2：日常开发/日志/数据/运维全覆盖**（`desktop/renderer/src/attachment-triage.js`）：
  - 在原有安全/逆向/取证规则之外新增 4 组日常高频规则：源代码（`.js/.ts/.py/.go/.rs/.java/.c` 等 → 走读架构/安全审查）、崩溃日志（`.log/.stacktrace` → 根因排查 + 一键 `/ralph` 自动修到全绿）、数据表/库（`.csv/.tsv/.parquet/.sqlite/.db` → 统计洞察/SQL 建表）、配置与基础设施（`Dockerfile/.yaml/.toml/.nginx/.env` → 配置审查与安全加固）。
- **测试**：新增 `test/janus-2450.test.mjs`，端到端验证 `defaultFastModelFor`/`fastModelSpec` 自动分层与本地隔离、`classifyErrorRecoveryActions` 五类错误分流、附件分诊 v2 规则、Studio UI 视觉系统/材质预览/色板/右键快切与桌面端全接线。

## 2.44.0 · 2026-12-30 · 一键自动拆解启动 DAG · `/team`·`/ralph` 零弹窗直跑 · 输入框即诊 v3 与 DeepSeek OpenAI 思考采样适配

围绕日常使用丝滑度与全开发/排障/攻防场景深度适配，补齐从一句话意图到多智能体自动落地之间的体验断层：

- **零摩擦「一键组建 + AI 自动拆解 DAG 并启动」& 失败任务转 Ralph**（`src/agent-team.js`、`desktop/main/manager.js`、`desktop/main/main.js`、`desktop/renderer/src/team-workbench-modal.js`）：
  - 新增 `AgentTeam.buildPlanPrompt()`、`manager.planAndRunTeam()` 与 `team.planAndRun` IPC：在工作台建团页点击「⚡ 组建并自动拆解启动」或在空任务板输入目标点击启动，队长即刻摸清工作区、调用 `add_task` 生成无同波次写冲突的 DAG，并直接并发跑起 Wave 1→N（告别手动建空团后再逐个手填 T1/T2 的繁琐）；
  - 看板中所有 `failed` / `blocked` 任务卡片新增「🔁 转入 Ralph 纠错」按钮，一键携带任务目标与失败原因切入 Ralph 持久化迭代收敛闭环。
- **桌面端 `/team` & `/ralph` 零弹窗智能直跑 + 顶栏状态增强**（新增共享纯函数 `desktop/renderer/src/slash-team-parse.js`，接入 `src/deepseek-harness.js`、`desktop/renderer/src/main.js`、`composer.js`、`src/main.js`）：
  - 输入 `/team <目标>` 自动按当前工作域智能匹配团队预设（攻防→`security-raid`、取证→`dfir-squad`、研报→`deep-research`、编程→`fullstack-dev`）并零弹窗直跑 `team.planAndRun`；同步支持 `/team dispatch --auto`、`/team auto [on|off]`、`/team report`、`/team dissolve` 与 CLI `/team plan <目标>`；
  - 输入 `/ralph <目标> [--check "npm test"] [--rounds 6]` 直接在桌面端开跑全自主多轮收敛，`/ralph stop` 一键叫停；顶栏团队胶囊实时展示 `⚡`（全自动波次）与 `⚠`（写冲突预警）。
- **输入框 0ms 本地智能即诊 v3：开发排障与审查全场景覆盖**（`desktop/renderer/src/input-triage.js`）：
  - 粘贴 Python Traceback / Node 堆栈 / `AssertionError` / `npm ERR!` / Rust·Go·TS·Java 报错时，0ms 弹出「定位根因并最小修复」与「⚡ 填入 `/ralph` 自动修到全绿」芯片；
  - 粘贴 Git Diff / Unified Patch 时，0ms 弹出「独立代码与安全审查」与「补齐回归测试」芯片；粘贴结构化 JSON 片段时，0ms 弹出「结构解读与字段排查」与「复制格式化 JSON」芯片。
- **DeepSeek OpenAI 兼容协议思考模式防冲突适配**（`src/providers/openai.js`）：
  - 在 `OpenAIProvider` 构造请求体时先计算 `requestExtras`，当 DeepSeek 启用 `thinking: enabled` 或运行 `deepseek-v4*` / `deepseek-reasoner` / `deepseek-r1` 思考模式时自动跳过 `temperature` / `top_p`，并在 `deepseek-v4*` / `deepseek-flash` 下同步透传 `thinking` 与 `reasoning_effort`，消除多余 400 重试延迟。
- **测试**：新增 `test/janus-2440.test.mjs`，端到端验证 `buildPlanPrompt`、共享斜杠命令解析器、输入框即诊 v3（报错栈 / Git Diff / JSON）、DeepSeek OpenAI 思考采样跳过逻辑与桌面端/CLI 全接线。

## 2.43.0 · 2026-12-29 · 工作流 `team` 0ms 预建图 · 自定义团队模板库与 Harness 轨迹性能剖析

进一步消除多智能体工作流首轮建团延迟，沉淀可复用团队配置并提供可视化性能与缓存剖析：

- **工作流 `team` 步骤 0ms 确定性预初始化**（`src/workflow.js`、`desktop/main/manager.js`、`src/main.js`）：
  - 新增 `resolveTeamStepSpec()` 与工作流驱动 `driver.setupTeam`：运行内置 `deepseek-agent-team` 或任意含 `team` 步骤的自定义工作流（桌面端与 CLI 双端生效）时，引擎在首轮请求发出前即 0ms 确定性建立 `AgentTeam` 共享任务板、完整 DAG 依赖与 `autoAdvance` 全自动波次开关；
  - `stepMessage` 自动切换直跑模式，省去队长先调 `create_team` 的额外轮次与漏抄依赖风险，第一轮即直接并发派发 Wave 1 READY 任务并由 `pursueTeam` 自动跑完后续波次。
- **可跨会话复用的自定义团队模板库**（`src/agent-team.js`、`desktop/main/manager.js`、`desktop/main/main.js`、`desktop/renderer/src/team-workbench-modal.js`）：
  - 新增 `listTeamTemplates()` / `saveTeamTemplate()` / `deleteTeamTemplate()`（原子写入 `~/.solo/teams/_templates.json`，自动敏感词脱敏）与 `team.exportAsTemplate()`，接入 `team.templates` / `team.saveTemplate` / `team.deleteTemplate` 三个 IPC 通道；
  - 协作工作台活跃顶栏新增「存为模板」按钮，建团页新增「我的自定义团队模板」专区，支持一键「从模板组建」（自动恢复自定义队员、Pro/Flash 模型层级、思考力度与 DAG 蓝图）及删除管理。
- **DeepSeek Harness 轨迹性能剖析 & 缓存命中趋势可视化**（`src/deepseek-harness.js`、`desktop/main/manager.js`、`desktop/renderer/src/team-workbench-modal.js`、`desktop/renderer/team-workbench.css`）：
  - 新增 `analyzeTrajectory()` 与 `TrajectoryStore.analyze()`，按工具聚合调用次数、错误率、平均/峰值/累计耗时，按执行体（Captain / 队员）统计事件与缓存命中分布，并生成最近 24 次响应的前缀缓存命中率序列（标注单轮骤降 ≥30% 的断层点）；
  - 执行轨迹页新增纯零依赖趋势柱图与 Top 5 工具耗时/执行体分布面板，导出 Markdown 轨迹报告同步包含工具耗时统计表。
- **测试**：新增 `test/janus-2430.test.mjs`，端到端验证工作流 `team` 步骤 0ms 预建图直跑、自定义团队模板持久化与密钥脱敏、`analyzeTrajectory()` 性能与断层趋势剖析及桌面端/CLI 全接线。

## 2.42.0 · 2026-12-29 · 多智能体全自主多波次推进（`pursueTeam`）· 看板内联 CAS 编辑器与 CLI `/team` 全量对齐

补齐多智能体协作团队的全自主多波次闭环、可视化内联编辑与终端 CLI 全量运维能力：

- **多智能体全自主多波次推进引擎（`Agent.pursueTeam` + `autoAdvance`）**（`src/agent.js`、`src/agent-team.js`、`src/tools/agent-team.js`、`desktop/main/manager.js`、`desktop/main/main.js`）：
  - `AgentTeam` 新增 `autoAdvance` / `maxAutoWaves` 状态、`setAutoAdvance()` 方法与单一真源派发器 `buildWaveDispatchPrompt()`（桌面端、CLI 与 `pursueTeam` 共享，自动附带同波次写冲突串行化提醒）；`AgentTeam` 工具同步补齐 `set_auto_advance` 与 `create_team(auto_advance: true)`；
  - `Agent.pursueTeam(signal)` 与 `pursueGoal` / `pursueRalph` 并列接入主会话闭环：开启全自动波次后，每轮完成自动检查并推进新解锁的 READY 波次，直至全部 DAG 任务完成（自动关闭并播报）；遇到「交叉复核」或「失败/阻塞」自动暂停等待人工介入；连续两波 READY 签名无推进时自动触发防空转停滞熔断，并受最大波次上限保护。
- **团队工作台内联 CAS 编辑器与右侧常驻卡升级**（`desktop/renderer/src/team-workbench-modal.js`、`desktop/renderer/src/panel.js`）：
  - 顶栏新增「全自动跑完」一键启动与「自动波次」实时开关（接入 `team.setAutoAdvance` IPC），右侧常驻团队停靠卡同步展示 `⚡ 自动波次` 与 `⚠ N 写冲突` 徽标及一键启停按钮；
  - 共享任务板待就绪/失败卡片新增「编辑」按钮，展开内联表单直接修改标题、角色、优先级、`blockedBy` 依赖、目标改动文件与描述，并携带 CAS `expectedVersion` 提交保存；执行轨迹新增「缓存断层」快捷筛选芯片直看 `cache.drop` 预警。
- **CLI `/team` & `/trajectory` 全能力对齐**（`src/main.js`）：
  - 终端 CLI 新增 `/team waves`（ASCII 波次拓扑与写冲突视图）、`/team dispatch [--auto]`（立即派发就绪波次，支持 `--auto` 全自动推进）、`/team auto [on|off]` 与 `/team report`（输出完整 Markdown 战报）；`/trajectory` 直接展示 DeepSeek 前缀缓存健康度评级、断层次数与估算节省金额。
- **测试**：新增 `test/janus-2420.test.mjs`，端到端验证 `pursueTeam` 多波次全自主收敛、防空转熔断、复核自动暂停、写冲突波次提示、ASCII 波次拓扑与桌面/CLI 全接线。

## 2.41.0 · 2026-12-29 · 花名册自动分层（Pro + Flash）· 同波次写冲突护栏 · Harness 全周期钩子与工作台精修

把多智能体团队的模型分层调度、并发写安全、DeepSeek Harness 插件微内核与 Ralph 交接提取全部打通到生产可用状态：

- **花名册自动分层调度（DeepSeek Pro 主控 + Flash 并行）**（`src/runtime.js`、`src/agent.js`）：
  - `makeSubagent` 修复并增强 `req.model: 'fast'` / `'inherit'` 语义解析与 `req.effort` 覆盖（完整保留本机单槽模型不跨槽护栏）；
  - 通过 `Task(team_task_id)` 派发子代理时，自动按共享任务板与花名册继承目标队员的 `agentType`、`model` 层级（如 `builder-a` / `tester` 自动走 DeepSeek Flash 快模型分层，`architect` / `reviewer` 保留主旗舰模型）与 `effort` 思考力度，并将 `teamTaskId` / `memberId` / `memberTier` 写入事件轨迹。
- **DAG 同波次并发文件写冲突检测 & `AgentTeam` 工具全量对齐**（`src/agent-team.js`、`src/tools/agent-team.js`）：
  - 任务节点新增 `files`（`target_files`）声明字段；`computeDagWaves()` 自动检测同一并行波次内尚未完成任务的目标文件重叠（`fileConflicts`），在任务板提示词、工具返回值与桌面 DAG 拓扑栏中即时预警，避免并发队员改写同一文件；
  - `AgentTeam` 工具补齐 `add_member`、`retry_task`、`delete_task`、`export_report` 与 `target_files`，与桌面工作台能力 100% 对齐。
- **Harness 微内核全生命周期钩子 · DeepSeek 缓存断层预警器 · Ralph 结构化交接提取**（`src/deepseek-harness.js`、`src/agent.js`、`src/workflow.js`）：
  - `HarnessPluginKernel` 正式在主循环中贯通 `beforeRequest` / `afterResponse` / `beforeTool` / `afterTool` / `onEvent` 五大生命周期钩子，新增内置可逆插件 **`deepseek-cache-guard`（DeepSeek 缓存断层预警器）**，热缓存（≥50%）单轮骤降 ≥30% 时自动落盘 `cache.drop` 预警事件；
  - 新增 `parseRalphHandoverFields()`，在 `Agent.pursueRalph()` 与工作流 `ralph` 步骤中自动抽取助手回复里的「已确认进展」与「失败路径」写入下轮交接简报，不再丢失关键排障经验。
- **工作台交互精修、Bug 修复与实时活动流程图升级**（`desktop/main/manager.js`、`desktop/main/main.js`、`desktop/renderer/src/team-workbench-modal.js`、`team-workbench.css`、`panel.js`）：
  - 修复 `v2.40.0` 复核态看板卡片误重复显示「导出战报」按钮的问题；点击「退回」改为弹出 `promptDialog` 录入真实返工意见并注入下次派发上下文；
  - 花名册队员卡支持 1-click 实时切换 `fast`（快模型分层）↔ `inherit`（旗舰主模型）与思考力度（新增 `team.updateMember` IPC）；看板任务卡展示目标文件、交付物与复核意见芯片；顶栏与轨迹页新增一键本地下载 `.md` / `.jsonl` 文件；
  - 右侧实时活动流程图（`panel.js:pushTool`）将 `AgentTeam` 与 `RalphCheck` 映射为 `team` / `ralph` 专属节点图标。
- **测试**：新增 `test/janus-2410.test.mjs`，端到端验证花名册自动分层调度、同波次文件写冲突检测、工具全量动作对齐、Harness 五大钩子与缓存断层预警、Ralph 结构化交接提取及工作台修复与 IPC/FlowView 接线。

## 2.40.0 · 2026-12-29 · `Task(team_task_id)` DAG 原生全自动耦合 · 交互式波次定位 · 动态扩容与协作战报导出

打通子代理派发与多智能体共享任务板之间的最后一公里，实现零摩擦 DAG 波次自动推进与完整团队运维体验：

- **`Task(team_task_id)` × `AgentTeam` DAG 原生全自动耦合**（`src/tools/agent.js`、`src/agent.js`、`src/agent-team.js`、`src/workflow.js`、`src/runtime.js`、`desktop/main/manager.js`）：
  - `Task` 工具新增 `team_task_id` 与 `team_require_review` 参数：队长派发子代理并传入 `team_task_id` 时，运行时自动对该任务执行乐观锁 CAS 原子认领（前置依赖未满足立即拦截防空转），并自动注入 `<team-task-assignment>` 上下文（含任务要求、历史退回意见、已完成上游依赖的结果摘要与交付物、以及该队员未读邮箱）；
  - 子代理正常完成且尚未手动回写任务板时，运行时自动将其流转为 `completed`（或 `team_require_review: true` 时流转为 `review` 并向审查员发邮箱通知），归档真实改动文件为 `deliverables`，并在返回结果尾部附带 `[AgentTeam Auto-Sync: ... newly unblocked READY tasks: ...]`，让队长下一轮直接并发派发下一波次；子代理失败/超时/阻塞时自动调用 `failTask` 并向队长发送 `blocker` 告警。
- **团队运维增强与交互式体验升级**（`src/agent-team.js`、`desktop/main/manager.js`、`desktop/main/main.js`、`desktop/renderer/src/team-workbench-modal.js`、`team-workbench.css`、`flow.js`、`composer.js`、`main.js`）：
  - `AgentTeam` 新增 `retryTask()`（一键重置失败/阻塞任务回待就绪并递增 CAS 版本）、`deleteTask()`（删除节点并自动清理下游悬空 `blockedBy`）、`addMember()`（运行中动态新增自定义专职队员）与 `exportReportMarkdown()`（导出含花名册、DAG 交付物表、邮箱交接记录与 Ralph 收敛记录的完整 Markdown 战报），并接入 4 个对应 IPC 通道；
  - 团队工作台 DAG 波次节点升级为可点击按钮（点击即平滑滚动并蓝框高亮对应看板任务卡），看板新增「重试 / 删除」操作按钮，花名册页新增内联「新增队员」表单，顶栏新增一键「导出战报」；
  - 实时工作流 SVG 流程图（`FLOW_KIND`）补齐 `team`（多智能体团队）与 `ralph`（Ralph 迭代）专属图标与标签；输入框左下角 `+` 快捷菜单新增「多智能体协作团队…（`Alt+T`）」与「Ralph 迭代纠错 / 执行轨迹…（`Alt+J`）」直达入口。
- **测试**：新增 `test/janus-2400.test.mjs`，端到端验证 `Task(team_task_id)` 自动 CAS 认领、上游产物透传、完成自动解锁下游、`team_require_review` 自动送审、失败自动告警、未就绪依赖拦截、队员扩容/任务重试删除/战报导出及前端与流程图接线。

## 2.39.0 · 2026-12-29 · Ralph 全自主多轮收敛闭环 · DAG 拓扑可视化 · 工作流编辑器升级与右侧常驻团队停靠卡

在 `v2.38.0` 基础上进一步打通 DeepSeek Harness 全自主收敛、可视化编排与 CLI 端到端体验：

- **Ralph 全自主多轮收敛闭环**（`src/agent.js`、`src/deepseek-harness.js`）：
  - 新增 `Agent.pursueRalph()` 自主收敛循环：通过 `/ralph` 或工作台启动 Ralph 后，每轮结束自动运行确定性 `checkCommand`（自动经 `securityScopeGuard` 范围护栏校验并在对话中显示 `RalphCheck` 步骤卡）或解析 `RALPH_VERDICT`；未通过时自动微压缩早期工具输出并携带结构化交接简报、失败回显与死路清单进入下一轮，直至退出码为 `0` 收敛通过或达上限，无需人工逐轮催促；
  - 新增 `diagnoseDeepSeekCache()` 前缀缓存健康度诊断：基于事件轨迹分析综合缓存命中率、单轮骤降 ≥30% 的断层次数、累计节省金额与实操优化建议，直入执行轨迹面板。
- **DAG 依赖波次可视化拓扑 & 右侧工作台常驻团队停靠卡**（`src/agent-team.js`、`desktop/renderer/src/team-workbench-modal.js`、`team-workbench.css`、`panel.js`、`main.js`、`workspace-mode.js`）：
  - `AgentTeam.computeDagWaves()` 自动按 Kahn 拓扑分层计算并行波次（Wave 1 → Wave N）、关键路径深度与依赖边状态，并在工作台「共享任务板」顶部实时渲染可视化 DAG 波次图；
  - 右侧工作台「子 Agent」页顶部新增常驻 **协作团队与 Ralph 停靠卡**（无需弹窗遮挡对话即可边聊边看团队进度条、一键派发就绪任务、一键打开 DAG 工作台或轨迹面板）；首页「编程」工作域新增「多智能体团队攻坚」与「Ralph 迭代纠错」一键快捷卡片。
- **可视化工作流编辑器原生支持 `team` / `ralph` / `forkContext`**（`desktop/renderer/src/workflows.js`）：
  - 工作流编辑器步骤类型下拉与底部新增栏补齐「多智能体团队（`team`）」与「Ralph 迭代（`ralph`）」，支持可视化配置团队预设、DAG 任务节点与 `blockedBy` 依赖、Ralph 目标/验收命令/最大轮次，并为「并行子 Agent」步骤增加「上下文继承派生（`fork_context: true`）」勾选开关。
- **DeepSeek 专属排障与终端 CLI 全能力对齐**（`src/providers/common.js`、`src/main.js`）：
  - 新增 `deepseekBusinessError()`：精准识别 DeepSeek `HTTP 402` 余额不足（直出充值入口且不白白重试）、`400/422` `reasoning_content` 推理链校验错误与 `503` 高负载提示；
  - 终端 CLI 新增 `/team [status|create|dissolve]`、`/ralph <目标> [--check 命令] [--rounds N]`、`/trajectory [md|jsonl]` 交互命令，与桌面端能力完全对齐。
- **测试**：新增 `test/janus-2390.test.mjs`，覆盖全自主 Ralph 多轮收敛、DAG 拓扑波次计算、DeepSeek 前缀缓存诊断、DeepSeek 402/422/503 错误诊断及工作流编辑器/右侧停靠卡/CLI 接线验证。

## 2.38.0 · 2026-12-29 · DeepSeek Harness 原生内核 · 多智能体协作团队（AgentTeam DAG）· 工作流与桌面体验全面升级

围绕 DeepSeek 全栈深度适配、原生多智能体协作团队、工作流引擎扩展与桌面端交互优化，发布大版本升级：

- **DeepSeek Harness 运行时内核与全系模型深度适配**（新增 `src/deepseek-harness.js`，接入 `src/config.js`、`src/agent.js`、`src/runtime.js`、`src/tools/agent.js`、`src/providers/openai.js`、`harness/run-agent.sh`）：
  - **DeepSeek 优先默认配置**：默认模型升级为 `deepseek-v4-pro`，内置 `deepseek`（Messages 协议）与 `deepseek-openai`（OpenAI 兼容）双预设，补全 `deepseek-v4-pro` / `deepseek-v4.1-flash` / `deepseek-flash` / `deepseek-reasoner` / `deepseek-v3.2` 能力与缓存节省核算，支持 `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens` 精准计数；
  - **只追加事件轨迹（`TrajectoryStore`）**：实时记录模型调用、工具执行、子代理派生、团队 DAG 与 Ralph 迭代事件至 `~/.solo/trajectories/<sid>.jsonl`，支持条件筛选、统计、历史消息合成回放、Markdown/JSONL 导出与按轮次一键分叉；
  - **可逆插件微内核（`HarnessPluginKernel`）**：支持运行时钩子模块的热注册、安全卸载与实时启停开关；
  - **上下文继承派生（`subagent_fork`）**：`Task` 工具新增 `fork_context: true`，子代理可继承父会话近期对话摘要、已确认笔记、死路账本、已读文件与活跃团队任务板快照；
  - **Ralph 持久化迭代纠错引擎**：支持固定总目标 + 每轮全新干净上下文 + 结构化交接简报 + 确定性验收命令循环纠错，避免长上下文漂移与重复踩坑。
- **原生多智能体协作团队引擎（`AgentTeam`）**（新增 `src/agent-team.js`、`src/tools/agent-team.js`，接入 `src/tools/index.js`、`src/runtime.js`、`desktop/main/manager.js`、`desktop/main/main.js`）：
  - 内置 4 套预设团队拓扑：`fullstack-dev`（全栈工程）、`deep-research`（深度研报）、`security-raid`（攻防协同）、`dfir-squad`（取证应急），支持 Pro 主控 + Flash 并行分层；
  - **共享任务 DAG + 乐观锁 CAS 认领**：支持 `blockedBy` 依赖门控、DFS 环检测、前置任务完成自动解锁下游就绪任务，以及基于 `expected_version` 的 Compare-and-Set 原子认领防并发冲突；
  - **队员点对点/广播邮箱 & 交叉复核闸门**：支持 `info` / `handoff` / `review_request` / `blocker` / `finding` 消息与已读回执，支持 `in_progress → review → completed / reject` 质量闭环；主 Agent 与子 Agent 共享同一团队实例；本机单槽模型（Basalt/Strata/Ollama）自动遵循顺序执行护栏。
- **工作流引擎深度优化**（`src/workflow.js`、`src/workflow-router.js`、`desktop/renderer/src/workflow-*.js`、`workspace-mode.js`）：
  - 新增 `team`（团队 DAG 协同）与 `ralph`（Ralph 持久化迭代收敛）两种原生步骤类型，并为 `parallel` 步骤增加 `forkContext: true` 支持；
  - 新增 3 条内置协作工作流：`deepseek-agent-team`（多智能体协作团队攻坚）、`ralph-iterative-fix`（Ralph 持久化迭代纠错闭环）、`deepseek-deep-architect`（深度架构并行设计与分叉实现），接入智能路由推荐与 DeepSeek 运行模式提示。
- **桌面端 UI/UX 全面升级与配置精简**（新增 `desktop/renderer/src/team-workbench-modal.js`、`desktop/renderer/team-workbench.css`，接入 `main.js`、`session-toolbar.js`、`composer.js`、`shortcuts-modal.js`、`settings.js`、`importer.js`、`src/prompt.js`）：
  - 新增三标签「多智能体协作团队 & DeepSeek Harness 工作台」（共享任务板四列 DAG 看板 · 队员花名册与实时邮箱 · 执行轨迹/Ralph/插件内核），接入 `/team`、`/ralph`、`/trajectory`、`/fork-agent` 斜杠命令、`Ctrl+K` 面板与 `Alt+T` / `Alt+J` 全局快捷键；
  - 会话顶栏新增实时「协作团队进度胶囊」与「DeepSeek Prefix Cache 命中率胶囊」；「模型服务」页顶部新增「DeepSeek Harness 快速接入与 Pro + Flash 一键分层」卡片；
  - 移除外部 Claude 协作配置导入、`.claude/` 目录与 `CLAUDE.md` 扫描（保留内部 Messages 协议供 DeepSeek/GLM/Kimi/Qwen 等服务复用），同步清理项目文档与源码中的冗余第三方引用文案。
- **测试**：新增 `test/janus-2380.test.mjs`，覆盖 DeepSeek Harness 核心、AgentTeam DAG/CAS/邮箱、工作流 `team`/`ralph`/`forkContext`、Claude 协作清理与桌面端 UI/IPC 接线验证。

## 2.37.0 · 2026-12-23 · JANUS 专属 CTF 攻防专家人格（v3.0）· 智谱 GLM-5.4 全协议深度适配与长思考防超时

围绕实战 CTF / AWDP 攻防回答规范与智谱旗舰 GLM-5.4（Loop Transformer）高稳定性接入，新增 2 项核心升级：

- **JANUS 专属「CTF 攻防专家人格」（v3.0 · `/persona`）**（新增 `src/ctf-persona.js`，接入 `src/runtime.js`、`desktop/main/main.js`、`desktop/main/services.js`、`desktop/renderer/src/main.js`、`composer.js`、`settings.js`）：
  - 仅在 Work「攻防」模式或自动模式识别为攻防/CTF/AWDP 场景时动态追加到系统提示第二段（0% 击穿 10K+ 静态 KV 缓存前缀，不影响编程/取证/应急/日常聊天，不触碰外部工具配置）；
  - 内置完整工程化 CTF 实战规范：原件只读与 `work/<题目名>/` 副本纪律、附件即题面与首轮即动手、上下文截断纪律、Windows 原生 + WSL 按需双环境分工（含 PowerShell→WSL 引号/CRLF 避坑）、9 大题型速战策略（Web/Pwn/Reverse/Crypto/Forensics/Misc-Stego/Malware/AI-ML/OSINT）、AWDP 极速 Fix+Break 同步交付、宽容多前缀 Flag 正则、三轮止损与多路假设并行、UTF-8/LF 单文件闭环脚本铁律、ECHO 独立复核与统一结构化 CTF 回答模板（结论 / 核心思路与证据链 / 复现命令与脚本）；本机小窗模型自动切换精简单流版；
  - 桌面端新增 **`/persona`**（别名 `/ctf-persona`、`Ctrl+K`）实时预览与一键开关，并在「设置 → 常规」提供持久化 `ctfPersona` 开关（默认开启）。
- **智谱 GLM-5.4 全协议深度适配与长思考防断流**（`src/config.js`、`src/providers/anthropic.js`、`src/providers/openai.js`、`src/providers/common.js`、`src/runtime.js`）：
  - 在模型能力表登记 `glm-5.4` / `glm-5-4`：**1M（1,000,000）上下文窗口**、**128K（131,072，默认请求 65,536）输出上限**与**原生多模态看图（`vision: true`）**，不再因名称不含 `v` 误剥离截图/隐写图片；全部 5 个 GLM 预设将 `glm-5.4` 置顶为默认推荐型号；
  - **Anthropic 协议（`open.bigmodel.cn/api/anthropic` / `api.z.ai/api/anthropic`）**：修复先前未透传 GLM-5.4 思考与力度参数的问题——对强制思考型号始终传 `thinking: { type: 'enabled' }`（绝不误传 `disabled`）并映射 `output_config.effort`（`low`/`high`/`max`），屏蔽自定义温度/top_p 冲突，若第三方中转不支持对应字段则由 `learnFrom()` 收到 400/422 自动降级重试；
  - **OpenAI 协议（`paas/v4` / `coding/paas/v4`）**：兼容 `glm-5.4` 与 `glm-5-4` 连字符写法，自动启用保留式思考（`clear_thinking: false`）、`reasoning_effort` 与 `tool_stream: true`；
  - **Loop Transformer 长思考防超时**：将 `glm-5.3+` / `glm-5.4` 的响应头等待超时由 120s 放宽至 **240s**（其他 GLM 180s），流空闲超时放宽至 **300s**，避免 `max` 思考力度在大工具 Schema 下首包超时中断；新增 `glm54Guide` 执行优化守则，并在智谱 `401 / code 1000` 鉴权失败时直接提示检查 Key 是否失效/被删（不白白重试）。
- **测试**：新增 `test/janus-2370.test.mjs`（4 项），覆盖 CTF 人格完整性/隔离性/无私密路径、GLM-5.4 双协议能力表/Anthropic 思考与降级/240s 超时/401 诊断及桌面接线；公开仓库与本机全量门禁测试全部通过。

## 2.36.0 · 2026-12-23 · 跨域融合编排与 `/muteki` 工作台 · `/codec` 经典密码与熵值体检 · 0ms 私钥/API Key 防外泄脱敏

整合跨环境能力融合、Muteki 控制面桥接与容器 Harness，并在纯本地零 LLM 桌面工作流上再升一档：

- **跨域能力融合、Muteki 合规审计与 `/muteki` 工作台**（`src/capability-fusion.js`、`src/tools/capabilities.js`、`src/muteki-bridge.js`、`src/tools/muteki.js`、`src/tools/wsl.js`、`src/agents.js`、`src/env-cockpit.js`、`desktop/renderer/src/env-cockpit-modal.js`）：
  - 完善 `LocalCapabilities`、`WslEnvironment`、`WslPath` 及 `fusion`/`ir` 跨领域子 Agent：`LocalCapabilities` 支持 `domain` 分域视图、`refresh` 刷新、过期检测与无缓存即时回退；
  - `MutekiBridge` 新增只读 `validate` 动作，确定性审计 `janus.muteki.handoff/v1` 清单的 schema 不变量、只追加证据链与破坏性审批闸门，并拦截意外落入清单的 PEM 私钥 / API Key / GitHub Token / AWS Key / Bearer Token / URL 凭据；新增只读 `auditEvidenceManifest` 证据目录 SHA-256 盘点与 `buildHarnessRunSpec` 速查生成器；
  - `/env` 新增第四标签 **「编排 · Muteki · Harness」**（支持 `/muteki`、`/fusion` 与 `Ctrl+K` 直达），可查看控制面健康状态、交互式生成与校验 Handoff JSON、一键填入对话并复制 Harness v2.36.0 镜像构建命令。
- **`/codec` 编解码台 v2：经典密码 · 多字节 XOR · 香农熵体检**（`desktop/renderer/src/codec-lab.js`、`desktop/renderer/src/codec-modal.js`）：新增 Base58 双向编解码、ASCII85（`<~...~>`）、Morse 摩尔斯电码双向编解码、Atbash 镜像、Caesar 全 25 位移与 Rail Fence（2–8 轨）评分爆破、自定义 ASCII/Hex 密钥多字节重复键 XOR，以及输入框下方实时香农熵（0–8 bits/byte）与编码/密文特征判定条。
- **输入框 0ms 粘贴即诊 v2：敏感凭据防外泄护栏**（`desktop/renderer/src/input-triage.js`）：最高优先级检测误贴的 PEM 私钥、API Key、GitHub Token 与 AWS Access Key，弹出预警并提供 **「一键就地脱敏替换」**（绝不自动发送）；同步扩展识别 cURL / 原始 HTTP 报文、SSH 目标与十六进制 Shellcode 字节流。
- **JANUS Harness 镜像升级（v2.36.0）**（`Dockerfile.harness`、`harness/run-agent.sh`、`harness/README.md`、`docs/muteki-integration.md`）：新增 `HARNESS_WORK_DOMAIN` 环境变量支持与 Muteki `validate` 引导。
- **测试**：新增 `test/janus-2360.test.mjs`（5 项），连同既有公开仓库与本机全量门禁测试全部通过。

## 2.35.0 · 2026-12-19 · WSL Python 安全库自动回退 · GPU/WSL 代理智诊 · 输入框粘贴即诊 · `/codec` 随手编解码台

围绕 Windows + WSL2 + 独立 GPU 实战环境与日常零摩擦桌面体验，零外部依赖新增 4 项能力：

- **WSL Python 安全库自动回退与混跑报错智诊**（`src/wsl-env.js`、`src/tools/bash.js`）：Windows Python 报 `ModuleNotFoundError` 且 `pwn`/`Crypto`/`z3`/`angr`/`capstone`/`unicorn`/`scapy`/`volatility3`/`sympy`/`gmpy2` 已装在 WSL 时直接附加 `[WSL Python Fallback]` 改走 `wsl python3`；同步识别 ELF 误在 Windows 运行、WSL CRLF `\r\n` 换行报错与 WSL NAT 代理受限并给出一键修复思路。
- **`/env` 新增 GPU 显存 Sizing 与 WSL2 代理智诊**（`src/env-cockpit.js`、`desktop/renderer/src/env-cockpit-modal.js`）：只读读取 NVIDIA GPU 型号/总显存/空闲显存并给出 Basalt / Strata / Ollama 本地模型量化与 `hashcat` 建议；只读检测 Windows 回环代理与 `~/.wslconfig` `networkingMode` 冲突，提供一键复制 `mirrored` 配置段或 NAT 网关导出命令（不私改系统文件）。
- **输入框智能粘贴即诊（0ms 本地零 LLM）**（新增 `desktop/renderer/src/input-triage.js`，接入 `composer.js`、`composer-layout.js`）：识别 JWT（本地解码预览）、Base64/Hex（0ms 秒解预览）、`nc` TCP 靶机、Web 靶机 URL、MD5/SHA/bcrypt 哈希、CVE/GHSA 与 Windows/WSL 路径，浮现快捷复制 / 打开 `/codec` / 填入提示词芯片（绝不自动发送）。
- **`/codec` 随手编解码与哈希工作台**（新增 `desktop/renderer/src/codec-lab.js`、`desktop/renderer/src/codec-modal.js`，支持 `/codec` `/cyber` `/jwt` 与 `Ctrl+K`）：纯本地零 LLM 多层 Magic 自动剥离、JWT 无联网解析与风险提醒、单字节 XOR 255 键爆破、双向编解码、时间戳互转与 Web Crypto SHA 摘要。
- **测试**：新增 `test/janus-2350.test.mjs`（5 项）；公开仓库 673 项与本机全量门禁构建前全部通过。

## 2.34.0 · 2026-12-19 · 本机融合环境驾驶舱（`/env`）· Windows↔WSL2 深度联动 · 附件即拖即诊 · 浏览器与窗体隐私加固

面向 Windows + WSL2 混合逆向/Pwn/取证/开发实战环境与日常桌面体验，合入浏览器隐私脱敏与静态窗体文字读取，并新增三项零 LLM 消耗的环境与交互升级：

- **`/env` 本机融合环境驾驶舱与逆向/调试 MCP 一键桥接**（新增 `src/env-cockpit.js`、`desktop/renderer/src/env-cockpit-modal.js`，接入 `desktop/main/main.js`、`composer.js`、`main.js`）：输入 `/env`（或按 `Ctrl+K`）打开三标签驾驶舱——按四大场景查看 120+ Windows 工具链就绪度；自动发现本机 WSL `gdb-mdb-mcp`、`ghidra-mcp`（127.0.0.1:8080 / Ghidra 扩展目录）与 `ida-pro-mcp`（127.0.0.1:13337·8744 / IDA 与用户插件目录），经严格回环与 WSL 参数校验后支持一键写入并重载 MCP；内置 Windows ↔ WSL 实时路径互转器。
- **Windows ↔ WSL2 联合工具链升级与缺命令零成本回退**（`src/wsl-env.js`、`src/tools/bash.js`）：`WSL_TOOLS` 扩展至 42 项（补齐 `ROPgadget`、`one_gadget`、`patchelf`、`seccomp-tools`、`readelf`、`objdump`、`nm`、`r2`、`gdbserver`、`socat`、`uv`、`mdb-mcp` 等）并补全 `~/.local/bin` 探测（不冷启停着的 WSL）；Windows 本机 Bash 报「找不到程序」且工具在 WSL 可用时，自动给出 `[WSL Fallback]` 调用提示。
- **附件拖入即诊（零 LLM 快捷分诊芯片）**（新增 `desktop/renderer/src/attachment-triage.js`，接入 `composer.js`、`composer-layout.js`）：拖入 JAR/APK、ELF/PE、PCAP、取证镜像/日志或压缩隐写样本时展示场景标签与一键填入提示词芯片（绝不自动发送，与图片 OCR 按钮互不干扰）。
- **浏览器快照隐私加固、静态窗体文字读取与 Astra 模型目录**（`desktop/main/browser.js`、`desktop/main/computer-text.js`、`computer-uia.ps1`、`computer-input.ps1`、`computer.js`、`freefall-loop.js`、`computer-status.*`、`src/agent.js`、`src/astra.js` 等）：浏览器快照剥离 URL 凭据与查询串并隐藏表单值/密码框/OTP 验证码；新增 `read_window` 按阅读顺序读取静态 UIA 文本并强化输入前焦点复核；新增 GPT-6 / GPT-6.3 Astra 模型与 `ultra` 思考档位默认能力配置。
- **测试**：新增 `test/janus-2340.test.mjs`（5 项）与 `test/browser-privacy.test.mjs`（6 项）；公开仓库 668 项：`662` 通过 / `0` 失败 / `6` 跳过（5.16 s）；打包前本机全量单元测试门禁全部通过。

## 2.33.0 · 2026-12-18 · 电脑操作提速与结果核对

用原来的「电脑」就能操作。试试让 JANUS 在测试窗口点一次保存，等「已保存」出现再继续。

- **先执行一次，再核对结果。** 可以指定要等的控件或文字。找不到、匹配不唯一或失去前台时，保留已执行记录并停止后续步骤。卡片分开显示定位、操作和回看的耗时。
- **减少等待和误报。** 同一轮短时复用 Windows 控件查询进程。旧式输入框可通过长度、选区等状态发现变化。界面变化和找到预期控件分别标记。
- **及时接管。** 输入前再检查取消状态、目标窗口和落点。拖动中检测到指针偏离会停止并释放，失效的本地口令保留在输入框。子任务不能借用主会话的电脑操作权限。

在 Windows 临时测试窗实际验证了中文输入、异步提示、本机文字识别、滚动、拖动、旧画面拦截和中途取消。自绘控件测试使用测试窗自身生成的画面，未采集其他应用的桌面内容。

## 2.32.0 · 2026-12-18 · 电脑操作逐步反馈与结果核对

JANUS 内置「电脑」操控采用逐步视觉与控件反馈闭环，直接在原对话里交代任务即可，无需安装第二个应用或切换面板。

### 试试让 JANUS 操作测试文档

> 找到记事本里的测试文档，输入「本周计划」。核对第一行后停下，先别保存。

- **先看再动**。核对窗口、控件和坐标落点。控件位置变了就重新定位。找不到原生控件时，沿用 Windows 本机文字识别。
- **做一步再看结果**。每次操作后回看目标窗口，把界面变化和可用控件交给当前模型。没有看到变化时保留操作记录。相同操作连续两次没有进展，会在第三次执行前拦住。
- **随时接管**。可点击「接管」或在 JANUS 按 Ctrl+.。执行期间还支持一秒内连按两次 Esc，或通过鼠标按下、滚动和明显移动中断。部分触控板可能无法触发自动检测。
- **本地即时口令**。在最近一分钟核实过目标窗口的同一对话中，发送「电脑：向下滚动三格」。滚动后 15 秒内可以发「电脑：再来一点」。支持的单步口令不调用模型，沿用当前权限和操作记录。

本版使用 JANUS 的模型和 Windows 执行器，没有常驻录音或持续上传桌面。显式请求整屏截图后，视觉模型在同一轮还可能收到已变化的目标窗口内容区。

[查看操作示例和边界](https://github.com/tools-web/JANUS/blob/v2.32.0/docs/computer-control.md)

## 2.31.0 · 2026-12-17 · 屏幕文字定位与小工具批量准备

### 找不到控件时自动识别屏幕文字

- 桌面版优先查找 Windows 原生控件。按名称查找没有结果时，可以自动用本机文字识别定位前台窗口里的目标。纯文字模型也能等待提示、查找并单击文字按钮。
- 连续两次识别到唯一同名文字后，JANUS 再检查位置、焦点、遮挡和画面变化。输入时还会确认原生输入框可写且已经获得焦点。重名、已禁用或密码控件不会触发替代点击。
- 改进了旧版 Windows 窗体的状态标签识别。可在「设置 → 电脑操作」单独关闭自动读屏。

### 小工具增至 13 项

- 新增 fd、bat、mlr、scc、dust、typos、sd 和 duf，覆盖文件查找与预览、表格处理、代码统计、拼写检查、文本替换和磁盘用量查询。
- 在「设置 → 小工具」搜索或筛选后，可以批量下载和修复。页面显示体积和进度，点「停止后续」后当前项完成校验，余下任务暂停。
- 新增工具使用固定版本，分别校验发布压缩包和程序。下载只在需要时进行，离线时可复用已校验的缓存。

[电脑操作示例](https://github.com/tools-web/JANUS/blob/v2.31.0/docs/computer-control.md) · [工具清单和批量准备](https://github.com/tools-web/JANUS/blob/v2.31.0/docs/desktop-utilities.md)

## 2.30.0 · 2026-12-17 · 电脑控件等待与小工具按需安装

### 等控件就绪，再操作

- JANUS 可以等指定窗口打开、按钮可用或状态文字出现。等待时不抢焦点，也不会点击。
- 点击和输入可以直接按窗口、控件名称或自动化 ID 定位。遇到同名目标、控件被遮挡或输入焦点不符时停止。查找超时不会重放已执行的步骤。

### 缺少小工具时自动准备

- Windows x64 桌面版在运行本机命令前优先找已装工具。缺少 jq、yq、dasel 或 shfmt 时，默认从各项目的 GitHub 发布页下载固定版本，校验通过后直接调用。搜索文件还可以使用随包的 rg。
- 在「设置 → 小工具」查看来源、刷新状态、提前下载或修复缓存。关闭自动下载后仍可复用已有工具，无需改动系统 PATH。
- 对支持的单行 PowerShell 和 Git Bash 命令，先准备整条命令需要的工具，再执行一次。准备失败时会告诉你缺少哪一项。

[电脑操作示例](https://github.com/tools-web/JANUS/blob/v2.30.0/docs/computer-control.md) · [小工具使用图解](https://github.com/tools-web/JANUS/blob/v2.30.0/docs/desktop-utilities.md)

## 2.29.0 · 2026-12-16 · 本地文字识别与通知折叠

### 把图片变成可校对的文字

- 添加 PNG 或 JPEG 后，点「提取文字」并对照原图修改。点「用文字替换图片」后，发送的是文字附件，当前草稿里可以恢复图片。提取过程在本机完成，原文件保持不变。
- Windows 文字识别组件首次使用时从随包资源准备并校验。按 Ctrl+K 搜「电脑操作与自检」，可查看本机可用的识别语言。

### 让纯文字模型也能读屏

- 授权电脑操作后，JANUS 可以通过 `read_screen` 读取整屏或指定区域的文字，用于窗口控件无法读取的内容。识别文字会发给当前模型，结果里不附带截图。
- 指定的区域无效时停止。关闭电脑操作开关可撤销会话授权。读取图片附件无需打开电脑操作。

### 长任务里的消息更容易看清

- 连续的后台命令成功、缓存整理和后台结果提醒合并成一条摘要。失败、警告和待处理消息保持可见。
- 点摘要查看明细。按 Alt+C 可一起展开或收起过程、思考和通知。定位历史消息时自动打开对应分组。

[图解与使用说明](https://github.com/tools-web/JANUS/blob/v2.29.0/docs/desktop-ocr.md)

## 2.28.0 · 2026-12-16 · Windows 电脑操作与图片自动修复

### 找到目标窗口，再动手

- 修复 Windows 窗口聚焦和控件读取失败。指定窗口匹配不到时停止，避免误选前台应用。支持识别部分旧版 WinForms 按钮和编辑框。
- 副屏按自己的位置和缩放换算坐标。通过控件编号点击时重新检查窗口、控件和遮挡，输入前再核对焦点。密码框留给用户手动处理。
- 在确认卡片上可以显式授权本会话的常用电脑操作。关闭电脑开关可撤销授权。单独打开程序、操作窗口和读写剪贴板仍需确认。
- 按 Ctrl+K 搜「电脑操作与自检」，分别查看键鼠、截图接口和窗口控件的状态。多步操作中断会告知已经完成的步数，后续截图失败也保留操作回执。

### 缺少组件或模型看不了图时

- 鼠标键盘组件不可用时自动启用随包的 Windows 后备工具。明确不支持图片的模型可以使用窗口和控件列表继续操作。
- 模型拒绝解码图片时，自动尝试修正格式、重新编码并校验。仍不可用时只跳过对应图片，保留文字和其他工具结果。重试模型请求不会重新执行已完成的电脑操作。
- 两个后备工具都按需从随包资源安装到本机，使用前核对 SHA-256。无需管理员权限，不运行报错文字中的命令。

[电脑操作与自动修复图解](https://github.com/tools-web/JANUS/blob/v2.28.0/docs/computer-control.md)

## 2.27.0 · 2026-12-16 · 任务看板与临时关注

### 一眼找到要接手的任务

- 按 F7，在搜索框旁点「看板」，同时查看待处理、运行中、可恢复和近期结果。各列先显示 12 项，可以单独展开。窗口变窄时会自动排成两列或一列。
- 卡片显示项目、工作流、当前步骤和可用操作。点击卡片或按 Enter 时，JANUS 会再次核对任务状态。看板不会替你批准请求、重试任务或继续工作流。

### 只跟进关心的几项

- 点卡片上的星标，再点「仅看关注」。任务状态变化时，星标跟着会话走。关闭窗口后关注清空，原有会话置顶保持不变。
- 可以叠加项目、关键词和状态筛选，也可以用方向键移动。手动切换列表和看板会记住布局。按 Ctrl+K 搜「任务看板」可临时打开，不改 F7 的偏好。

[任务看板图解](https://github.com/tools-web/JANUS/blob/v2.27.0/docs/task-board.md)

## 2.26.0 · 2026-12-15 · 普通本地命令默认直行

### 减少命令确认

- 新建本机交互会话默认使用「命令直行」。普通 Bash 和 PowerShell 命令直接执行，可能修改文件或访问网络。明确设置过的权限模式和旧会话的选择会保留。
- 原来使用「询问权限」或「自动编辑」的会话，在普通命令卡片点「本会话命令直行」，即可一次允许当前与排队中符合条件的命令，后续普通命令直接运行。只想批准一条时点「允许」。
- 在输入框左下角可以切回「询问权限」。在「设置 → 常规 → 默认权限模式」可更改新会话的默认值。

### 继续保留的确认

- 计划模式、禁止规则、危险与敏感操作、强制确认和工作流确认步骤仍按各自规则处理。命令直行不适用于 SSH、定时任务和命令行客户端。
- 审批卡片遮盖常见令牌和密码，长规则可换行，多张卡片可以滚动浏览。桌面审批通知不再显示命令内容。

[命令直行使用说明](https://github.com/tools-web/JANUS/blob/v2.26.0/docs/command-mode.md)

## 2.25.0 · 2026-12-15 · 工作流草稿与版本比较

### 先存下还没写完的工作流

- 在编辑器点「存草稿」或按 Ctrl+Shift+S。名称和步骤正文可以稍后再填。备注可选，每次保存新增一个版本，也可以勾选「保存后关闭编辑器」。
- 在「工作流 → 草稿」按名称或备注搜索。选择一个版本作为基准，查看步骤的增删、移动和修改。对比页显示改动的字段名，提示词和命令正文留在编辑器里。
- 点「打开副本」继续编辑。确认保存后会新建个人模板，原模板和草稿都保留。存草稿、比较版本和打开副本均不会启动工作流。

### 保存和恢复

- 草稿只在手动保存时用系统密钥服务加密写入本机。最多 40 份，单份模板最多 256 KiB，合计 4 MiB。满额后由你决定删除哪份。
- 其他窗口已修改草稿时会提示刷新。遇到解密失败时保留原文件。修复了 Windows 文件占用后重试写入时的版本检查，并保留草稿里的多行说明和应急分类。

[工作流草稿图解](https://github.com/tools-web/JANUS/blob/v2.25.0/docs/workflow-drafts.md)

## 2.24.0 · 2026-12-15 · 窄窗工作台与工作流库

### 把 JANUS 放在编辑器旁边

- 主窗口最小宽度由 900 降到 560。保留默认窗口大小和已有桌面栏宽。内容宽度不超过 740 时，按 Ctrl+B 临时展开会话，按 Esc 可先清除筛选、再收起。
- 会话的实时记录返回时，不再抢走搜索焦点。运行进度会根据对话列宽度分行，步骤标题可以用键盘跳转。
- 设置、工具管理、工作流编辑等弹窗给 Windows 的窗口按钮留出空间。修复窄窗下项目页和工作流页标题留白过大的问题。

### 更快找到合适的模板

- 切换卡片和列表，按名称、说明和步骤标题组合搜索。可同时筛选来源、分类、仅收藏、含确认步骤、有启动输入、有分支和不含命令步骤。
- 工作流库只保存视图偏好和收藏。搜索内容和筛选条件留在当前页面。步骤悬浮提示不展示提示词或命令正文。
- 收藏满 50 项时会询问要不要替换最早一项，默认取消。存储出错、其他窗口已改动收藏时会提示，避免误删。

[分屏与工作流库图解](https://github.com/tools-web/JANUS/blob/v2.24.0/docs/workflow-library.md)

## 2.23.0 · 2026-12-15 · 工作流编辑、引用检查与保存保护

### 更容易修改长流程

- 在工作流库打开「更多 → 编辑」。顶部可撤销、重做、查看改动或按标题跳转。右侧流程图和表单独立滚动。窄窗口点击「流程图」切换视图。
- 第 8 步起可从「更多步骤…」按标题插入前面任一步的结果。输入变量改名并离开输入框时，引用也会更新。

### 重新排序后仍引用原步骤

- 移动、复制和删除步骤时，按步骤身份更新中英文编号和回执引用，保留默认值。「上一步」仍跟随实际执行路径。
- 删除还有引用或跳转指向的步骤时，点击「去调整」可定位依赖它的位置。若分支可能绕过产生结果的步骤，点「待核对」检查引用。检查不会执行工作流。

### 避免丢失编辑和覆盖原件

- Ctrl+S 保存。关闭编辑器时有未保存内容，默认继续编辑。退出应用也会提醒。撤销记录只保留在当前窗口。
- 导入和新建会避开已占用的 ID。项目模板保存到个人库。编辑期间原文件变动时，保留表单并提供「另存副本」。删除个人模板前也会再次核对文件。

[工作流编辑图解](https://github.com/tools-web/JANUS/blob/v2.23.0/docs/workflow-editor.md)

## 2.22.0 · 2026-12-15 · 技能筛选、批量整理与恢复

### 找到当前生效的技能

- 打开「设置 → Skills」，按名称、斜杠命令或说明搜索，也能按来源、状态和分类组合筛选。自定义命令有独立列表。点技能名称展开说明和位置。
- 在状态菜单选「有同名副本」，可查看当前来源、其他副本及下一顺位。移出前会告知可能接替的技能。确认期间若生效来源发生变化，操作会停止。

### 批量整理内置技能

- 点击「批量整理内置」，跨分页和筛选勾选。确认前可以核对实际会变动的技能，包括筛选外的已选项。内置开关对所有项目生效。
- 在当前页面可撤销上一次开关操作。写入失败时保留原显示。若选中的开关已被其他操作更改，请刷新后再核对。

### 移出后可以恢复

- 个人和共享技能原来的直接删除操作改为移出整个目录。打开「已移出」可以恢复。共享目录的改动也会影响使用它的其他应用。
- 恢复前检查原位置和同名目录。遇到目录被占用、位置发生变化、链接重定向或跨磁盘移动失败时保留文件。没有自动清理或自动停用。
- 窄窗下用顶部「设置分类」切换页面。GitHub 安装表单默认收起，点击示例只填链接。新建技能时取消填写说明会放弃创建。

[查看技能整理与恢复图解](https://github.com/tools-web/JANUS/blob/v2.22.0/docs/skill-library.md)

## 2.21.0 · 2026-12-15 · 按项目筛选任务与对话回看

### 从回答末尾记下这一轮

- 点击提问旁或回答末尾的书签即可标记本轮提问。右侧导航条同步显示标记。重启后按 **F7 → 回看**，也可以用 **Ctrl + K** 搜「回看标记」。
- 先按会话、项目或原轮次搜索，用方向键选中后，空格预览，Enter 定位。点眼睛也能预览。预览最多显示提问开头的 480 个字符，不切换会话，不展开附件。
- 如果轮次变化，打开前会核对原提问。遇到时间点重复、内容变化或找不到记录时，会停止定位。归档会保留标记，删除会话时会列出要一起移除的标记数。

### 在收件箱切换项目

- 点项目名旁的箭头，按项目查看待处理、运行中、可恢复任务和回看标记。同名目录会补充上级目录。筛选只改变收件箱列表。
- 标记单独计数，不会增加待办数量。带标记的旧会话即使排在最近 300 条以外，也会在回看列表中列出。

### 本机保存范围

- 标记索引保存会话 ID、提问时间、原轮次、标记时间和核对摘要。没有对话原文、附件内容或项目路径。最多 128 个标记，覆盖 64 个会话。原对话仍保存在会话记录中。

[查看操作示例与截图](https://github.com/tools-web/JANUS/blob/v2.21.0/docs/workflow-review.md)

## 2.20.0 · 2026-12-15 · 工作流路线预演与加密项目预设

### 运行前先走一遍分支

- 在工作流运行窗口点「预演路线」。每次经过分支都可以重新选择，回头改选只重算后续路线。预演不会创建会话、调用模型或执行命令。
- 预演列出到达顺序、重复次数、尚未经过的复核点和人工确认。点步骤名称即可回到相应旗标。同一步既有旗标又要确认时，先复核，再确认。
- 预演只推演模板连线。实际运行的分支和授权以当时的条件为准。

### 保存常用输入和复核点

- 在项目名旁点「项目预设」。勾选要保存的输入，也可以只保存旗标。每个项目的同一工作流可保留一份本机加密预设。
- 重开后手动应用，只填空项、补充复核点。权限、模型、插件开关、附件和报告模板选择不随预设保存。模板发生变化时会提示重新选择。
- 本机加密服务不可用时会保留当前表单，不会改用明文保存。

### 旧版输入由你管理

- 运行工作流或填入输入框时，不再自动更新浏览器中的「上次输入」。实际运行仍会保存会话和续跑所需内容。
- 已有旧记录保留原状。打开「项目预设 → 旧版上次输入」可逐项查看并填入空项。在「设置 → 权限 → 隐私 → 管理表单数据」可分别清理旧输入和项目预设。

[查看操作示例与截图](https://github.com/tools-web/JANUS/blob/v2.20.0/docs/workflow-review.md)

## 2.19.0 · 2026-12-15 · 暂存消息、会话插件筛选与工作流对照

### 暂存待发消息，稍后再编辑

- 在消息队列中点「暂存」，确认后纯文本移到本机加密存储。等到提示成功后再退出。附件和未暂存消息只保留在窗口中。
- 重启后按 F7 搜「暂存」，回到原会话选择「填入输入框」。已有草稿或附件会保留，取回后仍需手动发送。已填入的文本沿用普通草稿设置。
- 退出前提醒检查队列和附件。归档会跳过仍有待发消息的会话，永久删除会话前会列出受影响的消息数量。

### 只让一个会话跳过指定插件

- 按 F8 展开「MCP 目录」，搜索服务或工具，点「排除」并应用。「已排除」筛选可检查名单，「清除排除项」并应用可恢复。
- 同名服务一起排除。该会话及从它启动的工作流沿用选择，后台连接和其他会话保持原样。重连后也会重新核对名单。

### 对照工作流前后两条记录

- 在「工作流 → 运行记录」里筛选项目和结果，点「对照记录」，查看节点状态、执行次数与位置的变化。可以交换基准和对照，隐藏没变的节点。
- 同轮的暂停和继续记录会标明关联，累计时间扣除复核等待。缺少版本信息的旧记录会标成未知，重名节点分开列出。历史窗口只接收摘要，不接收旧备注或执行路径。
- 调整浅色和深色主题的提示文字、键盘焦点和窄屏布局。

[查看操作示例与截图](https://github.com/tools-web/JANUS/blob/v2.19.0/docs/workflow-review.md)

## 2.18.0 · 2026-12-15 · 任务收件箱与工作流复核点

### F7 回到需要你处理的任务

- 首页和左侧导航显示待处理数量。按 F7 按项目、状态或关键词筛选，优先查看权限请求、待答问题、待细化任务和工作流复核点。
- 用方向键选择，回车打开原会话。状态改变时会提醒重新核对。授权、答复和继续运行都留在原会话。
- 中断提示复用本机会话索引。列表分批显示，搜索支持中文输入法。修正侧栏搜索框在窄窗口被裁切的问题。

### 在指定步骤前暂停

- 在工作流启动窗口点旗标设置复核点，也可以选「逐步复核」或「命令前」。选择只作用于本次运行。
- 运行中可选「本步结束后暂停」。暂停后能退出再回来，从原步骤继续，或结束本次运行并保留已有结果。
- 复核点保留原有权限和审批要求。暂停时不自动发送排队消息。运行记录会标明停点和恢复位置。

### 按会话使用插件

- 按 F8 勾选「暂停 MCP 工具」，应用到当前桌面会话或下一次新建会话。恢复时取消勾选并应用。此选项保留其他会话、全局服务及原有配置。
- 扩展菜单优先显示 MCP、Skills、子 Agent 和当前模式的工具箱。更多入口可在「所有工具箱与设置」和设置页找到。

## 2.17.0 · 2026-12-13 · 工作区与命令面板重构

### 从当前项目开始

- 首页先显示输入框，再显示会话和工作流。可按「本项目 / 全部 / 进行中」切换会话；点击运行状态，优先查看等你回应的任务。
- 工作流支持「推荐 / 收藏」。可以收起下方两列专心输入，重新打开时记住显示偏好。选用提示词时保留已有草稿。
- 首页和会话共用一个输入框。缩窄分栏时，辅助操作收入「更多」，保留模型、权限和发送入口，长草稿随宽度重新换行。

### 少切几次页面

- **Ctrl + K** 统一查找会话、操作和工作流。用 **Alt + 1～4** 切换分类，可限定当前项目，中文输入法选词时不触发执行。
- **F8 → MCP** 展开服务与工具目录。按名称和连接状态筛选，查看异常提示。刷新只读取状态，不会启动服务。

### 运行与架构

- 等待人工回应时保持本轮显示。恢复、重试或跳过工作流步骤前，再次核对会话和步骤，避免将旧确认应用到新任务。
- 设置页改为首次打开时加载。减少会话计时、侧栏和首页的重复刷新，为五个独立模块加入严格静态类型检查，无新增运行时依赖。

本版已做静态检查与安装包清单核对，未在本机启动应用或执行安装测试。

## 2.16.0 · 2026-12-13 · 运行方案、消息队列与工作流

### 先选好这次怎么做

- 在首页点「运行方案」，或在会话中按 **F8**。从快速查阅、深度规划、协作执行中选择，先对比权限、思考力度和网页开关，再应用到当前会话或下一次普通新会话。
- 可以把一组偏好存为常用，之后手动载入。方案不切换模型、不调整付费档位，也不直接发送消息。关闭网页工具后，模型和 MCP 仍可能使用网络。

### 运行中也能安排下一步

- 消息队列可在自动接续和逐条确认之间切换。按 **Ctrl + ↑ / ↓** 排序，移除后可在队列内按 **Ctrl + Z** 撤销。已有草稿时，编辑队列消息会先提醒。
- 停止、失败、等待人工回应时暂停接续。逐条确认时，空输入框按发送键只提交第一条。工作流运行中不会把队列强行插进当前步骤。
- 工作流启动窗口支持双栏与窄窗布局，可提前检查项目、模型、必填项与步骤。点「定位缺项」回到相应输入框。

### 找到已经装好的工具

- 支持在软件、MCP 和技能列表中搜索与筛选。安装前可核对跨页勾选和重装项。已有同名外置 MCP 会保留原配置。
- Windows 补充 7-Zip 和 SQLite 命令行程序的 Scoop、Chocolatey 目录识别。可从配置指定的文件夹或它的 bin 子目录识别程序，也可手动选择已有文件。

## 2.15.0 · 2026-12-13 · 专注模式与长对话阅读

### 工作区可以随时收放

- 在会话顶栏点眼睛图标，或按 **F9**，临时收起会话栏与工作台。再次按 F9 恢复布局，原有宽度偏好保留。
- 两侧栏共用窗口宽度。空间不足时，工作台会浮在对话区右侧，右边的导航仍可操作。拖动分隔线时按 Esc 可取消，双击可恢复默认宽度。
- 用 Tab 选中分隔线后，按左右方向键移动 8 像素，按住 Shift 移动 32 像素。Home / End 调到边界，Enter 复位。

### 回到刚才读的地方

- 在同一个窗口中切换会话时，记住最近 20 个回读位置。返回时优先定位原消息和段落。位置仅存于内存，关闭窗口后清除。
- 向上翻阅时，普通回复继续生成会显示「有新消息」。点击即可回到最新内容。轮次刻度条只在自身范围内滚动。
- 左侧会话列表按行更新，支持中文输入法、方向键和分组分页。筛选时不再混入无关的空项目。

### 渲染改进

- 普通正文及较长的代码块优先追加新内容，代码块闭合或回复完成时统一校对高亮。手动定位和后台加载较早记录时避免插入同一批历史。
- 工作台关闭后不再占用键盘焦点。重新打开会话时，已失效的渲染回调不会覆盖新内容。

## 2.14.0 · 2026-12-13 · 添加已有工具与自适应会话顶栏

### 直接使用已安装的工具

- 打开左侧「扩展 → 工具与环境」，按名称、命令或路径搜索。在工具旁选择「添加已有」并指定本地程序。路径会立即保存，同时取消该工具的安装勾选。已经识别的工具可用「更改路径」重新指定。
- Windows 上的 7-Zip 请选择 `7z.exe` 或 `7zz.exe`，SQLite 请选择 `sqlite3.exe`。选择文件时只检查文件类型、名称和可访问性，不运行所选程序。只选择来源可信的文件。
- 增加 WinGet 链接和包目录、用户程序目录及自定义安装目录识别。旧路径失效时继续查找，WinGet 操作前后重新识别这两种工具。

### 查看安装进度和会话状态

- 软件工具、MCP 与技能分区管理。安装中可在失败行直接补选已有程序。总体进度按任务步骤计算，下载百分比按文件字节计算。取消或部分失败会分别显示结果。
- 会话顶栏为计时器预留空间，长标题和计划按可用宽度缩短。空间不足时可从「更多会话操作」打开折叠的入口，支持方向键和 Esc。

## 2.13.0 · Java 白盒证据审计工作台（`/java-audit`）· SHA-256 锚点与 Gap 硬门禁 · 去偏盲审 · 80% 预算软收尾 · 2026-12-10

面向 Java / Spring / Servlet / MyBatis 源码白盒安全审计，新增纯 Node.js 零依赖索引与证据门禁工作台，不改动默认 2 条极速夺旗攻防主流程，并保持单模型 Basalt 约束：

- **零编译 Java / Spring / MyBatis 源码索引与 15 类安全预筛**（新增 `src/java-audit-index.js`）：无需运行 `mvn` / `gradle`，覆盖 15 类 OWASP/CWE 常见漏洞预筛；支持薄 Servlet `doGet -> doPost` 委派折叠去重、MyBatis XML `${}` 与 `#{}` 精准区分、`pom.xml` / `build.gradle` 高危依赖 × `import` 代码可达性关联、Spring 配置暴露检查、`queryJavaCallTrace` 调用链查询、文件 SHA-256 增量比对与只读本机多 JDK 发现（`discoverJdks`）。
- **SHA-256 证据锚点、Gap 硬门禁、去偏盲审与离线报告账本**（新增 `src/java-audit-ledger.js`）：原子持久化至 `.janus-java-audit/audit-state.json`；`verifyEvidenceAnchor` 校验相对路径（阻断目录穿越）、逐字片段与标准化 SHA-256 摘要，严格模式强制 `toolCallId` 来源；存在未闭合 `Gap` 的假设锁定为 `partial` 并阻断直接 `confirmed`，直至全部 `Gap` 附理由解决或豁免；提供剥离主观摘要与置信度的去偏盲审提示词、按 `(category, sinkFile, sinkLine)` 的同根因合并、按文件哈希增量复用未变结论，以及离线独立暗色 `HTML` / `Markdown` / `JSON` 报告导出。
- **内置 `janus-java-decompiler` MCP 扩展 4 个源码审计工具**（`mcp/java-decompiler.mjs`、新增 `skills/java-whitebox-audit/SKILL.md`）：零新增后台进程，直接扩展 `java_source_index`（带 60 秒内存缓存）、`java_call_trace`、`java_verify_anchor` 与 `java_discover_jdks`（共 10 个工具），并新增原创 `java-whitebox-audit` 引导技能。
- **桌面端 `/java-audit` 四标签交互工作台**（新增 `desktop/renderer/src/java-audit-modal.js`，接入 `desktop/main/main.js`、`composer.js`、`main.js`）：新增 14 个 `javaAudit.*` IPC、斜杠命令 `/java-audit`与 `Ctrl+K` 入口，涵盖「索引与规划 / 审计单元与路径 / 假设与 Gap 门禁 / 根因合并与报告」。
- **会话预算 80% 软收尾提醒**（`src/agent.js`）：在既有 100% 预算硬停前新增一次性 80% 软收尾提醒（仅向尾部追加 `<system-reminder>`，零前缀缓存击穿），引导停止开启新子任务并尽快汇总在途结论；未设预算时零影响。
- **测试**：新增 `test/janus-2130.test.mjs`（5 项测试）；本机全量 3,243 项门禁全绿；公开仓库 288 项：`282` 通过 / `0` 失败 / `6` 跳过（4.48 s）。

## 2.12.0 · 终端输出确定性去噪折叠 · `/skill-doctor` 技能体检 · `StopFailure` Hook · `/race` 与 Cache TTL 界面入口 · 2026-12-10

围绕「砍掉冗长终端噪声 Token + 补齐运行时运维可观测性 + 将竞速与缓存 TTL 集成到可视化入口」，完成 4 项更新：

- **终端输出确定性去噪折叠**（新增 `src/output-fold.js`，接入 `src/agent.js`、`desktop/main/main.js`、`desktop/renderer/src/context-hud-modal.js`）：
  - **仅作用于回传给模型的冗长 Shell `tool_result`**（界面实时进度与完整输出一字不改），短于 1,600 字符或节省不足 20% / 400 字符时逐字节透传；
  - 严格绕过 `cat` / `type` / `Get-Content` / `head` / `tail` / `sed` / `awk` / `xxd` / `hexdump` / `base64` / `strings` / `objdump` / `readelf` / `nm` / `git diff` / `git show` / `jq` 等精确读取命令，绝不破坏逆向、取证与代码 Diff 字节；
  - 归并 `\r` 覆盖型进度条（`curl`/`wget`/`pip`/`git`/`docker`），折叠连续相同或仅数字/百分比/速度变化的进度刷新行（保留末态与 `×N` 计数），折叠连续 ≥6 行的测试通过刷屏（`✔`/`✓`/`PASS`/`ok`）与包管理器下载/编译套话；**永不折叠** Flag（含自定义 `flagFormats`）、报错、Traceback、`AssertionError`、`warning:`、`[+]`/`[!]`/`VULNERABLE` 与 nmap `open` 端口行；
  - 累计折叠次数与节省 Token 估算直入 `/context` 体检弹窗的「运行时缓存断层与加速遥测」区块。
- **`/skill-doctor` 零开销技能静态体检**（新增 `src/skill-doctor.js`，接入 `desktop/main/main.js`、`context-hud-modal.js`、`composer.js`、`main.js`）：
  - 新增 `harness.skillDoctor` 只读 IPC、斜杠命令 **`/skill-doctor`**（回车即开）与 `Ctrl+K` 命令面板入口；
  - 静态扫描全部 `SKILL.md`（含被覆盖副本），输出 0–100 分（`A`–`F`）与常驻前缀描述估算 Token，检查 frontmatter 缺失、跨目录重名遮蔽、超长 `description`（>350 字符）、大体积正文（>12,000 字符）、相对伴生文件（`references/`、`scripts/`、`kit/`、`assets/`）断链，以及外部/用户自定义技能中的可疑指令特征。
- **`StopFailure` 生命周期 Hook**（`src/hooks.js`、`src/agent.js`）：
  - `HOOK_EVENTS` 新增 `StopFailure`，matcher 支持按 `error_category`（如 `rate_limit|quota|auth`）匹配；仅在非用户中止导致的回合异常结束时异步只读触发（附 `reason`、`error_category`、`status`、`model`、`turns`，10 秒限时、永不二次抛错）。
- **竞速与 Prompt Cache TTL 产品化入口**（`src/workflow.js`、`desktop/renderer/src/composer.js`、`main.js`、`settings.js`、`desktop/main/services.js`）：
  - 工作流 `parallel` 步骤新增可选 `race: 'flag' | 'first_done'` 字段并支持 `normalize` 保留，内置 **`team`（多策略并行夺旗）** 默认启用 `race: 'flag'`，自动要求四路 `Task` 共用 `race_group: "team-solve"` 实现首旗即停；
  - 聊天输入栏新增 **`/race <目标>`** 斜杠补全与一键派工指令，直接以 `race_group` + `win_on: "flag"` 发起多路并行竞速夺旗；
  - Anthropic 模型设置页新增 **`Prompt Cache TTL`**（默认 / `5m` / `1h`）下拉选择并接入双端 `services.js` 持久化，免手改 `config.json`。
- **测试**：新增 `test/janus-2120.test.mjs`（5 项测试）；本机全量 3,238 项门禁全绿；公开仓库 283 项：`277` 通过 / `0` 失败 / `6` 跳过（4.45 s）。

## 2.11.0 · 同题多模型竞速首旗即停 · Prompt Cache 断层诊断与空闲微压缩 · 死路经验去重 · 超长输出高信号摘录 · 2026-12-10

围绕多路并行提速、Prompt Cache 诊断与长任务上下文治理，新增 4 项零外部依赖运行时加速与降本机制：

- **同题多路 / 多模型并发竞速与首旗即停**（新增 `src/race-coordinator.js`，接入 `src/tools/agent.js`、`src/runtime.js`、`src/agent.js`、`src/prompt.js`）：
  - `Task` 新增可选 `race_group`（共享竞速组 ID）、`win_on`（`'flag'` 默认 / `'first_done'` 率先完成）与云端 `model` 覆写参数（支持 `"Profile/model"` 异构多模型并发打同一难题）；
  - 自动过滤 `flag{}` / `flag{...}` / `flag{example}` / `flag{test_flag}` / `flag{your_flag_here}` 等占位符假旗；任一轨道在**工具输出阶段或最终回复**中率先命中非占位符 Flag（兼容 `flagFormats` 自定义赛题前缀）即原子宣告胜者并向同组兄弟轨道广播 `abort('race-won')`，被取消轨道返回 `isError: false` 清晰说明（不触发失败连击重试），全组退出后自动清理槽位；
  - 主模型为本机单槽引擎（含 Basalt / Strata / Ollama）时严格忽略 `model` 覆写，且竞速不切往本机服务，完整守住 `v2.9.0` 单模型约束。
- **Prompt Cache 分层断层根因追踪 & TTL 过期空闲微压缩**（新增 `src/prompt-cache-guard.js`，接入 `src/agent.js`、`src/providers/anthropic.js`、`src/config.js`、`desktop/main/main.js`、`desktop/renderer/src/context-hud-modal.js`）：
  - 每次请求前对倒金字塔 7 层（`model` / `effort` / `systemBase` / `tools` 逐工具指纹 / `systemSuffix` / 消息前缀 / `TTL`）计算 12 位 SHA-256 摘要（零原文留存、零 LLM 开销）；当 `cacheRead` 相对上一轮塌陷 ≥50% 时记录断层事件与中文根因诊断（精确到 `+新增 -移除 ~变更` 工具名，前缀未变则标注 `provider_evicted`）；
  - `resolveProfile` 与 `AnthropicProvider` 新增可选 `promptCacheTtl: '5m' | '1h'` 支持（默认 `5m`；显式配 `'1h'` 时附带 `cache_control.ttl = '1h'`，若兼容代理返回 400/422 提及 `ttl` 则自动降级为标准 `{ type: 'ephemeral' }`）；
  - **TTL-Aware 空闲微压缩**：当云端会话闲置超过 TTL（上游缓存已自然过期）且可清理早期工具结果 ≥1,500 tokens 时，趁冷重建前自动执行一次零 LLM 摘要请求的免费 `microcompact()`（本机推理引擎不触发），减少冷重建输入与首字延迟；`/context` 体检弹窗新增 **「运行时缓存断层与加速遥测」** 区块展示缓存状态、最近断层归因、死路拦截与竞速统计。
- **跨压缩死路经验去重账本（Dead-End Buffer）**（新增 `src/dead-end-memory.js`，接入 `src/agent.js`、`src/context.js`）：
  - 确定性记录已失败的 Shell / HTTP 探测（含退出码 0 但返回 HTTP 401/403/404/405/429/5xx 或 WAF 拦截的 `curl`/`wget`/`WebFetch`，排除良性 `grep` exit 1）与 `Edit`/`Write` 失败签名（最多 40 条 LRU），严格保留 HTTP 方法与鉴权存在标签（`[auth]` vs `[no-auth]`），防止把无凭证 `403` 误合并到带凭证重试；
  - 同条件重复失败 ≥2 次时仅向当前尾部 `tool_result` 追加 1 行 `[Dead-End ×N]` 换路提示（**零前缀缓存击穿**），同条件一旦成功自动移出账本；跨全量压缩持久化为 `<dead-end-ledger>`，并在派生竞速 / CTF 子 Agent 时透传最近已知死路简报。
- **超长工具输出中间段高信号保真摘录**（`src/spill.js`、`src/agent.js`）：
  - 新增 `extractMiddleSignals`，在 `spillOutput` 头尾截断超长输出并归档原文前，零成本扫描被折叠的中间段，按 **Flag（含自定义 `flagFormats`）优先 → 编译/测试报错与 `[+]` / `vulnerable` 命中行** 的顺序摘录最多 12 行（≤2,400 字符）嵌入省略提示块，避免关键线索落入中间盲区浪费额外 `Recall` / `Grep` 往返。
- **测试**：新增 `test/janus-2110.test.mjs`（7 项测试）；本机全量 3,233 项：`3,227` 通过 / `0` 失败 / `6` 跳过（22.97 s）；公开仓库 278 项：`272` 通过 / `0` 失败 / `6` 跳过（4.43 s）。

## 2.10.4 · 丝滑：工具在跑时界面不再空转、长会话跑工具不再卡、联网搜索不再一卡几分钟 · 2026-12-10

这一版全部按实测改：用真实的 JANUS 程序起隔离实例（独立数据目录、假模型服务），在一份 668 条消息、8747 个显示条目的长会话上，改前改后用同一个脚本背靠背对比。

- **工具在跑时界面不再空转**（新增 `desktop/renderer/motion-lite.css`、`desktop/renderer/src/motion-pause.js`）：
  - 实测哪怕只是一条 `sleep` 在跑，界面进程也一直占约四分之一个核（主线程约 12%，每秒重算样式约 270 次——跟着高刷屏的刷新率走），GPU 进程也跟着忙。原因是几处“运行中”的装饰动画改的是文字流光的背景位置、流程图节点的阴影、SVG 描边和 SVG 内部的透明度，每一帧都要主线程重算、重画；
  - 现在只动透明度 / 位移（交给合成器，不走主线程）、能静态的就静态（状态行文字、上下文圆环、流程图当前连线；旁边的呼吸点和计时照样说明“在跑”），转圈和呼吸点每秒只变十来次。同一场景实测：界面进程 23–25% → 3–5%，主线程约 12% → 约 1%，样式重算每秒约 270 次 → 约 8 次，GPU 进程最高约 49% → 2–8%；
  - **窗口不在前台时（切到别的窗口、最小化）循环动画整个暂停**，回来立刻接着播：长任务时 JANUS 在后台的占用和把动画全关掉一样（界面进程约 0.5%、GPU 进程约 1%），不跟本机模型抢显卡。只暂停无限循环的动画，新弹出的确认卡这类一次性动画照常播完（否则会停在透明的第一帧）；
  - 顶栏运行胶囊里的呼吸点只建一次、每秒只改文字：以前每秒重画整个胶囊，点的动画每秒从头开始（1.4 秒一呼吸永远播不完一轮，看着一跳一跳的）。
- **长会话里跑工具不再卡顿**：
  - 流程图的视口尺寸改为在尺寸变化回调里记下来用（`flow.js`）：以前“适应窗口 / 跟随当前节点 / 小地图”每次都直接读元素宽高，运行中每次刷新都逼浏览器先把整页（含很长的对话）重新排版一遍，一轮 9 步工具里约 250 ms 花在这上面；
  - 顶栏 Flag 播报按条目缓存扫描结果（`chat-flag-ticker.js`）：以前运行中每 90 ms 把整段对话 8700 多条重新正则扫一遍（一次约 107 ms），现在只扫有变化的那条，结果、顺序和题名与以前逐条扫完全一致；
  - 工作台运行中的刷新间隔随刷新耗时自适应（耗时 × 5，最少 180 ms、最多 1 秒）：一次刷新很重时，不再固定每 180 ms 刷一次占掉三分之一的界面线程；
  - 同一脚本前后对比：一轮 9 步工具里界面长任务（超过 50 ms 的卡顿）合计 256 ms → 0、最长一次 88 ms → 0，界面线程忙碌 830 → 613 ms，事件处理延迟 p95 34 → 12 ms；第一次打开这个长会话 277 → 214 ms。
- **联网搜索有总时限**（`src/tools/websearch.js`）：审计台账里联网搜索失败的 p99 约 220 秒、最长一次 260 秒——十来个搜索入口挨个等各自 12–30 秒的超时，失败后宽松匹配再把整条链跑一遍。现在一次搜索（含宽松重试）最多约 40 秒，单个服务最多占 20 秒、Bing 单页最多等 10 秒，卡住的服务不会把后面能用的服务的时间吃光；超时的服务写明“N 秒内没有返回”，没轮上的写明“总时限已用完”。台账里成功的搜索 99% 在 20 秒内完成，不受影响。
- **测试**：新增 `test/janus-2104.test.mjs`（16 项：搜索总时限 / 单服务时限 / 用户中止优先、Flag 缓存结果与逐条扫描一致且没变的对话不再跑正则、流程图不再反复读布局、刷新间隔、后台只暂停循环动画并在回来时恢复、样式只动合成属性、运行胶囊不再每秒重建）。逐项放到 2.10.3 的代码上跑：13 项失败；另外 3 项（用户中止优先、缓存结果与逐条扫描一致、排除的错误 Flag 仍被排除）确认的是行为没变，新旧代码都通过。另有两项老测试在全量并行跑时计时过紧（机器满载时光起一个 node 子进程就要好几秒，单独跑都通过），改成只量要验证的那一段、MCP stdio 往返等待 10 → 30 秒。本机全量 3226 项：0 失败（6 项跳过），连跑两遍；公开仓库 271 项：0 失败。

## 2.10.3 · MCP 收到坏回复立刻报错、发出的消息立刻存盘 · 2026-12-09

- **MCP 服务回了一条坏 JSON 时，对应的调用立刻报错**（`src/mcp.js`）：
  - 以前 stdio 和旧版 SSE 连接收到解析不了的 JSON 直接丢掉，它回的那次调用只能干等到超时：外部服务 3 分钟，取证服务 10 分钟；
  - 现在认得出是哪次调用的回复（看最外层的 `"id"`，不认结果里面嵌套的 id，也不把服务端发来的请求当成回复），就立刻报错并带上原文开头；认不出的，超时报错时一并说明“期间收到过解析不了的回复”，服务器详情里也记一笔；HTTP 连接的事件流收到坏数据时同样说清原因，不再只说“服务器没有返回结果”。
- **发出的消息立刻存盘**（`desktop/main/manager.js`）：以前要等第一批工具跑完或这一轮结束才保存，模型想了几分钟、还没调用工具时 JANUS 被结束（崩溃、断电、任务管理器结束进程），刚发的这条消息就没了，输入框也已经清空；现在一发出就异步存一次，不耽误发送。
- **发版脚本随源码放进 `scripts/`**：升版本（`bump-janus.mjs`，7 处版本锚点先预演再写）、同步公开仓库（`sync-public.mjs`，按上一版安装包载荷自动找出改过的文件、写完复查——2.10.2 时手写清单漏过一个文件）、解出 / 扫描 / 比对安装包载荷、移进回收站；脚本里不写任何个人信息，隐私检查用的用户名和文件夹名都在运行时读取。
- **测试**：新增 `test/janus-2103.test.mjs`（5 项，用真实的 stdio / SSE 假服务；在 2.10.2 的代码上 5 项全部失败，两个 MCP 用例都等满了 60 秒超时）；本机全量 3210 项，0 失败（6 项跳过）；旧测试 `reply-before-wrapup-2639` 的存盘替身改为只把收尾时的同步存盘排进顺序检查（发送时那次是异步的，在回复之前）。

## 2.10.2 · 停下的搜索不再报“没找到”、结束 JANUS 自己先确认、测试不再往临时目录留垃圾 · 2026-12-09

- **点停止时正在跑的 Grep / Glob 不再报成“没找到”**（`src/tools/search.js`）：
  - Windows 上 ripgrep 被强制结束时退出码正好是 1，和“一个都没匹配”一模一样；停止后工具还有 1.5 秒收尾，这次搜索就被记成“No matches found / No files found”，下一轮模型当真以为没有；
  - 现在途中被停下的搜索明说“没搜完，不是没匹配”；ripgrep 被系统结束（内存不够、kill -9）、远程搜索途中 SSH 断开也照实报出，不再当成空结果。
- **改完文件后的语法自检不再误报**（`src/tools/check.js`）：Python / PowerShell 解释器 8 秒没起来（冷启动、杀毒扫描）被强制结束时退出码也是 1，以前报成一个空的“SyntaxError: ”，模型会去找不存在的语法错误；现在超时、被结束、没给出错误位置的都不报，真实的语法错误照报。
- **模型要结束 JANUS 自己的进程时先确认**（`src/permissions.js`、`src/agent.js`）：本机命令按进程名或进程号结束 JANUS——`taskkill /IM JANUS.exe`、`Stop-Process -Name JANUS`、`Get-Process JANUS | Stop-Process`、`kill <主进程号>`、`wmic … delete` 等——会让会话当场断掉、这一轮没存下的进度跟着丢，现在先弹确认；结束 node.exe、python.exe 等别的进程不受影响。
- **测试不再往系统临时目录留垃圾**：
  - 以前 34 个测试文件只建临时目录不删，全量跑一轮在 %TEMP% 留下几十个目录（本机累计 3600 多个）；新增 `test/helpers/tmpdir.mjs`（测试进程退出时自动删），这些文件都改用它，全量跑完剩下的从 69 个降到 0 个；
  - 新增静态检查：测试文件建了临时目录却从不清理会直接失败；打包门禁跑测试时把 TEMP 指到专用目录，跑完整个删掉。
- **知识库**：收回一个放错位置的工具 `tools/win_pe_mem_oracle_gf2.py`（Windows PE 定长校验器：失败块打 `EB FE` 挂住进程、读内存当 oracle、GF(2) 高斯消元），并在 SKILL.md 加索引（#97）。
- **测试**：新增 `test/janus-2102.test.mjs`（15 项）；本机全量 3205 项，0 失败（6 项跳过）。

## 2.10.1 · 混用换行的文件编辑不再整份改写、大文件 diff 准确、发版前全量测试门禁 · 2026-12-09

- **Edit / Write 不再改写 CRLF/LF 混用文件里每一行的换行**（`src/eol.js`、`src/tools/files.js`）：
  - 以前文件里只要有一个 CRLF，Edit / Write 写回时就把整份文件的换行全部改成 CRLF。Windows 上改过一行的 `patch.sh`、粘进一段 Windows 文本的配置，改一行整份就变了，必须是 LF 的 shell 脚本因此报 `$'
': command not found`，diff 也成了整文件改动；
  - 现在全 CRLF / 全 LF 的文件行为不变。混用的文件只动改到的行：没改的行保留原来的换行，改写的行继承原行的换行；纯插入的行前后两行一致就跟着，不一致就用全文多数的那种；Write 追加时跟随文件末尾那一行。
- **大文件里相隔很远的小改动，diff 不再整段“全删再全加”**（`src/diff.js`）：
  - 以前两处改动之间超过 400 万格（约 2000×2000 行）时，整段都按删掉再加回处理：6 万行的文件改 2 行，会报成增删各 5.9 万行；
  - 现在这种情况改用 Myers O(ND) 差分，几毫秒就得出准确的 2 行。Edit 结果里的增删行数和界面上的 diff 都随之正确。
- **打包前全量测试门禁**（`scripts/build-public-installer.ps1`）：
  - 2.8.0–2.10.0 发版时只跑了公开仓库的两百多个用例，本机全量 3000 多个用例里有 9 个失败一直没被发现；
  - 打包脚本现在先跑本机全量测试（约半分钟），不全绿就停止打包；确实要跳过时可加 `-SkipTests`。
- **修复全量测试里的 9 个失败**（都是测试没跟上 2.7–2.10 的设计改动，产品代码没有回归）：
  - FGS 编排 5 个：2.8.0 起默认改发精简状态快照（compactView），这几个读完整快照的测试改为显式设 `compactView: false`；另新增精简快照 decide → execute → decide 的端到端用例；
  - CTF 子 Agent 纠偏 2 个：ctf 工作流 2.10.0 起折叠成 1 步直攻；2.7.0 起 Task 卡片多了 agentId / subStatus 补丁，断言改为只数题型纠正；
  - 本机模型 1 个（压缩请求的另一处改走 `targetProvider`）；模型列表 1 个（Basalt 与 Strata 同属本机托管服务）。
- **测试**：新增 `test/janus-2101.test.mjs`（9 项）；本机全量 3190 项，0 失败（6 项跳过）。

## 2.10.0 · 攻防模块极速夺旗重构（Flag-First · 零冗余流 · 免验证免连通性直取 Flag） · 2026-12-09

- **攻防工作流极致精简（1 步直取 Flag）**（`src/workflow.js`、`src/workflow-preflight.js`、`src/workflow-router.js`、`src/fgs-templates.js`）：
  - 新增 **`flag-rush`（极速夺旗 · 单题直取）** 内置工作流（单必填输入 `目标`、1 步 `attack:agent` → `end`、`requiresReportTemplate: false`）；
  - 将 `ctf`（10 步 → 1 步）、`race`（5 步 → 1 步）、`web-pentest-ctf`（6 步 → 1 步）、`binary-pwn-reverse`（6 步 → 1 步）、`awd-attack-defense`（6 步 → 1 步）全部折叠为单步直攻，`team` 折叠为 2 步并行直出（移除 `verify` 阶段）；上述工作流全部移出 `REPORT_CENTRIC_WORKFLOW_IDS` 且 `normalize` 保留显式 `requiresReportTemplate: false`；
  - `src/workflow-router.js` 导出 `FLAG_FIRST_SECURITY_IDS`，对 CTF / 拿 Flag / 打靶请求最高优推荐 `flag-rush`，多题比赛平台路由至 `race`；`src/fgs-templates.js` 与 `exploration-panel.js` 同步新增 `flag-rush` 探索场景及 `tpl-flag-rush` 规划模板（`recommendedReview: false`、无强制报告模板绑定）。
- **运行时剥离额外核验、哨兵自启与外网连通性探测**（`src/tool-domains.js`、`src/runtime.js`、`src/agent.js`、`src/tools/web.js`）：
  - 新增 `isFlagFirstSecurity` 与 `Agent.isFlagFirstMode()`（纯判定无副作用）：攻防极速模式下跳过收尾 `verifyNudge`、`flagVerify` 与 `sentinelClosing` 二次催促，拿到真实 Flag 立即结束（`Trace` 仅在显式登记投放痕迹时触发）；**不影响** `coding` / `forensics` / `ir` / `chat` 模式的测试验收、只读保全与 HITL 审批门禁；
  - `wantsSentinelTools` 与 `src/runtime.js` 不再对普通 `security` 会话自动预载/启用全链哨兵 4 个交付工具（零启动开销），仅在用户显式提及漏洞中枢 / 业务建模 / 渗透测试报告等交付信号、已用过哨兵工具或 `ir` / `forensics` 领域时按需懒加载；
  - `WebFetch` 新增 `shouldSkipConnectivityCheck(url, ctx)`：在攻防极速会话（`ctx.skipConnectivityCheck === true`）及私网/回环、IPv4/IPv6 字面地址、非 80/443 端口、`.ctf` / `.challenge.` / `.local` / `.internal` 靶机上跳过 `assertOnline` / `confirmOffline` 外网探活，彻底消除离线/内网靶场 5 秒卡顿与 120 秒误判离线锁死。
- **攻防提示词与 `ctf` 技能瘦身 ~85%**（`src/work-modes.js`、`src/prompt.js`、`skills/ctf/SKILL.md`）：
  - 保留 `CTF_RULES` / `CTF_RULES_SOLO` 供 `forensics` / `ir` 与显式交付使用，新增精简版 `CTF_RULES_FAST` / `CTF_RULES_FAST_SOLO`，并重写 `workDomainGuide('security')` 与 `skills/ctf/SKILL.md`：明令不做前置连通性探测、不建案（`Case init`）、不做业务建模 / 假设树 / 三元组独立复核 / 赛中写 KB / 长 Writeup，首轮并发直攻并优先调用原生零依赖武器（`WebFingerprint` / `FastScan` / `BinaryTriage` / `CryptoSolve` / `CyberDecode` / `StegoMedia` / `Pcap` / `java-decompiler` MCP，禁开 `jadx-gui`）；
  - 严格保留 `ctf-anti-trap` 反 AI 改字陷阱免疫、绝不伪造 Flag、不刷提交接口、容器 `delete_environment` 用完即删与可选 `/scope` 范围护栏。
- **前端攻防入口与工作流目录精简**（`desktop/renderer/src/workspace-mode.js`、`workbench-domains.js`、`workflows.js`、`exploration-panel.js`、`main.js`、`settings.js`）：
  - 首页「攻防」模式精简为 2 张极速卡（`极速夺旗 · 单题直取` / `多题并发夺旗`），「自动」模式 CTF 卡与快捷表单指向 `flag-rush` 且授权范围改为可选（`flag-rush`/`ctf`/`race` 统一保留右侧 CTF 标签优先序）；
  - 「工作流 → 攻防」通过 `filterSecurityFlagWorkflows` 默认仅显示 `flag-rush` 与 `race` 2 条核心流并隐藏哨兵工程横幅，其余 14 条旧版/审计/交付内置流默认折叠（点击「显示其余 N 个旧版/审计流」展开或搜索关键词直达，用户/项目自定义流不受影响）；`requiresReportTemplate` 同步尊重 `requiresReportTemplate: false`。
- **测试**：新增 `test/janus-2100.test.mjs`（8 项端到端与单测断言，含 `Agent` 攻防 vs 编程对照验证），全量 `npm test` **225 通过 / 0 失败 / 1 跳过**。

## 2.9.0 · 原生对接 Basalt 本地模型引擎（严格单模型直跑 · 不开子 Agent） · 2026-12-08

- **原生 Basalt 本地模型预设与服务检查**（`src/config.js`、`src/local-provider.js`、`src/image-policy.js`、`src/context-limits.js`、`src/agent.js`、`src/probe.js`）：
  - 在「本地」服务分组新增 **「Basalt 本地模型」** 预设（`integration: 'basalt'`、`type: 'openai'`、`apiMode: 'chat-completions'`），将常用端口 `1235` 加入 `LOCAL_SERVER_PORTS`；
  - 新增 `isManagedLocalIntegration` / `localIntegrationLabel` 统一管理 Strata 与 Basalt；`inspectLocalProvider` 严格校验 `/health` 的 `service === 'basalt'`，识别 `loading: true` 与 `percent` 权重加载进度并显示动态中文提示（不误报 `unloaded`，不混用 Strata 文案）；
  - 继承本机单槽排队（`withLocalSlot`）、本机环回零脱敏（`keepsDataLocal`）、严禁静默删图（`isStrictImageProfile`）、禁止自动切云端备用模型、空闲前缀预热（`warmLocalPrefix`）与 Basalt `room_error`（`in the context (N)`）上下文上限自动提取。
- **严格单模型直跑（强制不开子 Agent）**（`src/runtime.js`、`src/config.js`、`src/probe.js`）：
  - Basalt 仅作为纯本机主模型服务接入，**不新增任何子 Agent 定义**；
  - `subagentsRunLocal()` 在 `integration === 'basalt'` 时**无条件返回 `true`**，`fastModelSpec()` 恒返 `undefined`——即使全局曾开启 `localSubagents: 'configured'`，也不会暴露 `Task` 工具、不注入 `delegationGuide`、不把子任务委派给云端或其他槽位，彻底避免抢占单槽显存与冲刷 KV 缓存；工具自检自动跳过「主动派子 Agent」。
- **Basalt 协议适配与 KV 会话亲和**（`src/providers/openai.js`）：
  - 新增 `basaltEffort` 支持五档 `reasoning_effort`（`none | low | medium | high | max`）与 `reasoning_budget_tokens`，不发送 Strata 专属的 `strata_checkpoint`；未显式配置采样时交由 Basalt 服务端按模型卡 / `basalt-config.json` 采样；
  - Chat Completions 与 Responses 请求自动附带 **`x-session-id`** 与 **`x-session-conversations: 1`**，固定单槽 KV 缓存复用；完整解析 Basalt llama.cpp 风格 `timings` 测速与 `cached_tokens` 命中统计。
- **Basalt Launcher 自动发现 & 内置直启/复用**（`src/basalt-launcher.js`、`desktop/main/services.js`、`desktop/main/main.js`、`desktop/renderer/src/local-provider-settings.js`、`settings.js`、`composer.js`、`main.js`、`workflow-mode.js`）：
  - 跨平台只读发现 `Basalt Launcher` 的 `launcher.json` 与 `basalt-config.json`（支持 `BASALT_HOME` / `BASALT_CONFIG` / `~/.solo/config.json` 覆盖，**绝不读取 `service-key.bin` 等私钥文件、绝不改写原配置**），自动识别引擎版本、自定义端口（如 `1235`）、已安装 `.basalt` 模型列表及各自 `max-context` / `vision` / `max-running`；
  - 新增 `basalt.detect` / `basalt.status` / `basalt.start` / `basalt.stop` IPC 与按需自启（退出应用时自动清理 JANUS 自启的子进程）；端口探测支持从默认 `8080` 自动回退探测配置端口；若端口已有外部 Basalt 运行则直接复用且 `stop()` 不误杀外部进程；
  - 设置页本地引擎面板支持 Strata / Basalt 动态切换，显示 **`单模型直跑 · 不开子 Agent`** 标识、已装模型下拉选择器与 **「填入已检测配置」** 一键填充按钮。
- **文档与测试**：`docs/agent-integration-sources.md` 新增 Basalt 对接契约与边界声明；新增 `test/janus-2900.test.mjs`（6 项测试，含真实回环 Mock 服务端与严格禁用子 Agent 断言），全量 `npm test` **217 通过 / 0 失败 / 1 跳过**。

## 2.8.0 · 控制论探索升级（条件化事实 / ∀ 覆盖前沿 / 局部快照）与双层抗 AI 渗透防御引擎 · 2026-12-08

- **控制论 FGS 图三大升级**（`src/fgs.js`、`src/tools/fgs.js`、`src/fgs-runner.js`、`desktop/main/manager.js`、`desktop/renderer/src/exploration-panel.js`）：
  - **条件化事实（`scope`）与防摘要失真告警**：`fact.add` 与 `submit_fact` 支持可选 `scope`（`target`、`identity`、`condition`、`rawStatus`、`untestedHints`）；新增 `detectOverbroadFactClaim`，当 Worker 将单身份 `401/403/405/429` 压缩为「无法访问 / 不存在漏洞」等宽泛否定且缺少身份/条件限定时自动附加 `scopeWarning` 并在 Decide 阶段注入 `<fact_scope_fidelity_notice>`，防止后续误剪枝未测角色与方法；
  - **达成型（`reach` · ∃）vs 覆盖型（`coverage` · ∀ · Active SLAM）双模式与硬停机闸门**：新增 `frontier.register` / `frontier.update` 事件与 `frontier_register` / `frontier_update` / `frontier_status` 工具，区分已闭合状态（`tested_clean` / `vulnerable` / `out_of_scope`）与未闭合盲区（`untested` / `in_progress` / `blocked_partial`——单身份 401/403 不计入闭合）；在 `coverage` 模式下，`run.propose` 由状态机强制校验 `minCoverageRatio`，未达标直接拒绝提前终止；
  - **低 Token 局部/增量视野快照**：新增 `fgsScopedSnapshot(state, { phase, stepId, sinceRevision, maxChars })`——Execute 仅注入当前认领步骤、直接引用事实、同子目标近邻事实与本步回执；Decide 按 `sinceRevision` 聚焦增量新增事实/发现、宽泛否定告警与高优未覆盖盲区（仍保留 `FGSRead` 按需回查全量节点），大幅降低长链路认知与 Token 开销。
- **第一层防线 · 前置欺骗防御引擎**（`src/deception-proxy.js`）：
  - 纯 Node 零依赖实现，支持 JSON 与精简声明式 YAML（`endpoints` + `transforms`），内置 3 套预设迷宫（`web-api-labyrinth`、`admin-shadow-routes`、`saas-source-decoy`）；
  - 大模型/路由分析收敛在离线阶段（`scanWorkspaceRoutes` + `generateOfflineDeceptionDraft` 自动避让真实业务路由），线上透明反代**零 LLM 推理、亚毫秒确定性执行**，消除秒级延迟指纹；
  - 内置 `createDeceptionProxyServer`（**严格限定仅绑定与转发本机回环地址**，可串联 Layer-2 自适应 WAF，应用退出时自动停止）、`simulateDeception` 离线干跑模拟、`exportNginxDeceptionSnippet` 生产 Nginx `sub_filter` 配置导出，以及基于跃迁耗时、诱饵链深与同路径多态变种的 `DeceptionTracker` / `profileAttackerSession` 行为画像（不依赖易伪造 IP/UA）。
- **第二层防线 · 主动自适应 WAF 闭环引擎**（`src/adaptive-waf.js`）：
  - 基于真实绕过 HTTP 样本自动合成按端点/方法/参数收敛的最小虚拟补丁（`synthesizeWafRuleFromSample`，覆盖 SQLi / 路径穿越 / 命令注入 / XSS / SSRF / SSTI / XXE 及 `type_int` / `max_length` / `enum_allow` 正向约束），内置 **ReDoS 嵌套量词护栏** 与双轮 URL 解码规范化；
  - **严格影子模式 `0.00%` 误报闸门**（`runShadowValidation`）：每条候选规则须先回放正常业务流量，仅当 `benignFalsePositives === 0` 且有效命中绕过样本方可晋升 `enforce`，任何误伤均整条退回并返回冲突样本；
  - 支持持久化多轮收敛状态机（`advanceAdaptiveRound`，连续 ≥2 轮零绕过且零误报标记 `converged`）、独立变种交叉验证（`recordCrossValidation`）、内置 7 类 Web 漏洞安全合成演练集，以及独立 **ModSecurity v2/v3 `SecRule` 虚拟补丁导出**（`exportModSecurityRules`，兼容关闭 OWASP CRS 运行）。
- **桌面工作台、技能与文档**（`desktop/main/main.js`、`desktop/renderer/src/defense-lab-modal.js`、`composer.js`、`shortcuts-modal.js`、`main.js`、`zcode-design.css`、`skills/cyber-dual-defense/SKILL.md`）：
  - 新增 19 个 `exploration.frontier*` / `defense.*` IPC 通道与 **`/defense`**（别名 `/deception`、`/waf`、`/coverage`）三标签零模型开销工作台弹窗，接入斜杠模糊补全、回车即执行、`Ctrl+K` 命令面板与快捷键速查；
  - 探索面板创建表单新增「探索模式（∃ / ∀）」与「最小覆盖率停机闸门 (%)」，运行态展示覆盖率芯片与事实卡片作用域/告警提示；
  - 新增内置技能 `cyber-dual-defense`，沉淀双层防御与覆盖型评估规范。
- **测试**：新增 `test/janus-2800.test.mjs`（7 项测试，含端到端本机回环双层反代联调），全量 `npm test` **211 通过 / 0 失败 / 1 跳过**。

## 2.7.1 · 子 Agent 批量同步与 MD 导出、首页中断/待细化恢复卡、交付物/安全姿态/本能记忆三合一面板 · 2026-12-07

- **子 Agent 对话抽屉效率升级**（`src/subagent-chat.js`、`src/agent.js`、`desktop/main/manager.js`、`desktop/main/main.js`、`desktop/renderer/src/subagent-chat.js`）：
  - **一键批量同步回主 Agent**：新增 `buildBatchSubagentRefinementBrief`（`<subagent-batch-refinement count="N">`）、`Agent.syncAllPendingSubagents(mode)` 与 `subagent.syncAll` IPC；当待同步子 Agent ≥ 2 个时抽屉顶栏自动显示「同步全部 (N) ▾」（支持「仅记入主 Agent 上下文」与「同步并立即继续」），并通过 `markSubagentSynced` 的 `skipPushNote` 选项确保每条子 Agent 对话流写入准确的 `note` / `continue` 分隔线；
  - **导出 Markdown 留档**：新增 `formatSubagentChatMarkdown` 与 `subagent.markdown` IPC，抽屉标题栏一键复制结构化需求细化记录（含元信息、改动文件、插话/仅细化标签、工具执行状态与同步分隔线）；
  - **改动文件芯片直跳 Diff**：抽屉新增可展开改动文件芯片栏（`改动 N 个文件`），点击任意文件直接打开右侧工作台 Diff 视图；
  - **全局快捷键与命令入口**：新增 `Alt+A` 全局开关抽屉与 `/agents`（别名 `/subagents`）斜杠命令，并纳入 `Ctrl+K` 命令面板。
- **中断会话检测修复 & 首页零自动发送恢复卡**（`src/session.js`、`desktop/main/main.js`、`desktop/renderer/src/main.js`）：
  - 修复 `detectSessionInterruption` 仅读取旧字段 `session.subagents` 而遗漏实际持久化 `session.subArtifacts` 的缺陷（现同时读取并按 `id` 去重，以 `subArtifacts` 为准）；补充识别 `last.kind === 'interrupt'` 与 `[Request interrupted by user]`；新增 `awaitingSubagents`（`status === 'awaiting_user'`）计数及 `reason: 'awaiting_subagent_refine'`（保持低于工具中断/活跃目标的优先级），`findInterruptedSessions` 同步透传 `awaitingSubagents` 与远程 `host`；
  - 新增 `session.interrupted` IPC（自动跳过已归档、删除中与当前运行中会话）及首页恢复卡（近 72 小时最多展示 3 条，**绝不自动发消息**），显示「待你细化子 Agent / 未完成工具调用 / 上次已中断 / 持续目标进行中」标签，「去细化」直开对应会话并弹出子 Agent 抽屉，支持当次会话忽略。
- **零模型开销「运行时洞察」三标签弹窗**（`src/automem.js`、`src/mcp-security.js`、`desktop/main/manager.js`、`desktop/main/main.js`、`desktop/renderer/src/runtime-insights-modal.js`、`desktop/renderer/src/panel.js`）：
  - **交付物核验（`/deliverables` / `/artifacts`）**：新增 `session.deliverables` IPC，聚合主会话与活跃子 Agent 的真实写入/修改/Shell 输出文件及验证命令结果，校验本地磁盘存在性与字节数，支持 Diff 跳转、资源管理器定位与复制 Markdown 清单；右侧工作台「改动」面板同步新增紧凑状态条（`真实产物 N 个` + 验证/缺失徽章）与「交付物」快捷按钮；
  - **安全姿态与 MCP 钉扎（`/shield` / `/pins`）**：新增 `listMcpToolPins` / `clearMcpToolPin`（原子临时文件替换写入）及 `shield.audit` / `shield.clearPin` IPC，展示 AgentShield 0–100 综合评分（A–F 等级）、按严重级别/攻击面/OWASP 分类的静态审计发现，以及 `mcp-tool-pins.json` 外置 MCP 工具指纹钉扎列表（支持单服「重新钉扎」与带二次确认的「全部重置」）；
  - **程序性本能记忆（`/instincts` / `/instinct`）**：新增 `listInstincts` / `removeInstinct` 及 `instincts.list` / `instincts.reinforce` / `instincts.remove` IPC，可视化展示工作区 `instincts.json` 的实时时间衰减置信度进度条与生命周期徽章，支持筛选降级条目及一键 `+1` 强化 / `-1` 降权 / 删除。
- **命令补全、快捷键速查与样式细节**（`desktop/renderer/src/composer.js`、`shortcuts-modal.js`、`main.js`、`zcode-design.css`）：
  - 4 个桌面斜杠命令（`/agents`、`/deliverables`、`/shield`、`/instincts`）接入模糊检索与回车即执行；`Ctrl+K` 命令面板补充「打开工作区文件夹 / 在外部终端打开」及上述 4 项入口；修正快捷键速查与命令面板中 `/kb` 离线知识库条数文案（`56+` → `70+`）。
- **测试**：新增 `test/janus-2701.test.mjs`（6 项核心逻辑与全链路接线测试），全量 `npm test` **204 通过 / 0 失败 / 1 跳过**。

## 2.7.0 · 交互式子 Agent 直接对话与需求细化、顶栏快捷打开工作区文件夹 · 2026-12-07

- **交互式子 Agent 直接对话与需求细化（大版本更新）**（`src/subagent-chat.js`、`src/agent.js`、`src/runtime.js`、`src/tools/agent.js`、`desktop/main/manager.js`、`desktop/main/main.js`、`desktop/renderer/src/subagent-chat.js`、`transcript.js`、`panel.js`、`main.js`、`zcode-design.css`）：
  - **独立流式对话流，不污染主会话**：`subUI` 支持可选 `onSubEvent` 观察者钩子，将子 Agent 自身的思考过程、流式正文与工具步骤完整接入专属对话抽屉（主进程 40ms delta 合并防卡顿），主对话流保持简洁；
  - **运行中实时插话 & 空闲后原上下文多轮续聊**：新增 `Agent.chatWithSubagent` / `listSubagents` / `getSubagentHistory` / `buildSubagentSyncBrief` / `markSubagentSynced` 及 IPC 通道 `subagent.list/history/send/stop/sync`。子 Agent 运行中发消息直接注入其 `steerQueue` 在下一步生效；完成、停止、超时、失败或待细化时保留完整 `messages`/`readState` 独立续聊，不阻塞也不唤醒主 Agent；
  - **需求细化模式与 `Task(interactive_refine)` 互动派发**：抽屉输入框内置「细化并执行 / 仅细化需求（不改文件）」双模式切换与快捷芯片；`Task` 工具新增可选 `interactive_refine: true` 参数，子 Agent 先只读拆解并提出澄清问题，停在 `awaiting_user`（「待你细化」，不判错）等待用户直接确认；
  - **双向闭环同步回主 Agent**：运行中经用户插话的子 Agent 回报结果时自动附带用户细化要点提示，防止主 Agent 回退假设；抽屉顶栏提供一键「同步给主 Agent ▾」（支持「仅记入主 Agent 上下文」与「同步并让主 Agent 立即继续」）；
  - **多入口直达 & 跨重启保留**：主对话 `Task` 卡片行内/展开栏、右侧工作台「子 Agent」面板与顶栏状态胶囊均支持一键打开抽屉并多标签切换；裁剪后的对话历史 `chatLog`、初始需求与细化轮次随 `subArtifacts` 持久化，重启或旧会话历史 `Task` 卡片同样支持恢复续聊。
- **顶栏快捷「打开工作区文件夹」分裂按钮**（`desktop/main/main.js`、`desktop/renderer/src/main.js`、`desktop/renderer/zcode-design.css`）：
  - 会话与首页顶栏右侧新增琥珀黄双色文件夹分裂按钮（`ws-open-split`）：左键单击直接在系统文件资源管理器打开当前工作区目录（远程 SSH 自动调用 Remote-SSH 编辑器）；
  - 右侧下拉箭头支持一键打开外部系统终端（新增 `shell.terminal` IPC，优先 Windows Terminal / PowerShell）、打开内置底部终端（`Ctrl+\``）、按已安装编辑器直开（`shell.editor` 支持显式传入 `editorId`：VS Code / Cursor / Windsurf / Trae / Zed / Sublime Text 等）、复制工作区路径与在此目录新建会话/切换工作区。
- **测试**：新增 `test/janus-2700.test.mjs`，覆盖 `subUI` 流隔离、运行中实时插话、`interactive_refine` + `refineOnly` 多轮细化、跨重启 `subArtifacts` 恢复、结构化同步回传、历史卡片兜底与顶栏/IPC 接线检查。

## 2.6.79 · 运行时健壮性升级、Instincts 本能记忆、交付物清单、高危命令护栏与 MCP Rug-Pull 钉扎 · 2026-12-07

- **DSH `v0.2.3-alpha.4` 运行时可靠性与错误传播加固**（`src/providers/common.js`、`src/agent.js`、`src/context.js`）：
  - 新增 `formatFailureDetail`：规范化无 `message` 的取消/纯对象报错（彻底消除 `[object Object]`，明确返回 `tool call aborted`），递归展开最多 4 层嵌套 `Error.cause`（防环引用），并在子 Agent 失败结算时透传 HTTP 状态码、错误 `code` 与 `category`；
  - 切小窗模型抗卡死：记录会话 `lastResponderProvider`，当从大窗模型切到小窗模型后首轮超限或执行 `/compact` 时，优先借用上一成功回答的更大窗口模型生成摘要，不可用时无缝回退当前模型分段压缩；
  - 新增 `isInvalidToolArgsError`：DeepSeek / OpenAI Messages 返回无效工具调用参数 JSON（HTTP 400）时自动提醒并重试（最多 2 次），不再直接中止回合（与工具 Schema 拒收严格区分）；
  - `LoopGuard` 引号外冗余空白归一化（识别仅多打空格的重复 Shell 命令，保留引号内字面量），并支持 `escalation` 分级提醒（第 4 次重复提示再重复 1 次将自动停步）。
- **DSH `v0.2.3` 交互效率与断点续跑发现**（`desktop/renderer/src/command-fuzzy.js`、`composer.js`、`sidebar.js`、`main.js`、`src/session.js`）：
  - 斜杠命令支持**有序子序列模糊 + 词首缩写 + 中文描述检索**（如输入 `/cpt` 命中 `/compact`、`/ctx` 命中 `/context`、`/wb` 命中 `/writeup-batch`、`/压缩` / `/记忆` / `/知识库` 直达对应命令）；
  - 侧栏工作区右键菜单新增**「归档该工作区全部会话」**（自动跳过已置顶与运行中的会话，带二次确认弹窗，可在「设置 → 已归档」恢复）；
  - 新增 `detectSessionInterruption` / `findInterruptedSessions`，确定性识别近期待完成工具调用、用户中断或活跃持续目标会话，供重启后显式确认续跑。
- **确定性回合交付物清单**（`src/deliverables.js`、`src/tools/agent-doctor.js`）：
  - 零模型开销提取会话中真实成功的写入 / 编辑 / Shell 重定向输出文件及验证命令通过状态，支持磁盘存在性与字节数核验，防止摘要或报告引用幻觉路径。
- **置信度驱动的程序性本能记忆（Instincts）**（`src/automem.js`、`src/runtime.js`）：
  - 新增本地 `instincts.json`（`recordInstinct` / `reinforceInstinct` / `effectiveInstinctConfidence` / `recallInstincts` / `extractInstinctFromRecovery`）：支持密钥自动脱敏、7 天宽限期 + 30 天半衰期衰减、`promoted`（≥0.8）与 `demoted`（<0.25）生命周期、高置信度（≥0.7）静默注入 `# Memory` 及 `/dream` 晋升清理提示。
- **破坏性命令护栏扩展**（`src/permissions.js`）：
  - 补充拦截 `TRUNCATE TABLE`、无 `WHERE` 全表 `DELETE`、Redis `FLUSHALL/FLUSHDB`、`git branch -D` / `restore .` / `checkout -- .` / `stash clear`、`docker system prune -a` / `volume prune`、`kubectl delete` 关键资源、`terraform/tofu/pulumi destroy`、`aws s3 rm --recursive` / `rb --force`、`gh repo delete` 及 PowerShell `Clear-Disk` / `Stop-Computer`；复用 `NON_SQL_CLIENT_HEADS` 避免误拦 `curl` / `sqlmap` / `rg` 等授权探测命令。
- **`AgentShield` 一体化审计与 MCP Rug-Pull 指纹钉扎**（`src/mcp-security.js`、`src/mcp.js`、`src/tools/agent-doctor.js`）：
  - 新增 `fingerprintMcpTool` 与 `checkMcpToolPinDrift`（OWASP MCP04）：对外置 MCP 工具定义做规范化 SHA-256 指纹钉扎（`mcp-tool-pins.json`），重连发现 `description` 或 `inputSchema` 静默篡改时记录审计告警并在工具描述前注入醒目提示；
  - 新增 `auditAgentShield` 统一体检 MCP + Hooks + 自定义 Skills 输出 0–100 安全评分与 A–F 等级，接入 `AgentDoctor`（同时修复 `agent-doctor.js` 原先误传整份 `cfg` 给 `auditMcpConfig` 的缺陷）。
- **来源文档与测试**：更新 `docs/agent-integration-sources.md`（固定 commit 与 MIT 许可归因），新增 `test/janus-2679.test.mjs`。

## 2.6.78 · 覆盖升级保留便携知识库、安装包隐私路径彻底清理与构建门禁 · 2026-12-07

- **覆盖升级完整保留用户 / Agent 沉淀的便携知识库**（`scripts/installer-transaction.cs`、`scripts/portable-baseline.ps1`、`scripts/build-installer.ps1`）：
  - 覆盖升级时逐项比对旧版 `portable-data/manifest.json` 基线：用户或 Agent 改过的文件（如追加到 `ctf-kb/SKILL.md` 的实战套路）原样保留，不再被安装事务静默覆盖；
  - 若新版随包文件与旧基线不同且尚未被本地文件前缀包含，随包新版自动另存到 `portable-data/kb-updates/<版本>/<原相对路径>` 供对比合并；未改动的基线文件正常升级，payload 之外的用户新增脚本完全不碰；
  - 升级失败时事务自动回滚 `kb-updates/` 副本并保持用户知识库完好；打包阶段新增 `portable-baseline.ps1` 自动生成与实际随包文件严格一致的 `manifest.json` 基线，并排除 `portable-data/kb-updates/`；
  - 安装器 CLI 与界面汇总保留文件数及待合并随包副本提示。
- **`PortableCheck` 展示待合并的随包新版**（`src/tools/portable.js`）：
  - 新增 `SHIPPED_COPIES_DIR`（`kb-updates`）与 `listShippedCopies`，自动列出所有另存的随包新版路径并检测 `merged` 状态（本地文件已以随包新版全文开头时标记 `merged: true`，可直接清理副本）；状态栏提示「随包新版 N 份待合并」。
- **安装包个人路径彻底脱敏与构建前隐私门禁**（`portable-data/`、`scripts/build-public-installer.ps1`）：
  - 清理 `portable-data/skills/ctf-kb/tools/` 下 19 个脚本中的硬编码本机用户目录路径（`Users/<user>`、`/home/<user>`、`/mnt/c/Users/<user>` 统一改为通用写法或参数/环境变量）并重新对齐 `portable-data/manifest.json` 中 13 项 SHA-256；移除 Rust Cargo 编译元数据（`.rustc_info.json` 与 `*.d`）；
  - `build-public-installer.ps1` 新增构建前隐私门禁：若待打包目录存在 Rust 编译元数据或包含当前构建用户名的本机路径即中止打包；
  - 同步重打并核验全部历史公开 Release 安装包（`v2.6.64`–`v2.6.77`），确保所有在架安装包均零个人路径残留。
- **测试**：新增 `test/portable-kb-upgrade.test.mjs`（真实 `csc.exe` 编译安装事务端到端测试）与 `test/janus-2678.test.mjs`（`PortableCheck` 随包新版合并检测与隐私门禁测试）。

## 2.6.77 · 点停止不再丢子 Agent 进度、会话标题不露密钥、发版一致性与测试全绿 · 2026-12-07

- **点停止 → 说「继续」，子 Agent 从断点接着做**（`src/agent.js`、`src/context.js`）：
  - 来源于真实比赛会话：4 次「派 8~10 个子 Agent → 等 6~12 分钟点停止 → 说继续」，被停下的 35 个子 Agent 只回一句 `Interrupted by user.`，没有 `agent_id`，主 Agent 只能整批从头重派。
  - 现在被一起停下的前台子 Agent 的结果带上 `agent_id`、已运行时长、已记下的 flag / 笔记 / 改动文件和停下前的最后一句话；打断记录列出全部可续跑的子 Agent，说「继续」时主 Agent 用 `Task resume` 从断点接着做（对话、读过的文件、查到的东西都还在）；停止提示会写明「N 个子 Agent 的进度已保留」。
  - 后台子 Agent 被停止的通知同样附上续跑方法；刚停下还在收尾的子 Agent 续跑时自动等它停稳（最多 15 秒），不再报「仍在运行」；压缩摘要也保留这些 `agent_id`。
- **会话标题不再露出密钥**（`src/session.js`）：
  - 第一条消息开头是平台令牌 / API Key / MCP 配置 JSON 时，标题跳过这些行取正文（例如「令牌 + JSON + 冲前十」→「冲前十」）；正文里像令牌的长串、`?token=` 参数、`sk-…` 等打码成 `‹密钥›`；普通消息的标题与以前一致。
  - 旧会话与会话索引缓存里已经是令牌的标题按新规则自动重算；你自己改过的标题不动。
- **便携 CTF 知识库检查更准确**（`src/tools/portable.js`、`portable-data/`）：
  - 随包清单与本版知识库重新对齐（新装显示「完整」）；`PortableCheck` 说明「已更新」是 Agent 追加解题套路后的正常状态而非损坏；知识库正文里一处个人临时目录路径改为通用的 `%TEMP%\re1\`。
- **发版一致性与测试修复**：
  - 本机 `JANUS.exe` 产品版本与 `version` 标记自 2.6.69 起没有随发版对齐（设置页一直显示宿主 2.6.69），本版对齐并通过 `verify-release`；`build-installer.ps1` 打包时发现本机宿主未对齐会直接警告。
  - 修复全量测试中的 6 个失败：阅读位置测试夹具缺 2.6.68 新增的「整包 JSON」开关（4 个）、便携知识库测试把 Agent 的沉淀当成损坏（改为夹具核对逻辑）、发版版本一致性；新增 `test/janus-2677.test.mjs`（9 个用例）。

## 2.6.76 · 离线知识库扩容至 70 条、Java 精确版本与 MyBatis 审计、依赖清单 CVE / `.gitmodules` 分诊与 Policy Puppetry 防御 · 2026-12-06

- **离线知识库扩容：`56 → 70` 条**（`data/sapper-kb/entries/kb057.json`–`kb070.json`）：
  - 新增 14 张纯原创中文安全审计与防御实战卡（聚焦授权检测命令、版本矩阵与修复验证，不含未授权武器化 exploit）：Spring Boot↔Cloud 版本依赖矩阵 & Actuator（`kb057`）、Fastjson 全版本风险区间与 SafeMode（`kb058`）、XXL-JOB 默认 `default_token`（`kb059`）、Java 11 类核心 Sink 全景（`kb060`）、ReportLab HTML-to-PDF `CVE-2023-33733`（`kb061`）、Webpack DOM Clobbering `CVE-2024-43788`（`kb062`）、Node.js `request` 跨协议重定向 SSRF `CVE-2023-28155`（`kb063`）、Git Submodule CRLF `CVE-2025-48384`（`kb064`）、云端 Shell/容器 Symlink 与归档穿越（`kb065`）、CSRF 文件上传与云盘/OAuth 集成（`kb066`）、Web3/Solidity 系统审计（`kb067`）、Chrome V8 调试方法论（`kb068`）、Next.js & AI 生成代码审计（`kb069`）、Frida 反检测 / LLM Policy Puppetry 防御 / ICP 资产核验（`kb070`）。
- **`java-decompiler` MCP 静态审计增强**（`mcp/java-decompiler-lib.mjs`）：
  - 新增 `classifyJavaDepRisk` 精确标注 Fastjson 1.2.x 全风险区间（`<=1.2.24` / `1.2.25–47` / `1.2.48–68` / `1.2.69–80` / `>=1.2.83`）、Log4j2 `<2.17.1`、Spring Cloud Gateway `<3.1.1`/`3.0.7`、Spring Boot↔Cloud 版本线与 `xxl-job-core`；
  - `INTERESTING_LIBS` 补充 `xxl-job-core`、`actuator`、`spring-cloud-*`、`jolokia`、`eureka`、`mybatis`、`dom4j`、`jdom`、`druid`、`nacos-client` 等 18 项；`SINK_RULES` 补齐 Open Redirect、CORS、LDAP/XPath、`SAXReader`/`SAXBuilder`、`MVEL`/`ELProcessor`、`OkHttp`/`WebClient`、`JarInputStream`/`TarArchiveInputStream`；
  - `auditJarSinks` 扩展扫描 JAR 内 `application*.yml/properties` 中的 `xxl.job.accessToken=default_token` / Actuator `*` 暴露 / `h2.console` 与 MyBatis `*Mapper.xml` `${...}` 未参数化拼接。
- **Turn-0 供应链 / 依赖清单 / 配置分诊升级**（`src/ctf-autotriage.js`）：
  - 新增 `.gitmodules` 原始字节尾部 `CR (0x0D)` 与穿越路径防御检查（**CVE-2025-48384**）；
  - 新增 `package.json`（`request` CVE-2023-28155、`webpack <5.94` CVE-2024-43788、`next` CVE-2025-29927、`vm2`/`node-serialize`）、`requirements.txt`（`reportlab <3.6.13` CVE-2023-33733、`xhtml2pdf`/`PyYAML`/`Jinja2`）、`pom.xml` 与 `application.yml/properties` 弱配置识别；
  - Web 源码与 Solidity 热点新增 ReportLab `Paragraph`、DOM Clobbering、Next.js `'use server'`、Symlink/TarSlip、CSRF 文件上传、AMM 预言机、ERC-4626 通胀、FlashLoan 与代理升级检查，同步扩展 `SAPPER_KB_SIGNAL_RE` 自动命中词表。
- **防御加固：Policy Puppetry 提示词注入检测**（`src/injection.js`）：
  - 新增 XML 伪造策略配置标签（`<interaction-config>`/`<blocked-modes>`/`<allowed-modes>`）、伪造 `interaction-mode` 与 INI `[system_policy]` 策略覆盖检测（对常规 HTML/INI 代码零误报），并将 `.gitmodules` 与 `.svg` 纳入不可信外部文档路径。
- **测试**：新增 `test/janus-2676.test.mjs`，`JANUS-public` 169/169 全部通过。

## 2.6.75 · 多 API Key 池实装接入、WASM/SQLite/EML + 知识库首轮命中、终端报错诊断 & Ctrl+R、知识库可视化演进 · 2026-12-06

- **模型稳定性：多 API Key 自动冷却轮换池正式接入全云端 Provider**（`src/providers/index.js`、`desktop/renderer/src/settings.js`）：
  - 在设置页 API Key 或环境变量中用逗号/分号/换行填入多把 Key 时，`createProvider` 自动为 OpenAI Chat Completions、OpenAI Responses 与 Anthropic Messages 启用跨轮次与并发子 Agent 共享的 `KeyPool`（SHA-256 摘要作键，不存明文 Key）；
  - 遇 `401/402/403/429/502/503/529` 或限流/额度异常且尚未流式输出内容时自动冷却切换，并在状态提示中仅显示脱敏指纹（`sk-***1111 → sk-***2222`）；单 Key 与本地模型（Ollama / LM Studio / Strata）完全透传，零额外重试。
- **CTF 自动化：WASM / SQLite 3 / `.eml` 邮件首轮分诊 + `sapper-kb` 离线实战卡自动命中**（`src/ctf-autotriage.js`）：
  - 新增纯 Node `inspectWasmHeader`（解析 `.wasm` LEB128 节计数、导入/导出函数名与自定义节）、SQLite 3 头分诊（提取表名、伴生 `-wal`/`-journal` 与 `freelist` 已删页计数）以及 `.eml` 邮件取证分诊（发件人/主题/SPF·DKIM·DMARC 失败/MIME 附件）；
  - 新增 `matchSapperKbHints`：Turn-0 零开销检索内置 `sapper-kb` 离线知识库，命中 SSTI/Fastjson/Log4j/Redis/Shiro/SUID/CVE 等特征时直出条目 ID 提示；`CTF_SUBAGENT_TYPES` 纳入 `scout`、`general`、`bizlogic`。
- **编程工作流：底部终端「重跑」+ 报错智能「诊断报错」+ `Ctrl+R` 历史快搜**（`desktop/renderer/src/terminal.js`、`desktop/renderer/layout-refresh.css`）：
  - 命令非零退出时，顶栏「问 JANUS」自动高亮切换为「诊断报错 (exit N)」，并在输出尾部插入行内「让 JANUS 诊断 →」按钮，精准带入失败命令、退出码与末尾 4,000 字符；
  - 新增「重跑上条」按钮、相邻重复命令去重与 `Ctrl+R` 反向增量历史搜索条（`Enter` 填入、`Ctrl+R` 循环、`Esc` 退出）。
- **界面效率与 WP 证据闭环**（`desktop/main/main.js`、`desktop/renderer/src/sapper-kb-modal.js`、`desktop/renderer/src/main.js`、`desktop/renderer/src/shortcuts-modal.js`、`src/challenge-writeup.js`）：
  - 知识库弹窗新增「+ 新增经验」内联表单（`sapper.kbAdd`）、「含已撤回」开关，以及 `ukb*` 条目一键「有效 / 存疑 / 矛盾 / 撤回」反馈栏（`sapper.kbFeedback`）；
  - 会话顶栏常驻「知识库」入口并新增 **`Ctrl+Shift+K`** 快捷键（点击开知识库、`Shift+点` 开盲点审计、`Alt+点` 开推理验证台）；
  - 单题 Writeup 导出（`buildChallengeWriteupMarkdown` & `session.wp.build`）在工作区存在匹配的 `.janus-graph/` 发现或能力时，自动追加「推理图独立复核与能力证据」章节（含基线 / 证明 / 负对照三元组表格）。
- **测试**：新增 `test/janus-2675.test.mjs`，`JANUS-public` 165/165 全部通过。

## 2.6.74 · 可修订证据图、能力依赖门禁、多视角探索评分、独立三元组复核与首页隐私脱敏 · 2026-12-06

> 全部为 JANUS 纯 Node 零依赖原生实现，100% 本地离线运行、无外部遥测。

- **可修订版本化证据图 + 能力依赖与级联传播**（`src/reasoning-engine.js`、`mcp/sapper-kb-lib.mjs`、`mcp/sapper-kb.mjs`）：
  - 事实节点新增 `version`、`status`（`valid`/`revised`/`invalidated`/`contested`）、`context`（`{ app, principal, env, tenant }`）与 `revisionHistory[]`；新增 **`graph_revise`** 工具，保留原始版本历史并沿依赖链自动向能力、意图、安全发现传播 `needsRecheck`（事实失效时自动撤销关联能力、将已验证发现降级为 `needs_evidence`、并撤回引用该事实的用户经验条目 `ukb*`）；
  - 新增 **`graph_capability`**（`auth`/`role`/`tenant`/`crypto`/`route`/`exec`/`pivot`），支持意图声明 `requires: ["c001@v1"]` 能力与版本前提；`auditGraph` 扩展检出 `recheck_required`、`blocked_by_capability`、`contradictory_facts` 与 `unverified_finding`。
- **多视角公平调度 + 探索价值 vs 执行成本可解释评分**（`src/reasoning-engine.js`、`graph_schedule`）：
  - `graph_intent` 新增 `perspective`（`explore`/`bizlogic`/`counter`）、`falsify_condition`、`stop_condition`、`unlocks_capability`、`attempts`、`spent_minutes`；
  - 只读工具 **`graph_schedule`** 综合有效事实前提、已就绪能力、能力解锁、可证伪条件、上游待重核、多视角配额均衡补偿、等待防饿死补偿与重复尝试/耗时衰减输出逐项加减分因子（明确标注启发式调度分 ≠ 漏洞概率，不构成新证据）。
- **独立三元组复核闭环（禁止发现自证）**（`graph_finding`、`graph_verify_finding`）：
  - 发现登记与独立复核状态分离（`draft`/`needs_evidence`/`verified`/`not_reproduced`/`invalidated`）；服务端硬拦截同意图自证（`verifier_intent_id !== origin_intent_id`）与同事实自证（`proof_fact_id !== origin_fact_id`），判定 `verified` 必须引用三条互异且有效的**基线 + 证明 + 负对照**事实 ID。
- **有来源、适用条件与撤回机制的跨任务经验复用**（`kb_add`、`kb_feedback`）：
  - 用户经验 `ukb*` 新增 `preconditions`、`successCriteria`、`failureCriteria`、`provenance` 与 `status`（`candidate`/`active`/`caution`/`retracted`）；新增 **`kb_feedback`**（`effective`/`inapplicable`/`doubtful`/`contradicted` 或显式 `retract`），存疑自动降权、连续矛盾或来源事实失效自动撤回并从默认检索隐藏；内置 56 条 `kb001..kb056` 保持只读。
- **新子 Agent、技能与桌面端第 3 标签「推理验证与调度」**（`src/agents.js`、`skills/reasoning-verify/SKILL.md`、`desktop/renderer/src/sapper-kb-modal.js`、`desktop/main/main.js`、`desktop/main/services.js`）：
  - 新增 `bizlogic`（业务建模师）与严格只读 `counter`（反向规划师）子 Agent 及 `reasoning-verify` 技能；
  - 新增 `/verify`、`/bizlogic`、`/counter` 斜杠指令、只读 `sapper.reasoning` IPC 与「推理验证与调度」标签页（发现三元组状态、一键派独立复核、评分队列因子条、能力注册表、修订与矛盾校准、`ukb*` 状态徽标）。
- **公开仓库隐私脱敏**（`docs/images/workbench.png`、`permissions.png`、`providers.png`、`README.md`、`DISCLAIMER.md`、`LICENSE`）：
  - 无痕移除首页截图 `workbench.png` 中的个人用户名问候语并重新居中标题，将左下角字母缩写头像替换为通用极简人像图标，加强弹窗背景角标虚化，并统一清理首页/免责声明/许可文本中的个人用户名。
- **测试**：新增 `test/janus-2674.test.mjs`（覆盖修订级联、防自证拦截、多视角评分、经验撤回、17 工具 live stdio MCP 与隐私脱敏检查），`JANUS-public` 160/160 全部通过。

## 2.6.73 · 56 条离线攻防知识库、三层事实-意图图 MCP、军团子 Agent 与零 Token 盲点审计 · 2026-12-06

> 内置离线攻防知识库与三层事实-意图图引擎，100% 本地运行。

- **内置 `sapper-kb` MCP：56 条离线攻防知识库 + 三层事实-意图图（默认启用，零外网依赖）**（`mcp/sapper-kb.mjs`、`mcp/sapper-kb-lib.mjs`、`data/sapper-kb/entries/kb001..kb056.json`、`src/mcp.js`）：
  - 暴露 11 个 MCP 工具（`kb_search`/`kb_get`/`kb_list`/`kb_add`、`graph_status`/`graph_fact`/`graph_intent`/`graph_doc`/`graph_recall`/`graph_audit`/`graph_handover`），全部 8 个只读工具标注 `readOnlyHint: true`；
  - 知识库支持中英文分词（CJK unigram+bigram）与 CVE/版本精确短语加权检索，并支持通过 `kb_add` 原子写入 `~/.solo/sapper-kb/entries/ukb*.json` 持续演进；
  - `.janus-graph/` 三层分层事实-意图图将大段扫描/源码外置到 `docs/fNNN.md`（Layer-3 懒加载）并自动去重，所有输出均带 `UNTRUSTED` 防提示词注入围栏；`graph_audit` 零 Token 检出未提交 Flag、无证据断言、滞留 `active` 意图、未重枚举立足点、跨题凭证复用与可重启 `parked` 方向，`graph_handover` 输出 `<150` 行 §5 交接简报。
- **军团子 Agent 与 `sapper-commander` 指挥官技能**（`src/agents.js`、`skills/sapper-commander/SKILL.md`、`src/prompt.js`、`desktop/renderer/src/transcript.js`）：
  - 新增 `scout`（侦察兵，`fast` 模型 4 分钟限时摸底定级并先查离线知识库）、`general`（攻坚将军，旗舰多阶段链与立足点重枚举）、`blindspot`（盲点审计员，严格只读可并行复核）；
  - 新增 `sapper-commander` 技能，浓缩 Easy-First 快扫、混合模型逐级升级、三层事实图、同题多角度 + 跨题情报迁移、每获立足点重枚举、85/90 压缩交接与安全底线。
- **桌面端 `/kb` & `/blindspot` 双标签弹窗与 `/scout` / `/legion` 指令**（`desktop/renderer/src/sapper-kb-modal.js`、`desktop/main/main.js`、`desktop/main/services.js`、`desktop/renderer/src/main.js`、`desktop/renderer/src/shortcuts-modal.js`、`desktop/renderer/layout-refresh.css`）：
  - 新增只读 IPC（`sapper.kbTags` / `sapper.kbSearch` / `sapper.kbGet` / `sapper.blindspot`）；
  - 弹窗支持离线知识库实时搜索、标签胶囊筛选、现成命令一键「填入底部终端」「复制」「发给 AI 参考」，以及合并会话 `Notes` + `.janus-graph/` 的零 Token 盲点审计、题目状态分配表、可复用情报清单、「复制交接简报」与「派盲点审计员复核」。
- **Notes 盲点审计、85/90 压缩交接、Progress 分配表与 API Key 轮换池**（`src/notes.js`、`src/progress.js`、`src/agent.js`、`src/key-pool.js`）：
  - `src/notes.js` 兼容扩展可选 `factKind`/`data`（普通笔记视图保持原样），新增 `auditNotesBlindspots(state)`；
  - `src/progress.js` 在存在笔记时自动追加脱敏后的 Sapper 题目分配表与盲点提示；
  - `src/agent.js` 将 85% 上下文预压缩交接提醒扩展至云端与本地长会话；
  - 新增 `src/key-pool.js`（参考 `SAPPER_KEY_POOL`）：支持逗号/分号/换行多 Key 解析、`429`/`402`/`401`/`403`/`5xx` 自动冷却轮换与解封恢复，原始密钥封装在 ES private 字段中，对外仅输出 `sk-***1234` 脱敏指纹。
- **测试**：新增 `test/janus-2673.test.mjs`，`JANUS-public` 全量 154/154 与本机 72 个回归套件 471/471 全部通过。

## 2.6.72 · 反编译 MCP 原生支持 APK/DEX、Pwn 自动配对、本机工具容错、命令一键填入终端与引用追问 · 2026-12-06

- **CTF 自动化：内置 `java-decompiler` MCP 原生支持 Android `.apk` / `.dex` + Pwn 目录自动配对**（`mcp/java-decompiler-lib.mjs`、`mcp/java-decompiler.mjs`、`src/ctf-autotriage.js`）：
  - 纯 Node 原生解析 Dalvik `.dex`（`classes*.dex` 多 DEX、字符串池、原型表、字段/方法表与字节码反汇编），自动高亮 `native` JNI 方法与 `lib/<abi>/*.so` 动态库，支持 `jar_inspect`、`jar_audit_sinks`、`jar_search`、`jar_decompile` 免 `jadx-gui` 直读 APK/DEX；
  - 新增 `correlateChallengeFiles`：自动识别同目录下的 Pwn 目标 ELF 与配套 `libc*.so*` / `ld-*.so*`，首轮直出 `patchelf` 对齐与 `one_gadget`/`ROPgadget` 指引。
- **本地模型与协议兼容升级**（`src/providers/toolparse.js`、`src/providers/anthropic.js`）：
  - 工具调用参数宽松修复链新增剥离 `//` 与 `/* */` 注释、自动为 `{file_path: "..."}` 裸键名补双引号，并支持 `<|tool_call_start|>` 与 ```` ```tool_call ```` 代码块；
  - Anthropic 协议驱动新增 `readJsonMessage`，兼容忽略 `stream: true` 直接返回整包 `application/json` 的中转网关或本机代理（完整保留 `thinking`、`tool_use` 与缓存用量）。
- **编程工作流：命令代码块一键「填入终端」**（`desktop/renderer/src/markdown.js`、`desktop/renderer/src/terminal.js`、`desktop/renderer/src/transcript.js`、`desktop/renderer/src/main.js`）：
  - `bash`/`sh`/`powershell`/`cmd` 代码块头部新增「填入底部终端」按钮，自动清洗 `$ ` / `PS> ` / `❯ ` 提示符与续行符，展开终端并聚焦输入框（不自动回车执行，安全可控）。
- **界面效率：AI 回复「引用追问」+ Flag 播报左右步进按钮**（`desktop/renderer/src/transcript.js`、`desktop/renderer/src/chat-flag-ticker.js`、`desktop/renderer/src/main.js`）：
  - AI 回复底部操作栏新增「引用追问」（支持先框选局部结论再一键带入输入框）；
  - 顶栏 Flag 播报在多条超出视口时新增 `‹` / `›` 左右步进按钮，一键暂停并平滑横移翻看。
- **测试**：新增 `test/janus-2672.test.mjs`，覆盖 Dalvik DEX/APK 反编译、Pwn 配对分诊、工具参数容错、Anthropic 非流式 JSON、命令填入终端与引用追问。

## 2.6.71 · 内置 JAR/Java 反编译 MCP（替代 JADX）、舒缓清晰 Flag 播报、本机并行工具兼容与代码阅读效率升级 · 2026-12-06

- **CTF 自动化：内置免 GUI「JAR / Java 反编译」MCP（默认启用，告别乱开 `jadx-gui`）**（`mcp/java-decompiler.mjs`、`mcp/java-decompiler-lib.mjs`、`src/mcp.js`、`src/ctf-autotriage.js`、`src/prompt.js`、`src/agents.js`、`skills/ctf*/SKILL.md`）：
  - 新增 `java-decompiler` 内置 MCP（全部读代码工具严格只读 `readOnlyHint: true`，无需反复审批）：提供 `jar_inspect`、`jar_audit_sinks`、`jar_search`、`jar_decompile`、`jar_read_resource` 与 `jar_setup_decompiler`；
  - 原生解析 `.jar`/`.war`/`.ear`/`.class` 及 Spring Boot `BOOT-INF/classes` 与 `BOOT-INF/lib`，一键扫出控制器路由、RCE/反序列化/JNDI/SpEL/SSTI/XXE/SQLi/SSRF/ZipSlip 漏洞热点与高危依赖；
  - 自动发现本机多版本 JDK（`java`/`javap`）及 CFR/Vineflower/Procyon 反编译 JAR，无 JDK 时自带纯 JS JVM `.class` 结构与字节码反编译兜底（支持一键按需下载 SHA-256 校验版 CFR）；
  - 首轮自动分诊（`autoTriageFile`）新增 `.jar`/`.war`/`.ear` 识别，直接引导 Agent 使用 `java-decompiler` MCP 读代码并明确禁止启动 `jadx-gui`。
- **界面体验：Flag 实时播报大幅放慢并支持适宽静止**（`desktop/renderer/src/chat-flag-ticker.js`、`desktop/renderer/layout-refresh.css`、`desktop/renderer/src/panel.js`、`desktop/renderer/styles.css`）：
  - 顶栏 Flag 播报单条或宽度能完整放下时自动切换静止清晰模式（不再来回转圈）；多条超出视口时以约 26 px/s 极缓匀速滚动（移除旧版 48s 封顶，速度放慢 3–4 倍），悬停整条播报栏即暂停，暂停/静止状态支持鼠标滚轮横向翻阅；
  - 比赛看板 Flag 播报同步放慢约 2.8 倍并新增悬停暂停。
- **本地模型速度与兼容升级**（`src/providers/openai.js`）：
  - 修复 Ollama / LM Studio / llama.cpp / vLLM 并行输出多个 `tool_calls` 时复用 `index: 0` 导致参数 JSON 拼接损坏的问题（`mergeToolCallDelta`）；
  - 思考字段解析扩展支持 `reasoning_details` 与 `thinking`（`extractReasoningDelta`）；
  - 统一兼容 Ollama `eval_count`/`eval_duration`（纳秒）、LM Studio `stats.tokens_per_second`、llama.cpp `predicted_n`/`predicted_ms` 及本机流式兜底实时速率计算。
- **编程工作流与界面导航升级**（`desktop/renderer/src/panel.js`、`desktop/renderer/src/transcript.js`、`desktop/renderer/src/main.js`、`desktop/renderer/src/shortcuts-modal.js`）：
  - 右侧「文件」源码预览新增行内搜词与 `↑`/`↓` 匹配定位、点击行号直接插入 `@文件:行号` 引用、一键「复制源码」与一键「AI 分析」；
  - 对话流新增 `Alt+↑` / `Alt+↓` 在用户提问轮次间快速跳转，`Alt+C`（及视图菜单）一键全部折叠/展开过程组与思考卡。
- **测试**：新增 `test/janus-2671.test.mjs`，端到端覆盖 JAR 反编译 MCP（含真实 stdio JSON-RPC）、舒缓 Flag 播报、本机模型并行工具兼容、源码行搜与轮次导航。

## 2.6.70 · CTF 首轮自动分诊升级、本地模型加速兼容、编程改动工作流与界面效率全面进化 · 2026-12-06

- **CTF 解题自动化：Web / 容器 / Solidity 合约 / AES 与格密码首轮自动分诊**（`src/ctf-autotriage.js`）：
  - 新增 `triageWebSourceSample` 与对称/格密码/合约分诊：首轮零工具开销即可从 `app.py`/`*.php`/`*.js`/`Dockerfile`/`.sol`/`.sage` 中提取 SSTI、反序列化、RCE、SQLi、LFI、SSRF、原型链污染、JWT 硬编码密钥、XXE、重入/`delegatecall`/`tx.origin`、Flag 路径及 AES/LLL 攻击策略。
- **本地模型速度与兼容升级**（`src/providers/openai.js`、`src/providers/think.js`）：
  - 本机 OpenAI 兼容服务自动开启 `cache_prompt: true` 复用 KV 前缀缓存（严格服务端拒收时自动纳入 `DROPPABLE` 摘除重试）；
  - 主 Agent 新增 `readJsonCompletion`：兼容忽略 `stream: true`、直接返回整包 `application/json` 的本机模型服务或中转网关（含 `tool_calls`、`reasoning_content`、`usage` 与 `timings`）；
  - 思考标签流式拆解扩展支持 `<thought>`、`<reasoning>`、`<seed:think>` 并严格按配对结束标签关闭，防止跨标签误截断。
- **编程工作流：「改动」面板全面增强**（`desktop/renderer/src/panel.js`、`desktop/renderer/src/main.js`）：
  - 新增改动总行数汇总（`+A / -D`）、一键「复制全部 Diff」、单文件「复制 Diff」、一键「AI 审查改动（`/review`）」、一键「跑项目测试」、刷新按钮与 Git 大量变更文件（≥8）实时筛选框。
- **界面效率：快捷键速查（`Ctrl+/`）+ 消息聚焦筛选 + 一键跳报错（`Alt+E`）**（`desktop/renderer/src/shortcuts-modal.js`、`desktop/renderer/src/transcript.js`、`desktop/renderer/src/main.js`、`desktop/renderer/layout-refresh.css`）：
  - 新增可点击直达的快捷键与高频指令速查面板（`Ctrl+/`）；
  - 顶栏「视图」新增纯 CSS 零重排消息聚焦筛选（全部 / 仅提问与结论 / 仅含代码块 / 仅报错与拦截），并支持 `Alt+E` / `Alt+Shift+E` 在超长对话中秒跳下一条/上一条报错。
- **测试**：新增 `test/janus-2670.test.mjs`，覆盖四大方向全部新增能力。

## 2.6.69 · 实时上下文与轨迹体检、侧边栏快搜、代码块一键保存与工具解析增强 · 2026-12-06

- **新增会话实时「上下文 · KV 缓存 · 轨迹健康」深度体检浮层（`/context`）**（`desktop/renderer/src/context-hud-modal.js`、`desktop/renderer/src/composer.js`、`desktop/renderer/src/main.js`、`desktop/main/services.js`）：
  - 在输入框右下角上下文圆环菜单、命令面板或 `/context` 一键打开零模型消耗体检面板，可视化呈现健康评级（A–D / 分数）、上下文容量条、KV 前缀缓存命中率、可裁剪大输出估算、工具报错/死循环与高频工具分布，并内置「一键清理大输出（清理后自动刷新）」「压缩上下文」「巩固记忆」「新会话交接」快捷操作。
- **新增左侧会话栏实时快搜过滤**（`desktop/renderer/src/sidebar.js`、`desktop/renderer/layout-refresh.css`）：
  - 在侧边栏内联支持多关键词空格分词（AND）实时过滤会话标题、项目路径、模型与案件，保持输入焦点与中文输入法流畅不丢焦，附带匹配计数与 `Esc` 一键清空。
- **对话代码块体验升级：一键保存为文件 + 行数标注 + 长代码折叠**（`desktop/renderer/src/markdown.js`、`desktop/renderer/src/transcript.js`、`desktop/main/main.js`）：
  - 代码块头部显示行数并新增「保存代码到文件」按钮（按语言自动匹配 `.py`/`.js`/`.c`/`.sh`/`.ps1`/`.sql`/`.yar` 等默认文件名并定位到当前工作区）；超过 24 行的长代码块支持一键折叠/展开。
- **Agent 核心工具调用解析容错增强**（`src/providers/toolparse.js`）：
  - 兼容 `<tool_call>` 内嵌套 `function` 对象、JSON 对象数组与 Markdown 代码围栏，支持 `<minimax:tool_call>` 流式隐藏与带额外属性的 `<invoke name="..." ...>` XML 标签，并在剥离尾随说明文字时完整复用 Windows 路径 / Python 字典宽松修复链。
- **测试**：新增 `test/janus-2669.test.mjs` 回归测试，覆盖体检汇总、侧边栏多词过滤、代码块渲染与工具调用解析全场景。

## 2.6.68 · 多题 WP 批量导出、应用内工具调用一键体检与工作台全面精修 · 2026-12-06

- **新增多题 Writeup 一键批量导出 + 赛题总览目录**（`src/challenge-writeup.js`、`desktop/main/main.js`、`desktop/renderer/src/challenge-writeup-modal.js`）：
  - 在「导出 WP」弹窗内一键将本会话全部已解（或全部）题目批量保存至 `writeups/` 目录，每题生成独立 `WP-<题名>.md` 并自动生成 `README.md` 赛题总览与 Flag 汇总表，全程不打断运行中的 Agent。
- **新增本地模型应用内一键「测试工具调用」**（`src/local-tool-probe.js`、`desktop/main/main.js`、`desktop/renderer/src/local-provider-settings.js`、`scripts/model-probe/receipt-check.mjs`）：
  - 在「设置 → 模型服务」直接提供「测试工具调用」按钮，内置三段式无副作用回执探测（自动选工具 → 指定工具 → 随机回执读回），可视化呈现各阶段结果、耗时与排障建议，仅限显式本机环回地址，不读取密钥、不挂载真实工具。
- **比赛看板、过程面板、行动复核与首页体验精修**（`src/competition.js`、`src/competition-fields.js`、`desktop/renderer/src/panel.js`、`desktop/renderer/src/board-handoff.js`、`desktop/renderer/src/turn-acceptance.js`、`desktop/renderer/src/defense-review.js`、`desktop/renderer/src/home-brief.js`、`desktop/renderer/layout-refresh.css`、`desktop/renderer/audit-review.css`）：
  - 比赛看板支持未知分值保留 `null`（界面显示 `—` 不伪造 0 分）与平台状态冲突提醒；「赛况交班摘要」移至看板底部并按需自动隐藏（空看板不占位），带题名导出自动拦截 JWT/凭据片段；
  - 过程面板的编程/取证/应急「本轮摘要」重构为不抢主视觉的折叠胶囊卡，仅在本轮有实际操作记录时展示并按内容缓存防止流式重绘闪烁，同时修复 `hooks` 缺省时的空引用问题；
  - 行动复核「防守验收」与首页「任务简报」全面升级为卡片/标签化布局，保留附件与原草稿、不自动发送。
- **取证保管链原子落盘保护 & 模型直聊非流式 JSON 模式**（`src/forensics-coc.js`、`src/tools/forensics-index.js`、`desktop/renderer/src/custody-view.js`、`desktop/renderer/src/settings.js`、`src/text-chat/transport.js`、`desktop/renderer/src/text-chat.js`、`desktop/renderer/text-chat.html`）：
  - ISO/IEC 27037 保管链账本改用临时文件 + `fsync` + 版本摘要原子写入，账本损坏或不可读时严格拒绝静默覆盖；
  - 独立模型直聊新增「整包 JSON（非流式）」选项，请求失败或取消时完整保留上一条回复与输入框草稿。
- **全量离线安装包与自动更新修复**：恢复标准全量离线 Windows x64 安装包（`JANUS-Setup.exe`，支持全新安装、原地静默升级与完整 `Uninstall.exe` 卸载），移除残留的实验性增量脚本与未引用死代码，完整通过 `verify-release.mjs` 与全量回归测试。

## 2.6.67 · 对话中一键导出某个题目 Writeup（WP） · 2026-12-06

- **新增对话中一键导出某个题目 WP（Writeup）功能**（`src/challenge-writeup.js`、`desktop/renderer/src/challenge-writeup-modal.js`、`desktop/main/main.js`、`desktop/main/manager.js`、`desktop/main/services.js`、`desktop/renderer/src/main.js`、`desktop/renderer/src/panel.js`、`desktop/renderer/src/chat-flag-ticker.js`、`desktop/renderer/src/composer.js`、`desktop/renderer/layout-refresh.css`）：
  - **全入口随手一键触发（不打断运行中的 Agent）**：会话顶栏常驻「导出 WP」按钮、实时 Flag 播报清单每条 Flag 旁「导出 WP」、比赛看板每题行「WP」、证据板每题块「导出 WP」、分享/会话菜单、输入框 `+` 菜单、命令面板及 `/wp [题名]`（支持 `/wp --save 题名` 或 `Shift+点击` 直接零弹窗保存 `.md`）；
  - **多源自动识别题目 & 单题素材精准隔离**：自动汇总 Notes 笔记、Flag 清单、子 Agent（`Task`）轨迹（通过子步骤 `Notes` 调用建立强关联边）、比赛题单以及单题/自由对话兜底，也支持输入自定义题名/关键词按需抽取；多题并发会话中精准隔离本题步骤、助手分析章节与求解脚本，不混入其他题目的噪声；
  - **本机求解脚本安全回读 + 极速直出 / 侧信道 AI 精修**：在工作区安全边界内自动回读被会话瘦身裁剪的 `exp*.py` / `solve*.py` 等脚本源码（拒绝越界、符号链接逃逸与敏感凭据文件）；默认毫秒级确定性直出规范中文 Writeup（含题目信息表、思路、已确认证据、关键命令输出、完整脚本、Flag 原值与踩坑记录），也支持一键调用侧信道模型「AI 精修 WP」（附 Flag 零篡改核验、可还原草稿）；
  - **实时预览 / 源码微调 + 多格式一键交付**：弹窗内支持 Markdown 渲染预览与源码直接微调，一键复制 Markdown、一键保存 `WP-<题名>.<格式>` 到当前工作区（防覆盖自动编号并支持一键打开文件/目录），以及另存为 Markdown / 独立 HTML / Word (`.docx`) / PDF。
- **测试**：新增 `test/challenge-writeup-2667.test.mjs` 回归测试套件，覆盖多题发现、单题隔离、子 Agent 轨迹与脚本回读、未解出「有思路」诚实标注、安全文件名与围栏转义、IPC 入口及全量测试通过。

## 2.6.66 · CTF 看板「已解」只认真 flag、没解出的标紫色「有思路」，界面改名收尾与全量测试转绿 · 2026-12-06

- **修复比赛看板 / 证据板把没拿到 flag 的题算成「已解」**（`desktop/renderer/src/result-rows.js`、`desktop/renderer/src/panel.js`、`desktop/renderer/styles.css`）：
  - 新增 `answerOutcome` / `isFlagContext`：答案写着「未解出 / 没拿到 flag / 无 flag」等，或在要交 flag 的场景（CTF / AWDP 工作流、比赛模式、本会话已出现真 flag）里答案中没有真 flag，都只算「有思路」，不计入已解；占位示例（`flag{内容}`、`xx{...}`）不算真 flag；
  - 看板新增紫色「有思路」状态，本地已解计数随之更正；证据板对应题块显示紫色边框、「有思路」徽标、「目前思路（还没拿到 flag / 结果）」标题与「思路」标签，「复制全部答案」不再带上思路；
  - 取证等普通问答（答案本来就不是 flag）照旧按已确认答案算已解。
- **Notes 工具说明**（`src/tools/notes.js`）：没解出时不要写成 answer，改记已确认的事实（带证据）与下一步假设。
- **界面文字改名收尾**：系统通知、会话提示、输入框占位、内置浏览器标题、敏感文件说明、报告导出落款等 67 处旧名 solo 改为 JANUS；`SOLO.md` 文件名、命令行 `solo` 命令与 Chrome 扩展名不变。
- **关于页本版说明补上 2.6.65**（发布的 2.6.65 关于页仍显示 2.6.64）。
- **测试**：全量 3015 项连跑两遍 0 失败；项目检查发现测试的夹具移出系统临时目录（`%TEMP%` 条目过多时按设计拒绝核对，导致 28 项随环境失败）；新增 `test/board-approach-2666.test.mjs`。
- **GitHub 安装包默认设置与公开源码一致**（`scripts/build-public-installer.ps1`）：Release 安装包改用公开版的 `store.js`、`services.js`、`src/main.js`、`chrome-extension/background.js` 与 `package.json` 打包——新装默认「询问权限」，不内置固定的 Chrome 扩展配对码（扩展默认关闭、需手动配对），许可证字段为非商业许可；已有配置不受影响。

## 2.6.65 · 对话右侧轮次导航条、赛题中途投放/CTF 平台自动爬题与首页切模型保草稿 · 2026-12-06

- **修复首页写好提示词与附件后切换模型直接新建空会话导致草稿丢失**：在首页尚未建立会话时切换模型、服务商、思考力度（`Ctrl+T`）、权限模式（`Shift+Tab`）、联网开关或请求处理档位，改为暂存至首页选项并即时刷新按钮状态，不再提前触发新建会话跳转，完整保留已填写提示词与拖入附件，并在发送消息时一次性下发至新会话。
- **新增对话右侧竖向分格轮次快速导航条**：在对话区右边缘展示与用户提问轮次一一对应的竖向刻度条，随滚动实时高亮当前轮次，悬停弹出轮次序号、时间、附件/插话标记与摘要预览，点击平滑跳转回该轮对话顶部（自动补载更早历史且不被贴底滚动拉回）。
- **新增「赛题投放 · 平台自动爬题」中心与自动盯新题监控**：在会话顶栏（`加题/爬题`）、比赛看板、首页底部入口、输入框 `+` 菜单、命令面板及 `/ctf` 指令随时打开；支持中途批量投放新题（含多附件拖拽与待投放队列），一键插入当前会话并行求解或新开独立会话；内置 CTFd / GZCTF / 通用站点登录爬题与附件自动下载，支持「内置浏览器登录」复用会话 Cookie 应对图形/人机验证码（不绕过人机校验），支持隔离临时凭据交由 Agent 自主登录做题，以及后台定时检测平台新放出题目。
- **官方 Release 同步升级至 `v2.6.65`**：同步发布 `JANUS-Setup.exe`、`JANUS-Setup.exe.sha256` 与 `latest.json`，已安装 `v2.6.64` 客户端可通过「设置 → 关于与更新」一键在线升级。

## 2.6.64 · 在线自动更新与官方 Release 安装包 · 2026-12-06

正式开放 GitHub Releases 一键安装包分发与开箱即用的在线自动更新链路：

- **默认接入官方 GitHub Releases 更新源（`tools-web/JANUS`）**：新安装、绿色便携版及从旧版升级的用户自动连接官方更新源，启动 8 秒后后台静默检测新版（之后每 6 小时检查一次），发现新版时在侧栏底部弹出提醒；保留显式清空更新源的禁用记忆，并在「设置 → 关于与更新」提供一键「官方源」快捷恢复按钮。
- **GitHub API 限流自动降级直读 `latest.json`**：针对匿名访问 `api.github.com` 易触发 60 次/小时限流（HTTP 403/429）或短暂 5xx 的场景，自动无缝降级读取 `https://github.com/tools-web/JANUS/releases/latest/download/latest.json`，并修复直接粘贴 GitHub `latest.json` 链接被误判为 API 源的问题。
- **双重强校验与静默原地热升级**：下载完成与安装启动前均执行独立 SHA-256 摘要、文件字节数与 Windows PE 产品版本（`2.6.64`）核验；校验通过后点击「立即升级并重启」，自动调用 `JANUS-Setup.exe /S /waitpid=<pid> /D=<dir>` 原地静默替换并拉起新版，完整保留用户个人配置与会话记录。
- **官方 Release 产物齐全**：随 `v2.6.64` 同步发布统一离线全量安装包 `JANUS-Setup.exe`、校验文件 `JANUS-Setup.exe.sha256` 与更新清单 `latest.json`。

## 2.6.63 · 公开学习版 · 2026-12-06

基于 JANUS Desktop 2.6.63 整理，供非商业学习交流。

- 提供主工作台、模型直聊、行动复核、Agent 核心、技能、MCP、浏览器扩展和可选加速器源码。
- 新增 **CTF 防主办方使绊子三层防御**（内置技能 `ctf-anti-trap`、全局/16 个子 Agent 常驻规则、全通道题面与工具输出反 AI 陷阱拦截）与 **对话顶栏实时 Flag 滚动播报插件**（边跑边提、一键复制、静态清单与定位跳转）。
- 包含 **左右侧边栏顺滑拖拽调宽**、右侧「子 Agent」顶栏防裁切换行、多题并发自动识别与子 Agent 专家角色自动纠偏（Pwn / Crypto / Reverse / Web / Misc / Forensics）。
- 公开源码版将新配置的默认权限设为「询问权限」，移除桌面端和扩展中的固定配对码；扩展默认不启用。已有配置、任务和工作流可能覆盖默认值。
- 补充五张界面截图、使用边界、非商业许可、贡献与安全说明。原有第三方许可单独保留。

## 2.6.62 · 2026-12-06

- **修：右侧「子 Agent」顶栏按钮不再被右侧图标栏遮挡裁切**　重构 .ag-sum 为自适应两段换行布局（状态徽标组 + 操作按钮组）并同步加固 .flags-head / .bd-head / .ag-l2 换行与不收缩策略，窄宽度下同时显示「运行中 / 失败 / 共 N 个 / 一键续跑 / 管理子 Agent」时不再被右侧竖向图标栏裁切遮挡。
- **优：左右侧边栏均可顺滑拖拽调整宽度（带可视拖柄与双击复位）**　1) 修复 ≤1100px 窗口宽度下 styles.css 锁定 .panel:not(.closed) 340px、≤900px 隐藏拖柄、overflow:hidden 裁掉一半点击区以及未扣除右侧 40px 图标栏导致拖拽跳变的问题，将右侧工作台拖柄扩至 10px 并加入居中可视手柄与 300px–880px 持久化调宽；2) 同步为左侧会话侧边栏新增可拖拽调宽（180px–420px，双击恢复默认 232px，持久化至 prefs.sidebarWidth）。
- **优：续跑子 Agent 题名归并 + 单一全量安装包同步更新**　扩展 extractChallengeTopic 剥离「续跑/继续/重跑/重试/恢复」前缀与题尾类别词（如「解 门闩 pwn 题」→「[pwn] 门闩」），一键续跑提示词保留原题名避免看板产生重复行；同步更新唯一全量安装包 JANUS-Setup.exe 2.6.62。

## 2.6.61 · 2026-12-06

- **修：CTF 题型自动识别与子 Agent 专家角色纠偏（Pwn / 密码不再误派杂项手/取证员）**　1) 新增 inferCtfSubagentType 在派出 CTF 子 Agent 前自动核验标题显式类别（如「解 Crypto …」）及本地附件/目录/ZIP 特征（ELF+libc/setvbuf/Dockerfile/nc → pwn；RSA/AES/ECC/LCG/LFSR/大整数脚本 → crypto；可执行二进制/字节码 → reverse；磁盘/内存/流量 → forensics；Web 源码/HTTP → web），误派时自动切回正确专家并即时刷新子 Agent 面板角色徽标；2) 同步升级 ctf 与 race 工作流，solveP/solveR/solveW 直派 pwn/reverse/web 专家并要求先看文件魔数再分流。
- **修：多题自动完整识别（5 题全展示，不再漏题或把「总览」算作题目）与实时关联运行状态**　1) 派出多题 CTF 子 Agent 时自动提取标准赛题 topic（如 [pwn] 门闩、[crypto] 醒来后的旧计数）并登记到共享笔记，5 道并发题立即在「比赛」看板完整显示；2) 看板自动过滤「总览/汇总/题单」等元主题、合并同名无前缀重复项，并显式关联运行中子 Agent 显示「解题中」与角色标签，消除误报“当前活动未关联到具体未解题”。
- **优：智能 Flag 自动归属对应题目（告别 Flag 0 个结果却藏在「整理题名」）+ 单一全量安装包更新**　子 Agent 调用 Notes 自动继承所属赛题 topic；flagStatuses 同步合并 answer 笔记中的 Flag；Agent.flagList 汇总各具名子 Agent（运行中与已归档）产出的唯一归属 Flag 并自动补齐准确题名，找到即在 Flag 区按题直接展示；同步编译唯一全量安装包 JANUS-Setup.exe 2.6.61。

## 2.6.60（工作台恢复与更新保护）

- **长草稿与重启恢复**　重启不再用旧片段覆盖完整正文。冲突副本可以查看、另存和导出。保存失败会提示重试，未保存的输入仍可能在异常退出时丢失。
- **恢复位置与阅读**　按实际显示的会话或首页恢复，慢加载期间让位于你的新输入。连续异常时可手动返回首页。
- **本地模型上下文**　点击输入栏上下文圆环，分别查看会话配置、实例窗口和本轮采用值。多实例不再按列表顺序猜测。
- **独立直聊**　追问历史超出预算时明确提示遗漏，可按需找回。切换连接后不会沿用上一连接的找回内容。
- **版本与升级**　分开显示运行、磁盘、宿主和更新源版本。无法读取宿主版本时仍可查看其他状态；安装包版本或摘要核验失败时不自动安装。

## 2.6.59 · 2026-12-04

- **修：GoalCheck 瞬态 TLS 断流自动重连 + OcrRead 多子 Agent 并发排队不再报错**　1) judgeGoal 遇到流式中途 TLS / HTTP2 断帧（回复输出到一半断开了）等可重试瞬态错误时自动退避重试最多 3 次，避免整夜长程自主目标因单次代理抖动骤停；2) OcrRead 遇多路并行超过 2 槽位（OCR_BUSY）时按可取消退避队列等待槽位释放并打通裸文件名定位，消除并发子 Agent 互相撞死。
- **新：Read 无后缀图像/PDF 魔数直读 + 取证工具缺失路径邻域文件定位**　1) Read 在文本解码失败后按文件头魔数自动识别无后缀/错后缀 PNG、JPEG、GIF、WEBP、BMP（如 CTF 雕复产物 flag1 / jpg / png）与 PDF，直接走多模态看图或文本提取，不再误报 Cannot read binary file；2) BinaryTriage / StegoMedia 等在子路径文件不存在而父目录存在时，自动搜寻 2 层子目录唯一同名文件，未命中则直接列出父目录实际文件清单。
- **改：WebFetch 反爬 521 识别与双次重连、curl (35) 握手自愈 + 旧超大会话加载即瘦身**　1) WebFetch 精准区分 HTTP 521 WAF/JS Cookie 反爬质询（提示切 Browser 或换源）并将瞬断重连提至 2 次；2) 补齐 Windows curl (35) schannel 握手失败的 wsl curl / Python 替代指引；3) 打开历史已膨胀的 20MB+ 旧会话时在加载阶段即时瘦身，减少 61% IPC 传输；同步编译唯一全量安装包 JANUS-Setup.exe 2.6.59。

## 2.6.58 · 2026-12-04

- **修：根治目标模式与后台子 Agent/后台命令互锁空转 + 修复破解/取证长任务无法自动续跑**　1) 当活跃目标已把任务或子 Agent 派到后台运行且支持自动唤醒时，pursueGoal 挂起评估等待后台交付（仅排除 npm run dev 等常驻服务），彻底消除目标评审立刻打断等待、空耗调用并逼迫模型写 sleep 270 轮询的死循环；2) 修复 Manager.canAutoResume 误用 looksLongRunning 导致 hashcat / john / bkcrack / foremost / stegseek 等有限长任务结束时不自动唤醒的缺陷，并禁止 evictIdle 淘汰仍在监控后台命令的活跃会话。
- **优：长程会话体积直降 55%+（治理 display 与 subArtifacts 27MB 膨胀）**　基于 27.3MB 实盘会话定位根因：1) 工具完成后立即清空冗余流式 progress 缓冲，清理原始二进制 NUL/控制字符防止 6 倍 JSON 膨胀；2) slimItems 对已结束子 Agent 内部卡片、超长历史 diff/input/output 及超长系统通知做保 Flag 瘦身；3) exportSubArtifacts 保留最新 16 个子 Agent 全量片段，对早期子 Agent 保留全部核验 Flag 与视觉证据并瘦身大块工具片段（实盘 24.2MB → 10.7MB，降幅 55.6%）。
- **新：比赛 Flag 外站前缀改写指引与同核空格容错核验 + 单一全量安装包更新**　1) Competition(action="submit") 被拒时若原值含外站前缀（de1ctf{}/pctf{}/zer0pts{}/BJD{}/CTF{}）或内含空格，自动附带未提交过的 flag{内层} 与空格转下划线建议（suggestedRewraps）；2) Agent.verifyFlagEvidence 同步兼容非回显工具输出的空格→下划线同核改写；3) 同步重新编译唯一全量安装包 JANUS-Setup.exe 2.6.58。

## 2.6.57 · 2026-12-04

- **修：Anthropic 流式协议工具 JSON 自愈与 Windows TLS 断帧自动重试**　1) AnthropicProvider 流式接收 input_json_delta 时接入 parseToolArgs 容错修复（兼容 Claude / DeepSeek / GLM / 中转站的 Windows 反斜杠 \U 路径、尾逗号、未转义换行与双块拼接，真实截断仍保留 __invalid_json 提示）；2) 网络重试层补齐 ERR_SSL_UNEXPECTED_EOF、SEC_E_MESSAGE_ALTERED (0x8009030f) 与 unexpected eof while reading 自动重连。
- **改：长会话 12 类大型专家工具输出按需归档 + 摘要内联保留 Flag + Surrogate 安全裁剪**　将 BinaryTriage、StegoMedia、Pcap、Disk、Memory、FastScan、CyberDecode、CryptoSolve、OcrRead、RepoMap、SentinelTrafficQuery、AgentDoctor 纳入微压缩可清理集合，清理旧大回执时在 [Cleared: ...] 路标内联保留最多 3 个 flag{...} 候选，并使用 UTF-16 代理对安全切片杜绝拆裂 Emoji / 生僻汉字引发网关 400。
- **新：Python/WSL 安全库感知路由 + CyberDecode 64 层套娃洋葱秒剥离 + 单一全量安装包更新**　1) WSL 环境探针单次顺带探测 Python 版本与已装安全库（angr / pwn / Crypto / z3 / capstone / unicorn / scapy / volatility3），Windows Python <3.10 自动提示避开 match/case 与 bit_count()，原生缺 angr 等库时直接指引改调 wsl python3；2) CyberDecode 新增 peelMatryoshkaOnion 确定性剥壳引擎，毫秒级一次解穿多达 64 层 Base64/Zlib/Gzip/Hex/Base32 套娃（如 24 层 Base64+Zlib 包核心价值观）；3) 同步更新唯一全量安装器 JANUS-Setup.exe 2.6.57。

## 2.6.56 · 2026-12-04

- **修：Windows 后台孙进程（nohup ... &）继承管道挂死超时 + 显式 timeout 对齐与反编译防误杀**　复盘 444 条 Bash 异常定位根因：1) LocalHost.run 在顶层 shell exit 后若 500ms 无新输出即安全收口管道，彻底消除 Windows Git Bash 下 nohup python3 ... & 因孙进程继承句柄导致卡满 60s~180s 超时并反杀后台任务的问题；2) Bash 自动识别命令内显式 timeout 300 ... 提升外层时限，且 jadx / apktool / python 等主任务后挂 && find 不再被误判为纯搜索压回 60s。
- **改：Git Bash 与 WSL 双 /tmp 跨界自愈、Win11 wmic 替代与只读探针退出码 1 免误拦**　1) 精准捕获 Git Bash /tmp（Windows %TEMP%）写入后在 wsl /tmp（Linux ext4）读取报不存在的跨界错误并给出 /mnt/c 直拷指引，同时补充 Win11 缺失 wmic 的 Get-CimInstance 替代与 Git Bash ps -W 原生进程查看指引；2) grep / rg / which / [ -f ] 循环零匹配退出码 1 不再计入 3 连击报错，也不再覆盖已通过的测试验证状态误触发伪完成拦截。
- **新：BinaryTriage 14.0 —— 零运行时 Erlang BEAM 与 Lua / LuaJIT 字节码静态逆向引擎 + 单一全量安装包更新**　免装 Erlang/OTP 或 Lua 反编译器：原生解析 Erlang/Elixir BEAM（FOR1....BEAM，兼容 OTP 26+ AtU8 紧凑编码、LitT zlib 外部项格式字面量、导出导入表、Dbgi/Abst 调试 AST 及整型列表单字节 XOR/移位爆破）与 Lua 5.1–5.4 / LuaJIT 2.0–2.1 字节码常量池，同步打通 Turn-0 <auto-triage> 并更新全量安装包 JANUS-Setup.exe 2.6.56。

## 2.6.55 · 2026-12-04

- **WebFetch 多级 GitHub/CDN 回退、反爬头优化与自签名证书指引**　识别 raw.githubusercontent.com 与 github.com/raw（含 refs/heads 与 refs/tags 新版地址），网络重置或大文件未内嵌源码时依次回退 github.com/blob 与 cdn.jsdelivr.net；移除触发技术博客 403 反爬拦截的自定义 UA 后缀并提取 CSDN 正文；遇 CTF 靶机自签名 TLS 证书时给出精确 curl -k 排查指引。
- **BMP 原生无损转 PNG 多模态直读 + 长会话 readState 恢复修复**　Read 与拖拽附件新增纯 Node 零依赖 1/4/8/16/24/32-bit BMP → PNG 无损转码（兼容 AES-ECB 轮廓图与鼠标轨迹 BMP 直读，截断损坏 BMP 自动转结构诊断免触发 API 400）；修复会话重开时超过 200 个已读文件因循环早退导致 readState 零恢复的缺陷，并打通 CLI 端恢复。
- **全系取证工具裸文件名定位、Disk 分区自动识别与 SWF / ZIP-WAV 解析**　Disk、Pcap、Memory、StegoMedia、BinaryTriage 共享工作区 3 层裸文件名自动定位；Disk 在整盘镜像（.vmdk/.E01/.img）漏传 offset 时自动调 mmls 定位主数据分区重试；StegoMedia 原生解析 Adobe Flash SWF（FWS/CWS/ZWS）标签与字节码常量，并支持对含 WAV 的 ZIP 包直接一步生成频谱图/波形图/SSTV；CLI 补齐 AgentDoctor 自愈对等与单一全量安装包 2.6.55 更新。

## 2.6.54 · 2026-12-04

- **原生自检自演进引擎（AgentDoctor + /doctor + /learn）**　内置 AgentDoctor 工具与 /doctor、/learn 快捷指令，让 JANUS 能直接读取自身轨迹评分、KV 缓存命中率、真实审计账本高频报错热点、OWASP MCP 与自定义技能健康度，并自主执行上下文无损瘦身、沉淀 SOLO.md 防踩坑规则与热更新 SKILL.md。
- **高频工具实战自愈（WebSearch / BinaryTriage / Learn）**　WebSearch 针对多词堆砌与精确引号 0 结果查询自动执行宽松回退重搜并新增 GitHub Issues 题解检索源（解决实盘 27.8% 无果报错）；BinaryTriage 支持裸文件名自动在工作区子目录唯一定位；修复 /learn 在上下文压缩后提炼技能及 CRLF 解析问题。
- **单一全量安装包同步更新**　JANUS-Setup.exe 同步升级至 2.6.54 全量完整版（含内置 Uninstall.exe 与逐文件 SHA-256 自检），不拆分任何零散增量包。

## 2.6.53 · 2026-12-04

- **唯一全量安装包整合（告别零散增量补丁包）**　清理散落的界面/对话增量补丁程序，将 2.6.50–2.6.52 界面与日常对话更新及全部 Agent 核心优化统一收敛进单一曜石黑圆角全量安装包 JANUS-Setup.exe（含内置 Uninstall.exe 卸载器与 SHA-256 完整性自检）。
- **比赛容器僵尸自愈与 90s 冷却防饿死**　Competition 支持长达 90 秒的平台 retry_after_ms 真实冷却等待（避免连撞 429 耗光写配额）；起容器遇 TLS 抖动已建好实例时直接无感接管；遇 agent_environment_limit 自动扫描并回收近期已解/残留僵尸容器。
- **后台执行免误催验、智能睡眠预算与流式事件守卫**　按规范启动后台命令/子 Agent 后结束回合等待通知时，不再误触发“改了代码未运行验证”拦截从而消除无效 sleep 轮询；Bash 前导长 sleep 自动留足超时预算；修复 main.js applyEvent 在独立上下文缺少 promptReads 的报错。

## 2.6.52 · 2026-12-03

- **局部刷新**　步骤和大屏只重建内容变化的分组。其他分组保留原节点，便于连续阅读、选中文本和使用键盘。为辅助技术提供仅含新增条数的状态提示。
- **连续播报**　仅状态变化时原地更新两条播报带，不重新开始滚动，保留暂停状态。

## 2.6.51 · 2026-12-03

- **新结果不打断阅读**　向下阅读时，标题旁提示新增条数。点提示回到顶部；重复刷新和状态变化不重复计数。
- **切换会话保留草稿**　普通任务问题在本窗口内保留未发送的回答。问题结束或更换时清除，不写入配置，不自动提交。
- **复制失败也能拿到原文**　系统剪贴板不可用时，打开已全选的原文，可按 Ctrl+C 手动复制。批量复制保留换行。

## 2.6.50 · 2026-12-03

- **已经选过的模式不再确认**　在同一会话重新点击已生效的模式不会再次弹窗。第一次改变权限仍按原规则确认。
- **同一请求只显示一次**　重复事件和过期快照不再让已结束的选择卡重现；点击答案后不重复发送，新请求仍正常显示。任务选择与工具授权分别标明。

## 2.6.49 · 2026-12-03

- **跳过权限真正零打断与不限轮次持续运行**　修复跳过权限模式下 confirmDangerous 默认仍开、bash set -e 误判环境变量外发、工作流步骤暂停弹窗及口头选项反问的问题；取消跳过权限与活跃目标下后台任务 20 轮自动停机上限，长程自主推进不再中断。
- **实战会话专项修复**　隔离后台子 Agent 通知避免 CTF 解题误触发全链哨兵交付催报；接入 CTF2 MCP 的比赛会话无需等待先开 /goal 即可调用 Competition 工具；提升子 Agent 前后台看门狗上限并补齐 Windows curl Schannel 报错自愈提示。
- **深色圆角安装向导与完整卸载程序**　重构 JANUS-Setup.exe 为曜石黑圆角原生安装界面，支持自动识别已有安装目录无缝覆盖升级，并内置同风格 Uninstall.exe 卸载程序、开始菜单卸载快捷方式与 Windows 应用卸载注册。

## 2.6.48 · 2026-12-03

- **读到哪条就停在哪条**　在步骤面板或比赛大屏翻看结果时，新记录照常进入，但列表不会把你拉回顶部。回到顶部即可看最新。
- **结果按实际来源归题**　有确切题名或题号的记录按题展示。没有足够来源的记录可从单独入口整理，不混进可提交列表。

## 2.6.47 · 2026-12-03

- **按题显示结果，未验证也可复制**　当前会话登记完整结果时，步骤面板和比赛大屏立即按题分组；每个候选可单独复制。省略号和模板不计入结果。
- **滚动大屏与暂停提示**　大屏滚动显示题名与结果，滚动可以暂停。工作流暂停但后台仍有活动时，顶栏会区分两者。

## 2.6.46 · 2026-12-03

- **完整版安装程序与热升级闭环**　JANUS-Setup.exe 升级为完整版 JANUS Agent 工作台离线安装包（不含任何个人密钥与会话），内置逐文件 SHA-256 自检，并打通 /S /waitpid /D 原地静默热升级。
- **HTML 安全交付报告直出与 FGS 探索武器库**　SentinelVulnReport 新增 templates 与 export_report 动作，自动汇总漏洞中枢记录生成独立 HTML 交付报告；FGS 探索阶段与哨兵工作流完整接入安全与取证内置工具。
- **工具名别名自愈与便携知识库校验同步**　扩充安全、取证与全链哨兵常见工具别名自动映射，刷新便携 CTF 知识库 SHA-256 基线清单。

## 2.6.45 · 2026-12-03

- **全链哨兵 Agent 交付打通**　攻防、取证与应急非比赛会话按需挂载漏洞中枢、流量检索、授权重放和业务建模工具，自动启用执行监督、收口自检与子 Agent 交接；普通日常会话启动保持零加载。
- **授权重放护栏与漏洞台账对齐**　SentinelReplay 同时校验原始报文 Host 头与请求行，人工确认放行后首跳不再被重复拦截，302 跳转逐跳重检；对齐 MITM 8089 默认端口、即时评分与陈旧文件锁自愈。
- **工具自愈、WSL 搜索与会话分叉**　补齐 BinaryTriage / StegoMedia / CyberDecode / Task 常见参数别名自愈，识别 WSL 递归搜索并默认 60 秒限时，保留分叉与续接会话的自动领域锁定。

## 2.6.44 · 2026-12-03

- **切换模型服务时保留阅读位置**　回到之前的服务时，从原来读到的位置继续；如果原本在末尾，仍然跟随最新回复。阅读位置只保留在当前窗口。
- **模型列表筛选**　翻页复用当前目录的筛选结果；中文组词完成后再筛选。不改变已配置的服务或模型。

## 2.6.43 · 2026-12-02

- **会话搜索**　Ctrl+K 快速换词时，只更新当前查找的结果；旧结果不会在新词、清空或关窗后重新出现。
- **长回复查找**　长文本分段查找，输入期间仍可改词或关闭；中文输入法组词时不扫描未确认的文字。
- **流式思考摘要**　收起卡片时不再为未变化的标题反复改写界面；重新展开立即显示收起期间新增的内容。

## 2.6.42 · 2026-12-02

- **会话耗时**　有计时且结果为零的步骤显示 0ms；没有计时的步骤仍留空。
- **停止模型直聊**　停止后会区分「已中止本地连接」「已无活动连接」和「无法确认」。旧请求的结果不会覆盖新对话的提示。
- **界面名称**　本地模型设置、项目说明和行动复核统一显示 JANUS。已有配置、命令和文件名保持兼容。

## 2.6.41 · 2026-12-02

- **修：工作流停了之后，比赛工具和新工作流都用不了（死锁）**　按你 12 月 2 日那条真实会话查的：ctf 工作流在第 2 步被取消后，你接着让它做整场 DASCTF 比赛。比赛工具要求先启动「比赛协调」工作流，可启动时又被「这条会话本身就在跑工作流」挡住——其实那个工作流早就停了，判断只看有没有、不看还在不在跑。结果查状态、设范围、提交 flag 全部失败，模型只能绕路派子 Agent 手动侦察（一跑 9.5 分钟），也交不了 flag。现在只拦真正还在运行的工作流；已结束 / 已取消的会话可以照常发起新工作流（在新会话里跑，照旧要你确认）。比赛工具不可用时也会直接告诉模型该怎么启动。
- **丝滑：跑飞的递归搜索不再干等 2 分钟**　同一条会话里，模型几次用 grep -r / rg 在题目目录里大范围搜索，各等满 120 秒超时、一行结果都没有（管道里接了 sort，要扫完才输出），还用 find 扫了整个用户目录；超时说明却说「多半在等输入」，诊断是错的。现在这类递归搜索没指定超时时默认 60 秒，超时后告诉模型真正的原因和改法：缩小到具体子目录、限定文件类型和深度、把 head 放在 sort 前面先拿结果、确实要全量就放后台。
- **检修结论：Codex 那几版没有让界面变慢**　用同一套脚本把当前版和改动前的旧版各跑一遍（80 轮工具调用 + 约 6000 字流式长回复）：总耗时都约 4.2 秒，每轮处理 15–17 毫秒且不随会话变长而增长，都没有卡顿长任务，空闲开销相当。卡顿感来自上面两处：工作流死锁和跑飞的搜索。

## 2.6.40 · 2026-12-02

- **比赛看板：用已有记录说明每一项的进度**　不会把没有关联记录的条目断言为尚未开始，也不会仅凭会话正在运行就猜是哪一题。
- **长会话：区分会话活动与工作流停点**　耗时过长时可查看当前活动并手动停止；只有你再次点停止，才会请求强制中止。

## 2.6.35 · 2026-12-01

- **丝滑：自动模式也用上攻防 / 取证 / 应急方法论**　你的审计台账显示 10364 条操作在「自动」模式、只有 843 条在「攻防」模式——也就是说绝大多数 CTF / 渗透工作都跑在自动模式里。以前自动模式会按话题加载领域工具和 CTF 规则，但攻防方法论（假设树与止损、先 WebFingerprint 锁定技术栈再按面突破、专业工具链、痕迹台账、Python 顾问）只有手动切到「攻防」才会给模型。现在自动模式会按对话内容认出是攻防、取证还是应急，并把对应方法论一起带上，同时提示你一句。判断不清（只说了「流量包」「内存泄漏」「docker 镜像」这类两边都用的词）就保持自动。权限、护栏不变，要固定领域仍可在顶栏切换。
- **不多花钱：系统提示只在那一刻变一次**　方法论只在领域信号出现、本来就要加 CTF 规则的那一次请求里一起加进去，之后整个会话不再变化（也不会因为后面聊到写代码就撤掉），模型服务的提示缓存只在那一刻重读一次。顺带修了 2.6.32 的一个小疏漏：Python 顾问以前每次请求都重新读缓存，后台探测在会话中途写好时会让系统提示多变一次；现在每个会话只读一次。

## 2.6.34 · 2026-12-01

- **修：交互会话里的中文不再整行变乱码**　修复终端分块流式解码缺陷：程序的输出被管道按任意字节切块，一个汉字或 emoji 被切在两块之间时，solo 以前每块单独解码——这一行就不是合法 UTF-8 了，于是整行被改按 GBK 解码，变成「涓枃杈撳嚭」这种乱码，而这正是交给模型看的内容（nc 连题目、python -i、gdb、WSL 交互会话都会碰到）。现在每个输出流各自保留被切开的半个字符和没写完的控制序列，等下一块到了再一起解码。本机与 SSH 远程交互会话都修了。
- **修：截断长输出不再切出半个 emoji**　截断长输出（Bash 输出上限、超长结果另存文件时保留的首尾）以前也会把 emoji 切成两半，留下的半个字符发给模型时，Anthropic 格式的接口会直接 400，而且这条内容留在历史里，之后每一轮都 400、整个会话卡死。现在截断点不再落在 emoji 中间，并且所有请求发出前统一检查一遍，万一还有半个字符就换成 �，绝不会因为这个 400。
- **丝滑：运行中的命令输出、颜色码更干净**　命令运行中实时显示的输出以前只认 UTF-8，中文 Windows 上 ping / ipconfig / netstat 这类输出 GBK 的命令运行时满屏 ���，现在运行中就能正确显示中文。去颜色码也更稳：git / ls 输出的超链接（以 ESC \ 结尾的控制序列）以前要么残留「]8;;url\」乱码，要么一路吞到后面某处把中间的真实输出也吞掉；tput 发的「(B」也不再残留。

## 2.6.33 · 2026-12-01

- **修：审计台账里混进过「函数源码」当领域名，已收口**　继续翻真实使用的审计台账时发现：有 8 条记录的「领域」字段不是 auto/攻防/取证 这种正常值，而是一段 JavaScript 函数源码（某次把内部的 workDomain 函数当字符串写了进去，多半是你启动了一个改到半截的构建）。审计台账是防篡改的取证记录，字段必须干净。现在在唯一的写入口统一收口：认不出的值一律记成 auto，正常值（含聊天会话的 daily）照旧，哈希链不受影响。

## 2.6.32 · 2026-12-01

- **丝滑：攻防会话里先告诉模型该用哪个 Python**　翻了你真实使用的审计台账（11278 条工具记录、788 条报错），最大的失败面就是 CTF 里 `python3 - <<EOF …` 这类脚本。根因之一：你这台机器上 `python` 和 `python3` 指向不同解释器、装的库也不一样（实测一个有 pwntools、另一个没有），模型不探测就不知道该用哪个，一上来 `import pwn`/`Crypto` 就 ModuleNotFoundError，白耗一轮。现在攻防会话会先告诉模型本机有哪些 Python、各装了哪些 CTF/密码学库（pwntools、pycryptodome、sympy、gmpy2、z3 等），并直接推荐库最全的那个。纯只读探测，不改你的 PATH、不装任何包；只在攻防会话按需跑，日常编程会话零开销。

## 2.6.31 · 2026-12-01

- **新增：WebFingerprint 离线 Web/服务指纹识别**　为攻防领域新增离线、零联网的 Web/服务指纹识别工具 WebFingerprint。它只对你已经抓到的响应/favicon 做识别，自己不接触任何目标：算出 Shodan/FOFA/ZoomEye 的 http.favicon.hash，并从响应头/Cookie/正文/标题识别出 nginx、Apache、Tomcat、PHP、ASP.NET、Jenkins、WordPress、Grafana、Spring Boot 等产品与技术栈。攻防会话里会提示「先用它锁定技术栈，再围绕已知攻击面做授权范围内的定向验证」——这正是把你的 GLM/DeepSeek 在渗透任务里打得更透的纪律。纯侦察、红蓝通用，仅在攻防/取证会话按需加载，日常会话零开销。
- **你的 agent 其实已具备 ChainReactors 宣传的「群体智能架构」**　核对后确认：solo 早已有 FGS 探索图引擎（external-pentest 外网渗透 → 命中 RCE/立足点自动派生 internal-lateral 内网横向子任务、planner/worker 规划模板、redteam-strict 红线护栏）、AdGraph 域攻击路径图、PentestGPT 假设树剪枝、OWASP Agentic/MCP Top 10、RoE 授权范围与 Trace 痕迹台账。所以这次没有重复造「架构」，而是补上它缺的那一块——ChainReactors 开源看家的指纹驱动侦察。

## 2.6.30 · 2026-12-01

- **丝滑：本机 LM Studio 能看图就真的把图发给它**　以前 solo 按型号名猜本机模型能不能看图（比如 qwen3.8-27b 被猜成不能），模型就算加载了视觉组件，截图和图片也会被换成一段文字说明，它根本看不到。现在每轮开始时问 LM Studio 这个模型能不能看图，你没在设置里手动指定时就按它说的来：能看图就直接发图；不能看图就改成文字说明，不会先发一次再被拒。
- **适配：LM Studio 0.4 的新接口**　LM Studio 0.4 起有新的原生接口，solo 现在先问它（实际加载的上下文、能否看图、是否训练过工具调用），老版本没有就自动退回旧接口。模型还没加载时（LM Studio 第一次请求才加载），上下文大小至少不会超过这个模型支持的上限，以前可能按配置写的 100 万估算。
- **提醒：本机模型没训练过工具调用时说一声**　LM Studio 标记某个模型没有专门训练过工具调用时，会话里提醒一次：读文件、跑命令这类调用可能写错或干脆不调用，换一个支持工具调用的模型会顺很多。solo 照样会自动纠正常见的写法错误。

## 2.6.29 · 2026-12-01

- **修：开了 API Token 的 LM Studio 被当成了云端模型**　用你的真实配置做了一次离线升级预演（复制到临时目录、请求只截获不发出、不用任何 Key），发现你的 LM Studio 配置填了 Key，solo 以前只要本机地址带 Key 就当成「本地中转的云端服务」。结果本机模型的处理全没生效：首包等 120 秒就算超时（27B 模型读长提示时会超，然后白白重试）、多个请求同时挤进 LM Studio、不读 LM Studio 实际加载的上下文、子 Agent 照开。现在 LM Studio（1234）、Ollama（11434）、Jan（1337）、KoboldCpp（5001）这些本机服务端口带 Key 也按本机模型处理；其他端口上带 Key 的本地中转照旧算云端。
- **丝滑：读 LM Studio 实际上下文时带上 Token**　LM Studio 开了「需要 API Token」后，solo 每轮问「实际加载了多大上下文」的接口也要 Token，以前不带会被拒，只能按配置里写的 200000 估算（LM Studio 实际加载的往往小得多，撞墙了才知道）。现在带上同一个 Token、只发往配置里的那个本机地址。
- **新增：配置里可写 local: true / false**　自动判断不对时可以手动指定：比如 Ollama 跑在局域网另一台机器上（192.168.x.x），写 local: true 就按本机模型处理（不限首包时间、一次一个请求）；某个本地中转恰好用了 1234 端口，写 local: false 就按云端处理。

## 2.6.28 · 2026-12-01

- **修：改字节数为奇数的 UTF-16 文件会悄悄丢掉最后一个字节**　修复奇数长度 UTF-16 文件写回缺陷：UTF-16 文件（Windows PowerShell 5 用 > 或 Out-File 写的文件、注册表 .reg 导出、不少日志）如果末尾多出一个字节（被截断或损坏），以前修改后写回，那个字节就悄无声息地没了。现在这种文件照样能读（并说明原因），但拒绝修改，文件保持原样。
- **丝滑：没有 BOM 的 UTF-16 日志能读、能改、能搜了**　有些 Windows 日志是不带 BOM 的 UTF-16（你电脑的 System32 里就有这样的日志），以前读文件工具把它当二进制拒绝、Grep 也搜不到。现在能读、修改时保持原来的编码、搜单个文件时中英文都能搜到。在 2611 个真实的系统文件（DLL、EXE、字体、音频、图片等）上验证过：没有把任何二进制误认成文本，唯一认出来的正是一份真的 UTF-16 日志。
- **稳定性巡检：git 超时与 MCP 断连即报**　确认 git 状态探针 5 秒超时保护与 HTTP MCP 服务端断连即刻报错机制均工作正常，避免长时间挂起。

## 2.6.27 · 2026-12-01

- **丝滑：本机模型服务没开时直接告诉你怎么开**　用本机模型最常见的卡点是 LM Studio / Ollama 没启动。以前提示只有「连接被拒绝，检查 baseURL、服务是否启动」。现在 1 秒左右就明确说「本机模型服务没在运行」，并给出启动方法：LM Studio 在开发者页点 Start Server（或 lms server start），Ollama 运行 ollama serve，llama.cpp 启动 llama-server。LM Studio 开着但没加载模型时，它只回一句英文，现在附上中文说明（加载一个模型，或 lms load）。Strata 照旧由 solo 自动拉起。
- **丝滑：网络重试时看得出是哪里出了问题**　连不上模型服务、自动重试的那几秒里，状态栏以前只显示「fetch failed · 2s 后第 2 次重试」，看不出原因。现在写明是哪种失败，比如「连接被中断（网络不稳 / 服务端断开 / 代理问题）：ECONNRESET」「连接被拒绝（服务没开，或地址 / 端口不对）」。
- **检修：提示缓存与真实日志**　检查了 5 种模型接入在多轮会话里每次请求的前缀（系统提示、工具列表、之前的消息）——全部稳定，提示缓存能命中（云端省钱、本机复用 KV 更快）。翻了真实运行日志：11 月 30 日下午出现的 77 次「notesState is not a function」发生在另一个会话改代码的那一分钟内（用的是改到一半的文件），现在代码里没有这个问题；11 月 28 日的「done 未初始化」是旧安装目录的代码，现版本已修正。

## 2.6.26 · 2026-12-01

- **丝滑：WSL 里工具产出的文件，solo 的读写搜索工具能直接用**　模型在 WSL 里跑 Linux 工具（binwalk、foremost、tshark 导出……）后，输出里是 Linux 路径：/tmp/提取结果/…、/home/…、/mnt/c/…。以前把这些路径交给 solo 的读文件、搜索、写文件、改文件工具，全都变成 C:\tmp\… 之类找不到，只能退回用 wsl cat，看不了图片、也没法精确修改。现在这些路径都会自动对到真正的位置：/mnt/c/… 对到 C 盘，WSL 里的文件走 \\wsl.localhost 共享；读文字、读图片、Glob、Grep、新建、修改都通了，WSL 里也能看到改动。返回给模型的路径写回 Linux 形式，拿去再给 wsl 命令用也行；wsl 命令里写 \\wsl.localhost\… 形式的路径也会自动换回。
- **安全：照样不越权，也不会偷偷启动 WSL**　WSL 没在运行时不去碰它的共享（碰了会把它拉起来、卡几秒），只有在用过 WSL、它正在运行时才会对到里面的文件。访问 WSL 里的文件算项目外的位置，权限确认照旧（确认卡上显示真实位置）；SSH 密钥、云凭证这类敏感文件在 WSL 里也照样识别，另外补上了 Linux 的系统口令文件、sudo 配置、SSH 主机私钥。Git Bash 和 WSL 都有 /tmp 时按文件实际在哪边判断，刚用过 WSL 就优先 WSL。

## 2.6.25 · 2026-12-01

- **丝滑：模型终于知道你有 WSL、里面装了哪些 Linux 工具**　以前给模型的环境说明只有「Windows + Git Bash」和 Windows 那边的工具，从没提过 WSL——模型不知道隔壁的 Ubuntu 里装着 tshark、nmap、john、hashcat、sqlmap、binwalk、foremost、exiftool、steghide、zsteg、volatility、radare2、sleuthkit、ewfinfo、gdb、gcc、python3 等 29 个常用工具，取证 / 攻防时常先在 Windows 上找、装不上再绕路。现在系统提示里会写明 WSL 的默认发行版和装了哪些工具、怎么调用。不会为了探测去启动 WSL：只读发行版列表；WSL 正在运行时（或者模型刚用过 wsl 命令）才顺手记下工具清单，供之后的会话使用，所以同一会话里提示不会变、不影响提示缓存。
- **检修：主 / 子 Agent 用不同家的模型**　验证了主模型派多个子 Agent、子 Agent 跑在另一家模型上的情况：GLM 主 → DeepSeek / OpenAI 兼容 / 本机文字调用模型子 Agent，DeepSeek 主 → LM Studio 子 Agent，OpenAI 兼容主 → GLM 子 Agent。并行派出的子 Agent 各自的报告都回到了对应的任务上；本机模型子 Agent 写错的工具名 / 参数 / Python 字典也会被纠正。主模型是本机时子 Agent 照旧不开。
- **省 token：痕迹台账只在攻防会话里带**　Trace（痕迹台账）只在授权 AWD / 渗透作业里用得到，以前写代码、日常会话每次请求也带着它的完整说明（约 730 token，本机模型约占工具说明的 1/10）。现在只有攻防会话（或对话里出现渗透 / CTF 信号）才带，其他会话需要时仍可通过按需加载找到。

## 2.6.24 · 2026-12-01

- **丝滑：把 Windows 路径交给 WSL 里的 Linux 命令也能用了**　模型很常这样做：它从读写文件知道了文件的 Windows 路径，就直接写 wsl cat "C:/Users/…/a.txt"——Linux 不认识 C: 盘，以前一律「找不到文件」。现在整个参数是 Windows 路径、并且这个文件或它所在的文件夹确实存在时，自动换成 WSL 里的 /mnt/c/…（正反斜杠都行、中文和大小写保留）；wslpath 和 Windows 程序（*.exe）本来就要 Windows 路径，不动。另外实测了 WSL 的交互会话（开一个持续的 Linux shell、python3 交互）、后台长任务（退出码、中文输出都对）、管道和中文文件名，全部可用；后台日志和交互会话里那行代理提示也去掉了。
- **修：用文字调用的本机模型用不上按需加载的 MCP 工具**　MCP 工具多时只先列名字、用到再加载。原生调用的模型直接写工具名就能用，但用 <tool_call> 文字或文字协议的本机模型写同样的名字（或者只写短名 weather_lookup）会被当成普通文字、这一轮直接结束。现在这些名字也认得，跟原生模型一样能直接用（权限照查）。实测 5 种接入 × 4 种用法（先加载再用 / 搜索再用 / 直接写全名 / 只写短名）20/20 跑通。另外修了外部工具（MCP、联网）直接返回文字时结果变成报错的问题。
- **修：本机模型整段输出 Python 字典写法的调用没被认出来**　小一点的本机模型常整条回复写成 {'name': 'shell', 'arguments': {...}} 这种 Python 字典，以前因为不是标准 JSON 被当成普通回答，这一轮就结束了。现在认得（名字必须能对上真工具；像 {'result': 42} 这样的普通回答不会被误当成调用）。还检修了中途换模型：6 种来源 × 7 种目标（GLM、DeepSeek、OpenAI 兼容、LM Studio、Strata、文字调用、不支持工具的端点）共 42 种切换，换过去之后发出的请求全部符合对方接口的要求，并且都能接着调工具。

## 2.6.23 · 2026-12-01

- **修：模型用 WSL 命令行时大部分命令跑错**　实测 14 条模型常写的 WSL 命令只通 6 条。① Git Bash 会把传给 wsl 的 Linux 路径改写成 Windows 路径：wsl cat /etc/os-release 实际读的是 C:/Program Files/Git/etc/os-release，wsl ls /tmp 变成了 Windows 临时目录——现在命令里用到 wsl 时只对这次调用关掉改写（别的命令照旧）；② wsl.exe 默认输出 UTF-16，wsl -l -v 满屏乱码、每条结果开头都有 \u0000 垃圾——现在改成 UTF-8；③ 开着本机代理时 wsl 每次都会打一行「localhost 代理未镜像到 WSL」，现在同一会话只显示一次并说明含义（WSL 里联网失败时怎么办）。改完 14 条通 13 条（剩下那条是正常的 bash 变量展开，工具说明里教了模型用单引号）。点停止 / 超时都能把 WSL 里的进程连同子进程一起结束，实测无残留。
- **丝滑：本机模型写错工具名 / 参数名不再白耗一轮**　本机模型常借用别家 agent 的写法：工具名写成 bash、shell、read_file、execute_command，参数写成 path、cmd、query，或者输出 Python 字典、没转义的 Windows 路径 C:\Users\…。以前 12 种常见写错里 11 种都要多来回一轮（本机每轮都要重算整段提示，很慢），弱一点的模型还可能卡住。现在能无歧义对上的直接纠正后执行，结果里告诉模型下次用准确写法；权限照样检查（按真实工具名弹确认卡，拒绝照样拦下）；写成「差不多」的名字（比如 Wrte）不会自动执行。实测 12 种全部第一次就跑通。另外本机模型把这类写法放在 <tool_call> 文字里时，以前整段当成普通文字、这一轮直接结束（隔离实例实测复现），现在也能认出来。
- **检修：各家模型的工具调用全链路**　逐个验证了 GLM、DeepSeek（Anthropic 格式，含思考块与签名）、OpenAI 兼容中转（参数分块、并行调用）、LM Studio（结束原因写成 stop、参数是对象、没有序号）、本机模型用 <tool_call> 文字 / <think> 标签 / 裸 JSON 调用、不支持工具的端点（自动改文字协议）、Strata：从模型发出调用到 solo 执行、再把结果按该家格式正确送回，10 种全部跑通。技能（47 个）结构检查无问题；技能 / 子 Agent 文件头带 BOM 时以前说明会整段丢失，已修。

## 2.6.22 · 2026-11-30

- **修：本机模型在攻防 / 取证 / 应急模式下第一条请求就超出上下文**　逐一检查了每个工作模式 × 每种模型接入（GLM、DeepSeek、OpenAI 兼容、LM Studio、Strata）实际发出去的请求。云端模型都正常；但本机模型在攻防 / 取证 / 应急模式里，第一条请求就要约 3.8 万 token（工具定义约 2.6 万 + 系统提示约 1.2 万），32K 窗口还没开始对话就超了（117%），压缩也救不了。现在本机模型的固定开销超过窗口 40% 时自动进入精简模式：没用过的专用工具改为按需加载（仍列在 ToolSearch 里，按名字直接调用也照样能跑，用过一次就一直带着）、专用技能清单每个只给一行说明、按需加载清单更短。实测 3.8 万降到 1.9 万（占 32K 的 58%）。大窗口的本机模型和所有云端模型不受影响。
- **修：本机模型看不到 5 个工具；没有子 Agent 时却被要求并行派子 Agent**　本机模型一直把 Interactive、FastScan、OcrRead、RepoMap、ToolCheck 改成按需加载，但从没把它们列进按需加载清单，模型根本不知道有这些工具（比如做不了交互会话和 OCR）。现在都列出来了。另外本机模型不开子 Agent，可完整版 CTF 规则一再要求「多题必须并行派子 Agent」——做不到的指令。现在没有子 Agent 时换用一份不含并行调度、但保留全部硬规则（flag 核验与记录、只提交一次、取证不自动提交、原生工具优先、止损、容器用完即删、不先暴力）的规则。
- **修：古典密码 auto 模式连 ROT13 / 凯撒都解不出来**　全功能检修时发现 CryptoSolve 的古典密码自动模式根本不试凯撒 / ROT13 / Atbash / 仿射，候选按加入顺序返回（键盘置换永远排第一），连 Vigenère 也会对短文本「拟合」出 flag{eeeee…} 这种假答案。6 个基础样例原来全部解不出。现在补上这几种密码（也可以直接指定 caesar / rot13 / atbash / affine），所有候选统一按英文字母分布 + 双字母组合 + flag 格式打分排序，并对多参数密钥做奥卡姆惩罚。随机测试：带 flag 格式的密文第一名命中 96–100%、前三名 100%；答案明确时只返回这一个，不再把碰巧像 qctf{…} 的噪声当成候选 flag。
- **修：检修中发现的其他问题**　① 权限确认的回答格式不对时（评测模式、界面崩溃恢复中途等）以前直接报 "Cannot read properties of undefined"，现在一律按「没批准」处理并说清楚，绝不当成放行；② 流量分析 Pcap 的概览对不是抓包的文件、损坏或被截断的包一律显示「空捕获」，现在报 tshark 的原话，截断的包会附警告；③ 交互会话 id 写成「1」或「IS1」也能认出是 is1，不再白耗一轮；④ 工具总数超过 100 个时 MCP 自动改按需加载，避免撞上 OpenAI 兼容接口单次 128 个工具的上限；⑤ 审计查询测试偶发失败（超时设得比线程启动还短）。

## 2.6.21 · 2026-11-30

- **修：内置浏览器（Browser / ChromeBrowser）file:// 敏感路径与越界检查、网页弹窗/重定向隔离及高危地址提醒**　以前 Browser 与 ChromeBrowser 把 file:// 地址标成只读却没向权限系统上报本地文件路径，导致在默认询问模式下也能绕过项目外路径检查与敏感文件保护（如 ~/.ssh、~/.aws、~/.solo/config.json、.git-credentials），且隐藏窗口的 setWindowOpenHandler 直接在主进程调用 loadURL 会被恶意网页通过 window.open("file:///...") 借手读取本地文件。现在 file:// 统一还原为真实磁盘路径接入 Agent.permit 校验（项目内静态 HTML 预览照常免打扰，项目外与敏感凭证必拦截确认），拦截网页向 file:// / 非 HTTP(S) / 云实例元数据（169.254.169.254 等）的弹窗与重定向跳转，并对带 用户名:密码@ 的外带网址强制确认（同时修复 localhost:3000 / host:port 省略协议头时的归一化匹配）。
- **强：攻防模式授权靶标范围护栏（RoE /scope）补齐浏览器与脚本外连覆盖**　以前配置 /scope 后只检查 WebFetch 和 curl/nmap 等部分命令，模型改用 Browser / ChromeBrowser（含不带 http:// 前缀的裸域名）或 python3 / node 单行脚本（requests / urllib / fetch / pwntools remote() / openssl s_client -connect / xh / HTTPie / impacket 等）访问范围外主机时不会触发护栏。现在 securityScopeGuard 全面覆盖浏览器工具与常见脚本/渗透工具外连目标提取，同时不误伤本地计算与 sqlite3 本地库操作。
- **修：MCP 图片 image/jpg 与缺省 MIME 内联识别、旧版 SSE 连接响应头超时，以及 WebFetch 安全重定向兜底**　1) 社区 MCP 常返回 mimeType 为 image/jpg、application/octet-stream 或省略 mimeType 仅在 data 里带 data:image/png;base64,... —— 以前因不匹配严格正则被降级落盘或原样把 image/jpg 发给模型触发接口 HTTP 400；现在自动归一化 image/jpg → image/jpeg 并从 Data-URI / 文件头前 24 字节识别 PNG·JPEG·GIF·WebP 直接内联展示（WebFetch 同步归一 image/jpg）；2) 旧版 SSE MCP 补齐 15 秒初始 HTTP 响应头超时与失败流清理（响应头到达后立即撤除握手计时，不影响长连接事件流）；3) WebFetch 的 GitHub API 403 回退改走 fetchFollowingSafe 逐跳校验重定向，阻断跳往本机/内网地址。

## 2.6.20 · 2026-11-30

- **修：主 / 子 Agent 共享痕迹台账（Trace）与侦查笔记（Notes）的双向处置闭环**　2.6.18 让子 Agent 投放的痕迹能触发主 Agent 收尾提醒，但主 Agent 真正调用 Trace 去标 clean / keep 时只查自己的消息历史，找不到子 Agent 登记的 ID 会直接报错 Nothing changed（反之子 Agent 也看不到主 Agent 登记的条目）；Notes 同样存在子 Agent 已确认的 flag 主会话仍当成未核验再次提醒的问题。现在主会话与子 Agent 通过统一的 traceState / notesState 双向共享：子 Agent 投放的痕迹主 Agent 能直接按 ID（或 host+loc）标已清 / 保留，主 Agent 投放的也可交由子 Agent 清理；子 Agent 在 Notes 确认的 flag 与排除的死路同步进主会话核验与防重蹈提醒。子 Agent 的痕迹与笔记随 subArtifacts 跨重启保留，回滚对话时同步撤回对应轮次的子 Agent 记录。
- **修：上下文压缩保留最近对话（tail）时 Notes / Trace 条目翻倍，补齐压缩摘要与续接台账展示**　compact() 以前把「已压缩部分 + 保留原文的最近对话（tail）」整段算进摘要 meta，重放时又把 tail 再跑一遍，导致每次压缩后 tail 里的 Notes 新增和 Trace 投放全部重复一份（Trace 还会留下清不掉的幽灵待清项）；同时压缩摘要正文与「新会话续接」以前没贴出 Trace 台账，压缩后模型看不到已有痕迹 ID。现在 meta 只存切分点之前的状态（tail 仅重放一次、零重复），压缩摘要与新会话续接均完整附带痕迹台账。
- **修：Trace 收尾提醒在多轮对话中只生效第一轮，以及 config.json 关闭开关未生效**　Agent.send() 新一轮开头补上 traceNudged 重置（第一轮清完后，后续轮次新投放的痕迹仍会正常提醒）；runtime.js 补齐 traceCleanup 配置透传（兼容顶层 traceCleanup: false 与 behavior.traceCleanup: false），DesktopUI 同步接入实时 trace 状态。

## 2.6.19 · 2026-11-30

- **修：RSA「已知 d 高位」恢复对约 1/6 的密钥解不出来**　CryptoSolve 的 RSA partial-d MSB 攻击(给出私钥 d 的高位、恢复整把密钥)对约 17% 的随机 1024 位密钥会失败。原因:当两个素数 p、q 比较接近时,中间一步对 p 的估计会被放大,实测误差能到约 u+17 位,而原来给 Coppersmith 格的搜索上界只有约 u+6 位,覆盖不到就解不出来。Coppersmith(β=0.5)本可恢复到约 n^0.25(1024 位时 256 位),余量很大,所以按已知的未知位数 u 给足约 u+32 位余量、并安全封顶在 n^0.25 之下。实测:140 位未知时 500 把随机密钥 0 失败(原来约 85 把会挂),单次求解仍是毫秒级。这个 bug 也是另一会话那个随机 RSA 测试偶发失败的根因,一并修好。

## 2.6.18 · 2026-11-30

- **修：子 Agent 在靶机上登记的痕迹没并进主台账**　痕迹台账上两版漏了一点：AWD / 渗透里常是子 Agent（worker）在靶机上投放东西、主 Agent 收尾，但子 Agent 用 Trace 登记的痕迹之前没并进主 Agent 的台账——收尾提醒看不到、清理清单会漏项，工具说明里「与子 Agent 共享」那句当时其实没兑现。现在和证据笔记（Notes）一样,子 Agent 登记的痕迹会合并进主台账(标注来自哪个子 Agent),主 Agent 收尾提醒也会把它们算上。实测:只有子 Agent 投放、主 Agent 自己没登记,收尾时照样提醒清理。

## 2.6.17 · 2026-11-30

- **新：收尾前提醒清理靶机上还没处理的痕迹**　接着上一版的痕迹台账（Trace）：以前登记了投放痕迹，收尾时却可能忘了清。现在授权 AWD / 渗透作业收尾时，如果台账里还有没处理（待清）的痕迹，solo 会提醒一次——把它们在靶机上真正删掉并标 clean，或作为立足点有意保留标 keep，或需人工处理标 fail，然后再结束。只在你真用过 Trace 登记的会话里才会提醒（没登记就没提醒），一轮最多提醒一次，设置里 behavior.traceCleanup 可关。和「做完没验证 flag」「改了代码没跑测试」这类收尾提醒是同一套机制。实测：模型登记一处 webshell 后想直接收尾，被提醒后回去清掉、再结束。

## 2.6.16 · 2026-11-30

- **新：授权 AWD / 渗透作业的「痕迹台账」（Trace 工具）**　做授权的 AWD / 渗透 / 红队时，在靶机上投放的东西（上传的脚本、写进去的测试数据、新建的账号 / 配置 / 计划任务）以前只能记在普通笔记里，收尾清理时容易漏。新增 Trace 工具：边做边登记每一处痕迹（在哪台机器、什么位置、什么用途、用完没），收尾时它就是按主机分组的清理清单，逐项标「已清 / 保留（如 webshell 等立足点有意留着）/ 清理失败」。台账随上下文压缩保留，子 Agent 的登记也进同一份。安全上只是台账和人工清单——solo 绝不自动改动远程靶机，真正的删除仍由你 / 模型用 Shell 等工具做。灵感来自公众号「artex 二开 · 痕迹清理」一文（案例四：清理完全依赖登记）；该文的自主 planner-worker / 意图审核等架构与 solo 的交互式形态不同，没有照搬——solo 已有工作域（攻防/取证/应急）、RoE 授权范围硬护栏、计划模式、权限确认卡等对应能力。

## 2.6.15 · 2026-11-30

- **修：MCP 图片/二进制 Data-URI 前缀清洗 · DuckDuckGo 新版结果页兼容解析**　1) 社区 MCP 服务常在图片 `data` 或资源 `blob` 字段里直接带上 `data:image/png;base64,...` 前缀，以前直传模型会触发接口 HTTP 400 Invalid base64、超限落盘时还会把前缀解进字节流导致 PNG 文件头损坏。现在 `mcpImageBlock` 与 `saveMcpBlob` 统一剥离 `data:...;base64,` 头并自动补全缺失的媒体类型；2) `searchDuckDuckGo` 升级为属性顺序无关与多容器兼容解析（兼容 `web-result` 类名变体、`href` 在 `class` 之前及 `div`/`span` 摘要节点），并按查询词相关性优先排序。
- **新：StegoMedia 10.0 —— 原生 JPEG（EXIF TIFF / 内嵌次级缩略图剥离 / EOI）与动态 PNG（APNG fdAT 隐藏帧）取证**　1) 补齐 `StegoMedia(inspect)` 对 `.jpg`/`.jpeg` 的原生解析：自动提取 SOF 几何尺寸、`COM`/`XMP`/Photoshop `8BIM` 注释、大小端 EXIF TIFF（`IFD0`/`ExifIFD` 文本与 UTF-16LE `XPComment`），自动检出并支持通过 `repair_out`/`out_dir` 一键导出藏有裁剪前原图或异图线索的 EXIF 内嵌次级 JPEG 缩略图及 `EOI` 尾随数据；2) `analyzePng` 新增 APNG（`acTL` + `fcTL` + `fdAT`）多帧动画隐写支持：把静态看图器看不到的 `fdAT` 隐藏帧重建为独立合法 PNG（`out_dir`/`repair_out`），并自动扫描隐藏帧像素流、LSB 与 `fcTL` 帧延迟时间比特流，同步接入 `<auto-triage>`。
- **新：Pcap 5.0（action="carve"）—— 免 tshark 原生 UDP TFTP 文件重组与 SMB2 / NTLMSSP 会话审计**　纯 Node 流量取证引擎进一步覆盖内网与杂项高频协议：1) 新增 IPv4/IPv6 UDP 数据报解析与 RFC 1350 + RFC 2348（`blksize` 协商）TFTP 读写传输追踪，自动关联服务端临时端口（TID）并按块号去重重组完整传输文件；2) 新增 SMB2（`\xFESMB`）复合命令链解析（提取 `TREE_CONNECT` UNC 共享路径、`CREATE` 访问文件名，并按 16B `FileId` + 64-bit 偏移重组明文 `READ`/`WRITE` 传输文件）以及 HTTP/SMB `NTLMSSP` 认证身份审计（提取域名、用户名、工作站名、目标域控 `AV_PAIR` 信息与 NTLMv1/v2 安全协商等级）。

## 2.6.14 · 2026-11-30

- **修：已中止轮次不再漏网启动子 Agent，断网冷却按实际耗时计量**　一轮对话刚点了停止、刚好撞上准备派发子 Agent 时，旧代码只监听“之后才发生的停止事件”，如果进去时这一轮已经停了，子 Agent 仍会照常去调模型跑完才报错；同时子 Agent 断网冷却如果在等待途中被停止，以前会把整段没睡完的冷却时长都算进暂停时间。现在进去前和挂监听前都先核对本轮是否已停，冷却等待改用实时暂停计时，停下即止。
- **新：BinaryTriage 14.0 —— 原生解压解析 Windows 10/11 预取文件（.pf）与 Linux ELF 核心转储（ET_CORE）**　1) Windows 8.1/10/11 的预取文件（C:\Windows\Prefetch\*.pf）默认用微软私有的 MAM LZXPRESS Huffman 算法压缩，常见解压工具打不开。现在纯 Node 内置 LZXPRESS Huffman 解压器（与系统 ntdll!RtlCompressBuffer 逐字节对齐校验）与 SCCA（v17/v23/v26/v30）解析器，免外部工具直接提取可执行程序名、Prefetch 哈希、运行次数、最近 8 次 UTC 运行时间、卷序列号、关联加载脚本/DLL 路径与隐藏 Flag；2) ELF 解析新增 ET_CORE（崩溃核心转储）取证：自动从 PT_NOTE 提取崩溃信号（NT_PRSTATUS）、进程名与完整命令行（NT_PRPSINFO）、内存映射文件表（NT_FILE），并扫描内存段还原环境变量（FLAG= / SECRET= / TOKEN=）与明文 Flag；Read(mode="analyze") 证据检查同步识别这两类文件。

## 2.6.13 · 2026-11-30

- **改：子 Agent 的时限只算真正干活的时间**　子 Agent 有时限（默认前台 10 分钟、后台 20 分钟）。以前被限流后的等待重试、断网后的冷却、等你点确认，这些干等的时间都算在时限里 —— 一次派 10 个子 Agent 撞上 GLM 的并发限流时，不少子 Agent 还没干多少活，时限就在等待里耗光了（你最近一场比赛有 7 次子 Agent 到时）。现在这些等待不计入时限，时间到了先扣掉等待再判断；为免无限拖，总时长最多到时限的 3 倍。真干活超时照旧会停。实测：时限 60 秒的子 Agent 被连续限流 3 次、等了 75 秒，最后正常完成。

## 2.6.12 · 2026-11-30

- **修：部分 Anthropic 兼容网关下，工具拿着空参数执行**　Anthropic 格式的官方接口会先发一个空的工具调用、再一点点发参数。可有些兼容网关、协议转换代理（把 OpenAI 格式转成 Anthropic 格式的那类）会把参数一次性放在开头、后面不再补发 —— 以前 solo 只认后面补发的部分，没收到就把参数当成空的，工具拿着空参数去执行（Bash 没有命令、Read 没有路径），模型只能看着报错反复重试。现在开头给的参数会保留（和官方 SDK 一致）；漏发“这个工具调用结束了”标记的网关，参数也会在整条回复结束时补齐。官方接口和你在用的 GLM、DeepSeek 的正常情况行为不变。实测：网关只在开头给参数，Read 照样读到了文件。

## 2.6.11 · 2026-11-30

- **修：关掉或重连本机 MCP 后，真正的服务进程还留在后台**　命令名不带路径的本机 MCP（比如用 npx / uvx / node 启动的）在 Windows 上是经过 cmd.exe 起的。以前关闭、重连或退出时只结束了 cmd.exe，真正的服务进程成了孤儿一直占着内存 —— 只要那个服务不在输入关闭时自己退出，就会越积越多。现在会把整棵进程树一起结束。实测：重连之后服务进程仍然只有 1 个（以前会变成 2 个）。
- **新：地址不以 /sse 结尾的旧式 SSE MCP 也能连上**　MCP 有新旧两种远程连接方式。以前只有地址以 /sse 结尾才按旧式连，其余一律按新式 —— 很多比赛平台、老服务是旧式、地址却是 /mcp 之类，加进来就是“连接失败 · HTTP 405”。现在新式初始化被拒（400/404/405/406/415 或 5xx）时，自动改用旧式再试一次，设置页会注明“已改用旧式 SSE”；配置里明确写了 type: "http" 的不会被改。
- **修：CryptoSolve 恢复 LCG 时偶尔把模数算成真值的 2 倍**　只给 6 个左右输出、模数未知时，求出来的公约数有时带好几个小的伪因子；以前从 2 往上逐个试除、试过的不再回头，偶尔会停在 2 倍真值上，种子和 flag 就都解错了（实测随机 136 位模数 600 次错 8 次）。现在把小因子完整分解，按候选模数从小到大逐个验证，取第一个能复现整段输出的；1000 次 0 错。

## 2.6.10 · 2026-11-30

- **改：提交 flag 时没填或填错“证据调用 ID”，不再白白被拒**　比赛里提交 flag 要指明是哪次工具调用真实产出了它（防止模型编造）。你最近一场比赛的记录里，这条报错出现了 4 次 —— 模型常常记不准、或者干脆没填那个调用 ID。其实 solo 本来就会在本会话和子 Agent 的工具输出里自动找真实产出，填的 ID 只是加速，没填却直接拒绝。现在没填也照样去找：找到真实产出就接受；命令回显、Task 报告、哪儿都没出现过的，照旧拒绝，并说明已经替它搜过了、该怎么做。另外给本机 MCP 的输入管道补了错误处理（Linux / WSL 下命令行版服务器提前退出时不再出未捕获异常）。

## 2.6.9 · 2026-11-30

- **安全：不可信目录里的同名程序（git.exe、node.exe…）不会再被当成真程序执行**　Windows 的 cmd.exe 找程序时，先找当前目录、再找系统路径。solo 有几处是经过 cmd 启动程序的：命令名不带路径的本机 MCP（npx、uvx、node）、Strata 启动脚本、编辑器、hook，还有模型写的脚本里 shell=True 起的子进程。这些东西在 CTF 题目附件、别人的仓库这类不可信目录里跑时，目录里只要放一个冒牌的 git.exe 或 node.exe，就会被直接执行。实测：旧版本里，本机 MCP 的工作目录放一个冒牌 node.exe，启动的就是冒牌程序。现在 solo 启动时打开 Windows 自带的开关（NoDefaultCurrentDirectoryInExePath），cmd 不再先看当前目录，所有子进程都继承；同一场景里连上的是真的 node。

## 2.6.8 · 2026-11-30

- **修：读宽表格 / 长日志时一次塞进几十万 token，中间还被悄悄切掉**　Read 以前只按行数截（最多 2000 行，每行最多 2000 字），宽 CSV、长日志一次就能回 100 多万字（几十万 token，比很多模型的整个上下文还大），然后再被统一的结果上限从中间切掉 —— 模型看到开头和结尾，以为中间也读过了，也不知道下次该从哪一行接着读。现在 Read 按当前模型档位的结果上限整行截断，结尾说清“显示到第几行、用 offset 从哪继续，或者用 Grep 直接找”。普通文件、指定了 limit 的读取不受影响。实测：3000 行的宽 CSV 一次读回第 1–113 行（7.6 万字），连续无断档，提示从第 114 行继续。超长会话压缩保持线性时间复杂度（16MB、4000 条消息约 0.37 秒）。

## 2.6.7 · 2026-11-30

- **修：中转网关吐出“没有名字的工具调用”时，这一轮悄悄空着结束**　有些 OpenAI 兼容的中转网关偶尔把函数名弄丢，只发来参数。以前 solo 直接把这种调用丢掉 —— 模型以为自己调了工具，solo 却当什么都没发生，这一轮常常就空着结束了，模型也不知道错在哪。现在保留成一次“没有名字”的调用：什么都不执行，回给模型一句明确的话（调用没带工具名、什么都没跑、请带上准确的名字重试）和可用工具清单，它当场改正；之后的请求里这条历史会自动改成合规的名字，接口不会因此拒绝。实测：网关发来带写文件命令的无名调用，命令没有执行，模型拿到说明后这一轮正常结束。

## 2.6.6 · 2026-11-29

- **修：会话文件里的时间坏了，侧栏显示“NaN 年 NaN 月”、排序错乱**　会话文件里的更新时间如果缺失、是字符串（比如别的工具或旧版本写成了日期文字）或是乱码，以前侧栏会出现“NaN 年 NaN 月”的分组和“NaNmo”的时间标签，今天的会话还会被排到最底下。现在读会话时统一把时间规整成数字：日期文字照常解析，解析不出来就用文件的修改时间；消息上的坏时间直接去掉；旧版本留下的会话列表缓存也会顺手修正。打开、保存一次后文件本身也就修好了。实测：6 种坏时间的会话都正常显示在“今天”、顺序正确、都能打开。

## 2.6.5 · 2026-11-29

- **修：SSE 方式的 MCP 连接悄悄断了以后，每次调用都要白等到超时**　旧式 SSE 的 MCP 服务，回复全部从一条长连接的事件流推回来。这条流被代理或网络悄悄掐断（连接没关，只是再也没有数据）时，发请求照样成功，回复却永远到不了 —— 以前每次调用都要等满超时（默认 3 分钟）再失败，下一次接着等。现在 SSE 上一有调用超时，solo 就补发一个 ping：ping 也没回音才判定流已经死了、主动断开，下一次调用自动重连；ping 回了（哪怕回“不支持”）说明连接是好的、只是那个工具慢，什么都不动，不会误杀正在跑的长任务。实测：让事件流静默后，第二次调用超时，第三次 0.3 秒就自动重连拿到结果。

## 2.6.4 · 2026-11-29

- **修：读到命名管道或设备文件，会话会一直卡住**　Windows 上的命名管道（\\.\pipe\…）会被系统报成“大小为 0 的普通文件”，Read 去读就永远等不到结果；更糟的是它会占住程序的文件读写线程，读几次之后整个 solo 的文件操作都会卡死（实测连进程都退不出去）。远程 Linux 上的 /dev/urandom 这类设备文件则会被无限读下去，把内存吃光。现在 Read、Edit、Write 和 @ 引用都会先认出这类路径：命名管道按路径认，FIFO、设备、socket 按文件类型认，直接告诉模型这是什么、为什么不读，以及想看一眼时怎么用带超时和字节上限的命令安全地读。普通文件不受影响。实测：在隔离实例里让模型读一个永远不回话的命名管道，1.2 秒就拿到说明并结束这一轮。

## 2.6.3 · 2026-11-29

- **修：点了停止之后，还会冒出属于那一轮的确认卡片**　点停止会清掉当时挂着的权限卡和提问卡，但停止之后才到的询问以前照样弹出来 —— 比如自动模式的 AI 审核正在跑、hook 正在跑、子 Agent 慢了一步。那张卡属于已经停掉的一轮，Agent 还在干等它的答复。现在：这一轮已经停了就不再弹卡；卡开着的时候停了，卡自己关掉，不需要你再点拒绝。提问卡（AskUserQuestion）同样处理，5 分钟自动继续的计时也一并清掉。实测：允许一次照常执行；第二张卡出现时点停止，卡立即消失、命令没有执行、会话回到空闲。

## 2.6.2 · 2026-11-29

- **修：设置文件或配置文件坏了，solo 打不开（进程在、窗口不出来）**　桌面设置 desktop.json 或配置 config.json 只要内容坏了（写到一半被打断、手改漏了逗号），以前 solo 启动就抛错，进程在后台、窗口永远不出来，只能自己找到文件删掉。现在：desktop.json 坏了就另存为 desktop.json.corrupt-时间，尽量保留 Chrome 扩展的配对令牌，用默认设置打开；config.json 坏了窗口照常打开，提示哪一行坏了、同目录有哪些备份，模型和 MCP 这次不加载，原文件一个字节都不动（所有保存入口都会先读原文件，读失败就拒绝写，不会用空配置覆盖你的密钥），也不会把你带去“首次设置”。known_hosts.json 坏了也不再让设置页打不开（真正连接时的指纹校验照旧拒绝）。实测：把启动时会读的 13 个文件逐个改坏，每个都能在 3 秒左右打开窗口。
- **改：solo 的桌面设置和项目信任清单也算敏感文件**　desktop.json 里有新会话的默认权限模式（可改成跳过权限）、终端用的 shell 程序路径、浏览器扩展令牌；trust.json 决定哪些项目的 .mcp.json 会自动启动本地程序。被注入的模型改了它们就能给自己提权，所以和 config.json 一样：任何权限模式下读写都先问你（Shell 命令里提到也算）。其他目录里同名的文件不受影响。

## 2.6.1 · 2026-11-29

- **修：跑单元测试会用你的真实配置连一遍所有 MCP，还会改写 ~/.solo**　有个测试直接创建了会话管理器，又没指定数据目录，于是读了你真实的 ~/.solo/config.json，把里面的 MCP 全连了一遍（包括带密钥的远程搜索、比赛平台服务），还改写了 MCP 工具缓存；另有 6 个测试往真实 ~/.solo 写临时文件。现在只要是测试进程、又没指定 SOLO_HOME，就一律用本进程专属的临时目录，测试结束自动删掉。测试起的子进程（内置 MCP、命令行）用同一个目录。正式运行不受影响。实测：全量 1998 个测试跑完，真实 ~/.solo 一个文件都没变；新增的回归测试换回旧写法时会失败。

## 2.6.0 · 2026-11-28

- **行动复核**　从会话菜单打开时间线，展开记录、核验账本，并交接筛选后的 CSV。

## 2.5.0 · 2026-11-28

- **改：会话重开 readState 续接与 Edit 就近 Hashline 诊断 · Competition 真实限流退避与落盘大页题单恢复**　1) 复盘长程会话工具报错统计消除两类高频浪费轮次：本机会话重开加载时自动从历史消息恢复未外部改动的已读/已写文件 readState（不再重启后误报 File has not been read yet），且 Edit 在已读文件上遇到 old_string 未命中时直接附带就近行号与 Hashline 锚点（start_anchor/end_anchor），省去额外重读轮次；2) Competition 将平台 RATE_LIMIT_EXCEEDED / 429 礼貌等待上限提升至 20s（精确按平台 retry_after_ms + 余量最多退避 3 次），支持 5 条/页极小分页兜底，并在超大 MCP 响应被落盘至临时目录时自动读取完整 JSON 题单。
- **新：Pcap 4.0（action="carve"）—— 免 tshark 纯 Node 跨协议凭据提取、FTP-DATA / SMTP / HTTP 文件重组与 TLS SNI 画像**　无需安装 Wireshark/tshark：原生重组 PCAP / PCAPNG（含 VLAN 与 Linux SLL v1/v2）双向 TCP 流，一站式提取 HTTP Basic/Bearer/表单、FTP USER/PASS、SMTP AUTH PLAIN/LOGIN、POP3/IMAP/Redis 明文凭据，自动关联 FTP 227 PASV / 229 EPSV / PORT 控制流与 FTP-DATA 数据流还原传输文件，解码 SMTP RFC 2047 邮件头与 MIME Base64/QP 附件、HTTP Chunked+Gzip 下载与 Multipart 上传文件（附 SHA-256 落盘），并静态提取 TLS 1.2/1.3 ClientHello SNI 与 ALPN。
- **新：BinaryTriage 13.0（Windows .evtx 事件日志 BinXml 解析）· CryptoSolve 8.0（免 Sage AES-GCM Nonce 复用 GF(2^128) 攻击与标签伪造）**　1) BinaryTriage 原生解析 Windows .evtx（ElfFile/ElfChnk）二进制 BinXml 模板替换数组（0x0c TemplateInstance）与内联 UTF-16LE 字段，自动提炼 4624/4625/4688/4697/7045/1102/4104 高价值应急事件、拼接分片 PowerShell 4104 脚本块与单字符拆分事件流并解码 -enc Base64；2) CryptoSolve 新增 action="gcm"：在 GF(2^128) 上使用 Cantor-Zassenhaus 与特征 2 迹映射（Trace Splitting）毫秒级求解 GHASH 认证子密钥 H 与掩码 E_K(J_0)，支持已知明文异或解密及任意目标密文/明文的 NIST SP 800-38D 合法 16B 标签伪造。

## 2.4.0 · 2026-11-28

- **修：彻底消除删除会话期间「会话正在删除」报错竞态与有界停机 · Browser 附件无弹窗自动落盘 · Competition 已解题幂等保护**　1) 复盘 desktop.log 真机堆栈修复删除运行中会话时侧边栏 hover/切换仍触发 session.peek / session.open 抛错及普通会话等待 whenIdle 无上限卡住的问题：删除发起瞬间即从 liveMeta 与 session.list 隐藏该会话、前端同步递增 openSeq 作废在途打开请求，并对非 FGS/非维护会话套用 2s 优雅停止 + force:true 强制回收上限（完整保留探索图与异步压缩事务保证）；2) Browser 新增 persist:solo-browser 分区级 will-download 无感接管，点击网盘/靶场下载按钮或打开直链附件时自动落盘至会话 downloads 目录并在快照回传路径，彻底杜绝隐藏窗口弹出系统原生「另存为」模态框导致挂起；3) Competition 支持唯一题名与 ground/id 复合键反查，且已解出题目的后续晚到 record 调用保持幂等不回退状态。
- **新：BinaryTriage 12.0 —— 原生 Windows 注册表配置单元（regf）取证与已删除单元恢复 + .lnk 快捷方式静态溯源**　1) 免安装 python-registry / RegRipper：原生解析 SAM / SYSTEM / SOFTWARE / NTUSER.DAT（regf 魔数）头部时间戳、脏序列标志、SAM 本地账户 RID、Run/RunOnce 自启动项、SysKey 类名属性、REG_BINARY 单字节 XOR 与 Base64 载荷，并逐块扫描 hbin 未分配正数长度单元雕琢已删除注册表记录与隐藏 Flag；2) 原生解析 Windows Shell Link（.lnk MS-SHLLINK）MAC 时间戳、卷序列号、本地/网络路径、COMMAND_LINE_ARGUMENTS（含 PowerShell -enc Base64 自动解码）及 TrackerDataBlock（0xA0000003）主机名与网卡 MAC 溯源信息。
- **新：StegoMedia 9.0（RAR4/RAR5 伪加密无损修复 + 7z 审计）· CryptoSolve 7.0（素数幂模 Hensel 求根 + 乘法群离散对数 DLP）**　1) StegoMedia 新增 RAR4 与 RAR5 块头/文件加密记录解析、注释提取及头部/条目伪加密识别，传入 repair_out 自动清除伪加密标志并重算 CRC16/CRC32 生成可直接解压的标准 RAR 副本，同时支持 7-Zip（7z）SignatureHeader/NextHeader CRC、7zAES 加密编码器与尾部附加数据审计；2) CryptoSolve 新增 action="hensel"（<2ms 精确求解 mod 2^64 / 2^128 及任意素数幂 p^k 单变量多项式全部根，含 Cantor-Zassenhaus 与奇异导数分支提升）及 action="dlog"（支持 mod 2^k 逐比特提升、Pohlig-Hellman + Pollard p-1/Brent-rho + BSGS 求解 g^x ≡ h mod p，并支持 Diffie-Hellman 公钥一键还原共享密钥）。

## 2.3.0 · 2026-11-28

- **修：彻底根治「浏览器输入/跳转挂死 200+ 分钟且点停止停不下来」+ Competition 配额自动腾退 + ChromeBrowser 一步直达**　1) 精准定位真机百度网盘提取码页 `正在输入 "cvsm" → [1] ⏎` 挂死 237 分钟且点停止无响应的三重根因：修复 `Browser.waitLoad` 在 SPA 页面 `!isLoading()` 分支提前触发 `const done` 暂时性死区（TDZ `ReferenceError`）导致 Promise 永远无法 settle（连 `abort` 回调也因 `settled=true` 被锁死）的致命缺陷；同时在 `Agent.runOne` 与 `provider.call` 新增 `raceWithAbort` 竞速保底（首次点停止给 1.5s 优雅清理，未响应或二次点停止 0ms 立即强制断流回收会话并停掉关联后台任务），并为 `Browser` 全部脚本/截图/输入套上超时与 `AbortSignal` 双保险（`type` 隐藏窗口 `insertText` 超时或遇受控输入框自动回退原型 setter）；2) `Competition(start_environment)` 自动核销平台已过期实例并自动销毁已解题残留容器腾出配额；3) `ChromeBrowser` 支持携带 `url` 一步直达与 `AbortSignal` 即时中断。
- **新：CryptoSolve 6.0 —— 免 Sage 单变量模多项式小根求解器（Coppersmith）+ ChaCha20 / Salsa20 流密码**　1) 新增 `action="coppersmith"`（并在 `action="rsa"` 传入泄露参数时自动触发）：基于 Howgrave-Graham 移位多项式格 + BigInt LLL + 归一化 Aberth-Ehrlich 与精确 BigInt 牛顿迭代，免安装 SageMath 毫秒级分解高位/低位泄露 RSA 素数（`p_high` / `p_low`）并还原定型前缀/后缀小指数密文（`m_prefix` / `m_suffix`）及通用模多项式小根；2) `action="symmetric"` 新增 `chacha20`（兼容 RFC 8439 96-bit Nonce 与 DJB 64-bit Nonce，自动试探初始计数器 `0`/`1`）与 `salsa20` 流密码，并并入 `cipher="auto"`。
- **新：BinaryTriage 11.0 —— ELF glibc 版本指纹与符号页尾表 + 静态 Linux seccomp BPF 反汇编 + Java .class 字节码分诊**　1) ELF 解析新增 `libc.so.6` `GLIBC` 版本横幅提取、分配器代际特征分类与关键导出符号（`system` / `__free_hook` / `_IO_2_1_stdout_` / `environ` / `/bin/sh`）偏移及 12-bit 页尾表，并内置免 `seccomp-tools` 的经典 `sock_filter` BPF 静态模拟器与指令反汇编，直接输出放行/拦截系统调用清单；2) 修复 `0xCAFEBABE` 与 Mach-O Fat 头部碰撞，新增零 JVM 原生 Java `.class` 常量池、方法签名及 `BIPUSH` 字节数组 XOR Flag 提取器。

## 2.2.0 · 2026-11-28

- **改：Browser 一步直达截图/快照与权限同步 · 审计账本分页筛选 UI + OWASP CSV 公式注入防护 · 会话残留 .tmp 自动清扫**　1) 解决今早会话 `Browser(action="screenshot", url=...)` 报「浏览器还没有打开任何页面」的痛点：`snapshot`/`screenshot`/`eval`/`wait` 传入 `url` 时自动先打开目标页并严格复用相同域名权限校验（外网 URL 仍走授权，本机 localhost 免确认）；2) 完成审计后端闭环：支持按尾部 32KB 分块倒序游标分页（`audit.query`）、Worker 异步防阻塞验链，设置页新增结果筛选、工具搜索与「加载更早记录」，CSV 导出新增 OWASP CWE-1236 公式注入防护（`= + - @` 前置单引号转义且不改动账本哈希）；3) `sweepTmp` 自动清理 `~/.solo/sessions` 下超过 1 小时的异常中断 `*.json.*.tmp` 临时文件。
- **新：BinaryTriage 10.0 —— SQLite3 B-Tree 未分配槽与 Freelist 已删除记录取证雕琢 + NumPy (.npy / .npz) 原生解析**　1) 针对数据库取证与赛题中 `DELETE FROM` 删除关键行（常规 `SELECT` 查不到）的高频场景：纯 Node 解析 SQLite 3 文件头与表结构 DDL，精准掩码隔离活跃记录后自动扫描 B-Tree 页内未分配间隙、Freeblock 链表与 Freelist 空闲页，秒级恢复已删除文本与隐藏 Flag，并接入 `<auto-triage>`；2) 原生解析科学计算与 AI 赛题常见的 NumPy `.npy` (v1~v3) 与 `.npz` 归档，免装 `numpy` 直接提取数组形状/类型并破解小型字节/整型数组的 ASCII 与单字节 XOR Flag。
- **新：CyberDecode 7.0（XXencode / Quoted-Printable / Punycode）· 安装包构建自动归档历史版本**　1) `CyberDecode` 多层解码搜索新增 64 字符 `XXencode`、RFC 2045 `Quoted-Printable`（软换行拼接 + UTF-8 `=XX` 还原）与国际化域名 `Punycode`（`xn--`）；2) `build-installer.ps1` 构建新版本安装包时自动将旧版 `solo-setup-*.exe` 归档至 `archive/installers/`，保持 `dist` 目录清爽且只留最新发行版。

## 2.1.0 · 2026-11-27

- **修：子 Agent 75%/90% 时限预警实时送达 + Task 弹性预算 · Competition 容器异步回收零误报 · WebFetch 断连自愈与 GitHub Raw 回退 · 工具 JSON 容错**　复盘 9,049 步长程会话定位的四项核心运行摩擦：1) 修复 Agent.injectPending() 未在主循环内消费 pendingNotes 导致子 Agent 75% 时间预算提醒漏发的根因，新增 90% 紧急收尾提醒与 Task(timeout_seconds: 60..1800) 弹性时限，大幅降低子 Agent 硬超时率；2) Competition(delete_environment) 统一识别无实例 ID/已销毁状态，慢速 K8s 容器收尾超 30s 时返回非报错异步收尾回执并由下次 start_environment 自动对齐，彻底消除 17 次「平台仍在回收实例」无效报错；3) WebFetch 升级浏览器兼容请求头、ECONNRESET/TLS 瞬断自动重连与 raw.githubusercontent.com 故障自动回退 github.com/blob 内嵌源码提取；4) parseToolArgs 自动修复字符串内裸换行/制表符与结尾多余逗号。
- **新：BinaryTriage 9.0 —— 原生 PyInstaller（MEI + PYZ）解包与 .pyc 头重建 + WebAssembly 深度解析 + SafeTensors / GGUF AI 模型静态分诊**　1) 无需下载 pyinstxtractor 或匹配本地 Python 版本：原生解析 PE/ELF 末尾 PyInstaller 2.0/2.1+ CArchive 与内嵌 PYZ 归档，自动补齐 CPython 2.7~3.14 合法 .pyc 魔数头并在内存直接解码入口脚本常量、0..255 XOR 数组与隐写，传入 extract_dir 可一键导出可直接反编译的 .pyc；2) 新增 WebAssembly (.wasm) 导入/导出符号与 Data 线性内存段字符串及单字节 XOR 提取；3) 新增 SafeTensors (.safetensors) 与 GGUF (v1~v3) 头部元数据、特殊词表 Token 与小型字节/整型张量免加载静态审计。
- **新：StegoMedia 8.0 —— 毫秒级 ZipCrypto 弱口令 / 数字 PIN / YYYYMMDD 日期恢复与免密重打包 + ZIP Extra 字段审计**　针对取证与杂项高频加密压缩包：利用 ZipCrypto 12 字节加密头校验字节预筛 + 全量 CRC32 校验，在毫秒级纯内存恢复常见口令、文件名/注释提示词、1970~2030 全量 YYYYMMDD 日期与 1~5 位数字 PIN（含前导零），传入 repair_out 可直接生成免密标准 ZIP 副本，同时补齐未加密小文件预览与 Central/Local Extra 隐藏字段提取。

## 2.0.0 · 2026-11-27

- **改：子 Agent 10 分钟看门狗结构化成果抢救（不计错误连击）· Edit 内容哈希自愈 · Notes 抗压缩容错 · WebSearch 2.0**　直击长程无人值守会话最新四项摩擦点：1) 子 Agent 触及看门狗上限自动收口时，完整提取并回传其已解出的候选 Flag、结构化侦查笔记与已改动文件清单，且不再把超时/手动停止计入主会话连续报错连击；2) Edit 新增内容 SHA-256 校验——当 py_compile 等工具刷新了文件 mtime 但实际字节未变时自动放行免重读，真正被外部改过内容时仍严格保护；3) Notes 在上下文压缩后记错 4 位前缀 ID 时支持按同 topic 唯一后缀/原文本匹配或无损新增；4) WebSearch 2.0 升级新版 Bing 摘要解析与专有技术词锚点匹配，并在技术/CTF 查询遇人机验证时自动兜底查询 GitHub 仓库搜索接口。
- **新：BinaryTriage 8.0 —— 零执行安全静态 Python Pickle（Protocol 0~5）与 PyTorch .pt/.pth Pickle-VM 反汇编求解器**　针对 2025–2026 CTF Reverse/Misc/AI 高频出现的 `.pkl` 与 PyTorch 模型题（直接 `pickle.loads` 极易触发恶意指令执行）：100% 纯静态解析 Protocol 0~5 指令流与内存解压 `.pt` 内 `data.pkl`，自动提取全部 `GLOBAL`/`STACK_GLOBAL` 导入符号、标记高危 RCE Gadget、汇总 `REDUCE`/`NEWOBJ` 调用链，并内置乱序 `(index, char)` 约束重排与 `0..255` 整数数组 XOR 自动求解器，同时打通 `<auto-triage>` Turn-0 识别。
- **新：Pcap 3.0（action="ws"）—— 免 tshark 原生解包 RFC 6455 客户端掩码 WebSocket + permessage-deflate + Socket.IO / Jupyter / CDP**　针对流量取证与 Web 题中因客户端帧带 4 字节随机 XOR 掩码导致 `strings`/常规搜索完全失效的痛点：纯 Node 重组双向 TCP 流并识别 HTTP 101 升级握手，自动剥离 RFC 6455 4 字节掩码、重组分片帧、解压 RFC 7692 `permessage-deflate` 原始流，并结构化提取 Socket.IO / Engine.IO（`42[...]`）、Jupyter Kernel 代码执行流与 Chrome DevTools Protocol / JSON-RPC 明文及内嵌 Flag。

## 1.9.0 · 2026-11-27

- **修：消除模型 sleep 扫描 30MB 会话文件找 evidence_call_id、后序校验调用核验短路、容器回收过早报错与 GitHub WebFetch 403**　深度复盘最新长程会话定位的四项工程痛点：1) Competition 激活且工具产出候选 Flag 或视觉证据时自动附带 `[evidence_call_id: <id>]`，并修复 verifyFlagEvidence 在模型传入后序校验脚本 ID 时提前短路返回 false 的问题（裸 echo 伪造仍 100% 拒绝），模型不再 sleep 等待存盘后手写脚本扫 `~/.solo/sessions/*.json`；2) Competition 容器回收轮询扩展至 30s（2.5s×12），start_environment 遇到收尾中 deleting 槽位自动礼貌等待并区分「已解题 vs 静态附件题」提示；3) WebFetch 原生解析 GitHub `react-app.embeddedData` 源码与目录树，并在 `api.github.com/.../contents/...` 触发匿名 403 限流时自动回退至 raw/tree 免限流地址；4) GoalCheck 未达成轮次不再标红报错。
- **新：CryptoSolve 5.0（action="ecc"）—— 免 SageMath 零依赖椭圆曲线密码分析引擎**　解决 Windows 本地缺少 SageMath 导致 CTF 椭圆曲线题卡壳的核心短板：纯 Node BigInt 实现 Weierstrass 曲线 E(F_p) 点加、标量乘与点压缩还原，自动破译异常曲线（#E(F_p)=p，Smart p-adic Hensel 提升毫秒级求离散对数）、奇异曲线（Δ=0 尖点 Cusp 加法同构与结点 Split-Node 乘法同构）、光滑阶 Pohlig-Hellman 子群分解（含 Invalid-Curve 部分余数恢复）与 BSGS，并接入 <auto-triage> 自动识别。
- **新：StegoMedia 7.0（重算 CRC 截高 PNG 隐藏扫描行重建）· BinaryTriage 7.0（.pyc stegosaurus 隐写）· CyberDecode 6.0（无密钥/跨层循环 XOR）**　1) StegoMedia 7.0：针对出题人改小 PNG 高度后重算合法 IHDR CRC32 藏匿底部像素行的真题形态（如 577668B = 276×2093 vs 216×2093），自动识别 IDAT 内完整隐藏像素行并在传入 repair_out 时重建带合法新 CRC 的全高度 PNG；2) BinaryTriage 7.0：跨 Python 3.6~3.14 版本免解释器提取 `.pyc` 字节码无参指令冗余参数位隐写（stegosaurus 1~8 bit 模式）；3) CyberDecode 6.0：支持跨嵌套层（Base64→XOR→Base64）应用 `xor_key`，并新增基于归一化汉明距离与列频打分的 2~24 字节无密钥循环异或自动破译。

## 1.8.1 · 2026-11-27

- **修：跳过权限（yolo）模式下彻底消除误判确认弹窗（curl | python3 -c、LFI URL、Chrome UA 与外部污染连锁误拦）**　复盘真实会话日志定位到的弹窗根因：1) 修复 `curl ... | python3 -c "json.load(sys.stdin)"` 与 `python3 -m json.tool` 被误判为「下载并直接执行脚本」的问题（裸 `| sh` / `| bash` / `| python3` 仍严格拦截），并排除 `curl`/`sqlmap`/`rg` 参数里的 SQLi 测试串误触发「删除数据库对象」；2) 修复 `curl -b cookies.txt -A "... Chrome/120 ..."` 与远端 LFI URL（`http://target/?file=../../root/.ssh/id_rsa`）误触发本机敏感文件弹窗的问题，本机真实 `~/.ssh`、`~/.aws`、`~/.solo/config.json` 与浏览器 SQLite 凭据库保护丝毫不减；3) 关掉「危险命令仍要确认」后，读到含提示词特征的网页/题面不再把 `git reset --hard` / `git clean -fd` 等常规操作升级为弹窗（毁机级删除与 OWASP ASI-06 记忆投毒护栏仍严格生效）。
- **改：跳过权限（yolo）模式下 AskUserQuestion 零等待自主决策、口头反问自动续推与多题比赛单题受阻自动轮换**　让开启「跳过权限」的长程无人值守会话真正一跑到底：1) 模型在跳过权限模式下调用 `AskUserQuestion` 时不再弹卡片干等 5 分钟，毫秒级指示模型按最稳妥方案自主决策继续（手动关掉「提问自动继续」时仍保留人工回答）；2) 动态注入跳过权限免打扰守则，并在模型中途停下追问「要不要我继续 / 请确认是否执行」时自动补推执行；3) 多题 `Competition` 刷题中遇到单道坏题调用 `Blocked` 时不再停掉整场会话，自动引导登记该题 `blocked` 并立刻切向下一道未解题。

## 1.8.0 · 2026-11-27

- **修：Competition 平台 429 限流自动退避重试、降频容器回收轮询与实例接入地址自动补全**　复盘 870+ 题动态靶机高频报错（RATE_LIMIT_EXCEEDED retry_after_ms 与平台仍在回收实例）：1) Competition 底层调用遇到带 retry_after_ms 的 429 限流时自动礼貌等待后重试，不再白耗一整轮对话；2) delete_environment 轮询改为 2s×8（总等待延长至 16s 且请求频率减半），消除删容器后立刻起新容器触发的限流踩踏；3) start_environment 遇到 creating 状态自动补拉 access_url，并新增只读 get_environment 动作（支持免 ground_id 直查）。
- **新：BinaryTriage 6.0 —— 免 JVM 内存级 Android APK / DEX / AXML 深度解析 + ELF 函数/GOT/BuildID 静态地址表**　1) 针对 jadx 在大型 APK 上冷启动慢或卡死的痛点，原生在内存解压 APK 内多 DEX（classes*.dex）与二进制 AndroidManifest.xml（AXML 0x00080003），毫秒级提取业务类名、组件名、内嵌 URL、密钥常量及明文/Base64 Flag；2) ELF 静态解析新增 GNU Build-ID、.symtab/.dynsym 用户函数与全局对象虚拟地址（main/vuln/backdoor 等）、.rela.plt GOT 重定位槽位地址（如 puts@got）及 "/bin/sh" 等关键字符串虚拟地址，大幅提速 Pwn 与逆向起手定位。
- **新：StegoMedia 6.0 —— 动态 GIF 多帧 LZW 解码与帧延迟隐写 + Minecraft NBT + .git/index & .DS_Store 解析**　1) 原生实现 GIF87a/GIF89a LZW 逐帧解码器：自动检测并还原帧延迟时间隐写（二进制 7/8-bit ASCII 与摩斯码）及单像素亮度比特流，新增 action="gif_frames" 一键渲染「暗色叠加 | 亮色叠加 | 帧间异或 + 分帧网格」拼图 PNG（同步接入视觉 Flag 证据链）；2) 新增 Gzip/Zlib 压缩 Minecraft/通用二进制 NBT 树全标签字符串提取；3) 新增 Web 取证高频二进制元数据 .git/index（DIRC v2–v4 路径与对象 SHA-1）及 macOS .DS_Store（Bud1 B-Tree 隐藏文件名与注释）解析，并全面打通 <auto-triage> 自动分诊。

## 1.7.0 · 2026-11-27

- **修：Competition 已解题幂等返回、瞬时网络自愈、跨压缩/终审调用 Flag 证据链自动回溯与 URI 模板去噪**　复盘 868 题实战会话（§142–§154 及 23 次证据拒绝 / 15 次已解题抛错）：1) submit 遇到已解题目直接返回 {accepted:true, alreadySolved:true} 而不再抛错累加失败连击；refresh 新增 limit=10 兜底与 ERR_SSL_BAD_RECORD_MAC_ALERT 瞬时重试；2) verifyFlagEvidence 在保持严禁 echo 伪造前提下，当模型传入 WSL 终审命令（如 printf flag | ./bin）或上下文压缩后遗忘的 ID 时，自动回溯会话/子 Agent 前序非回显独立产出证据完成闭环（免翻 24MB 会话 JSON）；3) _recordSubArtifact 剔除 GitHub REST API RFC 6570 URI 模板（{/sha}、{?since}）、转义 JSON 与格式化占位符。
- **新：BinaryTriage 5.0 —— 原生解包 Godot GDPC 游戏包（含 >32MB 内嵌 ELF/PE）+ 小整数哈希表反查 + Go main.* 符号与 LFS/XOR 前置分诊**　1) BinaryTriage 原生识别并解包 Godot 3.x/4.x GDPC（.pck 及追加在 >32MB ELF/PE 末尾的资源包，传 extract_dir 一键落盘），直接提取 .gd/.gdc 明文字符串并毫秒级反查脚本中 SHA-256/MD5 小整数（0..1024）与字符校验表；2) 自动提取 Go 二进制用户包函数（main.*）与原始 .go 源码路径，并识别 PyInstaller 与 Unity 容器；3) <auto-triage> 新增伪装成 .apk/.tar.xz 的 Git LFS 指针识别、占位符生成脚本告警以及整文件单字节 XOR 容器识别。
- **新：StegoMedia 5.0 —— 行列循环移位还原（deshuffle）、抗红笔遮挡与 ±1px 抖动一维条码解码（barcode）、OLE2 .doc 解析与原始像素软盘镜像检测**　1) action="deshuffle"：利用标记色段长众数对齐或相邻列互相关一键还原逐列/逐行随机循环移位的噪点图；2) action="barcode"：内置连续子像素积分 + 相位追踪 + mod-103 校验和的 Code128 / Code39 解码器，无视红笔大面积涂抹遮挡与 ±1~2px 列边界抖动；3) inspect 原生解析 Microsoft OLE2 复合文档（.doc/.xls WordDocument + SummaryInformation 跨流隐藏串）、PNG 原始像素流软盘/磁盘镜像（FAT12/NTFS/ext2）及整文件单字节 XOR 容器（vip.m4a ^ 0xa1 一键脱壳），spectrogram 新增宽带自适应对比度与 zoom_tiles 放大切片，sstv 同步输出 .raw_lines.png。
- **新：CyberDecode 5.0（错位 Base64 自动对齐 + 字频降序密码 + 批量小整数哈希反查）& Pcap(action="covert") 2.0（DNS 多段 TXT + ICMP 截断取证）**　1) CyberDecode 自动修复头部混入 1~3 个噪声字符的错位 Base64、自动破译纯字母长文本字频降序排列密码（actf... → flag{...}），并支持多达 64 条 MD5/SHA1/SHA256 小整数（0..5000）与常见词毫秒级反查；2) Pcap(action="covert") 补齐 DNS 响应多段 TXT RDATA 完整拼接（解决 tshark -e dns.txt 丢后续段的坑）与双向命令配对，新增免 tshark 的 ICMP Echo Request/Reply 载荷重组（Base64/Hex → Gzip/Zlib）及残缺抓包 TRUNCATED_CAPTURE 硬证据诊断。

## 1.6.0 · 2026-11-27

- **修：Competition 动态容器僵尸 deleting / starting 槽位卡死平台配额与实例回收对账自愈**　复盘 856 题实盘日志（PCHAL-2026-0025 等卡点）：1) status 返回的 activeEnvironments 现显式携带 instanceId，同时 delete_environment 支持按 instance_id、8 位前缀或 challenge_id 反查实例，若平台端已完成回收自动对齐为 deleted 而不再抛错阻断；2) start_environment 触发配额检查前自动向平台核对处于 deleting / unknown / 陈旧 starting-* 的残留槽位并释放已销毁容器，遇到 RATE_LIMIT_EXCEEDED（429）失败时立即回滚临时占位槽。
- **新：CryptoSolve 4.0（action="symmetric"）—— 国密 SM4 / TEA·XTEA·XXTEA / RC4 / OpenSSL-3 兼容 DES·AES 逆向解密器**　针对 CTF 逆向与密码高频对称算法新增零依赖原生求解器：1) 纯 JS 精确实现国密 SM4（GM/T 0002-2012 ECB/CBC/CTR）；2) 原生支持 TEA、XTEA 与 XXTEA（支持自定义 delta、轮数 rounds 以及 LE/BE 双端自动寻优）；3) 支持 RC4 及 RC4-dropN；4) 利用 3DES EDE3 等价密钥映射在 OpenSSL 3 / Electron 44 下免 legacy provider 原生支持单 DES，密钥与 IV 支持 hex: / utf8: / utf16le: / b64: 前缀，cipher="auto" 可一键横向并发试解。
- **新：BinaryTriage 4.0 密码常量/自定义码表提取 + CyberDecode 4.0 自定义换表 & Flask/JWT 令牌一键伪造**　打通“静态分诊 → 编码/密码秒解”闭环：1) BinaryTriage 自动扫描 ELF/PE/Mach-O/DEX 常量区中的 AES/SM4/DES/RC4 S-Box、TEA/XXTEA 0x9e3779b9（含编译器反码 -0x61c88647）魔数及 64 字符自定义 Base64 换表，并在 <auto-triage> 中直接生成调用指令；2) CyberDecode 新增 alphabet 参数（64/32/58/16 字符自定义换表）及行内「码表+密文」自动配对解码，并新增 Flask itsdangerous Session Cookie（含 .eJ... zlib 压缩）与 JWT 弱密钥校验、jwt_claims 一键签名伪造以及 PHP serialize() 私有属性解析。
- **新：ctf-kb 沉淀脚本库毫秒级智能联动索引（Read-Only Smart Script Matcher）**　在 <auto-triage> 前置侦察层内置基于目录 mtime 缓存的只读脚本检索器，按题面特征、附件名与二进制密码特征自动从 ctf-kb/tools 沉淀的近 400 个实战脚本中匹配 Top 1~3 同类解法路径推送给子 Agent，避免主/子 Agent 反复手写 ls 翻找或从零重写同类脚本。

## 1.5.0 · 2026-11-27

- **新：下载/解压后实时自动分诊（Post-Extract Auto-Triage）+ TESSDATA_PREFIX 自动配置 + 子 Agent 证据去噪**　复盘昨晚 200+ 道真题日志，打通“平台现拉附件题”的关键一环：子 Agent 在第 2 步用 curl / 7z / unzip 刚把附件解压到工作目录时，Agent 立即对新落盘检材执行零子进程毫秒级分诊并把推荐内置引擎直接附在命令回执末尾，不再因 Turn-0 时附件尚未下载而漏分诊；同时自动为 Tesseract 注入 Windows TESSDATA_PREFIX（解决 Git Bash 下 Failed loading language eng），并剔除 HTML/CSS 样式块与 LaTeX 公式对 subArtifacts.flags 的污染。
- **新：CryptoSolve 3.0 —— 纯 Node 精确有理数 BigInt LLL 格基约化、截断 LCG (HNP) 与 GF(2) LFSR 求解器**　无需安装 SageMath / fpylll / numpy：1) action="lll"：内置精确分数 BigInt Gram-Schmidt LLL 格约化（最高 48×48），直接求解 HNP、背包与小根格问题；2) action="prng" 新增 truncated_lcg（给定高位截断输出 state >> shift 与 m/a/c，自动构造中心化 Kannan 嵌入格秒解完整初始状态）与 lfsr（跨三种移位抽头惯例用 GF(2) 高斯消元精确还原初始寄存器状态，未知掩码自动运行 Berlekamp-Massey）。
- **新：StegoMedia 4.0（DTMF 拨号音 / 纯 Node SSTV 慢扫电视图像解码 / PNG IDAT 双流隐写）& CyberDecode 3.0（KeyFC V2 + Salted__）**　StegoMedia 新增 Goertzel 双音多频 DTMF 自动识别、希尔伯特解析信号 SSTV 图像解码器（action="sstv"，自动识别 VIS 码与同步脉冲间距，原生渲染 Robot36/72、Martin1/2、Scottie1/2 与 PD120 为 PNG）以及 PNG IDAT 尾随解压字节/第二条拼接 zlib 流检测与剥离。CyberDecode 补齐完整 KeyFC V2（如是我闻 256 字表）及 CryptoJS / OpenSSL Salted__（U2FsdGVkX1... EVP_BytesToKey MD5/SHA256 & PBKDF2）离线解密。
- **新：BinaryTriage 3.0（.NET CLR BSJB #US 字符串池提取）& Pcap(action="covert") 协议头隐蔽信道与 DNS 隧道扫描**　BinaryTriage 新增免 dnSpy/dnfile 原生解析 C# / Unity Mono Assembly-CSharp.dll 的 ECMA-335 BSJB 元数据，直接导出 #US UTF-16LE 用户字符串常量（含内嵌 Base64 Flag 自动解码）与类/方法符号名；Pcap 新增免 tshark 的 covert 动作，一次扫遍 IPv4 Evil-Bit(RFC3514) / DF / IP-ID / TTL 偏移 ASCII、TCP SEQ/WIN LSB、ICMP 首尾字节与长度信道及 DNS 子域 Hex/Base32/Base64 隧道渗出。

## 1.4.0 · 2026-11-26

- **修：视觉图像题（G-code 3D 线框 / 频谱图 / 盲水印 / USB 鼠标笔迹）多模态看图解出 Flag 后被证据核验卡死**　修复真实靶场复盘痛点：当 Flag 以三维线框、频谱像素、盲水印或手写轨迹呈现时，多模态模型通过 Read(<image>) 已准确读出答案，但旧版 verifyFlagEvidence 只在工具返回的 JSON 文本里查找明文串（只含 base64 图片字节），且 OcrRead 对线框/频谱常把 1↔l、9↔g、0↔o 误识，导致真解被拒、白费十几步写脚本凑 OCR。现已支持非报错 Read 图片、StegoMedia 出图动作与 Pcap(usb_hid) 作为非占位符视觉 Flag 的合法实证（跨子 Agent 回收与重启同样保留），并内置 OCR 形近字归一化核验。
- **新：Pcap(action="webshell") —— 纯 Node 零 tshark 依赖 Webshell 混淆流量自动识别与解密引擎**　直接原生重组 .pcap / .pcapng 双向 TCP 流与分块/Gzip HTTP 报文（无需安装 Wireshark/tshark），自动识别并解密四大高频 Webshell 流量：蚁剑（AntSword：@ini_set 识别、自动剥离 substr 随机前缀字节与响应随机分界符）、冰蝎（Behinder v2/v3/v4：默认密钥 e45e329feb5d925b + 自动从上传 .php/.jsp 样本提取自定义密钥，支持 AES-128-CBC/ECB 与 PHP XOR 及内层 Base64/JSON 展开）、哥斯拉（Godzilla：MD5 包裹剥离 + XOR/AES + Gzip 解包）与中国菜刀，按时间序输出明文命令、回显与提取到的 Flag。
- **新：StegoMedia 3.0 —— 2D-FFT 单/双图盲水印恢复、WAV 波形方波比特流解码与 PDF 隐写深度审计**　新增三项零 Python 依赖多媒体取证能力：1) blind_watermark：单图渲染 fftshift 二维傅里叶对数幅度谱 PNG 秒显频域盲水印，双图（path + path2）一步合成空间像素差分/XOR、频谱差分与 CPython MT19937（默认 seed=20160930）逆置乱盲水印；2) waveform：渲染高清 WAV 时域波形图 PNG，并自动按双极性方波、包络 OOK 与曼彻斯特编码提取 7/8-bit ASCII 隐藏比特流；3) pdf_stego（及默认 inspect）：自动解压全部 /FlateDecode 流，提取 3 Tr 隐形文字、白底白字（1 1 1 rg / 1 g）、<=1.5pt 微缩文字与行尾空格/Tab 隐写。
- **新：CryptoSolve 2.0（LCG / MT19937 伪随机数 + 曲路/键盘密码）& BinaryTriage 2.0（Python .pyc 字节码提取）**　CryptoSolve 新增 prng 动作（从连续输出自动求行列式 GCD 恢复未知 LCG 模数 m、乘数 a、增量 c 并双向反推初始种子 Flag；支持 32-bit MT19937 逆回火与 624 状态完整克隆预测，免装 randcrack）以及曲路密码（顺/逆时针螺旋、蛇形、转置）与键盘密码（QWERTY 替换/坐标、九宫格 T9）。BinaryTriage 新增 Python 2.7~3.14 .pyc 原生 marshal 解析，免 uncompyle6 直接提取符号表、字符串常量与 0..255 整数数组并自动枚举单字节异或/移位还原 Flag。

## 1.3.0 · 2026-11-26

- **新：Turn-0 附件零开销自动前置侦察（让子 Agent 第 1 步就精准调用内置引擎）**　针对实战日志里“内置引擎强但子 Agent 习惯先盲写十几次 Python 脚本试探”的核心痛点，新增 ctf-autotriage 前置侦察层：派发 CTF / 攻防 / 取证子 Agent 时，在内存对附件做毫秒级特征预检（零子进程开销），自动识别伪加密 ZIP、<=7B CRC32 小文件、PNG IHDR 篡改宽高、LSB 载荷、WAV 电报摩斯、JPEG EOI / 8BIM 隐藏归档、USB HID 键鼠流量、RSA 公钥/参数、佛曰/兽音/Brainfuck 编码、G-code 坐标流及 UPX 壳/二进制保护，直接将精确的内置工具调用建议注入子 Agent 第 0 轮消息；Read 误读二进制文件与 Competition(status) 待做题单也同步附带精准武器推荐。
- **修：120 款 SoloTools 工具目录与 Windows strings 兼容层自动并入 Shell PATH（覆盖后台与交互式会话）**　修复此前仅注入 $SOLO_TOOL_* 变量而未把工具目录并入 PATH，导致模型直接运行 ffmpeg、fq、qrtool、hexyl、age、rizin、upx、floss、diec、7z、tshark、exiftool 等裸命令报 command not found 的问题，并补齐后台任务（startBackground）与交互会话（openInteractive）的环境直通；同时在 Windows Git Bash / PowerShell 自动提供兼容 -n / -t x / -e l（UTF-16LE）与管道输入的 strings 命令层。
- **改：全角色子 Agent 系统提示词、8 大内置 CTF 技能库与缺包报错实时纠偏全面打通**　1) 为全部本地子 Agent（misc / crypto / reverse / pwn / forensics / solver / recon / verifier 等）注入内置零依赖武器清单与本机已就绪 CLI 列表，比赛激活时首轮自动开启领域工具集；2) 全面升级 ctf、ctf-misc、ctf-crypto、ctf-reverse、ctf-pwn、ctf-forensics、encoding-toolbox、file-triage 八大内置技能，将旧式 Linux 命令替换为 CryptoSolve / StegoMedia 2.0 / CyberDecode 2.0 / BinaryTriage / FastScan / Pcap(usb_hid) / qrtool / fq 原生优先矩阵；3) 当命令偶发报缺 gmpy2、pyzbar/zxingcpp、scipy/sox、zsteg/binwalk 或 checksec 时，errorHint 立即在同一步精准导航至对应内置零依赖工具。

## 1.2.0 · 2026-11-26

- **新：内置密码学数学求解器 CryptoSolve + Rust solo-accel 3.1 代数回退 CRC32 原像引擎**　新增零依赖内置工具 CryptoSolve，纯 Node BigInt 原生覆盖高频 RSA 攻击链（PEM/DER 公钥解析、共模攻击、批量公因子 GCD、Hastad 广播 CRT、已知因子 / 非互素 Rabin 四根 Tonelli-Shanks + CRT、dp/dq 泄露恢复、小指数开根、Wiener 连分数、Fermat 近素数分解、Pollard p-1 与 Brent ρ）以及古典密码无密钥破译（维吉尼亚 IoC + 卡方自动定长破译、Playfair、2×2/3×3 Hill 矩阵求逆、Autokey 与棋盘密码）。同步将 Rust 侧车升级至 solo-accel 3.1.0，FastScan(action="crc32") 利用 IEEE 802.3 四字节代数状态回退在 24 核上毫秒级求解 1~7 字节 CRC32 原像及 ZIP 小文件批量拼接题。
- **新：StegoMedia 2.0 —— 纯 Node 音频时频谱图渲染、JPEG EOI/8BIM 套娃剥离与轨迹绘图**　StegoMedia 新增三大免外部依赖动作：1) spectrogram：内置 Radix-2 FFT + Hann 窗 STFT 将 WAV 音频渲染为高清 Magma 时频谱图 PNG 并报告峰值频段，秒解频谱藏字题；2) polyglot：自动定位并剥离 JPEG EOI / PNG IEND 尾随隐藏档案（ZIP/PNG/RAR/7z/PDF）及 Photoshop 8BIM 资源块；3) stroke_render：将 XY 坐标流、G-code（G0/G1）与 SVG 路径直接绘制为 PNG 图像。同时细化 ZIP 加密方案与 ZipCrypto 校验字节（modTime>>8 vs crc32>>24）诊断。
- **修：损坏/套娃图片触发 HTTP 400 卡死会话、子 Agent 淘汰后证据/续跑丢失及运行期清理报错**　集中解决长程做题四大痛点：1) Read 读取图片前校验 PNG IHDR/IDAT CRC32、Deflate 像素流与 JPEG SOF/SOS/EOI 完整性，篡改/伪装坏图自动转为结构化二进制诊断，19MB+ JPEG+ZIP 套娃图自动截取干净视觉切片并提示尾载荷偏移，历史混入坏图报 HTTP 400 时自动摘除坏图块自愈重试；2) 子 Agent 的非回显真实工具证据与轻量简报持久化至 subArtifacts，跨 pruneSubagents 内存回收与软件重启后仍可直接通过 Competition 提交核验并支持 Task(resume) 无缝恢复；3) 会话运行中点击「清理工具输出」改为预约在当前步结束后自动执行，不再报错拦截。
- **扩：五大支柱便携 CLI 工具箱扩容至 120 款（新增 fq / qrtool / hexyl / age / dasel 等 10 款）**　一键免管理员工具箱从 110 款扩充至 120 款：fq（面向 100+ 二进制容器的 jq 解码查询器，原生拆解 8BIM/btsnoop/PCAP/Protobuf/ASN.1）、qrtool（Rust 离线二维码/Micro-QR 高速解码器）、hexyl（语义化彩色十六进制审查器）、age（现代 X25519/SSH 密钥文件加解密）、xh、sd、Sysinternals AccessChk、gron、dasel 与 pastel。

## 1.1.3 · 2026-11-26

- **新：子 Agent 遇到网络抖动会等一会儿从断点接着做**　子 Agent 自己的重连（约 30 秒）用完后，以前直接判失败 —— 代理或网络抖一两分钟，同时跑的一批子 Agent 就全挂了，只能手动续跑。现在这类失败（断流、连接被切、TLS 传输错误、服务过载）会先冷却约 30 秒（第二次约 60 秒，每个子 Agent 随机错开，免得一起冲上去），然后带着已有进展接着做，最多两次；额度用完、请求本身有问题这类等多久都一样的错误照旧立刻报。实测：子 Agent 的连接被连续切断 20 秒，它在 46 秒时自己接着做完，主会话照常拿到结果。还是失败的话，通知里会说明已经自动续跑过几次。
- **修：文件头前面有别的数据的 PDF 认不出来**　PDF 规范允许 %PDF- 文件头前面有最多 1024 字节的其他内容，CTF 题经常故意这样做。以前网页下载、MCP 发来的这种 PDF 存成 .bin，Read 打不开。开头就是 PNG / ZIP 等签名的多格式拼接文件仍按开头的格式认。

## 1.1.2 · 2026-11-26

- **修：一个子 Agent 的网络重试会掐断别的子 Agent 正在接收的回复**　0.99.54 为 ERR_SSL_BAD_RECORD_MAC_ALERT 加的“换隔离连接重试”，每次重试都会把分到的那个连接池整个关掉。在 solo 里用 HTTP/2 实测：一个子 Agent 正在接收回复时，另外 4 个子 Agent 一起重试，它的回复在 1.6 秒时被 net::ERR_ABORTED 掐断；改后 5 个都完整收完。这正是同时派 10 个子 Agent 时成批失败、有的刚说一句话就断的原因之一。现在重试不再关别人的连接，代理设置也只在变化时重设。
- **修：联网搜索在智谱搜索不可用时基本失灵**　用编程套餐的 Key 调智谱的联网搜索接口会报 1113（套餐不含这个接口），接着的 Bing 和 DuckDuckGo 在你的网络下也拿不到结果：Bing 的 RSS 现在返回空列表或不相关的页面，DuckDuckGo 直接弹人机验证。现在 Bing 改用普通结果页（cn.bing.com / www.bing.com 按中英文选顺序，一个连不上换另一个），和查询词对不上的结果直接扔掉（实测 Bing 有时给程序回一页某大学官网、google.com 首页这类无关结果），宁可说“没有结果”也不把垃圾当搜索结果；DuckDuckGo 被拦时明说；智谱搜索报余额 / 权限错误后 30 分钟内直接跳过，并提示改用 MCP 搜索工具（比如 zhipu-search）。断网时照旧只试一次就停。

## 1.1.1 · 2026-11-26

- **修：Competition.refresh 大题单双块 JSON 解析失败与 inventoryComplete 被误置为 false 锁死提交**　修复两个连锁问题：1) FastMCP 服务端（如 ctf2-solo）在返回大页题单（limit=100，30KB+）时同时携带紧凑 JSON 文本块与键序不同的 structuredContent，旧逻辑重复追加第二份 JSON 并拼接解析导致报“平台返回的数据无法解析”，且 refresh 开头先把 complete 落盘改为 false 导致后续所有 submit 被锁死。现已在 MCP 客户端做规范化键序等价去重（同时省下一半 MCP 上下文体积），Competition 解析器优先逐块解析 JSON 并支持分页自适应降级，refresh 改为全内存事务拉取成功后再提交落盘，绝不破坏已有完好题单；2) Competition 的 submit / record / start_environment 支持省略 ground_id 时自动从当前比赛范围反查唯一匹配的题目 UUID、8 位以上前缀或 friendly_id（如 PCHAL-2026-0015），不再误报“题目不在当前已核对的比赛范围内”。

## 1.1.0 · 2026-11-26

- **新：内置隐写与多媒体结构取证工具 StegoMedia（PNG 宽高爆破修复 / LSB / 音频摩斯 / ZIP 伪加密）**　新增零依赖内置工具 StegoMedia（Windows 原生免 Ruby zsteg / 免 Audacity）：1) PNG 全块解析、zTXt 解压、IEND 尾随数据检测，以及 IHDR CRC32 篡改宽高毫秒级自动爆破恢复（可导出修复副本供 Read/OcrRead 直接识别下半截隐藏 Flag）；2) 纯 Node 还原五种 PNG 扫描线滤波器及 24/32-bit BMP 正逆序行，提取 RGB/BGR/RGBA/单通道 LSB 隐写；3) WAV 采样点 LSB 提取与 CW 电报音频包络摩斯电码自动解码；4) 精准识别单头（CenFlag）与双头（LocFlag+CenFlag 同时置位）ZIP 伪加密并支持一键生成无损去伪加密副本。
- **新：CyberDecode 2.0 —— 原生离线破解与佛论禅 / 佛又曰 / 核心价值观 / 兽音 / 零宽隐写 / Brainfuck**　结合整夜实战题单痛点升级 CyberDecode 2.0：无需联网查表即可毫秒级离线解密「与佛论禅」（佛曰：TudouCode AES-256-CBC）、「新佛论禅」（佛又曰：OpenSSL Salted AES）、社会主义核心价值观编码、兽音译者（~呜嗷啊）、Unicode 零宽字符隐写（\u200b/\u200c/\u200d/\ufeff）、Brainfuck / Ook! 沙箱虚拟机、Affine 仿射密码（312 密钥自动评分）、Base91 与 UUencode。
- **新：Pcap(action="usb_hid") 纯 Node 免 tshark 键盘与鼠标 USB HID 流量还原 + 自动绘制轨迹 PNG**　Pcap 工具新增 usb_hid 动作，内置原生 .pcap / .pcapng 与 Linux URB / Windows USBPcap 解析器（即使未装 Wireshark 也可直接运行）：自动还原 USB 键盘按键流（完整状态机跟踪左右 Shift、CapsLock 切换与 Backspace 退格），并将 USB 鼠标相对位移（区分左键红线、右键蓝线与悬停移动）直接渲染为高清 PNG 轨迹图片，配合 Read / OcrRead 秒解鼠标手写题。
- **改：长程数千步会话归档保 Flag 无损瘦身 + 便携 CLI 扩容至 110 款（新增 ShellCheck / Naabu / SrumECmd / ProcDump / zoxide）**　采用分层归档治理，对已转入 archived 的超长历史工具输出做保首尾 + 100% 保全全部 Flag 实证 token 的瘦身（200KB 完整原文仍保留在磁盘 compacted-transcript），消除数千步长会话膨胀到 30MB+ 导致的每次存盘卡顿。五大模块便携 CLI 同步扩容至 110 款并支持一键免管理员安装。

## 1.0.0 · 2026-11-25

- **里程碑：Solo Desktop 1.0.0 正式版（GA）发布 —— 长程全天候不间断做题与目标自愈引擎**　彻底移除比赛模式“连续 3 轮无新证据即自动暂停（exhausted）”的硬中断限制：长程不限轮数（maxRounds=0）刷题或总结技能时永不擅自停机；连续未推进时自动向下一轮注入「卡点题降权归档 + 新题优先轮换 + 换角度破局」引导，题单队列自动将未尝试题（todo）排在已受阻题（blocked）之前；单轮跑满 250 步或单题触发重复调用保护时自动存档无缝进入下一轮，并在每轮续做时重置单轮重试/循环保护配额；目标栏新增一键「继续推进」快捷按钮，小体积工具图片缓存静默回收不再刷屏。
- **新：内置离线多层自动解码与古典密码破解器 CyberDecode + Rust solo-accel 3.0 异或爆破**　新增零依赖内置工具 CyberDecode（离线版 CyberChef Magic），通过 Beam Search 在 25ms 内自动解开 1~6 层嵌套 Base64/32/58/85、Hex、二进制、十/八进制 ASCII、URL/HTML/转义、Gzip/Zlib 压缩、ROT13/ROT47/Caesar/Atbash/摩斯/培根/栅栏、单字节与多字节循环 XOR，并支持 JWT（含 alg:none 风险审计）、哈希指纹与取证时间戳识别，解码结果可直接作为比赛提交实证。同步将 Rust 原生侧车升级至 solo-accel 3.0.0，新增 FastScan(action="xor") 多核 O(N) 扫描全部 255 个单字节与 2~4 字节循环 XOR 密钥，秒级定位二进制与流量中的异或隐藏 Flag 与混淆文件头（PNG/ZIP/ELF/PDF/7z）。
- **新：Write(append: true) 免预读无冲突原子追加 + 失败子 Agent 一键批量断点续跑**　Write 与 LocalWrite 新增 append: true 原子追加模式，向持续增长的 SKILL.md、解题工具索引或日志追加内容时无需先整篇 Read，彻底消除长文件并发写入冲突且完整支持检查点一键撤销还原。右侧工作台「子 Agent」面板新增单条与「⚡ 一键续跑 N 个」按钮，自动识别 agent_id 优先断点续接已有进展。
- **扩：五大模块便携 CLI 工具箱扩容至 105 款（新增 watchexec / tlsx / RBCmd / Handle / fzf）**　五大专业模块同步扩容至 105 款：Watchexec（Rust 文件变更热监听自动测试）、ProjectDiscovery tlsx（TLS/SAN 证书链与密码套件侦察）、EZTools RBCmd（Windows $Recycle.Bin 回收站删除痕迹还原）、Sysinternals Handle（进程文件句柄与恶意软件互斥体排查）、fzf（极速管道模糊检索引擎），全部支持免管理员一键安装。

## 0.99.54 · 2026-11-25

- **修：同时跑十几个后台子 Agent 时成批报 ERR_SSL_BAD_RECORD_MAC_ALERT 断流**　多路子 Agent 与远程 MCP 同时高并发请求时，Chromium 的共享连接池或本地系统代理偶发出现 TLS 记录帧校验失败（net::ERR_SSL_BAD_RECORD_MAC_ALERT / ERR_HTTP2_PROTOCOL_ERROR），以前同一连接上的子 Agent 与主会话会跟着集体报错停止，还被误提示成“系统时间不对或证书拦截”。现在桌面端传输层遇到这类瞬态帧异常会自动切到隔离网络分区重开新连接，代理链路仍抖动时自动兜底尝试 Node 原生 OpenSSL 直连；远程 HTTP MCP 同步补上瞬态网络自动重试；批量后台子 Agent 增加毫秒级错峰启动与退避抖动，彻底消除并发踩踏。
- **修：后台子 Agent 中途报错或超时时，真实错误原因被第一步的说话盖住**　以前后台子 Agent 只要第一步说过一句话（比如“我先加载 ctf-misc 技能”），后面网络断了或报错，通知里只剩前面那句话，看不到真正的 Error，也丢掉了最后一步刚跑出来的工具结果。现在失败和超时都会完整带上错误原因、已有进展、最新工具输出尾巴以及一键 resume 续接的 agent_id。
- **改：比赛做题（Competition）核验支持跨压缩归档、子 Agent 真实工具证据与同核包壳**　长程刷题压缩上下文后，早先跑出 flag 的工具调用移入归档也不再报“找不到证据 ID”；子 Agent 内部用真实命令/工具（非回显）跑出的 flag 可直接核验提交，无需主会话再重复跑一遍脚本；二进制/流量里提取出 BJD{...} 等内嵌串按赛台要求包成同核 flag{...}（内核 ≥8 字符）也能直接通过实证校验。同时做题与攻防取证会话写临时解题脚本不再误触发“派代码审查员看一遍”的工程提醒。
- **修：超宽 / 超高图片（边长 > 8000 像素）卡住会话每轮都报 HTTP 400**　隐写题长条图或 MCP 返回的大尺寸图片（文件不大但宽或高超过 8000 像素）以前绕过字节上限塞进历史，导致每轮请求都被模型接口 400 拒收。现在发送前自动按文件头检查像素宽高，超限图片替换为本地路径说明提示用 Python PIL 裁切分析，已有超宽图的老会话也能直接恢复发送。

## 0.99.53 · 2026-11-25

- **修：网站 / MCP 发来的 PDF、图片、Office 文档存成了打不开的文件**　对方以 application/octet-stream（通用二进制）发来时，以前只认得出 PDF，图片和 Word / Excel / PowerPoint 存成 .bin，地址叫 download.php 的 PDF 存成 .php —— Read 是按扩展名决定怎么打开的，于是读不了。现在按文件头认出格式、补上对的扩展名，下载头里给了文件名（Content-Disposition）就用它。MCP 发来的二进制资源以前整个丢掉、只剩一行地址，现在图片照图片给模型看，其他的存成文件告诉模型路径。
- **修：很深的引用块让消息显示不出来**　一条消息里有几千层“>”引用（日志、合并冲突标记等）时，界面渲染会把调用栈撑爆，这条消息显示不出来。现在超过 40 层的部分按普通文字显示。顺带把链接解析限在一行、500 字以内（对普通链接没有影响）。
- **改：定时任务文件写坏时不再刷日志**　手改定时任务文件改出了格式错误时，solo 不会覆盖它（读不出就不写，不会丢任务），但以前每 30 秒往日志里记一次同样的错误。现在只记一次，修好后自动恢复。

## 0.99.52 · 2026-11-25

- **改：刚打开 solo 时发第一条消息不再等远程 MCP**　以前打开会话要等所有 MCP 握手完（最多 3.5 秒），远程的（网址形式）只要有一个慢 —— 比如走代理的海外服务器 —— 刚打开 solo 时发的第一条消息就要多等几秒。现在远程 MCP 也用上次记下的工具清单马上登记，同时在后台连接（连不上会在设置页标出来）。实测一个握手要 3 秒的远程 MCP：打开 solo 后新会话第一条回复从 2.5 秒变成 0.3 秒。
- **修：MCP 重连 / 启动期间工具会短暂消失**　重新连接或待命启动时，以前先清空工具清单、握手完才填回来，这段时间里打开的会话拿不到这个 MCP 的工具。现在握手完才一次换上新清单，期间一直用旧的。

## 0.99.51 · 2026-11-25

- **新：本机 MCP 用到时才启动（省内存）**　以前一打开 solo，所有本机 MCP（内置的库文档查询、镜像取证、SQLite，以及用 npx 等命令起的）都马上启动，每个常驻约 60MB 内存，npx 起的还要联网解析一次包。现在连上过一次就记下它的工具清单；之后启动时先“待命”，工具照样马上能用，模型第一次调用时才真正启动（实测本机时间服务首次调用含启动 69 毫秒）。工具清单变了会自动换上新的。设置 → MCP 插件里显示“待命 · N 个工具”。远程（网址形式）的 MCP 照旧直接连。不想要的话在配置里写 "mcpLazy": false。

## 0.99.50 · 2026-11-25

- **修：大目录里 Glob 慢、结果还不全**　在用户目录这类几十万个文件的地方找文件（比如 *.json），以前要三分多钟，而且只找到一小部分、标着“清单不完整”。原因有三个：按修改时间排序交给 ripgrep，它会关掉并行、逐个读取所有文件的时间；有几个子目录“拒绝访问”时 ripgrep 退出码是 2，solo 当成整个失败、改用很慢的 JS 遍历（20 万个封顶）；全部文件列出来超过 30MB 被截断。现在让 ripgrep 先按模式筛、只给匹配的文件排时间，读不了的目录照常跳过并说明。实测同一时刻用户目录找 *.json：以前 210 秒、2126 个（不完整），现在 17 秒、24641 个（完整）。
- **修：Grep 遇到读不了的子目录**　没有匹配时，以前把 ripgrep 的“拒绝访问”当成错误报给模型；搜中文时补搜 GBK 文件的那一遍也因为退出码 2 整遍丢掉（GBK 文件里的中文静默漏掉）。现在照常给出结果，并说明有几处读不了被跳过。

## 0.99.49 · 2026-11-25

- **修：本机模型把工具调用写进了思考里，只得到一句“你什么都没回”**　Qwen 等模型在 LM Studio 上常把工具调用写在思考里（LM Studio 0.4.7 起不再解析思考里的调用），正文是空的。以前 solo 只提醒“你这次什么都没回”，模型不知道错在哪，常常再犯。现在明确告诉它：调用写在了思考里、没有执行，写完思考再把调用写进回复里。Anthropic 格式的思考块里出现调用也一样处理。
- **修：没执行成的调用被当成“空回复”**　回复里只有一个没执行成的调用（工具名写错、调用写到一半）、没有正文时，以前先被当成空回复——要么原样重发一遍，要么只给一句笼统的提醒，Strata 给出的“最接近的真实工具名”这类具体说明送不到模型。现在先给具体说明。
- **修：LM Studio 工具多时报“生成语法失败”**　工具多或参数结构复杂时，LM Studio / llama.cpp 会报 failed to parse grammar 或 Unable to generate parser for this template，以前这一轮直接报错。现在自动改用文本方式调用工具（不再要它按工具定义生成语法），这个会话之后都这样用。

## 0.99.48 · 2026-11-25

- **修：GLM 回复中途出问题时只说“回复未完成”**　智谱的接口在流式输出中途出问题时不给错误码，只在结束原因里写：sensitive（内容安全拦截）、network_error（推理出错）、model_context_window_exceeded（上下文写满）。以前 solo 一律当成“回复未完成（服务端限制）”停掉这一轮。现在：内容安全拦截照实说；推理出错自动重试这一步；上下文写满了先压缩再自动接着写（Claude 的同名停止原因也一样处理，以前当成正常结束，这一轮悄悄停了）。Anthropic 格式和 OpenAI 格式两条路都认。
- **修：DeepSeek 开始生成前超时，真正的原因丢了**　DeepSeek 官方文档写明：开始生成前超时会发一个没有事件名的错误帧然后断开。以前这一帧被忽略，只剩一句“回复没收完整”。现在按错误处理：还没输出内容就自动重试，否则把服务端给的原因显示出来。
- **改：GLM 报“余额不足”（1113）时说清编程套餐的常见原因**　按智谱官方 FAQ，买了编程套餐还报 1113，多半不是真没钱，而是接口地址或模型不对：编程套餐要用专用地址（Anthropic 格式 …/api/anthropic，OpenAI 格式 …/api/coding/paas/v4；通用的 …/api/paas/v4 扣的是账户余额），模型只能用套餐里的。以前只说“充值后恢复”。

## 0.99.47 · 2026-11-25

- **新：@文件#10-12 只附这几行**　在输入框里写 @app.js#10-12、@app.js#L10-L12 或 @app.js#42，只把这几行（带行号）发给模型。以前会去找一个叫 “app.js#10-12” 的文件，找不到就悄悄跳过。名字里本来就带 # 的文件照旧整个附上。
- **修：带 BOM 的 Jupyter 笔记本读不了**　PowerShell 的 Out-File -Encoding utf8 和一些编辑器保存的 .ipynb 开头带 BOM，以前 Read 和 @ 都报“不是合法 JSON”。输出里有 null、或者错误输出没有 traceback 的笔记本，以前也整个读不了。
- **修：Grep 关键词里有换行时结果不对**　关键词里有换行（比如 “alpha\nbeta”）却没开 multiline 时：本机没有 ripgrep 时永远说“没找到”，远程服务器上的 grep 把每一行当成一个关键词、结果变成“任意一行匹配都算”，有 ripgrep 时报错叫模型加一个 Grep 没有的参数。现在自动按跨行搜（. 还是不跨行），结果里说一声；远程没有 ripgrep 时明确报错，不再给错的结果。
- **修：某些 MCP 服务器的回复让调用一直挂到超时**　id 回成字符串（"5" 而不是 5）、带 id 却既没有结果也没有错误、一次回一批（JSON-RPC 批量）—— 以前都对不上号，调用要等到超时（外部 3 分钟、取证 10 分钟）。现在前两种立刻有结果或明确报错，批量回复逐条处理。

## 0.99.46 · 2026-11-25

- **修：MCP 断开后每次调用都失败，只能手动重连**　本机 MCP 进程崩了、远程 MCP 的事件流被切断或服务器重启换了地址后，以前之后每次调用都立刻报“已断开，去设置里点重新连接”。现在调用时会先自动重连一次（重新启动 / 重新握手），连上就接着调用。重连失败的 15 秒内不再重试；你自己停用或移除的 MCP 不会被重新拉起。实测：杀掉 MCP 进程后的下一次调用自动恢复，连杀两次也都能恢复。
- **修：@ 提到的文件被悄悄丢掉**　@ 提到二进制文件（.bin、.elf、.pcap 等）或读不了的文件（比如被别的程序占用）时，以前模型什么都收不到，连你提了个文件都不知道。现在会告诉模型文件多大、开头几个字节、该用什么工具看；读失败的会写明原因。超过 300 项的目录写明还有多少没列出；超过上限的图片会先缩小再附上，和 Read 一样（以前直接说“太大，用 Read 分段读”）。几 GB 的镜像只读开头几 KB 判断类型，不会整个读进来。

## 0.99.45 · 2026-11-25

- **修：权限规则带好几个 * 时，遇到长命令整个程序卡住**　像 “Bash(git * * * * --force)” 这样带几个通配符的规则，拿去比一条很长、又不匹配的命令时，以前要几十秒（实测 2KB 的命令要 29 秒），这段时间 solo 的主进程完全不动。现在逐段查找，200KB 的命令也不到 1 毫秒，判断结果和以前完全一样（两万多组对照无差异）。
- **修：发给云端模型前给密钥打码，遇到长串字母时卡几秒**　工具结果里有很长的 base64、压缩过的 JS 时，打码的耗时随长度平方增长：80KB 要 5 秒，更大的要几分钟，期间整轮卡住。现在 400KB 只要几毫秒，打码结果和以前完全一样（四千段样本对照无差异）。只有开头没有结尾的私钥块也不再拖慢。
- **修：MCP 的大结果拖慢整个程序**　HTTP 方式的 MCP 服务一次返回几十 MB 的结果，而且数据一小段一小段地到（远程服务器很常见）时，以前每来一段都把已收到的全部内容重新处理一遍。实测 23.5MB 的结果，主进程为此耗了 6.9 秒 CPU，现在 1 秒。本机 stdio 方式的 MCP 同样只处理新到的部分；往 stdout 一直刷不换行内容的服务器，超过 256MB 就丢弃，不再无限占内存。模型回复的流也换成了同一套处理。顺带修：\r\n 正好被拆在两段里时，一个多行事件会被切成两个。

## 0.99.44 · 2026-11-25

- **修：请求体超过中转的大小上限（413）后整条会话卡死**　走中转 / 反向代理时，长会话或贴了很多图的会话，请求体会超过它的大小上限（HTTP 413，比如 nginx 的 client_max_body_size）。以前直接报错，下一条消息更大，从此每条都 413。现在自动恢复：先去掉早先的图片（最新那条带图的消息保留），还不行就压缩上下文，然后重试这一步；压缩请求本身超限也会把文字稿再缩短。实在救不了（比如这一条消息本身就太大）才报错，并说明请求多大、该怎么办。
- **修：图片多了整条请求被拒**　以前只限制每张图 ≤ 5MB、最多 100 张。每张都合规、但贴了十几张截图时，整条请求照样超过 Claude 的 32MB 上限，而且之后每一轮都被拒。现在发送时还会限制图片总量（20MB），从最新的往回数，更早的图换成一行说明（只改这次请求，不动历史）。OpenAI 兼容和 Responses 两条路以前完全没有图片兜底，现在也加上了。
- **修：压缩摘要写超了输出上限就算压缩失败**　摘要被输出上限截断时，以前直接算这次压缩失败（连续失败 3 次就不再自动压缩，最后整轮“上下文超限”）。现在会要求模型写短一点再来一次。

## 0.99.43 · 2026-11-25

- **修：别家的“额度用完”报错被说成“GLM 编程套餐…”**　0.99.40 起按智谱的错误码认出 GLM 套餐额度用完、套餐过期等情况（不再白白重试）。但没带错误码、只按说法认的那部分，说明里也写着“GLM 编程套餐”——DeepSeek 等别家报 “Weekly limit exhausted” 时也会被说成是 GLM 的问题。现在只有确实带着智谱错误码的才点名 GLM；只按说法认出来的照样不重试、照样带上恢复时间，但说明里只说“套餐额度已用完”。

## 0.99.42 · 2026-11-25

- **新：免 WSL 原生二进制结构与防护静态分诊引擎（BinaryTriage）**　新增零外部依赖的内置 BinaryTriage 工具，跨平台直接毫秒级解析 ELF（内置 checksec：PIE / NX / Partial·Full RELRO / Canary / FORTIFY / RWX 段 / RPATH 劫持 / Pwn 危险函数与 seccomp 沙箱）、PE32+（ASLR / DEP / CFG / UTC 编译时间回拨异常 / PDB 路径 / TLS 反调试回调 / 节区熵值与 UPX·VMProtect 壳特征 / 敏感 Win32 API → MITRE ATT&CK 映射）、Mach-O（含 Fat 多架构）与 Android DEX/APK。
- **新：会话轨迹与 KV 前缀缓存效率诊断器（Trajectory Doctor）**　在「设置 → 用量 / 编程开发」新增零推理开销轨迹诊断卡片，实时量化 KV 前缀缓存命中率、重复全量通读文件反模式、连续工具报错重试环与改后未跑检风险，并支持一键无损裁剪早期超大工具回执释放上下文。
- **新：桌面端 DARPA AIxCC 漏洞实证态势与 SARIF 2.1.0 一键导出**　在「设置 → 攻防安全」新增 CRS 漏洞实证漏斗卡片，可视化展示当前项目「候选聚类 → PoV 触发实证 → 最小补丁 → 回归全绿」状态，支持一键导出 OASIS SARIF 2.1.0 报告。
- **新：五大支柱便携 CLI 达成 100 项里程碑 & 修复 ast-grep/fd 路径解析**　新增 Delta（Rust 语法高亮 Diff）、Gowitness（Web 视觉侦察）、JLECmd（EZTools Jump Lists 解析）、Sysinternals ListDLLs（未签名/侧加载注入排查）与 Miller/mlr（CSV/TSV/JSON 流式引擎）共达 100 款工具；同时修复 FastScan(action="ast") 与原生加速栈面板读取已安装 ast-grep / fd 路径为空的问题。

## 0.99.41 · 2026-11-25

- **新：RepoGraph / Agentless 栈追踪分层故障定位**　RepoMap 新增 stacktrace 参数，自动解析 Node/Python/Go/Rust/TS/C/C# 异常栈与编译错误，剔除 node_modules 等外部运行时噪声帧，一步返回仓内故障行外层函数签名、编号代码窗口与本地一跳导入依赖。
- **新：BloodHound & ADCS 域攻击路径与防御咽喉点引擎（AdGraph）**　新增免 Neo4j 的内置 AdGraph 工具与 ad-attack-path-audit 工作流，直接只读解析 SharpHound/BloodHound JSON 导出，自动搜索直达域管（Tier-0）的最短提权路径、审计 ADCS ESC1/ESC4/ESC8 与 Kerberoasting，并按 SpecterOps APM 计算单点切断最多攻击链的防御咽喉点（Choke Points）。
- **新：Sleep-Time Compute × HippoRAG-2 实体关联记忆图**　升级 /dream 长期记忆整理引擎：构建零推理开销的「记忆 ↔ 实体」二部图与 2-hop 扩散激活检索，自动识别高度重叠的候选合并记忆对与磁盘已删除的过期源码引用。
- **新：五方向便携 CLI 再扩容至 95 项**　新增 typos（Rust 源码拼写静态守卫）、Dalfox（Go 参数与 XSS 验证）、bstrings（EZTools 正则取证字符串猎手）、Sysinternals Sigcheck（数字签名与证书链核验）与 Glow（终端 Markdown 阅读器），全部支持免管理员一键安装。

## 0.99.40 · 2026-11-25

- **新：防幻觉压缩与治理约束钉扎**　在长程会话压缩前先对工具结果做认知确定性分类并保首尾截断，保留被杀/超时进程（如退出码 124/130/137/143）尾部证据并写入 <epistemic-ledger>，阻断把半截输出幻觉成“测试已通过”；同时通过 Constraint Pinning 将用户的禁止性指令、RoE 靶标范围、取证只读护栏与应急遏制边界隔离在有损摘要之外，跨任意次 /compact 与 /handoff 零衰减携带。
- **新：DARPA AIxCC 漏洞实证账本 CrsLedger 与 SARIF 2.1.0 导出**　新增 CrsLedger 工具、深度探索「CRS 实证热修」第 6 场景预设与 aixcc-crs-loop 工作流，围绕「候选漏洞去重聚类 → 可运行 PoV 触发实证 → 最小补丁修复 → 双门禁回归验证 → OASIS SARIF 2.1.0 报告导出」闭环推进。
- **新：OpenRelik 风格多源超级时间线与攻击链关联引擎**　ForensicsIndex 新增 correlate_timeline 动作与 dfir-supertimeline 工作流，一键只读聚合 Hayabusa、Chainsaw、Zircolite 与 EZTools（MFTECmd/PECmd/EvtxECmd/LECmd/Amcache/Shimcache）异构导出，自动检测 $SI < $FN 时间回拨与清日志反取证（EventID 1102/104/4616），并聚类 MITRE ATT&CK 攻击爆发窗口。
- **新：五方向便携 CLI 扩容至 90 项 & 智谱 GLM 套餐错误码精准识别**　新增 scc、just、Feroxbuster、AmcacheParser、AppCompatCacheParser、PE-sieve 与 xan 七款免管理员一键安装工具；同时精准区分 GLM 429 下的 1308/1310（时段额度恢复时间）、1309（套餐过期）、1311（模型不在套餐）与 1316/1113（余额不足），不再把套餐限额误当限流空跑重试。

## 0.99.39 · 2026-11-25

- **新：用 LM Studio 本机模型时，先问清它实际加载的上下文**　LM Studio 加载模型默认只给 4096 token 的上下文，而 solo 按型号猜的是几十万到 100 万，以前要等第一次撞墙才知道。现在每轮开始先问一下 LM Studio（本机请求，一分钟内不重复问）这个模型实际加载了多大的上下文，按真实大小安排压缩；你在 LM Studio 里换了加载参数也能跟上。小于 16K（连 solo 的系统提示和工具说明都放不下）时，第一条消息就提醒你把 Context Length 调到 32768 以上，不用等报错。LM Studio 没开、模型还没加载、或者不是 LM Studio 的本机服务，什么也不变。

## 0.99.38 · 2026-11-25

- **新：上下文上限自动校准**　solo 对没登记过的模型按家族猜上下文大小（GLM-5.4、本机 qwen3.8 都猜成 100 万），真实可能只有 20 万，LM Studio 默认更是只加载 4096——自动压缩永远等不到，每次都带着巨大的上下文发，又慢又贵，撞了墙才压。现在服务端报“上下文超限”时，从报错里读出真实上限（比如 GLM 的 “maximum context length 202752”、LM Studio 的 “context length of only 4096”），这个会话立刻改用、输出上限一并收紧；云端模型还会记住，以后新会话直接用（你在设置里手填的上下文大小始终优先）。
- **修：GLM、LM Studio、llama.cpp 的“上下文超限”报错认不出来**　GLM 1261 “Prompt too long”（以前只认 “prompt is too long”）、LM Studio 的 “…greater than the context length” / “context length of only N”、llama.cpp 的 “exceeds the available context size” 以前都不认，不会自动压缩重试，只看到原始报错。现在都认；而且 LM Studio 把超限包成 HTTP 500，以前会被当成服务器错误白白重试 6 次，现在不重试、直接压缩后再发。
- **新：本机模型上下文开太小时给出调法**　本机模型（LM Studio / Ollama）加载的上下文低于 16K 时，连 solo 的系统提示和工具说明都放不下，压缩也没用。现在报错里直接说：重新加载模型时把 Context Length 调到 32768 以上（显存够就 65536）。

## 0.99.37 · 2026-11-25

- **修：会话中途从 GLM 换到 DeepSeek 后可能报 400**　DeepSeek 的 Anthropic 兼容接口文档写明：思考模式下要把模型之前的思考原样传回，没传就按工具调用 id 去找，找不到直接返回 400。会话中途从 GLM 换到 DeepSeek（手动切换，或 GLM 余额用完自动换备用）时，GLM 做过的工具调用没有 DeepSeek 的思考、id 也不是 DeepSeek 发的，就会撞上这条。现在发给 DeepSeek 前，给别家留下的工具调用补一段占位思考（说明这一步是别的模型做的）；DeepSeek 自己的消息原样不动，缓存不受影响；关了思考时不补。和 0.99.27 修的 422 是同一类“换模型后上一家留下的东西下一家不认”。

## 0.99.36 · 2026-11-25

- **修：接口地址填错时报“空回复”还反复重试**　接口地址少了 /v1、填成了官网首页，或者中转站要先登录时，服务会回一个网页而不是接口数据。solo 以前把网页当回复流去读，读不出内容就报“返回了空回复”并自动重试好几次，让人以为是模型的问题。现在一看是网页就直接说：接口地址多半不对（附上当前地址和正确写法示例），不再重试。「设置 → 模型服务」获取模型列表时也一样，不再显示 “Unexpected token
- **修：中转站 / Cloudflare 出错时报错里是一大段网页代码**　以前把整段 HTML 当错误信息显示（“HTTP 524: <!DOCTYPE html>…”）。现在只显示网页标题，Cloudflare 的错误码会说明是什么意思（比如 524 = 源站处理超时、522 = 连接源站超时），该自动重试的照旧重试。
- **修：OpenAI 的使用政策拒绝不再白白重试**　没有状态码的策略拒绝（usage policy、invalid_prompt、cyber / bio 策略）以前会被当成临时错误重试好几次，每次都一样被拒还多花钱。现在和其他内容安全拒绝一样直接停下说明原因。

## 0.99.35 · 2026-11-25

- **修：MCP 工具返回一大段文字后，会话撞上下文上限**　命令行、读文件这类工具的超长输出早就会存成文件、只给模型开头和结尾；但 MCP 工具（还有浏览器等）的结果是另一种格式，里面的文字以前不截也不存——一个返回几 MB JSON 的数据库 / 搜索 MCP 调用会原样塞进请求，直接撞上下文上限，而且留在历史里每轮重发。现在一样处理：超过阈值就把全文存到文件、模型只拿开头结尾和文件路径（要细看用 Grep / Read），图片原位保留。实测 640KB 的 MCP 结果发出去只剩 2.3 万字，全文一字不少在磁盘上。

## 0.99.34 · 2026-11-25

- **修：贴一张大截图之后，这个会话每次发送都报错**　以前附件里的图片只要不超过 5MB 就原样发出去，可 Claude 量的是编码后的大小（上限 5MB，相当于原图约 3.7MB），一张 4K 截图（PNG 常见 3–8MB）就会让整条请求被拒；这张图又留在历史里，之后每次重试都一样。现在附件和 Read 读到的图片太大或太宽时，先缩到长边 2000 像素以内（截图放得下就保持 PNG，否则转 JPEG），并告诉模型原尺寸和缩后尺寸；原来超过 5MB 直接不当图片发的大图（最多 40MB）现在也能缩了发。实测 23.7MB 的 4K 图缩成 1.3MB，用时 0.17 秒。
- **修：老会话里已经存着超大图片时也能接着发**　发给 Claude 格式的请求前再兜一层：单张超过 5MB 的图换成一行说明，一次超过 100 张时最早的几张换成说明——只改这次发出去的请求，会话历史和原图都不动。

## 0.99.33 · 2026-11-25

- **修：抓取某些网页时整个界面卡住几秒到几十秒**　网页转文字以前用一串正则，遇到大量没闭合的链接 / 标题标签（写得不规范的页面很常见）时每一处都扫到页尾，实测 1MB 页面要 0.35–0.7 秒、页面大一倍耗时翻四倍，10MB 的页面要卡几十秒——而且是在主进程里跑，整个窗口跟着不动。现在一遍扫过去，同样的页面 4–12 毫秒；在 20MB 的真实页面上输出和以前逐字一致。
- **修：抓到 PDF、压缩包时模型收到一大堆乱码**　以前二进制内容也被当文字解码，模型收到几万字乱码。现在存成文件（~/.solo/tmp，7 天后自动清理），告诉模型路径；PDF 提示它用 Read 按页读。响应改成边读边数，超过 10MB 立刻停（以前先整个读进内存再判断，大文件能吃掉上 GB 内存），声明了大小的直接不读。
- **修（安全）：网页跳转到本机 / 内网地址的拦截在桌面端从没生效**　本来设计的是：公网网址跳转到 127.0.0.1、内网或云服务器元数据地址（169.254.169.254）时不把内容交给模型。实测桌面端的网络接口跟随跳转后不告诉最终地址（一直是空的），这道检查形同虚设；结果里的 “URL:” 也一直是空的。现在自己一跳一跳地跟（最多 5 跳），每跳都检查，结果里写最终地址；桌面端补上了逐跳跳转的支持。

## 0.99.32 · 2026-11-25

- **修：压缩上下文时摘要被截掉一大半**　摘要里只要引用了 <summary> 或 </summary> 这两个标签（做 Agent、压缩相关的开发时很常见），以前要么从引用处截断、后半截全丢，要么把引用之前的内容全丢——模型接着做时就少了关键进展。现在只认独占一行的开始标签、结束取最后一个；摘要原文另存一份，下次压缩合并旧摘要时直接用原文；界面上的“查看摘要”也不再截断。已经压缩过的旧会话，下次压缩会按完整原文合并。
- **修：一个工具的参数结构被服务商拒收，整个会话每轮都报 400**　以前某个工具（多半是 MCP 工具）的参数结构不合某家服务的规矩，每一轮请求都被整条拒收，会话动不了。现在从报错里认出是哪个工具（报错带名字，或 tools[N] / tools.N / function_declarations[N] 下标），这个会话里先不给当前模型用它、自动重发这一步，并告诉模型这个工具暂时不可用；换了模型会重新给。认不出的报错照旧提示，不会盲目重试。

## 0.99.31 · 2026-11-25

- **修：模型编错一次工具名，整个会话就再也发不出去**　模型偶尔会编出不合规的工具名（带空格的 “web_search 243532335 e”、“functions.Read”、中文名，或者干脆没有名字）。solo 当场会回“没有这个工具”，但这个坏名字留在历史里，之后每次请求都被 OpenAI / Gemini / Claude 拒收（工具名只能是字母数字、下划线、横线）。现在发送前把历史里不合规的名字改成合规的，合规的原样不动。
- **修：MCP 工具参数结构是“几选一”时参数整个丢了**　有的 MCP 工具顶层用 anyOf / oneOf / allOf（常见于“按 id 或按名字查”），solo 以前只认普通对象结构，碰到这种直接换成空参数，模型只能瞎填；Claude 也不接受顶层这三种写法。现在把各种填法的参数合并成一个对象，并在参数说明里写清“有几种填法、选一种”；写坏的 properties / required 顺手修正，不再让一个工具拖垮整条请求。

## 0.99.30 · 2026-11-25

- **修：换模型后工具调用 id 不合规被拒（和 0.99.27 的 422 同一类）**　历史里的工具调用 id 是上一家生成的，换家后不一定合规：Kimi 的 id 形如 functions.Read:0，发给 Claude / DeepSeek / 智谱等 Messages 接口会被拒（只认字母数字、下划线、横线），而且这种 id 每轮都从 :0 重来，会撞上“tool_use ids must be unique”；OpenAI 的 id 最长 40 个字符，别家生成的长 id 也会被拒。现在发送前按目标接口的规矩稳定改写不合规的 id，配对的工具结果跟着改；合规的原样不动，同一家一直用缓存不受影响。
- **修：同一条回复里重复的工具调用 id**　有的兼容服务 / 本地服务并行调用时给同一个 id（比如每次都是 call_0），结果会对不上，下一轮还会被拒。现在收到时就换成新 id；旧会话里已有的重复 id 发送前拆开，缺结果的补“已中断”。
- **修：MCP 工具重名导致整条请求被拒**　MCP 工具名要清洗成字母数字并截到 64 位，两个中文名字的服务（比如“搜索”“地图”）会洗成同一个名字，长名字截断后也可能撞上。现在重名的自动加 _2、_3，调用仍然走原来的工具。
- **新：换家回放的模糊测试**　随机生成 400 段混合历史（Kimi / Claude / OpenAI / Mistral / 本地服务的 id 风格、并行调用、中断、别家专用块、思考、空文本、坏参数），转成 Claude、DeepSeek、OpenAI、Mistral、Responses 五种请求，逐条按各家规矩校验；这次就靠它多找出了一个“重复 id + 中断”的边角情况。

## 0.99.29 · 2026-11-24

- **探索工作台四阶段可控编排与多场景切换（ARTEX 流程进化）**　所有增强默认关闭，不启用时与原版 Decide → Execute 完全一致。开启后支持外网渗透、内网渗透（高防护/高约束）、漏洞挖掘、代码审计多场景预设：阶段一支持种子意图 + 预选自定义执行器先做开工预处理落图、Planner 规划提示词模板库（建任务时自动快照，后续删改模板不影响在跑任务）与任务级 Worker 并发数调节（0–16）；阶段二支持 proposed 待审意图池（AI 预审相关性/危险度/执行器适配 + 人工通过/必填理由驳回重规划/与预审 Agent 对话生成确认卡后落地，可选 review_auto 自动把关）；阶段三支持任意意图指派专科或自定义 Agent 执行并带执行器回执标注，执行器失效自动告警回退默认 Worker 绝不卡死；阶段四支持 on_finding 规则与自定义编排 Agent 自动切换场景派生全配置子任务（如外网 RCE → 内网横向渗透），并开放 list_intents / set_intent_status / add_review_intent / spawn_task 意图全生命周期工具组。
- **融合红队严格防线与靶场自由模式（Hinln & jaykwok 双分支演进）**　新增任务级执行防线切换（默认关闭 / 靶场自由模式 / 红队严格防线：精准拦截未加白 .gov/.edu 敏感域名与 /delete 删除类接口且不误伤 /delivery、/details，预审对过高扫描速率与大网段给出参数收窄建议）；支持完成证明边引用校验（goal_proof）、AI 预审独立 token 计量账本、发现复测核验标注，以及预算耗尽探索的一键扩容恢复（保留历史累计账本）。

## 0.99.28 · 2026-11-24

- **根治全链路卡顿与假死（网络 · MCP · 界面 · 存盘）**　模型 API 响应头增加超时保护（TTFB 防半开 TCP 挂死）与 SSE 纯心跳看门狗（只回 keep-alive/ping 不出内容不再永远卡在“思考中”）；推理/正文流新增退化重复循环毫秒级熔断并自动重跑；外置 MCP 单次调用默认超时从 10 分钟缩至 3 分钟、取消/超时立即中断底层 HTTP 请求，增量挂载且首轮仅等 3.5 秒，连续超时 2 次自动短时熔断 3 分钟改用本机工具。
- **单个前台/后台子 Agent 独立停止 + 墙钟看门狗**　并行派出的多个前台子 Agent 现在每个都可以单独点「停止」（对话行与子 Agent 面板均可），只停卡住的那个、其余兄弟子 Agent 结果全部保留；同时新增子 Agent 墙钟看门狗（75% 进度柔和收尾提醒、10 分钟自动超时收口），彻底杜绝 1 个慢任务拖死整轮 30 分钟。
- **长会话与 3 万字超长输入丝滑不卡**　流程图布局降为 O(V+E) 并移除数千次同步 SVG 重排、活动图主干自动折叠保留最近 80 步；长历史对话首屏只挂载最近 300 条并支持顶部按需翻页加载；流式滚底改为 rAF 合并、工作台高频状态按 180ms 节流；3 万字超长输入框跳过无谓重排与整段正则扫描、工作流推荐仅发 3000 字首尾窗口、草稿与运行中 20 秒定期存盘改为异步原子写盘并自动清理归档历史中的死 base64 大图。
- **关闭 Serena MCP 自动弹浏览器仪表盘**　Serena MCP 启动模板与 stdio 参数兜底自动附加 --open-web-dashboard False，不再在启动时自动打开 127.0.0.1:24282 网页仪表盘。

## 0.99.27 · 2026-11-24

- **修：换模型后报 422「unknown variant mcp_tool_use」**　有的服务商会在回复里带上它自己代跑的 MCP 调用（mcp_tool_use / mcp_tool_result，比如智谱编程套餐自带的搜索、识图）。solo 以前把回复里的所有内容块原样存下、原样发回去，会话中途换到 DeepSeek 等不认识这种块的服务（手动切换或余额用完自动换备用）时，整条请求被拒。现在发送前把这类别家专用的块换成一段文字说明（调了什么、拿到了什么），模型接着做不会断；Claude 联网搜索的块只在发回给同一个模型时才保留。已经出过这个错的会话不用新开，重启 solo 后点重试或接着发就行。

## 0.99.26 · 2026-11-24

- **看得见本地模型跑得顺不顺**　点输入框旁边的上下文圆环，本地模型（Strata / llama.cpp）会多一行「本机速度」：最近一次请求的生成速度、读新提示的速度、直接复用了多少前缀，例如“生成 84 tok/s · 读提示 307 tok/s · 复用 99%”。复用率掉下来就说明前缀断了（首字会变慢），生成速度掉下来多半是内存或显卡被别的程序占了。数据来自服务回复里自带的 timings，不多发请求。

## 0.99.25 · 2026-11-24

- **没做完不再记成“完成”**　工作流的一步、定时任务的一次运行，以前只要没有明确报错就当成功：回复被截断、被内容过滤拦下、撞到输出上限、原地打转被叫停、步数或预算到顶、模型自己说做不下去，都会被当成做完了——工作流还会带着半截结果进下一步。现在只有模型自己正常收尾才算完成，其余照实标成“没做完 / 失败”并写明原因；你手动停止的仍按“已停止”处理。

## 0.99.24 · 2026-11-24

- **禁止编辑的文件，命令也改不了**　在配置里写了 Edit(.env)、Write(secrets/**) 这类禁止规则后，以前只拦 Edit / Write 工具，模型用命令 echo xx > .env、tee、sed -i、cp / mv、PowerShell 的 Set-Content 照样能改。现在 solo 会从命令里找出它要写的文件，命中这类规则就不执行，并告诉模型别换个写法再试。读这些文件不受影响；变量拼出来的路径看不透的不乱猜。

## 0.99.23 · 2026-11-24

- **本地模型不会想停不下来**　本机每秒约 100 token，模型一想停不下来，一轮就要白等一两分钟。现在给本地模型加思考预算：思考力度「低」2048 token、「中」4096 token（Strata 自己测过的档位），「高」不设。到预算时 Strata 会替模型补一句收尾、关掉思考接着作答，前面的缓存照样复用。实测一道需要长推理的题：不设预算 63.7 秒（想了 6600 token），预算 300 只用 6.9 秒，答案一样。服务配置里写 thinkingBudget 可以自定（0 = 不设）。

## 0.99.22 · 2026-11-24

- **写错工具名时给出最接近的那个**　模型调用了不存在的工具（read_file、run_command、bash、web_search 等别名或拼写错误）时，以前回一句“Unknown tool”再把全部工具名列一遍（连没发给它的 MCP / 延后工具，可能上百个）。现在明说“没执行”，给出最接近的真工具名（read_file → Read、run_command → Bash），只列这轮发给它的工具；猜不出就不乱猜。
- **回归检查**　在隔离环境把 0.99.12 以来的改动整体点了一遍：4 个主页面、26 个设置页、带工具调用的会话、工作台各页，0 个界面报错。

## 0.99.21 · 2026-11-24

- **能连新版 MCP 服务器**　MCP 协议 2026-07-28 版去掉了 initialize 握手，规定只支持新版的服务器不接受老握手——solo 以前遇到这种服务器直接连不上。现在老握手被拒（-32022 不支持的版本或不认识 initialize）时自动改成新版方式：每个请求带版本号、不用会话。老服务器照旧。
- **MCP 结果不再悄悄丢东西**　新版协议的“还需要输入”（resultType input_required）以前被当成“(no output)”：只带 requestState 的现在原样带回重试；要填表单 / 采样这类 solo 还不支持的输入时明确报错，说清服务器要什么。工具只回一句“OK”、真正的数据在 structuredContent 里时，以前结构化数据被丢掉，现在一并交给模型。

## 0.99.20 · 2026-11-24

- **自动续轮有上限**　后台命令或后台子 Agent 结束时 solo 会自动接着做一轮；这一轮里模型可能又起一个后台任务，结束后再自动续……没有你的新消息也能一直转下去。为防止无限自动续轮与空转重试，现在没有你的新消息时最多连着自动续 20 轮，到了就停下并说明，后台结果都留着，发一句话就接着处理；你一发消息计数就清零。

## 0.99.19 · 2026-11-24

- **结果被截断时明说“不完整”**　命令输出超过上限（Bash 50 MB、Grep 20 MB、文件清单 30 MB / 20 万个文件）以后，多出来的部分以前悄悄丢掉、照样当成功返回：Grep 会把残缺的结果当全部，Glob 在几十万个文件的取证目录里会说“没找到”——其实只是没扫到。工具给残缺或误导性结果时 Agent 容易编造答案，明确说失败反而让它如实回答。现在这几种情况都会在结果里写明 INCOMPLETE 和怎么缩小范围，界面上也标“不完整”。

## 0.99.18 · 2026-11-24

- **启动后第一条命令快了 0.6 秒**　每条命令前 solo 要把取证 / 编程工具的路径（$SOLO_TOOL_*）带给命令，第一次要在 PATH 里找 83 个工具：以前每个工具 × 每个 PATH 目录 × 每种扩展名都去问一次文件系统（你这台 63 个目录，约 5 万次），第一条命令多等 0.7 秒、而且卡住主进程。现在每个 PATH 目录只读一次建索引：712 → 76 毫秒，找到的工具和以前一个不差。
- **可选：项目外写文件要确认**　设置 → 常规里新开关，默认关闭。打开后，写入 / 修改项目目录（和 ~/.solo）之外的文件在任何模式下都先问你，包括“跳过权限”。

## 0.99.17 · 2026-11-24

- **确认卡片不会被打字误答**　只有聚焦当前权限卡片本身，Y / N 才能允许一次或拒绝。卡片出现后 0.7 秒内或连续打字时不生效。「本次会话都允许」没有字母快捷键。
- **子 Agent 用合适的思考力度**　以前子 Agent 一律照搬主会话的思考力度：主会话开到最大，换到便宜快模型上的查找子 Agent 也按最大去想，又慢又贵。现在按顺序取：智能体 .md 头部写的 effort → 设置里的「子 Agent 思考力度」→ 子 Agent 换了服务时那个服务自己设的 effort → 主会话的。设置 → 模型服务 → 模型行为里可选。

## 0.99.16 · 2026-11-23

- **快照不再越攒越大（你这台从 15 GB 降到 1.6 GB）**　改文件前 solo 会在 ~/.solo/snapshots 用一个影子 git 仓库记下项目文件，方便撤销。以前把项目里所有文件都整份复制进去——几 GB 的镜像、抓包也不例外（可超过 5 MB 的本来就还原不了）；git 处理大文件时被 90 秒超时打断，还会留下几 GB 的半截打包文件；清理只看“30 天没用”，删到一半出错就停，残缺的仓库一直留着。现在：超过 5 MB 的文件和检材 / 镜像 / 抓包（E01、dd、img、vmdk、pcap、mem 等）不进快照，已经记进去的也移出去；每次启动清理残缺的、30 天没用的、超过 1 GB 的仓库（下次用到时自动重建）和一小时前被打断留下的打包文件，删不掉会记日志。小文件的撤销照常。
- **solo 日志设上限**　~/.solo/logs/desktop.log 以前一直追加不设上限，启动时超过 5 MB 就转存成 desktop.log.1（只留一份旧的）。Strata 自己的日志每启动一次只多几 KB，不用管。

## 0.99.15 · 2026-11-23

- **离线时联网工具不再白等**　没网时 WebSearch 以前要按顺序等 Bing、DuckDuckGo 各 20 秒，WebFetch 等 30 秒，模型还常换个词再搜，本地模型一次就白等近一分钟。现在联网工具碰到“网络不通”（DNS 解析不了、连不上、超时、代理断了）会并行探测两个检测地址（不带任何个人信息，在线时 0.3 秒左右就有结果）；确实不通就判定离线 2 分钟，这期间直接告诉模型“现在离线、用本地资料继续”，不去等超时；有一次联网成功立刻恢复。某个网站挂了不算离线，照常换下一个搜索服务；访问本机 / 内网地址不受影响。
- **内存提醒按实际测量**　0.99.14 的“提交内存快用完”提醒读的是 Strata 服务日志，但那个日志跨多次启动一直追加，你改好页面文件后还会报上一次的旧警告。现在模型起来后直接量 Windows 当前的提交上限和剩余，少于 4 GiB 才提醒（你这台改成固定页面文件后：上限 127.7 GiB，模型加载完还剩 41.3 GiB，不再提醒）。

## 0.99.14 · 2026-11-23

- **本地模型按 Strata 最新版（0.2.20 / 引擎 0.1.66）磨合**　你的 Strata 已从 0.1.46 升到 0.1.66（修了 24K–45K 长提示输出 NaN、加了 DFlash2 草稿模型）。solo 先找 strata update 装的新版 Control（components\control，active.json 指向），不再一直调旧安装目录里的 0.1.46。实测同一个改代码任务：DFlash2 生成 104 tok/s、MTP 82 tok/s（快 27%）。
- **思考力度真的传给本地模型了**　以前本地 Qwen 走的分支不传「思考力度」，每轮都按默认最长思考。现在按 Strata 认的 none / low / medium / high 传（它把力度写在提示词末尾，换力度不打断缓存）；默认不再强发 temperature 0.5，按模型卡的采样跑（Qwen 思考模式低温容易打转），你在服务里单独设了才发。
- **一次性请求不占会话缓存**　压缩摘要、自检、润色、自动审核这类一次性请求带 strata_checkpoint:false，不在引擎里留会话存档点，不挤主对话的缓存。
- **工具调用没执行成不再悄悄结束**　Strata 0.1.66 会告诉客户端“模型写了不存在的工具名（附最接近的真工具名）”或“调用写到一半”。现在 solo 收到就提醒模型按真实工具名重发（最多 2 次），而不是把这一轮当成答完了。
- **本地请求更小、新会话首字更快**　五个大而少用的工具（Interactive、FastScan、OcrRead、RepoMap、ToolCheck）在本地模型下只列名字、用到再加载：第一次请求从约 15.4K 降到 12.8K token。新建本地会话时趁你打字先预热提示前缀（引擎空闲才做），引擎刚启动后的第一条消息首字从 8.3 s 降到 1 s 以内。本地守则改成“互不依赖的只读查询一起发”（实测 Strata 一轮并行读 4 个文件没问题），不再和通用规则打架。
- **启动不等下载、内存不够会说**　启动前先看 strata launch --plan：只差 DFlash2 草稿模型时先用本机的 MTP 起，不在启动里等 1.2 GB 下载（离线也能起）；下好后自动换回。缺引擎或模型权重直接说明，不替你下载。Strata 报 Windows 提交内存快用完（你这台：内存 + 页面文件 104.3 GiB 只剩 0.6 GiB）时给出中文说明和改法。
- **多派子 Agent（云端模型）**　用云端模型时系统提示末尾加一段“多派子 Agent”：查找超过 3 步或跨多个文件 → explore（几个方向同一轮并行），改 3 个以上文件先 plan，改了 2 个以上文件收尾前派 reviewer。一轮里自己连着查了 6 步还没派、或改了 2 个以上代码文件还没审查就要收尾时，各提醒一次。设置 → 常规 →「多派子 Agent」可关。本地模型仍不开子 Agent（按你 11-19 的要求）。

## 0.99.13 · 2026-11-23

- **「获取模型列表」以服务商返回为准**　以前按顺序查，第一个接口有结果就停，也不翻页：智谱 Anthropic 地址、通用接口（paas/v4）、编程套餐接口（coding/paas/v4）返回的列表并不一样，只在后面接口里、或排在第二页的新型号就看不到。现在同一家的几个列表接口一起查、合并去重（新版本在前），每个接口都跟着翻页（Anthropic 的 has_more / after_id，以及 next、page_token、page + total 等常见格式；服务器不认翻页参数时不会死循环）。
- **看得见列表从哪来**　提示写明「服务商提供 N 个模型（当前地址 12 个 · paas/v4 15 个 · coding/paas/v4 HTTP 401）」；只在其他接口里出现、当前地址自己的列表里没有的型号用虚线框；你手填的型号不在返回列表里时单独一个琥珀色虚线芯片，并提示点「测试对话」确认能不能调用。全部失败时才显示 solo 内置的常用模型，并明说「不是服务商返回的」。
- **打开服务时不再显示写死的预设**　以前编辑一个已保存的服务，模型下面画的是 solo 内置的预设候选（看起来像写死的），保存时还会把这批预设写进这个 Key 的模型列表。现在先显示上次从服务商拿到的列表，有 Key 就在后台自动再拿一次最新的；内置候选只做参考，不再写进配置。
- **回退**　改前的完整代码在 resources/app-code-pre-0.99.13.tgz。

## 0.99.12 · 2026-11-23

- **界面重新排布：一行五块，每个入口只出现一次**　从左到右：全局图标栏 │ 会话列表 │ 对话 │ 工作台 │ 工作台图标栏。以前「项目 / 工作流 / 定时任务」、MCP / Skills / 子 Agent 快捷条、头像 / 用量 / 主题 / 设置都挤在会话侧栏里，会话列表只剩一半高度；首页的模式徽章、领域切换和大卡片又在重复同一件事。
- **左边：常驻的全局图标栏**　从上到下：logo（回首页）、新建会话、会话列表（显示 / 隐藏，同 Ctrl+B）、项目、工作流、定时任务、扩展（MCP、Skills、子 Agent、各领域工具箱、工具与环境、浏览器、电脑操作、权限），底部是用量、主题、设置（有新版本时亮一个点）、头像菜单。侧栏收起后这条还在，不用再到顶栏找按钮。菜单从图标右边弹出，不挡住图标栏。
- **会话侧栏只放会话**　顶上是「会话」标题和 Work / Chat 切换，下面新建 + 搜索，然后整列都是会话（等你处理的置顶）。侧栏收窄到 232px，两条图标栏加起来后对话区宽度和以前差不多。
- **右边：工作台一页一个图标**　以前工作台是「工作台 · 步骤」标题 +「步骤 ▾ / 变更 / 文件」页签 + 里面又一排「步骤 / 子 Agent / 记录 / 后台」，三层。现在最右边一条竖向图标栏：上面是步骤、子 Agent、记录、后台，分隔线下是变更、文件和这次任务用得上的成果页（比赛、证据、探索，有内容才出现），其余收进「…」。点一下打开那一页，再点同一个图标收起；面板只剩一行标题。顶栏的「工作台」按钮因此去掉，Ctrl+J 照旧。Windows 右上角的窗口按钮下面不放任何按钮。
- **首页和输入框**　首页只留问候、领域切换（自动 / 编程 / 攻防 / 取证 / 应急）、输入框和紧凑的快速开始。「目标」「深度探索」挪进输入框的「+」菜单，首页和会话里都在同一个地方；「工具箱」挪进左边的「扩展」。去掉了常驻的"solo 是 AI，可能会出错"，输入框下面只在有用时显示提示（运行中怎么停、工作流状态等）。
- **回退**　整层样式在 ui-0912.css；改前的完整代码在 resources/app-code-pre-0.99.12-ui.tgz。

## 0.99.11 · 2026-11-23

- **后台命令的输出和退出码终于对了（Windows）**　依据你的 ~/.solo/tmp：24 个后台日志里 20 个是空的，模型收到的 10 次"后台命令已结束"里 8 次是退出码 1。原因是日志文件用"追加"方式打开，这种句柄 Git Bash 写不进去：echo、tail、grep 的输出全丢，命令最后一步写失败就报退出码 1；只有 python.exe、wsl.exe 这类原生程序的输出能看到。现在改成普通写入，输出完整、退出码是真的。以前模型看着空日志只能一遍遍 sleep 再看，这也是它爱轮询的原因之一。
- **模型 sleep 等后台命令时，命令一结束就醒**　依据审计记录：一次转写任务刚放到后台，模型就 sleep 60、再 sleep 90 轮询，白等两分半（2026 年多篇复盘都把这列为代理最常见的空等）。现在有后台命令在跑时，命令开头的 sleep 会换成"任何一个后台命令结束就醒"的等待，后面的检查照常执行，并告诉模型等了多久、哪个命令结束了、退出码和最后输出。实测：sleep 60 等 6 秒的任务，8.5 秒拿到结果（原来至少 62 秒）。没有后台命令时 sleep 原样执行；子 Agent 不改，免得领走主 Agent 的通知。
- **项目文件夹不在了，可以就地新建或换一个**　依据日志 11-19 的"目录不存在：Downloads\didctf"。以前选中的项目文件夹被移走或删掉后，发消息只弹一句报错。现在弹框问：新建这个文件夹（建好后接着发），或换一个文件夹（旧路径从最近项目里去掉）；取消就不发，草稿留着。顺带让确认框里的长路径自动换行，不再超出框外。

## 0.99.10 · 2026-11-23

- **点停止后说清楚做到了哪一步**　取消任务时严格分清"还没动手就停了"和"已经做了、结果在这"。以前点停止只显示"已打断"。现在会说：这一轮做完几步（几步出错）、改动了几个文件（可在改动卡片上撤销）、几个进行中的步骤被中途停下（命令可能已经执行了一部分）、几个排队的步骤没有执行。重新打开会话也还在。
- **工作流优化 / 生成不再因为"不是有效的 JSON"失败**　依据你的日志（11 月 20 日一次优化工作流失败）。以前只认第一个代码块或第一个 { 到最后一个 }：回复里带思考段、正文里先出现别的花括号、多一个尾逗号、写了注释，就整个失败。现在会去掉思考段、逐个试所有候选，并修补尾逗号、注释和中文引号键名。
- **打开大会话少读一遍文件**　打开一条存盘会话时，原来"先秒开显示"和"再连运行时"各读、各解析一遍整个会话文件。现在第一次读的结果直接交给第二步（只用一次，文件变了就重读）。57MB 的测试会话连接这一步从 287ms 降到 193ms；你最大的会话 13.6MB，大约每次省二三十毫秒。
- **快速连点会话时，以最后一次点击为准**　同一篇文章的乱序响应规则：每次点开会话领一个序号，晚到的旧结果只进缓存、不再把画面切回去；点了会话又马上去首页或别的页面也一样。实测常见路径本来就按顺序返回（主进程逐个处理），这条主要防住需要连接 MCP 的慢路径。

## 0.99.9 · 2026-11-22

- **发送前润色草稿**　输入框里有字时，右下角出现魔杖按钮（或按 Ctrl+Shift+E）：让模型把你随手写的话整理清楚——保留原意和所有具体信息（路径、IP、数字、flag 格式），把"那个文件"之类按上文说具体，需要时分成 目标 / 背景 / 要求 / 期望输出。不回答问题、不替你加要求。结果直接换进输入框，你看一眼再发；Ctrl+Z 或「撤销」一下就回到原文。润色中输入框只读，Esc 只取消润色、不会停掉正在跑的任务。用「子 Agent 模型」（便宜、快），没设就用当前模型；草稿里像是有密钥时只发给当前会话的主模型。用量计入这条会话。
- **一条记录显示出错不再拖垮整个对话**　单条消息渲染内置错误隔离边界。以前某一条记录的数据不对（旧版本的存档、异常的工具结果），打开会话时后面的内容全部不显示，看起来像白屏。现在只有这一条换成一行"显示出错，已跳过"（可以复制错误反馈），前后内容照常显示，后续更新和流式输出也一样兜住。顺带让缺字段的旧消息也能正常显示。

## 0.99.8 · 2026-11-22

- **模型写大文件时不再"卡在思考中"**　以前模型一次写几百行的文件，要等参数全部生成完才出现步骤卡片，期间一直显示"思考中"，看着像卡死。现在参数还在生成时，对话里就出现一张虚线草稿卡："正在写入 …/report.md · 生成参数中 · 240 行 · 9.8 KB"，大约每 0.25 秒刷新一次，底部状态行和顶栏也跟着显示"正在写入"。草稿卡只是预览，什么都不执行——文件照旧要等参数完整、过了权限确认才会写。参数很短的调用（读文件、搜索）不显示，免得一闪一闪。Messages、OpenAI 兼容和 Responses 三种接口都支持。
- **中途换模型会在对话里留一条说明**　会话已经聊过几轮再换模型时，对话里出现一条提示：下一轮要按新模型把整段上下文重新读一遍（之前的提示缓存用不上，这一轮会慢一些、贵一些），回答风格也可能变。连着换几次只更新同一条；换回原来的模型会改成"又换回了，缓存照常能用"。
- **MCP 返回的超大图片先存成文件**　为防止超大二进制输出膨胀上下文，以前 MCP 工具返回多大的图片都直接塞进模型请求，而且之后每一轮都会重发。现在超过 1 MB 的图片存到 ~/.solo/tmp（7 天后自动清理），模型只拿到路径和大小，真要看再用 Read 读。普通截图照常直接看。
- **Edit 两处小改进**　old_string 里把字符写成 \uXXXX 转义（比如用 \u003c 表示 <）时也能匹配上，新内容按同样方式解码；编辑干净成功时明确告诉模型"文件状态已是最新，不用再读一遍"，少一次多余的 Read。

## 0.99.7 · 2026-11-22

- **撤销 / 回滚前先检查文件，不会盖掉你后来的改动**　安全回滚检查：每轮结束时记下改过的文件最终是什么样（指纹）；撤销或回滚到更早时，先逐个核对这些文件现在是否还是那个样子。只要有一个被你或别的程序后来改过、删了或换了，就一个都不还原，告诉你是哪几个；你可以选"只回滚对话、文件保持现状"。以前是直接按旧快照覆盖。
- **提问 5 分钟没人答就按最佳判断继续**　模型问你问题后 1 分钟，卡片右上角出现倒计时；到 5 分钟还没答，就告诉模型"用户没回答，按最安全的默认做法继续，并说明你的假设"。点一下倒计时或开始打字就永久暂停；排队的多个问题只计时最前面那个。权限确认和计划审批永远不会自动通过。设置 → 权限里可以关掉「提问自动继续」。
- **界面：纯黑深色分层设计系统**　采用纯黑深色基底与精细分层规则：靠背景深浅和 10% / 15% 细边区分层级，悬停 5%、选中 10%，主按钮白底黑字，圆角按嵌套 12 → 8 → 6，输入框和对话框 16。"等你处理"在顶栏、侧栏、工作流里统一用一种绿色，不再和警告的琥珀色混用。
- **修复：输入框下方显示「电脑 null」**　没有选远程主机时那一格会把空值拼进文字，现在空的部分直接不显示。

## 0.99.6 · 2026-11-22

- **修复：「总是允许」的命令前缀能被串接命令钻空子**　以前规则拿通配符比整条命令：允许过 npm test，"npm test && rm -rf src" 也会不问就跑；禁止 rm 却拦不住 "sudo rm …" "cd a && rm …"。现在命令先按 && || ; | 拆段、剥掉 sudo / env / timeout / nice 等包装、展开 bash -c / cmd /c / powershell -Command 里的脚本：禁止规则任何一段命中就拦；允许规则要每段都被覆盖（只读的 | tail 之类不用）才放行，带 $( ) 或写文件重定向的照旧问你。允许 npm test 不等于允许 sudo npm test。
- **灾难性删除一律先问**　递归删除系统顶层目录（/etc、/usr、C:\Windows、C:\Users、C:\Program Files…）、参数顺序不同的 Remove-Item -Recurse，以及删除当前项目目录本身或它的上级，任何模式下都要你确认。
- **三个小修**　Glob 的 [ ] { } 没配对时报错说明是哪个参数，不再假装"没找到文件"；项目说明（SOLO.md / AGENTS.md / DEEPSEEK.md）超过 6 万字上限时，优先保留离项目最近的，装不下的列给模型并提醒你，不再静默丢掉；WebFetch 的网址里带 用户名:密码@ 时先问你。

## 0.99.5 · 2026-11-22

- **定时任务单次封顶，防止夜里跑飞烧钱**　同一篇文章的第 6 条：给每次运行设上限，起点是正常一次的 3–5 倍。定时任务攒够 3 次正常运行后，自动把单次上限设成用量中位数的 5 倍（至少 20 万 token），任务列表里显示「单次上限」。用到 80% 会提醒模型收尾，到上限就停下、记为「上次没做完：已用满本次预算」。上限只管这次定时运行，之后你手动接着聊不受限；全局预算也设了时取更严的那个。

## 0.99.4 · 2026-11-22

- **定时任务更可靠：书签、读不到要明说、失败不再记成完成**　① 每次运行告诉模型"上次成功完成"是什么时候，"新内容"从那之后算，不用"最近 24 小时"这种固定窗口——上次失败或晚跑不会漏、早跑不会重复；书签只在真正成功后才往前走。② 运行开始时哪些 MCP 服务没连上会写明，要求模型在结果里说"读不到"，而不是报"没有新内容"。③ 以前会话一停就记"完成"并发完成通知，模型报错（比如额度、网络）也一样；现在报错记"上次失败"、中途停下记"上次没做完"，通知里写原因。

## 0.99.3 · 2026-11-22

- **清理旧工具结果时留一段摘要**　采用「保留最近 5 组 + 被清理部分事实摘要」的上下文压缩策略。长会话清理一批旧结果时，先请便宜模型（你设的子 Agent 模型；没设就用当前模型）把这批调用和结果写成一段事实记录——路径、行号、数值、报错、候选答案——放在这批第一条占位里。每批只多一次小调用，用量计入会话；发出去前会给密钥打码。本机模型不做（多一次生成太慢、还要抢本机名额）；失败、超时或被打断就照旧只留提要。不想要可在配置里设 "evictSummary": false。

## 0.99.2 · 2026-11-22

- **长会话再省：清理旧结果的占位文字只在每批第一条写完整说明**　采用「保留最近 5 组 + 精简占位提要」策略，大幅减少长会话重复 token 开销。以前每条被清理的旧工具结果都带约 270 字的同样说明（归档路径 + 取回用法），每次请求都重发；现在同一批只有第一条写全，其余只留提要和 id。100 条清理结果的长会话每次请求少约 6 千 token。Recall 不指定文件时会在会话里所有归档中按 id 查找，重启后也找得到。
- **本机模型更早建议列任务清单**　本机模型做到第 6 步还没列清单就提醒一次（云端模型仍是第 15 步），帮助在长任务中保持清晰进展。

## 0.99.1 · 2026-11-22

- **系统提示继续瘦身：非取证 / 攻防会话再省约 1.6 万字符**　CTF 比赛规则（交 flag 纪律、"赢的规则"、ctf 技能路由，约 7 千字）、31 个 CTF / 取证 / 应急专用技能的清单（约 6 千字），以及 Task 工具里 15 个 CTF 子 Agent 的介绍（约 3 千字），现在只在会话确实是这类活时才加上；平时只留一句提示，按名字照样能用。缓存的静态前缀不变，提示缓存照样命中。
- **停用两个和内置功能重复的 MCP**　Serena（53 个工具，和内置 RepoMap / Grep / Edit 重叠，每次启动从 GitHub 拉代码、还会弹网页面板）和 Playwright（和内置浏览器重叠，每次启动拉 @latest）标为停用，配置保留，随时可在 MCP 页重新打开。

## 0.99.0 · 2026-11-22

- **写代码、日常聊天时每次请求少带约 4 万字符**　以前不管什么会话，每次请求都带上全部取证 / CTF 工具的完整定义（Case、Pcap、Disk、Memory、内置取证 MCP 等），约占工具定义的一半。现在这些工具只在会话确实是取证 / 攻防 / 应急的活时才带上（选了对应领域、话里出现检材或 CTF 线索、或已经用过它们）；其余时候只列名字，模型需要时一键加载，直接调用也照样能跑。子 Agent 不受影响。
- **自动更新：没校验过的安装包不再静默安装**　更新源没提供 SHA-256 时，以前下载完照样静默运行安装包；现在没通过校验的一律不自动装。

## 0.98.0 · 2026-11-22

- **修复：输入很长时整个窗口卡住、打不了字**　输入框每次停顿都会在主进程里匹配一遍「推荐工作流」，其中一条规则在长文本上会严重回溯：6 万字时每按一个键卡 0.7 秒，12 万字时卡 6 秒。现在规则只看开头和结尾的文字，那条规则也改成了线性匹配，50 万字也只要几毫秒；推荐结果和以前一样。

## 0.97.0 · 2026-11-21

- **五方向权威开源 CLI 工具链全景扩容（74 → 83 项，68/83 一键装）**　新增 9 项 2026 标杆级便携单文件工具：编程新增 Difftastic（Rust AST 语法树结构对比）与 Hyperfine（统计学基准测速）；攻防/AppSec 新增 Syft + Grype + Google OSV-Scanner（CycloneDX/SPDX SBOM 与供应链精准 CVE 审计三件套）；取证补全 Eric Zimmerman 黄金五件套（RECmd 注册表 + LECmd 快捷方式）；应急新增 HollowsHunter（Windows 实时内存注入与无文件 Shellcode 狩猎）；日常新增 yq（YAML/TOML/Obsidian 元数据处理器）。
- **上下文预算与 MCP Schema 开销审计面板**　新增 src/context-budget.js 并在「设置 → 编程开发」内置实时注意力预算审计卡片（自动评级 A–D、量化静态提示与外置 MCP Schema 开销、精准定位重型 MCP 并给出 /prune /compact /handoff 建议）。
- **新增 SBOM 与开源供应链安全审计工作流（sbom-supply-chain-audit）**　一键编排 Syft 生成 CycloneDX SBOM → Grype × Google OSV-Scanner × Trivy × Gitleaks 交叉精准扫描 → 生产依赖可达性与误报核验 → 输出组件最小升级方案。

## 0.96.0 / 0.95.0 / 0.94.0 / 0.93.0

- **五方向权威标准深度对齐（OWASP 2026 / ISO 27037 / NIST 800-61r3 × D3FEND / PKM）**　包含 OWASP MCP03 运行时投毒拦截与静态审计面板、ISO/IEC 27037 加密证据保管链（coc_add / coc_verify / coc_report）与二次哈希复验面板、MITRE ATT&CK → D3FEND × CSF 2.0 蓝队对策速查器、agentic-mcp-security-audit 与 daily-grounded-research 工作流，以及导出报告引文溯源统计。
- **独立应急响应（IR / SOC）模块 + 零冗余升级卸载 + Fail-Closed 钩子 + SHA-256 审计账本**　包含 Work 应急模式与 HITL 遏制护栏、8 项蓝队应急 CLI 工具（osquery / Sysinternals / Sigma / Zircolite / Loki / Suricata / Zeek / KAPE）、零冗余镜像升级与零残留彻底卸载、Fail-Closed 钩子与防篡改审计账本、在线自动更新与 Rust solo-accel v2.0.0。
