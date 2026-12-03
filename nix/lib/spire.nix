{
  lib,
  spire,
  buildGoModule,
  fetchFromGitHub,
  go_1_27,
}:
let
  spireWithGo = spire.override { buildGoModule = buildGoModule.override { go = go_1_27; }; };
in
{
  package = spireWithGo.overrideAttrs (
    finalAttrs: _: {
      version = "1.15.5";
      src = fetchFromGitHub {
        owner = "spiffe";
        repo = "spire";
        tag = "v${finalAttrs.version}";
        hash = "sha256-PB9YWdJR7Iy5CXh4fPyp6buUQkijT9SW0Dx5dVGD5z0=";
      };
      vendorHash = "sha256-4DLJ66GyhneMNSLMBb6lUUoYo63zoCDeXWxMv22NRfU=";
      doCheck = false;
    }
  );

  tpmPlugin = buildGoModule {
    pname = "spire-tpm-plugin";
    version = "1.8.7";

    src = fetchFromGitHub {
      owner = "boxboat";
      repo = "spire-tpm-plugin";
      rev = "dc65abf6a51d08c67f0f2b40901344c8a1c7d714";
      hash = "sha256-YFAx+iQGXSUYNEZdbVadTlR/VWXP28+Wk1YJJ2T4lRA=";
    };

    patches = [ ./spire-tpm-plugin-sdk.patch ];

    proxyVendor = true;
    vendorHash = "sha256-6CQ8WXnbYzCQPXXmG6CPsMsMr/uGAJJ/ssV28hsCiag=";

    subPackages = [ "cmd/tpm_attestor_server" ];
    env.CGO_ENABLED = 0;
    ldflags = [
      "-s"
      "-w"
    ];

    meta = {
      description = "TPM 2.0 EK node attestor plugin for the SPIRE server";
      homepage = "https://github.com/boxboat/spire-tpm-plugin";
      license = lib.licenses.asl20;
      mainProgram = "tpm_attestor_server";
    };
  };
}
