{ ... }:
{
  imports = [ ../profiles/pi4-kiosk.nix ];

  networking.wireless.networks.lab.hidden = true;
}
