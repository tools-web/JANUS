---
name: ctf-osint
label: OSINT
description: OSINT / 信息搜集类 CTF 题（给一张图 / 一个用户名 / 一段信息，要从公开来源查出地点、身份、时间、域名等）时加载：按线索类型用对应公开源和工具查，每个结论都带可复现的证据链。
---

# OSINT 方法论

从**公开来源**查信息。核心：每个结论都要有可复现的来源（链接 / 查询命令），别猜；只用公开信息，不碰越权 / 骚扰真人的手段。

## 按线索类型
- **图片 → 地点（地理定位）**：看招牌文字（语言 / 电话区号 / 文字种类）、路牌、车牌、店名、建筑风格、植被、电线杆、太阳 / 阴影角度；反向图搜（Yandex 对地标最强，再 Google / Bing）；Google 地图 + 街景逐步比对；图片 EXIF 里的 GPS（`exiftool`）。
- **用户名 / 账号**：跨站查同名（sherlock / whatsmyname，或手动搜各平台）；关联头像、昵称、简介、发帖时区；顺藤摸到邮箱 / 真名。
- **文件 / 图片元数据**：`exiftool` 看设备、拍摄时间、GPS、软件；文档看作者 / 修订历史。
- **域名 / IP / 网站**：`whois`、`dig`、证书透明度 `crt.sh`（挖子域）、Wayback Machine（历史快照、已删内容）、Shodan / Censys（开放服务）、`robots.txt` / `sitemap.xml`、GitHub 泄露搜索。
- **时间 / 事件**：用 EXIF / 帖子时间，配合历史天气（按拍摄日的天气比对）、当天的体育赛事 / 新闻对齐。
- **人物**：姓名 + 地点 + 单位交叉搜公开记录；社媒公开信息。合规范围内，不接触 / 不骚扰真人。

## 工具
反向图搜（Yandex / Google / Bing）、Google 地图 + 街景、`exiftool`、Wayback Machine、`crt.sh`、`dig` / `whois`、sherlock、Shodan。用 solo 的浏览器工具或 WebFetch 查公开页面。

## 要求
把「线索 → 来源 → 结论」的证据链记进 Notes；flag（地名 / ID / 坐标 / 域名等）按题目要求的格式给出，先确认格式再交。
