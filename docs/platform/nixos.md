---
title: NixOS
description: The flake, fleet baseline and upgrades for the lab's general-purpose Linux hosts.
---

One Nix flake builds the lab's NixOS hosts, OS images and packages. Kubernetes nodes run Talos Linux.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| Fleet baseline | Supplies shared modules from `nix/profiles/fleet.nix` | Deployable hosts |
| sops-nix | Decrypts secrets with the SSH host key | Hosts importing `nix/system/sops.nix` |
| [Netboot](nixos/netboot.md) | Serves forge's signed recovery image | spore |
| [Talos boot](nixos/talos-boot.md) | Serves signed boot files on the bootstrap VLAN | spore |
| [fleet-boot](nixos/fleet-boot.md) | Attests to fleetd and runs its instructions from RAM | A node booting over the network |
| [Kea](nixos/kea.md) | Leases addresses and names the signed iPXE file | spore |
| [Build host and cache](nixos/build-host-and-cache.md) | Builds and caches Nix outputs | GitHub Actions, Cachix and forge |

## Registry

`flake.nix` derives its outputs from `nix/hosts/default.nix`. `kind` selects the baseline unless `baseline` overrides it, as for `iso` and `netboot`.

| `kind` | Default baseline | Result |
| --- | --- | --- |
| `host` | `nix/profiles/fleet.nix` | Deployable system |
| `image` | `nix/profiles/base.nix` | Image such as `wsl` |
| `package` | None | Plain derivation |

Keep each deployable host's name equal to its registry key. `nixos-upgrade` uses the hostname to find the flake output.

## Auto-upgrade

Hosts rebuild from `main` at 03:37 local time plus up to an hour of random delay. They switch without rebooting. A failed build leaves the running generation in place.

| Hosts | Auto-upgrade | Set in |
| --- | --- | --- |
| Pi 4 hosts (microSD root) | Off | `nix/hardware/pi4/default.nix` |
| Pi Zero hosts | Off | `nix/profiles/pi-zero.nix` |
| Other hosts | On | `nix/system/nixos.nix` |

## Rules

- Merge branch deployments before the next auto-upgrade or it removes them.
- Read [topology](../reference/topology.md) through `nix/lib/networks.nix`, `nix/lib/anchor.nix` and `nix/lib/fleet.nix`.
- Add each host's SSH host key as a [SOPS recipient](../runbooks/manage-sops-secrets.md) before it needs to decrypt secrets.
- Keep Pi 5 partition labels unique per host. A recovery SD card can otherwise compete with the NVMe drive at boot.
- Keep the mount check in `nix/images/wsl-home.nix`. If the `/home` disk fails to attach, the shell exits before users write to the root disk.
- Run `mise run nix:check` before a PR. `nix/lib/checks.nix` evaluates each host without building foreign architectures.

## Where it lives

- `nix/hosts/`: registry and hosts
- `nix/profiles/`, `nix/hardware/`, `nix/system/` and `nix/services/`: shared modules
- `nix/images/`: image modules
- `.github/workflows/ci.yml` and `.github/workflows/nix-build.yml`: flake checks and post-merge builds

## Related

- [Deploy a NixOS host](../runbooks/deploy-a-nixos-host.md)
- [Test a change](../runbooks/test-a-change.md)
- [Secrets](secrets.md)
