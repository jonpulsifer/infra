{
  config,
  lib,
  pkgs,
  ...
}:
let
  lab = import ../lib/anchor.nix;
in
{
  options.homelab.nfsServer.dataDevice = lib.mkOption {
    type = lib.types.str;
    default = "/dev/disk/by-partlabel/nfs-data";
    description = "Block device backing the /nfs/data export.";
  };

  config = {
    fileSystems."/nfs/data" = {
      device = config.homelab.nfsServer.dataDevice;
      fsType = "ext4";
      options = [
        "nofail"
        "relatime"
      ];
    };

    systemd.tmpfiles.rules = [
      "d /nfs/data 0755 root root -"
    ];

    systemd.services.nfs-data-directories = {
      description = "Require the data filesystem to be mounted before NFS starts";
      unitConfig.RequiresMountsFor = [ "/nfs/data" ];
      requiredBy = [
        "nfs-server.service"
        "nfs-mountd.service"
      ];
      before = [
        "nfs-server.service"
        "nfs-mountd.service"
      ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
      };
      path = [ pkgs.util-linux ];
      script = "mountpoint -q /nfs/data";
    };

    services.nfs.server = {
      enable = true;
      lockdPort = 4001;
      mountdPort = 4002;
      statdPort = 4000;
      exports = ''
        /nfs/data/                 ${lab.futureCidr}(rw,sync,nohide,no_subtree_check,insecure,all_squash,anonuid=1000,anongid=1000)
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
  };
}
