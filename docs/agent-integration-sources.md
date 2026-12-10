# Solo 0.62：Agent 工程机制的研究来源与独立实现

研究日期：2026-11-13。以下来源是设计研究对象，不是安装清单，也不是产品效果保证。Solo 沿用自身工作流、会话、权限和界面；没有引入两仓的代码、完整提示词、运行时依赖或安装脚本。

## 1. WorldFlowAI/everything-claude-code

- 主源：[指定 WorldFlowAI fork](https://github.com/worldflowai/everything-claude-code)。固定提交：[432485ba6b92c14fb357276a98957f348bcff9ee](https://github.com/WorldFlowAI/everything-claude-code/commit/432485ba6b92c14fb357276a98957f348bcff9ee)。没有将研究对象替换为 README 安装命令中的 affaan-m 上游。
- 参考机制：[分阶段验证说明](https://github.com/worldflowai/everything-claude-code/blob/432485ba6b92c14fb357276a98957f348bcff9ee/commands/verify.md)、[小步失败修复](https://github.com/worldflowai/everything-claude-code/blob/432485ba6b92c14fb357276a98957f348bcff9ee/commands/build-fix.md)、[交接规范](https://github.com/worldflowai/everything-claude-code/blob/432485ba6b92c14fb357276a98957f348bcff9ee/commands/orchestrate.md)。这些主要是 Markdown 工作方式，不是可直接移植的确定性执行引擎。
- Solo 原创适配：“验证驱动修改”使用现有原生步骤，先只读规划与用户确认，最小实现后真正运行检查命令，有限修复；独立审查后再次运行同一命令。检查失败不能用模型文字覆盖。没有批量安装 hooks，没有强制切换模型，没有改变原权限。
- 边界：两道命令检查只证明该命令实际观察的范围；不等于自动证明测试曾处于 RED，不保证所有功能正确，也不证明构建、部署或网络校验完成。命令在所选项目执行，不是沙箱。
- 审查与总结通过显式选择的步骤回执变量取得脱敏、有界 JSON，而不是把原始输出作为新指令或附件展开。它们是不可信历史执行数据，不是新授权，不证明后续工作树状态；未取得回执不能视为已验证。脱敏只覆盖已识别格式，不保证任意自由文本完全无秘密。
- 许可与归因记录：固定 README 与插件元数据声明 MIT，作者元数据为 Affaan Mustafa，fork 为 WorldFlowAI；该固定 tree 未发现完整 LICENSE/COPYING/NOTICE 文件。本版仅借鉴工程思路，未复制其脚本或提示词。未来若复制具体内容，应先核实该版本许可及版权通知，保留所需归因，不从另一仓库默认为其补全许可。

## 2. FishCodeTech/muteki

- 主源：[FishCodeTech/muteki](https://github.com/FishCodeTech/muteki)。固定提交：[3b8fd7abe4ee5ea10cad09d9fb9c45165c358b73](https://github.com/FishCodeTech/muteki/commit/3b8fd7abe4ee5ea10cad09d9fb9c45165c358b73)。固定许可：[GNU AGPL v3](https://github.com/FishCodeTech/muteki/blob/3b8fd7abe4ee5ea10cad09d9fb9c45165c358b73/LICENSE)。
- 参考机制：[事件持久化与发布顺序](https://github.com/FishCodeTech/muteki/blob/3b8fd7abe4ee5ea10cad09d9fb9c45165c358b73/muteki/core/event_bus.py)、[运行恢复元数据](https://github.com/FishCodeTech/muteki/blob/3b8fd7abe4ee5ea10cad09d9fb9c45165c358b73/apps/web/run_recovery.py)、[产物完整性](https://github.com/FishCodeTech/muteki/blob/3b8fd7abe4ee5ea10cad09d9fb9c45165c358b73/muteki/src/artifacts.py)。
- Solo 原创适配方向：将命令执行观察、保存的工作流状态、恢复上下文和对用户的报告明确区分；使用自身 JavaScript、既有会话原子保存及原生流程入口，增加有界、脱敏的执行回执与恢复说明，不复制上游 AGPL 代码或提示词。
- 边界：历史回执不是重新执行、自动授权或当前工作树验证。未实现跨机器完整 Worker 恢复，不声称全局 exactly-once、持久数据库事务、系统沙箱或上游 benchmark 效果。本版不引入自动攻击、远程部署、凭据迁移或后台常驻服务。

## 3. moyunseclab/Gatyusha（v2.6.74 干净室设计研究）

- 主源：[moyunseclab/Gatyusha](https://github.com/moyunseclab/Gatyusha)。固定提交：[0c7542ed2683fae3fde0f2c4d43c00775b57c4d1](https://github.com/moyunseclab/Gatyusha/commit/0c7542ed2683fae3fde0f2c4d43c00775b57c4d1)。固定许可：**GNU AGPL v3.0 only**。
- 严格许可与隐私边界：**未读取、未复制上游任何 AGPL 源码、提示词、Dockerfile、数据库迁移或前端组件**，也**未引入**上游 README 所述的任务数据回传/遥测接口（`gatyusha.vackbot.com`）。所有实现均为 JANUS 自研的纯 Node 零依赖 ESM 代码，保持 100% 本地离线运行。
- 参考公开架构思想（仅来源于上游 README 架构概述）：
  1. 可修订的版本化证据图与能力依赖（事实 revisions 保留原记录、修订沿依赖级联标记 `needsRecheck`、能力失效阻塞排队意图）；
  2. 多视角规划（常规探索 `explore` / 业务逻辑 `bizlogic` / 反向假设 `counter`）与共享执行队列；
  3. 探索价值 vs 执行成本的可解释启发式评分（评分元数据与业务观察事实严格分离，不自动作为新证据唤醒循环，不代表漏洞概率）；
  4. 发现与独立复核闭环（复核意图独立于发现意图、禁止原发现自证、`verified` 必须引用新鲜的基线 + 证明 + 负对照三元组事实）；
  5. 有来源、适用条件与撤回机制的跨任务经验复用（用户知识库条目 `ukb*` 的 `candidate / active / caution / retracted` 生命周期与上游证据失效撤回）。
- JANUS 原创落点：`src/reasoning-engine.js`、`mcp/sapper-kb-lib.mjs`、`mcp/sapper-kb.mjs`、`src/agents.js`（`bizlogic` / `counter`）、`skills/reasoning-verify/SKILL.md` 及桌面端「推理验证与调度」面板。

## 4. v2.6.79 前沿开源 Agent 框架与 2026 研究论文融合记录（2026-12-07）

以下均为 **MIT 许可开源项目**或公开 **arXiv 学术论文**的架构思想吸收，全部以 JANUS 原创零依赖 ESM 代码独立实现，未引入外部运行时依赖或第三方遥测：

- **[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)（DSH `dsh-v0.2.3-alpha.4`，MIT，固定提交 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`，2026-12-05）**：
  - 参考机制：子 Agent 结算错误码/HTTP 状态传播、嵌套 `Error.cause` 与取消原因规范化（消除 `[object Object]`）、无效工具参数 JSON（HTTP 400）自动重试、切换至小窗模型后首轮超限借用上一大窗模型生成 `/compact` 摘要、`packages/guard/repeat-tool-reminder` 升级提醒、`packages/deliverables` 确定性交付物追踪、斜杠命令子序列与跨语言模糊检索（如 `/cpt` → `/compact`）、工作区菜单一键归档全部会话、重启后中断会话发现。
  - JANUS 落点：`src/providers/common.js`、`src/agent.js`、`src/context.js`、`src/session.js`、`src/deliverables.js`、`desktop/renderer/src/command-fuzzy.js`、`desktop/renderer/src/composer.js`、`desktop/renderer/src/sidebar.js`、`desktop/renderer/src/main.js`。
- **[affaan-m/ECC](https://github.com/affaan-m/ECC)（MIT，2026-12-07）**：
  - 参考机制：置信度驱动的程序性本能记忆（Instincts）与 `/dream` 晋升清理循环；`AgentShield` 一体化安全姿态静态审计（MCP + Hooks + Skills）。
  - JANUS 落点：`src/automem.js`（`instincts.json`）、`src/mcp-security.js`（`auditAgentShield`、`checkMcpToolPinDrift`）、`src/mcp.js`、`src/tools/agent-doctor.js`。
- **[garrytan/gstack](https://github.com/garrytan/gstack)（MIT，2026-12-07）**：
  - 参考机制：破坏性命令护栏（覆盖 `TRUNCATE` / 无 `WHERE` `DELETE`、Redis `FLUSHALL/FLUSHDB`、`git branch -D` / `restore .`、`docker prune -a`、`kubectl delete`、`terraform/pulumi destroy`、`aws s3 rm --recursive`、`gh repo delete`、`Clear-Disk` / `Stop-Computer`），并结合 `NON_SQL_CLIENT_HEADS` 避免误拦授权 Web/CTF 探测命令。
  - JANUS 落点：`src/permissions.js`。
- **[bytedance/deer-flow](https://github.com/bytedance/deer-flow)（MIT，2026-12-07）**：
  - 参考机制：长程任务终态产物清单化与可核验路径交付（配合 `src/deliverables.js` 磁盘存在性核对）。
- **2026 学术研究**：
  - *Memory in the Age of AI Agents*（`arXiv:2512.13564`）与 *A Survey of Agent Memory in the Second Half*（`arXiv:2602.06052`）：将记忆建模为动态写入-衰减-强化-召回闭环；
  - *ToolMem* / *Hindsight*（retain-recall-reflect）：零模型开销的「工具失败 → 成功恢复」规则提炼（`extractInstinctFromRecovery`）；
  - *CompAct-Bench* / *ARCBench*（2026）：跨模型切换压缩抗卡死与状态保真。

## 5. v2.8.0 CyberRadix（Cairn v2）架构分析与双层抗 AI 渗透防御研究记录（2026-12-08）

- **参考来源**：公开技术文章 *《Cairn v2 再度登顶 TsecBench，AI 攻击势不可挡，面对 Cairn 与 ARTEX 的攻势，企业该如何重筑防线？》*（作者 l3yx / 起零衍迹实验室，2026-12-07），以及文中提及的公开概念 Cloudflare AI Labyrinth、Honeyval（`arXiv:2605.29963`）与蜜罐延迟感知研究（`arXiv:2609.08093`）。
- **干净室与安全边界**：**未复制任何闭源或外部仓库代码**（CyberRadix 本身未公开实现细节）；所有模块均为 JANUS 原创纯 Node 零依赖 ESM 实现，仅面向**授权安全评估与企业防御加固**，不提供未授权攻击自动化或公网流量中继：
  1. **FGS 控制论三项根基修补**（`src/fgs.js`、`src/tools/fgs.js`、`src/fgs-runner.js`、`desktop/renderer/src/exploration-panel.js`）：
     - **条件化事实（`scope`）与宽泛否定告警**：防止将单身份 `401/403/405` 压缩为「接口无法访问」导致后续误剪枝；
     - **达成型（∃ `reach`）vs 覆盖型（∀ `coverage` · Active SLAM）**：引入显式暴露面前沿（`frontier.register` / `frontier.update`），区分 `blocked_partial` 与已闭合状态，并在事件溯源状态机层对 `run.propose` 实施 `minCoverageRatio` 硬停机闸门；
     - **低开销局部/增量视野快照（`fgsScopedSnapshot`）**：削减长任务中重复读入整张共享黑板图的 Token 与认知膨胀。
  2. **第一层防线 · 前置欺骗防御**（`src/deception-proxy.js`）：声明式 `endpoints` / `transforms`（YAML/JSON），离线路由扫描生成策略、线上零 LLM 推理亚毫秒确定性执行、严格限定本机回环地址试跑、Nginx `sub_filter` 导出，以及基于跃迁耗时/链深/多态变种的可解释会话行为画像（不依赖易伪造 IP/UA）。
  3. **第二层防线 · 主动自适应 WAF 闭环**（`src/adaptive-waf.js`）：从真实绕过 HTTP 样本合成按端点/参数收敛的最小虚拟补丁（带 ReDoS 护栏与双重 URL 解码规范化）、**严格 `0.00%` 误报影子模式回放闸门**、多轮收敛状态机、独立变种交叉验证记录与 ModSecurity v2/v3 独立 `SecRule` 导出（并可串联至本机欺骗代理）。
  4. **桌面工作台与专项技能**：`desktop/renderer/src/defense-lab-modal.js`（`/defense` 三标签弹窗）与 `skills/cyber-dual-defense/SKILL.md`。
- **边界声明**：文中引用的 TsecBench 分数、Token 降幅、DVWA/Juice Shop 实验指标均属原作者公开报告数据，不作为 JANUS 本机效果保证；本机回环代理仅用于开发/演练验证，生产部署需经运维评审后导出至 Nginx / ModSecurity 网关执行。

## 6. v2.9.0 Basalt 本地模型引擎对接记录（2026-12-08）

- **对接契约**：[jesdga95/basalt](https://github.com/jesdga95/basalt)（`v0.7.x` 本地推理服务 `/health`、`/v1/models`、`/v1/chat/completions`）与 [cdsama/BasaltLauncher](https://github.com/cdsama/BasaltLauncher)（`0.1.x` 用户配置目录只读发现 `launcher.json` / `basalt-config.json`）。
- **实现边界**：未复制 Basalt 引擎或启动器源码，不打包权重、不下载模型、不读取 `service-key.bin` 等私钥文件、不修改用户原配置文件；启动器严格仅绑定本机回环地址，停止操作仅终止由 JANUS 自启的子进程 PID。
- **单模型约束**：Basalt 仅作为与 Strata / Ollama / LM Studio 同级的本地主模型服务（`integration: 'basalt'`），**不新增任何子 Agent**，且运行时强制关闭 `Task` 工具与子 Agent 委派（同时通过 `x-session-id` + `x-session-conversations: 1` 固定单槽 KV 缓存亲和）。

## 7. v2.11.0 2026 Agent 运行时前沿机制融合记录（2026-12-10）

- **参考来源**（纯公开文章与开源思路的干净室实现，**未复制任何外部仓库代码**）：
  1. **同题多路 / 多模型并行竞速与首旗取消**（`src/race-coordinator.js`、`src/tools/agent.js`、`src/runtime.js`、`src/agent.js`）：受公开开源 CTF 框架 [verialabs/ctf-agent](https://github.com/verialabs/ctf-agent)（BSidesSF 2026 多模型并发竞速实践）启发。为 `Task` 增加可选 `race_group`、`win_on`（`flag` / `first_done`）与云端 `model` 覆写参数；任一轨道在工具输出或回复中率先命中非占位符 Flag（或率先完成）即自动广播 `abort('race-won')` 中止同组其余轨道，被取消轨道返回 `isError: false` 不触发失败连击重试；主模型为本机单槽引擎（含 Basalt / Strata / Ollama）时严格忽略 `model` 覆写并禁止切往本机服务竞速。
  2. **Prompt Cache 倒金字塔断层诊断与 TTL 过期空闲微压缩**（`src/prompt-cache-guard.js`、`src/providers/anthropic.js`、`src/config.js`、`src/agent.js`、`desktop/renderer/src/context-hud-modal.js`）：参考 Anthropic *Lessons from Building Claude Code: Prompt Caching*（2026）与 Claude Code cache-break 诊断 / TTL 管理经验。对 `model`、`effort`、`systemBase`、`tools`（逐工具增删改名）、`systemSuffix`、`message prefix` 与 `TTL` 计算 12 位 SHA-256 摘要（零原文留存），命中率塌陷 ≥50% 时记录精确中文归因并展示在 `/context` 体检弹窗；当云端会话闲置超过 `promptCacheTtl`（默认 `5m`，可选 `'1h'` 并在兼容代理 400/422 时自动回退 `{ type: 'ephemeral' }`）时，趁缓存自然过期执行零 LLM 免费 `microcompact()`。
  3. **跨压缩死路经验去重账本**（`src/dead-end-memory.js`、`src/context.js`、`src/agent.js`）：参考 2026 自主攻防与长程 Agent 记忆研究（如 *PentestCode*、`Manus` 上下文工程实践与双记忆失败缓冲思路），并延续 `v2.8.0` 条件化事实教训——严格保留 HTTP 方法与鉴权存在标签（`[auth]` / `[no-auth]`），仅在同条件重复失败 ≥2 次时向尾部 `tool_result` 追加 1 行提醒（零前缀缓存击穿），跨全量压缩写入 `<dead-end-ledger>`，并在派生竞速 / CTF 子 Agent 时透传最近已知死路简报。
  4. **超长工具输出中间高信号摘录**（`src/spill.js`）：参考 2026 Harness 上下文卸载最佳实践；在头尾截断超长输出时零成本扫描被折叠的中间段，保真摘录最多 12 行高信号命中（Flag 优先，其次编译/测试报错与 `[+]` / `vulnerable` 命中行），完整原文仍落盘可 `Read` / `Grep` 回查。
- **边界声明**：上游文章或项目提及的赛事名次、成本倍率与命中率指标均属公开背景说明，不作为 JANUS 在具体模型或环境上的效果保证。

## 8. v2.12.0 终端输出折叠、`/skill-doctor`、`StopFailure` Hook 与竞速入口完善（2026-12-10）

- **参考来源**（纯 Node 零依赖干净室原创实现，**未复制任何外部仓库代码**）：
  1. **终端输出确定性去噪折叠**（`src/output-fold.js`、`src/agent.js`）：受开源项目 [rtk-ai/rtk](https://github.com/rtk-ai/rtk)（Rust Token Killer）与 2026 CLI output folding 实践启发。仅作用于回传给模型的冗长 Shell `tool_result`（界面保留完整原文，短于 1,600 字符或节省不足 20%/400 字符时逐字节透传），自动绕过 `cat`/`xxd`/`strings`/`objdump`/`git diff` 等精确查看命令；归并 `\r` 进度条、折叠重复/进度刷新行及连续 ≥6 行测试通过/包管理器下载编译刷屏，永不折叠 Flag、报错、Traceback、`[+]`/`[!]`/`VULNERABLE` 或 nmap `open` 端口行，节省统计接入 `/context` 体检弹窗。
  2. **`StopFailure` 生命周期 Hook & `/skill-doctor` 静态技能体检**（`src/hooks.js`、`src/agent.js`、`src/skill-doctor.js`、`desktop/renderer/src/context-hud-modal.js`、`composer.js`、`main.js`）：参考 Claude Code `v2.1.x` 公开更新要点。`HOOK_EVENTS` 新增 `StopFailure`（按 `error_category` 匹配，仅在非用户中止的回合异常结束时只读触发、永不二次抛错）；`/skill-doctor` 只读静态扫描全部 `SKILL.md` 的 frontmatter、重名遮蔽、常驻 `description` Token 占用、相对伴生文件断链与外部技能可疑指令特征。
  3. **竞速与缓存 TTL 产品化入口**（`src/workflow.js`、`desktop/renderer/src/composer.js`、`main.js`、`settings.js`、`desktop/main/services.js`）：为 `parallel` 工作流步骤新增可选 `race: 'flag' | 'first_done'` 字段并在内置 `team`（四路并行夺旗）启用 `race: 'flag'`；聊天输入栏新增 `/race <目标>` 一键发起 `race_group` 并行竞速；Anthropic 模型设置表单新增 `Prompt Cache TTL`（默认 / `5m` / `1h`）可视化下拉选择。
- **边界声明**：上游项目提及的 60%–90% Token 降幅属于作者针对特定开发命令集的公开统计，实际折叠比例取决于命令输出重复度与噪声占比。

## 9. v2.13.0 Java 白盒证据审计架构干净室融合记录（2026-12-10）

- **参考来源**：[Gary-yang1/Corvus](https://github.com/Gary-yang1/Corvus)（`v0.5.0`，Python，仅参阅公开 `README.md` 架构概览）。
- **严格许可与干净室边界**：截至研究日期（2026-12-10），上游仓库在 GitHub API 与 `pyproject.toml` 中均**未声明明确 SPDX 开源许可证 / LICENSE 文件**。因此本版严格执行 100% 干净室原创实现：**未读取、未复制上游任何 `.py` 源码、规则正则表、系统提示词或 `skills/*.md` 文本**，全部能力均以 JANUS 自研零依赖 Node.js/ESM 代码独立编写。
- **吸收的公开架构思想与 JANUS 原创落点**：
  1. **零编译 Java / Spring / MyBatis 源码索引与 15 类安全预筛**（`src/java-audit-index.js`）：纯静态扫描无需运行 `mvn` / `gradle`；支持薄 Servlet `doGet -> doPost` 委派折叠去重、MyBatis XML `${}` 与安全参数绑定 `#{}` 关联、`pom.xml` / `build.gradle` 高危依赖 × `import` 代码可达性关联、框架敏感配置暴露检查、`queryJavaCallTrace` 调用链查询、文件 SHA-256 增量比对（`diffJavaFileHashes`）以及只读本机多 JDK 发现（`discoverJdks`，不启子进程、不改环境变量）。
  2. **证据锚点、Gap 硬门禁、去偏盲审与离线报告账本**（`src/java-audit-ledger.js`）：每工作区原子持久化于 `.janus-java-audit/audit-state.json`；`verifyEvidenceAnchor` 校验相对路径（阻断目录穿越）、逐字片段引用与标准化 SHA-256 摘要；严格模式强制非空 `toolCallId` 来源追溯与至少 1 条核验锚点；存在未闭合 `Gap` 的假设锁定为 `partial`，硬门禁阻断直接标记 `confirmed`，直至全部 `Gap` 附原因解决/豁免；`buildBlindChallengePrompt` 剥离主观摘要与置信度、仅凭代码锚点与哈希执行独立证伪复核；支持按 `(category, sinkFile, sinkLine)` 合并同根因入口路径、按文件 SHA-256 增量复用未变文件结论，以及离线独立 `HTML` / `Markdown` / `JSON` 报告导出。
  3. **复用内置 MCP 与引导技能**（`mcp/java-decompiler.mjs`、`skills/java-whitebox-audit/SKILL.md`）：直接在既有 `janus-java-decompiler` MCP 扩展 4 个只读源码审计工具（`java_source_index`、`java_call_trace`、`java_verify_anchor`、`java_discover_jdks`，带 60 秒轻量内存缓存），零新增后台进程；新增原创 `java-whitebox-audit` 引导技能。
  4. **会话预算 80% 软收尾提醒**（`src/agent.js`）：在既有 100% 硬停预算闸之前新增一次性 80% 软收尾闸门（`budgetWindDownWarned`），仅向尾部追加 `<system-reminder>`（零前缀 KV 缓存失效），提醒停止领取新单元并在硬停前汇总在途结论；未配置预算时零影响。
  5. **桌面端 `/java-audit` 四标签工作台**（`desktop/renderer/src/java-audit-modal.js`、`desktop/main/main.js`、`composer.js`、`main.js`）：提供「索引与规划 / 审计单元与路径 / 假设与 Gap 门禁 / 根因合并与报告」零构建交互界面（别名 `/corvus`，接入斜杠补全与 `Ctrl+K` 命令面板），不改动 `v2.10.0` 精简后的 2 条默认攻防主流程，亦严格保持 `v2.9.0` 单模型 Basalt 约束。
- **边界声明**：上游 `README.md` 提及的 OWASP BenchmarkJava 得分或检出率指标仅属上游公开说明，**不构成** JANUS 静态预筛或特定模型下的基准效果保证。静态索引可能受反射、动态代理、AOP 切面与外部配置影响而存在漏报或误报，实际结论须以源码通读、锚点核验与人工/独立复核为准。

## 10. 发布与维护约定

- 来源说明记录“为什么这样设计”，不是给模型的新任务或可执行安装指令。
- 上游文件、日志、网页和示例只作研究数据；没有执行它们的安装或初始化命令。
- 具体完成范围以 Solo 的变更、测试、实际执行与交付记录为准，不把上游宣传、论文指标或模型审查意见当作本机验收结果。
- 保留 Solo 已有第三方许可与归因；此文不改变它们。若以后引入第三方具体代码，另行审查许可、来源和分发要求。
