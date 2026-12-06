---
name: server-forensics
label: 服务器取证
description: 服务器 / 数据库 / Web 取证比赛（给了检材机的 SSH 或镜像，要回答一组题目）时使用：先恢复环境再解题，用 Case 工具建案、记录每条命令和证据、答案做格式校验，可以跨会话续接。Use for server, database and web forensics competitions that come with an evidence server and a list of questions.
---

# 服务器取证（案件模式）

> 方法来自用户在 Hermes + 本地 Qwen3.8 上实战打磨的取证流程，这里改用 Solo 的 Case 工具落实。
> 原则：**你只判断下一步；记录、哈希、截断、格式校验交给 Case 工具。** 磁盘上的案件是唯一可靠的长期记忆，不靠对话记。

## 开局（每个案件一次）

1. `Case` → `init`，name 用「比赛-题型」，如 `2026-长安杯-服务器取证`。已有案件用 `open`（也可以是 Hermes/fcase 建的目录）。
2. 每道题 `question_add`：qid（Q1…）、原题照抄（text）、答案格式（format）。不改写题目。
3. 检材连接信息（IP、端口、账号、密码）用 `env_set` 记下。
4. `next_set` 第一个单步：恢复环境拓扑。

> **大活交给工作流**：整套题（十几问、要跨会话）可以用 `Workflow` 工具（`run`，id `server-forensics`）在新会话里起「服务器取证」工作流按步骤跑完（会请用户确认）；零星几问直接在这做。已经在工作流里就别再起。

## 铁律

1. 每个答案都要有命令 / 日志 / 源码 / 数据库 / 文件依据，不猜；“像答案”的字符串不等于答案。
2. 证据不打码：密码、API Key、IP、身份证号、银行账号、令牌一律明文记录。
3. 先恢复环境再分析：SSH → 挂载 → Docker → 数据库 → Web → 验证。
4. 每条取证命令都用 `Case run`：完整输出进 raw/，你只看首 8 行 + 末 20 行。要看更多就用更窄的命令（grep -n / head / awk），不要把整份日志读回来。
5. 先定义字段再取值：业务字段（clock / top / status / type / reason / geoip…）先查表结构（DESC / SHOW CREATE TABLE），再从源码或模板确认含义。
6. 关键结论至少两条来源交叉验证：财务 lc_cash + lc_finance；管理员登录 /var/log/secure + last；Docker 端口 docker ps + docker inspect。两条一致后 `evidence_add` 用 verification `multi_source_verified`。
7. 失败立刻 `error_add`（tried / why / next）；errors 里的方案禁止重试。
8. 动态值必须重检：容器 ID、IP、端口映射、挂载点、服务状态不沿用旧值。
9. 答案格式严格按题目原话：`answer_set` 用 validate（md5 / sha1 / sha256 自动转大写，int / float / regex:…），小数位数自己对齐。
10. 只保留一个下一步：`next_set` 写 goal、command、done（怎样算做完）。不要写成长计划——本地模型会反复重新规划。

## 工作循环（每题一个闭环）

1. `Case status`：看待答题、环境、禁止方案和下一步。
2. 写清这题的字段含义、数据来源和答案格式；不确定就先查结构或源码。
3. `Case run` 做最小查询。
4. 关键输出 `evidence_add`（content 只放关键行；文件用 file，自动算 SHA-256）。
5. `answer_set`（qid、value、validate、evidence）；中间结论用 `find_add`。
6. `next_set` 写下一个单步。

本地模型每轮只做 1 题或 1 个明确闭环；环境稳定、题型重复时才连做 2–3 题。

## 环境恢复顺序

先弄清拓扑：主机角色（Web / DB / 容器宿主 / 面板）、挂载点与数据盘、服务与端口映射、代码 / 数据 / 日志目录。

```bash
cat /etc/os-release | grep ^ID=; uname -r; hostnamectl
fdisk -l | grep sd; blkid; lsblk; df -h
tune2fs -l /dev/sdb1 | grep 'Last mounted'
mount -o ro,noload /dev/sdb1 /data        # 原始检材优先只读挂载
systemctl start docker; docker ps -a --no-trunc
docker ps --format 'table {{.ID}}\t{{.Image}}\t{{.Ports}}\t{{.Names}}'
docker start <容器ID>; docker inspect <容器ID>
docker exec <容器ID> mysql -u root -p'密码' --default-character-set=utf8 -e 'SELECT 1;'
systemctl start httpd nginx; grep -E 'DocumentRoot|Listen' /etc/httpd/conf/httpd.conf; curl -I http://localhost:端口/
```

服务起不来不要放弃：先查配置路径、挂载、容器映射和依赖服务，把失败原因 `error_add`，补足前提或换兼容方式再继续。业务表为空时，先怀疑挂载丢失、容器映射错、导错库、服务没起、看错实例。

## 题型速判（先选方法，再动手）

| 看到的线索 | 先用的方法 |
|---|---|
| Docker / 容器 / 镜像 / 端口映射 | `docker ps -a` → `docker inspect` → 端口 / 挂载 / compose |
| `.env` / `database.php` / ThinkPHP | 配置文件 → 数据库连接 → runtime/temp 字段含义 |
| mysql / sqlite3 / 表结构 | `DESC` / `SHOW CREATE TABLE` / 小样本查询 |
| MMKV / jadx / frida / logcat | 先取 uid/key → 解密或 Hook → 回到服务端验证 |
| base64 / AES / zip / 0000-00-00 | 先解码、解密、修复导库错误，再回到原题 |
| clock / top / status / reason 等字段 | 先从源码或模板解释字段含义，再查值 |
| 内存镜像（.raw/.vmem/.dmp）/ pcap 流量包 / 磁盘镜像（.dd/.img/.E01） | 取回本机 → `Memory` / `Pcap` / `Disk` 工具（见 memory-forensics / traffic-analysis / disk-forensics） |

## 坑点速记与大赛高频专项（美亚杯 / 长安杯 / 盘古石杯 / FIC）

- **Docker 深度取证（含已删容器/代码恢复）**：
  - `docker ps -a --no-trunc` → `docker inspect <ID>`（看 `Mounts`、`Env`、端口映射、`GraphDriver.Data.MergedDir`/`UpperDir`）。
  - 容器删了但镜像/层还在时，查 `/var/lib/docker/overlay2/*/diff` 找回被删 Web 源码、配置与 Webshell。
- **Web 站点与 Webshell 速查**：
  - 按近期修改时间筛：`find /var/www /www /opt -type f \( -name '*.php' -o -name '*.jsp' -o -name '*.py' \) -mtime -30`；
  - 搜高危函数：`grep -rnE 'eval\(|base64_decode|assert\(|system\(|shell_exec|passthru|Runtime\.getRuntime' <web目录>`；本机副本可直接用 `$SOLO_TOOL_YARAX` 扫描。
  - 网站重构必看配置文件：`.env`、`database.php`、`config.php`、`application.yml`、`nginx.conf`、`docker-compose.yml`。
- **数据库恢复与常见坑**：
  - MySQL 中文查询必须加 `--default-character-set=utf8mb4`（或 `utf8`）；Docker 宿主机映射端口不等于容器内的 `3306`。
  - MySQL 物理数据恢复：查 `/var/lib/mysql/<库名>/` 下的 `.ibd`/`.frm`/`.sdi`，注意权限与同版本实例导入；导入 SQL 报 `0000-00-00` 先 `sed` 替换日期再导。
  - Redis 查 `redis.conf`（`requirepass`、`dir`、`dbfilename`），离线读取 `dump.rdb` / `appendonly.aof`；HBase 旧版用 `echo "scan 'T'" | docker exec -i <C> bash -c 'hbase shell'`。
- **入侵痕迹与持久化**：
  - Linux：`/var/log/secure` / `auth.log`（SSH 爆破与成功登录）、`last -F`、`~/.bash_history`、`/etc/passwd`（UID=0 异常账号）、`~/.ssh/authorized_keys`、`crontab -l` & `/etc/cron*`、`systemctl list-unit-files`。
  - Windows 服务器：导出 EVTX 目录到本机后用 `$SOLO_TOOL_HAYABUSA` / `$SOLO_TOOL_CHAINSAW` 秒出时间线与 RDP/服务/计划任务告警。
- **压缩包与子检材联动**：
  - WinZip AES-256（method 99）用 `$SOLO_TOOL_SEVENZIP`（或 `7za x -p密码`），`unzip` 不支持；
  - 服务器中出现 `.raw`/`.vmem`、`.pcap`、`.apk`/`.exe` 时，按对应专项工具（`Memory`/`$SOLO_TOOL_STARMEM`、`Pcap`/`$SOLO_TOOL_TSHARK`、`$SOLO_TOOL_JADX`/`$SOLO_TOOL_CAPA`/`$SOLO_TOOL_FLOSS`）联动处置。
- 宝塔：`sqlite3 /www/server/panel/data/default.db`；多台服务器各查一份日志，取最早或最符合题意者。
- 推荐关系常见字段 `top`：先查上级 ID 再统计下级；商户编号可能是 UserID + 10000。
- IP 字段名可能是 `geoip`；system_config / lc_info 常存 OSS、支付、APP 链接、收款账户。
- 不要反复全库扫表：先看配置、表结构和少量样本，再定向查询。
- MD5：`md5sum FILE | awk '{print toupper($1)}'`。

## 上下文与续接

- 本地模型快到压缩线时，Solo 会提醒先把已确认的东西写进案件、只收尾当前闭环；压缩后会自动带上案件状态，照着 next 继续。
- 上下文很长、每一步明显变慢时，用输入框菜单里的「新会话续接」：新会话会带着案件状态接着做。
- 在新会话里：`Case open`（案件目录）→ `status` → 只执行 next 的单步。不要重新通读全部状态文件。
- 同一个案件目录也可以在 WSL 里用 fcase 接着做（格式兼容）。

## 收尾

`Case check`（答案格式、证据关联、哈希）→ `Case report`（从案件状态生成 report.md）→ 按题目原顺序列出答案和证据编号。未验证的候选不能写成最终答案。

## 参考资料（需要时再读，用 Read 读这个技能目录下的文件）

- `references/blog-playbook.md`：从 108 篇实战博客提炼的「题型 → 方法 → 命令 → 验证 → 坑点」
- `references/operation-guide.md`：完整操作指南（原 Hermes 版；其中 fcase 和 7 个状态文件的手工维护，在 Solo 里由 Case 工具完成）
- `references/forensic-commands.md`：常用取证命令速查（MySQL、HBase、宝塔、Web、日志）
