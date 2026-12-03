---
title: Build host and cache decisions
description: The constraints behind where NixOS images publish and how the Pi Zero profile builds, each with the file it governs.
---

These are the constraints behind the NixOS build host and cache, each with the file it governs.

## Image publishing

- Most aarch64 Pi images publish under `x86_64-linux`, because they pin aarch64 internally and the image-builder workflow asks for x86_64 names. `nix/lib/registry.nix`
- The cross-compiled Pi Zeros build and publish on `aarch64-linux`. `nix/lib/registry.nix`

## Pi Zero builds

- Pi Zero W closures cross-compile from `aarch64-linux` and never build on the device, because no armv6l binary cache exists. `nix/profiles/pi-zero.nix`
- The profile turns off mise dotfiles, home-manager and metrics. Each would compile from source or lack an armv6l release. `nix/profiles/pi-zero.nix`
