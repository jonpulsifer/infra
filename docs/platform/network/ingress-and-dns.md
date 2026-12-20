---
title: Ingress and DNS
description: How cluster services get names, certificates and routes from the LAN, tailnet or internet.
---

Ingress gives cluster services a Gateway, a Cloudflare DNS name from external-dns and a Let's Encrypt certificate from cert-manager. Folly's `openbao` issuer uses the [lab CA](../pki.md#chain) for local names.

## Private names

An HTTPRoute attaches to an app's Gateway or `cluster-gateway`. Folly's shared wildcard listener accepts all namespaces. At Old School, add a listener with the hostname and `allowedRoutes` namespace or the route cannot attach.

external-dns publishes an A record at the Gateway's private load-balancer address (VIP), reachable from the LAN and the owner's [tailnet](remote-access.md). `txtOwnerId` limits deletion to that cluster's records.

For `<host>.lolwtf.ca`, OpenTofu reads Folly's [nodes file](../../reference/inventory.md) and `clients.yaml`, or Old School's `NODE_ADDRESSES` from [topology](../../reference/topology.md).

## Public names

| Cloudflare Tunnel | Serves |
| --- | --- |
| folly | [SPIRE](../identity.md) discovery and keys at `spire.lolwtf.ca` |
| Old School | Atlantis at `tf.lolwtf.ca` and Crew's JWT-protected `voice.lolwtf.ca/speech-engine` |
| [kthx](../../apps/kthx.md) Apps at Old School | Public Apps, quick sites, the GitHub webhook and [build queue](../../apps/bosun.md) |

Cluster Apps use a separate Apps Gateway. `reach: private` publishes an A record at its VIP. `reach: public` publishes a proxied CNAME to the tunnel.

## Lab DNS and time

The anchors [capsule](../../hosts/capsule.md), [spore](../../hosts/spore.md) and [forge](../../hosts/forge.md) run CoreDNS and chrony.

### Shared service addresses

keepalived moves each VIP to a healthy anchor in `nix/services/anchor-vips.nix` priority order. Keep VIPs on host prefixes (`/32`) so Garage uses the anchor's own address for peer traffic.

`AnchorVipDown` reports missing DNS service. `AnchorS3VipDown` reports missing S3 service.

### DNS and time clients

For Kubernetes, `future` and `iot` clients at Folly, DHCP supplies `NS1_IP` and `NS2_IP` from `clusters/folly/config/anchor-topology.json`. `dns.lolwtf.ca` and `time.lolwtf.ca` share those VIPs.

### Resolver behavior

CoreDNS blocks the StevenBlack list and forwards over TLS to Cloudflare. Local overrides direct the [Smiirl counter](../../apps/smiirl.md) and [speechpi2](../../hosts/speechpi2.md) to Folly's Gateways. [cloudpi4](../../hosts/cloudpi4.md) tests the same configuration.

Chrony peers with the other anchors. Upstream servers must support Network Time Security on TCP 4460.

## Rules

- For each cluster App zone, configure external-dns `domainFilters`, issuer `dnsZones` and a wildcard listener and certificate on each serving Apps Gateway.
- Public Apps also need a wildcard tunnel rule. It creates no DNS record and excludes the zone apex. Publish apex names separately. external-dns cannot update or delete them.
- Keep `--annotation-prefix` pinned until all proxy and controller annotations use both prefixes. A mismatch can expose an unproxied record.
- Restrict the status wildcard route to `KTHX_ENGINE_DOMAIN`. Cilium splits traffic between matching wildcard routes.
- Keep `prevent_destroy` on adopted zones. Deletion also removes records outside OpenTofu.

## Where it lives

- `clusters/base/networking/` and `clusters/<site>/networking/`: ingress and DNS
- `terraform/network/cloudflare/kthx-engine.tf`: Apps tunnel and wildcard records
- `nix/services/coredns-sinkhole.nix` and `nix/services/ntp-server.nix`: resolvers and time

## Related

- [Remote access](remote-access.md)
- [Built apps](../../apps/kthx/built-apps.md)
