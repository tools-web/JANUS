#!/usr/bin/env python3
"""签名式平台 API 客户端骨架（如 i春秋 match.ichunqiu）。很多平台每个请求要带一个签名 header，
密钥和字段名得从前端 JS chunk 里挖出来。套路：body 带固定字段，SIGN = HASH(排序后的 "k=v" 用 & 连 + "&<密钥>")。
下面以 i春秋 的 SHA1 为例，按实际平台改 ALGO / 字段 / 密钥 / 端点。"""
import hashlib, json, time, random, requests

BASE = "https://apiterminator.ichunqiu.com"   # TODO API 基址（从前端抓）
SECRET = "<从前端 JS chunk 挖出来的签名密钥>"     # TODO
K = "<比赛 url_key>"                             # TODO
TOKEN = "<登录后 localStorage 里的 token>"        # TODO 匿名 token 常以 not_login 开头→说明没登录，要真实登录态


def _norm(v):
    # 坑：JS 的 true/false 是小写字符串，Python str(True)='True'，签名前要归一化，否则 SIGN 对不上
    if isinstance(v, bool):
        return "true" if v else "false"
    return str(v)


def _sign(body):
    base = "&".join(f"{k}={_norm(body[k])}" for k in sorted(body))
    return hashlib.sha1((base + "&" + SECRET).encode()).hexdigest().upper()


def call(path, extra=None):
    ms = int(time.time() * 1000)
    body = {"k": K, "stamp": ms, "token": TOKEN,
            "rs": hashlib.md5((str(ms + random.random()) + "icq").encode()).hexdigest(),
            **(extra or {})}
    headers = {"SIGN": _sign(body), "X-Lang": "zh-cn", "Content-Type": "application/json",
               "Origin": "https://match.ichunqiu.com", "Referer": "https://match.ichunqiu.com"}
    return requests.post(f"{BASE}{path}", data=json.dumps(body), headers=headers).json()


# ── 示例端点（按实际平台改；i春秋实测）──
# call("/match/detail", {"url_key": K, "is_encrypt": 1})          # 比赛详情，必须 is_encrypt=1
# call("/match/question/class", {"is_hidden": 0, "show_num": 100}) # 题目列表（分类内联全部题）
# call("/match/docker/apply", {"question_id": 1})                  # 起容器
# call("/match/flag/submit", {"question_id": 1, "answer_str": "flag{...}"})  # 交 flag
# 返回 code：0=成功 / 101=请求错误（动态题常=flag 错，不是接口坏，别反复刷）/ 100=请登录 / 112=暂无用户信息

import os
_TRIED = "tried_flags.txt"   # 提交查重：错的 flag 不重复交（i春秋错 flag 有频率限制风险，焊死纪律）


def _tried(qid, flag):
    if os.path.exists(_TRIED):
        for ln in open(_TRIED, encoding="utf-8"):
            p = ln.rstrip("\n").split("\t")
            if len(p) == 3 and p[0] == str(qid) and p[1] == flag:
                return p[2]
    return None


def submit(qid, flag):
    prev = _tried(qid, flag)
    if prev == "wrong":
        print("跳过：这个 flag 之前交过且错了，别重复交（反爆破纪律）"); return False
    if prev == "correct":
        print("这个 flag 之前就交对了"); return True
    r = call("/match/flag/submit", {"question_id": int(qid), "answer_str": flag})
    ok = r.get("code") == 0
    open(_TRIED, "a", encoding="utf-8").write(f"{qid}\t{flag}\t{'correct' if ok else 'wrong'}\n")
    print(r.get("code"), r.get("message", ""))   # 0=对；101 常=flag 错
    return ok


if __name__ == "__main__":
    print(call("/match/surplus_time", {"url_key": K}))   # 先探一个无用户态的接口验证签名对不对
