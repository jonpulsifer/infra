---
title: NetBox decisions
description: The constraints behind how fleetd, Terraform and the capsule host talk to NetBox.
---

These are the constraints behind the NetBox record and its clients, each with the file it governs.

## fleetd client

- fleetd sends NetBox 4.5 v2 tokens, which start with `nbt_`, as Bearer credentials, and sends older tokens as Token credentials. `apps/fleetd/netbox/client.go`
- fleetd follows a NetBox list's next link by its path and query only, because the link names whatever host the request claimed. `apps/fleetd/netbox/client.go`
- fleetd reads attestation data closed on failure. A page without count or results, a security field that is neither string nor null, or an unparsable last_updated is an error, never an empty device. `apps/fleetd/netbox/client.go`
- fleetd writes optional custom fields only when the device carries them, because NetBox refuses a write to a field it does not define. A verdict never waits for Terraform to add one. `apps/fleetd/attest/netbox.go`
- Shell helpers page NetBox lists by offset and ignore the next link, because it names the host the request claimed. `scripts/lib/netbox.sh`

## Webhook

- fleetd treats the event-rule webhook as a reconcile-now signal. The rule cannot carry a condition, so it fires on every device update, fleetd's own writes included. `apps/fleetd/fleet/webhook.go`
- NetBox calls fleet-controller on every device update because its conditions see only the new state, so the controller ignores updates that need nothing. `terraform/netbox/folly/webhook.tf`
- Without a webhook secret, signed delivery fails and the controller reconciles on its poll alone. `terraform/netbox/folly/webhook.tf`

## Terraform inventory

- OpenTofu creates a node's device once and then PATCHes only the fields git declares. The `netbox_device` resource sends back every custom field it last read, and would overwrite what talos-attest and fleet-controller wrote. `terraform/netbox/folly/devices.tf`
- Cables ignore `rear_port_id` and `rear_port_position`, because NetBox 4.5 replaces those fields with `rear_ports`, which a PATCH sets. `terraform/netbox/folly/cabling.tf`
- Datetime custom fields go through the REST API because the NetBox provider refuses that type. OpenTofu creates them on a NetBox that lacks them and never updates them. `terraform/netbox/folly/custom-fields.tf`
- An install disk serial belongs to the node and never to its model, because it is per disk. A node without one gets no Workflow that wipes. `terraform/netbox/folly/nodes.tf`
- The NetBox provider stays at 5.8, the release that lists the NetBox version capsule runs. Version 6.0 supports only a later NetBox. `terraform/netbox/folly/versions.tf`

## Reachability

- Anchors reach NetBox on capsule at its Anchor network address, because the anchors are not tailnet peers of one another. Tailscale serve is the way in for the owner only. `nix/services/fleetd.nix`
