---
name: requesting-code-review
label: 请求代码审查
description: 完成一个较大的功能或修复、准备提交或合并之前、或者用户说“审查 / review / 检查一下改动”时使用：派 reviewer 子 Agent 用全新的视角审查改动。Use after finishing significant work, before committing/merging, or when asked to review changes.
---

# 请求代码审查

让 **reviewer 子 Agent** 审查你的改动：它看不到你的思路和这段对话，只看结果，所以能发现你自己忽略的问题。

## 什么时候

- 必须：完成一个较大的功能后；合并 / 提交之前（用户要求提交时）。
- 值得：卡住时（换个视角）、重构之前（了解现状）、修了一个复杂的 bug 之后。

## 怎么做

1. 确定审查范围：
   - 未提交的改动：`git status`、`git diff --stat`；
   - 已提交的：`git log --oneline -5`，确定起止提交（例如 `HEAD~3..HEAD`）。
2. 用 **Task** 工具派 `reviewer` 子 Agent，prompt 里写清楚（它看不到这段对话）：
   - 做了什么、为什么（一两句话）；
   - 需求 / 计划在哪里（文件路径或直接写要点）；
   - 审查范围（哪些文件、哪个 git 范围、用什么命令看 diff）；
   - 重点关注什么（正确性、安全、边界情况、性能、和现有代码风格是否一致）；
   - 要求按严重程度分级报告：严重 / 中等 / 轻微，每条带 `文件:行号` 和修改建议。
3. 改动范围大、关注点多时，可以在**同一条回复里**派 2~3 个 reviewer，分别审查不同方面（例如一个看正确性，一个看安全），并行进行。

## 收到审查结果后

- **严重**问题：马上修。
- **中等**问题：继续下一步之前修好。
- **轻微**问题：记下来，告诉用户，由用户决定。
- 审查意见不对时，用技术理由说明为什么（参考 `receiving-code-review`），不要盲目照改。
- 修完后重新跑测试；改动大时再审查一次。

## 示例 prompt

```
审查 src/auth/ 下未提交的改动（运行 git diff -- src/auth 查看）。
背景：给登录接口加了“记住我”功能，token 有效期从 1 天改成 30 天可选。需求见 docs/plans/remember-me.md。
重点：token 过期处理、cookie 安全属性（httpOnly/secure/sameSite）、旧 token 兼容。
按 严重/中等/轻微 列出问题，每条附 文件:行号 和具体修改建议；没有问题就直说。不要修改文件。
```

（改写自 obra/superpowers 的 requesting-code-review，MIT License）
