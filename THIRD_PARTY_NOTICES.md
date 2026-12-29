# 第三方组件与许可边界

[项目许可](LICENSE) 仅约束作者有权许可的原创部分。第三方依赖、字体、商标和服务不因出现在本项目或截图中而改变权属或许可，也不意味着相关组织认可本项目。

- **内附 SSH 运行时依赖**：保留在 `vendor/node_modules/` 以维持原生 SSH 会话兼容，分别遵循 [ssh2](vendor/node_modules/ssh2/LICENSE)、[asn1](vendor/node_modules/asn1/LICENSE)、[bcrypt-pbkdf](vendor/node_modules/bcrypt-pbkdf/LICENSE) 和 [tweetnacl](vendor/node_modules/tweetnacl/LICENSE) 许可；`safer-buffer` 见其 [包声明](vendor/node_modules/safer-buffer/package.json)。
- **Skills 归因清单**：部分内置技能的版权与许可见 [原始归因清单](skills/THIRD_PARTY_NOTICES.md) 及随附许可正文，再分发时请保留这些材料。
- **运行时与安装依赖**：Electron、Chromium、Node.js、nut.js 及其依赖按各自条款提供。npm 依赖版本与元数据见 [锁文件](package-lock.json)。本源码仓库不捆绑 Electron 可执行文件；如另行分发二进制版本，须核对并随附对应版本的许可与版权声明。
- **外部服务**：模型 API、任务平台和外部工具须另行取得使用权限，并遵守各自规则。

历史版本或第三方文件如有独立有效授权，本次非商业许可不追溯撤销该授权。
