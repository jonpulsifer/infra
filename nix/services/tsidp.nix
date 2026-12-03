{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.homelab.tsidp;
  login = (lib.importJSON ../../clusters/base/config/kube-login.json).providers.tailscale;
  issuer = "https://${login.hostname}.${(import ../lib/fleet.nix).tailnet}";
  metricsDir = "/var/lib/prometheus-node-exporter-text-files";

  tsidp =
    (pkgs.tsidp.override {
      buildGoModule = pkgs.buildGoModule.override { go = pkgs.go_1_27; };
    }).overrideAttrs
      (
        finalAttrs: _: {
          version = "0.0.18";
          src = pkgs.fetchFromGitHub {
            owner = "tailscale";
            repo = "tsidp";
            tag = "v${finalAttrs.version}";
            hash = "sha256-oL+WH5iFVRd0erh3KfJrvUMIpZraomHoRzo5sh3duu0=";
          };
          vendorHash = "sha256-X3o71xgGBFJM3Sspb+223NYsDwJ3jf+9lCWQxS6JDA8=";
          ldflags = [ "-X github.com/tailscale/tsidp/server.version=v${finalAttrs.version}" ];
        }
      );
in
{
  options.homelab.tsidp = {
    enable = lib.mkEnableOption "tsidp, the tailnet's OIDC provider";

    tags = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "tag:tsidp" ];
      description = "Tags the node advertises at its first registration. The OAuth client must be allowed them, and the tailnet policy gives them the funnel node attribute.";
    };
  };

  config = lib.mkIf cfg.enable {
    services.tsidp = {
      enable = true;
      package = tsidp;
      settings = {
        hostName = login.hostname;
        enableFunnel = true;
        enableSts = false;
      };
    };

    sops.secrets."tsidp/authkey" = { };

    systemd.services.tsidp = {
      environment = {
        TS_AUTHKEY_FILE = "%d/authkey";
        TS_ADVERTISE_TAGS = lib.concatStringsSep "," cfg.tags;
      };
      serviceConfig.LoadCredential = "authkey:${config.sops.secrets."tsidp/authkey".path}";
    };

    systemd.services.tsidp-check = {
      description = "Export whether tsidp serves its issuer through Funnel";
      path = [
        pkgs.coreutils
        pkgs.curl
        pkgs.jq
      ];
      serviceConfig = {
        Type = "oneshot";
        UMask = "0022";
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectHome = true;
        ProtectSystem = "strict";
        ReadWritePaths = [ metricsDir ];
      };
      script = ''
        set -u
        serving=0
        got=$(curl -fsS --max-time 20 --doh-url https://1.1.1.1/dns-query ${issuer}/.well-known/openid-configuration | jq -r .issuer) || true
        [ "$got" = ${issuer} ] && serving=1
        metrics=$(mktemp ${metricsDir}/.tsidp-check.XXXXXX)
        trap 'rm -f "$metrics"' EXIT
        printf '# HELP tsidp_issuer_serving Whether tsidp serves its discovery document through Funnel with the expected issuer.\n# TYPE tsidp_issuer_serving gauge\ntsidp_issuer_serving %s\n' "$serving" >"$metrics"
        # node_exporter reads the textfile directory as its own user.
        chmod 0644 "$metrics"
        mv "$metrics" ${metricsDir}/tsidp-check.prom
        trap - EXIT
      '';
    };

    systemd.timers.tsidp-check = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnBootSec = "5m";
        OnUnitActiveSec = "5m";
      };
    };
  };
}
