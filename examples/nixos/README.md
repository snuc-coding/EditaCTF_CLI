# Reference NixOS deployment

A complete single-host flake: EditaCTF as an input, agenix for secrets, no tack. Copy
this directory into your own configuration repository, or deploy it as is.

| File | Purpose |
|---|---|
| `flake.nix` | Inputs (nixpkgs, agenix, this repo) and the `ctf` host |
| `configuration.nix` | The host: hardware placeholders, secrets, and `custom.ctf` |
| `secrets/secrets.nix` | Who may decrypt which secret (for the `agenix` CLI) |

## Set up

1. Put your key and the host's SSH public key into `secrets/secrets.nix`.
2. Create the secrets (this opens `$EDITOR`):

   ```sh
   cd secrets
   agenix -e ctf-env.age               # see below
   agenix -e cloudflare-dns-token.age  # the bare token, nothing else
   ```

   `ctf-env.age` is a list of `NAME=value` lines:

   ```
   DB_PASSWORD=<openssl rand -hex 32>
   SECRET_KEY=<openssl rand -hex 32>
   RELAY_PRIMARY_PASSWORD=<from the provider>
   RELAY_BACKUP_PASSWORD=<from the provider>
   ```

   The relay variables must match `passwordEnv` in `configuration.nix`. Without a mail
   block, only the first two are needed.
3. Fill in `configuration.nix` (host name, addresses, hardware section).
4. Deploy: `nixos-rebuild switch --flake .#ctf --target-host root@<host>`.

## First deploy

Set `custom.ctf.setup.enable = true` for the first run: the public site returns 503 and
CTFd's `/setup` is reachable only through a forwarded port, so a stranger cannot claim
admin. Finish it, choose teams mode, then set it back to `false` and redeploy.

## Challenge isolation

`configuration.nix` sets `custom.ctf.challengeUser.enable`, which is recommended: players
run code in the challenge containers, and this keeps them under a different user from CTFd,
its database and the secrets.

## Updating

```sh
nix flake update editactf    # or pin a commit in flake.nix
nixos-rebuild switch --flake .#ctf --target-host root@<host>
```

## Check it evaluates

```sh
nix flake check --no-build    # needs the two .age files to exist
```
