# Crew DNS staging

The dedicated tailnet endpoint serves only the exact Crew CNAME, without
recursing or forwarding. Shared anchor DNS continues serving the LAN unchanged.
The owner grant for tagged nodes covers testing; no new client grant or
restricted nameserver is configured. Public DNS, the shared console and OIDC
are untouched.

After an authorized rollout, confirm that the live Crew proxy still has the
MagicDNS name in the Corefile. Query the resolver's tailnet IP directly from an
owner device with `dig @<resolver-ip> crew.kthx.dev A` and repeat for AAAA and
CNAME, and with `+tcp`. Require the exact CNAME in every answer. Require REFUSED
for a Crew descendant and unrelated name. Check that non-owner tailnet devices
and ordinary offsite pods cannot query the endpoint, and that external DNS
answers remain as before. Recheck after operator proxy replacement.

Do not commit a tailnet-wide restricted nameserver until those checks pass.
First test the exact suffix with a reversible, client-local DNS override on an
owner device: its normal system resolver must follow the CNAME through MagicDNS
and reach `/healthz` with verified TLS and the private backend markers, without
`--resolve`. Check descendants and other names for regressions. If clients do
not follow the CNAME or non-owner clients lose existing public resolution, keep
the override off; use an owner-device-only override or redesign the resolver
and verify the complete client path before enabling tailnet-wide split DNS.
