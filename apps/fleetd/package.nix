{
  lib,
  buildGoModule,
  go_1_27,
}:
(buildGoModule.override { go = go_1_27; }) {
  pname = "fleetd";
  version = "0.0.1";
  src = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.unions [
      ./go.mod
      ./go.sum
      ./attest/policy
      ./attest/roots
      ./attest/testdata
      ./fleet/testdata
      (lib.fileset.fileFilter (file: file.hasExt "go") ./.)
      ../../packages/pkcs11signer/go.mod
      ../../packages/pkcs11signer/go.sum
      (lib.fileset.fileFilter (file: file.hasExt "go") ../../packages/pkcs11signer)
    ];
  };
  modRoot = "apps/fleetd";
  vendorHash = "sha256-sANmk3H+qfTHq2Hhk4af2bUYmD0vI664ZBOFWIYw9o4=";
  subPackages = [
    "."
    "cmd/tink-attest"
  ];
  env.CGO_ENABLED = "1";
  preCheck = "export CGO_ENABLED=0";

  meta = {
    description = "Attests folly's machines, issues their LDevIDs, drives their Tinkerbell installs and serves each first boot's Talos config once";
    homepage = "https://github.com/jonpulsifer/infra/tree/main/apps/fleetd";
    license = lib.licenses.mit;
    mainProgram = "fleetd";
    platforms = lib.platforms.linux;
  };
}
