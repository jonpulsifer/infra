{
  config,
  lib,
  inputs,
  ...
}:
{
  imports = [ inputs.rex.nixosModules.default ];

  config = lib.mkIf (config.homelab.fleet.rex && config.services.tailscale.enable) {
    users.users.jawn.linger = true;
    users.users.rowbutt.linger = true;

    services.rex = {
      installClient = true;
      loginServer = {
        enable = true;
        tailscaleServe = {
          enable = true;
          httpsPort = 7297;
        };
        extraListen = [ "tailnet://:7298" ];
        accounts = {
          jawn.principals = [
            "tailscale:jonathan@pulsifer.ca"
            "tailscale:tag:rex-client"
          ];
          rowbutt.principals = [
            "tailscale:tag:crew-rex"
          ];
        };
        defaults = {
          "tailscale:jonathan@pulsifer.ca" = "jawn";
          "tailscale:tag:rex-client" = "jawn";
          "tailscale:tag:crew-rex" = "rowbutt";
        };
      };
    };

    networking.firewall.interfaces.tailscale0.allowedTCPPorts = [ 7298 ];

    systemd.services.rex-login-server = {
      upholds = [ "rex-tailscale-serve.service" ];
      serviceConfig.ExecStartPre = "${config.services.tailscale.package}/bin/tailscale wait";
    };
  };
}
