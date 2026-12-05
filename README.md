# EditaCTF

Terminal-themed web UI for [CTFd](https://github.com/CTFd/CTFd) 3.8.9, plus per-connection
challenge containers (nsjail, with x86-64 binaries under QEMU on aarch64 hosts).

Made by EditaCTF :)

## Layout

| Path | Contents |
|---|---|
| `app/`, `lib/` | Static UI. It calls CTFd from the browser, so both must share one origin. |
| `infra/` | nsjail base image, challenge Compose file and websocket router |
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

## Challenges

Manage them in CTFd. The UI reads these tags:

| Tag | Meaning |
|---|---|
| `slug:<name>` | ID used in terminal commands; the numeric CTFd ID otherwise |
| `difficulty:<level>` | Shown in listings |
| `daily` | Also listed under `/daily` |

Run CTFd in teams mode. For container challenges, put the connection command in
`connection_info`.

## Tests

```sh
pnpm test                    # command line parsing
pnpm test:ui                 # browser smoke test of the built site; needs chromium
bash tests/ctfd_phase0.sh    # throwaway CTFd with Podman; also runs the client checks
```
