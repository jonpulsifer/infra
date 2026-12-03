{
  lib,
  pkgs,
  nixos-raspberrypi,
  ...
}:
{
  imports = [
    nixos-raspberrypi.nixosModules.trusted-nix-caches
    nixos-raspberrypi.nixosModules.raspberry-pi-5.base
    nixos-raspberrypi.lib.inject-overlays
  ];

  documentation.enable = false;

  environment.systemPackages = [ pkgs.wiringpi ];

  nixpkgs.hostPlatform = "aarch64-linux";

  boot.supportedFilesystems.zfs = lib.mkForce false;
}
