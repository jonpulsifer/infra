{
  lib,
  stdenvNoCC,
  fetchurl,
}:
let
  version = "1.15.0";
  arch =
    {
      x86_64-linux = "amd64";
      aarch64-linux = "arm64";
    }
    .${stdenvNoCC.hostPlatform.system};
  sha256 =
    {
      amd64 = "609de34d0484df86edd70c75b6718e5de7260f11ca7b55cd68bc629d8fccd8da";
      arm64 = "039f7b831dabb96a7811d9e7330a974e9cbf16d6e6f81406a54b1a47ec146399";
    }
    .${arch};
in
stdenvNoCC.mkDerivation {
  pname = "talosctl";
  inherit version;
  src = fetchurl {
    url = "https://github.com/siderolabs/talos/releases/download/v${version}/talosctl-linux-${arch}";
    inherit sha256;
  };
  dontUnpack = true;
  dontFixup = true;
  installPhase = ''
    install -Dm0755 $src $out/bin/talosctl
  '';

  meta = {
    description = "The Talos CLI, at the version fleetd renders with";
    homepage = "https://github.com/siderolabs/talos";
    license = lib.licenses.mpl20;
    mainProgram = "talosctl";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
    ];
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
