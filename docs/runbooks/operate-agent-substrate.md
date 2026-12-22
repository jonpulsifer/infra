---
title: Operate Agent Substrate
description: Operate, upgrade, back up, and roll back the independent Agent Substrate installs on Old School and Folly.
---

Use this runbook for day-two operations on Agent Substrate across `offsite` (Old School) and `folly` (Folly).

Each site owns its database, certificate authorities, SOPS secrets, Garage bucket, worker pool, and Prometheus alerts. Change one site per pull request so a fault stays local.

## Before you start

- Have `flux`, `kubectl`, `sops`, and `mise` installed.
- Set `SOPS_AGE_KEY_FILE` to `~/.config/age/keys.txt` for secret work.
- Read [Apply a Kubernetes change](apply-a-kubernetes-change.md) and [Manage SOPS secrets](manage-sops-secrets.md).

## Check health

1. Inspect Flux reconciliation and pods on the target cluster.

   ```bash
   SITE=offsite
   flux --context "$SITE" get ks -A | grep agent-substrate
   kubectl --context "$SITE" -n ate-system get pods -o wide
   kubectl --context "$SITE" -n ate-workers get pods -o wide
   kubectl --context "$SITE" -n podcertificate-controller-system get pods -o wide
   ```

   Result: every Kustomization shows `Ready=True` and `atelet` runs on `hotrod` and `oldschool` (`offsite`) or `swell` (`folly`).

2. Make sure CloudNativePG archiving and backups succeed.

   ```bash
   kubectl --context "$SITE" -n ate-system get cluster substrate-db
   kubectl --context "$SITE" -n ate-system get backups.postgresql.cnpg.io
   ```

   Result: `substrate-db` reports `Cluster in healthy state` and the newest backup shows `completed`.

3. Make sure the backup coverage script reports `substrate-db-1` as `cnpg`.

   ```bash
   mise run backup:coverage "$SITE"
   ```

   Result: `ate-system/substrate-db-1` prints `cnpg`.

## Upgrade one site

1. Add the new pinned upstream revision and image digests under `clusters/base/platform/agent-substrate/`.
2. Point only the target site's `clusters/<site>/agent-substrate/flux/kustomization.yaml` at the new directory.
3. Update `workerImage` in `clusters/<site>/agent-substrate/workers/workerpool.yaml` (and `clusters/offsite/agent-substrate/workers/workerpool-crew.yaml`, `workerpool-crew-heavy.yaml` and `workerpool-crew-admin.yaml` on Old School) in the same pull request. For microVM pools on Old School, keep verified `amd64` assets staged in Garage bucket `substrate-assets` as referenced by `clusters/offsite/agent-substrate/workers/sandboxconfig-microvm.yaml`.
4. Run validation before you push.

   ```bash
   mise run k8s:render-apps && mise run k8s:check-rules && mise run comments:check
   ```

   Result: every check exits with status 0.

5. Merge the pull request, reconcile Flux on that site, and make sure every alert stays quiet.

## Roll back one site

1. Revert the site pull request in Git.
2. Keep `prune: false` on `agent-substrate-state` so `substrate-db` and trust roots remain intact.
3. Reconcile Flux on the affected site.

   ```bash
   flux --context "$SITE" reconcile source git infra -n flux-system
   flux --context "$SITE" reconcile kustomization agent-substrate-flux -n flux-system
   ```

   Result: the site returns to the pinned release without touching the other site.

4. To drain workers without removing the control plane, set `replicas: 0` in `clusters/<site>/agent-substrate/workers/workerpool.yaml` (and `workerpool-crew.yaml`, `workerpool-crew-heavy.yaml` and `workerpool-crew-admin.yaml` on Old School).

## Rotate trust roots and secrets

- `clusters/<site>/agent-substrate/state/secrets/` holds site-specific SOPS-encrypted keys and database credentials.
- `clusters/offsite/garage/garage-substrate.sops.yaml` matches `offsite` S3 credentials.
- `nix/secrets/spore.sops.yaml` matches `folly` S3 credentials under `garage.keys.substrate`.
- Rotate one site at a time and keep `k8s-credential-provider` disabled unless a scoped secret policy exists.

## Limits and non-guarantees

- There is no automatic cross-site failover, actor migration, or shared snapshot bucket.
- `EgressPolicy` authorizes hostname, port, and protocol only. It does not restrict HTTP path or method.
- `atenet-egress` proxies HTTP, HTTPS, and TLS-SNI traffic only. Raw TCP protocols (such as SSH, Talos API, and Postgres) are outside `atenet-egress`.
- On both clusters, `clusters/base/platform/agent-substrate/v1.1.0/control/flux-kustomization.yaml` lists `system:serviceaccount:mate:mate` in `--authz-bootstrap-owners`, allows `spiffe://cluster.local/ns/mate/sa/mate` in `--ingress-allowed-spiffe-ids`, and sets `--route-timeout=1h` on `atenet-router`.
- `kubectl-ate proxy actor` uses a Kubernetes `PodCertificateRequest` for `ate-system/atenet-client`, governed by kubeconfig RBAC rather than `AccessPolicy`.
- `atelet` logs cache-growth warnings for `--sandbox-asset-cache-max-bytes` and `--snapshot-cache-max-bytes`. Monitor disk pressure on `hotrod`, `oldschool` and `swell`.
- `clusters/<site>/monitoring/agent-substrate-rules.yaml` alerts on `kube-state-metrics`, `kubelet`, and CNPG metrics only.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| `AgentSubstrateDeploymentUnavailable` | Control plane or worker deployment has zero ready replicas | Inspect pod events and logs in that namespace |
| `AgentSubstrateAteletUnavailable` | `atelet` failed or node is unready | Inspect `ate-system/atelet` and `hotrod`, `oldschool` or `swell` |
| `AgentSubstrateDatabaseDown` | `substrate-db` collector is down | Check `cluster/substrate-db` and `PodMonitor` |
| `AgentSubstrateDatabaseArchiveFailing` | WAL push to Garage failed | Check Garage health and `ObjectStore/garage` |
| `AgentSubstrateDatabaseVolumeLow` | `substrate-db-1` PVC is below 15% free | Remove unused actors or expand the PVC |
| Actor enters `ACTOR_STATE_CRASHED` | Worker pod stopped while actor ran without a snapshot | Revert or delete and recreate the actor |

## Related

- [Place an Agent Substrate actor](place-a-substrate-actor.md)
- [Kubernetes](../platform/kubernetes.md)
- [Backups](../platform/backups.md)
- [Restore a database](restore-a-database.md)
