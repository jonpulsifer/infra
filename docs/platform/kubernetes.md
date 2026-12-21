---
title: Kubernetes
description: The two Talos clusters, how Flux applies changes and how people and workloads get access.
---

Two Talos Linux clusters run the lab's [workloads](workloads.md): `folly` at home and `offsite` at the remote site. Flux applies `clusters/` from `main`.

## Parts

| Part | Job |
| --- | --- |
| [optiplex](../hosts/optiplex.md) and [retrofit](../hosts/retrofit.md) | Control planes for Folly and Old School, respectively |
| [Workers](../hosts/index.md) | Run pods alongside the control planes |
| `clusters/<site>/bootstrap/` | Installs CoreDNS, `flux-operator` and the `FluxInstance` through Atlantis |
| `clusters/base/platform/` | Shared controllers, including `local-path` storage on each node's `data` volume |

## How state reaches a cluster

`instance.sync` in `flux-values.yaml` selects `clusters/<site>/flux-system/`, which includes `clusters/base/flux-system/`. Each Flux Kustomization applies one directory in `dependsOn` order. `spec.decryption` enables SOPS and `postBuild.substituteFrom` supplies [configuration](../reference/topology.md).

- Annotate script ConfigMaps with `kustomize.toolkit.fluxcd.io/substitute: disabled`. An unresolved shell `${VAR}` can stop every app in the Kustomization.
- Label `chartRef` HelmReleases in apps with `source.toolkit.fluxcd.io/kind: OCIRepository` to skip the patch for `chart.spec.interval`.

## Sandbox runtimes

Pods default to `runc`. `kata-clh` (a Cloud Hypervisor microVM) is available as a RuntimeClass. `packages/charts/app/` defaults to `gvisor` (a user-space kernel).

On Old School, the sandbox canary selects [hotrod](../hosts/hotrod.md) by `lolwtf.ca/sandbox` and tolerates its `NoSchedule` taint. Cluster-wide DaemonSets need that toleration too. Folly's classes use `general` without taints.

Both clusters run independent Agent Substrate installs with gVisor workers on `hotrod` and `oldschool` at Old School and `swell` at Folly. Each site uses its own trust roots, database, Garage bucket, and alert rules. [Crew](../apps/mate.md) runs its sandboxes as Agent Substrate gVisor actors on Old School (`WorkerPool/crew` in `ate-workers`). Both clusters also run standalone `agentgateway` (`clusters/offsite/agentgateway/`, `clusters/folly/agentgateway/`) for MCP tool routing.

The kubelet sets taints at registration. NodeRestriction blocks later kubelet changes, so an existing node needs a separate owner-approved `kubectl taint`.

## Signed Talos images

`.github/workflows/talos-images.yml` signs folly's installer, metal image and [netboot images](nixos/talos-boot.md#netboot-images) with the [Secure Boot keys](pki.md#talos-secure-boot-keys). Use the ISO for enrollment or recovery.

On first boot from disk, Talos fetches configuration from the `talos.config` URL with the install code in META. Later boots read STATE. “Reset to maintenance mode” wipes STATE and EPHEMERAL but leaves META, so the node retries a spent code.

## People

Sign in through Google or [tsidp](identity.md#people-on-the-tailnet). Google requires a Desktop client in `homelab-ng`. Register kubelogin's two localhost redirects in tsidp's admin UI. Reserve the admin certificate for emergencies.

`clusters/base/config/kube-login.json` names the clients. Remove the user's binding in `clusters/base/cluster-access-rbac.yaml` to revoke access.

## Rules

- Deploy each runtime handler from `main` to every node before using its RuntimeClass.
- Put new custom resource definitions (CRDs) in a separate Kustomization. Health-check the HelmRelease if it installs them. Add the Kustomization to each consumer's `dependsOn` or dry-run fails.
- Keep `helm.sh/resource-policy: keep` on `prometheus-operator-crds`. Uninstall otherwise deletes the CRDs and their objects.
- A change to `flux-values.yaml` alone needs a [manual plan](opentofu.md#rules).

## Where it lives

- `clusters/base/cluster-runtimeclass.yaml`: runtimes
- `clusters/base/platform/agent-substrate/`: shared Agent Substrate release
- `clusters/<site>/agent-substrate/`: per-site Agent Substrate state, workers, and patches
- `clusters/<site>/talos/talos.tf`: handlers, labels and taints
- `terraform/modules/flux-bootstrap/`: bootstrap module

## Related

- [Talos Linux](kubernetes/talos.md)
- [How changes ship](how-changes-ship.md)
- [Apply a Kubernetes change](../runbooks/apply-a-kubernetes-change.md)
- [Get kubectl access](../runbooks/get-cluster-admin-access.md)
- [Operate Postgres](../runbooks/operate-postgres.md)
- [Place an Agent Substrate actor](../runbooks/place-a-substrate-actor.md)
- [Operate Agent Substrate](../runbooks/operate-agent-substrate.md)
- [Install Talos on a node](../runbooks/install-talos-on-a-node.md)
- [Build the signed Talos images](../runbooks/build-the-signed-talos-images.md)
