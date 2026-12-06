# NixOS module: runs the stack behind the host's nginx, with a Cloudflare DNS-01 cert.
# The Cloudflare record is orange-cloud (proxied); set SSL/TLS mode to "Full (strict)".
#
#   https://<host>             terminal UI and CTFd (one origin)
#   wss://<host>/pwn/<slug>    per-connection challenge containers
#
# The stack (nginx, CTFd, MariaDB, Redis, challenges) is this repo's compose file, run
# by rootless podman as a dedicated user; the host nginx only forwards to it.
#
# Import it from a host configuration (the repo itself, as a tack pin or a flake input):
#
#   imports = ["${inputs.editactf}/nix/module.nix"];
#
#   custom.ctf = {
#     src = inputs.editactf;                       # see below
#     host = "ctf.example.org";
#     environmentFile = "/run/secrets/ctf-env";    # DB_PASSWORD=..., SECRET_KEY=...
#     acme = {
#       email = "admin@example.org";
#       cloudflareTokenFile = "/run/secrets/cloudflare-dns-token";   # bare API token
#     };
#   };
#
# `src` is the tree to build and the one challenge paths are taken from. Set it to what
# was imported (as above): left alone it defaults to the tree this file is in, which
# nix copies into the store a second time when that tree is already there. A local
# path copies the whole directory, ignored files such as .env included, into the
# world-readable nix store; point it only at a clean export.
#
# First deploy: CTFd gives admin to whoever completes /setup, so the public site never
# serves it. To run it,
#
#   custom.ctf.setup.enable = true;
#
# which takes the public site down (503) and lets the stack's own nginx answer to
# localhost, so only someone who can forward the port gets in:
#
#   ssh -L 18081:127.0.0.1:18081 <host>     then open http://localhost:18081/setup
#
# Finish the form (choose teams mode), then flip it back.
#
# Container challenges live anywhere; each is a directory with a Dockerfile built
# FROM localhost/ctf-nsjail-base:
#
#   custom.ctf.challenges.ret2win = "${config.custom.ctf.src}/challenges/ret2win";
#
# and is reachable at wss://<host>/pwn/ret2win.
#
# The host needs services.nginx enabled; the ACME terms are accepted here.
#
# Logs: journalctl -u editactf ; sudo -u editactf podman logs editactf_ctfd_1
{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.custom.ctf;

  siteHost = cfg.host;
  port = 18081; # the stack's nginx, bound locally only

  user = "editactf";
  uid = 2800; # fixed so the unit can name the user manager and runtime directory
  home = "/var/lib/${user}";

  package = pkgs.callPackage "${cfg.src}/nix/package.nix" {};

  # https://www.cloudflare.com/ips/
  cloudflareRanges = [
    "173.245.48.0/20"
    "103.21.244.0/22"
    "103.22.200.0/22"
    "103.31.4.0/22"
    "141.101.64.0/18"
    "108.162.192.0/18"
    "190.93.240.0/20"
    "188.114.96.0/20"
    "197.234.240.0/22"
    "198.41.128.0/17"
    "162.158.0.0/15"
    "104.16.0.0/13"
    "104.24.0.0/14"
    "172.64.0.0/13"
    "131.0.72.0/22"
    "2400:cb00::/32"
    "2606:4700::/32"
    "2803:f800::/32"
    "2405:b500::/32"
    "2405:8100::/32"
    "2a06:98c0::/29"
    "2c0f:f248::/32"
  ];

  # Trust CF-Connecting-IP only from Cloudflare, then overwrite it with the result,
  # so the stack always receives an address the visitor could not choose.
  clientAddress = ''
    ${lib.concatMapStrings (range: "set_real_ip_from ${range};\n") cloudflareRanges}
    real_ip_header CF-Connecting-IP;
  '';
  forwardAddress = "proxy_set_header CF-Connecting-IP $remote_addr;\n";

  # The stack only listens on localhost, so its peer is always this host, seen as an
  # address on podman's private network.
  trustedProxies = pkgs.writeText "editactf-trusted-proxies.conf" ''
    set_real_ip_from 10.0.0.0/8;
    real_ip_header CF-Connecting-IP;
  '';

  challengeFile = pkgs.writeText "editactf-challenges.json" (builtins.toJSON {
    services = lib.mapAttrs' (slug: _:
      lib.nameValuePair "chal-${slug}" {
        image = "localhost/chal-${slug}";
        restart = "unless-stopped";
        read_only = true;
        cap_add = ["SYS_ADMIN"];
        security_opt = ["seccomp=unconfined" "unmask=/sys/fs/cgroup"];
        mem_limit = "4g";
        pids_limit = 1024;
        cpus = 2;
        networks = ["challenges"];
      })
    cfg.challenges;
  });

  compose = lib.concatStringsSep " " ([
      "podman-compose -p ${user}"
      "-f ${package}/infra/compose.yml"
    ]
    ++ lib.optional (cfg.challenges != {}) "-f ${home}/challenges.json");

  # in setup mode the stack also answers to the names a forwarded port is reached by
  stackHosts = [siteHost] ++ lib.optionals cfg.setup.enable ["localhost" "127.0.0.1"];

  start = pkgs.writeShellScript "editactf-start" ''
    set -eu
    podman build --build-arg WEBSOCAT_ARCH=${pkgs.stdenv.hostPlatform.uname.processor} \
      -t ctf-nsjail-base ${package}/infra/nsjail-base
    ${lib.concatStrings (lib.mapAttrsToList (slug: source: ''
        podman build -t localhost/chal-${slug} ${source}
      '')
      cfg.challenges)}
    # relative paths in compose files resolve against the first file's directory
    install -m 600 ${challengeFile} ${home}/challenges.json
    ${compose} up -d
  '';

  stop = pkgs.writeShellScript "editactf-stop" ''
    ${compose} down
  '';
in {
  options.custom.ctf = {
    host = lib.mkOption {
      type = lib.types.str;
      example = "ctf.example.org";
      description = "Public host name of the site";
    };
    src = lib.mkOption {
      type = lib.types.path;
      default = ../.;
      defaultText = lib.literalExpression "the tree this module is in";
      description = "EditaCTF source tree";
    };
    challenges = lib.mkOption {
      type = lib.types.attrsOf lib.types.path;
      default = {};
      description = "Container challenges: slug to build directory";
    };
    environmentFile = lib.mkOption {
      type = lib.types.str;
      description = "File with DB_PASSWORD=... and SECRET_KEY=..., read by systemd as root";
    };
    acme = {
      email = lib.mkOption {
        type = lib.types.str;
        description = "Contact address for the certificate";
      };
      cloudflareTokenFile = lib.mkOption {
        type = lib.types.str;
        description = "File with a bare Cloudflare API token (Zone:DNS:Edit) for the DNS-01 challenge";
      };
    };
    setup.enable = lib.mkEnableOption "first-run setup mode: the public site is closed and CTFd is reachable only through a forwarded port";
  };

  config = {
    assertions = [
      {
        assertion = lib.all (slug: builtins.match "[a-z0-9-]+" slug != null) (lib.attrNames cfg.challenges);
        message = "custom.ctf.challenges: slugs may only contain a-z, 0-9 and '-'";
      }
    ];

    virtualisation.podman.enable = true;

    users.groups.${user}.gid = uid;
    users.users.${user} = {
      isSystemUser = true;
      inherit uid home;
      group = user;
      createHome = true;
      # rootless podman: subordinate ids, and a user manager that runs without a login
      autoSubUidGidRange = true;
      linger = true;
      shell = pkgs.bashInteractive;
    };

    systemd.services.editactf = {
      description = "EditaCTF stack (rootless podman)";
      wantedBy = ["multi-user.target"];
      requires = ["user@${toString uid}.service"];
      after = ["user@${toString uid}.service" "network-online.target"];
      wants = ["network-online.target"];
      # newuidmap and newgidmap are setuid wrappers
      path = ["/run/wrappers" config.virtualisation.podman.package pkgs.podman-compose pkgs.coreutils];
      environment = {
        HOME = home;
        XDG_RUNTIME_DIR = "/run/user/${toString uid}";
        DBUS_SESSION_BUS_ADDRESS = "unix:path=/run/user/${toString uid}/bus";
        SITE_HOST = lib.concatStringsSep " " stackHosts;
        HTTP_BIND = "127.0.0.1:${toString port}";
        SITE_DIR = "${package}/site";
        TRUSTED_PROXIES = "${trustedProxies}";
      };
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        User = user;
        Group = user;
        WorkingDirectory = home;
        # read by systemd as root, so the secret needn't be readable by the user
        EnvironmentFile = cfg.environmentFile;
        ExecStart = start;
        ExecStop = stop;
        # the first start pulls images and compiles nsjail
        TimeoutStartSec = "30min";
        Restart = "on-failure";
        RestartSec = "30s";
      };
    };

    security.acme = {
      acceptTerms = true;
      defaults.email = cfg.acme.email;
      certs.${siteHost} = {
        dnsResolver = "1.1.1.1:53";
        dnsProvider = "cloudflare";
        credentialFiles.CLOUDFLARE_DNS_API_TOKEN_FILE = cfg.acme.cloudflareTokenFile;
        group = config.services.nginx.group;
      };
    };

    services.nginx.virtualHosts.${siteHost} = {
      useACMEHost = siteHost;
      forceSSL = true;
      extraConfig = ''
        ${clientAddress}
        # challenge file uploads from the CTFd admin panel
        client_max_body_size 100m;
      '';
      locations =
        if cfg.setup.enable
        # nothing is proxied: whoever completes /setup becomes admin
        then {"/".return = "503";}
        else {
          "/" = {
            proxyPass = "http://127.0.0.1:${toString port}";
            extraConfig = ''
              ${forwardAddress}
              proxy_buffering off;
            '';
          };
          # challenge websockets; the stack's nginx isolates them from the site
          "^~ /pwn/" = {
            proxyPass = "http://127.0.0.1:${toString port}";
            proxyWebsockets = true;
            extraConfig = ''
              ${forwardAddress}
              proxy_read_timeout 360s;
            '';
          };
          "^~ /setup".return = "403";
        };
    };
  };
}
