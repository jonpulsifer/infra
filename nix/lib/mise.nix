{
  lib,
  stdenvNoCC,
  fetchurl,
}:
let
  # renovate: datasource=github-releases depName=jdx/mise
  version = "2026.12.20";
  assets = {
    x86_64-linux = {
      arch = "x64";
      hash = "sha256-oZUUs+gT1TUqU5k3Lc+7Eo0wQUKUkfLXQwkSU+8feA4=";
    };
    aarch64-linux = {
      arch = "arm64";
      hash = "sha256-wR1tT887WexeNNcjheQyE/T2voimahHPVuiH0jsMJtI=";
    };
  };
  releaseSources = lib.mapAttrs (
    _: asset:
    fetchurl {
      url = "https://github.com/jdx/mise/releases/download/v${version}/mise-v${version}-linux-${asset.arch}-musl.tar.gz";
      inherit (asset) hash;
    }
  ) assets;
  system = stdenvNoCC.hostPlatform.system;
in
stdenvNoCC.mkDerivation {
  pname = "mise";
  inherit version;

  src =
    releaseSources.${system}
      or (throw "mise ${version} has no pinned release for ${system}; set homelab.fleet.miseDotfiles = false");
  passthru = { inherit releaseSources; };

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
