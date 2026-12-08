#!/usr/bin/env python3
"""Creates the challenges described by challenges/*/challenge.json in a CTFd instance.

usage: seed.py --url https://ctf.example.com --token-file PATH [--hidden] [--remove] [DIR...]

The token is a CTFd admin access token (Settings -> Access Tokens). Challenges that
already exist by name are left alone. --remove deletes exactly the listed ones.
"""
import argparse, json, pathlib, sys, urllib.error, urllib.parse, urllib.request, uuid

ap = argparse.ArgumentParser()
ap.add_argument("--url", required=True)
ap.add_argument("--token-file", required=True)
ap.add_argument("--hidden", action="store_true")
ap.add_argument("--remove", action="store_true")
ap.add_argument("dirs", nargs="*")
args = ap.parse_args()
base = args.url.rstrip("/")
token = pathlib.Path(args.token_file).expanduser().read_text().strip()
site = urllib.parse.urlsplit(base)

def call(method, path, body=None, content_type="application/json"):
    data = json.dumps(body).encode() if isinstance(body, dict) else body
    req = urllib.request.Request(base + "/api/v1" + path, data=data, method=method, headers={
        "Authorization": "Token " + token, "Content-Type": content_type,
        "Accept": "application/json", "User-Agent": "ctf-seed/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path}: HTTP {e.code} {e.read()[:300]!r}")

def upload(cid, path):
    boundary = uuid.uuid4().hex
    parts = b""
    for name, value in (("challenge_id", str(cid)), ("challenge", str(cid)), ("type", "challenge")):
        parts += f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
    parts += (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{path.name}"\r\n'
              "Content-Type: application/octet-stream\r\n\r\n").encode()
    parts += path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    call("POST", "/files", parts, f"multipart/form-data; boundary={boundary}")

dirs = [pathlib.Path(d) for d in args.dirs] or sorted(
    p.parent for p in pathlib.Path("challenges").glob("*/challenge.json"))
existing = {c["name"]: c["id"] for c in call("GET", "/challenges?view=admin")["data"]}

def connect_note(slug, m):
    token = "set CTFD_TOKEN to an access token from /settings"
    if m.get("raw_bytes"):
        return ("\n\nThis one needs raw bytes, which the browser terminal cannot send: connect from your own "
                f"machine with the command below, and {token}.")
    return (f"\n\nRecommended: connect right here in the browser with: challenge {slug} -c\n\n"
            f"To use your own machine instead, {token}.")

for d in dirs:
    m = json.loads((d / "challenge.json").read_text())
    slug = d.name
    if args.remove:
        if m["name"] in existing:
            call("DELETE", f"/challenges/{existing[m['name']]}")
            print("removed", slug)
        continue
    if m["name"] in existing:
        print("exists, skipped", slug)
        continue
    missing = [f for f in m["files"] if not (d / f).is_file()]
    if missing:
        sys.exit(f"{slug}: missing {missing}; run tools/build-challenges.sh")
    challenge = {"name": m["name"], "category": m["category"], "description": m["description"] + (connect_note(slug, m) if m.get("container") else ""),
                 "value": m["value"], "type": "standard", "state": "hidden"}
    if m.get("container"):
        scheme = "wss" if site.scheme == "https" else "ws"
        challenge["connection_info"] = f"websocat --binary --ping-interval 30 -H=\"Authorization: Token $CTFD_TOKEN\" {scheme}://{site.netloc}/pwn/{slug}"
    cid = call("POST", "/challenges", challenge)["data"]["id"]
    call("POST", "/flags", {"challenge_id": cid, "content": m["flag"], "type": "static"})
    for tag in [f"slug:{slug}", f"difficulty:{m['difficulty']}"]:
        call("POST", "/tags", {"challenge_id": cid, "value": tag})
    if m.get("hint"):
        call("POST", "/hints", {"challenge_id": cid, "content": m["hint"], "cost": 0})
    for f in m["files"]:
        upload(cid, d / f)
    # made visible only once complete
    if not args.hidden:
        call("PATCH", f"/challenges/{cid}", {"state": "visible"})
    print("created", slug)
