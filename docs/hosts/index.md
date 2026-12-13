---
title: Hosts
description: Every host in the homelab, with its role, site, hardware, OS and status, and how to reach it.
---

The homelab has Kubernetes nodes, Raspberry Pis, Windows desktops and a cloud VM. The physical hosts are at folly, the home site, and offsite, the remote site. See [Network](../platform/network.md). [Hardware inventory](../reference/inventory.md) names the files that declare the folly nodes, and [NetBox](../platform/netbox.md) holds their lifecycle state. `clusters/<site>/talos/` configures the Kubernetes nodes.

`nix/hosts/default.nix` declares every NixOS host and image. The host configuration declares whether it rebuilds from `main` each day. Pi 4 configurations require a manual deploy, and no Pi Zero runs its NixOS config. See [Deploy a NixOS host](../runbooks/deploy-a-nixos-host.md). The table separates running hosts from planned hardware, boot images and systems outside git.

| Host | Role | Site | Hardware | OS | Status |
| --- | --- | --- | --- | --- | --- |
| [optiplex](optiplex.md) | folly control plane | folly | Dell OptiPlex 3050 micro | Talos Linux | live |
| [riptide](riptide.md) | folly worker with a GPU | folly | HP EliteDesk 800 G5 Desktop Mini | Talos Linux | live |
| [swell](swell.md) | folly worker with a GPU | folly | HP EliteDesk 800 G5 Desktop Mini | Talos Linux | live |
| [undertow](undertow.md) | folly worker with a GPU | folly | HP EliteDesk 800 G5 Desktop Mini | Talos Linux | live |
| [surge](surge.md) | Debian provisioning | folly | HP EliteDesk 800 G5 Desktop Mini | Debian (declared) | planned |
| [retrofit](retrofit.md) | offsite control plane | offsite | HP EliteDesk 800 G2 DM | Talos Linux | live |
| [oldschool](oldschool.md) | offsite worker | offsite | HP EliteDesk 800 G3 DM | Talos Linux | live |
| [hotrod](hotrod.md) | offsite sandbox node | offsite | HP mini, Intel Core i5-10500T | Talos Linux | live |
| [spore](spore.md) | Garage, x86 netboot, forge's boot image, DNS and NTP | folly | Raspberry Pi 5, NVMe | NixOS | live |
| [capsule](capsule.md) | DNS, NTP, NetBox and SSH jump host | folly | Raspberry Pi 5, NVMe | NixOS | live |
| [forge](forge.md) | arm64 builds and OpenBao | folly | Raspberry Pi 5, NVMe | NixOS | live |
| [rackpi5](rackpi5.md) | forge's HTTP boot image | folly | forge's board | NixOS | boot image |
| [cloudpi4](cloudpi4.md) | Test resolver and iperf3 server | folly | Raspberry Pi 4, 4 GB | NixOS | reachability unverified |
| [homepi4](homepi4.md) | [Weather Hub](../apps/hub.md) kiosk | folly | Raspberry Pi 4, 7-inch touch display | NixOS | live |
| [weatherpi4](weatherpi4.md) | [Weather Hub](../apps/hub.md) kiosk | offsite | Raspberry Pi 4 | NixOS | live |
| [radiopi0](radiopi0.md) | LEDs driven by CloudEvents | folly | Raspberry Pi Zero W, pHAT BEAT | Raspbian 10 | off-git |
| [speechpi2](speechpi2.md) | Button-triggered speech | folly | Raspberry Pi 2, Google AIY Voice HAT | Raspbian 9 | off-git |
| [blinkypi0](blinkypi0.md) | LED strip | folly | Raspberry Pi Zero W, Blinkt! | Raspberry Pi OS Lite | unplugged |
| [eviropico](eviropico.md) | Environmental sensor | none | Pico-class board (model unverified) | MicroPython | unplugged |
| [tallboy](tallboy.md) | The owner's desktop | folly | ASUS ROG Strix G16CHR | Windows 11 Pro | live |
| [atomic](atomic.md) | Windows desktop | folly | unknown | Windows | unverified |
| [oldboy](oldboy.md) | Cloud VM that accumulates uptime | GCE, `homelab-ng` | e2-micro | NixOS | unverified |

## Reach a host

| Hosts | Name | Declared in |
| --- | --- | --- |
| folly nodes | `<host>.lolwtf.ca` | `static_records` in `terraform/network/unifi/folly/k8s.tf`, from the `address` of each node in `clusters/folly/inventory/nodes.yaml` |
| offsite nodes | `<host>.lolwtf.ca` | `terraform/network/cloudflare/lolwtf.ca.tf`, from `NODE_ADDRESSES` in `clusters/offsite/config/cluster-topology.json` |
| Hosts on [the Anchor network](../platform/network.md#networks) | `<host>.lolwtf.ca` | The `lab` and `rpis` entries with an `ip` in `terraform/network/unifi/folly/clients.yaml` |
| offsite control plane | `offsite.lolwtf.ca` | `terraform/network/cloudflare/lolwtf.ca.tf`, from `API_SERVER_IP` in `clusters/offsite/config/cluster-topology.json` |
| Tailnet devices | `<host>.<tailnet>` | `terraform/network/tailscale/devices.tf`. `<tailnet>` is the `tailnet` key in `terraform/network/tailscale/fleet.tf.json`. |

The Kubernetes nodes run no Tailscale client. Off the LAN, the owner reaches them and the Anchor network through each site's Connector. See [Remote access](../platform/network/remote-access.md).

## Unmanaged devices at offsite

No file in git declares these, and the UniFi console lists them as clients.

| Device | Job | Limit |
| --- | --- | --- |
| JetKVM | Console video and keyboard for [oldschool](oldschool.md), on the Default network. It answers over Site Magic. | It has no ATX power extension, so it cannot power-cycle oldschool. retrofit has no console. |
| TP-Link Kasa plugs (2× HS103, HS105, KP400) and a D-Link plug | Garden and decoration loads | None of them powers a node. |

retrofit and oldschool power on after a power loss, from their BIOS setting. Nothing at offsite cuts a node's power remotely, so a hung oldschool needs the JetKVM keyboard or someone at the site, and a hung retrofit needs someone at the site.

## Known divergence

Each sheet states its host's divergence. These cover more than one host, or a host with no sheet:

- capsule and forge are on the tailnet, and `devices.tf` lists neither. forge enrols through the OAuth client in `terraform/network/tailscale/oauth_clients.tf`.
- `devices.tf` lists desktop-g7i75ls, with `tag:offsite`. No sheet or NixOS configuration covers it.
- The Kubernetes nodes run no Tailscale client, and `devices.tf` does not list them. Their tailnet entries stay in the admin console.
