---
title: Operate fleetd decisions
description: Constraints behind fleetd's audit log, BMC control, reconcile loop, listeners, alerts and spore service, each with the file it governs.
---

These are the constraints behind how fleetd runs, each with the file it governs.

## Audit and admin access

- Attestation writes one JSON audit line per decision to stdout in the shape every fleet service shares, so VictoriaLogs can be asked for one serial across all of them. `apps/fleetd/attest/audit.go`
- The admin API trusts the `Tailscale-User-Login` header because only `tailscale serve` reaches the admin socket, and it overwrites any copy a client sends. `apps/fleetd/attest/server.go`

## BMC control

- fleetd drives Intel AMT over plain HTTP with digest auth, because AMT's TLS offers only RSA key exchange, which Go refuses. `apps/fleetd/bmc/bmc.go`
- The AMT driver reads the power state before it sets one, because bmclib's `PowerSet` takes a failed read for off and then sends no power-off. `apps/fleetd/bmc/bmc.go`
- Rufio runs a Job's tasks in order and fails the Job when one fails. A power-off Task completes only when the BMC reports the machine off, and nothing deletes a Job or its Tasks on its own. `apps/fleetd/fleet/bmcjob.go`
- fleetd accepts a retirement Workflow's success only when the BMC reports the machine off, because the Tinkerbell channel is unauthenticated. After a fifteen-minute wait it journals the mismatch as danger. `apps/fleetd/fleet/bmcjob.go`
- In native BMC mode fleetd netboots a machine itself with power off, one PXE boot and power on, and makes no Rufio objects. A power-off times out after ten minutes, as a Rufio Task does. `apps/fleetd/fleet/bmcnative.go`
- fleetd writes a device's boot file to Kea before it powers the machine on. A Kea that refuses the file fails the pass before any power change. `apps/fleetd/fleet/bmcnative.go`

## Reconcile loop

- fleetd coalesces triggers within a two second window and spaces passes at least five seconds apart, so its own NetBox writes, which ring the webhook, cost one quiet pass and not a storm. `apps/fleetd/fleet/reconcile.go`
- fleetd deletes no Tinkerbell objects, Kea reservations or TFTP links when NetBox returns an empty device list. An empty list means a NetBox with no nodes or a broken filter, and neither is grounds to delete. `apps/fleetd/fleet/reconcile.go`

## Listeners

- The DevID listener, which every node's renewal and hourly check reach, binds first and independently of the other listeners. A missing certificate or address on the boot listener never takes it down. `apps/fleetd/main.go`

## Node client approval

- fleetd reads the approval binding's subjects before it reads NetBox, so `fleet_node_client_approval_subjects` holds while NetBox is down. A Talos manifest sync can put the subjects back, and the metric is -1 when fleetd cannot read them. `apps/fleetd/fleet/joincsr.go`
- The node client approval manifest empties the controller manager's approval binding, and a Talos Kubernetes upgrade restores it until Flux reconciles. An alert watches that binding as the second wall behind the bootstrap approval policy. `clusters/folly/monitoring/fleetd-rules.yaml`

## Monitoring

- The cluster cannot reach the bootstrap VLAN, and fleetd's ports admit only the Anchor network, so fleetd and boot plane alerts read series that spore's node exporter carries. `clusters/folly/monitoring/fleetd-rules.yaml`

## Spore service

- The adoption script runs as root in a directory fleetd can write, so it touches only root-owned MAC directories and their link and never follows a symlink. `nix/services/fleetd.nix`
- The fleetd ACL rule on the node-exporter textfile directory runs after the anchor profile's 0755 chmod, because that chmod would reset the ACL mask. `nix/services/fleetd.nix`
- A control plane's rendered config carries the CA keys, so fleetd keeps it unread for 30 minutes, less than the default for other nodes. `nix/services/fleetd.nix`
