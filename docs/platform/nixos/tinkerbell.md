---
title: Tinkerbell
description: Tinkerbell compatibility files, provisioning permissions and HookOS diagnostics on spore.
---

[spore](../../hosts/spore.md) runs [fleetd](../../apps/fleetd.md) with native power control and the [fleet-boot](fleet-boot.md) executor. It runs no Tinkerbell API, Tink server, Rufio or Smee. [Kea](kea.md), dnsmasq TFTP and the enrollment certificate serve the [Talos boot path](talos-boot.md#boot-path).

The `tinkerbell-access` Flux Kustomization manages fleetd's permissions and node certificate approvals on folly only. It has no remote kubeconfig.

## Logs and PXE state

spore accepts HookOS syslog on UDP 514 (`nix/services/hookos-syslog.nix`). Read it with `journalctl -t hookos HOOKOS_HOST=<node address>`. HookOS can attest but cannot start a Tinkerbell Workflow on spore.

In `scripts/tink-vm/tink-vm.sh`, enroll Secure Boot keys only after installation. Under Secure Boot, HookOS ignores local arguments and uses its signed command line, which contacts the lab's enrollment service.

## Retained data and source

- The embedded API's state directory is `/var/lib/private/tinkerbell` under `DynamicUser`. The spore configuration leaves it intact.
- `clusters/folly/tinkerbell/` holds the Templates. spore does not import `nix/services/tinkerbell.nix`.
- `scripts/tinkerbell-certs.sh` keeps the CA key in the 1Password item `spore tinkerbell api`, outside `nix/secrets/spore.sops.yaml`. Keep the admin key out of Flux. Its `system:masters` certificate bypasses RBAC.

## Related

- [fleetd](../../apps/fleetd.md)
