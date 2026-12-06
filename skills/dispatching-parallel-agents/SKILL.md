---
name: dispatching-parallel-agents
label: 并行派发子 Agent
description: 有 2 个以上互相独立的任务（多个不相关的测试失败、多个模块要调研、多个方向要检查、“分别看看…”）时使用：每个独立问题派一个子 Agent，在同一条回复里并行进行。Use when facing 2+ independent tasks that can be worked on without shared state.
---

# 并行派发子 Agent

每个子 Agent 有自己独立的上下文，只拿到你给它的说明。几个子 Agent 同时工作，比你一个个顺序处理快得多，也能让主对话保持干净。

## 什么时候用

- 3 个测试文件因为不同原因失败；
- 要同时了解前端、后端、数据库三块代码；
- 要从正确性、安全、性能几个角度检查同一批改动；
- 每个问题不需要其他问题的上下文就能独立处理。

## 什么时候不要用

- 问题之间有关联（修好一个可能顺带修好其他的）——先一起调查；
- 需要了解整个系统的状态才能判断；
- 几个子 Agent 会改**同一个文件**——会互相覆盖，改成按顺序做。

## 做法

1. **按问题领域分组**：例如“A 文件的测试：权限流程”“B 文件的测试：批量完成”“C 文件的测试：中断处理”。
2. **给每个子 Agent 写完整的任务说明**（它看不到这段对话）：
   - 目标：要解决 / 要回答什么；
   - 范围：相关文件路径、模块、要运行的命令；
   - 约束：只能改哪些文件 / 只读不改；不要改其他测试；
   - 交回什么：根本原因 + 改了什么 + 验证结果，或者调研结论 + `文件:行号` 证据。
3. **选合适的子 Agent 类型**：调研用 `explore`，独立的修改用 `worker`，审查用 `reviewer`，写测试用 `tester`。
4. **在同一条回复里发出所有 Task 调用**，它们会同时运行。
5. **汇总**：读完所有报告，检查有没有冲突（两个子 Agent 改了同一处？），用 `git diff` 看实际改动，再跑完整的测试集确认（参考 `verification-before-completion`）。

## 示例

```
三个测试文件失败，原因各不相同，互相独立。我并行派三个子 Agent：
- Task(worker)：修 test/auth.test.ts 里的 2 个失败（权限检查），只改 src/auth/
- Task(worker)：修 test/batch.test.ts 里的超时（批处理），只改 src/batch/
- Task(worker)：修 test/abort.test.ts（中断处理），只改 src/runner/abort.ts
每个都要报告根本原因、修改内容和测试结果。
```

（改写自 obra/superpowers 的 dispatching-parallel-agents，MIT License）
