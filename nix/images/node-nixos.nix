{
  config,
  lib,
  pkgs,
  modulesPath,
  ...
}:
let
  efiArch = pkgs.stdenv.hostPlatform.efiArch;
  stateDir = "/var/lib/fleet";
  fleetSeed = pkgs.callPackage ../../apps/fleetd/fleet-seed.nix { };
in
{
  imports = [
    (modulesPath + "/image/repart.nix")
    ../hardware/x86
  ];

  system.image.id = "nixos-node";
  system.name = "nixos-node";

  image.repart = {
    name = "nixos-node";
    sectorSize = 512;
    partitions = {
      "10-esp" = {
        contents."/EFI/BOOT/BOOT${lib.toUpper efiArch}.EFI".source =
          "${config.system.build.uki}/${config.system.boot.loader.ukiFile}";
        repartConfig = {
          Type = "esp";
          Format = "vfat";
          Label = "ESP";
          SizeMinBytes = "512M";
          SizeMaxBytes = "512M";
        };
      };
      "20-root" = {
        storePaths = [ config.system.build.toplevel ];
        repartConfig = {
          Type = "root";
          Format = "ext4";
          Label = "root";
          Minimize = "guess";
          GrowFileSystem = true;
        };
      };
    };
  };

  fileSystems = {
    "/" = {
      device = "/dev/disk/by-partlabel/root";
      fsType = "ext4";
      autoResize = true;
    };
    "/boot" = {
      device = "/dev/disk/by-partlabel/ESP";
      fsType = "vfat";
      options = [ "umask=0077" ];
    };
  };

  boot = {
    loader = {
      grub.enable = false;
      systemd-boot.enable = false;
      efi.canTouchEfiVariables = false;
    };
    initrd = {
      systemd.enable = true;
      systemd.repart.enable = true;
      availableKernelModules = [
        "nvme"
        "sd_mod"
        "virtio_pci"
        "virtio_blk"
        "virtio_scsi"
      ];
    };
    kernelParams = [
      "console=ttyS0,115200"
      "console=tty0"
    ];
  };

  systemd.repart.partitions = {
    "10-esp".Type = "esp";
    "20-root" = {
      Type = "root";
      GrowFileSystem = true;
    };
  };

  nix.enable = false;
  nix.gc.automatic = lib.mkForce false;
  system.switch.enable = false;
  system.autoUpgrade.enable = false;

  networking.hostName = "";

  homelab.fleet.rex = false;

  systemd.services.fleet-seed = {
    description = "Fetch the fleet seed on first boot";
    unitConfig = {
      ConditionPathExists = "!${stateDir}/seed.json";
      RequiresMountsFor = [
        "/boot"
        stateDir
      ];
      StartLimitIntervalSec = 0;
    };
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      Restart = "on-failure";
      RestartSec = 15;
      StateDirectory = "fleet";
      StateDirectoryMode = "0700";
      UMask = "0077";
      ReadOnlyPaths = [ "/boot" ];
      ExecStart = lib.getExe fleetSeed;
    };
  };
}
