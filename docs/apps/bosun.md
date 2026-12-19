---
title: kthx builds
description: A Go daemon that keeps a warm pool of one-job GitHub Actions runners in Cloud Hypervisor microVMs. No host runs it.
status: parked
---

Bosun runs one GitHub Actions job per microVM. No host imports its NixOS module, so jobs with a skiff label wait indefinitely.

## Terms

| Term | Meaning |
| --- | --- |
| skiff | A Cloud Hypervisor microVM that runs one job and then halts |
| hull | The kernel, initrd and `hull.json` manifest that a skiff boots from |
| class | What a `runs-on:` label resolves to: a hull, vCPUs, memory, an optional scratch disk, and the number of warm skiffs |

## How it works

Bosun keeps a pool of skiffs for each class. It deletes the just-in-time registration file when the runner comes online. On drain, deregister an idle runner before stopping its skiff so GitHub cannot assign another job.

Jobs run as root inside the guest. Keep the network restrictions in `apps/bosun/module.nix` on the parent unit so skiffs inherit them.

With `services.bosun.kthxEngine` set, Bosun also claims [kthx](kthx/built-apps.md) builds and boots a build hull for each claim.

## What is in the tree

- `apps/bosun/`: the daemon and its NixOS module. `.github/workflows/go.yml` runs its tests.
- To run Bosun, a host imports `apps/bosun/module.nix` and sets `services.bosun.enable` and `repo`. It sets `github.appId`, points `github.privateKeyFile` at the key in `nix/secrets/bosun.sops.yaml`, and declares a class. Add the host as a recipient of that file in `.sops.yaml` first.
- `nix/images/hull-*.nix`: the hulls, registered in `nix/hosts/default.nix`.
- `nix/secrets/bosun.sops.yaml`: Bosun's key on the GitHub App that Bosun shares with kthx.
- `terraform/network/cloudflare/kthx-engine.tf`: routes the kthx builds queue at `https://builds.kthx.dev/v1/`, to the kthx engine.
- `clusters/base/monitoring/grafana-dashboards/bosun.json`: a dashboard on both clusters, with no data.
