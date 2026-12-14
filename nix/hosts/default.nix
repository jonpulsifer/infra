{
  cloudpi4 = {
    system = "aarch64-linux";
    tags = [
      "pi4"
      "rex"
    ];
    artifact = "sdImage";
  };
  homepi4 = {
    system = "aarch64-linux";
    tags = [
      "pi4"
      "rex"
    ];
    artifact = "sdImage";
  };
  weatherpi4 = {
    system = "aarch64-linux";
    tags = [
      "pi4"
      "rex"
    ];
    artifact = "sdImage";
  };
  capsule = {
    system = "aarch64-linux";
    tags = [
      "folly"
      "rex"
    ];
    artifact = "sdImage";
  };
  forge = {
    system = "aarch64-linux";
    tags = [
      "lab-host"
      "rex"
    ];
    artifact = "sdImage";
  };
  spore = {
    system = "aarch64-linux";
    tags = [
      "folly"
      "rex"
    ];
    artifact = "sdImage";
  };

  radiopi0 = {
    system = "aarch64-linux";
    artifact = "sdImage";
    packageSystem = "aarch64-linux";
  };
  blinkypi0 = {
    system = "aarch64-linux";
    artifact = "sdImage";
    packageSystem = "aarch64-linux";
  };

  oldboy = {
    tags = [
      "gcp"
      "rex"
    ];
    artifact = "googleComputeImage";
  };

  rackpi5 = {
    system = "aarch64-linux";
    kind = "image";
    artifact = "piBootImg";
  };

  iso = {
    kind = "image";
    baseline = "fleet";
    module = ../images/iso.nix;
    artifact = "isoImage";
  };
  netboot = {
    kind = "image";
    baseline = "fleet";
    module = ../images/netboot.nix;
    artifact = "netbootBundle";
  };
  node-nixos = {
    kind = "image";
    baseline = "fleet";
    module = ../images/node-nixos.nix;
    artifact = "image";
  };
  wsl = {
    kind = "image";
    module = ../images/wsl.nix;
    artifact = "tarballBuilder";
  };
  container = {
    kind = "image";
    module = ../images/container.nix;
    artifact = "tarball";
  };
  gce = {
    kind = "image";
    module = ../images/gce.nix;
    artifact = "googleComputeImage";
  };

  hull-nixos = {
    kind = "image";
    module = ../images/hull-nixos.nix;
    artifact = "hull";
  };

  hull-ubuntu = {
    kind = "package";
    module = ../images/hull-ubuntu.nix;
  };

  hull-build-ubuntu = {
    kind = "package";
    module = ../images/hull-build-ubuntu.nix;
  };

  asterisk-image = {
    kind = "package";
    module = ../images/asterisk.nix;
  };

  ipxe-folly = {
    kind = "package";
    module = ../images/ipxe-folly.nix;
  };
  hookos-folly = {
    kind = "package";
    module = ../images/hookos-folly.nix;
  };
  fleet-boot = {
    kind = "package";
    module = ../images/fleet-boot.nix;
  };
}
