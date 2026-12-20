---
title: Check the Old School SPIRE pilot
description: Review the gate for Old School workload identity, verify the smoke Job and stop the pilot through Flux.
---

`clusters/offsite/flux-system/kustomization.yaml` includes `spire.yaml`. Flux reconciles the isolated Oldschool pilot from `clusters/offsite/spire/`. Check issuance after a sync or recovery.

The pilot trusts Kubernetes on Old School, including the node and anyone who can create pods in the pilot namespaces. It makes no hardware claim. The pilot uses `oldschool` as the site name. The node has the same name, but the site identity does not depend on the node name. The Kubernetes context and repository paths use `offsite`. The trust domain `oldschool.lolwtf.ca` keeps the site's identities separate from Folly's `lolwtf.ca`. In a SPIFFE ID it identifies the site, not a DNS endpoint. SPIRE needs no DNS record for it. There is no federation, external listener, JWT issuer service or Crew integration.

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

## Take a read-only baseline

Record UTC time, Flux revision, pod UIDs and start times, claim UID, volume name and every public CA fingerprint and validity window. Compare Job times with the latest interruption, not just pod creation: a container can restart in place.

```bash
date -u
kubectl --context offsite get node oldschool -o jsonpath='{.spec.taints}{"\n"}'
kubectl --context offsite -n spire-smoke get jobs -o custom-columns='NAME:.metadata.name,START:.status.startTime,END:.status.completionTime'
for name in spire-server spire-agent; do
  kubectl --context offsite -n "$name" get pods -l app.kubernetes.io/name="$name" \
    -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,RESTART:.metadata.annotations.lolwtf\.ca/restart,START:.status.startTime,RESTARTS:.status.containerStatuses[*].restartCount'
done
kubectl --context offsite -n spire-server get pvc spire-data -o custom-columns='UID:.metadata.uid,VOLUME:.spec.volumeName'
kubectl --context offsite -n spire-agent get cm spire-bundle -o jsonpath='{.data.bundle\.crt}' | \
  bun -e '
    const certs = (await Bun.stdin.text()).match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/g);
    if (!certs) throw Error("No CA certificates");
    for (const pem of certs) {
      const ca = new (require("node:crypto").X509Certificate)(pem);
      console.log(ca.fingerprint256, ca.validFrom, ca.validTo);
    }'
```

Run the [issuance checks](#check-issuance) too. A complete Job proves only its own interval. Stop here for a readiness review.

## Check an outage or cold restart

The server, agent and smoke Job all select `oldschool`. No other worker can take over the local volume or serve this socket. A pod restart tests neither node failover nor disk loss. Jonathan must approve the scope, time limit and rollback before any drill or disruptive merge. Use Git and Flux for workload changes. A node outage needs separate approval.

1. Take the baseline. For a cold restart, use a distinct restart annotation on both pod templates. The single server stops briefly under `Recreate`.
2. During an interruption, repeat the reads and record the first loss of readiness and return to service. Distinguish server loss (the agent can still serve cache) from agent loss (no fresh socket fetch) and node loss (both unavailable). An API error or a gap between samples proves neither denial nor outage duration. At the time limit stop the drill, revert the drill change through Git and escalate to Jonathan.
3. Require Ready node and Flux at the recovery revision, one ready server and agent, the same claim UID and volume, and CA continuity. For a cold restart require new pod UIDs, the Git annotations and no old pods. Stop on any mismatch. The CA lifetime is 24 hours; investigate rotation across the interval before attributing a bundle change to storage loss.
4. Only after readiness returns, seek approval for a separate Git change with a unique smoke Job name. Require its start after recovery and all three results below. Without fresh evidence report issuance recovery as unverified.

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

## Drain trust before retirement

Before shutdown or CA replacement, inventory consumers and registrations with Jonathan. Stop new admissions and withdraw authorization through Git. Confirm no further issuance or renewal, including from agent caches. Count from the last possible issuance, not the merge. Wait through the latest expiry plus clock skew: `smoke-entry.yaml` sets three minutes for smoke only; `server.conf` defaults to 30 minutes. Check every override. If the cutoff or lifetime is unknown, do not declare the drain complete.

Remove old anchors from every verifier, check caches and close existing sessions. Require rejection of the old chain before reopening access. Expiry alone cannot contain a CA compromise: isolate consumers and distrust the CA immediately. Keep access closed if any verifier is missing from the inventory.

## Recover from CA loss

There is no CA backup. If the volume is lost, ask Jonathan to approve shutdown and stop the pilot through Git. Confirm Flux removes the agent and smoke namespaces and server workload. Complete the trust drain. A restart alone does not replace the CA. Ask the owner to confirm retirement of the old claim and keys before provisioning fresh storage. Never restore the old bundle or copy private keys from a general backup.

With Jonathan’s approval restore the Flux reference in Git. Require a new claim UID and no old CA fingerprint in the bundle. Verify that the server starts with an empty claim, publishes a new trust bundle and accepts the agent. After readiness returns use a separate fresh Job for issuance, renewal and denial. Treat the old identities as invalid.

## Stop the pilot

With Jonathan’s approval remove the `spire.yaml` reference from the Flux root in git. Flux prunes the workloads and RBAC. Confirm shutdown and complete the trust drain. The server namespace and PVC opt out of pruning. Keep access to both restricted until the owner decides how to retire the keys. The storage class deletes the volume with the claim.

## Preview one sandbox registration

Use only for an owner-approved `spire-smoke/sandbox-check` experiment. Supply the claim UID from the experiment record, not from name lookup. For an offline preview, pipe a private JSON object with `claim` (SandboxClaim), `worker` (Sandbox) and `pods` (the PodList for `worker.status.selector`) to:

```sh
bun apps/mate/test/oldschool-entry.ts --offline "$CLAIM_UID"
```

A snapshot cannot prove freshness. Keep it out of Git. Replace `--offline` with `--live` to query the Old School cluster twice with `kubectl get`. The command prints one static entry. Repeat the live check before merge and after Flux sync. Stop on any difference: ownership can change between reads or during review.

For a separate registration PR, save only the verified output as `sandbox-check-entry.yaml` beside `smoke-entry.yaml`. Mirror the smoke entry in both the `registrations` generator in `kustomization.yaml` and the entries volume items in `server.yaml`. To withdraw, remove both references and the file in one PR. Confirm Flux rolls the server and the worker cannot renew. Allow three minutes for existing certificates to expire. Withdraw before releasing the claim: the entry itself has no expiry.

`registrations.yaml` enables static entries only. Native ClusterSPIFFEID pod selection needs Kubernetes discovery and cannot verify the SandboxClaim UID and both controller links from pod labels. A warm spare can share the same labels and service account. Keep registration separate from authorization and check ownership again at use.
