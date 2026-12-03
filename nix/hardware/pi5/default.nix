{
  lib,
  name,
  nixos-raspberrypi,
  ...
}:
{
  imports = [
    ./base.nix
    nixos-raspberrypi.nixosModules.sd-image
  ];

  sdImage = {
    compressImage = true;

    rootVolumeLabel = "NIXOS_${lib.toUpper name}";
    firmwarePartitionName = "FW_${lib.toUpper name}";
  };
}
