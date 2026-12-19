---
title: Operate fleetd
description: Access, alerts and recovery limits for fleetd.
---

The owner uses fleetd's alerts and the device journal in NetBox to diagnose a stalled installation or identity check.

## Access

| Address | Purpose | Access |
| --- | --- | --- |
| `https://enroll.lolwtf.ca` | `/attest/`, `/talos/config`, `/seed` | Network boot and installation |
| `http://<SPORE_IP>:8444` | `/devid/<serial>`, `/verdict/<serial>`, `/v1/renew` | folly nodes and pods |
| `http://<SPORE_IP>:8446` | `/webhook`, `/healthz`, `/metrics` | Anchor network |
| `https://spore.<tailnet>:8445` | `GET /machines` | `ATTEST_APPROVERS` |

`clusters/folly/config/anchor-topology.json` defines `SPORE_IP`. Keep the admin socket behind Tailscale Serve. fleetd trusts its `Tailscale-User-Login` header.

## Trust in the machine

Before [approving endorsement keys](../../runbooks/provision-a-node.md#approve-a-machines-eks), compare them with independent evidence that ties them to the chassis serial. A pending claim or unchecked console proves nothing.

## Lost configurations

Cluster secrets stay in `/run/fleetd/configs` on tmpfs. A fleetd restart preserves them. A spore reboot loses them without restarting provision. For `FleetInstallConfigMissing`, [reprovision](../../runbooks/reprovision-a-node.md).

## Consumed configurations

Protect the code in `META` and console output as a bearer credential. Power loss after acknowledgement but before Talos writes `STATE` causes `FleetInstallConfigRefetched`. fleetd cannot replay the configuration. Reprovision the node.

## Boot completion

`SUCCESS` does not prove that the disk boots. For `FleetNodeBootedHookOSAfterInstall`, check firmware boot order.

## Kubernetes credentials

[Per-node tokens](attestation.md#join-kubernetes) can let a thief join as that worker. Wiping `EPHEMERAL` can lose the kubelet certificate. After token expiry, recovery requires reprovisioning.

Cluster-wide tokens need [owner approval](../../runbooks/install-talos-on-a-node.md#approve-the-nodes-first-certificate) for each request. A copy remains usable until [rotation](../../runbooks/rotate-the-cluster-bootstrap-token.md).

## Credentials after retirement

A disk copy can retain a valid kubelet certificate for up to a year. Retirement cannot revoke it. Talos's `machine.token` can still obtain Talos API certificates.

## BMC access

In [native mode](lifecycle.md#bmc-mode), inspect `/var/lib/fleetd/bmc-runs.json` on spore. The controller uses `fleetd/bmc-amt` from `nix/secrets/spore.sops.yaml`.

## Disk identity

Check the serial in sysfs. A missing or duplicate serial blocks a wipe or installation.

## Alerts

| Alert | Action |
| --- | --- |
| `BootFilesNotServed`, `EnrollmentNameNotServed`, `FleetInstallPending` | [Check provisioning](../../runbooks/provision-a-node.md#if-something-goes-wrong) |
| `FleetdDevIDNotServing` | Read `journalctl -u fleetd` on spore. |
| `TalosAttestCheckFailed`, `TalosAttestQuarantined`, `TalosAttestPCR0Changed` | Read the device journal. |
| `TalosAttestNotChecked`, `TalosAttestLDevIDExpiring` | [Check renewal](../../runbooks/add-a-tpm-node-to-spire.md#if-something-goes-wrong) |
| `KubeletCSRPending` | Check the node and token before approval. |
| `NodeClientApprovalBindingRestored` | Check Flux's `tinkerbell-access`. Talos upgrades can restore automatic approval subjects. |

## Related

- [fleetd overview](../fleetd.md)
- Alert conditions: `clusters/folly/monitoring/fleetd-rules.yaml`
