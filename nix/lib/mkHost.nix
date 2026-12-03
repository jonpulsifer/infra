{
  lib,
  nixosSystem,
  inputs,
}:
let
  baselines = {
    fleet = ../profiles/fleet.nix;
    base = ../profiles/base.nix;
  };
in
{
  mkHost =
    name:
    {
      system ? "x86_64-linux",
      tags ? [ ],
      baseline ? "fleet",
      modules,
    }:
    nixosSystem {
      inherit system;

      modules = [
        baselines.${baseline}
        { networking.hostName = lib.mkOverride 900 name; }
      ]
      ++ modules;

      specialArgs = {
        inherit inputs name tags;
        nixos-raspberrypi = inputs.nixos-raspberrypi;
      };
    };
}
