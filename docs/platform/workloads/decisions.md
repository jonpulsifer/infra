---
title: Workloads decisions
description: The constraints behind how folly and offsite workloads are scheduled, sized and probed, each with the file it governs.
---

These are the constraints behind the workload manifests, each with the file it governs.

## Scheduling

- Disk-heavy and CPU-heavy workloads such as smiirl, tronbyt and the tally OCR worker avoid the control-plane node optiplex. No node is tainted, so node affinity keeps their volumes off the disk that etcd shares. `clusters/folly/apps/smiirl/02-deployment.yaml`
- The dump workload uses node affinity to stay off the control-plane node, because no node is tainted and etcd shares that node's disk. `clusters/folly/apps/dump/dump.yaml`
- Jellyfin rolls with `maxSurge: 0` because the node has one i915 GPU. `Recreate` fails because server-side apply cannot prune the defaulted `rollingUpdate`. `clusters/folly/apps/jellyfin/deployment.yaml`
- The device plugin injects the GPU render node into Jellyfin, so the pod mounts no `/dev/dri` hostPath. `clusters/folly/apps/jellyfin/deployment.yaml`

## Resources

- The `kata-clh` RuntimeClass sets `podFixed` overhead, because each microVM's guest kernel and VMM run outside the pod cgroup. A sandbox takes about 1 GiB of node memory against 600 to 720 MiB inside its cgroup. `clusters/base/cluster-runtimeclass.yaml`
- Folly workloads set requests so the kubelet does not evict them first as BestEffort. They set no CPU limit, because bursts exhaust a CFS period's quota and throttle the pod at low average use. `clusters/folly/apps/tally/database.yaml`

## Environment

- A pod whose config prefix matches its Service name sets `enableServiceLinks: false`. Service link variables such as `NAME_PORT` collide with the app's own settings and can crash it. `clusters/folly/apps/pbx/switchboard.yaml`

## Prowler

- The API liveness probe checks no dependency, so an outage of Postgres, Valkey or the graph database never restarts the pod. `packages/charts/prowler/templates/api.yaml`
- The API readiness probe sends the service Host header, which the Django allowed hosts accept. It runs every 20 seconds because the endpoint is throttled to 60 requests a minute per client IP. `packages/charts/prowler/templates/api.yaml`
- The UI runs as the image's `nextjs` user by numeric uid, because `runAsNonRoot` cannot verify a user name. `packages/charts/prowler/templates/ui.yaml`
- The graph database is DozerDB. Attack Paths runs `CREATE DATABASE` per tenant, which Neo4j Community Edition lacks. `packages/charts/prowler/values.yaml`
- The API worker count and Celery concurrency are set. Unset, each starts a process per CPU and each process loads the full SDK, which overruns the memory limit. `packages/charts/prowler/values.yaml`
- The API's tenant-scoped role differs from the owner role that CNPG bootstraps, and the first migration creates it. `packages/charts/prowler/values.yaml`
