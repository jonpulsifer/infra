{
  config,
  lib,
  pkgs,
  inputs,
  ...
}:
let
  sshKeys = lib.splitString "\n" (builtins.readFile inputs.keys);
  rowbuttKeys = [
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKhYENJ/NOSUFerGNB5eIxjxeMNhmosbX62hLgZKNbUp"
    "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQCgTfnjGwwIGyy9fcPjpvoqTqcWRJBKrwKHjLnAHDFTeSBovXa+IFcXkDbSzd/+jIm6NVFBccJaDWlBdhoszNpN/9gQdhG56HmPinlZ5NibC19a/V7j+ya03hRhVNAiyfQh1yaGRV2gzWLsGoccHq+fb86HqILxe1FxwJHCF08azMhGCOwWvDdHoRXxTyQ7lh+5JGMdoXKHr3wUM1uyfdxSu9L0KmjilJ3KCQYP9R5OKrQVbcSkQuDgmw3bKub7GYcykIHu2jBemPswXUhK+GB8AEDqf4e9EwQtJ9pu+eA8XohddYzv54PMX0ZpEIUZZVGL1UlPxAflYsvFcH7m20ZI4Sp5rns6pTu+gol3hdpZbUnkKlE2Pk7KP6o30YTAKmkvtc3X4QPNZGDGtfP+odtJ+Qr/jqZr8Wk7qw4oijYMNCsWFCrAdk2O2kaGxa2NL847JcKZIW8JpUcHq5Oexu+eeXrgtfJanH3FpZOLP12MKcGU2ek3JsHmjXGLPp9mezQHNJPnIBp5AL/WMPTjXIArhcRTmwbJJjlIpUkYP7cFiRjcFGTJYHGdJ1cesDIKWYvNMLa27wuXCboolj41CBGp03eCL0LnktvLkaGhzfXc00rEFlJdX7dnBCqFU+LBZdRKNL0CPompzzgwOaGHBaZVElxzNWY3HG4VXVi0eOr6DQ=="
  ];
  consolePasswordHash = "$6$MyfHzd0UhaiNWR2.$e3CjotacfdkRzNBs/AyIGLkneJCeIZcIVd2zLm5cEoJbSCpKB2ilEAIBtqZQl6xiNgngoFH6dyqyabhwjYVQU/";
in
{
  programs.zsh.enable = true;

  environment.systemPackages = lib.optional config.homelab.fleet.miseDotfiles (
    pkgs.callPackage ../lib/mise.nix { }
  );

  users.mutableUsers = false;
  users.users.root.hashedPassword = consolePasswordHash;

  users.users.jawn = {
    uid = lib.mkForce 1337;
    isNormalUser = true;
    extraGroups = [
      "wheel"
      "tty"
    ]
    ++ lib.optionals (config.virtualisation.docker.enable) [ "docker" ];
    hashedPassword = consolePasswordHash;
    openssh.authorizedKeys.keys = sshKeys;
    shell = pkgs.zsh;
    packages = with pkgs; [
      git
      unzip
      gnupg
    ];
  };

  users.users.rowbutt = {
    uid = 1339;
    isNormalUser = true;
    extraGroups = [
      "wheel"
      "tty"
    ]
    ++ lib.optionals (config.virtualisation.docker.enable) [ "docker" ];
    openssh.authorizedKeys.keys = rowbuttKeys;
    shell = pkgs.zsh;
    packages = with pkgs; [
      git
      unzip
      gnupg
    ];
  };
}
