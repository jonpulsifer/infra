{ ... }:
{
  imports = [
    ../hardware/pi4
    ../services/coredns-sinkhole.nix
    ../services/iperf3.nix
  ];

  networking.wireless.enable = false;
}
