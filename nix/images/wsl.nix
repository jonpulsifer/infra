{
  lib,
  pkgs,
  inputs,
  ...
}:
{
  imports = [
    inputs.nixos-wsl.nixosModules.default
    ../system/home-manager.nix
    ../system/user.nix
    ../system/nixos.nix
    ../system/mise-dotfiles.nix
    ./wsl-home.nix
  ];

  nixpkgs.config.allowUnfree = true;

  networking.hostName = "nixos";
  system.autoUpgrade.flake = lib.mkForce "git+https://github.com/jonpulsifer/infra.git#wsl";

  boot.binfmt.emulatedSystems = [ "aarch64-linux" ];
  systemd.services.systemd-binfmt.unitConfig.ConditionPathIsReadWrite = "/proc/sys/fs/binfmt_misc";
  wsl.interop.register = true;

  wsl = {
    enable = true;
    defaultUser = "jawn";
    useWindowsDriver = true;
    ssh-agent.enable = true;
  };

  i18n.defaultLocale = "en_US.UTF-8";

  services.resolved.enable = lib.mkForce false;

  environment.systemPackages = [
    pkgs.wget
    pkgs.python3
    pkgs.bubblewrap
  ];

  users.users.jawn.linger = true;

  home-manager.users.jawn = {
    imports = [ inputs.rex.homeManagerModules.default ];
    programs.rex = {
      enable = true;
      sshGuard = false;
    };
    services.rex = {
      enable = true;
      tailscale = {
        enable = true;
        allowTailnetMembers = true;
      };
      webSocketOriginPatterns =
        let
          fleet = import ../lib/fleet.nix;
        in
        [
          "https://crew.kthx.dev"
          "https://kthx.${fleet.dnsZone}"
          "https://kthx.${fleet.tailnet}"
          "https://kthx-folly.${fleet.tailnet}"
        ];
    };
  };

  programs.ssh.extraConfig = lib.mkAfter ''
    Include ${
      inputs.rex.packages.${pkgs.stdenv.hostPlatform.system}.rex
    }/share/rex/ssh_config.d/50-rex.conf
  '';

  environment.interactiveShellInit = ''
    if [ -n "''${REX_BIN_DIR:-}" ]; then
      export PATH="$REX_BIN_DIR:$PATH"
    fi
  '';

  programs.zsh.enable = true;
}
