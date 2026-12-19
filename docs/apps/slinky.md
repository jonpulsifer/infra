---
title: Slinky
description: Slurm on the folly cluster through the Slinky operator, a six-worker cluster with a shared scratch on forge, for learning the scheduler and running demo jobs.
status: experiment
---

Slinky runs Slurm on folly for scheduler demos. The cluster has six workers and no production jobs.

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Login pod over SSH | The `slurm-login-folly` Service in `slurm`, a folly load-balancer address | Root, with the owner's GitHub SSH keys |
| Demos | `/opt/demos/` in the login pod | Anyone in the login pod |
| Shared scratch | `/shared` in the login pod and every worker, forge's `/srv/slurm` over NFS | Any job and any login shell |
| REST API | `http://slurm-restapi:6820` inside the cluster | A holder of a Slurm JWT |
| Metrics | `slurm_*` series in folly's Prometheus | Grafana |

[Run a Slurm demo](../runbooks/run-a-slurm-demo.md) has the steps.

## Limits

- Each worker offers one core (two hardware threads) and 1 GB. A job asking for more workers than exist waits indefinitely.
- Put job output under `/shared` with `--output`. Other paths are local to a worker. Nothing backs up `/shared`.
- If [forge](../hosts/forge.md) stops serving NFS, access to `/shared` hangs even while pods report Ready. Check `ForgeNfsServerDown`.
- There is no accounting database for `sacct`.
- The login pod uses the owner's GitHub SSH keys. Update the HelmRelease when they change.

## How it works

The operator in `slinky` manages the cluster in `slurm`. That namespace permits privileged pods because `slurmd` gives each job step its own cgroup. The REST API uses `slurm-token-root`.

Two workers can share a node. Keep each worker on its node because it registers that host's CPU topology. Keep the CPU limit at two or more. A one-CPU limit leaves no complete core on a hyper-threaded node.

`nix/services/slurm-nfs.nix` declares the export. Flux reads the server address from `anchor-topology`.

## Operate

No alert watches Slinky. The controller's metrics reach Prometheus through its ServiceMonitor.

| Check | Command |
| --- | --- |
| Operator and webhook | `kubectl --context folly -n slinky get pods` |
| Cluster pods | `kubectl --context folly -n slurm get pods` |
| Slurm's view | `kubectl --context folly -n slurm exec slurm-controller-0 -- sinfo` |

To change the cluster, edit the values in `clusters/folly/apps/slinky/helm-release-slurm.yaml` and merge. A worker count change rolls the `NodeSet`.

## Reference

- Manifests: `clusters/folly/apps/slinky/`
- Demos: `clusters/folly/apps/slinky/demos/`
- Upstream: [github.com/SlinkyProject/slurm-operator](https://github.com/SlinkyProject/slurm-operator)
