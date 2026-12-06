#!/usr/bin/env python3
"""SMTP relay with failover, for CTFd.

CTFd talks plain SMTP to this service. Every accepted message is written to a spool on
disk (so a restart loses nothing) and a worker hands it to the first configured upstream
relay that is healthy and under its sending limits. When an upstream fails, errors out
or runs out of quota, the next one is tried; a failing relay is left alone for an
exponentially growing time. Messages nobody can take yet stay queued and are retried.

    relay.py serve  [--config F] [--state-dir D] [--listen HOST:PORT]
    relay.py status [--config F] [--state-dir D]

Standard library only. See README.md for the configuration.
"""

import argparse
import asyncio
import base64
import calendar
import hmac
import json
import logging
import os
import re
import signal
import smtplib
import socket
import ssl
import sys
import time
import uuid
from dataclasses import dataclass

log = logging.getLogger("smtp-relay")

WINDOWS = {"minute": 60, "hour": 3600, "day": 86400, "month": None}
DEFAULT_PORTS = {"starttls": 587, "ssl": 465, "none": 25}
LIMIT_WORDS = re.compile(r"quota|limit|too many|throttl|exceed", re.I)
DAILY_WORDS = re.compile(r"daily|sending (quota|limit)|5\.4\.5", re.I)
AUTH_COOLDOWN = 3600
LIMIT_COOLDOWN = 900


# ---------------------------------------------------------------- configuration


@dataclass
class Relay:
    name: str
    host: str
    port: int
    security: str
    username: str
    password: str
    sender: str
    timeout: float
    verify: bool
    limits: dict  # window name -> max recipients


@dataclass
class Config:
    relays: list
    max_size: int
    max_queue: int
    min_delay: float
    max_delay: float
    max_age: float
    helo: str


def _secret(raw, name):
    given = [k for k in ("password", "password_env", "password_file") if raw.get(k)]
    if len(given) > 1:
        raise ValueError(f"relay {name}: set only one of password, password_env, password_file")
    if not given:
        return ""
    key = given[0]
    if key == "password":
        return str(raw[key])
    if key == "password_env":
        if raw[key] not in os.environ:
            raise ValueError(f"relay {name}: environment variable {raw[key]} is not set")
        return os.environ[raw[key]]
    with open(raw[key], encoding="utf-8") as f:
        return f.read().strip()


def load_config(path):
    with open(path, encoding="utf-8") as f:
        raw = json.load(f)
    relays, names = [], set()
    for i, r in enumerate(raw.get("relays") or []):
        name = str(r.get("name") or f"relay{i + 1}")
        if name in names:
            raise ValueError(f"duplicate relay name {name}")
        names.add(name)
        security = r.get("security", "starttls")
        if security not in DEFAULT_PORTS:
            raise ValueError(f"relay {name}: security must be starttls, ssl or none")
        limits = {}
        for key, value in (r.get("limits") or {}).items():
            window = key.removeprefix("per_")
            if window not in WINDOWS or not isinstance(value, int) or value < 1:
                raise ValueError(f"relay {name}: bad limit {key}={value!r} (per_minute/hour/day/month, a whole number)")
            limits[window] = value
        username = r.get("username", "")
        password = _secret(r, name)
        if bool(username) != bool(password):
            raise ValueError(f"relay {name}: username and password go together")
        relays.append(
            Relay(
                name=name,
                host=r["host"],
                port=int(r.get("port", DEFAULT_PORTS[security])),
                security=security,
                username=username,
                password=password,
                sender=r.get("sender", ""),
                timeout=float(r.get("timeout", 20)),
                verify=bool(r.get("tls_verify", True)),
                limits=limits,
            )
        )
    if not relays:
        raise ValueError("no relays configured")
    retry = raw.get("retry") or {}
    return Config(
        relays=relays,
        max_size=int(raw.get("max_message_bytes", 10 * 1024 * 1024)),
        max_queue=int(raw.get("max_queue", 500)),
        min_delay=float(retry.get("min_delay", 30)),
        max_delay=float(retry.get("max_delay", 3600)),
        max_age=float(retry.get("max_age_hours", 48)) * 3600,
        helo=str(raw.get("helo") or socket.gethostname()),
    )


# ---------------------------------------------------------------- limit windows


def window_end(name, now):
    """End (UTC) of the calendar window `now` falls in."""
    if name == "month":
        t = time.gmtime(now)
        year, month = (t.tm_year + 1, 1) if t.tm_mon == 12 else (t.tm_year, t.tm_mon + 1)
        return calendar.timegm((year, month, 1, 0, 0, 0))
    size = WINDOWS[name]
    return (int(now) // size + 1) * size


def write_json(path, obj):
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


class State:
    """Per-relay counters and health, persisted so limits survive a restart.

    Only the delivery worker thread touches it.
    """

    def __init__(self, path):
        self.path = path
        try:
            with open(path, encoding="utf-8") as f:
                self.data = json.load(f)
        except (OSError, ValueError):
            self.data = {}

    def of(self, name):
        return self.data.setdefault(
            name,
            {"counts": {}, "failures": 0, "cooldown_until": 0, "last_error": "", "last_error_at": 0, "last_ok": 0, "sent_total": 0},
        )

    def save(self):
        write_json(self.path, self.data)

    def used(self, name, window, now):
        c = self.of(name)["counts"].get(window)
        return c["n"] if c and now < c["until"] else 0

    def add(self, name, n, now):
        counts = self.of(name)["counts"]
        for window in WINDOWS:
            c = counts.get(window)
            if not c or now >= c["until"]:
                c = counts[window] = {"until": window_end(window, now), "n": 0}
            c["n"] = max(0, c["n"] + n)


# ---------------------------------------------------------------- spool


class Spool:
    """Messages waiting for delivery: <id>.eml (raw) plus <id>.json (envelope and retry state).

    The .json is written last and atomically, so it marks a message as committed.
    """

    def __init__(self, directory):
        self.dir = directory
        os.makedirs(directory, exist_ok=True)
        self.queue = {}
        for fn in sorted(os.listdir(directory)):
            path = os.path.join(directory, fn)
            if fn.endswith(".json"):
                try:
                    with open(path, encoding="utf-8") as f:
                        meta = json.load(f)
                    self.queue[meta["id"]] = meta
                except (OSError, ValueError, KeyError):
                    log.error("ignoring unreadable spool entry %s", fn)
            elif fn.endswith(".tmp") or (fn.endswith(".eml") and not os.path.exists(path[:-4] + ".json")):
                os.remove(path)

    def _p(self, mid, ext):
        return os.path.join(self.dir, mid + ext)

    def add(self, sender, rcpts, data):
        mid = uuid.uuid4().hex[:16]
        with open(self._p(mid, ".eml"), "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        now = time.time()
        meta = {"id": mid, "from": sender, "rcpts": rcpts, "received": now, "next": now, "attempts": 0, "last_error": ""}
        write_json(self._p(mid, ".json"), meta)
        self.queue[mid] = meta
        return mid

    def save(self, meta):
        write_json(self._p(meta["id"], ".json"), meta)

    def data(self, meta):
        with open(self._p(meta["id"], ".eml"), "rb") as f:
            return f.read()

    def remove(self, meta):
        self.queue.pop(meta["id"], None)
        for ext in (".json", ".eml"):
            try:
                os.remove(self._p(meta["id"], ext))
            except FileNotFoundError:
                pass

    def due(self, now):
        return sorted((m for m in list(self.queue.values()) if m["next"] <= now), key=lambda m: m["received"])


# ---------------------------------------------------------------- upstream delivery


class RelayError(Exception):
    """kind: transient | limit | auth | rejected (permanent, not the relay's fault)."""

    def __init__(self, kind, text):
        super().__init__(text)
        self.kind = kind


def _classify(code, text):
    if 400 <= code < 500:
        return "limit" if LIMIT_WORDS.search(text) else "transient"
    return "limit" if DAILY_WORDS.search(text) else "rejected"


def _text(value):
    return value.decode("utf-8", "replace") if isinstance(value, bytes) else str(value)


def send_via(relay, helo, sender, rcpts, data):
    """One delivery attempt. Returns the recipients the relay refused, or raises RelayError."""
    ctx = ssl.create_default_context()
    if not relay.verify:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    try:
        if relay.security == "ssl":
            conn = smtplib.SMTP_SSL(relay.host, relay.port, local_hostname=helo, timeout=relay.timeout, context=ctx)
        else:
            conn = smtplib.SMTP(relay.host, relay.port, local_hostname=helo, timeout=relay.timeout)
        with conn:
            conn.ehlo()
            if relay.security == "starttls":
                conn.starttls(context=ctx)
                conn.ehlo()
            if relay.username:
                conn.login(relay.username, relay.password)
            return conn.sendmail(relay.sender or sender, rcpts, data)
    except smtplib.SMTPAuthenticationError as e:
        raise RelayError("auth", f"authentication failed ({e.smtp_code})") from e
    except smtplib.SMTPRecipientsRefused as e:
        codes = [c for c, _ in e.recipients.values()]
        kind = "rejected" if all(c >= 500 for c in codes) else "transient"
        raise RelayError(kind, f"all recipients refused ({', '.join(map(str, codes))})") from e
    except smtplib.SMTPResponseException as e:
        text = _text(e.smtp_error)
        raise RelayError(_classify(e.smtp_code, text), f"{e.smtp_code} {text[:120]}") from e
    except (smtplib.SMTPException, OSError) as e:  # ssl.SSLError and timeouts are OSErrors
        raise RelayError("transient", f"{type(e).__name__}: {str(e)[:120]}") from e


# ---------------------------------------------------------------- the service


class Service:
    def __init__(self, config_path, state_dir, host="0.0.0.0", port=2525):
        self.config_path = config_path
        self.host, self.port = host, port
        self.cfg = load_config(config_path)
        os.makedirs(state_dir, exist_ok=True)
        self.state = State(os.path.join(state_dir, "state.json"))
        self.spool = Spool(os.path.join(state_dir, "spool"))
        self.auth = (os.environ.get("RELAY_AUTH_USER", ""), os.environ.get("RELAY_AUTH_PASSWORD", ""))
        self.wake = asyncio.Event()

    # -- configuration

    def reload(self):
        try:
            self.cfg = load_config(self.config_path)
            log.info("configuration reloaded: %d relays", len(self.cfg.relays))
        except Exception as e:
            log.error("reload failed, keeping the old configuration: %s", e)

    # -- relay selection and bookkeeping (worker thread)

    def _backoff(self, cfg, n):
        return min(cfg.max_delay, cfg.min_delay * 2 ** min(max(n, 0), 20))

    def _blocked_until(self, relay, n, now):
        """When `relay` can take n more recipients; `now` or earlier means it can already."""
        until = self.state.of(relay.name)["cooldown_until"]
        for window, limit in relay.limits.items():
            if self.state.used(relay.name, window, now) + n > limit:
                until = max(until, window_end(window, now))
        return until

    def _penalise(self, cfg, relay, err, now):
        st = self.state.of(relay.name)
        st["last_error"], st["last_error_at"] = f"{err.kind}: {err}", now
        if err.kind == "rejected":
            return
        st["failures"] += 1
        delay = self._backoff(cfg, st["failures"] - 1)
        if err.kind == "auth":
            delay = max(delay, AUTH_COOLDOWN)
        elif err.kind == "limit":
            delay = max(delay, LIMIT_COOLDOWN)
        st["cooldown_until"] = now + delay

    def deliver(self, cfg, meta, data):
        """Try the relays in order. Returns (outcome, detail, wait): sent, retry or failed."""
        n = len(meta["rcpts"])
        errors, tried, all_permanent = [], 0, True
        for relay in cfg.relays:
            now = time.time()
            if self._blocked_until(relay, n, now) > now:
                continue
            tried += 1
            self.state.add(relay.name, n, now)  # reserve first, so the count never undershoots
            self.state.save()
            try:
                refused = send_via(relay, cfg.helo, meta["from"], meta["rcpts"], data)
            except RelayError as e:
                self.state.add(relay.name, -n, now)
                self._penalise(cfg, relay, e, now)
                self.state.save()
                errors.append(f"{relay.name}: {e}")
                all_permanent &= e.kind == "rejected"
                log.warning("relay %s failed (%s): %s", relay.name, e.kind, e)
                continue
            st = self.state.of(relay.name)
            if refused:
                self.state.add(relay.name, -len(refused), now)
                log.warning("relay %s refused %d of %d recipients", relay.name, len(refused), n)
            st.update(failures=0, cooldown_until=0, last_ok=now)
            st["sent_total"] += n - len(refused)
            self.state.save()
            log.info("message %s sent via %s (%d recipients)", meta["id"], relay.name, n - len(refused))
            return "sent", relay.name, None
        if tried == len(cfg.relays) and all_permanent:  # a skipped relay might still take it
            return "failed", "; ".join(errors), None
        if not tried:
            now = time.time()
            soonest = min(self._blocked_until(r, n, now) for r in cfg.relays)
            wait = min(cfg.max_delay, max(1.0, soonest - now))
            return "retry", "every relay is cooling down or at its limit", wait
        return "retry", "; ".join(errors), None

    def process(self, meta):
        cfg, now = self.cfg, time.time()
        if now - meta["received"] > cfg.max_age:
            log.error("message %s dropped: undelivered after %.0f hours (%s)", meta["id"], cfg.max_age / 3600, meta["last_error"])
            self.spool.remove(meta)
            return
        outcome, detail, wait = self.deliver(cfg, meta, self.spool.data(meta))
        if outcome == "sent":
            self.spool.remove(meta)
        elif outcome == "failed":
            log.error("message %s dropped, rejected by every relay: %s", meta["id"], detail)
            self.spool.remove(meta)
        else:
            meta["attempts"] += 1
            meta["last_error"] = detail
            meta["next"] = time.time() + (wait if wait is not None else self._backoff(cfg, meta["attempts"] - 1))
            self.spool.save(meta)
            log.info("message %s queued for retry in %.0fs: %s", meta["id"], meta["next"] - time.time(), detail)

    async def worker(self, stop):
        while not stop.is_set():
            self.wake.clear()
            for meta in self.spool.due(time.time()):
                if stop.is_set():
                    break
                try:
                    await asyncio.to_thread(self.process, meta)
                except Exception:
                    log.exception("delivery of %s crashed; retrying in a minute", meta["id"])
                    meta["next"] = time.time() + 60
            try:
                await asyncio.wait_for(self.wake.wait(), timeout=2)
            except asyncio.TimeoutError:
                pass

    # -- the SMTP side CTFd talks to

    async def handle(self, reader, writer):
        cfg = self.cfg
        authed = not any(self.auth)
        sender, rcpts = None, []

        async def say(code, text):
            writer.write(f"{code} {text}\r\n".encode())
            await writer.drain()

        async def line():
            return await asyncio.wait_for(reader.readline(), timeout=300)

        try:
            await say(220, f"{cfg.helo} ESMTP relay ready")
            while True:
                try:
                    raw = await line()
                except ValueError:
                    await say(500, "line too long")
                    return
                if not raw:
                    return
                cmd, _, arg = raw.decode("utf-8", "replace").strip().partition(" ")
                cmd, arg = cmd.upper(), arg.strip()
                if cmd == "EHLO":
                    sender, rcpts = None, []
                    writer.write(f"250-{cfg.helo}\r\n250-SIZE {cfg.max_size}\r\n250-8BITMIME\r\n".encode())
                    if any(self.auth):
                        writer.write(b"250-AUTH PLAIN LOGIN\r\n")
                    await say(250, "HELP")
                elif cmd == "HELO":
                    sender, rcpts = None, []
                    await say(250, cfg.helo)
                elif cmd == "AUTH":
                    ok = await self._auth(arg, say, line)
                    authed = authed or ok
                elif cmd == "MAIL":
                    m = re.match(r"FROM:\s*<([^>]*)>(.*)$", arg, re.I)
                    size = re.search(r"\bSIZE=(\d+)", arg, re.I)
                    if not authed:
                        await say(530, "5.7.0 authentication required")
                    elif not m:
                        await say(501, "5.5.4 syntax: MAIL FROM:<address>")
                    elif size and int(size.group(1)) > cfg.max_size:
                        await say(552, "5.3.4 message too large")
                    else:
                        sender, rcpts = m.group(1), []
                        await say(250, "2.1.0 ok")
                elif cmd == "RCPT":
                    m = re.match(r"TO:\s*<([^>]+)>", arg, re.I)
                    if sender is None:
                        await say(503, "5.5.1 need MAIL first")
                    elif not m:
                        await say(501, "5.5.4 syntax: RCPT TO:<address>")
                    else:
                        rcpts.append(m.group(1))
                        await say(250, "2.1.5 ok")
                elif cmd == "DATA":
                    if sender is None or not rcpts:
                        await say(503, "5.5.1 need MAIL and RCPT first")
                        continue
                    if len(self.spool.queue) >= cfg.max_queue:
                        await say(452, "4.3.1 queue full, try later")
                        continue
                    await say(354, "end data with <CR><LF>.<CR><LF>")
                    data = await self._read_data(line, cfg.max_size)
                    if data is None:
                        await say(552, "5.3.4 message too large")
                    else:
                        try:
                            mid = self.spool.add(sender, rcpts, data)
                        except OSError:
                            log.exception("cannot write to the spool")
                            await say(451, "4.3.0 local error, try later")
                        else:
                            log.info("accepted %s (%d bytes, %d recipients)", mid, len(data), len(rcpts))
                            self.wake.set()
                            await say(250, f"2.0.0 queued as {mid}")
                    sender, rcpts = None, []
                elif cmd == "RSET":
                    sender, rcpts = None, []
                    await say(250, "2.0.0 ok")
                elif cmd == "NOOP":
                    await say(250, "2.0.0 ok")
                elif cmd == "VRFY":
                    await say(252, "2.5.2 cannot verify, will accept")
                elif cmd == "QUIT":
                    await say(221, "2.0.0 bye")
                    return
                else:
                    await say(502, "5.5.2 command not implemented")
        except (asyncio.TimeoutError, ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            writer.close()

    async def _read_data(self, line, max_size):
        chunks, size = [], 0
        while True:
            raw = await line()
            if not raw:
                raise ConnectionError("closed during DATA")
            if raw in (b".\r\n", b".\n"):
                return None if size > max_size else b"".join(chunks)
            if raw.startswith(b".."):
                raw = raw[1:]
            raw = raw.rstrip(b"\r\n") + b"\r\n"
            size += len(raw)
            if size <= max_size:
                chunks.append(raw)
            elif chunks:
                chunks.clear()  # too big: keep counting, stop storing

    async def _auth(self, arg, say, line):
        mech, _, initial = arg.partition(" ")
        mech = mech.upper()

        async def ask(prompt):
            await say(334, base64.b64encode(prompt).decode())
            return base64.b64decode((await line()).strip() or b"")

        try:
            if mech == "PLAIN":
                blob = base64.b64decode(initial) if initial else await ask(b"")
                user, password = blob.split(b"\0")[1:3]
            elif mech == "LOGIN":
                user = base64.b64decode(initial) if initial else await ask(b"Username:")
                password = await ask(b"Password:")
            else:
                await say(504, "5.5.4 unsupported mechanism")
                return False
        except ValueError:
            await say(501, "5.5.2 malformed credentials")
            return False
        want_user, want_password = (s.encode() for s in self.auth)
        ok = hmac.compare_digest(user, want_user) & hmac.compare_digest(password, want_password)
        await (say(235, "2.7.0 authenticated") if ok else say(535, "5.7.8 authentication failed"))
        return bool(ok)

    # -- lifecycle

    async def run(self, stop, on_ready=None):
        server = await asyncio.start_server(self.handle, self.host, self.port, limit=1 << 20)
        self.port = server.sockets[0].getsockname()[1]
        log.info("listening on %s:%d with %d relays, %d messages spooled", self.host, self.port, len(self.cfg.relays), len(self.spool.queue))
        worker = asyncio.create_task(self.worker(stop))
        if on_ready:
            on_ready()
        await stop.wait()
        server.close()
        self.wake.set()
        await worker
        await server.wait_closed()


# ---------------------------------------------------------------- status


def status(config_path, state_dir):
    cfg = load_config(config_path)
    state = State(os.path.join(state_dir, "state.json"))
    spool = Spool(os.path.join(state_dir, "spool"))
    now = time.time()
    fmt = lambda ts: time.strftime("%Y-%m-%d %H:%M:%SZ", time.gmtime(ts))
    print(f"queued messages: {len(spool.queue)}")
    for meta in sorted(spool.queue.values(), key=lambda m: m["received"]):
        print(f"  {meta['id']}  {len(meta['rcpts'])} rcpt, attempt {meta['attempts']}, next {fmt(meta['next'])}  {meta['last_error']}")
    for i, r in enumerate(cfg.relays, 1):
        st = state.of(r.name)
        health = f"cooling down until {fmt(st['cooldown_until'])}" if st["cooldown_until"] > now else "ready"
        print(f"\n{i}. {r.name}  {r.host}:{r.port} ({r.security})  {health}")
        for window in WINDOWS:
            limit = r.limits.get(window)
            if limit or state.used(r.name, window, now):
                print(f"   {window:6} {state.used(r.name, window, now)} / {limit or 'no limit'}")
        print(f"   sent in total: {st['sent_total']}" + (f", last ok {fmt(st['last_ok'])}" if st["last_ok"] else ""))
        if st["last_error"]:
            print(f"   last error ({fmt(st['last_error_at'])}): {st['last_error']}")


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("command", nargs="?", choices=["serve", "status"], default="serve")
    p.add_argument("--config", default=os.environ.get("RELAY_CONFIG", "/etc/smtp-relay/relays.json"))
    p.add_argument("--state-dir", default=os.environ.get("RELAY_STATE_DIR", "/var/lib/smtp-relay"))
    p.add_argument("--listen", default=os.environ.get("RELAY_LISTEN", "0.0.0.0:2525"), metavar="HOST:PORT")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", stream=sys.stderr)
    try:
        if args.command == "status":
            status(args.config, args.state_dir)
            return 0
        host, _, port = args.listen.rpartition(":")
        service = Service(args.config, args.state_dir, host or "0.0.0.0", int(port))
    except (OSError, ValueError, KeyError) as e:
        print(f"smtp-relay: {e}", file=sys.stderr)
        return 1

    async def go():
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        loop.add_signal_handler(signal.SIGTERM, stop.set)
        loop.add_signal_handler(signal.SIGINT, stop.set)
        loop.add_signal_handler(signal.SIGHUP, service.reload)
        await service.run(stop)

    asyncio.run(go())
    return 0


if __name__ == "__main__":
    sys.exit(main())
