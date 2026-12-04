{ lib, ... }:
{
  imports = [
    ../hardware/pi5
    ../hardware/pi5/nvme-hat.nix
  ];

  networking.wireless.enable = lib.mkForce false;
}
