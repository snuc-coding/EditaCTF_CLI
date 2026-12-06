# SMTP relay

A small SMTP service CTFd sends its mail to. It queues each message on disk and hands it
to the first upstream relay (Mailgun, SES, Gmail, ...) that is healthy and under its
limits, moving on to the next when one fails. Python standard library only.

```
CTFd --plain SMTP--> smtp-relay --> relay 1 (limits, cooldown)
                          |-------> relay 2 ...   first usable one wins
```

## Use it

```sh
cp infra/smtp-relay/relays.example.json infra/smtp-relay/relays.json   # edit
# infra/.env: MAILFROM_ADDR=ctf@example.org, RELAY_PRIMARY_PASSWORD=..., RELAY_BACKUP_PASSWORD=...
podman-compose -f infra/compose.yml -f infra/compose.smtp-relay.yml up -d --build
podman exec <relay container> python3 /app/relay.py status --config /etc/smtp-relay/relays.json
```

`compose.smtp-relay.yml` points CTFd at it (`MAIL_SERVER=smtp-relay`, port 2525). Mail
settings saved in CTFd's admin panel override those variables, so clear them there.
The port is published nowhere; only containers on the `front` network can reach it. To
require credentials anyway, set `RELAY_AUTH_USER` and `RELAY_AUTH_PASSWORD` (and
`MAIL_USEAUTH=true`).

`MAILFROM_ADDR` must be an address every relay accepts: most providers only let verified
senders through. A relay can override the envelope sender with `"sender"`, but the
`From:` header is never rewritten.

## relays.json

| Key | Meaning |
|---|---|
| `relays[]` | In priority order: the first usable relay is used |
| `name` | Label for logs and `status`; keeps its counters as long as it stays the same |
| `host`, `port` | Upstream; port defaults to 587 / 465 / 25 by `security` |
| `security` | `starttls` (default), `ssl` or `none` |
| `username`, plus one of `password`, `password_env`, `password_file` | Login. Prefer the env or file forms |
| `limits` | Recipients allowed per `per_minute`, `per_hour`, `per_day`, `per_month`; any subset |
| `sender` | Envelope sender to use for this relay |
| `timeout`, `tls_verify` | Seconds per network step (20), certificate checking (true) |
| `retry` | `min_delay` 30 s, `max_delay` 3600 s, `max_age_hours` 48 |
| `max_message_bytes`, `max_queue`, `helo` | 10 MiB, 500 messages, the hostname |

`kill -HUP` (or `podman kill -s HUP`) reloads the file; a bad file is rejected and the old
one kept.

## Behaviour

- **Accepting.** The message is on disk before CTFd gets its `250`, so a restart loses
  nothing. If the spool is full CTFd gets a `452`.
- **Limits.** Counted in recipients, per UTC calendar window, and saved in `state.json`
  so they survive restarts. A relay that cannot take a message without passing a limit
  is skipped. The count is the relay's own tally of what it sent: mail sent through the
  same account some other way is not seen.
- **Failover.** A connection error, timeout, `4xx`, or a `5xx` that mentions a quota
  puts the relay in cooldown: `min_delay`, doubling per consecutive failure up to
  `max_delay` (at least 15 minutes for quota errors). A login failure is 1 hour. A
  success clears it. A permanent `5xx` about the message itself (bad recipient) tries
  the next relay without penalising this one.
- **Queueing.** If nothing can take a message it waits and is retried (when a limit
  window rolls over, or a cooldown ends). It is dropped, with an error in the log, after
  `max_age_hours`, or at once if every relay refuses it permanently. No bounce is sent.
- **Not done:** inbound TLS (keep it on the private network), per-recipient splitting
  across relays, or reading limits back from the providers.

## Test

`python3 tests/smtp_relay.py` runs it against fake upstream servers.
