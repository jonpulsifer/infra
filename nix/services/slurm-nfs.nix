{ pkgs, ... }:
let
  folly = (import ../lib/networks.nix).folly;
  exportOptions = "rw,sync,no_subtree_check,insecure,no_root_squash";
in
{
  systemd.tmpfiles.rules = [
    "d /srv/slurm 1777 root root -"
  ];

  services.nfs.server = {
    enable = true;
    lockdPort = 4001;
    mountdPort = 4002;
    statdPort = 4000;
    exports = ''
      /srv/slurm  ${folly.nodeCidr}(${exportOptions}) ${folly.podCidr}(${exportOptions})
    '';
  };

  networking.firewall = {
    allowedTCPPorts = [
      111
      2049
      4000
      4001
      4002
    ];
    allowedUDPPorts = [
      111
      2049
      4000
      4001
      4002
    ];
  };

  environment.systemPackages = [ pkgs.nfs-utils ];
}
