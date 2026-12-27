# Private Crew

The offsite Tailscale operator exposes the existing `kthx/crew-private`
Service on TCP/443. The Service selects `crew-proxy-native` pods on TCP/8443.
The proxy terminates TLS with the `crew-private-tls` Secret; Reloader restarts
it on renewal. The base serves only exact `GET /healthz` for `crew.kthx.dev`
and requires matching TLS SNI and HTTP authority. The offsite apps
Kustomization adds the `crew-activation` component for sign-in and backend
access. The shared console and edge are unchanged.

## Acceptance after an authorized rollout

| Check | Required result |
| --- | --- |
| Inventory | Compare the Service UID, ClusterIP, Tailscale proxy identity and tailnet IP to the pre-switch values. Confirm no new public attachment, exposed port, DNS change, or access grant. |
| Owner on the tailnet | `curl -i --resolve crew.kthx.dev:443:<tailnet-ip> https://crew.kthx.dev/healthz` returns `200`, `ok`, `X-Crew-Route: private-health`, and `X-Crew-Backend: crew-proxy` with verified TLS. Repeat after workload or operator-proxy replacement and verify that the mounted certificate matches the served certificate. |
| Invalid request | Wrong or absent SNI, wrong authority, another method, or any other request target (including `/healthz?x=1`) does not return either success marker. |
| Network isolation | Observe an allow from the named Tailscale `svc` proxy to the native pods on TCP/8443 and denials from ordinary pods, unrelated operator proxies, and public/shared ingress. Verify that no other selecting policies add allowances. Non-owner tailnet clients cannot connect to TCP/443. |
| Public and shared paths | A non-tailnet client on normal DNS sees no private marker or Crew login or console. A generic public health `200` is not evidence of this path. |

Verify policy verdicts, not just timeouts. The policies rely on trusted nodes,
cluster administrators, and trusted writers in `kthx` and `tailscale`. They
are not a host boundary.

## App activation and rollback

The base Deployment keeps `CREW_OIDC_ENABLED=false`. The component enables it
only for the native listener. Verify the OCI revisions of the native proxy,
Mate and engine digest pins before attaching the component. Remove the
component from the offsite apps Kustomization to restore the health-only
path and remove the separate verifier settings and network allowances.
Do not enable Crew on the shared proxy.

- Set `MATE_UPSTREAM`, `KTHX_UPSTREAM` and `ENGINE_UPSTREAM` to the offsite service origins.
  Native mode fetches the household registry from Mate, without a file or
  owner fallback. The sites backend accepts the dedicated `crew-kthx` audience for human
  site operations and grant reads. Device voice, local Rex and tailnet-header
  sign-in remain separate.
- Supply the approved issuer in `CREW_OIDC_ISSUER` and mount the provisioned
  client ID and secret as `CREW_OIDC_CLIENT_ID_FILE` and
  `CREW_OIDC_CLIENT_SECRET_FILE`. The redirect URI is
  `https://crew.kthx.dev/internal/auth/tailscale/callback`.
- Keep service account automount disabled. Use only the audience-bound Mate,
  sites and engine token projections (`MATE_TOKEN_FILE`, `KTHX_TOKEN_FILE`,
  `ENGINE_TOKEN_FILE`).
  Review each verifier's accepted subject and scope before activation; do not
  grant Kubernetes API permissions or change existing account assignments.
- Keep the current ingress boundary. Permit egress only to cluster DNS, the
  selected Mate, sites and engine backends on their service ports, and the approved
  issuer on HTTPS for discovery, token exchange and signing keys. No generic
  Internet egress or new DNS records are needed.
- Keep exact TLS SNI and Host checks. A TCP readiness probe only verifies the
  listener; verify `/readyz` through the private TLS path for registry readiness.
  Verify the browser redirect and callback, refusal without a session or for
  an unauthorized login, and a chat stream that lasts beyond ten seconds.
  Exact `GET /healthz` still works without sign-in; health aliases and wrong
  SNI or authority do not succeed.
