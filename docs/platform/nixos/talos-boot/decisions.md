---
title: Talos boot decisions
description: The constraints behind the Talos boot server on spore and the images it serves, each with the file it governs.
---

These are the constraints behind Talos boot, each with the file it governs. Read the file before you change the behavior a bullet describes.

## Install code

- The metal image carries no Talos or syslinux ADV block of its own, because fleet-boot writes the install code into the META partition. The metal verifier fails if either is present. `.github/scripts/talos-metal-verify.sh`
- fleetd writes the install code as a Talos ADV block in both META copies and keeps existing tags, as the installer's meta flag does. Talos reads the first valid copy, then the second. `apps/fleetd/fleetboot/meta.go`

## HookOS command line

- The HookOS command line includes `talos.platform=metal`, because the Talos installer reads `/proc/cmdline` and dereferences a nil pointer when the argument is absent. HookOS ignores it. `nix/images/hookos-folly.nix`

## Bootstrap firewall

- The dedicated bootstrap chain ends in the built-in ACCEPT and DROP targets. NixOS recreates its own accept and refuse chains on reload, and that fails while another chain refers to them. `nix/services/talos-boot.nix`
