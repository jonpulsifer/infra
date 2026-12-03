unstable: final: prev: {
  ddnsd = final.callPackage ../../apps/ddnsd/package.nix {
    inherit (unstable.legacyPackages.${final.stdenv.hostPlatform.system}) go_1_27;
  };
}
