---
title: Remote access
description: How the Tailscale tailnet reaches both sites and which grants control access.
---

The owner uses the Tailscale tailnet to reach private addresses at both sites. OpenTofu declares the tailnet, and Atlantis applies it.

## Parts

| Part | Job |
| --- | --- |
| Connector | Advertises site LANs, `K8S_NODE_CIDR` and `LB_RANGE` from each cluster |
| `policy/` | Grants access and approves routes |
| `devices.tf` | Authorizes devices, sets key expiry and assigns tags |
| CI identity | Lets `nixos-deploy` join as `tag:ci` with GitHub OIDC |
| forge OAuth client | Enrolls forge as `tag:lab-host` and `tag:rex` |

Kubernetes nodes run no Tailscale client. The Connectors advertise their subnets. NixOS hosts keep `--accept-routes=false` in `nix/system/tailscale.nix` so traffic to cluster load-balancer addresses (VIPs) follows UniFi's BGP routes.

After Atlantis creates forge's OAuth client, copy its secret from 1Password into forge's SOPS file as `tailscale-auth-key`.

## Grants

| Source | Reaches |
| --- | --- |
| Owner | Tagged devices, personal devices, site LANs, `offsite-bell`, nodes and VIPs. `policy/core.tf` lists SSH grants. |
| Tailnet members | `tag:kthx-ingress` and `tag:mate-ingress` on TCP 443, plus SSH to their own devices after sign-in |
| `tag:folly` | Old School's nodes, VIPs and Default network |
| `tag:offsite` | Folly's nodes and VIPs |
| `tag:ci` | `tag:pi4` on TCP 22, including Tailscale SSH as `jawn` |
| `tag:rex-client` | `rex:443` and `tag:rex` on TCP 7298 as `jawn` |
| `tag:crew-rex` | `tag:rex` on TCP 7298 as `rowbutt` |
| `tag:tallboy-rex-client` | `tallboy-rex:443` |
| `tag:gcp` | Nothing |

Tailscale SSH intercepts port 22 on tailnet addresses even when OpenSSH runs. `nix/system/rex.nix` gives the owner HTTPS port 7297 through Tailscale Serve. Tagged proxies use 7298 on `tailscale0` because Serve omits their identity.

## Rules

- Limit the CI identity to `nixos-deploy.yaml` on `main`.
- A new device waits for Atlantis to apply `devices.tf`. Make tagged resources depend on the access policy so `tagOwners` exists first.
- Grant access to a dedicated Ingress tag owned by `tag:k8s-operator`. Granting the operator tag covers unrelated proxies. Use only the MagicDNS label for the TLS host. Tailscale appends the domain.
- Only Tally's Tailscale Ingress may reach its HTTP port. Tally trusts `Tailscale-User-Login`, which a direct client can forge.
- After subnet changes, update `sites_auto_approver_routes`, `sites_ipsets`, `core_tests` and `sites_tests` in `terraform/network/tailscale/policy/`. Otherwise routes lack approval or grants.

## Where it lives

- `terraform/network/tailscale/`: settings, policy, identities and device map
- `clusters/base/networking/tailscale/`: Tailscale operator
- `clusters/<site>/networking/tailscale-connectors/`: Connectors
- `nix/hosts/forge.nix`: OAuth secret declaration

## Related

- [Network](../network.md)
- [Deploy a NixOS host](../../runbooks/deploy-a-nixos-host.md)
