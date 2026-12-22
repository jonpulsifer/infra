---
name: kubernetes-gitops
requires: [bash]
description: >-
  Change or inspect Kubernetes state on the Folly and Old School clusters through
  Flux. Use when editing anything under clusters/, forcing a Flux sync, or
  finding why a merged manifest has not taken effect.
metadata:
  runbook: docs/runbooks/apply-a-kubernetes-change.md
  wiki: https://docs.kthx.dev/runbooks/apply-a-kubernetes-change/
---

# Kubernetes GitOps

Follow `docs/runbooks/apply-a-kubernetes-change.md`. Pass `--context folly`
or `--context offsite` (for `oldschool`) to kubectl and Flux. For plugins put it after the plugin
name. Use `mise run flux:diagnose <site> <namespace> <name> --json` to check sync.

- Share a directory with its own `kustomization.yaml` under `clusters/base/`.
  Reference the directory from each site or use `clusters/base/flux-system/`
  like neighbouring components. Keep structural differences in site directories.
- Verify every substitution source in the parent's `postBuild.substituteFrom`.
  Undefined keys become empty. Escape literals as `$${...}` or set
  `kustomize.toolkit.fluxcd.io/substitute: disabled` on the resource.
- Run `mise run k8s:render-apps` for both sites. Unlike `kubectl kustomize`,
  `flux build kustomization` with cluster access includes substitutions.
- Reconcile with `--with-source` and verify the revision, Kustomization,
  HelmRelease and pods separately. Check both sites for shared changes.
  Remove the Flux Kustomization in Git, not just its target directory.
- For alerts see `docs/runbooks/query-grafana-as-mate.md`, for Velero see
  `docs/runbooks/restore-a-volume.md` and for CNPG see `docs/runbooks/operate-postgres.md`.
