---
title: Backups
description: How Garage, Velero, CloudNativePG and etcd snapshots back up the lab's databases, volumes and etcd, and how each site copies them to GCS.
---

Backups write to a Garage S3 store at each site. A CronJob copies each store to GCS, encrypted.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| Garage | Stores the buckets `velero`, `cnpg` and `etcd`, and Folly's `netbox` and `openbao` | A NixOS service on [spore](../hosts/spore.md), [capsule](../hosts/capsule.md) and [forge](../hosts/forge.md) for Folly, a StatefulSet on [oldschool](../hosts/oldschool.md)'s `data` volume for Old School |
| Velero | Backs up objects, and the volumes of pods with the annotation `backup.velero.io/backup-volumes` | The `velero` namespace |
| barman-cloud plugin | Archives each database's base backups and WAL, through an `ObjectStore` named `garage` | The `cloudnative-pg` namespace |
| `etcd-snapshot` | Snapshots the cluster's etcd through the Talos API into `etcd/<site>/` | The `backups` namespace on each site |
| `openbao-snapshot` | Snapshots OpenBao's Raft store, the whole FML PKI, into `openbao/` | forge, `nix/services/openbao-snapshot.nix` |
| `backup-push` | Syncs the buckets in `BACKUP_PUSH_BUCKETS` to GCS through an rclone crypt remote | The `backups` namespace |
| `restore-drill` | Recovers the kthx database on Old School, and the tronbyt database on Folly, into a throwaway cluster | The `restore-drill` namespace on each site |

## Schedule

| Step | When |
| --- | --- |
| Velero Schedule `daily` | 02:00 Halifax |
| CNPG `ScheduledBackup` | Daily, 01:00 to 04:00 Halifax |
| etcd snapshot | 02:30 Halifax |
| `openbao-snapshot` | 03:30 Halifax |
| `backup-push` | `BACKUP_PUSH_SCHEDULE`: weekly on Folly, because of Starlink, and daily on Old School |
| `restore-drill` | 06:00 Halifax: the 1st of the month on Old School, the 15th on Folly |
| Crew session snapshot | Old School uploads at 05:00 Halifax; Folly pulls at 06:00 Halifax |

Folly’s `mate-db-pull` job downloads only the current day’s Crew dump. If the transfer fails or the gzip check fails, the previous local file stays in place. The snapshot is a recovery file, not a running replica.

On Old School, `clusters/offsite/config/cluster-settings.yaml` starts the GCS copy after the Crew dump starts. `clusters/offsite/flux-system/kustomization.yaml` limits rclone bandwidth and concurrency because Garage shares a disk with databases and sandbox workers. The job verifies the full copy on every run.

## Retention

- Velero keeps a backup 720 hours.
- Each `ObjectStore` keeps 30 days.
- The etcd jobs delete snapshots older than 14 days, and `openbao-snapshot` does the same.
- `backup-push` propagates Garage deletions to GCS with `rclone sync` unless the source bucket is empty. GCS keeps replaced and deleted versions for 30 days.

## Garage cluster

folly's Garage runs at replication factor 3 on the anchors: spore, capsule and forge. Each node stores every object and is its own zone. The cluster holds as much as the smallest node, so the layout gives each node 80 GB. RPC uses port 3901 on the Anchor network, and the firewall opens it to the other anchors only.

Every anchor serves S3, and clients name `s3.lolwtf.ca`, the S3 VIP (`S3_VIP` in `clusters/folly/config/anchor-topology.json`). keepalived from `nix/services/anchor-vips.nix` holds the VIP on capsule, then forge, then spore, and moves it off an anchor whose Garage loses its quorum or stops answering S3. `AnchorS3VipDown` fires when no anchor holds the VIP and serves.

A node with `homelab.garage.clustered` unset is a standalone store with replication factor 1. spore keeps its old standalone store in `/nfs/data/garage` as the rollback of [Migrate Garage to three nodes](../runbooks/migrate-garage-to-three-nodes.md).

## Credentials

1Password holds Garage keys in `garage-<site>` and the crypt and Velero passwords in `backup-crypt`. The anchors share `garage/rpc-secret` in their host SOPS files.

`mise run garage:bucket <name> <host>` adds a bucket on folly, escrows its key, stores it for the host and grants the push key access. The GCS [workload identity](pki.md#workload-identity) grant names the cluster and ServiceAccount `backups:backup-push`.

### Velero permissions

The chart binds `velero-server` to `cluster-admin`. The HelmRelease assigns the DaemonSet a separate account, `velero-node-agent`, so a node agent gets no admin token. Its role in `clusters/base/platform/velero/node-agent-rbac.yaml` reads pods, claims and volumes and manages Velero objects only in `velero`.

## Volumes

Every claim on folly uses `local-path`, a `local` volume on one node's `data` volume. No pod mounts storage from a host outside the cluster, so a stopped anchor does not hang a pod. A claim lives on one node, so Velero is the copy of a claim that has no second instance. [Restore a volume](../runbooks/restore-a-volume.md) recovers it on another node.

Velero skips a PVC bound to a hostPath volume. Migrate any such claim to a `local` volume with [Migrate a local-path volume](../runbooks/migrate-a-local-path-volume.md) before relying on its backup.

## Volume coverage

Velero copies only volumes that a running pod names in `backup.velero.io/backup-volumes`. A backup can show `Completed` even when Velero skips a volume. Check `VeleroBackupWarnings` for gaps.

`mise run backup:coverage [context]` checks claims on Folly by default. `oldschool` selects the `offsite` context. It accepts annotated volumes, CloudNativePG claims, ephemeral sandboxes and exclusions in `scripts/backup-coverage.exclusions`. It fails on any other claim. The check verifies configuration, not a successful backup.

## Rules

- Annotate each new persistent app volume or document its exclusion. Run `mise run backup:coverage folly` and `mise run backup:coverage oldschool` before you merge.
- Keep `backup-crypt` in 1Password. Losing its passwords makes the GCS copy and Velero file backups unreadable.
- Label backup CronJobs `lolwtf.ca/backup: "true"` for `BackupJobStale`, `BackupJobMissed` and `BackupJobFailed`. Omit the monthly restore drill, which exceeds the eight-day limit.
- Give a new database an `ObjectStore` and a `ScheduledBackup`. It has no backup without them.
- Keep Flux pruning disabled on `tally-pg` and `mate-db`. Deleting a CloudNativePG `Cluster` also deletes its volumes.
- Give a re-created `Cluster` a new `backup.serverName`. The kthx engine does this for a Datastore: each generation archives under its own prefix, `<name>-<8 hex characters of the row id>`. The plugin refuses a prefix that holds WAL; [Recover a re-created database](../runbooks/recover-a-re-created-database.md) has the steps.

## Where it lives

- `nix/services/garage.nix` and `scripts/garage-bucket.sh`: Garage on the anchors, and a new bucket
- `nix/services/openbao-snapshot.nix`: the OpenBao snapshot
- `clusters/<site>/etcd-snapshot/`: the etcd snapshots
- `clusters/offsite/garage/`: Old School's Garage
- `scripts/backup-coverage.sh`, `scripts/backup-coverage.exclusions`: the volume coverage check
- `clusters/base/platform/velero/`, `barman-cloud/`, `backups/`: Velero, the plugin and `backup-push`
- `clusters/base/platform/kthx-engine-target/backup/`: the store the kthx Datastores archive to
- `clusters/offsite/apps/restore-drill/`, `clusters/folly/apps/restore-drill/`: the restore drill
- `clusters/folly/apps/kthx-standby/`: async CNPG warm-standby replicas on Folly pulling base backups and WAL from Old School Garage (`OFFSITE_GARAGE_S3_ENDPOINT`)
- `clusters/<site>/config/cluster-settings.yaml`: `GARAGE_S3_ENDPOINT`, `OFFSITE_GARAGE_S3_ENDPOINT`, `BACKUP_PUSH_SCHEDULE`, `BACKUP_PUSH_BUCKETS`
- `terraform/gcp/projects/homelab-ng/backups.tf`: the buckets
- `clusters/base/monitoring/backup-rules.yaml`, `clusters/base/monitoring/etcd-snapshot-rules.yaml`: the alerts

## Related

- [Restore a database](../runbooks/restore-a-database.md)
- [Restore OpenBao](../runbooks/restore-openbao.md)
- [Recover a re-created database](../runbooks/recover-a-re-created-database.md)
- [Restore a volume](../runbooks/restore-a-volume.md)
- [Restore etcd on Talos](../runbooks/restore-etcd-on-talos.md)
- [Migrate Garage to three nodes](../runbooks/migrate-garage-to-three-nodes.md)
- [Restore from the GCS copy](../runbooks/restore-from-the-gcs-copy.md)
- [Migrate a local-path volume](../runbooks/migrate-a-local-path-volume.md)
