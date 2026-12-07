# Everything host-specific. Replace the hardware section with the output of
# `nixos-generate-config`, and the placeholder names and addresses with your own.
{
  config,
  inputs,
  ...
}: {
  # ---- hardware and base system (placeholders) ----------------------------------------
  boot.loader.grub.device = "/dev/sda";
  fileSystems."/" = {
    device = "/dev/disk/by-label/nixos";
    fsType = "ext4";
  };
  networking.hostName = "ctf";
  networking.firewall.allowedTCPPorts = [80 443];
  services.openssh.enable = true;
  users.users.root.openssh.authorizedKeys.keys = ["ssh-ed25519 AAAA... you@laptop"];
  system.stateVersion = "25.11";

  # ---- secrets ------------------------------------------------------------------------
  # Decrypted at boot with the host's SSH key, into /run/agenix/<name> (root only).
  age.identityPaths = ["/etc/ssh/ssh_host_ed25519_key"];
  age.secrets = {
    # DB_PASSWORD=, SECRET_KEY= and one RELAY_<NAME>_PASSWORD= per mail relay
    ctf-env.file = ./secrets/ctf-env.age;
    # the bare Cloudflare API token (Zone:DNS:Edit) for the certificate
    cloudflare-dns-token.file = ./secrets/cloudflare-dns-token.age;
  };

  # ---- the CTF ------------------------------------------------------------------------
  # The module needs the host's nginx; it adds the virtual host and certificate itself.
  services.nginx.enable = true;

  custom.ctf = {
    src = inputs.editactf; # the tree the module was imported from
    host = "ctf.example.org";
    environmentFile = config.age.secrets.ctf-env.path;
    acme = {
      email = "admin@example.org";
      cloudflareTokenFile = config.age.secrets.cloudflare-dns-token.path;
    };

    # First deploy only: closes the public site so you can finish CTFd's /setup through
    # `ssh -L 18081:127.0.0.1:18081 <host>`; then set it back to false and redeploy.
    setup.enable = false;

    # Outgoing mail (verification, password resets) through the failover relay.
    # Delete this block to run without mail.
    mail = {
      enable = true;
      from = "ctf@example.org";
      relays = [
        {
          name = "primary";
          host = "smtp.provider-one.example";
          username = "apikey";
          passwordEnv = "RELAY_PRIMARY_PASSWORD";
          limits = {
            perDay = 300;
            perMonth = 9000;
          };
        }
        {
          name = "backup";
          host = "smtp.provider-two.example";
          security = "ssl";
          username = "ctf@example.org";
          passwordEnv = "RELAY_BACKUP_PASSWORD";
          limits.perDay = 500;
        }
      ];
    };

    # Container challenges: slug -> directory with a Dockerfile FROM localhost/ctf-nsjail-base.
    # Reachable at wss://<host>/pwn/<slug>.
    challenges.ret2win = "${inputs.editactf}/challenges/ret2win";
    # Recommended: challenges run as their own user, so escaping one does not reach CTFd,
    # its database or the secrets above.
    challengeUser.enable = true;
  };
}
