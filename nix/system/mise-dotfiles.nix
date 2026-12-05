{
  config,
  pkgs,
  lib,
  inputs,
  ...
}:
let
  user = config.users.users.jawn;
  dotfilesStore = inputs.dotfiles;
  dotfilesCheckout = "${user.home}/src/github.com/jonpulsifer/dotfiles";
  mise = pkgs.callPackage ../lib/mise.nix { };
  path = lib.makeBinPath [
    mise
    pkgs.bash
    pkgs.coreutils
    pkgs.findutils
    pkgs.gnugrep
    pkgs.gnused
  ];
  asUser = lib.concatStringsSep " " (
    [
      "${pkgs.sudo}/bin/sudo -u ${user.name} -- ${pkgs.coreutils}/bin/env"
      "HOME=${user.home}"
      "PATH=${path}"
      "MISE_YES=1"
      "MISE_OFFLINE=1"
      "MISE_QUIET=1"
      "MISE_TASK_RUN_AUTO_INSTALL=0"
    ]
    ++ lib.optional (config.wsl.enable or false) "WSL_DISTRO_NAME=\"\${WSL_DISTRO_NAME:-NixOS}\""
  );
in
lib.mkIf (config.homelab.fleet.miseDotfiles && (user.isNormalUser or false)) {
  system.activationScripts.miseDotfiles = {
    deps = [
      "users"
      "groups"
    ];
    text = ''
      dotfilesSource=${dotfilesStore}
      if [ -f ${dotfilesCheckout}/mise.toml ]; then
        dotfilesSource=${dotfilesCheckout}
      fi
      ${asUser} ${mise}/bin/mise trust -y "$dotfilesSource" || true
      ${asUser} ${mise}/bin/mise --cd "$dotfilesSource" run dotfiles:deploy \
        || echo "miseDotfiles: dotfiles:deploy failed with exit $?; the errors above say why" >&2
    '';
  };
}
