{
  lib,
  stdenvNoCC,
  fetchurl,
}:
let
  # renovate: datasource=github-releases depName=jdx/mise
  version = "2026.12.19";
  assets = {
    x86_64-linux = {
      arch = "x64";
      hash = "sha256-OwrviMO+4pRUuy3AUEA5VeV1Yz7yF6d9K9LgCwrMrgs=";
    };
    aarch64-linux = {
      arch = "arm64";
      hash = "sha256-VQBfTQoWGXlZG4f6GSBz2/8avP/oaXbVHucfukSA6H8=";
    };
  };
  system = stdenvNoCC.hostPlatform.system;
  asset =
    assets.${system}
      or (throw "mise ${version} has no pinned release for ${system}; set homelab.fleet.miseDotfiles = false");
in
stdenvNoCC.mkDerivation {
  pname = "mise";
  inherit version;

  src = fetchurl {
    url = "https://github.com/jdx/mise/releases/download/v${version}/mise-v${version}-linux-${asset.arch}-musl.tar.gz";
    inherit (asset) hash;
  };

  installPhase = ''
    runHook preInstall
    install -Dm755 bin/mise $out/bin/mise
    install -Dm644 man/man1/mise.1 $out/share/man/man1/mise.1
    runHook postInstall
  '';

  dontFixup = true;

  meta = {
    description = "Polyglot tool version manager, task runner and dotfiles manager";
    homepage = "https://mise.jdx.dev";
    license = lib.licenses.mit;
    mainProgram = "mise";
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
