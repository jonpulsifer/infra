---
title: forge
description: A Raspberry Pi 5 on NVMe that is the lab's native arm64 build host.
specs:
  vendor: Raspberry Pi
  model: Raspberry Pi 5 Model B Rev 1.1 (8 GB)
  serial: aed421e548c12e74
  revision: d04171
  cpu: BCM2712, Cortex-A76 (4c)
  ram: 8 GB LPDDR4X-4267
  gpu: Broadcom VideoCore VII
  storage: 256 GB Patriot P300 NVMe
  os: NixOS 26.05 (Yarara)
---

forge is a Raspberry Pi 5 on folly's [Anchor network](../platform/network.md#networks). `nix/hosts/forge.nix` configures it.

## What it runs

- [Arm64 builds and the harmonia cache](../platform/nixos/build-host-and-cache.md), including Pi Zero cross-builds and Docker images.
- [OpenBao](../platform/secrets.md#openbao), with its Raft state in `/var/lib/openbao` and a YubiKey for unseal.
- [Lab DNS and time](../platform/network/ingress-and-dns.md#lab-dns-and-time), a [Garage](../platform/backups.md#garage-cluster) node, and the [Slinky](../apps/slinky.md) scratch export at `/srv/slurm`. The scratch export has no backup.

## Reach

Reach it at `forge.lolwtf.ca` or [`forge.<tailnet>`](index.md#reach-a-host).

## Quirks

- The EEPROM tries NVMe first, then spore's [rackpi5](rackpi5.md) image. A stock EEPROM update erases its HTTP boot key. See [Netboot](../platform/nixos/netboot.md).
