---
name: ctf-pwn
label: Pwn
description: 二进制利用题（给了 ELF/PE，通常配 nc 靶机，要拿 shell / 读 flag）时加载：checksec 认防护、找漏洞（栈溢出 / 格式化 / 堆 / 整数）、按"找洞→本地 PoC→泄露→拿写或控制流原语→达成目标"分阶段推进。用 pwntools 写可复现的 exp。
---

# Pwn 方法论

## 起手
- **第 1 步直接调内置 `BinaryTriage(path=...)`**（免装 Linux `checksec` / `readelf`，毫秒级精准解析 ELF64/32 的 Full/Partial RELRO、Canary、NX、PIE、FORTIFY、GNU Build-ID、**`.symtab`/`.dynsym` 用户函数与后门虚拟地址、GOT 重定位槽位地址（`puts@got`）及 `"/bin/sh"` 虚拟地址**；给了 `libc.so.6` 也喂给 `BinaryTriage` 直接拿 Build-ID 与导出地址！）+ `strings -n 6` 看后门字符串。
- 反汇编与静态审计：本机 `PATH` 已预装 `rizin`（如 `rizin -qc "aaa; afl; pdf @ main" ./pwn`）、`diec`、`hexyl`，或用 Ghidra/IDA 读主逻辑，定位危险点：`gets`/`read` 越界、`printf(user)` 格式化、`malloc/free` 用法、数组下标、整数运算；持续连接远程 `nc` 靶机或 `gdb` 调试用内置 **`Interactive`** 工具。
- 本地复现：同版本 libc（给了就用给的，`patchelf --set-interpreter`/`LD_PRELOAD`）；没给用 `pwninit`/`ldd`，libc 版本从泄露地址在 libc-database 查。

## 分阶段（每步先用证据确认上一步成立再往下，"泄露"阶段最常卡）
1. **找洞**：栈溢出 / 格式化字符串 / 堆（UAF、double free、tcache、off-by-one/null）/ 整数溢出。
2. **本地 PoC 触发**：确认能控制什么（返回地址？某指针？写哪？）。
3. **泄露**：绕 ASLR/PIE——格式化字符串漏栈、puts/write 泄 GOT、堆题漏 heap/libc 地址。用持续的 gdb/pwndbg 会话 dump 栈/堆/free list 确认每步。
4. **拿原语**：写（任意地址写）或控制流（劫持返回 / GOT / __free_hook / IO vtable / FSOP）。
5. **达成**：ret2libc / ROP（`ROPgadget`/`ropper`，`one_gadget`）/ ret2shellcode（NX 关时）/ ret2csu / orw（有 seccomp 时读 flag）。

## 堆题要点
tcache/fastbin 投毒、unlink、house of (spirit/einherjar/force/orange…)、tcache stashing；高版本 libc 关注 `__malloc_hook`/`__free_hook` 被移除后的 FSOP / `_IO_2_1_stdout_`。先 `vmmap`/`heap`/`bins` 看清布局再下手。

## 其它
- seccomp 用 `seccomp-tools dump` 看规则，被禁 execve 就 orw 读 flag。
- 内核 pwn（给 bzImage+rootfs）：看 `init`、模块漏洞、提权原语（modprobe_path、cred、ret2usr/KROP）。
- Windows pwn 另说。

## 模板
pwntools：`io = process('./p')` 本地调通再 `remote(host,port)`；`context.binary`、`gdb.attach`、`cyclic` 找偏移。exp 存成文件可复现、本地远程切换只改一行。

## 远端断了怎么办（exp 已本地验证通过时别放弃）
remote connection refused / 中途断：靶机实例掉了，不是 exp 错。**平台容器**就重新起实例（见 ctf-platform，可能换新地址）、**用户手给的 nc 地址**就让用户重启，然后把已验证的 exp 直接重跑（服务端的密钥 / 偏移 / libc 通常不变，exp 不用改）。别只守着端口干等或直接报 Blocked——先尝试恢复远端再说。

卡在泄露 / 利用某步就把当时的堆/栈 dump 和假设记进 Notes；拿到 flag 按 `ctf-platform` 纪律提交。
