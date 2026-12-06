# 爆破原则（别漫无目的、别慢）

爆破是**最后手段**，而且一旦要爆破就得**用对方法、按 keyspace 选工具**，几秒能解决的别跑几小时。核心一句话：**先估算搜索空间，知道结构就用掩码(mask)枚举，别一上来甩 rockyou 大字典。**

## 决策顺序（照着走）
1. **先别爆破**：重新审题、找逻辑漏洞、抠题面点名的文件、要官方提示。爆破前问自己"正路走完了吗"。
2. **估算 keyspace**，再决定：
   - **很小（≤ ~10^7）**：直接本地秒破，别犹豫。4 位数字=10^4、6 位数字=10^6、已知 charset 的短口令、zip 已知长度——这些**几秒的事**。
   - **中等（10^7 ~ 10^9）**：有掩码/结构就跑，几秒到几分钟；纯盲跑要掂量。
   - **很大（> ~10^10）/ 无结构**：基本别指望爆破，回去找线索。跑一阵没产出就**停**、换思路，别空占 CPU（用户多次因无产出爆破叫停任务）。
3. **掩码优先于字典**：只要知道结构（位数 / 字符集 / 前后缀），用 mask 精确枚举，keyspace 小到可穷举——比甩字典快几个数量级。
4. **默认不要用 rockyou**：rockyou 1400 万行，跑一遍又慢又大多没用。**只有**"确定是人为设的弱口令、且完全没有结构线索"才用，而且先跑常见 top 子集（如前 10 万行）再上全量。
5. **远程服务别在线爆破**：有频率限制 / 风控，还可能封号。把哈希 / 密文 / 加密包**下载下来离线爆**。

## 按题型选工具
| 场景 | 首选 | 命令示例 |
|---|---|---|
| 纯数字 N 位 | hashcat 掩码 / python | `hashcat -a 3 -m <mode> hash '?d?d?d?d'`（4位，秒级）；或 `for i in $(seq -w 0 9999)` |
| 哈希已知明文结构 | hashcat 掩码 | `hashcat -a 3 -m 0 md5.txt 'flag{?l?l?l?l}'` |
| 哈希·真弱口令 | hashcat 字典（先小字典） | `hashcat -a 0 -m 0 hash.txt top10k.txt`，不行再 rockyou |
| zip 伪加密 | 改标志位，不用爆 | `ctfkit.zip_fix_pseudo_encrypt` / `7z` |
| zip 已知长度口令 | fcrackzip / john | `fcrackzip -b -c1 -l4 -u a.zip`（4位数字 `-c1`）；或 `zip2john a.zip>h; john --mask='?d?d?d?d' h` |
| zip 真弱口令 | john/hashcat + 字典 | `zip2john a.zip>h; john --wordlist=rockyou.txt h` |
| 已知哈希找明文 | 先查在线库（CMD5/somd5）再本地 | 别本地盲爆常见哈希，很多直接查得到 |

## hashcat 速查
- 模式 `-m`：`0`=MD5 `100`=SHA1 `1400`=SHA256 `1700`=SHA512 `3200`=bcrypt `1000`=NTLM `13600`=ZIP。`--example-hashes` 查格式。
- 攻击 `-a`：`3`=掩码(brute)、`0`=字典、`6`=字典+掩码、`7`=掩码+字典。
- 掩码字符集：`?d`数字 `?l`小写 `?u`大写 `?a`全部可见 `?s`符号 `?h`十六进制小写。自定义 `-1 ?l?d` 再用 `?1`。
- 常用：`hashcat -a 3 -m 0 hash.txt '?d?d?d?d?d?d'`（6位数字）；`--increment` 变长；`--show` 看已破；`-O` 优化内核；`--potfile-disable` 重跑。
- 没 GPU 也行：4-6 位数字 / 短掩码 CPU 也是秒级，别因为"没显卡"就不用。

## 工具与字典位置
- hashcat：Linux `apt install hashcat`（或 `references/setup.sh crack`）；**本机 Windows 已装好**，在 `~/.solo/skills/ctf-kb/tools/hashcat-6.2.6/hashcat.exe`（有 NVIDIA GPU，4 位数字秒破）。首次跑会编译内核稍慢、之后很快；"CUDA SDK Toolkit not installed" 只是 warning，照样用 GPU。同目录 `7zr.exe` 可解其它 `.7z`。
- 字典 rockyou：常在 `/usr/share/wordlists/rockyou.txt`（Kali 自带，可能是 .gz 先 `gunzip`），或 `~/.solo/skills/ctf-kb/wordlists/rockyou.txt`。**记住默认不用它**，先掩码 / 小字典。
- fcrackzip / john(John the Ripper)：`apt install fcrackzip john`。
- 纯数字 / 小空间场景，`ctfkit.py` 里的 `md5_crack` / `zip_bruteforce(digits=N)` 直接 import 就能秒破，不必动 hashcat。
