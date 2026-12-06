# 编码识别与逐层解码

思路：**识别特征 → 解一层 → 对结果重新识别**，直到出 flag 或可读文本。多层编码是常态。CyberChef 的「Magic」能自动猜链路，手头没有就按下表认。

## 常见编码的识别特征

| 特征 | 多半是 | 解码 |
|---|---|---|
| `A-Z a-z 0-9 + /`，长度 4 的倍数，`=` 结尾 | Base64 | `base64 -d`；URL 变体用 `-`/`_` → 先 `tr '_-' '/+'` |
| 只有 `A-Z 2-7`，`=` 填充 | Base32 | `base32 -d` |
| 全是 `0-9a-f`，偶数长度 | Hex | `xxd -r -p`；`echo ... | xxd -r -p` |
| `0-9a-fA-F` 但带 `\x` / `0x` | 转义 hex | python `bytes.fromhex` / 去前缀 |
| 可见字符很杂、含 `!#$%&` 等，85 个字符集 | Base85 / ASCII85 | python `base64.a85decode` / `b85decode` |
| 不含 `0 O I l`，长度不定 | Base58（比特币） | python `base58` |
| `%41%42` | URL 编码 | python `urllib.parse.unquote` |
| `&#65;` / `&amp;` | HTML 实体 | python `html.unescape` |
| `=41=42`，`=` 后跟 hex，73 字符换行 | Quoted-Printable | python `quopri` |
| `begin 644 …` 开头 | uuencode | `uudecode` |
| 字母整体平移、`n` 还是字母 | ROT13 / 凯撒 | `tr 'A-Za-z' 'N-ZA-Mn-za-m'`；未知位移爆 25 个 |
| 含标点也变 | ROT47 | python 对 `33..126` 平移 47 |
| `.- / -...`、点划 | Morse | 空格分字母、`/` 分词，查表 |
| 全大写 A/B 成组（5 个一组） | 培根 Bacon | 两种字母 →01→查表 |
| `+ - < > [ ] . ,` | Brainfuck | 在线解释器 / `bf` |
| `[ ] ( ) ! +` | JSFuck | 浏览器 console 跑 / 在线反混淆 |
| 只有空格 tab 换行 | Whitespace | `cat -A` 看清，Whitespace 解释器 |
| 中文一/零、音符、emoji 等成对 | 自定义二进制映射 | 两类符号 →01→8 位一字节 |
| 一长串十进制数，每个 < 128 或 < 1114112 | charcode / Unicode 码点 | python `''.join(chr(int(x)) for x in …)` |

## 认不出时
- `echo -n '串' | wc -c` 看长度规律；统计字符集（`fold -w1 | sort -u`）。
- 试 Base64 → 若解出的还是“乱码”，对结果再识别（常见 Base64→hex→gzip）。
- `binwalk`/`file` 认解出来的 blob：可能是 gzip/zlib/zip/png（`xxd | head` 看 magic：`1f8b`=gzip、`504b`=zip、`89504e47`=png、`78 9c`=zlib）。
- 多表 / 换表密码（Vigenère 之类）归到 crypto，加载 `ctf-crypto` 思路或用 quipqiup / dcode。

## 趁手的命令
```bash
echo -n "SGVsbG8=" | base64 -d
echo -n "48656c6c6f" | xxd -r -p
python3 -c "import base64,sys;print(base64.b85decode(sys.argv[1]))" '<b85>'
echo "Uryyb" | tr 'A-Za-z' 'N-ZA-Mn-za-m'        # rot13
# 解出的 blob 认类型再往下
echo -n "$DATA" | base64 -d | xxd | head
echo -n "$DATA" | base64 -d | zcat 2>/dev/null   # 套了 gzip
```
解出的中间结果和每层是什么都记进 Notes，方便回溯哪层错了。
