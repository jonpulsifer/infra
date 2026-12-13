---
title: surge
description: An HP EliteDesk 800 G5 mini PC at folly assigned to the Debian provisioning class.
status: unverified
specs:
  vendor: HP
  model: EliteDesk 800 G5 Desktop Mini
  os: Debian 13 (declared; boot unverified)
  tpm: TPM 2.0 (declared)
---

surge is a lab host in NetBox with status `planned`. Its `debian` class in `clusters/folly/inventory/nodes.yaml` selects the Debian image in `clusters/folly/fleet/classes.json`. It is not a member of the folly Kubernetes cluster.

## Provisioning

[fleetd](../apps/fleetd.md) serves a NoCloud configuration seed for Debian's first boot. The class expects Secure Boot and does not reattest from inside Debian. See [Provision a node](../runbooks/provision-a-node.md).

## Reach

The inventory declares `surge.lolwtf.ca` and Intel AMT. The running OS and SSH access are unverified. NetBox holds the serial, install disk and lifecycle state.
