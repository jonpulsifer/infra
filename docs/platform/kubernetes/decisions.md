---
title: Kubernetes decisions
description: The constraints behind how Flux applies the Kubernetes clusters and how their platform controllers are configured, each with the file it governs.
---

These are the constraints behind the Kubernetes clusters and their Flux setup, each with the file it governs.

## Flux substitution

- ConfigMaps that hold scripts or dialplans written in `${...}` disable Flux substitution with an annotation. Flux reads those references as variables, and one it cannot resolve fails the Kustomization and can stop the other apps. `clusters/base/apps/pbx/kustomization.yaml`
- ConfigMaps that hold shell, Zeek or Asterisk dialplan code set `kustomize.toolkit.fluxcd.io/substitute` to disabled. `clusters/folly/apps/pbx/kustomization.yaml`
- Manifests under Flux substitution avoid JavaScript template literals and other dollar-brace text, because an unresolved variable fails the apps Kustomization. `clusters/offsite/apps/identity-spike/echo.yaml`
- The agent configuration placeholders use the `@NAME@` form, because Flux post-build substitution rewrites the dollar-brace form. `images/spire-agent-tpm/devid-init/render.go`

## Flux applies

- Jobs carry the Flux force annotation because a Job's pod template is immutable. Flux replaces the Job to apply a change. `clusters/folly/apps/spire-test/clients.yaml`
- A Kustomization depends on the CRD sources of the kinds it renders, so the dry-run and the Helm install find each CRD. `clusters/offsite/flux-system/apps.yaml`

## HelmRelease settings

- The apps Kustomization patches `chart.spec.interval` onto every HelmRelease, which exists only for `chart.spec` releases. A release that uses a `chartRef` carries the label `source.toolkit.fluxcd.io/kind: OCIRepository` to skip the patch. `clusters/offsite/apps/kustomization.yaml`
- HelmReleases under `clusters/base/platform` set their own intervals, history and upgrade policy, because the apps overlays' HelmRelease patches do not reach that directory. `clusters/base/platform/cloudnative-pg/helm-release.yaml`
- Renovate does not bump the gateway-api CRD version. Each cluster's `cluster-gateway` config couples to it, so the version is bumped by hand per cluster. `.github/renovate.json5`

## Platform controllers

- Node Feature Discovery on folly runs one master without leader election and skips owner references. It survives an unreachable API server when the control plane's disk saturates, and leader election hits an upstream nil dereference on shutdown. `clusters/folly/nodes/node-feature-discovery.yaml`
- CoreDNS restarts when `kube-root-ca.crt` rotates, because it reads the API-server CA only at start. It runs two replicas with preferred anti-affinity, so DNS survives a lost pod or node and a one-node site still runs both. `terraform/modules/flux-bootstrap/main.tf`

## Network policy

- The kthx NetworkPolicy admits the host entity for the kubelet readiness probe. Cilium admits it by default with `allow-localhost` set to `auto`, and not with `allow-localhost` set to `policy`. `packages/charts/kthx/templates/networkpolicy.yaml`
