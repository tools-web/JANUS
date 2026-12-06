---
name: ctf-platform
label: 比赛平台
description: 对接 CTF 比赛平台（GZCTF / CTFd / i春秋 match.ichunqiu / 0xGame 等）时加载：登录拿 token、拉题目列表、起 / 关动态容器实例、按接口提交 flag、看记分板。重点是把这些写成可复用脚本，并遵守提交纪律（错 flag 不刷、动态 flag 绑账号、flag 格式因赛而异）。
---

# 对接比赛平台

比赛平台几乎都是 SPA + JSON API：页面只是壳，起实例、拿靶机地址、交 flag 全走 API。**把流程写成一个可复用的 helper 脚本**（放工作目录，如 `ctf.py` / `client.py`），之后每题直接调，别每次手点网页。

## 起手：摸清这个平台
1. 开 DevTools / 抓包看前端调了哪些接口（基址、路径、参数、鉴权头）；SPA 的 JS chunk 里常能挖到完整接口表和签名算法。
2. 认鉴权方式：Cookie、Bearer token、还是自定义签名（HMAC/MD5/SHA1 over 排序参数 + 密钥）。
3. 确认 **flag 格式**（`flag{}` / `0xGame{uuid}` / 自定义）和**提交接口 + 返回码语义**。
4. 把这些写进项目 Notes / SOLO.md，下次直接用。

## 常见平台
- **CTFd**：`POST /api/v1/challenges/attempt` {challenge_id, submission}；session cookie + CSRF token（`/api/v1/...` 需要 `Csrf-Token` 头，值在页面 `init.csrfNonce`）。题目列表 `GET /api/v1/challenges`。动态容器插件接口各不相同。
- **GZCTF**（含 ctfplus 自托管）：登录 `POST /api/account/login`；题目 `GET /api/game/{id}/challenges`；起实例 `POST /api/game/{id}/challenges/{cid}/container`；交 flag `POST /api/game/{id}/challenges/{cid}` {flag}。有的部署再包一层 helper（如 `ctf.py start/submit/stop <cid>`）。
- **i春秋 match.ichunqiu**：所有请求带 `k, stamp(ms), token, rs` 且 header 带签名 `SIGN = SHA1(排序后的 "k=v" 用 & 连 + "&<密钥>")`；token 真正登录态在前端 localStorage（匿名 token 前缀 `not_login`，所有用户态接口返回"暂无用户信息"）。题目列表 `/match/question/class`，提交 `/match/flag/submit` {question_id, answer_str}，容器 `/match/docker/apply|close`。**签名坑**：JS `${false}`→"false" 而 Python `str(False)`→"False"，签名前要把布尔归一化成小写。
- **DASCTF / ctf2.dasctf.com**：常通过 MCP 或 `ctf2.py` 调接口。flag 格式——容器题 `CTF2{uuid}`（动态、每环境独立）、附件题 `flag{...}`，grep/校验兼容 `(CTF2|flag|FLAG|KEY)\{[^}]*\}`。容器标准循环：`ctf2_start_challenge_environment` → 轮询 `ctf2_get_environment` 到 `access_ready`（约 30s）→ 打靶机 → `ctf2_submit_flag`（要 `confirmation:true`，只交验证过的）→ **`ctf2_delete_environment`（必做，别漏）** → 下一题。限每人 1 个容器、读 120/分、写 30/分。
- 通用：拿不到现成接口就抓前端 JS 找；需要图形/短信验证码的登录，让用户在浏览器里登录后把真实 token / cookie 给你，别去绕验证码。

## 动态容器题
- **容器生命周期是一个整体：起 → 用 → 关。这题做完（或放弃）就立刻 close / delete 掉那个容器，再起下一个。** 平台限并发容器数（如每人 1 个、每队 2 个），**用完不关就撞配额、下一个根本起不来**（真实教训：一场里 `start` 了 45 次、`delete` 0 次，后面全在撞上限白耗回合）。把当前活着的容器 id / 地址记进 Notes，一眼看出还占着几个、够不够起新的。
- 起实例拿到的是 `nc host port` 或一个 URL；本人申请的用完就 close / delete（非本人申请的关不掉，等自动回收即可）。
- 并发做容器题：开到配额上限那么多、各占一个并行打，做完一个**先关再补**下一个（见 ctf 技能的排程与止损）。
- **容器中途挂了 / nc 连不上**：别干等或放弃，重新起实例（可能换新地址），已写好的 exp / 脚本直接重跑（服务端密钥通常不变）；是用户手给的靶机就让用户重启。
- 有的平台 **flag 与申请容器的账号绑定**：谁申请的实例就用谁的账号交 flag，换账号交会判错。

## 提交纪律（务必）
- **只交核验过的 flag，一次成功即止**。错 flag 常见返回是某个"请求错误/失败"码（不是接口坏）——先怀疑 flag 本身错，别反复刷（有频率限制 / 风控）。
- **把试过的失败 flag 记进 Notes**，不重复提交。
- flag 正则兼容多格式：`(?:flag|0xGame|[A-Za-z0-9_]+)\{[^}]*\}`，按本赛实际格式收紧。
- 动态积分赛：已解题分值会随解题队伍增多实时下调，这是机制不是扣分。

## 可复用脚本模板（references/，复制改一下就能用，别每次从头写）
- `references/ctfd_client.py` — CTFd（登录 + CSRF、拉题、交 flag）
- `references/gzctf_client.py` — GZCTF / ctfplus / 0xGame（登录、题目、起 / 关容器、交 flag 轮询判题）
- `references/signed_client.py` — 签名式平台骨架（如 i春秋：SHA1 SIGN + token + 端点与返回码语义，含布尔归一化坑）
用 Read 读对应模板 → 按本场平台改 BASE / 账号 / 密钥 / 端点 → 当本场的 helper（ctf.py）用，起实例和交 flag 都走它。

## Why / How
每题都要起实例 + 交 flag，接口和格式不显然、容易踩坑。起手就把平台 helper 脚本写好、接口和 flag 格式记进 Notes，后面每题几行代码搞定；提交严守纪律，别因刷接口被风控或误判。
