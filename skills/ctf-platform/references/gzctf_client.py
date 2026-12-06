#!/usr/bin/env python3
"""GZCTF 平台 API 客户端模板（含 ctfplus / 0xGame 等自托管）。改 BASE / GAME / 账号后用。
用法: list | detail <cid> | start <cid> | stop <cid> | submit <cid> <flag>
GZCTF：登录 /api/account/login；题目 /api/game/{gid}/challenges；容器起/关 .../{cid}/container；
交 flag POST .../{cid} 返回提交 id，再轮询 .../{cid}/status/{sid} 看判题结果。"""
import sys, time, requests

BASE = "https://ctf.example.com"           # TODO
GAME = 1                                     # TODO 比赛 id
USER, PASS = "your_user", "your_pass"        # TODO
s = requests.Session()
s.headers["User-Agent"] = "Mozilla/5.0"


def login():
    r = s.post(f"{BASE}/api/account/login", json={"userName": USER, "password": PASS})
    r.raise_for_status()


def challenges(gid=GAME):
    return s.get(f"{BASE}/api/game/{gid}/challenges").json()   # {category: [{id,title,score,solved}]}


def detail(cid, gid=GAME):
    return s.get(f"{BASE}/api/game/{gid}/challenges/{cid}").json()   # 含 content / hints


def start(cid, gid=GAME):
    r = s.post(f"{BASE}/api/game/{gid}/challenges/{cid}/container").json()
    print(r.get("entry") or r)   # "nc host port" 或 "http://host:port"
    return r


def stop(cid, gid=GAME):
    s.delete(f"{BASE}/api/game/{gid}/challenges/{cid}/container")


import os
_TRIED = "tried_flags.txt"   # 提交查重：错的 flag 不重复交（焊死的反爆破纪律）


def _tried(cid, flag):
    if os.path.exists(_TRIED):
        for ln in open(_TRIED, encoding="utf-8"):
            p = ln.rstrip("\n").split("\t")
            if len(p) == 3 and p[0] == str(cid) and p[1] == flag:
                return p[2]
    return None


def submit(cid, flag, gid=GAME):
    prev = _tried(cid, flag)
    if prev == "wrong":
        print("跳过：这个 flag 之前交过且错了，别重复交（反爆破纪律）"); return False
    if prev == "correct":
        print("这个 flag 之前就交对了"); return True
    sid = s.post(f"{BASE}/api/game/{gid}/challenges/{cid}", json={"flag": flag}).json()
    for _ in range(30):
        st = s.get(f"{BASE}/api/game/{gid}/challenges/{cid}/status/{sid}").text.strip('"')
        if st and st != "Submitted":
            ok = st == "Accepted"
            open(_TRIED, "a", encoding="utf-8").write(f"{cid}\t{flag}\t{'correct' if ok else 'wrong'}\n")
            print(st)            # Accepted / WrongAnswer / Cheat
            return ok            # 纪律：WrongAnswer 就停，别刷
        time.sleep(1)
    print("timeout")


if __name__ == "__main__":
    login()
    cmd = sys.argv[1] if len(sys.argv) > 1 else "list"
    if cmd == "list":
        for cat, arr in challenges().items():
            for c in arr:
                print(f'[{c["id"]:>3}] {cat:10} {c.get("score", "?"):>4}  {c["title"]}  {"✓" if c.get("solved") else ""}')
    elif cmd == "detail": print(detail(sys.argv[2]))
    elif cmd == "start": start(sys.argv[2])
    elif cmd == "stop": stop(sys.argv[2])
    elif cmd == "submit": submit(sys.argv[2], sys.argv[3])
