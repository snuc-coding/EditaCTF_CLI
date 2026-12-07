#!/usr/bin/env python3
"""Tests for infra/smtp-relay/relay.py against fake upstream SMTP servers. No network needed.

    python3 tests/smtp_relay.py
"""
import asyncio, importlib.util, json, os, shutil, smtplib, socketserver, tempfile, threading, time, unittest
from email.message import EmailMessage

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("relay", os.path.join(here, "..", "infra", "smtp-relay", "relay.py"))
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)


class Upstream(socketserver.ThreadingTCPServer):
    """A scriptable upstream relay. mode: ok | busy (451 after DATA) | auth (535) | reject (550 after DATA)."""
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, mode="ok"):
        self.mode, self.inbox, self.connections = mode, [], 0
        super().__init__(("127.0.0.1", 0), Upstream.Handler)
        threading.Thread(target=self.serve_forever, daemon=True).start()

    @property
    def port(self):
        return self.server_address[1]

    class Handler(socketserver.StreamRequestHandler):
        def send(self, text):
            self.wfile.write(text.encode() + b"\r\n")

        def handle(self):
            srv = self.server
            srv.connections += 1
            self.send("220 fake ESMTP")
            sender, rcpts = "", []
            while True:
                raw = self.rfile.readline()
                if not raw:
                    return
                cmd = raw.decode().strip()
                verb = cmd.split(" ")[0].upper()
                if verb == "EHLO":
                    self.send("250-fake")
                    self.send("250 AUTH PLAIN")
                elif verb == "AUTH":
                    self.send("535 5.7.8 bad credentials" if srv.mode == "auth" else "235 ok")
                elif verb == "MAIL":
                    sender = cmd[cmd.index("<") + 1:cmd.index(">")]
                    self.send("250 ok")
                elif verb == "RCPT":
                    rcpts.append(cmd[cmd.index("<") + 1:cmd.index(">")])
                    self.send("250 ok")
                elif verb == "DATA":
                    self.send("354 go")
                    body = []
                    while True:
                        line = self.rfile.readline()
                        if line == b".\r\n":
                            break
                        body.append(line)
                    if srv.mode == "busy":
                        self.send("451 4.7.1 try later")
                    elif srv.mode == "reject":
                        self.send("550 5.7.1 no")
                    else:
                        srv.inbox.append((sender, list(rcpts), b"".join(body)))
                        self.send("250 queued")
                elif verb == "QUIT":
                    self.send("221 bye")
                    return
                else:
                    self.send("250 ok")


class Harness:
    """A running relay service in a thread, with its own state directory."""

    def __init__(self, upstreams, limits=None, env=None, state_dir=None, retry=None):
        self.dir = state_dir or tempfile.mkdtemp(prefix="relay-test-")
        self.own_dir = state_dir is None
        cfg = {
            "retry": {"min_delay": 0.3, "max_delay": 1, "max_age_hours": 1, **(retry or {})},
            "relays": [
                {"name": f"r{i}", "host": "127.0.0.1", "port": u.port, "security": "none", "limits": (limits or {}).get(i, {}),
                 **({"username": "u", "password": "p"} if u.mode == "auth" else {})}
                for i, u in enumerate(upstreams)
            ],
        }
        self.cfg_path = os.path.join(self.dir, "relays.json")
        with open(self.cfg_path, "w") as f:
            json.dump(cfg, f)
        for k, v in (env or {}).items():
            os.environ[k] = v
        self.svc = relay.Service(self.cfg_path, os.path.join(self.dir, "state"), "127.0.0.1", 0)
        self.ready, self.loop, self.stop = threading.Event(), None, None
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()
        assert self.ready.wait(5)

    def _run(self):
        async def go():
            self.loop, self.stop = asyncio.get_running_loop(), asyncio.Event()
            await self.svc.run(self.stop, self.ready.set)
        asyncio.run(go())

    def send(self, to="a@example.com", user=None, password=None):
        m = EmailMessage()
        m["From"], m["To"], m["Subject"] = "ctf@example.com", to, "hello"
        m.set_content("body\n.leading dot line\n")
        with smtplib.SMTP("127.0.0.1", self.svc.port, timeout=5) as s:
            if user:
                s.login(user, password)
            s.send_message(m)

    def close(self):
        if self.thread.is_alive():
            self.loop.call_soon_threadsafe(self.stop.set)
            self.thread.join(5)
        if self.own_dir:
            shutil.rmtree(self.dir, ignore_errors=True)


def wait_for(cond, timeout=8):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.05)
    return False


class RelayTests(unittest.TestCase):
    def setUp(self):
        self.ups, self.hs = [], []
        self.addCleanup(self.cleanup)

    def cleanup(self):
        for h in self.hs:
            h.close()
        for u in self.ups:
            u.shutdown()
            u.server_close()

    def up(self, mode="ok"):
        u = Upstream(mode)
        self.ups.append(u)
        return u

    def harness(self, *a, **kw):
        h = Harness(*a, **kw)
        self.hs.append(h)
        return h

    def test_delivers_through_first_relay(self):
        a, b = self.up(), self.up()
        h = self.harness([a, b])
        h.send()
        self.assertTrue(wait_for(lambda: a.inbox))
        sender, rcpts, body = a.inbox[0]
        self.assertEqual((sender, rcpts), ("ctf@example.com", ["a@example.com"]))
        self.assertTrue(body.endswith(b"\r\n..leading dot line\r\n"))  # stuffed once on the wire, so the dot survives both hops
        self.assertEqual(b.inbox, [])

    def test_fails_over_and_leaves_a_broken_relay_alone(self):
        a, b = self.up("busy"), self.up()
        # a cooldown far longer than the test, so a slow machine cannot outlast it
        h = self.harness([a, b], retry={"min_delay": 60, "max_delay": 60})
        h.send()
        self.assertTrue(wait_for(lambda: b.inbox))
        first = a.connections
        h.send()
        self.assertTrue(wait_for(lambda: len(b.inbox) == 2))
        self.assertEqual(a.connections, first, "relay in cooldown must not be contacted again")

    def test_auth_failure_moves_on(self):
        a, b = self.up("auth"), self.up()
        h = self.harness([a, b])
        h.send()
        self.assertTrue(wait_for(lambda: b.inbox))
        self.assertIn("authentication", h.svc.state.of("r0")["last_error"])

    def test_limits_are_counted_and_respected(self):
        a, b = self.up(), self.up()
        h = self.harness([a, b], limits={0: {"per_day": 2}})
        for _ in range(3):
            h.send()
        self.assertTrue(wait_for(lambda: len(a.inbox) + len(b.inbox) == 3))
        self.assertEqual((len(a.inbox), len(b.inbox)), (2, 1))
        self.assertEqual(h.svc.state.used("r0", "day", time.time()), 2)

    def test_counters_survive_a_restart(self):
        a = self.up()
        h = self.harness([a], limits={0: {"per_day": 1}})
        h.send()
        self.assertTrue(wait_for(lambda: a.inbox))
        d = h.dir
        h.own_dir = False
        h.close()
        self.addCleanup(shutil.rmtree, d, True)  # runs after the harness is closed
        h2 = self.harness([a], limits={0: {"per_day": 1}}, state_dir=d)
        h2.send()  # accepted and queued, but the only relay is at its limit
        time.sleep(1)
        self.assertEqual(len(a.inbox), 1)
        self.assertEqual(len(h2.svc.spool.queue), 1)

    def test_queues_while_everything_is_down_then_delivers(self):
        a = self.up("busy")
        h = self.harness([a])
        h.send()  # CTFd still gets a 250
        time.sleep(0.5)
        self.assertEqual(len(h.svc.spool.queue), 1)
        a.mode = "ok"
        self.assertTrue(wait_for(lambda: a.inbox))
        self.assertTrue(wait_for(lambda: not h.svc.spool.queue))

    def test_permanent_rejection_is_dropped_not_retried_forever(self):
        a, b = self.up("reject"), self.up("reject")
        h = self.harness([a, b])
        h.send()
        self.assertTrue(wait_for(lambda: not h.svc.spool.queue))
        self.assertEqual((a.inbox, b.inbox), ([], []))

    def test_inbound_auth(self):
        a = self.up()
        h = self.harness([a], env={"RELAY_AUTH_USER": "ctfd", "RELAY_AUTH_PASSWORD": "s3cret"})
        self.addCleanup(lambda: [os.environ.pop(k, None) for k in ("RELAY_AUTH_USER", "RELAY_AUTH_PASSWORD")])
        with self.assertRaises(smtplib.SMTPException):
            h.send()
        with self.assertRaises(smtplib.SMTPAuthenticationError):
            h.send(user="ctfd", password="wrong")
        h.send(user="ctfd", password="s3cret")
        self.assertTrue(wait_for(lambda: a.inbox))

    def test_config_errors(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        p = os.path.join(d, "c.json")
        for bad in ({"relays": []}, {"relays": [{"host": "x", "limits": {"per_week": 1}}]},
                    {"relays": [{"host": "x", "username": "u"}]}, {"relays": [{"host": "x"}, {"host": "y", "name": "relay1"}]}):
            with open(p, "w") as f:
                json.dump(bad, f)
            with self.assertRaises(ValueError):
                relay.load_config(p)


if __name__ == "__main__":
    unittest.main()
