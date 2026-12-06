---
name: sigma-yara-hunting
label: Sigma & YARA 检测规则工程
description: 从入侵日志、恶意样本或 IOC 线索中提炼高信噪比特征，编写并验证可上线的 Sigma YAML 检测规则与 YARA-X 恶意软件/Webshell 狩猎规则，并映射 MITRE ATT&CK 标签。Use for defensive detection engineering, Sigma rule authoring/conversion, and YARA hunting rule creation.
---

# Sigma & YARA 蓝队检测规则工程

## 目标
将应急响应中确认的攻击手法与恶意样本转化为**低误报、可复测、可跨 SIEM/EDR 复用**的防御检测资产。

## 1. Sigma YAML 规则编写规范
- 必备字段：`title`、`id`（UUID v4）、`status`（`experimental` / `test`）、`description`、`references`、`author`、`date`、`tags`（`attack.<tactic>` 与 `attack.tXXXX`）、`logsource`、`detection`、`falsepositives`、`level`。
- 避坑要点：
  - 优先组合**进程父子关系 + 命令行行为特征**，而非仅匹配易变的文件名或单次 IP；
  - 为合法运维/开发工具显式写好 `filter_*` 排除块并在 `falsepositives` 注明调优建议；
  - 若本机已安装 `$SOLO_TOOL_SIGMA`（`sigma-cli`），运行 `sigma check <rule.yml>` 校验语法，并按需转换为目标 SIEM 查询（Splunk / Elasticsearch Lucene / KQL / PowerShell）；若已安装 `$SOLO_TOOL_ZIRCOLITE`，可直接用该规则回扫历史 EVTX 验证命中与误报率。

## 2. YARA / YARA-X 狩猎规则编写规范
- 必备段：`meta`（`description`、`author`、`date`、`reference`、`mitre_attack`、`hash_sample`、`severity`）、`strings`、`condition`。
- 高信噪比特征优先级：
  1. 独特配置结构、协议魔数、定制加密常量、异常导入表组合；
  2. 稀缺宽字符/ASCII 字符串组合（`ascii wide nocase`），避免 `http://`、`cmd.exe` 等高频通用词单独成条件；
  3. 结合文件头魔数（`uint16(0) == 0x5A4D` PE / `uint32(0) == 0x464C457F` ELF）和合理 `filesize < 10MB` 限制，防止扫描大镜像性能退化。
- 实跑验收：若本机已安装 `$SOLO_TOOL_YARAX`（`yr`），必须执行 `yr check <rule.yar>` 验证编译 0 报错，并用正样本 + 良性样本目录实测无误报后再交付。
