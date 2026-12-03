---
title: NixOS decisions
description: The constraints behind the NixOS flake, host profiles, images and deploy workflow, each with the file it governs.
---

These are the constraints behind the NixOS flake, each with the file it governs. Read the file before you change the behavior a bullet describes.

## Deploy and evaluation

- The deploy workflow accepts a new SSH host key on first contact, because hosts are reached only over the tailnet. `.github/workflows/nixos-deploy.yaml`
- The fleet evaluation check passes each host's `drvPath` through `unsafeDiscardOutputDependency`, so every host evaluates without a build. A bare `drvPath` builds every closure, and an x86 runner fails on the first aarch64 build. `nix/lib/checks.nix`
- `mkHost` sets each host's `networking.hostName` to its registry name at priority 900, so `nixos-upgrade` finds the host's flake output. Normal-priority values in the WSL and installer images win. `nix/lib/mkHost.nix`

## Fleet baseline

- The fleet profile sets an emergency password hash, because the systemd initrd locks root and leaves its shell unreachable. Stage 2 keeps booting past a failed non-essential mount, so a headless host does not wait at a prompt. `nix/profiles/fleet.nix`
- The Docker socket `listenOptions` start with an empty string, which resets the `ListenStream` list. Without the reset, the NixOS drop-in adds a second bind to `/run/docker.sock` that fails with `EADDRINUSE`. `nix/profiles/fleet.nix`
- The fleet installs upstream's static musl mise release, because the nixpkgs mise lacks the `mise dotfiles` command that the dotfiles activation runs. `nix/lib/mise.nix`
- The dotfiles deploy at NixOS activation never fails the switch, so a dotfiles fault cannot strand a host. A failed deploy leaves its errors in the switch output and the journal. `nix/system/mise-dotfiles.nix`
- The SPIRE and ddnsd packages take only their Go compiler from the unstable channel, because their `go.mod` files require a newer Go than the stable channel ships. SPIRE's TPM plugin is pinned by commit and carries a patch for the current plugin SDK. `nix/lib/spire.nix`

## Anchors

- Anchors bind addresses they do not hold yet (`net.ipv4.ip_nonlocal_bind`). nginx and Garage bind the anchor's Anchor network address, and a host that boots before its DHCP lease arrives would otherwise fail them: nginx at its start limit, Garage with a panic. `nix/profiles/anchor.nix`
- keepalived adds each VIP as a /32. A VIP that took the network's prefix before the DHCP lease arrived became the primary address, every connection to another anchor left from it, and the peers' firewalls, which admit only anchor addresses, dropped Garage's RPC. `nix/services/anchor-vips.nix`

## Raspberry Pi hardware

- Pi 4 hosts root on microSD and have auto-upgrade off. Their generations are built elsewhere and pushed explicitly, so a new closure is not written to flash every day. `nix/hardware/pi4/default.nix`
- Pi 5 hosts disable zfs. The kernel comes from the nixos-raspberrypi nixpkgs and userland zfs from the lab's nixpkgs, and the version mismatch fails an assertion. `nix/hardware/pi5/base.nix`
- Pi 5 sd-images carry per-host root and firmware labels. Two sd-image devices on one kernel, such as a recovery SD card beside an NVMe drive, would race for the same label. `nix/hardware/pi5/default.nix`
- The NVMe HAT runs PCIe at Gen 2, the speed its link is certified for. A host sets Gen 3 only when its board and drive are tested stable at that speed, as spore's are. `nix/hardware/pi5/nvme-hat.nix`
- Pi Zero hosts stay on scripted dhcpcd instead of the baseline's networkd, because a board with no console cannot recover if wireless comes up differently. `nix/profiles/pi-zero.nix`

## WSL images

- The WSL image keeps `/home` on its own VHDX and attaches it on every boot, because WSL forgets attached disks at shutdown. A user's zsh waits for `/home` and exits if it never mounts, so work never lands in the empty `/home` on the root disk. `nix/images/wsl-home.nix`
- The WSL image skips `systemd-binfmt` when `binfmt_misc` is mounted read-only, so a switch still succeeds. It registers WSL's `.exe` interop handler again, because the NixOS binfmt module replaces the table on activation and drops it. `nix/images/wsl.nix`

## Workloads on NixOS

- On NixOS, torch's wheels need the libstdc++ that nix-ld provides, so tally's load script adds the nix-ld library path to `LD_LIBRARY_PATH`. `apps/tally/scripts/load.sh`
