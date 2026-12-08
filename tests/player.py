#!/usr/bin/env python3
"""Plays every seeded challenge as a new user, using only what players get: the
description, the downloads and the websocket address. Needs websocat.

usage: player.py --url URL [--insecure-host]     (registers a throwaway user and team)
"""
import argparse, http.cookiejar, json, pathlib, re, secrets, socket, subprocess, sys, tempfile, time
import urllib.error, urllib.parse, urllib.request

ap = argparse.ArgumentParser()
ap.add_argument("--url", required=True)
base = ap.parse_args().url.rstrip("/")
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def raw(path, data=None, headers=None):
    req = urllib.request.Request(base + path, data=data, headers={"User-Agent": "ctf-player/1.0", **(headers or {})})
    try:
        with opener.open(req, timeout=60) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()

def nonce():
    return re.search(rb"""csrfNonce['"]:\s*['"]([0-9a-f]+)""", raw("/login")[1]).group(1).decode()

def form(path, **fields):
    fields["nonce"] = nonce()
    return raw(path, urllib.parse.urlencode(fields).encode(), {"Content-Type": "application/x-www-form-urlencoded"})

def api(path, body=None):
    headers = {"Content-Type": "application/json"}
    if body is not None:
        headers["CSRF-Token"] = nonce()
    return json.loads(raw("/api/v1" + path, json.dumps(body).encode() if body is not None else None, headers)[1])

name = "player-" + secrets.token_hex(3)
password = secrets.token_urlsafe(12)
form("/register", name=name, email=f"{name}@example.com", password=password)
form("/teams/new", name=name + "-team", password=password)

token = api("/tokens", {"description": "player"})["data"]["value"]

def bridge(url):
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    p = subprocess.Popen(["websocat", "-E", "--binary", f"-H=Authorization: Token {token}", f"tcp-l:127.0.0.1:{port}", url],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    return p, port

failed, total = 0, 0
listing = {c["name"]: c for c in api("/challenges")["data"]}
for meta_path in sorted(pathlib.Path("challenges").glob("*/challenge.json")):
    d, m = meta_path.parent, json.loads(meta_path.read_text())
    try:
        c = api(f"/challenges/{listing[m['name']]['id']}")["data"]
        with tempfile.TemporaryDirectory() as tmp:
            files = []
            for url in c["files"]:
                path = pathlib.Path(tmp) / urllib.parse.urlsplit(url).path.rsplit("/", 1)[1]
                status, body = raw(url)
                assert status == 200, f"download {status}"
                path.write_bytes(body)
                files.append(str(path))
            description = pathlib.Path(tmp) / "description.txt"
            description.write_text(c["description"])
            script = [sys.executable, str(d / "solve.py")]
            if c["connection_info"]:
                p, port = bridge(c["connection_info"].split()[-1])
                try:
                    out = subprocess.run(script + ["127.0.0.1", str(port)] + files, capture_output=True, text=True, timeout=60)
                finally:
                    p.kill()
            else:
                out = subprocess.run(script + (files or [str(description)]), capture_output=True, text=True, timeout=60)
            assert out.returncode == 0, out.stderr[-300:]
            result = api("/challenges/attempt", {"challenge_id": c["id"], "submission": out.stdout.strip()})["data"]
            assert result["status"] == "correct", result
            total += m["value"]
            print("PASS player:", d.name)
    except Exception as e:
        failed += 1
        print("FAIL player:", d.name, repr(e)[:400])

me = api("/teams/me")["data"]
ok = me.get("score") == total
print("PASS" if ok else "FAIL", f"player: team score {me.get('score')} equals {total}")
sys.exit(bool(failed) or not ok)
