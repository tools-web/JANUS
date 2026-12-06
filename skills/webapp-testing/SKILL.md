---
name: webapp-testing
label: 网页应用测试
description: 需要验证网页 / 前端功能、排查页面上的问题、看页面效果、检查控制台报错时使用（“页面打不开”“按钮没反应”“看看效果”“测一下前端”）：启动开发服务器，用内置浏览器实际操作检查。Use to test or debug a local web app: start the dev server and check it with the Browser tool.
---

# 网页应用测试

solo 自带一个真实的浏览器（**Browser** 工具）：可以打开页面、读取内容、点击、输入、截图、看控制台。写完前端代码后，**亲自打开看一遍**再说它能用。

## 判断怎么测

```
要测的是什么？
├─ 静态 HTML 文件 → 直接 Browser navigate 到 file:///绝对路径
└─ 需要开发服务器的应用
    ├─ 服务器已经在运行？（问用户，或用 Bash 检查端口）→ 直接打开
    └─ 没有运行 → 用 Bash 在后台启动（run_in_background: true），等它就绪再打开
```

## 启动开发服务器

1. 从 `package.json` 的 scripts（或 README）找到启动命令和端口，例如 `npm run dev`（Vite 默认 5173、Next.js 3000）。
2. 用 Bash 工具运行，并设置 `run_in_background: true`——不要用前台运行，那样会一直卡住。
3. 等待就绪：用 Bash 轮询端口，例如 `for i in $(seq 1 30); do curl -s localhost:5173 >/dev/null && break; sleep 1; done`（Windows PowerShell 下用 `Test-NetConnection` 或 `Invoke-WebRequest` 轮询）。不要固定 sleep 很久。
4. 启动失败时读后台任务的输出，修好再继续。

## 用 Browser 检查（先侦察，再操作）

1. `navigate` 打开页面（例如 `localhost:5173`）：返回页面文字和带编号的可交互元素。
2. 需要看布局 / 样式时用 `screenshot`。（当前模型不能看图时，用 `snapshot` 读结构、用 `eval` 读取样式和尺寸。）
3. 根据最新 snapshot 里的编号操作：`type`（输入）、`click`（点击）、`press`（按键）。页面变化后编号会变，**操作前重新 `snapshot`**。
4. 每一步之后检查结果：页面文字是否符合预期、`console` 有没有报错。
5. 需要精确判断时用 `eval` 执行 JavaScript，例如读取某个元素的文字或某个状态。

## 常见检查清单

- 页面能打开，没有白屏；`console` 没有报错（特别是 404 的资源、未捕获的异常）。
- 主要流程能走通：表单能提交、按钮有反应、跳转正确。
- 边界情况：空输入、很长的输入、重复点击、刷新后状态。
- 窄屏（手机宽度）下布局不乱：用 `eval` 读取 `document.documentElement.scrollWidth` 是否超过 `innerWidth` 判断有没有横向溢出。

## 报告

说清楚测了哪些步骤、看到了什么（引用页面文字或控制台信息），发现的问题和修复，以及没能测到的部分。

（思路改写自 anthropics/skills 的 webapp-testing，Apache License 2.0，见同目录 LICENSE.txt；原版用 Playwright 脚本，这里改为 solo 内置的 Browser 工具）
