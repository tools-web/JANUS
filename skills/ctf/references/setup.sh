#!/usr/bin/env bash
# CTF 工具链一键安装（Linux / VPS）。用法:
#   ./setup.sh                 只装基础
#   ./setup.sh all             装全部品类
#   ./setup.sh pwn web crypto  只装这几类
#   在任意位置加 cn 走国内 pip 源，例: ./setup.sh all cn
# 只在你自己的机器 / 比赛 VPS 上跑；缺 sudo 就去掉 sudo 用 root 跑。大工具(Ghidra/IDA/foundry/docker 版 sage)按需手动装。
set -uo pipefail
PIP="pip3 install --quiet"
for a in "$@"; do [ "$a" = cn ] && PIP="pip3 install --quiet -i https://pypi.tuna.tsinghua.edu.cn/simple"; done
APT(){ sudo apt-get install -y "$@" 2>/dev/null || apt-get install -y "$@" 2>/dev/null || echo "  (apt 装不上 $*，手动看下)"; }

base(){ echo "[*] base"; APT python3-pip git curl wget build-essential file xxd binutils; $PIP requests httpx; }
pwn(){ echo "[*] pwn"; $PIP pwntools ROPgadget; APT gdb; command -v one_gadget >/dev/null || gem install one_gadget 2>/dev/null; APT patchelf; }
reverse(){ echo "[*] reverse"; APT radare2 upx-ucl; $PIP angr z3-solver capstone uncompyle6 decompyle3; }        # Ghidra/IDA 另装；upx 脱壳；uncompyle6/decompyle3 反编译 .pyc
crypto(){ echo "[*] crypto"; $PIP pycryptodome gmpy2 sympy pwntools; APT sagemath 2>/dev/null || echo "  sage 用 docker sagemath/sagemath"; }
web(){ echo "[*] web"; $PIP requests httpx fenjing git-dumper; APT sqlmap; }   # fenjing: SSTI(Jinja2) WAF 绕过；git-dumper: .git 源码泄露拖取
forensics(){ echo "[*] forensics/misc"; APT binwalk foremost exiftool steghide outguess tshark sleuthkit pngcheck zbar-tools sox multimon-ng; $PIP volatility3 TyphonBreaker ddddocr opencv-python-headless rarfile pillow; gem install zsteg 2>/dev/null; APT tesseract-ocr tesseract-ocr-chi-sim; }   # TyphonBreaker: pyjail；ddddocr: 验证码/图像文字 OCR（比 tesseract 强，模型看不了图时首选）；rarfile: rar 处理
blockchain(){ echo "[*] blockchain"; $PIP web3 eth-account; }
ai(){ echo "[*] ai"; $PIP numpy fickling; }
crack(){ echo "[*] crack"; APT hashcat john fcrackzip; command -v hashcat >/dev/null || echo "  (apt 没有 hashcat 就去 hashcat.net 下)"; [ -f /usr/share/wordlists/rockyou.txt.gz ] && gunzip -k /usr/share/wordlists/rockyou.txt.gz 2>/dev/null; [ -f /usr/share/wordlists/rockyou.txt ] && echo "  字典就绪: /usr/share/wordlists/rockyou.txt" || echo "  字典没有就: wget 下 rockyou.txt。记住默认用掩码别甩 rockyou（见 bruteforce.md）"; }

# 开局自检：一条命令看齐工具链（不装东西，缺啥再 ./setup.sh <类别>）
check(){ echo "[*] CTF 工具自检（缺的: ./setup.sh <类别>）";
  for t in file binwalk foremost exiftool steghide tshark sleuthkit hashcat john fcrackzip sqlmap radare2 upx gdb nc zbarimg zsteg; do printf "  %-12s " "$t"; command -v "$t" >/dev/null 2>&1 && echo OK || echo "-- 缺"; done
  for m in pwn Crypto PIL numpy ddddocr fenjing capstone z3 volatility3 rarfile; do printf "  py:%-11s " "$m"; python3 -c "import $m" >/dev/null 2>&1 && echo OK || echo "-- 缺"; done
  for d in ~/.solo/skills/ctf-kb/tools/hashcat-6.2.6/hashcat.exe ~/.solo/skills/ctf-kb/tools/sqlmap/sqlmap.py ~/.solo/skills/ctf-kb/wordlists/rockyou.txt; do printf "  %-12s " "$(basename "$d")"; [ -e "$d" ] && echo OK || echo "-- 缺"; done; }
[ "${1:-}" = check ] && { check; exit 0; }

base
for x in "$@"; do
  case "$x" in
    all) pwn; reverse; crypto; web; forensics; blockchain; ai; crack;;
    pwn|reverse|crypto|web|forensics|blockchain|ai|crack) "$x";;
    cn) :;;
    *) echo "跳过未知项: $x";;
  esac
done
echo "[done] 完成。验证: python3 -c 'import pwn' ; which gdb radare2 binwalk vol"
