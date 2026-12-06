
# Server Forensics From Blog Playbook

## 目标

这个 skill 不是泛泛而谈，而是把一批实战博客里反复出现的**题型 → 方法 → 命令 → 验证 → 坑点**固化下来，方便服务器取证题直接套用。

## 高频题型与打法

### 1. 环境恢复 / 服务起不来

**适用题型**
- 服务器检材
- 网站打不开
- 数据库表是空的
- Docker 容器 Exited
- 题目问容器、镜像、映射端口、虚拟磁盘位置

**标准方法**
1. 先恢复环境拓扑，不要直接搜答案
2. 先看磁盘与挂载，再看 Docker，再看 Web/DB
3. 如果业务表为空，优先怀疑：挂载丢失、容器映射错、导错库、服务没起、看错实例

**常用命令**
```bash
fdisk -l | grep sd[b-z]
lsblk
blkid
tune2fs -l /dev/sdb1 | grep "Last mounted"
mount /dev/sdb1 /data
systemctl start docker
docker ps -a --no-trunc
docker inspect <ID>
docker exec <ID> env
curl -I http://127.0.0.1:PORT/
```

**验证**
- `docker ps -a` 确认容器状态
- `docker inspect` 确认挂载、环境变量、端口映射
- `curl -I` / 实际访问确认 Web 活着
- `mysql -e "SHOW DATABASES;"` 确认数据源对上

**高频坑点**
- Docker 容器 ID 会变，不能沿用旧记录
- 宿主机 3306 ≠ 实际题目库端口
- 空表不代表没数据，可能是挂错盘 / 连错库
- `docker-compose` 项目应优先回看 compose 与挂载目录

---

### 2. Web 题 / 源码审计 / 数据库配置定位

**适用题型**
- 问数据库地址、账号、密码、端口
- 问网站框架、业务字段含义、管理员登录、支付/提现逻辑
- ThinkPHP / PHP / Nginx / Apache 网站题

**标准方法**
1. 从 Web 根目录和配置文件定位代码
2. 先找 `.env` / `config/*/database.php`
3. 再找路由/控制器/模型/SQL
4. 字段含义不要猜，必须看源码或 `runtime/temp`

**常用命令**
```bash
grep DocumentRoot /etc/httpd/conf/httpd.conf
grep Listen /etc/httpd/conf/httpd.conf
grep -r "root" /etc/nginx/conf.d/
find /www /var/www /home -name ".env" 2>/dev/null
find /www /var/www /home -name "database.php" 2>/dev/null
grep -rn 'clock\|top\|status\|type\|reason\|geoip' /path/runtime/temp/
grep -rn '字段名' /path/app /path/runtime/temp /path/config
```

**验证**
- 配置文件里的库连接和容器里的真实服务能对上
- 业务字段在“展示路径”和“写入路径”都能找到
- 对 `clock/top/status/type/reason/geoip` 这类字段，至少找到一处代码/模板解释其业务含义

**高频坑点**
- 前端文案不等于真实字段语义
- `runtime/temp` 编译模板经常比源模板更容易看到真实展示逻辑
- 只看“读取”不看“写入”容易误解状态字段

---

### 3. 数据库题 / 财务题 / 推荐关系题

**适用题型**
- 充值、提现、流水、推荐关系、管理员登录、订单归属
- 字段映射、状态值含义、库表来源确认

**标准方法**
1. 先 `DESC` / `SHOW CREATE TABLE`
2. 再查小样本 `LIMIT 5`
3. 再查目标值
4. 财务、推荐关系、管理员行为必须交叉验证

**常用命令**
```bash
docker exec <ID> mysql -u root -p'PASS' --default-character-set=utf8 -e "SHOW DATABASES;"
docker exec <ID> mysql -u root -p'PASS' DB --default-character-set=utf8 -e "DESC table_name;"
docker exec <ID> mysql -u root -p'PASS' DB --default-character-set=utf8 -e "SELECT * FROM table_name LIMIT 5;"
docker exec <ID> mysql -u root -p'PASS' DB --default-character-set=utf8 -e "SELECT COUNT(*) FROM table_name;"
sqlite3 file.db ".tables"
sqlite3 file.db "SELECT * FROM table LIMIT 5;"
```

**交叉验证示例**
- 提现：`cash` 表 + `finance` 表
- 推荐关系：用户表字段 `top` + 下级数量统计 + 页面展示逻辑
- 管理员登录：数据库记录 + 面板日志 + Web/系统日志

**高频坑点**
- 中文查询忘记 `--default-character-set=utf8`
- 先查值后理解字段，容易把 display id 当真实 id
- 推荐/返利题经常要区分：用户 ID、商户号、上级 ID、邀请码

---

### 4. Docker 映射 / 镜像 / 虚拟磁盘类题

**适用题型**
- 问 Docker 安装日期、镜像数、容器映射、代理端口、虚拟磁盘位置

**标准方法**
1. 先看 `docker ps -a`
2. 再 `docker inspect`
3. 再从 compose / daemon / 代理配置反推题目答案

**常用命令**
```bash
docker ps -a --no-trunc
docker inspect <ID>
docker images
docker info
cat /etc/docker/daemon.json
find /etc/systemd/system /lib/systemd/system -name '*docker*' -type f
```

**验证**
- 端口以 inspect 暴露值为准，不以猜测为准
- 存储路径以 Docker 数据根目录 / 挂载文件为准

**高频坑点**
- 镜像名、容器名、项目名经常不同
- 代理配置可能在 daemon.json、systemd drop-in 或 compose 环境里

---

### 5. Android / App 与服务器联动题

**适用题型**
- 手机 + 服务器联合取证
- QQ/社交/加密相册/红包类
- 先从 App 提取 uid/key，再进服务器/数据库继续

**标准方法**
1. 先看 MMKV / 配置 / 缓存找 uid、token、密钥
2. 解密数据库或调用 App 内函数得到关键参数
3. 再把参数带回服务端、接口、数据库、日志里交叉验证

**常用命令/方法**
```text
- MMKV 中取 uid / 配置项
- logcat 看报错与权限问题
- JADX 忽略校验看额外 dex
- Frida attach 优先于 spawn（遇反调试时）
- curl 本地接口验证 App 内逻辑
- Python 编写 base64/AES-CBC 解密脚本
```

**高频坑点**
- 高版本仿真白屏可能只是权限问题，先看 logcat
- spawn 模式被杀时可尝试 attach 模式
- 媒体/消息/附件题常要把数据库记录与文件路径关联起来

---

### 6. 编码 / 解密 / 压缩 / SQL 修复题

**适用题型**
- Base64、AES-CBC、Bcrypt、压缩包密码、导库报错

**常用方法**
```bash
echo 'STR' | base64 -d
7za x -pPASS file.zip
sed -i "s/'0000-00-00 00:00:00'/'2019-01-01 00:00:00'/g" dump.sql
```

**Python 常见用途**
- 写 AES-CBC + Base64 解密脚本
- 写掩码/字典攻击脚本
- 写数据清洗与导库辅助脚本

**高频坑点**
- `unzip` 不支持 WinZip AES method 99，用 `7za`
- 节点环境不好使时，不要死磕，直接切 Python 验证

## 题型 → 首选路径速查

| 题型 | 首选路径 |
|---|---|
| 网站打不开 | 挂载 → Docker → 端口映射 → Web 配置 → curl |
| 数据库地址/密码 | `.env` → `database.php` → `docker inspect` → 实际连接测试 |
| 字段含义 | 表结构 → 源码 → `runtime/temp` → 页面展示 |
| 提现/充值/财务 | 业务表 → 流水表 → 日志/页面 → 交叉验证 |
| 推荐关系 | 用户表 `top` / 邀请码 → 源码解释 → 数量统计 |
| 管理员登录 | 面板日志 / Web 日志 / DB 记录 / 系统登录日志 |
| Docker 镜像/端口/路径 | `docker ps -a` → `docker inspect` → compose / daemon 配置 |
| App 联动服务器 | MMKV/配置取 key → 解密/Hook → 请求/数据库验证 |

## 输出要求

每次得出方法结论时，都按下面结构记录：
- 题型
- 首选路径
- 关键命令
- 关键证据
- 交叉验证
- 坑点
- 最终答案格式注意事项
