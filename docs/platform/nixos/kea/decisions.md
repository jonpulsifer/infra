---
title: Kea decisions
description: The constraints behind spore's Kea DHCP server and its gateway relay, each with the file it governs.
---

These are the constraints behind Kea on spore, each with the file it governs.

## Sockets

- Kea on spore uses UDP sockets, which hear relayed requests only and no broadcast from a machine on the bootstrap VLAN. dnsmasq and Kea together therefore lease nothing there. `nix/lib/checks.nix`

## Bootstrap firewall

- The bootstrap VLAN holds unenrolled machines, so its firewall chain refuses ssh, NFS, Garage, the exporters and the Tinkerbell API. `nix/lib/checks.nix`

## Gateway DHCP

- The gateway's own DHCP block for the Kubernetes network stays declared and disabled in place, because a removed boot block stays live on the controller. `terraform/network/unifi/folly/k8s.tf`
