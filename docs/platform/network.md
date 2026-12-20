---
title: Network
description: How the UniFi gateways connect the two sites, their clients and their Kubernetes clusters.
---

Each site has a UniFi gateway and a Kubernetes cluster. The gateway runs the UniFi console that configures the site. Folly's console calls Old School `nest`, and the Old School console calls Folly `fml`.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| UniFi gateway | Routes and filters traffic | UDM Pro at Folly, UCG Max at Old School |
| [Site Magic tunnel](network/routing-and-firewall.md) | Carries traffic and routes over WireGuard (`wgsts1000`) | Both gateways |
| Cilium | Announces pod and load-balancer addresses (VIPs) over BGP | Each node |
| [Ingress](network/ingress-and-dns.md) | Gives services names, certificates and public access | Each cluster |
| [Tailscale Connector](network/remote-access.md) | Routes tailnet traffic into the site | Each cluster |
| [Lab resolvers](network/ingress-and-dns.md#lab-dns-and-time) | Serve DNS and time | [capsule](../hosts/capsule.md), [spore](../hosts/spore.md) and [forge](../hosts/forge.md) |

## Networks

| Site | Network | Job |
| --- | --- | --- |
| Folly | Management | Home network, WLAN `fml` |
| Folly | Anchor | Lab hosts, WLAN `lab` (open, hidden) |
| Folly | Kubernetes | Nodes and iPXE boot clients |
| Folly | bootstrap | spore's boot services |
| Folly | future | Windows desktops and a WAN-delegated IPv6 prefix |
| Folly | iot | IoT devices |
| Old School | Default | Client LAN |
| Old School | Kubernetes | Nodes |

## Rules

- Read addresses, subnets and ASNs from the topology files. Follow the [Topology rules](../reference/topology.md#rules) for lab host addresses.
- Change a subnet and its references in one PR. Use `git grep -nF '<old prefix>'` to find literals in FRR, Tailscale policy, Connectors and app manifests.
- After changing a node subnet, `future` or Old School's Default network, update the Site Magic list in both consoles. Otherwise the remote site loses the route.
- Omit `network_id` for Management reservations, as in `voip.tf`. UniFi rejects an override there.
- A change to `clients.yaml` alone needs a [manual Atlantis plan](opentofu.md#rules) for `terraform/network/unifi/folly/`.

## Where it lives

- `terraform/network/unifi/<site>/`: networks, VLANs, WLANs, firewall and BGP. Folly's `aps.tf` reads access point groups from `clients.yaml`.
- Each console: Site Magic, its subnet lists and the console certificate
- `clusters/<site>/config/cluster-topology.json`: `K8S_NODE_CIDR`, `LB_RANGE` and `ROUTER_IP`
- `clusters/folly/config/anchor-topology.json`: `ANCHOR_CIDR`, `FUTURE_CIDR` and lab host addresses

## Related

- [Inspect the UniFi network](../runbooks/inspect-the-unifi-network.md)
