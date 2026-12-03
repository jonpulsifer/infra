{
  callPackage,
  ipxe,
  writeText,
}:
let
  lab = import ../lib/anchor.nix;
  spore = lab.bootstrap.hosts.spore;
  hookos = callPackage ./hookos-folly.nix { };
  fleetBoot = callPackage ./fleet-boot.nix { };
  menuDefault =
    (builtins.fromJSON (builtins.readFile ../../clusters/folly/talos/netboot.json)).menu_default;
  script = writeText "folly-netboot.ipxe" ''
    #!ipxe
    dhcp || goto failed
    set boot-url http://${spore}/talos/folly
    :menu
    menu folly netboot
    item hookos Boot HookOS, attest and wait for a Workflow
    item fleetboot Boot fleet-boot, attest and run what fleetd answers
    item alpine Boot the Alpine fleet-boot, attest and run what fleetd answers
    item enroll Enroll the lab's Secure Boot keys (firmware in Setup Mode)
    item exit Back to the firmware
    choose --timeout 10000 --default ${menuDefault} target || set target ${menuDefault}
    goto ''${target}
    :hookos
    imgfree
    chain --autofree ''${boot-url}/hookos-amd64-secureboot-uki.efi ${hookos.cmdline} || goto failed
    exit 1
    :fleetboot
    imgfree
    chain --autofree ''${boot-url}/fleet-boot-amd64-secureboot-uki.efi ${fleetBoot.cmdline} || goto failed
    exit 1
    :alpine
    imgfree
    chain --autofree ''${boot-url}/fleet-boot-alpine-amd64-secureboot-uki.efi ${fleetBoot.bootCmdline} || goto failed
    exit 1
    :enroll
    sanboot --no-describe ''${boot-url}/metal-amd64-secureboot.iso || goto failed
    :exit
    exit 1
    :failed
    echo folly netboot failed (''${errno}), back to the firmware
    exit 1
  '';
in
(ipxe.override {
  embedScript = script;
  enableDefaultPlatformTargets = false;
  additionalTargets = {
    "bin-x86_64-efi/ipxe.efi" = null;
  };
  firmwareBinary = "ipxe.efi";
}).overrideAttrs
  (old: {
    pname = "ipxe-folly";
    passthru = (old.passthru or { }) // {
      inherit script;
    };
  })
