---
title: homepi4
description: A Raspberry Pi 4 kiosk at folly with the 7-inch touch display, which shows Radio Folly full screen.
specs:
  vendor: Raspberry Pi
  model: Raspberry Pi 4 Model B Rev 1.4 (8 GB)
  serial: "100000001e657842"
  revision: d03114
  cpu: BCM2711, Cortex-A72 (4c)
  ram: 8 GB LPDDR4-3200
  gpu: Broadcom VideoCore VI
  storage: 32 GB microSD
  os: NixOS 26.05 (Yarara)
  display: "Raspberry Pi 7\" Touch Display"
  case: SmartiPi Touch 2
---

homepi4 is a Raspberry Pi 4 kiosk at folly that shows [Radio Folly](../apps/radio-folly.md) from [radiopi0](radiopi0.md). `nix/hosts/homepi4.nix` uses `nix/profiles/pi4-kiosk.nix`, the same profile as [weatherpi4](weatherpi4.md).

## What it runs

- Cage, a Wayland kiosk compositor, and Firefox in kiosk mode on `http://radiopi0.lolwtf.ca:8077/studio`, from `nix/services/kiosk.nix`
- An iperf3 server. [netbench](../apps/netbench.md) targets its wired address at `homepi4.lolwtf.ca`.

## Reach

Reach it at `homepi4-wifi.lolwtf.ca` or [`homepi4.<tailnet>`](index.md#reach-a-host).

## Boot and recovery

The kiosk uses the hidden `lab` WLAN. Radio Folly accepts the Wi-Fi address of homepi4. Ethernet can provide SSH access during recovery.

U-Boot loads the device tree from each NixOS generation. The Pi 4 Model B tree provides Wi-Fi, touchscreen and VC4 graphics support. Auto-upgrade is disabled.

After a successful boot, `kiosk-boot.service` records the healthy generation. If a newer generation fails its local checks, the Pi attempts one rollback. See [Repair a kiosk](../runbooks/repair-a-kiosk.md) for the recovery notice and limits.
