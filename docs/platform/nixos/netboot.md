---
title: Netboot
description: How spore serves boot files and forge's signed recovery image.
---

[spore](../../hosts/spore.md) serves boot files over TFTP and HTTP. [forge](../../hosts/forge.md), a headless Raspberry Pi 5, depends on spore for recovery. [Talos boot](talos-boot.md) covers the separate bootstrap VLAN for x86 nodes.

## Parts

| Part on spore | Job |
| --- | --- |
| dnsmasq | Serves signed iPXE over TFTP on the bootstrap VLAN, without DHCP or DNS |
| nginx `spore-pxe` | Serves `/var/lib/tftpboot` and recovery files over HTTP to the Anchor and `future` networks |
| `spore-native-boot-rackpi5` | Signs and publishes the recovery files |
| `spore-native-boot-artifact-check` | Fetches each file every minute and exports `spore_native_boot_artifact_available` |

## Signed HTTP boot

forge's EEPROM tries NVMe first. If that fails, it boots [rackpi5](../../hosts/rackpi5.md), a stateless NixOS image, over HTTP. The EEPROM settings are outside git. `BOOT_ORDER` reads right to left: NVMe, HTTP, network, SD, restart.

```ini
BOOT_ORDER=0xf1276
HTTP_HOST=<SPORE_IP from clusters/folly/config/anchor-topology.json>
HTTP_PATH=rackpi5-ram
```

The publisher signs `boot.img` with `/var/lib/pi-boot-sign/private.pem`, outside the Nix store. The signed command line pins the squashfs by SHA-256 digest. A rollback on spore republishes that generation's files.

## Rules

- This fallback is forge's only recovery path. Follow [Change the forge EEPROM](../../runbooks/change-the-forge-eeprom.md). Preserve `HTTP_HOST`, `HTTP_PATH` and digit 7 in `BOOT_ORDER`.
- A stock EEPROM update erases the enrolled public key and breaks HTTP boot.
- Treat the initrd SSH host key as public. Anyone who can download `boot.img` can read it. Recovery on port 2222 requires an authorized user key. The console emergency shell stays off.
- Keep the publisher in nginx's `wants`, outside `requires`. A failed publisher must leave x86 boot available. `spore-reliability` in `nix/lib/checks.nix` checks ordering, digest URLs and single-port TFTP.

## Alerts

| Alert | Meaning |
| --- | --- |
| `SporeTftpDown` | dnsmasq is inactive |
| `SporePxeHttpDown` | nginx is down |
| `SporeRackpi5PublisherDown` | Publisher is inactive |
| `SporeNativeBootArtifactUnavailable` | A file fails its HTTP check |

If publishing fails, forge can boot the last image until garbage collection removes its squashfs. A fresh spore has no fallback.

## Where it lives

- `nix/services/pxe-netboot.nix`: nginx and firewall
- `nix/services/spore-native-boot.nix`: publisher and checks
- `nix/hosts/rackpi5.nix`: recovery image
- `nix/lib/registry.nix`: spore's `rackpi5` input
- `clusters/folly/monitoring/spore.yaml`: alerts

## Related

- [NixOS](../nixos.md)
- [Talos boot](talos-boot.md)
- [Change the forge EEPROM](../../runbooks/change-the-forge-eeprom.md)
- [Lab DNS and time](../network/ingress-and-dns.md#lab-dns-and-time)
