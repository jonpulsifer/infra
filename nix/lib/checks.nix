{
  lib,
  pkgs,
  nixosConfigurations,
}:
let
  ok = name: pkgs.runCommand "check-${name}" { } "touch $out";

  require =
    name: cond: message:
    if cond then ok name else throw "check '${name}' failed: ${message}";

  configs = lib.mapAttrs (_: system: system.config) nixosConfigurations;
  spore = configs.spore;
  rackpi5 = configs.rackpi5;

  namesWhere = pred: attrs: lib.attrNames (lib.filterAttrs (_: pred) attrs);
in
{
  mise-x86_64 = (pkgs.callPackage ./mise.nix { }).src;
  mise-aarch64 =
    (nixosConfigurations.homepi4.pkgs.callPackage ./mise.nix {
      inherit (pkgs) fetchurl;
    }).src;

  fleet-hosts-evaluate = pkgs.runCommand "check-fleet-hosts-evaluate" {
    drvPaths = lib.concatStringsSep "\n" (
      lib.mapAttrsToList (
        _: c: builtins.unsafeDiscardOutputDependency c.system.build.toplevel.drvPath
      ) configs
    );
  } "touch $out";

  kiosk-display =
    let
      hasDisplay =
        c:
        let
          overlays = map (overlay: overlay.name) c.hardware.deviceTree.overlays;
        in
        c.hardware.raspberry-pi.firmware.uboot.enable
        && c.boot.loader.generic-extlinux-compatible.useGenerationDeviceTree
        && c.hardware.deviceTree.filter == "bcm2711-rpi-4-b.dtb"
        && lib.elem "kiosk-fkms" overlays
        && lib.elem "rpi-ft5406-overlay" overlays;
    in
    require "kiosk-display" (lib.all hasDisplay [
      configs.homepi4
      configs.weatherpi4
    ]) "Pi 4 kiosk generations must carry both display and touchscreen overlays through U-Boot";

  kiosk-boot = pkgs.runCommand "check-kiosk-boot" { } ''
    bash ${../services/kiosk-boot_test.sh} ${../services/kiosk-boot.sh}
    touch "$out"
  '';

  kiosk-startup =
    let
      home = configs.homepi4;
      wpa = home.environment.etc."wpa_supplicant/nixos.conf".text;
      recovers =
        c:
        let
          cage = c.systemd.services.cage-tty1;
        in
        cage.environment.WLR_LIBINPUT_NO_DEVICES == "1"
        && cage.serviceConfig.Restart == "always"
        && cage.serviceConfig.RestartSec == "10s";
    in
    require "kiosk-startup" (
      lib.all recovers [
        home
        configs.weatherpi4
      ]
      && home.systemd.network.wait-online.timeout <= 15
      && lib.count (line: line == "network={") (lib.splitString "\n" wpa) == 1
      && lib.hasInfix ''ssid="lab"'' wpa
      && lib.hasInfix "scan_ssid=1" wpa
    ) "Kiosks must recover without input devices and homepi4 must boot with one hidden lab network";

  spore-reliability =
    let
      publisher = spore.systemd.services."spore-native-boot-rackpi5";
      nginx = spore.systemd.services.nginx;
      grow = spore.systemd.services.grow-root-and-partition-storage;
      probe = spore.systemd.services.spore-native-boot-artifact-check;
      fetchScript = rackpi5.boot.initrd.systemd.services.fetch-nix-store.script;
      fleetd = spore.systemd.services.fleetd;
      firewall = spore.networking.firewall;
      closed =
        port:
        !(lib.elem port firewall.allowedTCPPorts)
        && lib.all (iface: !(lib.elem port iface.allowedTCPPorts)) (lib.attrValues firewall.interfaces);
      failures = lib.filter (failure: failure != null) [
        (
          if lib.hasInfix "/$expected.squashfs" fetchScript then
            null
          else
            "rackpi5 initrd does not fetch the pinned digest URL"
        )
        (
          if lib.hasInfix "stores/rackpi5" publisher.script then
            null
          else
            "publisher does not retain digest-addressed squashfs links"
        )
        (
          if !(lib.elem "spore-native-boot-rackpi5.service" nginx.requires) then
            null
          else
            "nginx hard-requires the native-boot publisher"
        )
        (
          if lib.elem "spore-native-boot-rackpi5.service" nginx.wants then
            null
          else
            "nginx does not want the native-boot publisher"
        )
        (
          if spore.services.dnsmasq.settings."tftp-single-port" or [ ] == [ true ] then
            null
          else
            "dnsmasq TFTP transfers leave port 69"
        )
        (
          if lib.hasInfix "find_data_partition" grow.script && !(lib.hasInfix "mkfs.ext4 -F" grow.script) then
            null
          else
            "first-boot storage does not safely reuse partition state"
        )
        (
          if
            lib.elem "grow-root-and-partition-storage.service" spore.systemd.services.register-nix-paths.requires
          then
            null
          else
            "Nix registration does not require storage setup"
        )
        (
          if
            lib.all (unit: lib.elem unit spore.systemd.services.nfs-data-directories.requiredBy) [
              "nfs-server.service"
              "nfs-mountd.service"
            ]
          then
            null
          else
            "NFS does not require the data mount check"
        )
        (
          if !(spore.services.dnsmasq.settings ? "dhcp-range") then
            null
          else
            "dnsmasq could hand out leases or answer DHCP beside UniFi's"
        )
        (
          if
            !(spore.systemd.services ? tinkerbell)
            && !(spore.systemd.services ? tinkerbell-rbac)
            && !(spore.environment.etc ? "tinkerbell/kubeconfig")
            && lib.all closed [
              6443
              42113
            ]
          then
            null
          else
            "spore still exposes the retired Tinkerbell service"
        )
        (
          if
            fleetd.environment.FLEET_EXECUTOR == "boot"
            && fleetd.environment.FLEET_BMC == "native"
            && fleetd.restartIfChanged
            && !(fleetd.environment ? FLEET_KUBE_SERVER)
            && !(lib.elem "tinkerbell.service" (fleetd.wants ++ fleetd.after))
            && !(lib.any (
              credential: lib.hasInfix "/tinkerbell/" credential
            ) fleetd.serviceConfig.LoadCredential)
          then
            null
          else
            "fleetd must run boot/native without the retired Tinkerbell API"
        )
        (
          if
            fleetd.environment ? FLEET_CLUSTER_TOKEN_FILE
            && fleetd.environment ? FLEETD_TLS_CERT
            && fleetd.environment ? FLEETD_TLS_KEY
            && fleetd.environment ? FLEET_TFTP_DIR
            && fleetd.environment ? FLEET_KEA_SOCKET
            && spore.homelab.hookosSyslog.enable
          then
            null
          else
            "fleetd loses folly access, enrollment TLS, Kea or TFTP, or spore loses HookOS syslog"
        )
        (
          if lib.hasInfix "spore_native_boot_artifact_available" probe.script then
            null
          else
            "native-boot HTTP probe does not publish its metric"
        )
      ];
    in
    require "spore-reliability" (failures == [ ]) (lib.concatStringsSep "; " failures);

  boot-plane =
    let
      anchors = lib.filterAttrs (_: c: c.networking.vlans ? bootstrap) configs;
      keaHosts = namesWhere (c: c.services.kea.dhcp4.enable) configs;
      keaBroken =
        c:
        c.services.kea.dhcp4.enable
        && (
          let
            text = c.services.kea.dhcp4.configFile.text;
          in
          !(lib.hasInfix ''"dhcp-socket-type":"udp"'' text)
          || !(lib.hasInfix ''"interfaces":["bootstrap/'' text)
        );
      refused = [
        22
        111
        2049
        3900
        3901
        4000
        4001
        4002
        6443
        8081
        9100
        9113
        9253
        9988
      ];
      firewallBroken =
        c:
        let
          fw = c.networking.firewall;
          lines = map lib.trim (lib.splitString "\n" fw.extraCommands);
          rules = tool: lib.filter (lib.hasPrefix "${tool} -w -A nixos-fw-bootstrap ") lines;
          jump =
            tool:
            "${tool} -w -I nixos-fw ${
              toString (lib.length fw.trustedInterfaces + 2)
            } -i bootstrap -j nixos-fw-bootstrap";
          admits =
            port: rule:
            let
              range = builtins.match ".*--dport ([0-9]+):([0-9]+) .*" rule;
            in
            lib.hasInfix "--dport ${toString port} " rule
            || (range != null && lib.toInt (lib.head range) <= port && port <= lib.toInt (lib.last range));
        in
        lib.any
          (
            tool:
            !(lib.elem (jump tool) lines) || lib.last (rules tool) != "${tool} -w -A nixos-fw-bootstrap -j DROP"
          )
          [
            "iptables"
            "ip6tables"
          ]
        || lib.any (rule: lib.any (port: admits port rule) refused) (rules "iptables")
        || lib.any (
          rule: !(lib.hasInfix "-p icmpv6" rule) && rule != "ip6tables -w -A nixos-fw-bootstrap -j DROP"
        ) (rules "ip6tables");
      broken = namesWhere (
        c:
        let
          dnsmasq = c.services.dnsmasq.settings;
        in
        dnsmasq ? "dhcp-range"
        || dnsmasq.port != [ 0 ]
        || dnsmasq."tftp-single-port" or [ ] != [ true ]
        || firewallBroken c
        || keaBroken c
      ) anchors;
    in
    require "boot-plane"
      (lib.attrNames anchors == [ "spore" ] && keaHosts == [ "spore" ] && broken == [ ])
      "hosts on the bootstrap VLAN: ${lib.concatStringsSep ", " (lib.attrNames anchors)}; hosts running Kea: ${lib.concatStringsSep ", " keaHosts}; misconfigured: ${lib.concatStringsSep ", " broken}";

  spire-devid =
    let
      extend = module: (nixosConfigurations.spore.extendModules { modules = [ module ]; }).config;
      testChain = pkgs.writeText "test-devid-chain.pem" "";
      ekOnly = extend { homelab.spire.devid.enable = lib.mkForce false; };
      both = extend {
        homelab.spire.devid = {
          enable = lib.mkForce true;
          caChains = [ testChain ];
        };
      };
      devidOnly = extend {
        homelab.spire = {
          ekHashes = lib.mkForce [ ];
          devid = {
            enable = lib.mkForce true;
            caChains = [ testChain ];
          };
        };
      };
      keyed = extend {
        homelab.spire.entries = lib.mkForce [
          {
            spiffeID = "spiffe://lolwtf.ca/node/riptide";
            selectors = [ "tpm:pub_hash:test" ];
          }
          {
            spiffeID = "spiffe://lolwtf.ca/node/riptide";
            key = "tpm_devid";
            selectors = [ "tpm_devid:subject:cn:riptide" ];
          }
        ];
      };
      attestors =
        c:
        lib.attrNames (
          lib.filterAttrs (_: v: v != null) c.services.spire.server.settings.plugins.NodeAttestor
        );
      sync = c: c.systemd.services.spire-server-entries.script;
      devidData = both.services.spire.server.settings.plugins.NodeAttestor.tpm_devid.plugin_data;
      failures = lib.filter (failure: failure != null) [
        (if attestors ekOnly == [ "tpm" ] then null else "devid.enable off still runs tpm_devid")
        (
          if
            attestors both == [
              "tpm"
              "tpm_devid"
            ]
          then
            null
          else
            "both switches on does not run both attestors: ${toString (attestors both)}"
        )
        (
          if attestors devidOnly == [ "tpm_devid" ] && !(devidOnly.environment.etc ? "spire/tpm-hashes") then
            null
          else
            "an empty ekHashes leaves the EK attestor or its allow list"
        )
        (
          if
            lib.hasInfix "spire-devid-ca.pem" devidData.devid_ca_path
            && lib.hasInfix "spire-endorsement-ca.pem" devidData.endorsement_ca_path
          then
            null
          else
            "tpm_devid does not read the DevID and endorsement CA files"
        )
        (
          if lib.any (e: e.parentID == null) (ekOnly.homelab.spire.entries ++ both.homelab.spire.entries) then
            "spore declares a node alias, which fleetd's file holds"
          else
            null
        )
        (
          let
            lines = lib.splitString "\n" (lib.replaceStrings [ "'" ] [ "" ] (sync keyed));
            ids = map (line: lib.elemAt (lib.splitString " " line) 1) (
              lib.filter (
                line: lib.hasPrefix "apply " line && lib.hasInfix " -spiffeID spiffe://lolwtf.ca/node/riptide " line
              ) lines
            );
          in
          if lib.length ids == 2 && lib.unique ids == ids then
            null
          else
            "the entry sync does not give two keyed aliases of one node distinct IDs"
        )
      ];
    in
    require "spire-devid" (failures == [ ]) (lib.concatStringsSep "; " failures);

  inventory-reader =
    let
      read =
        text:
        import ./inventory.nix {
          inherit lib;
          path = builtins.toFile "nodes.yaml" text;
        };
      reads = text: (builtins.tryEval (builtins.deepSeq (read text) true)).success;
      models = "models:\n  m:\n    disk: /dev/sda\n    tpm: \"2.0\"\n    name: M\n";
      sample = read ''
        # A comment.
        models:
          g5: # a model
            name: HP EliteDesk 800 G5 Desktop Mini
            disk: /dev/nvme0n1
            tpm: "2.0"  # quoted, then a comment
            amt: true
            secure_boot: true
        nodes:
          riptide: # g5
            model: g5
            serial: MXL0172Q6L
            class: worker-g5          # talos_class
            nested:
              type: amt
            address: 10.0.0.12
          "quoted":
            model: g5
            tpm: '1.2'
            amt: false
        other:
          ignored: 1
      '';
      refused = {
        "a tab-indented key" = models + "nodes:\n  a:\n\tmodel: m\n";
        "a key three spaces in" = models + "nodes:\n  a:\n   model: m\n";
        "a flow sequence" = models + "nodes:\n  a:\n    model: m\n    tags: [a, b]\n";
        "a deep line under a scalar" = models + "nodes:\n  a:\n    model: m\n      y: z\n";
        "a repeated node" = models + "nodes:\n  a:\n    model: m\n  a:\n    model: m\n";
        "a repeated key" = models + "nodes:\n  a:\n    model: m\n    model: m\n";
        "a key before any node" = models + "nodes:\n    model: m\n";
        "an unknown model" = models + "nodes:\n  a:\n    model: other\n";
        "no models key" = "nodes:\n  a:\n    model: m\n";
        "no nodes key" = models;
      };
      failures =
        lib.optional (
          sample != {
            riptide = {
              model = "g5";
              serial = "MXL0172Q6L";
              class = "worker-g5";
              address = "10.0.0.12";
              disk = "/dev/nvme0n1";
              tpm = "2.0";
              amt = true;
              secure_boot = true;
            };
            quoted = {
              model = "g5";
              disk = "/dev/nvme0n1";
              tpm = "1.2";
              amt = false;
              secure_boot = true;
            };
          }
        ) "the sample reads as ${builtins.toJSON sample}"
        ++ lib.optional (
          read (lib.replaceStrings [ "\n" ] [ "\r\n" ] (models + "nodes:\n  a:\n    model: m\n")) != {
            a = {
              model = "m";
              disk = "/dev/sda";
              tpm = "2.0";
            };
          }
        ) "CRLF line ends change the result"
        ++ lib.optional (read (models + "nodes: {}\n") != { }) "an empty fleet does not read as no nodes"
        ++ lib.mapAttrsToList (what: _: "${what} is accepted") (lib.filterAttrs (_: reads) refused);
    in
    require "inventory-reader" (failures == [ ]) (lib.concatStringsSep "; " failures);

  fleet-unique-uids =
    let
      clashing = namesWhere (
        c:
        let
          uids = lib.mapAttrsToList (_: u: u.uid) (
            lib.filterAttrs (_: u: u.isNormalUser && u.uid != null) c.users.users
          );
        in
        lib.length (lib.unique uids) != lib.length uids
      ) configs;
    in
    require "fleet-unique-uids" (
      clashing == [ ]
    ) "hosts with two normal users sharing a uid: ${lib.concatStringsSep ", " clashing}";

  fleet-boot-image =
    let
      image = pkgs.callPackage ../images/fleet-boot.nix { };
      hookos = pkgs.callPackage ../images/hookos-folly.nix { };
      pins = lib.importJSON ../../clusters/folly/talos/netboot.json;
      words = lib.splitString " " image.cmdline;
      bootWords = lib.splitString " " image.bootCmdline;
      alpinePinned =
        builtins.match "ghcr.io/jonpulsifer/fleet-boot-alpine@sha256:[0-9a-f]{64}" pins.fleet_boot_alpine_image
        != null;
      alpineEmpty = lib.hasSuffix "@sha256:${lib.concatStrings (lib.replicate 64 "0")}" pins.fleet_boot_alpine_image;
      shared = lib.filter (
        w:
        lib.any (k: lib.hasPrefix "${k}=" w) [
          "fleet_attest_url"
          "fleet_ntp_server"
          "syslog_host"
        ]
      ) (lib.splitString " " hookos.cmdline);
      units = image.config.boot.initrd.systemd.units;
      failures =
        lib.optional (lib.length shared != 3) "HookOS's command line lost a key fleet-boot shares"
        ++ map (w: "fleet-boot's command line lacks ${w}, which HookOS's has") (
          lib.filter (w: !(lib.elem w words)) shared
        )
        ++ lib.optional (
          !(lib.elem "rd.systemd.unit=fleet-boot.target" words)
        ) "fleet-boot does not boot fleet-boot.target"
        ++ lib.optional (
          !(units ? "fleet-boot.target" && units ? "fleet-boot.service")
        ) "the initrd defines no fleet-boot target or service"
        ++ lib.optional (lib.any (lib.hasPrefix "worker_id=") words) "fleet-boot's command line names a worker"
        ++ lib.optional (lib.any (lib.hasPrefix "rd.systemd.unit=") bootWords) "the words every fleet-boot image shares name a systemd unit"
        ++ lib.optional (
          image.cmdline != "rd.systemd.unit=fleet-boot.target ${image.bootCmdline}"
        ) "fleet-boot's command line is not its unit before the shared words"
        ++ lib.optional (
          !alpinePinned
        ) "netboot.json's fleet_boot_alpine_image is not ghcr.io/jonpulsifer/fleet-boot-alpine by digest"
        ++ lib.optional (
          !(lib.elem pins.menu_default [
            "hookos"
            "fleetboot"
            "alpine"
          ])
        ) "netboot.json's menu_default is none of hookos, fleetboot and alpine"
        ++ lib.optional (
          pins.menu_default == "alpine" && alpineEmpty
        ) "the iPXE menu boots alpine by default, but netboot.json pins no Alpine fleet-boot image yet"
        ++
          lib.optional ((spore.homelab.fleetd.executor == "boot") != (pins.menu_default != "hookos"))
            "spore's fleetd executor is ${spore.homelab.fleetd.executor} and the iPXE menu boots ${pins.menu_default} by default"
        ++ lib.optional (
          !(pkgs ? ${pins.fleet_boot.kernel})
        ) "netboot.json's fleet_boot.kernel names no nixpkgs kernel package set";
    in
    pkgs.runCommand "check-fleet-boot-image"
      {
        drvPath = builtins.unsafeDiscardOutputDependency image.drvPath;
      }
      (
        if failures == [ ] then
          "touch $out"
        else
          throw "check 'fleet-boot-image' failed: ${lib.concatStringsSep "; " failures}"
      );

  rex-fleet =
    let
      directHosts = [
        "spore"
        "capsule"
        "forge"
        "homepi4"
        "weatherpi4"
      ];
      rexHosts = directHosts ++ [
        "cloudpi4"
        "oldboy"
      ];
      nonRexHosts = [
        "radiopi0"
        "blinkypi0"
        "iso"
        "netboot"
        "node-nixos"
      ];
      badRex = lib.filter (
        name:
        let
          c = configs.${name};
          login = c.services.rex.loginServer;
          owner = c.home-manager.users.jawn.services.rex or { };
          direct = lib.elem name directHosts;
          rexSvc = c.systemd.services.rex-login-server;
          tsIfPorts = c.networking.firewall.interfaces.tailscale0.allowedTCPPorts or [ ];
          allPorts = c.networking.firewall.allowedTCPPorts or [ ];
        in
        !login.enable
        || (owner.enable or false) != direct
        || (
          direct
          && (
            owner.webSocketOriginPatterns != [ "https://crew.kthx.dev" ]
            || owner.extraListen != [ ]
            || owner.allowAnonymous
            || owner.tailscale.enable
          )
        )
        || !login.tailscaleServe.enable
        || login.tailscaleServe.httpsPort != 7297
        || !(lib.elem "tailnet://:7298" login.extraListen)
        || !(lib.elem 7298 tsIfPorts)
        || (lib.elem 7298 allPorts)
        || !c.users.users.jawn.linger
        || !c.users.users.rowbutt.linger
        || !(lib.elem "--ssh" c.services.tailscale.extraSetFlags)
        || !(lib.elem "rex-tailscale-serve.service" (rexSvc.upholds or [ ]))
        || !(lib.hasInfix "tailscale wait" (rexSvc.serviceConfig.ExecStartPre or ""))
      ) rexHosts;
      badNonRex = lib.filter (name: configs.${name}.services.rex.loginServer.enable) nonRexHosts;
      failures =
        lib.optional (badRex != [ ]) "rex fleet misconfigured on: ${lib.concatStringsSep ", " badRex}"
        ++ lib.optional (
          badNonRex != [ ]
        ) "rex login server unexpectedly enabled on: ${lib.concatStringsSep ", " badNonRex}";
    in
    require "rex-fleet" (failures == [ ]) (lib.concatStringsSep "; " failures);
}
