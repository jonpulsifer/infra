---
title: spore
description: A Raspberry Pi 5 on NVMe that serves x86 netboot, forge's HTTP boot image, the Talos boot image and Tinkerbell, lab DNS and time, the SPIRE server and tsidp.
specs:
  vendor: Raspberry Pi
  model: Raspberry Pi 5 Model B Rev 1.1 (8 GB)
  serial: d860ec5f943fe335
  revision: d04171
  cpu: BCM2712, Cortex-A76 (4c)
  ram: 8 GB LPDDR4X-4267
  gpu: Broadcom VideoCore VII
  storage: "128 GB Patriot P300 NVMe (32 GB root, the rest at /nfs/data)"
  os: NixOS 26.05 (Yarara)
---

spore is a Raspberry Pi 5 on folly's [Anchor network](../platform/network.md#networks). `nix/hosts/spore.nix` configures it.

## What it runs

- [Netboot](../platform/nixos/netboot.md) for x86 and [rackpi5](rackpi5.md), plus [Tinkerbell](../platform/nixos/tinkerbell.md), [Kea](../platform/nixos/kea.md) and [fleetd](../apps/fleetd.md) for folly provisioning.
- [Lab DNS and time](../platform/network/ingress-and-dns.md#lab-dns-and-time), the [SPIRE server](../platform/identity.md) and [tsidp](../platform/identity.md#people-on-the-tailnet).
- A [Garage](../platform/backups.md#garage-cluster) node whose data shares `/nfs/data` with boot images and the NFS export. Kubernetes volumes use separate storage.

## Reach

Reach it at `spore.lolwtf.ca` or [`spore.<tailnet>`](index.md#reach-a-host).

## Quirks

- `nix/hosts/spore.nix` limits generation retention because each generation adds a boot image to its 32 GB root.
