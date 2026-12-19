# Private Crew health

The offsite Tailscale operator exposes the existing `kthx/crew-private`
Service on TCP/443. The Service selects `crew-proxy-native` pods on TCP/8443.
The proxy terminates TLS with the `crew-private-tls` Secret; Reloader restarts
it on renewal. It serves only exact `GET /healthz` for `crew.kthx.dev` and
requires matching TLS SNI and HTTP authority. It has no OIDC, upstream access,
service account token, or initiated egress. The shared console and edge are
unchanged.

Keep the nginx `crew-private` Deployment and its internal `crew-proxy`
HTTP backend until live verification. The operator has no ingress to nginx
while the native listener is selected. Expect a possible brief interruption
while the new pods become ready. To restore the warm nginx path, revert the
switch commit so the existing Service selects nginx and the exact operator
ingress returns to nginx. Do not delete or recreate the Service.

## Acceptance after an authorized rollout

| Check | Required result |
| --- | --- |
| Inventory | Compare the Service UID, ClusterIP, Tailscale proxy identity and tailnet IP to the pre-switch values. Confirm no new public attachment, exposed port, DNS change, or access grant. |
| Owner on the tailnet | `curl -i --resolve crew.kthx.dev:443:<tailnet-ip> https://crew.kthx.dev/healthz` returns `200`, `ok`, `X-Crew-Route: private-health`, and `X-Crew-Backend: crew-proxy` with verified TLS. Repeat after workload or operator-proxy replacement and verify that the mounted certificate matches the served certificate. |
| Invalid request | Wrong or absent SNI, wrong authority, another method, or any other request target (including `/healthz?x=1` and `/__crew/login`) does not return either success marker. |
| Network isolation | Observe an allow from the named Tailscale `svc` proxy to the native pods on TCP/8443 and denials from ordinary pods, unrelated operator proxies, and public/shared ingress. Verify that no other selecting policies add allowances. Non-owner tailnet clients cannot connect to TCP/443. |
| Public and shared paths | A non-tailnet client on normal DNS sees no private marker or Crew login or console. A generic public health `200` is not evidence of this path. |

Verify policy verdicts, not just timeouts. The policies rely on trusted nodes,
cluster administrators, and trusted writers in `kthx` and `tailscale`. They
are not a host boundary.
