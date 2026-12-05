#!/usr/bin/env python3
"""Phase 0: drive a fresh CTFd the way the terminal UI's server adapter would.
usage: ctfd_phase0.py BASE_URL   (target must be a throwaway, not yet set up)"""
import http.cookiejar, json, re, secrets, sys, urllib.error, urllib.parse, urllib.request

BASE = sys.argv[1].rstrip("/")
PW = secrets.token_urlsafe(16)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None

class Client:
    def __init__(self):
        self.op = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()), NoRedirect)

    def raw(self, method, path, data=None, headers=None):
        req = urllib.request.Request(BASE + path, data=data, headers=headers or {}, method=method)
        try:
            with self.op.open(req, timeout=30) as r:
                return r.status, r.read().decode(errors="replace")
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode(errors="replace")

    def nonce(self, path):
        _, body = self.raw("GET", path)
        m = re.search(r"""['"]csrfNonce['"]:\s*['"]([0-9a-f]+)""", body)
        if not m:
            raise RuntimeError(f"no nonce on {path}")
        return m.group(1)

    def form(self, path, **fields):
        fields["nonce"] = self.nonce(path)
        return self.raw("POST", path, urllib.parse.urlencode(fields).encode(),
                        {"Content-Type": "application/x-www-form-urlencoded"})

    def api(self, method, path, body=None):
        h = {"Content-Type": "application/json", "Accept": "application/json"}
        if method != "GET":
            h["CSRF-Token"] = self.nonce("/login")   # "/" is the terminal UI in deployments
        s, text = self.raw(method, "/api/v1" + path,
                           json.dumps(body).encode() if body is not None else None, h)
        try:
            return s, json.loads(text)
        except ValueError:
            return s, text[:200]

fails = []
def check(label, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + label + ("" if ok else f"  -> {str(detail)[:300]}"), flush=True)
    if not ok:
        fails.append(label)
    return ok

admin = Client()
s, b = admin.form("/setup", ctf_name="phase0", ctf_description="test", user_mode="teams",
                  name="admin", email="admin@example.com", password=PW,
                  challenge_visibility="private", account_visibility="public",
                  score_visibility="public", registration_visibility="public",
                  verify_emails="false", team_size="", ctf_theme="core", theme_color="",
                  start="", end="", _submit="Finish")
check("initial setup", s == 302, (s, b[:200]))

s, r = admin.api("POST", "/challenges", {
    "name": "ret2win", "category": "pwn", "description": "beginner", "value": 100,
    "type": "standard", "state": "visible",
    "connection_info": "websocat --binary --ping-interval 30 wss://ctf.example.com/pwn/ret2win"})
check("admin creates challenge with connection_info", s == 200, (s, r))
cid = r["data"]["id"]
s, r = admin.api("POST", "/flags", {"challenge_id": cid, "content": "editaCTF{phase0}", "type": "static"})
check("admin adds flag", s == 200, (s, r))
for tag in ("slug:ret2win", "difficulty:easy", "daily"):
    s, r = admin.api("POST", "/tags", {"challenge_id": cid, "value": tag})
    check(f"admin adds tag {tag}", s == 200, (s, r))
s, r = admin.api("POST", "/hints", {"challenge_id": cid, "content": "find win()", "cost": 0})
check("admin adds free hint", s == 200, (s, r))
hid = r["data"]["id"]

alice, bob = Client(), Client()
for c, n in ((alice, "alice"), (bob, "bob")):
    s, b = c.form("/register", name=n, email=f"{n}@example.com", password=PW)
    check(f"register {n} via form", s == 302, (s, b[:200]))

alice = Client()
s, b = alice.form("/login", name="alice@example.com", password=PW)
check("login via form with session cookie", s == 302, (s, b[:200]))
s, r = alice.api("GET", "/users/me")
check("GET /users/me", s == 200 and r["data"]["name"] == "alice", (s, r))

s, b = alice.form("/teams/new", name="team-one", password=PW)
check("create team", s == 302, (s, b[:200]))
s, b = bob.form("/teams/join", name="team-one", password=PW)
check("join team", s == 302, (s, b[:200]))

s, r = alice.api("GET", "/challenges")
item = r["data"][0] if s == 200 and r["data"] else {}
check("list challenges", item.get("name") == "ret2win", (s, r))
check("list includes tags", "slug:ret2win" in json.dumps(item.get("tags")), item)
s, r = alice.api("GET", f"/challenges/{cid}")
check("detail includes connection_info", s == 200 and "websocat" in (r["data"].get("connection_info") or ""), (s, r))
check("detail does not leak flag", "editaCTF{phase0}" not in json.dumps(r), r)

s, r = alice.api("GET", f"/hints/{hid}")
print("     free hint before unlock, content visible:", "find win()" in json.dumps(r))
s, r = alice.api("POST", "/unlocks", {"target": hid, "type": "hints"})
print("     unlock free hint:", s)
s, r = alice.api("GET", f"/hints/{hid}")
check("read hint after unlock", "find win()" in json.dumps(r), (s, r))

def attempt(c, flag):
    s, r = c.api("POST", "/challenges/attempt", {"challenge_id": cid, "submission": flag})
    return s, (r.get("data", {}) if isinstance(r, dict) else {}).get("status"), r

s, st, r = attempt(alice, "editaCTF{wrong}")
check("wrong flag", st == "incorrect", (s, r))
s, st, r = attempt(alice, "editaCTF{phase0}")
check("correct flag", st == "correct", (s, r))
s, st, r = attempt(bob, "editaCTF{phase0}")
check("teammate sees already_solved", st == "already_solved", (s, r))
s, r = alice.api("GET", "/scoreboard")
check("scoreboard shows team score", s == 200 and any(x["name"] == "team-one" and x["score"] == 100 for x in r["data"]), (s, r))
s, r = alice.api("GET", "/teams")
check("list teams", s == 200 and any(x["name"] == "team-one" for x in r["data"]), (s, r))
s, r = alice.api("PATCH", "/users/me", {"name": "alice2"})
check("change display name", s == 200, (s, r))

# The adapter logs everyone in from one server address: find the shared limit.
import time
def bad_login(c, nonce, xff=None):
    h = {"Content-Type": "application/x-www-form-urlencoded"}
    if xff:
        h["X-Forwarded-For"] = xff
    body = urllib.parse.urlencode({"name": "x", "password": "x", "nonce": nonce}).encode()
    return c.raw("POST", "/login", body, h)[0]

c = Client(); n = c.nonce("/login")
time.sleep(6)
print("     14 rapid logins, one address:      ", [bad_login(c, n) for _ in range(14)])
print("     then spoofed X-Forwarded-For:      ", [bad_login(c, n, "203.0.113.77") for _ in range(3)])
print("     then no header again:              ", [bad_login(c, n) for _ in range(3)])
time.sleep(6)
print("     after 6s pause:                    ", bad_login(c, n))

print(f"\n{len(fails)} failure(s)")
sys.exit(bool(fails))
