---
title: Routing and firewall
description: How UniFi and Cilium route and filter cluster traffic between sites and on Folly's boot network.
---

Cilium announces pod and load-balancer addresses (VIPs) to each site's UniFi gateway over BGP. Site Magic connects the gateways over WireGuard.

## Routes

Each node with `bgp-enabled` opens a session to `ROUTER_IP`. `terraform/modules/talos-cluster/patches.tf` sets the label. The FRR routing daemon at Folly listens across `K8S_NODE_CIDR`. Old School needs a neighbor per node from `NODE_ADDRESSES`.

The gateways exchange `CILIUM_POD_CIDR` and `LB_RANGE` over BGP. Folly also advertises `ANCHOR_CIDR`. OSPF takes precedence for subnets in the consoles' Site Magic lists.

## Firewall

UniFi determines the source zone by incoming interface. Folly's `Lab` zone contains Anchor and Kubernetes. Keep Management, `future` and Old School's Kubernetes network in `Internal`. Old School relies on built-in `Internal` and `Vpn` rules.

- Include node, VIP and pod ranges in cross-site policies. Folly drops other `Lab` to `Vpn` traffic.
- Old School's cluster reaches only capsule on Anchor, for SSH (22) and NetBox (8080). Use capsule as the SSH jump host. Old School's Default network has no Anchor access.
- Keep `folly_lb_to_nest_lan` for VIP replies to Default. Folly nodes and pods cannot initiate connections there.
- Use Cilium to restrict tunnel traffic to folly VIPs and pods. The gateway allows it.

## Node ports

Folly's [inventory](../../reference/inventory.md) assigns `switch_port`. Node ports carry Kubernetes untagged, without tagged VLANs or 802.1X. [Quarantine](../identity.md) restricts identity without changing VLANs.

When moving hardware, assign the vacated port to `free_node_ports` or `default_ports`. Deleting a `port_override` leaves the profile in place.

### DHCP for installation

For [Talos boot](../nixos/talos-boot.md), the gateway relays DHCP to [Kea](../nixos/kea.md) on spore. Keep `bootstrap_dhcp_reply` before `bootstrap_block_gateway` for UDP 67 replies. Unicast renewals need `kubernetes_to_boot` on UDP 67.

Keep static addresses outside `K8S_DHCP_CIDR`. Apply a node's static address before withdrawing its lease.

### Bootstrap network

Only spore's port carries `bootstrap`, tagged. The VLAN has no DHCP server for local clients. Keep explicit blocks to `Gateway` and the VIP pool in `External`. Custom zones allow these destinations by default.

`kubernetes_to_boot` limits access to `SPORE_BOOTSTRAP_IP`. Reply rules require [single-port TFTP](../nixos/talos-boot.md#rules).

## Rules

- Update both FRR files after a [topology](../../reference/topology.md) change.
- Intel AMT shares the node's address. Keep default deny off in `deny-pod-egress-to-amt` so it blocks only management ports. Host-network pods bypass this policy.
- Pair Cilium `toFQDNs` with a kube-dns rule matching those names. Cilium must observe the answers. Use the `kube-apiserver` entity for API access.
- Keep Tally's OCR worker isolated. It processes untrusted documents and can resolve only names in its namespace.

## Where it lives

- `terraform/network/unifi/`: `folly/bgp-folly.conf`, `offsite/bgp.conf` and Folly's `firewall.tf`, `bootstrap.tf` and `k8s.tf`
- `clusters/<site>/networking/cilium/`: pools and BGP
- `clusters/base/networking/cilium-policies/`: shared policies

## Related

- [Network](../network.md)
- [Inspect the UniFi network](../../runbooks/inspect-the-unifi-network.md)
