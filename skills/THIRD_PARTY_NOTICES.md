# 内置 Skills 与 MCP 服务器的来源

solo 内置的 Skills（`skills/`）和 MCP 服务器（`mcp/`）改写自下列开源项目。改写内容：翻译为中文、精简篇幅、把工具名和流程换成 solo 的（Task / Skill / Browser / WebSearch 等）、去掉了依赖和遥测。

## obra/superpowers — MIT License

Copyright (c) 2025 Jesse Vincent

用于：systematic-debugging、test-driven-development、verification-before-completion、brainstorming、writing-plans、requesting-code-review、receiving-code-review、dispatching-parallel-agents

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## anthropics/skills — Apache License 2.0

用于：frontend-design、webapp-testing、skill-creator（各目录下附有 LICENSE.txt）。这些文件相对原版有修改（翻译、精简、改用 solo 的工具）。

## modelcontextprotocol/servers — MIT License / Apache License 2.0

Copyright (c) 2024-2025 Model Context Protocol a Series of LF Projects, LLC.

用于：mcp/memory.mjs（memory）、mcp/sequential-thinking.mjs（sequentialthinking）、mcp/sqlite.mjs（参考 servers-archived 的 sqlite）。该项目正在从 MIT 过渡到 Apache-2.0，两种许可都允许修改和再分发；MIT 条款同上方正文，Apache-2.0 全文见 skills/frontend-design/LICENSE.txt。

## upstash/context7 — MIT License

Copyright (c) 2021 Upstash, Inc.

用于：mcp/context7.mjs。许可条款同上方 MIT License 正文。
