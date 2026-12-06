# 第三方组件与许可边界

[项目许可](LICENSE) 仅约束作者有权许可的原创部分。第三方代码、字体、商标和服务不因出现在本项目或截图中而改变权属或许可，也不意味着相关组织认可本项目。

- **Skills 和 MCP**：来源、修改说明、版权与许可见 [原始归因清单](skills/THIRD_PARTY_NOTICES.md)。部分技能另附 [Apache 2.0 正文](skills/frontend-design/LICENSE.txt)。再分发时请保留这些材料。
- **Sapper-v2 离线知识库与方法论适配**：`data/sapper-kb/entries/kb001.json`–`kb056.json` 源自 [`N1nEmAn/sapper-v2`](https://github.com/N1nEmAn/sapper-v2)（MIT License），完整许可正文保留在 [LICENSE-sapper-v2.txt](data/sapper-kb/LICENSE-sapper-v2.txt)；`mcp/sapper-kb*.mjs`、`skills/sapper-commander/SKILL.md`、`src/key-pool.js` 等模块亦基于该项目的 MIT 设计理念进行了纯 Node 重写与适配。
- **内附 SSH 依赖**：保留在 `vendor/node_modules/` 以兼容原有加载路径。分别见 [ssh2](vendor/node_modules/ssh2/LICENSE)、[asn1](vendor/node_modules/asn1/LICENSE)、[bcrypt-pbkdf](vendor/node_modules/bcrypt-pbkdf/LICENSE) 和 [tweetnacl](vendor/node_modules/tweetnacl/LICENSE)。`safer-buffer` 是转用 Node 内置 Buffer 的精简适配，见其 [包声明](vendor/node_modules/safer-buffer/package.json)。
- **运行时及安装依赖**：Electron、Chromium、Node.js、nut.js 及其依赖按各自条款提供。npm 依赖版本和元数据见 [锁文件](package-lock.json)。本源码仓库不捆绑 Electron 可执行文件；如另行分发二进制版本，须另外核对并随附对应版本的许可、版权及其他必要材料。
- **设计参考**：[工程机制来源记录](docs/agent-integration-sources.md) 区分了设计参考与实际引入的代码。
- **外部服务**：模型、API、竞赛平台和外部工具须另行取得使用权限，并遵守其规则。

历史版本或第三方文件如有独立有效授权，本次非商业许可不追溯撤销该授权。
