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

The procedure is `docs/runbooks/apply-a-kubernetes-change.md`. The platform
page is `docs/platform/kubernetes.md`. These notes cover what an agent needs
beyond them.

## Notes

- Old School uses `offsite` in paths and contexts. `oldschool` is also a worker name.
- Pass `--context folly` or `--context offsite` to every `kubectl` and `flux`
  command. For a kubectl plugin such as `cnpg`, put `--context` after the
  plugin name.
- Each cluster's root sync is the `FluxInstance` in
  `clusters/<site>/bootstrap/flux-values.yaml`, which an OpenTofu root applies.
  Its source is the `GitRepository` named `infra`.
- Force a sync with
  `flux --context <site> -n flux-system reconcile kustomization <name> --with-source`,
  or with `flux --context <site> -n flux-system reconcile source git infra`.
  Then make sure the revision moved in `flux --context <site> get sources git -A`.
  Without the source, a Kustomization reconcile re-applies the old revision
  and reports success.
- If a HelmRelease did not upgrade after its Kustomization applied, inspect
  its Ready condition and upgrade failure before reconciling it. Run
  `flux --context <site> reconcile helmrelease <name> -n <namespace>` after
  correcting the cause. A change to a `valuesFrom` source is one cause.
- When several OCIRepository or HelmRepository sources fail to resolve names,
  inspect their Ready messages and CoreDNS logs before changing chart versions.
  Compare CoreDNS's forward target with the router in the cluster topology and
  check the gateway's DNS service and return route. An established Cilium BGP
  peer does not prove that pod DNS reaches the router. A recovered source can
  leave a dependent Kustomization unhealthy until its next health check.
- If Kyverno's HelmRelease fails an upgrade, inspect the existing policies in
  `clusters/base/platform/kthx-engine-policy/` and the HelmRelease conditions.
  A failed upgrade also makes the `kyverno` Kustomization fail its health check
  and blocks `kthx-engine-policy` through `dependsOn`. Keep image-verification
  enforcement in place when changing the policy; do not bypass the chart's
  legacy-policy check as a substitute for a compatible policy.
- `kubectl kustomize` skips Flux's `postBuild` substitution. In Flux, an
  undefined `${VAR}` becomes empty, and a `${...}` that envsubst cannot parse
  fails the Kustomization. Escape a literal as
  `$${...}`, or annotate the resource
  `kustomize.toolkit.fluxcd.io/substitute: disabled`.
  `flux build kustomization` with cluster access runs Flux's substitution.
- A Flux Kustomization substitutes only from the sources in its
  `postBuild.substituteFrom`. Make sure the parent lists `cluster-settings`,
  `cluster-topology` or `cluster-secrets` before you use one of their keys.
- Kustomization Ready, HelmRelease Ready and pods Running are three separate
  states. Check all three before you call a change live, and check the other
  cluster when the file is under `clusters/base/`.
- To remove a Flux Kustomization, delete its `Kustomization` object from git.
  Deleting only its `path` fails the Kustomization and leaves everything it
  applied in place.
- SOPS encrypts only the `data` and `stringData` values of
  `clusters/**/*.sops.yaml`. Read key names from the encrypted file, and never
  print a decrypted value.
- Argo CD runs on folly only. Git declares no Argo `Application`. The kthx
  engine can create them in `argo`.
- Postgres is CloudNativePG. Reach a database with
  `kubectl cnpg psql <cluster> -n <namespace> --context <site>`.
  `docs/runbooks/operate-postgres.md` has the rest.
- `mise run backup:coverage <site>` reports PVCs as `namespace/claim`.
  Query the claim in that namespace before deciding it is gone; a workload
  with the same name in another namespace is not the claim. If no pod mounts
  an uncovered claim, inspect its ownership and data before excluding it.
- If a pod from an alert is absent, query the Prometheus
  `ALERTS` series over the alert window to recover its labels and firing
  interval. Use the pod name and time window to find retained logs, as shown
  in `docs/runbooks/query-grafana-as-mate.md`. Current pod status alone does
  not explain an earlier alert.
- When a Job alert fires, inspect the named Job's final conditions before
  treating failed pods as a failed run. A successful Job can retain failed
  retry pods. Check the alert's rule and labels before calling it stale or
  changing the rule. For `backup-push`, follow
  `docs/runbooks/operate-postgres.md` to read every attempt and the final Job
  status.
- For a failed Velero backup, name its resource explicitly:
  `kubectl --context <site> -n velero get backups.velero.io`.
  An unqualified `get backups` can select CloudNativePG backups instead.
  If the reader account cannot list Velero backups, read the Velero server
  and node-agent logs. For pod-volume failures, inspect the failed
  `podvolumebackups.velero.io` status message and the node-agent logs on both
  clusters. Check the node agent's service account against
  `clusters/base/platform/velero/node-agent-rbac.yaml`: volume-path lookup
  reads CSI drivers and the `node-agent` DaemonSet; the backup creates and
  deletes hosting pods in `velero`. Trace the remaining backup and cleanup
  path before changing RBAC. After Flux applies a fix, check the next
  scheduled backup's phase and pod-volume results on both clusters; an
  earlier failed backup does not become healthy.
- For a change under `clusters/base/`, also use the `multi-cluster` skill.
