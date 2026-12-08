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
# Recommended: run the challenges as their own user,
#
#   custom.ctf.challengeUser.enable = true;
#
# Players run code in these containers. By default they are rootless podman containers of
# the same user as the platform, so an escape would control CTFd, its database and its
# secrets. With this option they, and a small nginx that serves /pwn/, belong to a second
# user with its own podman, and none of those. It is not a VM: the kernel is still shared,
# and the second user can still use the host's network.
#
# Logs: sudo -u editactf-chal podman logs editactf-chal_chal-ret2win_1
#
# Mail (CTFd's verification and password-reset emails) goes through infra/smtp-relay,
# which fails over between upstream relays and tracks their sending limits. Passwords
# stay out of the nix store: each relay names a variable in environmentFile.
#
#   custom.ctf.mail = {
#     enable = true;
#     from = "ctf@example.org";    # an address every relay may send as
#     relays = [
#       {name = "primary"; host = "smtp.one.example"; username = "apikey";
#        passwordEnv = "RELAY_PRIMARY_PASSWORD"; limits = {perDay = 300; perMonth = 9000;};}
#       {name = "backup"; host = "smtp.two.example"; security = "ssl"; username = "ctf";
#        passwordEnv = "RELAY_BACKUP_PASSWORD"; limits.perDay = 500;}
#     ];
#   };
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

  split = cfg.challengeUser.enable && cfg.challenges != {};
  chalUser = "${user}-chal";
  chalUid = 2801;
  chalHome = "/var/lib/${chalUser}";
  gatewayPort = 18082; # the challenge gateway, bound locally only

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

  mail = cfg.mail;
  passwordVars = lib.unique (lib.filter (v: v != null) (map (r: r.passwordEnv) mail.relays));

  relayConfig = pkgs.writeText "editactf-smtp-relays.json" (builtins.toJSON ({
      relays = map (r:
        lib.filterAttrs (_: v: v != null) {
          inherit (r) name host port security username sender timeout;
          password_env = r.passwordEnv;
          tls_verify = r.tlsVerify;
          limits = lib.filterAttrs (_: v: v != null) {
            per_minute = r.limits.perMinute;
            per_hour = r.limits.perHour;
            per_day = r.limits.perDay;
            per_month = r.limits.perMonth;
          };
        })
      mail.relays;
    }
    // mail.settings));

  mailFile = pkgs.writeText "editactf-mail.json" (builtins.toJSON {
    services = {
      smtp-relay = {
        image = "localhost/smtp-relay";
        restart = "unless-stopped";
        read_only = true;
        cap_drop = ["ALL"];
        environment =
          {RELAY_CONFIG = "/etc/smtp-relay/relays.json";}
          # compose substitutes these from the unit's environment (environmentFile)
          // lib.genAttrs passwordVars (v: "\${${v}:-}");
        volumes = [
          "${relayConfig}:/etc/smtp-relay/relays.json:ro"
          "smtp-relay-state:/var/lib/smtp-relay"
        ];
        networks = ["front"];
      };
      ctfd.environment = {
        MAIL_SERVER = "smtp-relay";
        MAIL_PORT = "2525";
        MAILFROM_ADDR = mail.from;
      };
    };
    volumes.smtp-relay-state = {};
  });

  compose = lib.concatStringsSep " " ([
      "podman-compose -p ${user}"
      "-f ${package}/infra/compose.yml"
    ]
    ++ lib.optional (cfg.challenges != {} && !split) "-f ${home}/challenges.json"
    ++ lib.optional mail.enable "-f ${home}/mail.json");

  chalCompose = lib.concatStringsSep " " [
    "podman-compose -p ${chalUser}"
    "-f ${package}/infra/compose.challenges.yml"
    "-f ${chalHome}/challenges.json"
  ];

  buildChallenges = ''
    podman build --build-arg WEBSOCAT_ARCH=${pkgs.stdenv.hostPlatform.uname.processor} \
      -t ctf-nsjail-base ${package}/infra/nsjail-base
    ${lib.concatStrings (lib.mapAttrsToList (slug: source: ''
        podman build -t localhost/chal-${slug} ${source}
      '')
      cfg.challenges)}
  '';

  # a rootless podman user: subordinate ids, and a user manager that runs without a login
  podmanUser = id: dir: {
    isSystemUser = true;
    uid = id;
    home = dir;
    createHome = true;
    autoSubUidGidRange = true;
    linger = true;
    shell = pkgs.bashInteractive;
  };

  podmanService = name: id: dir: {
    wantedBy = ["multi-user.target"];
    requires = ["user@${toString id}.service"];
    after = ["user@${toString id}.service" "network-online.target"];
    wants = ["network-online.target"];
    # newuidmap and newgidmap are setuid wrappers
    path = ["/run/wrappers" config.virtualisation.podman.package pkgs.podman-compose pkgs.coreutils];
    environment = {
      HOME = dir;
      XDG_RUNTIME_DIR = "/run/user/${toString id}";
      DBUS_SESSION_BUS_ADDRESS = "unix:path=/run/user/${toString id}/bus";
      TRUSTED_PROXIES = "${trustedProxies}";
      CTFD_IP_RATE_LIMITS =
        if cfg.cloudflareOnly
        then "off"
        else "on";
    };
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      User = name;
      Group = name;
      WorkingDirectory = dir;
      # the first start pulls images and compiles nsjail
      TimeoutStartSec = "30min";
      Restart = "on-failure";
      RestartSec = "30s";
    };
  };

  # in setup mode the stack also answers to the names a forwarded port is reached by
  stackHosts = [siteHost] ++ lib.optionals cfg.setup.enable ["localhost" "127.0.0.1"];

  start = pkgs.writeShellScript "editactf-start" ''
    set -eu
    ${lib.optionalString (!split) buildChallenges}
    ${lib.optionalString mail.enable ''
      podman build -t localhost/smtp-relay ${package}/infra/smtp-relay
      install -m 600 ${mailFile} ${home}/mail.json
    ''}
    # relative paths in compose files resolve against the first file's directory
    install -m 600 ${challengeFile} ${home}/challenges.json
    ${compose} up -d
  '';

  stop = pkgs.writeShellScript "editactf-stop" ''
    ${compose} down
  '';

  chalStart = pkgs.writeShellScript "editactf-chal-start" ''
    set -eu
    ${buildChallenges}
    install -m 600 ${challengeFile} ${chalHome}/challenges.json
    ${chalCompose} up -d
  '';

  chalStop = pkgs.writeShellScript "editactf-chal-stop" ''
    ${chalCompose} down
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
    cloudflareOnly = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Answer only connections from Cloudflare, and leave per-address rate limits to it. Turn off if the DNS record is not proxied.";
    };
    challengeUser.enable = lib.mkEnableOption "running container challenges as their own user, apart from the platform and its secrets (recommended)";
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
    mail = {
      enable = lib.mkEnableOption "outgoing mail for CTFd through a failover SMTP relay (infra/smtp-relay)";
      from = lib.mkOption {
        type = lib.types.str;
        example = "ctf@example.org";
        description = "Sender address CTFd uses; every relay must accept it (most providers want it verified)";
      };
      relays = lib.mkOption {
        description = "Upstream relays in priority order: the first usable one is used";
        default = [];
        type = lib.types.listOf (lib.types.submodule {
          options = {
            name = lib.mkOption {
              type = lib.types.str;
              description = "Label for logs and status; its sending counters follow the name";
            };
            host = lib.mkOption {type = lib.types.str;};
            port = lib.mkOption {
              type = lib.types.nullOr lib.types.port;
              default = null;
              description = "Defaults to 587, 465 or 25 by security";
            };
            security = lib.mkOption {
              type = lib.types.enum ["starttls" "ssl" "none"];
              default = "starttls";
            };
            username = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
            };
            passwordEnv = lib.mkOption {
              type = lib.types.nullOr (lib.types.strMatching "[A-Z_][A-Z0-9_]*");
              default = null;
              description = "Name of a variable in environmentFile holding this relay's password";
            };
            sender = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
              description = "Envelope sender to use with this relay instead of the message's";
            };
            timeout = lib.mkOption {
              type = lib.types.nullOr lib.types.ints.positive;
              default = null;
              description = "Seconds per network step (20 if unset)";
            };
            tlsVerify = lib.mkOption {
              type = lib.types.bool;
              default = true;
            };
            limits = lib.genAttrs ["perMinute" "perHour" "perDay" "perMonth"] (_:
              lib.mkOption {
                type = lib.types.nullOr lib.types.ints.positive;
                default = null;
                description = "Most recipients allowed in that UTC calendar window; unset for no limit";
              });
          };
        });
      };
      settings = lib.mkOption {
        type = lib.types.attrs;
        default = {};
        example = {retry.max_age_hours = 12;};
        description = "Further top-level keys of the relay's relays.json (retry, max_queue, ...)";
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
      {
        assertion = !mail.enable || mail.relays != [];
        message = "custom.ctf.mail: enabled without any relays";
      }
      {
        assertion = lib.length (lib.unique (map (r: r.name) mail.relays)) == lib.length mail.relays;
        message = "custom.ctf.mail.relays: names must be unique";
      }
      {
        assertion = lib.all (r: (r.username == null) == (r.passwordEnv == null)) mail.relays;
        message = "custom.ctf.mail.relays: username and passwordEnv go together";
      }
    ];

    virtualisation.podman.enable = true;

    users.groups =
      {${user}.gid = uid;}
      // lib.optionalAttrs split {${chalUser}.gid = chalUid;};
    users.users =
      {${user} = podmanUser uid home // {group = user;};}
      // lib.optionalAttrs split {${chalUser} = podmanUser chalUid chalHome // {group = chalUser;};};

    systemd.services.editactf = lib.recursiveUpdate (podmanService user uid home) {
      description = "EditaCTF stack (rootless podman)";
      environment = {
        SITE_HOST = lib.concatStringsSep " " stackHosts;
        HTTP_BIND = "127.0.0.1:${toString port}";
        SITE_DIR = "${package}/site";
      };
      serviceConfig = {
        # read by systemd as root, so the secret needn't be readable by the user
        EnvironmentFile = cfg.environmentFile;
        ExecStart = start;
        ExecStop = stop;
      };
    };

    systemd.services.editactf-chal = lib.mkIf split (lib.recursiveUpdate (podmanService chalUser chalUid chalHome) {
      description = "EditaCTF challenges (rootless podman, own user)";
      environment.GATEWAY_BIND = "127.0.0.1:${toString gatewayPort}";
      serviceConfig = {
        ExecStart = chalStart;
        ExecStop = chalStop;
      };
    });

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

    # $realip_remote_addr is the real peer: $remote_addr (so allow and deny too) is
    # already the player's address by the time access is checked.
    services.nginx.appendHttpConfig = lib.mkIf cfg.cloudflareOnly ''
      geo $realip_remote_addr $editactf_from_cloudflare {
        default 0;
        127.0.0.0/8 1;
        ::1 1;
        ${lib.concatMapStrings (range: "${range} 1;\n") cloudflareRanges}
      }
    '';

    services.nginx.virtualHosts.${siteHost} = {
      useACMEHost = siteHost;
      forceSSL = true;
      extraConfig = ''
        ${clientAddress}
        ${lib.optionalString cfg.cloudflareOnly "if ($editactf_from_cloudflare = 0) { return 444; }"}
        # challenge file uploads from the CTFd admin panel
        client_max_body_size 100m;
      '';
      locations =
        if cfg.setup.enable
        # nothing is proxied: whoever completes /setup becomes admin
        then {"/".return = "503";}
        else
          {
            "/" = {
              proxyPass = "http://127.0.0.1:${toString port}";
              extraConfig = ''
                ${forwardAddress}
                proxy_buffering off;
              '';
            };
            # challenge websockets; the nginx behind this isolates them from the site.
            # The gateway cannot ask CTFd who is connecting, so that happens here.
            "^~ /pwn/" = {
              proxyPass = "http://127.0.0.1:${toString (
                if split
                then gatewayPort
                else port
              )}";
              proxyWebsockets = true;
              extraConfig = ''
                ${forwardAddress}
                proxy_read_timeout 360s;
                ${lib.optionalString split ''
                  auth_request /_pwn_auth;
                  auth_request_set $ctf_user $upstream_http_x_ctf_user;
                  proxy_set_header X-Ctf-User $ctf_user;
                ''}
              '';
            };
            "^~ /setup".return = "403";
          }
          // lib.optionalAttrs (split && !cfg.setup.enable) {
            "= /_pwn_auth" = {
              proxyPass = "http://127.0.0.1:${toString port}/plugins/pwnauth";
              extraConfig = ''
                internal;
                ${forwardAddress}
                proxy_pass_request_body off;
                proxy_set_header Content-Length "";
                proxy_set_header Content-Type application/json;
              '';
            };
          };
    };
  };
}
