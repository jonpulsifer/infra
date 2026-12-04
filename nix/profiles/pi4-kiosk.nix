{ ... }:
let
  fleet = import ../lib/fleet.nix;
in
{
  imports = [
    ../hardware/pi4
    ../services/iperf3.nix
    ../services/kiosk.nix
  ];

  networking.wireless.enable = true;

  services.kiosk = {
    enable = true;
    container = false;
    url = fleet.hubUrl;
  };
}
