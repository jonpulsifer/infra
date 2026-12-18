---
title: Tinkerbell
description: The compatibility code and retained data for spore's former provisioning service.
---

[spore](../../hosts/spore.md) runs [fleet-boot](fleet-boot.md) with native BMC control. It runs no Tinkerbell API, Tink server, Rufio or Smee. [Kea](kea.md), dnsmasq TFTP and the enrollment certificate stay in service.

The `tinkerbell-access` Flux Kustomization manages fleetd's permissions and the node-client approval guardrails on folly only. It has no remote kubeconfig.

### Logs and PXE state

Spore still accepts HookOS syslog on UDP 514 (`nix/services/hookos-syslog.nix`). Read it with `journalctl -t hookos HOOKOS_HOST=<node address>`. The HookOS artifact and logs do not provide a Tinkerbell executor. Follow the [Talos boot path](talos-boot.md#boot-path) for current provisioning.

## Retained data and source

- The `tinkerbell` systemd state directory holds the embedded API state. With `DynamicUser`, the backing directory is `/var/lib/private/tinkerbell`. The spore configuration does not remove it.
- `nix/secrets/spore.sops.yaml`, `clusters/folly/tinkerbell/` and the 1Password item `spore tinkerbell api` remain intact.
- `nix/services/tinkerbell.nix` and `scripts/tinkerbell-certs.sh` retain the legacy service definition and tooling. The spore host does not import the module.

## Related

- [fleetd](../../apps/fleetd.md)
- [Tinkerbell decisions](tinkerbell/decisions.md)
