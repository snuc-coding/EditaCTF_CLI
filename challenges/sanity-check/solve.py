#!/usr/bin/env python3
"""usage: solve.py DESCRIPTION_FILE"""
import re, sys
print(re.search(r"editaCTF\{[^}]*\}", open(sys.argv[1]).read()).group())
