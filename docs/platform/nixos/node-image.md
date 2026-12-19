---
title: NixOS node image
description: The signed disk image for folly's NixOS nodes and how they get their identity on first boot.
---

[fleetd](../../apps/fleetd.md) assigns this image to folly nodes with the `nixos-image` payload. [fleet-boot](fleet-boot.md) writes it to disk. The image includes the fleet baseline and no SOPS secret.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| `image.repart` | Builds the partitioned image | Nix |
| `boot.uki` | Packs kernel, initrd and command line into a unified kernel image (UKI) | Nix |
| `node-images.yml` | Signs the UKI and publishes and pins the disk image | GitHub Actions |
| `fleet-seed.service` | Fetches the node's first configuration, or seed | Node |

## Partitions

| Partition | Mount | Contents |
| --- | --- | --- |
| `ESP`, vfat, 512 MB | `/boot` | UKI at `/EFI/BOOT/BOOTX64.EFI` and `fleet-seed.json` from installation |
| `root`, ext4 | `/` | Nix store and system |

Firmware loads the UKI directly. The initrd grows the root partition to fill the disk on first boot.

## Build and signing

`.github/workflows/node-images.yml` builds `.#node-nixos` on input changes to `main` or on demand. `.github/scripts/talos-uki-verify.sh` requires a single UKI signature from the key that signs iPXE.

The workflow publishes `nixos-node-amd64.img.zst` under `node-images/<run id>`. Its pin job requires an existing `nixos` class with `payload_kind: nixos-image`. fleetd needs the release URL, SHA-256 digest and `raw.zst` format.

## First boot

`fleet-seed` reads the ESP without write access and accepts only fleetd's URL, the machine UUID and the install code. It checks the UUID against the machine and requests the seed. It stores the response at `/var/lib/fleet/seed.json` with mode `0600` and sets the transient hostname. Later boots skip the unit when the stored seed exists.

## Rules

- Reprovision to update. The node cannot sign its own UKI, so the image disables the Nix daemon, `nixos-rebuild switch` and auto-upgrade.
- Leave the static hostname empty or it overrides the seed's name.
- fleetd serves the seed once. `fleet-seed` retries transport errors and selected HTTP failures. If the node loses the response before storing it, reprovision.

## Where it lives

- `nix/images/node-nixos.nix`: image and service
- `nix/hosts/default.nix`: `node-nixos` registry entry
- `apps/fleetd/cmd/fleet-seed/`: seed client
- `clusters/folly/fleet/classes.json`: image pins

## Related

- [fleetd attestation and installation](../../apps/fleetd/attestation.md)
- [Talos boot](talos-boot.md)
- [Tinkerbell](tinkerbell.md)
- [PKI](../pki.md#talos-secure-boot-keys)
