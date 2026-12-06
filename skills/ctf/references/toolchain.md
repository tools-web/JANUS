# CTF 环境自检与补齐

做题前 `which` / `--version` 看要用的工具装没装，缺的按需装（别一股脑全装，用到再装）。国内 VPS 换源更快。

## 0. 先翻你自己的技能 tools 目录（现成脚本，别重写）
做题沉淀的脚本放在你的 CTF 技能 tools 目录（如 `~/.solo/skills/ctf-kb/tools/`）。用前先 `ls` 一眼，能直接调用 / import 就别重写：
- `ctfkit.py`：实战通用工具箱（流量重组 / LSB 隐写 / 音频 DTMF/摩斯 / 编码古典密码 / zip 处理），`sys.path.insert(0, '<该目录>'); from ctfkit import *`。
- `decode.py '<数据>'`：多编码盲试（base16/32/58/64/85、hex、url、morse、二进制、rot）；`--chain` 逐层剥、`--only <编码>` 指定、`-` 读 stdin。
- `xor.py brute/key/keystr/guesslen '<数据>'`：XOR 单字节爆破 / 重复密钥 / 猜 key 长度。
- `rsa.py decrypt|fermat|wiener|smalle|common …`：RSA 常见攻击（已知因子 / 近素数 Fermat / 小 d Wiener / 低指数 / 共模）。
跑通的新脚本也存回这个目录，下次同类题直接用（= 把工具「长」在工作机上）。

## 0.5 专项题的成熟武器（没装就装，首选 pip）
- **SSTI（Jinja2 模板注入）**→ **Fenjing**：`pip install fenjing`。`fenjing scan --url http://x/`（自动找参数打）、`fenjing crack --url http://x/ --method GET --inputs name`、`fenjing crack-path --url http://x/hello/`、`fenjing crack-request -f req.txt`（请求里放 `PAYLOAD`）、`fenjing crack-keywords -k app.py -c 'ls /'`（按源码黑名单生成）。库用法 `from fenjing import exec_cmd_payload`，传一个 `waf(payload)->bool` 即可。
- **SQL 注入**→ **sqlmap**：`pip install sqlmap` 或 `apt install sqlmap` 或 clone。`sqlmap -u 'http://x/?id=1' --batch --dbs` → `-D 库 --tables` → `--dump`；POST/Cookie/header 注入加 `--data/--cookie/-H`，有 WAF 加 `--tamper`。
- **pyjail（受限 Python 逃逸）**→ **Typhon**：`pip install TyphonBreaker`（纯标准库、仅 Linux）。脚本里 `import Typhon` 放在调用正上方：`Typhon.bypassRCE(cmd, banned_chr=[...], banned_re=..., local_scope=..., max_length=...)`；或 `typhonbreaker webui` 开网页版（:6240）。
- 其它常用见下方分类。

## 按类别常用工具
- **pwn**：`pip install pwntools`；gdb + `pwndbg`（或 gef/pwngdb）；`one_gadget`(`gem install one_gadget`)、`ropper` / `ROPgadget`、`seccomp-tools`、`patchelf`、`pwninit`、libc-database。
- **reverse**：`radare2`/rizin、Ghidra（headless：`analyzeHeadless`）、IDA（有就用）；angr `pip install angr`、`pip install z3-solver`、`capstone`；脱壳 `upx -d`；`.pyc` 反编译 `pip install uncompyle6 decompyle3`（新版 py 用 `pycdc`）；APK 用 `jadx`/`apktool`/`frida`；.NET 用 dnSpy；WASM 用 `wabt`。
- **crypto**：`pip install pycryptodome gmpy2 sympy`；SageMath（`apt install sagemath` 或 docker `sagemath/sagemath`）；`pip install fpylll`（格）。
- **web**：`pip install requests httpx`；`sqlmap`、`ffuf`/`dirsearch`、`jwt_tool`、`nuclei`；Burp（本地）。
- **forensics / misc**：`apt install binwalk foremost exiftool steghide outguess tshark sleuthkit pngcheck`；`pip install volatility3`；`gem install zsteg`；`zbar-tools`（zbarimg）、`multimon-ng`、`sox`、`stegseek`、`fcrackzip`、`bkcrack`、`rarfile`。
  - **OCR（模型看不了图时首选）**：`pip install ddddocr`——验证码 / 短文字比 tesseract 准：`import ddddocr; print(ddddocr.DdddOcr(show_ad=False).classification(open('x.png','rb').read()))`；整段文字再用 `tesseract -l eng+chi_sim`。图像处理 `pip install opencv-python-headless pillow numpy`。
- **blockchain**：`pip install web3 eth-account`；foundry（`curl -L https://foundry.paradigm.xyz | bash && foundryup`，提供 `cast`/`forge`）；`slither-analyzer`。
- **ai**：`pip install torch transformers numpy fickling`（fickling 审计恶意 pickle，别直接 load 不受信模型）。

## 国内加速
- pip：`-i https://pypi.tuna.tsinghua.edu.cn/simple`
- apt：换清华 / 阿里源
- GitHub 下载慢：用镜像（ghproxy 等）或让用户代传。

长时间安装（SDK / 大工具）挂后台，别卡在前台超时。装了什么、怎么用记进 Notes，方便复现。
