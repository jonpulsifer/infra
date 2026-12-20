---
title: Node lifecycle
description: How a folly node goes from a NetBox device to an attested Talos node with a SPIRE identity, and back out, with the system that owns each step.
---

A folly node is an entry in `clusters/folly/inventory/nodes.yaml`, which `terraform/netbox/folly` applies into [NetBox](netbox.md) as a `kubernetes-node` device. [fleetd](../apps/fleetd.md) on spore attests it and drives each run. [Identity](identity.md#lifecycle) lists the statuses and who writes each, and [Hardware inventory](../reference/inventory.md) the nodes file.

## At a glance

1. The owner adds the node in a pull request. Apply `terraform/netbox/folly` first to create the `planned` device. The Talos root rejects a missing device.
2. The owner connects the machine to its node port. Firmware PXE loads signed iPXE from spore, then signed fleet-boot.
3. fleet-boot proves its TPM identity and boot state to fleetd. fleetd records the MAC against the device's serial.
4. fleetd [checks the endorsement keys](../apps/fleetd/attestation.md#check-the-machine) before issuing LDevID and LAK certificates.
5. The signed confirmation triggers admission. fleetd checks the reported switch port, authorizes a `provision` attempt and renders the Talos configuration.
6. fleetd returns an install code wrapped to the TPM. fleet-boot wipes the system disk, installs Talos and stores the code in META.
7. Talos boots from disk and fetches its configuration from `/talos/config` with the UUID and code. The configuration supplies its static address.
8. After the complete response, fleetd deletes the configuration and sets the device `active`.
9. fleetd approves the worker's first kubelet certificate only if its per-install token and requested node name match. This does not imply Kubernetes readiness.
10. fleetd exports the `active`, attested node to `spire-nodes.json`. spore registers its [SPIRE entries](identity.md#fleetd-entries).

An unknown serial or a missing EK proof stops issuance.

## Actions after installation

The owner requests an action through NetBox. fleetd uses the node’s AMT address to network-boot it when needed.

| Request | Result |
| --- | --- |
| `desired_action: provision` | Reinstalls an eligible node. fleet-boot attestation obtains the install code. |
| `desired_action: attest` | Boots fleet-boot and attests the node. |
| `desired_action: wipe` | Removes partition tables and signatures. Data can survive. |
| Status `decommissioning` | Starts [retirement](../apps/fleetd/lifecycle.md#retirement), including disk erasure and power-off. |

During retirement, fleetd cordons the node and waits up to ten minutes for PodDisruptionBudgets to permit eviction. It then deletes the Node, certificate requests and bootstrap token even if evictions remain blocked. Kubernetes cannot revoke a kubelet certificate on a disk image from before the wipe.

Check the class before provisioning. Without an enabled renderer the run can wipe the disk without installing anything. Control-plane installation requires `homelab.fleetd.controlPlanes`, off by default.

See [Identity](identity.md#terms) for the credential terms and [fleet-boot](nixos/fleet-boot.md) for the provisioning components.

## Who owns what

| Component | What it owns | Where it lives |
| --- | --- | --- |
| Nodes file | Node hardware, switch port, address, BMC type and optional approved EK binding. A wipe requires the node’s own `disk_serial`. | `clusters/folly/inventory/nodes.yaml` |
| `terraform/netbox/folly` | The device, its address and cable, its declared custom fields, the custom field definitions, fleetd's webhook | Atlantis on Old School |
| NetBox | Status, `desired_action`, verdicts, MACs | capsule |
| fleetd | Attestation, the LDevID and LAK, install codes, renewal, provisioning attempts, the rendered config, retirement | spore |
| [Boot plane](nixos/talos-boot.md) | Kea, dnsmasq TFTP, nginx and the signed iPXE and fleet-boot images | spore |
| [SPIRE](identity.md) | The server, the agents, and `tpm-reattest` | server on spore, agents on the folly nodes |
| [UniFi network](network/routing-and-firewall.md#node-ports) | Node ports, each the Kubernetes network untagged, and that network's DHCP pool for netbooting machines | `terraform/network/unifi/folly/bootstrap.tf`, `k8s.tf` |

## Trust

- Firmware trusts the lab and Microsoft. After the event-log separator, `talos` accepts only lab signatures. `ubuntu` also accepts Microsoft’s UEFI CA and Canonical’s Master CA. Intake requires the signed boot environment. No profile in `apps/fleetd/attest/policy/` pins an image digest.
- The LDevID key stays in the TPM. spore's YubiKey CA signs each LDevID. The bundle trusts certificates from capsule and the software CA until renewal.
- For an install, fleet-boot checks the code before wiping. A wipe-only run needs no code.
- Keep `node-client-bootstrap-approval` in force. It blocks automatic approval of bootstrap requests even if a Kubernetes upgrade restores the controller manager’s approval binding.
- The running node renews its LDevID with a quote that its LAK signs. A `decommissioning` or `offline` device gets no renewal.
- A failed authenticated quote quarantines a worker. fleetd refuses renewal and enforces the cordon until the owner clears the verdict. The owner uncordons the node. A control-plane failure alerts without a cordon. See [Identity](identity.md#quarantine) for the effects on credentials.

## Where to go next

- [Security engineering brief](../reference/purchase-to-identity.md): purchase, receiving, trust boundaries and off-the-shelf alternatives.
- [Technical design](../reference/folly-design.md): component relationships, sequence diagrams, tradeoffs, evidence and threats.
- [Prepare a machine](../runbooks/prepare-a-machine.md), [Provision a node](../runbooks/provision-a-node.md), [Reprovision a node](../runbooks/reprovision-a-node.md), [Retire a node](../runbooks/retire-a-node.md)
- [Identity](identity.md), [fleetd](../apps/fleetd.md), [Tinkerbell](nixos/tinkerbell.md), [NetBox](netbox.md)
