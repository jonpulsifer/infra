# Crew private HTTPS test route

The Tailscale operator forwards TCP/443 to nginx using a ClusterIP Service.
nginx presents `kthx/crew-private-tls`, requires `crew.kthx.dev` as both TLS
SNI and HTTP Host, and sends only that host to `kthx-proxy`. There is no
public Gateway attachment, Funnel, or DNS cutover.

## Rollout and isolation checks

1. Apply the Tailscale policy through Atlantis before expecting Flux to
   provision the proxy. Its dedicated `tag:crew-ingress` is owned by the
   operator. The initial test uses the existing owner grant to tagged
   devices; it adds no grant for other principals.
2. Confirm the Certificate is Ready, the Service gets a tailnet address,
   and both nginx replicas are Ready. Check that the operator's proxy pod
   has the exact Service-parent labels in the ingress policy. Offsite's
   Cilium chart forces host-namespace-only socket LB with Gateway API
   enabled; confirm that effective setting on each agent if TCP fails.
3. From the tailnet owner client, use
   `curl --resolve crew.kthx.dev:443:<tailnet-ip> https://crew.kthx.dev/`
   without `-k`. The public CA certificate must validate and the disabled
   Crew handler must return 404. On the same IP, unknown or absent SNI
   must fail the handshake, and a wrong Host with valid SNI must return
   421 without reaching the upstream.
4. With the same override, verify a non-owner tailnet client cannot
   connect. From outside the tailnet, verify the public wildcard does not
   serve Crew, including on `/__crew/login`. Check the existing console
   URLs still work. Do not change public A, AAAA, or CNAME records.
5. Keep Crew OIDC disabled until the live isolation checks pass. Any member
   access and OIDC enablement belong in a separate reviewed change.
