---
title: Identity
description: How folly identifies nodes and workloads, and how people sign in to Kubernetes.
---

SPIRE on [spore](../hosts/spore.md) issues credentials to Folly nodes and their pods in the trust domain `lolwtf.ca`. The [Old School pilot](../runbooks/check-offsite-spire.md) has a separate trust domain and makes no hardware claim. For human access, see [People on the tailnet](#people-on-the-tailnet).

## Terms

| Term | Meaning |
| --- | --- |
| SPIFFE ID | The name of a node or workload, such as `spiffe://lolwtf.ca/node/<name>` |
| SVID | An X.509 or JWT credential that proves a SPIFFE identity |
| TPM | The hardware security module that holds a node's keys |
| EK | The TPM's endorsement key |
| LDevID | A device identity certificate for a key held in the TPM |
| LAK | The certified attestation key used to prove the node's boot state |
| DevID CA | The certificate authority that signs device identities |

## Server

Agents reach `spore.lolwtf.ca` on TCP 8081. The server signs SVIDs with a 24-hour CA under the [FML root](pki.md#chain). Use the CLI as root with `-socketPath /run/spire/server/private/api.sock`.

| Attestor | Proof | Node selector |
| --- | --- | --- |
| `tpm` | An approved EK and the attestation key share a TPM. This check says nothing about boot state. | `tpm:pub_hash:<hash>` |
| `tpm_devid` | The device and manufacturer certificate chains validate, and the LDevID key and EK share a TPM. | `tpm_devid:subject:cn:<name>` |

In `nix/hosts/spore.nix`, list individual issuing CAs under `devid.caChains`. SPIRE reads only the first certificate per file. Trusting the root here would admit unrelated certificates.

Set `workloads` and any permitted `ekHashes` before starting agents. Admission alone grants no alias. Selectors on one entry must all match, so each attestor needs its own alias entry. The common name identifies the node, not its class or site.

### fleetd entries

[fleetd](../apps/fleetd.md) exports NetBox eligibility to `/var/lib/fleetd/spire-nodes.json` without SPIRE credentials. The root service `spire-server-fleet-entries` applies it on change and every ten minutes.

#### Registration and withdrawal

| Export | Effect |
| --- | --- |
| `nodes`: active and attested | Register node aliases and workloads. |
| Missing from `nodes` | Remove the node's `fleet-*` entries. Ban agents whose selectors lose their last entry. |
| `revoked`: known to fleetd but retiring, offline or missing from NetBox | Ban matching agents even with a Git registration. The common name also catches renewed LDevIDs. |

Malformed or conflicting exports change nothing. An EK still assigned to a registered node stays valid.

#### Bans and readmission

SPIRE cannot lift a ban in place. On readmission the applier removes banned records unless revocation still applies. This includes manual bans. To keep a node out, the owner sets its NetBox status to `failed`.

#### Credential expiry

Retirement takes effect after export and reconciliation. A late agent registration can wait another cycle for a ban. Workload SVIDs remain valid until expiry, normally one hour.

#### Protection against bulk withdrawal

Retire one node at a time. Removing EK pins also counts if it causes bans. Above `homelab.spire.fleetEntries.maxWithdrawals` (default one), the applier stops without changes. `SporeSpireFleetEntriesFailed` fires after 15 minutes.

Check the export first. Only the owner can authorize extra withdrawals in `/var/lib/spire-fleet-entries/withdraw` on spore, one node per line. Keep its directory root-only. The applier removes the file after use.

#### Duplicate registrations

SPIRE rejects duplicate parent, ID and selector combinations. The applier skips entries supplied manually or by `spire-server-entries`. That service owns `git-*` entries and prunes duplicates from `fleet-*`.

## The chain

During [provisioning](../runbooks/provision-a-node.md), [fleetd checks](../apps/fleetd/attestation.md) TPM possession, signed boot measurements and the event log. The DevID CA certifies the device and attestation keys. Neither a serial nor a signed switch report proves physical location. See [Folly design](../reference/folly-design.md).

## Lifecycle

A folly node's identity follows its device's `status` in [NetBox](netbox.md). fleetd and SPIRE read it.

| Status | Meaning | Written by |
| --- | --- | --- |
| `planned` | Ordered, with its serial known, or in attestation or install. It may carry an optional approved EK binding and `ek_hash` pins. | The owner, through the nodes file; fleetd, on a `provision` or `wipe` of an installed node |
| `active` | Its config is released, and it is expected Ready | fleetd, when the node fetches its config |
| `failed` | Held out by the owner | The owner |
| `decommissioning` | Retiring: the disk is wiped, and the exports drop it | The owner |
| `offline` | Retired, and kept for history | fleetd, after the retirement run succeeds |

Only the owner moves a device out of `failed` or into `decommissioning`. fleetd refuses a `failed` device.

### Quarantine

Quarantine changes the attestation verdict, not the device status.

| Evidence | Result |
| --- | --- |
| An authenticated worker quote fails policy | Set `attest_verdict` to `quarantined: <reason>`, refuse `/devid` with HTTP 403 and cordon the node. |
| A control-plane quote fails policy | Record `failed-no-quarantine: <reason>` and alert without a cordon. Fleet-owned SPIRE registration eligibility can also change. |
| A device is `decommissioning` or `offline` | Refuse LDevID renewal. Its LDevID remains valid until expiry. |

A quarantined worker gets no new identity until the owner clears the verdict. Its next hourly check or renewal must prove both keys and pass policy. fleetd then restores its record and LDevID files. The owner uncordons the node.

Use [Provision a node](../runbooks/provision-a-node.md), [Reprovision a node](../runbooks/reprovision-a-node.md) or [Retire a node](../runbooks/retire-a-node.md) for the procedures.

## Agents

The `spire-agent` DaemonSet runs on folly nodes labelled `lolwtf.ca/tpm=true`. See [Add a TPM node to SPIRE](../runbooks/add-a-tpm-node-to-spire.md).

### Agent initialization

`devid-init` checks the device certificate from fleetd against the node name, serial, validity period and key blob. If any check fails or `ATTEST_URL` is empty, the agent tries EK attestation. Keep the two attestors' state directories separate to avoid reusing the wrong SVID.

The first attestation needs a current `spire-bundle`. The notifier on spore writes it at startup and on CA rotation. Leave ConfigMap data out of Flux. A failed startup write restarts the server. A failed rotation write waits for another rotation or restart.

### Pod access

The agent uses the host PID and network namespaces to identify pods through the kubelet. Grant `get` on `nodes/pods`, not `nodes/proxy`. A workload needs an entry under the node alias. Use the [CSI driver](#gcp-access) to mount the agent socket without a privileged namespace.

## Renewal

`tpm-reattest` renews the LDevID within 30 days of expiry or when the TPM holds only the LAK certificate. The LAK signs a fresh quote and certifies the device key. fleetd checks the event log and issues the replacement.

The listener uses plain HTTP. Before writing to TPM storage, check the issuing CA, name, serial and key. Write the LAK certificate first so a failed LDevID write leaves renewal due. The admission policy permits the workload to restart only its own node's SPIRE agent.

`TalosAttestLDevIDExpiring` fires at 23 days. Check the CA bundle from `scripts/render-spire-devid-ca.sh` and the agent restart.

### Hourly check

Between renewals, `tpm-reattest` sends boot evidence hourly without replacing certificates. An authenticated policy failure triggers [quarantine](#quarantine) for workers. If `TalosAttestNotChecked` fires after three hours without a passing quote, check `/dev/tpmrm0` and the event log.

## GCP access

Google client libraries use `spiffe-adc` to exchange a JWT-SVID for a Google Cloud token. GCP sees the SPIFFE ID, not an impersonated service account.

1. Register the workload on spore. Grant access to its specific subject in `terraform/gcp/projects/homelab-ng/`. A workload ID names a namespace and ServiceAccount but no cluster.
2. Set `namespace:` and include `clusters/folly/components/spiffe-adc` in the kustomization. Copy the volume and environment settings from `clusters/folly/apps/spire-test/job.yaml`. The library requires `GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES=1`.
3. Schedule on a node with an agent or the `csi.spiffe.io` socket volume cannot mount. Elsewhere use the [cluster issuer](pki.md#workload-identity). Preserve its signing key across [rebuilds](../runbooks/make-a-talos-secrets-bundle.md).

Keep `https://spire.lolwtf.ca` identical on the server, discovery provider and GCP provider. Without the `spire-oidc/oidc-discovery-provider` registration, discovery serves no keys. Check the issuer allowlist in `terraform/gcp/projects/homelab-ng/policy.tf` before changing it.

Use the JSON API for `spire-test` uploads. The uploader cannot read the destination as `gcloud storage cp` requires.

## App sign-in

For [proxied Apps](../apps/kthx/built-apps.md), `oauth2-proxy` admits the owner's GitHub login. Keep `read:org` for the provider's organization lookup. In `clusters/base/apps/oauth2-proxy/helm-release.yaml`, the cookie domain must cover the callback host. `whitelist-domain` permits a return to any host in the zone.

## People on the tailnet

tsidp, Tailscale's OIDC provider, signs a person on the tailnet in for kubectl. `nix/services/tsidp.nix` runs it on spore as a tailnet node of its own. `providers.tailscale.hostname` in `clusters/base/config/kube-login.json` names the node, and the issuer is `https://<hostname>.<tailnet>`.

| Path | Reached through | Used by |
| --- | --- | --- |
| `/authorize`, the admin UI, client registration | The tailnet only | kubelogin's browser sign-in, the owner |
| `/token` | The tailnet, and Funnel with the client's secret | kubelogin |
| `/.well-known/openid-configuration`, `/.well-known/jwks.json` | The tailnet and Funnel | Both API servers, which have no tailnet |

[Revoke the Kubernetes binding](../runbooks/get-cluster-admin-access.md) when removing a person. A user outside the tailnet can still refresh five-minute tokens through Funnel for up to 30 days. Restarting tsidp clears all refresh tokens.

Preserve `/var/lib/tsidp` on spore. It holds the node identity, signing key and registered clients. A replacement node with a suffixed name changes the issuer. For `SporeTsidpIssuerUnreachable`, compare the discovery document with `providers.tailscale.hostname` and check for a stale device.

`terraform/network/tailscale/policy/tsidp.tf` controls Funnel and admin access. The enrollment key is `tsidp/authkey` in `nix/secrets/spore.sops.yaml`.

### When to switch to the passthrough

The API servers fetch discovery and keys through Funnel. The journal tripwires run on spore. The [network sensor](observability/network-sensor.md) is out of service, so Zeek and Suricata provide no live signals.

| Signal | Declared in | Shows in |
| --- | --- | --- |
| `FunnelTripwire::Funnel_TLS`: a folly host other than the API server and spore opens TLS to `idp.<tailnet>` | `clusters/folly/apps/sensor/scripts/funnel-tripwires.zeek` | Zeek's `notice` stream |
| Suricata sid 1000001, the same match | `clusters/folly/apps/sensor/scripts/funnel-tripwires.rules` | Suricata's EVE alerts |
| `FunnelTripwire::Spore_Internet_UDP`: 30 or more UDP flows between spore and the internet in 10 minutes, not counting DNS, NTP or STUN | `funnel-tripwires.zeek` | Zeek's `notice` stream |
| `TsidpFunnelUnexpectedRequest`: tsidp refuses a Funnel request to `/authorize`, `/clients` or `/register` | `nix/services/tsidp-tripwires.nix`, `clusters/folly/monitoring/spore.yaml` | Alertmanager |
| `TsidpRequestRefused`: tsidp refuses `/token`, `/introspect` or `/userinfo` with an error other than `invalid_grant` | the same | Alertmanager |
| `TsidpTripwiresStale`: the journal count has not run for 10 minutes | the same | Alertmanager |

When the sensor runs, query VictoriaLogs in Grafana. No alert reads these logs:

```text
{namespace="sensor",container="zeek"} | unpack_json fields (_path, note, msg, src) | filter _path:=notice note:~"FunnelTripwire"
{namespace="sensor",container="suricata"} | unpack_json fields (event_type, src_ip, alert.signature_id, tls.sni) | filter event_type:=alert alert.signature_id:=1000001
```

Investigate signals the API servers, spore's issuer check or a credential change cannot explain. For unexplained traffic, replace Funnel with TLS passthrough from spore's Anchor address on TCP 443 to tsidp's tailnet address. Both API servers must resolve the issuer to spore.

- Treat the journal as sensitive. A refusal can include a client secret. Use tripwire metrics instead.
- After a restart, `invalid_grant` means users must sign in again.
- The journal counts refusals, not successful discovery. UDP counts include unrelated traffic and miss TCP relays.

## Live state

The folly workers carry `lolwtf.ca/tpm=true` and run SPIRE agents. Both discovery provider replicas run on separate labelled workers, as `clusters/folly/apps/spire-oidc/deployment.yaml` requires.

optiplex has no SPIRE identity: `tpm_off` in `clusters/folly/talos/nodes.tf` excludes it. `nix/hosts/spore.nix` declares the EK allow list for the `tpm` attestor. The `tpm_devid` attestor uses the identities that fleetd issues.

## Where it lives

- `nix/services/spire-server.nix` and `nix/services/spire/fleet-entries.sh`: server and registration policy. Test with `mise run spire:test`.
- `clusters/folly/apps/spire/`, `spire-oidc/` and `spire-test/`: agents, discovery and tests
- `terraform/gcp/projects/homelab-ng/workload-identity.tf`: GCP federation
- `clusters/folly/monitoring/spore.yaml`: SPIRE and tsidp alerts

## Related

- [PKI](pki.md#workload-identity): the cluster ServiceAccount issuers in the same pool
- [Cloud](cloud.md)
- [spore](../hosts/spore.md)
