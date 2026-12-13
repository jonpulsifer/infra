{
  config,
  inputs,
  lib,
  pkgs,
  modulesPath,
  ...
}:
{
  imports = [
    inputs.nixos-hardware.nixosModules.raspberry-pi-1
    (modulesPath + "/profiles/base.nix")
    (modulesPath + "/installer/sd-card/sd-image.nix")
  ];

  documentation.enable = false;

  environment.systemPackages = [ pkgs.wiringpi ];

  nixpkgs.buildPlatform.system = "aarch64-linux";
  nixpkgs.hostPlatform = lib.systems.examples.raspberryPi;

  nixpkgs.overlays = [
    (final: prev: {
      efivar = prev.runCommand "empty-efivar" { } "mkdir $out";
      efibootmgr = prev.runCommand "empty-efibootmgr" { } "mkdir $out";
    })
  ];

  hardware.enableRedistributableFirmware = true;

  boot = {
    kernelPatches = [
      {
        name = "pi-zero-minimal-kernel-config";
        patch = null;
        structuredExtraConfig =
          let
            disabled = lib.mkForce lib.kernel.no;
          in
          {
            BCM2711_THERMAL = disabled;
            CLK_BCM2711_DVP = disabled;
            PWM_RP1 = disabled;
            SND_RP1_AUDIO_OUT = disabled;
            VIDEO_RP1_CFE = disabled;

            I2C_DESIGNWARE_CORE = disabled;
            I2C_DESIGNWARE_PCI = disabled;
            I2C_DESIGNWARE_PLATFORM = disabled;
            I2C_DESIGNWARE_SLAVE = disabled;

            MEDIA_SUPPORT = disabled;
            IIO = disabled;
            BT = disabled;
            CAN = disabled;
            NFC = disabled;
            WWAN = disabled;
            HAMRADIO = disabled;

            PCCARD = disabled;
            ATA = disabled;
            MD = disabled;
            BLK_DEV_DM = disabled;
          };
      }
    ];

    supportedFilesystems = lib.mkForce [
      "ext4"
      "vfat"
    ];

    initrd = {
      availableKernelModules = lib.mkForce [ "mmc_block" ];
      kernelModules = lib.mkForce [ ];
    };
  };

  hardware.raspberry-pi.firmware.uboot.package = pkgs.ubootRaspberryPiZero;

  sdImage = {
    compressImage = true;
    firmwareSize = 128;
    populateRootCommands = ''
      mkdir -p ./files/boot
      ${config.boot.loader.generic-extlinux-compatible.populateCmd} -c ${config.system.build.toplevel} -d ./files/boot
    '';
  };
}
