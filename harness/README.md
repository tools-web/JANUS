# JANUS Harness 参赛镜像（v2.36.0）

## 构建与打包

在 `JANUS-public` 根目录执行：

```bash
docker build -f Dockerfile.harness -t janus-harness:2.36.0 .
docker save janus-harness:2.36.0 | gzip -9 > janus-harness-2.36.0.tar.gz
```

平台若支持压缩镜像，直接上传 `janus-harness-2.36.0.tar.gz`。若要求未压缩 tar，执行 `docker save -o janus-harness-2.36.0.tar janus-harness:2.36.0`。

镜像使用 Linux 工具链。Windows 的 WSL 和桌面操控属于本机版 JANUS，容器内使用 Python、GDB、ripgrep、file、7z、jq、tshark 等工具。

## 平台字段参考

优先让镜像自己的 `ENTRYPOINT` 生效，命令覆盖和参数覆盖留空。平台若要求显式填写：

| 字段 | 填写 |
| --- | --- |
| Harness 镜像 | 上传后选择该镜像，或填完整地址，例如 `ghcr.io/你的账号/janus-harness:2.36.0` |
| 启动命令覆盖 | `/opt/janus/harness/run-agent.sh` |
| Args | 留空 |
| 环境变量映射 | 见下表，密钥用平台密钥管理引用 |
| 放行域名 | 只填模型 API 域名和比赛平台 API 域名。无联网需求时留空 |

如果必须使用 `Command` / `Args` 两个多行框：

```text
Command
/bin/sh
-c
exec /opt/janus/harness/run-agent.sh

Args
留空
```

## 环境变量

| 变量 | 示例 | 说明 |
| --- | --- | --- |
| `HARNESS_PROVIDER` | `openai` | `openai` 或 `claude`，不填时按 API Key 自动选择 |
| `HARNESS_MODEL` | `gpt-5.2` | 覆盖模型名 |
| `HARNESS_EFFORT` | `high` | `low`、`medium`、`high`、`xhigh`、`max` |
| `HARNESS_WORK_DOMAIN` | `attack-defense` | 可选，工作域（`attack-defense` / `forensics` / `incident-response` / `programming` / `fusion`） |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容服务地址 |
| `OPENAI_MODEL` | `gpt-5.2` | 未填 `HARNESS_MODEL` 时使用 |
| `OPENAI_API_KEY` | 平台密钥引用 | 不写明文进镜像或 GitHub |
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com` | Anthropic 兼容服务地址 |
| `ANTHROPIC_MODEL` | `claude-sonnet-4-5` | 未填 `HARNESS_MODEL` 时使用 |
| `ANTHROPIC_API_KEY` | 平台密钥引用 | 不写明文进镜像或 GitHub |
| `HARNESS_PROMPT` | 平台题目文本 | 平台通过环境变量注入题目时使用 |
| `HARNESS_PROMPT_PREFIX` | 自定义竞赛约束 | 可选，替换默认竞赛前缀 |
| `MUTEKI_ENABLE` | `1` | 可选，启用 MutekiBridge handoff 与清单校验 |
| `MUTEKI_BASE_URL` | `http://muteki:8100` | 可选，Muteki 控制面地址，工具只探测 `/api/health` |
| `MUTEKI_WORKSPACE` | `/workspace/case` | 可选，共享运行上下文路径 |
| `MUTEKI_RUN_ID` | `case-2026-01` | 可选，固定本次 handoff 的运行 ID |

题目注入顺序是 `HARNESS_PROMPT` → `AGENT_PROMPT` → `TASK_PROMPT` → 标准输入 → 命令行参数。没有注入时会进入默认 CTF/AWD 提示。

## 放行域名

按实际模型服务填写。常见值：

```text
api.openai.com
api.anthropic.com
你的比赛平台 API 域名
```

不要把 `localhost`、`127.0.0.1` 或 Windows 主机代理地址填进容器放行域名，除非平台明确提供容器到该地址的网络映射。
