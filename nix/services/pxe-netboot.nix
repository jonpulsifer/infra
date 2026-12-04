{ lib, ... }:
let
  lab = import ../lib/anchor.nix;
in
{
  services.nginx = {
    enable = true;
    virtualHosts."spore-pxe" = {
      default = true;
      root = "/var/lib/tftpboot";
      locations."/" = {
        extraConfig = ''
          autoindex on;
          add_header Last-Modified $date_gmt;
          add_header Cache-Control 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0';
          if_modified_since off;
          expires off;
          etag off;
        '';
      };
    };
  };

  services.nginx.statusPage = true;
  services.prometheus.exporters.nginx = {
    enable = true;
    openFirewall = true;
  };

  networking.firewall.extraCommands =
    lib.concatMapStrings
      (cidr: ''
        iptables -A nixos-fw -p tcp -s ${cidr} --dport 80 -j nixos-fw-accept
      '')
      [
        lab.cidr
        lab.futureCidr
      ];
}
