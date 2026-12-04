---
title: Ingress and DNS decisions
description: The constraints behind ingress, external-dns and the Cloudflare tunnel for kthx App names, each with the file it governs.
---

These are the constraints behind ingress and DNS for kthx App names, each with the file it governs.

## Record publishing

- The engine publishes DNS records as DNSEndpoint objects on the control-plane cluster, because a platform-named Target has no cluster of its own. external-dns reads them through its crd source. `apps/kthx-engine/src/adapters/dns/cluster.ts`
- A DNSEndpoint carries the proxied flag under both external-dns annotation prefixes in `providerSpecific`. external-dns reads one prefix with no fallback, so a mismatch publishes the record unproxied. `apps/kthx-engine/src/adapters/dns/cluster.ts`
- Engine DNS records are always CNAME, because every hosting platform returns a hostname and Cloudflare flattens a CNAME at the apex. `apps/kthx-engine/src/adapters/dns/contract.ts`
- Apex records are create-once. external-dns writes the ownership marker for an apex outside the zone, so it never updates or deletes the record. `apps/kthx-engine/src/domain/naming.ts`
- external-dns never owns an apex record, so a bare domain keeps resolving after the engine withdraws its vanity record. `apps/kthx-engine/src/reconciler/deploy-loop.ts`
- ddnsd resolves a record name of `@` to the zone name, which is how Cloudflare stores the apex. A lookup of `@` under the zone matches nothing and creates a duplicate record on every pass. `apps/ddnsd/main.go`

## Annotation prefix

- Each cluster's external-dns pins its annotation prefix, because a newer release moves the default with no fallback and would miss the `cloudflare-proxied` key. `clusters/base/networking/external-dns/helm-release.yaml`
- The pin changes only once every live object carries the key under each prefix. `apps/kthx-engine/test/conformance/reach-publication.test.ts`
- Routes for kthx names carry the external-dns controller annotation under both prefixes, so external-dns leaves the OpenTofu records alone. `clusters/offsite/apps/kthx-engine/status-route.yaml`
- The public kthx route carries the controller annotations under both prefixes. The private control route carries none, so external-dns publishes its name at the gateway address. `packages/charts/kthx/templates/httproute.yaml`

## Naming

- The engine names cluster workloads itself, because a cluster's load-balancer range is private. Backends that mint their own address supply the canonical name. `apps/kthx-engine/src/domain/naming.ts`
- One DNS zone serves both reaches, so a reach change re-points a record. A zone per reach would make it a rename. `apps/kthx-engine/src/domain/naming.ts`
- A canonical name is one label under its zone, joining app and component with a hyphen, because a wildcard certificate covers one label. `apps/kthx-engine/src/domain/naming.ts`
- A hostname belongs to one Component across the installation, and labels match across all zones. Placement or a later zone cannot turn an accepted label into the control plane's name. `apps/kthx-engine/src/domain/naming.ts`
- A proxied vanity leg buffers the response, so WebSockets and server-sent events fail and requests cap at 60 seconds. `apps/kthx-engine/src/domain/naming.ts`

## Gateways and routes

- The status wildcard route covers only the dedicated App zone. Cilium splits two routes on one wildcard 50/50, so a wider match would answer for names that OpenTofu or kthx owns. `clusters/offsite/apps/kthx-engine/status-route.yaml`
- Cilium's host-networked gateway Envoy reaches a pod as the ingress identity, which no NetworkPolicy selector matches. kthx-sites admits it explicitly, or its listener answers 503. `clusters/offsite/apps/kthx-sites/networkpolicy.yaml`
- The kubelet readiness probe needs the host entity when `allow-localhost` is set to policy. `clusters/offsite/apps/kthx-sites/networkpolicy.yaml`
- A listener with no `allowedRoutes` admits only routes in the `default` namespace, so the oauth2-proxy and Prowler listeners name their own namespaces. `clusters/offsite/networking/gateway-api/cluster-gateway.yaml`

## Cloudflare tunnel

- Public App names reach the cluster through a tunnel to the Apps' own Gateway, with its own listeners and address, so App traffic cannot crowd the shared Gateway. `terraform/network/cloudflare/kthx-engine.tf`
- The GitHub App webhook path is exposed through the engine tunnel and authenticated by the App's HMAC webhook secret. `terraform/network/cloudflare/kthx-engine.tf`
- Wildcard tunnel rules route traffic and publish no DNS record, so hand-managed names that point elsewhere never reach the tunnel. `terraform/network/cloudflare/kthx-engine.tf`
- The tunnel module creates no DNS record for a wildcard rule, because a wildcard CNAME answers for names nothing serves. Path-scoped rules share a hostname, so one record is kept per name. `terraform/network/cloudflare/modules/tunnel/tunnel.tf`
- The tunnel has no `embarrassing.ca` rule, because Vercel and Cloudflare Pages serve that zone and no cluster gateway listens for it. `terraform/network/cloudflare/kthx-engine.tf`
- The `lolwtf.dev` and `kthx.dev` zones carry wildcard records because nothing in them is hand-managed. Unserved names reach the status route, and exact records outrank the wildcard. `terraform/network/cloudflare/kthx-engine.tf`

## Apex records

- A wildcard record never matches its zone apex, so each zone the tunnel serves needs its own apex record. The App's DNSEndpoint publishes it, or OpenTofu does for the landing page. `terraform/network/cloudflare/kthx-engine.tf`
- An App publishes its own apex record through a DNSEndpoint, so OpenTofu holds no address a deploy can move. The OpenTofu record exists for the `www` redirect. `terraform/network/cloudflare/embarrassing.ca.tf`

## Zones

- Adopted Cloudflare zones set `prevent_destroy`, because a destroy would delete records the root never managed. `terraform/network/cloudflare/kthx.dev.tf`
- The DNSSEC status is set explicitly because it is optional and not computed, so leaving it unset plans a change on every run. Resolvers validate only after the DS value is published at the registrar. `terraform/network/cloudflare/pulsifer.ca.tf`
