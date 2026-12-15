---
title: radiopi0
description: A Raspberry Pi Zero W on Raspbian with a pHAT BEAT speaker, buttons and LED bars.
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

radiopi0 plays [Radio Folly](../apps/radio-folly.md) through a Pimoroni pHAT BEAT on folly's [Anchor network](../platform/network.md#networks).

## What it runs

- `radio-folly.service` serves [homepi4](homepi4.md), plays media from `/opt/radio-folly/air/` and reads the Weather Hub each minute.
- `cloudevents.service` runs `/usr/local/bin/cloudevents-receiver` outside this repo. It accepts `POST /` on TCP port 3000 for `dev.pulsifer.radio.request` LED effects.
- `node_exporter.service` listens on TCP port 9100. `clusters/folly/monitoring/local-node-exporters.yaml` has no target for it.

## Reach

Reach `pi@radiopi0.lolwtf.ca` through [capsule](capsule.md) with the RSA SSH key.

## Quirks

- `nix/hosts/radiopi0.nix` omits these services. Preserve the Raspbian card and receiver.
- The `phatbeatd` unit fails. Neither Radio Folly nor the [LED meter](../apps/radio-folly.md#how-the-meter-works) depends on it.
