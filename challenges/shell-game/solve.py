#!/usr/bin/env python3
"""usage: solve.py HOST PORT"""
import socket, sys

with socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=15) as s:
    s.sendall(b"./chall open-sesame\n")
    data = b""
    while b"editaCTF{" not in data or b"}" not in data[data.index(b"editaCTF{"):]:
        data += s.recv(4096) or sys.exit(f"closed early: {data!r}")
    flag = data[data.index(b"editaCTF{"):]
    print(flag[:flag.index(b"}") + 1].decode())
