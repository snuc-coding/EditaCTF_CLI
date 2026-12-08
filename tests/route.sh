#!/usr/bin/env bash
# Routing, login and per-user limit checks against a running compose stack whose SITE_HOST is
# 127.0.0.1 and which trusts the test peer (see e2e.sh). Run from repo root.
BIN=${CHALL:-challenges/ret2win/dist/chall}
# a throwaway user's access token
token=$(python3 - "http://127.0.0.1:${PORT:-18081}" <<'P'
import http.cookiejar, json, re, secrets, sys, urllib.parse, urllib.request
base = sys.argv[1]
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
nonce = lambda: re.search(rb"""csrfNonce['"]:\s*['"]([0-9a-f]+)""", op.open(base + "/login").read()).group(1).decode()
name = "route-" + secrets.token_hex(3)
form = {"name": name, "email": name + "@example.com", "password": secrets.token_urlsafe(12), "nonce": nonce()}
op.open(base + "/register", urllib.parse.urlencode(form).encode())
req = urllib.request.Request(base + "/api/v1/tokens", b"{}", {"Content-Type": "application/json", "CSRF-Token": nonce()})
print(json.load(op.open(req))["data"]["value"])
P
)
auth="Authorization: Token $token"
websocat -E --binary -H="$auth" tcp-l:127.0.0.1:18337 ws://127.0.0.1:${PORT:-18081}/pwn/ret2win > /dev/null 2>&1 & b=$!
sleep 1
timeout 30 python3 challenges/ret2win/solve.py 127.0.0.1 18337 "$BIN"; echo "solve via nginx: exit $?"
python3 - <<'P'
import socket, time
def open_one():
    s = socket.create_connection(("127.0.0.1", 18337), timeout=5)
    try:
        return s, b"name?" in s.recv(100)
    except OSError:
        return s, False
c = [open_one() for _ in range(8)]
print("same user, 8 connections, got prompt:", sum(ok for _, ok in c))
P
kill $b
url=http://127.0.0.1:${PORT:-18081}/pwn
code() { curl -s -m 5 -o /dev/null -w '%{http_code}' "$@"; }
ws=(-H 'Upgrade: websocket' -H 'Connection: Upgrade')
echo "anonymous -> $(code "${ws[@]}" $url/ret2win)"
echo "bad token -> $(code "${ws[@]}" -H 'Authorization: Token ctfd_nope' $url/ret2win)"
echo "forged user -> $(code "${ws[@]}" -H 'X-Ctf-User: 1' $url/ret2win)"
echo "plain GET -> $(code -H "$auth" $url/ret2win)"
for p in nosuchchal a/b; do
  echo "$p -> $(code "${ws[@]}" -H "$auth" $url/$p)"
done
