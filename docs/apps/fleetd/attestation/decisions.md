---
title: fleetd attestation decisions
description: Constraints that keep fleetd attestation safe to change, each with the file it governs.
---

These are the constraints behind fleetd attestation, each with the file it governs. Read the matching bullet before you change that file.

## Trust in claims

- A claimed serial is untrusted input until the TPM proves it, because serials are public. `apps/fleetd/attest/netbox.go`
- A claim that has proved nothing never writes or replaces a record, identity or binding. fleetd keeps it as a pending claim and journals a refused claim at most every ten minutes. `apps/fleetd/attest/attest.go`
- A failed check counts against a machine only after its own TPM proves the request, through credential activation or the LAK's signature over the nonce. `apps/fleetd/attest/attest.go`
- The hourly check verifies the LAK signature over the session nonce and the LDevID certification before it records anything. Unproven evidence is a refusal that writes nothing. `apps/fleetd/attest/check.go`
- A first-intake claim waits in a pending store keyed by serial, apart from the machine records, so an unproven claim never touches an identity. `apps/fleetd/attest/store.go`
- The store caps waiting claims for known serials and for serials NetBox lacks separately, so junk serials cannot evict a known device's claim. The oldest claim of a kind gives way. `apps/fleetd/attest/store.go`
- A claimed hostname or serial reduces to a safe slug and a single path element before it names anything, so it never becomes a path. `apps/fleetd/attest/netbox.go`
- A new session displaces an older session of the same machine only from the same remote address, and a session that passed recently is never displaced. `apps/fleetd/attest/attest.go`

## Approved binding and pins

- An approved EK binding counts only when the NetBox changelog shows Terraform's user made its newest change. Any other binding is refused and journaled. `apps/fleetd/attest/attest.go`
- fleetd never writes the approved EK binding, which git declares and only the owner changes. A pass replaces a pin on file only with the approved hash it matched. `apps/fleetd/attest/netbox.go`
- NetBox `ek_hash` pins never authorize alone, since anyone who can write NetBox can write them. Only a node entry in git admits a serial. `apps/fleetd/attest/attest.go`
- A planned device gets its identity from an intake pass against its approved binding, never from a renewal. `apps/fleetd/attest/attest.go`
- fleetd looks the device up in NetBox again right before issue. It refuses if the device changed, is blocked or has a new approved binding. The first box to bind a planned stub holds it. `apps/fleetd/attest/attest.go`
- Only EK hashes that an intake pass proved by activating a credential become pins. They stay on the record through renewals, checks and quarantines. `apps/fleetd/attest/store.go`
- One serial has one machine record. Only a passed attestation retires other records that hold the serial, because only a pass proves the serial's TPM. `apps/fleetd/attest/store.go`
- An owner approves a claim only after comparing the printed EK hashes with evidence of the chassis. Approving a claim authorizes nothing by itself. `scripts/attest.sh`
- A NetBox that does not answer fails closed. Nothing is created or pinned, and the request is refused without a record. `apps/fleetd/attest/machine.go`

## Verdicts and quarantine

- fleetd writes each verdict to every recorder before the machine gets its answer. A recorder failure never changes a verdict, and a quarantine beats a stale pass in NetBox. `apps/fleetd/attest/attest.go`
- A check writes its pass only over the record it started from, so a quarantine or new LDevID recorded during the check stands. `apps/fleetd/attest/check.go`
- NetBox has the last word on a node's verdict, and fleetd serves no LDevID for a pass it does not hold. A quarantine whose NetBox write failed still withdraws the identity. `apps/fleetd/attest/server.go`
- A quarantined record reaches a session only after the owner lifts the quarantine in NetBox. A check or renewal that proves everything then replaces it with a record built from the verified DevID. `apps/fleetd/attest/attest.go`
- A control-plane node whose proven boot misses the policy is recorded and alerted but keeps its status and identity, because quarantine revokes the identity of the node that serves the cluster API. `apps/fleetd/protocol/protocol.go`
- A PCR 0 that differs from the one on file for the same BIOS version raises an alert and never quarantines, because firmware settings also move PCR 0. `apps/fleetd/attest/check.go`
- A changed dbx or SBAT hash replaces the value on file with a warning and never fails a pass, because only the owner knows whether an update explains it. `apps/fleetd/attest/netbox.go`
- A verdict carries the hex serial of the LDevID it stands on, because an hourly check moves `attested_at` without issuing a certificate. `apps/fleetd/protocol/protocol.go`
- fleetd orders attestations of one serial by the LDevID certificate's CA-signed issue time, because a machine's own clock is not trusted. `apps/fleetd/attest/store.go`

## Boot policy and evidence

- Event log replay accepts a PCR that has no events whatever the quote says, so the policy requires events for every covered PCR unless it holds its initial all-zero value. `apps/fleetd/attest/policy.go`
- Intake requires the HookOS signing key to have verified a boot application, which proves the attest ran in HookOS. A renewal uses its own list because the node boots the Talos UKI. `apps/fleetd/attest/policy.go`
- In the Talos profile only the lab's own Secure Boot keys verify a boot application after the separator. A shim or anything else Microsoft signed fails the policy. `apps/fleetd/attest/policy/talos.yaml`
- Microsoft's UEFI certificates stay allowed in db and before the separator, because option ROMs and firmware drivers use them. `apps/fleetd/attest/policy/talos.yaml`
- The Debian and Ubuntu profiles trust the vendor Secure Boot CA and pin no shim, GRUB or kernel digest, because apt replaces all three. `apps/fleetd/attest/policy/debian.yaml`
- Go does not process the TCG directory name in an EK certificate's critical subjectAltName extension, so fleetd drops that one extension from the unhandled list before it verifies the EK chain. `apps/fleetd/attest/ek.go`
- fleetd records network facts only when the session's AK signed them, and the address must match the address the evidence came from. `apps/fleetd/attest/network.go`
- fleetd reads the client address from `X-Real-IP` only on the unix socket that the local proxy alone reaches. On TCP the header is ignored. `apps/fleetd/attest/network.go`
- fleetd reads LLDP only from frames the NIC receives on the nearest-bridge group, which no bridge forwards. It names a physical NIC first, since a bridge or bond can carry its member's MAC. `apps/fleetd/lldp/lldp.go`
- fleetd journals an attested switch port that differs from the expected port and never changes the cabling, because Terraform owns the cable. `apps/fleetd/fleet/ports.go`
- Only the verifier writes a MAC it proved, so fleetd holds an attested device with no MAC until the verifier writes one. `apps/fleetd/fleet/reconcile.go`
- A MAC write to a NetBox interface stands only when the interface ends up with that one MAC as its primary, so two anchors binding one stub cannot both win. `apps/fleetd/netbox/mac.go`

## Listeners and renewal transport

- The boot listener serves only the device flow, because HookOS and Talos reach it before they have an identity. Lookups and renewals sit on the DevID listener and metrics on the admin one. `apps/fleetd/attest/server.go`
- The renewal routes use plain HTTP, so fleetd checks DevID files as untrusted input. Nothing is trusted until the certificates chain to a pinned DevID CA and name the machine. `apps/fleetd/attest/attest.go`
- The client rejects any renewal answer that does not chain to a configured DevID CA root or that names another machine, before it reaches TPM NV. `apps/fleetd/client/renew.go`
- The CA bundle holds every issuing CA of the site, so fleetd verifies an LDevID that another CA issued and renews it from its own CA. `apps/fleetd/attest/setup.go`
- A configured PKCS#11 token always wins over the software CA key. A broken token fails startup and never falls back to the software key. `apps/fleetd/attest/ca_select_test.go`
- LDevID certificates last a year. A machine that stops renewing loses its identity, which is the revocation. `apps/fleetd/attest/setup.go`
- fleetd accepts a boot request only when the session's AK signed it and its sequence number is above the last taken, so a captured request cannot replay. `apps/fleetd/protocol/boot.go`
- The AK signs the nonce, a label and a SHA-256 of the route or facts, which keeps the signed input short enough for TPM2_Hash. `apps/fleetd/protocol/boot.go`
- The boot listener speaks HTTP/1.1 only, so the connection's send queue describes one answer. The install config burns only after the node acknowledges every byte. `apps/fleetd/main.go`

## TPM client behavior

- The client hashes data with TPM2_Hash before the restricted AK signs it. The hash ticket shows the data is no TPM-generated structure. `apps/fleetd/client/client.go`
- The confirm step carries an AK signature, so only the attesting machine can confirm a passed session. `apps/fleetd/client/client.go`
- A TPM holds three transient objects at a time, so the client keeps loaded only what the next step needs and recreates EKs and the SRK. `apps/fleetd/client/client.go`
- The AK is a restricted signing key that signs only TPM-made structures, so a quote or certification it signs is the TPM's own statement. `apps/fleetd/client/templates.go`
- The SRK is SPIRE tpm_devid's ECC P-256 storage key with an empty unique field, so the DevID blobs load there. The client never makes it persistent. `apps/fleetd/client/templates.go`
- Every fleetd key has the TCG EK credential profile H-2 template in the owner hierarchy as its parent, the one SPIRE's tpm_devid agent creates. `apps/fleetd/protocol/protocol.go`
- fleetd keeps the SRK-wrapped LDevID and AK blobs so the SPIRE agent can load the keys after the disk is wiped. `apps/fleetd/protocol/protocol.go`
- fleetd records whether the TPM holds an RSA EK certificate at 0x01c00002, because it is the only EK certificate SPIRE's tpm_devid agent reads. `apps/fleetd/protocol/protocol.go`
- The client reads EK credential NV indexes with owner authorization where it can, and never guesses the authorization of an index protected by dictionary-attack lockout. A wrong guess counts toward the TPM's lockout. `apps/fleetd/client/ek.go`
- EK discovery continues with the profile default only when an NV index is not defined. A permission, transport or malformed-content failure is an error. `apps/fleetd/client/ek.go`
- The client sends each EK whose certificate the TPM holds in the Low Range, ECC first. High Range certificates are not used, and a TPM certified only there sends the default RSA EK uncertified for the pin rules to judge. `apps/fleetd/client/ek.go`
- EK discovery rebuilds the template a manufacturer certifies from the EK Template and EK Nonce NV indexes, and refuses a template that makes another key. `apps/fleetd/client/ek_sim_test.go`
- The client refuses an EK template it cannot activate a credential with, because the server wraps credentials for an AES-128 CFB storage key named with SHA-256. `apps/fleetd/client/ek.go`

## Renewal and node reporting

- Renewal stores the new LAK certificate in NV before the LDevID certificate. A failed write leaves the old LDevID in place, the renewal due and the LAK available to sign it. `apps/fleetd/client/renew.go`
- A renewal run asked only for the hourly check sends no evidence to an attest service that does not serve the check, because that service would issue new certificates. `apps/fleetd/client/renew.go`
- `tink-attest` exits 3 on a verdict from fleetd so the HookOS entrypoint stops trying. An outage, a rate limit or a lost session exits 1 and the entrypoint tries again. `apps/fleetd/cmd/tink-attest/main.go`
- A `tink-attest` run that finds no TPM device sends nothing to fleetd, so no verdict or quarantine follows. The missing-check alert reports the gap. `apps/fleetd/cmd/tink-attest/renew.go`
- After a renewal, a restart selector that matches no pod is a failure and the run keeps retrying. Otherwise an agent that is not restarted keeps serving the old LDevID. `apps/fleetd/cmd/tink-attest/renew.go`
- `tpm-reattest` runs as a DaemonSet because a CronJob cannot pin one pod to each node. `clusters/folly/apps/spire/tpm-reattest.yaml`
- RBAC cannot name a DaemonSet's pods, so a ValidatingAdmissionPolicy limits `tpm-reattest` to deleting the spire-agent pod on its own node. `clusters/folly/apps/spire/tpm-reattest.yaml`
- SPIRE's tpm_devid plugin loads the LDevID key under a fresh SRK from the TCG H-1 or H-2 template, so the LDevID blobs are wrapped by that SRK. `clusters/folly/apps/spire/agent-config.yaml`
- A critical alert fires for a control-plane node whose proven boot misses the renewal policy, until a passing quote clears it. `clusters/folly/monitoring/fleetd-rules.yaml`
- fleetd never revokes an EK hash that a registered node carries, so a TPM that moves to a new name keeps its identity. `apps/fleetd/fleet/spire.go`
