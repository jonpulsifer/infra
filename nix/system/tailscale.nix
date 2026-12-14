{
  config,
  lib,
  pkgs,
  inputs,
  tags,
  ...
}:
let
  system = pkgs.stdenv.hostPlatform.system;
  tailscalePkg =
    if pkgs.stdenv.buildPlatform.system == system && inputs.unstable.legacyPackages ? ${system} then
      inputs.unstable.legacyPackages.${system}.tailscale
    else
      pkgs.tailscale;
  tailscaleOffloadScript = pkgs.writeShellScript "tailscale-transport-layer-offloads" ''
    set -u

    interfaces="$(${pkgs.iproute2}/bin/ip -o route show default 2>/dev/null | ${pkgs.gawk}/bin/awk '{print $5}' | ${pkgs.coreutils}/bin/sort -u)"

    if [ -z "$interfaces" ]; then
      for path in /sys/class/net/*; do
        iface="''${path##*/}"
        [ -e "/sys/class/net/$iface/device" ] || continue
        interfaces="$interfaces $iface"
      done
    fi

    for iface in $interfaces; do
      case "$iface" in
        lo|tailscale*|cilium*|lxc*|veth*|docker*|br-*|flannel*|kube*)
          continue
          ;;
      esac

      ${pkgs.ethtool}/bin/ethtool -K "$iface" rx-udp-gro-forwarding on rx-gro-list off || true
    done
  '';
in
{
  environment.systemPackages = lib.mkIf config.services.tailscale.enable [
    config.services.tailscale.package
  ];

  services.resolved = {
    enable = true;
    settings.Resolve.DNSSEC = "false";
  };

  services.tailscale =
    let
      tagsString = lib.concatStringsSep "," (lib.map (tag: "tag:${tag}") tags);
    in
    {
      enable = true;
      package = tailscalePkg;
      extraUpFlags = lib.optionals (tags != [ ]) [ "--advertise-tags=${tagsString}" ];
      extraSetFlags = [
        "--accept-routes=false"
        "--ssh"
      ];
    };

  assertions = lib.optional (config.services.tailscale.authKeyFile != null) {
    assertion = tags != [ ];
    message = "Tailscale credential-backed enrollment requires at least one advertised tag";
  };

  systemd.services.tailscale-transport-layer-offloads = {
    enable = config.services.tailscale.enable;
    description = "Linux optimizations for subnet routers and exit nodes";
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = tailscaleOffloadScript;
    };
  };
}
