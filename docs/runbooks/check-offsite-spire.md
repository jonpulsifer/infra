---
title: Check the offsite SPIRE pilot
description: Review the gate for offsite workload identity, verify the smoke Job and stop the pilot through Flux.
---

The owner uses this check before enabling SPIRE on offsite. `clusters/offsite/flux-system/kustomization.yaml` omits `spire.yaml`, so Flux creates nothing. CI still renders `clusters/offsite/spire/`.

The pilot trusts Kubernetes on offsite, including the node and anyone who can create pods in the pilot namespaces. It makes no hardware claim. The pilot uses `oldschool` as the site name. The node has the same name, but the site identity does not depend on the node name. The Kubernetes context and repository paths use `offsite`. The trust domain `oldschool.lolwtf.ca` keeps the site's identities separate from folly's `lolwtf.ca`. In a SPIFFE ID it identifies the site, not a DNS endpoint. SPIRE needs no DNS record for it. There is no federation, external listener, JWT issuer service or Crew integration.

## Before enabling the pilot

1. Review `clusters/offsite/spire/rbac.yaml` and who can write pods, service accounts, ConfigMaps and role bindings in the three namespaces. Limit writes to administrators and Flux. The server can also publish its public bundle to `spire-bundle`. Treat a change to that ConfigMap as a trust change.
2. Check the worker and storage.

   ```bash
   kubectl --context offsite get node oldschool -L lolwtf.ca/sandbox
   kubectl --context offsite get storageclass local-path
   ```

   The worker must be Ready, outside the sandbox pool and free of scheduling taints. The single PVC holds SQLite and the CA keys. Node loss can require a new trust root. Agree on disposable storage and a backup coverage exception with the owner before activation. Keep the private keys out of general volume backups.
3. Verify that `oldschool.lolwtf.ca` resolves to the worker from cluster DNS. Check that the public certificate at `KUBELET_ROOT/pki/kubelet.crt` matches the kubelet on port 10250, covers `oldschool` and is valid. `KUBELET_ROOT` comes from `clusters/offsite/config/cluster-settings.yaml`. Keep TLS verification on. A file mount needs a pod replacement when the certificate changes.
4. Review the Pod Security Admission exceptions. The agent needs host PIDs for cgroup lookup, a read-only certificate file and a host socket directory. Only the ownership init container runs as root with `CHOWN`. Both smoke containers mount the socket directory read-only. Check that the nonroot agent can read the certificate and workload cgroups and write its data and socket directories. Check that UID 1000 can write the server volume and both server containers can reach the private socket. Keep untrusted writers out of both namespaces. Verify that Talos permits these mounts without a privileged container. Keep the server under `restricted`.
5. Render before opening the activation PR.

   ```bash
   mise run k8s:render-apps
   flux --context offsite build kustomization spire --dry-run \
     --path clusters/offsite/spire \
     --kustomization-file clusters/offsite/flux-system/spire.yaml |
     KUBELET_ROOT=$(kubectl --context offsite -n flux-system get cm cluster-settings \
       -o jsonpath='{.data.KUBELET_ROOT}') flux --context offsite envsubst --strict
   ```

## Check issuance

1. With owner approval, add `spire.yaml` to the offsite Flux root in a separate [Kubernetes change](apply-a-kubernetes-change.md). Check the result after Flux syncs.

   ```bash
   flux --context offsite -n flux-system get kustomization spire
   kubectl --context offsite -n spire-server get deployment,pvc
   kubectl --context offsite -n spire-agent get daemonset
   kubectl --context offsite -n spire-agent get cm spire-bundle -o jsonpath='{.data.bundle\.crt}' | openssl x509 -noout -subject -dates
   job=spire-smoke
   kubectl --context offsite -n spire-smoke wait --for=condition=complete --timeout=9m job/"$job"
   kubectl --context offsite -n spire-smoke logs job/"$job" -c fetch
   kubectl --context offsite -n spire-smoke logs job/"$job" -c unregistered
   ```

   Expect one ready server, a bound claim, one ready agent and a complete Job. The server alone mounts the Kubernetes API token and CA. It uses server-side apply to patch the public bundle. The registration controller reads static entries and uses only the private SPIRE socket.
2. Require both issuance and renewal of only `spiffe://oldschool.lolwtf.ca/smoke`. The CLI verifies the chain against the Workload API bundle. The three-minute smoke lifetime lets the Job check for a later expiry within eight minutes. Never request key output.
3. Require `Unregistered container denied`. The sibling shares the pod and service account but lacks the container name selector. It waits for issuance and accepts only an explicit no-identity denial. A timeout or socket failure does not count. To repeat or change the test, give the immutable Job a fresh name in git and set `job` to match.
4. On failure, check bundle publication and TokenReview first. The agent presents a ten-minute token to SPIRE. A separate token authenticates to the kubelet. Check DNS, TLS, `nodes/pods` access and `network-policy.yaml` before comparing the selectors in `agents.yaml` and `smoke-entry.yaml`. Do not grant `nodes/proxy`.

## Stop the pilot

Remove the `spire.yaml` reference from the Flux root in git. Flux prunes the workloads and RBAC. The server namespace and PVC opt out of pruning. Keep access to both restricted until the owner decides how to retire the keys. The storage class deletes the volume with the claim.
