# JANUS Harness 执行镜像（v2.38.0 · DeepSeek 深度适配）

## 构建与打包

在 `JANUS-public` 根目录执行：

```bash
docker build -f Dockerfile.harness -t janus-harness:2.38.0 .
docker save janus-harness:2.38.0 | gzip -9 > janus-harness-2.38.0.tar.gz
```

平台若支持压缩镜像，直接上传 `janus-harness-2.38.0.tar.gz`。若要求未压缩 tar，执行 `docker save -o janus-harness-2.38.0.tar janus-harness:2.38.0`。

镜像使用 Linux 工具链，内置 DeepSeek Harness 运行时（事件轨迹、Ralph 迭代闭环与 AgentTeam 共享任务 DAG）及常用 Python/GDB/ripgrep/file/7z/jq/tshark 工具链。

## 平台字段参考

优先让镜像自己的 `ENTRYPOINT` 生效，命令覆盖和参数覆盖留空。平台若要求显式填写：

| 字段 | 填写 |
| --- | --- |
| Harness 镜像 | 上传后选择该镜像，或填完整地址，例如 `ghcr.io/你的账号/janus-harness:2.38.0` |
| 启动命令覆盖 | `/opt/janus/harness/run-agent.sh` |
| Args | 留空 |
| 环境变量映射 | 见下表，密钥用平台密钥管理引用 |
| 放行域名 | 只填模型 API 域名（如 `api.deepseek.com`）和任务平台域名。无联网需求时留空 |

## 环境变量

| 变量 | 示例 | 说明 |
| --- | --- | --- |
| `HARNESS_PROVIDER` | `deepseek` | `deepseek`（Messages 协议，推荐）、`deepseek-openai` 或 `openai`，不填时按 API Key 自动选择 |
| `HARNESS_MODEL` | `deepseek-v4-pro` | 覆盖模型名（如 `deepseek-v4-pro` / `deepseek-v4.1-flash` / `deepseek-reasoner` / `deepseek-chat`） |
| `HARNESS_EFFORT` | `high` | `low`、`medium`、`high`、`xhigh`、`max`（DeepSeek Messages 自动映射 `low`/`high`/`max`） |
| `HARNESS_WORK_DOMAIN` | `attack-defense` | 可选，工作域（`attack-defense` / `forensics` / `incident-response` / `programming` / `fusion`） |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com/anthropic` | DeepSeek Messages 接口地址（默认） |
| `DEEPSEEK_OPENAI_BASE_URL` | `https://api.deepseek.com` | DeepSeek OpenAI 兼容接口地址 |
| `DEEPSEEK_MODEL` | `deepseek-v4-pro` | 未填 `HARNESS_MODEL` 时使用 |
| `DEEPSEEK_API_KEY` | 平台密钥引用 | 不写明文进镜像或 GitHub |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容服务地址 |
| `OPENAI_MODEL` | `gpt-5.2` | 未填 `HARNESS_MODEL` 时使用 |
| `OPENAI_API_KEY` | 平台密钥引用 | 不写明文进镜像或 GitHub |
| `HARNESS_PROMPT` | 平台任务文本 | 平台通过环境变量注入任务时使用 |
| `HARNESS_PROMPT_PREFIX` | 自定义任务约束 | 可选，替换默认执行前缀 |
| `MUTEKI_ENABLE` | `1` | 可选，启用外部控制面 handoff 与清单校验 |
| `MUTEKI_BASE_URL` | `http://control:8100` | 可选，控制面地址，工具只探测 `/api/health` |
| `MUTEKI_WORKSPACE` | `/workspace/case` | 可选，共享运行上下文路径 |
| `MUTEKI_RUN_ID` | `case-2026-01` | 可选，固定本次 handoff 的运行 ID |

任务注入顺序是 `HARNESS_PROMPT` → `AGENT_PROMPT` → `TASK_PROMPT` → 标准输入 → 命令行参数。

## 放行域名

```text
api.deepseek.com
api.openai.com
你的任务平台 API 域名
```
