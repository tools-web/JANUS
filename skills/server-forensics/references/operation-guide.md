> 收录自用户的 Hermes 取证文档（服务器取证操作指南.md）。在 Solo 里，fcase 与 7 个状态文件的维护由 Case 工具完成；其余方法与命令照常适用。

# 服务器取证操作指南 — Hermes + 本地 Qwen3.8 27B

> 生成时间: 2026-05-27
> 适用环境: WSL + Hermes Agent + LM Studio + Qwen3.8-27B
> 本文档告诉你：拿到一套服务器检材后，从零到输出答案的完整流程。

---

## 一、当前环境确认

| 项目 | 当前值 |
|------|--------|
| **模型** | `qwen/qwen3.8-27b` (通过 LM Studio) |
| **提供商** | `custom:llm-studio` |
| **API 地址** | `http://172.26.96.1:1234/v1` |
| **上下文窗口** | LM Studio 最大 `262144`；当前实际加载 `71996` tokens |
| **最大轮次** | `36` turns |
| **推理强度** | `low` |
| **压缩阈值** | `65%` (~46800 tokens，按当前 71996 加载窗口) |
| **压缩保护** | 最近 14 条消息 |
| **工作目录** | `/root/hermes-work` |
| **辅助模型** | 全部指向本地 LM Studio |
| **隐私** | 不脱敏 (关键证据明文保留) |

---

## 二、拿到检材的第一步：环境恢复

拿到服务器检材（镜像/硬盘/VMDK/DD等），**先别解题**，先把环境跑起来。

### 2.1 连接服务器

```bash
# SSH 连接（用检材提供的账号密码）
ssh root@服务器IP -p 端口
# 或通过虚拟机控制台直接登录
```

### 2.2 确认硬件和磁盘

```bash
# 查看所有磁盘
fdisk -l | grep sd

# 查看磁盘分区类型
blkid

# 检查是否有多块数据盘需要挂载
lsblk
df -h
```

### 2.3 挂载数据盘（如有第二块硬盘）

```bash
# 查看第二块盘的挂载历史
tune2fs -l /dev/sdb1 | grep "Last mounted"

# 挂载到原始路径
mount /dev/sdb1 /data   # 或 tune2fs 显示的路径
```

### 2.4 启动 Docker 容器

```bash
# 启动 Docker 服务
systemctl start docker

# 查看所有容器（记录 ID 和状态）
docker ps -a --no-trunc

# 启动 Exited 的容器
docker start <容器ID>
docker start <容器ID2>
# 逐个启动所有需要用的容器
```

### 2.5 验证数据库可用

```bash
# 先找到数据库在哪个容器
docker ps --format "table {{.ID}}\t{{.Image}}\t{{.Ports}}\t{{.Names}}"

# 在容器内测试数据库连接
docker exec <容器ID> mysql -u root -p'密码' -e "SELECT 1;"

# 查看所有数据库
docker exec <容器ID> mysql -u root -p'密码' -e "SHOW DATABASES;"
```

> ⚠️ 中文内容必须加 `--default-character-set=utf8`

### 2.6 启动 Web 服务

```bash
# 检查 Web 服务状态
systemctl status httpd
systemctl status nginx

# 启动 Web 服务
systemctl start httpd
# 或
systemctl start nginx

# 确认端口和网站路径
grep DocumentRoot /etc/httpd/conf/httpd.conf
grep Listen /etc/httpd/conf/httpd.conf

# 验证可访问
curl -I http://localhost:端口/
```

### 2.7 确认宝塔面板（如有）

```bash
# 宝塔默认路径
bt default   # 查看面板地址和账号密码

# 宝塔日志数据库（SQLite）
sqlite3 /www/server/panel/data/default.db ".tables"
```

---

## 三、初始化 Hermes 取证任务

环境跑通后，在 Hermes 中开始任务。

### 3.1 告诉 Hermes 创建任务目录

直接粘贴题目内容，Hermes 会自动：

1. 创建 `/root/hermes-work/<任务名>/` 子目录
2. 生成 7 个状态文件：
   - `questions.md` — 原题照抄
   - `state.md` — 环境信息 + 进度
   - `commands.md` — 执行的每条命令 + 关键输出
   - `findings.md` — 已确认的结论 + 依据
   - `errors.md` — 失败路径（禁止重试）
   - `answers.md` — 最终答案
   - `next.md` — 下一步单步命令

或者手动输入：
```
进入自动题目任务模式，任务名叫做 2026-某地-服务器取证-q1-to-q10
```

然后粘贴题目。

### 3.2 核心工作循环

```
┌──────────────────────────────────────────────────┐
│  1. 读 next.md → 执行单步命令                       │
│  2. 命令结果 → 提取关键信息 → 写入 commands.md       │
│  3. 形成结论 → 写入 findings.md（附依据）             │
│  4. 答案确认 → 写入 answers.md                       │
│  5. 失败路径 → 写入 errors.md（禁止重试）             │
│  6. 更新状态 → state.md，写 next.md 下一步           │
│  7. 检查上下文 → 超 65% 准备收尾 /new                 │
└──────────────────────────────────────────────────┘
```

### 4.8 题型速判：先选方法，再动手

遇到题目时先判断属于哪一类，不要一上来就全盘搜索。

| 看到的线索 | 先用的方法 |
|---|---|
| Docker / 容器 / 镜像 / 端口映射 | `docker ps -a` → `docker inspect` → 端口/挂载/compose |
| `.env` / `database.php` / `ThinkPHP` | 配置文件 → 数据库连接 → runtime/temp 字段含义 |
| `mysql` / `sqlite3` / `表结构` | `DESC` / `SHOW CREATE TABLE` / 小样本查询 |
| `MMKV` / `jadx` / `frida` / `logcat` | 先取 uid/key → 解密/Hook → 回到服务端验证 |
| `base64` / `AES` / `zip` / `0000-00-00` | 先解码/解密/修复导库错误，再回到原题 |
| `clock` / `top` / `status` / `reason` 等字段 | 先找源码/模板解释字段含义，再查值 |

---

## 四、常见题型的取证方法

### 4.1 文件 MD5

```bash
# 注意：必须是 32 位大写
md5sum /path/to/file | awk '{print toupper($1)}'
sha256sum /path/to/file | awk '{print toupper($1)}'
```

### 4.2 系统信息

```bash
cat /etc/os-release | grep ^ID=          # 系统版本
uname -r                                  # 内核版本
hostnamectl                               # 完整主机信息
cat /etc/hostname                          # 主机名
```

### 4.3 Docker 相关

```bash
docker ps -a --no-trunc                    # 容器完整 ID
docker inspect <容器ID>                    # 容器详细信息
docker exec <容器ID> env                   # 容器环境变量
docker exec <容器ID> cat /etc/hosts        # 容器 hosts
```

### 4.4 数据库取证

```bash
# 查看所有数据库
docker exec <容器ID> mysql -u root -p'密码' --default-character-set=utf8 -e "SHOW DATABASES;"

# 查看表结构
docker exec <容器ID> mysql -u root -p'密码' --default-character-set=utf8 -e "DESC 库名.表名;"

# 查询数据
docker exec <容器ID> mysql -u root -p'密码' --default-character-set=utf8 -e "SELECT * FROM 库名.表名 LIMIT 5;"

# 统计数量
docker exec <容器ID> mysql -u root -p'密码' --default-character-set=utf8 -e "SELECT COUNT(*) FROM 库名.表名;"
```

### 4.5 网站源码分析

```bash
# 找到网站根目录
grep -r "DocumentRoot" /etc/httpd/ /etc/nginx/ /www/server/panel/
grep -r "root" /etc/nginx/conf.d/

# 找数据库配置文件
find /www /var/www /home -name ".env" 2>/dev/null
find /www /var/www /home -name "database.php" 2>/dev/null
find /www /var/www /home -name "database.yaml" 2>/dev/null

# ThinkPHP 业务字段含义 → 看编译模板
grep -rn "字段名" /path/runtime/temp/
```

### 4.6 日志分析

```bash
# 宝塔面板日志
sqlite3 /www/server/panel/data/default.db "SELECT addtime,log FROM logs WHERE type='用户登录' ORDER BY addtime;"

# Web 访问日志
tail -1000 /var/log/httpd/access_log
grep "关键词" /var/log/httpd/access_log | head -20

# 系统登录日志
last -20
grep "Accepted" /var/log/secure | tail -20
```

### 4.7 加密文件处理

```bash
# WinZip AES-256 (method 99) → 必须用 7za
7za x -p密码 文件.zip

# SQL 导入报错（0000 日期）
sed -i "s/'0000-00-00 00:00:00'/'2019-01-01 00:00:00'/g" 文件.sql
```

---

## 五、黄金规则（避免翻车）

### 不要做的事 ❌

| 错误行为 | 为什么不行 |
|----------|-----------|
| 凭感觉猜答案 | 每个答案必须有命令/日志/源码/数据库依据 |
| 把"像答案"的字符串直接当答案 | 必须验证字段含义和数据来源 |
| 重复失败的方案 | 先查 errors.md，再设计新路径 |
| 一次开 5+ 题 | 本地模型上下文有限，每轮 1-3 题 |
| 大段命令输出全塞上下文 | 超过 20 行只提取关键字段 |
| 跳过字段含义验证 | 先看源码/模板确认字段含义再取值 |
| 跳过交叉验证 | 财务/推荐关系/管理员登录至少两条证据 |
| 给证据打码 | 取证环境不脱敏，密码/API Key/IP 一律明文 |

### 必须做的事 ✅

| 规则 | 说明 |
|------|------|
| 先恢复架构再分析 | 主机角色 → 挂载点 → 容器 → 端口 → 代码路径 → 数据路径 |
| 先看表结构再查询 | `DESC 表名` → 理解字段含义 → 再查值 |
| 每步即时记录 | 命令 → commands.md，结论 → findings.md |
| 答案格式严格 | 按题目原话说，MD5 大写，小数对齐 |
| 动态环境重检 | Docker ID/IP/挂载点每次重新确认 |
| 上下文 65% 收尾 | 不再开新题，完成当前闭环后 /new |

---

## 六、上下文管理策略

LM Studio 对 Qwen3.8-27B 宣称最大 **262144 tokens**，但当前实例实际加载窗口是 **71996 tokens**。实测约 **60802 prompt tokens / 33.67 秒**，因此取证时按实际加载窗口管理，不能把 262144 当作交互目标。

| 上下文使用率 | 当前约数 | 策略 |
|-------------|---------:|------|
| < 55% | < 39600 | 正常做题 |
| 55-60% | 39600-43200 | 开始收拢证据，停止扩展新分支 |
| 65% | ~46800 | 停止开新题，只完成当前最小闭环 |
| 70% (~50400) | ~50400 | 强制收尾，更新所有状态文件，提示 `/new` |

### /new 后如何续接

```
读取状态文件继续
```

Hermes 会自动读取 7 个状态文件，恢复进度。消耗约 2000-4000 tokens。

---

## 七、实战速查表

| 你想干什么 | 命令/方法 |
|-----------|----------|
| 查看服务器是啥系统 | `cat /etc/os-release` |
| 找到网站代码在哪 | `grep -r DocumentRoot /etc/httpd/` |
| 找到数据库密码 | `find /www -name ".env"` + `find /www -name "database.php"` |
| 连上 MySQL | `docker exec <ID> mysql -uroot -p'密码' DB --default-character-set=utf8` |
| 看表里有什么字段 | `DESC 表名` |
| 看表里有什么数据 | `SELECT * FROM 表 LIMIT 5` |
| 统计数量 | `SELECT COUNT(*) FROM 表` |
| 找网站用的什么框架 | `cat composer.json` 或看目录结构 |
| 看 Docker 有哪些容器 | `docker ps -a --no-trunc` |
| 进 Docker 容器内部 | `docker exec -it <ID> bash` |
| 解码 Base64 | `echo '字符串' \| base64 -d` |
| 算 MD5 | `md5sum 文件 \| awk '{print toupper($1)}'` |
| 看谁登录过服务器 | `last` 或宝塔日志 |
| 找推荐关系 | 先看 `top` 字段含义 → `SELECT id FROM lc_user WHERE top=<target_id>` |
| 验证财务数据 | 至少查两个表交叉验证 (如 `lc_cash` + `lc_finance`) |
| 这字段啥意思 | `grep -rn '字段名' /path/runtime/temp/`（ThinkPHP 编译模板） |

---

## 八、完整流程示例

假设拿到一套服务器镜像，题目有 10 问：

```
Step 1: 在 Hermes 中说：
   "进入自动题目任务模式，任务名 2026-某比赛-服务器取证-q1-to-q10"
   然后粘贴题目

Step 2: Hermes 创建 /root/hermes-work/2026-某比赛-服务器取证-q1-to-q10/
   生成 7 个状态文件

Step 3: 按 next.md 一步步执行：
   - 先挂盘 → 启动 Docker → 验证数据库 → 验证 Web
   - 然后逐题解决

Step 4: 每完成一题，answers.md 自动更新

Step 5: 上下文快满时，Hermes 会提示你 /new，然后"读取状态文件继续"

Step 6: 全部完成后，要求 Hermes 生成 WP
```

---

## 九、当前环境已配置的技能

| 技能 | 用途 |
|------|------|
| `hermes-long-session-state-management` | 长任务状态管理，跨 /new 续接 |
| `hermes-local-forensics-model` | 本地模型配置模板 |

这两个技能会在你开始取证任务时自动加载。

---

> 💡 核心心法：**证据链 > 猜测，外部文件 > 内部记忆，单步闭环 > 长链规划。**
