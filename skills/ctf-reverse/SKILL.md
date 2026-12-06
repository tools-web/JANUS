---
name: ctf-reverse
label: Reverse
description: 逆向题（要读懂一个编译 / 混淆 / 虚拟化的程序才能解）时加载：静态（Ghidra/IDA/radare2）+ 动态（gdb/调试器）结合，找到"校验逻辑"→看懂它做的变换→把变换逆回去。覆盖壳 / 反调试、自定义 VM / 字节码、Android/WASM/.NET、以及用 angr 约束求解。
---

# Reverse 方法论

## 起手（先跑内置原生分诊 + PATH 预装工具）
- **第 1 步并发跑**：`BinaryTriage(path=..., extract_dir="./pck_out")`（毫秒级输出 ELF/PE/Mach-O/APK 架构、PIE/NX/Canary/RELRO、UPX/PyInstaller/Unity 特征；**原生识别并解包 Godot `GDPC` `.pck` 及 >32MB ELF/PE 内嵌游戏资源包，提取 `.gd`/`.gdc` 明文常量并自动反查小整数 SHA256/MD5 校验表**；**提取 Go 二进制 `main.*` 用户函数与原始 `.go` 源码路径**；自动扫描 `.rodata`/`.data` 中的 AES/SM4/DES/RC4 S-Box、TEA/XTEA/XXTEA `0x9e3779b9` 魔数与自定义 64 字符 Base64 换表；对 **Python `.pyc`（2.7~3.14）** 免 `uncompyle6` 提取常量池与异或数组；对 **`.NET` / Unity `Assembly-CSharp.dll`** 原生解析 `BSJB` `#US` 字符串！）+ `FastScan(action="xor", path=...)`！
- **提取出密文与密钥/码表后一步秒解**：逆向里最常见的 **SM4、XXTEA、XTEA、TEA（支持自定义 `delta`/`rounds`/大小端）、RC4（支持 `drop`）、AES、DES（支持 `utf16le:` 密钥）** 直接调 `CryptoSolve(action="symmetric", cipher="...", key="...", ciphertext_hex="...")`；**自定义换表 Base64/32/58/Hex** 直接调 `CyberDecode(alphabet="...", input="...")`，免装 `pycryptodome`/`gmssl`/`xxtea`！
- **Java / JAR / WAR / CLASS 逆向与代码审计**：直接调用内置 **`java-decompiler` MCP**（`jar_inspect` → `jar_audit_sinks` / `jar_search` → `jar_decompile` & `jar_read_resource`）零 GUI 直读反编译代码与配置（支持 Spring Boot `BOOT-INF/classes`、自动对接 CFR/Vineflower/javap 并自带纯 JS JVM 字节码兜底）；**严禁启动 `jadx-gui`**，不要浪费轮次瞎试 `jadx` 参数！
- **本机 `PATH` 已直通的逆向 CLI**：`upx -d`（脱 UPX 壳）、`diec`（查壳/编译器）、`floss`（自动还原栈字符串与混淆串）、`capa`（识别加密/反调试能力特征）、`rizin -qc "aaa; afl; pdf @ main" <bin>`（免 GUI 反汇编/控制流）、`strings -n 6`、`hexyl`、`fq`、`apktool`。
- 先找 **校验点**：哪里对比输入和"正确答案"（`strcmp`/`memcmp`/自写循环对比），从这里倒推。常见结构：读输入 → 查表/异或/TEA/RC4/自定义 VM 变换 → 和常量数组比。把常量数组抠出来，写 Python 逆变换或用 `z3` 约束求解。

## 静态 + 动态结合
- 静态：Ghidra（免费好用）/ IDA / radare2(r2)/ Binary Ninja 反编译读逻辑；反编译器在栈式机、乱序操作码、SIMD 上会误导，拿不准对照原始反汇编核对。
- 动态：gdb/pwndbg 下断点看实际数据流（输入怎么被处理、关键变量的值）；比纯静态快很多，尤其加密 / 哈希 / 大循环。先 patch 掉反调试再调。

## 常见类型
- **自定义 VM / 字节码**：识别 dispatch 循环和 opcode 表 → 自己写反汇编器 / 模拟器，比硬读机器码快。
- **约束求解**：输入经一串可逆/位运算后比常量 → 用 **angr** 或 **z3** 求解输入，别手推。
- **壳 / 反调试**：UPX/自定义壳先脱（动态 dump + 修 IAT）；反调试（ptrace、时间差、`IsDebuggerPresent`、int3 扫描）先 patch/绕。
- **Android**：先用 `BinaryTriage` 免 JVM 提取 DEX 类/Manifest/字符串，资源解包用 `apktool`、Java/JAR 逻辑优先用内置 `java-decompiler` MCP（禁止开 `jadx-gui`），关键逻辑在 so 用 IDA，动态用 `frida` hook；注意加固（脱壳）。
- **WASM**：`wasm2wat`/`wabt`、wasm-decompile；逻辑在浏览器就动态断点。
- **.NET**：`dnSpy`/`ILSpy` 直接看近源码，可动态改。
- **混淆**（控制流平坦化、字符串加密、OLLVM）：动态拿运行时真值、或写 deobf 脚本 / 符号执行化简。

## 工具
Ghidra / IDA / radare2 / Binary Ninja、gdb+pwndbg、angr、z3、frida、dnSpy、jadx、unicorn（局部仿真）。把看懂的算法和逆解脚本记进 Notes，解出 flag 按 `ctf-platform` 纪律提交。
