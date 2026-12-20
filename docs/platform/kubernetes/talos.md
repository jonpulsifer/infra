---
title: Talos Linux
description: How Atlantis configures Kubernetes nodes and which disks the TPM protects.
---

Every Kubernetes node runs Talos Linux. Atlantis applies `clusters/<site>/talos/` over the Talos API, even when Kubernetes is down. An ephemeral 1Password read keeps the Talos secrets bundle out of plans and state.

## Parts

| Site | Installer | Network |
| --- | --- | --- |
| Old School | Image Factory | DHCP |
| folly | Signed `talos-installer-folly` | Static `net0`, gateway `ROUTER_IP`, anchor DNS |

On folly, `tpm_nodes` sets `lolwtf.ca/tpm`, disables kexec and requests LUKS2 encryption of `STATE` and `EPHEMERAL` at install. Each reboot must pass through systemd-stub for the TPM to unseal the disks. `encrypted_nodes` controls encryption in running configurations.

[optiplex](../../hosts/optiplex.md) has Secure Boot off and plain volumes. `tpm_off` in `clusters/folly/talos/nodes.tf` excludes it. `ETCD` and `data` stay unencrypted across both clusters.

## Rules

- Keep the Secure Boot and PCR signing keys in `talos-secureboot`. Disk unlock depends on PCR 7 and a signed PCR 11 policy.
- Preserve extension order. It affects the Image Factory schematic ID that install media must match.
- Publish folly's installer before changing `talos_version`. Use the version tag alone in the root. A digest there can trigger reinstallation.
- Change `install_generation` (`generation` on Old School) with the installer. The replacement `talos_machine` upgrades only on a version change. Changing `image` alone triggers an immediate upgrade without a drain.
- Add a node to `encrypted_nodes` only after a reinstall formats encrypted volumes. Declaring a plain volume encrypted prevents the next boot.

### Bootstrap credentials

On Folly, [fleetd](../../apps/fleetd.md) issues a token per install and approves it for one worker. The root gives `fleet_workers` a token that cannot authorize a join. Nodes using the bundle token, including control planes, need [owner approval](../../runbooks/install-talos-on-a-node.md#approve-the-nodes-first-certificate). Old School approves its own nodes.

A running kubelet renews its client certificate without the token. A [Kubernetes CA rotation](../pki.md#rejoin-fleetds-workers-after-a-ca-rotation) removes that certificate, so fleet workers need reinstallation.

### Configuration checks

- Test `VolumeConfig` changes with `talosctl apply-config --dry-run`.
- Check that `data` is mounted. Otherwise new local-path claims silently consume `EPHEMERAL`.
- Before assigning a static address, check `talosctl --nodes <addr> get links`. The `net0` selector must match one physical NIC. Narrow it if necessary.
- Before removing DHCP, check `get linkaliasspecs` for `net0` and `get addresses` for the address in the `configuration` layer.
- Limit pod access to the Talos API to `os:etcd:backup` in `backups`.

## Where it lives

- `terraform/modules/talos-cluster/`: patches, installation and upgrades
- `clusters/<site>/talos/talos.tf`: versions, extensions and nodes
- `.github/scripts/talos-render-parity.sh`: compares provider and `talosctl` renders. CI assumes every declared control plane is active. Render class inputs with NetBox in that state.

## Related

- [Kubernetes](../kubernetes.md)
- [Install Talos on a node](../../runbooks/install-talos-on-a-node.md)
- [OpenTofu and Atlantis](../opentofu.md)
