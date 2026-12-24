---
title: tallboy
description: The owner's Windows 11 desktop at folly on the future network, which sends metrics and event logs to folly.
specs:
  vendor: ASUS
  model: ROG Strix G16CHR
  serial: S9PFWT00L382375
  cpu: "Intel Core i7-14700F (20c/28t)"
  ram: 32 GB
  gpu: NVIDIA GeForce RTX 4070
  storage: "1 TB Samsung SSD 990 PRO, 1 TB Micron MTFDKBA1T0QFM"
  os: Windows 11 Pro (build 26200)
---

tallboy is the owner's Windows 11 desktop on folly's [`future`](../platform/network.md#networks) network. Its NixOS WSL image is `wsl` in `nix/hosts/default.nix`.

## What it runs

- `windows_exporter` and OhmGraphite, with targets in `clusters/folly/monitoring/windows-exporters.yaml`.
- Vector, which sends the Windows Event Log to VictoriaLogs. See [Install Windows monitoring](../runbooks/install-windows-monitoring.md).

## Reach

Reach it at [`tallboy.<tailnet>`](index.md#reach-a-host). `terraform/network/unifi/folly/windows-hosts.tf` declares its reservation.

## Quirks

- For [Direct](../apps/mate.md#open-a-rex-terminal), include `--websocket-origin-pattern https://crew.kthx.dev` in the Windows Rex service flags. Preserve the other flags. `rex server install --` replaces the flag list.
- Server mode uses a tagged Tailscale device. Keep `--tailscale-allow-tailnet-members` only while `terraform/network/tailscale/policy/rex.tf` restricts access to the owner and dedicated proxy.
- Windows Memory Integrity blocks the sensor driver, so there are no CPU temperature or fan readings.
- Mullvad blocks inbound scrapes while Local network sharing is off.
