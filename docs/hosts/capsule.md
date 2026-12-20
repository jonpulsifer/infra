---
title: capsule
description: A Raspberry Pi 5 on NVMe that is one of the three lab DNS and time anchors, and runs NetBox.
specs:
  vendor: Raspberry Pi
  model: Raspberry Pi 5 Model B Rev 1.1 (8 GB)
  serial: d9c81ac9b4823886
  revision: d04171
  cpu: BCM2712, Cortex-A76 (4c)
  ram: 8 GB LPDDR4X-4267
  gpu: Broadcom VideoCore VII
  storage: 256 GB Patriot P300 NVMe
  os: NixOS 26.05 (Yarara)
---

capsule is a Raspberry Pi 5 on folly's [Anchor network](../platform/network.md#networks). `nix/hosts/capsule.nix` configures it.

## What it runs

- [Lab DNS and time](../platform/network/ingress-and-dns.md#lab-dns-and-time) through CoreDNS and chrony.
- [NetBox](../platform/netbox.md), the lab's inventory and lifecycle record. Its UI uses the tailnet; fleetd and Atlantis use its Anchor network API.
- A [Garage](../platform/backups.md#garage-cluster) node with data in `/var/lib/garage`.

## Reach

Reach it at `capsule.lolwtf.ca` or [`capsule.<tailnet>`](index.md#reach-a-host). It is the SSH jump host for Old School Crew sandboxes. See [Routing and firewall](../platform/network/routing-and-firewall.md).

## Quirks

- The NVMe must carry the root and firmware labels in `nix/hosts/capsule.nix` to boot.
