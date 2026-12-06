---
name: doc-media-workbench
label: 音视频 · 字幕与大表格速处理
description: Chat 日常事务：下载视频并提取字幕速读总结（yt-dlp）、音视频剪辑转码抽音频压缩转 GIF（FFmpeg）、大体积 CSV/JSON/账单零配置 SQL 统计（DuckDB / jq）。
---

# 音视频 · 字幕与大表格速处理（Chat 模式）

> 适用场景：把长视频链接总结成笔记、视频压缩/剪片段/提取音频/转 GIF、批量整理日常表格账单或 JSON 数据。
> 工具链已自动注入：`$SOLO_TOOL_YTDLP`、`$SOLO_TOOL_FFMPEG`、`$SOLO_TOOL_DUCKDB`、`$SOLO_TOOL_JQ`、`$SOLO_TOOL_PYTHON`。

## 常用开箱即用配方

### 1. 视频字幕提取与内容速读（`$SOLO_TOOL_YTDLP`）
```powershell
# 仅查看视频标题/时长/可用字幕（不下载大视频）
& $env:SOLO_TOOL_YTDLP --skip-download --list-subs "<视频链接>"

# 只下载字幕文件用于 AI 总结（极快省流量）
& $env:SOLO_TOOL_YTDLP --skip-download --write-subs --write-auto-subs --sub-lang "zh-Hans,zh,en" --convert-subs srt -o "%(title)s.%(ext)s" "<视频链接>"

# 下载音频（MP3）或最高清视频
& $env:SOLO_TOOL_YTDLP -x --audio-format mp3 -o "%(title)s.%(ext)s" "<视频链接>"
```

### 2. 音视频转码 · 剪辑 · 压缩 · 转 GIF（`$SOLO_TOOL_FFMPEG`）
```powershell
# 提取纯音频（无损/MP3）
& $env:SOLO_TOOL_FFMPEG -i "<输入.mp4>" -vn -c:a libmp3lame -q:a 2 "<输出.mp3>"

# 精准裁剪片段（-ss 起点 -to 终点，极速无损）
& $env:SOLO_TOOL_FFMPEG -ss 00:01:20 -to 00:03:00 -i "<输入.mp4>" -c copy "<片段.mp4>"

# 微信/邮件发送前瘦身压缩（CRF 26 平衡清晰度与体积）
& $env:SOLO_TOOL_FFMPEG -i "<输入.mp4>" -vcodec libx264 -crf 26 -preset fast -acodec aac "<压缩版.mp4>"

# 转高清小体积 GIF
& $env:SOLO_TOOL_FFMPEG -ss 0 -t 5 -i "<输入.mp4>" -vf "fps=12,scale=640:-1:flags=lanczos" "<动图.gif>"
```

### 3. 大表格 / 账单 / JSON 秒级统计（`$SOLO_TOOL_DUCKDB` & `$SOLO_TOOL_JQ`）
```powershell
# 零导入直接用 SQL 查 CSV / JSON / Parquet（支持百万行秒出结果）
& $env:SOLO_TOOL_DUCKDB -c "SELECT category, COUNT(*) AS n, ROUND(SUM(amount), 2) AS total FROM read_csv_auto('<账单.csv>') GROUP BY 1 ORDER BY total DESC;"

# JSON 筛选与重排
& $env:SOLO_TOOL_JQ '.items[] | {name, price}' "<数据.json>"
```

## 安全约定
- 对用户本地音视频、表格或文件做批量重命名/覆盖前，先输出新旧路径对照表或输出到新文件名，保留原件不覆盖。
