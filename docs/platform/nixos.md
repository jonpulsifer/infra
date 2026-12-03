---
title: NixOS
description: The flake that builds each Linux host and OS image, the fleet baseline each host shares, and the daily upgrade from main.
---

NixOS builds the lab's general-purpose Linux hosts from Nix code. Kubernetes nodes run Talos Linux.

One flake builds the NixOS hosts, OS images and Nix-built packages. The registry, `nix/hosts/default.nix`, lists them.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| Registry | Lists each host, image and package. `flake.nix` derives its outputs from it. | Evaluation |
| Fleet baseline | The modules each deployable host gets, in `nix/profiles/fleet.nix` | Each `host` entry |
| sops-nix | Decrypts host secrets with the SSH host key | Hosts that import `nix/system/sops.nix` |
| [Netboot](nixos/netboot.md) | Serves x86 PXE boot and forge's signed RAM-boot image | spore |
| [Talos boot](nixos/talos-boot.md) | Serves folly's signed iPXE, HookOS and Talos ISO on the bootstrap VLAN | spore |
| [fleet-boot](nixos/fleet-boot.md) | The lab's own signed RAM boot image: attests and runs the boot fleetd answers | a netbooted machine |
| [Kea](nixos/kea.md) | Leases folly's netboot pool and names the signed iPXE, through the gateway's relay | spore |
| [Tinkerbell](nixos/tinkerbell.md) | Runs folly's reprovisioning workflows and drives the nodes' BMCs | spore |
| [Build host and cache](nixos/build-host-and-cache.md) | CI builds and the Nix caches | GitHub Actions, Cachix and forge |

## Registry

The header of `nix/hosts/default.nix` defines each field. `kind` sets the default baseline, and `baseline` overrides it, as in `iso` and `netboot`.

| `kind` | Default baseline | Result |
| --- | --- | --- |
| `host` | Fleet baseline, `nix/profiles/fleet.nix` | A deployable system |
| `image` | Image baseline, `nix/profiles/base.nix` | A built image, such as `wsl` |
| `package` | None | A plain derivation, such as `asterisk-image` |

- A host turns off part of the fleet baseline with an explicit override, or with a `homelab.fleet.*` option that the image baseline declares.

## Auto-upgrade

A host with auto-upgrade rebuilds from `main` at 03:37 local time, up to an hour later at random, and switches without a reboot. A failed build keeps the running generation.

| Hosts | Auto-upgrade | Set in |
| --- | --- | --- |
| Pi 4 hosts (microSD root) | Off | `nix/hardware/pi4/default.nix` |
| Pi Zero hosts | Off | `nix/profiles/pi-zero.nix` |
| Every other host | On | `nix/system/nixos.nix` |

## Rules

- If you deploy a host change from a branch, merge it before the next auto-upgrade, or the upgrade removes it.
- Read addresses and names through `nix/lib/networks.nix`, `nix/lib/anchor.nix` and `nix/lib/fleet.nix`, which project the [topology files](../reference/topology.md). A copied value goes stale when the topology file changes.
- A new host cannot decrypt its SOPS file until its SSH host key is a recipient, as [Manage SOPS secrets](../runbooks/manage-sops-secrets.md) describes.
- Run `mise run nix:check` before a PR. It evaluates each configuration and runs the fleet assertions in `nix/lib/checks.nix`, and a failure fails `nix-ci`.

## Where it lives

- `nix/hosts/`: the registry and one file per host
- `nix/profiles/`, `nix/hardware/`, `nix/system/` and `nix/services/`: baselines, board support, fleet modules and service modules
- `nix/images/`: image modules
- `.github/workflows/nix-ci.yaml`: the PR flake check and the builds on `main`

## Related

- [Deploy a NixOS host](../runbooks/deploy-a-nixos-host.md)
- [Test a change](../runbooks/test-a-change.md)
- [Secrets](secrets.md)
- Decisions: [NixOS decisions](nixos/decisions.md)
