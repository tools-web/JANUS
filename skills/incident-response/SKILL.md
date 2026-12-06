---
name: incident-response
label: 应急响应
description: 对一台可能被入侵的 Linux 服务器做实时应急响应 / 入侵排查时使用（登录进去找后门、持久化、可疑进程与外连、理时间线）。用 Solo 的 SSH 会话 + Shell + Case，不用再开 LovelyHawk。区别于 server-forensics（那是给定检材答比赛题）：这里是在真机上活体排查。Use for live incident response / intrusion triage on a running Linux server over SSH.
---

# 应急响应（活体排查）

> 用 Solo 的 SSH 会话直接连上服务器，命令走 Shell（有案件就走 `Case run`，自动标 remote 并留证据）。
> 原则：**先只读取证、后处置；每个判断要有命令输出支撑；别在排查阶段动检材（改权限、删文件、杀进程）除非用户要你处置。**

## 开局

1. 确认授权范围和这台机器的角色（Web？DB？跳板？），`Case env_set` 记下连接信息和角色。
2. 固定时间基准：`date; uptime; who; last -F | head`，记下当前时间和最近登录。
3. `Case next_set` 第一步：进程与网络快照。

## 排查清单（按这个顺序，边查边 evidence_add）

1. **进程**：`ps auxf`（看进程树找异常父子、伪装名、`/tmp` `/dev/shm` 里的可执行）、`ls -l /proc/<pid>/exe`（已删文件的进程 exe 会显示 `(deleted)`——典型后门）、`lsof -p <pid>`。
2. **网络**：`ss -tunap`（监听端口和外连，对可疑 PID 关联到进程）、`ss -tanp state established`、看有没有连到陌生 IP 的反连。
3. **登录**：`last -F`、`lastb | head`（失败爆破）、`/var/log/auth.log` 或 `/var/log/secure` 里的 Accepted/sudo、`cat ~/.ssh/authorized_keys`（每个用户都看，找陌生 key）。
4. **持久化**（最常藏后门的地方，逐个过）：
   - cron：`crontab -l`、`ls -la /etc/cron*`、`/var/spool/cron/*`
   - systemd：`systemctl list-timers --all`、`ls -la /etc/systemd/system /lib/systemd/system`、新近改动的 .service
   - 开机脚本：`/etc/rc.local`、`/etc/profile.d/*`、各用户 `.bashrc/.bash_profile/.zshrc` 里的别名和反连
   - 动态库劫持：`cat /etc/ld.so.preload`、`LD_PRELOAD` 痕迹
   - SUID/能力位：`find / -perm -4000 -type f 2>/dev/null`、`getcap -r / 2>/dev/null`
5. **后门 / webshell**：Web 根目录里按时间和内容找：`find <webroot> -type f -mmin -N`（近 N 分钟改动）、`grep -rEn "eval\(|assert\(|system\(|base64_decode\(|\\\$_(POST|GET|REQUEST)\[" <webroot>`（PHP）；可疑点用 traffic-analysis / ctf-web 深挖连接密码。
6. **文件时间线**：`find / -newermt "YYYY-MM-DD" ! -newermt "YYYY-MM-DD" -type f 2>/dev/null` 框定入侵窗口内改动的文件；`ls -lac` 看 ctime 防止时间戳被改。
7. **容器**（有 Docker 就查）：`docker ps -a`、`docker inspect <id>`（挂载、端口、启动命令）、`docker diff <id>`（容器里被改了什么）、`docker logs <id>`。
8. **日志**：`/var/log/` 下按时间线串（auth、web access/error、syslog）；注意有没有被清空（大小为 0、history 被 `>` 清掉）。

## 处置（仅在用户明确要处置时，先 evidence_add 再动手）

隔离优先于删除：先保存证据（`Case evidence_add file=` 把可疑文件、日志哈希存档，必要时 `cp` 到取证目录），再按用户要求处置（禁用账号、删 key、停容器、杀进程、封 IP）。每一步记下命令和结果；可逆的优先。不要在没授权时重启、格式化或大面积删文件。

## 存证与报告

- 每个发现 `Case evidence_add`（命令+关键行，或文件哈希）；确认的结论 `find_add`；排除的方向 `error_add`。
- 收尾 `Case report`：按时间线讲清入侵链（怎么进来的、做了什么、留了哪些后门），附证据编号，再给处置与加固建议。

## 坑

- 入侵机上的命令可能被替换（`ls/ps/netstat` 被做了手脚）：交叉用 `/proc`、`ss`、`busybox`、或从干净来源拷二进制上去验证。
- 只读取证优先，别用会改 atime/mtime 的操作污染时间线（必要时 `ls --time=ctime`、`stat`）。
- 深度：webshell 流量解密转 traffic-analysis，内存抓马转 memory-forensics，比赛题式逐题取证用 server-forensics。
