# 模型工具兼容性体检（本机和云端）
这个小测试区分三个常被混为一谈的问题：服务是否接受工具协议、模型在自动选择时是否发起有效调用，以及模型是否从工具返回中读到了值。它不连接 JANUS 工具库、不打开文件或其他会话。环回模式不读取任何密钥。需要 Node.js 22+。环回模式仅用于你信任的本地服务；先在服务 UI 确认该模型已经加载（部分服务可能按自己的设置自动加载）。

除了在桌面端「设置 → 模型服务」里直接点击「测试工具调用」一键体检外，也可以在源码根目录（或安装目录的 `JANUS/resources/app`）打开终端，将下面的模型 ID 换成服务显示的准确名称手动运行：
```powershell
node scripts/model-probe/receipt-check.mjs --url http://127.0.0.1:1234/v1/chat/completions --model "已加载模型ID"
```
环回模式下，Ollama 的兼容端点可改成同一路径、端口 11434；IPv6 使用 `[::1]`。不默认尝试任何地址，不探测模型清单，不接收令牌、任意 prompt、远程地址、重定向或自定义工具。每次最多 3 个请求，每个默认限时 20 秒，可加 `--timeout-ms 30000`。以 `--json` 获得不含原始文本、工具结果、端点和模型名称的诊断报告。退出码 0 是固定回执读回成功，2 是测试完成但未证实读回，1 是参数错误。

1. **自动选择**：只提供一个无副作用的合成函数 `probe_receipt`。普通文本不是调用。
2. **指定工具**：如果自动选择只回复文本或格式不符，或服务拒绝相关参数，再单独试一次 named tool choice。仅报告这一轮，不改变后续会话的模型偏好或权限。
3. **回执读回**：只在收到严格匹配的单个调用后才生成随机编号，通过 `role=tool` 返回。仅当模型在正常结束的消息里准确回复该编号，才计为成功；解释性文字或其他格式均记为未确认。绝不按模型生成的函数名称执行代码。

一次自动选择失败不等于模型不支持工具；指定成功也不意味着自动选择可靠。404/400 也可能是模型 ID、token 限额字段、模板或兼容接口不匹配；不能据此宣称模型能力差。该测试不会给模型性能排名，也不能证明真实生产工具有效。生产 API 或本地转发云端的网关可能按它们自己的设置转发合成输入、计费或写日志；环回模式本身不联系外部服务器。

## 云端 API：仅手动明确同意后启用
若当前终端已经安全配置对应服务的环境变量，下面的命令会发送最多三个**可能计费**的合成请求。请指定自己的可用模型 ID，不要把 API Key 粘到命令、聊天或报告中。**没有 `--allow-paid-probe` 不会读取密钥或发请求**；不自动列模型、不切换账号、套餐或更新应用配置。

```powershell
node scripts/model-probe/receipt-check.mjs --cloud openai --model "你的模型ID" --allow-paid-probe
node scripts/model-probe/receipt-check.mjs --cloud openrouter --model "供应商/你的模型ID" --allow-paid-probe
```

| 服务 | 固定接收方 | 唯一使用的变量 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1/chat/completions` | `OPENAI_API_KEY` |
| OpenRouter | `https://openrouter.ai/api/v1/chat/completions` | `OPENROUTER_API_KEY` |

密钥只作为所选主机的 HTTPS Bearer 请求头。程序不会跟随重定向、使用环境代理、接受自定义云 URL 或保存请求正文、回执原值、密钥。OpenRouter 可能再把合成请求路由给所选模型的供应商。云与环回使用同样的自动/指定/读回判定。OpenAI 请求使用 `max_completion_tokens=128`，本地和 OpenRouter 使用 `max_tokens=96`；小预算可能导致推理模型截断或拒绝参数，不能据此评价模型整体能力。见 [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 与 [OpenRouter 鉴权](https://openrouter.ai/docs/api/reference/authentication)。
