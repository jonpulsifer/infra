---
title: radiopi0
description: A Raspberry Pi Zero W with a pHAT BEAT that runs Raspbian and a CloudEvents LED service that is not in git.
status: off-git
specs:
  vendor: Raspberry Pi
  model: Raspberry Pi Zero W Rev 1.1
  serial: 0000000056f8a6ff
  revision: 9000c1
  cpu: BCM2835, ARM1176 (1c, armv6l)
  ram: 512 MB LPDDR2
  gpu: Broadcom VideoCore IV
  storage: 32 GB microSD
  os: Raspbian 10 (buster)
  hat: "Pimoroni pHAT BEAT (audio DAC and RGB LED bars)"
  case: Pimoroni Pirate Radio
---

radiopi0 is a Raspberry Pi Zero W on folly's [Anchor network](../platform/network.md#networks). It lights its pHAT BEAT LEDs on a CloudEvent.

## What it runs

- `radio-folly.service` runs the player from `apps/radio-folly/` with a local copy of the household site in `/opt/radio-folly/air/`. It serves the controls only to [homepi4](homepi4.md) and reads the Weather Hub each minute.

- `cloudevents.service` runs `/usr/local/bin/cloudevents-receiver`. It accepts `POST /` on TCP port 3000 and drives the LEDs on `dev.pulsifer.radio.request`. The program and unit are outside git.
- `node_exporter.service` listens on TCP port 9100. `clusters/folly/monitoring/local-node-exporters.yaml` has no target for it.

## Reach

Reach it at `radiopi0.lolwtf.ca` as `pi`.

## Quirks

- `nix/hosts/radiopi0.nix` does not declare these services. Preserve the card and the receiver before replacing Raspbian.
- The `phatbeatd` audio service fails. The LED receiver uses a separate unit.
