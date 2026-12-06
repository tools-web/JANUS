---
name: ctf-web
label: Web
description: Web 类 CTF 题（HTTP 站点 / API / 前端）时加载：先摸清入口和技术栈，再按常见漏洞类别逐个打——SQLi、SSTI、SSRF、XXE、文件上传 / 包含、各语言反序列化、命令注入、认证 / JWT、原型链污染、竞态。给了源码就先审源码找 sink。
---

# Web 方法论

## 先侦察，排优先级（别一上来死磕一个入口）
- 认技术栈：响应头 `Server`/`X-Powered-By`、cookie 名（PHPSESSID/JSESSIONID/csrftoken）、报错页、favicon、`/robots.txt`。
- 列入口：所有页面、参数、API、隐藏路由（`ffuf`/`dirsearch` 目录爆破，注意频率）；给了源码就通读、`grep` 危险函数定位 sink。
- 每个参数想"它进了哪里"：SQL？模板？文件路径？命令？反序列化？据此选打法。

## 常见漏洞 → 打法
- **SQL 注入**：手工先确认（`'`、布尔、`order by`、union、报错/时间盲注）；`sqlmap` 可用但比赛里常被过滤，手注更可控。读文件 `load_file`、写 shell `into outfile`。
- **SSTI**（模板注入）：`{{7*7}}`/`${7*7}`/`#{7*7}` 探测引擎；Jinja2 走 `__class__.__mro__...` 到 `os.popen`，Twig/Freemarker/Thymeleaf 各有 RCE 链。
- **SSRF**：参数吃 URL → 打内网 / 云元数据 `169.254.169.254` / `gopher://` 打 redis、mysql、fastcgi；绕过用 `@`、`#`、短链、DNS rebinding、进制变形。
- **XXE**：XML 入口 → 外部实体读文件 / SSRF / OOB 外带。
- **文件上传**：绕后缀（大小写、`.phtml`/`.php5`、`.htaccess`、双写、`%00`、MIME、图片马 + 包含）；配合解析漏洞。
- **文件包含 LFI/RFI**：`php://filter` 读源码、`data://`/`php://input` 执行、session / 日志 / /proc 包含、`filter` 链 RCE。
- **反序列化**：PHP（`unserialize`，可先喂给内置 `CyberDecode` 提取私有属性 `\0Class\0` 与 `S:` 十六进制转义串；找 POP 链、`__wakeup`/`__destruct`、phar）、Java（ysoserial 链）、Python（pickle）、Node（原型链污染 → gadget）。
- **命令注入**：`;`/`|`/`$()`/反引号；过滤用 `${IFS}`、通配符 `/???/??t`、变量拼接、编码绕。
- **认证 / JWT / Flask Session**：拿到 `eyJ...` JWT 或 Flask `itsdangerous` Cookie（含 `.eJ...` zlib 压缩格式），**第一步直接调内置 `CyberDecode(input="...", cipher_key="...", jwt_claims='{"admin":true}')`** —— 零依赖自动解压解码、校验常见弱密钥，并一键生成 `alg:none` / `HS256` 伪造 JWT 或合法签名的 Flask Session Cookie！其余关注 `kid` 注入、RS256→HS256 算法混淆。
- **原型链污染**（JS）：`__proto__`/`constructor.prototype` 污染 → 影响后续 gadget（模板、命令参数）。
- **竞态 / 逻辑**：条件竞争（并发请求）、业务逻辑（负数、超卖、越权）、缓存投毒、请求走私。

## 趁手工具
Burp/缓存、`curl`/`httpie`、`ffuf`/`dirsearch`、`sqlmap`（谨慎）、`jwt_tool`、`nuclei`（指纹）。写 exp 用 python `requests`/`httpx` 保存成脚本可复现。被黑名单挡住就试编码 / 大小写 / 通配符 / 协议变形绕过。

记证据：命中的参数 + payload + 响应关键片段进 Notes。拿到 RCE/读到 flag 先按 `ctf-platform` 的格式和纪律提交。
