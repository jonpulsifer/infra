# Private Crew health probe

The offsite Tailscale operator exposes a selector-backed ClusterIP on TCP/443.
Nginx terminates TLS with `crew-private-tls` and serves a synthetic response.
It has no upstream, OIDC credentials, or service account token. This probe
checks the private transport, not the console, shared proxy, or Mate.

## Test address transition

This replaces the native Crew Gateway, not a second permanent endpoint. The
old Tailscale device belongs to the Cilium-generated Service; the new one
belongs to `kthx/crew-private`. Do not adopt the generated Service or assume
that its tailnet IP carries over. The same `tag:crew-ingress` and certificate
apply. After the old Gateway, generated Service, and Tailscale device retire,
get the new tailnet IP from the operator or tailnet inventory and replace only
the IP in the tester's `curl --resolve` entry. Keep `crew.kthx.dev` as the URL
host and SNI, verify TLS normally, and leave DNS unchanged.

Flux applies before pruning, and the two controllers converge asynchronously.
A single rollout can briefly overlap or interrupt the probes. If zero overlap
is required, first retire the native route and Gateway in a separate authorized
GitOps revision and confirm the old device is gone before introducing this
Service. Do not count an old `private-gateway` marker as a pass.

## Acceptance after an authorized rollout

| Check | Required result |
| --- | --- |
| Inventory and policy | Valid Crew certificate, only the replacement endpoint, no public attachment or extra port. Observe the actual source identity: the managed Tailscale `svc` proxy for `kthx/crew-private`. Review all selecting Kubernetes and Cilium policies (including clusterwide policies) on both ends; additive allows must not broaden access. Recheck composed tailnet grants and confirm DNS and disabled OIDC are unchanged. |
| Owner on the tailnet | `curl -i --resolve crew.kthx.dev:443:<new-tailnet-ip> https://crew.kthx.dev/healthz` returns `200`, `ok`, and `X-Crew-Route: private-health` with verified TLS. Repeat after workload or operator-proxy replacement. |
| Invalid request from owner | Wrong or absent SNI, wrong authority, another method, or any other request target (including `/healthz?x=1` and `/__crew/login`) does not return the private marker. |
| Unentitled source | A non-owner tailnet client cannot connect to TCP/443. Ordinary same-node and cross-node pods and an unrelated Tailscale proxy cannot connect to the ClusterIP:443 or pod IP:8443. Confirm policy-denied flows, not just a timeout or an HTTP error. |
| Public and shared paths | A non-tailnet client on normal DNS sees no private marker or Crew login or console. Existing shared behavior is unchanged; a generic public health `200` is not evidence of this path. |

The Kubernetes policy admits only the named operator workload on TCP/8443 and
allows no frontend-initiated egress. It relies on trusted nodes, cluster admins,
and trusted writers in the `tailscale` namespace. It is not a host boundary.
Do not broaden the selector to troubleshoot a source-identity mismatch.

## Separate final backend isolation gate

Do not enable OIDC or serve Crew traffic based on this synthetic check. A future
backend needs its own policy-selectable workload or dedicated listener and
Service, with effective ingress restricted to the Crew frontend identity, no
public or shared route, and no reuse of shared `kthx-proxy:8080`. Independently
prove that the Crew frontend can reach that backend and that public/shared
Gateway identities and ordinary pods cannot, using policy verdicts. This gate
is outside this change and remains open.
