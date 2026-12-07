#!/usr/bin/env bash
# Routing and per-IP limit checks against a running compose stack whose SITE_HOST is
# 127.0.0.1 and which trusts the test peer (see e2e.sh). Run from repo root.
BIN=${CHALL:-challenges/ret2win/dist/chall}
websocat -E --binary -H='CF-Connecting-IP: 203.0.113.1' tcp-l:127.0.0.1:18337 ws://127.0.0.1:${PORT:-18081}/pwn/ret2win > /dev/null 2>&1 & b=$!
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
print("same IP, 8 connections, got prompt:", sum(ok for _, ok in c))
P
kill $b
url=http://127.0.0.1:${PORT:-18081}/pwn
code() { curl -s -m 5 -o /dev/null -w '%{http_code}' "$@"; }
echo "plain GET -> $(code $url/ret2win)"
for p in nosuchchal a/b; do
  echo "$p -> $(code -H 'Upgrade: websocket' -H 'Connection: Upgrade' $url/$p)"
done
