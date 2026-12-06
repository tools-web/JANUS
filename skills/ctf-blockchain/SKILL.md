---
name: ctf-blockchain
label: Blockchain
description: 区块链 / 智能合约题（给了 Solidity 合约、RPC、水龙头，或 nc 判题服务要你部署 / 交互合约）时加载：走"创建账户→领币→部署 / 交互→达成 isSolved→拿 flag"全流程，并审常见 Solidity 漏洞（重入、权限、delegatecall、随机数、整数、未初始化存储）。
---

# Blockchain 方法论

环境一般有 `web3.py`（或 foundry/cast）+ `eth_account`。先看题目给的：RPC URL、chainId、水龙头、判题方式（nc 服务还是直接给合约地址 + `isSolved()`）。

## nc 判题服务的固定套路（很常见，交互模式和普通题不同）
- 判题 nc 服务**每个 TCP 连接只处理一个菜单选项，答完即 EOF**。选项需要追加输入（如 token）时，把 `选项\n输入` 一次 `sendall`，别等提示。
- 典型菜单：1=创建账户（返回你的私链地址 + 一个 token，常是 PASETO `v4.local.*`），2=用 token 部署题目合约（返回合约地址 + txhash），3=满足条件后提交 token 换 flag，4=看源码。
- 选 2 后服务失联 = 容器崩了，重新起实例换端口即可，旧 token 通常仍有效（服务端密钥不变）。

## 领币 + 交互全流程
1. `Account.create()` 生成自己的账户（nc 给的 token 对应的账户也要单独领币）。
2. 水龙头领 ETH：常是 `POST <faucet>/api/claim`，字段 `address=0x...`；限频（429 等 60s 重试）。
3. nc 选 1/2 拿 token、部署合约。
4. 用 web3 从自己账户发交易达成条件（调某函数 / 转账 / 触发漏洞）。
5. `eth_call isSolved()` 确认为 true，再 nc 选 3 拿 flag。

## 常见合约漏洞
- **重入**（reentrancy）：外部调用在状态更新前 → 回调里反复提现。
- **访问控制**：缺 `onlyOwner`、`tx.origin` 鉴权、未初始化 owner、公开的敏感函数。
- **delegatecall / 代理**：storage 槽错位、通过 delegatecall 改 owner / selfdestruct。
- **随机数**：用 `block.timestamp`/`blockhash`/`block.prevrandao` 可预测 → 同块算出。
- **整数**：旧版 `<0.8` 溢出；`unchecked` 块。
- **未初始化存储指针**、`abi.encodePacked` 哈希碰撞、签名重放 / 缺 nonce、价格操纵 / 闪电贷（DeFi 题）。
- **ABI 坑**：手拼动态类型（string/bytes/数组）的 calldata 别把偏移 / 长度写错；先 `eth_call` dry-run 校验 calldata 再发真交易。

## 工具
`web3.py`、foundry（`forge`/`cast`：`cast call/send/sig`、`cast storage` 读槽）、slither（静态审计）、`eth_account`。读私链状态用 `eth_getStorageAt` 挖隐藏变量。把部署 / 利用脚本和每步 txhash 记进 Notes；拿到 flag 按 `ctf-platform` 纪律提交。
