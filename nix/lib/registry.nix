{
  lib,
  mkHost,
  registry,
  pkgsFor,
}:
let
  isHost = entry: (entry.kind or "host") == "host";
  isPackage = entry: (entry.kind or "host") == "package";

  defaultSystem = "x86_64-linux";
in
rec {
  crossHostModules = {
    spore = [
      {
        services.spore.nativeBootTargets.rackpi5 = {
          package = nixosConfigurations.rackpi5.config.system.build.piBootImg;
          signingKey = "/var/lib/pi-boot-sign/private.pem";
          httpPath = "/rackpi5-ram/";
        };
      }
    ];
  };

  nixosConfigurations = lib.mapAttrs (
    name: entry:
    mkHost name {
      system = entry.system or defaultSystem;
      tags = entry.tags or [ ];
      baseline = entry.baseline or (if isHost entry then "fleet" else "base");
      modules = [
        (entry.module or (../hosts + "/${name}.nix"))
      ]
      ++ (crossHostModules.${name} or [ ]);
    }
  ) (lib.filterAttrs (_: entry: !isPackage entry) registry);

  deployHosts = lib.attrNames (lib.filterAttrs (_: isHost) registry);

  packagesFor =
    system:
    lib.mapAttrs
      (
        name: entry:
        if isPackage entry then
          pkgsFor.${entry.system or defaultSystem}.callPackage entry.module { }
        else
          nixosConfigurations.${name}.config.system.build.${entry.artifact}
      )
      (
        lib.filterAttrs (
          _: entry: (entry ? artifact || isPackage entry) && (entry.packageSystem or defaultSystem) == system
        ) registry
      );
}
