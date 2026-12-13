---
title: undertow
description: An HP EliteDesk 800 G5 mini PC that runs workloads on the folly Kubernetes cluster.
specs:
  vendor: HP
  model: EliteDesk 800 G5 Desktop Mini
  sku: "8MD97US#ABA"
  cpu: 6 logical CPUs
  ram: 16 GB
  gpu: Intel integrated graphics, exposed as gpu.intel.com/i915
  storage: 256 GB Kioxia KBG40ZNS256G NVMe
  os: Talos Linux
  tpm: TPM 2.0
  boot: Signed UKI, Secure Boot on
---

undertow is a [folly worker](../platform/kubernetes.md). Its `worker-g5` class and hardware record are in `clusters/folly/inventory/nodes.yaml`.

## What it runs

The Intel device plugin exposes its GPU to pods. Talos seals `STATE` and `EPHEMERAL` to the TPM. The plain `data` volume at `/var/mnt/data` holds local Kubernetes storage. See [Talos Linux](../platform/kubernetes/talos.md).

## Reach

Reach it at `undertow.lolwtf.ca` with `talosctl --context folly`. It runs no SSH server. Intel AMT gives the owner out-of-band control; NetBox holds its lifecycle state.
