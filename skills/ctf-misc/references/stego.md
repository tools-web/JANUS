# 隐写清单（图片 / 音频 / 文本）

通用顺序：**认类型 → 看元数据 → 看附加 / 嵌入数据 → 再上专项隐写工具**。先快后深，别一上来就爆破。

## 任何文件先过一遍
```bash
file x; exiftool x; strings -n 8 x | head -50
binwalk x            # 里面套没套别的文件
xxd x | head; xxd x | tail      # 头尾 magic / 多出来的块
binwalk -e x         # 自动提取嵌入文件（或 foremost x）
```
常见 magic：`89504E47`=PNG、`FFD8FF`=JPG、`474946`=GIF、`425A68`=bz2、`1F8B`=gzip、`504B0304`=zip、`52617221`=rar。文件尾部“本不该有”的数据块是附加隐写的典型。

## 图片
- **PNG / BMP（无损）→ LSB**：`zsteg -a x.png`（最顺手，自动试各通道各位）；`zsteg -E b1,rgb,lsb,xy x.png` 提具体通道；手写 LSB 用 PIL 取每像素最低位。
- **JPG（有损）→ 带口令的隐写**：`steghide extract -sf x.jpg`（口令来自题目线索，没有就 `stegseek x.jpg wordlist` 爆）；`outguess -r x.jpg out`；`jsteg`/`F5` 变体对应各自工具。
- **通道 / 位平面**：Stegsolve（逐通道、逐位平面、XOR、拼合）或一键 `aperisolve`（本地 / 在线，自动跑 zsteg+steghide+binwalk+位平面）。
- **调色板 / 索引色**：看调色板有没有被改、相邻色差藏信息。
- **PNG 结构**：异常 / 多出的 chunk（`pngcheck -v x.png`）；被改过的 `IHDR` 宽高（图被截短，改回高度露出下半张）；`IDAT` 后面的附加数据；CRC 错误往往是被手动改过的线索。
- **GIF**：逐帧拆（`convert x.gif f%03d.png`），信息可能分散在各帧或帧间差异 / 帧延时里。
- **双图对比**：给了两张几乎一样的图 → 逐像素相减（`compare`/PIL）找差异位。
- **像素即数据**：某行 / 某列像素值直接是 ASCII / 01，别只当图看。

## 音频
- 频谱图：`sox in.wav -n spectrogram -o spec.png`，或 Sonic Visualiser / Audacity（flag 常画在频谱高频段）。
- Morse：波形长短音翻译，或 `multimon-ng -t wav -a MORSE_CW in.wav`。
- DTMF：`multimon-ng -t wav -a DTMF in.wav`。
- SSTV（像 modem 噪声）：`qsstv` 解成图片。
- LSB / 声道：取样本最低位拼 bit；左右声道相减。

## 文本 / 零宽
- **零宽字符**（U+200B/200C/200D/FEFF，肉眼看不见）：`grep -P '[\x{200b}-\x{200f}\x{feff}]'`，或用 unicode steg 解码器（0/1 映射到两种零宽字符）。
- **空白隐写（SNOW）**：行尾空格 / tab 编码 → `cat -A` 显出来，`stegsnow -C x.txt`。
- **同形字 / 变音符**：正常字母里混入外观相同的 Unicode（西里尔 а、希腊 ο）→ 列出每个码点看异常。
- **格式字符**：Word/PDF 里字体颜色设成背景色、超小字号、首字母藏信息。

## 原则
每确认一处就记 Notes：文件、用的工具和完整命令、提取出的数据、offset。解出新文件就回到「任何文件先过一遍」重新识别——隐写里套隐写、图里套压缩包很常见。工具没装先装（`apt install zsteg steghide outguess sox multimon-ng zbar-tools pngcheck`，zsteg 是 `gem install zsteg`）。
