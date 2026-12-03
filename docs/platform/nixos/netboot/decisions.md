---
title: Netboot decisions
description: The constraints behind the netboot service on spore, each with the file it governs.
---

These are the constraints behind the netboot service on spore, each with the file it governs. Read the file before you change the behavior a bullet describes.

## Fallback image

- The rackpi5 stage-1 debug sshd host key is public, because `boot.img` carries it and spore serves `boot.img` without authentication. `nix/hosts/rackpi5.nix`
- Recovery stays key-authenticated over initrd SSH, and the console has no unauthenticated emergency shell. `nix/hosts/rackpi5.nix`

## Service ordering

- nginx on spore wants the native-boot publishers and does not require them. `nix/services/spore-native-boot.nix`
- A failed publisher costs Raspberry Pi boot recovery and leaves the x86 PXE HTTP tree online. `nix/services/spore-native-boot.nix`

## Firewall

- The Lab policy to spore's boot services opens only the ports that netboot and Tinkerbell use. `terraform/network/unifi/folly/firewall.tf`
- Port 67 covers unicast lease renewals. `terraform/network/unifi/folly/firewall.tf`
