---
title: Build host and cache
description: Where NixOS builds run and how hosts reuse them through Cachix or forge.
---

GitHub Actions builds NixOS hosts and images. Hosts pull available store paths from Cachix at deploy time. [forge](../../hosts/forge.md), a Raspberry Pi 5, also accepts remote arm64 builds over SSH.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| `ci.yml` / `nix-build.yml` | Evaluates the fleet on pull requests and builds selected hosts and images on `main` | GitHub Actions |
| `nix-image-builder` | Builds one selected image | GitHub Actions |
| `nixos-deploy` | Builds on arm64 and deploys Pi 4 hosts over Tailscale | GitHub Actions |
| `services.buildHost` | Accepts four Nix jobs at a time | forge |
| Docker and buildx | Build native arm64 OCI images | forge |
| harmonia | Signs and serves forge's store on localhost port 5000 | forge |
| nginx | Proxies `forge.lolwtf.ca` port 80 to harmonia | forge |

## Pi Zero cross-build

The [Pi Zero W hosts](../../hosts/index.md) have no armv6l binary cache. `nix/hardware/pi0.nix` cross-compiles their systems from `aarch64-linux`. No Pi Zero runs its NixOS configuration.

The [registry](../nixos.md#registry) publishes their SD images under `packages.aarch64-linux`. Other Pi images use `packages.x86_64-linux`, the namespace `nix-image-builder` expects even for arm64 targets. `packageSystem` in `nix/lib/registry.nix` controls publication independently of the target.

## Caches

`nix/system/nixos.nix` lists the hosts' substituters. CI also accepts the flake's `nixConfig`, which adds `nixos-raspberrypi.cachix.org`.

No host lists forge as a substituter. Its firewall blocks TCP 80, so nginx serves the cache only locally.

## Rules

- Only `main` publishes to Cachix. A branch deployment builds missing paths on the target.
- `nixos-deploy` accepts new SSH host keys on first contact. Keep deployments on the tailnet.
- To use forge's cache, configure `substituters` and `trusted-public-keys` with the URL and `nix/secrets/forge-harmonia-cache.pub`. Clients also need access to TCP 80 on forge.
- For remote builds, set `NIX_REMOTE=ssh-ng://forge.lolwtf.ca`. The connection requires a trusted Nix user such as `jawn`.
- Keep Pi 5 and DesignWare modules disabled in the Pi Zero kernel. Some fail to link for armv6l.

## Where it lives

- `.github/workflows/ci.yml`, `.github/workflows/nix-build.yml`, `.github/workflows/nix-image-builder.yaml` and `.github/workflows/nixos-deploy.yaml`: checks and builds
- `nix/services/build-host.nix`: build host role and harmonia
- `nix/hosts/forge.nix`: cache signing key, nginx and Tailscale
- `nix/profiles/pi-zero.nix`: Pi Zero build limits

## Related

- [NixOS](../nixos.md)
- [Netboot](netboot.md)
- [Manage SOPS secrets](../../runbooks/manage-sops-secrets.md)
