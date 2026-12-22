---
title: Restore a volume
description: Restore the files of a volume from a Velero backup in Garage, or from the encrypted GCS copy, when the volume is lost or damaged.
---

Use this runbook to restore a PersistentVolumeClaim from a Velero backup. Velero restores the claim, its pod and the files that the node agent backed up with kopia. Only a pod with the annotation `backup.velero.io/backup-volumes` has a copy of its volumes. [Backups](../platform/backups.md) describes the schedule and the retention.

> [!WARNING]
> This procedure changes live state by hand. It is an exception to the GitOps rule because git holds no data, only the declaration of the volume.

## Before you start

- Get `kubectl` access, as [Get cluster admin access](get-cluster-admin-access.md) describes.
- Use the `velero` CLI from the mise toolchain. Pass `--kubecontext <site>` to each `velero` command.
- If Garage has lost the `velero` bucket, follow [Restore from the GCS copy](restore-from-the-gcs-copy.md). Then wait one minute for Velero to read the bucket.

`<site>` is `folly` or `offsite`.

## Check the backup

Use `kubectl --context <site> -n velero get backups.velero.io` because `backups`
can select CloudNativePG. For volume failures check `podvolumebackups.velero.io`
and server and node-agent logs on both sites. If access limits prevent a list,
start with the logs. Compare `clusters/base/platform/velero/node-agent-rbac.yaml`
with CSI driver and DaemonSet reads and hosting pod creation and cleanup in
`velero`. After a fix, verify the next backup and volume results on both sites.

For a gap in `mise run backup:coverage <site>`, use the exact `namespace/claim`.
Check ownership and data before excluding a claim even if no pod mounts it.

## Restore the volume

1. Find the newest completed backup of the schedule `daily`.

   ```bash
   velero backup get --selector velero.io/schedule-name=daily --kubecontext <site>
   ```

   Result: Backup names of the form `daily-<timestamp>`.

2. Make sure that the backup holds the volume.

   ```bash
   velero backup describe <backup> --details --kubecontext <site>
   ```

   Result: A `Pod Volume Backups` list with the volume and the phase `Completed`.

3. Stop the app that mounts the volume. Suspend its HelmRelease or Kustomization, then scale it to zero.

   ```bash
   flux suspend helmrelease <release> -n <namespace> --context <site>
   kubectl scale deployment <app> -n <namespace> --replicas 0 --context <site>
   ```

4. Delete the claim. Velero skips an object that exists.

   ```bash
   kubectl delete pvc <pvc> -n <namespace> --context <site>
   ```

   Result: `persistentvolumeclaim "<pvc>" deleted`.

5. Keep the scaled-down owner from adopting the restored pod. Velero strips the pod's `ownerReferences`, but the pod keeps its selector label, so the owner adopts and deletes it, the PodVolumeRestore hangs and the restore queue blocks. Put a resource modifier ConfigMap in the `velero` namespace. Its rule is a JSON patch on `pods` in `<namespace>` that tests the label, then removes it. The label is `pod-template-hash` for a Deployment, and `controller-revision-hash` and `statefulset.kubernetes.io/pod-name` for a StatefulSet. A `test` that fails leaves the pod unmodified, so make sure the label is gone after step 6.

6. Restore the pod, the claim and the volume. Do not use `--selector`. Include `persistentvolumes`, or the claim stays `Pending`.

   ```bash
   velero restore create --from-backup <backup> --include-namespaces <namespace> --include-resources pods,persistentvolumeclaims,persistentvolumes --resource-modifier-configmap <modifiers> --wait --kubecontext <site>
   ```

   Result: `Restore completed with status: Completed`.

7. Make sure that the restore filled the volume.

   ```bash
   velero restore describe <restore> --details --kubecontext <site>
   ```

   Result: A `Pod Volume Restores` list with the phase `Completed`.

8. Delete every bare pod in the namespace, so that no owner shares a claim with one. The restore recreates each pod in the backup that has no live namesake, not only the one with the annotation. Then resume the release and scale the owner back up: `flux resume` and a reconcile leave the replicas at zero.

   ```bash
   kubectl get pods -n <namespace> --context <site> -o json | jq -r '.items[] | select(.metadata.ownerReferences == null) | .metadata.name' | xargs -r kubectl delete pod -n <namespace> --context <site>
   flux resume helmrelease <release> -n <namespace> --context <site>
   kubectl scale deployment <app> -n <namespace> --replicas 1 --context <site>
   ```

9. Make sure that the app's pod is `Running` and has the files.

   ```bash
   kubectl exec <pod> -n <namespace> --context <site> -- ls <mount-path>
   ```

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| `velero backup get` lists no backups. | The BackupStorageLocation is unavailable. | Run `velero backup-location get --kubecontext <site>`. Make sure that Garage answers. |
| The backup has no `Pod Volume Backups`. | The pod has no annotation, or its PVC is bound to a hostPath volume. | Follow [Migrate a local-path volume](migrate-a-local-path-volume.md). Restore an older backup that has the volume. |
| The restore is `PartiallyFailed`. | An object exists, or a plugin is missing. | Run `velero restore logs <restore> --kubecontext <site>`. Delete the object that exists, then restore again. |
| The restore stays `InProgress`, and `velero restore delete` waits. | The restored pod does not run, so its PodVolumeRestore never ends. | Run `kubectl -n velero patch podvolumerestore <pvr> --type merge -p '{"spec":{"cancel":true}}'`. |
| The restored pod is `Init` for a long time. | The init container restores the volume. | Wait. Read `kubectl logs <pod> -c restore-wait -n <namespace>`. |

## Restore beside the live volume

Use this procedure to test a backup while the app runs. It leaves the live volume as it is.

> [!WARNING]
> A resource modifier patch that fails does not block the object. Velero creates the object unmodified and reports only a namespace error at the end. Use `test` operations. Make sure that the pod spec is right after creation.

1. Restore into a new namespace. Include the same three resources as step 6.

   ```bash
   velero restore create --from-backup <backup> --include-namespaces <namespace> --namespace-mappings <namespace>:drill-<namespace> --include-resources pods,persistentvolumeclaims,persistentvolumes --resource-modifier-configmap <modifiers> --wait --kubecontext <site>
   ```

2. Put a resource modifier ConfigMap in the `velero` namespace first. The rules drop scarce resources such as `gpu.intel.com/i915` from limits and requests. They drop hostPath mounts of live data. They set the container command to `sleep infinity`.

3. Do not patch `/metadata/ownerReferences`. Velero removes it, and the patch fails.

4. Make sure that the restored claim is `Bound` to a new volume. Compare the files with the live pod.

5. Delete the namespace `drill-<namespace>`. If a restore stays `InProgress`, use the troubleshooting row above.

## Related

- [Backups](../platform/backups.md)
- [Restore a database](restore-a-database.md)
- [Migrate a local-path volume](migrate-a-local-path-volume.md)
