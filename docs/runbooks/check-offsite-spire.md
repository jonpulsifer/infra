---
title: Check the offsite SPIRE pilot
description: Review the gate for offsite workload identity, verify the smoke Job and stop the pilot through Flux.
---

`clusters/offsite/flux-system/kustomization.yaml` includes `spire.yaml`. Flux reconciles the isolated Oldschool pilot from `clusters/offsite/spire/`. Check issuance after a sync or recovery.

The pilot trusts Kubernetes on offsite, including the node and anyone who can create pods in the pilot namespaces. It makes no hardware claim. The pilot uses `oldschool` as the site name. The node has the same name, but the site identity does not depend on the node name. The Kubernetes context and repository paths use `offsite`. The trust domain `oldschool.lolwtf.ca` keeps the site's identities separate from folly's `lolwtf.ca`. In a SPIFFE ID it identifies the site, not a DNS endpoint. SPIRE needs no DNS record for it. There is no federation, external listener, JWT issuer service or Crew integration.

## Check prerequisites

1. Review `clusters/offsite/spire/rbac.yaml` and who can write pods, service accounts, ConfigMaps and role bindings in the three namespaces. Limit writes to administrators and Flux. The server can also publish its public bundle to `spire-bundle`. Treat a change to that ConfigMap as a trust change.
2. Check the worker and storage.

   ```bash
   kubectl --context offsite get node oldschool -L lolwtf.ca/sandbox
   kubectl --context offsite get storageclass local-path
   ```

   The worker must be Ready, outside the sandbox pool and free of scheduling taints. The single PVC holds SQLite and the CA keys. The owner accepts a disposable CA. `scripts/backup-coverage.exclusions` exempts only `spire-server/spire-data` for this pilot. `clusters/offsite/spire/server.yaml` excludes the claim and server pod from Velero and opts the `data` volume out of filesystem backups.
3. Check that the agent init container maps `spec.nodeName` to `status.hostIP` in the agent’s private `/etc/hosts`. The kubelet lookup uses this mapping. The agent DNS policy permits only the absolute server name in `clusters/offsite/spire/agent.conf`. Check that the public certificate at `KUBELET_ROOT/pki/kubelet.crt` matches the kubelet on port 10250, covers `oldschool` and is valid. `KUBELET_ROOT` comes from `clusters/offsite/config/cluster-settings.yaml`. Keep TLS verification on. A file mount needs a pod replacement when the certificate changes.
4. Review the Pod Security Admission exceptions. The agent needs host PIDs for cgroup lookup, a read-only certificate file and a host socket directory. Only the ownership init container runs as root with `CHOWN`. Both smoke containers mount the socket directory read-only. Check that the nonroot agent can read the certificate and workload cgroups and write its data and socket directories. Check that UID 1000 can write the server volume and both server containers can reach the private socket. Keep untrusted writers out of both namespaces. Verify that Talos permits these mounts without a privileged container. Keep the server under `restricted`.
5. Render before a [Kubernetes change](apply-a-kubernetes-change.md).

   ```bash
   mise run k8s:render-apps
   flux --context offsite build kustomization spire --dry-run \
     --path clusters/offsite/spire \
     --kustomization-file clusters/offsite/flux-system/spire.yaml |
     KUBELET_ROOT=$(kubectl --context offsite -n flux-system get cm cluster-settings \
       -o jsonpath='{.data.KUBELET_ROOT}') flux --context offsite envsubst --strict
   ```

## Check a cold restart

Before the restart merge, record both pod UIDs, the claim UID and volume name, and the public CA fingerprint. Repeat after Flux shows the restart revision and both rollouts finish.

```bash
for name in spire-server spire-agent; do
  kubectl --context offsite -n "$name" get pods -l app.kubernetes.io/name="$name" \
    -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,RESTART:.metadata.annotations.lolwtf\.ca/restart,START:.status.startTime'
done
kubectl --context offsite -n spire-server get pvc spire-data -o custom-columns='UID:.metadata.uid,VOLUME:.spec.volumeName'
kubectl --context offsite -n spire-agent get cm spire-bundle -o jsonpath='{.data.bundle\.crt}' | openssl x509 -noout -fingerprint -sha256
```

The single server stops briefly under `Recreate`. Require Flux Ready, one ready replacement per controller with a new UID and the restart annotation from git, no old pods, and identical storage and CA values. Stop on any mismatch. Only then merge a separate change with a unique smoke Job name. Require its start time to follow both replacements and check issuance below. An earlier Job cannot prove recovery.

## Check issuance

1. Check the result after Flux syncs.

   ```bash
   flux --context offsite -n flux-system get kustomization spire
   kubectl --context offsite -n spire-server get deployment,pvc
   kubectl --context offsite -n spire-agent get daemonset
   kubectl --context offsite -n spire-agent get cm spire-bundle -o jsonpath='{.data.bundle\.crt}' | openssl x509 -noout -subject -dates
   job=spire-smoke-local-01
   kubectl --context offsite -n spire-smoke wait --for=condition=complete --timeout=9m job/"$job"
   kubectl --context offsite -n spire-smoke logs job/"$job" -c fetch
   kubectl --context offsite -n spire-smoke logs job/"$job" -c unregistered
   ```

   Expect one ready server, a bound claim, one ready agent and a complete Job. The server alone mounts the Kubernetes API token and CA. It uses server-side apply to patch the public bundle. The registration controller reads static entries and uses only the private SPIRE socket.
2. Require both issuance and renewal of only `spiffe://oldschool.lolwtf.ca/smoke`. The CLI verifies the chain against the Workload API bundle. The three-minute smoke lifetime lets the Job check for a later expiry within eight minutes. Never request key output.
3. Require `Unregistered container denied`. The sibling shares the pod and service account but lacks the container name selector. It waits for issuance and accepts only an explicit no-identity denial. A timeout or socket failure does not count. To repeat or change the test, give the immutable Job a fresh name in git and set `job` to match.
4. On failure, check bundle publication and TokenReview first. The agent presents a ten-minute token to SPIRE. A separate token authenticates to the kubelet. Check DNS, TLS, `nodes/pods` access and `network-policy.yaml` before comparing the selectors in `agents.yaml` and `smoke-entry.yaml`. Do not grant `nodes/proxy`.

## Recover from CA loss

There is no CA backup. If the volume is lost, stop the pilot through git and confirm that Flux removes the agent and smoke namespaces. A restart alone does not replace the CA. Ask the owner to confirm retirement of the old claim and keys before provisioning fresh storage. Never restore the old bundle or copy private keys from a general backup.

Restore the Flux reference in git with a fresh smoke Job name. Verify that the server starts with an empty claim, publishes a new trust bundle and accepts the agent. Repeat the issuance, renewal and denial checks above. Treat the old identities as invalid.

## Stop the pilot

Remove the `spire.yaml` reference from the Flux root in git. Flux prunes the workloads and RBAC. The server namespace and PVC opt out of pruning. Keep access to both restricted until the owner decides how to retire the keys. The storage class deletes the volume with the claim.

## Preview one sandbox registration

Use only for an owner-approved `spire-smoke/sandbox-check` experiment. Supply the claim UID from the experiment record, not from name lookup. For an offline preview, pipe a private JSON object with `claim` (SandboxClaim), `worker` (Sandbox) and `pods` (the PodList for `worker.status.selector`) to:

```sh
bun apps/mate/test/oldschool-entry.ts --offline "$CLAIM_UID"
```

A snapshot cannot prove freshness. Keep it out of Git. Replace `--offline` with `--live` to read offsite twice with `kubectl get`. The command prints one static entry. Repeat the live check before merge and after Flux sync. Stop on any difference: ownership can change between reads or during review.

For a separate registration PR, save only the verified output as `sandbox-check-entry.yaml` beside `smoke-entry.yaml`. Mirror the smoke entry in both the `registrations` generator in `kustomization.yaml` and the entries volume items in `server.yaml`. To withdraw, remove both references and the file in one PR. Confirm Flux rolls the server and the worker cannot renew. Allow three minutes for existing certificates to expire. Withdraw before releasing the claim: the entry itself has no expiry.

`registrations.yaml` enables static entries only. Native ClusterSPIFFEID pod selection needs Kubernetes discovery and cannot verify the SandboxClaim UID and both controller links from pod labels. A warm spare can share the same labels and service account. Keep registration separate from authorization and check ownership again at use.
