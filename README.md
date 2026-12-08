# EditaCTF

Terminal-themed web UI for [CTFd](https://github.com/CTFd/CTFd) 3.8.9, plus per-connection
challenge containers (nsjail, with x86-64 binaries under QEMU on aarch64 hosts).

Made and maintained by Team Edita @ The SNUC Coding Club

## Layout

| Path | Contents |
|---|---|
| `app/`, `lib/` | Static UI. It calls CTFd from the browser, so both must share one origin. |
| `infra/` | Compose stack: nginx, CTFd, database, nsjail base image and challenges |
| `themes/` | Colour themes: base16 schemes, see its README. Players switch with `theme` |
| `challenges/`, `tools/` | Dummy challenges, and the script that loads them into CTFd |
| `tests/` | See below |

## Build

`nix develop` opens a shell with Node, pnpm and the test tools (Podman comes from the
host). Without Nix, install them yourself.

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
- **Rate limits.** CTFd's per-address limits (login, registration, password reset) are off,
  so players behind one address do not block each other. Limit those paths in front of the
  site (for example a Cloudflare rate limiting rule) and keep the origin reachable only
  through it, or set `CTFD_IP_RATE_LIMITS=on` in `infra/.env`.
- **Client addresses.** CTFd's logs and limits use the player's address. Only peers listed in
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

`nix/package.nix` builds the UI and bundles the deploy files, and `nix/module.nix` is a
NixOS module that runs the stack as a rootless Podman service behind the host's nginx,
with a Cloudflare DNS-01 certificate. Import it from the host configuration, for example
with this repo as a tack pin (a flake input works too: `nixosModules.default`):

```nix
imports = ["${inputs.editactf}/nix/module.nix"];

custom.ctf = {
  src = inputs.editactf;
  host = "ctf.example.org";
  environmentFile = "/run/secrets/ctf-env";   # DB_PASSWORD=..., SECRET_KEY=...
  acme = {
    email = "admin@example.org";
    cloudflareTokenFile = "/run/secrets/cloudflare-dns-token";   # bare API token
  };
  challenges.ret2win = "${inputs.editactf}/challenges/ret2win";   # reachable at /pwn/ret2win
  challengeUser.enable = true;   # recommended, see below
};
```

Outgoing mail (CTFd verification and password-reset emails) goes through the failover relay
in `infra/smtp-relay`; on NixOS it is one option block, with each relay's password named
by a variable in `environmentFile`:

```nix
custom.ctf.mail = {
  enable = true;
  from = "ctf@example.org";   # an address every relay may send as
  relays = [
    { name = "primary"; host = "smtp.one.example"; username = "apikey";
      passwordEnv = "RELAY_PRIMARY_PASSWORD"; limits = { perDay = 300; perMonth = 9000; }; }
    { name = "backup"; host = "smtp.two.example"; security = "ssl"; username = "ctf";
      passwordEnv = "RELAY_BACKUP_PASSWORD"; limits.perDay = 500; }
  ];
};
```

See `infra/smtp-relay/README.md` for what it does and how to check its status.

The site answers only Cloudflare, so its DNS record must be proxied; otherwise set
`custom.ctf.cloudflareOnly = false`, which also turns CTFd's per-address limits back on.

The host needs `services.nginx` enabled. After changing `pnpm-lock.yaml`, update the
dependency hash in `nix/package.nix`.

**First deploy.** CTFd gives admin to whoever completes `/setup`, so set
`custom.ctf.setup.enable = true` for the first run. That takes the public site down (503)
and lets the stack answer to `localhost`, so only someone who can forward the port gets in:

```sh
ssh -L 18081:127.0.0.1:18081 <host>     # then open http://localhost:18081/setup
```

Finish the form (choose teams mode), then turn the option off again.

## Challenge isolation

Players run code in the container challenges. Each connection gets an nsjail jail, and the
containers' network has no route out.

Jails have a syscall filter by default (`infra/nsjail-base/nsjail.cfg`). **A challenge that
involves privilege escalation (a setuid or setgid binary) must disable it**, because nsjail
sets `no_new_privs` whenever a filter is loaded. In that challenge's Dockerfile:

```dockerfile
RUN sed -i '/^seccomp_string:/d' /etc/nsjail.cfg
```

Players of such a challenge can reach much more of the kernel (they can create user
namespaces), so disable it only where needed. `challenges/shell-game` is an example.

**Recommended:** run them as a different user from the platform, so that escaping one does
not reach CTFd, its database or its secrets. On NixOS set
`custom.ctf.challengeUser.enable = true`. Elsewhere, run `infra/compose.challenges.yml`
plus your challenge services as a second rootless Podman user, and point the front proxy's
`/pwn/` at its port (`127.0.0.1:18082`). The gateway cannot reach CTFd, so that proxy must
first ask the platform's `/plugins/pwnauth` (with the player's `Cookie` and `Authorization`,
and `Content-Type: application/json`), refuse anything but 204, and pass on the
`X-Ctf-User` it returns, as `nix/module.nix` does with `auth_request`. The kernel is still shared; use a separate machine
if that matters.

## Challenges

The stock CTFd pages stay available (`/challenges`, `/admin`, ...), with its home page at
`/ctfd`.

Manage challenges in CTFd. The UI reads these tags:

| Tag | Meaning |
|---|---|
| `slug:<name>` | ID used in terminal commands; the numeric CTFd ID otherwise |
| `difficulty:<level>` | Shown in listings |

Notifications sent from CTFd's admin panel are listed by `news`, as plain text. The
notification type decides what else happens: a toast shows a toast, an alert opens a pop-up
that has to be acknowledged (several queue up, oldest first), and a background one only
raises the unread count. If sound is ticked, one tab also plays a short chime, once the
page has been clicked or typed in (browsers block sound before that).

Logged-in players get them at once over CTFd's event stream, with one connection shared by
all their tabs; guests poll every 30 seconds. CTFd sends the type only over that stream and
does not store it (nor the sound setting), so guests, and players who had no tab open at
the time, get a silent toast whatever was chosen.

Run CTFd in teams mode. For container challenges, put the connection command in
`connection_info`:

```
websocat --binary --ping-interval 30 -H="Authorization: Token $CTFD_TOKEN" wss://<site>/pwn/<slug>
```

Connecting needs a login: the terminal uses the browser session, and other tools send an
access token, which players create at `/settings`. Each user may hold 5 connections per
challenge.

Players can also run `challenge <id> -c` to talk to the container from the terminal itself:
each line they type is sent to it, and Ctrl-C or Ctrl-D disconnects. Shift-Enter (or the
"Send bytes" button) sends the input as raw bytes without a newline, with `\xNN`, `\n`,
`\r`, `\t`, `\0` and `\\` escapes. Output is shown as text; scripted exploits still need
`websocat`. The command finds the container from the
`/pwn/<slug>` in `connection_info`.

### Old (pre-CTFd) challenge files

The original Supabase-backed platform served challenge downloads straight out of
`public/<date>/`. Those directories were removed from the tree once CTFd took over file
hosting, but they're still in history on `main` (as of commit `23ee7d3`) for migrating
their content into CTFd. Pull one back with:

```sh
git show main:public/oct-22/chall > chall
# or restore a whole directory
git checkout main -- public/oct-22
```

## Dummy challenges

`challenges/*` holds six throwaway challenges for testing a deployment. Their flags are
public, so remove them before a real event.

| Slug | Kind |
|---|---|
| `sanity-check` | flag in the description |
| `xor-warmup` | crypto, download |
| `password-check` | reversing, download |
| `gatekeeper` | pwn, container: overflow into a variable |
| `ret2win` | pwn, container: overwrite the return address |
| `shell-game` | misc, container: a shell, where only the target may read the flag |

```sh
tools/build-challenges.sh     # only after changing a .c file; commit the dist/ output
python3 tools/seed.py --url https://<site> --token-file <admin token file>      # add them
python3 tools/seed.py --url https://<site> --token-file <file> --remove         # remove them
python3 tests/player.py --url https://<site>   # solve them as a new player (needs websocat)
```

The container ones also have to be running on the host.

## Tests

CI (`.github/workflows/ci.yml`) lints, type checks, tests, builds and packages every push;
the full-stack tests run there only when started by hand.

```sh
pnpm lint                    # biome, ruff, shellcheck, alejandra
pnpm test                    # command line parsing
pnpm test:ui                 # browser smoke test of the built site; needs chromium
bash tests/ctfd_phase0.sh    # throwaway CTFd with Podman; also runs the client checks
bash tests/e2e.sh            # whole compose stack, browser and exploit included
bash tests/challenges.sh     # seed and solve every dummy challenge on a fresh stack
```

## License

[MIT](LICENSE). The schemes in `themes/` copied from tinted-theming keep their own MIT
notice, `themes/LICENSE.tinted-theming`.
