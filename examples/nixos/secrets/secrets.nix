# Recipients for the `agenix` CLI; not imported by the flake.
#   cd examples/nixos/secrets && agenix -e ctf-env.age
let
  # your own key, for editing
  admin = "ssh-ed25519 AAAA... you@laptop";
  # the host's key: `ssh-keyscan <host>` or /etc/ssh/ssh_host_ed25519_key.pub
  ctf = "ssh-ed25519 AAAA... root@ctf";
in {
  "ctf-env.age".publicKeys = [admin ctf];
  "cloudflare-dns-token.age".publicKeys = [admin ctf];
}
