---
title: fleet-boot
description: Folly's signed RAM image for attestation, provisioning and disk erasure.
---

fleet-boot runs from RAM on folly nodes. It attests to [fleetd](../../apps/fleetd.md) and executes the run that fleetd authorizes for that boot. The default iPXE entry, `fleetboot`, loads a NixOS initrd. The [Alpine image](#alpine-image) runs the same program.

## Parts

| Part | Job |
| --- | --- |
| `fleet-boot.target` | Starts networking and `fleet-boot.service` without a disk root |
| `apps/fleetd/cmd/fleet-boot/` | Sets the clock, attests and requests work |
| `apps/fleetd/fleetboot/` | Executes and reports steps |
| `.github/workflows/talos-images.yml` | Signs both unified kernel images (UKIs) and publishes them for spore's mirror |

## Boot

1. After DHCP, fleet-boot checks the time over SNTP. Replies must echo the random request timestamp and cannot set time before `clockFloor` in `host.go`.
2. It attests with the boot interface's MAC first. HTTP 400 permits trying another interface with a default route. HTTP 403 stops the attempt. Outages allow five tries, 30 seconds apart.
3. The session's attestation key signs the request to `/attest/v1/boot/<session>/run`. Without a run from the [boot executor](../../apps/fleetd/lifecycle.md#executors), the machine waits.

## Steps

A failed step or a report that fleetd rejects stops the run. The machine does not retry steps.

| Step | Action |
| --- | --- |
| `wipe` | Checks `install_disk_serial` before removing signatures and partition tables. Retirement also erases the disk and checks that test blocks change. |
| `install` | Downloads the image into RAM, checks SHA-256 and format, writes the disk and installs the seed. |
| `next-boot` | Selects the EFI system partition after installation or IPv4 after a wipe. |
| `reboot` | Reboots or powers off a retired node. |

Installation checks the inputs and EFI variable store before wiping. The download happens after the wipe. An interrupted install needs a new provision because both steps must run in one boot.

## Talos

A Talos class needs both installer and metal image pins in `clusters/folly/fleet/classes.json`. fleet-boot runs no installer container. `.github/scripts/talos-metal-verify.sh` rejects images with existing META values. fleet-boot writes the install code to key `0x0b` in both META copies for the first `talos.config` fetch.

## Alpine image

Alpine uses `linux-lts` and BusyBox. Install disk tools before BusyBox links its applets, which lack required flags. The EliteDesk 800 G5 Mini's NVMe disk is unavailable under this image. Use `fleetboot` there.

## Rules

- Pin `fleet_boot_alpine_image` before selecting `alpine` as `menu_default` in `clusters/folly/talos/netboot.json`.
- Sign both UKIs with the HookOS key to keep their PCR 7 measurement distinct from Talos.

## Where it lives

- `nix/images/fleet-boot.nix`: NixOS image and command line
- `images/fleet-boot-alpine/`: Alpine variant
- `apps/fleetd/protocol/boot.go`: signed requests

## Related

- [Talos boot](talos-boot.md)
- [Tinkerbell](tinkerbell.md)
- [fleetd lifecycle](../../apps/fleetd/lifecycle.md)
