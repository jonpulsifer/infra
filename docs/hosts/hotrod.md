---
title: hotrod
description: An HP ProDesk 600 G6 mini PC that is the Old School cluster's sandbox node, the worker that runs the untrusted work, on Talos Linux.
specs:
  vendor: HP
  model: ProDesk 600 G6 Desktop Mini PC
  serial: MXL3122Y9Y
  sku: "692B2UT#ABA"
  cpu: "Intel Core i5-10500T @ 2.30GHz (6c/12t)"
  ram: 16 GB DDR4-3200 SODIMM, one module in DIMM1
  gpu: Intel UHD Graphics 630
  storage: 256 GB Samsung PM9A1 NVMe (/dev/nvme0n1)
  network: Intel I219-LM 1 GbE as eno1; the Wi-Fi has no driver
  os: Talos Linux 1.14
  firmware: S22 Ver. 02.27.00, UEFI, Secure Boot off
  tpm: TPM 2.0
---

hotrod is the sandbox worker of the Old School [Kubernetes](../platform/kubernetes.md) cluster. `clusters/offsite/talos/talos.tf` declares its `lolwtf.ca/sandbox` label and taint.

## What it runs

- [Crew](../apps/mate.md) sandboxes and GitHub Actions runners.
- [kthx build jobs](../apps/kthx/built-apps.md#builds) whose route selects the node and tolerates its taint, and DaemonSets that tolerate the taint.

## Reach

Reach it at `hotrod.lolwtf.ca` with `talosctl --context offsite`. It runs no SSH server.

## Quirks

- The NVMe holds `EPHEMERAL` and the `data` volume. A local volume pins its pod to this node; the pod must tolerate the taint.
- The driver loads, but Old School exposes no GPU resource to pods.
