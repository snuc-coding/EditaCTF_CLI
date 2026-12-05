# EditaCTF

Terminal-themed web UI for [CTFd](https://github.com/CTFd/CTFd) 3.8.9, plus per-connection
challenge containers (nsjail, with x86-64 binaries under QEMU on aarch64 hosts).

Made by EditaCTF :)

## Layout

| Path | Contents |
|---|---|
| `app/`, `lib/` | Static UI. It calls CTFd from the browser, so both must share one origin. |
| `infra/` | Compose stack: nginx, CTFd, database, nsjail base image and challenges |
| `challenges/ret2win/` | Example container challenge (dummy flag) |
| `tests/` | See below |

## Build

```sh
pnpm install
pnpm build       # static site in out/ (index.html, assets/, and everything in public/)
pnpm typecheck   # the build itself does not check types
```

## Dependencies

Kept deliberately small: React, `cmd-ts` and `table` at runtime; esbuild, Tailwind (via
PostCSS) and TypeScript to build. Versions are pinned, dependency install scripts are
disabled, and releases must be a week old before pnpm will resolve them
(`pnpm-workspace.yaml`).

## Deploy (aarch64, rootless Podman)

```sh
pnpm install && pnpm build
podman build -t ctf-nsjail-base infra/nsjail-base
cp infra/env.example infra/.env          # set the hostname and secrets
podman-compose -f infra/compose.yml -f infra/compose.example.yml up -d --build   # with the sample challenge
```

nginx listens on `127.0.0.1:18081` over plain HTTP and expects TLS to end in front of it.

- **Finish CTFd's `/setup` before exposing the site**, or the first visitor becomes admin.
- **Client addresses.** Rate and connection limits are per address. Only peers listed in
  `infra/trusted-proxies.conf` (Cloudflare by default) may set it. Behind a proxy on the
  same host, Podman shows every request as coming from the container network, so all
  players would share one limit. Point `TRUSTED_PROXIES` at a file such as

  ```
  set_real_ip_from 10.89.0.0/16;   # your Podman network range
  real_ip_header CF-Connecting-IP;
  ```

  and make that proxy overwrite `CF-Connecting-IP` with the real player address.
- Rootless containers stop at logout unless lingering is enabled for the user.

### NixOS

`nix/package.nix` builds the UI and bundles the deploy files. A host module (kept with
the host configuration) runs the stack as a rootless Podman service behind the host's
nginx. After changing `pnpm-lock.yaml`, update the dependency hash in that file.

## Challenges

The stock CTFd pages stay available (`/challenges`, `/admin`, ...), with its home page at
`/ctfd`.

Manage challenges in CTFd. The UI reads these tags:

| Tag | Meaning |
|---|---|
| `slug:<name>` | ID used in terminal commands; the numeric CTFd ID otherwise |
| `difficulty:<level>` | Shown in listings |
| `daily` | Also listed under `/daily` |

Run CTFd in teams mode. For container challenges, put the connection command in
`connection_info`:

```
websocat --binary --ping-interval 30 wss://<site>/pwn/<slug>
```

## Tests

```sh
pnpm test                    # command line parsing
pnpm test:ui                 # browser smoke test of the built site; needs chromium
bash tests/ctfd_phase0.sh    # throwaway CTFd with Podman; also runs the client checks
bash tests/e2e.sh            # whole compose stack, browser and exploit included (aarch64)
```
