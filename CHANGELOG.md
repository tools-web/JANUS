# 版本说明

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
  - 以前文件里只要有一个 CRLF，Edit / Write 写回时就把整份文件的换行全部改成 CRLF。Windows 上改过一行的 `patch.sh`、粘进一段 Windows 文本的配置，改一行整份就变了，必须是 LF 的 shell 脚本因此报 `$'': command not found`，diff 也成了整文件改动；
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
