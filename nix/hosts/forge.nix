{ config, ... }:
let
  fleet = import ../lib/fleet.nix;
  lab = import ../lib/anchor.nix;
in
{
  imports = [
    ../profiles/anchor.nix
    ../profiles/pi5-nvme.nix
    ../services/build-host.nix
    ../services/garage.nix
    ../services/openbao.nix
    ../services/slurm-nfs.nix
    ../system/sops.nix
  ];

  homelab.yubikey.enable = true;
  homelab.yubikey.serial = 34074538;
  homelab.openbao.enable = true;
  homelab.openbao.pki.enable = true;
  homelab.openbao.snapshot.enable = true;

  services.buildHost = {
    enable = true;
    ociBuilder = true;
    binaryCache = "harmonia";
    binaryCacheSigningKeyPath = "/run/secrets/harmonia-cache-key";
  };

  homelab.garage = {
    enable = true;
    site = "folly";
    dataDir = "/var/lib/garage";
    clustered = true;
    bootstrap = false;
  };

  sops.defaultSopsFile = ../secrets/forge.sops.yaml;
  sops.secrets."harmonia-cache-key" = { };
  sops.secrets."tailscale-auth-key" = { };

  services.tailscale = {
    authKeyFile = config.sops.secrets."tailscale-auth-key".path;
    authKeyParameters = {
      ephemeral = false;
      preauthorized = true;
    };
  };

  services.nginx = {
    enable = true;
    virtualHosts."forge.${fleet.dnsZone}" = {
      listen = [
        {
          addr = lab.hosts.forge;
          port = 80;
        }
      ];
      locations."/".extraConfig = ''
        proxy_pass http://127.0.0.1:5000;
        proxy_set_header Host $host;
        proxy_redirect http:// https://;
        proxy_http_version 1.1;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
      '';
    };
  };

  sdImage.expandOnBoot = true;
}
