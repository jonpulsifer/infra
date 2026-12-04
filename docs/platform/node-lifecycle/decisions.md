---
title: Node lifecycle decisions
description: The constraints behind folly's node lifecycle, each with the file it governs.
---

These are the constraints behind the folly node lifecycle, each with the file it governs.

## Quarantine and cordon

- fleetd cordons a quarantined node on every pass and never uncordons it. The owner clears the verdict, then uncordons. `apps/fleetd/fleet/cordon.go`
- fleetd never cordons a control plane, because a control plane serves the cluster's API. `apps/fleetd/fleet/cordon.go`

## Retirement

- A retirement waits ten minutes for PodDisruptionBudgets to allow evictions, then deletes the Node anyway. The machine is already off and wiped, so its pods serve nothing. `apps/fleetd/fleet/drain.go`
- A kubelet's client certificate cannot be revoked, so a pre-wipe disk image can hold a valid one for up to a year. fleetd removes the Node, its CSRs and its bootstrap token. `apps/fleetd/fleet/drain.go`
- The nodes' DHCP reservations stay on the controller after leaving state, because an AMT in DHCP mode shares its node's MAC and still leases the node's address there. `terraform/network/unifi/folly/k8s.tf`

## Talos root and NetBox

- The folly Talos root fails its plan when NetBox holds no `kubernetes-node` device. A restored or renamed NetBox then never plans a running node's machine away. The owner applies a new node's device from the NetBox root first. `clusters/folly/talos/nodes.tf`
- The Talos root manages nodes that NetBox holds `active` or `failed`, because a `failed` node is quarantined and stays managed. `clusters/folly/talos/talos.tf`
- A node being installed has its `talos_machine` planned away and back across a reinstall until NetBox holds it `active`. `clusters/folly/talos/talos.tf`

## Join credentials

- Workers that fleetd installs join with a bootstrap token that fleetd creates for that install alone, and the token expires within hours. `clusters/folly/talos/talos.tf`
- The config the Talos root applies carries a token that no Secret holds, so a disk holding it cannot join folly again. `clusters/folly/talos/talos.tf`
- The controller manager approves a kubelet's first client certificate for any node name a bootstrap token asks for. folly refuses its approver account that approval by policy and binds the Talos approval binding to a placeholder group. `clusters/folly/tinkerbell-access/node-client-approval.yaml`
- A Talos Kubernetes upgrade restores the original subject until Flux reconciles, and an alert fires when it does. `clusters/folly/tinkerbell-access/node-client-approval.yaml`
