---
title: fleetd
description: The service on spore that checks machine identity and controls folly node installation.
status: live
---

fleetd runs on spore. It checks machine identity and acts on the owner's requests for folly nodes in [NetBox](../platform/netbox.md).

## Start here

| To learn about | Read |
| --- | --- |
| The system and its trust boundaries | [Folly design](../reference/folly-design.md) |
| Provision, wipe and retirement requests | [Lifecycle](fleetd/lifecycle.md) |
| Identity checks and configuration delivery | [Attestation and installation](fleetd/attestation.md) |
| Endpoints, alerts and recovery limits | [Operate fleetd](fleetd/operations.md) |

## How it works

1. A machine starts [fleet-boot](../platform/nixos/fleet-boot.md) over the network.
2. Its Trusted Platform Module (TPM) proves possession of its endorsement keys (EKs).
3. fleetd checks the boot evidence and the device's declaration in NetBox.
4. fleetd issues device certificates and authorizes an eligible installation.
5. fleet-boot wipes the declared disk and installs the class's operating system.
6. The node fetches its configuration once. fleetd then marks the device `active`.

Talos fetches its machine configuration on first boot. [NixOS](../platform/nixos/node-image.md) and Alpine fetch their startup settings, called a seed. For `cloud-init-nocloud`, fleet-boot fetches the seed during installation, so the device can become `active` before its first disk boot.

The device certificates are the Local Device Identity (LDevID) and Local Attestation Key (LAK) certificates. The LAK signs the running node's hourly boot checks.

## Owner actions

Only the owner sets `desired_action` in NetBox to request `provision`, `attest` or `wipe`. The `decommissioning` status requests retirement.

- [Provision a node](../runbooks/provision-a-node.md): install an eligible machine.
- [Reprovision a node](../runbooks/reprovision-a-node.md): replace an installation.
- [Retire a node](../runbooks/retire-a-node.md): erase the disk and remove the node.

## Important limits

- Provision, wipe and retirement can destroy data. Only retirement checks erasure. Each requires the declared disk serial.
- A successful run reports the reboot request. Check separately that the disk boots and Kubernetes reports `Ready`.
- A spore reboot loses pending configurations. Recovery requires a new provision.
- Retirement cannot revoke an issued kubelet client certificate.
- Spore holds worker secrets without the Talos CA keys. [Control-plane installation](../runbooks/provision-a-node.md#provision-a-control-plane) requires the full bundle and is off.
- TPM 1.2 nodes and class `worker-g2` cannot use this installation path.

## Reference

- Source and HTTP contract: `apps/fleetd/`
- Service: `nix/services/fleetd.nix`
- Class declarations: `clusters/folly/fleet/classes.json`
- Kea reservations, one per NetBox device with a MAC: `/var/lib/kea/fleet/reservations.json` on spore ([Kea](../platform/nixos/kea.md#reservations))
- Alerts: `clusters/folly/monitoring/fleetd-rules.yaml`
