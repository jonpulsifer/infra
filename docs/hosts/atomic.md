---
title: atomic
description: A Windows desktop at folly on the future network with unverified monitoring.
status: unverified
specs:
  vendor: unknown
  model: unknown
  serial: unknown
  cpu: unknown
  ram: unknown
  storage: unknown
  os: Windows
---

atomic is a Windows desktop on folly's [`future`](../platform/network.md#networks) network, behind a switch port whose native network is `future`. Its setup procedure is [Install a Windows desktop](../runbooks/install-a-windows-desktop.md).

## What it runs

`clusters/folly/monitoring/windows-exporters.yaml` declares `windows_exporter` and OhmGraphite scrape targets. The agents' installation and reachability are unverified. See [Install Windows monitoring](../runbooks/install-windows-monitoring.md).

## Reach

Reach it at [`atomic.<tailnet>`](index.md#reach-a-host). `terraform/network/unifi/folly/windows-hosts.tf` reserves its address from `ATOMIC_IP` in `clusters/folly/config/anchor-topology.json`.

## Quirks

- `WindowsDesktopUnseen` means the Windows exporter answers no scrape in seven days. It does not distinguish an inactive desktop from an unreachable exporter.
