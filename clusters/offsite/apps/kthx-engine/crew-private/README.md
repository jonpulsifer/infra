# Private Crew health probe

The offsite Tailscale operator exposes `kthx/crew-private` on TCP/443. Its nginx
frontend terminates TLS with `crew-private-tls` and forwards only exact
`GET /healthz` to the internal `crew-health-backend` workload. The backend
reuses the pinned nginx image, has no service account token, credentials or
upstreams, and serves no application or OIDC routes. This probe checks the
private transport and the backend policy boundary, not Crew sign-in or Mate.
The Tailscale Service, tag, TLS configuration and DNS stay unchanged.

The frontend resolves the backend ClusterIP at startup. Keep that Service in
place across rollouts. If it must be recreated, roll the frontend after the new
Service and backend are ready. To roll back, restore the synthetic frontend
response and deny-all frontend egress before removing the backend. A backend
failure does not fall back to a synthetic response.

## Acceptance after an authorized rollout

| Check | Required result |
| --- | --- |
| Inventory and policy | Only the existing private endpoint; no public attachment or additional exposed port. Verify that no other selecting Kubernetes or Cilium policies, including clusterwide rules, add allowances. Recheck owner-only tailnet access and unchanged OIDC and DNS. |
| Owner on the tailnet | `curl -i --resolve crew.kthx.dev:443:<tailnet-ip> https://crew.kthx.dev/healthz` returns `200`, `ok`, `X-Crew-Route: private-health`, and `X-Crew-Backend: isolated-health` with verified TLS. Repeat after workload or operator-proxy replacement. |
| Invalid request | Wrong or absent SNI, wrong authority, another method, or any other request target (including `/healthz?x=1` and `/__crew/login`) does not return either success marker. An unavailable backend does not return success. |
| Network isolation | Observe allows from the named Tailscale `svc` proxy to frontend TCP/8443 and frontend to backend TCP/8081. Observe policy denies to the backend Service and pod IP from the operator proxy, ordinary pods, a same-label frontend pod in another namespace, and public/shared ingress. Non-owner tailnet clients cannot connect to TCP/443. |
| Public and shared paths | A non-tailnet client on normal DNS sees no private marker or Crew login or console. Existing shared behavior is unchanged; a generic public health `200` is not evidence of this path. |

The frontend permits egress only to the backend port and cluster DNS. The backend
admits only the named frontend pods in `kthx` and allows no initiated egress.
Policies rely on trusted nodes, cluster administrators, and trusted writers in
`kthx` and `tailscale`. They are not a host boundary. Observe policy verdicts,
not just timeouts. Recheck isolation when a dedicated Crew application replaces
this health-only backend, before enabling OIDC or exposing any application path.
