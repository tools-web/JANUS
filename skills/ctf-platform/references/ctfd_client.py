#!/usr/bin/env python3
"""CTFd 平台 API 客户端模板。改 BASE / 账号（或直接粘 cookie）后即可用。
用法: python3 ctfd_client.py list | submit <cid> <flag>
CTFd 用 session cookie + CSRF nonce（页面里 window.init.csrfNonce），/api/v1/* 的写接口要带 Csrf-Token 头。"""
import sys, re, requests

BASE = "https://ctf.example.com"          # TODO 改成目标平台
USER, PASS = "your_user", "your_pass"      # TODO 或在 login() 里直接 s.cookies 粘 cookie
s = requests.Session()
s.headers["User-Agent"] = "Mozilla/5.0"


def _nonce(html):
    m = re.search(r"['\"]csrfNonce['\"]\s*:\s*[\"']([0-9a-f]+)", html)
    return m.group(1) if m else ""


def login():
    html = s.get(f"{BASE}/login").text
    s.post(f"{BASE}/login", data={"name": USER, "password": PASS, "nonce": _nonce(html)})
    s.headers["Csrf-Token"] = _nonce(s.get(f"{BASE}/challenges").text)   # 写接口需要


def challenges():
    return s.get(f"{BASE}/api/v1/challenges").json()["data"]


def detail(cid):
    return s.get(f"{BASE}/api/v1/challenges/{cid}").json()["data"]      # 含 description / connection_info / files


import os
_TRIED = "tried_flags.txt"   # 提交查重：记录每道题交过的 flag，错的不重复交（焊死的反爆破纪律）


def _tried(cid, flag):
    if os.path.exists(_TRIED):
        for ln in open(_TRIED, encoding="utf-8"):
            p = ln.rstrip("\n").split("\t")
            if len(p) == 3 and p[0] == str(cid) and p[1] == flag:
                return p[2]
    return None


def _log_try(cid, flag, ok):
    open(_TRIED, "a", encoding="utf-8").write(f"{cid}\t{flag}\t{'correct' if ok else 'wrong'}\n")


def submit(cid, flag):
    prev = _tried(cid, flag)
    if prev == "wrong":
        print("跳过：这个 flag 之前交过且是错的，别重复交（反爆破纪律）"); return False
    if prev == "correct":
        print("这个 flag 之前就交对了"); return True
    d = s.post(f"{BASE}/api/v1/challenges/attempt",
               json={"challenge_id": int(cid), "submission": flag}).json()["data"]
    ok = d["status"] == "correct"
    _log_try(cid, flag, ok)
    print(d["status"], d.get("message", ""))   # correct / incorrect / already_solved / ratelimited
    return ok                                   # 纪律：incorrect 就停，别刷；ratelimited 要等


if __name__ == "__main__":
    login()
    cmd = sys.argv[1] if len(sys.argv) > 1 else "list"
    if cmd == "list":
        for c in sorted(challenges(), key=lambda c: (c["category"], c["value"])):
            print(f'[{c["id"]:>3}] {c["category"]:12} {c["value"]:>4}  {c["name"]}  {"✓" if c.get("solved_by_me") else ""}')
    elif cmd == "submit":
        submit(sys.argv[2], sys.argv[3])
