---
title: Workloads
description: What runs on the Folly and Old School Kubernetes clusters, the files that list it, and the workloads that have their own page.
---

Flux runs apps and controllers on both [Kubernetes](kubernetes.md) clusters. Old School handles public and upload-heavy workloads. Folly runs household, media, lab and GPU workloads.

On folly, use node affinity to keep heavy disk writes off the control plane. Workloads there share a disk with etcd. For `kata-clh` pods, budget for `podFixed` in `clusters/base/cluster-runtimeclass.yaml`. The guest kernel and virtual machine monitor consume resources outside the pod.

## Where it lives

| File or directory | What it lists |
| --- | --- |
| `clusters/<site>/apps/kustomization.yaml` | Apps that Flux applies |
| `clusters/<site>/flux-system/` | Other cluster Kustomizations |
| `clusters/base/flux-system/` | Shared controllers under `clusters/base/platform/` |
| `clusters/base/apps/` | Apps both clusters include by path |

In `clusters/folly/apps/`, a sibling `<name>.yaml` Kustomization applies the `<name>/` directory.

## Inspect workloads

| Question | Command |
| --- | --- |
| Which Flux Kustomizations are live? | `flux --context <site> get kustomizations -A` |
| Which Helm releases are live? | `flux --context <site> get helmreleases -A` |
| Which objects does a directory produce? | `kubectl kustomize <path>` |
| Does each directory render? | `mise run k8s:render-apps` |

The render check reports errors. It does not print the objects.

## Workloads with a page

| Workload | Cluster | Page |
| --- | --- | --- |
| kthx quick-site server | Old School | [Quick sites](../apps/kthx/sites.md) |
| kthx built-app engine | Old School. It deploys built apps to both clusters. | [Built apps](../apps/kthx/built-apps.md) |
| clankerbanker | Old School, as a kthx built app | [clankerbanker](../apps/clankerbanker.md) |
| Crew | Old School | [Crew](../apps/mate.md) |
| Weather Hub | Old School | [Weather Hub](../apps/hub.md) |
| PBX | both | [PBX](../apps/pbx.md) |
| Smiirl counter | folly | [Smiirl counter](../apps/smiirl.md) |
| Tidbyt apps | folly | [Tidbyt apps](../apps/tidbyt.md) |
| Flame Boss exporter | folly | [Flame Boss exporter](../apps/flameboss.md) |
| netbench | folly, with iperf3 on both | [netbench](../apps/netbench.md) |
| Monitoring | both | [Observability](observability.md) |
| Atlantis | Old School | [OpenTofu and Atlantis](opentofu.md) |
| GitHub Actions runners | both | [Build and release](build-and-release.md) |
| Postgres databases | both | [Operate Postgres](../runbooks/operate-postgres.md) |

Argo CD runs on folly from `clusters/folly/apps/argo/`. The kthx engine owns the `Application` objects in `argo` for [Targets](../apps/kthx/built-apps.md#targets) that use Argo.

## Related

- [Kubernetes](kubernetes.md)
- [Apply a Kubernetes change](../runbooks/apply-a-kubernetes-change.md)
