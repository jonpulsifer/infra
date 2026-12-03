{ lib, ... }:
{
  imports = [
    ../profiles/anchor.nix
    ../profiles/pi5-nvme.nix
    ../services/garage.nix
    ../services/netbox.nix
    ../system/sops.nix
  ];

  homelab.garage = {
    enable = true;
    site = "folly";
    dataDir = "/var/lib/garage";
    clustered = true;
    bootstrap = false;
  };

  homelab.yubikey.enable = true;
  homelab.yubikey.serial = 7126381;

  sops.defaultSopsFile = ../secrets/capsule.sops.yaml;

  sdImage = {
    rootVolumeLabel = lib.mkForce "NIXOS_DNS";
    firmwarePartitionName = lib.mkForce "FW_DNS";
  };
}
