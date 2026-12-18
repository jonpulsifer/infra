{
  config,
  lib,
  pkgs,
  name,
  inputs,
  ...
}:
let
  lab = import ../lib/anchor.nix;
  fleet = import ../lib/fleet.nix;
  cfg = config.homelab.fleetd;
  site = cfg.site;
  sopsFile = ../secrets/spore.sops.yaml;
  secrets = "\n" + (if builtins.pathExists sopsFile then builtins.readFile sopsFile else "");
  sealed = key: lib.hasInfix "\nfleetd:\n" secrets && lib.hasInfix "\n    ${key}:" secrets;
  webhook = sealed "webhook-secret";
  cordon = sealed "folly-cordon-token";
  workerSecrets = sealed "worker-secrets";
  nativeBmc = cfg.bmc == "native";
  needsTinkerbell = cfg.executor != "boot" || !nativeBmc;
  cluster = (import ../lib/networks.nix).${site};
  topology = (lib.importJSON ../../clusters/${site}/config/cluster-topology.json).data;

  bootstrapIp = lab.bootstrap.hosts.spore;
  keaOn = lib.attrByPath [ "homelab" "kea" "enable" ] false config;
  keaFleetDir = "/var/lib/kea/fleet";
  host = "enroll.${fleet.dnsZone}";
  hookosCmdline = (pkgs.callPackage ../images/hookos-folly.nix { }).cmdline;
  kubeCredentials = [
    "ca-crt"
    "admin-crt"
    "admin-key"
  ];
  fleetd = pkgs.callPackage ../../apps/fleetd/package.nix { };
  talosctl = pkgs.callPackage ../../apps/fleetd/talosctl.nix { };
  yubikey = config.homelab.yubikey;
  certs = ../../terraform/pki/certs;
  hardwareCert = certs + "/${site}-devid-ca-spore.pem";
  caChain = certs + "/${site}-devid-ca-spore-chain.pem";
  bundle = certs + "/${site}-devid-ca.pem";

  tftpDir = "/var/lib/tftpboot";

  adoptTftpLinks = pkgs.writeShellScript "fleetd-adopt-tftp-links" ''
    mac='[0-9a-f]{2}(:[0-9a-f]{2}){5}'
    ${pkgs.findutils}/bin/find ${tftpDir} -mindepth 1 -maxdepth 1 -type d -user root \
      -regextype posix-extended -regex ".*/$mac" \
      -exec ${pkgs.coreutils}/bin/chown -h fleetd:fleetd {} +
    ${pkgs.findutils}/bin/find ${tftpDir} -mindepth 2 -maxdepth 2 -type l -user root \
      -regextype posix-extended -regex ".*/$mac/netboot-not-allowed" \
      -exec ${pkgs.coreutils}/bin/chown -h fleetd:fleetd {} +
  '';

  devidPort = 8444;
  adminPort = 8445;
  spire = lib.attrByPath [ "homelab" "spire" ] { enable = false; } config;
  seedInputs = pkgs.writeText "fleet-seed-inputs.json" (
    builtins.toJSON {
      prefix_length = lib.toInt (lib.last (lib.splitString "/" topology.K8S_NODE_CIDR));
      gateway = topology.ROUTER_IP;
      resolvers = [
        lab.ns.ns1
        lab.ns.ns2
      ];
      dns_zone = fleet.dnsZone;
      enroll_url = "https://${host}";
      devid_url = "http://${lab.hosts.spore}:${toString devidPort}";
      spire = {
        server = "${name}.${fleet.dnsZone}:${toString (spire.port or 0)}";
        trust_domain = spire.trustDomain or "";
      };
      ssh_authorized_keys = lib.filter (k: k != "") (
        lib.splitString "\n" (builtins.readFile inputs.keys)
      );
      profiles = cfg.seeds.profiles;
    }
  );
  runDir = "/run/fleetd";
  adminSocket = "${runDir}/admin.sock";
  stateDir = "/var/lib/fleetd";
  metricsDir = "/var/lib/prometheus-node-exporter-text-files";
  tailscale = lib.getExe config.services.tailscale.package;
  devidSources = [
    cluster.nodeCidr
    cluster.podCidr
  ];
  acmeDir = config.security.acme.certs.${host}.directory;

  migrate = pkgs.writeShellScript "fleetd-migrate" ''
    set -eu
    if [ -d /var/lib/talos-attest ] && [ ! -e ${stateDir}/attest ]; then
      ${pkgs.coreutils}/bin/rm -rf ${stateDir}/.attest-migrating
      ${pkgs.coreutils}/bin/cp -a /var/lib/talos-attest ${stateDir}/.attest-migrating
      ${pkgs.coreutils}/bin/chown -R fleetd:fleetd ${stateDir}/.attest-migrating
      ${pkgs.coreutils}/bin/mv -T ${stateDir}/.attest-migrating ${stateDir}/attest
    fi
  '';
in
{
  options.homelab.fleetd = {
    enable = lib.mkOption {
      type = lib.types.bool;
      default =
        sealed "netbox-token"
        && yubikey.enable
        && yubikey.serial != null
        && builtins.pathExists hardwareCert;
      defaultText = "spore's sops file holds fleetd/netbox-token, its YubiKey has a serial and terraform/pki/certs/folly-devid-ca-spore.pem exists";
      description = "Run fleetd. It needs the NetBox token and the DevID CA on spore's YubiKey.";
    };
    site = lib.mkOption {
      type = lib.types.str;
      default = config.homelab.site;
      defaultText = "config.homelab.site";
      description = "The NetBox site whose kubernetes-node devices fleetd manages.";
    };
    installs = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Let a worker's provision Workflow install Talos from HookOS, with the config fleetd renders. Off, no Workflow installs and nothing renders.";
    };
    controlPlanes = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Let a control-plane class render and install like a worker and join the cluster. fleetd then holds the full secrets bundle, fleetd/bundle in spore's sops file, with the cluster's CA keys. The control plane at the API server's address, which the Talos root bootstraps, never installs from here. Off, sops-nix does not decrypt the bundle and a control plane is refused.";
    };
    bmc = lib.mkOption {
      type = lib.types.enum [
        "rufio"
        "native"
      ];
      default = "rufio";
      description = "Who drives each machine's BMC. rufio: fleetd makes a Rufio Machine per device, stops a run with a Rufio Job, and Tinkerbell's controller network-boots a run's machine. native: fleetd powers, stops and network-boots each machine through its AMT itself, with fleetd/bmc-amt from spore's sops file, and makes no Rufio object.";
    };
    webhookPort = lib.mkOption {
      type = lib.types.port;
      default = 8446;
      description = "The port NetBox's event-rule webhook posts to, on the Anchor network.";
    };
    bindingAuthor = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "The NetBox user that terraform/netbox/folly writes as, behind the netbox-folly-terraform token. fleetd honours a device's approved EK binding only when NetBox's changelog shows this user made its newest change. Null, no binding counts and every planned machine waits.";
    };
    executor = lib.mkOption {
      type = lib.types.enum [
        "tinkerbell"
        "boot"
      ];
      default = "tinkerbell";
      description = "What runs a device's runs: tinkerbell, Tinkerbell's Workflows from HookOS; boot, fleet-boot from either of its images (../images/fleet-boot.nix, or the Alpine one images/fleet-boot-alpine), with each run an attempt record in fleetd's state directory. The iPXE menu's default (clusters/folly/talos/netboot.json menu_default) must boot the same: hookos under tinkerbell, fleetboot or alpine under boot.";
    };
    autoProvision = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Start the provision of an admitted worker that never ran a Workflow. Off, an admitted device waits for the owner.";
    };
    seeds = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Render the seed a NixOS or Alpine class's first boot reads, and the cloud-init tar a cloud-init class's install unpacks, from the site's topology and this host's SPIRE server, and give each image class's Workflow the seed URL. Off, a seed class is refused at admission and no image class installs.";
      };
      profiles = lib.mkOption {
        type = lib.types.attrsOf lib.types.str;
        default = {
          nixos-image = "github:jonpulsifer/infra#\${name}";
          alpine-image = "http://${bootstrapIp}/alpine/${site}/\${workload}.apkovl.tar.gz";
        };
        defaultText = "the node's flake attribute in this repository, and the workload's apkovl under nginx's alpine/<site>/ on the bootstrap address";
        description = "The profile each seed payload kind names, with \${name}, \${class} and \${workload} filled from the node: the flake attribute a NixOS node switches into, and the apkovl an Alpine node applies.";
      };
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = !needsTinkerbell || config.sops.secrets ? "tinkerbell/admin-crt";
        message = "fleetd.nix reaches Tinkerbell's API with the certificates that tinkerbell.nix declares.";
      }
      {
        assertion = !cfg.seeds.enable || spire.enable;
        message = "homelab.fleetd.seeds names this host's SPIRE server, which homelab.spire.enable runs (spire-server.nix).";
      }
      {
        assertion = !cfg.controlPlanes || (cfg.installs && workerSecrets && sealed "bundle");
        message = "homelab.fleetd.controlPlanes needs installs, fleetd/worker-secrets and fleetd/bundle in spore's sops file.";
      }
      {
        assertion = cfg.controlPlanes || !sealed "bundle";
        message = "fleetd/bundle is in spore's sops file while homelab.fleetd.controlPlanes is off; run scripts/talos-worker-secrets.sh drop-bundle spore.";
      }
      {
        assertion = !nativeBmc || sealed "bmc-amt";
        message = "homelab.fleetd.bmc = \"native\" needs fleetd/bmc-amt in spore's sops file.";
      }
      {
        assertion = !workerSecrets || cordon;
        message = "fleetd/worker-secrets needs fleetd/folly-cordon-token in spore's sops file: each worker's config carries a bootstrap token fleetd creates through that account.";
      }
    ];

    sops.secrets = {
      "fleetd/netbox-token" = { };
      "acme/cloudflare-token" = { };
    }
    // lib.optionalAttrs webhook {
      "fleetd/webhook-secret" = { };
    }
    // lib.optionalAttrs cordon {
      "fleetd/folly-cordon-token" = { };
    }
    // lib.optionalAttrs workerSecrets {
      "fleetd/worker-secrets" = { };
    }
    // lib.optionalAttrs cfg.controlPlanes {
      "fleetd/bundle" = { };
    }
    // lib.optionalAttrs nativeBmc {
      "fleetd/bmc-amt" = { };
    };

    users.users.fleetd = {
      isSystemUser = true;
      group = "fleetd";
      extraGroups = [ "yubikey" ];
    };
    users.groups.fleetd = { };

    security.acme = {
      acceptTerms = true;
      certs.${host} = {
        dnsProvider = "cloudflare";
        dnsResolver = "1.1.1.1:53";
        credentialFiles.CLOUDFLARE_DNS_API_TOKEN_FILE = config.sops.secrets."acme/cloudflare-token".path;
        group = "fleetd";
        keyType = "ec384";
        reloadServices = lib.optional needsTinkerbell "tinkerbell.service";
      };
    };

    systemd.tmpfiles.rules = lib.mkAfter [ "a+ ${metricsDir} - - - - g:fleetd:rwx,m::rwx" ];

    systemd.services.fleetd = {
      description = "Folly's attestation, LDevID issuance, installs and first-boot configs";
      wantedBy = [ "multi-user.target" ];
      wants = [
        "network-online.target"
        "acme-${host}.service"
      ]
      ++ lib.optional needsTinkerbell "tinkerbell.service";
      after = [
        "network-online.target"
        "acme-${host}.service"
      ]
      ++ lib.optional needsTinkerbell "tinkerbell.service";
      environment = {
        FLEETD_BOOT_ADDR = "${bootstrapIp}:443";
        FLEETD_TLS_CERT = "${acmeDir}/fullchain.pem";
        FLEETD_TLS_KEY = "${acmeDir}/key.pem";

        ATTEST_DEVID_ADDR = ":${toString devidPort}";
        ATTEST_ADMIN_ADDR = "unix:${adminSocket}";
        ATTEST_SITE = site;
        ATTEST_APPROVERS = "jonathan@pulsifer.ca";
        ATTEST_CA_CHAIN = "${caChain}";
        ATTEST_CA_BUNDLE = "${bundle}";
        ATTEST_CA_PKCS11_MODULE = yubikey.pkcs11Module;
        ATTEST_CA_PKCS11_TOKEN = yubikey.tokenLabel;
        ATTEST_CA_PKCS11_PIN_FILE = "%d/devid-ca-pin";
        ATTEST_CA_CERT = "${caChain}";
        ATTEST_EK_ROOTS = "${../../apps/fleetd/attest/roots}";
        ATTEST_POLICY = "${../../apps/fleetd/attest/policy}";
        FLEET_CLASSES = "${../../clusters/${site}/fleet/classes.json}";
        ATTEST_STATE_DIR = "${stateDir}/attest";
        ATTEST_METRICS_FILE = "${metricsDir}/fleetd-attest.prom";
        ATTEST_NETBOX_URL = "http://${lab.hosts.capsule}:8080";
        ATTEST_NETBOX_TOKEN_FILE = "%d/netbox-token";
        ATTEST_BINDING_AUTHOR = lib.mkIf (cfg.bindingAuthor != null) cfg.bindingAuthor;

        FLEET_SITE = site;
        FLEET_NETBOX_URL = "http://${lab.hosts.capsule}:8080";
        FLEET_NETBOX_TOKEN_FILE = "%d/netbox-token";
        FLEET_HOOKOS_URL = "http://${bootstrapIp}/talos/${site}/hookos-amd64-secureboot-uki.efi";
        FLEET_HOOKOS_CMDLINE = hookosCmdline;
        FLEET_WEBHOOK_ADDR = ":${toString cfg.webhookPort}";
        FLEET_TFTP_DIR = tftpDir;
        FLEET_TFTP_LINK_TARGET = "${tftpDir}/talos/${site}/ipxe-amd64-secureboot.efi";
        FLEET_KEA_FILE = lib.mkIf keaOn "${keaFleetDir}/reservations.json";
        FLEET_KEA_SOCKET = lib.mkIf keaOn "/run/kea/kea-dhcp4.socket";
        FLEET_KEA_BOOT_FILE = lib.mkIf keaOn "talos/${site}/ipxe-amd64-secureboot.efi";
        FLEET_EXECUTOR = cfg.executor;
        FLEET_ATTEMPTS_FILE = lib.mkIf (cfg.executor == "boot") "${stateDir}/attempts.json";
        FLEET_INTERVAL = "2m";
        FLEET_SPIRE_NODES_FILE = "${stateDir}/spire-nodes.json";
        FLEET_BMC = cfg.bmc;
        FLEET_WORKFLOW_TTL = "168h";
        FLEET_CONFIG_TTL = "2h";
        FLEET_CONFIG_DIR = "${runDir}/configs";
        FLEET_INSTALLS = lib.boolToString cfg.installs;
        FLEET_AUTO_PROVISION = lib.boolToString cfg.autoProvision;
        FLEET_SEED_INPUTS = lib.mkIf cfg.seeds.enable "${seedInputs}";
        FLEET_SEED_URL = lib.mkIf cfg.seeds.enable "https://${host}/seed";
        FLEET_BOOTSTRAP_ADDRESS = topology.API_SERVER_IP;
        HOME = "/tmp";
      }
      // lib.optionalAttrs needsTinkerbell {
        FLEET_NAMESPACE = "tinkerbell";
        FLEET_KUBE_SERVER = "https://localhost:6443";
        FLEET_KUBE_CA_FILE = "%d/ca-crt";
        FLEET_KUBE_CERT_FILE = "%d/admin-crt";
        FLEET_KUBE_KEY_FILE = "%d/admin-key";
      }
      // lib.optionalAttrs webhook { FLEET_WEBHOOK_SECRET_FILE = "%d/webhook-secret"; }
      // lib.optionalAttrs cordon {
        FLEET_CLUSTER_SERVER = cluster.apiServer;
        FLEET_CLUSTER_CA_FILE = "${cluster.apiServerCA}";
        FLEET_CLUSTER_TOKEN_FILE = "%d/folly-cordon-token";
      }
      // lib.optionalAttrs workerSecrets {
        FLEET_CLASS_INPUTS = "${../../clusters/${site}/fleet/class-inputs.json}";
        FLEET_WORKER_SECRETS = "%d/worker-secrets";
        FLEET_TALOSCTL = lib.getExe talosctl;
      }
      // lib.optionalAttrs nativeBmc {
        FLEET_BMC_AMT_CREDENTIAL_FILE = "%d/bmc-amt";
        FLEET_BMC_STATE_FILE = "${stateDir}/bmc-runs.json";
      }
      // lib.optionalAttrs cfg.controlPlanes {
        FLEET_CONTROLPLANE_BUNDLE = "%d/bundle";
        FLEET_CONTROLPLANE_CONFIG_TTL = "30m";
      };
      serviceConfig = {
        ExecStartPre = [
          "+${migrate}"
          "+${adoptTftpLinks}"
        ];
        ExecStart = lib.getExe fleetd;
        LoadCredential = [
          "netbox-token:${config.sops.secrets."fleetd/netbox-token".path}"
          "devid-ca-pin:${yubikey.pinFile}"
        ]
        ++ lib.optionals needsTinkerbell (map (name: "${name}:${config.sops.secrets."tinkerbell/${name}".path}") kubeCredentials)
        ++ lib.optional webhook "webhook-secret:${config.sops.secrets."fleetd/webhook-secret".path}"
        ++ lib.optional cordon "folly-cordon-token:${config.sops.secrets."fleetd/folly-cordon-token".path}"
        ++ lib.optional workerSecrets "worker-secrets:${config.sops.secrets."fleetd/worker-secrets".path}"
        ++ lib.optional cfg.controlPlanes "bundle:${config.sops.secrets."fleetd/bundle".path}"
        ++ lib.optional nativeBmc "bmc-amt:${config.sops.secrets."fleetd/bmc-amt".path}";
        User = "fleetd";
        Group = "fleetd";
        SupplementaryGroups = lib.optional keaOn "kea";
        StateDirectory = "fleetd";
        StateDirectoryMode = "0750";
        RuntimeDirectory = "fleetd";
        RuntimeDirectoryMode = "0700";
        RuntimeDirectoryPreserve = "yes";
        ReadWritePaths = [
          metricsDir
          tftpDir
        ]
        ++ lib.optional keaOn keaFleetDir;
        UMask = "0027";
        Restart = "always";
        RestartSec = 5;
        AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
        CapabilityBoundingSet = [ "CAP_NET_BIND_SERVICE" ];
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        NoNewPrivileges = true;
        PrivateDevices = true;
        PrivateTmp = true;
        ProtectClock = true;
        ProtectControlGroups = true;
        ProtectHome = true;
        ProtectHostname = true;
        ProtectKernelLogs = true;
        ProtectKernelModules = true;
        ProtectKernelTunables = true;
        ProtectSystem = "strict";
        RestrictAddressFamilies = [
          "AF_UNIX"
          "AF_INET"
          "AF_INET6"
        ];
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        SystemCallArchitectures = "native";
      };
    };

    systemd.services.fleetd-tailscale-serve = {
      description = "Serve fleetd's admin API on spore's tailnet name";
      wantedBy = [ "multi-user.target" ];
      wants = [ "tailscaled.service" ];
      after = [
        "tailscaled.service"
        "tailscaled-autoconnect.service"
        "fleetd.service"
      ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStartPre = "${tailscale} wait";
        ExecStart = "${tailscale} serve --bg --https=${toString adminPort} unix:${adminSocket}";
        ExecStop = "${tailscale} serve --https=${toString adminPort} off";
        Restart = "on-failure";
        RestartSec = 30;
      };
    };

    networking.firewall.extraCommands = ''
      iptables -A nixos-fw -i end0 -p tcp -s ${lab.cidr} --dport ${toString cfg.webhookPort} -j nixos-fw-accept
    ''
    + lib.concatMapStrings (cidr: ''
      iptables -A nixos-fw -i end0 -p tcp -s ${cidr} --dport ${toString devidPort} -j nixos-fw-accept
    '') devidSources;

    systemd.services.fleetd-metrics = {
      description = "Export fleetd's metrics through node-exporter";
      serviceConfig = {
        Type = "oneshot";
        UMask = "0022";
        NoNewPrivileges = true;
        PrivateDevices = true;
        PrivateTmp = true;
        ProtectHome = true;
        ProtectSystem = "strict";
        ReadWritePaths = [ metricsDir ];
      };
      path = [
        pkgs.coreutils
        pkgs.curl
      ];
      script = ''
        set -u
        metrics=$(mktemp ${metricsDir}/.fleetd.XXXXXX)
        trap 'rm -f "$metrics"' EXIT
        curl --fail --silent --max-time 5 http://127.0.0.1:${toString cfg.webhookPort}/metrics > "$metrics" || : > "$metrics"
        devid=0
        if curl --fail --silent --output /dev/null --max-time 5 http://127.0.0.1:${toString devidPort}/healthz; then
          devid=1
        fi
        {
          printf '# HELP fleetd_devid_serving Whether fleetd answers /healthz on its DevID listener.\n'
          printf '# TYPE fleetd_devid_serving gauge\n'
          printf 'fleetd_devid_serving %s\n' "$devid"
        } >> "$metrics"
        # node_exporter reads the textfile directory as its own user.
        chmod 0644 "$metrics"
        mv "$metrics" ${metricsDir}/fleetd.prom
        trap - EXIT
      '';
    };

    systemd.timers.fleetd-metrics = {
      description = "Periodically export fleetd's metrics";
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnBootSec = "2m";
        OnUnitActiveSec = "1m";
        Unit = "fleetd-metrics.service";
      };
    };
  };
}
