---
title: Kea
description: How spore leases addresses and supplies the signed iPXE boot file to folly's Kubernetes network.
---

Kea is the DHCPv4 server on [spore](../../hosts/spore.md) for folly's Kubernetes network. The UniFi gateway relays requests to spore on the bootstrap VLAN.

## Parts

| Part | Job |
| --- | --- |
| `kea-dhcp4-server` | Listens on `SPORE_BOOTSTRAP_IP` |
| `K8S_DHCP_CIDR` | Supplies one-day leases to clients without reservations |
| `boot-file-name` | Names the signed iPXE file under dnsmasq's TFTP root |
| `/var/lib/kea/fleet/reservations.json` | Maps MAC addresses to node names and addresses |
| `/run/kea/kea-dhcp4.socket` | Accepts `config-reload` and statistics requests |
| `kea-check` | Exports `kea_dhcp4_serving` and `kea_dhcp4_acks_total` each minute |

## Boot path

1. Firmware broadcasts a DHCP request on a node port. Kea selects the subnet from the gateway's relay address.
2. Kea returns the lease, the anchors' DNS addresses and `SPORE_BOOTSTRAP_IP` as the TFTP server. `bootstrap_dhcp_reply` admits this reply before the gateway block.
3. Firmware fetches iPXE and follows the [Talos boot path](talos-boot.md#boot-path). Even an unknown client gets the global boot file so it can attest.
4. Unicast renewals go directly to Kea through `kubernetes_to_boot` on UDP 67.

## Reservations

[fleetd](../../apps/fleetd.md) writes one reservation per NetBox device with a MAC and address. For unfinished attempts it also names the boot file. It replaces the JSON array atomically and requests a reload on change.

Invalid JSON prevents startup. Check fleetd's journal for reload failures.

Keep `match-client-id` off. PXE, the operating system and Intel AMT can send different client IDs for the same MAC. They must share one lease.

## Rules

- Run Kea only on spore, with `dhcp-socket-type: udp`. Raw sockets can answer local broadcasts on the bootstrap VLAN. Neither dnsmasq nor Smee supplies DHCP.
- Keep the gateway's DHCP server and boot option explicitly disabled in `k8s.tf`. Deleting the boot block can leave it active on the controller.
- Use the static `kea` user and group. A dynamic user prevents fleetd from reaching the reservations directory. Group `kea` also needs write access to the control socket.

## Alerts

`SporeKeaDown` in `clusters/folly/monitoring/spore.yaml` reports an inactive `kea-dhcp4-server` unit or missing unit metrics.

## Where it lives

- `nix/services/kea.nix`: DHCP, control socket and metrics
- `nix/services/fleetd.nix` and `apps/fleetd/fleet/kea.go`: reservations and reloads
- `nix/lib/checks.nix`: `boot-plane` and `spore-reliability` assertions
- `terraform/network/unifi/folly/k8s.tf`: relay and disabled gateway DHCP

## Related

- [Talos boot](talos-boot.md)
- [Tinkerbell](tinkerbell.md)
- [Routing and firewall](../network/routing-and-firewall.md#dhcp-for-installation)
