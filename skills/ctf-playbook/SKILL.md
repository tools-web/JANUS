---
name: ctf-playbook
label: 解题套路库
description: 累积你自己解过的 CTF 题套路 / 复盘 / 可复用脚本——每解出一题就把方法追加进来，下次遇到同类题先翻它。做题时可随时加载；解完一题后把这题的突破口 / 关键命令 / 坑追加到你自己的那份（写 ~/.claude/skills/ctf-playbook/SKILL.md，会覆盖这份内置启动模板）。
---

# 解题套路库（边做边长）

这是一份**会生长**的个人解题手册：每解出一题，就把它的套路蒸馏成几句追加进来；做同类题先翻这里，少走弯路。这正是「做一题、融一题的方法进技能」的落点。

## 怎么用
- **做题前 / 卡住时**：先翻一下有没有同类题的套路（按类别找），照着走。
- **解出一题后**：把这题追加一条——用 Edit / Write 把下面「条目格式」写进**你自己的** `~/.claude/skills/ctf-playbook/SKILL.md`（用户目录的这份会覆盖内置启动模板，从此越积越多；也可写项目的 `.claude/skills/ctf-playbook/SKILL.md` 只对该项目生效）。一句话能说清就别写成长文；素材直接取自 Notes 证据和你的 exp。

## 条目格式（每题一条，追加到对应类别分区下）
```
### [类别] 题名 / 考点
- 突破口：一句话说清怎么看出 / 怎么解
- 关键步骤 / 命令：最短的能复现的几行
- 坑 / 非预期：踩过的弯路、下次更快的办法
- 装了什么工具 / helper：命令，方便复用
- flag 来源：从哪拿到的
```

## 累积区（按类别，解一题加一条）
### Web

### Pwn

### Reverse

- **SWPU2019 Android2（ctf2 PCHAL-2026-0514）· APK 套 APK + 原生凯撒 + 假 MD5**
  - 突破口：`unzip -l` 外层 apk 只有一个 19 字节 classes.dex（`flag不在这里噢`）、`lib/fake.so` 是空 WPS 表格、`res/真正的apk在这里哦.txt` 0 字节，而 `res/app2.txt` 头是 `50 4b 03 04` → 它就是真 APK（改后缀即可）。
  - 关键步骤：androguard 读 dex 拿到 `MainActivity`（`Inner.run` 里 `if-lez 1e9,1e6` 恒不跳过 → `goto` 跳过 Toast，UI 是死的）→ capstone/unicorn 看 `lib/x86_64/libnative-lib.so`：`.rodata@0x2ce0` 是假 flag，中文提示说 flag 是它的加密结果；`Java_..._stringFromJNI` = `decode(buf,5); MD5Final(buf); decode(buf,5); NewStringUTF(buf)`；`_Z8MD5FinalPc` 是 `i=10; if(i>0) MD5Final(s);` 自递归死代码（unicorn 实测 32757 帧栈溢出，4 个 ABI 相同）→ 真实变换只有 `decode(+5)`。
  - 命令：`python swpu2019_android2_native_decode_rot.py attachment.apk` → `kqfl{BjQhtrj_yt-XBUZ}}` → 取内文包 `flag{}` = `flag{BjQhtrj_yt-XBUZ}`。
  - 坑：① 本机 jadx/apktool 不可用，androguard 4.x 的 API 是 `m.get_instructions()`（没有 `get_bc/get_code_offset`）；② unicorn 2.1.4 该构建 `UC_X86_REG_FS_BASE` 不生效，`mov rax,fs:[0x28]` 必须 hook 把 9 字节指令改成"置寄存器+跳过"；③ JNIEnv 是 `env -> [vtable]`，`NewStringUTF` 在 `vtable+0x538`，放 capture stub 即可拦返回串；④ ELF 的 .data 要用 vaddr→offset（.data addr 0x5000 / off 0x4000），别拿 addr 当 offset；⑤ 别信"假 flag"和 `please set you game time`。
  - 工具：`ctf-kb/tools/swpu2019_android2_native_decode_rot.py`（一键从 apk 挖内层、取 .rodata 串、unicorn 跑 .so 自己的 decode 打印 flag）、`ctf-kb/tools/android_jni_unicorn_x86_64_emu.py`（通用 JNI+unicorn x86_64 骨架：手动应用 .rela.dyn/.rela.plt、libc stub、JNIEnv vtable、canary patch）。
  - flag 来源：native `decode()` 对 rodata 串做 +5 的结果，按题目要求包 `flag{}`。

- **安洵杯2019 crackMe（ctf2 PCHAL-2026-0685）· PE 异常流混淆 + SM4 + 变表 base64**
  - 突破口：MSVC Debug CRT + `AddVectoredExceptionHandler/SetUnhandledExceptionFilter/WriteProcessMemory/VirtualProtect` 的 PE32，函数头全是 `jmp` thunk、`mov dword [eax],1`（eax=0）故意踩 AV → 校验点不在正常控制流里。先找写入"全局 char*"的 `strcmp`：`s 0x4132e0; pd` 就是 `strcmp([0x41a29c], "1UTAOIkpyOSWGv/mOYFY4R!!")` + right/wrong。
  - 关键步骤：搜 S 盒常量比猜算法快——`px @0x417900` 见到 `d690e9fecce13db7…`（SM4 S-box）+ 步长 -7 的 CK 表 ⇒ SM4；`0x412f40` 往 0x41a218 塞 `"where_are_u_now?"` 交给 `0x412680`（=SM4 key schedule，dump 0x41a218 得到 32 个标准轮密钥，与自写 key_schedule 完全一致）⇒ key 坐实；`0x412c30` 是把目标串按对交换的未处理异常过滤器；`0x413090` 是 '!' 填充的 base64，字母表 = `perm(i)=(i+24)%64` 旋转 + `0x412ab0`(MessageBoxW 钩子) 大小写互换。
  - 命令：`python ctf-kb/tools/anxun2019_crackme_sm4_exception.py` → `flag{SM4foRExcepioN?!}`。
  - 坑：① 本机没有 `MSVCR120D.dll`（Debug CRT）跑不起来，硬跑不行就上 unicorn；② unicorn 该构建忽略 FS 段前缀，把 TEB 页 map 在地址 0 放 `fs:[0]=-1` 即可；③ 别假设 AES——16 字节块+16 字节 key 也可能是 SM4，先看 S 盒；④ `0x413090` 用 `strlen(src)`，密文里一旦有 `0x00` 会被截断（本题 16 字节密文恰好无 0）；⑤ 直接拿原表算解码会得到乱码，字母表必须算上 `perm` 旋转与大小写互换两步。
  - 工具：`ctf-kb/tools/anxun2019_crackme_sm4_exception.py`（纯 Python：SM4 + 变表 base64 逆解，自带 round-trip 断言）、`ctf-kb/tools/anxun2019_pe_veh_unicorn_harness.py`（通用 PE32+unicorn 骨架：按节映射、IAT 全部换成 stub 页回调、stdcall 清参表、fs:[0] 假 TEB——用于直接调二进制内部函数当 oracle）。
  - flag 来源：`SM4_decrypt("where_are_u_now?", b64_decode_variant(pairswap("1UTAOIkpyOSWGv/mOYFY4R!!")))` = `SM4foRExcepioN?!`；并在 unicorn 里把该输入跑过真实 `0x4132e0` 校验函数打出 `right`（错输入打 `wrong`）双重验证。

### Crypto

### Forensics

### Misc

### Blockchain

### AI / ML

> 分区为空=还没积累，正常做题即可；解出的题不断往这里追加，它就是你越用越强的私人题库。
