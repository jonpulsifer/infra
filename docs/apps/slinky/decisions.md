---
title: Slinky decisions
description: The constraints behind the Slinky manifests on folly that a maintainer could break by editing them.
---

These are the constraints behind the Slinky deployment on folly, each with the file it governs.

## Operator install

- The `slinky.slurm.net` CRDs have their own HelmRelease, so an operator upgrade cannot drop them. `clusters/folly/apps/slinky/helm-release-crds.yaml`
- The operator image tag is set explicitly, because the OCI chart's `appVersion` carries a build suffix that no image reference may hold. `clusters/folly/apps/slinky/helm-release-operator.yaml`

## Workers and CPU

- The `NodeSet` sets `oversubscribeNode` so two workers can share a Kubernetes node. Each worker stays on its node, because `slurmd` registers the host's topology and a moved pod would re-register as invalid. `clusters/folly/apps/slinky/helm-release-slurm.yaml`
- `slurmd` reserves what the limits do not cover as specialized cores, in whole cores. A limit of 1 CPU leaves no usable core on a hyper-threaded node, so requests stay small and limits are not. `clusters/folly/apps/slinky/helm-release-slurm.yaml`
