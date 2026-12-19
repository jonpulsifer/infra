---
title: fleetd attestation and installation
description: The checks that authorize a node and deliver its configuration.
---

[fleetd](../fleetd.md) checks machine identity before installation and boot evidence throughout the node's life.

## Check the machine

The serial identifies the NetBox device. Its Trusted Platform Module (TPM) must prove possession of each endorsement key (EK) by activating a credential.

`checkPinned` in `apps/fleetd/attest/attest.go` checks keys in this order:

1. An approved binding must match. NetBox's changelog must name Terraform's user for the latest binding change.
2. Without a binding, fleetd requires the keys its own records prove for that serial.
3. Without either, only a `planned` device can qualify. Its NetBox pins must match if present. Otherwise every EK needs a trusted manufacturer certificate.

A pending claim grants nothing. An unproven request cannot quarantine a node.

fleetd checks the signed boot measurements against the event log and class policy. Each quoted register needs an event unless it retains its initial value. Before issuing certificates, fleetd checks the device and binding again.

## Authorize installation

A `planned` device needs a complete declaration from `terraform/netbox/folly`. Its signed switch report must identify a known switch and match `expected_port`. The signature authenticates the report, not the physical port.

Spore automatically provisions an eligible worker with no prior run. Otherwise the owner requests [provisioning](lifecycle.md#requests).

## Join Kubernetes

Each Talos worker gets a bootstrap token for its own name. fleetd approves one matching kubelet certificate request. It waits for issuance and at least one minute after approval before deleting the token so the kubelet can retrieve its certificate.

Keep `FLEET_CONFIG_TTL` at four hours or less. The bootstrap token lasts four hours beyond the configuration. Folly admits at most eight hours.

## Deliver the configuration

fleetd wraps a one-use code for the TPM. Talos reads it from `META`.

![Installation sequence: TPM-wrapped code, guarded disk write, Talos configuration fetch, code consumption and NetBox activation](../../assets/folly-design-install.svg)

The first acknowledged GET consumes the code. fleetd then requests `active` in NetBox. Incomplete transfers can retry. Keep the boot listener on HTTP/1.1 so acknowledgements cover one response.

Unread worker configurations expire after two hours. Control-plane configurations expire after 30 minutes.

## Check the running node

`tpm-reattest` sends an hourly signed quote. Renewal starts 30 days before expiry. A `planned` device cannot renew.

An authenticated policy failure quarantines a worker and triggers a cordon. Clearing `attest_verdict` permits a new check. Identity returns only after both keys and policy pass. The owner [uncordons the node](../../platform/identity.md#renewal).

Control-plane failures alert without quarantine. Firmware measurement changes alone in PCR 0 alert without quarantine.

## Update SPIRE eligibility

fleetd lists `active` devices with passing verdicts in `/var/lib/fleetd/spire-nodes.json`. Spore's [SPIRE applier](../../platform/identity.md#fleetd-entries) manages registrations and bans. It refuses multiple withdrawals without explicit approval.

## Related

- [Access and recovery](operations.md)
