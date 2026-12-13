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

- `speech.service` runs `/usr/local/bin/speechd`, a Python program that uses the AIY button, speech synthesis and audio APIs. The program and unit are outside git.
- `dnsmasq` listens on the host. Its clients are unverified.

## Reach

Reach it at `speechpi2.lolwtf.ca` as `pi`. `terraform/network/unifi/folly/clients.yaml` declares the wired reservation.

## Quirks

- Preserve the card and the custom service before replacing Raspbian. Test the button and audio on the replacement card.
