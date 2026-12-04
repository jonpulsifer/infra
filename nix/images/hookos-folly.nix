{
  lib,
  fetchurl,
  runCommand,
  systemdUkify,
}:
let
  lab = import ../lib/anchor.nix;
  fleet = import ../lib/fleet.nix;
  pins = lib.importJSON ../../clusters/folly/talos/netboot.json;
  tink = lab.bootstrap.hosts.spore;
  cmdline = lib.concatStringsSep " " [
    "facility="
    "syslog_host=${tink}"
    "grpc_authority=enroll.${fleet.dnsZone}:42113"
    "tinkerbell_tls=true"
    "tinkerbell_insecure_tls=false"
    "modules=loop,squashfs,sd-mod,usb-storage"
    "intel_iommu=on"
    "iommu=pt"
    "console=ttyS0,115200"
    "console=tty0"
    "talos.platform=metal"
    "tink_worker_image=${pins.tink_agent_image}"
    "fleet_attest_url=https://enroll.${fleet.dnsZone}/attest"
    "fleet_ntp_server=${tink}"
  ];
  tarball = fetchurl {
    url = "https://github.com/tinkerbell/hook/releases/download/${pins.hookos.version}/hook_latest-lts-x86_64.tar.gz";
    inherit (pins.hookos) sha512;
  };
  ukify = systemdUkify.out;
in
runCommand "hookos-folly-uki"
  {
    passthru = { inherit cmdline; };
  }
  ''
    tar -xzf ${tarball} vmlinuz-latest-lts-x86_64 initramfs-latest-lts-x86_64
    mkdir -p $out
    ${ukify}/bin/ukify build \
      --linux=vmlinuz-latest-lts-x86_64 \
      --initrd=initramfs-latest-lts-x86_64 \
      --stub=${ukify}/lib/systemd/boot/efi/linuxx64.efi.stub \
      --uname=hookos-${pins.hookos.version} \
      --os-release='ID=hookos' \
      --cmdline=${lib.escapeShellArg cmdline} \
      --output=$out/hookos.efi
  ''
