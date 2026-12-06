---
name: traffic-analysis
label: 流量分析
description: 分析本机 pcap / pcapng 流量包时使用（CTF 流量取证、应急响应抓包复盘、协议还原）。用 Solo 自带的 Pcap 工具跑本机 tshark——概览、过滤、追踪流、HTTP/DNS、凭据、导出传输文件、全文检索，不用再开 Wireshark 或 LovelySpark；多问或要留证据链时配 Case 工具建案。Use for local packet-capture (pcap) forensics with the built-in Pcap tool.
---

# 流量分析

> 底层就是 Wireshark 的 tshark，Pcap 工具把常用操作包好了：只读检材、输出自动截断存盘、导出文件自动哈希。
> 原则：**先看全貌再钻细节；每个结论都要能用一条过滤器或一次追踪重跑出来。** 密文/载荷先用 Pcap 取出来，解码还原交给 Shell 跑脚本。

## 开局

1. 对每个包先 `Pcap overview`（file=路径）：看包数、协议分层、主要会话。先判断这是什么流量——Web、数据库、邮件、USB、无线、还是隧道。
2. 多问、要留证据链、或可能跨会话，就用 `Case init` 建案，把题目 `question_add`、流量文件路径和 SHA-256 `evidence_add` 存一份（Pcap 不自动写案件，证据由你确认后入库）。
3. `Case next_set` 写第一个单步：按协议分流。

> **大活交给工作流**：一组题、要留证据链、可能跨会话的流量分析，可以用 `Workflow` 工具（`run`，id `traffic-analysis`）在新会话里起「流量分析」工作流按步骤跑完（会请用户确认）；一两个问题直接在这做。已经在工作流里就别再起。

## 铁律

1. 每个结论都要有可复现的依据：写清用的过滤器 / 流号 / 导出文件，别人（或核验步骤）用 Pcap 原样重跑能得到同一结果。
2. 证据不打码：抓到的密码、token、key、flag 一律明文记录（`Case evidence_add`）。
3. 导出的文件认哈希：`Pcap export` 返回每个文件的 SHA-256，用 `Case evidence_add file=<完整路径>` 存证，别只记文件名。
4. 输出会截断：Pcap 只回前若干行，完整结果写在案件 `raw/` 或 `~/.solo/traffic/`。要更多就缩小范围（加过滤器 / 挑字段 / 调 limit），不要想着把整包 dump 回对话。
5. tshark 的 ascii 追踪会把非 ASCII 字节显示成点。HTTP 的正文直接用 `body frame=…`（解压后按 UTF-8 显示，二进制自动存文件）；其它协议用 `follow … mode:'raw'`（回十六进制）再自己解，或 `export` 出文件。
6. 失败就 `Case error_add`，别重试同一条死路。
7. 只保留一个下一步（`Case next_set`）；本地模型给长计划会反复重规划。

## Pcap 动作速查

| 想做的事 | 动作 | 关键参数 |
|---|---|---|
| 这包里有什么 | `overview` | file |
| 列 HTTP 请求响应 | `http` | file |
| 看某个请求 / 响应的正文（自动去分块、解 gzip，中文不乱码；二进制自动存文件+哈希） | `body` | frame（帧号，从 http 动作的 frame.number 拿） |
| 任意过滤 + 挑字段成表 | `filter` | filter（Wireshark 语法）、fields（字段名数组） |
| 看某帧完整字段树 | `packet` | frame（帧号） |
| 还原一条完整对话 | `follow` | proto（tcp/udp/http/tls）、stream（流号）、mode |
| 各会话 / 各主机的流量大小 | `conversations` / `endpoints` | proto |
| 看 DNS 查询与应答 | `dns` | file |
| 扫明文账号密码 | `credentials` | file |
| 按字节内容找帧 | `search` | contains（子串）或 regex |
| 抽出传输的文件 | `export` | proto（http/smb/tftp/ftp-data/imf/dicom/x509af） |
| tshark 其它能力 | `tshark` | args（参数数组，禁 -i/-w/-X） |

流号从 `filter` 的 `tcp.stream` 列拿；display filter 速记：`http.request`、`dns`、`tcp.port==445`、`ip.addr==10.0.0.5`、`frame contains "flag"`、`http.request.method=="POST"`、`tls.handshake.type==1`。

## 协议 / 题型速判

- **Web 流量**：先 `http` 把全部请求响应拉成一张表，看方法、host、uri、状态码、类型、长度。可疑点钻进去：`body frame=…` 看那一帧请求 / 响应的正文（自动解 gzip），`follow http` 看整条对话的来回，`export http` 把上传/下载的文件批量抽出来。POST 表单账号密码看 `credentials`。
- **明文协议（FTP/Telnet/HTTP Basic/POP/IMAP/SMTP）**：直接 `credentials`，再 `follow tcp` 看完整会话确认上下文。
- **DNS / ICMP 隧道**：`dns` 看有没有超长子域名或十六进制/base32 样的标签（像 `666c61677b...evil.com` 就是 hex 编码的外带数据）；把这些标签拼起来 hex/base32 解码。ICMP 外带用 `filter filter:'icmp' fields:['data.data']` 取 payload 再解。
- **数据库流量（MySQL/Redis/PostgreSQL/MSSQL）**：`filter filter:'mysql.query' fields:['frame.number','mysql.query']` 列出 SQL；盲注看回显长度/真假分支，用 filter 把每次请求的判定位取出来按位还原（见下）。
- **USB**：键盘/鼠标是 HID。`filter fields:['frame.number','usb.capdata','usbhid.data']` 取每帧 8 字节报告，再按下面的配方解成按键或轨迹。
- **TLS**：拿到了 keylog（SSLKEYLOGFILE）就带 `keylog:` 参数，HTTP/数据直接明文出来；没有 key 只能看 SNI（`filter filter:'tls.handshake.type==1' fields:['tls.handshake.extensions_server_name']`）、证书、JA3 指纹。
- **无线（802.11）**：有握手就 `filter filter:'eapol'` 确认四次握手齐不齐，再离线跑字典（hashcat/aircrack，用 Shell）；解开后用 `keylog`/解密包继续。

## 配方（tshark 还原不了的，Pcap 取字节 + Shell 解码）

思路都一样：**Pcap 把密文/载荷取出来 → Shell 跑一小段 Python 还原**。加密 webshell、SQLi 盲注、USB HID 的完整解码脚本在 **ctf-forensics** 技能里（`Skill` 加载它），这里给衔接点：

- **USB 键盘**：`Pcap filter fields:['usbhid.data']`（或 `usb.capdata`）导出每帧报告；第 1 字节是修饰键（0x02/0x20 = Shift），第 3 字节是 HID 键码。按 HID 键码表映射、Shift 决定大小写/符号，拼出输入。导出成文件后用 Python 批量解。
- **USB 鼠标**：报告里的有符号 X/Y 位移，累加成坐标，按键按下时画点，`matplotlib` 画出来常是手写的 flag。
- **加密 webshell**：
  - *蚁剑 AntSword*：载荷在 POST body，常见明文 PHP/Base64。`body frame=<POST 帧>` 直接拿到正文，再 base64/urldecode（encoding-toolbox 的 `decode.py --deep` 能一路剥）。
  - *冰蝎 Behinder*：AES（默认密钥 MD5 前 16 位，常见默认连接密码的 md5）。`export http` 取请求/响应 body，用密钥 AES 解。
  - *哥斯拉 Godzilla*：Base64 + 异或 + 密钥，响应前后有固定垃圾字符。取 body 后按其算法还原。
  先用 `http` 定位这些会话（看 User-Agent、Content-Type、周期性等长 POST），再取 body 交给 ctf-forensics 的解码脚本。
- **SQLi 盲注回显**：`filter filter:'http.request' fields:['frame.number','http.request.uri']` 把每次注入请求列出来，`filter filter:'http.response' fields:['http.content_length']` 或某标志取真假分支，按布尔/时间盲注规则逐位还原字符串。

## 存证与核验

- 确认一个结论就立刻 `Case evidence_add`：命令类记用的过滤器和关键输出（content），文件类记导出路径（file，自动哈希）。两条独立来源一致的标 `multi_source_verified`。
- 是题目就 `Case answer_set`，带 validate（md5/sha1/sha256/int/float/regex:）和 evidence。
- 收尾 `Case check` + `Case report`；报告里把攻击链/时间线讲清楚，每个结论挂过滤器、流号、文件哈希。

## 坑

- 大包别先 `filter` 不带过滤器全量拉——先 `overview` 和 `conversations` 缩小目标。
- tshark 对分片/乱序的 TCP 会自动重组，但前提是流完整；抓包不全时 `follow` 可能缺段，`overview` 的会话字节数对不上就是丢包了。
- 导出 HTTP 对象按的是 Content-Length / chunked，响应被截断就导不全；这时改用 `follow tcp mode:raw` 取原始字节自己拼。
- `credentials` 只认它内置的那几种协议；自定义登录接口要自己 `filter` POST 表单或 JSON body。
- **扩展工具联动**：超大流量或需批量提取 IOC 时可辅以 `$SOLO_TOOL_TSHARK` 与 `$SOLO_TOOL_LOVELYSPARK`；`Pcap export` 导出的上传文件/木马/图片立刻用 `$SOLO_TOOL_DIEC` / `$SOLO_TOOL_YARAX` / `$SOLO_TOOL_EXIFTOOL` / `$SOLO_TOOL_FLOSS` 静态核验，密文还原统一交 `$SOLO_TOOL_PYTHON` 脚本验证并写入 `Case evidence_add`。
