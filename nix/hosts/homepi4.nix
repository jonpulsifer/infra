{ lib, ... }:
{
  imports = [ ../profiles/pi4-kiosk.nix ];

  services.kiosk.url = lib.mkForce "http://radiopi0.${(import ../lib/fleet.nix).dnsZone}:8077/studio";

  networking.wireless.networks.lab.hidden = true;
}
