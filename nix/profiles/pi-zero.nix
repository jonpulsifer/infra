{
  lib,
  pkgs,
  ...
}:
{
  imports = [ ../hardware/pi0.nix ];

  networking = {
    wireless = {
      enable = true;
      networks.lab.hidden = true;
    };

    useNetworkd = false;
  };

  system.autoUpgrade.enable = false;

  homelab.fleet = {
    miseDotfiles = false;
    homeManager = false;
    metrics = false;
    terminfo = false;
    rex = false;
  };

  users.users.jawn.packages = lib.mkForce (
    with pkgs;
    [
      git
      unzip
      gnupg
    ]
  );
  users.users.rowbutt.packages = lib.mkForce (
    with pkgs;
    [
      git
      unzip
      gnupg
    ]
  );
}
