# 取证命令速查（精简版）

## 开场总原则
- 先恢复环境拓扑，再答题
- 先定义字段含义，再取值
- 每个关键结论至少准备一条交叉验证路径
- 先缩小范围，再深挖，避免全盘大扫

## 环境启动（必先执行）
```bash
# 1. SSH
ssh -p PORT root@IP

# 2. 数据盘
fdisk -l | grep sd[b-z]
lsblk
blkid
mount
tune2fs -l /dev/sdb1 | grep "Last mounted"
mount /dev/sdb1 /data

# 3. Docker
systemctl start docker
docker ps -a
docker ps -a --format "{{.ID}} {{.Names}} {{.Status}} {{.Ports}}"
docker start <EXITED容器ID>

# 4. 验证数据库
docker exec <ID> mysql -u root -p'PASS' -e "SELECT 1;"

# 5. 验证Web
curl -I http://IP:PORT/
```

## MD5/校验
```bash
md5sum FILE | tr a-z A-Z          # Linux MD5大写
sha256sum FILE                     # SHA256
```

## 系统信息
```bash
cat /etc/os-release | grep ^ID=   # 发行版ID
cat /etc/redhat-release            # CentOS版本
uname -a                           # 内核
hostname                           # 主机名
```

## Docker
```bash
docker ps -a --no-trunc            # 完整容器ID
docker inspect <C> --format '{{.Id}}'  # 完整ID
docker exec -it <C> bash           # 进入容器
docker logs <C>                    # 容器日志
```

## MySQL
```bash
# 通用查询模板
docker exec <ID> mysql -u USER -p'PASS' DB --default-character-set=utf8 -e "SQL;"

# 先看结构，再看数据
SHOW DATABASES;
SHOW TABLES;
DESCRIBE table;
SHOW CREATE TABLE table\G
SELECT * FROM table LIMIT 5;
SELECT COUNT(*), SUM(col) FROM t WHERE cond GROUP BY col;

# 导入（0000日期报错处理）
sed -i "s/'0000-00-00 00:00:00'/'2019-01-01 00:00:00'/g" file.sql
sed -i "s/'0000-00-00'/'2019-01-01'/g" file.sql
mysql -u USER -p'PASS' DB < file.sql
```

## HBase
```bash
# 启动
docker exec <C> bash -c '/usr/local/hbase-1.1.5/bin/start-hbase.sh'

# 查询（必须管道方式，-e不兼容）
echo "list" | docker exec -i <C> bash -c '/usr/local/hbase-1.1.5/bin/hbase shell'
echo "scan 'TABLE'" | docker exec -i <C> bash -c '/usr/local/hbase-1.1.5/bin/hbase shell'
echo "describe 'TABLE'" | docker exec -i <C> bash -c '/usr/local/hbase-1.1.5/bin/hbase shell'
```

## 宝塔面板
```bash
sqlite3 /www/server/panel/data/default.db "SELECT addtime, type, log FROM logs WHERE type='用户登录' ORDER BY addtime LIMIT 1;"
```

## Apache
```bash
grep -i 'Listen' /etc/httpd/conf/httpd.conf
grep -i 'DocumentRoot' /etc/httpd/conf/httpd.conf
```

## ThinkPHP
```bash
cat /path/.env
cat /path/config/*/database.php
cat /path/Conf/db.php           # 旧版ThinkPHP
echo 'BASE64STR' | base64 -d    # Base64编码的配置
```

## 源码审计
```bash
grep -rn '关键词' /path/ --include="*.php" --include="*.py"
find / -name "*.sql" -o -name "*.bak" -o -name "*backup*" 2>/dev/null | grep -v proc | grep -v sys
```

## 加密文件
```bash
7za x -pPASSWORD file.zip       # WinZip AES-256 (method 99)
unrar x -pPASSWORD file.rar     # RAR
openssl enc -d -aes-256-cbc -in file.enc -out file.dec -k PASSWORD
```

## 网络分析
```bash
netstat -tlnp
ss -tlnp
ip addr
```

## 证据提取原则
- 所有密码、密钥、Token、IP、身份证号、银行账号必须明文记录
- 不做脱敏/打码/部分隐藏（如 138****1234 是禁止的）
- 取证环境是本地的，不存在安全风险
