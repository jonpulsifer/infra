{ config, lib, ... }:
{
  imports = [ ../profiles/pi4-kiosk.nix ];

  services.kiosk.url = lib.mkForce "http://radiopi0.${(import ../lib/fleet.nix).dnsZone}:8077/studio";

  networking.wireless.networks.lab = {
    hidden = true;
    authProtocols = [ "NONE" ];
  };

  systemd.network.wait-online.timeout = 15;

  systemd.services.kiosk-boot = {
    description = "Verify the kiosk boot and recover the last healthy generation";
    wantedBy = [ "multi-user.target" ];
    after = [ "local-fs.target" ];
    restartIfChanged = false;
    path = [ config.nix.package ];
    serviceConfig = {
      Type = "simple";
      StateDirectory = "kiosk-boot";
      WorkingDirectory = "/var/lib/kiosk-boot";
      RemainAfterExit = true;
    };
    script = builtins.readFile ../services/kiosk-boot.sh;
  };

  environment.interactiveShellInit = ''
    if [ -r /var/lib/kiosk-boot/notice ]; then
      cat /var/lib/kiosk-boot/notice
    fi
  '';
}
