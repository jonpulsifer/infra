---
title: speechpi2
description: A Raspberry Pi 2 with a Google AIY Voice HAT that speaks when its button is pressed.
status: off-git
specs:
  vendor: Raspberry Pi
  model: Raspberry Pi 2 Model B Rev 1.1
  revision: a21041
  cpu: BCM2836, Cortex-A7 (4c, armv7l)
  ram: 1 GB
  storage: 32 GB microSD
  os: Raspbian 9 (Stretch)
  hat: Google AIY Voice HAT
---

speechpi2 is a Raspberry Pi on folly's [Anchor network](../platform/network.md#networks). Its button starts speech playback through the Google AIY Voice HAT.

## What it runs

- `speech.service` runs `/usr/local/bin/speechd` as `pi`. It waits for the AIY button, then synthesizes speech or plays audio. The program and unit are outside git.
- `dnsmasq.service` listens for DNS on TCP port 53. Its clients are unverified.
- `aiy_io_permission.service` runs. The `aiy-bt-prov-server`, `aiy-cwc-server` and `aiy_mcu_updater` units fail.

## Reach

Reach it at `speechpi2.lolwtf.ca` as `pi`. `terraform/network/unifi/folly/clients.yaml` declares the wired reservation.

## Quirks

- The [AIY Board API](https://github.com/homelab-ng/aiyprojects-raspbian/blob/aiyprojects/src/aiy/board.py) and [button and LED example](https://github.com/homelab-ng/aiyprojects-raspbian/blob/aiyprojects/src/examples/button_led.py) show the hardware controls. Keep the original card for the off-git soundboard and clips.
