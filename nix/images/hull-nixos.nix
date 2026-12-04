{
  config,
  lib,
  pkgs,
  ...
}:
let
  inherit (config.system.build) toplevel;

  regInfo = pkgs.closureInfo { rootPaths = [ toplevel ]; };

  storeTag = "ro-store";

  runnerRoot = "/var/lib/skiff";

  manifest = {
    kernel = "vmlinux";
    initrd = "initrd";
    cmdline = lib.concatStringsSep " " (
      config.boot.kernelParams
      ++ [
        "init=${toplevel}/init"
        "regInfo=${regInfo}/registration"
      ]
    );
    devices = [
      {
        share = {
          tag = storeTag;
          host = builtins.storeDir;
          ro = true;
        };
      }
    ];
  };
in
{
  boot = {
    kernelParams = [ "console=ttyS0" ];

    loader.grub.enable = false;

    initrd.kernelModules = [
      "virtio_pci"
      "virtiofs"
      "overlay"
    ];

    initrd.availableKernelModules = [ "virtio_net" ];
  };

  fileSystems = {
    "/" = {
      device = "tmpfs";
      fsType = "tmpfs";
      options = [ "mode=0755" ];
    };

    "/nix/.ro-store" = {
      device = storeTag;
      fsType = "virtiofs";
      options = [ "ro" ];
      neededForBoot = true;
    };

    "/nix/.rw-store" = {
      fsType = "tmpfs";
      options = [ "mode=0755" ];
      neededForBoot = true;
    };

    "/nix/store".overlay = {
      lowerdir = [ "/nix/.ro-store" ];
      upperdir = "/nix/.rw-store/upper";
      workdir = "/nix/.rw-store/work";
    };

    "/run/bosun" = {
      device = "bosun";
      fsType = "virtiofs";
      options = [ "ro" ];
    };
  };

  swapDevices = [ ];

  networking = {
    hostName = "skiff";
    useNetworkd = true;
    useDHCP = false;
    firewall.enable = false;
  };

  systemd.network.networks."10-skiff" = {
    matchConfig.Type = "ether";
    networkConfig.DHCP = "ipv4";
    linkConfig.RequiredForOnline = "routable";
  };

  systemd.services.register-nix-paths = {
    unitConfig.DefaultDependencies = false;
    wantedBy = [ "sysinit.target" ];
    before = [
      "sysinit.target"
      "shutdown.target"
      "nix-daemon.socket"
      "nix-daemon.service"
    ];
    after = [ "local-fs.target" ];
    conflicts = [ "shutdown.target" ];
    restartIfChanged = false;
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
    };
    script = ''
      if [[ "$(cat /proc/cmdline)" =~ regInfo=([^ ]*) ]]; then
        ${lib.getExe' config.nix.package.out "nix-store"} --load-db < "''${BASH_REMATCH[1]}"
      fi
    '';
  };

  systemd.services.skiff-runner = {
    description = "the one job this skiff was booted for";
    wantedBy = [ "multi-user.target" ];
    requires = [ "run-bosun.mount" ];
    after = [
      "network-online.target"
      "run-bosun.mount"
    ];
    wants = [ "network-online.target" ];
    path = [ "/run/current-system/sw" ];
    environment = {
      RUNNER_ROOT = runnerRoot;
      HOME = runnerRoot;
      RUNNER_ALLOW_RUNASROOT = "1";
    };
    unitConfig = {
      SuccessAction = "poweroff-force";
      FailureAction = "poweroff-force";
    };
    serviceConfig = {
      Type = "simple";
      StateDirectory = "skiff";
      WorkingDirectory = runnerRoot;
      ExecStart = pkgs.writeShellScript "skiff-runner" ''
        export ACTIONS_RUNNER_INPUT_JITCONFIG="$(< /run/bosun/jitconfig)"
        exec ${lib.getExe' pkgs.github-runner "Runner.Listener"} run
      '';
    };
  };

  programs.nix-ld.enable = true;

  virtualisation.docker.enable = true;

  documentation.enable = false;
  services.timesyncd.enable = false;
  services.logrotate.enable = false;
  systemd.services.docker.wantedBy = lib.mkForce [ ];

  system.build.hull = pkgs.runCommand "hull-nixos" { preferLocalBuild = true; } ''
    mkdir -p $out
    # The `dev` output, not `out`: cloud-hypervisor boots the unstripped ELF
    # directly over PVH, and only that one carries the entry note it needs.
    ln -s ${config.boot.kernelPackages.kernel.dev}/vmlinux $out/${manifest.kernel}
    ln -s ${config.system.build.initialRamdisk}/initrd $out/${manifest.initrd}
    ln -s ${pkgs.writeText "hull.json" (builtins.toJSON manifest)} $out/hull.json
  '';
}
