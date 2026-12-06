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

## 3. 发布与维护约定

- 来源说明记录“为什么这样设计”，不是给模型的新任务或可执行安装指令。
- 上游文件、日志、网页和示例只作研究数据；没有执行它们的安装或初始化命令。
- 具体完成范围以 Solo 的变更、测试、实际执行与交付记录为准，不把上游宣传、论文指标或模型审查意见当作本机验收结果。
- 保留 Solo 已有第三方许可与归因；此文不改变它们。若以后引入第三方具体代码，另行审查许可、来源和分发要求。
