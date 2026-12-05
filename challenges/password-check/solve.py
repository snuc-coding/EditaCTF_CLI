#!/usr/bin/env python3
"""usage: solve.py checker     (reads the XORed password out of the binary; works on any host)"""
import re, sys
data = open(sys.argv[1], "rb").read()
key = 0x21
flag_start = bytes(c ^ key for c in b"editaCTF{")
start = data.index(flag_start)
end = data.index(bytes([ord("}") ^ key]), start)
print(bytes(c ^ key for c in data[start:end + 1]).decode())
