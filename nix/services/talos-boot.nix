{
  config,
  lib,
  pkgs,
  name,
  ...
}:
let
  lab = import ../lib/anchor.nix;
  fleet = import ../lib/fleet.nix;
  host = "enroll.${fleet.dnsZone}";
  iface = "bootstrap";
  site = config.homelab.site;
  address = lab.bootstrap.hosts.spore;
  stateDir = "/var/lib/talos-boot";
  siteDir = "${stateDir}/${site}";
  metricsDir = "/var/lib/prometheus-node-exporter-text-files";
  tftpDir = "/var/lib/tftpboot/talos/${site}";
  iso = "metal-amd64-secureboot.iso";
  ipxe = "ipxe-amd64-secureboot.efi";
  hookos = "hookos-amd64-secureboot-uki.efi";
  fleetBoot = "fleet-boot-amd64-secureboot-uki.efi";
  fleetBootAlpine = "fleet-boot-alpine-amd64-secureboot-uki.efi";
  signingCert = ../../clusters/${site}/talos/secureboot/uki-signing-cert.pem;
  hookosCert = ../../clusters/${site}/talos/secureboot/hookos-signing-cert.pem;
  verifyUki = ../../.github/scripts/talos-uki-verify.sh;

  talosVersion =
    let
      matches = lib.concatMap (
        line:
        let
          m = builtins.match ''[[:space:]]*talos_version[[:space:]]*=[[:space:]]*"(v[0-9]+\.[0-9]+\.[0-9]+)".*'' line;
        in
        if m == null then [ ] else m
      ) (lib.splitString "\n" (builtins.readFile ../../clusters/${site}/talos/talos.tf));
    in
    if lib.length matches == 1 then
      lib.head matches
    else
      throw "clusters/${site}/talos/talos.tf must set talos_version exactly once";
  releasesApi = "https://api.github.com/repos/jonpulsifer/infra/releases?per_page=100";
  tagPrefix = "talos-${site}/${talosVersion}-";

  bootstrapPrefix = lib.toInt (lib.last (lib.splitString "/" lab.bootstrap.cidr));
  bootstrapGateway =
    let
      octets = lib.splitString "." (lib.head (lib.splitString "/" lab.bootstrap.cidr));
    in
    lib.concatStringsSep "." (lib.init octets ++ [ (toString (lib.toInt (lib.last octets) + 1)) ]);
  bootstrapTable = lab.bootstrap.vlan;

  readOnlyLocation = alias: {
    inherit alias;
    extraConfig = ''
      limit_except GET {
        deny all;
      }
      autoindex off;
    '';
  };

  bootstrapChain = "nixos-fw-bootstrap";
  bootstrapPosition = lib.length config.networking.firewall.trustedInterfaces + 2;
  bootstrapRules =
    let
      allowed = config.networking.firewall.interfaces.${iface};
      dports =
        proto: ports: ranges:
        map (port: "-p ${proto} --dport ${toString port}") (lib.unique ports)
        ++ map (range: "-p ${proto} --dport ${toString range.from}:${toString range.to}") ranges;
    in
    dports "tcp" (allowed.allowedTCPPorts ++ [ 53 ]) allowed.allowedTCPPortRanges
    ++ dports "udp" (
      allowed.allowedUDPPorts
      ++ [
        53
        123
      ]
    ) allowed.allowedUDPPortRanges
    ++ [ "-p icmp --icmp-type echo-request" ];

  serves = pkgs.writeShellScript "talos-boot-serves" ''
    ${pkgs.systemd}/bin/systemctl is-active --quiet dnsmasq.service
    ${pkgs.curl}/bin/curl --fail --silent --head --output /dev/null --max-time 2 http://${address}/talos/${site}/${hookos}
  '';
  servesHttps = pkgs.writeShellScript "talos-boot-serves-https" ''
    ${pkgs.curl}/bin/curl --fail --silent --output /dev/null --max-time 2 \
      --cacert ${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt \
      --resolve ${host}:443:${address} https://${host}/healthz
  '';
in
{
  assertions = [
    {
      assertion = lab.bootstrap.hosts ? ${name};
      message = "talos-boot.nix may only be imported by a host with a bootstrap address: ${lib.concatStringsSep ", " (lib.attrNames lab.bootstrap.hosts)}";
    }
  ];

  networking.vlans.${iface} = {
    id = lab.bootstrap.vlan;
    interface = "end0";
  };
  networking.interfaces.${iface} = {
    useDHCP = false;
    ipv4.addresses = [
      {
        inherit address;
        prefixLength = bootstrapPrefix;
      }
    ];
  };

  systemd.network.networks."40-${iface}" = {
    routes = [
      {
        Destination = lab.bootstrap.cidr;
        Scope = "link";
        PreferredSource = address;
        Table = bootstrapTable;
      }
      {
        Gateway = bootstrapGateway;
        Table = bootstrapTable;
      }
    ];
    routingPolicyRules = [
      {
        From = lab.bootstrap.cidr;
        Table = bootstrapTable;
        Priority = 1000;
      }
    ];
  };

  networking.firewall.interfaces.${iface} = {
    allowedTCPPorts = [
      80
      443
    ];
    allowedUDPPorts = [ 69 ];
  };

  networking.firewall.extraCommands = ''
    iptables -w -N ${bootstrapChain} 2>/dev/null || true
    iptables -w -F ${bootstrapChain}
    ${lib.concatMapStrings (rule: ''
      iptables -w -A ${bootstrapChain} ${rule} -j ACCEPT
    '') bootstrapRules}
    iptables -w -A ${bootstrapChain} -j DROP
    iptables -w -I nixos-fw ${toString bootstrapPosition} -i ${iface} -j ${bootstrapChain}

    ip6tables -w -N ${bootstrapChain} 2>/dev/null || true
    ip6tables -w -F ${bootstrapChain}
    ip6tables -w -A ${bootstrapChain} -p icmpv6 --icmpv6-type redirect -j DROP
    ip6tables -w -A ${bootstrapChain} -p icmpv6 --icmpv6-type 139 -j DROP
    ip6tables -w -A ${bootstrapChain} -p icmpv6 -j ACCEPT
    ip6tables -w -A ${bootstrapChain} -j DROP
    ip6tables -w -I nixos-fw ${toString bootstrapPosition} -i ${iface} -j ${bootstrapChain}
  '';

  services.dnsmasq = {
    enable = true;
    resolveLocalQueries = false;
    settings = {
      port = 0;
      enable-tftp = true;
      tftp-root = "/var/lib/tftpboot";
      tftp-max = 100;
      tftp-single-port = true;
    };
  };

  services.nginx = {
    enable = true;
    virtualHosts.talos-boot = {
      listen = [
        {
          addr = address;
          port = 80;
        }
      ];
      locations = {
        "/".return = "404";
        "= /talos/${site}/${iso}" = readOnlyLocation "${siteDir}/current/${iso}";
        "= /talos/${site}/${hookos}" = readOnlyLocation "${siteDir}/current/${hookos}";
        "= /talos/${site}/${fleetBoot}" = readOnlyLocation "${siteDir}/current/${fleetBoot}";
        "= /talos/${site}/${fleetBootAlpine}" = readOnlyLocation "${siteDir}/current/${fleetBootAlpine}";
      };
    };
  };

  systemd.tmpfiles.rules = [
    "d ${stateDir} 0755 root root -"
    "d ${siteDir} 0755 root root -"
    "d /var/lib/tftpboot ${
      if config.homelab.fleetd.enable then "1775 root fleetd" else "0755 root root"
    } -"
    "d /var/lib/tftpboot/talos 0755 root root -"
    "d ${tftpDir} 0755 root root -"
    "L+ ${tftpDir}/${ipxe} - - - - ${siteDir}/current/${ipxe}"
  ];

  systemd.services.talos-boot-check = {
    description = "Export whether spore serves the Talos boot files and the enrollment name";
    path = with pkgs; [ coreutils ];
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
    script = ''
      set -u
      serving=0
      if ${serves}; then
        serving=1
      fi
      https=0
      if ${servesHttps}; then
        https=1
      fi
      metrics=$(mktemp ${metricsDir}/.talos-boot-check.XXXXXX)
      trap 'rm -f "$metrics"' EXIT
      {
        printf '# HELP talos_boot_serving Whether dnsmasq runs and nginx serves HookOS at spore.\n'
        printf '# TYPE talos_boot_serving gauge\n'
        printf 'talos_boot_serving{site="${site}"} %s\n' "$serving"
        printf '# HELP talos_boot_https_serving Whether fleetd serves the enrollment name at spore with a certificate Talos trusts.\n'
        printf '# TYPE talos_boot_https_serving gauge\n'
        printf 'talos_boot_https_serving{site="${site}"} %s\n' "$https"
      } > "$metrics"
      # node_exporter reads the textfile directory as its own user.
      chmod 0644 "$metrics"
      mv "$metrics" ${metricsDir}/talos-boot-check.prom
      trap - EXIT
    '';
  };

  systemd.timers.talos-boot-check = {
    description = "Periodically export the Talos boot file and enrollment name state";
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnBootSec = "2m";
      OnUnitActiveSec = "1m";
      Unit = "talos-boot-check.service";
    };
  };

  systemd.services.talos-boot-mirror = {
    description = "Mirror the signed Talos boot assets for ${site}";
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
    path = with pkgs; [
      coreutils
      curl
      findutils
      jq
      openssl
      sbsigntool
    ];
    serviceConfig = {
      Type = "oneshot";
      TimeoutStartSec = "1h";
      User = "root";
      Group = "root";
      UMask = "0022";
      NoNewPrivileges = true;
      PrivateDevices = true;
      PrivateTmp = true;
      ProtectClock = true;
      ProtectControlGroups = true;
      ProtectHome = true;
      ProtectKernelLogs = true;
      ProtectKernelModules = true;
      ProtectKernelTunables = true;
      ProtectSystem = "strict";
      ReadWritePaths = [
        stateDir
        metricsDir
      ];
      RestrictAddressFamilies = [
        "AF_UNIX"
        "AF_INET"
        "AF_INET6"
      ];
      RestrictNamespaces = true;
      RestrictRealtime = true;
      LockPersonality = true;
      MemoryDenyWriteExecute = true;
      CapabilityBoundingSet = "";
      SystemCallArchitectures = "native";
    };
    script = ''
      set -euo pipefail

      site_dir=${siteDir}
      releases="$site_dir/releases"
      success=0
      stage=""

      write_metrics() {
        local metrics slot version release
        metrics=$(mktemp ${metricsDir}/.talos-boot-mirror.XXXXXX)
        {
          printf '# HELP talos_boot_mirror_success Whether the last mirror run verified and published the release.\n'
          printf '# TYPE talos_boot_mirror_success gauge\n'
          printf 'talos_boot_mirror_success{site="${site}",wanted_version="${talosVersion}"} %s\n' "$success"
          printf '# HELP talos_boot_mirror_last_success_timestamp_seconds When the mirror last verified the release.\n'
          printf '# TYPE talos_boot_mirror_last_success_timestamp_seconds gauge\n'
          printf 'talos_boot_mirror_last_success_timestamp_seconds{site="${site}"} %s\n' \
            "$(cat "$site_dir/last-success" 2>/dev/null || echo 0)"
          printf '# HELP talos_boot_uki_info The Talos version and release (the digest of its boot files) of each served slot.\n'
          printf '# TYPE talos_boot_uki_info gauge\n'
          for slot in current prev; do
            version=$(cat "$site_dir/$slot/version" 2>/dev/null || true)
            release=$(basename "$(readlink "$site_dir/$slot" || true)")
            if [ -n "$version" ]; then
              printf 'talos_boot_uki_info{site="${site}",slot="%s",version="%s",release="%s"} 1\n' "$slot" "$version" "$release"
            fi
          done
        } > "$metrics"
        # node_exporter reads the textfile directory as its own user.
        chmod 0644 "$metrics"
        mv "$metrics" ${metricsDir}/talos-boot-mirror.prom
      }

      cleanup() {
        if [ -n "$stage" ]; then
          rm -rf "$stage"
        fi
        write_metrics
      }
      trap cleanup EXIT

      fetch() {
        curl --fail --location --silent --show-error --retry 3 --max-time 1800 "$@"
      }

      install -d -m 0755 "$releases"
      find "$releases" -mindepth 1 -maxdepth 1 -name '.stage.*' -exec rm -rf {} +
      stage=$(mktemp -d "$releases/.stage.XXXXXX")
      # mktemp -d makes 0700; nginx reads the release as an unprivileged user.
      chmod 0755 "$stage"

      # The newest published release of this Talos version. The tag holds a
      # slash, which the download URL carries encoded.
      tag=$(fetch --header 'Accept: application/vnd.github+json' "${releasesApi}" \
        | jq -r --arg prefix "${tagPrefix}" \
          '[.[] | select(.draft | not) | select(.tag_name | startswith($prefix))] | sort_by(.created_at) | last | .tag_name // empty')
      if [ -z "$tag" ]; then
        echo "no published release is tagged ${tagPrefix}*" >&2
        exit 1
      fi
      release_url="https://github.com/jonpulsifer/infra/releases/download/''${tag//\//%2F}"

      # A served release has each fleet-boot UKI, or the mark that its release has none.
      if [ "$(cat "$site_dir/current/tag" 2>/dev/null || true)" = "$tag" ] && [ -s "$site_dir/current/${iso}" ] \
        && [ -s "$site_dir/current/${ipxe}" ] && [ -s "$site_dir/current/${hookos}" ] \
        && { [ -s "$site_dir/current/${fleetBoot}" ] || [ -e "$site_dir/current/no-fleet-boot" ]; } \
        && { [ -s "$site_dir/current/${fleetBootAlpine}" ] || [ -e "$site_dir/current/no-fleet-boot-alpine" ]; }; then
        echo "current release $tag is unchanged"
      else
        fetch --output "$stage/${ipxe}" "$release_url/${ipxe}"
        ${pkgs.bash}/bin/bash ${verifyUki} ${signingCert} "$stage/${ipxe}"
        fetch --output "$stage/${hookos}" "$release_url/${hookos}"
        ${pkgs.bash}/bin/bash ${verifyUki} ${hookosCert} "$stage/${hookos}"
        # fetch_optional <file> <mark> takes a UKI signed with the HookOS key that a release may
        # lack. Only a 404 means the release has none, and leaves the mark; any other failure
        # fails the run, and the release served stays.
        fetch_optional() {
          local status
          status=$(curl --location --silent --show-error --retry 3 --max-time 1800 \
            --output "$stage/$1" --write-out '%{http_code}' "$release_url/$1") || status=000
          case "$status" in
            200) ${pkgs.bash}/bin/bash ${verifyUki} ${hookosCert} "$stage/$1" ;;
            404)
              rm -f "$stage/$1"
              : > "$stage/$2"
              echo "release $tag has no $1"
              ;;
            *)
              echo "fetching $1 from $tag answered $status" >&2
              exit 1
              ;;
          esac
        }
        fetch_optional ${fleetBoot} no-fleet-boot
        fetch_optional ${fleetBootAlpine} no-fleet-boot-alpine
        boot_image=""
        for f in ${fleetBoot} ${fleetBootAlpine}; do
          if [ -s "$stage/$f" ]; then
            boot_image="$boot_image $f"
          fi
        done
        fetch --output "$stage/${iso}" "$release_url/${iso}"
        test -s "$stage/${iso}"
        printf '%s\n' ${talosVersion} > "$stage/version"
        printf '%s\n' "$tag" > "$stage/tag"

        # Two builds of the same inputs can publish the same files.
        id=$(cd "$stage" && sha256sum ${iso} ${ipxe} ${hookos} $boot_image | sha256sum | cut -d ' ' -f 1)
        release="$releases/$id"
        if [ -e "$release" ]; then
          install -m 0644 "$stage/tag" "$release/tag"
        else
          mv "$stage" "$release"
          stage=""
        fi

        old=$(readlink "$site_dir/current" || true)
        if [ "$old" != "releases/$id" ]; then
          if [ -n "$old" ]; then
            ln -sfn "$old" "$site_dir/.prev.new"
            mv -Tf "$site_dir/.prev.new" "$site_dir/prev"
          fi
          ln -sfn "releases/$id" "$site_dir/.current.new"
          mv -Tf "$site_dir/.current.new" "$site_dir/current"
          echo "published ${talosVersion} release $id"
        fi

        keep_current=$(readlink "$site_dir/current" || true)
        keep_prev=$(readlink "$site_dir/prev" || true)
        for dir in "$releases"/*; do
          [ -d "$dir" ] || continue
          rel="releases/$(basename "$dir")"
          if [ "$rel" != "$keep_current" ] && [ "$rel" != "$keep_prev" ]; then
            rm -rf "$dir"
          fi
        done
      fi

      date +%s > "$site_dir/last-success"
      success=1
    '';
  };

  systemd.timers.talos-boot-mirror = {
    description = "Periodically mirror the signed Talos boot assets";
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnBootSec = "5m";
      OnUnitActiveSec = "1h";
      RandomizedDelaySec = "5m";
      Unit = "talos-boot-mirror.service";
    };
  };
}
