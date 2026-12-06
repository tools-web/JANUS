---
name: ctf-crypto
label: Crypto
description: 密码学题（密文 + 参数、RSA/ECC、AES 模式、哈希、PRNG、格密码等）时加载：先从参数和结构识别方案和它的弱点，再写脚本做针对性攻击或解码。纯编码 / 古典 / 隐写归 misc，这里管需要数学攻击的。
---

# Crypto 方法论

## 0. 第一步必调内置 `CryptoSolve` 与 `CyberDecode`（零 Python 依赖毫秒求解！）
在写任何 Python 脚本或尝试 `import gmpy2`（Windows 常缺 C 编译环境）之前，**先把已知参数直接喂给内置 `CryptoSolve`**：
- **RSA 一把梭**：`CryptoSolve(action="rsa", n="...", e="...", c="...", dp="...", pem_path="...", n_list=[...], e_list=[...], c_list=[...])` —— 原生 BigInt 自动依次尝试：ASN.1 PEM/DER 公私钥提取、共模攻击、多模数批量 `gcd` 公因子分解、Håstad 广播 CRT、`dp`/`dq` 泄露恢复、小指数 $(c + k\cdot n)^{1/e}$ 精确开根、Wiener 连分数、小素数试除、Fermat 近素数分解、非互素 `e=2` Rabin 四根（Tonelli-Shanks + CRT）以及 Pollard $p-1$ / Brent $\rho$！
- **古典密码一把梭**：`CryptoSolve(action="classical", cipher="vigenere_auto"|"playfair"|"hill"|"autokey"|"polybius"|"route"|"keyboard", text="...", key="...")` —— 支持无密钥维吉尼亚自动破译（融合任意位置 `flag{` 已知明文锚定 + IoC + 对数似然）、$2\times2$ / $3\times3$ Hill 矩阵求逆、曲路密码（螺旋/蛇形/转置矩阵枚举）与键盘密码（QWERTY 替换/坐标/九宫格 T9）。
- **伪随机数 (PRNG) 与流密码一把梭**：`CryptoSolve(action="prng", prng_mode="auto"|"lcg"|"truncated_lcg"|"mt19937"|"lfsr", ...)` —— 原生支持未知参数 LCG `(m, a, c)` 恢复、**截断 LCG (Hidden Number Problem，传 `m, a, c, shift, outputs` 自动建 Kannan 格做 BigInt LLL 恢复完整状态)**、32-bit MT19937 624 状态克隆，以及 **GF(2) LFSR**（已知 `mask` 高斯消元回推初始状态，未知 `mask` 自动跑 Berlekamp-Massey）！
- **格约化 (LLL) 一把梭**：`CryptoSolve(action="lll", basis=[[...], ...])` —— 纯 Node 精确有理数 BigInt LLL 格基约化（最高 48×48），无需 SageMath / `fpylll` 即可直接求解 HNP、背包密码与小根格构造！
- **对称与逆向分组/流密码一把梭**：`CryptoSolve(action="symmetric", cipher="auto"|"sm4"|"xxtea"|"xtea"|"tea"|"rc4"|"aes"|"des"|"3des", key="...", iv="...", ciphertext_hex="...")` —— 纯 Node 精确实现国密 **SM4 (GM/T 0002-2012 ECB/CBC/CTR)**、**TEA / XTEA / XXTEA**（支持自定义 `delta`/`rounds`/LE·BE 双端自动寻优）、**RC4**（含 `drop`）以及兼容 OpenSSL 3 的 **DES / 3DES / AES**（密钥支持 `hex:` / `utf8:` / `utf16le:` / `b64:` 前缀）！
- **多层编码 / 自定义换表 Base64·32·58 / CryptoJS `Salted__` / KeyFC V1·V2 佛曰·如是我闻** → 直接调 `CyberDecode(input=..., alphabet="...", cipher_key="...")` 或 `FastScan(action="xor")`。
- **需要手写定制脚本时（如格约化 LLL、Coppersmith、ECC、PRNG、AES 模式）**：Python 3.8+ 标准库自带 `pow(a, -1, m)`（模逆）与 `math.isqrt(n)`（精确整数平方根），无需依赖 `gmpy2`！

## RSA（最常考）
按给的参数选攻击：
- e 很小（3）+ 无填充 → 直接开 e 次方根 / 广播攻击（CRT, Håstad）。
- d 很小 → Wiener / Boneh-Durfee。
- 两个 n 共享因子 → `gcd` 直接分解；n 的 p、q 相近 → Fermat。
- 相同 n 不同 e 加同一 m（共模）→ 扩展欧几里得。
- 已知 p 高/低位、m 高位、e·d 等 → **Coppersmith**（sage `small_roots`）。
- 给了 LSB/奇偶 oracle → LSB oracle 二分恢复 m。
- n 可分解（小因子 / 特殊构造）→ factordb、yafu、ECM。
- 多素数、d 泄露、dp/dq（CRT 泄露）各有套路。

## 其它方案
- **ECC**：曲线参数异常 → 光滑阶（Pohlig-Hellman）、奇异曲线、MOV、Smart（p 阶=p）、无效曲线、ECDSA 重用 k / 弱 k 恢复私钥。
- **AES / 分组**：ECB（分块重排 / 字节级爆破 cut-and-paste）、CBC（字节翻转、**padding oracle**）、CTR/OFB（nonce 重用 → 异或）、GCM（nonce 重用伪造）。
- **哈希**：length extension（`hashpump`，MD5/SHA1/SHA256 的 MAC=hash(secret‖msg)）、碰撞、彩虹/字典（有来源再爆）。
- **PRNG**：LCG（几个输出解参数）、Mersenne Twister（624 个输出恢复状态 `randcrack`）、`random` 种子爆破、时间种子。
- **格 / LWE**：隐藏数问题、背包、ECDSA 弱 k、Coppersmith 本质 → LLL / BKZ 约化 + CVP（sage / fpylll）。
- **离散对数**：光滑阶 Pohlig-Hellman、Pollard rho/kangaroo、index calculus。

## 做法
从结构和参数判定 → 写脚本（先小参数验证思路再上真参数）→ 跑出 key/明文再确认稳定复现。展示识别弱点的推理，不只给结果。卡住就把已知参数和排除的攻击记进 Notes；解出 flag 按 `ctf-platform` 纪律提交。
