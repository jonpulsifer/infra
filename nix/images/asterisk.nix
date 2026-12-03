{
  asterisk,
  bash,
  cacert,
  coreutils,
  darkhttpd,
  dockerTools,
  gettext,
}:
let
  runtime = [
    asterisk
    bash
    coreutils
    gettext
    darkhttpd
    cacert
  ];

  contentTag = builtins.substring 0 8 (
    builtins.hashString "sha256" (builtins.concatStringsSep ":" (map toString runtime))
  );
in
dockerTools.streamLayeredImage {
  name = "ghcr.io/jonpulsifer/asterisk";
  tag = "${asterisk.version}-${contentTag}";

  contents = runtime;

  extraCommands = ''
    mkdir -p etc/asterisk var/lib/asterisk-db var/log/asterisk var/spool/asterisk var/run/asterisk var/cache/asterisk tmp
    chmod 1777 tmp
  '';

  config = {
    Entrypoint = [ "${asterisk}/bin/asterisk" ];
    Cmd = [
      "-f"
      "-C"
      "/etc/asterisk/asterisk.conf"
    ];
    ExposedPorts = {
      "5060/udp" = { };
      "5060/tcp" = { };
      "8088/tcp" = { };
    };
    Env = [ "SSL_CERT_FILE=${cacert}/etc/ssl/certs/ca-bundle.crt" ];
  };
}
