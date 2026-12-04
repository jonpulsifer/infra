{
  config,
  lib,
  ...
}:
let
  metricsDir = "/var/lib/prometheus-node-exporter-text-files";
in
{
  options.homelab.site = lib.mkOption {
    type = lib.types.str;
    default = "folly";
    description = ''
      The site this anchor serves. The boot plane's paths, metrics labels and committed
      per-site files (terraform/pki/certs, clusters/<site>/) follow it.
    '';
  };

  imports = [
    ../services/anchor-vips.nix
    ../services/coredns-sinkhole.nix
    ../services/yubikey-piv.nix
    ../services/ntp-server.nix
  ];

  config = {
    boot.kernel.sysctl."net.ipv4.ip_nonlocal_bind" = 1;

    services.prometheus.exporters.node = {
      enabledCollectors = [ "textfile" ];
      extraFlags = [ "--collector.textfile.directory=${metricsDir}" ];
    };

    systemd.tmpfiles.rules = [
      "d ${metricsDir} 0755 root root -"
      "r ${metricsDir}/talos-attest.prom"
      "r ${metricsDir}/talos-attest-check.prom"
      "r ${metricsDir}/fleet-controller.prom"
      "r ${metricsDir}/talos-enroll-check.prom"
    ]
    ++ lib.optionals (!(config.services.nginx.virtualHosts ? talos-boot)) [
      "r ${metricsDir}/talos-boot-check.prom"
      "r ${metricsDir}/talos-boot-mirror.prom"
    ];
  };
}
