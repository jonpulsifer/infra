---
title: Routing and firewall decisions
description: The constraints behind the cluster network policies and the folly zone firewall, each with the file it governs.
---

These are the constraints behind the Cilium network policies and the folly zone firewall, each with the file it governs.

## Cilium policies

- The clusterwide AMT policy is deny-only and leaves default deny off, so it blocks pod egress to the AMT ports without changing any other traffic. `clusters/base/networking/cilium-policies/deny-pod-egress-to-amt.yaml`
- A `toFQDNs` rule matches only names that Cilium's DNS proxy saw resolve through the same policy. Each policy that uses `toFQDNs` needs a kube-dns rule with a `matchPattern`, or every connection to those names fails closed. `clusters/folly/apps/pbx/network-policy.yaml` `clusters/offsite/apps/mate/network-policy.yaml`
- mate and its sandboxes reach the API server at the address in `KUBERNETES_SERVICE_HOST`, which is not a pod or ClusterIP backend. Only the `kube-apiserver` entity matches it, and no FQDN rule can. `clusters/offsite/apps/mate/network-policy.yaml`

## Tally egress

- Tally sends only merchant descriptor strings off the cluster, to the classifier provider hosts its policy admits on 443: `api.openai.com` for the API key, and `auth.openai.com` and `chatgpt.com` for sign-in. `clusters/folly/apps/tally/deployment.yaml`
- The tally OCR worker parses untrusted PDFs and has no route off the cluster, because port 8080 trusts any `Tailscale-User-Login` header. It resolves only names in its own namespace. `clusters/folly/apps/tally/network-policy.yaml`

## folly zone firewall

- A custom UniFi zone blocks every other zone by default except External and Gateway, so the bootstrap policies at the end of the chain close those two. `terraform/network/unifi/folly/firewall.tf`
