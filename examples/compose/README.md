# Docker Compose deployment

The stack on any host with Docker (Compose v2): Linux, or macOS and Windows through Docker
Desktop. [`../nixos`](../nixos) is the NixOS equivalent, and the main README covers
rootless Podman. This adds to `infra/compose.yml`: Caddy for HTTPS with an automatic
certificate, and a sample container challenge set up for Docker.

> **Not tested on Docker Engine.** Written against the Compose spec and checked with
> `podman-compose config`; the platform itself runs under Podman. The part most likely to
> need a tweak is the challenge containers' cgroup handling (below).

## Needs

- Docker with Compose v2, a public DNS name pointing at the host, ports 80 and 443 open
  (Caddy gets its certificate over them).
- Node and pnpm, to build the UI once: `pnpm install && pnpm build`.
- For challenges, a Linux host (or Docker Desktop's VM) with **cgroup v2**.

## Deploy

From the repo root:

```sh
pnpm install && pnpm build

# base image for container challenges; the architecture picks the websocat binary:
# x86_64, or aarch64 (Apple Silicon reports arm64: use aarch64)
docker build --build-arg WEBSOCAT_ARCH=x86_64 -t localhost/ctf-nsjail-base infra/nsjail-base

cp examples/compose/env.example infra/.env     # set SITE_HOST, DB_PASSWORD, SECRET_KEY
docker compose -f infra/compose.yml -f examples/compose/compose.yml up -d --build
```

**Finish CTFd's `/setup` straight away**, or the first visitor becomes admin. To do it
before exposing the site, start only the platform and use its local port:
`docker compose -f infra/compose.yml up -d`, open `http://127.0.0.1:18081/setup`, choose
teams mode, then bring up the full stack as above.

To try it on one machine, set `SITE_HOST=localhost`: Caddy issues a certificate from its
own CA, which your browser will warn about.

## Mail

Add the failover relay with a third file, after creating `infra/smtp-relay/relays.json`
and the variables in `env.example`:

```sh
docker compose -f infra/compose.yml -f examples/compose/compose.yml -f infra/compose.smtp-relay.yml up -d --build
```

## Your own challenges

Copy the `chal-ret2win` service in `compose.yml` for each challenge: the service name is
`chal-<slug>`, the directory has a Dockerfile `FROM localhost/ctf-nsjail-base`, and
players reach it at `wss://<host>/pwn/<slug>`.

## Things to know

- **Challenge cgroups.** nsjail limits each connection with cgroup v2, which Docker mounts
  read-only inside containers. The challenge service remounts it read-write at start
  (it holds `SYS_ADMIN` for that and for nsjail). If a challenge exits at once with
  `Read-only file system` or a mount error, the host is on cgroup v1 or forbids the
  remount; check `docker logs`. `privileged: true` would work around it but removes the
  container's isolation, so prefer fixing the host.
- **Challenge isolation.** The challenge network is internal (no route out), but with
  rootful or single-user Docker an escaped challenge reaches the whole stack. For a real
  event, run challenges on a separate machine or under a separate rootless daemon, using
  `infra/compose.challenges.yml`, and point the front proxy's `/pwn/` there. If
  `10.213.37.0/24` is taken, set `CHALLENGE_SUBNET` and
  `CHALLENGE_GATEWAY` (its first address) in `infra/.env`.
- **Player addresses.** Rate limits are per address, taken from Caddy. Docker Desktop
  (macOS, Windows) hides the real address behind its VM, so everyone shares one limit
  there: fine for trying it out, not for an event.
- **The platform's own port** `127.0.0.1:18081` (plain HTTP) stays published to the host
  only; leave it that way.
- Updating: `git pull && pnpm build`, then the same `up -d --build`.
