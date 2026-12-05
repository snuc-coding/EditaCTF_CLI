#!/usr/bin/env python3
"""usage: solve.py cipher.txt"""
import sys
data = bytes.fromhex(open(sys.argv[1]).read().strip())
key = data[0] ^ ord("e")
print(bytes(b ^ key for b in data).decode())
