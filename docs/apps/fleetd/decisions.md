---
title: fleetd decisions
description: The constraints behind fleetd's class declarations, Tinkerbell client, NetBox lookup and Talos config rendering.
---

These are the constraints behind [fleetd](../fleetd.md), each with the file it governs.

## Classes

- Tinkerbell installs a Talos class only through its installer image, so a Talos class's metal image is valid only beside an `installer_image`. `apps/fleetd/classes/classes.go`

## Tinkerbell access

- fleetd keeps `fleet-controller` as its server-side-apply field manager and managed-by label value, the name the existing Tinkerbell objects carry. `apps/fleetd/fleet/kube.go`
- fleetd talks to Tinkerbell's kube-apiserver with a small HTTP client, because a client-go dependency would be most of the binary. `apps/fleetd/fleet/kube.go`

## NetBox lookup

- NetBox filters nodes loosely, so fleetd compares the matched field itself and takes the first node whose serial equals the request's, ignoring case. `apps/fleetd/fleet/netbox.go`
- The attestation service uses a strict lookup that demands one hit, so the two lookups differ. `apps/fleetd/fleet/netbox.go`

## Talos config rendering

- fleetd renders a worker config from a throwaway secrets bundle, then swaps in the worker secrets, so the server holds no CA key. Only a control plane renders from the full bundle. `apps/fleetd/fleet/render.go`
- A worker config carries the node's own bootstrap token at `cluster.token` in place of the cluster's. That is the only intended difference from the Talos root's render. `apps/fleetd/fleet/render.go`
- fleetd on spore holds only the worker subset of the Talos secrets bundle: tokens, identifiers and CA certificates, never a CA private key. It cannot mint a control-plane config or a talosconfig. `scripts/talos-worker-secrets.sh`
