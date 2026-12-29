{
  pkgs ? import <nixpkgs> { },
}:
with pkgs;
let
  packages = [
    cilium-cli
    fluxcd
    git
    google-cloud-sdk
    kubectl
    kubernetes-helm
    mise
    nix
    nixos-rebuild
    opentofu
    python312
    sops
  ];
in
mkShell {
  buildInputs = packages;

  shellHook = ''
    if [ -t 1 ]; then
      ${pkgs.figlet}/bin/figlet -f isometric3 "Infra" | ${dotacat}/bin/dotacat
      echo "Welcome to the infra repo Nix dev shell." | ${dotacat}/bin/dotacat
    fi
  '';
}
