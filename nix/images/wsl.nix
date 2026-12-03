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

  programs.zsh.enable = true;
}
