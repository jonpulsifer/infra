---
title: Remote access decisions
description: The constraints behind the Tailscale tailnet configuration, each with the file it governs.
---

These are the constraints behind remote access, each with the file it governs.

## Tailnet ingress

- Tally trusts the `Tailscale-User-Login` header, so the tailscale Ingress proxy is its only client. A cluster-gateway route would let a LAN client forge the header, and Funnel requests carry no login. `clusters/folly/apps/tally/tailnet-ingress.yaml`
- The kthx tailnet Ingress uses its own tag, which the tailnet policy must let the Tailscale operator tag own, or the proxy never joins. The policy grant names that tag, because the generic operator tag would cover every proxy the operator runs. `packages/charts/kthx/templates/tailnet-ingress.yaml`
- The kthx tailnet Ingress sets only the MagicDNS label as its TLS host. The Tailscale operator appends the tailnet domain, so a fully qualified name would double it. `packages/charts/kthx/templates/tailnet-ingress.yaml`

## Host clients

- systemd-resolved runs with DNSSEC off on hosts that run Tailscale, because Tailscale does not work with it on. `nix/system/tailscale.nix`
- Hosts run Tailscale with accept-routes off. The cluster LAN and load balancer ranges route through UniFi over BGP, and an accepted tailnet route would hairpin load balancer traffic away from the gateway. `nix/system/tailscale.nix`
- NixOS hosts pull the `tailscale` package from `unstable` (falling back to `nixpkgs` on cross-compiled armv6l hosts) so host daemons stay current with the Kubernetes Tailscale operator. `nix/system/tailscale.nix`
- Every NixOS host enables Tailscale SSH (`--ssh`) while keeping OpenSSH active, and `terraform/network/tailscale/policy/ci.tf` explicitly grants `tag:ci` accept-mode Tailscale SSH as `jawn` on `tag:pi4` because `tailscaled` intercepts port 22 on tailnet addresses once `--ssh` is on. `terraform/network/tailscale/policy/ci.tf`
- Fleet NixOS hosts run `rex-login-server` over the host `tailscaled` via Tailscale Serve on HTTPS port 7297 (avoiding NetBox on 443 and fleetd on 8445) plus a direct `tailnet://:7298` listener firewalled to `tailscale0`, because Tailscale Serve does not forward caller identity for tagged egress proxies (`tag:rex-client` and `tag:crew-rex`). `nix/system/rex.nix`

## OpenTofu ordering and CI

- Tailscale resources that use a tag depend explicitly on the ACL, because the API rejects a tag until the policy's `tagOwners` lists it and no reference orders the two. `terraform/network/tailscale/devices.tf`
- The `nixos-deploy` workflow trades its GitHub OIDC token for a short-lived auth key, locked to the `main` ref. `terraform/network/tailscale/github_actions.tf`
