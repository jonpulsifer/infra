---
title: Backups decisions
description: The constraints behind the lab's backup jobs, databases, Garage stores and Velero setup, each with the file it governs.
---

These are the constraints behind the lab's backups, each with the file it governs.

## Postgres archives

- A Postgres Datastore archives WAL to the datastore namespace's `ObjectStore` only when the namespace has one. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- The engine adds the daily `ScheduledBackup` after the `Cluster` is Ready with the archiver in place, at a minute spread by name. The store's retention policy prunes the archive. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- Each generation of a managed Postgres Datastore has its own archive prefix, so a Datastore created again under one name does not archive into the history of the one it replaced. `apps/kthx-engine/src/db/schema.ts`
- A re-created `Cluster` archives WAL to a new `serverName` prefix, because the barman-cloud plugin refuses a prefix that already holds WAL. `packages/charts/app/values.yaml`
- The kthx engine chart gives a re-created `Cluster` a new prefix, such as the cluster name with a numeric suffix. `packages/charts/kthx-engine/values.yaml`
- A `Cluster` has one barman `serverName` prefix for each generation. A re-created `Cluster` recovers from the previous prefix and archives under the next. `clusters/folly/apps/tally/database.yaml`
- CloudNativePG schedules backups in UTC, so `ScheduledBackup` times are written in UTC. Tally's backup runs half an hour after tronbyt's. `clusters/folly/apps/tally/database.yaml`
- The CloudNativePG operator finds the barman-cloud plugin through the labelled Service in its own namespace, so the kustomization moves the release manifest from `cnpg-system` to `cloudnative-pg`. `clusters/base/platform/barman-cloud/kustomization.yaml`

## Database volumes and pruning

- The tally ledger `Cluster` sets prune to disabled, because CloudNativePG deletes the volume with the `Cluster` and Flux must not prune the ledger. `clusters/folly/apps/tally/database.yaml`
- The `mate-db` `Cluster` disables Flux pruning for the same reason, and the nightly dump is the only other copy. `clusters/offsite/apps/mate/database.yaml`
- The tally ledger holds rows that the app seals under a per-ledger key, so the database and its barman backups hold ciphertext, ids, batch ids and HMAC tokens. `clusters/folly/apps/tally/database.yaml`
- The wishlist mirror restores a dump into an empty `Cluster` and skips CloudNativePG's import, which replays Neon's `pg_attver` column options that stock Postgres rejects. The restore drops those lines only and copies no live credentials. `clusters/offsite/apps/wishlist-mirror/cluster.yaml`

## Velero

- Velero skips a pod volume it cannot read, such as one on a hostPath PV, with a warning, and still marks the backup Completed. The local-path provisioner uses the `local` volume type for this reason, and an alert fires on backup warnings. `clusters/base/monitoring/backup-rules.yaml`
- Velero reads the kopia repository password by a fixed Secret name and key. A lost password makes every file-system backup unreadable. `clusters/base/platform/velero/external-secret.yaml`

## Backup jobs

- Backup jobs use `restartPolicy: Never`, so each failed attempt keeps its log. `OnFailure` deletes the retried pod once `backoffLimit` is spent. `clusters/folly/etcd-snapshot/cronjob.yaml`
- The etcd snapshot job runs `talosctl` as an init container and `rclone` as the main container over a shared `emptyDir`, because the `talosctl` image has no shell. `clusters/folly/etcd-snapshot/cronjob.yaml`
- Each site keeps its own `etcd-snapshot` directory, because the `talos.dev` ServiceAccount kind exists only on a Talos control plane and the CronJob names that site's Talos root. `clusters/folly/flux-system/etcd-snapshot.yaml`
- The restore drill has no `lolwtf.ca/backup` label, because `BackupJobStale` would hold a monthly job to an eight-day window. `KubeJobFailed` alerts on a failed drill. `clusters/folly/apps/restore-drill/cronjob.yaml`
- The restore drill uses `restartPolicy: Never`, because `OnFailure` deletes the retried pod once `backoffLimit` is spent and no log survives. `clusters/folly/apps/restore-drill/cronjob.yaml`

## GCS copy

- The backup push uses `rclone sync`, so a deletion at the source reaches GCS and the bucket's object versioning keeps the old copy. `clusters/base/platform/backups/cronjob.yaml`
- The `backup-push` ServiceAccount name matters, because OpenTofu federates its cluster-qualified subject to the cluster's GCP backup account. `clusters/base/platform/backups/service-account.yaml`
- The push mirrors Garage, so a delete there deletes in GCS, and versioning keeps removed objects for 30 days. The writers hold object admin because the job deletes and overwrites objects. `terraform/gcp/projects/homelab-ng/backups.tf`

## Garage

- The S3 VIP prefers capsule first because its Garage data sits on NVMe. spore is last because it already serves NFS and Smee. `nix/services/anchor-vips.nix`
- The Garage VIP check needs the admin health endpoint, which answers 200 only while a quorum is up, and an answer on the S3 port. Any HTTP status from S3 counts, because unsigned requests get 403. `nix/services/anchor-vips.nix`
- A standalone Garage store assigns its own one-node layout. The owner assigns the anchors' three-node layout, and writing keys and buckets needs its quorum. `nix/services/garage.nix`
