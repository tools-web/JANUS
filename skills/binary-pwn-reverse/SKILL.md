---
name: binary-pwn-reverse
label: 二进制逆向 · 脱壳与 Pwn 分析
description: Work 攻防模块：分析 CTF Reverse / Pwn 二进制、Linux ELF、Windows PE 或加壳程序时使用，按查壳脱壳（DIE / UPX）→ 能力与混淆字符串（CAPA / FLOSS）→ 定向反编译（Ghidra / IDA）→ Python 求解/验证脚本闭环执行，严禁直接运行未知恶意样本。
---

# 二进制逆向 · 脱壳与 Pwn 分析（Work · 攻防模块）

> 原则：**先静态画像与脱壳，再锁核心函数反编译，最后写脚本复现验证。**
> 工具链已自动注入：`$SOLO_TOOL_DIEC`、`$SOLO_TOOL_UPX`、`$SOLO_TOOL_CAPA`、`$SOLO_TOOL_FLOSS`、`$SOLO_TOOL_GHIDRA`、`$SOLO_TOOL_IDA`、`$SOLO_TOOL_YARAX`、`$SOLO_TOOL_PYTHON`。

## 快速解题流水线

1. **格式 · 保护 · 查壳与脱壳（30 秒搞定）**：
   ```powershell
   & $env:SOLO_TOOL_DIEC -d "<样本>"                      # 架构、编译器、是否 UPX/魔改壳、区段熵值
   Copy-Item "<样本>" "<工作目录>\unpacked.bin"           # 始终在副本操作！
   & $env:SOLO_TOOL_UPX -d "<工作目录>\unpacked.bin"      # 若为 UPX 壳直接无损脱壳
   ```
   - Linux ELF Pwn 题顺手在 WSL/本机查保护机制（NX / Canary / PIE / RELRO）与 libc 版本。
2. **能力与隐藏字符串初筛**：
   ```powershell
   & $env:SOLO_TOOL_CAPA "<副本>"                         # 识别 AES/RC4/TEA/Base64/反调试/校验逻辑
   & $env:SOLO_TOOL_FLOSS --only static stack tight decoded "<副本>"
   ```
3. **定向反编译与求解**：
   - 从字符串/交叉引用直奔 `main` / `check` / `encrypt` / 漏洞函数（栈溢出/格式化字符串/堆 UAF），调用 `$SOLO_TOOL_GHIDRA`（`analyzeHeadless`）或 `$SOLO_TOOL_IDA`（`idat64`）导出伪代码或反汇编，不做整文件盲读。
   - 用 `$SOLO_TOOL_PYTHON`（标准库 / `z3` / `pwntools`）编写逆向求解或 PoC 验证脚本并运行确认输出真实 Flag / 预期行为。
4. **独立核验**：将求出的输入/Flag 带回原校验逻辑或安全环境二次校验，保留完整脚本与关键函数偏移作为 Writeup 依据。
