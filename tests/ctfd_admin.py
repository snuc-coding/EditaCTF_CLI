#!/usr/bin/env python3
"""Completes setup on a throwaway CTFd and writes an admin access token.
usage: ctfd_admin.py URL TOKEN_FILE"""
import http.cookiejar, json, os, re, secrets, sys, urllib.parse, urllib.request

base, out = sys.argv[1].rstrip("/"), sys.argv[2]
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
get = lambda p: op.open(base + p, timeout=60).read()
nonce = lambda p: re.search(rb"""csrfNonce['"]:\s*['"]([0-9a-f]+)""", get(p)).group(1).decode()
fields = dict(ctf_name="test", ctf_description="test", user_mode="teams", name="admin", email="admin@example.com",
              password=secrets.token_urlsafe(16), challenge_visibility="private", account_visibility="public",
              score_visibility="public", registration_visibility="public", verify_emails="false", team_size="",
              ctf_theme="core", theme_color="", start="", end="", _submit="Finish")
fields["nonce"] = nonce("/setup")
op.open(base + "/setup", urllib.parse.urlencode(fields).encode(), timeout=60)
req = urllib.request.Request(base + "/api/v1/tokens", data=b'{"description": "seed"}',
                             headers={"Content-Type": "application/json", "CSRF-Token": nonce("/login")})
token = json.loads(op.open(req, timeout=60).read())["data"]["value"]
with open(os.open(out, os.O_WRONLY | os.O_CREAT, 0o600), "w") as f:
    f.write(token)
